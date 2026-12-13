import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
  systemPreferences,
  Tray
} from "electron";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BackendController, STOP_TIMEOUT_MS } from "./backend-controller.js";
import { BackendSetupManager } from "./backend-setup.js";
import { AssistController } from "./assist-controller.js";
import { createAssistProviderAdapter } from "./assist-provider-adapter.js";
import { normalizeRendererAssistRequest } from "./assist-protocol.js";
import {
  createCloseCoordinator,
  createCloseReadyGate,
  finalizeCloseLifecycle,
  getWindowCloseAction,
  getWindowMinimizeAction
} from "./close-lifecycle.js";
import { createBackendStartOptions, validateRendererSettingsPatch } from "./desktop-policy.js";
import {
  audioSettingsUrl, authorizeCapturePermission, createSetupAudioProbe, hasCapturePermission,
  microphoneAccessStatus, readLegacySystemAudioCheck, screenAccessStatus
} from "./capture-permissions.js";
import { createMacAudioHost } from "./mac-audio-host.js";
import { loadModelCatalog } from "./model-catalog.js";
import {
  DEFAULT_SETTINGS,
  UNAVAILABLE_COPILOT_CONTEXT,
  createSettingsStore
} from "./settings-store.js";
import {
  TranscriptFileError,
  buildTranscriptFileName,
  createTranscriptFileService,
  validateFinalMarkdown
} from "./transcript-file-service.js";
import {
  isExactRendererFrame,
  isExactRendererIpcEvent,
  isExactRendererPermissionRequest,
  isTrustedRendererPermissionRequest,
  isTrustedFileOrigin,
  supportsSystemAudio
} from "./platform.js";
import { createStartupService, isHiddenLaunch } from "./startup-service.js";
import { createTrayController, validateTrayStateDto } from "./tray-controller.js";
import { createFakeAssistProvider } from "./fake-assist-provider.js";
import { ProviderController } from "./provider-controller.js";
import { ChatGPTProvider } from "./chatgpt-provider.js";
import { CodexAppServerClient } from "./codex-app-server-client.js";
import { resolveCodexExecutable } from "./codex-runtime.js";
import { createContextPackStore } from "./context-pack-store.js";
import {
  DEFAULT_MEETING_PROFILE_ID,
  getMeetingProfile,
  getMeetingProfileCatalogDto,
  normalizeMeetingProfileSelection
} from "./meeting-profiles.js";
import {
  PROVIDER_DISCLOSURE,
  PROVIDER_DISCLOSURE_VERSION,
  buildProviderContextPreview,
  createAssistSessionContext,
  resolveProviderExternalLink
} from "./provider-policy.js";
import { createOverlayController, OverlayControllerError } from "./overlay-controller.js";
import { createOverlaySettingsStore } from "./overlay-settings-store.js";
import { createShortcutRegistry } from "./shortcut-registry.js";
import { captureOverlayScreenshot } from "./copilot-screenshot.js";
import { DebriefContextBuffer } from "./debrief-context.js";
import {
  DEBRIEF_SECTION_IDS,
  extractLocalDebrief
} from "./debrief-extractor.js";
import {
  RUNTIME_INTERRUPTION_REASONS,
  RuntimeLifecycleError,
  createRuntimeLifecycleCoordinator
} from "./runtime-lifecycle.js";

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(currentDirectory, "..", "..");
const rendererEntry = path.join(projectRoot, "desktop", "renderer", "index.html");
const rendererUrl = pathToFileURL(rendererEntry).href;
const preloadEntry = path.join(projectRoot, "desktop", "preload", "index.cjs");
const settingsRendererUrl = `${rendererUrl}?surface=settings`;
const SETTINGS_SECTIONS = new Set([
  "meeting-setup-heading", "engine-settings-heading", "provider-settings-heading",
  "copilot-context-settings-heading", "sharing-settings-heading", "app-behavior-settings-heading",
  "overlay-settings-heading",
  "translation-settings-heading", "speaker-settings-heading", "saving-settings-heading"
]);
const applicationIcon = path.join(projectRoot, "desktop", "build", "icon.png");
const backendRoot = app.isPackaged
  ? path.join(process.resourcesPath, "backend")
  : path.join(projectRoot, "backend");
const bundledSidecarPath = app.isPackaged
  ? path.join(
      process.resourcesPath,
      "sidecar",
      process.platform === "win32"
        ? "meeting-transcriber-sidecar.exe"
        : "meeting-transcriber-sidecar"
    )
  : null;
const fakeBackendPath = path.join(projectRoot, "desktop", "test", "fake-backend.js");
const backendEnvironment = app.isPackaged
  ? stripPackagedBackendOverrides(process.env)
  : process.env;
const modelManifestPath = path.join(backendRoot, "src", "meeting_transcriber", "model_manifest.json");
// Python 3.12.10 is the last 3.12 release with official Windows and macOS
// binary installers. Newer Python series are intentionally rejected until the
// native transcription stack has been validated against them.
const PYTHON_DOWNLOAD_URL = "https://www.python.org/downloads/release/python-31210/";
const BOOTSTRAP_COMMAND = process.platform === "win32"
  ? ".\\scripts\\bootstrap.ps1"
  : "bash scripts/bootstrap.sh";
// Startup has an explicit bounded cancel path. The close-ready gate therefore
// needs only finalization plus shutdown and atomic-file-settle margin.
const RENDERER_CLOSE_READY_TIMEOUT_MS = STOP_TIMEOUT_MS + 30_000;
const MAX_DEBRIEF_MARKDOWN_BYTES = 2_000_000;
// Only messages authored as stable, path-free product copy may cross an IPC
// handler through publicError. Runtime, filesystem, process, and provider
// exceptions otherwise collapse to the handler-owned fallback below.
const PUBLIC_ERROR_MESSAGES = new Set([
  "A transcription session is already active.",
  "A transcription session is already changing state.",
  "Could not initialize the transcription engine.",
  "Finalizing the transcript timed out.",
  "Settings update contains an unsupported field.",
  "Settings update must be an object.",
  "The automatic save setting is invalid.",
  "The assistance model setting is invalid.",
  "The assistance provider setting is invalid or unavailable.",
  "The launch-at-startup setting is invalid.",
  "The minimize-to-tray setting is invalid.",
  "The local application data path is invalid.",
  "The local audio queue reached its safety limit.",
  "The local model startup could not be canceled normally.",
  "The local process termination has not been confirmed yet.",
  "The local transcription engine could not start.",
  "The local transcription engine took too long to start.",
  "The local transcription prerequisites could not be verified.",
  "The local transcription prerequisites have not been verified.",
  "The local transcription process could not start.",
  "The local transcription process is still shutting down.",
  "The local transcription process stopped.",
  "The meeting start was canceled after a system interruption.",
  "The selected language is not supported.",
  "The selected model is not supported.",
  "The selected translation mode is unavailable in this build.",
  "The speaker detection setting is invalid.",
  "The transcription backend is not running.",
  "The transcription backend is not writable.",
  "The transcription engine is not ready for audio.",
  "The transcript folder could not be selected.",
  "The window close behavior is invalid.",
  "Launch at sign-in is available in an installed Windows or macOS app.",
  "Transcription settings are invalid.",
  "Transcription settings contain an unsupported field.",
  "Wait for runtime cleanup to finish before starting a new meeting."
]);

let mainWindow = null;
let settingsWindow = null;
let pendingSettingsSection = null;
let allowWindowClose = false;
let quitRequested = false;
let hideNextWindowOnReady = isHiddenLaunch(process.argv);
let settingsStore = null;
let startupService = null;
let trayController = null;
let providerController = null;
let assistController = null;
let contextPackStore = null;
let overlayController = null;
let overlaySettingsStore = null;
let shortcutRegistry = null;
let displayRecoveryTimer = null;
let desktopBootstrapReady = false;
let pendingWindowShow = null;
const setupAudioProbe = createSetupAudioProbe();
let macAudioHost = null;
let macCaptureAuthorization = null;
let pendingMeetingSettingsUpdates = 0;
let audioChecks;
let workspaceAssistOperation = null;
let assistCancelGeneration = 0;
let screenshotShortcutTicket = null;
let screenshotShortcutEnabled = false;
let screenshotShortcutPreferenceRevision = 0;
let assistContextUnavailable = false;
let settings = { ...DEFAULT_SETTINGS };
let modelCatalog = null;
let meetingInProgress = false;
let activeAudioSources = null;
let successfulStop = false;
let lastSessionStopReason = null;

const backendSetup = new BackendSetupManager({
  backendRoot,
  bundledSidecarPath,
  allowSourceRuntime: !app.isPackaged,
  env: backendEnvironment,
  fakeBackendPath
});
const backend = new BackendController({
  backendRoot,
  env: backendEnvironment,
  fakeBackendPath,
  getVerifiedLaunch: () => backendSetup.getVerifiedLaunch()
});

function stripPackagedBackendOverrides(environment) {
  const sanitized = {};
  for (const [key, value] of Object.entries(environment)) {
    if (new Set([
      "MEETING_TRANSCRIBER_FAKE",
      "MEETING_TRANSCRIBER_PYTHON"
    ]).has(key.toUpperCase())) continue;
    sanitized[key] = value;
  }
  return sanitized;
}
const transcriptFiles = createTranscriptFileService();
const debriefContext = new DebriefContextBuffer();
const closeCoordinator = createCloseCoordinator(closeWindowSafely);
const closeReadyGate = createCloseReadyGate({ timeoutMs: RENDERER_CLOSE_READY_TIMEOUT_MS });
const runtimeLifecycle = createRuntimeLifecycleCoordinator({
  isMeetingActive: () => meetingInProgress
    || ["starting", "stopping", "ready"].includes(backend.sessionState),
  cancelAssist: () => assistController?.cancel("session_reset"),
  cancelProvider: () => providerController?.cancelRequest(),
  stopActiveMeeting: stopMeetingAfterRuntimeInterruption,
  clearTransientState: clearInterruptedRuntimeState,
  publishInterruptedState: publishInterruptedRuntimeState,
  recoverMainRenderer: recoverMainRendererAfterInterruption,
  recoverOverlayRenderer: recoverOverlayRendererAfterFailure
});

backend.on("event", (event) => {
  if (event.type === "final_segment") {
    ingestLocalDebriefEvent(event);
    assistController?.ingest(event);
  }
  if (event.type === "session_stopped") {
    if (macCaptureAuthorization?.sessionId === event.session_id) revokeMacAudioCapture();
    finalizeLocalDebriefSession(event.session_id, event.reason ?? "unknown");
  }
  overlayController?.ingestBackendEvent(event);
  if (event.type === "session_stopped") endAssistSession(event.session_id);
  if (event.type === "session_stopped") lastSessionStopReason = event.reason ?? null;
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isCrashed?.()) {
    mainWindow.webContents.send("meeting:backend-event", event);
  }
});

function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) return settingsWindow;
  const startHidden = hideNextWindowOnReady;
  hideNextWindowOnReady = false;
  const window = new BrowserWindow({
    width: 880,
    height: 680,
    minWidth: 640,
    minHeight: 470,
    show: false,
    title: "psiu Settings",
    icon: applicationIcon,
    backgroundColor: process.platform === "darwin" ? "#00000000" : "#0b1018",
    ...(process.platform === "darwin" && {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 16, y: 24 },
      vibrancy: "under-window",
      visualEffectState: "active"
    }),
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadEntry,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: !app.isPackaged
    }
  });
  settingsWindow = window;
  window.once("ready-to-show", () => {
    if (settingsWindow !== window || quitRequested) return;
    if (!startHidden || pendingSettingsSection) revealSettingsWindow();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.on("hide", () => cancelSetupAudioProbe(window));
  window.webContents.on("did-start-navigation", (_event, _url, isSameDocument, isMainFrame) => {
    if (isMainFrame && !isSameDocument) cancelSetupAudioProbe(window);
  });
  const clearProbe = () => {
    if (settingsWindow !== window) return;
    macAudioHost?.abort("probe");
    setupAudioProbe.clear();
  };
  window.webContents.on("did-navigate", clearProbe);
  window.webContents.on("render-process-gone", clearProbe);
  window.webContents.on("will-navigate", (event, navigationUrl) => {
    if (navigationUrl !== settingsRendererUrl) event.preventDefault();
  });
  window.on("close", (event) => {
    if (settingsWindow !== window || allowWindowClose || quitRequested) return;
    event.preventDefault();
    if (settingsAreLocked() || mainWindow?.isVisible() || getWindowCloseAction({
      closeBehavior: settings.closeBehavior, quitRequested
    }) === "hide") {
      window.hide();
      return;
    }
    requestApplicationQuit();
  });
  window.on("minimize", (event) => {
    cancelSetupAudioProbe(window);
    if (getWindowMinimizeAction(settings) !== "hide") return;
    event.preventDefault();
    window.hide();
  });
  window.on("closed", () => {
    if (settingsWindow === window) {
      clearProbe();
      settingsWindow = null;
    }
  });
  void window.loadFile(rendererEntry, { query: { surface: "settings" } });
  return window;
}

function showSettingsWindow(section = null) {
  pendingSettingsSection = section;
  if (!desktopBootstrapReady) {
    hideNextWindowOnReady = false;
    return;
  }
  const window = createSettingsWindow();
  if (window.webContents.isLoadingMainFrame()) window.once("ready-to-show", revealSettingsWindow);
  else revealSettingsWindow();
}

function revealSettingsWindow() {
  if (!settingsWindow || settingsWindow.isDestroyed()) return;
  if (settingsWindow.isMinimized()) settingsWindow.restore();
  settingsWindow.show();
  settingsWindow.focus();
  if (pendingSettingsSection) {
    sendRenderer(settingsWindow, "meeting:settings-section", pendingSettingsSection);
    pendingSettingsSection = null;
  }
}

function sendRenderer(window, channel, value) {
  if (!window || window.isDestroyed() || window.webContents.isLoadingMainFrame()
    || window.webContents.isCrashed?.()) return false;
  try {
    window.webContents.send(channel, value);
    return true;
  } catch {
    return false;
  }
}

function showMainWindow({ focusStart = false, focusAssist = false } = {}) {
  if (!desktopBootstrapReady || !overlayController) return;
  overlayController.show({ focus: true });
  if (focusStart || focusAssist) {
    pendingWindowShow = focusAssist ? ["meeting:assist-shortcut"] : ["meeting:tray-action", "focus-start"];
    overlayController.setCompact(false);
  }
  deliverWorkspaceAction();
}

function deliverWorkspaceAction() {
  if (pendingWindowShow && sendRenderer(mainWindow, ...pendingWindowShow)) pendingWindowShow = null;
}

function triggerScreenshotShortcut() {
  if (workspaceAssistOperation || !settings.copilotScreenshots) return;
  const snapshot = assistController?.getContextSnapshot();
  if (screenshotShortcutEnabled && snapshot && mainWindow && !mainWindow.isDestroyed()) {
    const frame = mainWindow.webContents.mainFrame;
    const displayId = screen.getDisplayMatching(mainWindow.getBounds()).id;
    const pending = screenshotShortcutTicket;
    const ticket = pending && pending.expiresAt > Date.now() && pending.frame === frame
      && pending.displayId === displayId && pending.sessionId === snapshot.sessionId
      && isAssistDestinationCurrent(pending) ? pending : Object.freeze({
      id: randomUUID(),
      frame,
      sessionId: snapshot.sessionId,
      displayId,
      expiresAt: Date.now() + 20_000,
      destination: providerController,
      accountRevision: providerController?.chatGPTProvider.accountRevision
    });
    screenshotShortcutTicket = ticket;
    // Dispatch before showing or expanding the overlay on the captured display.
    if (sendRenderer(mainWindow, "meeting:assist-screenshot-shortcut", {
      ticket: ticket.id, cancelGeneration: assistCancelGeneration
    })) return;
    screenshotShortcutTicket = null;
  }
  pendingWindowShow = ["meeting:assist-screenshot-shortcut", {
    error: screenshotShortcutEnabled ? "Start transcription before using the screenshot shortcut."
      : "Enable the screenshot shortcut in Settings, or choose Analyze screenshot here."
  }];
  overlayController?.setCompact(false);
  showMainWindow();
}

function disableScreenshotShortcut() {
  screenshotShortcutEnabled = false;
  screenshotShortcutTicket = null;
  if (workspaceAssistOperation?.usesShortcut) cancelWorkspaceAssist();
}

function requestTrayStop() {
  cancelWorkspaceAssist();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("meeting:tray-action", "stop");
}

function cancelWorkspaceAssist() {
  assistCancelGeneration += 1;
  screenshotShortcutTicket = null;
  const pending = workspaceAssistOperation && !workspaceAssistOperation.canceled;
  if (pending) workspaceAssistOperation.canceled = true;
  return Boolean(assistController?.cancel("canceled") || pending);
}

function notifyWorkspaceAssistCanceled() {
  cancelWorkspaceAssist();
  sendRenderer(mainWindow, "meeting:assist-cancel-shortcut", assistCancelGeneration);
}

function isAssistDestinationCurrent({ destination, accountRevision }) {
  return destination === providerController
    && accountRevision === providerController?.chatGPTProvider.accountRevision;
}

async function requestWorkspaceAssist(event, value, { cancelGeneration, screenshot = false, ticketId }) {
  if (cancelGeneration !== assistCancelGeneration) {
    return { ok: false, canceled: true, error: "The Copilot request was canceled." };
  }
  if (workspaceAssistOperation || assistController?.inFlight) {
    return { ok: false, error: "Wait for the current Copilot request to finish." };
  }
  const workspace = mainWindow;
  const controller = assistController;
  const context = controller?.frozenContextForRequest;
  const sessionId = controller?.getContextSnapshot()?.sessionId;
  if (!context || !sessionId || context.sessionId !== sessionId) {
    return { ok: false, error: "Start transcription and try again." };
  }
  if (assistContextUnavailable) return { ok: false, error: unavailableCopilotContext };
  if (screenshot && !settings.copilotScreenshots) {
    return { ok: false, error: "Screenshots are off for this meeting." };
  }
  if (!screenshot && context.segments.length === 0) {
    return { ok: false, error: "Wait for finalized transcript text before asking a question." };
  }
  const fake = isDevelopmentFakeAssistEnabled();
  if (!fake && settings.providerMode !== "chatgpt") {
    return { ok: false, error: "Connect ChatGPT in Settings before requesting assistance." };
  }
  const displayId = screenshot ? screen.getDisplayMatching(workspace.getBounds()).id : null;
  if (ticketId !== undefined) {
    const ticket = screenshotShortcutTicket;
    if (typeof ticketId !== "string" || ticket?.id !== ticketId) {
      return { ok: false, error: "The screenshot shortcut expired. Try again." };
    }
    screenshotShortcutTicket = null;
    if (!screenshot || ticket.expiresAt <= Date.now() || ticket.frame !== event.senderFrame || ticket.sessionId !== sessionId
      || ticket.displayId !== displayId || !isAssistDestinationCurrent(ticket)
      || !screenshotShortcutEnabled) {
      return { ok: false, error: "The screenshot shortcut expired. Try again." };
    }
  }

  const request = normalizeRendererAssistRequest(value);
  const operation = {
    canceled: false,
    usesShortcut: ticketId !== undefined,
    destination: providerController,
    accountRevision: providerController?.chatGPTProvider.accountRevision
  };
  const modelPreference = settings.providerModel;
  let modelId;
  workspaceAssistOperation = operation;
  function assertCurrent({ model } = {}) {
    if (operation.canceled || workspaceAssistOperation !== operation || !isAssistDestinationCurrent(operation)
      || cancelGeneration !== assistCancelGeneration
      || mainWindow !== workspace || !isTrustedIpcEvent(event) || controller !== assistController
      || controller.getContextSnapshot()?.sessionId !== sessionId || assistContextUnavailable
      || (!fake && settings.providerMode !== "chatgpt") || settings.providerModel !== modelPreference
      || (model !== undefined && model !== modelId)
      || (ticketId !== undefined && !screenshotShortcutEnabled)
      || (screenshot && (!screen.getAllDisplays().some((display) => display.id === displayId)
        || screen.getDisplayMatching(workspace.getBounds()).id !== displayId
        || (model !== undefined && !fake && process.platform === "darwin"
          && systemPreferences.getMediaAccessStatus("screen") !== "granted")))) {
      throw Object.assign(new Error("The Copilot request was canceled."), { code: "provider_request_aborted" });
    }
  }

  try {
    const preview = buildRendererRequestPreview(context);
    if (preview?.blocked) return { ok: false, error: preview.reason };
    const { provider } = await getRendererAssistStatus();
    if (!provider.configured || !provider.model?.id || provider.mode !== "chatgpt"
      || provider.authState !== "signed_in" || provider.runtimeState !== "ready") {
      return { ok: false, error: "Check the ChatGPT connection and model in Settings." };
    }
    modelId = provider.model.id;
    assertCurrent();
    if (screenshot && provider.model.supportsImages === false) {
      return { ok: false, error: "Choose a ChatGPT model with image support in Settings." };
    }
    const attachment = !screenshot ? null : fake ? developmentScreenshot(displayId)
      : await captureOverlayScreenshot({ desktopCapturer, screen, window: workspace, platform: process.platform, systemPreferences });
    assertCurrent();
    if ((attachment && attachment.displayId !== displayId) || controller.frozenContextForRequest !== context) {
      return { ok: false, error: "The display or meeting context changed. Try again." };
    }
    if (attachment) {
      sendRenderer(workspace, "meeting:assist-screenshot-received", { sessionId });
      if (!overlayController?.getStatus().overlay.visible) overlayController?.show({ focus: false });
    }
    const approval = Object.freeze({ context, disclosureVersion: PROVIDER_DISCLOSURE_VERSION, model: modelId, assertCurrent });
    const result = await controller.request(request, { approval, screenshot: attachment?.dataUrl });
    return { ok: true, result };
  } catch (error) {
    if (error?.code === "screenshot_permission_denied") {
      return { ok: false, error: "Screen access changed. Review Meeting setup before your next meeting." };
    }
    if (error?.code === "screenshot_unavailable") {
      return { ok: false, error: "psiu could not take a screenshot of this display." };
    }
    if (error?.code === "provider_request_aborted" || operation.canceled) {
      return { ok: false, canceled: true, error: "The Copilot request was canceled." };
    }
    return { ok: false, error: assistRequestError(error) };
  } finally {
    if (workspaceAssistOperation === operation) workspaceAssistOperation = null;
  }
}

function developmentScreenshot(displayId) {
  const sample = nativeImage.createFromBitmap(Buffer.from([
    162, 214, 89, 255, 75, 139, 38, 255,
    67, 100, 53, 255, 187, 221, 137, 255
  ]), { width: 2, height: 2 });
  return { displayId, dataUrl: `data:image/jpeg;base64,${sample.toJPEG(80).toString("base64")}` };
}

function requestApplicationQuit() {
  quitRequested = true;
  cancelWorkspaceAssist();
  void closeCoordinator.request({ quit: true });
}

function createApplicationTray() {
  if (trayController) return;
  trayController = createTrayController({
    Tray,
    Menu,
    nativeImage,
  nativeTheme,
    platform: process.platform,
    showWindow: showMainWindow,
    requestStop: requestTrayStop,
    requestQuit: requestApplicationQuit
  });
  // Readiness is not established until the renderer reconciles the catalog
  // and prerequisite doctor. Never advertise Ready during that bootstrap gap.
  trayController.setState("preparing");
}

function createProviderBoundary() {
  const runtime = resolveCodexExecutable({
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath
  });
  const codexHome = path.join(app.getPath("userData"), "chatgpt-codex");
  const workspacePath = path.join(codexHome, "workspace");
  const client = new CodexAppServerClient({
    executablePath: runtime.executablePath,
    codexHome,
    workspacePath,
    clientVersion: app.getVersion(),
    runtimeVersion: runtime.version
  });
  providerController = new ProviderController({
    chatGPTProvider: new ChatGPTProvider({ client, workspacePath })
  });
  providerController.configure({ mode: settings.providerMode, model: settings.providerModel });
  let accountRevision = providerController.chatGPTProvider.accountRevision;
  providerController.on("status-changed", () => {
    const current = providerController?.chatGPTProvider.accountRevision;
    if (current !== accountRevision) {
      accountRevision = current;
      notifyWorkspaceAssistCanceled();
    }
    void publishProviderStatusChanged();
  });
}

function createAssistLibraryBoundary() {
  contextPackStore = createContextPackStore({
    contextPackPath: path.join(app.getPath("userData"), "meeting-context-packs.json"),
    isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plaintext) => safeStorage.encryptString(plaintext),
    decrypt: (ciphertext) => safeStorage.decryptString(ciphertext)
  });
}

function createAssistBoundary() {
  const provider = isDevelopmentFakeAssistEnabled()
    ? createFakeAssistProvider()
    : createAssistProviderAdapter({ providerController });
  assistController = new AssistController({ provider });
  assistController.on("event", sendAssistEvent);
}

async function createOverlayBoundary() {
  overlaySettingsStore = createOverlaySettingsStore({
    userDataPath: app.getPath("userData")
  });
  overlayController = createOverlayController({
    BrowserWindow: RuntimeAwareOverlayWindow,
    screen,
    platform: process.platform,
    rendererEntry,
    rendererUrl,
    preloadEntry,
    icon: applicationIcon,
    settingsStore: overlaySettingsStore,
    showWorkspace: () => showSettingsWindow(),
    focusAssist: () => showMainWindow({ focusAssist: true }),
    cancelAssist: cancelWorkspaceAssist,
    shouldAllowClose: () => quitRequested || allowWindowClose,
    onStatusChange: sendOverlayStatusToWorkspace
  });
  await overlayController.initialize();
  await refreshOverlayProviderState();
}

function RuntimeAwareOverlayWindow(options) {
  const window = new BrowserWindow(options);
  mainWindow = window;
  runtimeLifecycle.bindMainWindow(window);
  window.webContents.on("did-finish-load", deliverWorkspaceAction);
  window.webContents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
    if (!isMainFrame || isSameDocument) return;
    cancelWorkspaceAssist();
    if (!quitRequested && (meetingInProgress || runtimeLifecycle.isCaptureAttemptPending())) {
      void runtimeLifecycle.handleUnsafeInterruption(RUNTIME_INTERRUPTION_REASONS.mainNavigated);
    }
  });
  window.on("closed", () => {
    if (mainWindow !== window) return;
    mainWindow = null;
    cancelWorkspaceAssist();
    if (!quitRequested && (meetingInProgress || runtimeLifecycle.isCaptureAttemptPending())) {
      void runtimeLifecycle.handleUnsafeInterruption(RUNTIME_INTERRUPTION_REASONS.mainProcessGone);
    }
  });
  window.webContents.on("render-process-gone", cancelWorkspaceAssist);
  return window;
}

function createShortcutBoundary() {
  shortcutRegistry = createShortcutRegistry({
    globalShortcut,
    handlers: {
      showHide: () => overlayController?.toggleVisibility(),
      focusAssist: () => showMainWindow({ focusAssist: true }),
      cancelAssist: notifyWorkspaceAssistCanceled,
      opacityUp: () => {
        void overlayController?.adjustOpacity("up").catch(() => {});
      },
      opacityDown: () => {
        void overlayController?.adjustOpacity("down").catch(() => {});
      },
      toggleClickThrough: () => {
        try {
          overlayController?.toggleClickThrough();
        } catch {
          // The visible shortcut status explains why recovery is unavailable.
        }
      },
      compactOverlay: () => {
        if (!overlayController) return;
        if (!overlayController.getStatus().overlay.visible) overlayController.show({ focus: true });
        overlayController.toggleCompact();
      },
      screenshotAssist: triggerScreenshotShortcut
    }
  });
  updateShortcutStatus(shortcutRegistry.registerAll());
}

function updateShortcutStatus(status) {
  overlayController?.setShortcutStatus(status);
  return status;
}

function sendOverlayStatusToWorkspace(status) {
  sendRenderer(mainWindow, "meeting:overlay-status", status);
  sendRenderer(settingsWindow, "meeting:overlay-status", windowPreferenceStatus(status));
}

function windowPreferenceStatus({ version, overlay, settings: preferences, disclosure, shortcuts }) {
  return { version, overlay, settings: preferences, disclosure, shortcuts };
}

function settingsChanged() {
  sendRenderer(mainWindow, "meeting:settings-refresh");
  sendRenderer(settingsWindow, "meeting:settings-refresh");
}

async function refreshOverlayProviderState() {
  if (!overlayController) return;
  try {
    const assist = await getRendererAssistStatus();
    overlayController.setProviderStatus(assist.provider);
  } catch {
    overlayController.setProviderStatus({
      mode: settings.providerMode,
      configured: false,
        inFlight: false
    });
  }
}

async function publishProviderStatusChanged() {
  let provider;
  try {
    provider = await getRendererProviderStatus();
  } catch {
    provider = {
      mode: settings.providerMode,
      configured: false,
      authState: "unavailable",
      runtimeState: "unavailable",
        inFlight: false
    };
  }
  overlayController?.setProviderStatus(provider);
  if (provider.mode !== "chatgpt" || provider.authState !== "signed_in") cancelWorkspaceAssist();
  sendRenderer(mainWindow, "meeting:provider-status-changed", provider);
  sendRenderer(settingsWindow, "meeting:provider-status-changed", provider);
}

function scheduleOverlayPlacementRecovery() {
  if (!overlayController) return;
  if (displayRecoveryTimer !== null) clearTimeout(displayRecoveryTimer);
  displayRecoveryTimer = setTimeout(() => {
    displayRecoveryTimer = null;
    void overlayController?.recoverPlacement().catch(() => {});
  }, 250);
}

function registerOverlayDisplayRecovery() {
  for (const eventName of ["display-added", "display-removed", "display-metrics-changed"]) {
    screen.on(eventName, scheduleOverlayPlacementRecovery);
  }
}

function unregisterOverlayDisplayRecovery() {
  if (displayRecoveryTimer !== null) clearTimeout(displayRecoveryTimer);
  displayRecoveryTimer = null;
  for (const eventName of ["display-added", "display-removed", "display-metrics-changed"]) {
    screen.removeListener(eventName, scheduleOverlayPlacementRecovery);
  }
}

function isDevelopmentFakeAssistEnabled() {
  return !app.isPackaged && process.env.MEETING_TRANSCRIBER_FAKE_ASSIST === "1";
}

function startAssistSession(sessionId, sessionContext = null) {
  cancelWorkspaceAssist();
  assistContextUnavailable = sessionContext === null;
  try {
    providerController?.startSession(sessionId);
  } catch {
    providerController = null;
  }
  try {
    assistController?.startSession(sessionId, sessionContext);
  } catch {
    assistController = null;
  }
  void refreshOverlayProviderState();
  settingsChanged();
}

function endAssistSession(sessionId) {
  cancelWorkspaceAssist();
  assistContextUnavailable = false;
  try {
    assistController?.endSession(sessionId);
  } catch {
    // Local transcription owns the authoritative stop lifecycle.
  }
  try {
    providerController?.stopSession(sessionId);
  } catch {
    // Provider cleanup cannot change local finalization.
  }
  void refreshOverlayProviderState();
  settingsChanged();
}

function sendAssistEvent(event) {
  overlayController?.ingestAssistEvent(event);
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed?.()) return;
  try {
    mainWindow.webContents.send("meeting:assist-event", event);
  } catch {
    // Assistance output is ephemeral. A disappearing renderer cannot affect
    // local transcription or provider cleanup.
  }
}

function startLocalDebriefSession(sessionId) {
  try {
    debriefContext.startSession(sessionId);
  } catch {
    // A backend-owned session has already started, so retaining any previous
    // meeting would risk a cross-meeting debrief. Fail soft for capture while
    // clearing that stale local context.
    debriefContext.clear();
  }
}

function ingestLocalDebriefEvent(event) {
  try {
    debriefContext.ingest(event);
  } catch {
    // Local debrief extraction is optional and cannot interrupt transcription,
    // the overlay, or the renderer's authoritative transcript event stream.
  }
}

function getLocalDebriefSessionId() {
  try {
    return debriefContext.snapshot()?.sessionId ?? null;
  } catch {
    return null;
  }
}

function finalizeLocalDebriefSession(sessionId, reason) {
  try {
    const snapshot = debriefContext.snapshot();
    if (!snapshot || snapshot.state !== "active") return false;
    const resolvedSessionId = sessionId ?? snapshot.sessionId;
    const resolvedReason = typeof reason === "string" && reason.trim()
      ? reason
      : "unknown";
    return debriefContext.finalizeSession(resolvedSessionId, {
      complete: resolvedReason === "stopped",
      reason: resolvedReason
    });
  } catch {
    return false;
  }
}

async function closeWindowSafely({ shouldQuit }) {
  const windowToClose = mainWindow;
  const debriefSessionId = getLocalDebriefSessionId();
  if (macCaptureAuthorization && !macCaptureAuthorization.used) revokeMacAudioCapture();
  if (windowToClose && !windowToClose.isDestroyed()) {
    await waitForRendererCloseReady(windowToClose);
  }
  revokeMacAudioCapture();
  macAudioHost?.abort("probe");

  return finalizeCloseLifecycle({
    stopBackend: async () => {
      try {
        await backend.stopSession();
      } finally {
        finalizeLocalDebriefSession(
          debriefSessionId,
          lastSessionStopReason ?? "application_closed"
        );
        endAssistSession(assistController?.getContextSnapshot()?.sessionId);
        // The renderer may be unresponsive or may have timed out before it
        // could update main-owned state. A reopened macOS window must start
        // from an unlocked lifecycle with no stale autosave ownership.
        meetingInProgress = false;
        activeAudioSources = null;
        successfulStop = false;
        lastSessionStopReason = null;
        transcriptFiles.resetCurrentAutoSavePath();
        runtimeLifecycle.finishCapture();
      }
    },
    shutdownBackend: () => backend.shutdown(),
    releaseWindow: () => {
      allowWindowClose = true;
      if (windowToClose && !windowToClose.isDestroyed()) windowToClose.destroy();
    },
    finishCleanly: () => {
      if (shouldQuit()) app.quit();
    },
    forceExit: (code) => app.exit(code)
  });
}

async function stopMeetingAfterRuntimeInterruption({ reason }) {
  revokeMacAudioCapture();
  const debriefSessionId = getLocalDebriefSessionId();
  // Mark the retained debrief incomplete before the backend's normal stop
  // event can label the same session complete.
  finalizeLocalDebriefSession(debriefSessionId, reason);
  await backend.stopSession();
}

async function clearInterruptedRuntimeState({ reason }) {
  const assistSessionId = assistController?.getContextSnapshot()?.sessionId;
  endAssistSession(assistSessionId);
  meetingInProgress = false;
  activeAudioSources = null;
  successfulStop = false;
  lastSessionStopReason = reason;
  transcriptFiles.resetCurrentAutoSavePath();
  overlayController?.setMeetingState("stopped");
  runtimeLifecycle.finishCapture();
}

function publishInterruptedRuntimeState() {
  trayController?.setState("error");
  overlayController?.setMeetingState("error");
}

function recoverMainRendererAfterInterruption() {
  if (quitRequested || allowWindowClose) return false;
  const failedWindow = mainWindow;
  if (!failedWindow || failedWindow.isDestroyed()) {
    showMainWindow();
    return true;
  }

  const contents = failedWindow.webContents;
  if (contents?.isDestroyed?.()) {
    if (!failedWindow.isDestroyed()) failedWindow.destroy();
    showMainWindow();
    return true;
  }

  if (failedWindow.isMinimized()) failedWindow.restore();
  failedWindow.show();
  if (typeof contents.reloadIgnoringCache === "function") contents.reloadIgnoringCache();
  else if (typeof contents.reload === "function") contents.reload();
  else return false;
  return true;
}

function recoverOverlayRendererAfterFailure(window) {
  if (!window || window.isDestroyed()) return false;
  const contents = window.webContents;
  if (!contents || contents.isDestroyed?.()) return false;
  if (typeof contents.reloadIgnoringCache === "function") contents.reloadIgnoringCache();
  else if (typeof contents.reload === "function") contents.reload();
  else void window.loadFile(rendererEntry);
  return true;
}

async function assertCurrentCaptureAttempt(token) {
  if (runtimeLifecycle.isCaptureAttemptCurrent(token)) return;
  await runtimeLifecycle.waitForIdle();
  throw new RuntimeLifecycleError(
    "capture_attempt_interrupted",
    "The meeting start was canceled after a system interruption."
  );
}

async function waitForRendererCloseReady(windowToClose) {
  await closeReadyGate.wait(() => {
    windowToClose.webContents.send("meeting:before-close");
  });
}

function isActiveSetupFrame(frame) {
  return Boolean(settingsWindow && !settingsWindow.isDestroyed() && settingsWindow.isVisible()
    && !settingsWindow.isMinimized() && !settingsAreLocked()
    && isExactRendererFrame(frame, settingsWindow.webContents.mainFrame, settingsRendererUrl));
}

function cancelSetupAudioProbe(window = settingsWindow) {
  if (window !== settingsWindow) return;
  macAudioHost?.abort("probe");
  if (setupAudioProbe.cancel()) {
    sendRenderer(window, "meeting:audio-probe-canceled");
    settingsChanged();
  }
}

function revokeMacAudioCapture() {
  macCaptureAuthorization = null;
  macAudioHost?.abort("meeting");
}

function sendMacAudioState(state) {
  if (!macCaptureAuthorization) return;
  sendRenderer(mainWindow, "meeting:audio-capture-state", { ...state, sessionId: macCaptureAuthorization.sessionId });
}

function configureMediaCapture() {
  const mac = process.platform === "darwin";
  if (mac) {
    macAudioHost = createMacAudioHost({
      BrowserWindow,
      audioSession: session.fromPartition("psiu-mac-audio", { cache: false }),
      entry: path.join(projectRoot, "desktop", "renderer", "mac-audio-host.html"),
      preload: path.join(projectRoot, "desktop", "preload", "mac-audio-host.cjs"),
      microphoneAllowed: () => microphoneAccessStatus(process.platform, systemPreferences) === "granted",
      onFailure: (track) => sendMacAudioState({
        type: "interruption", track, error: { code: "capture_failed", message: "Audio capture was interrupted. Start a new transcription." }
      })
    });
  }
  const appSession = session.defaultSession;
  appSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (!webContents || !isTrustedFileOrigin(requestingOrigin) || !details?.isMainFrame) return false;
    if (webContents === settingsWindow?.webContents) {
      return !mac && permission === "display-capture" && isActiveSetupFrame(webContents.mainFrame)
        && setupAudioProbe.canClaim(webContents.mainFrame, "system");
    }
    if (mac) return false;
    return hasCapturePermission({
      platform: process.platform,
      permission,
      details,
      systemPreferences,
      isTrusted: () => meetingInProgress && webContents === mainWindow?.webContents
        && !webContents.isDestroyed() && webContents.getURL() === rendererUrl
        && ((permission === "display-capture" && activeAudioSources?.system)
          || (permission === "media" && details.mediaType === "audio" && activeAudioSources?.microphone))
    });
  });
  appSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (!webContents) {
      callback(false);
      return;
    }
    const microphoneOnly = permission === "media" && details?.mediaTypes?.length === 1
      && details.mediaTypes[0] === "audio";
    const microphoneAllowed = () => process.platform !== "darwin"
      || microphoneAccessStatus(process.platform, systemPreferences) === "granted";
    if (webContents === settingsWindow?.webContents) {
      const frame = webContents.mainFrame;
      if (!isActiveSetupFrame(frame) || !isExactRendererPermissionRequest(details, settingsRendererUrl)) {
        callback(false);
        return;
      }
      callback((!mac && permission === "display-capture" && setupAudioProbe.canClaim(frame, "system"))
        || (microphoneOnly && microphoneAllowed() && setupAudioProbe.claim(frame, "microphone")));
      return;
    }
    const trusted = !mac && meetingInProgress && webContents === mainWindow?.webContents
      && !webContents.isDestroyed() && webContents.getURL() === rendererUrl
      && isTrustedRendererPermissionRequest(permission, details, rendererUrl);
    callback(Boolean(trusted && ((permission === "display-capture" && activeAudioSources?.system)
      || (microphoneOnly && activeAudioSources?.microphone && microphoneAllowed()))));
  });

  appSession.setDisplayMediaRequestHandler(async (request, callback) => {
    if (mac || !isTrustedFileOrigin(request.securityOrigin) || !request.audioRequested || !request.videoRequested
        || !supportsSystemAudio(process.platform, process.getSystemVersion())) {
      callback(null);
      return;
    }
    if (isActiveSetupFrame(request.frame)) {
      const approved = request.userGesture && getAudioSources().system && setupAudioProbe.claim(request.frame, "system");
      callback(approved ? { video: request.frame, audio: "loopback" } : null);
      return;
    }
    const activeSources = activeAudioSources;
    if (!meetingInProgress || !activeSources?.system || !isTrustedRendererFrame(request.frame)) {
      callback(null);
      return;
    }
    try {
      const sources = await desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: { width: 1, height: 1 },
        fetchWindowIcons: false
      });
      const primaryDisplayId = String(screen.getPrimaryDisplay().id);
      const source = sources.find((candidate) => candidate.display_id === primaryDisplayId) ?? sources[0];
      if (!source || !meetingInProgress || activeAudioSources !== activeSources || !isTrustedRendererFrame(request.frame)) {
        callback(null);
        return;
      }
      callback({ video: source, audio: "loopback" });
    } catch {
      callback(null);
    }
  // Electron 44's native picker returns only video, dropping the requested audio.
  }, { useSystemPicker: false });
}

function registerIpc() {
  // The Mac check records an earlier success. Native capture still checks current access.
  let audioCheckScope = `${process.platform}/${process.getSystemVersion()}`;
  if (process.platform !== "darwin") {
    const buildStamp = app.isPackaged ? statSync(app.getAppPath(), { throwIfNoEntry: false })?.mtimeMs : "development";
    audioCheckScope += `/${app.getVersion()}/${buildStamp}`;
  }
  audioChecks = settings.audioChecks?.scope === audioCheckScope ? settings.audioChecks
    : { scope: audioCheckScope, system: null, microphone: null };
  const checkedLegacyFrames = new WeakSet();

  ipcMain.handle("meeting:settings-show", (event, section, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length || (section !== null && !SETTINGS_SECTIONS.has(section))) {
      return { ok: false, error: "Choose a valid settings section." };
    }
    showSettingsWindow(section);
    return { ok: true };
  });
  ipcMain.handle("meeting:audio-sources-get", (event, ...args) => {
    if (!isTrustedPreferenceEvent(event) || args.length) return unauthorizedResult();
    return { ok: true, sources: getAudioSources() };
  });
  ipcMain.handle("meeting:audio-sources-set", async (event, value, ...args) => {
    if (!isTrustedPreferenceEvent(event) || args.length) return unauthorizedResult();
    if (settingsAreLocked() || setupAudioProbe.busy()) return settingsLockedResult();
    if (!value || typeof value !== "object" || Object.keys(value).length !== 2
      || typeof value.system !== "boolean" || typeof value.microphone !== "boolean") {
      return { ok: false, error: "Choose valid audio sources." };
    }
    pendingMeetingSettingsUpdates += 1;
    try {
      settings = await settingsStore.update({ audioSources: value });
      const sources = getAudioSources();
      sendRenderer(mainWindow, "meeting:audio-sources-changed", sources);
      sendRenderer(settingsWindow, "meeting:audio-sources-changed", sources);
      return { ok: true, sources };
    } catch {
      return { ok: false, error: "Audio sources could not be saved.", sources: getAudioSources() };
    } finally {
      pendingMeetingSettingsUpdates -= 1;
    }
  });
  ipcMain.handle("meeting:audio-permissions", async (event, ...args) => {
    if (!isTrustedPreferenceEvent(event) || args.length) return unauthorizedResult();
    const frame = event.senderFrame;
    if (audioChecks.system === null && !checkedLegacyFrames.has(frame) && !settingsAreLocked() && !setupAudioProbe.busy()) {
      const check = `(${readLegacySystemAudioCheck.toString()})(${JSON.stringify(audioChecks.scope)})`;
      const found = await frame.executeJavaScript(check).catch(() => false);
      if (!isTrustedPreferenceEvent(event) || event.senderFrame !== frame) return unauthorizedResult();
      if (!settingsAreLocked() && !setupAudioProbe.busy()) {
        checkedLegacyFrames.add(frame);
        if (found === true && audioChecks.system === null) await rememberAudioCheck("system", true);
      }
    }
    return {
      ok: true,
      microphone: microphoneAccessStatus(process.platform, systemPreferences),
      screen: screenAccessStatus(process.platform, systemPreferences),
      setupProbeBusy: setupAudioProbe.busy(),
      canRevealApp: process.platform === "darwin" && app.isPackaged,
      checks: audioChecks
    };
  });
  ipcMain.handle("meeting:audio-check-invalidate", async (event, source, ...args) => {
    if (!isTrustedIpcEvent(event) || args.length || !["system", "microphone"].includes(source)) {
      return unauthorizedResult();
    }
    await rememberAudioCheck(source, false);
    return { ok: true };
  });
  ipcMain.handle("meeting:audio-probe-begin", (event, source, ...args) => {
    if (!isTrustedSettingsEvent(event) || !isActiveSetupFrame(event.senderFrame) || args.length
      || !["system", "microphone"].includes(source) || !getAudioSources()[source]) return unauthorizedResult();
    if (pendingMeetingSettingsUpdates > 0) return { ok: false, error: "Wait for your settings to save." };
    const id = setupAudioProbe.begin(event.senderFrame, source);
    if (id === null) return { ok: false, error: "An audio check is already running." };
    settingsChanged();
    return { ok: true, id };
  });
  ipcMain.handle("meeting:audio-probe-system", async (event, id, ...args) => {
    const frame = event.senderFrame;
    if (!macAudioHost || !isTrustedSettingsEvent(event) || !isActiveSetupFrame(frame) || args.length
      || !Number.isSafeInteger(id) || !getAudioSources().system
      || !supportsSystemAudio(process.platform, process.getSystemVersion())
      || !setupAudioProbe.claim(frame, "system", id)) return unauthorizedResult();
    const enabled = () => isActiveSetupFrame(frame) && setupAudioProbe.isClaimed(frame, id);
    const result = await macAudioHost.probe(enabled);
    if (!enabled()) return { ok: false };
    await rememberAudioCheck("system", result?.ok === true);
    return result ?? { ok: false, name: "NotReadableError" };
  });
  ipcMain.handle("meeting:audio-probe-finish", async (event, id, outcome, ...args) => {
    if (!isTrustedSettingsEvent(event) || args.length || !Number.isSafeInteger(id)
      || (outcome !== undefined && outcome !== null && typeof outcome !== "boolean")) return unauthorizedResult();
    const probe = setupAudioProbe.finish(event.senderFrame, id);
    if (!probe) return { ok: false };
    if (macAudioHost && probe.source === "system") {
      macAudioHost.abort("probe");
      settingsChanged();
    } else if (!probe.canceled && (outcome === false || (outcome === true && probe.claimed))) {
      await rememberAudioCheck(probe.source, outcome);
    } else {
      settingsChanged();
    }
    return { ok: true, checks: audioChecks };
  });
  ipcMain.handle("meeting:request-microphone", async (event, id, ...args) => {
    if (!isTrustedSettingsEvent(event) || !isActiveSetupFrame(event.senderFrame) || args.length
      || process.platform !== "darwin" || !Number.isSafeInteger(id)
      || !setupAudioProbe.claim(event.senderFrame, "microphone", id)) return unauthorizedResult();
    const granted = await authorizeCapturePermission({
      platform: process.platform, permission: "media", details: { mediaTypes: ["audio"] },
      isTrusted: () => isTrustedSettingsEvent(event) && isActiveSetupFrame(event.senderFrame)
        && setupAudioProbe.isClaimed(event.senderFrame, id), systemPreferences
    });
    return { ok: true, granted };
  });
  ipcMain.handle("meeting:open-audio-settings", async (event, source, ...args) => {
    if (!isTrustedSettingsEvent(event) || args.length || settingsAreLocked()) return unauthorizedResult();
    const url = audioSettingsUrl(process.platform, source);
    if (!url) return { ok: false };
    try {
      await shell.openExternal(url);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });
  ipcMain.handle("meeting:reveal-app-for-permissions", (event, ...args) => {
    if (!isTrustedSettingsEvent(event) || args.length || settingsAreLocked()
      || process.platform !== "darwin" || !app.isPackaged) return unauthorizedResult();
    shell.showItemInFolder(path.resolve(process.execPath, "../../.."));
    return { ok: true };
  });
  ipcMain.handle("meeting:reopen-after-permissions", (event, ...args) => {
    if (!isTrustedSettingsEvent(event) || args.length || settingsAreLocked() || setupAudioProbe.busy()
      || process.platform !== "darwin" || !app.isPackaged) return unauthorizedResult();
    app.relaunch();
    requestApplicationQuit();
    return { ok: true };
  });
  ipcMain.handle("meeting:start", async (event, options, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    const ownerFrame = event.senderFrame;
    let startTransitionBegan = false;
    let captureAttempt = null;
    try {
      if (args.length !== 0) {
        throw Object.assign(new Error("The selected meeting assistance context is invalid."), {
          code: "invalid_context_selection"
        });
      }
      if (meetingInProgress) throw new Error("A transcription session is already active.");
      if (settingsAreLocked()) throw new Error("A transcription session is already changing state.");
      if (setupAudioProbe.busy()) {
        cancelSetupAudioProbe();
        return { ok: false, needsSetup: true, error: "Wait for the audio check to finish in Meeting setup." };
      }
      const sources = getAudioSources();
      const accessIssue = getStartAccessIssue(sources);
      if (accessIssue) return { ok: false, needsSetup: true, error: accessIssue };
      captureAttempt = runtimeLifecycle.beginExplicitCaptureAttempt();
      if (!modelCatalog) {
        runtimeLifecycle.failCaptureAttempt(captureAttempt);
        return modelCatalogUnavailableResult();
      }
      const setup = await backendSetup.check();
      if (setup.state !== "ready") {
        runtimeLifecycle.failCaptureAttempt(captureAttempt);
        return {
          ok: false,
          needsSetup: true,
          setupSection: "engine-settings-heading",
          error: "The local engine is not ready. Open Settings, complete the suggested setup, and check again."
        };
      }
      await assertCurrentCaptureAttempt(captureAttempt);
      const sessionContext = await resolveAssistSelection(settings.copilotContext).catch(() => null);
      const contextIssue = settings.providerMode === "chatgpt" ? getCopilotContextIssue(sessionContext) : null;
      const accountRevision = providerController?.chatGPTProvider.accountRevision;
      const provider = settings.providerMode === "chatgpt" && !isDevelopmentFakeAssistEnabled()
        ? await getRendererProviderStatus().catch(() => null) : null;
      await assertCurrentCaptureAttempt(captureAttempt);
      const currentAccessIssue = getStartAccessIssue(sources);
      const copilotIssue = getStartCopilotIssue(provider, contextIssue, accountRevision);
      if (currentAccessIssue || copilotIssue) {
        runtimeLifecycle.failCaptureAttempt(captureAttempt);
        return currentAccessIssue ? { ok: false, needsSetup: true, error: currentAccessIssue } : copilotIssue;
      }
      startTransitionBegan = true;
      trayController?.setState("preparing");
      overlayController?.setMeetingState("preparing");
      const engine = await backend.startSession(createBackendStartOptions(options, {
        userDataPath: app.getPath("userData"),
        catalog: modelCatalog
      }));
      await assertCurrentCaptureAttempt(captureAttempt);
      const finalAccessIssue = getStartAccessIssue(sources);
      const finalCopilotIssue = getStartCopilotIssue(provider, contextIssue, accountRevision);
      if (finalAccessIssue || finalCopilotIssue) {
        await backend.stopSession();
        await assertCurrentCaptureAttempt(captureAttempt);
        runtimeLifecycle.failCaptureAttempt(captureAttempt);
        trayController?.setState("idle");
        overlayController?.setMeetingState("ready");
        return finalAccessIssue ? { ok: false, needsSetup: true, error: finalAccessIssue } : finalCopilotIssue;
      }
      if (!runtimeLifecycle.completeCaptureAttempt(captureAttempt)) {
        throw new RuntimeLifecycleError(
          "capture_attempt_interrupted",
          "The meeting start was canceled after a system interruption."
        );
      }
      startLocalDebriefSession(engine.session_id);
      activeAudioSources = sources;
      meetingInProgress = true;
      if (macAudioHost && !quitRequested && event.senderFrame === ownerFrame && isTrustedIpcEvent(event)) {
        macCaptureAuthorization = { sessionId: engine.session_id, ownerFrame, sources, used: false };
      }
      overlayController?.beginSession(engine.session_id);
      startAssistSession(engine.session_id, sessionContext);
      successfulStop = false;
      lastSessionStopReason = null;
      transcriptFiles.resetCurrentAutoSavePath();
      return { ok: true, engine, sources };
    } catch (error) {
      runtimeLifecycle.failCaptureAttempt(captureAttempt);
      if (startTransitionBegan) {
        trayController?.setState("error");
        overlayController?.setMeetingState("error");
      }
      const contextError = typeof error?.code === "string"
        && (error.code.startsWith("context_pack_")
          || error.code.startsWith("meeting_profile_")
          || error.code === "invalid_meeting_profile"
          || error.code === "invalid_context_selection"
          || error.code === "invalid_context");
      return {
        ok: false,
        error: contextError
          ? contextPackPublicError(error)
          : publicError(error, "The local transcription engine could not start.")
      };
    }
  });

  ipcMain.handle("meeting:audio-capture-start", async (event, sessionId, ...args) => {
    if (!macAudioHost || !isTrustedIpcEvent(event) || args.length || typeof sessionId !== "string" || quitRequested) {
      return unauthorizedResult();
    }
    const authorization = macCaptureAuthorization;
    if (!authorization || authorization.used || authorization.sessionId !== sessionId
      || authorization.ownerFrame !== event.senderFrame || runtimeLifecycle.isInterruptionLatched()) return unauthorizedResult();
    authorization.used = true;
    return await macAudioHost.start(authorization.sources, () => macCaptureAuthorization === authorization
      && meetingInProgress && isTrustedIpcEvent(event) && event.senderFrame === authorization.ownerFrame) ?? { ok: false };
  });
  ipcMain.handle("meeting:audio-capture-stop", async (event, sessionId, ...args) => {
    if (!macAudioHost || !isTrustedIpcEvent(event) || args.length || typeof sessionId !== "string") return unauthorizedResult();
    const authorization = macCaptureAuthorization;
    if (!authorization) return { ok: true };
    if (authorization.sessionId !== sessionId || authorization.ownerFrame !== event.senderFrame) return unauthorizedResult();
    if (!authorization.used) {
      revokeMacAudioCapture();
      return { ok: true };
    }
    try {
      return { ok: await macAudioHost.stop() };
    } finally {
      if (macCaptureAuthorization === authorization) revokeMacAudioCapture();
    }
  });
  ipcMain.on("meeting:audio-capture-state", (event, state) => {
    if (!macAudioHost?.acceptsMeetingEvent(event) || !meetingInProgress) return;
    if (state?.type === "activity" && typeof state.active === "boolean") {
      sendMacAudioState({ type: "activity", active: state.active });
      return;
    }
    const { track } = state ?? {};
    if (!["system", "microphone"].includes(track) || !activeAudioSources?.[track]) return;
    if (state.type === "source" && ["requesting", "capturing", "stopped", "error"].includes(state.state)
      && typeof state.message === "string" && state.message.length <= 512) {
      sendMacAudioState({ type: "source", track, state: state.state, message: state.message });
    } else if (state.type === "interruption" && typeof state.error?.code === "string" && state.error.code.length <= 80
      && typeof state.error.message === "string" && state.error.message.length <= 512) {
      const { code, message } = state.error;
      sendMacAudioState({ type: "interruption", track, error: { code, message } });
    }
  });
  ipcMain.handle("meeting:audio", async (event, packet) => {
    if (!(macAudioHost ? macAudioHost.acceptsMeetingEvent(event) : isTrustedIpcEvent(event))) return unauthorizedResult();
    if (!meetingInProgress || !["system", "microphone"].includes(packet?.track) || !activeAudioSources?.[packet.track]) {
      return { ok: false, error: "That audio source was not selected for this meeting." };
    }
    try {
      await backend.sendAudio(packet);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: publicError(error, "An audio block could not be processed.") };
    }
  });

  ipcMain.handle("meeting:cancel-start", async (event) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    const startupPending = runtimeLifecycle.isCaptureAttemptPending();
    if (startupPending) runtimeLifecycle.finishCapture();
    revokeMacAudioCapture();
    try {
      if (startupPending && backend.sessionState === "ready") {
        await backend.stopSession();
        return { ok: true, canceled: true };
      }
      return { ok: true, canceled: (await backend.cancelStart()) || startupPending };
    } catch (error) {
      return { ok: false, error: publicError(error, "The local model startup could not be canceled normally.") };
    }
  });

  ipcMain.handle("meeting:stop", async (event) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (runtimeLifecycle.isCaptureAttemptPending()) runtimeLifecycle.finishCapture();
    revokeMacAudioCapture();
    cancelWorkspaceAssist();
    const debriefSessionId = getLocalDebriefSessionId();
    try {
      const hadMeeting = meetingInProgress;
      await backend.stopSession();
      finalizeLocalDebriefSession(
        debriefSessionId,
        lastSessionStopReason ?? "unknown"
      );
      endAssistSession(assistController?.getContextSnapshot()?.sessionId);
      meetingInProgress = false;
      activeAudioSources = null;
      runtimeLifecycle.finishCapture();
      successfulStop = hadMeeting && lastSessionStopReason === "stopped";
      overlayController?.setMeetingState("stopped");
      return {
        ok: true,
        successful: successfulStop,
        reason: lastSessionStopReason,
        message: successfulStop ? null : incompleteStopMessage(lastSessionStopReason)
      };
    } catch (error) {
      // BackendController tears down an ambiguous sidecar before rejecting. Keep
      // the desktop state retryable even when finalization itself failed.
      finalizeLocalDebriefSession(
        debriefSessionId,
        lastSessionStopReason ?? "stop_failed"
      );
      meetingInProgress = false;
      activeAudioSources = null;
      runtimeLifecycle.finishCapture();
      successfulStop = false;
      overlayController?.setMeetingState("error");
      endAssistSession(assistController?.getContextSnapshot()?.sessionId);
      return { ok: false, error: publicError(error, "The transcript could not be finalized normally.") };
    }
  });

  ipcMain.handle("meeting:debrief-generate", (event, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidDebriefRequestResult();
    try {
      const snapshot = debriefContext.snapshot();
      if (!snapshot) {
        return { ok: false, error: "No meeting debrief context is available yet." };
      }
      if (snapshot.state === "active") {
        return { ok: false, error: "Stop transcription before generating the local meeting debrief." };
      }
      const debrief = extractLocalDebrief(snapshot, { includeCoaching: true });
      return { ok: true, debrief: sanitizeRendererDebrief(debrief) };
    } catch {
      return { ok: false, error: "The local meeting debrief could not be generated." };
    }
  });

  ipcMain.handle("meeting:debrief-copy", (event, markdown, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidDebriefRequestResult();
    try {
      clipboard.writeText(validateDebriefMarkdown(markdown));
      return { ok: true };
    } catch (error) {
      return debriefMarkdownErrorResult(error, "The meeting debrief could not be copied.");
    }
  });

  ipcMain.handle("meeting:debrief-save", async (event, markdown, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidDebriefRequestResult();
    try {
      const validatedMarkdown = validateDebriefMarkdown(markdown);
      const suggestedName = buildDebriefFileName();
      const defaultPath = settings.transcriptDirectory
        ? path.join(settings.transcriptDirectory, suggestedName)
        : suggestedName;
      const result = await dialog.showSaveDialog(mainWindow, {
        title: "Save Meeting debrief",
        defaultPath,
        filters: [{ name: "Markdown", extensions: ["md"] }],
        properties: ["createDirectory", "showOverwriteConfirmation"]
      });
      if (result.canceled || !result.filePath) return { ok: true, canceled: true };
      const saved = await transcriptFiles.saveManual({
        filePath: result.filePath,
        markdown: validatedMarkdown
      });
      return { ok: true, canceled: false, fileName: saved.fileName };
    } catch (error) {
      return debriefMarkdownErrorResult(
        error,
        "The meeting debrief could not be saved. Choose another location and try again."
      );
    }
  });

  ipcMain.handle("meeting:debrief-clear", (event, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidDebriefRequestResult();
    if (debriefContext.snapshot()?.state === "active") {
      return { ok: false, error: "Stop transcription before deleting retained debrief data." };
    }
    debriefContext.clear();
    return { ok: true };
  });

  ipcMain.handle("meeting:copy", (event, markdown) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    try {
      clipboard.writeText(validateFinalMarkdown(markdown));
      return { ok: true };
    } catch (error) {
      return transcriptErrorResult(error, "The finalized transcript could not be copied.");
    }
  });

  ipcMain.handle("meeting:save", async (event, markdown) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    try {
      validateFinalMarkdown(markdown);
      const suggestedName = buildTranscriptFileName();
      const defaultPath = settings.transcriptDirectory
        ? path.join(settings.transcriptDirectory, suggestedName)
        : suggestedName;
      const result = await dialog.showSaveDialog(mainWindow, {
        title: "Save transcript copy",
        defaultPath,
        filters: [{ name: "Markdown", extensions: ["md"] }],
        properties: ["createDirectory", "showOverwriteConfirmation"]
      });
      if (result.canceled || !result.filePath) return { ok: true, canceled: true };
      const saved = await transcriptFiles.saveManual({ filePath: result.filePath, markdown });
      return { ok: true, canceled: false, fileName: saved.fileName };
    } catch (error) {
      return transcriptErrorResult(error, "The transcript copy could not be saved. Choose another location and try again.");
    }
  });

  ipcMain.handle("meeting:autosave", async (event, markdown) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (!successfulStop) {
      return { ok: false, error: "Automatic saving is available only after a successful stop." };
    }
    if (!settings.autoSave || !settings.transcriptDirectory) return { ok: true, skipped: true };
    try {
      const saved = await transcriptFiles.autoSave({
        directory: settings.transcriptDirectory,
        markdown
      });
      return { ok: true, skipped: false, ...saved };
    } catch (error) {
      return transcriptErrorResult(error, "The transcript could not be saved automatically.");
    }
  });

  ipcMain.handle("meeting:refresh-autosave", async (event, markdown) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (!successfulStop || !transcriptFiles.getCurrentAutoSavePath()) {
      return { ok: true, skipped: true };
    }
    try {
      const saved = await transcriptFiles.refreshAutoSave(markdown);
      return { ok: true, skipped: false, ...saved };
    } catch (error) {
      return transcriptErrorResult(error, "The saved transcript could not be refreshed after the speaker rename.");
    }
  });

  ipcMain.handle("meeting:settings-get", async (event) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (!modelCatalog) return modelCatalogUnavailableResult();
    return {
      ok: true,
      settings: await getRendererSettings(),
      locked: settingsAreLocked(),
      catalog: modelCatalog.getRendererDto()
    };
  });

  ipcMain.handle("meeting:settings-update", async (event, patch) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    let disabledShortcut = false;
    let changesMeetingSetup = false;
    try {
      if (!modelCatalog || !settingsStore) return modelCatalogUnavailableResult();
      const safePatch = validateRendererSettingsPatch(patch, { catalog: modelCatalog });
      const revokeShortcut = Object.keys(safePatch).length === 1 && safePatch.screenshotShortcutApproval === null;
      if (settingsAreLocked() && !revokeShortcut) return settingsLockedResult();
      changesMeetingSetup = !revokeShortcut;
      if (changesMeetingSetup) pendingMeetingSettingsUpdates += 1;
      const shortcutRevision = Object.hasOwn(safePatch, "screenshotShortcutApproval")
        ? ++screenshotShortcutPreferenceRevision : null;
      if (safePatch.screenshotShortcutApproval === null) {
        disabledShortcut = true;
        disableScreenshotShortcut();
      }
      if (safePatch.providerModel != null) {
        const provider = await getRendererProviderStatus();
        if (!provider.catalog.chatGPTModels.some(({ id }) => id === safePatch.providerModel)) {
          return { ok: false, error: "That ChatGPT model is unavailable on the connected account." };
        }
      }
      if (safePatch.copilotContext) {
        const context = await resolveAssistSelection(safePatch.copilotContext);
        const issue = getCopilotContextIssue(context);
        if (issue) return { ok: false, error: describeCopilotContextIssue(issue) };
      }
      if (settingsAreLocked() && !revokeShortcut) return settingsLockedResult();
      const { launchAtStartup, ...persistedPatch } = safePatch;
      if (Object.hasOwn(safePatch, "launchAtStartup")) {
        startupService.setEnabled(launchAtStartup);
      }
      if (Object.keys(persistedPatch).length > 0) {
        settings = await settingsStore.update(persistedPatch);
      }
      if (shortcutRevision === screenshotShortcutPreferenceRevision
        && safePatch.screenshotShortcutApproval === PROVIDER_DISCLOSURE_VERSION) screenshotShortcutEnabled = true;
      providerController?.configure({ mode: settings.providerMode, model: settings.providerModel });
      void refreshOverlayProviderState();
      settingsChanged();
      return { ok: true, settings: await getRendererSettings() };
    } catch (error) {
      if (disabledShortcut) {
        settingsChanged();
        return {
          ok: false,
          error: "The screenshot shortcut is off for this run. The preference could not be saved.",
          settings: await getRendererSettings()
        };
      }
      return { ok: false, error: publicError(error, "Settings could not be saved.") };
    } finally {
      if (changesMeetingSetup) pendingMeetingSettingsUpdates -= 1;
    }
  });

  ipcMain.handle("meeting:settings-choose-directory", async (event) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (settingsAreLocked()) return settingsLockedResult();
    try {
      if (!modelCatalog || !settingsStore) return modelCatalogUnavailableResult();
      const window = event.sender === settingsWindow?.webContents ? settingsWindow : mainWindow;
      const result = await dialog.showOpenDialog(window, {
        title: "Choose transcript folder",
        properties: ["openDirectory", "createDirectory"]
      });
      if (result.canceled || result.filePaths.length !== 1) {
        return { ok: true, canceled: true, settings: await getRendererSettings() };
      }
      settings = await settingsStore.update({
        transcriptDirectory: result.filePaths[0],
        autoSave: true
      });
      settingsChanged();
      return { ok: true, canceled: false, settings: await getRendererSettings() };
    } catch (error) {
      return { ok: false, error: publicError(error, "The transcript folder could not be selected.") };
    }
  });

  ipcMain.handle("meeting:settings-clear-directory", async (event) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (settingsAreLocked()) return settingsLockedResult();
    try {
      if (!modelCatalog || !settingsStore) return modelCatalogUnavailableResult();
      settings = await settingsStore.update({ transcriptDirectory: null, autoSave: false });
      settingsChanged();
      return { ok: true, settings: await getRendererSettings() };
    } catch (error) {
      return { ok: false, error: publicError(error, "The transcript folder setting could not be cleared.") };
    }
  });

  ipcMain.handle("meeting:provider-status", async (event) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    try {
      return { ok: true, provider: await getRendererProviderStatus() };
    } catch {
      return { ok: false, error: "ChatGPT connection status could not be checked." };
    }
  });

  ipcMain.handle("meeting:provider-connect", async (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return providerUnavailableResult();
    if (settingsAreLocked()) return settingsLockedResult();
    try {
      if (!providerController) return providerUnavailableResult();
      const login = await providerController.connectAccount();
      try {
        await shell.openExternal(login.authUrl);
      } catch {
        await providerController.cancelLogin();
        return { ok: false, error: "The secure ChatGPT sign-in page could not be opened." };
      }
      const provider = await getRendererProviderStatus();
      overlayController?.setProviderStatus(provider);
      return { ok: true, provider };
    } catch (error) {
      return { ok: false, error: providerPublicError(error) };
    }
  });

  ipcMain.handle("meeting:provider-login-cancel", async (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return providerUnavailableResult();
    try {
      if (!providerController) return providerUnavailableResult();
      await providerController.cancelLogin();
      return { ok: true, provider: await getRendererProviderStatus() };
    } catch (error) {
      return { ok: false, error: providerPublicError(error) };
    }
  });

  ipcMain.handle("meeting:provider-disconnect", async (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return providerUnavailableResult();
    if (!providerController || !settingsStore) return providerUnavailableResult();
    screenshotShortcutPreferenceRevision += 1;
    disableScreenshotShortcut();
    cancelWorkspaceAssist();
    let disconnectError = null;
    try {
      await providerController.disconnectAccount();
    } catch (error) {
      disconnectError = error;
    }
    providerController.setMode("off");
    const off = { providerMode: "off", screenshotShortcutApproval: null };
    const runtimeOffSettings = { ...settings, ...off };
    let settingsError = false;
    try {
      settings = await settingsStore.update(off);
    } catch {
      settings = runtimeOffSettings;
      settingsError = true;
    }
    const rendererStatus = await getRendererProviderStatus().catch(() => null);
    overlayController?.setProviderStatus(rendererStatus ?? { mode: "off" });
    settingsChanged();
    const safeState = {
      settings: await getRendererSettings(),
      provider: rendererStatus
    };
    if (disconnectError) {
      return {
        ok: false,
        error: settingsError
          ? "AI assistance is Off for this session, but ChatGPT sign-out could not be confirmed and the Off preference could not be saved. Restart the app and retry Sign out."
          : "AI assistance is Off, but ChatGPT sign-out could not be confirmed. Retry Sign out.",
        ...safeState
      };
    }
    if (settingsError) {
      return {
        ok: false,
        error: "ChatGPT was disconnected and assistance is Off for this session, but the Off preference could not be saved. Restart the app and verify Settings.",
        ...safeState
      };
    }
    if (!rendererStatus) {
      return {
        ok: false,
        error: "ChatGPT was disconnected and assistance is Off, but connection status could not be refreshed.",
        ...safeState
      };
    }
    return {
      ok: true,
      ...safeState
    };
  });

  ipcMain.handle("meeting:provider-open-link", async (event, linkId) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    try {
      await shell.openExternal(resolveProviderExternalLink(linkId));
      return { ok: true };
    } catch {
      return { ok: false, error: "The provider information page could not be opened." };
    }
  });

  ipcMain.handle("meeting:assist-library", async (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidAssistRequestResult();
    try {
      return { ok: true, library: await getRendererAssistLibrary() };
    } catch (error) {
      return { ok: false, error: contextPackPublicError(error) };
    }
  });

  ipcMain.handle("meeting:context-pack-create", async (event, value, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidAssistRequestResult();
    if (settingsAreLocked()) return settingsLockedResult();
    try {
      if (!contextPackStore) throw Object.assign(new Error(), { code: "secure_storage_unavailable" });
      await contextPackStore.create(value);
      settingsChanged();
      return { ok: true, library: await getRendererAssistLibrary() };
    } catch (error) {
      return { ok: false, error: contextPackPublicError(error) };
    }
  });

  ipcMain.handle("meeting:context-pack-update", async (event, value, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidAssistRequestResult();
    if (settingsAreLocked()) return settingsLockedResult();
    try {
      if (!contextPackStore) throw Object.assign(new Error(), { code: "secure_storage_unavailable" });
      await contextPackStore.update(value);
      settingsChanged();
      return { ok: true, library: await getRendererAssistLibrary() };
    } catch (error) {
      return { ok: false, error: contextPackPublicError(error) };
    }
  });

  ipcMain.handle("meeting:context-pack-delete", async (event, value, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidAssistRequestResult();
    if (settingsAreLocked()) return settingsLockedResult();
    try {
      if (!contextPackStore) throw Object.assign(new Error(), { code: "secure_storage_unavailable" });
      await contextPackStore.delete(value);
      settingsChanged();
      return { ok: true, library: await getRendererAssistLibrary() };
    } catch (error) {
      return { ok: false, error: contextPackPublicError(error) };
    }
  });

  ipcMain.handle("meeting:assist-status", async (event, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidAssistRequestResult();
    try {
      const assist = await getRendererAssistStatus();
      overlayController?.setProviderStatus(assist.provider);
      return { ok: true, assist };
    } catch {
      return { ok: false, error: "Meeting assistance status could not be checked." };
    }
  });

  ipcMain.handle("meeting:assist-context", (event, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidAssistRequestResult();
    return {
      ok: true,
      context: buildRendererAssistContext(assistController?.freezeContextForRequest() ?? null)
    };
  });

  ipcMain.handle("meeting:assist-request", async (event, value, cancelGeneration, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidAssistRequestResult();
    try {
      return await requestWorkspaceAssist(event, value, { cancelGeneration });
    } catch (error) {
      return { ok: false, error: assistRequestError(error) };
    }
  });

  ipcMain.handle("meeting:assist-cancel", (event, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidAssistRequestResult();
    const canceled = cancelWorkspaceAssist();
    return { ok: true, canceled, cancelGeneration: assistCancelGeneration };
  });

  ipcMain.handle("meeting:assist-screenshot", async (event, value, cancelGeneration, ticketId, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length) return invalidAssistRequestResult();
    try {
      const result = await requestWorkspaceAssist(event, value, { cancelGeneration, screenshot: true, ticketId });
      const failed = (!result.ok && !result.canceled) || result.result?.status === "error";
      if (failed && isTrustedIpcEvent(event) && overlayController) {
        overlayController.setCompact(false);
        if (!overlayController.getStatus().overlay.visible) overlayController.show({ focus: false });
      }
      return result;
    } catch (error) {
      return { ok: false, error: assistRequestError(error) };
    }
  });

  ipcMain.handle("meeting:overlay-status", (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    if (!overlayController) return overlayUnavailableResult();
    return { ok: true, status: windowPreferenceStatus(overlayController.getStatus()) };
  });

  ipcMain.handle("meeting:overlay-show", (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length > 1 || (args.length === 1 && args[0] !== "audio")) return invalidOverlayRequestResult();
    if (!overlayController) return overlayUnavailableResult();
    if (event.sender === settingsWindow?.webContents) settingsWindow.hide();
    showMainWindow();
    return { ok: true, status: windowPreferenceStatus(overlayController.getStatus()) };
  });

  ipcMain.handle("meeting:overlay-hide", (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    if (!overlayController) return overlayUnavailableResult();
    return { ok: true, status: windowPreferenceStatus(overlayController.hide()) };
  });

  ipcMain.handle("meeting:overlay-compact-toggle", (event, ...args) => {
    if (!isTrustedIpcEvent(event)) return unauthorizedResult();
    if (args.length) return invalidOverlayRequestResult();
    if (!overlayController) return overlayUnavailableResult();
    return { ok: true, status: windowPreferenceStatus(overlayController.toggleCompact()) };
  });

  ipcMain.handle("meeting:overlay-settings-update", async (event, value, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0 || !overlayController) {
      return overlayController ? invalidOverlayRequestResult() : overlayUnavailableResult();
    }
    try {
      return { ok: true, status: windowPreferenceStatus(await overlayController.updateSettings(value)) };
    } catch (error) {
      return overlayErrorResult(error);
    }
  });

  ipcMain.handle("meeting:overlay-private-acknowledge", (event, value, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0 || !overlayController) {
      return overlayController ? invalidOverlayRequestResult() : overlayUnavailableResult();
    }
    try {
      return { ok: true, ...overlayController.acknowledgePrivateMode(value) };
    } catch (error) {
      return overlayErrorResult(error);
    }
  });

  ipcMain.handle("meeting:overlay-reset", async (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    if (!overlayController) return overlayUnavailableResult();
    try {
      return { ok: true, status: windowPreferenceStatus(await overlayController.reset()) };
    } catch (error) {
      return overlayErrorResult(error);
    }
  });

  ipcMain.handle("meeting:overlay-shortcuts-retry", (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    if (!shortcutRegistry) return overlayUnavailableResult();
    return { ok: true, status: updateShortcutStatus(shortcutRegistry.retryUnavailable()) };
  });

  ipcMain.handle("meeting:overlay-shortcuts-reset", (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    if (!shortcutRegistry) return overlayUnavailableResult();
    return { ok: true, status: updateShortcutStatus(shortcutRegistry.reset()) };
  });

  ipcMain.handle("meeting:overlay-click-through-toggle", (event, ...args) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    if (!overlayController) return overlayUnavailableResult();
    try {
      return { ok: true, status: windowPreferenceStatus(overlayController.toggleClickThrough()) };
    } catch (error) {
      return overlayErrorResult(error);
    }
  });

  ipcMain.handle("overlay:status", (event, ...args) => {
    if (!isTrustedOverlayIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    return { ok: true, status: overlayController.getStatus() };
  });

  ipcMain.handle("overlay:show-workspace", (event, ...args) => {
    if (!isTrustedOverlayIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    return { ok: true, ...overlayController.showMainWorkspace() };
  });

  ipcMain.handle("overlay:focus-assist", (event, ...args) => {
    if (!isTrustedOverlayIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    return { ok: true, ...overlayController.focusMainAssist() };
  });

  ipcMain.handle("overlay:hide", (event, ...args) => {
    if (!isTrustedOverlayIpcEvent(event)) return unauthorizedResult();
    if (args.length !== 0) return invalidOverlayRequestResult();
    return { ok: true, status: overlayController.hide() };
  });

  ipcMain.handle("meeting:platform", (event) => {
    if (!isTrustedPreferenceEvent(event)) {
      return { platform: "unknown", systemAudioSupported: false, systemAudioRequirement: "Invalid local renderer." };
    }
    const systemVersion = process.getSystemVersion();
    const systemAudioSupported = supportsSystemAudio(process.platform, systemVersion);
    return {
      platform: process.platform,
      systemAudioSupported,
      startupSupported: startupService?.supported === true,
      trayLocation: process.platform === "darwin" ? "menu bar" : "notification area",
      systemAudioRequirement: !systemAudioSupported
        ? process.platform === "darwin"
          ? "Meeting audio requires macOS 15 or later."
          : "Meeting audio is available on Windows and macOS."
        : null
    };
  });

  ipcMain.handle("meeting:engine-prerequisites", async (event) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    const setup = await backendSetup.check({ force: true });
    return {
      ok: true,
      setup: {
        state: setup.state,
        python: {
          version: setup.pythonVersion,
          minimum: "3.12",
          supportedSeries: "3.12.x"
        },
        components: { ...setup.components },
        sourceSetupAvailable: !app.isPackaged,
        platform: process.platform
      }
    };
  });

  ipcMain.handle("meeting:open-python-download", async (event) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    try {
      await shell.openExternal(PYTHON_DOWNLOAD_URL);
      return { ok: true };
    } catch {
      return { ok: false, error: "The official Python download page could not be opened." };
    }
  });

  ipcMain.handle("meeting:copy-bootstrap-command", (event) => {
    if (!isTrustedPreferenceEvent(event)) return unauthorizedResult();
    if (app.isPackaged) {
      return { ok: false, error: "The source bootstrap command is not available in this installed build." };
    }
    clipboard.writeText(BOOTSTRAP_COMMAND);
    return { ok: true };
  });

  ipcMain.on("meeting:close-ready", (event) => {
    if (isTrustedIpcEvent(event)) closeReadyGate.notify();
  });

  ipcMain.on("meeting:tray-state", (event, value) => {
    if (!isTrustedIpcEvent(event)) return;
    const trayState = validateTrayStateDto(value);
    if (!trayState) return;
    const state = runtimeLifecycle.isInterruptionLatched() ? "error" : trayState.state;
    trayController?.setState(state);
    const overlayState = state === "idle" ? "ready" : state;
    overlayController?.setMeetingState(overlayState);
  });
}

async function getRendererSettings() {
  const { audioChecks: _audioChecks, ...preferences } = settings;
  const copilotContextUnavailable = preferences.copilotContext === UNAVAILABLE_COPILOT_CONTEXT;
  const copilotContext = copilotContextUnavailable ? null : preferences.copilotContext;
  const copilotContextIssue = copilotContext
    ? getCopilotContextIssue(await resolveAssistSelection(copilotContext).catch(() => null)) : null;
  return {
    ...preferences,
    copilotContext,
    copilotContextUnavailable,
    copilotContextIssue,
    screenshotShortcutEnabled,
    launchAtStartup: startupService?.isEnabled() === true
  };
}

function getAudioSources() {
  const available = supportsSystemAudio(process.platform, process.getSystemVersion());
  return {
    system: available && (settings.audioSources?.system ?? true),
    microphone: settings.audioSources?.microphone ?? true
  };
}

async function rememberAudioCheck(source, value) {
  audioChecks = { ...audioChecks, [source]: value };
  // A write failure leaves the result available for this launch.
  await settingsStore?.update({ audioChecks }).catch(() => {});
  settingsChanged();
}

function getStartAccessIssue(sources) {
  if (pendingMeetingSettingsUpdates > 0) return "Wait for the changes to save in Meeting setup.";
  if (!sources.system && !sources.microphone) return "Choose an audio source in Meeting setup.";
  if (sources.system && audioChecks.system !== true) return "Check meeting audio in Meeting setup before starting.";
  if (sources.microphone) {
    const microphone = microphoneAccessStatus(process.platform, systemPreferences);
    if (["denied", "restricted"].includes(microphone) || (process.platform === "darwin" && microphone !== "granted")) {
      return "Allow microphone access in Meeting setup before starting.";
    }
    if (audioChecks.microphone === false || (microphone !== "granted" && audioChecks.microphone !== true)) {
      return "Check the microphone in Meeting setup before starting.";
    }
  }
  if (settings.providerMode === "chatgpt" && settings.copilotScreenshots
    && screenAccessStatus(process.platform, systemPreferences) !== "granted") {
    return "Allow Screen Recording or turn off screenshots in Meeting setup before starting.";
  }
  return null;
}

function getCopilotContextIssue(sessionContext) {
  if (!sessionContext) return "unavailable";
  try {
    buildProviderContextPreview(Object.freeze({
      sessionId: "meeting-setup",
      revision: 0,
      transcriptChars: 0,
      segments: Object.freeze([]),
      ...sessionContext
    }));
    return null;
  } catch (error) {
    return error?.code === "provider_context_too_large" ? "too_large" : "unavailable";
  }
}

function describeCopilotContextIssue(issue) {
  return issue === "too_large"
    ? "Copilot context is too large. Remove a pack or reset to General."
    : "Saved context changed. Reselect the available packs or reset to General.";
}

function getStartCopilotIssue(provider, contextIssue, accountRevision) {
  if (settings.providerMode !== "chatgpt") return null;
  let error;
  let setupSection = "provider-settings-heading";
  if (!isDevelopmentFakeAssistEnabled() && (provider?.mode !== "chatgpt" || provider.configured !== true
    || provider.authState !== "signed_in" || provider.runtimeState !== "ready"
    || accountRevision !== providerController?.chatGPTProvider.accountRevision)) {
    error = "Connect ChatGPT and choose an available model, or turn off Copilot in Meeting setup.";
  } else if (contextIssue) {
    error = describeCopilotContextIssue(contextIssue);
    setupSection = "copilot-context-settings-heading";
  } else if (!isDevelopmentFakeAssistEnabled() && settings.copilotScreenshots && provider.model?.supportsImages !== true) {
    error = "Choose a model with image support or turn off screenshots in Meeting setup.";
  }
  return error ? { ok: false, needsSetup: true, error, setupSection } : null;
}

async function getRendererProviderStatus() {
  if (!providerController) throw new Error("provider_unavailable");
  const status = await providerController.getStatus();
  if (!["signed_out", "signed_in", "wrong_method", "unavailable", "sign_out_failed"].includes(status.authState)
    || !["ready", "unavailable"].includes(status.runtimeState)) {
    throw new Error("provider_status_invalid");
  }
  return {
    mode: status.mode,
    model: status.model,
    configured: status.configured,
    removable: status.removable,
    authState: status.authState,
    runtimeState: status.runtimeState,
    runtimeVersion: status.runtimeVersion,
    loginPending: status.loginPending,
    loginFailed: status.loginFailed,
    planType: status.planType,
    inFlight: status.inFlight,
    catalog: {
      modes: status.catalog.modes,
      chatGPTModels: status.catalog.chatGPTModels
    },
    disclosure: status.disclosure
  };
}

async function getRendererAssistStatus() {
  const fakeAssistEnabled = isDevelopmentFakeAssistEnabled();
  const hostedProvider = fakeAssistEnabled ? null : await getRendererProviderStatus();
  // Capture the context only after the awaited provider read. JavaScript then
  // assembles one coherent session/revision/provider DTO without a transition
  // interleaving between the snapshot and return value.
  const snapshot = assistController?.getContextSnapshot() ?? null;
  const requestSnapshot = assistController?.getRequestContextSnapshot() ?? null;
  const provider = fakeAssistEnabled
    ? {
        mode: "chatgpt",
        model: { id: "development-fake", label: "Development fake", isDefault: true, supportsImages: true },
        configured: true,
        removable: false,
        authState: "signed_in",
        runtimeState: "ready",
        runtimeVersion: "development-fake",
        loginPending: false,
        loginFailed: false,
        planType: "unknown",
        inFlight: assistController?.inFlight !== null,
        disclosure: PROVIDER_DISCLOSURE,
        fake: true
      }
    : {
        ...hostedProvider,
        inFlight: assistController?.inFlight !== null,
        fake: false
      };
  return {
    sessionId: snapshot?.sessionId ?? null,
    cancelGeneration: assistCancelGeneration,
    contextRevision: snapshot?.revision ?? 0,
    contextSummary: buildAssistContextSummary(snapshot),
    sessionContext: assistController?.getSessionContextSummary() ?? null,
    requestPreview: buildRendererRequestPreview(requestSnapshot),
    provider
  };
}

function buildAssistContextSummary(snapshot) {
  if (!snapshot || snapshot.segments.length === 0) return null;
  return Object.freeze({
    segmentCount: snapshot.segments.length,
    transcriptChars: snapshot.transcriptChars,
    startMs: snapshot.segments[0]?.start_ms ?? null,
    endMs: snapshot.segments.at(-1)?.end_ms ?? null
  });
}

const unavailableCopilotContext = "Saved Copilot context changed. Review it in Settings before the next meeting.";

function buildRendererRequestPreview(snapshot) {
  if (!snapshot) return null;
  if (assistContextUnavailable) return { blocked: true, reason: unavailableCopilotContext };
  try {
    return buildProviderContextPreview(snapshot);
  } catch (error) {
    if (error?.code === "provider_context_too_large") {
      return Object.freeze({ blocked: true, reason: "The selected meeting context is too large to send safely." });
    }
    return Object.freeze({ blocked: true, reason: "The selected meeting context could not be prepared." });
  }
}

function buildRendererAssistContext(snapshot) {
  if (!snapshot) return null;
  return Object.freeze({
    sessionId: snapshot.sessionId,
    revision: snapshot.revision,
    transcriptChars: snapshot.transcriptChars,
    segments: snapshot.segments,
    sessionContext: assistController?.getSessionContextSummary() ?? null,
    requestPreview: buildRendererRequestPreview(snapshot)
  });
}

async function getRendererAssistLibrary() {
  const profiles = getMeetingProfileCatalogDto();
  if (!contextPackStore) {
    return Object.freeze({
      profiles,
      secureStorageAvailable: false,
      contextPacksAvailable: false,
      contextPacks: Object.freeze([])
    });
  }
  const secureStorageAvailable = await contextPackStore.encryptionAvailable();
  if (!secureStorageAvailable) {
    return Object.freeze({
      profiles,
      secureStorageAvailable: false,
      contextPacksAvailable: false,
      contextPacks: Object.freeze([])
    });
  }
  try {
    return Object.freeze({
      profiles,
      secureStorageAvailable: true,
      contextPacksAvailable: true,
      contextPacks: await contextPackStore.list()
    });
  } catch {
    // Private context is optional. Keep the immutable profile catalog and local
    // transcription usable, while leaving the unreadable store untouched and
    // disabling every pack mutation in the renderer.
    return Object.freeze({
      profiles,
      secureStorageAvailable: true,
      contextPacksAvailable: false,
      contextPacks: Object.freeze([])
    });
  }
}

async function resolveAssistSelection(value) {
  const input = value ?? {
    profile: { profileId: DEFAULT_MEETING_PROFILE_ID, profileVersion: 1 },
    contextPacks: []
  };
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw Object.assign(new Error("The selected meeting assistance context is invalid."), {
      code: "invalid_context_selection"
    });
  }
  const keys = Object.keys(input).sort();
  if (keys.length !== 2 || keys[0] !== "contextPacks" || keys[1] !== "profile") {
    throw Object.assign(new Error("The selected meeting assistance context is invalid."), {
      code: "invalid_context_selection"
    });
  }
  const selection = normalizeMeetingProfileSelection(input.profile);
  if (!Array.isArray(input.contextPacks)) {
    throw Object.assign(new Error("The selected meeting assistance context is invalid."), {
      code: "invalid_context_selection"
    });
  }
  const profile = getMeetingProfile(selection.profileId, selection.profileVersion);
  const contextPacks = input.contextPacks.length === 0
    ? Object.freeze([])
    : await contextPackStore?.resolveSelection(input.contextPacks);
  if (!contextPacks) {
    throw new Error("Secure meeting-context storage is unavailable on this computer.");
  }
  return createAssistSessionContext({ profile, contextPacks });
}

function contextPackPublicError(error) {
  const messages = new Map([
    ["invalid_meeting_profile", "The selected meeting profile is invalid."],
    ["meeting_profile_not_found", "The selected meeting profile is unavailable."],
    ["meeting_profile_version_mismatch", "The selected meeting profile version is unavailable."],
    ["secure_storage_unavailable", "Secure meeting-context storage is unavailable on this computer."],
    ["invalid_context_pack", "The meeting context pack is invalid."],
    ["invalid_context_selection", "The selected meeting context is invalid."],
    ["context_pack_limit_exceeded", "Saved meeting context exceeds the local storage limit."],
    ["context_pack_not_found", "The selected meeting context pack no longer exists."],
    ["context_pack_revision_conflict", "The meeting context pack changed. Review the latest version before continuing."],
    ["context_pack_corrupt", "Saved meeting context is invalid and was not changed."],
    ["context_pack_decryption_failed", "Saved meeting context could not be unlocked."],
    ["context_pack_read_failed", "Saved meeting context could not be read."],
    ["context_pack_write_failed", "Meeting context could not be stored securely."],
    ["context_pack_encryption_failed", "Meeting context could not be encrypted."]
  ]);
  return messages.get(error?.code) ?? "Meeting context could not be changed.";
}

function isTrustedRendererFrame(frame) {
  return Boolean(
    mainWindow
      && !mainWindow.isDestroyed()
      && isExactRendererFrame(frame, mainWindow.webContents.mainFrame, rendererUrl)
  );
}

function isTrustedIpcEvent(event) {
  return Boolean(
    mainWindow
      && !mainWindow.isDestroyed()
      && isExactRendererIpcEvent(event, mainWindow.webContents, rendererUrl)
  );
}

function isTrustedPreferenceEvent(event) {
  return isTrustedIpcEvent(event) || isTrustedSettingsEvent(event);
}

function isTrustedSettingsEvent(event) {
  return Boolean(
    settingsWindow
      && !settingsWindow.isDestroyed()
      && isExactRendererIpcEvent(event, settingsWindow.webContents, settingsRendererUrl)
  );
}

function isTrustedOverlayIpcEvent(event) {
  return overlayController?.isTrustedEvent(event) === true;
}

function settingsAreLocked() {
  return meetingInProgress
    || runtimeLifecycle.isCaptureAttemptPending()
    || ["starting", "stopping"].includes(backend.sessionState);
}

function settingsLockedResult() {
  return { ok: false, error: "Stop the meeting before changing settings." };
}

function modelCatalogUnavailableResult() {
  return { ok: false, error: "Model catalog unavailable." };
}

function providerUnavailableResult() {
  return { ok: false, error: "ChatGPT assistance settings are unavailable." };
}

function providerPublicError(error) {
  const messages = new Map([
    ["chatgpt_login_failed", "ChatGPT sign-in could not start. Try again."],
    ["chatgpt_already_connected", "ChatGPT is already connected."],
    ["chatgpt_wrong_login_method", "Sign out of the existing Codex account before connecting ChatGPT."],
    ["chatgpt_logout_failed", "ChatGPT sign-out could not be completed. Try again."],
    ["app_server_unavailable", "The ChatGPT assistance runtime is unavailable. Reinstall the app if this continues."],
    ["app_server_timeout", "The ChatGPT assistance runtime did not respond in time."],
    ["app_server_protocol_error", "The ChatGPT assistance runtime returned an invalid response."],
    ["provider_protocol_error", "ChatGPT sign-in returned an invalid response."]
  ]);
  return messages.get(error?.code) ?? "ChatGPT connection settings could not be updated.";
}

function assistRequestError(error) {
  const messages = new Map([
    ["assist_session_inactive", "Start a meeting before requesting assistance."],
    ["assist_busy", "Wait for the current assistance request to finish canceling."],
    ["assist_context_not_frozen", "Finalized context could not be frozen for this request."],
    ["assist_context_empty", "Wait for finalized transcript text before requesting assistance."],
    ["invalid_assist_request", "Enter a valid assistance question."],
    ["unexpected_assist_field", "The assistance request contains an unsupported field."],
    ["invalid_question", "Enter a valid assistance question."],
    ["question_too_large", "The assistance question is too long."]
  ]);
  return messages.get(error?.code) ?? "Assistance could not be started. Local transcription continues normally.";
}

function sanitizeRendererDebrief(value) {
  return {
    schemaVersion: value.schemaVersion,
    state: value.state,
    message: value.message,
    sessionId: value.sessionId,
    contextRevision: value.contextRevision,
    complete: value.complete,
    reason: value.reason,
    coverage: value.coverage ? { ...value.coverage } : null,
    sections: Object.fromEntries(DEBRIEF_SECTION_IDS.map((sectionId) => [
      sectionId,
      {
        state: value.sections[sectionId].state,
        truncated: value.sections[sectionId].truncated,
        items: value.sections[sectionId].items.map((item) => ({
          id: item.id,
          text: item.text,
          sources: item.sources.map((source) => ({
            segment_id: source.segment_id,
            start_ms: source.start_ms,
            end_ms: source.end_ms
          })),
          provenance: item.provenance,
          edited: item.edited,
          ...(sectionId === "actions"
            ? {
                owner: { state: item.owner.state, value: item.owner.value },
                due: { state: item.due.state, value: item.due.value }
              }
            : {})
        }))
      }
    ]))
  };
}

function validateDebriefMarkdown(markdown) {
  return validateFinalMarkdown(markdown, MAX_DEBRIEF_MARKDOWN_BYTES);
}

function buildDebriefFileName(date = new Date()) {
  const timestamp = date.toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace("T", "-")
    .replaceAll(":", "-")
    .replace(/Z$/, "");
  return `Meeting debrief-${timestamp}.md`;
}

function invalidDebriefRequestResult() {
  return { ok: false, error: "The meeting debrief request contains an unsupported field." };
}

function debriefMarkdownErrorResult(error, fallback) {
  if (error instanceof TranscriptFileError) {
    if (error.code === "invalid_transcript") {
      return { ok: false, error: "The meeting debrief content is invalid." };
    }
    if (error.code === "transcript_too_large") {
      return { ok: false, error: "The meeting debrief is too large to copy or save safely." };
    }
  }
  return { ok: false, error: fallback };
}

function invalidAssistRequestResult() {
  return { ok: false, error: "The assistance request contains an unsupported field." };
}

function invalidOverlayRequestResult() {
  return { ok: false, error: "The companion request contains an unsupported field." };
}

function overlayUnavailableResult() {
  return { ok: false, error: "The companion overlay is unavailable." };
}

function overlayErrorResult(error) {
  const messages = new Map([
    ["overlay_acknowledgement_required", "Review and acknowledge the private-mode disclosure before enabling it."],
    ["overlay_disclosure_mismatch", "Review and acknowledge the current private-mode disclosure before continuing."],
    ["overlay_recovery_unavailable", "Click-through requires the Show or hide overlay recovery shortcut."]
  ]);
  const known = error instanceof OverlayControllerError ? messages.get(error.code) : null;
  return { ok: false, error: known ?? "The companion setting could not be changed." };
}

function transcriptErrorResult(error, fallback) {
  const message = error instanceof TranscriptFileError
    ? error.publicMessage
    : publicError(error, fallback);
  return { ok: false, error: message };
}

function unauthorizedResult() {
  return { ok: false, error: "Unauthorized local request." };
}

function publicError(error, fallback) {
  if (!(error instanceof Error)) return fallback;
  return PUBLIC_ERROR_MESSAGES.has(error.message) ? error.message : fallback;
}

function incompleteStopMessage(reason) {
  if (reason === "final_inference_failed") {
    return "At least one final segment could not be transcribed. Automatic saving was skipped. Review the visible text; Save copy exports completed segments only.";
  }
  if (reason === "inference_backpressure") {
    return "The local transcription buffer filled before finalization. Automatic saving was skipped. Review the visible text; Save copy exports completed segments only.";
  }
  return "The transcript did not finalize completely. Automatic saving was skipped. Review the visible text; Save copy exports completed segments only.";
}

// An upgrade keeps the same local models, settings, authentication and private context.
// Respect explicitly selected profiles, including isolated test and preview windows.
const appData = app.getPath("appData");
const defaultProfile = path.join(appData, "psiu");
function hasMeetingData(directory) {
  return ["settings.json", "models", "meeting-context-packs.json", "chatgpt-codex", "overlay-settings.json"]
    .some((entry) => existsSync(path.join(directory, entry)));
}

if (app.getPath("userData") === defaultProfile && !app.commandLine.hasSwitch("user-data-dir")
    && !hasMeetingData(defaultProfile)) {
  const previousNames = app.isPackaged
    ? ["Meeting Transcriber", "meeting-transcriber-desktop"]
    : ["meeting-transcriber-desktop", "Meeting Transcriber"];
  const previousName = previousNames.find((name) => hasMeetingData(path.join(appData, name)));
  if (previousName) {
    // Electron initializes its macOS Safe Storage service using the app name.
    // Retain the old keychain identity while the native service starts.
    if (process.platform === "darwin") app.setName(previousName);
    const previousProfile = path.join(appData, previousName);
    app.setPath("userData", previousProfile);
    app.setPath("sessionData", previousProfile);
  }
}
nativeTheme.themeSource = "dark";

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => showSettingsWindow());

  app.whenReady().then(async () => {
    app.setName("psiu");
    if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(applicationIcon);
    if (process.platform === "win32") app.setAppUserModelId("com.luchdom.meetingtranscriber");
    runtimeLifecycle.bindPowerMonitor(powerMonitor);
    startupService = createStartupService({
      electronApp: app,
      platform: process.platform,
      isPackaged: app.isPackaged
    });
    if (startupService.wasOpenedAtLogin()) hideNextWindowOnReady = true;
    try {
      modelCatalog = await loadModelCatalog({ manifestPath: modelManifestPath });
    } catch {
      modelCatalog = null;
    }
    if (modelCatalog) {
      settingsStore = createSettingsStore({
        userDataPath: app.getPath("userData"),
        catalog: modelCatalog
      });
      try {
        settings = await settingsStore.load();
        screenshotShortcutEnabled = settings.screenshotShortcutApproval === PROVIDER_DISCLOSURE_VERSION;
      } catch {
        settings = { ...DEFAULT_SETTINGS };
      }
    }
    try {
      createAssistLibraryBoundary();
    } catch {
      // Private context is optional. The renderer reports secure storage as
      // unavailable while transcription and profile-only assistance continue.
      contextPackStore = null;
    }
    try {
      createProviderBoundary();
    } catch {
      // Hosted assistance is optional and must never prevent the local
      // transcription application from starting.
      providerController = null;
    }
    try {
      createAssistBoundary();
    } catch {
      // Assistance, including its development fake, is optional and must not
      // prevent local transcription from starting.
      assistController = null;
    }
    registerIpc();
    configureMediaCapture();
    createApplicationTray();
    try {
      await createOverlayBoundary();
      registerOverlayDisplayRecovery();
    } catch {
      overlayController?.destroy();
      overlayController = null;
      overlaySettingsStore = null;
    }
    try {
      createShortcutBoundary();
    } catch {
      shortcutRegistry?.destroy();
      shortcutRegistry = null;
    }
    desktopBootstrapReady = true;
    createSettingsWindow();
    app.on("activate", () => {
      if (!mainWindow?.isVisible()) showSettingsWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (quitRequested || process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", (event) => {
    quitRequested = true;
    cancelWorkspaceAssist();
    if (!mainWindow || allowWindowClose) return;
    event.preventDefault();
    void closeCoordinator.request({ quit: true });
  });

  app.on("will-quit", () => {
    revokeMacAudioCapture();
    macAudioHost?.abort("probe");
    runtimeLifecycle.destroy();
    unregisterOverlayDisplayRecovery();
    shortcutRegistry?.destroy();
    shortcutRegistry = null;
    assistController?.cancel("session_reset");
    providerController?.destroy();
    providerController = null;
    overlayController?.destroy();
    overlayController = null;
    trayController?.destroy();
    trayController = null;
  });
}

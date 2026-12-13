const { contextBridge, ipcRenderer } = require("electron");

function on(channel, listener) {
  const wrapped = (_event, value) => listener(value);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

const TRAY_ACTIONS = new Set(["focus-start", "stop"]);
const PROVIDER_LINKS = new Set(["privacy", "data-controls", "usage"]);

contextBridge.exposeInMainWorld("meeting", Object.freeze({
  start: (options) => ipcRenderer.invoke("meeting:start", options),
  startAudioCapture: (sessionId) => ipcRenderer.invoke("meeting:audio-capture-start", sessionId),
  stopAudioCapture: (sessionId) => ipcRenderer.invoke("meeting:audio-capture-stop", sessionId),
  sendAudio: ({ track, startMs, endMs, pcm }) => {
    const bytes = pcm instanceof Uint8Array ? pcm : new Uint8Array(pcm);
    const isolated = bytes.slice();
    return ipcRenderer.invoke("meeting:audio", { track, startMs, endMs, pcm: isolated });
  },
  cancelStart: () => ipcRenderer.invoke("meeting:cancel-start"),
  stop: () => ipcRenderer.invoke("meeting:stop"),
  generateLocalDebrief: () => ipcRenderer.invoke("meeting:debrief-generate"),
  copyDebrief: (markdown) => ipcRenderer.invoke("meeting:debrief-copy", markdown),
  saveDebrief: (markdown) => ipcRenderer.invoke("meeting:debrief-save", markdown),
  clearLocalDebrief: () => ipcRenderer.invoke("meeting:debrief-clear"),
  copy: (markdown) => ipcRenderer.invoke("meeting:copy", markdown),
  saveCopy: (markdown) => ipcRenderer.invoke("meeting:save", markdown),
  autoSave: (markdown) => ipcRenderer.invoke("meeting:autosave", markdown),
  refreshAutoSave: (markdown) => ipcRenderer.invoke("meeting:refresh-autosave", markdown),
  getSettings: () => ipcRenderer.invoke("meeting:settings-get"),
  openSettings: (section = null) => ipcRenderer.invoke("meeting:settings-show", section),
  updateSettings: (patch) => ipcRenderer.invoke("meeting:settings-update", patch),
  getAudioSources: () => ipcRenderer.invoke("meeting:audio-sources-get"),
  setAudioSources: (sources) => ipcRenderer.invoke("meeting:audio-sources-set", sources),
  chooseTranscriptFolder: () => ipcRenderer.invoke("meeting:settings-choose-directory"),
  clearTranscriptFolder: () => ipcRenderer.invoke("meeting:settings-clear-directory"),
  getProviderStatus: () => ipcRenderer.invoke("meeting:provider-status"),
  connectChatGPT: () => ipcRenderer.invoke("meeting:provider-connect"),
  cancelChatGPTLogin: () => ipcRenderer.invoke("meeting:provider-login-cancel"),
  disconnectChatGPT: () => ipcRenderer.invoke("meeting:provider-disconnect"),
  openProviderLink: (linkId) => PROVIDER_LINKS.has(linkId)
    ? ipcRenderer.invoke("meeting:provider-open-link", linkId)
    : Promise.resolve({ ok: false, error: "Invalid provider link." }),
  getAssistLibrary: () => ipcRenderer.invoke("meeting:assist-library"),
  createContextPack: ({ kind, name, content }) => ipcRenderer.invoke(
    "meeting:context-pack-create",
    { kind, name, content }
  ),
  updateContextPack: ({ id, revision, kind, name, content }) => ipcRenderer.invoke(
    "meeting:context-pack-update",
    { id, revision, kind, name, content }
  ),
  deleteContextPack: ({ id, revision }) => ipcRenderer.invoke(
    "meeting:context-pack-delete",
    { id, revision }
  ),
  getAssistStatus: () => ipcRenderer.invoke("meeting:assist-status"),
  getAssistContext: () => ipcRenderer.invoke("meeting:assist-context"),
  requestAssist: ({ question }, cancelGeneration) => ipcRenderer.invoke("meeting:assist-request", { question }, cancelGeneration),
  requestScreenshotAssist: ({ question }, cancelGeneration, ticket) => ipcRenderer.invoke(
    "meeting:assist-screenshot", { question }, cancelGeneration, ticket
  ),
  cancelAssist: () => ipcRenderer.invoke("meeting:assist-cancel"),
  getOverlayStatus: () => ipcRenderer.invoke("meeting:overlay-status"),
  showOverlay: (intent) => intent === undefined
    ? ipcRenderer.invoke("meeting:overlay-show")
    : ipcRenderer.invoke("meeting:overlay-show", intent),
  hideOverlay: () => ipcRenderer.invoke("meeting:overlay-hide"),
  toggleCompact: () => ipcRenderer.invoke("meeting:overlay-compact-toggle"),
  updateOverlaySettings: (patch) => ipcRenderer.invoke("meeting:overlay-settings-update", patch),
  acknowledgeOverlayPrivateMode: ({ version }) => ipcRenderer.invoke(
    "meeting:overlay-private-acknowledge",
    { acknowledged: true, version }
  ),
  resetOverlay: () => ipcRenderer.invoke("meeting:overlay-reset"),
  retryOverlayShortcuts: () => ipcRenderer.invoke("meeting:overlay-shortcuts-retry"),
  resetOverlayShortcuts: () => ipcRenderer.invoke("meeting:overlay-shortcuts-reset"),
  toggleOverlayClickThrough: () => ipcRenderer.invoke("meeting:overlay-click-through-toggle"),
  getPlatform: () => ipcRenderer.invoke("meeting:platform"),
  getAudioPermissionStatus: () => ipcRenderer.invoke("meeting:audio-permissions"),
  invalidateAudioCheck: (source) => ipcRenderer.invoke("meeting:audio-check-invalidate", source),
  beginAudioProbe: (source) => ipcRenderer.invoke("meeting:audio-probe-begin", source),
  checkSystemAudio: (id) => navigator.userActivation.isActive
    ? ipcRenderer.invoke("meeting:audio-probe-system", id)
    : Promise.resolve({ ok: false, name: "NotAllowedError" }),
  finishAudioProbe: (id, outcome = null) => ipcRenderer.invoke("meeting:audio-probe-finish", id, outcome),
  requestMicrophoneAccess: (id) => ipcRenderer.invoke("meeting:request-microphone", id),
  openAudioSettings: (source) => ipcRenderer.invoke("meeting:open-audio-settings", source),
  revealAppForPermissions: () => ipcRenderer.invoke("meeting:reveal-app-for-permissions"),
  reopenAfterPermissions: () => ipcRenderer.invoke("meeting:reopen-after-permissions"),
  getEnginePrerequisites: () => ipcRenderer.invoke("meeting:engine-prerequisites"),
  openPythonDownloadPage: () => ipcRenderer.invoke("meeting:open-python-download"),
  copyBootstrapCommand: () => ipcRenderer.invoke("meeting:copy-bootstrap-command"),
  reportTrayState: ({ state }) => ipcRenderer.send("meeting:tray-state", { state }),
  onTrayAction: (listener) => on("meeting:tray-action", (action) => {
    if (TRAY_ACTIONS.has(action)) listener(action);
  }),
  onBackendEvent: (listener) => on("meeting:backend-event", listener),
  onProviderStatusChanged: (listener) => on("meeting:provider-status-changed", listener),
  onAssistEvent: (listener) => on("meeting:assist-event", listener),
  onAssistShortcut: (listener) => on("meeting:assist-shortcut", () => listener()),
  onAssistCancelShortcut: (listener) => on("meeting:assist-cancel-shortcut", listener),
  onScreenshotShortcut: (listener) => on("meeting:assist-screenshot-shortcut", listener),
  onScreenshotReceived: (listener) => on("meeting:assist-screenshot-received", listener),
  onSettingsSection: (listener) => on("meeting:settings-section", listener),
  onSettingsRefresh: (listener) => on("meeting:settings-refresh", () => listener()),
  onAudioSources: (listener) => on("meeting:audio-sources-changed", listener),
  onAudioProbeCanceled: (listener) => on("meeting:audio-probe-canceled", () => listener()),
  onAudioCaptureState: (listener) => on("meeting:audio-capture-state", listener),
  onAssistPrefill: (listener) => on("meeting:assist-prefill", (value) => listener(value)),
  onOverlayStatus: (listener) => on("meeting:overlay-status", listener),
  onBeforeClose: (listener) => on("meeting:before-close", listener),
  notifyCloseReady: () => ipcRenderer.send("meeting:close-ready")
}));

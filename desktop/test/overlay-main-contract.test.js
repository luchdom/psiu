import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { getWindowCloseAction } from "../main/close-lifecycle.js";
import { isExactRendererIpcEvent } from "../main/platform.js";

test("main ingests Assist first, relays finalized data to the overlay, then finalizes before renderer relay", async () => {
  const main = await read("../main/index.js");
  const events = sliceBetween(main, 'backend.on("event"', "function createSettingsWindow");
  assert.equal(
    events.indexOf('if (event.type === "final_segment") assistController?.ingest(event)')
      < events.indexOf("overlayController?.ingestBackendEvent(event)"),
    true
  );
  assert.equal(
    events.indexOf("overlayController?.ingestBackendEvent(event)")
      < events.indexOf('if (event.type === "session_stopped") endAssistSession'),
    true
  );
  assert.equal(
    events.indexOf('if (event.type === "session_stopped") endAssistSession')
      < events.indexOf('webContents.send("meeting:backend-event"'),
    true
  );
});

test("meeting lifecycle updates overlay state without changing its visibility", async () => {
  const main = await read("../main/index.js");
  const start = sliceBetween(main, 'ipcMain.handle("meeting:start"', 'ipcMain.handle("meeting:audio"');
  assert.match(start, /overlayController\?\.setMeetingState\("preparing"\)/);
  assert.match(start, /overlayController\?\.beginSession\(engine\.session_id\)/);
  assert.doesNotMatch(start, /overlayController\?\.(?:show|toggleVisibility)/);

  const tray = sliceBetween(
    main,
    'ipcMain.on("meeting:tray-state"',
    "async function getRendererSettings"
  );
  assert.match(tray, /runtimeLifecycle\.isInterruptionLatched\(\)/);
  assert.match(tray, /overlayController\?\.setMeetingState\(overlayState\)/);
  assert.doesNotMatch(tray, /reveal|overlayController\?\.(?:show|toggleVisibility)/);
});

test("shortcut registry replaces the direct one-off global shortcut and remains independently recoverable", async () => {
  const main = await read("../main/index.js");
  assert.match(main, /createShortcutRegistry\(\{/);
  for (const action of [
    "showHide", "focusAssist", "cancelAssist", "opacityUp", "opacityDown", "toggleClickThrough",
    "compactOverlay", "screenshotAssist"
  ]) assert.match(main, new RegExp(`${action}:`));
  assert.match(main, /shortcutRegistry\.retryUnavailable\(\)/);
  assert.match(main, /shortcutRegistry\.reset\(\)/);
  assert.match(main, /shortcutRegistry\?\.destroy\(\)/);
  assert.doesNotMatch(main, /globalShortcut\.register\("CommandOrControl\+Shift\+A"/);
  assert.doesNotMatch(main, /globalShortcut\.unregister\("CommandOrControl\+Shift\+A"/);
});

test("the live workspace loads inside the overlay and Settings opens its own surface", async () => {
  const [main, preload, html, styles] = await Promise.all([
    read("../main/index.js"),
    read("../preload/index.cjs"),
    read("../renderer/index.html"),
    read("../renderer/styles.css")
  ]);
  const workspace = sliceBetween(main, "async function createOverlayBoundary", "function createShortcutBoundary");
  assert.match(workspace, /BrowserWindow: RuntimeAwareOverlayWindow/);
  assert.match(workspace, /rendererEntry,\s*rendererUrl,\s*preloadEntry,/);
  assert.match(workspace, /mainWindow = window;\s*runtimeLifecycle\.bindMainWindow\(window\)/);
  const preferences = sliceBetween(main, "function createSettingsWindow", "function showSettingsWindow");
  assert.match(preferences, /window\.loadFile\(rendererEntry, \{ query: \{ surface: "settings" \} \}\)/);
  assert.doesNotMatch(preferences, /bindMainWindow/);

  for (const method of [
    "openSettings",
    "showOverlay",
    "hideOverlay",
    "toggleCompact",
    "onScreenshotReceived",
    "requestScreenshotAssist",
    "onScreenshotShortcut",
    "onOverlayStatus"
  ]) assert.match(preload, new RegExp("\\b" + method + ":"));
  assert.match(html, /id="workspace-shell"/);
  assert.match(html, /aria-label="Transcription controls"/);
  assert.match(html, /id="workspace-panel-copilot"/);
  assert.match(html, /id="workspace-panel-context"/);
  assert.match(styles, /\[data-surface="settings"\] #workspace-shell,[^}]*display:\s*none/s);
  assert.doesNotMatch(html, /ChatGPT assistance uses meeting data only after explicit approval/);
});

test("Settings cannot invoke capture, transcript, or provider-send IPC", async () => {
  const fixture = await createIpcFixture();
  const denied = [
    "meeting:start",
    "meeting:audio-capture-start",
    "meeting:audio-capture-stop",
    "meeting:audio",
    "meeting:stop",
    "meeting:copy",
    "meeting:save",
    "meeting:autosave",
    "meeting:debrief-generate",
    "meeting:assist-status",
    "meeting:assist-context",
    "meeting:assist-request",
    "meeting:assist-screenshot",
    "meeting:assist-cancel"
  ];

  for (const channel of denied) {
    const handler = fixture.handlers.get(channel);
    assert.equal(typeof handler, "function", channel);
    const result = await handler(fixture.settingsEvent, { question: "forged input" });
    assert.equal(result, fixture.unauthorized, channel);

    const spoofedFrame = { sender: fixture.settingsEvent.sender, senderFrame: fixture.workspaceEvent.senderFrame };
    assert.equal(await handler(spoofedFrame), fixture.unauthorized, channel);
  }
  const requestMicrophone = fixture.handlers.get("meeting:request-microphone");
  assert.equal(await requestMicrophone(fixture.settingsEvent), fixture.unauthorized);
  assert.equal(await requestMicrophone(fixture.workspaceEvent, 1), fixture.unauthorized);
  fixture.listeners.get("meeting:close-ready")(fixture.settingsEvent);
  fixture.listeners.get("meeting:tray-state")(fixture.settingsEvent, { state: "idle" });
  assert.equal(fixture.captureNotifications(), 0);
  fixture.listeners.get("meeting:close-ready")(fixture.workspaceEvent);
  assert.equal(fixture.captureNotifications(), 1);
});

test("Settings receives only window preferences from both overlay queries and updates", async () => {
  const fixture = await createIpcFixture();
  const response = await fixture.handlers.get("meeting:overlay-status")(fixture.settingsEvent);
  assert.equal(response.ok, true);
  assert.deepEqual(Object.keys(response.status).sort(), fixture.preferenceKeys);

  const accepted = await fixture.handlers.get("meeting:overlay-settings-update")(fixture.settingsEvent, { opacity: 0.8 });
  assert.equal(accepted.ok, true);
  assert.deepEqual(Object.keys(accepted.status).sort(), fixture.preferenceKeys);

  const stranger = { sender: fixture.settingsEvent.sender, senderFrame: { url: fixture.settingsEvent.senderFrame.url } };
  assert.equal(await fixture.handlers.get("meeting:overlay-status")(stranger), fixture.unauthorized);

  fixture.sendOverlayStatus();
  const [workspaceMessage] = fixture.workspaceMessages;
  const [settingsMessage] = fixture.settingsMessages;
  assert.equal(workspaceMessage[0], "meeting:overlay-status");
  assert.equal(workspaceMessage[1].meeting.segments[0].text, "fixture transcript");
  assert.equal(settingsMessage[0], "meeting:overlay-status");
  assert.deepEqual(Object.keys(settingsMessage[1]).sort(), fixture.preferenceKeys);
});

test("closing Settings hides it while capture is active even with the overlay hidden", async () => {
  const main = await read("../main/index.js");
  let appQuitCalls = 0;
  let backendLocked = true;
  let settingsHidden = 0;
  const createSettingsWindow = runInNewContext(
    sliceBetween(main, "function createSettingsWindow", "function showSettingsWindow") + "\ncreateSettingsWindow",
    {
      settingsWindow: null,
      mainWindow: { isVisible: () => false },
      hideNextWindowOnReady: false,
      pendingSettingsSection: null,
      allowWindowClose: false,
      quitRequested: false,
      process: { platform: "darwin" },
      app: { isPackaged: true },
      applicationIcon: "",
      preloadEntry: "/fixture/preload.cjs",
      rendererEntry: "/fixture/index.html",
      settingsAreLocked: () => backendLocked,
      settings: { closeBehavior: "quit" },
      getWindowCloseAction,
      requestApplicationQuit: () => { appQuitCalls += 1; },
      BrowserWindow: class extends EventEmitter {
        webContents = new EventEmitter();
        constructor() {
          super();
          this.webContents.setWindowOpenHandler = () => {};
        }
        loadFile() {}
        hide() { settingsHidden += 1; }
      }
    }
  );
  const settings = createSettingsWindow();
  const close = { preventDefault() {} };
  settings.emit("close", close);
  assert.equal(settingsHidden, 1);
  assert.equal(appQuitCalls, 0);

  backendLocked = false;
  settings.emit("close", close);
  assert.equal(appQuitCalls, 1);
});

async function read(relativePath) {
  return readFile(new URL(relativePath, import.meta.url), "utf8");
}

function sliceBetween(value, start, end) {
  const startIndex = value.indexOf(start);
  const endIndex = value.indexOf(end, startIndex + start.length);
  assert.notEqual(startIndex, -1, "missing source marker: " + start);
  assert.notEqual(endIndex, -1, "missing source marker: " + end);
  return value.slice(startIndex, endIndex);
}

async function createIpcFixture() {
  const main = await read("../main/index.js");
  const handlers = new Map();
  const listeners = new Map();
  const workspaceMessages = [];
  const settingsMessages = [];
  const rendererUrl = "file:///fixture/index.html";
  const settingsRendererUrl = rendererUrl + "?surface=settings";
  const unauthorized = Object.freeze({ ok: false });
  const status = Object.freeze({
    version: 1,
    overlay: { mode: "private", opacity: 0.8 },
    settings: { opacity: 0.8 },
    disclosure: { version: "fixture" },
    shortcuts: { shortcuts: [] },
    meeting: { segments: [{ text: "fixture transcript" }] },
    assist: { suggestion: { text: "fixture suggestion" } },
    provider: { mode: "chatgpt" }
  });
  const makeWindow = (url, messages) => ({
    isDestroyed: () => false,
    webContents: {
      mainFrame: { url },
      isLoadingMainFrame: () => false,
      send: (...args) => messages.push(args)
    }
  });
  const mainWindow = makeWindow(rendererUrl, workspaceMessages);
  const settingsWindow = makeWindow(settingsRendererUrl, settingsMessages);
  let captureNotificationCount = 0;
  const register = sliceBetween(main, "function registerIpc", "async function getRendererSettings");
  const authorize = sliceBetween(main, "function isTrustedIpcEvent", "function settingsAreLocked");
  const delivery = sliceBetween(main, "function sendOverlayStatusToWorkspace", "function settingsChanged");
  const send = sliceBetween(main, "function sendRenderer", "function showMainWindow");
  const sendOverlayStatus = runInNewContext(
    [register, authorize, delivery, send, "registerIpc();", "sendOverlayStatusToWorkspace"].join("\n"),
    {
      ipcMain: {
        handle: (channel, handler) => handlers.set(channel, handler),
        on: (channel, handler) => listeners.set(channel, handler)
      },
      mainWindow,
      settingsWindow,
      settings: {},
      audioChecks: null,
      macAudioHost: null,
      rendererUrl,
      settingsRendererUrl,
      isExactRendererIpcEvent,
      isActiveSetupFrame: () => true,
      unauthorizedResult: () => unauthorized,
      process: { platform: "darwin", getSystemVersion: () => "26.0.0" },
      overlayController: {
        getStatus: () => status,
        updateSettings: async () => status
      },
      closeReadyGate: { notify: () => { captureNotificationCount += 1; } }
    }
  );
  const ipcEvent = (window) => ({ sender: window.webContents, senderFrame: window.webContents.mainFrame });
  return {
    handlers,
    listeners,
    settingsEvent: ipcEvent(settingsWindow),
    workspaceEvent: ipcEvent(mainWindow),
    unauthorized,
    preferenceKeys: ["disclosure", "overlay", "settings", "shortcuts", "version"],
    workspaceMessages,
    settingsMessages,
    sendOverlayStatus: () => sendOverlayStatus(status),
    captureNotifications: () => captureNotificationCount
  };
}

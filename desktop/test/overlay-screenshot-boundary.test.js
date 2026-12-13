import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

const source = await readFile(new URL("../main/index.js", import.meta.url), "utf8");
const boundary = source.slice(source.indexOf("function triggerScreenshotShortcut()"), source.indexOf("function developmentScreenshot("));
const settingsUpdate = source.slice(source.indexOf('  ipcMain.handle("meeting:settings-update"'), source.indexOf('  ipcMain.handle("meeting:settings-choose-directory"'));
const disclosure = "current-disclosure";
const image = "data:image/jpeg;base64,/9j/2Q==";
const question = { question: "Analyze" };

function createFixture({ armed = false, segments = [{}], saveSettings, captureLocked = true } = {}) {
  const frame = {};
  const workspace = { getBounds: () => ({}), isDestroyed: () => false, webContents: { mainFrame: frame } };
  const events = [];
  const sends = [];
  const steps = [];
  const context = { sessionId: "meeting-1", segments };
  let captureFinished;
  let signalCaptureStarted;
  const captureStarted = new Promise((resolve) => { signalCaptureStarted = resolve; });
  let displayId = 1;
  let finalized = context;
  let frameTrusted = true;
  const provider = {
    mode: "chatgpt", configured: true, authState: "signed_in", runtimeState: "ready",
    model: { id: "model-1", supportsImages: true }
  };
  const settings = { providerMode: "chatgpt", providerModel: null, copilotScreenshots: true, screenshotShortcutApproval: armed ? disclosure : null };
  const destination = { chatGPTProvider: { accountRevision: 1 }, configure() {} };
  const settingsHandlers = new Map();
  const controller = {
    frozenContextForRequest: context,
    getContextSnapshot: () => finalized,
    async request(intent, { screenshot, approval }) {
      approval.assertCurrent({ model: provider.model.id });
      assert.equal(approval.context, context);
      sends.push({ intent, screenshot });
      return { status: "completed" };
    },
    cancel: () => false
  };
  const api = runInNewContext(`
    let workspaceAssistOperation = null, screenshotShortcutTicket = null, pendingWindowShow = null;
    let assistCancelGeneration = 0;
    let pendingMeetingSettingsUpdates = 0;
    let screenshotShortcutEnabled = ${armed}, screenshotShortcutPreferenceRevision = 0;
    function getRendererSettings() { return { ...settings, screenshotShortcutEnabled }; }
    ${boundary}
    ${settingsUpdate}
    ({ triggerScreenshotShortcut, requestWorkspaceAssist, cancelWorkspaceAssist, notifyWorkspaceAssistCanceled, disableScreenshotShortcut,
      getGeneration: () => assistCancelGeneration, getPendingNotice: () => pendingWindowShow?.[1] });
  `, {
    randomUUID,
    mainWindow: workspace,
    assistController: controller,
    overlayController: { setCompact: () => steps.push("expanded"), getStatus: () => ({ overlay: { visible: true } }) },
    showMainWindow: () => steps.push("shown"),
    providerController: destination,
    screen: { getDisplayMatching: () => ({ id: displayId }), getAllDisplays: () => [{ id: displayId }] },
    desktopCapturer: {}, systemPreferences: { getMediaAccessStatus: () => "granted" }, process: { platform: "darwin" },
    settings, PROVIDER_DISCLOSURE_VERSION: disclosure, assistContextUnavailable: false,
    ipcMain: { handle: (channel, handler) => settingsHandlers.set(channel, handler) },
    isTrustedPreferenceEvent: () => true,
    modelCatalog: {},
    settingsStore: { update: saveSettings ?? (async (patch) => ({ ...settings, ...patch })) },
    validateRendererSettingsPatch: ({ screenshotShortcutEnabled }) => ({
      screenshotShortcutApproval: screenshotShortcutEnabled ? disclosure : null
    }),
    settingsAreLocked: () => captureLocked,
    refreshOverlayProviderState() {}, settingsChanged() {},
    isTrustedIpcEvent: ({ senderFrame }) => frameTrusted && senderFrame === frame,
    isDevelopmentFakeAssistEnabled: () => false,
    getRendererAssistStatus: async () => ({ provider }),
    buildRendererRequestPreview: () => null,
    sendRenderer: (_window, channel, dto) => { events.push([channel, dto]); return true; },
    normalizeRendererAssistRequest: (intent) => intent,
    captureOverlayScreenshot: () => new Promise((resolve) => {
      captureFinished = resolve;
      signalCaptureStarted();
    }),
    assistRequestError: () => "Copilot request failed."
  });
  const event = { senderFrame: frame };
  return {
    api, event, events, sends, steps, provider, controller, settings,
    updateShortcut: (enabled) => settingsHandlers.get("meeting:settings-update")(event, { screenshotShortcutEnabled: enabled }),
    changeAccount: () => { destination.chatGPTProvider.accountRevision += 1; },
    changeDisplay: () => { displayId = 2; },
    replaceMeeting: () => { finalized = { sessionId: "meeting-2", segments: [{}] }; },
    loseFrame: () => { frameTrusted = false; },
    async startCapture(ticketId) {
      const request = api.requestWorkspaceAssist(event, question, { screenshot: true, ticketId, cancelGeneration: api.getGeneration() });
      await Promise.race([captureStarted, request.then((result) => assert.fail(result.error))]);
      return { request, finish: () => captureFinished({ displayId: 1, dataUrl: image }) };
    }
  };
}

test("the screenshot button uses the exact display before finalized speech and relays only a receipt", async () => {
  const fixture = createFixture({ segments: [] });
  const { request, finish } = await fixture.startCapture();
  finish();
  assert.equal((await request).ok, true);
  assert.equal(fixture.sends.length, 1);
  assert.equal(fixture.sends[0].screenshot, image);
  assert.equal(fixture.events[0][0], "meeting:assist-screenshot-received");
  assert.equal(fixture.events[0][1].sessionId, "meeting-1");
  assert.equal(JSON.stringify(fixture.events).includes("data:image"), false);
});

test("the unarmed shortcut only reveals Copilot and the armed shortcut issues an expiring one-use ticket before UI changes", async () => {
  const unarmed = createFixture();
  unarmed.api.triggerScreenshotShortcut();
  assert.deepEqual(unarmed.steps, ["expanded", "shown"]);
  assert.match(unarmed.api.getPendingNotice().error, /Enable the screenshot shortcut/);
  assert.equal(unarmed.events.length, 0);

  const fixture = createFixture({ armed: true });
  fixture.api.triggerScreenshotShortcut();
  const [channel, payload] = fixture.events[0];
  assert.equal(channel, "meeting:assist-screenshot-shortcut");
  assert.equal(typeof payload.ticket, "string");
  assert.deepEqual(fixture.steps, []);
  fixture.api.triggerScreenshotShortcut();
  assert.equal(fixture.events[1][1].ticket, payload.ticket, "rapid repeat preserves the pending ticket");
  const { request, finish } = await fixture.startCapture(payload.ticket);
  finish();
  assert.equal((await request).ok, true);
  assert.equal((await fixture.api.requestWorkspaceAssist(fixture.event, question, { screenshot: true, ticketId: payload.ticket, cancelGeneration: 0 })).ok, false);
  assert.equal(fixture.sends.length, 1);
});

test("cancel, a replaced meeting or frame, and destination or display drift block capture before sending", async () => {
  for (const interrupt of [
    (fixture) => fixture.changeDisplay(), (fixture) => fixture.changeAccount(),
    (fixture) => fixture.replaceMeeting(), (fixture) => fixture.api.cancelWorkspaceAssist(),
    (fixture) => fixture.loseFrame(), (fixture) => { fixture.settings.providerModel = "model-2"; }
  ]) {
    const fixture = createFixture();
    const { request, finish } = await fixture.startCapture();
    interrupt(fixture);
    finish();
    assert.equal((await request).ok, false);
    assert.equal(fixture.sends.length, 0);
    assert.equal(fixture.events.length, 0);
  }
});

test("a stale shortcut approval cannot send under a switched account or a disabled preference", async () => {
  for (const revoke of [
    (fixture) => fixture.changeAccount(), (fixture) => fixture.api.disableScreenshotShortcut()
  ]) {
    const fixture = createFixture({ armed: true });
    fixture.api.triggerScreenshotShortcut();
    const ticketId = fixture.events[0][1].ticket;
    revoke(fixture);
    assert.equal((await fixture.api.requestWorkspaceAssist(fixture.event, question, { screenshot: true, ticketId, cancelGeneration: 0 })).ok, false);
    assert.equal(fixture.sends.length, 0);
  }
});

test("revocation blocks a new global screenshot before a delayed save, even if the save fails", async () => {
  for (const failSave of [false, true]) {
    let finishSave;
    let rejectSave;
    const save = new Promise((resolve, reject) => { finishSave = resolve; rejectSave = reject; });
    const fixture = createFixture({ armed: true, saveSettings: () => save });
    fixture.api.triggerScreenshotShortcut();
    const previousTicket = fixture.events[0][1].ticket;
    const revoke = fixture.updateShortcut(false);

    fixture.api.triggerScreenshotShortcut();
    assert.equal(fixture.events.length, 1, "no new ticket while persistence is pending");
    assert.equal((await fixture.api.requestWorkspaceAssist(fixture.event, question, {
      screenshot: true, ticketId: previousTicket, cancelGeneration: 0
    })).ok, false);

    if (failSave) rejectSave(new Error("isolated disk failure"));
    else finishSave({ ...fixture.settings, screenshotShortcutApproval: null });
    const result = await revoke;
    assert.equal(result.ok, !failSave);
    assert.equal(result.settings.screenshotShortcutEnabled, false);
    fixture.api.triggerScreenshotShortcut();
    assert.equal(fixture.events.length, 1, "no new ticket after the save settles");
    assert.equal(fixture.sends.length, 0);

    const { request, finish } = await fixture.startCapture();
    finish();
    assert.equal((await request).ok, true, "the direct button is independent of the shortcut preference");
    assert.equal(fixture.sends.length, 1);
  }
});

test("an older enable save cannot reopen the shortcut after a newer revoke", async () => {
  const writes = [];
  const fixture = createFixture({ captureLocked: false, saveSettings: (patch) => new Promise((resolve) => writes.push({ patch, resolve })) });
  const enable = fixture.updateShortcut(true);
  const revoke = fixture.updateShortcut(false);
  writes[0].resolve({ ...fixture.settings, ...writes[0].patch });
  assert.equal((await enable).settings.screenshotShortcutEnabled, false);
  fixture.api.triggerScreenshotShortcut();
  assert.equal(fixture.events.length, 0);
  writes[1].resolve({ ...fixture.settings, ...writes[1].patch });
  assert.equal((await revoke).settings.screenshotShortcutEnabled, false);
});

test("the final request guard rejects a changed model before a text or image can reach the provider", async () => {
  for (const screenshot of [false, true]) {
    const fixture = createFixture();
    fixture.controller.request = async (_value, { approval }) => {
      assert.throws(() => approval.assertCurrent({ model: "different-model" }), { code: "provider_request_aborted" });
      fixture.loseFrame();
      approval.assertCurrent({ model: approval.model });
      assert.fail("A request must never leave after losing its trusted frame");
    };
    if (screenshot) {
      const { request, finish } = await fixture.startCapture();
      finish();
      assert.equal((await request).ok, false);
    } else {
      assert.equal((await fixture.api.requestWorkspaceAssist(fixture.event, question, { cancelGeneration: 0 })).ok, false);
    }
  }
});


test("native cancellation invalidates the generation of a pending text or screenshot gesture before dispatch", async () => {
  for (const screenshot of [false, true]) {
    const fixture = createFixture();
    const preflightGeneration = fixture.api.getGeneration();
    fixture.api.notifyWorkspaceAssistCanceled();
    assert.equal(fixture.events[0][0], "meeting:assist-cancel-shortcut");
    assert.equal(fixture.events[0][1], preflightGeneration + 1);
    const result = await fixture.api.requestWorkspaceAssist(fixture.event, question, {
      screenshot, cancelGeneration: preflightGeneration
    });
    assert.equal(result.canceled, true);
    assert.deepEqual(fixture.sends, []);
  }
});

test("post-capture rejection reveals Copilot even when the IPC call itself succeeded", async () => {
  const handlerSource = source.slice(source.indexOf('  ipcMain.handle("meeting:assist-screenshot",'), source.indexOf('  ipcMain.handle("meeting:overlay-status",'));
  const events = [];
  let handler;
  runInNewContext(handlerSource, {
    ipcMain: { handle: (_channel, callback) => { handler = callback; } },
    isTrustedIpcEvent: () => true,
    requestWorkspaceAssist: async () => ({ ok: true, result: { status: "error" } }),
    overlayController: {
      setCompact: (value) => events.push(value ? "compact" : "expanded"),
      getStatus: () => ({ overlay: { visible: false } }),
      show: () => events.push("shown")
    }
  });
  const result = await handler({}, question, 0);
  assert.equal(result.result.status, "error");
  assert.deepEqual(events, ["expanded", "shown"]);
});

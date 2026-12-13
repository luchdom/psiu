import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createSetupAudioProbe } from "../main/capture-permissions.js";
import { isExactRendererPermissionRequest, isTrustedRendererPermissionRequest, supportsSystemAudio } from "../main/platform.js";

const mainSource = await readFile(new URL("../main/index.js", import.meta.url), "utf8");
const configureSource = mainSource.slice(
  mainSource.indexOf("function configureMediaCapture()"),
  mainSource.indexOf("\nfunction registerIpc()")
);

function configure({ platform = "darwin", getSources, trusted = () => true, setupFrame = null,
  capturing = true, activeAudioSources = { system: true, microphone: true } } = {}) {
  const installed = {};
  const probe = createSetupAudioProbe();
  const source = { id: "screen:1:0", name: "Primary display", display_id: "1" };
  const settingsRendererUrl = "file:///fixture/index.html?surface=settings";
  const rendererUrl = "file:///fixture/index.html";
  const webContents = (mainFrame, url) => ({ mainFrame, isDestroyed: () => false, getURL: () => url });
  const settingsContents = webContents(setupFrame, settingsRendererUrl);
  const mainContents = webContents({}, rendererUrl);
  const context = {
    session: {
      fromPartition: () => ({}),
      defaultSession: {
        setPermissionCheckHandler: (handler) => { installed.check = handler; },
        setPermissionRequestHandler: (handler) => { installed.request = handler; },
        setDisplayMediaRequestHandler: (handler, options) => {
          installed.handler = handler;
          installed.options = options;
        }
      }
    },
    createMacAudioHost: () => ({}),
    BrowserWindow: class {},
    macAudioHost: null,
    path: { join: (...parts) => parts.join("/") },
    projectRoot: "/fixture",
    mainWindow: { webContents: mainContents },
    settingsWindow: { webContents: settingsContents },
    settingsRendererUrl,
    rendererUrl,
    isExactRendererPermissionRequest,
    isTrustedRendererPermissionRequest,
    process: { platform, getSystemVersion: () => "26.5" },
    supportsSystemAudio,
    meetingInProgress: capturing,
    activeAudioSources,
    setupAudioProbe: probe,
    isActiveSetupFrame: (frame) => !capturing && frame === setupFrame,
    getAudioSources: () => ({ system: true }),
    isTrustedRendererFrame: trusted,
    isTrustedFileOrigin: (origin) => origin === "file:///",
    desktopCapturer: { getSources: getSources ?? (async () => [source]) },
    screen: { getPrimaryDisplay: () => ({ id: 1 }) }
  };
  vm.runInNewContext(`(${configureSource})()`, context);
  return { ...installed, source, probe, settingsContents, mainContents };
}

const request = { frame: {}, securityOrigin: "file:///", audioRequested: true, videoRequested: true, userGesture: true };

test("macOS Settings and workspace cannot open loopback through the default session", async () => {
  const setupFrame = {};
  const noScreens = () => assert.fail("The default Mac session must not enumerate screens");
  const idle = configure({ setupFrame, capturing: false, getSources: noScreens });
  const meeting = configure({ getSources: noScreens });
  idle.probe.begin(setupFrame, "system");
  for (const [fixture, contents] of [[idle, idle.settingsContents], [meeting, meeting.mainContents]]) {
    const details = { isMainFrame: true, requestingUrl: contents.getURL(), securityOrigin: "file:///", mediaTypes: [] };
    for (const name of ["media", "display-capture"]) {
      assert.equal(fixture.check(contents, name, "file:///", details), false);
      assert.equal(await new Promise((resolve) => fixture.request(contents, name, resolve, details)), false);
    }
    assert.equal(await new Promise((resolve) => fixture.handler({ ...request, frame: contents.mainFrame }, resolve)), null);
  }
});

test("a microphone-only meeting cannot request system loopback", async () => {
  const setup = configure({ activeAudioSources: { system: false, microphone: true } });
  assert.equal(await new Promise((resolve) => setup.handler(request, resolve)), null);
});

test("Windows meeting audio keeps the display source and system-wide loopback", async () => {
  const setup = configure({ platform: "win32" });
  const streams = await new Promise((resolve) => setup.handler(request, resolve));
  assert.equal(setup.options.useSystemPicker, false);
  assert.equal(streams.video, setup.source);
  assert.equal(streams.audio, "loopback");
});

test("untrusted, unsupported, and audio-less capture requests never enumerate screens", async () => {
  for (const [options, captureRequest] of [
    [{ trusted: () => false }, request],
    [{ platform: "linux" }, request],
    [{}, { ...request, audioRequested: false }],
    [{}, { ...request, securityOrigin: "https://example.com" }]
  ]) {
    const setup = configure({ ...options, getSources: () => assert.fail("unauthorized capture") });
    let streams;
    await setup.handler(captureRequest, (result) => { streams = result; });
    assert.equal(streams, null);
  }
});

test("Windows screen enumeration denial and navigation during enumeration fail closed", async () => {
  let trusted = true;
  for (const options of [
    { getSources: async () => { throw new Error("denied"); } },
    {
      trusted: () => trusted,
      getSources: async () => { trusted = false; return [{ id: "screen:1:0", display_id: "1" }]; }
    }
  ]) {
    const setup = configure({ platform: "win32", ...options });
    let streams;
    await setup.handler(request, (result) => { streams = result; });
    assert.equal(streams, null);
  }
});


test("the Windows Settings probe grants one user-initiated loopback with only its own frame", async () => {
  const setupFrame = {};
  const fixture = configure({ platform: "win32", setupFrame, capturing: false, getSources: () => assert.fail("physical display") });
  const receive = (frame, userGesture = true) => new Promise((resolve) => fixture.handler({ ...request, frame, userGesture }, resolve));
  assert.equal(await receive(setupFrame), null);
  const token = fixture.probe.begin(setupFrame, "system");
  assert.equal(await receive(setupFrame, false), null);
  assert.equal(await receive({}), null);
  const streams = await receive(setupFrame);
  assert.equal(streams.video, setupFrame);
  assert.equal(streams.audio, "loopback");
  assert.equal(await receive(setupFrame), null);
  assert.equal(fixture.probe.cancel(), true);
  assert.equal(fixture.probe.busy(), true);
  assert.deepEqual(fixture.probe.finish(setupFrame, token), { source: "system", claimed: true, canceled: true });
  assert.equal(fixture.probe.busy(), false);
});

test("Start requires the screen grant only for selected Copilot screenshots", () => {
  const startCheck = mainSource.slice(mainSource.indexOf("function getStartAccessIssue("), mainSource.indexOf("function getStartCopilotIssue("));
  const settings = { providerMode: "chatgpt", copilotScreenshots: true };
  const sources = { system: true, microphone: false };
  const audioChecks = { system: null, microphone: null };
  let screenGrant = "denied";
  const check = vm.runInNewContext(`${startCheck}\ngetStartAccessIssue`, {
    settings,
    pendingMeetingSettingsUpdates: 0,
    audioChecks,
    process: { platform: "darwin" },
    systemPreferences: {},
    microphoneAccessStatus: () => "denied",
    screenAccessStatus: () => screenGrant
  });
  assert.match(check(sources), /Check meeting audio/);
  audioChecks.system = true;
  assert.match(check(sources), /Allow Screen Recording/);
  settings.copilotScreenshots = false;
  assert.equal(check(sources), null);
  settings.copilotScreenshots = true;
  settings.providerMode = "off";
  assert.equal(check(sources), null);
  settings.providerMode = "chatgpt";
  screenGrant = "granted";
  assert.equal(check(sources), null);
  assert.match(check({ system: true, microphone: true }), /Allow microphone access/);
});

function captureIpcFixture() {
  const ownerFrame = {};
  const handlers = new Map();
  const drain = Promise.withResolvers();
  const backendStop = Promise.withResolvers();
  const sources = { system: true, microphone: false };
  const context = {
    ipcMain: {
      handle: (name, fn) => handlers.set(name, fn),
      on() {}
    },
    macCaptureAuthorization: { sessionId: "current-meeting", ownerFrame, sources, used: false },
    macAudioHost: {
      start: (selection, enabled) => {
        assert.equal(selection, sources);
        context.isCaptureEnabled = enabled;
        return { ok: true };
      },
      stop: () => drain.promise,
      abort: () => { context.aborted = true; }
    },
    runtimeLifecycle: {
      isInterruptionLatched: () => context.interrupted === true,
      isCaptureAttemptPending: () => context.startupPending === true,
      finishCapture() { context.startupPending = false; }
    },
    backend: {
      sessionState: "idle",
      stopSession: () => backendStop.promise,
      cancelStart: async () => false
    },
    unauthorizedResult: () => ({ ok: false }),
    isTrustedIpcEvent: (event) => event.senderFrame === ownerFrame,
    meetingInProgress: true,
    quitRequested: false,
    activeAudioSources: sources,
    lastSessionStopReason: "stopped",
    successfulStop: false,
    overlayController: null,
    assistController: null,
    getLocalDebriefSessionId: () => null,
    cancelWorkspaceAssist() {},
    finalizeLocalDebriefSession() {},
    endAssistSession() {}
  };
  const revoke = mainSource.slice(mainSource.indexOf("function revokeMacAudioCapture()"), mainSource.indexOf("function sendMacAudioState("));
  const capture = mainSource.slice(mainSource.indexOf('ipcMain.handle("meeting:audio-capture-start"'), mainSource.indexOf('ipcMain.handle("meeting:debrief-generate"'));
  vm.runInNewContext(revoke + capture, context);
  return {
    context, drain, backendStop,
    call: (name, id) => handlers.get(name)({ senderFrame: ownerFrame }, id)
  };
}

test("Mac capture accepts one start for the current meeting and preserves its final-packet drain", async () => {
  const { context, drain, call } = captureIpcFixture();
  const start = id => call("meeting:audio-capture-start", id);
  assert.equal((await start("previous-meeting")).ok, false);
  assert.equal((await start("current-meeting")).ok, true);
  const stopping = call("meeting:audio-capture-stop", "current-meeting");
  assert.equal(context.isCaptureEnabled(), true);
  assert.equal((await start("current-meeting")).ok, false);
  drain.resolve(true);
  assert.equal((await stopping).ok, true);
  assert.equal(context.isCaptureEnabled(), false);
  assert.equal((await start("current-meeting")).ok, false);
});

test("interruption and backend finalization deny a delayed first Mac capture start", async () => {
  const { context, backendStop, call } = captureIpcFixture();
  const start = () => call("meeting:audio-capture-start", "current-meeting");
  context.interrupted = true;
  assert.equal((await start()).ok, false);
  context.interrupted = false;
  const stopping = call("meeting:stop");
  assert.equal(context.meetingInProgress, true);
  assert.equal(context.aborted, true);
  assert.equal((await start()).ok, false);
  backendStop.resolve();
  assert.equal((await stopping).ok, true);
});

test("cancel invalidates preflight before touching the backend and cleans up an engine that became ready", async () => {
  for (const sessionState of ["idle", "ready"]) {
    const { context, backendStop, call } = captureIpcFixture();
    context.backend.sessionState = sessionState;
    context.startupPending = true;
    const canceled = call("meeting:cancel-start");
    assert.equal(context.startupPending, false);
    assert.equal(context.aborted, true);
    backendStop.resolve();
    assert.equal((await canceled).canceled, true);
  }
});

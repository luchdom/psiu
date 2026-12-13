import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createMacAudioHost } from "../main/mac-audio-host.js";

const entry = fileURLToPath(new URL("../renderer/mac-audio-host.html", import.meta.url));
const sources = { system: true, microphone: false };

function fixture() {
  const session = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler(check) { this.check = check; },
    setPermissionRequestHandler(request) { this.request = request; },
    setDisplayMediaRequestHandler(display, options) { Object.assign(this, { display, options }); }
  });
  const windows = [];
  const calls = [];
  const failures = [];
  const audio = createMacAudioHost({
    audioSession: session, entry, preload: "fixed-preload", microphoneAllowed: () => true,
    onFailure: (track) => failures.push(track),
    BrowserWindow: class extends EventEmitter {
      constructor(options) {
        super();
        this.options = options;
        this.webContents = Object.assign(new EventEmitter(), {
          setWindowOpenHandler() {},
          executeJavaScript: (command, gesture) => {
            const result = Promise.withResolvers();
            calls.push({ command, gesture, ...result });
            return result.promise;
          }
        });
        windows.push(this);
      }
      async loadFile(file) { this.webContents.mainFrame = { url: pathToFileURL(file).href }; }
      isDestroyed() { return this.destroyed === true; }
      destroy() { this.destroyed = true; this.emit("closed"); }
    }
  });
  return { audio, session, windows, calls, failures };
}

test("the bounded Mac setup probe allows only a single own-frame loopback", async () => {
  const { audio, session, windows, calls } = fixture();
  const operation = audio.probe(() => true);
  await setImmediate();
  const window = windows[0];
  const contents = window.webContents;
  const frame = contents.mainFrame;
  const details = { isMainFrame: true, requestingUrl: frame.url, securityOrigin: "file:///", mediaTypes: [] };
  const grant = (sender, permission, metadata) => new Promise((resolve) => session.request(sender, permission, resolve, metadata));
  assert.equal(window.options.show, false);
  assert.equal(window.options.webPreferences.session, session);
  assert.equal(window.options.webPreferences.sandbox, true);
  assert.equal(session.options.useSystemPicker, false);
  assert.equal(calls[0].command, "psiuAudioCapture.probe()");
  assert.equal(calls[0].gesture, true);
  assert.equal(await grant(contents, "media", details), true);
  assert.equal(await grant(contents, "display-capture", details), true);
  assert.equal(await grant({ mainFrame: frame }, "media", details), false);
  assert.equal(await grant(contents, "media", { ...details, isMainFrame: false }), false);
  assert.equal(await grant(contents, "media", { ...details, requestingUrl: "file:///elsewhere.html" }), false);
  assert.equal(await grant(contents, "media", { ...details, mediaTypes: ["audio"] }), false);
  assert.equal(await grant(contents, "media", { ...details, mediaTypes: ["video"] }), false);

  const receiveSource = (patch = {}) => new Promise((resolve) => session.display({
    frame, securityOrigin: "file:///", userGesture: true, audioRequested: true, videoRequested: true, ...patch
  }, resolve));
  assert.equal(await receiveSource({ userGesture: false }), null);
  assert.equal(await receiveSource({ frame: { ...frame } }), null);
  assert.deepEqual(await receiveSource(), { video: frame, audio: "loopback" });
  assert.equal(await receiveSource(), null);
  assert.equal(await grant(contents, "media", details), false);
  assert.equal(audio.acceptsMeetingEvent({ sender: contents, senderFrame: frame }), false);
  calls[0].resolve({ ok: true });
  assert.deepEqual(await operation, { ok: true });
  assert.equal(window.isDestroyed(), true);
});

test("stopping drains the current recording once and closing a pending host rejects late success", async () => {
  const { audio, windows, calls, failures } = fixture();
  const starting = audio.start(sources, () => true);
  await setImmediate();
  assert.equal(calls[0].gesture, true);
  calls[0].resolve({ ok: true });
  assert.deepEqual(await starting, { ok: true });
  const sender = windows[0].webContents;
  const event = { sender, senderFrame: sender.mainFrame };
  const first = audio.stop();
  const second = audio.stop();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].command, "psiuAudioCapture.stop()");
  assert.equal(calls[1].gesture, false);
  assert.equal(audio.acceptsMeetingEvent(event), true);
  calls[1].resolve({ ok: true });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(audio.acceptsMeetingEvent(event), false);
  assert.equal(windows[0].isDestroyed(), true);

  const pending = audio.start(sources, () => true);
  await setImmediate();
  assert.equal(await audio.stop(), true);
  calls[2].resolve({ ok: true });
  assert.equal(await pending, null);
  assert.equal(windows[1].isDestroyed(), true);
  assert.deepEqual(failures, []);
});

test("an unresponsive recording host closes and reports only one interruption", async () => {
  const { audio, windows, calls, failures } = fixture();
  const pending = audio.start(sources, () => true);
  await setImmediate();
  calls[0].resolve({ ok: true });
  assert.deepEqual(await pending, { ok: true });
  windows[0].emit("unresponsive");
  windows[0].webContents.emit("render-process-gone");
  assert.deepEqual(failures, ["system"]);
  assert.equal(windows[0].isDestroyed(), true);
});

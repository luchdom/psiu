import assert from "node:assert/strict";
import test from "node:test";
import { checkAudioInput } from "../renderer/audio-access-check.js";

function device(t, request) {
  const track = Object.assign(new EventTarget(), {
    readyState: "live", muted: false,
    stop() { this.readyState = "ended"; }
  });
  const video = { stopped: false, stop() { this.stopped = true; } };
  const stream = { getVideoTracks: () => [video], getAudioTracks: () => [track], getTracks: () => [video, track] };
  const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const processorBefore = Object.getOwnPropertyDescriptor(globalThis, "MediaStreamTrackProcessor");
  let input;
  let canceled = false;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    mediaDevices: { getDisplayMedia: () => request ? request(stream) : Promise.resolve(stream) }
  } });
  Object.defineProperty(globalThis, "MediaStreamTrackProcessor", { configurable: true, value: class {
    constructor(options) {
      assert.equal(options.track, track);
      this.readable = new ReadableStream({
        start(controller) { input = controller; },
        cancel() { canceled = true; }
      });
    }
  } });
  t.after(() => {
    for (const [key, original] of [["navigator", navigatorBefore], ["MediaStreamTrackProcessor", processorBefore]]) {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    }
  });
  return { track, video, get input() { return input; }, get canceled() { return canceled; } };
}

test("an access check waits for a delivered frame and releases the frame and both tracks", async (t) => {
  const audio = device(t);
  let verified = false;
  let closed = 0;
  const result = checkAudioInput("system", new AbortController().signal).then(() => { verified = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(audio.video.stopped);
  assert.equal(verified, false);
  audio.input.enqueue({ numberOfFrames: 480, close() { closed++; } });
  await result;
  assert.equal(closed, 1);
  assert.equal(audio.track.readyState, "ended");
  assert.ok(audio.canceled);
});

test("canceling a permission check stops a stream that arrives after the OS prompt", async (t) => {
  let release;
  const audio = device(t, stream => new Promise(resolve => { release = () => resolve(stream); }));
  const abort = new AbortController();
  const result = checkAudioInput("system", abort.signal);
  abort.abort();
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(audio.track.readyState, "live");
  release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(audio.input, undefined);
  assert.equal(audio.track.readyState, "ended");
  assert.ok(audio.video.stopped);
});

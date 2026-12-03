import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { supportsSystemAudio } from "../main/platform.js";

const mainSource = await readFile(new URL("../main/index.js", import.meta.url), "utf8");
const configureSource = mainSource.slice(
  mainSource.indexOf("function configureMediaCapture()"),
  mainSource.indexOf("\nfunction registerIpc()")
);

function configure({ platform = "darwin", getSources, trusted = () => true } = {}) {
  const installed = {};
  const source = { id: "screen:1:0", name: "Primary display", display_id: "1" };
  const context = {
    session: {
      defaultSession: {
        setPermissionCheckHandler: () => {},
        setPermissionRequestHandler: () => {},
        setDisplayMediaRequestHandler: (handler, options) => {
          installed.handler = handler;
          installed.options = options;
        }
      }
    },
    process: { platform, getSystemVersion: () => "26.5" },
    supportsSystemAudio,
    isTrustedRendererFrame: trusted,
    isTrustedFileOrigin: (origin) => origin === "file:///",
    desktopCapturer: { getSources: getSources ?? (async () => [source]) },
    screen: { getPrimaryDisplay: () => ({ id: 1 }) }
  };
  vm.runInNewContext(`(${configureSource})()`, context);
  return { ...installed, source };
}

const request = { frame: {}, securityOrigin: "file:///", audioRequested: true };

test("Mac meeting audio uses the trusted app frame and system loopback without opening a display", async () => {
  const setup = configure({ getSources: () => assert.fail("Mac meeting audio must not enumerate screens") });
  const streams = await new Promise((resolve) => setup.handler(request, resolve));
  assert.equal(setup.options.useSystemPicker, false);
  assert.equal(streams.video, request.frame);
  assert.equal(streams.audio, "loopback");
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

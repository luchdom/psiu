import assert from "node:assert/strict";
import test from "node:test";
import { audioSettingsUrl, authorizeCapturePermission, hasCapturePermission, microphoneAccessStatus } from "../main/capture-permissions.js";

test("passive permission refresh queries only the microphone and can report unknown", () => {
  const native = { getMediaAccessStatus(type) { assert.equal(type, "microphone"); return "denied"; } };
  assert.equal(microphoneAccessStatus("darwin", native), "denied");
  assert.equal(microphoneAccessStatus("win32", native), "denied");
  assert.equal(microphoneAccessStatus("linux", native), "unknown");
  assert.equal(microphoneAccessStatus("darwin", {}), "unknown");
});

test("audio settings open only the supported system destinations", () => {
  assert.match(audioSettingsUrl("darwin", "system"), /Privacy_ScreenCapture$/);
  assert.match(audioSettingsUrl("darwin", "microphone"), /Privacy_Microphone$/);
  assert.equal(audioSettingsUrl("win32", "microphone"), "ms-settings:privacy-microphone");
  assert.equal(audioSettingsUrl("win32", "system"), "ms-settings:sound");
  assert.equal(audioSettingsUrl("darwin", "https://example.org"), null);
  assert.equal(audioSettingsUrl("linux", "system"), null);
});

function request(overrides = {}) {
  return {
    platform: "darwin",
    permission: "media",
    details: { mediaTypes: ["audio"] },
    isTrusted: () => true,
    ...overrides
  };
}

test("the microphone check cannot bypass native consent and never opens a prompt itself", () => {
  for (const status of ["not-determined", "denied", "restricted", "unknown", "granted"]) {
    assert.equal(hasCapturePermission(request({
      details: { mediaType: "audio" },
      systemPreferences: {
        getMediaAccessStatus: () => status,
        askForMediaAccess: () => assert.fail("permission checks must not show prompts")
      }
    })), status === "granted");
  }
  assert.equal(hasCapturePermission(request({ isTrusted: () => false })), false);
  assert.equal(hasCapturePermission(request({ platform: "win32" })), true);
  assert.equal(hasCapturePermission(request({ permission: "display-capture" })), true);
});

test("a trusted first-use microphone request waits for native macOS consent", async () => {
  let grant;
  const calls = [];
  let finished = false;
  const pending = authorizeCapturePermission(request({
    systemPreferences: {
      getMediaAccessStatus: (type) => { calls.push(["status", type]); return "not-determined"; },
      askForMediaAccess: (type) => {
        calls.push(["request", type]);
        return new Promise((resolve) => { grant = resolve; });
      }
    }
  })).then((result) => { finished = true; return result; });
  await Promise.resolve();
  assert.equal(finished, false);
  assert.deepEqual(calls, [["status", "microphone"], ["request", "microphone"]]);
  grant(true);
  assert.equal(await pending, true);
});

test("denial, restricted access, unknown status, and API failure fail closed", async () => {
  for (const status of ["denied", "restricted", "unknown"]) {
    assert.equal(await authorizeCapturePermission(request({
      systemPreferences: {
        getMediaAccessStatus: () => status,
        askForMediaAccess: () => assert.fail("must not re-prompt after denial")
      }
    })), false);
  }
  for (const outcome of [false, "throws"]) {
    assert.equal(await authorizeCapturePermission(request({
      systemPreferences: {
        getMediaAccessStatus: () => "not-determined",
        askForMediaAccess: async () => {
          if (outcome === "throws") throw new Error("unavailable");
          return outcome;
        }
      }
    })), false);
  }
});

test("an untrusted renderer never opens a privacy prompt", async () => {
  assert.equal(await authorizeCapturePermission(request({
    isTrusted: () => false,
    systemPreferences: {
      getMediaAccessStatus: () => assert.fail("untrusted request reached macOS")
    }
  })), false);
});

test("a renderer that closes or navigates during the OS prompt is not granted access", async () => {
  let trusted = true;
  assert.equal(await authorizeCapturePermission(request({
    isTrusted: () => trusted,
    systemPreferences: {
      getMediaAccessStatus: () => "not-determined",
      askForMediaAccess: async () => { trusted = false; return true; }
    }
  })), false);
});

test("already granted access, Windows, and display capture do not open a microphone prompt", async () => {
  assert.equal(await authorizeCapturePermission(request({
    systemPreferences: {
      getMediaAccessStatus: () => "granted",
      askForMediaAccess: () => assert.fail("permission was already granted")
    }
  })), true);
  for (const overrides of [{ platform: "win32" }, { permission: "display-capture" }]) {
    assert.equal(await authorizeCapturePermission(request({
      ...overrides,
      systemPreferences: {
        getMediaAccessStatus: () => assert.fail("not a Mac microphone request")
      }
    })), true);
  }
});

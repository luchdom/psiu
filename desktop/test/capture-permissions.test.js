import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  audioSettingsUrl, authorizeCapturePermission, createSetupAudioProbe, hasCapturePermission,
  microphoneAccessStatus, readLegacySystemAudioCheck, screenAccessStatus
} from "../main/capture-permissions.js";

test("screen readiness is passive and independent of audio or camera access", () => {
  const systemPreferences = {
    getMediaAccessStatus(source) {
      assert.equal(source, "screen");
      return "denied";
    },
    askForMediaAccess() { assert.fail("readiness must not show a prompt"); }
  };
  assert.equal(screenAccessStatus("darwin", systemPreferences), "denied");
  assert.equal(screenAccessStatus("win32", {}), "granted");
  assert.match(audioSettingsUrl("darwin", "screen"), /\?Privacy_ScreenCapture$/);
  assert.equal(audioSettingsUrl("win32", "screen"), null);
});

test("a Settings probe binds one source and frame and retains the lock after cancel until acquired media stops", () => {
  let now = 1;
  const probe = createSetupAudioProbe(() => now);
  const frame = {};
  const first = probe.begin(frame, "microphone");
  assert.equal(probe.claim(frame, "system", first), false);
  assert.equal(probe.claim({}, "microphone", first), false);
  assert.equal(probe.claim(frame, "microphone", first), true);
  assert.equal(probe.claim(frame, "microphone", first), false);
  assert.equal(probe.cancel(), true);
  assert.equal(probe.busy(), true);
  assert.equal(probe.isClaimed(frame, first), false);
  assert.deepEqual(probe.finish(frame, first), { source: "microphone", claimed: true, canceled: true });
  assert.equal(probe.busy(), false);

  const abandoned = probe.begin(frame, "system");
  now += 10_000;
  assert.equal(probe.claim(frame, "system", abandoned), false);
  const latest = probe.begin(frame, "system");
  assert.equal(probe.finish(frame, abandoned), null);
  assert.equal(probe.claim(frame, "system", latest), true);
  now += 25_000;
  assert.equal(probe.finish(frame, latest), null);
  assert.equal(probe.busy(), false);
});

test("passive permission refresh queries only the microphone and can report unknown", () => {
  const native = { getMediaAccessStatus(type) { assert.equal(type, "microphone"); return "denied"; } };
  assert.equal(microphoneAccessStatus("darwin", native), "denied");
  assert.equal(microphoneAccessStatus("win32", native), "denied");
  assert.equal(microphoneAccessStatus("linux", native), "unknown");
  assert.equal(microphoneAccessStatus("darwin", {}), "unknown");
});

test("only an actual legacy check from the current macOS scope can be imported", () => {
  const scope = "darwin/27.2.1";
  const key = `psiu.audio-access.1/${scope}`;
  const check = new Map();
  const localStorage = {
    getItem: (key) => check.get(key) ?? null,
    key: (index) => [...check.keys()][index] ?? null,
    get length() { return check.size; }
  };
  const read = (value) => runInNewContext(`(${readLegacySystemAudioCheck.toString()})(${JSON.stringify(value)})`, { localStorage });
  assert.equal(read(scope), false);
  check.set(`${key}/0.11.0/1765140000000`, "verified");
  assert.equal(read("darwin/28.0.0"), false);
  assert.equal(read(scope), true);
  check.set(key, "unchecked");
  assert.equal(read(scope), false);
  check.set(key, "verified");
  assert.equal(read(scope), true);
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

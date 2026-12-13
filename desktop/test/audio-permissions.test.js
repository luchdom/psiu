import assert from "node:assert/strict";
import test from "node:test";
import { createAudioPermissions } from "../renderer/audio-permissions.js";

const macScope = "darwin/27.2.1";

function startRenderer(t, {
  microphone = "granted",
  includeMic = false,
  screen = "denied",
  useScreenshots = false,
  checks = { scope: macScope, system: true, microphone: null }
} = {}) {
  const nodes = new Map();
  const element = () => ({ dataset: {}, previousElementSibling: {}, addEventListener() {} });
  const document = {
    addEventListener() {},
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, element());
      return nodes.get(id);
    }
  };
  const globals = {
    document,
    window: { addEventListener() {} }
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }

  const createPermissions = () => createAudioPermissions({
    bridge: {
      async getAudioPermissionStatus() {
        return { ok: true, microphone, checks, screen };
      },
      async invalidateAudioCheck(source) {
        checks[source] = false;
        return { ok: true };
      }
    },
    selection: () => ({ system: true, microphone: includeMic }),
    screenshotsSelected: () => useScreenshots,
    isBusy: () => false,
    onChange() {}
  });
  return {
    permissions: createPermissions(),
    createPermissions,
    checks,
    status: (source) => document.getElementById(`permission-${source}-status`).textContent
  };
}

test("a remembered system audio check is shown as previously checked", async (t) => {
  const { permissions, status } = startRenderer(t);
  await permissions.refresh();
  assert.equal(permissions.ready(), true);
  assert.equal(status("system"), "Previously checked");
});

test("a failed check stays invalidated after restart even with an older verified check", async (t) => {
  const { permissions, createPermissions, checks, status } = startRenderer(t);
  await permissions.refresh();
  permissions.invalidate("system");
  assert.equal(permissions.ready(), false);

  const restarted = createPermissions();
  await restarted.refresh();
  assert.equal(restarted.ready(), false);
  assert.equal(checks.system, false);
  assert.equal(status("system"), "Needs attention");
});

test("a previous check never substitutes for the current macOS microphone status", async (t) => {
  const { permissions, status } = startRenderer(t, {
    includeMic: true,
    microphone: "denied"
  });
  await permissions.refresh();
  assert.equal(status("system"), "Previously checked");
  assert.equal(status("microphone"), "Access is off");
  assert.equal(permissions.ready(), false);
});

test("a profile without a verified audio check is blocked", async (t) => {
  const { permissions } = startRenderer(t, { checks: { scope: macScope, system: null } });
  await permissions.refresh();
  assert.equal(permissions.ready(), false);
});


test("missing screen access is separate from a remembered system audio check", async (t) => {
  const { permissions, status } = startRenderer(t, { useScreenshots: true });
  permissions.setPlatform("darwin");
  await permissions.refresh();
  assert.equal(permissions.ready(), true);
  assert.equal(permissions.screenshotsReady(), false);
  assert.equal(status("system"), "Previously checked");
  assert.equal(status("screen"), "Needs access");
});

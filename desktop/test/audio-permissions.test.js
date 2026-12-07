import assert from "node:assert/strict";
import test from "node:test";
import { createAudioPermissions } from "../renderer/audio-permissions.js";

const macScope = "darwin/27.2.1";
const stableKey = `psiu.audio-access.1/${macScope}`;
const legacyKey = `${stableKey}/0.11.0/1765140000000`;

function startRenderer(t, savedChecks, {
  scope = macScope,
  microphone = "granted",
  includeMic = false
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
    window: { addEventListener() {} },
    localStorage: {
      getItem: (key) => savedChecks.get(key) ?? null,
      setItem: (key, value) => savedChecks.set(key, value),
      key: (index) => [...savedChecks.keys()][index] ?? null,
      get length() { return savedChecks.size; }
    }
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }

  const permissions = createAudioPermissions({
    bridge: {
      async getAudioPermissionStatus() {
        return { ok: true, microphone, scope };
      }
    },
    selection: () => ({ system: true, microphone: includeMic }),
    onChange() {}
  });
  return {
    permissions,
    status: (source) => document.getElementById(`permission-${source}-status`).textContent
  };
}

test("a macOS build restores the previous build's system audio check", async (t) => {
  const savedChecks = new Map([[legacyKey, "verified"]]);
  const { permissions, status } = startRenderer(t, savedChecks);
  await permissions.refresh();
  assert.equal(permissions.ready(), true);
  assert.equal(status("system"), "Previously checked");
  assert.equal(savedChecks.get(stableKey), "verified");
});

test("a failed check stays invalidated after restart even with an older verified check", async (t) => {
  const savedChecks = new Map([[stableKey, "verified"], [legacyKey, "verified"]]);
  const { permissions } = startRenderer(t, savedChecks);
  await permissions.refresh();
  permissions.invalidate("system");
  assert.equal(permissions.ready(), false);

  const restarted = createAudioPermissions({
    bridge: { async getAudioPermissionStatus() { return { ok: true, scope: macScope }; } },
    selection: () => ({ system: true }),
    onChange() {}
  });
  await restarted.refresh();
  assert.equal(restarted.ready(), false);
  assert.equal(savedChecks.get(stableKey), "unchecked");
});

test("a previous check never substitutes for the current macOS microphone status", async (t) => {
  const { permissions, status } = startRenderer(t, new Map([[stableKey, "verified"]]), {
    includeMic: true,
    microphone: "denied"
  });
  await permissions.refresh();
  assert.equal(status("system"), "Previously checked");
  assert.equal(status("microphone"), "Access is off");
  assert.equal(permissions.ready(), false);
});

test("a new macOS version does not reuse an earlier system audio check", async (t) => {
  const { permissions } = startRenderer(t, new Map([[legacyKey, "verified"], [stableKey, "verified"]]), {
    scope: "darwin/28.0.0"
  });
  await permissions.refresh();
  assert.equal(permissions.ready(), false);
});

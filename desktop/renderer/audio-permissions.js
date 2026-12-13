import { checkAudioInput, waitForAudioCheck } from "./audio-access-check.js";

const audioSources = ["system", "microphone"];
const readyStates = new Set(["granted", "verified", "previous"]);
const labels = {
  unchecked: "Needs access check", checking: "Checking…", verified: "Verified", previous: "Previously checked",
  granted: "Allowed", denied: "Access is off", restricted: "Restricted by your system",
  failed: "Needs attention", off: "Off"
};

export function createAudioPermissions({ bridge, selection, screenshotsSelected, settingsSurface, isBusy, onChange }) {
  const byId = id => document.getElementById(id);
  const note = byId("permission-note");
  const rows = Object.fromEntries(audioSources.map(source => [source, {
    row: byId(`permission-${source}-row`), status: byId(`permission-${source}-status`),
    action: byId(`permission-${source}-action`), settings: byId(`permission-${source}-settings`)
  }]));
  const screen = {
    row: byId("permission-screen-row"), status: byId("permission-screen-status"),
    description: byId("screen-permission-description"), open: byId("permission-screen-settings"),
    help: byId("screen-permission-help"), reveal: byId("permission-screen-reveal-app"), reopen: byId("permission-screen-reopen")
  };
  let platform;
  let microphone = "unknown";
  let screenAccess = "unknown";
  let canRevealApp = false;
  let openedScreenSettings = false;
  const checked = { system: "unchecked", microphone: "unchecked" };
  let pending;
  let anotherProbeIsRunning = false;
  let refreshId = 0;

  function status(source) {
    if (!selection()[source]) return "off";
    if (pending?.source === source) return "checking";
    if (source === "microphone") {
      if (["denied", "restricted"].includes(microphone)) return microphone;
      if (["denied", "failed"].includes(checked.microphone)) return checked.microphone;
      if (microphone === "granted") return "granted";
      if (platform === "darwin") return "unchecked";
    }
    return checked[source];
  }

  function checking() { return Boolean(pending || anotherProbeIsRunning); }

  function ready() {
    const active = audioSources.filter(source => selection()[source]);
    return !checking() && active.length > 0 && active.every(source => readyStates.has(status(source)));
  }

  function screenshotsReady() { return !screenshotsSelected() || screenAccess === "granted"; }

  function render() {
    const disabled = !settingsSurface || isBusy() || checking();
    for (const source of audioSources) {
      const ui = rows[source];
      const value = status(source);
      const usable = readyStates.has(value);
      const nativeMicBlocked = source === "microphone" && ["denied", "restricted"].includes(microphone);
      const hasSettings = platform === "darwin" || platform === "win32";
      ui.row.dataset.ready = String(usable);
      ui.status.textContent = source === "microphone" && value === "unchecked" ? "Needs access" : labels[value];
      ui.status.previousElementSibling.hidden = !usable;
      ui.action.hidden = value === "off" || (source === "microphone" && usable) || (nativeMicBlocked && hasSettings);
      ui.action.disabled = disabled;
      ui.action.textContent = value === "checking" ? "Checking…"
        : source === "microphone" && platform === "darwin" && microphone !== "granted" ? "Allow microphone"
          : usable || value === "failed" || value === "denied" ? "Check again" : "Check audio";
      ui.settings.hidden = !hasSettings || !["denied", "restricted", "failed"].includes(value);
      ui.settings.disabled = disabled;
    }

    const needsScreenAccess = screenshotsSelected() && screenAccess !== "granted";
    const screenReady = screenshotsSelected() && screenAccess === "granted";
    screen.row.dataset.ready = String(screenReady);
    screen.description.textContent = platform === "darwin" ? "Uses Screen Recording access" : "Analyze an image of your display";
    screen.status.textContent = screenReady ? "Allowed" : needsScreenAccess ? "Needs access" : "Off";
    screen.status.previousElementSibling.hidden = !screenReady;
    screen.open.hidden = !needsScreenAccess || platform !== "darwin";
    screen.help.hidden = screen.open.hidden;
    screen.reveal.hidden = !canRevealApp;
    screen.reopen.hidden = !canRevealApp || !openedScreenSettings;
    screen.open.disabled = disabled;
    screen.reveal.disabled = disabled;
    screen.reopen.disabled = disabled;
  }

  function changed() { render(); onChange(); }

  function inform(message) {
    note.textContent = message;
    note.hidden = !message;
  }

  async function refresh() {
    const id = ++refreshId;
    const result = await bridge.getAudioPermissionStatus().catch(() => null);
    if (id !== refreshId) return;
    const checks = result?.checks;
    const next = result?.ok ? result.microphone : "unknown";
    const nextScreen = result?.ok ? result.screen : "unknown";
    const busy = result?.setupProbeBusy === true && !pending;
    const available = result?.canRevealApp === true;
    const previousSystem = checked.system;
    const previousMicrophone = checked.microphone;
    if (next !== microphone) checked.microphone = "unchecked";
    for (const source of audioSources) {
      if (checks?.[source] === true && !readyStates.has(checked[source])) checked[source] = "previous";
      if (checks?.[source] === false && checked[source] !== "denied") checked[source] = "failed";
    }
    if (next === microphone && nextScreen === screenAccess && busy === anotherProbeIsRunning
      && available === canRevealApp && previousSystem === checked.system && previousMicrophone === checked.microphone) return;
    microphone = next;
    screenAccess = nextScreen;
    anotherProbeIsRunning = busy;
    canRevealApp = available;
    changed();
  }

  function invalidate(source) {
    if (!audioSources.includes(source)) return;
    checked[source] = "failed";
    void bridge.invalidateAudioCheck(source).catch(() => {});
    changed();
  }

  async function check(source) {
    if (!settingsSurface || isBusy() || checking() || !selection()[source]) return;
    const abort = new AbortController();
    const operation = { source, abort };
    pending = operation;
    inform("");
    changed();
    const timer = window.setTimeout(() => abort.abort(), 20_000);
    let id;
    let outcome = null;
    try {
      const result = await waitForAudioCheck(bridge.beginAudioProbe(source), abort.signal, late => {
        if (late?.ok) void bridge.finishAudioProbe(late.id).catch(() => {});
      });
      if (!result?.ok) throw new Error(result?.error || "Wait for the current audio check to finish.");
      id = result.id;
      abort.signal.throwIfAborted();
      if (source === "microphone" && platform === "darwin" && microphone !== "granted") {
        const result = await waitForAudioCheck(bridge.requestMicrophoneAccess(id), abort.signal);
        outcome = result?.granted === true;
        if (!outcome) inform("Allow microphone access in system settings or turn off this source.");
      } else {
        if (source === "system" && platform === "darwin") {
          const result = await waitForAudioCheck(bridge.checkSystemAudio(id), abort.signal);
          if (!result?.ok) throw new DOMException("System audio check failed", result?.name);
        } else {
          await checkAudioInput(source, abort.signal);
        }
        abort.signal.throwIfAborted();
        outcome = true;
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        if (id === undefined) inform(error?.message || "The audio check could not start.");
        else {
          outcome = false;
          const denied = ["NotAllowedError", "SecurityError"].includes(error?.name);
          checked[source] = denied ? "denied" : "failed";
          inform(source === "system"
            ? "Check that sound is playing and that psiu has system audio access, then try again."
            : "Check your microphone access and try again.");
        }
      } else if (!document.hidden) inform("The audio check ended. Try again when you're ready.");
    } finally {
      window.clearTimeout(timer);
      if (id !== undefined) {
        const result = await bridge.finishAudioProbe(id, abort.signal.aborted ? null : outcome).catch(() => null);
        if (result?.checks?.[source] === true && outcome === true && !abort.signal.aborted) checked[source] = "verified";
      }
      if (pending === operation) {
        pending = null;
        changed();
      }
      void refresh();
    }
  }

  async function openSettings(source) {
    if (!settingsSurface || isBusy() || checking()) return;
    if (source === "screen") {
      openedScreenSettings = true;
      render();
    }
    inform(source === "system" && platform === "darwin"
      ? "Allow psiu under System Audio Recording Only, then check meeting audio again." : "");
    const result = await bridge.openAudioSettings(source).catch(() => null);
    if (!result?.ok) inform("Open your system settings to review access, then return here.");
  }

  function cancel() { pending?.abort.abort(); }

  if (settingsSurface) {
    for (const source of audioSources) {
      rows[source].action.addEventListener("click", () => void check(source));
      rows[source].settings.addEventListener("click", () => void openSettings(source));
    }
    screen.open.addEventListener("click", () => void openSettings("screen"));
    screen.reveal.addEventListener("click", () => void bridge.revealAppForPermissions());
    screen.reopen.addEventListener("click", () => void bridge.reopenAfterPermissions());
    bridge.onAudioProbeCanceled?.(cancel);
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) cancel();
    else void refresh();
  });
  window.addEventListener("focus", () => void refresh());
  window.addEventListener("pagehide", cancel);
  return { ready, screenshotsReady, checking, render, refresh, invalidate, cancel,
    setPlatform(value) { platform = value; }
  };
}

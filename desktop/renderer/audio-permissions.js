import { checkAudioInput } from "./audio-access-check.js";

const sources = ["system", "microphone"];
const readyStates = new Set(["granted", "verified", "previous"]);
const labels = {
  unchecked: "Needs access check", checking: "Checking…", verified: "Verified", previous: "Previously checked",
  granted: "Allowed", denied: "Access is off", restricted: "Restricted by your system",
  failed: "Needs attention", off: "Off for this meeting"
};
const defaultNote = "The audio check is brief. Nothing is saved or transcribed.";

export function createAudioPermissions({ bridge, selection, isBusy, onChange, chooseSources }) {
  const byId = id => document.getElementById(id);
  const dialog = byId("audio-permissions-dialog");
  const done = byId("permission-done");
  const note = byId("permission-note");
  const rows = Object.fromEntries(sources.map(source => [source, {
    row: byId(`permission-${source}-row`), status: byId(`permission-${source}-status`),
    action: byId(`permission-${source}-action`), settings: byId(`permission-${source}-settings`)
  }]));
  let platform;
  let cacheKey;
  let microphone = "unknown";
  const checked = { system: "unchecked", microphone: "unchecked" };
  let pending;
  let refreshId = 0;
  let timer;
  let settingsReturn;
  let leftWindow = false;

  function status(source) {
    if (!selection()[source]) return "off";
    if (pending?.source === source) return "checking";
    if (source === "microphone") {
      if (["denied", "restricted"].includes(microphone)) return microphone;
      if (["denied", "failed"].includes(checked.microphone)) return checked.microphone;
      if (microphone === "granted") return "granted";
    }
    return checked[source];
  }

  function ready() {
    const selected = sources.filter(source => selection()[source]);
    return !pending && selected.length > 0 && selected.every(source => readyStates.has(status(source)));
  }

  function render() {
    for (const source of sources) {
      const ui = rows[source];
      const value = status(source);
      const usable = readyStates.has(value);
      const blocked = value === "denied" || value === "restricted";
      const hasSettings = platform === "darwin" || platform === "win32";
      ui.row.dataset.ready = String(usable);
      const label = source === "microphone" && value === "unchecked" ? "Permission needed" : labels[value];
      if (ui.status.textContent !== label) ui.status.textContent = label;
      ui.status.previousElementSibling.hidden = !usable;
      const nativeMicBlocked = source === "microphone" && ["denied", "restricted"].includes(microphone);
      ui.action.hidden = value === "off" || (source === "microphone" && usable) || (nativeMicBlocked && hasSettings);
      ui.action.disabled = Boolean(pending);
      ui.action.textContent = value === "checking" ? "Checking…" : usable || value === "failed" || blocked ? "Check again"
        : source === "microphone" && platform === "darwin" ? "Allow microphone" : "Check access";
      ui.settings.hidden = !hasSettings || (!blocked && value !== "failed");
      ui.settings.disabled = Boolean(pending);
    }
    done.disabled = !ready();
  }

  function changed() { render(); onChange(); }

  // System audio has no passive Electron permission query. Save check history
  // separately from the live capture result.
  function rememberSystem(value) {
    if (!cacheKey) return;
    try {
      localStorage.setItem(cacheKey, value ? "verified" : "unchecked");
    } catch { /* A session can still verify access without persistent storage. */ }
  }

  function restoreSystemCheck() {
    const saved = localStorage.getItem(cacheKey);
    if (saved !== null) return saved === "verified";
    if (!cacheKey.startsWith("psiu.audio-access.1/darwin/")) return false;

    // Earlier Mac builds appended a version and build timestamp to the scope.
    const legacyPrefix = `${cacheKey}/`;
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(legacyPrefix) && localStorage.getItem(key) === "verified") {
        rememberSystem(true);
        return true;
      }
    }
    return false;
  }

  async function refresh() {
    const id = ++refreshId;
    const result = await bridge.getAudioPermissionStatus().catch(() => null);
    if (id !== refreshId) return;
    const next = result?.ok ? result.microphone : "unknown";
    let restored = false;
    if (!cacheKey && result?.scope) {
      cacheKey = `psiu.audio-access.1/${result.scope}`;
      try {
        if (checked.system === "unchecked" && restoreSystemCheck()) {
          checked.system = "previous";
          restored = true;
        }
      } catch { /* Storage is optional. */ }
    }
    if (next === microphone && !restored) return;
    if (next !== microphone) checked.microphone = "unchecked";
    microphone = next;
    changed();
  }

  function invalidate(source) {
    if (!sources.includes(source)) return;
    checked[source] = "failed";
    if (source === "system") rememberSystem(false);
    changed();
  }

  async function check(source, returning = false) {
    if (isBusy() || pending || !dialog.open || !selection()[source]) return;
    const abort = new AbortController();
    pending = { source, abort };
    note.textContent = defaultNote;
    changed();
    try {
      if (source === "microphone" && platform === "darwin" && microphone === "not-determined") {
        await bridge.requestMicrophoneAccess();
        if (abort.signal.aborted) return;
        await refresh();
        if (!abort.signal.aborted && microphone !== "granted") {
          note.textContent = "Allow microphone access in System Settings, or turn off this source in Meeting setup.";
        }
      } else {
        await checkAudioInput(source, abort.signal);
        abort.signal.throwIfAborted();
        checked[source] = "verified";
        if (source === "system") rememberSystem(true);
      }
    } catch (error) {
      if (!abort.signal.aborted) {
        if (source === "system") rememberSystem(false);
        if (returning && ["InvalidStateError", "NotAllowedError"].includes(error.name)) {
          checked[source] = "unchecked";
          note.textContent = "Choose Check access to verify the change you made in Settings.";
        } else {
          const denied = error.name === "NotAllowedError" || error.name === "SecurityError";
          checked[source] = denied ? "denied" : "failed";
          note.textContent = denied
            ? "Allow access in your system settings, then return here."
            : `Check your ${source === "system" ? "sound output and system audio access" : "microphone input and access"}, then try again.`;
          if (source === "system" && platform === "darwin" && !denied) {
            note.textContent = "Check your sound output and system audio access. If access is on, quit and reopen psiu.";
          }
        }
      }
    } finally {
      if (pending?.abort === abort) {
        pending = null;
        changed();
        if (dialog.open && ready() && dialog.contains(document.activeElement)
            && (document.activeElement.disabled || document.activeElement.hidden)) done.focus();
      }
    }
  }

  async function goToSettings(source) {
    if (!dialog.open || isBusy() || pending) return;
    settingsReturn = source;
    leftWindow = false;
    note.textContent = source === "system" && platform === "darwin"
      ? "Allow psiu under System Audio Recording Only, then return here."
      : "Update access in your system settings, then return here.";
    const result = await bridge.openAudioSettings(source).catch(() => null);
    if (!result?.ok && settingsReturn === source) {
      settingsReturn = null;
      note.textContent = "Open your system settings to check audio access, then return here.";
    }
  }

  function onFocus() {
    if (document.hidden || isBusy()) return;
    void refresh();
    if (!dialog.open || !leftWindow || !settingsReturn) return;
    const source = settingsReturn;
    settingsReturn = null;
    leftWindow = false;
    if (source === "system") void check(source, true);
  }

  function open() {
    if (dialog.open || isBusy()) return;
    note.textContent = defaultNote;
    render();
    dialog.showModal();
    byId("audio-permissions-title").focus();
    void refresh();
    timer = window.setInterval(() => { if (!document.hidden && !isBusy()) void refresh(); }, 1200);
  }

  function cancel() {
    settingsReturn = null;
    window.clearInterval(timer);
    if (!pending) return;
    const previous = pending;
    pending = null;
    previous.abort.abort();
    changed();
  }

  for (const source of sources) {
    rows[source].action.addEventListener("click", () => void check(source));
    rows[source].settings.addEventListener("click", () => void goToSettings(source));
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) onFocus(); });
  window.addEventListener("blur", () => { if (settingsReturn) leftWindow = true; });
  window.addEventListener("focus", onFocus);
  window.addEventListener("pagehide", cancel);
  byId("close-audio-permissions").addEventListener("click", () => dialog.close());
  done.addEventListener("click", () => { if (ready()) dialog.close(); });
  byId("permission-choose-sources").addEventListener("click", () => { dialog.close(); chooseSources(); });
  dialog.addEventListener("close", () => { if (!dialog.open) cancel(); });
  return { open, ready, render, refresh, invalidate, cancel,
    setPlatform(value) { platform = value; }
  };
}

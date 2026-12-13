// Chromium permission and macOS privacy consent are separate gates. Only a
// request from the current trusted renderer may show the native microphone prompt.
export function hasCapturePermission({ platform, permission, details, isTrusted, systemPreferences }) {
  try {
    if (!isTrusted()) return false;
    if (platform !== "darwin" || permission !== "media" || details?.mediaType === "video") return true;
    // Returning true here can bypass the request handler. Until macOS grants
    // microphone access, let Chromium reach the explicit native-consent request.
    return systemPreferences.getMediaAccessStatus("microphone") === "granted";
  } catch {
    return false;
  }
}

export async function authorizeCapturePermission({
  platform,
  permission,
  details,
  isTrusted,
  systemPreferences
}) {
  try {
    if (!isTrusted()) return false;
    const requestsMicrophone = permission === "media"
      && (!details?.mediaTypes?.length || details.mediaTypes.includes("audio"));
    if (platform !== "darwin" || !requestsMicrophone) return true;

    const status = systemPreferences.getMediaAccessStatus("microphone");
    if (status === "granted") return true;
    // A previous denial must be changed in System Settings. macOS will not
    // show the prompt again, and restricted/unknown states cannot be approved.
    if (status !== "not-determined") return false;

    const granted = await systemPreferences.askForMediaAccess("microphone");
    return granted === true && isTrusted();
  } catch {
    return false;
  }
}

export function microphoneAccessStatus(platform, systemPreferences) {
  if (platform !== "darwin" && platform !== "win32") return "unknown";
  try {
    return systemPreferences.getMediaAccessStatus("microphone");
  } catch {
    return "unknown";
  }
}

export function screenAccessStatus(platform, systemPreferences) {
  if (platform === "win32") return "granted";
  if (platform !== "darwin") return "unknown";
  try {
    return systemPreferences.getMediaAccessStatus("screen");
  } catch {
    return "unknown";
  }
}

export function audioSettingsUrl(platform, source) {
  if (platform === "darwin") {
    if (!["microphone", "system", "screen"].includes(source)) return null;
    const pane = source === "microphone" ? "Privacy_Microphone" : "Privacy_ScreenCapture";
    return `x-apple.systempreferences:com.apple.preference.security?${pane}`;
  }
  if (platform === "win32") {
    if (source === "microphone") return "ms-settings:privacy-microphone";
    if (source === "system") return "ms-settings:sound";
  }
  return null;
}

// Runs in psiu's trusted file frame to import the old Chromium profile marker.
// Only a boolean leaves the frame.
export function readLegacySystemAudioCheck(scope) {
  try {
    const key = `psiu.audio-access.1/${scope}`;
    const saved = localStorage.getItem(key);
    if (saved !== null || !scope.startsWith("darwin/")) return saved === "verified";
    for (let index = 0; index < localStorage.length; index += 1) {
      const entry = localStorage.key(index);
      if (entry?.startsWith(`${key}/`) && localStorage.getItem(entry) === "verified") return true;
    }
  } catch { /* A new or inaccessible profile has no importable check. */ }
  return false;
}

export function createSetupAudioProbe(now = Date.now) {
  let current = null;
  let sequence = 0;

  function busy() {
    if (current && current.expiresAt <= now()) current = null;
    return current !== null;
  }

  function begin(frame, source) {
    if (!frame || !["microphone", "system"].includes(source) || busy()) return null;
    current = { frame, source, id: ++sequence, expiresAt: now() + 10_000, claimed: false, canceled: false };
    return current.id;
  }

  function canClaim(frame, source, id = current?.id) {
    return busy() && current.frame === frame && current.source === source && current.id === id
      && !current.claimed && !current.canceled;
  }

  function claim(frame, source, id) {
    if (!canClaim(frame, source, id)) return false;
    current.claimed = true;
    current.expiresAt = now() + 25_000;
    return true;
  }

  function finish(frame, id) {
    if (!busy() || current.frame !== frame || current.id !== id) return null;
    const { source, claimed, canceled } = current;
    current = null;
    return { source, claimed, canceled };
  }

  function cancel() {
    if (!busy()) return false;
    if (current.claimed) current.canceled = true;
    else current = null;
    return true;
  }

  function isClaimed(frame, id) {
    return busy() && current.frame === frame && current.id === id && current.claimed && !current.canceled;
  }

  function clear() { current = null; }

  return { begin, busy, canClaim, claim, finish, cancel, isClaimed, clear };
}

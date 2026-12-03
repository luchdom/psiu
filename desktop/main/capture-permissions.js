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

export function audioSettingsUrl(platform, source) {
  if (source !== "microphone" && source !== "system") return null;
  if (platform === "darwin") {
    const pane = source === "microphone" ? "Privacy_Microphone" : "Privacy_ScreenCapture";
    return `x-apple.systempreferences:com.apple.preference.security?${pane}`;
  }
  if (platform === "win32") return source === "microphone" ? "ms-settings:privacy-microphone" : "ms-settings:sound";
  return null;
}

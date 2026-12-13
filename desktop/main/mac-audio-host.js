import { pathToFileURL } from "node:url";
import { isExactRendererFrame, isExactRendererPermissionRequest, isTrustedFileOrigin } from "./platform.js";

export function createMacAudioHost({ BrowserWindow, audioSession, entry, preload, microphoneAllowed, onFailure }) {
  const url = pathToFileURL(entry).href;
  let current = null;

  function ownsFrame(frame) {
    return Boolean(current?.enabled() && !current.window.isDestroyed()
      && isExactRendererFrame(frame, current.window.webContents.mainFrame, url));
  }

  const canUseLoopback = () => current?.sources.system && !current.displayClaimed;
  const canUseMicrophone = () => current?.sources.microphone && microphoneAllowed();

  audioSession.setPermissionCheckHandler((contents, permission, origin, details) => Boolean(
    contents === current?.window.webContents && ownsFrame(contents?.mainFrame)
    && isTrustedFileOrigin(origin) && details?.isMainFrame === true
    && permission === "media" && details.mediaType === "audio" && canUseMicrophone()
  ));
  audioSession.setPermissionRequestHandler((contents, permission, reply, details) => {
    const exact = contents === current?.window.webContents && ownsFrame(contents?.mainFrame)
      && isExactRendererPermissionRequest(details, url);
    const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : null;
    // Electron 44 calls this empty "media" request for getDisplayMedia and
    // for the older desktop getUserMedia path. Only this fixed page may use it.
    const loopback = permission === "display-capture" || (permission === "media" && types?.length === 0);
    const microphone = permission === "media" && types?.length === 1 && types[0] === "audio";
    reply(Boolean(exact && ((loopback && canUseLoopback()) || (microphone && canUseMicrophone()))));
  });
  audioSession.setDisplayMediaRequestHandler((request, reply) => {
    if (!ownsFrame(request.frame) || !isTrustedFileOrigin(request.securityOrigin) || !canUseLoopback()
      || !request.userGesture || !request.audioRequested || !request.videoRequested) {
      reply(null);
      return;
    }
    current.displayClaimed = true;
    // Chromium requires a video source. Never select a physical display here.
    reply({ video: request.frame, audio: "loopback" });
  }, { useSystemPicker: false });
  audioSession.on("will-download", (event) => event.preventDefault());

  function close(operation) {
    if (current !== operation) return;
    current = null;
    operation.resolveClosed();
    if (!operation.window.isDestroyed()) operation.window.destroy();
  }

  function open(kind, sources, enabled) {
    if (current || !enabled()) return null;
    const window = new BrowserWindow({
      show: false, focusable: false, skipTaskbar: true, width: 240, height: 120,
      webPreferences: {
        session: audioSession, preload, sandbox: true, contextIsolation: true,
        nodeIntegration: false, webSecurity: true, devTools: false, backgroundThrottling: false
      }
    });
    const operation = { window, kind, sources, enabled, displayClaimed: false, recording: false, stop: null };
    operation.closed = new Promise((resolve) => { operation.resolveClosed = () => resolve(null); });
    current = operation;
    const lost = () => {
      if (current !== operation) return;
      const interrupted = operation.recording && !operation.stop && enabled();
      close(operation);
      if (interrupted) onFailure(sources.system ? "system" : "microphone");
    };
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => event.preventDefault());
    contents.on("will-navigate", (event) => event.preventDefault());
    contents.on("will-attach-webview", (event) => event.preventDefault());
    contents.once("render-process-gone", lost);
    window.once("unresponsive", lost);
    window.once("closed", lost);
    return operation;
  }

  async function run(operation, command, { load = false, timeoutMs = 15_000 } = {}) {
    let timeout;
    try {
      const contents = operation.window.webContents;
      const call = (async () => {
        if (load) await operation.window.loadFile(entry);
        if (!ownsFrame(contents.mainFrame) || current !== operation) return null;
        return contents.executeJavaScript(command, load);
      })();
      return await Promise.race([
        call, operation.closed, new Promise((resolve) => { timeout = setTimeout(() => resolve(null), timeoutMs); })
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function probe(enabled) {
    const operation = open("probe", { system: true, microphone: false }, enabled);
    if (!operation) return null;
    try {
      return await run(operation, "psiuAudioCapture.probe()", { load: true });
    } finally {
      close(operation);
    }
  }

  async function start(sources, enabled) {
    const operation = open("meeting", sources, enabled);
    if (!operation) return null;
    const options = JSON.stringify({ system: sources.system === true, microphone: sources.microphone === true });
    const result = await run(operation, `psiuAudioCapture.start(${options})`, { load: true });
    if (result?.ok && current === operation && enabled()) {
      operation.recording = true;
      return result;
    }
    close(operation);
    return result?.ok ? null : result;
  }

  async function stop() {
    const operation = current;
    if (operation?.kind !== "meeting") return true;
    if (!operation.recording) {
      close(operation);
      return true;
    }
    operation.stop ??= run(operation, "psiuAudioCapture.stop()", { timeoutMs: 4_000 })
      .then(result => result?.ok === true).finally(() => close(operation));
    return operation.stop;
  }

  return {
    probe, start, stop,
    abort(kind) { if (current && (!kind || current.kind === kind)) close(current); },
    acceptsMeetingEvent(event) {
      return current?.kind === "meeting" && event.sender === current.window.webContents && ownsFrame(event.senderFrame);
    }
  };
}

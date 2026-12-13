import { CaptureStartCancelled, describeCaptureError, MeetingCaptureError } from "./capture-controller.js";

export function createMacCaptureClient({ bridge, onActivityChange, onSourceState, onInterruption }) {
  let active = false;
  let currentSessionId = null;
  function setActive(next) {
    if (active === next) return;
    active = next;
    onActivityChange();
  }

  function readError(error, track) {
    return error?.code && error.message
      ? new MeetingCaptureError(error.code, error.message, track)
      : describeCaptureError(error, track);
  }

  bridge.onAudioCaptureState((event) => {
    if (!currentSessionId || currentSessionId !== event.sessionId) return;
    switch (event.type) {
      case "activity": setActive(event.active); break;
      case "source": onSourceState(event.track, event.state, event.message); break;
      case "interruption": onInterruption(event.track, readError(event.error, event.track)); break;
    }
  });

  async function stop() {
    const sessionId = currentSessionId;
    if (!sessionId) return;
    try {
      if (!(await bridge.stopAudioCapture(sessionId))?.ok) throw new Error("Audio capture did not stop normally.");
    } finally {
      if (currentSessionId === sessionId) {
        currentSessionId = null;
        setActive(false);
      }
    }
  }

  return {
    get active() { return active; },
    async start(sources, { signal, sessionId } = {}) {
      const abort = () => { void stop().catch(() => {}); };
      if (signal?.aborted) throw new CaptureStartCancelled();
      currentSessionId = sessionId;
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const result = await bridge.startAudioCapture(sessionId);
        if (signal?.aborted || currentSessionId !== sessionId) throw new CaptureStartCancelled();
        if (!result?.ok) throw readError(result?.error, result?.error?.track ?? (sources.system ? "system" : "microphone"));
        setActive(true);
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    },
    stop
  };
}

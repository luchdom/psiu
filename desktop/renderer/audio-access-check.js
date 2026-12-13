import { requestSystemAudio } from "./capture-controller.js";

export function waitForAudioCheck(operation, signal, discard) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    operation.then(value => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) discard?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

function stopTracks(stream) {
  for (const track of stream.getTracks()) track.stop();
}

// Read one delivered frame from the input itself. A silent frame is valid.
// Close the frame without copying its samples or passing it to transcription.
export async function checkAudioInput(source, signal) {
  signal.throwIfAborted();
  const request = source === "system"
    ? requestSystemAudio()
    : navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  const stream = await waitForAudioCheck(request, signal, stopTracks);
  const track = stream.getAudioTracks()[0];
  const failed = () => new DOMException("Audio input did not start", "NotReadableError");
  let reader;
  let timer;
  const cancelRead = () => { void reader?.cancel().catch(() => {}); };
  try {
    signal.throwIfAborted();
    if (track?.readyState !== "live") throw failed();
    reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader();
    signal.addEventListener("abort", cancelRead, { once: true });
    track.addEventListener("ended", cancelRead, { once: true });
    timer = setTimeout(cancelRead, 6000);
    while (!signal.aborted && track.readyState === "live") {
      const { done, value } = await reader.read();
      if (done) break;
      try {
        if (!signal.aborted && !track.muted && track.readyState === "live" && value.numberOfFrames > 0) return;
      } finally {
        value.close();
      }
    }
    signal.throwIfAborted();
    throw failed();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancelRead);
    track?.removeEventListener("ended", cancelRead);
    stopTracks(stream);
    if (reader) {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

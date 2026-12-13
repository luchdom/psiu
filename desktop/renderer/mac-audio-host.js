import { CaptureController, describeCaptureError } from "./capture-controller.js";
import { checkAudioInput } from "./audio-access-check.js";

const bridge = window.audioHost;
const describe = (error) => ({ code: error.code, message: error.message, track: error.track });
const capture = new CaptureController({
  bridge,
  onActivityChange: (active) => bridge.notify({ type: "activity", active }),
  onSourceState: (track, state, message) => bridge.notify({ type: "source", track, state, message }),
  onInterruption: (track, error) => bridge.notify({
    type: "interruption", track, error: describe(describeCaptureError(error, track))
  })
});

window.psiuAudioCapture = Object.freeze({
  async probe() {
    try {
      await checkAudioInput("system", AbortSignal.timeout(12_000));
      return { ok: true };
    } catch (error) {
      return { ok: false, name: error.name };
    }
  },
  async start(sources) {
    try {
      await capture.start(sources);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: describe(error) };
    }
  },
  async stop() {
    await capture.stop();
    return { ok: true };
  }
});

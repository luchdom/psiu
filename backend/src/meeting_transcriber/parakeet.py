"""Apple Silicon Parakeet inference through an offline native Core ML helper."""

from __future__ import annotations

import base64
from collections.abc import Callable, Sequence
import json
import math
import os
from pathlib import Path
import platform
import selectors
import shutil
import subprocess
import sys
import time

from .engine import EngineSettings, ModelLoadProgress, ProgressSink, TranscriptionResult, _model_root
from .model_manifest import ModelManifest, get_model_manifest
from .provisioning import ModelIntegrityError, provision_directory, remove_staging_entry, verify_directory
from .segmentation import InferenceJob


PARAKEET_MODEL_ID = "parakeet-ultra"
MAX_AUDIO_BYTES = 640_000
MAX_HELPER_LINE_BYTES = 200_000


def native_helper_path() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).with_name("meeting-transcriber-parakeet")
    return (
        Path(__file__).resolve().parents[3]
        / "build" / "sidecar" / "meeting-transcriber-sidecar" / "meeting-transcriber-parakeet"
    )


class ParakeetEngine:
    def __init__(
        self,
        progress_sink: ProgressSink | None = None,
        *,
        manifest_provider: Callable[[], ModelManifest] = get_model_manifest,
        helper_command: Sequence[str] | None = None,
        local_model_directories: Sequence[Path] | None = None,
        load_timeout: float = 180.0,
        inference_timeout: float = 30.0,
    ) -> None:
        self.settings = EngineSettings(model=PARAKEET_MODEL_ID)
        self._manifest_provider = manifest_provider
        self._progress_sink = progress_sink
        self._helper_command = tuple(helper_command) if helper_command is not None else None
        self._local_directories = tuple(local_model_directories) if local_model_directories is not None else (
            Path.home() / "Library" / "Application Support" / "NotchBuddy" / "Models" / PARAKEET_MODEL_ID,
        )
        self._load_timeout = load_timeout
        self._inference_timeout = inference_timeout
        self._process: subprocess.Popen[bytes] | None = None
        self._buffer = bytearray()

    def set_progress_sink(self, progress_sink: ProgressSink | None) -> None:
        self._progress_sink = progress_sink

    def configure(self, settings: EngineSettings) -> None:
        if settings.model != PARAKEET_MODEL_ID:
            raise ValueError("The native Parakeet engine requires Parakeet Ultra")
        if settings.download_root != self.settings.download_root:
            self.close()
        self.settings = settings

    def prepare(self) -> None:
        if sys.platform != "darwin" or platform.machine() != "arm64":
            raise RuntimeError("Parakeet Ultra requires an Apple Silicon Mac. Choose a Whisper model.")
        command = self._helper_command or (str(native_helper_path()),)
        if not Path(command[0]).is_file() or not os.access(command[0], os.X_OK):
            raise RuntimeError("The native Parakeet helper is missing. Rebuild or reinstall the macOS app, or choose Whisper.")
        spec = self._manifest_provider().asr_model(PARAKEET_MODEL_ID)
        # FluidAudio resolves the fixed model folder inside the supplied directory's parent.
        target = _model_root(self.settings) / f"{spec.id}-{spec.revision}" / PARAKEET_MODEL_ID
        self._emit("checking_cache")

        def fetch(staging: Path) -> None:
            for source in self._local_directories:
                try:
                    verify_directory(source, spec.files)
                except ModelIntegrityError:
                    continue
                for item in spec.files:
                    destination = staging / item.path
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(source / item.path, destination, follow_symlinks=False)
                return
            from huggingface_hub import snapshot_download

            self._emit("downloading")
            snapshot_download(
                repo_id=spec.repository,
                revision=spec.revision,
                local_dir=staging,
                allow_patterns=[item.path for item in spec.files],
            )
            remove_staging_entry(staging, ".cache")

        resolved = provision_directory(
            target=target, files=spec.files, fetch_to_staging=fetch, progress=self._emit
        )
        if self._process is not None and self._process.poll() is None:
            return
        self.close()
        self._emit("initializing")
        try:
            self._process = subprocess.Popen(
                [*command, "--model-dir", str(resolved)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                bufsize=0,
                close_fds=True,
            )
            assert self._process.stdin is not None and self._process.stdout is not None
            os.set_blocking(self._process.stdin.fileno(), False)
            os.set_blocking(self._process.stdout.fileno(), False)
            if self._exchange(None, self._load_timeout) != {"type": "ready", "protocol": 1}:
                raise RuntimeError("The native Parakeet helper could not load the verified model.")
        except Exception:
            self.close()
            raise

    def transcribe(self, job: InferenceJob, language: str | None) -> TranscriptionResult:
        if not job.pcm_s16le or len(job.pcm_s16le) > MAX_AUDIO_BYTES or len(job.pcm_s16le) % 2:
            raise ValueError("Parakeet requires at most 20 seconds of mono 16 kHz PCM per job")
        if self._process is None or self._process.poll() is not None:
            self.prepare()
        try:
            result = self._exchange({
                "type": "transcribe",
                "pcm_s16le_base64": base64.b64encode(job.pcm_s16le).decode("ascii"),
            }, self._inference_timeout)
            if set(result) != {"type", "text", "language", "language_probability"} or result["type"] != "transcript":
                raise ValueError("Unexpected native response")
            text = result["text"]
            detected = result["language"]
            probability = result["language_probability"]
            if not isinstance(text, str) or len(text) > 20_000:
                raise ValueError("Invalid native text")
            if detected is not None and (not isinstance(detected, str) or not 1 <= len(detected) <= 64):
                raise ValueError("Invalid native language")
            if probability is not None and (
                isinstance(probability, bool) or not isinstance(probability, (int, float))
                or not math.isfinite(probability) or not 0 <= probability <= 1
            ):
                raise ValueError("Invalid native language probability")
            return TranscriptionResult(text=text.strip(), language=detected, language_probability=probability)
        except Exception as exc:
            self.close()
            raise RuntimeError("Native Parakeet transcription failed. Stop and retry, or choose Whisper.") from exc

    def close(self) -> None:
        process, self._process = self._process, None
        self._buffer.clear()
        if process is None:
            return
        if process.stdin is not None:
            process.stdin.close()
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)
        finally:
            if process.stdout is not None:
                process.stdout.close()

    def _exchange(self, request: dict[str, object] | None, timeout: float) -> dict[str, object]:
        process = self._process
        assert process is not None and process.stdin is not None and process.stdout is not None
        pending = memoryview(json.dumps(request, separators=(",", ":")).encode() + b"\n") if request is not None else memoryview(b"")
        deadline = time.monotonic() + timeout
        with selectors.DefaultSelector() as selector:
            selector.register(process.stdout, selectors.EVENT_READ)
            if pending:
                selector.register(process.stdin, selectors.EVENT_WRITE)
            while True:
                newline = self._buffer.find(b"\n")
                if newline >= 0:
                    if pending:
                        raise RuntimeError("The native helper replied before accepting its input")
                    line = bytes(self._buffer[:newline])
                    del self._buffer[:newline + 1]
                    value = json.loads(line)
                    if not isinstance(value, dict):
                        raise RuntimeError("The native helper emitted invalid JSONL")
                    return value
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError("The native Parakeet helper timed out")
                for key, _events in selector.select(remaining):
                    if key.fileobj is process.stdin:
                        try:
                            pending = pending[os.write(process.stdin.fileno(), pending):]
                        except BlockingIOError:
                            continue
                        if not pending:
                            selector.unregister(process.stdin)
                    else:
                        try:
                            chunk = os.read(process.stdout.fileno(), 65_536)
                        except BlockingIOError:
                            continue
                        if not chunk:
                            raise RuntimeError("The native Parakeet helper exited unexpectedly")
                        self._buffer.extend(chunk)
                        if len(self._buffer) > MAX_HELPER_LINE_BYTES:
                            raise RuntimeError("The native Parakeet helper response was too large")

    def _emit(self, phase: str) -> None:
        if self._progress_sink is not None:
            self._progress_sink(ModelLoadProgress(phase))

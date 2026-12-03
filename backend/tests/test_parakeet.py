from __future__ import annotations

from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from meeting_transcriber.engine import EngineSettings, FasterWhisperEngine, LocalTranscriptionEngine
from meeting_transcriber.model_manifest import ManifestFile, get_model_manifest
from meeting_transcriber.parakeet import PARAKEET_MODEL_ID, ParakeetEngine
from meeting_transcriber.provisioning import ModelIntegrityError
from meeting_transcriber.segmentation import InferenceJob


FILES = {"Encoder.mlmodelc/weights/weight.bin": b"test weights", "config.json": b"{}"}


@unittest.skipUnless(os.name == "posix", "The native helper pipe transport is macOS-only")
class ParakeetTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        self.source = self.root / "existing-model"
        self.write_files(self.source)
        manifest = get_model_manifest()
        files = tuple(ManifestFile(name, len(data), hashlib.sha256(data).hexdigest()) for name, data in FILES.items())
        self.manifest = replace(manifest, asr_models=tuple(
            replace(model, files=files) if model.id == PARAKEET_MODEL_ID else model
            for model in manifest.asr_models
        ))
        self.patch_platform = patch("meeting_transcriber.parakeet.sys.platform", "darwin")
        self.patch_machine = patch("meeting_transcriber.parakeet.platform.machine", return_value="arm64")
        self.patch_platform.start()
        self.patch_machine.start()
        self.addCleanup(self.patch_platform.stop)
        self.addCleanup(self.patch_machine.stop)

    def write_files(self, root: Path) -> None:
        for name, data in FILES.items():
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)

    def make_engine(self, response: str | None = None, *, wait: bool = False, **kwargs) -> ParakeetEngine:
        helper = self.root / "helper.py"
        result = response or json.dumps({
            "type": "transcript", "text": "Reunião amanhã. Olá!", "language": "pt", "language_probability": 0.97,
        }, ensure_ascii=False)
        helper.write_text(
            "import json, sys, time\n"
            "from pathlib import Path\n"
            "assert Path(sys.argv[2]).name=='parakeet-ultra'\n"
            "print(json.dumps({'type':'ready','protocol':1}),flush=True)\n"
            + ("time.sleep(15)\n" if wait else
               "for line in sys.stdin:\n"
               " request=json.loads(line)\n"
               " assert request['type']=='transcribe'\n"
               f" print({result!r},flush=True)\n"), encoding="utf-8"
        )
        engine = ParakeetEngine(
            manifest_provider=lambda: self.manifest,
            helper_command=(sys.executable, "-u", str(helper)),
            local_model_directories=(self.source,),
            **kwargs,
        )
        self.addCleanup(engine.close)
        engine.configure(EngineSettings(model=PARAKEET_MODEL_ID, download_root=str(self.root / "cache")))
        return engine

    def job(self, track="system", audio=b"\1\0" * 16) -> InferenceJob:
        return InferenceJob("session", "segment", 1, 0, 1, track, audio, True)

    def test_verified_local_import_keeps_native_process_for_both_tracks_and_language_changes(self) -> None:
        phases = []
        engine = self.make_engine(progress_sink=lambda event: phases.append(event.phase))
        with patch.dict(sys.modules, {"huggingface_hub": SimpleNamespace(snapshot_download=lambda **_: self.fail("downloaded"))}):
            engine.prepare()
            process = engine._process
            for track in ("system", "microphone"):
                result = engine.transcribe(self.job(track), "auto")
                self.assertEqual(result.text, "Reunião amanhã. Olá!")
                self.assertEqual(result.language, "pt")
                self.assertEqual(result.language_probability, 0.97)
            engine.configure(replace(engine.settings, language="pt", translation="en_to_pt_br"))
            engine.prepare()
            self.assertIs(engine._process, process)
        self.assertEqual(phases.count("initializing"), 1)
        self.assertEqual(phases.count("verifying"), 2)
        spec = self.manifest.asr_model(PARAKEET_MODEL_ID)
        imported = self.root / "cache" / f"{spec.id}-{spec.revision}" / PARAKEET_MODEL_ID
        self.assertEqual((imported / "config.json").read_bytes(), b"{}")
        self.assertEqual((self.source / "config.json").read_bytes(), b"{}")
        engine.close()
        self.assertIsNotNone(process.poll())

    def test_missing_local_download_is_pinned_and_allowlisted(self) -> None:
        calls = []
        def download(**kwargs):
            calls.append(kwargs)
            self.write_files(Path(kwargs["local_dir"]))
            (Path(kwargs["local_dir"]) / ".cache").mkdir()
        engine = self.make_engine()
        engine._local_directories = (self.root / "missing",)
        with patch.dict(sys.modules, {"huggingface_hub": SimpleNamespace(snapshot_download=download)}):
            engine.prepare()
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["revision"], self.manifest.asr_model(PARAKEET_MODEL_ID).revision)
        self.assertEqual(calls[0]["allow_patterns"], list(FILES))
        self.assertEqual(calls[0]["repo_id"], "FluidInference/parakeet-ultra-coreml")

    def test_corrupt_cached_weights_fail_before_native_load(self) -> None:
        engine = self.make_engine()
        spec = self.manifest.asr_model(PARAKEET_MODEL_ID)
        cached = self.root / "cache" / f"{spec.id}-{spec.revision}" / PARAKEET_MODEL_ID
        self.write_files(cached)
        (cached / "config.json").write_bytes(b"bad")
        with self.assertRaises(ModelIntegrityError):
            engine.prepare()
        self.assertIsNone(engine._process)

    def test_missing_helper_and_unsupported_platform_fail_before_provisioning(self) -> None:
        engine = self.make_engine()
        engine._helper_command = (str(self.root / "missing-helper"),)
        with self.assertRaisesRegex(RuntimeError, "helper is missing"):
            engine.prepare()
        with patch("meeting_transcriber.parakeet.platform.machine", return_value="x86_64"):
            with self.assertRaisesRegex(RuntimeError, "Apple Silicon"):
                engine.prepare()
        self.assertFalse((self.root / "cache").exists())

    def test_stalled_helper_input_times_out_and_process_is_reaped(self) -> None:
        engine = self.make_engine(wait=True, inference_timeout=0.1)
        engine.prepare()
        process = engine._process
        started = time.monotonic()
        with self.assertRaisesRegex(RuntimeError, "Native Parakeet transcription failed"):
            engine.transcribe(self.job(audio=b"\1\0" * 160_000), None)
        self.assertLess(time.monotonic() - started, 4)
        self.assertIsNotNone(process.poll())
        self.assertIsNone(engine._process)

    def test_malformed_oversized_and_invalid_confidence_responses_are_rejected(self) -> None:
        for response in [
            "not JSON",
            json.dumps({"type": "transcript", "text": "x" * 20_001, "language": "en", "language_probability": 1}),
            json.dumps({"type": "transcript", "text": "hello", "language": "en", "language_probability": True}),
            "x" * 210_000,
        ]:
            with self.subTest(response=response[:30]):
                engine = self.make_engine(response)
                engine.prepare()
                with self.assertRaisesRegex(RuntimeError, "Native Parakeet transcription failed"):
                    engine.transcribe(self.job(), None)
                self.assertIsNone(engine._process)


class RuntimeSelectionTests(unittest.TestCase):
    def test_explicit_faster_whisper_rejects_native_artifacts_before_loading(self) -> None:
        engine = FasterWhisperEngine()
        engine.configure(EngineSettings(model=PARAKEET_MODEL_ID))
        with self.assertRaisesRegex(ValueError, "native runtime"):
            engine.prepare()

    def test_switching_between_parakeet_and_whisper_closes_the_previous_runtime(self) -> None:
        with patch("meeting_transcriber.parakeet.ParakeetEngine") as native, patch("meeting_transcriber.engine.FasterWhisperEngine") as whisper:
            engine = LocalTranscriptionEngine()
            sink = lambda _event: None
            engine.set_progress_sink(sink)
            engine.configure(EngineSettings(model="small"))
            engine.prepare()
            whisper.assert_called_once_with(sink)
            engine.configure(EngineSettings(model=PARAKEET_MODEL_ID))
            whisper.return_value.close.assert_called_once()
            native.assert_called_once_with(sink)
            engine.configure(EngineSettings(model=PARAKEET_MODEL_ID, language="pt"))
            native.assert_called_once()
            engine.transcribe(InferenceJob("s", "id", 1, 0, 1, "system", b"\0\0" * 16, True), "pt")
            native.return_value.transcribe.assert_called_once()
            engine.configure(EngineSettings(model="tiny"))
            native.return_value.close.assert_called_once()
            engine.close()

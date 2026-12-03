"""The frozen sidecar must dispatch multiprocessing before its JSONL CLI."""

from pathlib import Path
import runpy
import unittest
from unittest.mock import patch


ENTRYPOINT = Path(__file__).resolve().parents[1] / "packaging" / "sidecar_entry.py"


class PackagingEntrypointTests(unittest.TestCase):
    def test_normal_entry_dispatches_freeze_support_before_cli(self):
        calls = []
        with (
            patch("multiprocessing.freeze_support", side_effect=lambda: calls.append("freeze")),
            patch("meeting_transcriber.cli.main", side_effect=lambda: calls.append("cli") or 0),
            self.assertRaises(SystemExit) as stopped,
        ):
            runpy.run_path(str(ENTRYPOINT), run_name="__main__")
        self.assertEqual(stopped.exception.code, 0)
        self.assertEqual(calls, ["freeze", "cli"])

    def test_worker_diversion_does_not_enter_application_cli(self):
        with (
            patch("multiprocessing.freeze_support", side_effect=SystemExit(0)),
            patch("meeting_transcriber.cli.main") as cli_main,
            self.assertRaises(SystemExit) as stopped,
        ):
            runpy.run_path(str(ENTRYPOINT), run_name="__main__")
        self.assertEqual(stopped.exception.code, 0)
        cli_main.assert_not_called()


if __name__ == "__main__":
    unittest.main()

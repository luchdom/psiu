"""PyInstaller entry point for the standalone JSONL sidecar."""

if __name__ == "__main__":
    import multiprocessing

    # PyInstaller must divert spawned workers and the POSIX resource tracker
    # before the normal CLI parses their interpreter-specific arguments.
    multiprocessing.freeze_support()

    from meeting_transcriber.cli import main

    raise SystemExit(main())

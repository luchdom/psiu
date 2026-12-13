# psiu desktop

This Electron client transcribes meeting audio, the microphone, or both after the user confirms **Start transcription**. It streams separate 16 kHz PCM tracks to the Python sidecar and shows provisional and finalized transcript segments. **Review permissions** can briefly open an input to verify access before a meeting.

The workspace shows when recording is active. The native tray menu shows recording status, elapsed time, and Stop even when the workspace is hidden. Assistance requires a separate explicit action. The app uses anonymous speaker labels and processes audio without saving it.

Current source release: **v0.11.0**.

## Requirements

- Node.js 22+
- pnpm 10+
- official CPython 3.12.x (Python 3.13 and newer are not currently supported)
- A working output device for system-audio loopback
- Internet access the first time a selected faster-whisper model or the optional 29 MB speaker model is downloaded

The desktop allows up to 20 minutes for first-use model provisioning before treating startup as stalled. Closing the window cancels an in-progress startup through the bounded sidecar shutdown path; it does not wait for the full provisioning timeout.

The source bootstrap and local-engine doctor install/check code only; neither downloads a transcription or speaker model. The selected ASR model is provisioned into the app-owned model directory only when **Start transcription** encounters a cache miss. If anonymous speaker detection is enabled, its integrity-checked model is downloaded to the app-owned model directory. Both are reused on later starts and neither is bundled in current package output.

Selecting a model persists the choice; it does not load or download the model immediately. The next start shows a phase-based native progress bar while the sidecar checks the cache, downloads an uncached model, opens it locally, and prepares optional speaker detection. The bar is indeterminate because the upstream faster-whisper helper does not provide one trustworthy aggregate percentage.

The desktop defaults to `small` on CPU with INT8 compute. Model and language controls are functional and persisted locally:

| UI choice | Engine value | Intended use |
| --- | --- | --- |
| Base — Multilingual | `base` | Lowest supported memory/cost, multiple languages |
| Base — English only | `base.en` | Lowest supported memory/cost, English meetings |
| Small — Multilingual | `small` | Balanced default, multiple languages |
| Small — English only | `small.en` | Balanced English meeting profile |
| Medium — Multilingual | `medium` | Heavier quality profile |
| Medium — English only | `medium.en` | Heavier English quality profile |

Selecting an English-only model forces the language setting to English. For multilingual models, choose Auto-detect, English, or Portuguese. Settings are locked while a meeting is active; changes apply to the next start.

## Parakeet Ultra on Apple Silicon

On an M-series Mac, choose **Parakeet Ultra — Apple Silicon** in the model picker before starting. The selection persists, and all 14 Whisper choices remain available. Intel Macs and Windows keep the Whisper catalog.

For a source checkout, install Swift 6.2+ through Xcode or the Command Line Tools, then run from the repository root:

```sh
pnpm run build:parakeet
```

The distribution build runs this step automatically on Apple Silicon. The installed application includes the native helper and does not require Swift.

First start reuses an exact, verified Coucou download from `~/Library/Application Support/NotchBuddy/Models/parakeet-ultra` by copying it into this app's own cache. If no matching download exists, first use downloads about 632 MB. Later starts verify and reuse the cache, independently of Coucou. The app never removes or changes Coucou's model.

Parakeet recognizes English and Portuguese automatically. The language selector controls translation eligibility rather than forcing Parakeet's output language. **English → Brazilian Portuguese** translation, source separation, speaker labels, and export keep their existing behavior. For a missing helper or native inference failure, stop the session and select a Whisper model; failures never silently change the model.

## Window, tray, and startup behavior

The macOS menu bar displays the same psiu icon and tooltip in every state. On Windows, the notification-area icon and tooltip show the current state. On both platforms, the native menu distinguishes **Ready to start**, **Preparing local model — not recording**, **Recording** with elapsed time, **Needs attention**, and **Stopped — recording stopped**. **Stop transcription** stays available in the menu until the renderer confirms that capture has stopped.

**Start transcription…** in the native menu only shows the window and focuses its visible Start control; it never begins capture. Tray activation shows the window. **Quit psiu** always runs the same bounded capture, finalization, sidecar-shutdown, and window-release lifecycle as a normal quit.

Open **Settings > App behavior** to change the defaults:

- Closing Settings hides it while the workspace is open. When the workspace is closed and there is no active meeting, the App behavior setting controls whether closing Settings quits psiu or keeps it in the tray.
- Minimizing uses normal operating-system behavior by default. Minimize-to-tray is separate and opt in.
- Launch at sign-in is off by default and is available only in an installed Windows or macOS build. It uses the operating system's login-item API, opens the first window hidden, and never starts transcription.

Only one app instance runs. A second launch opens Settings for that instance. The explicit `--hidden` argument hides the first window for startup integration without changing capture state.

## Settings and the overlay workspace

psiu opens to **Meeting setup** in Settings. Review selected audio sources,
microphone and system audio access, the local engine, and optional Copilot
features on that page. Choose **Open overlay** when the setup is ready.
Closing Settings while the overlay is open leaves the workspace running.

The recording bar shows your audio sources, model, elapsed time, and Start or
Stop. If setup needs attention, the Start control opens the same Meeting setup page. The overlay’s
**Context** view shows the meeting profile, selected private notes, and
finalized transcript. **Copilot** keeps the question, answer, and screenshot action together.

At 800 CSS pixels and above, drag the separator between the transcript and the
right pane to give either more space. Arrow keys also resize the pane when the
separator has focus. On narrower overlays, the selected pane fills the reading
area. The **One-line view** button shows the latest completed Copilot answer in a
short window. Use its restore button or the same shortcut to expand again.

### Recording permission and ChatGPT sharing

Start transcription requires confirmation before opening audio inputs.
**Send to ChatGPT** and **Analyze screenshot** each approve one request using
the current meeting. Review its source material in the overlay’s **Context** view.

**Analyze screenshot** captures one image of the display containing the overlay
and reports receipt before the answer. It works as soon as transcription starts.
On macOS, allow Screen Recording in Meeting setup before starting a meeting
with screenshots enabled. Turn screenshots off there to keep text Copilot. The
shortcut starts off and is enabled separately under **Copilot privacy** on the
same page. psiu keeps image bytes in memory for the request.

### Overlay modes and shortcuts

**Accessible** mode uses full opacity. In **Private** mode, drag the footer
slider to set opacity from 60 to 100 percent. Private mode requests native
capture protection. Results vary by the meeting or capture app and OS version.
Click-through requires Private mode and a registered Show/Hide recovery shortcut.

| Action | Shortcut |
| --- | --- |
| Show or hide overlay | **Ctrl/Cmd+Shift+Space** |
| Focus Copilot | **Ctrl/Cmd+Shift+A** |
| Cancel Copilot request | **Ctrl/Cmd+Shift+Esc** |
| Analyze screenshot | **Ctrl/Cmd+Shift+Y** |
| Toggle one-line view | **Ctrl/Cmd+Shift+M** |
| Increase private opacity by 5% | **Ctrl/Cmd+Alt+Up** |
| Decrease private opacity by 5% | **Ctrl/Cmd+Alt+Down** |
| Toggle private click-through | **Ctrl/Cmd+Shift+X** |

The Copilot pane shows the screenshot and cancel shortcuts.
**Settings > Overlay & shortcuts** can retry or reset the shortcuts. The
overlay maintains its expanded bounds across launches and recovers to an
available display. One-line mode and click-through are session-only.

## Hosted AI assistance

**AI assistance** on the Meeting setup page configures the optional hosted meeting-assistance flow. **Off** is the default. **ChatGPT account** is available, and **Local model — coming later** is visible but disabled. Choosing ChatGPT, a meeting profile, or private context does not send meeting content. Legacy `openai` settings migrate to Off instead of silently enabling the new connection.

There is no API-key form or clipboard import. **Connect ChatGPT** invokes an argument-free main-process handler that starts Codex's managed ChatGPT browser flow and opens the returned URL only after enforcing an HTTPS OpenAI/ChatGPT host allowlist. The renderer never receives that URL. Codex owns token exchange, refresh, and persistence in the operating-system credential store under an app-local `CODEX_HOME`.

Select a **ChatGPT model** from the connected account in **AI assistance** on the Meeting setup page. **Automatic** prioritizes a model that supports screenshots. A selected model handles both text and screenshots when supported. If it becomes unavailable, choose another model or Automatic. Settings shows connection, plan and model status. **Sign out** cancels provider work, disables the screenshot shortcut, and turns assistance Off.

The main process owns a pinned Codex `0.144.5` App Server subprocess over stdio, versioned disclosure, request bounds, cancellation, and sanitized failures. It uses an isolated empty working directory and disables shell, unified execution, apps, browsers, web search, and remote plugins at startup and per thread. With the provider Off, the controller exits before starting Codex or serializing transcript context. Provider setup failure cannot prevent local transcription from starting or stopping.

### Meeting profiles and private context

**Copilot context** on the Meeting setup page saves the meeting profile and selected private packs for future meetings. **General** with no packs is the default. The other built-in profiles are **Sales**, **Interview**, **Presentation**, **Leadership / negotiation**, and **Custom**. The profiles have fixed response styles and compatible pack categories.

Use **Manage private context** to create local plain-text or Markdown-formatted packs in the objective, talking-points, job-description, resume, product-facts, presentation-notes, or custom-notes categories. The complete versioned store is encrypted through Electron `safeStorage` and written atomically as ciphertext under the app user-data directory; Windows uses DPAPI and macOS uses Keychain. If OS secure storage is unavailable, the app exposes no saved packs and pack creation or loading fails closed. An unreadable or invalid store is left untouched and disables pack changes without blocking the built-in profiles or local transcription.

The current limits are 24 stored packs, 12 selected compatible packs per meeting, 120 characters/240 UTF-8 bytes per name, 32,000 characters/65,536 UTF-8 bytes per body, and 262,144 UTF-8 bytes across all stored names and bodies. Create starts at revision 1; update and delete require the exact current revision. At meeting start, main resolves the saved profile version and pack ID/revision pairs. If a saved selection cannot be read or has changed, transcription starts and Copilot asks you to review Settings. Choose the current revision or reset to General before starting another meeting.

The renderer holds pack bodies only in its narrow local management library and form. They never enter ongoing Assist status or Review-context summaries; those DTOs contain only the profile's public identity and each selected pack's category, name, and byte count. Selection and editing send nothing to ChatGPT.

### Using Copilot

Open **Copilot** in the toolbar and choose **Send to ChatGPT** after writing a question. Text questions need at least one finalized segment. Screenshot analysis requires an active meeting and a model with image support.

**Context** shows a read-only transcript snapshot with the profile, selected packs, and request-size preview. Every explicit Send preflight asks main to freeze a fresh one-use exact request pack, then consumes that same object without silently resnapshotting. Main caps its transcript portion at the most recent 48 finalized segments, 15 minutes, and 12,000 original-transcript characters. The request-size preview reports the profile, selected pack names/categories and component byte counts without including private bodies in renderer status. If the complete serialized provider context exceeds 65,536 UTF-8 bytes, preview and Send fail closed before any provider request.

For each explicit Send or Analyze screenshot action, the provider input includes the shown built-in profile's name, version, response style, limitations, and app guidance; each meeting-start-selected pack's category, name, and body; and finalized transcript text, timestamps, and anonymous speaker/source labels. An image request uses a preset analysis question and preserves the draft in the composer. Raw audio, provisional text, local translations, unselected packs, local pack IDs/revisions, internal segment IDs/revisions, language/track metadata, manual renderer-only speaker aliases, and prior ChatGPT conversations are excluded. Authentication remains entirely inside Codex.

Only one assistance request can run at a time. There is no application-level queue or repeated turn. Each request has a 20-second hard timeout, a 32,768-byte accepted-text cap, a five-second minimum request interval, and a six-request meeting cap. Codex may retry a transient connection to the same OpenAI service internally. **Cancel** aborts assistance without stopping local transcription. Starting another meeting, stopping the active meeting, changing provider mode, or signing out cancels provider work. Disabling the screenshot shortcut cancels a pending send from the shortcut.

The result is kept separate from `TranscriptStore`; it never inserts, replaces, or exports transcript text. Request/session/context-revision/sequence checks drop late, superseded, out-of-order, or cross-meeting events. The renderer does not treat the IPC request reply as proof that the separately streamed events have arrived: it waits up to two seconds for the strictly accepted terminal event. If that local delivery-integrity check times out, retry stays blocked for the same context revision so a very late old request cannot attach to a new question; the next finalized segment or a new meeting safely clears the block. A new final after the pack is frozen does not mutate or invalidate that request; the UI identifies the answer as using an earlier context revision. Another question obtains a fresh pack, and meeting start/end clears any unused one. Each Send uses an ephemeral Codex thread. Provider deltas are buffered until the completed agent item agrees, then shown as the Copilot response. A tool, file, command, server-request, or mismatched completion fails closed.

When the operating system accepts it, the global **Ctrl/Cmd+Shift+A** shortcut only reveals the window and focuses the Assist entry point. It never starts capture or submits a request; the in-window control remains available if the shortcut is reserved by the operating system. Within the question field, **Ctrl/Cmd+Enter** submits only when every normal Send condition is already satisfied; editable controls and dialogs retain their normal keyboard behavior elsewhere.

Usage counts against the connected ChatGPT plan rather than a separately billed API key. The Copilot privacy page in Settings opens the fixed Privacy, Data controls, and Usage pages and do not hardcode a price. The pinned App Server initialized successfully with an isolated signed-out state, returned its model catalog, and created an ephemeral no-tool thread in this workspace; browser sign-in and a live model response were not performed. The Assist runtime remains unverified on macOS hardware.

## Local post-meeting debrief

After the meeting stops, the **Debrief** tab enables **Generate local debrief**. The user must choose it explicitly; generation is never automatic. Its six fixed sections are **Summary**, **Decisions**, **Action items**, **Open questions and risks**, **Important objections and questions**, and **Coaching observations**. The extractor uses finalized original transcript text only. Portuguese translations remain intact in `TranscriptStore` and bilingual transcript exports, but they do not enter generated debrief claims or generated source evidence.

This path does not use a language model, provider, network request, ChatGPT consent or connection, meeting profile, or private context pack. It cannot send email, post messages, create tasks, or perform another external action. Hosted Copilot and the local debrief are separate features with separate toolbar controls.

Main owns a dedicated `DebriefContextBuffer`. It starts only after the backend has started successfully, accepts finalized segments and newer revisions for that exact session, and retains the stopped context after either a complete or incomplete stop. A successful new meeting clears the previous meeting and starts a new buffer. **Delete debrief source data…** explicitly clears the current retained buffer and renderer draft, after which regeneration is unavailable. The buffer and renderer draft are memory-only and disappear when the app exits; an explicit export creates a separate user-owned Markdown file.

The renderer owns the ephemeral editable `DebriefStore`. It preserves local or manual provenance, exact source timestamps, and current speaker aliases. Generated items can be edited or removed; this release exposes no Add-item control. Action-item owner and due values are shown as **Stated**, **Proposed**, or **Not stated**; `Not stated` maps to the internal `unknown` value, and the UI never upgrades a proposal into a confirmed assignment. The bounded store recognizes **empty**, **manual**, **generating**, **ready**, **partial**, and **failed** states. An interrupted meeting, omitted context window, or extractor/source limit remains visible as partial.

Choose **Copy Markdown** or **Export Markdown…** to keep a result. Copy and save reject content larger than 2 MB. The native save dialog defaults to the configured transcript directory when one exists, but does not auto-save a debrief. Generating again while a draft exists requires confirmation before its edits or removed items are replaced. **Clear transcript view…** hides or restores transcript presentation without deleting debrief evidence; **Clear Copilot response…** affects only the current Copilot result; **Clear debrief…** removes only the renderer draft and permits generation again from the retained source; and **Delete debrief source data…** clears the retained source plus draft and disables regeneration. Existing saved Markdown files remain user-owned and are never silently deleted.

The bounds are intentionally explicit:

- Main retains at most 4,000 finalized segments and 1,000,000 original transcript characters.
- The extractor examines at most 20,000 statements, returns at most 12 generated items per section, and attaches at most 32 sources to one item.
- The renderer editor accepts at most 50 items per section and 4,000 characters per item.
- Copy and save accept at most 2,000,000 UTF-8 bytes of Markdown.

## Source setup

Install Node.js 22+, pnpm 10+, and official CPython 3.12.x first. [Python 3.12.10](https://www.python.org/downloads/release/python-31210/) is the last 3.12 release with official Windows and macOS binary installers. The project scripts never download Python, use an OS package manager, request elevation, or install into the system interpreter.

From the repository root on Windows PowerShell:

```powershell
.\scripts\bootstrap.ps1 -Start
```

On macOS:

```bash
bash ./scripts/bootstrap.sh --start
```

Omit `-Start` or `--start` to prepare and validate the checkout without launching. The scripts resolve the repository from their own location, create or reuse `backend/.venv`, install the direct Python versions pinned by `backend/constraints.txt` plus the editable backend, run Python health checks, install the exact pnpm lockfile with `--frozen-lockfile`, and run `pnpm run check`. They are safe to rerun and do not silently replace an incompatible virtual environment.

The app checks `MEETING_TRANSCRIBER_PYTHON` first, then repository/backend virtual environments, then the platform Python command. For example:

```powershell
$env:MEETING_TRANSCRIBER_PYTHON = "C:\Python312\python.exe"
pnpm start
```

This override is for development and must point to a compatible environment; it does not cause the app to install packages into that interpreter.

### In-app local engine check

Open **Settings > Local engine** to run the side-effect-free doctor. **Checking local engine…** only inspects Python and required components; it does not load or download a transcription model. The card reports ready, missing Python, unsupported Python, missing components, or components that need repair.

- **Open Python download page** asks the main process to open a fixed official `python.org` URL. It does not install Python, run a package manager, or elevate. Open a new terminal and restart the app after installation if the current process still cannot see the updated `PATH`.
- **Copy setup command** is available only when running from a source checkout whose engine components are missing or broken. Run it in a terminal from the repository root.
- **Check again** reruns the doctor after setup or repair. The non-ready main action **Open setup** takes you to this card.

This source setup remains available for contributors. `pnpm run pack` and `pnpm run dist` now create a platform-specific PyInstaller `onedir` runtime, include it as an Electron resource, and generate a CycloneDX SBOM. Installed builds verify and launch only that bundled sidecar; they do not use a system Python or show source-bootstrap remediation. Models remain on-demand and integrity-verified instead of being bundled.

Those ordinary packaging commands produce unsigned developer artifacts. `pnpm run dist:signed` requires platform signing credentials and fails closed without them; macOS additionally requires notarization credentials. Clean-machine install, same-version repair/reinstall, upgrade, uninstall, Gatekeeper/SmartScreen, and actual macOS hardware behavior remain explicit release gates documented in `docs/DISTRIBUTION.md`.

## Deterministic UI mode

The included fake sidecar speaks the production JSONL protocol and emits fixed synthetic English text, including stable speaker IDs. It is useful for UI and accessibility checks without loading a model.

```powershell
$env:MEETING_TRANSCRIBER_FAKE = "1"
pnpm start
```

```bash
MEETING_TRANSCRIBER_FAKE=1 pnpm start
```

Combine the development-only fake sidecar and fake Assist provider to test consent, context inspection, streaming suggestion, cancellation, stale-state handling, and renderer isolation without a local model or ChatGPT request:

```powershell
$env:MEETING_TRANSCRIBER_FAKE = "1"
$env:MEETING_TRANSCRIBER_FAKE_ASSIST = "1"
pnpm start
```

```bash
MEETING_TRANSCRIBER_FAKE=1 MEETING_TRANSCRIBER_FAKE_ASSIST=1 pnpm start
```

These flags are ignored in a packaged app. The fake provider reports configured and emits only the suggestion channel after an explicit request. After the first bounded audio packet, the fake sidecar emits a finalized segment while the session remains active. Manual Review is optional; Send freezes the one-use pack automatically.

## Speaker labels and renaming

When **Detect anonymous speakers** is enabled, the Python sidecar creates meeting-scoped speaker clusters for silence-delimited utterances on the meeting-audio track. The renderer numbers them by first appearance as **Speaker 1**, **Speaker 2**, and so on.

Select a speaker label in the transcript to rename it. Enter commits, Escape cancels, and a non-empty value commits on blur. The limit is 64 characters. The alias updates all current and future segments associated with that cluster and is included in copy/save output. Aliases and speaker clusters reset when a new meeting starts; they are not voice enrollment and are not persisted as an identity database.

The first version is provisional turn-level clustering. It can merge similar voices, split one voice into multiple labels, and cannot reliably separate overlap or a no-pause handoff. If the speaker model cannot load, one warning is shown and transcription continues with the truthful **Meeting audio** source label.

## Transcript saving

Local English-to-Brazilian-Portuguese translation is opt in and available on Windows x64 and macOS Apple Silicon. The original finalized phrase appears as soon as ASR and speaker assignment finish. Translation then runs on a separate bounded worker and enriches that exact transcript row when ready; it does not create a second final, alter the canonical English, or advance Copilot/debrief context. Translation failure or backlog cannot stop original transcription. Stop waits for accepted translation updates before automatic saving, so the available bilingual text is included in the file.

Open **Settings** to choose a default transcript folder. The native directory picker and every file write are owned by Electron's main process. The sandboxed renderer can display the selected path, but cannot supply an arbitrary path or access the filesystem directly.

- Choosing a folder also enables automatic saving; the toggle can be turned off afterward without forgetting the folder.
- **Automatically save final transcripts** writes a new collision-safe Markdown file only after a successful stop.
- A failed final decode or inference-buffer overload marks the session incomplete and skips automatic saving. Completed segments remain available to **Save copy…**; a visible unfinished draft is for review only and is not exported as final text.
- Only finalized segments are saved; draft text and audio are never written.
- Renaming a speaker after automatic saving refreshes that same app-owned file atomically.
- **Save copy…** always opens the native save dialog and does not change the current automatic-save target.
- If saving fails, the transcript remains in the window so another folder or manual copy can be chosen.

## Platform permissions

### Windows

- Allow microphone access for desktop applications in **Settings > Privacy & security > Microphone**.
- System audio uses Electron/Chromium output loopback. An active output device is required; device or driver restrictions can make loopback unavailable.

### macOS

- Meeting audio captures all computer output through Electron's CoreAudio Tap loopback, regardless of the meeting app. This source requires macOS 15 or newer. A dedicated audio window supplies its own frame for Chromium's required video track and immediately stops that track. The microphone and Copilot screenshots have separate permissions.
- With both sources selected, the microphone explicitly requests and verifies all-system echo cancellation. This reduces external-app playback leaking through the speakers into the **You** track. If unsupported, the microphone status advises headphones; permission/device failures are still surfaced. Microphone-only capture uses ordinary echo cancellation. For videos without your own commentary, leave **Your microphone** off.
- On **Meeting setup**, **Allow microphone** opens the native permission prompt. **Check audio** opens the selected sound output briefly and discards the audio. If system audio access is off, enable psiu under **System Audio Recording Only** in **Screen & System Audio Recording**, then check it again.
- The **Copilot screenshots** row opens the same macOS pane. Enable psiu for screen recording, using **Add** and **Show psiu in Finder** if needed. psiu rechecks when you return. If macOS needs a restart, choose **Reopen psiu** from Meeting setup. The readiness check uses the system permission status without taking a screenshot. [Apple’s screen and audio access guide](https://support.apple.com/en-euro/guide/mac-help/mchld6aa7d23/27/mac/27)
- Packaging includes `NSMicrophoneUsageDescription` and `NSAudioCaptureUsageDescription` usage strings.
- On the same macOS version, psiu shows a successful system-audio check as **Previously checked** after an app update. A failed access attempt clears that saved result. The next meeting still needs the normal Start confirmation and audio access.
- On October 22, 2026, the installed modified v0.11.0 app on macOS 26.5 / Apple M5 Pro completed a 30-second system-only test after native approval and a full quit/reopen. Synthetic English played through `afplay` appeared as English and Portuguese in the same **Meeting audio** row, with **Your microphone** disabled, and capture stopped cleanly. A subsequent 42-second run showed both sources **Capturing**, produced the bilingual system-audio output, and stopped cleanly with both sources **Ready to start**. **Save copy…** exported both complete texts through the native dialog as Markdown, English first and Portuguese below. Spoken microphone transcription, meeting-client coverage, autosave, and a one-hour session remain separate checks.
- See the current hardware observations and remaining release gates in [PLATFORM-COMPATIBILITY.md](../docs/PLATFORM-COMPATIBILITY.md#mac-meeting-setup). A successful local developer build does not establish signing, notarization, or clean-machine installer behavior.

The app remains usable with only one source selected. If a selected input is denied, unavailable, or interrupted, capture stops and the UI provides a recovery message rather than silently continuing with incomplete audio.

The same fail-closed rule now covers a source that never emits or later stalls, a track muted beyond the bounded grace period, a suspended audio context, operating-system suspend/resume, and a failed main renderer. Main cancels Assist/provider work, stops the backend, marks retained debrief context incomplete, clears current autosave ownership, and keeps the tray/overlay in an error state until a fresh explicit Start. Overlay-renderer failure receives one bounded reload attempt without changing meeting capture. Deterministic tests cover the coordinator and races; native sleep/wake and crash behavior remain acceptance gates.

## Privacy boundary

- Meeting capture starts after the visible Start action and per-meeting confirmation. Permission checks open an input only when requested, discard audio locally, and stop as soon as access is verified.
- `getDisplayMedia` requires a video track; the client stops that track immediately and never reads, displays, transmits, or stores video.
- Meeting audio and microphone audio remain separate in memory and on the sidecar wire protocol.
- PCM is held only in bounded streaming buffers and is not written to disk.
- Speaker embeddings are biometric-derived data. They remain in memory only, are not logged or exported, and reset at meeting end.
- Transcript/audio payloads are not written to application logs.
- Copy and save operations export finalized transcript text only.
- Hosted assistance is Off by default. Provider setup, context selection, and Context review send no meeting content. Each Send to ChatGPT or Analyze screenshot action can share the selected profile, private packs, finalized transcript, and question. Analyze screenshot includes one bounded image.
- Assistance output and state remain separate from the transcript, copy, Markdown export, and automatic-save paths.
- The local debrief uses finalized original text only and does not enter the provider, authentication, consent, meeting-profile, or private-context path. Its context and renderer edits are memory-only until explicit Markdown export.
- The overlay defaults to an accessible opaque mode. Private mode is an explicit non-guarantee privacy aid; it is never described as hidden from meeting software or invisible to capture.
- The overlay holds the live workspace. Settings receives only application and window preferences, the model catalogue, and local provider and context management.
- Starting a successful new meeting replaces the current in-memory transcript. A failed model or permission retry restores the prior transcript, but text worth retaining should still be saved before another meeting.

## Validation

```powershell
pnpm test
pnpm run check
pnpm run pack
pnpm run test:desktop-soak:contract
pnpm run test:safe-storage:windows
pnpm run test:overlay-capture:plan:windows
```

The safe-storage command is a real Windows Electron/DPAPI private-context smoke using disposable synthetic canaries. ChatGPT authentication storage is owned by the pinned Codex runtime and requires separate packaged sign-in/sign-out acceptance. The desktop-soak contract and overlay plan commands validate harness behavior only; complete release evidence requires the operator-driven native runs described in [DESKTOP-SOAK.md](../docs/DESKTOP-SOAK.md) and [OVERLAY_CAPTURE_ACCEPTANCE.md](../docs/OVERLAY_CAPTURE_ACCEPTANCE.md).

The unit and contract suites cover streaming resampling and packet timing, transcript revision reconciliation, anonymous-speaker aliases and Markdown export, backend protocol validation, settings allowlists and atomic persistence, tray state/actions/timing, Windows and macOS login-item policy, close/minimize policy, main-owned transcript files, platform gating, backend launch selection, session state transitions, immutable meeting-profile selection, encrypted context-pack revisions and limits, content-free request previews, finalized-context replacement/bounds, Assist protocol identity, provider cancellation/backpressure, consent boundaries, renderer stale-result isolation, the three-region responsive workspace, per-start permission dialog, overlay state/projection bounds, persisted-settings schema, independent shortcut registration/retry/reset, IPC/window hardening, display recovery, debrief session lifecycle and revision replacement, deterministic extraction and evidence limits, renderer edit/provenance rules, source validation, independent clear actions, and bounded copy/export.

The v0.6.0 Windows manual runtime acceptance passed in an isolated source app at 1440, 1120, 880, and 760-pixel widths with no workspace overflow. It verified the separate focused permission dialog, rendered Ready/Private/Accessible overlay states, the exact main-owned private-mode disclosure, 80% opacity with content protection and Windows taskbar exclusion, persisted settings after restart, non-persisted click-through with Show recovery, and restoration to opacity 1 with content protection/taskbar exclusion disabled in Accessible mode. Some non-recovery accelerators were reserved by the operating system and were truthfully reported as unavailable while independent shortcuts remained usable. No authenticated ChatGPT request has been run for v0.11.0. The short macOS system-audio translation and combined-source observations are recorded above; spoken microphone transcription and sustained capture remain unverified. Actual macOS `safeStorage`, keyring, menu-bar, login-item, content protection, always-on-top, global-shortcut, overlay, and Assist behavior remains In Review until run on hardware.

The v0.7.0 local debrief core passed 30 focused tests before integration. A synthetic 60-minute, 4,000-segment Windows benchmark extracted the bounded result in about 65 ms and reported partial when an evidence limit was reached. The Windows implementation has local validation, but this benchmark does not establish real-meeting debrief quality. A real 60-minute meeting still needs accuracy, speaker-attribution, false-positive, and exported-file privacy review. Actual macOS debrief lifecycle, editing, source navigation, copy, and export behavior also remains In Review. A live ChatGPT request is neither used nor relevant to the local debrief path.

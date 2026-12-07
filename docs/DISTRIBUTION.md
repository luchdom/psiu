# Standalone distribution

psiu has two deliberately separate setup paths.

- Contributors use `scripts/bootstrap.ps1` or `scripts/bootstrap.sh` and run the Python sidecar from `backend/.venv`.
- End users install an Electron distribution containing a platform-native PyInstaller `onedir` sidecar and the exact platform Codex executable used for managed ChatGPT sign-in. They do not install Python, Codex, native Python packages, or repository scripts separately.

Models are not inside the installer. The existing immutable manifest provisions only the selected ASR, speaker, or translation artifact on first use and verifies its exact size and SHA-256 before load.

The application and release files use the name **psiu**. The application keeps its existing bundle identifier and adopts an earlier profile when one is present. The Dock and Finder display **psiu**. macOS packaging retains the bundled Codex executable’s upstream Developer ID signature so its pinned digest stays valid. If an earlier installation has a local profile, psiu reuses its settings, model cache and private context in place.

## Build commands

Run from the repository root after the source bootstrap:

```text
pnpm run pack
pnpm run dist
```

Both commands install the directly pinned distribution-only tools in `backend/packaging/requirements-build.txt` into the project virtual environment, build the sidecar for the current OS/architecture, copy the exact `@openai/codex` `0.144.5` platform executable with a target/version/SHA-256 manifest, write `build/compliance/runtime-inventory.json`, generate `build/compliance/SBOM.cdx.json`, package Electron, and verify both runtimes from the packaged resources. `pack` produces an unpacked application; `dist` also produces the configured NSIS/ZIP or DMG/ZIP artifacts.

Apple Silicon builds additionally require Swift 6.2+ and compile `native/fluidaudio-helper` against the checked-in Swift package lock. The sidecar resources include `meeting-transcriber-parakeet` and `FluidAudio-LICENSE.txt`; no Parakeet weights are bundled. The runtime inventory and SBOM record FluidAudio as a required native library. Distribution verification probes the helper in both build output and packaged resources without loading or downloading a model.

The native build cannot be cross-compiled. Windows x64 and macOS ARM must each build on that platform. Release automation pins CPython 3.12.10; local developer builds accept the supported 3.12 series and record the actual embedded interpreter version in both inventory and SBOM.

The packaging-time inventory is derived only after the sidecar passes its component probe and JSONL shutdown smoke. It separates Python distributions observed in PyInstaller's analysis records from build-environment tooling and records the embedded CPython library as direct file evidence. The SBOM consumes the observed runtime list, records Codex as a required exact application component, and records tools such as PyInstaller under CycloneDX build metadata. Transitive Python versions remain platform-resolved build inputs; neither file claims that they form an immutable cross-platform dependency lock.

## Local macOS updates

For the local Apple Silicon build, use an **Apple Development** or **Developer ID
Application** certificate with its private key in the Keychain. In **Xcode →
Settings → Apple Accounts**, sign in, select your team, and use **Manage
Certificates** to create an Apple Development certificate if needed. Keep the
same signing identity for future updates.

If Xcode disables manual certificate creation for your Personal Team, build a
local macOS target with automatic signing to create the certificate.

Run `pnpm run prepare:distribution` before the first build and after changes to
the bundled runtimes. Quit psiu, then run `node --run update:mac`. It builds and
verifies the signed app before replacing `dist/menu-bar-update/mac-arm64/psiu.app`
and keeps the previous copy for rollback. If the Keychain has more than one
eligible identity, set `PSIU_MAC_SIGNING_IDENTITY` to the fingerprint of the
psiu signer listed by `security find-identity -v -p codesigning`.

Open the updated app from that same path. macOS may ask for audio access again
the first time you move from an ad hoc build to an Apple-signed build.

## Signed release boundary

`pnpm run dist:signed` runs a platform-specific credential preflight before building, uses `electron-builder.release.cjs` with `forceCodeSigning: true`, and verifies every resulting signature plus macOS notarization after packaging. It fails instead of silently producing an unsigned or unstapled release. The preflight reads only credential names relevant to the host OS and never prints credential values.

- Windows needs `WIN_CSC_LINK` plus `WIN_CSC_KEY_PASSWORD` (preferred), or the cross-platform `CSC_LINK` plus `CSC_KEY_PASSWORD`. The configured signing extensions include `.exe`, `.dll`, and `.pyd`; the post-build verifier requires every such file under `dist` to have a valid Authenticode signature.
- macOS needs `CSC_LINK` plus `CSC_KEY_PASSWORD` for the Developer ID Application identity. Configure exactly one notarization method: `APPLE_ID`/`APPLE_APP_SPECIFIC_PASSWORD`/`APPLE_TEAM_ID`, `APPLE_API_KEY`/`APPLE_API_KEY_ID`/`APPLE_API_ISSUER`, or `APPLE_KEYCHAIN`/`APPLE_KEYCHAIN_PROFILE`. The post-build verifier requires each packaged app to pass strict code-signature and stapled-ticket validation before its DMG and ZIP are accepted as release artifacts.

`.github/workflows/signed-release.yml` is manual-only. It never creates or publishes a GitHub release; it builds and uploads workflow artifacts after signature verification. Repository pushes and pull requests use `.github/workflows/validate.yml`, which builds unsigned native packages on Windows x64 and macOS ARM without accessing signing secrets.

## Required acceptance evidence

An artifact is standalone when its packaged sidecar passes `--setup-probe` and the JSONL shutdown smoke with Python injection variables present and with no global Python fallback, and when its packaged Codex executable matches the manifest digest/target, reports version `0.144.5`, and appears in the SBOM. That automated boundary is necessary but not sufficient for a public signed release.

Before marking the installer milestone Done, retain privacy-safe evidence for each supported platform:

1. Valid Authenticode, or valid Developer ID signature plus accepted/stapled notarization.
2. Clean install on a machine without Python or repository tools.
3. First launch, engine doctor, model provisioning progress, real transcription start/stop, and transcript autosave.
4. Managed ChatGPT Connect, browser completion, restart persistence, a synthetic explicit Send, Sign out, and Off-mode no-runtime-start behavior.
5. Same-version reinstall restoring a missing/corrupt sidecar or Codex program runtime (the NSIS definition of repair for this app).
6. Upgrade from the previous signed standalone release while preserving app-owned settings, models, ChatGPT authentication, and private context packs.
7. Uninstall removing program files, processes, and shortcuts. App-owned user data is preserved unless a separately designed, explicit deletion option is chosen.
8. SmartScreen or Gatekeeper behavior, permissions, tray/menu-bar behavior, and one real 60-minute desktop soak.

## Current evidence

The earlier Windows x64 sidecar built locally as 273 files totaling about 262.5 MiB. Its content-free component probe reported all required modules ready, and its production JSONL shutdown lifecycle passed. For v0.11.0, the selected Windows x64 Codex executable reports `codex-cli 0.144.5`, its SHA-256 matches the generated manifest, and an isolated real App Server initialization, signed-out account read, model-list request, and ephemeral no-tool thread creation passed. An unpacked Windows developer package was assembled and passed packaged-resource verification with one Codex runtime at the fixed resource path and no duplicate npm runtime. Authenticode, installer/ZIP creation, clean-machine install/upgrade/repair/uninstall, interactive packaged-app login, an authenticated ChatGPT turn, macOS behavior, and a real desktop 60-minute soak remain external gates.

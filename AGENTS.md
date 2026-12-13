# psiu

- Use the [product brief](PRODUCT.md) for the meeting workflow and data boundaries.
- Use the [design system](DESIGN.md) for workspace and companion UI changes. The [local component catalogue](docs/design-system/index.html) imports the production styles and icons.
- Follow the [architecture](docs/ARCHITECTURE.md) and [desktop development guide](desktop/README.md) for runtime and verification.

## Pre-meeting setup

- Make Settings → Meeting setup the first stop for engine checks, audio sources, microphone access, Screen Recording, and Copilot setup. Put required actions on that page and recheck access when the user returns from system settings.
- Gate Start on the sources and features the user selected. Keep meeting audio separate from Screen Recording and let the user turn off optional features before the meeting. Preserve saved preferences and successful checks across signed updates.
- Keep the overlay focused on the live meeting. If access changes during a meeting, show a short status for the affected feature and leave the other meeting tools available. Keep recording confirmation separate from device setup.

## Local macOS updates

- Use `dist/menu-bar-update/mac-arm64/psiu.app` as the fixed signed app location. On this Mac, the full path is `/Users/dunke/dev/luchdom/psiu/dist/menu-bar-update/mac-arm64/psiu.app`.
- Quit the running app before replacing it. Run `node --run update:mac` from the repository root with the same Apple signing identity used for that copy. [Local update guide](docs/DISTRIBUTION.md#local-macos-updates)
- From the repository root, reopen the signed copy with `open -n -a "$PWD/dist/menu-bar-update/mac-arm64/psiu.app"`. Verify the running executable ends in `dist/menu-bar-update/mac-arm64/psiu.app/Contents/MacOS/psiu`. Quit older builds with the same macOS bundle ID before testing permissions.
- Select this exact `.app` under **System Settings → Privacy & Security → Screen & System Audio Recording**. Use **System Audio Recording Only** for audio-only access. Copilot screenshots require screen access. Verify **Meeting audio** and **Copilot screenshots** separately in **Meeting setup**.
- Before sending a live Copilot test screenshot, verify the contents of the full display. An individual window preview verifies that window.

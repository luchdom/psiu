# psiu

- Use the [product brief](PRODUCT.md) for the meeting workflow and data boundaries.
- Use the [design system](DESIGN.md) for workspace and companion UI changes. The [local component catalogue](docs/design-system/index.html) imports the production styles and icons.
- Follow the [architecture](docs/ARCHITECTURE.md) and [desktop development guide](desktop/README.md) for runtime and verification.

## Local macOS updates

- Use `dist/menu-bar-update/mac-arm64/psiu.app` as the fixed local app location. Open that copy after updating.
- Quit psiu before replacing it. Use `node --run update:mac` with the same Apple signing identity used for that copy. [Local update guide](docs/DISTRIBUTION.md#local-macos-updates)

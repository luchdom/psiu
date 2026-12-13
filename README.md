<picture>
  <source media="(prefers-color-scheme: dark)" srcset="desktop/renderer/assets/mark.svg">
  <img src="desktop/build/icon.png" width="72" height="72" alt="psiu logo">
</picture>

# psiu

psiu transcribes meetings live on macOS and Windows. Follow the conversation in the transcript, read English speech in Brazilian Portuguese, or open Copilot to ask about something you just heard.

![Annotated psiu workspace showing the live transcript, Translate, Copilot, Meeting setup, and the recording controls](docs/images/psiu-workspace.png)

## Start a meeting

1. In **Meeting setup**, choose your audio sources, check their permissions, and set up any Copilot features you want. On macOS, Copilot screenshots need Screen Recording access. Turn screenshots off to keep using text Copilot without that permission.
2. Choose **Open overlay** when setup is ready. Once everyone has agreed, choose **Start transcription** and confirm. First use may download the selected local model.
3. Choose **Stop transcription** when the meeting ends. Save a Markdown transcript or open **Debrief** to create an editable summary on your device.

Use **Translate** to enable English-to-Brazilian-Portuguese translation before a meeting. The original English stays visible above the translation. The overlay lets you follow speech and use Copilot while another app is in front.

## What stays on your device

psiu processes audio in memory. Transcription, translation, and the debrief run locally. You choose where to save the text.

Copilot is optional. Each time you choose **Send to ChatGPT**, it shares your question, finalized transcript context, meeting profile, and any private notes you selected. **Analyze screenshot** includes one image of the display containing the overlay and returns the answer in Copilot. **Settings > Meeting setup** holds the ChatGPT model, default context, and screenshot shortcut.

<a id="bootstrap-from-source"></a>

## Run from source

The current public distribution is source code. For packaged builds, see the release status and developer packaging guide. [GitHub Releases](https://github.com/luchdom/psiu/releases) · [Packaging guide](docs/DISTRIBUTION.md)

Install Node.js 22 or newer, pnpm 10 or newer, and CPython 3.12.x. Clone the repository, then run the command for your platform.

```sh
git clone https://github.com/luchdom/psiu.git
cd psiu
```

### macOS

```sh
bash ./scripts/bootstrap.sh --start
```

### Windows PowerShell

```powershell
.\scripts\bootstrap.ps1 -Start
```

After setup, run `pnpm start` from the repository folder to open psiu again.

## More information

- [Desktop guide](desktop/README.md) · [Platform and audio permissions](docs/PLATFORM-COMPATIBILITY.md)
- [Model downloads and memory use](docs/MODELS.md) · [Backend setup and tests](backend/README.md)
- [Architecture](docs/ARCHITECTURE.md) · [Design system](DESIGN.md) · [Third-party notices](THIRD_PARTY_NOTICES.md)

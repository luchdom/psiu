# psiu

## Users and purpose

psiu is a desktop companion for people following a live meeting. Open the overlay from Settings to follow the transcript, translate finalized English into Brazilian Portuguese, or ask Copilot a question beside the conversation. After the meeting, generate a local debrief and export the text you choose to keep.

## Platform and stack

The Windows and macOS app uses Electron, a sandboxed HTML renderer and a local transcription engine. The overlay stays available while another app is in front. The regular window contains Settings.

## Meeting data

**Meeting setup** is the first screen in Settings. The user chooses their sources, sees permission and engine checks, and prepares optional Copilot features on one page before starting. Device checks discard their audio. Screen Recording is required only for Copilot screenshots. The user can disable screenshots and continue with text Copilot or local transcription. Starting a transcript requires separate confirmation for that meeting. Audio is processed on the device. Hosted assistance is optional. Send to ChatGPT and Analyze screenshot each authorize one request during the active meeting. Settings holds the model, default context and sharing details. Context in the overlay shows the selected material. The global screenshot shortcut sends only after the user enables it in Settings.

## Brand

Use the lowercase name **psiu**. The workspace uses dark glass, readable transcript text and a small set of consistent action icons.

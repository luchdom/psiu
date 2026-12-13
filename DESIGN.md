---
name: psiu
description: Dark glass desktop controls for following and translating a live conversation.
colors:
  accent: "#a1eadb"
  accent-hover: "#c0f4e8"
  accent-text: "#0b2b25"
  background: "#0b1018"
  surface: "#14202b"
  raised: "#1c2b36"
  border: "#32434d"
  control-border: "#526871"
  text: "#eef4f4"
  secondary-text: "#c0cdd0"
  muted-text: "#9aafb8"
  recording: "#ffaaa7"
  warning: "#f1cb91"
  success: "#a2e0c3"
  focus: "#adf1e6"
typography:
  title:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "22px"
    fontWeight: 550
    letterSpacing: "-0.025em"
  transcript:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "15px"
    lineHeight: 1.55
  interface:
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    fontSize: "14px"
    lineHeight: 1.45
  timestamp:
    fontFamily: 'ui-monospace, "SFMono-Regular", Consolas, monospace'
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.45
rounded:
  control: "8px"
  panel: "16px"
  badge: "4px"
components:
  start:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-text}"
    rounded: "{rounded.control}"
  stop:
    backgroundColor: "{colors.recording}"
    textColor: "{colors.accent-text}"
    rounded: "{rounded.control}"
  secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "4px 12px"
  question:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.control}"
    padding: "9px 10px"
  view:
    textColor: "{colors.secondary-text}"
    rounded: "{rounded.control}"
    padding: "4px 10px"
  status:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.success}"
    rounded: "{rounded.badge}"
  panel:
    rounded: "{rounded.panel}"
---

# psiu design system

## Overview

psiu opens to Settings. The overlay opens on the live transcript. People can follow speech, read a translation, or open Copilot while the conversation continues. The capture bar stays visible as text scrolls.

Use the lowercase wordmark with the sea-glass **p** in the workspace and companion. The waiting transcript uses a static waveform. [Brand mark](desktop/renderer/assets/mark.svg) · [Waveform](desktop/renderer/assets/voice-trace.svg)

## Colors

Use blue-black surfaces behind text. Sea glass identifies Start, selected views and timestamps. Coral identifies recording with the word **Recording**, a square Stop icon, and elapsed time. Pair every warning or error with a message. [Shared theme](desktop/renderer/theme.css)

## Typography

Use the system sans-serif face for UI labels and transcript text. Keep speaker names on their own line above the words. Use tabular monospace figures for timestamps and the session clock so the digits hold their positions as they change.

## Layout

The transcript fills the overlay reading area when no other view is selected. At 800 CSS pixels and above, Copilot, Context, or Debrief opens in a right pane with a keyboard- and pointer-resizable separator. At smaller widths, the pane fills the reading area. Closing the pane restores the transcript. The wide transcript limits its content to 84ch and uses a 64px timestamp column.

Place **Translate**, **Copy transcript** and **Save transcript copy** above the transcript. Keep **Meeting setup** beside the capture controls. At 480 CSS pixels of height or less, the capture bar fits on one line to leave room for speech. The macOS header reserves space for the native window buttons at every zoom level. [Workspace layout](desktop/renderer/styles.css)

## Elevation & Depth

Use a dark translucent surface and a thin cool rim for the capture bar and assistance pane. Keep the reading surface dense enough for small text. The macOS workspace uses window vibrancy. Reduced transparency switches the workspace to solid surfaces, and reduced motion removes control transition time.

## Shapes

Use the panel radius on reading areas and the smaller control radius on buttons and fields. Draw toolbar icons on a 24-unit grid with rounded strokes. They inherit the text color and usually render at 18px. Pair each Settings section label with a 16px line icon. Keep an accessible name and tooltip on icon-only controls. [Icon source](desktop/renderer/assets/icons.js)

## Components

- Open Settings at **Meeting setup** with a short readiness status. Put the two audio sources and optional screenshot access in one visible list. Pair granted access with a checkmark and a text status. Show the relevant action only while a permission needs attention. Place the engine and Copilot settings underneath.
- The capture bar groups recording status, sources, elapsed time, and Start or Stop. Show model preparation in this bar.
- Mark unfinished transcript text with **Draft**. Place each translation below its original segment. Put the privacy note and clear or restore action at the bottom of the transcript.
- Copilot keeps the question field below the response. Put **Analyze screenshot** beside **Send to ChatGPT**. Confirm screenshot receipt in the pane and keep **Cancel** alongside progress.
- Show only the screenshot and cancel shortcuts in a compact row in Copilot. Keep the model, profile, private context, and shortcut approval in Meeting setup. Context is a separate, read-only view.
- Use the footer slider for Private-mode opacity. In one-line mode, keep the latest completed answer and the restore control visible.
- Give buttons and form controls a visible keyboard focus ring. Closing a pane or dialog returns focus to its opener.

The developer catalogue uses the shared renderer styles and icons. From the repository root, run `python3 -m http.server 8765 --bind 127.0.0.1` and open the local catalogue. [Catalogue source](docs/design-system/index.html) · [Local catalogue](http://127.0.0.1:8765/docs/design-system/)

Design review used [Unslop UI by Damir Sokolovsky](https://heydamir.design/unslop).

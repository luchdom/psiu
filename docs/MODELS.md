# Model downloads and memory use

Select a model in **Meeting setup** before starting a session. **Small** is the default for multilingual meetings. **Base** uses less memory. Select an English-only model when everyone will speak English. Multilingual Whisper models offer automatic language detection, English, or Portuguese.

## First download

psiu verifies and caches the selected model when transcription starts. Download sizes below are rounded from the files in the model manifest. [Model manifest](../backend/src/meeting_transcriber/model_manifest.json)

| Model | Language options | Download |
| --- | --- | ---: |
| Tiny | Multilingual or English only | 78 MB |
| Base | Multilingual or English only | 148 MB |
| Small | Multilingual or English only | 486 MB |
| Medium | Multilingual or English only | 1.53 GB |
| Large v3 Turbo | Multilingual | 1.62 GB |
| Large v3 | Multilingual | 3.09 GB |
| Distil Small | English only | 336 MB |
| Distil Medium | English only | 792 MB |
| Distil Large v3 or v3.5 | English only | 1.52 GB |
| Parakeet Ultra | Multilingual, Apple Silicon | 632 MB |

Parakeet Ultra can reuse a verified Coucou download on an M-series Mac. [Apple Silicon setup](../desktop/README.md#parakeet-ultra-on-apple-silicon)

English-to-Brazilian-Portuguese translation uses a separate model on Windows x64 and Apple Silicon. The first use downloads about 823 MiB and converts it locally. Allow about 2.1 GB of temporary free space. The converted model occupies about 234 MiB. [Translation details](../backend/README.md#local-english-to-pt-br-translation-preview)

## Memory in a measured Windows session

On a Windows 11 machine with an Intel Core i7-12700H, the idle desktop app used about 502 MiB of resident memory. After transcribing a short English sample with Small and preparing speaker detection, the local engine used another 506 MiB. Together they occupied about 1.0 GiB with translation off.

In an earlier hour-long v0.9.2 test with Small English, speaker detection, and translation enabled, the local engine alone peaked at 1,341.5 MiB of resident memory. Workload, hardware, and model choice affect these figures. [Performance measurements](ARCHITECTURE.md#validation-boundary) · [Desktop test protocol](DESKTOP-SOAK.md)

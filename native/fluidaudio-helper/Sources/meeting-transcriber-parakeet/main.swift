import CoreML
import Darwin
import Dispatch
import Foundation
import NaturalLanguage
@preconcurrency import FluidAudio

private let maximumLineBytes = 1_000_000
private let maximumAudioBytes = 640_000

private enum BridgeError: Error {
    case invalidRequest
    case oversizedInput
}

private struct Lines {
    private var buffer = Data()

    mutating func next() throws -> Data? {
        while true {
            if let newline = buffer.firstIndex(of: 10) {
                guard newline <= maximumLineBytes else { throw BridgeError.oversizedInput }
                let line = Data(buffer[..<newline])
                buffer.removeSubrange(...newline)
                return line
            }
            guard buffer.count <= maximumLineBytes else { throw BridgeError.oversizedInput }
            var chunk = [UInt8](repeating: 0, count: 65_536)
            // FileHandle.read(upToCount:) can wait for a full buffer on a live pipe.
            let count = chunk.withUnsafeMutableBytes { Darwin.read(STDIN_FILENO, $0.baseAddress, $0.count) }
            if count < 0 {
                if errno == EINTR { continue }
                throw BridgeError.invalidRequest
            }
            guard count > 0 else {
                guard buffer.isEmpty else { throw BridgeError.invalidRequest }
                return nil
            }
            buffer.append(contentsOf: chunk.prefix(count))
        }
    }
}

@main
struct ParakeetBridge {
    static func main() async {
        let parent = DispatchSource.makeProcessSource(identifier: getppid(), eventMask: .exit, queue: .global())
        parent.setEventHandler { _exit(0) }
        parent.resume()
        defer { parent.cancel() }
        // FluidAudio diagnostics must never share the JSONL protocol stream.
        let wire = FileHandle(fileDescriptor: dup(STDOUT_FILENO), closeOnDealloc: true)
        dup2(STDERR_FILENO, STDOUT_FILENO)
        do {
            if CommandLine.arguments == [CommandLine.arguments[0], "--probe"] {
                try emit(["type": "ready", "protocol": 1], to: wire)
                return
            }
            guard CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--model-dir",
                  CommandLine.arguments[2].hasPrefix("/") else { throw BridgeError.invalidRequest }

            AppLogger.minimumLevel = .fault
            AppLogger.mirrorsToConsole = false
            ModelHub.offlineMode = true
            let configuration = AsrModels.defaultConfiguration()
            configuration.computeUnits = .cpuAndNeuralEngine
            let models = try await AsrModels.load(
                from: URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true),
                configuration: configuration,
                version: .ultra
            )
            let asr = AsrManager(config: .default)
            try await asr.loadModels(models)
            try emit(["type": "ready", "protocol": 1], to: wire)

            var lines = Lines()
            while let line = try lines.next() {
                guard let request = try JSONSerialization.jsonObject(with: line) as? [String: Any],
                      let type = request["type"] as? String else { throw BridgeError.invalidRequest }
                if type == "shutdown", request.count == 1 { return }
                guard type == "transcribe", Set(request.keys) == ["type", "pcm_s16le_base64"],
                      let encoded = request["pcm_s16le_base64"] as? String,
                      let pcm = Data(base64Encoded: encoded), !pcm.isEmpty,
                      pcm.count <= maximumAudioBytes, pcm.count.isMultiple(of: 2) else {
                    throw BridgeError.invalidRequest
                }
                let bytes = [UInt8](pcm)
                var samples = stride(from: 0, to: bytes.count, by: 2).map { offset in
                    Float(Int16(bitPattern: UInt16(bytes[offset]) | UInt16(bytes[offset + 1]) << 8)) / 32_768
                }
                // Give short utterances a full second and retain a quiet tail for the last word.
                samples.append(contentsOf: repeatElement(0, count: max(4_800, 16_000 - samples.count)))
                // Each job is independent, including revisions and the two separate capture tracks.
                var decoder = TdtDecoderState.make(decoderLayers: await asr.decoderLayerCount)
                let result = try await asr.transcribe(samples, decoderState: &decoder)
                let text = result.text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard text.count <= 20_000 else { throw BridgeError.oversizedInput }
                let recognizer = NLLanguageRecognizer()
                recognizer.processString(text)
                let best = recognizer.languageHypotheses(withMaximum: 1).first
                try emit([
                    "type": "transcript",
                    "text": text,
                    "language": best.map { $0.key.rawValue } as Any? ?? NSNull(),
                    "language_probability": best.map { $0.value } as Any? ?? NSNull()
                ], to: wire)
            }
        } catch {
            // Neither model paths nor transcript-bearing SDK errors cross this boundary.
            try? emit(["type": "error", "code": "parakeet_failed"], to: wire)
            exit(1)
        }
    }

    private static func emit(_ value: [String: Any], to wire: FileHandle) throws {
        var data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        data.append(10)
        try wire.write(contentsOf: data)
    }
}

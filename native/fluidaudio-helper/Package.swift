// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "MeetingTranscriberParakeet",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.18.3", traits: [])
    ],
    targets: [
        .executableTarget(
            name: "meeting-transcriber-parakeet",
            dependencies: [.product(name: "FluidAudio", package: "FluidAudio")]
        )
    ]
)

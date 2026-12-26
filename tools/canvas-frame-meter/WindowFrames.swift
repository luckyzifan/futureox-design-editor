// Development measurement for an isolated test window. The only output is
// timing and counts. No screenshot or document content is written to disk.
import Foundation
import AppKit
import CoreGraphics
import CoreMedia
import ScreenCaptureKit

private func emit(_ text: String) {
    FileHandle.standardOutput.write(Data((text + "\n").utf8))
}

private func milliseconds(_ ticks: UInt64) -> Double {
    var timebase = mach_timebase_info_data_t()
    mach_timebase_info(&timebase)
    return Double(ticks) * Double(timebase.numer) / Double(timebase.denom) / 1_000_000
}

private final class Meter: NSObject, SCStreamOutput, @unchecked Sendable {
    let queue = DispatchQueue(label: "window-frames", qos: .userInteractive)
    private var offsets: [Int] = []
    private var dimensions = [Int]()
    private var previous: [UInt32] = []
    private var samples: [(Double, Int, Bool)] = []
    private var start: Double?
    private var announced = false

    func begin() {
        samples.removeAll(keepingCapacity: true)
        start = milliseconds(mach_absolute_time())
        emit("begin")
    }

    func end() {
        guard let t = start else { return }
        let duration = milliseconds(mach_absolute_time()) - t
        start = nil
        let frames = samples.filter { $0.0 >= t && $0.0 <= t + duration }
        let changes = frames.filter { $0.1 >= 24 }.map { $0.0 - t }
        // Record weak motion separately. This does not relax the 24-point
        // threshold. It distinguishes a still grid from low-contrast changes.
        let anyChange = frames.filter { $0.2 }.map { $0.0 - t }
        let capturedMs = frames.map { $0.0 - t }
        let result: [String: Any] = ["durationMs": duration, "captured": frames.count, "capturedMs": capturedMs,
                                   "anyChangeMs": anyChange, "changedMs": changes, "sampleCount": previous.count]
        guard let data = try? JSONSerialization.data(withJSONObject: result) else { exit(5) }
        emit(String(decoding: data, as: UTF8.self))
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer,
                of type: SCStreamOutputType) {
        guard type == .screen, sample.isValid,
              let attachment = (CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]])?.first,
              let status = attachment[.status] as? Int, status == SCFrameStatus.complete.rawValue,
              let stamp = attachment[.displayTime] as? UInt64,
              let image = sample.imageBuffer,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(image, .readOnly) == kCVReturnSuccess else { return }
        defer { CVPixelBufferUnlockBaseAddress(image, .readOnly) }
        guard let base = CVPixelBufferGetBaseAddress(image) else { return }
        let w = CVPixelBufferGetWidth(image), h = CVPixelBufferGetHeight(image)
        let stride = CVPixelBufferGetBytesPerRow(image)
        guard w > 320, h > 200, stride >= 4 * w else { return }
        // Sample the center of the artwork, excluding side panels, zoom
        // readout, toolbars and title. A single moving cursor is insufficient.
        let columns = 96, rows = 54
        if dimensions.count != 3 || dimensions[0] != w || dimensions[1] != h || dimensions[2] != stride {
            dimensions = [w, h, stride]
            offsets = (0..<(columns * rows)).map { i in
                let y = h * (rows + i / columns) / (3 * rows)
                let x = w * (columns + i % columns) / (3 * columns)
                return y * stride + 4 * x
            }
            previous = Array(repeating: 0, count: offsets.count)
        }
        var changed = 0, anyChange = false
        for at in offsets.indices {
            let value = base.load(fromByteOffset: offsets[at], as: UInt32.self)
            let prior = previous[at]
            if value == prior { continue }
            let distance = abs(Int(value & 255) - Int(prior & 255))
                + abs(Int((value >> 8) & 255) - Int((prior >> 8) & 255))
                + abs(Int((value >> 16) & 255) - Int((prior >> 16) & 255))
            if distance > 0 { anyChange = true }
            if distance >= 9 { changed += 1 }
            previous[at] = value
        }
        if start != nil && samples.count < 8192 { samples.append((milliseconds(stamp), changed, anyChange)) }
        if !announced { announced = true; emit("ready") }
    }
}

@main struct WindowFrames {
    static func main() async throws {
        NSApplication.shared.setActivationPolicy(.prohibited)
        guard CommandLine.arguments.count == 2, let pid = Int32(CommandLine.arguments[1]), pid > 0,
              CGPreflightScreenCaptureAccess() else { exit(2) }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let targets = content.windows.filter { $0.owningApplication?.processID == pid &&
            $0.windowLayer == 0 && $0.frame.width > 640 && $0.frame.height > 480 }
        guard targets.count == 1, let window = targets.first else { exit(3) }
        let config = SCStreamConfiguration()
        config.width = 1280
        config.height = 820
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = CMTime(value: 1, timescale: 120)
        config.showsCursor = false
        config.queueDepth = 4
        let meter = Meter()
        let filter: SCContentFilter
        if ProcessInfo.processInfo.environment["FUTUREOX_METER_DISPLAY_CLOCK"] == "1" {
            // The independent-window stream can sample a 120 Hz display at
            // 60 Hz. Bind only the isolated test window to its display clock.
            // Never capture a full display or accept an ambiguous crop.
            let matches = content.displays.filter { $0.frame.contains(window.frame) }
            guard matches.count == 1, let display = matches.first else { exit(6) }
            filter = SCContentFilter(display: display, including: [window])
            config.sourceRect = window.frame.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY)
            if #available(macOS 14.0, *) { config.ignoreShadowsDisplay = true }
        } else {
            filter = SCContentFilter(desktopIndependentWindow: window)
        }
        let stream = SCStream(filter: filter,
                              configuration: config, delegate: nil)
        try stream.addStreamOutput(meter, type: .screen, sampleHandlerQueue: meter.queue)
        try await stream.startCapture()
        await Task.detached {
            while let line = readLine() {
                if line == "begin" { meter.queue.sync { meter.begin() } }
                else if line == "end" { meter.queue.sync { meter.end() } }
                else { break }
            }
        }.value
        try await stream.stopCapture()
    }
}

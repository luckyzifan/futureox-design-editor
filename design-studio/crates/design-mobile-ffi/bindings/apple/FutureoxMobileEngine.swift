// Swift 5.9+ Native iOS / iPadOS / macOS Host Bridge for `futureox-design-mobile-ffi`.
// Pairs directly with `include/futureox_mobile_ffi.h` (`-import-objc-header`),
// zero-copy `IOSurfaceID` GPU presentation, 120Hz ProMotion frame pacing, and
// 240Hz Apple Pencil coalesced + predicted touch ingestion.

import Foundation

public enum FutureoxMobileError: Error, Equatable {
    case initializationFailed
    case nullPointer
    case invalidArgument
    case budgetExceeded
    case documentInvalid
    case renderFailed
    case unsupportedPlatform
    case internalPanic
    case unknown(Int32)

    static func check(_ status: Int32) throws {
        switch status {
        case Int32(FUTUREOX_MOBILE_OK):
            return
        case Int32(FUTUREOX_MOBILE_ERR_NULL_POINTER):
            throw FutureoxMobileError.nullPointer
        case Int32(FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT):
            throw FutureoxMobileError.invalidArgument
        case Int32(FUTUREOX_MOBILE_ERR_BUDGET_EXCEEDED):
            throw FutureoxMobileError.budgetExceeded
        case Int32(FUTUREOX_MOBILE_ERR_DOCUMENT_INVALID):
            throw FutureoxMobileError.documentInvalid
        case Int32(FUTUREOX_MOBILE_ERR_RENDER_FAILED):
            throw FutureoxMobileError.renderFailed
        case Int32(FUTUREOX_MOBILE_ERR_UNSUPPORTED_PLATFORM):
            throw FutureoxMobileError.unsupportedPlatform
        case Int32(FUTUREOX_MOBILE_ERR_INTERNAL_PANIC):
            throw FutureoxMobileError.internalPanic
        default:
            throw FutureoxMobileError.unknown(status)
        }
    }
}

public struct FutureoxTouchBatchResult: Equatable {
    public let committedArcLength: Double
    public let predictedTipX: Double
    public let predictedTipY: Double
}

public final class FutureoxMobileEngine {
    private var handle: OpaquePointer?

    public init(
        maxDocumentBytes: UInt64 = 32 * 1024 * 1024,
        maxFramePixels: UInt64 = 16 * 1024 * 1024,
        maxTouchBatch: UInt32 = 256
    ) throws {
        var policy = FutureoxMobileHostPolicy(
            max_document_bytes: maxDocumentBytes,
            max_frame_pixels: maxFramePixels,
            max_touch_batch: maxTouchBatch,
            flags: 0
        )
        guard let created = withUnsafePointer(to: &policy, { futureox_mobile_session_create($0) }) else {
            throw FutureoxMobileError.initializationFailed
        }
        self.handle = created
    }

    deinit {
        if let live = handle {
            futureox_mobile_session_destroy(live)
            handle = nil
        }
    }

    public var nodeCount: UInt32 {
        guard let live = handle else { return 0 }
        return futureox_mobile_session_node_count(live)
    }

    public func loadDocument(utf8Data: Data) throws {
        guard let live = handle else { throw FutureoxMobileError.nullPointer }
        let status = utf8Data.withUnsafeBytes { rawBuf -> Int32 in
            guard let base = rawBuf.bindMemory(to: UInt8.self).baseAddress else {
                return Int32(FUTUREOX_MOBILE_ERR_INVALID_ARGUMENT)
            }
            return futureox_mobile_session_load_document(live, base, rawBuf.count)
        }
        try FutureoxMobileError.check(status)
    }

    public func setCamera(_ camera: FutureoxMobileCamera) throws {
        guard let live = handle else { throw FutureoxMobileError.nullPointer }
        var copy = camera
        let status = withUnsafePointer(to: &copy) { futureox_mobile_session_set_camera(live, $0) }
        try FutureoxMobileError.check(status)
    }

    public static func pinchCamera(
        current: FutureoxMobileCamera,
        focalX: Double,
        focalY: Double,
        panDX: Double,
        panDY: Double,
        scale: Double,
        minZoom: Double = 0.02,
        maxZoom: Double = 256.0
    ) throws -> FutureoxMobileCamera {
        var cur = current
        var next = current
        let status = withUnsafePointer(to: &cur) { curPtr in
            withUnsafeMutablePointer(to: &next) { nextPtr in
                futureox_mobile_pinch_camera(
                    curPtr,
                    focalX,
                    focalY,
                    panDX,
                    panDY,
                    scale,
                    minZoom,
                    maxZoom,
                    nextPtr
                )
            }
        }
        try FutureoxMobileError.check(status)
        return next
    }

    public func ingestTouches(_ samples: [FutureoxTouchSample]) throws -> FutureoxTouchBatchResult {
        guard let live = handle else { throw FutureoxMobileError.nullPointer }
        var arcLen: Double = 0.0
        var tipX: Double = 0.0
        var tipY: Double = 0.0
        // Stack-scoped C scratch instead of a heap `[Double]` allocation per
        // 120/240 Hz touch batch.
        let status = withUnsafeTemporaryAllocation(of: Double.self, capacity: 2) { tipBuf in
            tipBuf.initialize(repeating: 0.0)
            let callStatus = samples.withUnsafeBufferPointer { buf in
                futureox_mobile_session_ingest_touches(
                    live,
                    buf.baseAddress,
                    buf.count,
                    &arcLen,
                    tipBuf.baseAddress
                )
            }
            tipX = tipBuf[0]
            tipY = tipBuf[1]
            return callStatus
        }
        try FutureoxMobileError.check(status)
        return FutureoxTouchBatchResult(
            committedArcLength: arcLen,
            predictedTipX: tipX,
            predictedTipY: tipY
        )
    }

    /// Zero-JSON smart-guide world snap over `[x, y, w, h]` f64 rectangles.
    /// Returns the same 30 IEEE-754 f64 words as the Web TypedArray packet ABI.
    public func snapGuides(
        movingRect: [Double],
        parentRect: [Double]? = nil,
        siblingRects: [Double] = [],
        threshold: Double
    ) throws -> [Double] {
        guard movingRect.count == 4, parentRect == nil || parentRect?.count == 4 else {
            throw FutureoxMobileError.invalidArgument
        }
        guard siblingRects.count % 4 == 0, siblingRects.count / 4 <= 65_536 else {
            throw FutureoxMobileError.invalidArgument
        }
        var packet = [Double](repeating: 0.0, count: 30)
        let status: Int32 = movingRect.withUnsafeBufferPointer { moving in
            packet.withUnsafeMutableBufferPointer { output in
                siblingRects.withUnsafeBufferPointer { siblings in
                    let siblingCount = siblings.count / 4
                    let siblingBase = siblings.isEmpty ? nil : siblings.baseAddress
                    if let parentRect {
                        return parentRect.withUnsafeBufferPointer { parent in
                            futureox_mobile_snap_guides_f64(
                                moving.baseAddress,
                                parent.baseAddress,
                                siblingBase,
                                siblingCount,
                                threshold,
                                output.baseAddress
                            )
                        }
                    }
                    return futureox_mobile_snap_guides_f64(
                        moving.baseAddress,
                        nil,
                        siblingBase,
                        siblingCount,
                        threshold,
                        output.baseAddress
                    )
                }
            }
        }
        try FutureoxMobileError.check(status)
        return packet
    }

    public func render(toIOSurfaceID surfaceID: UInt32) throws {
        guard let live = handle else { throw FutureoxMobileError.nullPointer }
        try FutureoxMobileError.check(futureox_mobile_session_render_iosurface(live, surfaceID))
    }

    public func renderRGBA8(into buffer: UnsafeMutableBufferPointer<UInt8>) throws {
        guard let live = handle, let base = buffer.baseAddress else {
            throw FutureoxMobileError.nullPointer
        }
        try FutureoxMobileError.check(
            futureox_mobile_session_render_rgba8(live, base, buffer.count)
        )
    }
}

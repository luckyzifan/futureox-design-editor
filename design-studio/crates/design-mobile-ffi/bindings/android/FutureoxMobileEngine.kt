package com.futureox.design.mobile

import java.io.Closeable
import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Native Android Kotlin host wrapper for `futureox-design-mobile-ffi`.
 *
 * Uses native-endian `ByteBuffer.allocateDirect` buffers (`64` bytes per
 * `FutureoxTouchSample`) so 120Hz/240Hz `MotionEvent` historical + predicted
 * touch batches and RGBA8 frame buffers cross JNI with zero `ByteArray` copies.
 */
object FutureoxNative {
    init {
        System.loadLibrary("futureox_design_mobile_ffi")
    }

    @JvmStatic
    external fun nativeCreateSession(
        maxDocBytes: Long,
        maxFramePixels: Long,
        maxTouchBatch: Int,
    ): Long

    @JvmStatic
    external fun nativeDestroySession(sessionPtr: Long)

    @JvmStatic
    external fun nativeLoadDocumentDirect(
        sessionPtr: Long,
        directUtf8Buf: ByteBuffer,
        utf8Len: Int,
    ): Int

    @JvmStatic
    external fun nativeSetCamera(
        sessionPtr: Long,
        x: Double,
        y: Double,
        zoom: Double,
        width: Int,
        height: Int,
    ): Int

    @JvmStatic
    external fun nativeIngestTouchesDirect(
        sessionPtr: Long,
        directTouchRing: ByteBuffer,
        sampleCount: Int,
        directOutMetrics3F64: ByteBuffer,
    ): Int

    @JvmStatic
    external fun nativeSnapGuides(
        directMovingRect4: ByteBuffer,
        directParentRect4: ByteBuffer?,
        directSiblingRects4: ByteBuffer?,
        siblingRectCount: Int,
        threshold: Double,
        directOutPacket30: ByteBuffer,
    ): Int

    @JvmStatic
    external fun nativeRenderRgba8Direct(
        sessionPtr: Long,
        directRgbaBuf: ByteBuffer,
    ): Int
}

class FutureoxMobileEngine(
    maxDocumentBytes: Long = 32L * 1024L * 1024L,
    maxFramePixels: Long = 16L * 1024L * 1024L,
    private val maxTouchBatch: Int = 256,
) : Closeable {
    // Allocate host-side direct buffers BEFORE creating the native session:
    // if either allocation or validation throws, no opaque Rust session handle
    // has been created yet and nothing can leak during constructor failure.
    private val touchRing: ByteBuffer = run {
        require(maxTouchBatch in 1..4096) { "maxTouchBatch must be within 1..4096" }
        ByteBuffer
            .allocateDirect(maxTouchBatch * TOUCH_SAMPLE_BYTES)
            .order(ByteOrder.nativeOrder())
    }

    private val touchMetrics: ByteBuffer = ByteBuffer
        .allocateDirect(24)
        .order(ByteOrder.nativeOrder())

    private val snapMovingRect: ByteBuffer = ByteBuffer
        .allocateDirect(4 * Double.SIZE_BYTES)
        .order(ByteOrder.nativeOrder())

    private val snapParentRect: ByteBuffer = ByteBuffer
        .allocateDirect(4 * Double.SIZE_BYTES)
        .order(ByteOrder.nativeOrder())

    private val snapPacket: ByteBuffer = ByteBuffer
        .allocateDirect(SNAP_PACKET_WORDS * Double.SIZE_BYTES)
        .order(ByteOrder.nativeOrder())

    private var snapSiblings: ByteBuffer = ByteBuffer
        .allocateDirect(0)
        .order(ByteOrder.nativeOrder())

    private var handle: Long = 0L

    init {
        val created = FutureoxNative.nativeCreateSession(
            maxDocumentBytes,
            maxFramePixels,
            maxTouchBatch,
        )
        require(created != 0L) { "Failed to initialize FutureoxMobileSession" }
        handle = created
    }

    fun loadDocument(directUtf8: ByteBuffer, byteLength: Int) {
        check(handle != 0L) { "FutureoxMobileEngine already closed" }
        require(directUtf8.isDirect) { "Document buffer must be allocateDirect" }
        checkStatus(FutureoxNative.nativeLoadDocumentDirect(handle, directUtf8, byteLength))
    }

    fun setCamera(x: Double, y: Double, zoom: Double, width: Int, height: Int) {
        check(handle != 0L) { "FutureoxMobileEngine already closed" }
        checkStatus(FutureoxNative.nativeSetCamera(handle, x, y, zoom, width, height))
    }

    fun writeTouchSample(
        slotIndex: Int,
        x: Double,
        y: Double,
        timestampMs: Double,
        pressure: Float,
        altitudeRad: Float = 1.5707964f,
        azimuthRad: Float = 0f,
        rollRad: Float = 0f,
        pointerId: Int = 0,
        phase: Byte = PHASE_MOVED,
        toolKind: Byte = TOOL_TOUCH,
        modifiers: Short = 0,
        radiusX: Float = 0f,
        radiusY: Float = 0f,
    ) {
        require(slotIndex in 0 until maxTouchBatch) { "Touch slot out of bounds" }
        // Field offsets mirror the compile-time ABI assertions in
        // include/futureox_mobile_ffi.h (64-byte, 8-byte-aligned sample).
        val base = slotIndex * TOUCH_SAMPLE_BYTES
        touchRing.putDouble(base + 0, x)
        touchRing.putDouble(base + 8, y)
        touchRing.putDouble(base + 16, timestampMs)
        touchRing.putFloat(base + 24, pressure.coerceIn(0f, 1f))
        touchRing.putFloat(base + 28, altitudeRad)
        touchRing.putFloat(base + 32, azimuthRad)
        touchRing.putFloat(base + 36, rollRad)
        touchRing.putInt(base + 40, pointerId)
        touchRing.put(base + 44, phase)
        touchRing.put(base + 45, toolKind)
        touchRing.putShort(base + 46, modifiers)
        touchRing.putFloat(base + 48, radiusX.coerceAtLeast(0f))
        touchRing.putFloat(base + 52, radiusY.coerceAtLeast(0f))
        touchRing.putLong(base + 56, 0L)
    }

    /**
     * Allocation-free touch flush for 120/240 Hz Android MotionEvent batches.
     * Writes `[committedArcLength, predictedTipX, predictedTipY]` into the
     * caller's array without boxing a `Triple<Double, Double, Double>`.
     */
    fun flushTouchesInto(sampleCount: Int, outMetrics3: DoubleArray) {
        check(handle != 0L) { "FutureoxMobileEngine already closed" }
        require(sampleCount in 0..maxTouchBatch) { "Touch sample count out of bounds" }
        require(outMetrics3.size >= 3) { "outMetrics3 must hold at least 3 doubles" }
        checkStatus(
            FutureoxNative.nativeIngestTouchesDirect(
                handle,
                touchRing,
                sampleCount,
                touchMetrics,
            ),
        )
        outMetrics3[0] = touchMetrics.getDouble(0)
        outMetrics3[1] = touchMetrics.getDouble(8)
        outMetrics3[2] = touchMetrics.getDouble(16)
    }

    fun flushTouches(sampleCount: Int): Triple<Double, Double, Double> {
        check(handle != 0L) { "FutureoxMobileEngine already closed" }
        require(sampleCount in 0..maxTouchBatch) { "Touch sample count out of bounds" }
        checkStatus(
            FutureoxNative.nativeIngestTouchesDirect(
                handle,
                touchRing,
                sampleCount,
                touchMetrics,
            ),
        )
        return Triple(
            touchMetrics.getDouble(0),
            touchMetrics.getDouble(8),
            touchMetrics.getDouble(16),
        )
    }

    /**
     * Zero-JSON smart-guide world snap over `[x, y, w, h]` f64 rectangles.
     * Returns the same 30 IEEE-754 f64 words as the Web TypedArray packet ABI.
     * Input arrays are copied into reusable direct buffers; call frequency is
     * pointer-snap rate rather than per-frame touch sampling.
     */
    fun snapGuides(
        movingRect: DoubleArray,
        parentRect: DoubleArray? = null,
        siblingRects: DoubleArray = DoubleArray(0),
        threshold: Double,
    ): DoubleArray {
        check(handle != 0L) { "FutureoxMobileEngine already closed" }
        require(movingRect.size == 4) { "movingRect must hold 4 doubles" }
        require(parentRect == null || parentRect.size == 4) { "parentRect must hold 4 doubles" }
        require(siblingRects.size % 4 == 0) { "siblingRects must hold x, y, w, h rects" }
        val siblingCount = siblingRects.size / 4
        require(siblingCount <= MAX_SNAP_SIBLING_RECTS) {
            "siblingRects exceeds $MAX_SNAP_SIBLING_RECTS rectangles"
        }
        copyDoubles(movingRect, snapMovingRect)
        val parentBuffer = if (parentRect == null) {
            null
        } else {
            copyDoubles(parentRect, snapParentRect)
            snapParentRect
        }
        var siblingBuffer: ByteBuffer? = null
        if (siblingCount > 0) {
            val requiredBytes = siblingRects.size * Double.SIZE_BYTES
            if (snapSiblings.capacity() < requiredBytes) {
                snapSiblings = ByteBuffer
                    .allocateDirect(requiredBytes)
                    .order(ByteOrder.nativeOrder())
            }
            copyDoubles(siblingRects, snapSiblings)
            siblingBuffer = snapSiblings
        }
        checkStatus(
            FutureoxNative.nativeSnapGuides(
                snapMovingRect,
                parentBuffer,
                siblingBuffer,
                siblingCount,
                threshold,
                snapPacket,
            ),
        )
        val result = DoubleArray(SNAP_PACKET_WORDS)
        snapPacket.position(0)
        snapPacket.asDoubleBuffer().get(result)
        return result
    }

    private fun copyDoubles(source: DoubleArray, destination: ByteBuffer) {
        destination.clear()
        for (value in source) {
            destination.putDouble(value)
        }
    }

    fun renderRgba8(directRgbaTarget: ByteBuffer) {
        check(handle != 0L) { "FutureoxMobileEngine already closed" }
        require(directRgbaTarget.isDirect) { "RGBA target must be allocateDirect" }
        checkStatus(FutureoxNative.nativeRenderRgba8Direct(handle, directRgbaTarget))
    }

    override fun close() {
        val live = handle
        if (live != 0L) {
            handle = 0L
            FutureoxNative.nativeDestroySession(live)
        }
    }

    companion object {
        const val TOUCH_SAMPLE_BYTES = 64
        const val SNAP_PACKET_WORDS = 30
        const val MAX_SNAP_SIBLING_RECTS = 65_536
        const val PHASE_BEGAN: Byte = 0
        const val PHASE_MOVED: Byte = 1
        const val PHASE_ENDED: Byte = 2
        const val PHASE_CANCELLED: Byte = 3
        const val PHASE_PREDICTED: Byte = 4
        const val TOOL_TOUCH: Byte = 0
        const val TOOL_STYLUS: Byte = 1
        const val TOOL_MOUSE: Byte = 2

        private fun checkStatus(status: Int) {
            require(status == 0) { "Futureox mobile FFI failed with code $status" }
        }
    }
}

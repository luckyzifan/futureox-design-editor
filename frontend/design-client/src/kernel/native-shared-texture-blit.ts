import { subscribeNativeSharedTexture, type NativeSharedTextureFrame } from './native-render-session'

export type NativeSharedTextureConsumerStats = Readonly<{
  framesDrawn: number
  framesDropped: number
  lastFrameId: number
}>

export type NativeSharedTextureConsumer = Readonly<{
  stats(): NativeSharedTextureConsumerStats
  dispose(): void
}>

export type NativeSharedTextureConsumerOptions = {
  /** Optional hook called after each VideoFrame is drawn to the 2D canvas. */
  onFrameDrawn?: (frame: NativeSharedTextureFrame) => void
  /** Optional custom subscription source for deterministic unit testing. */
  subscribe?: typeof subscribeNativeSharedTexture
}

/**
 * Zero-copy renderer consumer for Electron 44 `sharedTexture` frames
 * (`IOSurface` / `DXGI ntHandle` / `Linux DMA-BUF` -> `VideoFrame`).
 *
 * Guarantees strict GPU surface lifetime discipline:
 * 1. Drops stale/out-of-order `frameId` frames before opening a `VideoFrame`.
 * 2. Always calls `videoFrame.close()` AND `frame.release()` in `finally`,
 *    even if `ctx.drawImage` throws or the consumer is disposed mid-frame.
 */
export function createNativeSharedTextureConsumer(
  canvas: HTMLCanvasElement,
  options: NativeSharedTextureConsumerOptions = {},
): NativeSharedTextureConsumer {
  const subscribe = options.subscribe ?? subscribeNativeSharedTexture
  let disposed = false
  let framesDrawn = 0
  let framesDropped = 0
  let lastFrameId = 0

  const unsubscribe = subscribe((frame) => {
    if (disposed || (frame.frameId > 0 && frame.frameId <= lastFrameId)) {
      framesDropped += 1
      frame.release()
      return
    }
    const width = Math.max(0, Math.trunc(frame.width))
    const height = Math.max(0, Math.trunc(frame.height))
    if (width <= 0 || height <= 0) {
      framesDropped += 1
      frame.release()
      return
    }
    let videoFrame: VideoFrame | undefined
    try {
      if (canvas.width !== width) canvas.width = width
      if (canvas.height !== height) canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        framesDropped += 1
        return
      }
      videoFrame = frame.getVideoFrame()
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(videoFrame, 0, 0, width, height)
      if (frame.frameId > 0) lastFrameId = frame.frameId
      framesDrawn += 1
      options.onFrameDrawn?.(frame)
    } finally {
      try {
        videoFrame?.close()
      } finally {
        frame.release()
      }
    }
  })

  return Object.freeze({
    stats(): NativeSharedTextureConsumerStats {
      return Object.freeze({ framesDrawn, framesDropped, lastFrameId })
    },
    dispose(): void {
      if (disposed) return
      disposed = true
      unsubscribe()
    },
  })
}

import { describe, expect, it, vi } from 'vitest'
import { createNativeSharedTextureConsumer } from './native-shared-texture-blit'
import type { NativeSharedTextureFrame } from '../desktop'

function fakeCanvas(drawImpl?: () => void) {
  const calls: Array<{ name: string; args: unknown[] }> = []
  const ctx = {
    clearRect: (...args: unknown[]) => { calls.push({ name: 'clearRect', args }) },
    drawImage: (...args: unknown[]) => {
      calls.push({ name: 'drawImage', args })
      drawImpl?.()
    },
  }
  const canvas = {
    width: 0,
    height: 0,
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
  } as unknown as HTMLCanvasElement
  return { canvas, calls }
}

function fakeFrame(frameId: number, width = 64, height = 48) {
  const closed = vi.fn()
  const released = vi.fn()
  const videoFrame = { close: closed } as unknown as VideoFrame
  const frame: NativeSharedTextureFrame = {
    frameId,
    width,
    height,
    stats: {
      frames: frameId,
      unchanged_frames: 0,
      tiles_rasterised: 0,
      tiles_cached: 0,
      full_frames: frameId,
      render_ms: 1.2,
    },
    getVideoFrame: () => videoFrame,
    release: released,
  }
  return { frame, videoFrame, closed, released }
}

describe('createNativeSharedTextureConsumer', () => {
  it('blits zero-copy VideoFrames in order, drops stale frames, and closes/releases every frame', () => {
    let listener: ((frame: NativeSharedTextureFrame) => void) | undefined
    const unsub = vi.fn()
    const { canvas, calls } = fakeCanvas()
    const drawnIds: number[] = []
    const consumer = createNativeSharedTextureConsumer(canvas, {
      subscribe: (cb) => {
        listener = cb
        return unsub
      },
      onFrameDrawn: (f) => { drawnIds.push(f.frameId) },
    })

    const f2 = fakeFrame(2, 128, 96)
    listener?.(f2.frame)
    expect(canvas.width).toBe(128)
    expect(canvas.height).toBe(96)
    expect(calls.some(c => c.name === 'drawImage')).toBe(true)
    expect(f2.closed).toHaveBeenCalledTimes(1)
    expect(f2.released).toHaveBeenCalledTimes(1)
    expect(drawnIds).toEqual([2])

    // Stale frameId=1 must be dropped without acquiring VideoFrame, yet still released.
    const f1 = fakeFrame(1, 128, 96)
    const getSpy = vi.spyOn(f1.frame, 'getVideoFrame')
    listener?.(f1.frame)
    expect(getSpy).not.toHaveBeenCalled()
    expect(f1.released).toHaveBeenCalledTimes(1)
    expect(consumer.stats()).toEqual({ framesDrawn: 1, framesDropped: 1, lastFrameId: 2 })

    consumer.dispose()
    expect(unsub).toHaveBeenCalledTimes(1)
  })

  it('closes VideoFrame and releases shared handle even when drawImage throws', () => {
    let listener: ((frame: NativeSharedTextureFrame) => void) | undefined
    const { canvas } = fakeCanvas(() => { throw new Error('gpu lost') })
    const consumer = createNativeSharedTextureConsumer(canvas, {
      subscribe: (cb) => {
        listener = cb
        return () => {}
      },
    })
    const f1 = fakeFrame(1, 32, 32)
    expect(() => listener?.(f1.frame)).toThrow('gpu lost')
    expect(f1.closed).toHaveBeenCalledTimes(1)
    expect(f1.released).toHaveBeenCalledTimes(1)
    consumer.dispose()
  })
})

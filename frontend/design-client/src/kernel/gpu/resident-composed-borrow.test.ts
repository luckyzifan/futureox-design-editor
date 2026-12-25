import { afterEach, expect, test, vi } from 'vitest'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import type { ResidentFrame } from './resident-presenter'

afterEach(() => vi.unstubAllGlobals())
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

test('an exact composed interaction viewport borrows its texture instead of copying it through a backbuffer', async () => {
  const f = descriptorPresenter(() => {}, true)
  try {
    const base = {
      view: { x: 0, y: 0, zoom: 1 }, width: 16, height: 16, dpr: 1,
      items: [{
        active: true, layer: 1, gutter: 0,
        tile: { key: 'page', serial: 1, gpuTile: f.presenter.capture(16, 16, undefined,
          { owner: {}, contract: 'page' }).id, x: 0, y: 0, width: 16, height: 16, zoom: 1 },
      }],
    } satisfies ResidentFrame
    const pose: ResidentFrame = { ...base, interaction: true, input: { sequence: 1, at: 1 } }
    const capture = f.presenter.captureInteractionViewport(pose)!
    const entry = (f.presenter as any).textures.get(capture.gpuTile) as { texture: { format?: string; destroyCalls: number } }
    Object.assign(entry.texture, { format: 'rgba8unorm' })
    const composed = { ...base, interaction: false, items: [{ ...base.items[0], tile: { ...base.items[0].tile, gpuTile: capture.gpuTile } }] }
    const originalCreate = f.device.createCommandEncoder.bind(f.device)
    let copies = 0
    f.device.createCommandEncoder = () => {
      const encoder = originalCreate()
      const copy = encoder.copyTextureToTexture.bind(encoder)
      encoder.copyTextureToTexture = (...args: Parameters<typeof copy>) => { copies++; return copy(...args) }
      return encoder
    }
    f.presenter.draw(composed)
    // Only the presented output copy remains; the identical tile->backbuffer
    // copy is replaced by borrowing the immutable composed viewport texture.
    expect(copies).toBe(1)
    expect((f.presenter as any).backbuffer).toMatchObject({ width: 16, height: 16, borrowed: true })
    expect((f.presenter as any).backbuffer.texture).toBe(entry.texture)
    f.queue.completeThrough(f.queue.epoch)
    await flush()
    const report = f.reports.at(-1) as any
    expect(report.presented).toMatchObject({ width: 16, height: 16, preview: false })
    expect(report.compositorDraws).toBe(0)
    // Releasing the tile transfers its one ledger token to the presented backing.
    f.presenter.release([capture.gpuTile])
    expect(entry.texture.destroyCalls).toBe(0)
    expect((f.presenter as any).backbuffer.borrowed).toBeUndefined()
    const snapshot = f.presenter.snapshot()
    expect(snapshot?.gpuTile).toBeGreaterThan(0)
    if (snapshot) f.presenter.release([snapshot.gpuTile])
    report.bitmap.close()
    f.presenter.acceptPresentation(report.presented.presentationToken)
  } finally {
    f.presenter.dispose()
  }
})

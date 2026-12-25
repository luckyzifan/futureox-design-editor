import { afterEach, expect, test, vi } from 'vitest'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import { nativePanBackingCovers } from '../camera-reprojection'
import { NATIVE_PAN_BACKING_MARGINS, NATIVE_PAN_BACKING_MARGIN_X, NATIVE_PAN_BACKING_MARGIN_Y } from '../navigation-backing'
import type { ResidentFrame } from './resident-presenter'

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs() })
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve() }

function panFixture(displayBudgetBytes?: number) {
  const f = descriptorPresenter(() => {}, true, displayBudgetBytes)
  const owner = {}, view = { x: 0, y: 0, zoom: 1 }
  const tile = f.presenter.capture(500, 500, undefined, {
    owner, contract: 'page', raster: { view, rect: { x: 0, y: 0, w: 500, h: 500 } },
  })
  f.presenter.tagExactTile(tile.id, owner, 'page', 0)
  const frame = (): ResidentFrame => ({
    view: { x: 0, y: 0, zoom: 1 }, width: 16, height: 16, dpr: 1, panGesture: true,
    items: [{
      active: true, layer: 1, gutter: 0,
      tile: { key: 'page', serial: 1, gpuTile: tile.id, x: -200, y: -200, width: 500, height: 500, zoom: 1 },
    }],
  })
  return { ...f, frame }
}

test('native pan backing keeps a common ~113 px pan on the widest bounded margin', async () => {
  const f = panFixture()
  try {
    expect([NATIVE_PAN_BACKING_MARGIN_X, NATIVE_PAN_BACKING_MARGIN_Y]).toEqual([160, 48])
    expect(NATIVE_PAN_BACKING_MARGINS.every(([x, y]) => x % 8 === 0 && y % 8 === 0)).toBe(true)
    f.presenter.draw(f.frame())
    f.queue.completeThrough(f.queue.epoch)
    await flush()
    const report = f.reports.at(-1) as any
    expect(report.presented).toMatchObject({
      panBacking: true, view: { x: 160, y: 48, zoom: 1 }, width: 336, height: 112, dpr: 1,
    })
    const backing = report.presented
    expect(nativePanBackingCovers(backing, { x: -113, y: -38, zoom: 1 }, 16, 16, 1)).toBe(true)
    expect(nativePanBackingCovers(backing, { x: 113, y: 38, zoom: 1 }, 16, 16, 1)).toBe(true)
    expect(nativePanBackingCovers(backing, { x: -161, y: 0, zoom: 1 }, 16, 16, 1)).toBe(false)
    report.bitmap.close()
    f.presenter.acceptPresentation(report.presented.presentationToken)
  } finally { f.presenter.dispose() }
})

test('native pan backing negative control keeps an exact viewport frame', async () => {
  vi.stubEnv('VITE_DESIGN_NATIVE_PAN_BACKING', '0')
  const f = panFixture()
  try {
    f.presenter.draw(f.frame())
    f.queue.completeThrough(f.queue.epoch)
    await flush()
    const report = f.reports.at(-1) as any
    expect(report.presented).toMatchObject({ width: 16, height: 16 })
    expect(report.presented.panBacking).toBeUndefined()
    report.bitmap.close()
    f.presenter.acceptPresentation(report.presented.presentationToken)
  } finally { f.presenter.dispose() }
})

test.each([
  [undefined, 336, true],
  [1_280_000, 304, true],
  [1_230_000, 240, true],
  [1_040_000, 16, false],
] as const)('native pan backing falls back to smaller bounded margins under the display budget (%s)', async (budget, width, panBacking) => {
  const f = panFixture(budget)
  try {
    f.presenter.draw(f.frame())
    expect(f.presenter.payloadStats.allocationReservedBytes).toBe(0)
    expect(f.presenter.payloadStats.retiringBytes).toBe(0)
    f.queue.completeThrough(f.queue.epoch)
    await flush()
    const report = f.reports.at(-1) as any
    expect(report).toMatchObject({ coverageDeferred: 0, presented: { width, height: width === 16 ? 16 : 112 } })
    if (panBacking) expect(report.presented.panBacking).toBe(true)
    else expect(report.presented.panBacking).toBeUndefined()
    report.bitmap.close()
    f.presenter.acceptPresentation(report.presented.presentationToken)
  } finally { f.presenter.dispose() }
})

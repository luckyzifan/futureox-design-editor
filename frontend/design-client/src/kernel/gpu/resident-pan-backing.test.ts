import { afterEach, expect, test, vi } from 'vitest'
import * as builds from './program-builds'
import * as plan from './composite-draw-plan'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import { nativePanBackingCovers } from '../camera-reprojection'
import { NATIVE_PAN_BACKING_MARGINS, NATIVE_PAN_BACKING_MARGIN_X, NATIVE_PAN_BACKING_MARGIN_Y } from '../navigation-backing'
import { possiblePanCorners, type ResidentFrame } from './resident-presenter'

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

test('Windows pan rejects missing corners but leaves gaps and rounding to the exact proof', () => {
  const f = panFixture()
  try {
    const { view, items } = f.frame()
    const at = (x: number, y: number, zoom: number) => ({
      ...items[0]!, tile: { ...items[0]!.tile, x, y, width: 8, height: 8, zoom },
    })
    for (const dpr of [1, 1.25, 1.5, 2, 4]) {
      const end = 100 * dpr - 8
      const three = [at(0, 0, dpr), at(0, end, dpr), at(end, 0, dpr)]
      const last = at(end, end, dpr)
      const possible = (item: typeof last) => possiblePanCorners([...three, item], view, 100, 100, dpr)
      expect(possible(last)).toBe(true) // interior hole still requires physicalPixelCoverage
      expect(possible(at(end - dpr / 2, end, dpr))).toBe(true)
      expect(possible(at(end - dpr * 2, end, dpr))).toBe(false)
      expect(possible(at(end, end, dpr / 2))).toBe(false)
      expect(possible({ ...last, placement: { left: 0, top: 0, width: 100, height: 100 } })).toBe(false)
      expect(possible({ ...last, clip: { left: 0, top: 0, width: 100, height: 100 } })).toBe(false)
    }
  } finally { f.presenter.dispose() }
})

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

test.each([false, true])('Windows pan avoids planning five uncovered margins (%s)', async enabled => {
  const f = panFixture()
  const policy = vi.spyOn(builds, 'coldStartProgramsEnabled').mockReturnValue(enabled)
  const plans = vi.spyOn(plan, 'compositeDrawPlan')
  try {
    const frame = f.frame()
    // The native tile covers this viewport exactly, with no surplus pixels.
    frame.width = frame.height = 500
    frame.view = { x: 200, y: 200, zoom: 1 }
    f.presenter.draw(frame)
    expect(plans.mock.calls.filter(([, , width]) => width > 500)).toHaveLength(enabled ? 0 : NATIVE_PAN_BACKING_MARGINS.length)
    f.queue.completeThrough(f.queue.epoch)
    await flush()
    const report = f.reports.at(-1) as any
    expect(report.presented).toMatchObject({ width: 500, height: 500 })
    expect(report.presented.panBacking).toBeUndefined()
    report.bitmap.close()
    f.presenter.acceptPresentation(report.presented.presentationToken)
  } finally {
    plans.mockRestore()
    policy.mockRestore()
    f.presenter.dispose()
  }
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

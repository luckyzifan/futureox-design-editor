import { afterEach, expect, test, vi } from 'vitest'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import type { ResidentFrame } from './resident-presenter'
import type { ResidentAcknowledgement } from '../resident-presentation'
import { keepCompleteCameraBacking } from '../navigation-backing'

afterEach(() => { vi.unstubAllGlobals() })

const item = (id: number, zoom: number, width = 16, height = 16) => ({
  active: true, layer: 1, gutter: 0,
  tile: { key: `tile-${id}`, serial: id, gpuTile: id, x: 0, y: 0, width, height, zoom },
})
const frame = (
  items: ReturnType<typeof item>[],
  view: { x: number; y: number; zoom: number },
  dpr = 1,
  extra: Partial<ResidentFrame> = {},
): ResidentFrame => ({ view, width: 16, height: 16, dpr, items, ...extra })
const presented = (f: ReturnType<typeof descriptorPresenter>) =>
  (f.reports.at(-1) as { presented: ResidentAcknowledgement }).presented

test('native-density high-zoom tiles remain exact, including dpr-scaled density', () => {
  const f = descriptorPresenter(() => {})
  try {
    const view = { x: 0, y: 0, zoom: 7.31 }
    const tile = f.presenter.capture(16, 16)
    f.presenter.draw(frame([item(tile.id, view.zoom)], view))
    expect(f.reports.at(-1)).toMatchObject({ presented: { preview: false, zoomUnderlay: false, view } })
    expect((f.presenter as any).contentFrame()).toMatchObject({ preview: false })

    const retina = f.presenter.capture(32, 32)
    f.presenter.draw(frame([item(retina.id, view.zoom * 2, 32, 32)], view, 2))
    expect(f.reports.at(-1)).toMatchObject({ presented: { preview: false, view } })
    expect((f.presenter as any).contentFrame()).toMatchObject({ preview: false })
  } finally { f.presenter.dispose() }
})

test('a coarse old-fit tile covering the 731% viewport is classified as preview', () => {
  const f = descriptorPresenter(() => {})
  try {
    const tile = f.presenter.capture(16, 16)
    const fit = { x: 0, y: 0, zoom: 0.5 }
    f.presenter.draw(frame([item(tile.id, 0.5)], fit))
    expect(presented(f)).toMatchObject({ preview: false, view: fit })

    const high = { x: 0, y: 0, zoom: 7.31 }
    f.presenter.draw(frame([item(tile.id, 0.5)], high))
    expect(presented(f)).toMatchObject({ preview: true, zoomUnderlay: false, view: high })
    expect((f.presenter as any).contentFrame()).toMatchObject({ preview: true })
  } finally { f.presenter.dispose() }
})

test('a downsampled coverage preview below view.zoom*dpr is classified as preview', () => {
  const f = descriptorPresenter(() => {})
  try {
    const tile = f.presenter.capture(32, 32)
    const view = { x: 0, y: 0, zoom: 7.31 }
    // A 1x preview capture on a 2x display: geometrically complete, half native density.
    f.presenter.draw(frame([item(tile.id, view.zoom, 32, 32)], view, 2))
    expect(presented(f)).toMatchObject({ preview: true, view })
    expect((f.presenter as any).contentFrame()).toMatchObject({ preview: true })
  } finally { f.presenter.dispose() }
})

test('a coarse command-jump frame keeps the exact fit backing; a native cohort replaces it', () => {
  const f = descriptorPresenter(() => {})
  try {
    const tile = f.presenter.capture(16, 16)
    const fitView = { x: 0, y: 0, zoom: 0.5 }
    f.presenter.draw(frame([item(tile.id, 0.5)], fitView))
    const fit = presented(f)
    expect(fit.preview).toBe(false)

    const highView = { x: 0, y: 0, zoom: 7.31 }
    const live = { view: highView, width: 16, height: 16 }
    f.presenter.draw(frame([item(tile.id, 0.5)], highView))
    const coarse = presented(f)
    expect(coarse).toMatchObject({ preview: true, zoomUnderlay: false })
    expect(keepCompleteCameraBacking(fit, coarse, true, false, live)).toBe(true)
    // Negative control: treating the same pixels as exact would bypass the guard.
    expect(keepCompleteCameraBacking(fit, { ...coarse, preview: false }, true, false, live)).toBe(false)

    f.presenter.draw(frame([item(tile.id, highView.zoom)], highView))
    const exact = presented(f)
    expect(exact).toMatchObject({ preview: false, zoomUnderlay: false })
    expect(keepCompleteCameraBacking(fit, exact, true, false, live)).toBe(false)
  } finally { f.presenter.dispose() }
})

import { afterEach, expect, test, vi } from 'vitest'
import { dirtyPresentRegions, ordinaryZoom, type PresentFragment } from './dirty-tile-present'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import type { ResidentFrame } from './resident-presenter'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

function fragment(id: number, x: number): PresentFragment {
  return { id, blend: false, constant: false, x, y: 6, width: 20, height: 12, box: [x, 6, 20, 12], uv: [0, 0, 1, 1] }
}

test('only ordinary zoom uses the partial repaint', () => {
  expect([0.49, 0.5, 1, 4, 4.01].map(ordinaryZoom)).toEqual([false, true, true, true, false])
})

test('replaces only the changed texture when its position and sampling match', () => {
  const base = fragment(1, 4)
  const other = fragment(2, 14)
  expect(dirtyPresentRegions([base, other], [{ ...base, id: 7 }, other], 80, 40)).toEqual([{ x: 4, y: 6, w: 20, h: 12 }])
  expect(dirtyPresentRegions([base, other], [{ ...base, id: 7 }, { ...other, id: 8 }], 80, 40)).toEqual([{ x: 4, y: 6, w: 30, h: 12 }])
  expect(dirtyPresentRegions([base], [base], 80, 40)).toEqual([])
  expect(dirtyPresentRegions([base], [{ ...base, box: [4.25, 6, 20, 12] }], 80, 40)).toBeUndefined()
  expect(dirtyPresentRegions([base, other], [other, base], 80, 40)).toBeUndefined()
})

function splitFrame(ids: number[], x = 0, zoom = 1): ResidentFrame {
  return {
    view: { x, y: 0, zoom }, width: 16, height: 16, dpr: 1,
    items: [-8, 0, 8, 16].map((origin, index) => ({
      active: true, layer: 1, gutter: 0,
      tile: { key: `t${index}`, serial: index + 1, gpuTile: ids[index], x: origin, y: 0, width: 8, height: 16, zoom },
    })),
  }
}

test('updates the same camera with a changed tile, and repaints after a pan', () => {
  const f = descriptorPresenter(() => {})
  const ids = Array.from({ length: 5 }, () => f.presenter.capture(8, 16).id)
  f.presenter.draw(splitFrame(ids))
  const changed = [...ids.slice(0, 2), ids[4], ids[3]]
  f.presenter.draw(splitFrame(changed))
  expect(f.presenter.dirtyTilePresents).toBe(1)
  f.presenter.draw(splitFrame(changed, 4))
  expect(f.presenter.dirtyTilePresents).toBe(1)
  f.presenter.dispose()
})

test('a different page clear repaints even with identical resident fragments', () => {
  const f = descriptorPresenter(() => {})
  const frame = { view: { x: 0, y: 0, zoom: 1 }, width: 16, height: 16, dpr: 1, items: [], allowEmpty: true }
  f.presenter.draw({ ...frame, pageBackground: [1, 0, 0, 1] })
  f.presenter.draw({ ...frame, pageBackground: [0, 1, 0, 1] })
  expect(f.presenter.dirtyTilePresents).toBe(0)
  f.presenter.draw({ ...frame, pageBackground: [0, 1, 0, 1] })
  expect(f.presenter.dirtyTilePresents).toBe(1)
  f.presenter.dispose()
})

test('one fragment snapshot per exact frame is shared between reuse planning and lattice publication', () => {
  const f = descriptorPresenter(() => {})
  const ids = Array.from({ length: 5 }, () => f.presenter.capture(8, 16).id)
  const fragments = vi.spyOn(f.presenter as any, 'presentFragments')
  f.presenter.draw(splitFrame(ids))
  expect(fragments).toHaveBeenCalledTimes(1)
  f.presenter.draw(splitFrame(ids))
  expect(fragments).toHaveBeenCalledTimes(2)
  expect(f.presenter.dirtyTilePresents).toBe(1)
  f.presenter.dispose()
})

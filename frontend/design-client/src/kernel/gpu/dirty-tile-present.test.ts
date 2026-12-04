import { expect, test, vi } from 'vitest'
import { compositeDrawPlan, compositeRasterQuad } from './composite-draw-plan'
import { deviceShift, ordinaryZoom, planDirtyTilePresent, type PresentFragment } from './dirty-tile-present'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import type { ResidentFrame } from './resident-presenter'

const uv = (value: PresentFragment['uv']): PresentFragment['uv'] => [value[0], value[1], value[2], value[3]]

function tile(serial: number, x: number, y: number, zoom = 1, width = 514, height = 514) {
  return {
    active: true, layer: 1, gutter: 1,
    tile: { key: `t${serial}`, serial, bytes: new Uint8Array(), x, y, width, height, zoom },
  }
}

function fragments(viewX: number, viewY: number, dpr: number, zoom = 1, ids?: number[]): PresentFragment[] {
  const density = zoom * dpr
  const items = []
  for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) {
    const serial = row * 4 + col + 1
    items.push(tile(ids?.[serial - 1] ?? serial, col * 512, row * 512, density))
  }
  const view = { x: viewX, y: viewY, zoom }
  const width = 900
  const height = 700
  return compositeDrawPlan(items, view, width, height).flatMap(planned => {
    const raster = compositeRasterQuad(planned.placement, planned.clip, width, height, dpr)
    if (!raster) return []
    return [{
      id: planned.item.tile.serial, blend: false, constant: false,
      x: raster.x, y: raster.y, width: raster.width, height: raster.height, uv: uv(raster.uv),
    }]
  })
}

test('ordinary zoom is the 50% to 400% band', () => {
  expect(ordinaryZoom(0.49)).toBe(false)
  expect(ordinaryZoom(0.5)).toBe(true)
  expect(ordinaryZoom(1)).toBe(true)
  expect(ordinaryZoom(4)).toBe(true)
  expect(ordinaryZoom(4.01)).toBe(false)
  expect(ordinaryZoom(32)).toBe(false)
  expect(deviceShift(0, 0.5, 2)).toBe(1)
  expect(deviceShift(0, 0.3, 1)).toBeUndefined()
  expect(deviceShift(0, 10 + 1e-8, 1)).toBe(10)
  expect(deviceShift(0, 10.4, 1)).toBeUndefined()
})

test('an integer pan at 100% and 200% keeps interior tiles and redraws only the new edge', () => {
  for (const [dpr, css] of [[1, 40], [2, 15]] as const) {
    const width = Math.ceil(900 * dpr)
    const height = Math.ceil(700 * dpr)
    const before = fragments(0, 0, dpr)
    const after = fragments(css, 0, dpr)
    const plan = planDirtyTilePresent(before, after, css * dpr, 0, width, height)
    expect(plan, `dpr ${dpr}`).toMatchObject({ dx: css * dpr, dy: 0, destX: css * dpr, sourceX: 0 })
    const frame = width * height
    const exposed = plan!.exposed.reduce((sum, rect) => sum + rect.w * rect.h, 0)
    expect(exposed).toBeGreaterThan(0)
    expect(exposed).toBeLessThan(frame * 0.75)
    expect(plan!.exposed.some(rect => rect.x === 0 && rect.w >= css * dpr && rect.h === height)).toBe(true)
  }
})

test('a diagonal pan and a changed overlap texture do not pretend the old pixels still fit', () => {
  const before = fragments(10, 20, 1)
  const after = fragments(28, 4, 1)
  const plan = planDirtyTilePresent(before, after, 18, -16, 900, 700)
  expect(plan?.dx).toBe(18)
  expect(plan?.dy).toBe(-16)
  expect(plan!.exposed.length).toBeGreaterThan(0)
  expect(plan!.exposed.reduce((sum, rect) => sum + rect.w * rect.h, 0)).toBeLessThan(900 * 700 * 0.75)
  expect(planDirtyTilePresent(before, after, 800, 0, 900, 700)).toBeUndefined()
})

test('the same rectangles can replace one opaque texture and refuse a blended or moved one', () => {
  const base: PresentFragment = { id: 1, blend: false, constant: false, x: 4, y: 6, width: 20, height: 12, uv: [0, 0, 1, 1] }
  const other: PresentFragment = { id: 2, blend: false, constant: false, x: 40, y: 6, width: 10, height: 12, uv: [0, 0, 1, 1] }
  const replaced = planDirtyTilePresent([base, other], [{ ...base, id: 7 }, other], 0, 0, 80, 40)
  expect(replaced?.exposed).toEqual([{ x: 4, y: 6, w: 20, h: 12 }])
  expect(planDirtyTilePresent([base], [base], 0, 0, 80, 40)?.exposed).toEqual([])
  expect(planDirtyTilePresent([base], [{ ...base, blend: true, id: 7 }], 0, 0, 80, 40)).toBeUndefined()
  expect(planDirtyTilePresent([{ ...base, blend: true }], [{ ...base, blend: true, id: 7 }], 0, 0, 80, 40)).toBeUndefined()
  expect(planDirtyTilePresent([base], [{ ...base, x: 8 }], 0, 0, 80, 40)).toBeUndefined()
})

function panFrame(id: number, x: number, zoom: number): ResidentFrame {
  return {
    view: { x, y: 0, zoom }, width: 16, height: 16, dpr: 1,
    items: [{
      active: true, layer: 1, gutter: 0,
      tile: { key: 'wide', serial: 1, gpuTile: id, x: -8, y: 0, width: 32, height: 16, zoom },
    }],
  }
}

function splitFrame(ids: number[], x: number, zoom: number): ResidentFrame {
  return {
    view: { x, y: 0, zoom }, width: 16, height: 16, dpr: 1,
    items: [-8, 0, 8].map((origin, index) => ({
      active: true, layer: 1, gutter: 0,
      tile: { key: `t${index}`, serial: index + 1, gpuTile: ids[index], x: origin, y: 0, width: 8, height: 16, zoom },
    })),
  }
}

test('resident present at 100% scrolls the backbuffer and shades only the new strip', () => {
  const f = descriptorPresenter(() => {})
  const ids = [0, 1, 2].map(() => f.presenter.capture(8, 16).id)
  f.presenter.draw(splitFrame(ids, 0, 1))
  expect(f.presenter.dirtyTilePresents).toBe(0)
  const scissors: number[] = []
  const create = f.device.createCommandEncoder.bind(f.device)
  f.device.createCommandEncoder = () => {
    const encoder = create()
    const begin = encoder.beginRenderPass.bind(encoder)
    encoder.beginRenderPass = (descriptor: GPURenderPassDescriptor) => {
      const pass = begin(descriptor)
      let width = 0
      const clip = pass.setScissorRect.bind(pass)
      pass.setScissorRect = (x: number, y: number, w: number, h: number) => { width = w; clip(x, y, w, h) }
      const draw = pass.draw.bind(pass)
      pass.draw = (count: number) => { scissors.push(width); draw(count) }
      return pass
    }
    return encoder
  }
  f.presenter.draw(splitFrame(ids, 4, 1))
  expect(f.reports.at(-1)?.coverageDeferred).toBeFalsy()
  expect(f.presenter.dirtyTilePresents).toBe(1)
  expect(scissors.length).toBeGreaterThan(0)
  expect(Math.max(...scissors)).toBeLessThan(16)
  f.presenter.dispose()
})

test('3200% pan and the kill switch keep a full-viewport shade', () => {
  for (const zoom of [32, 1]) {
    vi.stubEnv('VITE_DESIGN_DIRTY_TILE_PRESENT', zoom === 1 ? '0' : '')
    const f = descriptorPresenter(() => {})
    const id = f.presenter.capture(32, 16).id
    f.presenter.draw(panFrame(id, 0, zoom))
    const scissors: number[] = []
    const create = f.device.createCommandEncoder.bind(f.device)
    f.device.createCommandEncoder = () => {
      const encoder = create()
      const begin = encoder.beginRenderPass.bind(encoder)
      encoder.beginRenderPass = (descriptor: GPURenderPassDescriptor) => {
        const pass = begin(descriptor)
        let width = 0
        const clip = pass.setScissorRect.bind(pass)
        pass.setScissorRect = (x: number, y: number, w: number, h: number) => { width = w; clip(x, y, w, h) }
        const draw = pass.draw.bind(pass)
        pass.draw = (count: number) => { scissors.push(width); draw(count) }
        return pass
      }
      return encoder
    }
    f.presenter.draw(panFrame(id, 4, zoom))
    expect(f.presenter.dirtyTilePresents).toBe(0)
    expect(Math.max(...scissors)).toBe(16)
    f.presenter.dispose()
    vi.unstubAllEnvs()
  }
})

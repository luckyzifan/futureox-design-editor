import { expect, test, vi } from 'vitest'
import type { GpuScene, PathMesh, Texture } from './types'
import { checkRectangleMasks, drawWindowsRectangleMask, windowsRectangleMasks, windowsRectangleModes } from './windows-rectangle-masks'
import { WINDOWS_SOLID } from './windows-paint'

function fixture() {
  const curves = new Float32Array(32)
  curves.set([1, 0, 14, 18, 1, 13, 0, 0, 1, 17], 4)
  const rect = { x: -30, y: 15, w: 14, h: 18 }
  const path: PathMesh = { first: 0, count: 3, rect, rule: 'nonzero', area: { first: 1, count: 7 } }
  const scene = { curves, nodes: { n: { fills: [{ kind: 'solid' }], strokes: [], children: [] } } } as unknown as GpuScene
  return { scene, curves, path, rect }
}

test('proof fails closed on off-grid endpoints, sample programs or changed uploads', () => {
  const { scene, path, curves } = fixture()
  const masks = windowsRectangleMasks(scene, [path])!
  expect(masks.get(1)).toEqual({ x: 1, y: 1, w: 12, h: 16 })
  checkRectangleMasks(masks, curves.slice())
  for (const slot of [0, 6, 7, 10, 11, 12, 15, 16, 20, 27]) {
    const altered = curves.slice()
    altered[slot + 4] = slot === 0 ? 4 : 1
    expect(windowsRectangleMasks({ ...scene, curves: altered }, [path])).toBeUndefined()
    expect(() => checkRectangleMasks(masks, altered)).toThrow()
  }
  expect(windowsRectangleMasks(scene, [path, { ...path, area: undefined }])).toBeUndefined()
  expect(windowsRectangleMasks(scene, [{ ...path, sampleCount: 4 }])).toBeUndefined()
  curves[8]++
  expect(() => checkRectangleMasks(masks, curves)).toThrow()
})

test('scissored white clears pooled margins and respects the requested local region', () => {
  const { scene, path, rect } = fixture()
  const mask = windowsRectangleMasks(scene, [path])!.get(1)
  const driver = { pass: vi.fn(), clear: vi.fn() }
  const scalar = { width: 6, height: 6, scalarCoverage: true } as Texture
  drawWindowsRectangleMask(driver, mask, path, scalar, { ...rect, x: -22, w: 6, h: 6 })
  expect(driver.pass).toHaveBeenCalledWith(scalar, expect.any(Float32Array), [],
    { x: 0, y: 1, w: 5, h: 5 }, 15, undefined, true)
  const u = driver.pass.mock.calls[0]![1]
  expect(u[16]).toBe(12)
  expect([...u.slice(48, 52)]).toEqual([1, 1, 1, 1])
  const outside = { width: 1, height: 1 } as Texture
  drawWindowsRectangleMask(driver, mask, path, outside, { ...rect, h: 1, w: 1 })
  expect(driver.clear).toHaveBeenCalledWith(outside)
  expect(() => drawWindowsRectangleMask(driver, undefined, path, scalar, rect)).toThrow()
})

test('only plain solid fills qualify and the scene mode set stays unchanged', () => {
  const { scene } = fixture()
  const modes = new Set([1, 2, 12])
  expect(windowsRectangleModes(scene, modes)).toEqual(new Set([1, 12, WINDOWS_SOLID]))
  expect(modes).toEqual(new Set([1, 2, 12]))
  const n = scene.nodes.n!
  for (const kind of ['image', 'linear'] as const) {
    n.fills[0]!.kind = kind
    expect(windowsRectangleModes(scene, modes)).toBe(modes)
  }
})

test('fractional edge products, narrow strips and precision limits', () => {
  const { scene, path, curves, rect } = fixture()
  const bits = new DataView(new ArrayBuffer(8))
  function setEdge(k: number, value: number) {
    const cell = Math.floor(value), up = Number(value - cell >= 0.5)
    const p = 8 + 4 * (k >> 1) + (k & 1)
    curves[p] = cell
    curves[p + 2] = up
    bits.setFloat64(0, value - (cell + up), true)
    for (let i = 0; i < 4; i++) curves[16 + 4 * k + i] = bits.getUint16(i * 2, true)
  }
  const target = { width: rect.w, height: rect.h } as Texture
  for (const [x0, x1, y0, y1] of [[1.25, 12.875, 1.5, 16.5], [2.5, 2.75, 3.25, 3.75],
    [1 / 4096, 3 + 1 / 4096, 0.5, 0.5 + 1 / 4096], [1.5, 2.25, 0, 18]]) {
    ;[x0, x1, y0, y1].forEach((v, k) => setEdge(k, v))
    const masks = windowsRectangleMasks(scene, [path])!
    const driver = { pass: vi.fn(), clear: vi.fn() }
    const count = drawWindowsRectangleMask(driver, masks.get(1), path, target, rect)
    expect(count).toBeLessThanOrEqual(9)
    const pixels = new Float32Array(rect.w * rect.h)
    driver.pass.mock.calls.forEach(([, u, , box, , , clear], n) => {
      expect(clear).toBe(n === 0)
      for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++)
        pixels[y * rect.w + x] += u[51]
    })
    const axis = (x: number, a: number, b: number) => Math.max(0, Math.min(x + 1, b) - Math.max(x, a))
    expect(pixels).toEqual(Float32Array.from(pixels, (_, i) =>
      axis(i % rect.w, x0, x1) * axis(Math.floor(i / rect.w), y0, y1)))
    expect(windowsRectangleMasks(scene, Array(17).fill(path))).toBeUndefined()
  }
  setEdge(0, 1 / 8192)
  expect(windowsRectangleMasks(scene, [path])).toBeUndefined()
})

/// <reference types="node" />
import { beforeAll, test, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { initializePicking, kernelBounds, kernelTranscodeExportPngFull, kernelTranscodeExportPngWithOptions } from './kernel/picking'
import {
  createBox,
  pixelSnapStep,
  snapMove,
  zoomAt,
  resizeInBasis,
  resizeSnapEnd,
  rotateNode,
  rotateNodeAroundWorld,
  parentBounds,
  rotationDegrees,
  vectorPointSnaps,
} from './canvas-view'
import { createSmartGuidesIndex } from './canvas-smart-guides'
import { figmaFixture } from './figma-fixtures'
import { scene, apply, boxPoints, bounds, multiply, rotate } from './geometry'
import { Editor } from './engine'
import { blank, node } from './model'
import { localBounds } from './canvas-view'
beforeAll(async () =>
  initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  }),
)
function curve() {
  return Object.values(figmaFixture('curve').nodes).find((n) => n.kind === 'vector')!
}
test('curve selection follows true extrema, not its two 100px control handles', () => {
  const n = curve()
  expect(kernelBounds(n)).toEqual({ x: 8, y: 8, width: 100, height: 75 })
  const d = figmaFixture('curve'),
    entry = scene(d, d.pages[0].id).find((e) => d.nodes[e.id].kind === 'vector')!
  expect(entry.bounds.height).toBe(75)
})
test('pixel drag matches the measured Figma x/y result while disabled snapping preserves decimals', () => {
  const box = { x: 8.125, y: 8.125, width: 20.4, height: 12.6 }
  expect(snapMove(box, { x: 5, y: 0 }, true)).toEqual({ x: 4.875, y: -0.125 })
  expect(snapMove(box, { x: 5, y: 0 }, false)).toEqual({ x: 5, y: 0 })
  const created = createBox({ x: 8.125, y: 8.125 }, { x: 30.4, y: 26.6 }, true)
  expect(created).toEqual({ x: 8, y: 8, width: 22, height: 19 })
})
test('rotation direction and centre match Figma 17-degree property measurements', () => {
  const n = curve()
  rotateNode(n, 17)
  const b = parentBounds(n)
  expect(b.x).toBeCloseTo(-0.7791767, 4)
  expect(b.y).toBeCloseTo(-4.980013, 4)
  expect(rotationDegrees(n)).toBeCloseTo(17, 10)
  // +17° is clockwise on the Y-down canvas: a point to the right of center moves down.
  expect(apply(n.transform, { x: 68, y: 45.5 }).y).toBeGreaterThan(45.5)
  expect(apply(n.transform, { x: 58, y: 45.5 })).toEqual(
    expect.objectContaining({ x: expect.closeTo(58, 10), y: expect.closeTo(45.5, 10) }),
  )
})
test('rotated resize preserves its local axes and opposite corner, with whole-pixel dimensions', () => {
  const r = rotate(-17),
    basis = [r[0], r[1], r[2], r[3], 100, 200] as [number, number, number, number, number, number]
  const box = { x: 0, y: 0, width: 20, height: 10 },
    start = apply(basis, { x: 20, y: 10 }),
    end = apply(basis, { x: 31.7, y: 16.2 })
  const delta = resizeInBasis(basis, box, start, end, 2, false, false, true),
    next = multiply(delta, basis)
  expect(apply(next, { x: 0, y: 0 }).x).toBeCloseTo(100, 10)
  expect(apply(next, { x: 0, y: 0 }).y).toBeCloseTo(200, 10)
  expect(Math.hypot(next[0], next[1]) * 20).toBeCloseTo(32, 9)
  expect(Math.hypot(next[2], next[3]) * 10).toBeCloseTo(16, 9)
  expect(Math.atan2(next[1], next[0])).toBeCloseTo((-17 * Math.PI) / 180, 10)
})
test('a world rotation pivot is converted into the nested layer parent space', () => {
  const doc = blank(), frame = node('frame', 400, 300, 300, 200), child = node('rectangle', 50, 50, 80, 60)
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  rotateNodeAroundWorld(doc, child, 90, { x: 490, y: 380 })
  const center = apply(frame.transform, apply(child.transform, { x: child.width / 2, y: child.height / 2 }))
  expect(center.x).toBeCloseTo(490, 10)
  expect(center.y).toBeCloseTo(380, 10)
  expect(rotationDegrees(child)).toBeCloseTo(90, 10)
  // The old raw-world pivot produced a translation near [830, -50].
  expect(Math.abs(child.transform[4])).toBeLessThan(200)
  expect(Math.abs(child.transform[5])).toBeLessThan(200)
})

test('pixel snap keeps a crossed edge mirrored and at least one pixel', () => {
  const basis = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]
  const box = { x: 0, y: 0, width: 100, height: 50 }
  const snapped = resizeInBasis(basis, box, { x: 100, y: 25 }, { x: -20.6, y: 25 }, 5, false, false, true)
  expect(apply(snapped, { x: 0, y: 25 }).x).toBeCloseTo(0, 8)
  expect(apply(snapped, { x: 100, y: 25 }).x).toBeCloseTo(-21, 8)
  const held = resizeInBasis(basis, box, { x: 100, y: 25 }, { x: -0.2, y: 25 }, 5, false, false, true)
  expect(apply(held, { x: 100, y: 25 }).x).toBeCloseTo(-1, 8)
})

test('resize snap moves the free edge, center, and anchored-center edge onto another object', () => {
  const basis = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const query = (siblings: { x: number; y: number; width: number; height: number }[]) => {
    const index = createSmartGuidesIndex(undefined, siblings)
    expect(index).toBeDefined()
    return {
      index: index!,
      ask: (end: { x: number; y: number }, corner = 5, aspect = false, center = false, start = { x: 50, y: 20 }) =>
        resizeSnapEnd(basis, box, start, end, corner, aspect, center, 6, (moving, threshold) => index!.snap(moving, threshold)),
    }
  }
  const edge = query([{ x: 100, y: 0, width: 40, height: 40 }])
  const hit = edge.ask({ x: 96, y: 28 })
  expect(hit.end.x).toBeCloseTo(100, 6)
  expect(hit.end.y).toBeCloseTo(28, 6)
  expect(hit.guides[0]?.position).toBe(100)
  expect(hit.snapped).toEqual({ x: true, y: false })
  const missed = edge.ask({ x: 90, y: 20 })
  expect(missed.end).toEqual({ x: 90, y: 20 })
  expect(missed.snapped).toEqual({ x: false, y: false })
  const boundary = edge.ask({ x: 94, y: 20 })
  expect(boundary.end.x).toBeCloseTo(94, 6)
  expect(boundary.guides[0]).toBeNull()
  edge.index.free()

  // Edge resize snaps only the dragged edge, never the moving box midpoint (#2790).
  const centered = query([{ x: 40, y: -100, width: 200, height: 20 }])
  const centerHit = centered.ask({ x: 70, y: 20 })
  expect(centerHit.end.x).toBeCloseTo(70, 6)
  expect(centerHit.guides[0]).toBeNull()
  centered.index.free()

  const alt = query([{ x: 100, y: 0, width: 40, height: 40 }])
  const altHit = alt.ask({ x: 96, y: 20 }, 5, false, true)
  expect(altHit.end.x).toBeCloseTo(100, 6)
  const altMatrix = resizeInBasis(basis, box, { x: 50, y: 20 }, altHit.end, 5, false, true, false)
  expect(apply(altMatrix, { x: 25, y: 20 }).x).toBeCloseTo(25, 6)
  expect(apply(altMatrix, { x: 50, y: 20 }).x).toBeCloseTo(100, 6)
  alt.index.free()

  const offset = query([{ x: 100, y: 0, width: 10, height: 40 }])
  const offsetHit = offset.ask({ x: 103.68, y: 20 }, 5, false, false, { x: 54, y: 20 })
  expect(offsetHit.end.x).toBeCloseTo(108, 5)
  const offsetMatrix = resizeInBasis(basis, box, { x: 54, y: 20 }, offsetHit.end, 5, false, false, false)
  expect(apply(offsetMatrix, { x: 50, y: 20 }).x).toBeCloseTo(100, 5)
  offset.index.free()
})

test('a rotated corner meets two world guides without moving its anchor', () => {
  const basis = rotate(30)
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const start = apply(basis, { x: 50, y: 40 })
  const end = apply(basis, { x: 82, y: 62 })
  const raw = bounds(boxPoints({ ...box, width: 82, height: 62 }).map(point => apply(basis, point)))
  const target = { x: raw.x + raw.width + 2, y: raw.y + raw.height + 3, width: 20, height: 25 }
  const index = createSmartGuidesIndex(undefined, [target])!
  try {
    const hit = resizeSnapEnd(basis, box, start, end, 2, false, false, 6, (moving, threshold) => index.snap(moving, threshold))
    const matrix = resizeInBasis(basis, box, start, hit.end, 2, false, false, false)
    const placed = bounds(boxPoints(box).map(point => apply(matrix, apply(basis, point))))
    expect(hit.snapped).toEqual({ x: true, y: true })
    expect(placed.x + placed.width).toBeCloseTo(target.x, 6)
    expect(placed.y + placed.height).toBeCloseTo(target.y, 6)
    const anchor = apply(matrix, { x: 0, y: 0 })
    expect(anchor.x).toBeCloseTo(0, 6)
    expect(anchor.y).toBeCloseTo(0, 6)
  } finally { index.free() }
})

test('a rotated centered corner keeps its center and proportion while snapping', () => {
  const basis = rotate(30)
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const center = apply(basis, { x: 25, y: 20 })
  const start = apply(basis, { x: 50, y: 40 })
  const end = apply(basis, { x: 70, y: 56 })
  const raw = resizeInBasis(basis, box, start, end, 2, true, true, false)
  const extent = bounds(boxPoints(box).map(point => apply(raw, apply(basis, point))))
  const target = { x: extent.x + extent.width + 2, y: 200, width: 20, height: 25 }
  const index = createSmartGuidesIndex(undefined, [target])!
  try {
    const hit = resizeSnapEnd(basis, box, start, end, 2, true, true, 6, (moving, threshold) => index.snap(moving, threshold))
    const matrix = resizeInBasis(basis, box, start, hit.end, 2, true, true, false)
    const corners = boxPoints(box).map(point => apply(matrix, apply(basis, point)))
    const placed = bounds(corners)
    const currentCenter = apply(matrix, center)
    expect(hit.snapped).toEqual({ x: true, y: false })
    expect(placed.x + placed.width).toBeCloseTo(target.x, 6)
    expect(currentCenter.x).toBeCloseTo(center.x, 6)
    expect(currentCenter.y).toBeCloseTo(center.y, 6)
    const width = Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y)
    const height = Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y)
    expect(width / height).toBeCloseTo(50 / 40, 6)
  } finally { index.free() }
})

test('a nearly perpendicular guide does not pull a rotated handle beyond its snap distance', () => {
  const basis = rotate(89)
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const start = apply(basis, { x: 50, y: 20 })
  const end = apply(basis, { x: 82, y: 20 })
  const target = { x: apply(basis, { x: 82, y: 0 }).x + 2, y: 200, width: 20, height: 25 }
  const index = createSmartGuidesIndex(undefined, [target])!
  try {
    const hit = resizeSnapEnd(basis, box, start, end, 5, false, false, 6, (moving, threshold) => index.snap(moving, threshold))
    expect(hit.end).toEqual(end)
    expect(hit.snapped).toEqual({ x: false, y: false })
  } finally { index.free() }
})

test('aspect-locked edge resize snaps the edges that scale moves', () => {
  const basis = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const start = { x: 50, y: 20 }
  const end = { x: 145, y: 20 }
  const ask = (siblings: { x: number; y: number; width: number; height: number }[], aspect: boolean, center = false) => {
    const index = createSmartGuidesIndex(undefined, siblings)!
    try {
      return resizeSnapEnd(basis, box, start, end, 5, aspect, center, 6, (moving, threshold) => index.snap(moving, threshold))
    } finally { index.free() }
  }
  const hit = ask([{ x: -20, y: 80, width: 300, height: 20 }], true)
  expect(hit.snapped).toEqual({ x: false, y: true })
  expect(hit.end.x).toBeCloseTo(150, 6)
  expect(hit.end.y).toBeCloseTo(20, 6)
  expect(hit.guides[1]?.position).toBe(80)
  const matrix = resizeInBasis(basis, box, start, hit.end, 5, true, false, false)
  const placed = bounds(boxPoints(box).map(point => apply(matrix, point)))
  expect(placed.x).toBeCloseTo(0, 6)
  expect(placed.y).toBeCloseTo(-40, 6)
  expect(placed.width).toBeCloseTo(150, 6)
  expect(placed.height).toBeCloseTo(120, 6)
  expect(placed.width / placed.height).toBeCloseTo(50 / 40, 6)
  const open = ask([{ x: -20, y: 86, width: 300, height: 20 }], true)
  expect(open.end).toEqual(end)
  expect(open.snapped).toEqual({ x: false, y: false })
  const plain = ask([{ x: -20, y: 80, width: 300, height: 20 }], false)
  expect(plain.end).toEqual(end)
  expect(plain.snapped).toEqual({ x: false, y: false })
  const centerTarget = ask([{ x: -20, y: 60, width: 300, height: 40 }], true)
  expect(centerTarget.guides[1]?.position).toBe(80)
  expect(centerTarget.end.x).toBeCloseTo(150, 6)
})

test('aspect-locked top edge snaps the side edges that scale moves', () => {
  const basis = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const index = createSmartGuidesIndex(undefined, [{ x: 70, y: -80, width: 20, height: 200 }])!
  try {
    const hit = resizeSnapEnd(basis, box, { x: 25, y: 0 }, { x: 25, y: -30 }, 4, true, false, 6,
      (moving, threshold) => index.snap(moving, threshold))
    expect(hit.snapped).toEqual({ x: true, y: false })
    expect(hit.end.y).toBeCloseTo(-32, 6)
    expect(hit.guides[0]?.position).toBe(70)
    const matrix = resizeInBasis(basis, box, { x: 25, y: 0 }, hit.end, 4, true, false, false)
    const placed = bounds(boxPoints(box).map(point => apply(matrix, point)))
    expect(placed.x + placed.width).toBeCloseTo(70, 6)
    expect(placed.y + placed.height).toBeCloseTo(40, 6)
    expect(placed.width / placed.height).toBeCloseTo(50 / 40, 6)
  } finally { index.free() }
})

test('aspect-locked edge resize prefers the smaller pointer correction', () => {
  const basis = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const index = createSmartGuidesIndex(undefined, [
    { x: 150, y: 0, width: 20, height: 20 },
    { x: -20, y: 79, width: 300, height: 10 },
  ])!
  try {
    const hit = resizeSnapEnd(basis, box, { x: 50, y: 20 }, { x: 145, y: 20 }, 5, true, false, 6,
      (moving, threshold) => index.snap(moving, threshold))
    expect(hit.snapped).toEqual({ x: false, y: true })
    expect(hit.end.x).toBeCloseTo(147.5, 5)
    expect(hit.guides[1]?.position).toBe(79)
    const matrix = resizeInBasis(basis, box, { x: 50, y: 20 }, hit.end, 5, true, false, false)
    const placed = bounds(boxPoints(box).map(point => apply(matrix, point)))
    expect(placed.y + placed.height).toBeCloseTo(79, 6)
    expect(placed.width / placed.height).toBeCloseTo(50 / 40, 6)
  } finally { index.free() }
})

test('an ordinary edge resize does not query stationary edges', () => {
  const index = createSmartGuidesIndex(undefined, [{ x: 100, y: 0, width: 40, height: 40 }])!
  let calls = 0
  try {
    const hit = resizeSnapEnd([1, 0, 0, 1, 0, 0], { x: 0, y: 0, width: 50, height: 40 },
      { x: 50, y: 20 }, { x: 96, y: 20 }, 5, false, false, 6,
      (moving, threshold) => { calls += 1; return index.snap(moving, threshold) })
    expect(hit.end.x).toBeCloseTo(100, 6)
    expect(calls).toBe(1)
  } finally { index.free() }
})

test('aspect-locked edge resize keeps the nearer dragged-edge snap', () => {
  const basis = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const index = createSmartGuidesIndex(undefined, [
    { x: 148, y: 0, width: 20, height: 40 },
    { x: -20, y: 80, width: 300, height: 20 },
  ])!
  try {
    const hit = resizeSnapEnd(basis, box, { x: 50, y: 20 }, { x: 145, y: 20 }, 5, true, false, 6,
      (moving, threshold) => index.snap(moving, threshold))
    expect(hit.snapped).toEqual({ x: true, y: false })
    expect(hit.end.x).toBeCloseTo(148, 6)
    expect(hit.guides[0]?.position).toBe(148)
    const matrix = resizeInBasis(basis, box, { x: 50, y: 20 }, hit.end, 5, true, false, false)
    const placed = bounds(boxPoints(box).map(point => apply(matrix, point)))
    expect(placed.width).toBeCloseTo(148, 6)
    expect(placed.y + placed.height).not.toBeCloseTo(80, 4)
  } finally { index.free() }
})

test('center aspect resize snaps a perpendicular edge and keeps the center', () => {
  const basis = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]
  const box = { x: 0, y: 0, width: 50, height: 40 }
  const index = createSmartGuidesIndex(undefined, [{ x: -40, y: 60, width: 200, height: 20 }])!
  try {
    const hit = resizeSnapEnd(basis, box, { x: 50, y: 20 }, { x: 70, y: 20 }, 5, true, true, 6,
      (moving, threshold) => index.snap(moving, threshold))
    expect(hit.snapped).toEqual({ x: false, y: true })
    expect(hit.end.x).toBeCloseTo(75, 6)
    expect(hit.guides[1]?.position).toBe(60)
    const matrix = resizeInBasis(basis, box, { x: 50, y: 20 }, hit.end, 5, true, true, false)
    const placed = bounds(boxPoints(box).map(point => apply(matrix, point)))
    expect(placed.x + placed.width / 2).toBeCloseTo(25, 6)
    expect(placed.y + placed.height / 2).toBeCloseTo(20, 6)
    expect(placed.y + placed.height).toBeCloseTo(60, 6)
    expect(placed.width / placed.height).toBeCloseTo(50 / 40, 6)
  } finally { index.free() }
})

test('zoom changes preserve the document point under the chosen anchor', () => {
  const v = { x: 30, y: 35, zoom: 0.75 },
    a = { x: 390, y: 310 },
    next = zoomAt(v, 4, a)
  expect((a.x - v.x) / v.zoom).toBeCloseTo((a.x - next.x) / next.zoom, 10)
  expect((a.y - v.y) / v.zoom).toBeCloseTo((a.y - next.y) / next.zoom, 10)
})
test('measuring a mutable draft does not retain stale bounds after resize or undo', () => {
  const editor = new Editor(figmaFixture('curve')),
    id = Object.values(editor.snapshot().doc.nodes).find((n) => n.network)!.id
  editor.update([id], (n) => rotateNode(n, 17))
  editor.update([id], (n) => {
    const b = localBounds(n),
      ratio = 120 / b.width
    for (const p of n.network!.vertices) p.x = b.x + (p.x - b.x) * ratio
    for (const e of n.network!.edges) {
      if (e.c1) e.c1.x = b.x + (e.c1.x - b.x) * ratio
      if (e.c2) e.c2.x = b.x + (e.c2.x - b.x) * ratio
    }
    n.width *= ratio
  })
  const resized = editor.snapshot().doc.nodes[id]
  const resizedBox = parentBounds(resized)
  expect(localBounds(resized).width).toBeCloseTo(120, 10)
  // Clockwise +17° then a wider curve. The AABB is recomputed; it is not the
  // pre-resize rotated box and not a stale unrotated measurement.
  expect(resizedBox.width).toBeGreaterThan(110)
  editor.undo()
  expect(localBounds(editor.snapshot().doc.nodes[id]).width).toBeCloseTo(100, 10)
  expect(parentBounds(editor.snapshot().doc.nodes[id]).y).toBeCloseTo(-4.980013, 4)
  expect(parentBounds(editor.snapshot().doc.nodes[id]).width).not.toBeCloseTo(resizedBox.width, 1)
})

test('Control suspends vector point snapping only once the pixel grid is drawn', () => {
  // The preference off never snaps, with or without Control.
  for (const zoom of [1, 4, 8]) for (const ctrlKey of [false, true]) expect(vectorPointSnaps(false, ctrlKey, zoom)).toBe(false)
  // Below the grid's zoom, Control keeps the point on the pixel grid.
  for (const zoom of [0.5, 1, 3.99]) for (const ctrlKey of [false, true]) expect(vectorPointSnaps(true, ctrlKey, zoom)).toBe(true)
  // At and above the grid's zoom, Control is the temporary exception.
  expect(vectorPointSnaps(true, false, 4)).toBe(true)
  for (const zoom of [4, 8, 32]) expect(vectorPointSnaps(true, true, zoom)).toBe(false)
  // An unknown zoom is not a drawn grid.
  expect(vectorPointSnaps(true, true, Number.NaN)).toBe(true)
})

test('extreme-zoom snapMove and resizeInBasis eliminate the CSS deadzone while keeping normal zoom intact', () => {
  for (const zoom of [undefined, 0.5, 1, 8, 15.99]) expect(pixelSnapStep(zoom)).toBe(1)
  expect(pixelSnapStep(16)).toBe(1 / 16)
  expect(pixelSnapStep(24)).toBe(1 / 32)
  expect(pixelSnapStep(256)).toBe(1 / 256)

  // Normal zoom (zoom < 16) stays 100% identical to integer world-pixel snapping.
  const box = { x: 8.125, y: 8.125, width: 20.4, height: 12.6 }
  expect(snapMove(box, { x: 5, y: 0 }, true, undefined, 8)).toEqual({ x: 4.875, y: -0.125 })

  // At 25600% zoom, a 1 CSS px (1/256 world px) drag moves smoothly instead of stalling in a 128 CSS px deadzone.
  const exact = { x: 10, y: 20, width: 4, height: 4 }
  const oneScreenPx = 1 / 256
  expect(snapMove(exact, { x: oneScreenPx, y: -3 * oneScreenPx }, true, undefined, 256)).toEqual({ x: oneScreenPx, y: -3 * oneScreenPx })
  // Far-world coordinates stay finite and exact without hitting Rust snap_pixel's 1e7 limit.
  const far = { x: 1_000_000, y: -500_000, width: 10, height: 10 }
  expect(snapMove(far, { x: 5 / 256, y: 0 }, true, undefined, 256).x).toBeCloseTo(5 / 256, 12)

  // At 25600% zoom, edge resize responds to single CSS px deltas and allows sub-pixel widths down to 1/256.
  const basis = [1, 0, 0, 1, 0, 0] as [number, number, number, number, number, number]
  const smallBox = { x: 0, y: 0, width: 2, height: 2 }
  const grown = resizeInBasis(basis, smallBox, { x: 2, y: 1 }, { x: 2 + 3 / 256, y: 1 }, 5, false, false, true, undefined, 256)
  expect(apply(grown, { x: 2, y: 1 }).x).toBeCloseTo(2 + 3 / 256, 10)
  const microBox = { x: 0, y: 0, width: 0.25, height: 0.25 }
  const tiny = resizeInBasis(basis, microBox, { x: 0.25, y: 0.125 }, { x: 0.0001, y: 0.125 }, 5, false, false, true, undefined, 256)
  expect(apply(tiny, { x: 0.25, y: 0.125 }).x).toBeCloseTo(1 / 256, 10)
})

test('#7729 mutable nodes never reuse stale geometry bytes or cached bounds', () => {
  const rect = node('rectangle', 0, 0, 50, 50)
  expect(kernelBounds(rect)).toMatchObject({width:50,height:50})
  rect.width = 200
  rect.height = 120
  expect(kernelBounds(rect)).toMatchObject({width:200,height:120})
  rect.width = 80
  expect(kernelBounds(rect,[1,0,0,1,20,30])).toMatchObject({x:20,y:30,width:80,height:120})
})

test.each([NaN,Infinity,-Infinity])('#7729 both export paths reject non-finite matte %s before encoding', value => {
  const matte = [value,255,255] as const
  const png = new Uint8Array()
  for(const encode of [
    () => kernelTranscodeExportPngWithOptions(png,'jpeg',1,90,matte),
    () => kernelTranscodeExportPngFull(png,'jpeg',1,{quality:90,matte}),
  ]) expect(encode).toThrow(expect.objectContaining({code:'INVALID_EXPORT_MATTE'}))
})

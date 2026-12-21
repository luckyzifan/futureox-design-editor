import { expect, test } from 'vitest'
import { layoutHandles, type LayoutHandle } from './canvas-layout-handles'
import { apply, bounds, boxPoints } from './geometry'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument, type DesignNode } from './model'

/** Original allocation-heavy bounds and quadratic slice/find neighbour scan. */
function legacyLayoutHandles(doc: DesignDocument, id: string): LayoutHandle[] {
  const n = doc.nodes[id], l = n?.layout
  if (!n || !l || l.mode === 'none') return []
  const [t, r, b, left] = l.padding
  const handles: LayoutHandle[] = [
    { key: 'top', point: { x: n.width / 2, y: t }, axis: 'y', padding: 0, sign: 1, value: t, band: { x: 0, y: 0, width: n.width, height: Math.max(0, t) } },
    { key: 'right', point: { x: n.width - r, y: n.height / 2 }, axis: 'x', padding: 1, sign: -1, value: r, band: { x: n.width - Math.max(0, r), y: 0, width: Math.max(0, r), height: n.height } },
    { key: 'bottom', point: { x: n.width / 2, y: n.height - b }, axis: 'y', padding: 2, sign: -1, value: b, band: { x: 0, y: n.height - Math.max(0, b), width: n.width, height: Math.max(0, b) } },
    { key: 'left', point: { x: left, y: n.height / 2 }, axis: 'x', padding: 3, sign: 1, value: left, band: { x: 0, y: 0, width: Math.max(0, left), height: n.height } },
  ]
  const children = n.children.map(childId => doc.nodes[childId]).filter(c => c.visible && !c.sizing?.absolute).map(c => ({
    id: c.id,
    bounds: bounds(boxPoints({ x: 0, y: 0, width: c.width, height: c.height }).map(p => apply(c.transform, p))),
  }))
  for (const axis of ['x', 'y'] as const) {
    const length = axis === 'x' ? 'width' : 'height', cross = axis === 'x' ? 'y' : 'x',
      crossLength = axis === 'x' ? 'height' : 'width',
      sorted = [...children].sort((a, b) => a.bounds[axis] - b.bounds[axis])
    for (let i = 0; i < sorted.length; i++) {
      const a = sorted[i].bounds
      const b = sorted.slice(i + 1).find(c =>
        c.bounds[axis] >= a[axis] + .01 &&
        Math.min(a[cross] + a[crossLength], c.bounds[cross] + c.bounds[crossLength]) > Math.max(a[cross], c.bounds[cross]) + .01,
      )?.bounds
      if (!b) continue
      const main = l.mode === 'grid' ? axis === 'x' : axis === (l.mode === 'horizontal' ? 'x' : 'y')
      if (!main && !l.wrap && l.mode !== 'grid') continue
      if (main && ['space-between', 'space-around', 'space-evenly'].includes(l.justify)) continue
      const mid = (a[axis] + a[length] + b[axis]) / 2,
        across = (Math.max(a[cross], b[cross]) + Math.min(a[cross] + a[crossLength], b[cross] + b[crossLength])) / 2
      handles.push({
        key: `${axis}-${i}`, axis, point: axis === 'x' ? { x: mid, y: across } : { x: across, y: mid },
        property: main ? 'gap' : 'lineGap', sign: 1, value: main ? l.gap : l.lineGap, band: gapBand(a, b, axis),
      })
    }
  }
  return handles
}

function gapBand(a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>, axis: 'x' | 'y'): LayoutHandle['band'] {
  const length = axis === 'x' ? 'width' : 'height', cross = axis === 'x' ? 'y' : 'x', crossLength = axis === 'x' ? 'height' : 'width'
  const start = a[axis] + a[length], end = b[axis], crossStart = Math.min(a[cross], b[cross])
  const crossSize = Math.max(0, Math.max(a[cross] + a[crossLength], b[cross] + b[crossLength]) - crossStart)
  const main = Math.abs(end - start), origin = Math.min(start, end)
  return axis === 'x' ? { x: origin, y: crossStart, width: main, height: crossSize } : { x: crossStart, y: origin, width: crossSize, height: main }
}

function deterministic(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function layoutFixture(seed: number, count: number, mode: 'horizontal' | 'vertical' | 'grid', wrap: boolean, justify: string) {
  const doc = blank('layout')
  const frame = node('frame', 0, 0, 640, 420)
  frame.layout = {
    ...defaultLayout(),
    mode,
    wrap,
    justify: justify as never,
    gap: 14,
    lineGap: 6,
    padding: [11, 7, 19, 23],
    columns: 4,
    gridColumns: [{ mode: 'fixed', value: 80 }, { mode: 'flex', value: 1.5 }, { mode: 'flex', value: 1 }],
    gridRows: [{ mode: 'fixed', value: 50 }, { mode: 'flex', value: 2 }],
  }
  const rng = deterministic(seed)
  doc.nodes[frame.id] = frame
  const children: DesignNode[] = []
  for (let i = 0; i < count; i++) {
    const child = node(i % 3 === 0 ? 'ellipse' : i % 7 === 0 ? 'vector' : 'rectangle', 0, 0, 18 + rng() * 70, 14 + rng() * 55)
    const angle = (rng() - 0.5) * 2.8
    const sx = (rng() < 0.35 ? -1 : 1) * (0.45 + rng() * 1.3)
    const sy = (rng() < 0.35 ? -1 : 1) * (0.45 + rng() * 1.3)
    child.transform = [
      Math.cos(angle) * sx, Math.sin(angle) * sx,
      -Math.sin(angle) * sy, Math.cos(angle) * sy,
      (rng() - 0.5) * 380, (rng() - 0.5) * 300,
    ]
    if (i % 9 === 0) child.visible = false
    if (i % 11 === 0) child.sizing = { ...(child.sizing ?? defaultSizing()), absolute: true }
    if (i > 0 && i % 6 === 0) {
      // Overlapping sibling and near-threshold gutter edges.
      child.transform[4] = children[i - 1].transform[4] + 12.005
      child.transform[5] = children[i - 1].transform[5] + 0.015
    }
    doc.nodes[child.id] = child
    frame.children.push(child.id)
    children.push(child)
  }
  doc.pages[0].children = [frame.id]
  return { doc, frameId: frame.id }
}

test('layout handles match the legacy reference for rotated, negative, overlapping and boundary children', () => {
  for (const mode of ['horizontal', 'vertical', 'grid'] as const) {
    for (const wrap of [false, true]) {
      for (const justify of ['start', 'space-between', 'space-evenly']) {
        for (const count of [0, 1, 2, 9, 27]) {
          const { doc, frameId } = layoutFixture(0x51f15e + count * 17 + mode.length * 3 + (wrap ? 1 : 0) + justify.length, count, mode, wrap, justify)
          expect(layoutHandles(doc, frameId)).toEqual(legacyLayoutHandles(doc, frameId))
        }
      }
    }
  }
})

test('layout handles preserve geometric neighbour semantics with overlapping siblings and exact threshold epsilons', () => {
  const doc = blank('overlap')
  const frame = node('frame', 0, 0, 500, 300)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, gap: 10, lineGap: 4, padding: [5, 6, 7, 8] }
  doc.nodes[frame.id] = frame
  const specs: [number, number, number, number, number][] = [
    [20, 20, 50, 30, 0],
    [30, 25, 50, 30, 0],
    [70, 20, 40, 30, 0],
    [69.995, 20, 40, 30, 0],
    [70, 50.011, 40, 30, 0],
    [70, 50.01, 40, 30, 0],
    [-80, -40, 45, 25, 15],
    [-35.005, -35, 45, 25, -10],
  ]
  specs.forEach(([x, y, width, height, rotation], index) => {
    const child = node('rectangle', 0, 0, width, height)
    const angle = rotation * Math.PI / 180
    child.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), x, y]
    if (index === 3) child.sizing = { ...(child.sizing ?? defaultSizing()), absolute: true }
    doc.nodes[child.id] = child
    frame.children.push(child.id)
  })
  doc.pages[0].children = [frame.id]
  expect(layoutHandles(doc, frame.id)).toEqual(legacyLayoutHandles(doc, frame.id))
  expect(layoutHandles(doc, frame.id).some(handle => handle.key.startsWith('x-') || handle.key.startsWith('y-'))).toBe(true)
  expect(layoutHandles(doc, 'missing')).toEqual([])
  const none = { ...frame, layout: { ...frame.layout!, mode: 'none' as const } }
  doc.nodes[frame.id] = none
  expect(layoutHandles(doc, frame.id)).toEqual([])
})

test('negative layout gaps keep spacing handles on the overlapping adjacent pair', () => {
  const doc = blank('negative gap')
  const frame = node('frame', 0, 0, 300, 120)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: -12, padding: [0, 0, 0, 0] }
  doc.nodes[frame.id] = frame
  const a = node('rectangle', 0, 0, 60, 30), b = node('rectangle', 48, 0, 60, 30)
  doc.nodes[a.id] = a; doc.nodes[b.id] = b; frame.children = [a.id, b.id]
  doc.pages[0].children = [frame.id]
  const handles = layoutHandles(doc, frame.id)
  const gap = handles.find(handle => handle.key === 'x-0')
  expect(gap).toMatchObject({ property: 'gap', value: -12, sign: 1 })
  expect(gap?.point).toEqual({ x: 54, y: 15 })
  expect(gap?.band).toEqual({ x: 48, y: 0, width: 12, height: 30 })
})

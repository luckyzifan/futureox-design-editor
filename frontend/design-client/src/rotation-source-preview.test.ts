/** @vitest-environment jsdom */
import { expect, test, vi } from 'vitest'
import { around, inverse, apply, boxPoints, rotate, scene } from './geometry'
import { blank, effect, node, paint, type DesignNode } from './model'
import { rotation_screenshot_admitted } from './generated/design-kernel/design_kernel'
import {
  isRotationCompositeLayer,
  mountRotationComposite,
  mountRotationSource,
  rotationBackdropColor,
  rotationCompositePlan,
  rotationImageAddress,
  rotationSourceCoversScreen,
  rotationSourcePlan,
  type RotationSourcePlan,
} from './rotation-source-preview'

const view = { x: 0, y: 0, zoom: 1 }
const source = { x: -100, y: -100, width: 300, height: 300 }
const center = { x: 50, y: 50 }
const viewport = { x: 0, y: 0, width: 100, height: 100 }

function rect(color: string, opacity = 1) {
  const shape = node('rectangle', source.x, source.y, source.width, source.height)
  shape.fills[0].color = color
  shape.fills[0].opacity = opacity
  return shape
}

const base = {
  others: [] as const,
  center,
  degrees: 45,
  pageBackground: '#ffffff',
  documentSpace: 'srgb' as const,
  parent: null,
  grid: false,
  checkerboard: false,
  pixelPreview: false,
}

test('opacity 1 with an 8-digit color is not opaque and is not a screenshot', () => {
  const shape = rect('#ff000080')
  expect(rotationSourcePlan({ ...base, node: shape, world: shape.transform })).toBeNull()
  expect(rotation_screenshot_admitted(
    '#ff000080', 1,
    source.x, source.y, source.width, source.height,
    source.x, source.y, source.width, source.height,
    center.x, center.y, 45,
    viewport.x, viewport.y, viewport.width, viewport.height,
  )).toBe(false)
  expect(rotationBackdropColor('#ffffff80', null)).toBeNull()
})

test('a viewport slice cannot supply the pixel that rotates onto screen (3, 3)', () => {
  const shape = rect('#ff0000')
  const plan = rotationSourcePlan({ ...base, node: shape, world: shape.transform })
  expect(plan?.box).toEqual(source)
  expect(plan && 'crop' in plan).toBe(false)
  const visible = { x: 0, y: 0, width: 100, height: 100 }
  expect(rotation_screenshot_admitted(
    '#ff0000', 1,
    source.x, source.y, source.width, source.height,
    visible.x, visible.y, visible.width, visible.height,
    center.x, center.y, 45,
    viewport.x, viewport.y, viewport.width, viewport.height,
  )).toBe(false)
  const delta = around(center, rotate(45))
  const preimage = apply(inverse(delta), { x: 3, y: 3 })
  expect(preimage.x).toBeGreaterThanOrEqual(source.x)
  expect(preimage.x).toBeLessThanOrEqual(source.x + source.width)
  expect(preimage.y).toBeGreaterThanOrEqual(source.y)
  expect(preimage.y).toBeLessThanOrEqual(source.y + source.height)
  expect(preimage.x < visible.x || preimage.x > visible.x + visible.width || preimage.y < visible.y || preimage.y > visible.y + visible.height).toBe(true)
  expect(rotationSourceCoversScreen(source, view, delta, { x: 3, y: 3 })).toBe(true)

  const host = document.createElement('div')
  document.body.append(host)
  const layer = mountRotationSource(host, {
    plan: plan!, view, viewport: { width: 100, height: 100 },
    corners: boxPoints(source), drawSelection: true, selectionColor: '#ff5b00', ids: [shape.id],
  })
  expect(layer).not.toBeNull()
  expect(host.querySelector('polygon')?.getAttribute('stroke')).toBe('#ff5b00')
  expect(host.querySelector('canvas')).toBeNull()
  const paint = host.querySelector('[data-testid="rotation-source-paint"]') as HTMLElement
  expect(paint.dataset.sourceBox).toBe('-100,-100,300,300')
  expect(paint.style.width).toBe('300px')
  expect(paint.style.height).toBe('300px')
  layer!.place(delta, { x: 3, y: 3 }, 45)
  expect(paint.style.background).toMatch(/#ff0000|rgb\(255,\s*0,\s*0\)/)
  const numbers = paint.style.transform.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)?.map(Number)
  expect(numbers).toHaveLength(6)
  const [a, b, c, d, e, f] = numbers!
  const left = Number.parseFloat(paint.style.left)
  const top = Number.parseFloat(paint.style.top)
  const mapped = boxPoints({ x: 0, y: 0, width: 300, height: 300 }).map(corner => ({
    x: left + a * corner.x + c * corner.y + e,
    y: top + b * corner.x + d * corner.y + f,
  }))
  let winding = 0
  for (let index = 0; index < mapped.length; index++) {
    const start = mapped[index], end = mapped[(index + 1) % mapped.length]
    const cross = (end.x - start.x) * (3 - start.y) - (end.y - start.y) * (3 - start.x)
    if (start.y <= 3 && end.y > 3 && cross > 0) winding += 1
    else if (start.y > 3 && end.y <= 3 && cross < 0) winding -= 1
  }
  expect(winding).not.toBe(0)
  expect(host.querySelector('[data-testid="rotation-feedback"]')?.textContent).toBe('45°')
  layer!.destroy()
  expect(host.querySelector('[data-testid="rotation-source-preview"]')).toBeNull()
  expect(host.querySelector('[data-testid="rotation-feedback"]')).toBeNull()
})

test('an opaque image is redrawn from its full rectangle, not a cropped screenshot', () => {
  const shape = rect('#ffffff')
  shape.fills[0].kind = 'image'
  shape.fills[0].image = 'data:image/png;base64,AAAA'
  const plan = rotationSourcePlan({ ...base, node: shape, world: shape.transform })
  expect(plan?.paint).toEqual({ kind: 'image', src: 'data:image/png;base64,AAAA', fit: 'cover' })
  expect(plan?.box).toEqual(source)
  expect(rotation_screenshot_admitted(
    '#ffffff', 1,
    source.x, source.y, source.width, source.height,
    0, 0, 100, 100,
    center.x, center.y, 45,
    0, 0, 100, 100,
  )).toBe(false)
})

test('background blur is not redrawn as a flat color', () => {
  const shape = rect('#ff0000')
  shape.effects = [effect('background-blur')]
  expect(rotationSourcePlan({ ...base, node: shape, world: shape.transform })).toBeNull()
})

test('a neighbor under the rotated footprint blocks the source redraw', () => {
  const shape = rect('#ff0000')
  expect(rotationSourcePlan({
    ...base, node: shape, world: shape.transform, others: [{ x: 40, y: 40, width: 20, height: 20 }],
  })).toBeNull()
})

test('one packed obstacle keeps fractional bounds and is checked at every angle', () => {
  const shape = node('rectangle', 0, 0, 100, 10)
  const input = { ...base, node: shape, world: shape.transform, center: { x: 50, y: 5 } }
  const obstacle = { x: 49.5, y: 39.125, width: 1.25, height: 1.5 }
  const packed = new Float64Array([obstacle.x, obstacle.y, obstacle.width, obstacle.height])
  for (const degrees of [0, 90, 0]) {
    const plan = rotationSourcePlan({ ...input, degrees, others: packed })
    expect(plan).toEqual(rotationSourcePlan({ ...input, degrees, others: [obstacle] }))
    expect(plan === null).toBe(degrees === 90)
  }
})

test('clearing the original footprint cannot erase another layer', () => {
  const shape = node('rectangle', 0, 0, 100, 10)
  expect(rotationSourcePlan({ ...base, node: shape, world: shape.transform,
    center: { x: 50, y: 5 }, degrees: 90,
    others: [{ x: 0, y: 0, width: 10, height: 10 }],
  })).toBeNull()
})

test('ancestor composition and non-sRGB colors stay on the renderer path', () => {
  const shape = rect('#ff0000')
  const parent = node('frame', -100, -100, 300, 300)
  parent.opacity = 0.5
  expect(rotationSourcePlan({ ...base, node: shape, world: shape.transform, parent })).toBeNull()
  expect(rotationSourcePlan({
    ...base, node: shape, world: shape.transform, parent,
    ancestors: [{ node: parent, matrix: parent.transform }],
  })).toBeNull()
  expect(rotationBackdropColor('#ffffff', parent)).toBeNull()
  expect(rotationSourcePlan({ ...base, node: shape, world: shape.transform, documentSpace: 'display-p3' })).toBeNull()
})

/** Color the preview would stamp at a world point. A single `hole` string is
 * the rejected #241 shape: that color covers the whole footprint unless a
 * clip cuts it. */
function backdropAt(plan: (Pick<RotationSourcePlan, 'box' | 'holes'> & { hole?: string; clip?: RotationSourcePlan['clip'] }) | null, x: number, y: number): string | null {
  if (!plan) return null
  const contains = (box: { x: number; y: number; width: number; height: number }) =>
    x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height
  if (plan.holes?.length) {
    let color: string | null = null
    for (const hole of plan.holes) if (contains(hole.box)) color = hole.color
    return color
  }
  const footprint = plan.clip ? {
    x: Math.max(plan.box.x, plan.clip.x),
    y: Math.max(plan.box.y, plan.clip.y),
    width: Math.min(plan.box.x + plan.box.width, plan.clip.x + plan.clip.width) - Math.max(plan.box.x, plan.clip.x),
    height: Math.min(plan.box.y + plan.box.height, plan.clip.y + plan.clip.height) - Math.max(plan.box.y, plan.clip.y),
  } : plan.box
  if (footprint.width > 0 && footprint.height > 0 && contains(footprint)) return plan.hole ?? null
  return null
}

function counterexampleScene(clip: boolean) {
  const parent = node('frame', 0, 0, 100, 100)
  parent.clip = clip
  parent.fills[0].color = '#00ff00'
  const shape = node('rectangle', 80, 40, 80, 40)
  shape.fills[0].color = '#ff0000'
  parent.children = [shape.id]
  const world = shape.transform
  return { parent, shape, world }
}

test('a protruding child over a non-clipping parent does not paint the outside page with the parent fill', () => {
  // Maintainer counterexample, 2026-11-10, against PR #241. 100×100 green
  // parent, clip=false. Red child at (80,40) size 80×40. Rotate 90° around
  // (120,60). (155,45) was inside the child and, after the turn, is outside
  // the shape and outside the parent, so the page stays white. #241 returned
  // hole=#00ff00 and no clip.
  const { parent, shape, world } = counterexampleScene(false)
  const center = { x: 120, y: 60 }
  const plan = rotationSourcePlan({
    ...base, node: shape, world, parent, degrees: 90, center,
    pageBackground: '#ffffff',
    ancestors: [{ node: parent, matrix: parent.transform }],
    nodes: { [parent.id]: parent, [shape.id]: shape },
  })
  expect(plan).not.toBeNull()
  expect(plan!.clip).toBeUndefined()
  expect(plan!.paint).toEqual({ kind: 'solid', color: '#ff0000' })
  expect(backdropAt(plan, 90.5, 50.5)).toBe('#00ff00')
  expect(backdropAt(plan, 155.5, 45.5)).toBe('#ffffff')
  expect(backdropAt({ box: plan!.box, holes: [], hole: '#00ff00' }, 155.5, 45.5)).toBe('#00ff00')
  const host = document.createElement('div')
  document.body.append(host)
  const layer = mountRotationSource(host, {
    plan: plan!, view, viewport: { width: 220, height: 120 },
    corners: boxPoints(plan!.box), drawSelection: false, ids: [shape.id],
  })
  expect(host.querySelector('canvas')).toBeNull()
  const delta = around(center, rotate(90))
  layer!.place(delta, { x: 155, y: 45 }, 90)
  expect(domHoleColor(host, 155.5, 45.5)).toBe('#ffffff')
  expect(domHoleColor(host, 90.5, 50.5)).toBe('#00ff00')
  expect(paintCovers(host, 155.5, 45.5)).toBe(false)
  expect(paintCovers(host, 90.5, 50.5)).toBe(false)
  expect(paintCovers(host, 120.5, 60.5)).toBe(true)
  layer!.destroy()
})

test('an outer opaque ancestor keeps its own color outside the parent', () => {
  const { parent, shape, world } = counterexampleScene(false)
  const outer = node('frame', 0, 0, 200, 200)
  outer.clip = false
  outer.fills[0].color = '#0000ff'
  outer.children = [parent.id]
  const plan = rotationSourcePlan({
    ...base, node: shape, world, parent, degrees: 90, center: { x: 120, y: 60 },
    ancestors: [
      { node: outer, matrix: outer.transform },
      { node: parent, matrix: parent.transform },
    ],
    nodes: { [outer.id]: outer, [parent.id]: parent, [shape.id]: shape },
  })
  expect(backdropAt(plan, 90.5, 50.5)).toBe('#00ff00')
  expect(backdropAt(plan, 155.5, 45.5)).toBe('#0000ff')
})

test('a clipping parent only restores the footprint the child actually painted', () => {
  const { parent, shape, world } = counterexampleScene(true)
  const plan = rotationSourcePlan({
    ...base, node: shape, world, parent, degrees: 90, center: { x: 120, y: 60 },
    ancestors: [{ node: parent, matrix: parent.transform }],
    nodes: { [parent.id]: parent, [shape.id]: shape },
  })
  expect(plan?.clip).toEqual({ x: 0, y: 0, width: 100, height: 100 })
  expect(backdropAt(plan, 90.5, 50.5)).toBe('#00ff00')
  expect(backdropAt(plan, 155.5, 45.5)).toBeNull()
})

test('nested fractional clips restrict each backdrop to its painted portion', () => {
  const outer = node('frame', 10.25, 11.5, 100.5, 100)
  const middle = node('frame', 20.25, -6.375, 60.25, 70.5)
  const parent = node('frame', 9.5, 14.875, 15, 15)
  const shape = node('rectangle', -15, -10, 60, 40)
  middle.fills[0].color = '#336699'
  parent.fills[0].color = '#996633'
  parent.clip = false
  outer.children = [middle.id]; middle.children = [parent.id]; parent.children = [shape.id]
  const plan = rotationSourcePlan({
    ...base, node: shape, world: [1, 0, 0, 1, 25, 10], parent,
    ancestors: [
      { node: outer, matrix: outer.transform },
      { node: middle, matrix: [1, 0, 0, 1, 30.5, 5.125] },
      { node: parent, matrix: [1, 0, 0, 1, 40, 20] },
    ],
    nodes: { [outer.id]: outer, [middle.id]: middle, [parent.id]: parent, [shape.id]: shape },
  })
  expect(plan?.clip).toEqual({ x: 30.5, y: 11.5, width: 60.25, height: 64.125 })
  expect(backdropAt(plan, 30.375, 21)).toBeNull()
  expect(backdropAt(plan, 31, 12)).toBe('#336699')
  expect(backdropAt(plan, 42, 22)).toBe('#996633')
})

test('parent color #00ff0080 is not an opaque backdrop', () => {
  const { parent, shape, world } = counterexampleScene(false)
  parent.fills[0].color = '#00ff0080'
  expect(rotationSourcePlan({
    ...base, node: shape, world, parent, degrees: 90, center: { x: 120, y: 60 },
    ancestors: [{ node: parent, matrix: parent.transform }],
    nodes: { [parent.id]: parent, [shape.id]: shape },
  })).toBeNull()
})

test('a mask sibling blocks nested own-paint', () => {
  const { parent, shape, world } = counterexampleScene(false)
  const mask = node('rectangle', 0, 0, 0, 0)
  mask.mask = true
  parent.children = [mask.id, shape.id]
  expect(rotationSourcePlan({
    ...base, node: shape, world, parent, degrees: 0, center: { x: 120, y: 60 },
    ancestors: [{ node: parent, matrix: parent.transform }],
    nodes: { [parent.id]: parent, [shape.id]: shape, [mask.id]: mask },
    others: [],
  })).toBeNull()
})

test('a nested large image keeps its full rectangle inside a proven frame', () => {
  const frame = node('frame', -200, -200, 500, 500)
  frame.clip = true
  frame.fills[0].color = '#112233'
  const shape = rect('#ffffff')
  shape.fills[0].kind = 'image'
  const hash = 'ab'.repeat(32)
  shape.fills[0].image = `design-app://app/source-image/owned-1/${hash}-3000x2000.png?samples=1`
  shape.transform = [1, 0, 0, 1, 100, 100]
  const world = [1, 0, 0, 1, -100, -100] as typeof shape.transform
  frame.children = [shape.id]
  const plan = rotationSourcePlan({
    ...base, node: shape, world, parent: frame,
    ancestors: [{ node: frame, matrix: frame.transform }],
    nodes: { [frame.id]: frame, [shape.id]: shape },
  })
  expect(rotationImageAddress(shape.fills[0].image!)).toBe(`design-app://app/source-image/owned-1/${hash}-3000x2000.png`)
  expect(plan?.box).toEqual(source)
  expect(plan?.clip).toEqual({ x: -200, y: -200, width: 500, height: 500 })
  expect(plan?.holes).toEqual([{ box: source, color: '#112233' }])
  expect(plan?.paint).toEqual({
    kind: 'image',
    src: `design-app://app/source-image/owned-1/${hash}-3000x2000.png`,
    fit: 'cover',
  })
  expect(plan && 'crop' in plan).toBe(false)
  expect(rotation_screenshot_admitted(
    '#ffffff', 1,
    source.x, source.y, source.width, source.height,
    0, 0, 100, 100,
    center.x, center.y, 45,
    0, 0, 100, 100,
  )).toBe(false)
  const host = document.createElement('div')
  document.body.append(host)
  const layer = mountRotationSource(host, {
    plan: plan!, view, viewport: { width: 100, height: 100 },
    corners: boxPoints(source), drawSelection: true, ids: [shape.id],
  })
  const paint = host.querySelector('[data-testid="rotation-source-paint"]') as HTMLElement
  const clip = host.querySelector('[data-testid="rotation-source-clip"]') as HTMLElement
  expect(host.querySelector('canvas')).toBeNull()
  expect(paint.dataset.sourceBox).toBe('-100,-100,300,300')
  expect(paint.style.width).toBe('300px')
  expect(paint.style.visibility).toBe('hidden')
  expect(clip.style.overflow).toBe('hidden')
  expect(clip.style.width).toBe('500px')
  paint.querySelector('img')!.dispatchEvent(new Event('load'))
  expect(paint.style.visibility).toBe('')
  const delta = around(center, rotate(45))
  layer!.place(delta, { x: 3, y: 3 }, 45)
  const image = paint.querySelector('img') as HTMLImageElement
  expect(image.src).toContain(`${hash}-3000x2000.png`)
  expect(image.src).not.toContain('samples=1')
  expect(rotationSourceCoversScreen(plan!.box, view, delta, { x: 3, y: 3 })).toBe(true)
  layer!.destroy()
  const again = mountRotationSource(host, {
    plan: plan!, view, viewport: { width: 100, height: 100 },
    corners: boxPoints(source), drawSelection: false, ids: [shape.id],
  })
  again!.place(delta, { x: 3, y: 3 }, 45)
  host.querySelector('img')!.dispatchEvent(new Event('error'))
  expect(host.querySelector('[data-testid="rotation-source-preview"]')).toBeNull()
})

test('a front sibling and a translucent parent fill are not redrawn over the page', () => {
  const frame = node('frame', 0, 0, 400, 300)
  frame.fills[0].color = '#112233'
  const shape = node('rectangle', 100, 100, 120, 40)
  const world = [1, 0, 0, 1, 100, 100] as typeof shape.transform
  frame.children = [shape.id]
  expect(rotationSourcePlan({
    ...base, node: shape, world, parent: frame, degrees: 90,
    center: { x: 160, y: 120 },
    ancestors: [{ node: frame, matrix: frame.transform }],
    nodes: { [frame.id]: frame, [shape.id]: shape },
    others: [{ x: 145, y: 150, width: 30, height: 24 }],
  })).toBeNull()
  frame.fills[0].color = '#ff000080'
  expect(rotationSourcePlan({
    ...base, node: shape, world, parent: frame, degrees: 0,
    ancestors: [{ node: frame, matrix: frame.transform }],
    nodes: { [frame.id]: frame, [shape.id]: shape },
  })).toBeNull()
})

function domHoleColor(host: HTMLElement, x: number, y: number): string | null {
  let color: string | null = null
  for (const hole of host.querySelectorAll<HTMLElement>('[data-testid="rotation-source-hole"]')) {
    const left = Number.parseFloat(hole.style.left)
    const top = Number.parseFloat(hole.style.top)
    const width = Number.parseFloat(hole.style.width)
    const height = Number.parseFloat(hole.style.height)
    if (x >= left && y >= top && x < left + width && y < top + height)
      color = (hole.dataset.holeColor || hole.style.background).toLowerCase()
  }
  return color
}

function paintCovers(host: HTMLElement, x: number, y: number): boolean {
  const clip = host.querySelector<HTMLElement>('[data-testid="rotation-source-clip"]')
  if (clip) {
    const left = Number.parseFloat(clip.style.left)
    const top = Number.parseFloat(clip.style.top)
    const width = Number.parseFloat(clip.style.width)
    const height = Number.parseFloat(clip.style.height)
    if (x < left || y < top || x >= left + width || y >= top + height) return false
  }
  const paint = host.querySelector<HTMLElement>('[data-testid="rotation-source-paint"]')
  if (!paint) return false
  const numbers = paint.style.transform.match(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi)?.map(Number)
  if (!numbers || numbers.length !== 6) return false
  const [a, b, c, d, e, f] = numbers
  const originLeft = clip ? Number.parseFloat(clip.style.left) : 0
  const originTop = clip ? Number.parseFloat(clip.style.top) : 0
  const left = originLeft + Number.parseFloat(paint.style.left)
  const top = originTop + Number.parseFloat(paint.style.top)
  const width = Number.parseFloat(paint.style.width)
  const height = Number.parseFloat(paint.style.height)
  const mapped = boxPoints({ x: 0, y: 0, width, height }).map(corner => ({
    x: left + a * corner.x + c * corner.y + e,
    y: top + b * corner.x + d * corner.y + f,
  }))
  let winding = 0
  for (let index = 0; index < mapped.length; index += 1) {
    const start = mapped[index], end = mapped[(index + 1) % mapped.length]
    const cross = (end.x - start.x) * (y - start.y) - (end.y - start.y) * (x - start.x)
    if (start.y <= y && end.y > y && cross > 0) winding += 1
    else if (start.y > y && end.y <= y && cross < 0) winding -= 1
  }
  return winding !== 0
}

function fakeCanvas2dContext() {
  return {
    drawImage: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
      const data = new Uint8ClampedArray(w * h * 4)
      for (let i = 0; i < data.length; i += 4) {
        data[i] = 245; data[i + 1] = 245; data[i + 2] = 245; data[i + 3] = 255
      }
      return { data }
    }),
    setTransform: vi.fn(),
    fillRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D
}

function docWith(nodes: DesignNode[], roots = nodes.map(item => item.id)) {
  const doc = blank('Composite rotation')
  doc.pages[0].background = '#ffffff'
  doc.nodes = Object.fromEntries(nodes.map(item => [item.id, item]))
  doc.pages[0].children = roots
  return doc
}

test('rotationCompositePlan admits ellipse, text, vector, group, rounded rect with stroke/effects, opacity < 1, wide-gamut, and multi-select', () => {
  const ellipse = node('ellipse', 40, 40, 80, 60)
  const text = node('text', 200, 40, 120, 32)
  const vec = node('vector', 40, 160, 70, 50)
  const rounded = node('rectangle', 200, 160, 90, 60)
  rounded.radii = [12, 12, 12, 12]
  rounded.opacity = 0.7
  rounded.strokes = [{ id: 's1', paint: paint('#111111'), width: 4, visible: true, align: 'center', cap: 'round', join: 'round', dash: '' }]
  rounded.effects = [{ ...effect('shadow'), radius: 6, x: 2, y: 4, spread: 1 }]
  const child = node('star', 10, 10, 40, 40)
  const group = node('group', 360, 40, 80, 80)
  group.children = [child.id]
  const poly = node('polygon', 360, 170, 70, 70)
  poly.cornerRadius = 6
  poly.fills = [paint('#ff0000', 'linear')]

  const doc = docWith([ellipse, text, vec, rounded, group, child, poly], [ellipse.id, text.id, vec.id, rounded.id, group.id, poly.id])
  doc.colorManagement = { documentSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 203 }
  doc.rasterProfile = 'figma'
  const entries = scene(doc, doc.pages[0].id)

  for (const target of [ellipse, text, vec, rounded, group, poly]) {
    const plan = rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [target.id], entries })
    expect(plan, `expected composite rotation plan for ${target.kind}`).not.toBeNull()
    expect(plan!.sprites).toHaveLength(1)
  }
  // Drop shadow & stroke expand the sprite capture box beyond raw node geometry.
  const roundedPlan = rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [rounded.id], entries })!
  expect(roundedPlan.sprites[0].box.x).toBeLessThan(200)
  expect(roundedPlan.sprites[0].box.width).toBeGreaterThan(90)

  // Disjoint multi-selection produces independent sprites without touching unselected siblings in between.
  const multiPlan = rotationCompositePlan({
    document: doc, pageId: doc.pages[0].id, ids: [ellipse.id, poly.id], entries,
  })
  expect(multiPlan).not.toBeNull()
  expect(multiPlan!.sprites).toHaveLength(2)

  // Selecting both group and its child deduplicates cleanly to the group root.
  const nestedPlan = rotationCompositePlan({
    document: doc, pageId: doc.pages[0].id, ids: [group.id, child.id], entries,
  })
  expect(nestedPlan).not.toBeNull()
  expect(nestedPlan!.ids).toEqual([group.id])
  expect(nestedPlan!.sprites).toHaveLength(1)
})

test('rotationCompositePlan fails closed on backdrop-blur, glass, and overlapping stationary siblings', () => {
  const blurred = node('rectangle', 40, 40, 100, 80)
  blurred.effects = [effect('background-blur')]
  const doc1 = docWith([blurred])
  expect(rotationCompositePlan({ document: doc1, pageId: doc1.pages[0].id, ids: [blurred.id], entries: scene(doc1, doc1.pages[0].id) })).toBeNull()

  const glass = node('frame', 40, 40, 100, 80)
  glass.effects = [effect('glass')]
  const doc2 = docWith([glass])
  expect(rotationCompositePlan({ document: doc2, pageId: doc2.pages[0].id, ids: [glass.id], entries: scene(doc2, doc2.pages[0].id) })).toBeNull()

  // Overlapping stationary sibling blocks lift so stationary pixels are never rotated.
  const a = node('ellipse', 40, 40, 100, 80)
  const overlapping = node('rectangle', 100, 60, 80, 60)
  const doc3 = docWith([a, overlapping])
  expect(rotationCompositePlan({ document: doc3, pageId: doc3.pages[0].id, ids: [a.id], entries: scene(doc3, doc3.pages[0].id) })).toBeNull()

  // Selecting BOTH overlapping siblings merges them into 1 clean sprite!
  const merged = rotationCompositePlan({ document: doc3, pageId: doc3.pages[0].id, ids: [a.id, overlapping.id], entries: scene(doc3, doc3.pages[0].id) })
  expect(merged).not.toBeNull()
  expect(merged!.sprites).toHaveLength(1)
})

test('mountRotationComposite rotates multi-select sprites around exact pivot, updates live angle hint, settles on exact presentation, and cleans up on destroy', () => {
  const a = node('ellipse', 60, 60, 80, 60)
  const b = node('text', 220, 60, 100, 40)
  const doc = docWith([a, b])
  const entries = scene(doc, doc.pages[0].id)
  const plan = rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [a.id, b.id], entries })!
  expect(plan.sprites).toHaveLength(2)

  const ctxSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => fakeCanvas2dContext()) as unknown as typeof HTMLCanvasElement.prototype.getContext)
  const host = document.createElement('div')
  document.body.append(host)
  const hintUpdates: Array<{ screen: { x: number; y: number }; degrees: number }> = []
  try {
    const fakeShot = document.createElement('canvas')
    fakeShot.width = 500
    fakeShot.height = 400
    const layer = mountRotationComposite(host, {
      plan,
      view: { x: 0, y: 0, zoom: 1 },
      viewport: { width: 500, height: 400 },
      corners: boxPoints({ x: 60, y: 60, width: 260, height: 60 }),
      memberCorners: [boxPoints({ x: 60, y: 60, width: 80, height: 60 }), boxPoints({ x: 220, y: 60, width: 100, height: 40 })],
      drawSelection: true,
      ids: [a.id, b.id],
      capturePresentation: () => ({ canvas: fakeShot, width: 500, height: 400, pixelRatio: 1 }),
      onRotationHint: (screen, degrees) => hintUpdates.push({ screen, degrees }),
    })
    expect(isRotationCompositeLayer(layer)).toBe(true)
    expect(layer!.spriteCount).toBe(2)

    const pivot = { x: 190, y: 90 }
    layer!.place(around(pivot, rotate(15)), { x: 240, y: 80 }, 15)
    layer!.place(around(pivot, rotate(45)), { x: 260, y: 120 }, 45)
    expect(hintUpdates).toHaveLength(2)
    expect(hintUpdates[0].degrees).toBe(15)
    expect(hintUpdates[1].degrees).toBe(45)

    const sprites = host.querySelectorAll<HTMLElement>('[data-testid="rotation-composite-sprite"]')
    expect(sprites).toHaveLength(2)
    expect(sprites[0].style.transform).toContain('matrix(')
    expect(sprites[1].style.transform).toContain('matrix(')
    expect(host.querySelectorAll('[data-testid="rotation-composite-member"]')).toHaveLength(2)
    expect(host.querySelector('[data-testid="rotation-composite-outline"]')?.getAttribute('points')).toBeTruthy()

    // Exact release settle: preview frame does not destroy; exact committed frame replaces cleanly.
    const committed = { ...doc, name: 'Committed rotation' }
    layer!.holdForCommit()
    layer!.waitFor(committed)
    layer!.releaseIfPresented({ document: committed, preview: true })
    expect(host.querySelector('[data-testid="rotation-composite-preview"]')).not.toBeNull()
    layer!.releaseIfPresented({ document: committed, preview: false })
    expect(host.querySelector('[data-testid="rotation-composite-preview"]')).toBeNull()
  } finally {
    ctxSpy.mockRestore()
    host.remove()
  }
})

test('mountRotationSource detaches image listeners and ignores error events after destroy', () => {
  const shape = rect('#ffffff')
  shape.fills[0].kind = 'image'
  shape.fills[0].image = 'data:image/png;base64,AAAA'
  const plan = rotationSourcePlan({ ...base, node: shape, world: shape.transform })
  expect(plan).not.toBeNull()
  const host = document.createElement('div')
  document.body.append(host)
  const onPaintError = vi.fn()
  try {
    const layer = mountRotationSource(host, {
      plan: plan!,
      view,
      viewport: { width: 100, height: 100 },
      corners: boxPoints(source),
      drawSelection: false,
      ids: [shape.id],
      onPaintError,
    })
    const img = host.querySelector('img') as HTMLImageElement
    expect(img).not.toBeNull()
    layer!.destroy()
    img.dispatchEvent(new Event('error'))
    expect(onPaintError).not.toHaveBeenCalled()
  } finally {
    host.remove()
  }
})

test('#5406 Zoom Blur radial halo is included in the composite sprite capture box', () => {
  const shape = node('rectangle', 40, 40, 64, 64)
  const blur = effect('zoom-blur')
  blur.radius = 0
  blur.amount = 0
  blur.zoomBlur = { amount: 40, center: [0.5, 0.5] }
  shape.effects = [blur]
  const doc = docWith([shape])
  const plan = rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [shape.id], entries: scene(doc, doc.pages[0].id) })
  expect(plan).not.toBeNull()
  const box = plan!.sprites[0].box
  expect(box.width).toBeGreaterThan(64)
  expect(box.height).toBeGreaterThan(64)
  expect(box.x).toBeLessThan(40)
  expect(box.y).toBeLessThan(40)
  // Matches export's measured radial support (3 * amount at this size).
  expect(box.width).toBeCloseTo(64 + 2 * 122, 6)
})

test('#5406 a clipping frame keeps its own outer drop shadow in the composite capture box', () => {
  const frame = node('frame', 0, 0, 100, 100)
  frame.clip = true
  frame.fills = [paint('#ffffff')]
  frame.effects = [{ ...effect('shadow'), radius: 20, x: 0, y: 15, spread: 0 }]
  const doc = docWith([frame])
  const plan = rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [frame.id], entries: scene(doc, doc.pages[0].id) })
  expect(plan).not.toBeNull()
  const box = plan!.sprites[0].box
  expect(box.height).toBeGreaterThan(100)
  expect(box.y).toBeLessThan(0)
  expect(box.y + box.height).toBeGreaterThan(115)
})

test('#5406 boolean operands and Sketch Stack children stay on the live preview path', () => {
  const operand = node('rectangle', 10, 10, 60, 60)
  const bool = node('group', 0, 0, 100, 100)
  bool.booleanOperation = 'subtract'
  bool.children = [operand.id]
  const doc = docWith([bool, operand], [bool.id])
  expect(rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [operand.id], entries: scene(doc, doc.pages[0].id) })).toBeNull()
  expect(rotationSourcePlan({
    ...base, node: operand, world: operand.transform, parent: bool,
    ancestors: [{ node: bool, matrix: bool.transform }], nodes: doc.nodes,
  })).toBeNull()

  const stackChild = node('rectangle', 10, 10, 60, 60)
  const stack = node('frame', 0, 0, 300, 100)
  stack.layout = { ...stack.layout!, mode: 'horizontal', gap: 8, padding: [0, 0, 0, 0] }
  stack.children = [stackChild.id]
  const stackDoc = docWith([stack, stackChild], [stack.id])
  expect(rotationCompositePlan({ document: stackDoc, pageId: stackDoc.pages[0].id, ids: [stackChild.id], entries: scene(stackDoc, stackDoc.pages[0].id) })).toBeNull()
  expect(rotationSourcePlan({
    ...base, node: stackChild, world: stackChild.transform, parent: stack,
    ancestors: [{ node: stack, matrix: stack.transform }], nodes: stackDoc.nodes,
  })).toBeNull()
})

test('#5406 a sprite crossing an artboard/page boundary never bakes that border into pixels', () => {
  const artboard = node('frame', 0, 0, 100, 100)
  artboard.clip = false
  artboard.fills = [paint('#ffffff')]
  const edge = node('ellipse', 80, 20, 40, 40)
  artboard.children = [edge.id]
  const doc = docWith([artboard, edge], [artboard.id])
  doc.pages[0].background = '#121212'
  expect(rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [edge.id], entries: scene(doc, doc.pages[0].id) })).toBeNull()

  // Fully inside the white artboard: one proven opaque backdrop color is safe.
  edge.transform = [1, 0, 0, 1, 30, 20]
  const inside = rotationCompositePlan({ document: doc, pageId: doc.pages[0].id, ids: [edge.id], entries: scene(doc, doc.pages[0].id) })
  expect(inside).not.toBeNull()
  expect(inside!.sprites[0].holes?.every(hole => hole.color === '#ffffff')).toBe(true)
})

/** @vitest-environment jsdom */
import { expect, test, vi } from 'vitest'
import { around, inverse, apply, boxPoints, intersects, rotate, scene, unionBounds, type SceneEntry } from './geometry'
import { blank, effect, node, paint, stroke, type Bounds, type DesignNode, type Matrix } from './model'
import { color_fully_opaque, rotation_screenshot_admitted } from './generated/design-kernel/design_kernel'
import { gestureHoleColor } from './gesture-follow'
import {
  collectRotationGestureObstacles,
  isRotationCompositeLayer,
  mountRotationComposite,
  mountRotationSource,
  prepareRotationGesturePlan,
  prepareRotationSource,
  rotationBackdropColor,
  rotationCompositePlan,
  rotationImageAddress,
  rotationSourceCoversScreen,
  rotationSourcePlan,
  type RotationBackdropPatch,
  type RotationCompositeEntry,
  type RotationCompositePlan,
  type RotationCompositeSprite,
  type RotationSourceInput,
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

const REF_AREA_EPS = 1e-6

function refAxisAlignedBox(node: DesignNode, world: Matrix): Bounds | null {
  const [a, b, c, d, e, f] = world
  if (![a, b, c, d, e, f, node.width, node.height].every(Number.isFinite)) return null
  if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6 || a <= 1e-6 || d <= 1e-6) return null
  const width = node.width * a
  const height = node.height * d
  if (!(width > REF_AREA_EPS) || !(height > REF_AREA_EPS)) return null
  return { x: e, y: f, width, height }
}

function refIntersectArea(a: Bounds, b: Bounds): Bounds | null {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  if (right - x <= REF_AREA_EPS || bottom - y <= REF_AREA_EPS) return null
  return { x, y, width: right - x, height: bottom - y }
}

function refSubtractArea(subject: Bounds, cover: Bounds): Bounds[] {
  const inside = refIntersectArea(subject, cover)
  if (!inside) return [subject]
  const subjectRight = subject.x + subject.width
  const subjectBottom = subject.y + subject.height
  const insideRight = inside.x + inside.width
  const insideBottom = inside.y + inside.height
  if (inside.x - subject.x <= REF_AREA_EPS && inside.y - subject.y <= REF_AREA_EPS &&
      subjectRight - insideRight <= REF_AREA_EPS && subjectBottom - insideBottom <= REF_AREA_EPS) return []
  const pieces: Bounds[] = []
  if (inside.x - subject.x > REF_AREA_EPS) pieces.push({ x: subject.x, y: subject.y, width: inside.x - subject.x, height: subject.height })
  if (subjectRight - insideRight > REF_AREA_EPS) pieces.push({ x: insideRight, y: subject.y, width: subjectRight - insideRight, height: subject.height })
  if (inside.y - subject.y > REF_AREA_EPS) pieces.push({ x: inside.x, y: subject.y, width: inside.width, height: inside.y - subject.y })
  if (subjectBottom - insideBottom > REF_AREA_EPS) pieces.push({ x: inside.x, y: insideBottom, width: inside.width, height: subjectBottom - insideBottom })
  return pieces
}

function refOpaquePageColor(pageBackground: string): string | null {
  if (!color_fully_opaque(pageBackground, 1)) return null
  return pageBackground.slice(0, 7).toLowerCase()
}

function refRectangularShape(node: DesignNode): boolean {
  return (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'section' || node.kind === 'group')
    && !node.network && !node.vectorGeometry && !node.booleanOperation && !node.arc && !node.textPath && node.pathOffset == null
}

function refAncestorAllowsBackdrop(node: DesignNode, matrix: Matrix, nodes: Readonly<Record<string, DesignNode>> | undefined): boolean {
  if (!node.visible || !(node.opacity >= 1 - 1e-9)) return false
  if (node.blend !== 'normal' && node.blend !== 'pass-through') return false
  if (node.mask || node.repeat || node.booleanOperation) return false
  if (node.layout && node.layout.mode !== 'none') return false
  if (!refRectangularShape(node)) return false
  if ((node.cornerRadius ?? 0) > 1e-6 || node.radii.some(radius => radius > 1e-6) || node.smoothing > 1e-6) return false
  if (node.effects.some(item => item.visible)) return false
  if (node.strokes.some(stroke => stroke.visible && stroke.width > 0)) return false
  if (!refAxisAlignedBox(node, matrix)) return false
  if (node.children.some(id => !nodes?.[id])) return false
  return !node.children.some(id => {
    const child = nodes?.[id]
    return !!child?.visible && !!child.mask
  })
}

type RefCoverage = { kind: 'clear' } | { kind: 'paint'; box: Bounds; color: string } | { kind: 'unknown'; box: Bounds }

function refAncestorCoverage(node: DesignNode, matrix: Matrix, outerClip: Bounds | null): RefCoverage | null {
  const box = refAxisAlignedBox(node, matrix)
  if (!box) return null
  const shape = outerClip ? refIntersectArea(box, outerClip) : box
  if (!shape) return { kind: 'clear' }
  const fills = node.fills.filter(item => item.visible && item.opacity > 0)
  if (!fills.length) return { kind: 'clear' }
  const front = fills[fills.length - 1]
  if (front.kind === 'solid' && front.blend === 'normal' && color_fully_opaque(front.color, front.opacity)) {
    return { kind: 'paint', box: shape, color: front.color.slice(0, 7).toLowerCase() }
  }
  return { kind: 'unknown', box: shape }
}

function refProveRotationBackdrop(
  pageBackground: string,
  nodes: Readonly<Record<string, DesignNode>> | undefined,
  child: Bounds,
  chain: readonly { node: DesignNode; matrix: Matrix }[],
): { holes: RotationBackdropPatch[]; clip?: Bounds } | null {
  for (const ancestor of chain) {
    if (!refAncestorAllowsBackdrop(ancestor.node, ancestor.matrix, nodes)) return null
  }
  let clip: Bounds | undefined
  const outerClips: (Bounds | null)[] = []
  for (const ancestor of chain) {
    outerClips.push(clip ?? null)
    if (!ancestor.node.clip) continue
    const box = refAxisAlignedBox(ancestor.node, ancestor.matrix)
    if (!box) return null
    const next = clip ? refIntersectArea(clip, box) : box
    if (!next) return null
    clip = next
  }
  const visible = clip ? refIntersectArea(child, clip) : child
  if (!visible) return null
  let uncovered = [visible]
  const holes: RotationBackdropPatch[] = []
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const coverage = refAncestorCoverage(chain[index].node, chain[index].matrix, outerClips[index])
    if (!coverage) return null
    if (coverage.kind === 'clear') continue
    if (coverage.kind === 'unknown') {
      if (coverage.box && uncovered.some(rect => refIntersectArea(coverage.box, rect) !== null)) return null
      continue
    }
    const next: Bounds[] = []
    for (const rect of uncovered) {
      const hit = refIntersectArea(rect, coverage.box)
      if (!hit) {
        next.push(rect)
        continue
      }
      holes.push({ box: hit, color: coverage.color })
      next.push(...refSubtractArea(rect, coverage.box))
      if (holes.length > 16 || next.length > 16) return null
    }
    uncovered = next
  }
  if (uncovered.length) {
    const page = refOpaquePageColor(pageBackground)
    if (!page) return null
    for (const rect of uncovered) holes.push({ box: rect, color: page })
  }
  if (!holes.length || holes.length > 16) return null
  return clip ? { holes, clip } : { holes }
}

function refFiniteCompositeBox(box: Bounds): boolean {
  return [box.x, box.y, box.width, box.height].every(Number.isFinite) && box.width > REF_AREA_EPS && box.height > REF_AREA_EPS
}

function refZoomBlurPad(node: DesignNode, item: DesignNode['effects'][number]): number {
  const amount = item.zoomBlur?.amount ?? item.radius
  if (!(amount > 0)) return 0
  const near = Math.max(1e-6, Math.min(Math.pow(0.98, amount), Math.exp(-amount / 50)))
  const factor = Math.min(16, 1 / near - 1)
  const cx = (item.zoomBlur?.center?.[0] ?? 0.5) * node.width
  const cy = (item.zoomBlur?.center?.[1] ?? 0.5) * node.height
  const maxDist = Math.max(
    Math.hypot(0 - cx, 0 - cy),
    Math.hypot(node.width - cx, 0 - cy),
    Math.hypot(0 - cx, node.height - cy),
    Math.hypot(node.width - cx, node.height - cy),
  )
  return Math.max(Math.min(2048, maxDist * factor), 3 * amount) + 2
}

function refRotationPaintPad(node: DesignNode, matrix: Matrix): number {
  const scale = Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
  if (!(scale > 0) || !Number.isFinite(scale)) return Number.NaN
  let pad = 0
  for (const stroke of node.strokes) {
    if (!stroke.visible) continue
    const width = stroke.sideWeights ? Math.max(...stroke.sideWeights) : stroke.width
    const extra = width * 2
    if (extra > pad) pad = extra
  }
  for (const item of node.effects) {
    if (!item.visible) continue
    let extent = Math.abs(item.radius) * 3 + Math.abs(item.spread || 0) + Math.abs(item.x || 0) + Math.abs(item.y || 0)
    if (item.kind === 'zoom-blur') extent = Math.max(extent, refZoomBlurPad(node, item))
    if (extent > pad) pad = extent
  }
  const scaled = pad * scale
  return Number.isFinite(scaled) && scaled <= 4096 ? scaled : Number.NaN
}

function refPaddedCompositeBounds(entry: RotationCompositeEntry, node: DesignNode | undefined): Bounds | null {
  const base = entry.hitBounds ?? entry.bounds
  if (![base.x, base.y, base.width, base.height].every(Number.isFinite) || base.width < 0 || base.height < 0) return null
  const extra = node ? refRotationPaintPad(node, entry.matrix) : 0
  if (!Number.isFinite(extra)) return null
  const padded = extra > 0
    ? { x: base.x - extra, y: base.y - extra, width: base.width + extra * 2, height: base.height + extra * 2 }
    : base
  if (padded.width <= REF_AREA_EPS && padded.height <= REF_AREA_EPS) return null
  const minSpan = 2
  const x = padded.width < minSpan ? padded.x - (minSpan - padded.width) / 2 : padded.x
  const y = padded.height < minSpan ? padded.y - (minSpan - padded.height) / 2 : padded.y
  const width = Math.max(minSpan, padded.width)
  const height = Math.max(minSpan, padded.height)
  return refFiniteCompositeBox({ x, y, width, height }) ? { x, y, width, height } : null
}

function refSubtreeHasBackdropEffect(document: Parameters<typeof rotationCompositePlan>[0]['document'], rootId: string): boolean {
  const stack = [rootId]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop() as string
    if (seen.has(id)) continue
    seen.add(id)
    const item = document.nodes[id]
    if (!item || !item.visible) continue
    if (item.effects.some(effectItem => effectItem.visible &&
        (effectItem.kind === 'background-blur' || effectItem.kind === 'glass'))) return true
    for (const child of item.children) stack.push(child)
  }
  return false
}

function refSameOptionalBounds(a: Bounds | undefined, b: Bounds | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return Math.abs(a.x - b.x) <= REF_AREA_EPS && Math.abs(a.y - b.y) <= REF_AREA_EPS &&
    Math.abs(a.width - b.width) <= REF_AREA_EPS && Math.abs(a.height - b.height) <= REF_AREA_EPS
}

function refRotationCompositePlan(input: Parameters<typeof rotationCompositePlan>[0]): RotationCompositePlan | null {
  const { document, pageId, ids, entries } = input
  const page = document.pages.find(item => item.id === pageId)
  if (!page || ids.length < 1 || ids.length > 64 || new Set(ids).size !== ids.length) return null
  const byId = new Map(entries.map(entry => [entry.id, entry]))
  const selected = new Set(ids)
  if (ids.some(id => !byId.has(id) || !document.nodes[id]?.visible)) return null
  const roots = ids.filter(id => !(byId.get(id) as RotationCompositeEntry).ancestors.some(ancestor => selected.has(ancestor)))
  if (!roots.length) return null
  for (const rootId of roots) {
    if (refSubtreeHasBackdropEffect(document, rootId)) return null
    for (const ancestorId of (byId.get(rootId) as RotationCompositeEntry).ancestors) {
      const ancestor = document.nodes[ancestorId]
      if (ancestor?.booleanOperation || (ancestor?.layout && ancestor.layout.mode !== 'none')) return null
    }
  }
  const subtreeBounds = new Map<string, Bounds>()
  const addBounds = (id: string, box: Bounds) => {
    const previous = subtreeBounds.get(id)
    subtreeBounds.set(id, previous ? unionBounds([previous, box]) : box)
  }
  for (const entry of entries) {
    const node = document.nodes[entry.id]
    if (!node?.visible) continue
    const box = refPaddedCompositeBounds(entry, node)
    if (!box) continue
    addBounds(entry.id, box)
    for (const ancestor of entry.ancestors) addBounds(ancestor, box)
  }
  const rootSet = new Set(roots)
  const ancestorIds = new Set<string>()
  for (const rootId of roots) {
    for (const ancestorId of (byId.get(rootId) as RotationCompositeEntry).ancestors) ancestorIds.add(ancestorId)
  }
  const rawSprites: RotationCompositeSprite[] = []
  for (const rootId of roots) {
    const node = document.nodes[rootId]
    const entry = byId.get(rootId) as RotationCompositeEntry
    let box = subtreeBounds.get(rootId)
    if (!box || !refFiniteCompositeBox(box)) return null
    const ownBox = refPaddedCompositeBounds(entry, node)
    if (!ownBox || !refFiniteCompositeBox(ownBox)) return null
    let clip: Bounds | undefined
    const ancestors: { node: DesignNode; matrix: Matrix }[] = []
    for (const ancestorId of entry.ancestors) {
      const ancestorNode = document.nodes[ancestorId]
      const ancestorEntry = byId.get(ancestorId)
      if (!ancestorNode || !ancestorEntry) return null
      ancestors.push({ node: ancestorNode, matrix: ancestorEntry.matrix })
      if (ancestorNode.clip) {
        const ancestorBox = refAxisAlignedBox(ancestorNode, ancestorEntry.matrix)
        if (!ancestorBox) return null
        const next = clip ? refIntersectArea(clip, ancestorBox) : ancestorBox
        if (!next) return null
        clip = next
      }
    }
    if (node?.clip) {
      const ownClip = refAxisAlignedBox(node, entry.matrix)
      if (ownClip) {
        const content = refIntersectArea(box, ownClip)
        box = content ? unionBounds([ownBox, content]) : ownBox
      } else box = unionBounds([box, ownBox])
    } else {
      box = unionBounds([box, ownBox])
    }
    if (clip) {
      const clipped = refIntersectArea(box, clip)
      if (!clipped) return null
      box = clipped
    }
    const parentId = entry.ancestors.at(-1)
    const parentNode = parentId ? document.nodes[parentId] : undefined
    const proven = refProveRotationBackdrop(page.background, document.nodes, box, ancestors)
    if (!proven?.holes.length) return null
    const holeColor = proven.holes[0].color
    if (proven.holes.some(hole => hole.color !== holeColor)) return null
    rawSprites.push({
      box,
      ...(clip ? { clip } : {}),
      holes: proven.holes,
      fallbackHoleColor: gestureHoleColor(document, pageId, parentNode),
    })
  }
  const merged: RotationCompositeSprite[] = []
  for (const candidate of rawSprites) {
    let current = candidate
    let didMerge = true
    while (didMerge) {
      didMerge = false
      for (let index = merged.length - 1; index >= 0; index -= 1) {
        const existing = merged[index]
        if (!intersects(existing.box, current.box)) continue
        if (!refSameOptionalBounds(existing.clip, current.clip)) return null
        const existingColor = existing.holes?.[0]?.color
        const currentColor = current.holes?.[0]?.color
        if (!existing.holes || !current.holes || existingColor !== currentColor) return null
        current = {
          box: unionBounds([existing.box, current.box]),
          ...(existing.clip ? { clip: existing.clip } : {}),
          holes: [...existing.holes, ...current.holes],
          fallbackHoleColor: existing.fallbackHoleColor,
        }
        merged.splice(index, 1)
        didMerge = true
      }
    }
    merged.push(current)
  }
  for (const entry of entries) {
    if (rootSet.has(entry.id) || ancestorIds.has(entry.id)) continue
    if (entry.ancestors.some(ancestor => rootSet.has(ancestor))) continue
    const stationary = document.nodes[entry.id]
    if (!stationary?.visible) continue
    const bounds = refPaddedCompositeBounds(entry, stationary)
    if (!bounds) continue
    if (merged.some(sprite => intersects(sprite.box, bounds))) return null
  }
  return { sprites: merged, ids: [...roots] }
}

function seededRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), 1 | state)
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

test('rotationCompositePlan differentially matches the old full-scan reference across randomized entries, duplicates and missing entries', () => {
  const random = seededRandom(0x51ed270b)
  const between = (min: number, max: number) => min + (max - min) * random()
  let nonNull = 0
  let duplicateCases = 0
  let missingCases = 0
  for (let iteration = 0; iteration < 60; iteration += 1) {
    const doc = blank(`Composite fuzz ${iteration}`)
    const page = doc.pages[0]
    page.background = random() < 0.8 ? '#ffffff' : (random() < 0.5 ? '#112233' : '#ffffff80')
    const frame = (x: number, y: number, width: number, height: number) => {
      const item = node('frame', x, y, width, height)
      item.fills = [paint(random() < 0.9 ? '#336699' : '#33669980')]
      item.transform = [between(0.6, 1.4), 0, 0, between(0.6, 1.4), x, y]
      item.clip = random() < 0.5
      if (random() < 0.06) item.cornerRadius = 4
      if (random() < 0.05) item.opacity = 0.5
      if (random() < 0.04) item.visible = false
      if (random() < 0.12) item.effects = [{ ...effect('shadow'), radius: between(1, 12), x: between(-4, 4), y: between(-4, 4), spread: between(0, 3) }]
      if (random() < 0.06) item.effects = [effect('background-blur')]
      if (random() < 0.1) item.strokes = [{ id: `frame-stroke-${iteration}`, paint: paint('#222222'), width: between(1, 5), visible: true, align: 'center', cap: 'round', join: 'round', dash: '' }]
      return item
    }
    const shape = (x: number, y: number) => {
      const kinds = ['rectangle', 'ellipse', 'vector', 'text'] as const
      const item = node(kinds[Math.floor(random() * kinds.length)], x, y, between(20, 90), between(18, 70))
      item.fills = [paint('#ff0000')]
      item.transform = [between(0.55, 1.6), 0, 0, between(0.55, 1.6), x, y]
      if (random() < 0.2) item.radii = [between(0, 8), 0, 0, 0]
      if (random() < 0.35) {
        item.strokes = [{ id: `stroke-${iteration}`, paint: paint('#111111'), width: between(0, 14), visible: true, align: 'center', cap: 'round', join: 'round', dash: '' }]
        if (random() < 0.2) item.strokes[0].sideWeights = [between(0, 8), 0, between(0, 6), 0]
      }
      if (random() < 0.3) {
        const kind = random() < 0.25 ? 'zoom-blur' : 'shadow'
        item.effects = [{ ...effect(kind), radius: between(0, 16), x: between(-6, 6), y: between(-6, 6), spread: between(0, 4) }]
        if (kind === 'zoom-blur') item.effects[0].zoomBlur = { amount: between(0, 30), center: [random(), random()] }
      }
      if (random() < 0.05) item.visible = false
      return item
    }
    const parentA = frame(20, 20, 180, 140)
    const parentB = frame(240, 60, 150, 120)
    const childA = shape(40, 50)
    const grandA = shape(10, 10)
    const childB = shape(270, 90)
    const topShape = shape(120, 230)
    const stationary = shape(330, 210)
    const hidden = shape(150, 30)
    hidden.visible = false
    if (random() < 0.35) {
      grandA.transform = [1, 0, 0, 1, 12, 16]
      childA.kind = 'frame'
      childA.children = [grandA.id]
    }
    parentA.children = [childA.id]
    parentB.children = [childB.id]
    doc.nodes = {
      [parentA.id]: parentA, [parentB.id]: parentB, [childA.id]: childA, [grandA.id]: grandA,
      [childB.id]: childB, [topShape.id]: topShape, [stationary.id]: stationary, [hidden.id]: hidden,
    }
    page.children = [parentA.id, parentB.id, topShape.id, stationary.id, hidden.id]
    let entries: RotationCompositeEntry[] = scene(doc, page.id).map(entry => ({ ...entry }))
    const baseStationary = entries.find(entry => entry.id === stationary.id) as RotationCompositeEntry | undefined
    if (baseStationary) {
      const extraCount = Math.floor(random() * 3)
      for (let index = 0; index < extraCount; index += 1) {
        const near = random() < 0.5
        const width = random() < 0.15 ? 0 : (random() < 0.1 ? -5 : between(0, 40))
        const height = random() < 0.15 ? 0 : between(0, 40)
        entries.splice(Math.floor(random() * (entries.length + 1)), 0, {
          ...baseStationary,
          id: random() < 0.3 ? hidden.id : stationary.id,
          bounds: near ? { x: between(10, 180), y: between(10, 180), width, height } : { x: between(700, 900), y: between(700, 900), width, height },
          hitBounds: random() < 0.4 ? { x: between(10, 180), y: between(10, 180), width: between(0, 50), height: between(0, 50) } : undefined,
        })
      }
    }
    if (random() < 0.35 && entries.length) {
      const source = entries[Math.floor(random() * entries.length)]
      const target = { ...source, bounds: { x: between(0, 200), y: between(0, 200), width: between(0, 100), height: between(0, 100) } }
      if (random() < 0.4) target.hitBounds = { x: between(0, 200), y: between(0, 200), width: between(0, 50), height: between(0, 50) }
      if (random() < 0.4) target.matrix = [between(0.5, 1.5), 0, 0, between(0.5, 1.5), between(0, 200), between(0, 200)]
      if (random() < 0.25) target.ancestors = random() < 0.5 ? [] : [parentA.id]
      entries.splice(random() < 0.7 ? entries.length : Math.floor(random() * entries.length), 0, target)
      duplicateCases += 1
    }
    if (random() < 0.2 && entries.length) {
      entries.splice(Math.floor(random() * entries.length), 1)
      missingCases += 1
    }
    const selections = [
      [parentA.id], [childA.id], [parentB.id, childB.id], [parentA.id, childA.id],
      [childA.id, grandA.id], [topShape.id], [topShape.id, childB.id], [stationary.id],
      [hidden.id], [parentA.id, topShape.id], [childA.id, childB.id, topShape.id],
    ]
    const ids = selections[Math.floor(random() * selections.length)]
    const input = { document: doc, pageId: page.id, ids, entries }
    const actual = rotationCompositePlan(input)
    const reference = refRotationCompositePlan(input)
    expect(actual, `iteration ${iteration} ids=${ids.join(',')}`).toStrictEqual(reference)
    if (actual) nonNull += 1
  }
  expect(nonNull).toBeGreaterThan(5)
  expect(duplicateCases).toBeGreaterThan(5)
  expect(missingCases).toBeGreaterThan(3)
})

test('prepareRotationSource reuses static proofs while revalidating mutable inputs, degrees and obstacles', () => {
  const bar = node('rectangle', 0, 0, 100, 10)
  const obstacle = { x: 49.5, y: 39.125, width: 1.25, height: 1.5 }
  const packed = new Float64Array([obstacle.x, obstacle.y, obstacle.width, obstacle.height])
  const barInput: RotationSourceInput = {
    ...base, node: bar, world: bar.transform, center: { x: 50, y: 5 }, degrees: 0, others: packed,
  }
  const prepared = prepareRotationSource(barInput)
  expect(prepared).not.toBeNull()
  expect(prepareRotationSource(barInput)).toBe(prepared)
  const first = rotationSourcePlan({ ...barInput, degrees: 0 }, prepared)
  expect(first).not.toBeNull()
  expect(first).toEqual(rotationSourcePlan({ ...barInput, degrees: 0 }))
  expect(rotationSourcePlan({ ...barInput, degrees: 90 }, prepared)).toBeNull()
  expect(rotationSourcePlan({ ...barInput, degrees: 0 }, prepared)).not.toBeNull()
  packed[0] = 1000
  packed[1] = 1000
  expect(rotationSourcePlan({ ...barInput, degrees: 90 }, prepared)).not.toBeNull()

  const parent = node('frame', 0, 0, 100, 100)
  parent.clip = true
  parent.fills[0].color = '#00ff00'
  const shape = node('rectangle', 80, 40, 80, 40)
  shape.fills[0].color = '#ff0000'
  parent.children = [shape.id]
  const nodes: Record<string, DesignNode> = { [parent.id]: parent, [shape.id]: shape }
  const world: Matrix = [1, 0, 0, 1, 80, 40]
  const nested: RotationSourceInput = {
    ...base, node: shape, world, parent, degrees: 0, center: { x: 120, y: 60 },
    ancestors: [{ node: parent, matrix: parent.transform }], nodes, others: [],
  }
  const preparedNested = prepareRotationSource(nested)
  expect(preparedNested).not.toBeNull()
  const initial = rotationSourcePlan(nested, preparedNested)
  expect(initial).not.toBeNull()
  expect(initial?.clip).toEqual({ x: 0, y: 0, width: 100, height: 100 })
  expect(initial?.paint).toEqual({ kind: 'solid', color: '#ff0000' })

  shape.fills[0].color = '#0000ff'
  const recolored = rotationSourcePlan(nested, preparedNested)
  expect(recolored?.paint).toEqual({ kind: 'solid', color: '#0000ff' })
  shape.visible = false
  expect(rotationSourcePlan(nested, preparedNested)).toBeNull()
  shape.visible = true
  expect(rotationSourcePlan(nested, preparedNested)).not.toBeNull()

  world[4] = 90
  const moved = rotationSourcePlan(nested, preparedNested)
  expect(moved?.box.x).toBe(90)
  expect(moved?.holes).not.toEqual(recolored?.holes)

  parent.transform[4] = 10
  const clipped = rotationSourcePlan(nested, preparedNested)
  expect(clipped?.clip).toEqual({ x: 10, y: 0, width: 100, height: 100 })

  const mask = node('rectangle', 0, 0, 0, 0)
  mask.mask = true
  parent.children.push(mask.id)
  nodes[mask.id] = mask
  expect(rotationSourcePlan(nested, preparedNested)).toBeNull()
})

test('gesture-private rotation plans reuse one static plan and keep per-angle collision admission', () => {
  const bar = node('rectangle', 0, 0, 100, 10)
  bar.fills[0].color = '#ff0000'
  const obstacle = { x: 49.5, y: 39.125, width: 1.25, height: 1.5 }
  const packed = new Float64Array([obstacle.x, obstacle.y, obstacle.width, obstacle.height])
  const input: RotationSourceInput = {
    ...base, node: bar, world: bar.transform, center: { x: 50, y: 5 }, degrees: 0, others: packed,
  }
  const prepared = prepareRotationSource(input)
  const gesture = prepareRotationGesturePlan(input)
  expect(prepared).not.toBeNull()
  expect(gesture).not.toBeNull()
  for (const degrees of [0, 15, 45, 75]) {
    expect(gesture!.plan(degrees)).toEqual(rotationSourcePlan({ ...input, degrees }, prepared))
  }
  expect(gesture!.plan(0)).toBe(gesture!.plan(0))
  expect(gesture!.plan(90)).toBeNull()
  expect(gesture!.plan(Number.NaN)).toBeNull()
  packed[0] = 1000
  packed[1] = 1000
  expect(gesture!.plan(90)).not.toBeNull()
})

test('rotation gesture obstacle collection packs once, excludes moving subtrees and keeps near bounds', () => {
  const parent = node('frame', 0, 0, 400, 400)
  const shape = node('rectangle', 0, 0, 100, 10)
  const child = node('rectangle', 10, 10, 20, 20)
  const near = node('rectangle', 49.5, 39.125, 1.25, 1.5)
  const far = node('rectangle', 2000, 2000, 10, 10)
  const nodes: Record<string, DesignNode> = {
    [parent.id]: parent, [shape.id]: shape, [child.id]: child, [near.id]: near, [far.id]: far,
  }
  const entry = (item: DesignNode, ancestors: string[], bounds = {
    x: item.transform[4], y: item.transform[5], width: item.width, height: item.height,
  }): SceneEntry => ({
    id: item.id, parent: ancestors.at(-1) ?? '', matrix: item.transform, bounds,
    depth: ancestors.length, ancestors, locked: false,
  })
  const entries: SceneEntry[] = [
    entry(parent, []),
    entry(shape, [parent.id], { x: 0, y: 0, width: 100, height: 10 }),
    entry(child, [parent.id, shape.id], { x: 10, y: 10, width: 20, height: 20 }),
    entry(near, [parent.id], { x: 49.5, y: 39.125, width: 1.25, height: 1.5 }),
    entry(far, [parent.id], { x: 2000, y: 2000, width: 10, height: 10 }),
  ]
  const index = new Map(entries.map(item => [item.id, item]))
  const center = { x: 50, y: 5 }
  const candidate = { x: 0, y: 0, width: 100, height: 10 }
  const collected = collectRotationGestureObstacles(nodes, entries, [shape.id, child.id], candidate, center, index)
  expect(collected?.ancestors).toEqual([{ node: parent, matrix: parent.transform }])
  expect(Array.from(collected?.others ?? [])).toEqual([49.5, 39.125, 1.25, 1.5])
  expect(collectRotationGestureObstacles(nodes, entries, [shape.id, child.id], candidate, center))
    .toEqual(collected)
  expect(collectRotationGestureObstacles(nodes, entries, ['missing'], candidate, center, index)).toBeNull()
  const gone = { ...nodes }
  delete gone[parent.id]
  expect(collectRotationGestureObstacles(gone, entries, [shape.id], candidate, center, index)).toBeNull()
})

type CaptureContext = {
  drawImage: ReturnType<typeof vi.fn>
  getImageData: ReturnType<typeof vi.fn>
  setTransform: ReturnType<typeof vi.fn>
}

function rectMock(x: number, y: number, width: number, height: number): DOMRect {
  return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height, toJSON() {} } as DOMRect
}

function fakeCaptureContext(): CaptureContext {
  return {
    drawImage: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4)
      for (let index = 0; index < data.length; index += 4) {
        data[index] = 245; data[index + 1] = 245; data[index + 2] = 245; data[index + 3] = 255
      }
      return { data }
    }),
    setTransform: vi.fn(),
  }
}

test('mountRotationComposite snapshots only the sprite crop union with integer origin and cached styles', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const presentation = document.createElement('div')
  presentation.className = 'kernel-presentation'
  presentation.dataset.presentationReady = 'true'
  host.append(presentation)
  const sourceA = document.createElement('canvas')
  const sourceB = document.createElement('canvas')
  const sourceC = document.createElement('canvas')
  for (const source of [sourceA, sourceB, sourceC]) {
    source.width = 400
    source.height = 300
    presentation.append(source)
    vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(rectMock(0, 0, 200, 150))
  }
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(rectMock(0, 0, 200, 150))
  const styleMap = new Map<Element, { visibility: string; display: string; zIndex: string }>([
    [sourceA, { visibility: 'visible', display: 'block', zIndex: '2' }],
    [sourceB, { visibility: 'visible', display: 'block', zIndex: '1' }],
    [sourceC, { visibility: 'visible', display: 'block', zIndex: '1' }],
  ])
  const styleCalls = new Map<Element, number>()
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element: Element) => {
    styleCalls.set(element, (styleCalls.get(element) ?? 0) + 1)
    return (styleMap.get(element) ?? { visibility: 'visible', display: 'block', zIndex: '0' }) as CSSStyleDeclaration
  })
  const originalRatio = window.devicePixelRatio
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 })
  const createdCanvases: HTMLCanvasElement[] = []
  const originalCreate = document.createElement.bind(document)
  const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
    const element = originalCreate(tag, options)
    if (tag === 'canvas') createdCanvases.push(element as HTMLCanvasElement)
    return element
  }) as typeof document.createElement)
  const contexts = new Map<HTMLCanvasElement, CaptureContext>()
  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let context = contexts.get(this)
    if (!context) {
      context = fakeCaptureContext()
      contexts.set(this, context)
    }
    return context as unknown as CanvasRenderingContext2D
  } as unknown as typeof HTMLCanvasElement.prototype.getContext)
  const plan: RotationCompositePlan = {
    ids: ['a', 'b'],
    sprites: [
      { box: { x: 10, y: 20, width: 30, height: 20 }, fallbackHoleColor: '#123456' },
      { box: { x: 120, y: 90, width: 40, height: 30 }, fallbackHoleColor: '#123456' },
    ],
  }
  let layer: ReturnType<typeof mountRotationComposite> = null
  try {
    layer = mountRotationComposite(host, {
      plan, view, viewport: { width: 200, height: 150 },
      corners: boxPoints({ x: 10, y: 20, width: 150, height: 80 }),
      drawSelection: false, ids: ['a', 'b'],
    })
    expect(layer).not.toBeNull()
    expect(createdCanvases).toHaveLength(3)
    const background = createdCanvases[0]
    expect(background.width).toBe(310)
    expect(background.height).toBe(210)
    const backgroundContext = contexts.get(background)
    expect(backgroundContext?.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, -15, -35)
    expect(backgroundContext?.drawImage.mock.calls.map(call => call[0])).toEqual([sourceB, sourceC, sourceA])
    expect(backgroundContext?.drawImage).toHaveBeenNthCalledWith(1, sourceB, 0, 0, 200, 150)
    expect(styleCalls.get(sourceA)).toBe(1)
    expect(styleCalls.get(sourceB)).toBe(1)
    expect(styleCalls.get(sourceC)).toBe(1)
    const foregroundA = createdCanvases[1]
    expect(foregroundA.width).toBe(68)
    expect(foregroundA.height).toBe(48)
    expect(contexts.get(foregroundA)?.drawImage).toHaveBeenCalledWith(background, 1, 1, 68, 48, 0, 0, 68, 48)
    const foregroundB = createdCanvases[2]
    expect(foregroundB.width).toBe(88)
    expect(foregroundB.height).toBe(68)
    expect(contexts.get(foregroundB)?.drawImage).toHaveBeenCalledWith(background, 221, 141, 88, 68, 0, 0, 88, 68)
    expect(backgroundContext?.getImageData).toHaveBeenCalledWith(0, 0, 70, 1)
    expect(backgroundContext?.getImageData).toHaveBeenCalledWith(220, 140, 90, 1)
    const patches = host.querySelectorAll<HTMLElement>('[data-testid="rotation-composite-hole"]')
    expect(patches).toHaveLength(2)
    expect(patches[0].dataset.holeColor).toBe('rgb(245, 245, 245)')
    const sprites = host.querySelectorAll<HTMLElement>('[data-testid="rotation-composite-sprite"]')
    expect(sprites[0].style.left).toBe('8px')
    expect(sprites[0].style.top).toBe('18px')
    expect(sprites[1].style.left).toBe('118px')
    expect(sprites[1].style.top).toBe('88px')
  } finally {
    layer?.destroy()
    createSpy.mockRestore()
    getContextSpy.mockRestore()
    vi.restoreAllMocks()
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: originalRatio })
    host.remove()
  }
})

test('mountRotationComposite validates sprite geometry and full-viewport budget before allocating a capture canvas', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const presentation = document.createElement('div')
  presentation.className = 'kernel-presentation'
  presentation.dataset.presentationReady = 'true'
  host.append(presentation)
  const source = document.createElement('canvas')
  source.width = 10
  source.height = 10
  presentation.append(source)
  const hostRect = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(rectMock(0, 0, 200, 150))
  const originalRatio = window.devicePixelRatio
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 })
  let created = 0
  const originalCreate = document.createElement.bind(document)
  const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
    if (tag === 'canvas') created += 1
    return originalCreate(tag, options)
  }) as typeof document.createElement)
  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  const plan: RotationCompositePlan = {
    ids: ['a'],
    sprites: [{ box: { x: -100, y: -100, width: 50, height: 50 }, fallbackHoleColor: '#ffffff' }],
  }
  let layer: ReturnType<typeof mountRotationComposite> = null
  try {
    layer = mountRotationComposite(host, {
      plan, view, viewport: { width: 200, height: 150 },
      corners: boxPoints({ x: 0, y: 0, width: 50, height: 50 }), drawSelection: false, ids: ['a'],
    })
    expect(layer).toBeNull()
    expect(created).toBe(0)
    expect(getContextSpy).not.toHaveBeenCalled()

    hostRect.mockReturnValue(rectMock(0, 0, 3000, 2000))
    const hugePlan: RotationCompositePlan = {
      ids: ['a'],
      sprites: [{ box: { x: 10, y: 10, width: 20, height: 20 }, fallbackHoleColor: '#ffffff' }],
    }
    layer = mountRotationComposite(host, {
      plan: hugePlan, view, viewport: { width: 3000, height: 2000 },
      corners: boxPoints({ x: 10, y: 10, width: 20, height: 20 }), drawSelection: false, ids: ['a'],
    })
    expect(layer).toBeNull()
    expect(created).toBe(0)
    expect(getContextSpy).not.toHaveBeenCalled()
  } finally {
    createSpy.mockRestore()
    getContextSpy.mockRestore()
    vi.restoreAllMocks()
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: originalRatio })
    host.remove()
  }
})

test('mountRotationComposite samples and crops in full viewport coordinates through the snapshot origin', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const presentation = document.createElement('div')
  presentation.className = 'kernel-presentation'
  presentation.dataset.presentationReady = 'true'
  host.append(presentation)
  const source = document.createElement('canvas')
  source.width = 400
  source.height = 300
  presentation.append(source)
  vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(rectMock(0, 0, 200, 150))
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(rectMock(0, 0, 200, 150))
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({ visibility: 'visible', display: 'block', zIndex: '0' } as CSSStyleDeclaration)
  const originalRatio = window.devicePixelRatio
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 2 })
  const createdCanvases: HTMLCanvasElement[] = []
  const originalCreate = document.createElement.bind(document)
  const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
    const element = originalCreate(tag, options)
    if (tag === 'canvas') createdCanvases.push(element as HTMLCanvasElement)
    return element
  }) as typeof document.createElement)
  const contexts = new Map<HTMLCanvasElement, CaptureContext>()
  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let context = contexts.get(this)
    if (!context) {
      context = fakeCaptureContext()
      contexts.set(this, context)
    }
    return context as unknown as CanvasRenderingContext2D
  } as unknown as typeof HTMLCanvasElement.prototype.getContext)
  const plan: RotationCompositePlan = {
    ids: ['a', 'b'],
    sprites: [
      { box: { x: 150, y: 40, width: 45, height: 30 }, fallbackHoleColor: '#123456' },
      { box: { x: 170, y: 40, width: 28, height: 30 }, fallbackHoleColor: '#123456' },
    ],
  }
  let layer: ReturnType<typeof mountRotationComposite> = null
  try {
    layer = mountRotationComposite(host, {
      plan, view, viewport: { width: 200, height: 150 },
      corners: boxPoints({ x: 150, y: 40, width: 48, height: 30 }),
      drawSelection: false, ids: ['a', 'b'],
    })
    expect(layer).not.toBeNull()
    expect(createdCanvases).toHaveLength(3)
    const background = createdCanvases[0]
    expect(background.width).toBe(105)
    expect(background.height).toBe(70)
    const backgroundContext = contexts.get(background)
    expect(backgroundContext?.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, -295, -75)
    const foregroundA = createdCanvases[1]
    expect(contexts.get(foregroundA)?.drawImage).toHaveBeenCalledWith(background, 1, 1, 98, 68, 0, 0, 98, 68)
    const foregroundB = createdCanvases[2]
    expect(contexts.get(foregroundB)?.drawImage).toHaveBeenCalledWith(background, 41, 1, 64, 68, 0, 0, 64, 68)
    expect(backgroundContext?.getImageData).toHaveBeenCalledTimes(4)
    expect(backgroundContext?.getImageData).toHaveBeenCalledWith(0, 0, 100, 1)
    const patches = host.querySelectorAll<HTMLElement>('[data-testid="rotation-composite-hole"]')
    expect(patches).toHaveLength(2)
    expect(patches[0].dataset.holeColor).toBe('rgb(245, 245, 245)')
    expect(patches[1].dataset.holeColor).toBe('#123456')
  } finally {
    layer?.destroy()
    createSpy.mockRestore()
    getContextSpy.mockRestore()
    vi.restoreAllMocks()
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: originalRatio })
    host.remove()
  }
})

test('mountRotationComposite supports custom capturePresentation snapshots without origin metadata', () => {
  const host = document.createElement('div')
  document.body.append(host)
  const shot = document.createElement('canvas')
  shot.width = 500
  shot.height = 400
  const contexts = new Map<HTMLCanvasElement, CaptureContext>()
  const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    let context = contexts.get(this)
    if (!context) {
      context = fakeCaptureContext()
      contexts.set(this, context)
    }
    return context as unknown as CanvasRenderingContext2D
  } as unknown as typeof HTMLCanvasElement.prototype.getContext)
  const createdCanvases: HTMLCanvasElement[] = []
  const originalCreate = document.createElement.bind(document)
  const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
    const element = originalCreate(tag, options)
    if (tag === 'canvas') createdCanvases.push(element as HTMLCanvasElement)
    return element
  }) as typeof document.createElement)
  const plan: RotationCompositePlan = {
    ids: ['a'],
    sprites: [{ box: { x: 60, y: 60, width: 80, height: 60 }, fallbackHoleColor: '#123456' }],
  }
  let layer: ReturnType<typeof mountRotationComposite> = null
  try {
    layer = mountRotationComposite(host, {
      plan, view, viewport: { width: 500, height: 400 },
      corners: boxPoints({ x: 60, y: 60, width: 80, height: 60 }),
      drawSelection: false, ids: ['a'],
      capturePresentation: () => ({ canvas: shot, width: 500, height: 400, pixelRatio: 1 }),
    })
    expect(layer).not.toBeNull()
    expect(createdCanvases).toHaveLength(1)
    const foreground = createdCanvases[0]
    expect(foreground.width).toBe(84)
    expect(foreground.height).toBe(64)
    expect(contexts.get(foreground)?.drawImage).toHaveBeenCalledWith(shot, 58, 58, 84, 64, 0, 0, 84, 64)
    expect(contexts.get(shot)?.getImageData).toHaveBeenCalledWith(57, 57, 86, 1)
    const patch = host.querySelector<HTMLElement>('[data-testid="rotation-composite-hole"]')
    expect(patch?.dataset.holeColor).toBe('rgb(245, 245, 245)')
  } finally {
    layer?.destroy()
    createSpy.mockRestore()
    getContextSpy.mockRestore()
    vi.restoreAllMocks()
    host.remove()
  }
})

test('#7729 equivalent independent stroke widths reserve the same rotation capture box',()=>{
  function box(useLayer:boolean) {
    const layer=node('rectangle',500,0,100,100)
    const border=stroke('#000000',1)
    if (useLayer) layer.strokeWeights=[40,0,0,0]
    else border.sideWeights=[40,0,0,0]
    layer.strokes=[border]
    const doc=docWith([layer])
    const pageId=doc.pages[0].id
    return rotationCompositePlan({document:doc,pageId,ids:[layer.id],entries:scene(doc,pageId)})!.sprites[0].box
  }
  expect(box(true)).toEqual(box(false))
  expect(box(true).width).toBeGreaterThanOrEqual(260)
})

test('ancestor side strokes invalidate a cached rotation backdrop even at zero uniform width', () => {
  const shape = rect('#ff0000')
  const parent = node('frame', -200, -200, 600, 600)
  parent.fills = [paint('#ffffff')]
  const edge = stroke('#333333', 0)
  edge.sideWeights = [0, 0, 0, 0]
  parent.strokes = [edge]
  const input = { ...base, node: shape, world: shape.transform, parent, ancestors: [{ node: parent, matrix: parent.transform }] }
  const prepared = prepareRotationSource(input)
  expect(rotationSourcePlan(input, prepared)).not.toBeNull()
  edge.sideWeights[2] = 8
  expect(rotationSourcePlan(input, prepared)).toBeNull()
  edge.sideWeights[2] = 0
  parent.strokeWeights = [0, 4, 0, 0]
  expect(rotationSourcePlan(input, prepared)).toBeNull()
})

test('an infinite viewport never mounts rotation chrome', () => {
  const shape = rect('#ff0000')
  const plan = rotationSourcePlan({ ...base, node: shape, world: shape.transform })!
  const host = document.createElement('div')
  const layer = mountRotationSource(host, {
    plan, view, viewport: { width: Infinity, height: 100 },
    corners: boxPoints(source), drawSelection: true, ids: [shape.id],
  })
  expect(layer).toBeNull()
  expect(host.childNodes.length).toBe(0)
})

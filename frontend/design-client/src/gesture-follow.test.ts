// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { apply, around, rotate, translate } from './geometry'
import { elementMatrix, followCamera, mountGestureFollow, isolatedGestureCrop, gestureHoleColor, screenWarp, visibleFollowBox, fillHoleFromBorder, cpuLeafTranslationPlan, retargetGestureFollowHold } from './gesture-follow'
import { effect } from './model'

test('a world translation becomes the same screen translation at the crop origin', () => {
  const view = { x: 10, y: 20, zoom: 2 }
  const warp = screenWarp(view, translate(3, -4))
  expect(warp).toEqual([1, 0, 0, 1, 6, -8])
  const local = elementMatrix(warp!, { x: 12, y: 24 })
  expect(local[4]).toBeCloseTo(6)
  expect(local[5]).toBeCloseTo(-8)
  const screen = { x: 12 + local[4], y: 24 + local[5] }
  expect(screen).toEqual({ x: 18, y: 16 })
})

test('rotation around the world origin maps the snapshot corner with the selection', () => {
  const view = { x: 0, y: 0, zoom: 1 }
  const delta = around({ x: 0, y: 0 }, rotate(90))
  const warp = screenWarp(view, delta)!
  const crop = { x: 10, y: 0 }
  const local = elementMatrix(warp, crop)
  const moved = { x: crop.x + local[4], y: crop.y + local[5] }
  expect(moved.x).toBeCloseTo(0)
  expect(moved.y).toBeCloseTo(10)
  const corner = apply(followCamera(view), apply(delta, { x: 10, y: 0 }))
  expect(corner.x).toBeCloseTo(moved.x)
  expect(corner.y).toBeCloseTo(moved.y)
})

test('the punched hole uses a solid parent fill, otherwise the page background', () => {
  const document = blank()
  document.pages[0].background = '#eeeeee'
  const frame = node('frame', 0, 0, 100, 80)
  frame.fills = [{ ...frame.fills[0], kind: 'solid', color: '#336699', visible: true, opacity: 1 }]
  expect(gestureHoleColor(document, document.pages[0].id, frame)).toBe('#336699')
  frame.fills[0].visible = false
  expect(gestureHoleColor(document, document.pages[0].id, frame)).toBe('#eeeeee')
  expect(gestureHoleColor(document, document.pages[0].id, undefined)).toBe('#eeeeee')
})

test('follow crops stay inside the viewport instead of failing at the edge', () => {
  const view = { x: 0, y: 0, zoom: 2 }
  const fitted = visibleFollowBox({ x: -40, y: 10, width: 80, height: 30 }, view, 100, 80)
  expect(fitted?.x).toBeGreaterThan(0)
  expect(fitted!.x + fitted!.width).toBeLessThan(50)
  expect(visibleFollowBox({ x: 1000, y: 1000, width: 10, height: 10 }, view, 100, 80)).toBeNull()
})

test('a singular camera does not invent a follow warp', () => {
  expect(screenWarp({ x: 0, y: 0, zoom: 0 }, translate(1, 1))).toBeNull()
  expect(screenWarp({ x: 0, y: 0, zoom: 1 }, [1, 0, 0, 0, 0, 0])).toBeNull()
})

test('an isolated screen crop excludes a stationary neighbor at both ends of a drag', () => {
  const box={x:110,y:100,width:20,height:20}, neighbor={x:160,y:100,width:16,height:16}
  const view={x:0,y:0,zoom:1}
  expect(isolatedGestureCrop(box,[neighbor],view,[1,0,0,1,180,0],460,275)).toEqual(box)
  expect(isolatedGestureCrop(box,[neighbor],view,[1,0,0,1,50,0],460,275)).toBeUndefined()
  expect(isolatedGestureCrop(box,[{...neighbor,x:131}],view,[1,0,0,1,180,0],460,275)).toBeUndefined()
})


test('a cleared rectangle takes the nearest pixel outside its border', () => {
  const width = 5, height = 5, pixels = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < pixels.length; i += 4) { pixels[i] = 20; pixels[i + 3] = 255 }
  const paint = (x: number, y: number, red: number) => { const i = (y * width + x) * 4; pixels[i] = red }
  for (let x = 0; x < width; x++) { paint(x, 0, 90); paint(x, 4, 90) }
  for (let y = 0; y < height; y++) { paint(0, y, 90); paint(4, y, 90) }
  fillHoleFromBorder(pixels, width, height, { x: 1, y: 1, width: 3, height: 3 })
  expect(pixels[(2 * width + 2) * 4]).toBe(90)
  expect(pixels[(1 * width + 1) * 4]).toBe(90)
})

test('fillHoleFromBorder matches the scalar reference for ties, edges, fractions and full-image holes', () => {
  const width = 9, height = 7
  const original = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < original.length; i++) original[i] = (i * 73 + 19) & 255
  const reference = (pixels: Uint8ClampedArray, hole: { x: number; y: number; width: number; height: number }) => {
    const x0 = Math.max(0, Math.floor(hole.x)), y0 = Math.max(0, Math.floor(hole.y))
    const x1 = Math.min(width, Math.ceil(hole.x + hole.width)), y1 = Math.min(height, Math.ceil(hole.y + hole.height))
    if (!(x1 > x0) || !(y1 > y0)) return
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const candidates: Array<[number, number, number]> = [
        [x0 - 1, y, x - (x0 - 1)], [x1, y, x1 - x], [x, y0 - 1, y - (y0 - 1)], [x, y1, y1 - y],
      ]
      let source: [number, number] | null = null, distance = Infinity
      for (const [sx, sy, span] of candidates) {
        if (sx < 0 || sy < 0 || sx >= width || sy >= height || span >= distance) continue
        distance = span; source = [sx, sy]
      }
      if (!source) continue
      const from = (source[1] * width + source[0]) * 4, to = (y * width + x) * 4
      for (let c = 0; c < 4; c++) pixels[to + c] = pixels[from + c]
    }
  }
  const holes = [
    { x: 2, y: 2, width: 3, height: 3 }, { x: 0, y: 0, width: 4, height: 3 },
    { x: 5, y: 4, width: 4, height: 3 }, { x: 1.2, y: 1.8, width: 2.1, height: 1.3 },
    { x: 2.5, y: 2.5, width: 0.1, height: 0.1 }, { x: 0, y: 0, width, height },
    { x: -3, y: -2, width: 2.5, height: 2.5 }, { x: width, y: 0, width: 2, height: 2 },
    { x: 1, y: 1, width: 0, height: 2 }, { x: width + 1, y: height + 1, width: 3, height: 3 },
  ]
  for (const hole of holes) {
    const expected = original.slice(), actual = original.slice()
    reference(expected, hole)
    fillHoleFromBorder(actual, width, height, hole)
    expect(Array.from(actual), JSON.stringify(hole)).toEqual(Array.from(expected))
  }
  // Short buffers are rejected without mutation.
  const short = new Uint8ClampedArray(8)
  fillHoleFromBorder(short, width, height, { x: 1, y: 1, width: 2, height: 2 })
  expect(Array.from(short)).toEqual(new Array(8).fill(0))
})

test('a leaf over an ancestor backdrop can follow, and an overlapping later sibling cannot', () => {
  const document = blank()
  const frame = node('frame', 0, 0, 400, 300)
  frame.effects = [{ ...effect('background-blur'), radius: 16 }]
  const text = node('text', 40, 50, 80, 24)
  const badge = node('rectangle', 300, 20, 24, 24)
  const overlap = node('rectangle', 70, 40, 30, 30)
  frame.children = [text.id, badge.id]
  document.nodes = { [frame.id]: frame, [text.id]: text, [badge.id]: badge, [overlap.id]: overlap }
  document.pages[0].children = [frame.id]
  const entries = [
    { id: frame.id, bounds: { x: 0, y: 0, width: 400, height: 300 } },
    { id: text.id, bounds: { x: 40, y: 50, width: 80, height: 24 } },
    { id: badge.id, bounds: { x: 300, y: 20, width: 24, height: 24 } },
  ]
  const plan = cpuLeafTranslationPlan(document, document.pages[0].id, text.id, entries)
  expect(plan?.box).toEqual({ x: 40, y: 50, width: 80, height: 24 })
  expect(plan?.covers).toEqual([{ x: 300, y: 20, width: 24, height: 24 }])
  frame.clip = true
  expect(cpuLeafTranslationPlan(document, document.pages[0].id, text.id, entries)?.clip).toEqual(entries[0].bounds)
  frame.children = [text.id, overlap.id]
  expect(cpuLeafTranslationPlan(document, document.pages[0].id, text.id, [
    entries[0], entries[1], { id: overlap.id, bounds: { x: 70, y: 40, width: 30, height: 30 } },
  ])).toBeNull()
  frame.children = [text.id]
  frame.effects.push({ ...effect('shadow'), visible: true })
  expect(cpuLeafTranslationPlan(document, document.pages[0].id, text.id, entries.slice(0, 2))).toBeNull()
  frame.effects.pop()
  frame.layout = { mode: 'horizontal' } as NonNullable<typeof frame.layout>
  expect(cpuLeafTranslationPlan(document, document.pages[0].id, text.id, entries.slice(0, 2))).toBeNull()
})

test('the lifted canvas and commit hold retain the selected outline color', () => {
  const host = document.createElement('div')
  host.innerHTML = '<div class="kernel-presentation" data-presentation-ready="true"><canvas></canvas></div>'
  document.body.append(host)
  const context = { scale() {}, drawImage() {}, clearRect() {}, setTransform() {}, fillRect() {} }
  const getContext = ((kind: string) => kind === '2d' ? context : null) as unknown as HTMLCanvasElement['getContext']
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext)
  const bounds = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 200))
  try {
    for (const color of ['#ff5b00', '#4597f7']) {
      const layer = mountGestureFollow(host, {
        box: { x: 20, y: 20, width: 40, height: 40 }, view: { x: 0, y: 0, zoom: 1 },
        corners: [{x:20,y:20},{x:60,y:20},{x:60,y:60},{x:20,y:60}],
        ids: ['shape'], hole: '#ffffff', drawSelection: true, selectionColor: color,
      })
      expect(layer).not.toBeNull()
      try {
        layer!.place(translate(8, 9), { x: 38, y: 39 })
        const outline = host.querySelector('[data-testid="gesture-follow"] polygon')!
        expect(outline.getAttribute('points')).toContain('28,29')
        expect(outline.getAttribute('stroke')).toBe(color)
        layer!.holdForCommit()
        expect(outline.getAttribute('stroke')).toBe(color)
      } finally { layer?.destroy() }
    }
  } finally {
    canvas.mockRestore()
    bounds.mockRestore()
    host.remove()
  }
})

test('a committed edit re-arms the hold on the live document, stale frames cannot release it (#5829)', () => {
  const host = document.createElement('div')
  host.innerHTML = '<div class="kernel-presentation" data-presentation-ready="true"><canvas></canvas></div>'
  document.body.append(host)
  const image = { data: new Uint8ClampedArray(0), width: 0, height: 0 }
  const context = { scale() {}, drawImage() {}, clearRect() {}, setTransform() {}, fillRect() {},
    getImageData: (_x: number, _y: number, width: number, height: number) => ({ ...image, data: new Uint8ClampedArray(width * height * 4), width, height }),
    putImageData() {} }
  const getContext = ((kind: string) => kind === '2d' ? context : null) as unknown as HTMLCanvasElement['getContext']
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(getContext)
  const bounds = vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 200))
  try {
    const doc1 = blank('held commit')
    const doc2 = blank('nudged commit')
    const layer = mountGestureFollow(host, {
      box: { x: 20, y: 20, width: 40, height: 40 }, view: { x: 0, y: 0, zoom: 1 },
      corners: [{x:20,y:20},{x:60,y:20},{x:60,y:60},{x:20,y:60}],
      ids: ['shape'], hole: 'border', drawSelection: true,
    })
    expect(layer).not.toBeNull()
    try {
      layer!.holdForCommit()
      layer!.waitFor(doc1)
      // Only a same-session edit re-arms the wait on the live document.
      retargetGestureFollowHold(layer, { kind: 'undo', session: 1 }, 1, doc2)
      retargetGestureFollowHold(layer, { kind: 'edit', session: 2 }, 1, doc2)
      expect(layer!.waiting).toBe(doc1)
      retargetGestureFollowHold(layer, { kind: 'edit', session: 1 }, 1, doc2)
      expect(layer!.waiting).toBe(doc2)
      // The superseded revision's exact frame must not release the hold.
      layer!.releaseIfPresented({ document: doc1 })
      expect(host.querySelector('[data-testid="gesture-follow"]')).not.toBeNull()
      // Exact pixels of the live document do.
      layer!.releaseIfPresented({ document: doc2 })
      expect(host.querySelector('[data-testid="gesture-follow"]')).toBeNull()
    } finally { layer?.destroy() }
    // An overlay still actively placing during a drag is never re-targeted.
    const dragLayer = mountGestureFollow(host, {
      box: { x: 20, y: 20, width: 40, height: 40 }, view: { x: 0, y: 0, zoom: 1 },
      corners: [{x:20,y:20},{x:60,y:20},{x:60,y:60},{x:20,y:60}],
      ids: ['shape'], hole: '#ffffff', drawSelection: true,
    })
    expect(dragLayer).not.toBeNull()
    try {
      retargetGestureFollowHold(dragLayer, { kind: 'edit', session: 1 }, 1, doc2)
      expect(dragLayer!.waiting).toBeUndefined()
      expect(dragLayer!.holding).toBe(false)
    } finally { dragLayer?.destroy() }
  } finally {
    canvas.mockRestore()
    bounds.mockRestore()
    host.remove()
  }
})

import { expect, test } from 'vitest'
import { ALIGNMENT_GUIDE, crispOutlinePath, crispSegmentPath, overlayVertices, transformOverlay, translateOverlay } from './canvas-overlay'
import { SELECTION_BLUE, SKETCH_SELECTION, srgbUnit } from '../../selection-blue'
import { SPACING_RED } from '../../canvas-measurements'

const stored = (hex: string) => [...new Float32Array(srgbUnit(hex))]

test('selection uses f64 camera projection before narrowing screen coordinates', () => {
  const corners = [{ x: 1e7, y: -1e7 }, { x: 1e7 + 100, y: -1e7 }, { x: 1e7 + 100, y: -1e7 + 50 }, { x: 1e7, y: -1e7 + 50 }]
  const view = { x: -6e6 + .125, y: 6e6 + .375, zoom: .6 }
  const data = overlayVertices({ selection: { corners, handles: false }, pixelGrid: false }, view, 800, 600)
  expect(data.length).toBe(4 * 6 * 8)
  const mean = (axis: number) => Array.from({ length: 6 }, (_, i) => data[i * 8 + axis]).reduce((a,b) => a+b, 0) / 6
  // Precise projection is 0.125, 0.375. The stroke then snaps onto that pixel as a solid 1px row.
  expect(mean(0)).toBeCloseTo(30.5, 5)
  expect(mean(1)).toBeCloseTo(0.5, 5)
  expect(data[7]).toBe(-1)
})
test('grid is absent below four times zoom and remains bounded at high zoom', () => {
  expect(overlayVertices({ pixelGrid: true }, { x: .5, y: .5, zoom: 3.99 }, 1000, 720)).toHaveLength(0)
  const data = overlayVertices({ pixelGrid: true }, { x: -1e7 + .5, y: -1e7 + .5, zoom: 4 }, 1000, 720)
  expect(data.length).toBeGreaterThan(0)
  expect(data.length / 8).toBeLessThan(65536)
  expect([...data].every(Number.isFinite)).toBe(true)
})

test('component-set and mask selections draw a dashed accent instead of a solid blue box', () => {
  const corners = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 40, y: 24 }, { x: 0, y: 24 }]
  const view = { x: 0, y: 0, zoom: 1 }
  const solid = overlayVertices({ pixelGrid: false, selection: { corners, handles: false } }, view, 80, 40)
  const purple = overlayVertices({ pixelGrid: false, selection: { corners, handles: false, chrome: 'component-set' } }, view, 80, 40)
  const green = overlayVertices({ pixelGrid: false, selection: { corners, handles: false, chrome: 'mask' } }, view, 80, 40)
  expect(solid.length).toBe(4 * 6 * 8)
  expect(purple.length).toBeGreaterThan(solid.length)
  expect(green.length).toBe(purple.length)
  expect([purple[2], purple[3], purple[4], purple[5]]).toEqual(stored('#9747ff'))
  expect([green[2], green[3], green[4], green[5]]).toEqual(stored('#1bc47d'))
})
test('a dashed spacing edge is broken into screen dashes and draws no end ticks', () => {
  const data = overlayVertices({
    pixelGrid: false,
    measurements: [{ from: { x: 0, y: 0 }, to: { x: 20, y: 0 }, axis: 'horizontal', dash: true, tick: false }],
  }, { x: 0, y: 0, zoom: 1 }, 80, 40)
  expect(data.length / 8 / 6).toBe(3)
  expect([data[2], data[3], data[4], data[5]]).toEqual(stored(SPACING_RED))
})
test('spacing guides draw the gap plus six-pixel end ticks', () => {
  const data = overlayVertices({ pixelGrid: false, measurements: [{ from: { x: 10, y: 20 }, to: { x: 40, y: 20 }, axis: 'horizontal' }] }, { x: 0, y: 0, zoom: 2 }, 200, 200)
  expect(data.length / 8 / 6).toBe(3)
  expect([...data].every(Number.isFinite)).toBe(true)
  expect([data[2], data[3], data[4], data[5]]).toEqual(stored(SPACING_RED))
})

test('Figma measurement gaps and their ticks use solid one-pixel bands', () => {
  const data = overlayVertices({
    pixelGrid: false, crispMeasurements: true,
    measurements: [{ from: { x: 10, y: 20 }, to: { x: 40, y: 20 }, axis: 'horizontal' }],
  }, { x: 0, y: 0, zoom: 1 }, 200, 200)
  expect(data.length).toBe(3 * 6 * 8)
  for (let vertex = 0; vertex < 18; vertex++) expect(data[vertex * 8 + 7]).toBe(-1)
  const ys = Array.from({ length: 6 }, (_, i) => data[i * 8 + 1])
  expect([...new Set(ys)]).toEqual([20, 21])
  expect([data[2], data[3], data[4], data[5]]).toEqual(stored(SPACING_RED))
})

test('an axis-aligned selection edge is one solid pixel of selection blue', () => {
  const corners = [{ x: 10.2, y: 20.8 }, { x: 40.2, y: 20.8 }, { x: 40.2, y: 50.8 }, { x: 10.2, y: 50.8 }]
  const data = overlayVertices({ pixelGrid: false, selection: { corners, handles: false } }, { x: 0, y: 0, zoom: 1 }, 200, 200)
  const ys = Array.from({ length: 6 }, (_, i) => data[i * 8 + 1])
  expect(Math.min(...ys)).toBe(20)
  expect(Math.max(...ys)).toBe(21)
  expect(data[7]).toBe(-1)
  expect([data[2], data[3], data[4], data[5]]).toEqual(stored(SELECTION_BLUE))
})

function pathQuads(d: string) {
  return [...d.matchAll(/M([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) L([-\d.eE]+) ([-\d.eE]+) Z/g)]
    .map(match => match.slice(1).map(Number))
}

test('an alignment guide is one solid pixel on the selection hairline grid', () => {
  const view = { x: 0.4, y: -3.2, zoom: 2 }
  const guide = { axis: 'x' as const, position: 10.2, start: 4, end: 18.6 }
  const data = overlayVertices({ pixelGrid: false, guides: [guide] }, view, 400, 400)
  expect(data.length / 8).toBe(6)
  expect(data[7]).toBe(-1)
  expect([data[2], data[3], data[4], data[5]]).toEqual(stored(ALIGNMENT_GUIDE))
  expect(ALIGNMENT_GUIDE).toBe('#ed6996')
  const quads = pathQuads(crispSegmentPath(
    { x: guide.position, y: guide.start },
    { x: guide.position, y: guide.end },
    view, 1))
  expect(quads).toHaveLength(1)
  const corner = [0, 1, 2, 5]
  const xs: number[] = [], ys: number[] = []
  for (let vertex = 0; vertex < 4; vertex++) {
    const screenX = quads[0][vertex * 2] * view.zoom + view.x
    const screenY = quads[0][vertex * 2 + 1] * view.zoom + view.y
    const sample = corner[vertex] * 8
    expect(screenX).toBeCloseTo(data[sample], 6)
    expect(screenY).toBeCloseTo(data[sample + 1], 6)
    xs.push(screenX); ys.push(screenY)
  }
  expect(Math.max(...xs) - Math.min(...xs)).toBe(1)
  expect(Math.min(...xs)).toBe(Math.floor(guide.position * view.zoom + view.x))
  expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(1)
})

test('hover and marquee outlines reuse the selection crisp fill', () => {
  const corners = [{ x: 10.2, y: 20.8 }, { x: 40.2, y: 20.8 }, { x: 40.2, y: 50.8 }, { x: 10.2, y: 50.8 }]
  const view = { x: 0.4, y: -3.2, zoom: 2 }
  const data = overlayVertices({ pixelGrid: false, selection: { corners, handles: false } }, view, 400, 400)
  const quads = pathQuads(crispOutlinePath(corners, view, 1))
  expect(quads).toHaveLength(4)
  const corner = [0, 1, 2, 5]
  for (let quad = 0; quad < 4; quad++) {
    const xs: number[] = [], ys: number[] = []
    for (let vertex = 0; vertex < 4; vertex++) {
      const screenX = quads[quad][vertex * 2] * view.zoom + view.x
      const screenY = quads[quad][vertex * 2 + 1] * view.zoom + view.y
      const sample = (quad * 6 + corner[vertex]) * 8
      expect(screenX).toBeCloseTo(data[sample], 6)
      expect(screenY).toBeCloseTo(data[sample + 1], 6)
      xs.push(screenX); ys.push(screenY)
    }
    const span = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
    expect(span).toBe(1)
    expect(data[quad * 6 * 8 + 7]).toBe(-1)
  }
})

test('the selection box uses the same blue as the DOM chrome', () => {
  const corners = [{ x: 10, y: 20 }, { x: 40, y: 20 }, { x: 40, y: 50 }, { x: 10, y: 50 }]
  const data = overlayVertices({ pixelGrid: false, selection: { corners, handles: true } }, { x: 0, y: 0, zoom: 1 }, 200, 200)
  expect([data[2], data[3], data[4], data[5]]).toEqual(stored(SELECTION_BLUE))
  expect(SELECTION_BLUE).toBe('#4597f7')
})

test('sketch selections draw circular handles on corners and edge midpoints', () => {
  const corners = [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 50 }, { x: 10, y: 50 }]
  const sketch = overlayVertices({ pixelGrid: false, selection: { corners, handles: true, uiMode: 'sketch' } }, { x: 0, y: 0, zoom: 1 }, 200, 200)
  const figma = overlayVertices({ pixelGrid: false, selection: { corners, handles: true } }, { x: 0, y: 0, zoom: 1 }, 200, 200)
  const hits = (data: Float32Array, x: number, y: number) => {
    let count = 0
    for (let index = 0; index < data.length; index += 8)
      if (Math.abs(data[index] - x) < 1e-4 && Math.abs(data[index + 1] - y) < 1e-4) count += 1
    return count
  }
  expect(hits(sketch, 35, 10)).toBeGreaterThan(0)
  expect(hits(sketch, 60, 30)).toBeGreaterThan(0)
  expect(hits(figma, 35, 10)).toBe(0)
  expect(hits(figma, 60, 30)).toBe(0)
})

test('Sketch graphic handles draw a hollow accent ring with a white center', () => {
  const corners = [{ x: 10, y: 10 }, { x: 60, y: 10 }, { x: 60, y: 50 }, { x: 10, y: 50 }]
  const view = { x: 0, y: 0, zoom: 1 }
  const normal = overlayVertices({ pixelGrid: false, selection: { corners, handles: true, uiMode: 'sketch' } }, view, 200, 200)
  const graphic = overlayVertices({ pixelGrid: false, selection: { corners, handles: true, uiMode: 'sketch', graphic: true } }, view, 200, 200)
  expect(graphic.length).toBe(normal.length)
  const colorAt = (data: Float32Array, vertex: number) => Array.from(data.slice(vertex * 8 + 2, vertex * 8 + 6))
  const firstHandle = 24
  expect(colorAt(normal, firstHandle)).toEqual([1, 1, 1, 1])
  expect(colorAt(normal, firstHandle + 48)).toEqual(stored(SKETCH_SELECTION))
  expect(colorAt(graphic, firstHandle)).toEqual(stored(SKETCH_SELECTION))
  expect(colorAt(graphic, firstHandle + 48)).toEqual([1, 1, 1, 1])
})

test('zero-size selections retain visible finite resize handles', () => {
  const point=overlayVertices({pixelGrid:false,selection:{corners:Array.from({length:4},()=>({x:10,y:20})),handles:true}}, {x:0,y:0,zoom:1}, 800,600)
  const xs=Array.from({length:point.length/8},(_,i)=>point[i*8]), ys=Array.from({length:point.length/8},(_,i)=>point[i*8+1])
  // A zero-length outline emits no segment. The visible span is the 8px corner square.
  expect(Math.max(...xs)-Math.min(...xs)).toBe(8)
  expect(Math.max(...ys)-Math.min(...ys)).toBe(8)
  // Degenerate horizontal and vertical lines keep full handles on their
  // non-zero axis instead of shrinking or disappearing (#5904).
  for (const [corners, thinAxis] of [
    [[{x:10,y:20},{x:50,y:20},{x:50,y:20},{x:10,y:20}], 1],
    [[{x:10,y:20},{x:10,y:20},{x:10,y:50},{x:10,y:50}], 0],
  ] as const) {
    const data=overlayVertices({pixelGrid:false,selection:{corners:[...corners],handles:true}}, {x:0,y:0,zoom:1}, 800,600)
    const values=Array.from({length:data.length/8},(_,i)=>data[i*8+thinAxis])
    expect(Array.from(data).every(Number.isFinite)).toBe(true)
    expect(Math.max(...values)-Math.min(...values)).toBe(8)
  }
})

test('pose offsets move the selection and its labels but not unrelated chrome',()=>{
  const original={pixelGrid:false,selection:{corners:[{x:1,y:2}],handles:false,owners:['moving']},labels:[
    {anchor:{x:1,y:2},offset:{x:0,y:-12},text:'moving',size:11,color:'#000',owners:['moving','child']},
    {anchor:{x:50,y:60},offset:{x:0,y:-12},text:'fixed',size:11,color:'#000',owners:['fixed']} ]}
  const shifted=translateOverlay(original,new Map([['moving',{x:100,y:-20}]]))
  expect(shifted.selection?.corners).toEqual([{x:101,y:-18}])
  expect(shifted.labels?.map(l=>l.anchor)).toEqual([{x:101,y:-18},{x:50,y:60}])
  expect(original.selection.corners).toEqual([{x:1,y:2}])
  expect(translateOverlay(original, { moving: { x: 100, y: -20 } })).toEqual(shifted)
  const transformed = transformOverlay(original, new Map([['moving', [1, 0, 0, 1, 12, -8]]]))
  expect(transformOverlay(original, { moving: [1, 0, 0, 1, 12, -8] })).toEqual(transformed)
  const protoProbe = { pixelGrid: false, selection: { corners: [{ x: 1, y: 2 }], handles: false, owners: ['toString'] } }
  expect(translateOverlay(protoProbe, {}).selection?.corners).toEqual([{ x: 1, y: 2 }])
})

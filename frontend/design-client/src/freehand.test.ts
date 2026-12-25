/// <reference types="node" />
import { beforeAll, test, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import { initializePicking, kernelHit, kernelStrokePaths } from './kernel/picking'
import { PencilInput, freehandNode, fitFreehand, defaultPencil, defaultBrush, defaultMarker, defaultTape, DARK_PENCIL_COLOR } from './freehand'
import { blank, node, uid, validateDocument } from './model'
import { Editor } from './engine'
import { freehandFixture } from './freehand-fixtures'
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
const event = (x: number, y: number, pressure = 0.5, pointerType = 'pen', pointerId = 1) => ({
  clientX: x,
  clientY: y,
  pressure,
  pointerId,
  pointerType,
})
const map = (p: { clientX: number; clientY: number }) => ({
  x: (p.clientX - 100) / 2,
  y: (p.clientY - 40) / 2,
})
test('coalesced samples preserve pen pressure and pointer ownership through transforms', () => {
  const input = new PencilInput(1, true)
  input.append(
    [
      event(100, 40, 0.1),
      event(110, 42, 0.8),
      event(140, 70, 0.6),
      event(1000, 1000, 0.9, 'pen', 2),
    ],
    map,
  )
  expect(input.samples).toEqual([
    { x: 0, y: 0, pressure: 0.1 },
    { x: 5, y: 1, pressure: 0.8 },
    { x: 20, y: 15, pressure: 0.6 },
  ])
})
test('mouse and disabled pressure produce uniform strokes', () => {
  const input = new PencilInput(1, true)
  input.append([event(0, 0, 0, 'mouse'), event(20, 10, 1, 'mouse')], map)
  expect(input.samples.every((s) => s.pressure === 0.5)).toBe(true)
  const n = freehandNode(
    uid(),
    [
      { x: 0, y: 0, pressure: 0 },
      { x: 100, y: 0, pressure: 1 },
    ],
    { ...defaultPencil(), pressure: false },
    1,
  )
  expect(n.strokes[0].widthProfile).toBeUndefined()
  expect(n.strokes[0].width).toBe(1)
})
test('pointer release zero does not collapse the last measured pressure', () => {
  const input = new PencilInput(1, true)
  input.append([event(0, 0, 0.8), event(10, 0, 0.6)], map)
  input.append([event(15, 0, 0)], map, true)
  expect(input.samples.at(-1)?.pressure).toBe(0.6)
})
test('input limits fail explicitly without unbounded accumulation', () => {
  const input = new PencilInput(1, true)
  input.append(
    Array.from({ length: 8192 }, (_, i) => event(i, 0)),
    map,
  )
  expect(() => input.append([event(8191, 0, 0)], map, true)).not.toThrow()
  expect(() => input.append([event(8193, 0)], map)).toThrow(/8192/)
  expect(input.samples).toHaveLength(8192)
})
test('pen contact samples reported as zero pressure keep the last measured width', () => {
  // Windows pen pipelines can report pressure 0 on the down sample and on
  // coalesced moves while the pen is still touching. Zero is the neutral value
  // reserved for release samples, so it must not reach the width profile.
  const input = new PencilInput(1, true)
  input.append([event(0, 0, 0.8)], map)
  input.append([event(10, 0, 0), event(20, 0, 0)], map)
  expect(input.samples.map(sample => sample.pressure)).toEqual([0.8, 0.8, 0.8])
  const n = freehandNode(uid(), input.samples, defaultBrush(), 1, 'brush')
  expect(n.strokes[0].widthProfile!.every(point => point.left > 0 && point.right > 0)).toBe(true)
})
test('a pen tap with no pressure data still commits a visible dab', () => {
  const input = new PencilInput(1, true)
  input.append([event(0, 0, 0)], map)
  expect(input.samples).toEqual([{ x: -50, y: -20, pressure: 0.5 }])
  const n = freehandNode(uid(), input.samples, { ...defaultBrush(), width: 20 }, 1, 'brush')
  expect(n.kind).toBe('ellipse')
  expect(n.width).toBe(20)
  expect(n.opacity).toBe(1)
})
test('the pen zero-pressure fallback leaves mouse samples and real pen pressure untouched', () => {
  const mouse = new PencilInput(1, true)
  mouse.append([event(0, 0, 0, 'mouse'), event(10, 0, 0, 'mouse')], map)
  expect(mouse.samples.map(sample => sample.pressure)).toEqual([0.5, 0.5])
  const pen = new PencilInput(1, true)
  pen.append([event(0, 0, 0.35), event(10, 0, 0.9), event(20, 0, 0.9)], map)
  expect(pen.samples.map(sample => sample.pressure)).toEqual([0.35, 0.9, 0.9])
})
test('single-click dab matches the width and pressure and survives persistence', () => {
  const n = freehandNode(
    uid(),
    [{ x: 50, y: 70, pressure: 0.75 }],
    { ...defaultBrush(), width: 20 },
    1,
  )
  expect(n.kind).toBe('ellipse')
  expect(n.width).toBe(30)
  expect(n.transform.slice(4)).toEqual([35, 55])
  const d = blank()
  d.nodes[n.id] = n
  d.pages[0].children = [n.id]
  expect(() => validateDocument(d)).not.toThrow()
})
test('one complete gesture creates exactly one undoable object', () => {
  const e = new Editor(blank()),
    n = freehandNode(
      uid(),
      [
        { x: 50, y: 50, pressure: 0.1 },
        { x: 150, y: 50, pressure: 0.9 },
      ],
      defaultPencil(),
      1,
    )
  e.addFreehand(n)
  expect(e.state.selection).toEqual([n.id])
  expect(e.state.doc.nodes[n.id].network?.edges.length).toBe(1)
  e.undo()
  expect(Object.keys(e.state.doc.nodes)).toHaveLength(0)
  expect(e.canUndo).toBe(false)
  e.redo()
  expect(e.state.doc.nodes[n.id].strokes).toEqual(n.strokes)
})
test('an invalid stroke cannot publish, enter history or discard an undone stroke', () => {
  const editor = new Editor(blank())
  const n = freehandNode(uid(), [
    { x: 50, y: 50, pressure: .2 }, { x: 150, y: 50, pressure: .7 },
  ], defaultPencil(), 1)
  try {
    editor.addFreehand(n)
    editor.undo()
    const before = editor.state.doc, version = editor.state.version
    editor.addFreehand({ ...n, id: uid(), opacity: 2 })
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(editor.state.doc.nodes[n.id].strokes).toEqual(n.strokes)
    expect(Object.keys(editor.state.doc.nodes)).toEqual([n.id])
  } finally {
    editor.dispose()
  }
})

test('recorded freehand fixture produces serializable editable vector networks', () => {
  const d = freehandFixture()
  expect(() => validateDocument(JSON.parse(JSON.stringify(d)))).not.toThrow()
  for (const n of Object.values(d.nodes).filter((n) => n.kind === 'vector'))
    expect(n.network!.edges.every((e) => e.c1 && e.c2)).toBe(true)
})
test('WASM preserves pressure peaks and hit testing follows the widened curve', () => {
  const samples = Array.from({ length: 101 }, (_, i) => ({
    x: i,
    y: 0,
    pressure: 1 - Math.abs(i - 50) / 50,
  }))
  const f = fitFreehand(samples, 0.5)
  expect(f.network.edges).toHaveLength(1)
  expect(f.widthProfile).toHaveLength(3)
  const n = freehandNode(uid(), samples, { ...defaultBrush(), width: 20 }, 1, 'brush')
  expect(kernelHit(n, { x: 50, y: 18 }, 0)).toBe(true)
  expect(kernelHit(n, { x: 5, y: 8 }, 0)).toBe(false)
})

test('pencil and brush keep independent settings and share the existing vector/stroke model', () => {
  const editor = new Editor(blank())
  expect(editor.state.pencil).toEqual({ width:1, color:'#000000', smoothing:0.8, pressure:false })
  expect(editor.state.brush).toEqual({ width:12, color:'#7451ca', smoothing:0.8, pressure:true })
  editor.set({ pencil:{...editor.state.pencil,width:3,color:'#112233'} })
  expect(editor.state.brush.width).toBe(12)
  const samples=[{x:0,y:0,pressure:0.1},{x:100,y:0,pressure:0.9}]
  const pencil=freehandNode(uid(),samples,{...defaultBrush(),width:1,color:'#000000'},1,'pencil')
  expect(pencil.kind).toBe('vector');expect(pencil.strokes[0].widthProfile).toBeUndefined()
  expect(pencil.strokes[0].width).toBe(1);expect(pencil.strokes[0].paint.color).toBe('#000000')
  const brush=freehandNode(uid(),samples,defaultBrush(),1,'brush')
  expect(brush.kind).toBe('vector');expect(brush.strokes[0].widthProfile?.map(point=>point.left)).toEqual([0.2,1.8])
})

test('Shift starts an exact straight segment and releasing Shift resumes freehand at its endpoint', () => {
  const input=new PencilInput(1,false),identity=(p:{clientX:number;clientY:number})=>({x:p.clientX,y:p.clientY})
  input.append([event(0,0),event(10,10)],identity)
  input.append([event(20,20),event(30,10)],identity,false,true)
  expect(input.samples).toEqual([{x:0,y:0,pressure:0.5},{x:10,y:10,pressure:0.5},{x:20,y:10,pressure:0.5},{x:30,y:10,pressure:0.5}])
  input.append([event(40,20)],identity,false,false)
  expect(input.samples.at(-1)).toEqual({x:40,y:20,pressure:0.5})
  expect(input.samples[1]).toEqual({x:10,y:10,pressure:0.5})
})

test('Shift retains interior pressure peaks for the Rust fitter instead of reducing a brush stroke to endpoint pressure', () => {
  const input=new PencilInput(1,true),identity=(p:{clientX:number;clientY:number})=>({x:p.clientX,y:p.clientY})
  input.append([event(0,0,0.1),event(10,8,0.9),event(20,-4,0.4),event(30,0,0.6)],identity,false,true)
  expect(input.samples.map(sample=>sample.y)).toEqual([0,0,0,0])
  expect(input.samples.map(sample=>sample.pressure)).toEqual([0.1,0.9,0.4,0.6])
  const fitted=fitFreehand(input.samples,0.2)
  expect(fitted.network.edges).toHaveLength(1)
  expect(Math.max(...fitted.widthProfile.map(point=>point.left))).toBe(1.8)
  input.append([event(30,0,0)],identity,true,true)
  expect(input.samples.at(-1)?.pressure).toBe(0.6)
})

test('foreign pointers cannot toggle a straight segment and straight samples retain the same budget', () => {
  const input=new PencilInput(1,true),identity=(p:{clientX:number;clientY:number})=>({x:p.clientX,y:p.clientY})
  input.append([event(0,0),event(10,8)],identity,false,true)
  input.append([event(20,200,0.5,'pen',2)],identity,false,false)
  input.append([event(20,0)],identity,false,true)
  expect(input.samples.map(sample=>sample.y)).toEqual([0,0,0])
  const bounded=new PencilInput(1,false)
  bounded.append(Array.from({length:8192},(_,i)=>event(i,0)),identity,false,true)
  expect(()=>bounded.append([event(8193,0)],identity,false,true)).toThrow('8192')
})

/** The canvas preview may skip frames, but every coalesced batch still lands in
 * the input, and release fits the committed stroke from those full samples. */
test('batched appends keep every sample so a skipped preview frame cannot drop points', () => {
  const batched = new PencilInput(1, true), single = new PencilInput(1, true)
  const batches = [
    [event(100, 40, 0.2), event(104, 41, 0.3)],
    [event(110, 46, 0.4)],
    [event(120, 52, 0.5), event(121, 53, 0.6), event(126, 60, 0.7)],
  ]
  for (const batch of batches) batched.append(batch, map)
  for (const batch of batches) for (const sample of batch) single.append([sample], map)
  expect(batched.samples).toEqual(single.samples)
  batched.append([event(130, 62, 0)], map, true)
  const committed = freehandNode('id', batched.samples, defaultPencil(), 1)
  expect(committed.network!.vertices.length).toBeGreaterThan(1)
  expect(fitFreehand(batched.samples, 0.8).inputSamples).toBe(batched.samples.length)
})

test('packed binary WASM freehand ABI matches freehand_json across large strokes and single-point dots', async () => {
  const kernel = await import('./generated/design-kernel/design_kernel')
  expect(typeof (kernel as any).freehand_packed).toBe('function')

  const large = Array.from({ length: 320 }, (_, i) => {
    const t = i * 0.05
    return { x: t * 14 + Math.sin(t * 1.9) * 10, y: Math.cos(t * 1.1) * 22, pressure: 0.2 + 0.7 * Math.abs(Math.sin(t * 2.1)) }
  })
  const expectedLarge = JSON.parse(kernel.freehand_json(JSON.stringify({ samples: large, tolerance: 0.8, pressureTolerance: 0.015 })))
  expect(fitFreehand(large, 0.8)).toEqual(expectedLarge)

  const dot = [{ x: 42.5, y: -17.25, pressure: 0.65 }]
  const expectedDot = JSON.parse(kernel.freehand_json(JSON.stringify({ samples: dot, tolerance: 0.8, pressureTolerance: 0.015 })))
  expect(fitFreehand(dot, 0.8)).toEqual(expectedDot)
})

test('#6231 close pressure samples keep the whole stroke and remain valid against the kernel', () => {
  const samples = [
    { x: 0, y: 0, pressure: 0.2 },
    { x: 0.0005, y: 0, pressure: 0.9 },
    { x: 1000, y: 0, pressure: 0.2 },
  ]
  const fitted = fitFreehand(samples, 0.8)
  expect(fitted.inputSamples).toBe(3)
  expect(fitted.network.edges.length).toBeGreaterThan(0)
  expect(fitted.widthProfile[0].position).toBe(0)
  expect(fitted.widthProfile.at(-1)!.position).toBe(1)
  expect(fitted.widthProfile.every((p, i) => i === 0 || p.position - fitted.widthProfile[i - 1].position >= 1e-6)).toBe(true)
  expect(Math.max(...fitted.widthProfile.map(p => p.left))).toBeCloseTo(1.8, 10)
  const n = freehandNode(uid(), samples, defaultBrush(), 1, 'brush', 'figma')
  expect(() => validateDocument((() => {
    const d = blank(); d.schemaVersion = 15; d.nodes[n.id] = n; d.pages[0].children = [n.id]; return d
  })())).not.toThrow()
})

test('#6231 a single non-finite tilt axis is sanitized instead of rejecting the brush stroke', () => {
  const input = new PencilInput(1, true), identity = (p: { clientX: number; clientY: number }) => ({ x: p.clientX, y: p.clientY })
  input.append([
    { ...event(0, 0, 0.5), tiltX: NaN, tiltY: 10 },
    { ...event(10, 0, 0.6), tiltX: 5, tiltY: NaN },
  ], identity)
  expect(input.samples).toEqual([
    { x: 0, y: 0, pressure: 0.5, tiltX: 0, tiltY: 10 },
    { x: 10, y: 0, pressure: 0.6, tiltX: 5, tiltY: 0 },
  ])
  const samples = [
    { x: 0, y: 0, pressure: 0.5, tiltX: NaN, tiltY: 10 },
    { x: 10, y: 6, pressure: 0.7, tiltX: 5, tiltY: NaN },
    { x: 24, y: 10, pressure: 0.6 },
  ]
  const n = freehandNode(uid(), samples, { ...defaultBrush(), style: 'heist' }, 1, 'brush', 'figma')
  expect(n.vectorBrush?.tiltSamples?.length).toBeGreaterThanOrEqual(2)
  expect(n.vectorBrush!.tiltSamples!.every(s => Number.isFinite(s.tiltX) && Number.isFinite(s.tiltY))).toBe(true)
  expect(n.vectorBrush!.tiltSamples![0]).toMatchObject({ tiltX: 0, tiltY: 10 })
  const d = blank(); d.schemaVersion = 38; d.nodes[n.id] = n; d.pages[0].children = [n.id]
  expect(() => validateDocument(d)).not.toThrow()
  const editor = new Editor(blank())
  try {
    expect(() => editor.addFreehand(n)).not.toThrow()
    expect(editor.state.doc.nodes[n.id]).toBeDefined()
  } finally {
    editor.dispose()
  }
})

test('#4491 pressure brush closed loops align the profile seam and stay stroke-only', () => {
  const loop = Array.from({ length: 121 }, (_, index) => {
    const angle = (index / 120) * Math.PI * 2
    return { x: 50 + Math.cos(angle) * 40, y: 50 + Math.sin(angle) * 40, pressure: 0.2 + 0.6 * index / 120 }
  })
  const brush = freehandNode(uid(), loop, { ...defaultBrush(), width: 12, smoothing: 0.05 }, 1, 'brush', 'figma')
  expect(brush.network!.edges.length).toBeGreaterThan(3)
  const profile = brush.strokes[0].widthProfile!
  expect(profile.length).toBeGreaterThan(1)
  expect(profile[0].left).toBe(profile.at(-1)!.left)
  expect(profile[0].right).toBe(profile.at(-1)!.right)
  expect(brush.fills).toEqual([])
  const doc = blank()
  doc.nodes[brush.id] = brush
  doc.pages[0].children = [brush.id]
  expect(() => validateDocument(doc)).not.toThrow()
  const editor = new Editor(blank())
  try {
    editor.addFreehand(brush)
    expect(editor.state.doc.nodes[brush.id]).toBeDefined()
    expect(editor.state.version).toBe(1)
    expect(kernelStrokePaths(editor.state.doc.nodes[brush.id])[0]?.length ?? 0).toBeGreaterThan(0)
  } finally { editor.dispose() }
})

test('#4491 marker and washi tape keep closed-loop paint while a basic brush does not fill', () => {
  const loop = Array.from({ length: 121 }, (_, index) => {
    const angle = (index / 120) * Math.PI * 2
    return { x: 50 + Math.cos(angle) * 40, y: 50 + Math.sin(angle) * 40, pressure: 0.5 }
  })
  const marker = freehandNode(uid(), loop, { ...defaultBrush(), pressure: false, smoothing: 0.05 }, 1, 'marker', 'figma')
  const tape = freehandNode(uid(), loop, { ...defaultBrush(), pressure: false, smoothing: 0.05 }, 1, 'washi-tape', 'figma')
  expect(marker.fills).toHaveLength(1)
  expect(tape.fills).toHaveLength(1)
  const brush = freehandNode(uid(), loop, { ...defaultBrush(), pressure: false, smoothing: 0.05 }, 1, 'brush', 'figma')
  expect(brush.fills).toEqual([])
})

test('freehand release nests into a multi-board frame with exact world geometry and rebased epoch', () => {
  const doc = blank()
  const board = node('frame', 820, 0, 760, 560)
  const other = node('rectangle', 20, 20, 40, 40)
  doc.nodes[board.id] = board; doc.nodes[other.id] = other; board.children = [other.id]
  doc.pages[0].children = [board.id]
  const editor = new Editor(doc)
  try {
    const before = editor.state.doc, pageChildren = [...before.pages[0].children]
    const n = freehandNode(uid(), [
      { x: 840, y: 80, pressure: .5 }, { x: 900, y: 140, pressure: .5 }, { x: 980, y: 110, pressure: .5 },
    ], { ...defaultPencil(), width: 2 }, 1, 'pencil', 'figma', 'en')
    const world = n.transform.slice()
    editor.addFreehand(n)
    const placed = editor.state.doc.nodes[n.id]
    const expected = [world[0], world[1], world[2], world[3], world[4] - 820, world[5]]
    expect(placed.transform).toEqual(expected)
    expect(editor.state.doc.nodes[board.id].children.at(-1)).toBe(n.id)
    expect(editor.state.doc.pages[0].children).toEqual(pageChildren)
    expect(editor.undo()?.status).toBe('committed')
    expect(editor.state.doc).toEqual(before)
    expect(editor.redo()?.status).toBe('committed')
    expect(editor.state.doc.nodes[board.id].children.at(-1)).toBe(n.id)
    const second = freehandNode(uid(), [
      { x: 100, y: 100, pressure: .5 }, { x: 160, y: 130, pressure: .5 },
    ], { ...defaultPencil(), width: 2 }, 1, 'pencil', 'figma', 'en')
    editor.addFreehand(second)
    expect(editor.state.doc.nodes[second.id].transform[4]).toBeCloseTo(100, 10)
    expect(editor.state.doc.nodes[second.id].transform[5]).toBeCloseTo(100, 10)
    expect(editor.state.doc.pages[0].children.at(-1)).toBe(second.id)
  } finally { editor.dispose() }
})

test('freehand release with a pending color preview settles it and keeps exact frame placement', () => {
  const doc = blank()
  const board = node('frame', 820, 0, 760, 560)
  const other = node('rectangle', 20, 20, 40, 40)
  doc.nodes[board.id] = board; doc.nodes[other.id] = other; board.children = [other.id]
  doc.pages[0].children = [board.id]
  const editor = new Editor(doc)
  try {
    editor.select([board.id])
    const lease = editor.acquirePropertyPreview([{ kind: 'solid-fill', nodeId: board.id, fillId: board.fills[0].id, fillIndex: 0 }])!
    expect(lease).not.toBeNull()
    expect(editor.previewProperty(lease, { color: '#ff0000', opacity: .5 })).toBe('preview')
    const n = freehandNode(uid(), [
      { x: 840, y: 80, pressure: .5 }, { x: 900, y: 140, pressure: .5 }, { x: 980, y: 110, pressure: .5 },
    ], { ...defaultPencil(), width: 2 }, 1, 'pencil', 'figma', 'en')
    editor.addFreehand(n)
    expect(editor.state.version).toBe(2)
    expect(editor.state.doc.nodes[board.id].fills[0]).toMatchObject({ color: '#ff0000', opacity: .5 })
    expect(editor.state.doc.nodes[board.id].children.at(-1)).toBe(n.id)
    expect(editor.state.doc.pages[0].children).toEqual([board.id])
    expect(editor.state.doc.nodes[n.id].transform.slice(4)).toEqual([20, 80])
    expect(editor.undo()?.status).toBe('committed')
    expect(editor.state.doc.nodes[n.id]).toBeUndefined()
    expect(editor.state.doc.nodes[board.id].fills[0]).toMatchObject({ color: '#ff0000', opacity: .5 })
  } finally { editor.dispose() }
})

test('a detached stroke outside the frame breaks an open mask chain and stays in page coordinates', () => {
  const doc = blank()
  const mask = node('rectangle', 0, 0, 100, 100)
  mask.mask = true
  const board = node('frame', 0, 0, 32, 32)
  doc.nodes = { [board.id]: board, [mask.id]: mask }
  doc.pages[0].children = [board.id, mask.id]
  const editor = new Editor(doc)
  try {
    const stroke = freehandNode(uid(), [{ x: 120, y: 150, pressure: 0.5 }, { x: 160, y: 170, pressure: 0.5 }],
      defaultPencil(), 1, 'pencil', 'figma', 'en')
    const original = [...stroke.transform]
    editor.addFreehand(stroke)
    const result = editor.state.doc
    expect(result.pages[0].children).toEqual([board.id, mask.id, stroke.id])
    expect(result.nodes[stroke.id].maskChain).toBe('break')
    expect(result.nodes[stroke.id].transform).toEqual(original)
    expect(stroke.maskChain).toBeUndefined()
  } finally { editor.dispose() }
})

test('#6571 Shift straight-line pullback retracts overshoot monotonically without triple foldback edges', () => {
  const identity = (p: { clientX: number; clientY: number }) => ({ x: p.clientX, y: p.clientY })
  const input = new PencilInput(1, true)
  input.append([event(0, 0, 0.2), event(100, 0, 0.9), event(50, 0, 0.4), event(70, 0, 0.6)], identity, false, true)
  expect(input.samples).toEqual([
    { x: 0, y: 0, pressure: 0.2 },
    { x: 50, y: 0, pressure: 0.4 },
    { x: 70, y: 0, pressure: 0.6 },
  ])
  const fitted = fitFreehand(input.samples, 0.8)
  expect(fitted.network.edges).toHaveLength(1)
  expect(fitted.network.vertices).toHaveLength(2)
  expect(fitted.network.vertices[0].x + fitted.origin.x).toBeCloseTo(0, 8)
  expect(fitted.network.vertices[1].x + fitted.origin.x).toBeCloseTo(70, 8)

  // Pullback without overshooting the final endpoint also stays strictly monotonic.
  const innerPullback = new PencilInput(1, true)
  innerPullback.append([event(0, 0, 0.2), event(60, 0, 0.8), event(50, 0, 0.4), event(70, 0, 0.6)], identity, false, true)
  expect(innerPullback.samples.map(s => s.x)).toEqual([0, 50, 70])
  expect(fitFreehand(innerPullback.samples, 0.8).network.edges).toHaveLength(1)

  // Overshoot followed by direct pullback retains prior interior pressure peaks.
  const directRetract = new PencilInput(1, true)
  directRetract.append([event(0, 0, 0.2), event(35, 0, 0.9), event(100, 0, 0.8), event(70, 0, 0.5)], identity, false, true)
  expect(directRetract.samples).toEqual([
    { x: 0, y: 0, pressure: 0.2 },
    { x: 35, y: 0, pressure: 0.9 },
    { x: 70, y: 0, pressure: 0.5 },
  ])
  const retractedFit = fitFreehand(directRetract.samples, 0.2)
  expect(retractedFit.network.edges).toHaveLength(1)
  expect(Math.max(...retractedFit.widthProfile.map(p => p.left))).toBeCloseTo(1.8, 8)

  // Pulling behind the origin retracts prior excursions before moving forward.
  const behindOrigin = new PencilInput(1, true)
  behindOrigin.append([event(0, 0, 0.2), event(40, 0, 0.8), event(-15, 0, 0.3), event(70, 0, 0.6)], identity, false, true)
  expect(behindOrigin.samples.map(s => s.x)).toEqual([0, 70])
  expect(fitFreehand(behindOrigin.samples, 0.8).network.edges).toHaveLength(1)

  // Reverse-direction drag with pullback also stays single-edge.
  const reverse = new PencilInput(1, false)
  reverse.append([event(100, 0), event(0, 0), event(60, 0), event(30, 0)], identity, false, true)
  expect(reverse.samples.map(s => s.x)).toEqual([100, 60, 30])
  expect(fitFreehand(reverse.samples, 0.8).network.edges).toHaveLength(1)
})

test('#6571 short Marker and Washi Tape strokes with Shift pullback or collinear foldback stay open and unfilled', () => {
  const identity = (p: { clientX: number; clientY: number }) => ({ x: p.clientX, y: p.clientY })
  const input = new PencilInput(1, false)
  input.append([event(0, 0), event(100, 0), event(15, 0), event(25, 0)], identity, false, true)
  input.append([event(25, 0, 0)], identity, true, true)

  const marker = freehandNode(uid(), input.samples, defaultMarker(), 1, 'marker', 'figma')
  expect(marker.network?.edges).toHaveLength(1)
  expect(marker.fills).toEqual([])

  const tape = freehandNode(uid(), input.samples, defaultTape(), 1, 'washi-tape', 'figma')
  expect(tape.network?.edges).toHaveLength(1)
  expect(tape.fills).toEqual([])

  // Even raw collinear 1D foldback samples passed directly to freehandNode must never auto-close or fill.
  const rawFoldback = freehandNode(
    uid(),
    [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 100, y: 0, pressure: 0.5 },
      { x: 15, y: 0, pressure: 0.5 },
      { x: 25, y: 0, pressure: 0.5 },
    ],
    defaultMarker(),
    1,
    'marker',
    'figma',
  )
  expect(rawFoldback.network?.edges).toHaveLength(3)
  expect(rawFoldback.fills).toEqual([])

  // Short open zigzag within marker width*1.5 stays open rather than auto-closing into a filled loop.
  const shortOpen = freehandNode(
    uid(),
    [
      { x: 0, y: 0, pressure: 0.5 },
      { x: 8, y: 6, pressure: 0.5 },
      { x: 16, y: -6, pressure: 0.5 },
      { x: 25, y: 0, pressure: 0.5 },
    ],
    defaultMarker(),
    1,
    'marker',
    'figma',
  )
  expect(shortOpen.network?.edges).toHaveLength((shortOpen.network?.vertices.length ?? 0) - 1)
  expect(shortOpen.fills).toEqual([])
})

test('#6571 defaultPencil provides high-contrast white default in dark mode while keeping light default', () => {
  expect(defaultPencil().color).toBe('#000000')
  expect(defaultPencil(true).color).toBe(DARK_PENCIL_COLOR)
  expect(DARK_PENCIL_COLOR).toBe('#ffffff')
})

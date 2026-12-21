import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, stroke, effect, validateDocument, defaultLayout, defaultSizing, type DesignDocument, type DesignNode } from './model'
import { scaleAnchor, scaleInputFactor, scaleSubtreePatches, selectionScaleFrame } from './selection-scale'
import { insertInstance, stampKeys } from './components'
import { VectorEngine } from './generated/design-kernel/design_kernel'
const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(e => e.dispose()))
test('scale input distinguishes a 1px dimension from a multiplier and rejects invalid arithmetic', () => {
  expect(scaleInputFactor('2x')).toBe(2); expect(scaleInputFactor('200%')).toBe(2)
  expect(scaleInputFactor('150', 100)).toBe(1.5); expect(scaleInputFactor('2', 1)).toBe(2)
  for (const value of ['2x', '0', '1/0']) expect(() => scaleInputFactor(value, 1)).toThrow()
})
function fixture() {
  const doc = blank(), frame = node('frame', 10, 20, 100, 80), child = node('rectangle', 8, 12, 40, 30)
  frame.children = [child.id]; frame.fills = []; frame.clip = false
  child.strokes = [{ ...stroke(), width: 2.5, dash: '4 2' }]; child.effects = [{ ...effect('shadow'), radius: 3.5, x: 2, y: 3 }]
  doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  const editor = new Editor(doc); editors.push(editor); editor.select([frame.id]); return { editor, frame, child }
}
test('Scale center matches the live Figma 256→512 center anchor without changing native local content', () => {
  const { editor, frame, child } = fixture()
  editor.update([frame.id], { width: 256, height: 256, transform: [1, 0, 0, 1, 5704, 96] })
  const before = editor.state.doc
  expect(editor.scaleSelection(2)).toBe(true)
  // Baked scale: the root transform stays rigid and the box/style metrics double.
  expect(editor.state.doc.nodes[frame.id].transform).toEqual([1, 0, 0, 1, 5576, -32])
  expect(editor.state.doc.nodes[frame.id].width).toBe(512)
  expect(editor.state.doc.nodes[frame.id].height).toBe(512)
  expect(editor.state.doc.nodes[child.id].transform).toEqual([1, 0, 0, 1, 16, 24])
  expect(editor.state.doc.nodes[child.id].width).toBe(80)
  expect(editor.state.doc.nodes[child.id].height).toBe(60)
  expect(editor.state.doc.nodes[child.id].strokes[0].width).toBe(5)
  expect(selectionScaleFrame(editor.state.doc, editor.state.page, [frame.id]).width).toBe(512)
  expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)
  editor.undo(); expect(editor.state.doc).toEqual(before)
  editor.redo(); expect(editor.state.doc.nodes[frame.id].transform).toEqual([1, 0, 0, 1, 5576, -32])
})
test('all nine anchors remain fixed through reflected/sheared parents and fractional scaling', () => {
  for (let anchor = 0; anchor < 9; anchor++) {
    const { editor, frame, child } = fixture()
    editor.update([frame.id], { transform: [-.8, .6, .4, 1.2, 140.125, -60.25] }); editor.select([child.id])
    const before = editor.state.doc, scaleFrame = selectionScaleFrame(before, editor.state.page, [child.id]), at = scaleAnchor(scaleFrame, anchor)
    expect(editor.scaleSelection(1.375, anchor)).toBe(true)
    const node = editor.state.doc.nodes[child.id]
    expect(node.width).toBeCloseTo(40 * 1.375, 10); expect(node.height).toBeCloseTo(30 * 1.375, 10)
    expect(node.transform.slice(0, 4)).toEqual(before.nodes[child.id].transform.slice(0, 4))
    const after = scaleAnchor(selectionScaleFrame(editor.state.doc, editor.state.page, [child.id]), anchor)
    expect(after.x).toBeCloseTo(at.x, 10); expect(after.y).toBeCloseTo(at.y, 10)
    editor.undo(); expect(editor.state.doc).toEqual(before)
  }
})
test('nested selection scales only its root; locked ancestors and invalid factors do not mutate history', () => {
  const { editor, frame, child } = fixture(); editor.select([frame.id, child.id]); const before = editor.state.doc
  expect(editor.scaleSelection(2, 0)).toBe(true)
  expect(editor.state.doc.nodes[frame.id].width).toBe(200)
  expect(editor.state.doc.nodes[child.id].width).toBe(80)
  expect(editor.state.doc.nodes[child.id].transform[0]).toBe(1)
  editor.undo(); expect(editor.state.doc).toEqual(before)
  for (const factor of [0, -1, NaN, Infinity, 10001]) { expect(editor.scaleSelection(factor)).toBe(false); expect(editor.state.doc).toEqual(before) }
  editor.update([frame.id], { locked: true }, 'lock'); editor.select([child.id]); const locked = editor.state.doc
  expect(editor.scaleSelection(2)).toBe(false); expect(editor.state.doc).toBe(locked)
})
test('Scale uses the same CPU material, stroke and gradient algorithm as an equivalent camera transform', () => {
  const { editor, frame, child } = fixture()
  editor.update([frame.id], { transform: [1, 0, 0, 1, 0, 0] })
  editor.update([child.id], { fills: [{ ...paint('#ff0000'), kind: 'linear', stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }] }] })
  expect(editor.state.doc.nodes[child.id].fills[0].kind).toBe('linear')
  const before = editor.state.doc; expect(editor.scaleSelection(2, 0)).toBe(true)
  const kernel = new VectorEngine()
  try {
    const render = (doc: typeof before, zoom: number) => { kernel.load_document(JSON.stringify(doc)); return kernel.render_rgba(JSON.stringify({ pageId: editor.state.page, width: 256, height: 256, view: { x: 0, y: 0, zoom }, transparent: true, rasterProfile: 'figma' })) }
    const expected = render(before, 2), actual = render(editor.state.doc, 1)
    expect(expected.some((v, i) => i % 4 === 3 && v > 0)).toBe(true)
    // Baked geometry and a camera zoom both scale the authored material, but
    // edge antialiasing lands on different subpixel samples. Compare coverage
    // energy instead of demanding byte-identical AA.
    const alpha = (pixels: Uint8Array) => {
      let count = 0, sum = 0
      for (let i = 3; i < pixels.length; i += 4) { if (pixels[i] > 0) count++; sum += pixels[i] }
      return { count, sum }
    }
    const a = alpha(expected), b = alpha(actual)
    expect(Math.abs(a.count - b.count) / Math.max(1, a.count)).toBeLessThan(0.01)
    expect(Math.abs(a.sum - b.sum) / Math.max(1, a.sum)).toBeLessThan(0.01)
  } finally { kernel.free() }
})

function single(node: DesignNode, schemaVersion: DesignDocument['schemaVersion'] = 38): Editor {
  const doc = blank('scale invariants')
  doc.schemaVersion = schemaVersion
  doc.nodes[node.id] = node
  doc.pages[0].children = [node.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([node.id])
  return editor
}

test('#2620 dimensionless ratios stay fixed so 3x/4x presets pass validation', () => {
  for (const [kind, preset] of [['rectangle', 0.45], ['star', (3 - Math.sqrt(5)) / 2]] as const) {
    for (const factor of [3, 4]) {
      const shape = node(kind, 10, 20, 80, 80)
      shape.innerRadius = preset
      const editor = single(shape)
      expect(editor.scaleSelection(factor)).toBe(true)
      const scaled = editor.state.doc.nodes[shape.id]
      expect(scaled.innerRadius).toBe(preset)
      expect(scaled.width).toBeCloseTo(80 * factor, 8)
      expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)
    }
  }
})

test('#2620 bakes vector networks, curve geometry, layout metrics, sizing, side weights and dashes', () => {
  const vector = node('vector', 0, 0, 100, 50)
  vector.fills = [paint('#ff0000')]
  vector.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 50 }],
    edges: [{ id: 'ab', from: 'a', to: 'b', c1: { x: 20, y: 10 }, c2: { x: 80, y: 40 } }],
  }
  let editor = single(vector)
  expect(editor.scaleSelection(2)).toBe(true)
  let scaled = editor.state.doc.nodes[vector.id]
  expect(scaled.width).toBe(200); expect(scaled.height).toBe(100)
  expect(scaled.network!.vertices.map(({ x, y }) => [x, y])).toEqual([[0, 0], [200, 100]])
  expect(scaled.network!.edges[0].c1).toEqual({ x: 40, y: 20 })
  expect(scaled.network!.edges[0].c2).toEqual({ x: 160, y: 80 })
  expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)

  const curved = node('vector', 0, 0, 100, 50)
  curved.kind = 'vector'
  curved.network = undefined
  curved.vectorGeometry = {
    fillRule: 'evenodd',
    fill: [{ move: [0, 0] }, { line: [100, 0] }, { line: [100, 50] }, 'close'],
    stroke: [{ move: [0, 0] }, { cubic: [10, 10, 20, 20, 100, 50] }],
    cornerSource: {
      network: {
        fillRule: 'evenodd',
        vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }, { id: 'c', x: 100, y: 50 }],
        edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'ca', from: 'c', to: 'a' }],
      },
      radii: [4, 8, 12],
      smoothing: 0.5,
      scale: [2, 2],
    },
  }
  curved.fills = [paint('#00ff00')]
  editor = single(curved)
  expect(editor.scaleSelection(2)).toBe(true)
  scaled = editor.state.doc.nodes[curved.id]
  expect(scaled.vectorGeometry!.fill).toEqual([{ move: [0, 0] }, { line: [200, 0] }, { line: [200, 100] }, 'close'])
  expect(scaled.vectorGeometry!.stroke).toEqual([{ move: [0, 0] }, { cubic: [20, 20, 40, 40, 200, 100] }])
  const source = scaled.vectorGeometry!.cornerSource!
  expect(source.network.vertices.map(({ x, y }) => [x, y])).toEqual([[0, 0], [200, 0], [200, 100]])
  expect(source.radii).toEqual([8, 16, 24])
  expect(source.scale).toEqual([2, 2])
  expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)

  const frame = node('frame', 0, 0, 120, 80)
  frame.layout = { ...defaultLayout(), mode: 'grid', gap: 12, lineGap: 8, padding: [16, 10, 14, 6], columns: 2,
    gridColumns: [{ mode: 'fixed', value: 60 }, { mode: 'flex', value: 1 }],
    gridRows: [{ mode: 'fixed', value: 30 }] }
  frame.sizing = { ...defaultSizing(), minWidth: 40, minHeight: 20, maxWidth: 1000, maxHeight: 800 }
  frame.strokeWeights = [1, 2, 3, 4]
  frame.strokes = [{ ...stroke('#000000', 2), dash: '4 2', dashOffset: 3,
    widthProfile: [{ position: 0, left: 1.5, right: 0.35 }, { position: 1, left: 1.5, right: 0.35 }] }]
  editor = single(frame)
  expect(editor.scaleSelection(2)).toBe(true)
  scaled = editor.state.doc.nodes[frame.id]
  expect(scaled.layout).toMatchObject({ gap: 24, lineGap: 16, padding: [32, 20, 28, 12] })
  expect(scaled.layout!.gridColumns).toEqual([{ mode: 'fixed', value: 120 }, { mode: 'flex', value: 1 }])
  expect(scaled.layout!.gridRows).toEqual([{ mode: 'fixed', value: 60 }])
  expect(scaled.sizing).toMatchObject({ minWidth: 80, minHeight: 40, maxWidth: 2000, maxHeight: 1600 })
  expect(scaled.strokeWeights).toEqual([2, 4, 6, 8])
  expect(scaled.strokes[0].width).toBe(4)
  expect(scaled.strokes[0].dash).toBe('8 4')
  expect(scaled.strokes[0].dashOffset).toBe(6)
  // Width-profile entries are half-width multipliers, not pixel distances.
  expect(scaled.strokes[0].widthProfile).toEqual([{ position: 0, left: 1.5, right: 0.35 }, { position: 1, left: 1.5, right: 0.35 }])
  expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)
})

test('#2700 instance text and effect sentinels scale without leaking invalid geometry', () => {
  const main = node('frame', 0, 0, 100, 50)
  const label = node('text', 4, 4, 80, 20)
  label.text = 'Label'
  label.fontSize = 14
  main.children = [label.id]
  main.component = { variants: {}, properties: {} }
  const instance = node('frame', 0, 0, 100, 50)
  instance.instance = { componentId: main.id, overrides: {}, propertyValues: {} }
  const shape = node('rectangle', 120, 0, 40, 40)
  shape.sizing = { ...defaultSizing(), maxWidth: 1e7, maxHeight: 1e7 }
  shape.effects = [{ ...effect('shadow'), radius: 600 }]
  const doc = blank('Scale instance')
  doc.nodes = { [main.id]: main, [label.id]: label, [instance.id]: instance, [shape.id]: shape }
  doc.pages[0].children = [main.id, instance.id, shape.id]
  const editor = new Editor(doc); editors.push(editor)
  editor.select([instance.id])
  expect(editor.scaleSelection(2)).toBe(true)
  const overrides = editor.state.doc.nodes[instance.id].instance!.overrides
  expect(overrides[label.id].fontSize).toBe(28)
  expect(overrides[label.id].width).toBe(160)
  editor.select([shape.id])
  expect(editor.scaleSelection(2)).toBe(true)
  const scaled = editor.state.doc.nodes[shape.id]
  expect(scaled.effects[0].radius).toBe(1000)
  expect(scaled.sizing!.maxWidth).toBe(1e7)
  expect(scaled.sizing!.maxHeight).toBe(1e7)
  expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)
})

function instanceScaleFixture() {
  const doc = blank('Scale instance styles'), page = doc.pages[0]
  const add = (n: DesignNode, parent?: DesignNode) => {
    doc.nodes[n.id] = n
    ;(parent ? parent.children : page.children).push(n.id)
    return n
  }
  const icon = add(node('frame', 300, 200, 40, 20))
  icon.fills = []
  const iconLabel = add(node('text', 0, 0, 40, 20), icon)
  iconLabel.text = 'icon'; iconLabel.fontSize = 10
  icon.component = { variants: {}, properties: {} }
  stampKeys(doc, icon.id)
  const master = add(node('frame', 0, 0, 100, 100))
  master.radii = [12, 12, 12, 12]
  master.strokes = [{ ...stroke('#000000', 2), width: 2 }]
  master.effects = [{ ...effect('shadow'), radius: 4, x: 2, y: 2 }]
  master.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8, padding: [12, 12, 12, 12] }
  const label = add(node('text', 0, 0, 80, 20), master)
  label.text = 'Hi'; label.fontSize = 16
  const nestedId = insertInstance(doc, icon.id, page.id, { x: 0, y: 0 }, master.id)
  master.component = { variants: {}, properties: {} }
  stampKeys(doc, master.id)
  const instanceId = insertInstance(doc, master.id, page.id, { x: 200, y: 100 })
  return { doc, icon, iconLabel, master, label, nested: doc.nodes[nestedId], nestedId, instance: doc.nodes[instanceId], instanceId }
}
test('#4417 instance scale writes root styles/layout overrides and accumulates children and nested instances', () => {
  const { doc, iconLabel, label, nested, nestedId, instanceId } = instanceScaleFixture()
  const anchor = { x: 200, y: 100 }, labelKey = label.componentKey || label.id
  const nestedKey = nested.componentKey || nestedId
  const nestedLabelKey = `${nestedKey}/${iconLabel.componentKey || iconLabel.id}`
  const first = scaleSubtreePatches(doc, [instanceId], 2, anchor)[instanceId]
  const firstRoot: any = first.instance!.overrides.$root
  expect(firstRoot.width).toBe(200); expect(firstRoot.height).toBe(200)
  expect(firstRoot.radii).toEqual([24, 24, 24, 24])
  expect(firstRoot.strokes[0].width).toBe(4)
  expect(firstRoot.effects[0].radius).toBe(8)
  expect(firstRoot.layout).toMatchObject({ gap: 16, padding: [24, 24, 24, 24] })
  expect(first.instance!.overrides[labelKey].fontSize).toBe(32)
  expect(first.instance!.overrides[nestedKey].width).toBe(80)
  expect(first.instance!.overrides[nestedLabelKey].fontSize).toBe(20)

  const next = structuredClone(doc)
  Object.assign(next.nodes[instanceId], structuredClone(first))
  const second = scaleSubtreePatches(next, [instanceId], 2, anchor)[instanceId]
  const secondRoot: any = second.instance!.overrides.$root
  expect(secondRoot.width).toBe(400); expect(secondRoot.height).toBe(400)
  expect(secondRoot.radii).toEqual([48, 48, 48, 48])
  expect(secondRoot.strokes[0].width).toBe(8)
  expect(secondRoot.effects[0].radius).toBe(16)
  expect(secondRoot.layout).toMatchObject({ gap: 32, padding: [48, 48, 48, 48] })
  expect(second.instance!.overrides[labelKey].fontSize).toBe(64)
  expect(second.instance!.overrides[nestedKey].width).toBe(160)
  expect(second.instance!.overrides[nestedLabelKey].fontSize).toBe(40)
})
test('#4417 authored instance reads root styles from its component template until overrides exist', () => {
  const master = node('frame', 0, 0, 100, 100)
  master.radii = [12, 12, 12, 12]
  master.strokes = [{ ...stroke('#000000', 2), width: 2 }]
  master.effects = [{ ...effect('shadow'), radius: 4, x: 2, y: 2 }]
  master.layout = { ...defaultLayout(), gap: 8, padding: [12, 12, 12, 12] }
  const label = node('text', 0, 0, 80, 20)
  label.text = 'Hi'; label.fontSize = 16; label.componentKey = label.id
  master.children = [label.id]
  master.component = { variants: {}, properties: {} }
  master.componentKey = '$root'
  const instance = node('frame', 200, 0, 100, 100)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  const doc = blank('authored scale instance')
  doc.nodes = { [master.id]: master, [label.id]: label, [instance.id]: instance }
  doc.pages[0].children = [master.id, instance.id]
  const first = scaleSubtreePatches(doc, [instance.id], 2, { x: 200, y: 0 })[instance.id]
  const firstRoot: any = first.instance!.overrides.$root
  expect(firstRoot).toMatchObject({
    width: 200, height: 200, radii: [24, 24, 24, 24], layout: { gap: 16, padding: [24, 24, 24, 24] },
  })
  expect(firstRoot.strokes[0].width).toBe(4)
  expect(firstRoot.effects[0].radius).toBe(8)
  expect(first.instance!.overrides[label.componentKey].fontSize).toBe(32)
  const next = structuredClone(doc)
  Object.assign(next.nodes[instance.id], structuredClone(first))
  const second = scaleSubtreePatches(next, [instance.id], 2, { x: 200, y: 0 })[instance.id]
  expect(second.instance!.overrides.$root).toMatchObject({
    width: 400, height: 400, radii: [48, 48, 48, 48], layout: { gap: 32, padding: [48, 48, 48, 48] },
  })
  expect(second.instance!.overrides[label.componentKey].fontSize).toBe(64)
})
test('#4417 editor instance scale accumulates generated child fonts and root geometry through two 2x passes', () => {
  const { doc, iconLabel, label, nested, nestedId, instanceId } = instanceScaleFixture()
  const editor = new Editor(doc); editors.push(editor)
  editor.select([instanceId])
  const initial = editor.state.doc
  const labelKey = label.componentKey || label.id
  const nestedKey = nested.componentKey || nestedId
  const nestedLabelKey = `${nestedKey}/${iconLabel.componentKey || iconLabel.id}`
  const generated = (source: DesignDocument, key: string) =>
    Object.values(source.nodes).find(n => n.instanceOrigin?.owner === instanceId && n.instanceOrigin.key === key)
  expect(editor.scaleSelection(2)).toBe(true)
  const after1 = editor.state.doc
  expect(after1.nodes[instanceId].instance!.overrides.$root).toMatchObject({
    width: 200, height: 200, radii: [24, 24, 24, 24], layout: { gap: 16, padding: [24, 24, 24, 24] },
  })
  expect(generated(after1, labelKey)?.fontSize).toBe(32)
  expect(generated(after1, nestedLabelKey)?.fontSize).toBe(20)
  expect(editor.scaleSelection(2)).toBe(true)
  const after2 = editor.state.doc
  expect(after2.nodes[instanceId].instance!.overrides.$root).toMatchObject({
    width: 400, height: 400, radii: [48, 48, 48, 48], layout: { gap: 32, padding: [48, 48, 48, 48] },
  })
  expect(generated(after2, labelKey)?.fontSize).toBe(64)
  expect(generated(after2, nestedLabelKey)?.fontSize).toBe(40)
  expect(generated(after2, nestedKey)?.width).toBe(160)
  expect(validateDocument(JSON.parse(JSON.stringify(after2)))).toEqual(after2)
  editor.undo(); expect(editor.state.doc).toEqual(after1)
  editor.undo(); expect(editor.state.doc).toEqual(initial)
})

test('#2620 fractional scaling keeps sizing admissible instead of writing sub-minimum constraints', () => {
  const shape = node('rectangle', 0, 0, 40, 40)
  shape.sizing = { ...defaultSizing(), minWidth: 0.01, minHeight: 0.02, maxWidth: 0.02, maxHeight: 0.02 }
  const editor = single(shape)
  expect(editor.scaleSelection(0.01)).toBe(true)
  const scaled = editor.state.doc.nodes[shape.id]
  expect(scaled.sizing!.minWidth).toBeGreaterThanOrEqual(0.01)
  expect(scaled.sizing!.minHeight).toBeGreaterThanOrEqual(0.01)
  expect(scaled.sizing!.maxWidth).toBeGreaterThanOrEqual(scaled.sizing!.minWidth)
  expect(scaled.sizing!.maxHeight).toBeGreaterThanOrEqual(scaled.sizing!.minHeight)
  expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)
})

test('Scale keeps perspective, depth and extrusion depth within schema bounds', () => {
  const doc = blank('spatial scale')
  doc.schemaVersion = 24
  const frame = node('frame', 0, 0, 100, 80)
  frame.spatial = {
    pose: {
      rotateX: 10, rotateY: 20, rotateZ: 0, depth: 120, origin: [0.5, 0.5],
      backfaceVisible: true, visible: true, extrusion: { depth: 20, color: '#336699', lighting: 0.5 },
    },
    perspective: { distance: 2000, visible: true },
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const doubled = scaleSubtreePatches(doc, [frame.id], 2, { x: 0, y: 0 })[frame.id]
  expect(doubled.spatial?.pose?.depth).toBe(240)
  expect(doubled.spatial?.pose?.extrusion?.depth).toBe(40)
  expect(doubled.spatial?.perspective?.distance).toBe(4000)
  const large = scaleSubtreePatches(doc, [frame.id], 10000, { x: 0, y: 0 })[frame.id]
  expect(large.spatial?.pose?.depth).toBe(1e6)
  expect(large.spatial?.pose?.extrusion?.depth).toBe(2000)
  expect(large.spatial?.perspective?.distance).toBe(1e7)
  expect(() => validateDocument({
    ...doc, nodes: { ...doc.nodes, [frame.id]: { ...frame, ...large } },
  })).not.toThrow()

  const edge = structuredClone(doc)
  const edgeFrame = edge.nodes[frame.id]
  edgeFrame.spatial!.pose!.depth = 600000
  edgeFrame.spatial!.perspective!.distance = 10
  edgeFrame.spatial!.pose!.extrusion = { depth: 20 }
  const scaled = scaleSubtreePatches(edge, [frame.id], 2, { x: 0, y: 0 })[frame.id]
  expect(scaled.spatial?.pose?.depth).toBe(1e6)
  expect(scaled.spatial?.pose?.extrusion?.depth).toBe(40)
  expect(scaled.spatial?.perspective?.distance).toBe(20)
  const tiny = scaleSubtreePatches(edge, [frame.id], 0.01, { x: 0, y: 0 })[frame.id]
  expect(tiny.spatial?.perspective?.distance).toBe(1)
  expect(tiny.spatial?.pose?.extrusion?.depth).toBe(0.2)
  expect(() => validateDocument({
    ...edge, nodes: { ...edge.nodes, [frame.id]: { ...edgeFrame, ...tiny } },
  })).not.toThrow()
})
test('Editor scaleSelection commits valid scaled 3D spatial parameters', () => {
  const doc = blank('spatial scale editor')
  doc.schemaVersion = 24
  const frame = node('frame', 0, 0, 100, 80)
  frame.spatial = {
    pose: {
      rotateX: 12, rotateY: 24, rotateZ: 0, depth: 500000, origin: [0.5, 0.5],
      backfaceVisible: true, visible: true, extrusion: { depth: 20 },
    },
    perspective: { distance: 10, visible: true },
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([frame.id])
  expect(editor.scaleSelection(2)).toBe(true)
  const spatial = editor.state.doc.nodes[frame.id].spatial
  expect(spatial?.pose?.depth).toBe(1e6)
  expect(spatial?.pose?.extrusion?.depth).toBe(40)
  expect(spatial?.perspective?.distance).toBe(20)
  expect(validateDocument(JSON.parse(JSON.stringify(editor.state.doc)))).toEqual(editor.state.doc)
})

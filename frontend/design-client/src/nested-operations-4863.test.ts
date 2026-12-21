import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { geometry_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { emptySystem } from './design-system'
import { applyFrameSizePreset } from './frame-presets'
import { blank, defaultLayout, defaultSizing, defaultTextStyle, effect, node, paint, stroke, validateDocument } from './model'
import { copyProperties, pasteProperties, pasteSelectiveProperties, readProperties } from './property-clipboard'
import { defaultSketchFade } from './sketch-shared-fade'

const editors: Editor[] = []

function withGeometry(editor: Editor) {
  editors.push(editor)
  Object.assign(editor, {
    runGeometry: async (payload: unknown) => JSON.parse(geometry_json(JSON.stringify(payload))),
  })
  return editor
}

function editorFor(doc: ReturnType<typeof blank>, geometry = false) {
  const editor = new Editor(doc)
  if (geometry) return withGeometry(editor)
  editors.push(editor)
  return editor
}

function designSystemDoc(schemaVersion = 38) {
  const doc = blank('4863')
  doc.schemaVersion = schemaVersion as typeof doc.schemaVersion
  doc.designSystem = emptySystem()
  doc.designSystem.collections.theme = { name: 'Theme', modes: ['Light'], defaultMode: 'Light' }
  doc.designSystem.variables.accent = { name: 'Accent', kind: 'color', collection: 'theme', values: { Light: '#ff0000' } }
  doc.designSystem.variables.space = { name: 'Space', kind: 'number', collection: 'theme', values: { Light: 8 } }
  doc.designSystem.variables.other = { name: 'Other', kind: 'number', collection: 'theme', values: { Light: 12 } }
  doc.designSystem.variables.radius = { name: 'Radius', kind: 'number', collection: 'theme', values: { Light: 4 } }
  doc.designSystem.styles.brand = { name: 'Brand', kind: 'paint', value: [paint('#ff0000')] }
  return doc
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

test('#4863 paste properties preserves target layout and never injects layout into groups', () => {
  const source = blank('source')
  source.schemaVersion = 38
  const plainFrame = node('frame', 0, 0, 100, 80)
  plainFrame.fills = [paint('#112233')]
  source.nodes[plainFrame.id] = plainFrame
  source.pages[0].children = [plainFrame.id]
  const plainPacket = readProperties(copyProperties(source, plainFrame.id))

  const layoutFrame = node('frame', 0, 0, 120, 80)
  layoutFrame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
  layoutFrame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  const target = blank('target')
  target.schemaVersion = 38
  target.nodes[layoutFrame.id] = layoutFrame
  target.pages[0].children = [layoutFrame.id]
  pasteProperties(target, [layoutFrame.id], plainPacket)
  expect(target.nodes[layoutFrame.id].layout).toEqual({ ...defaultLayout(), mode: 'horizontal', gap: 12 })
  expect(target.nodes[layoutFrame.id].sizing).toMatchObject({ width: 'hug', height: 'hug' })
  expect(target.nodes[layoutFrame.id].fills).toEqual(plainFrame.fills)
  expect(() => validateDocument(target)).not.toThrow()

  const autoSource = blank('auto')
  autoSource.schemaVersion = 38
  const frame = node('frame', 0, 0, 200, 100)
  frame.layout = { ...defaultLayout(), mode: 'vertical', gap: 8 }
  frame.fills = [paint('#336699')]
  autoSource.nodes[frame.id] = frame
  autoSource.pages[0].children = [frame.id]
  const autoPacket = readProperties(copyProperties(autoSource, frame.id))
  const group = node('group', 0, 0, 120, 80)
  const groupTarget = blank('group target')
  groupTarget.schemaVersion = 38
  groupTarget.nodes[group.id] = group
  groupTarget.pages[0].children = [group.id]
  pasteProperties(groupTarget, [group.id], autoPacket)
  expect(groupTarget.nodes[group.id].layout).toBeUndefined()
  expect(groupTarget.nodes[group.id].fills).toEqual(frame.fills)
  expect(() => validateDocument(groupTarget)).not.toThrow()
})

test('#4863 property paste promotes schema 38 color interpolation and schema 42 spread method', () => {
  const source = blank('paint schema')
  source.schemaVersion = 42
  const src = node('rectangle', 0, 0, 80, 40)
  src.fills = [{
    ...paint('#ff0000', 'linear'),
    colorInterpolation: 'oklab',
    spreadMethod: 'repeat',
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  source.nodes[src.id] = src
  source.pages[0].children = [src.id]
  validateDocument(source)
  const packet = readProperties(copyProperties(source, src.id, 'fills'))
  const target = blank('low schema')
  target.schemaVersion = 2
  const dst = node('rectangle', 20, 20, 60, 30)
  target.nodes[dst.id] = dst
  target.pages[0].children = [dst.id]
  pasteProperties(target, [dst.id], packet)
  expect(target.schemaVersion).toBeGreaterThanOrEqual(42)
  expect(target.nodes[dst.id].fills[0].colorInterpolation).toBe('oklab')
  expect(target.nodes[dst.id].fills[0].spreadMethod).toBe('repeat')
  expect(() => validateDocument(target)).not.toThrow()

  const colorSource = blank('color interpolation')
  colorSource.schemaVersion = 38
  const colorNode = node('rectangle', 0, 0, 80, 40)
  colorNode.fills = [{ ...paint('#ff0000', 'linear'), colorInterpolation: 'oklch' }]
  colorSource.nodes[colorNode.id] = colorNode
  colorSource.pages[0].children = [colorNode.id]
  const colorTarget = blank('low 38')
  colorTarget.schemaVersion = 2
  const colorDst = node('rectangle', 0, 0, 60, 30)
  colorTarget.nodes[colorDst.id] = colorDst
  colorTarget.pages[0].children = [colorDst.id]
  pasteProperties(colorTarget, [colorDst.id], readProperties(copyProperties(colorSource, colorNode.id, 'fills')))
  expect(colorTarget.schemaVersion).toBeGreaterThanOrEqual(38)
  expect(() => validateDocument(colorTarget)).not.toThrow()
})

test('#4863 selective paste remaps effect bindings and clears rich-text run color on fill paste', () => {
  const doc = designSystemDoc(38)
  const source = node('rectangle', 0, 0, 40, 40)
  source.effects = [{ ...effect('inner-shadow'), id: 'inner' }, { ...effect('shadow'), id: 'shadow' }]
  source.bindings = { 'effects.1.radius': 'space' }
  const target = node('rectangle', 100, 0, 40, 40)
  target.effects = [{ ...effect('shadow'), id: 'old-shadow' }, { ...effect('blur'), id: 'old-blur' }]
  target.bindings = { 'effects.0.spread': 'other', 'effects.1.radius': 'radius' }
  const text = node('text', 200, 0, 120, 30)
  text.text = 'Hello'
  text.textStyle = defaultTextStyle()
  text.textRuns = [{ start: 0, end: 5, color: '#ff0000' }]
  doc.nodes[source.id] = source
  doc.nodes[target.id] = target
  doc.nodes[text.id] = text
  doc.pages[0].children = [source.id, target.id, text.id]
  const packet = readProperties(copyProperties(doc, source.id))

  pasteSelectiveProperties(doc, [target.id], packet, 'shadows-append')
  expect(doc.nodes[target.id].bindings?.['effects.0.spread']).toBe('other')
  expect(doc.nodes[target.id].bindings?.['effects.1.radius']).toBe('radius')
  expect(doc.nodes[target.id].bindings?.['effects.2.radius']).toBe('space')
  expect(doc.nodes[target.id].effects.map(effect => effect.kind)).toEqual(['shadow', 'blur', 'shadow'])

  const replaced = structuredClone(target)
  replaced.id = node('rectangle').id
  replaced.effects = structuredClone(target.effects.slice(0, 2))
  replaced.bindings = structuredClone(target.bindings)
  delete replaced.bindings?.['effects.2.radius']
  doc.nodes[replaced.id] = replaced
  doc.pages[0].children.push(replaced.id)
  pasteSelectiveProperties(doc, [replaced.id], packet, 'shadows-replace')
  expect(doc.nodes[replaced.id].effects.map(effect => effect.kind)).toEqual(['blur', 'shadow'])
  expect(doc.nodes[replaced.id].bindings?.['effects.0.radius']).toBe('radius')
  expect(doc.nodes[replaced.id].bindings?.['effects.1.radius']).toBe('space')
  expect(doc.nodes[replaced.id].bindings?.['effects.0.spread']).toBeUndefined()

  pasteSelectiveProperties(doc, [text.id], packet, 'fills-replace')
  expect(doc.nodes[text.id].textRuns?.[0].color).toBeUndefined()
  expect(doc.nodes[text.id].fills).toMatchObject([{ kind: source.fills[0].kind, color: source.fills[0].color }])
})

test('#4863 selective paste size scales network vector geometry with the target dimensions', () => {
  const doc = blank('size network')
  doc.schemaVersion = 16
  const source = node('vector', 0, 0, 200, 100)
  source.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 200, y: 0 }, { id: 'v2', x: 0, y: 100 }],
    edges: [{ id: 'e0', from: 'v0', to: 'v1', c1: { x: 40, y: 10 }, c2: { x: 160, y: 10 } }, { id: 'e1', from: 'v1', to: 'v2' }, { id: 'e2', from: 'v2', to: 'v0' }],
  }
  const target = node('vector', 300, 0, 100, 50)
  target.network = structuredClone(source.network)
  for (const vertex of target.network.vertices) {
    vertex.x /= 2
    vertex.y /= 2
  }
  for (const edge of target.network.edges) {
    if (edge.c1) { edge.c1.x /= 2; edge.c1.y /= 2 }
    if (edge.c2) { edge.c2.x /= 2; edge.c2.y /= 2 }
  }
  doc.nodes[source.id] = source
  doc.nodes[target.id] = target
  doc.pages[0].children = [source.id, target.id]
  const packet = readProperties(copyProperties(doc, source.id))
  pasteSelectiveProperties(doc, [target.id], packet, 'size')
  expect(doc.nodes[target.id].width).toBe(200)
  expect(doc.nodes[target.id].height).toBe(100)
  expect(doc.nodes[target.id].network?.vertices[1]).toMatchObject({ x: 200, y: 0 })
  expect(doc.nodes[target.id].network?.edges[0].c1).toEqual({ x: 40, y: 10 })
  expect(doc.nodes[target.id].network?.edges[0].c2).toEqual({ x: 160, y: 10 })
  validateDocument(doc)
})

test('#4863 outline skips empty and pure-fill siblings without stripping their bindings or styles', async () => {
  const doc = designSystemDoc(38)
  const stroked = node('rectangle', 10, 10, 60, 40)
  stroked.fills = []
  stroked.strokes = [stroke('#ff0000', 4)]
  const empty = node('rectangle', 90, 10, 40, 40)
  empty.fills = []
  empty.strokes = []
  empty.name = 'Empty'
  const pure = node('rectangle', 150, 10, 40, 40)
  pure.fills = [paint('#00aa00')]
  pure.strokes = []
  pure.name = 'Pure'
  pure.bindings = { 'fills.0.color': 'accent' }
  pure.styleRefs = { fills: 'brand' }
  doc.nodes[stroked.id] = stroked
  doc.nodes[empty.id] = empty
  doc.nodes[pure.id] = pure
  doc.pages[0].children = [stroked.id, empty.id, pure.id]
  const editor = editorFor(doc, true)
  editor.select([stroked.id, empty.id, pure.id])
  await expect(editor.geometry('outline')).resolves.toBeUndefined()
  expect(editor.state.message).toBe('矢量几何运算')
  expect(editor.state.doc.nodes[empty.id]).toMatchObject({ name: 'Empty', kind: 'rectangle' })
  expect(editor.state.doc.nodes[pure.id]).toMatchObject({
    name: 'Pure', bindings: { 'fills.0.color': 'accent' }, styleRefs: { fills: 'brand' },
  })
  expect(editor.state.doc.nodes[stroked.id]).toBeUndefined()
  expect(editor.state.selection).toHaveLength(1)
  expect(editor.state.doc.nodes[editor.state.selection[0]].kind).toBe('vector')
  expect(() => validateDocument(structuredClone(editor.state.doc))).not.toThrow()
})

test('#4863 outline supports mixed frame + shape selections in Figma and Sketch', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    interfacePreference.set({ uiMode, locale: 'zh-CN' })
    const doc = blank(`mixed ${uiMode}`)
    doc.schemaVersion = 38
    const frame = node('frame', 10, 10, 120, 80)
    frame.name = 'Card'
    frame.fills = [paint('#ffffff')]
    frame.strokes = [stroke('#111111', 2)]
    const shape = node('rectangle', 180, 10, 60, 40)
    shape.fills = []
    shape.strokes = [stroke('#0000ff', 3)]
    doc.nodes[frame.id] = frame
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [frame.id, shape.id]
    const editor = editorFor(doc, true)
    editor.select([frame.id, shape.id])
    await dispatchEditorCommand(editor, 'outline-stroke')
    expect(editor.state.doc.nodes[frame.id]).toBeDefined()
    expect(editor.state.doc.nodes[frame.id].strokes).toEqual([])
    expect(editor.state.doc.nodes[shape.id]).toBeUndefined()
    expect(editor.state.selection.length).toBe(2)
    expect(editor.state.selection.some(id => editor.state.doc.nodes[id]?.kind === 'vector')).toBe(true)
    validateDocument(structuredClone(editor.state.doc))
  }
})

test('#4863 Figma text + shape outline is one atomic undo step', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('text shape outline')
  doc.schemaVersion = 38
  const text = node('text', 10, 10, 100, 30)
  text.text = 'Hi'
  text.fontSize = 24
  text.textStyle = defaultTextStyle()
  text.fills = [paint('#000000')]
  const shape = node('rectangle', 140, 10, 60, 40)
  shape.fills = []
  shape.strokes = [stroke('#00aa00', 3)]
  doc.nodes[text.id] = text
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [text.id, shape.id]
  const editor = editorFor(doc, true)
  editor.select([text.id, shape.id])
  const before = editor.state.doc
  await dispatchEditorCommand(editor, 'outline-stroke')
  expect(editor.state.doc.nodes[text.id].kind).not.toBe('text')
  expect(editor.state.doc.nodes[shape.id]).toBeUndefined()
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('#4863 grouping clears flow sizing and transfers absolute to a single-child wrapper', () => {
  const doc = blank('wrap sizing')
  doc.schemaVersion = 38
  const parent = node('frame', 0, 0, 400, 200)
  parent.layout = { ...defaultLayout(), mode: 'horizontal', gap: 8 }
  const a = node('rectangle', 0, 0, 80, 40)
  a.sizing = { ...defaultSizing(), width: 'fill', height: 'relative', heightRatio: 0.5 }
  const b = node('rectangle', 90, 0, 60, 30)
  b.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.25, absolute: true }
  parent.children = [a.id, b.id]
  doc.nodes[parent.id] = parent
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [parent.id]
  const editor = editorFor(doc)
  editor.select([a.id, b.id])
  editor.group()
  const wrapperId = editor.state.selection[0]
  const wrapper = editor.state.doc.nodes[wrapperId]
  expect(wrapper.kind).toBe('group')
  for (const id of wrapper.children) {
    const child = editor.state.doc.nodes[id]
    expect(child.sizing?.width).toBe('fixed')
    expect(child.sizing?.height).toBe('fixed')
    expect(child.sizing?.widthRatio).toBeUndefined()
    expect(child.sizing?.heightRatio).toBeUndefined()
    expect(child.sizing?.absolute).toBe(false)
  }
  validateDocument(structuredClone(editor.state.doc))

  const singleDoc = blank('absolute transfer')
  singleDoc.schemaVersion = 38
  const stack = node('frame', 0, 0, 300, 100)
  stack.layout = { ...defaultLayout(), mode: 'horizontal' }
  const badge = node('rectangle', 0, 0, 40, 20)
  badge.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.2, height: 'fill', absolute: true }
  stack.children = [badge.id]
  singleDoc.nodes[stack.id] = stack
  singleDoc.nodes[badge.id] = badge
  singleDoc.pages[0].children = [stack.id]
  const singleEditor = editorFor(singleDoc)
  singleEditor.select([badge.id])
  singleEditor.group()
  const badgeWrapper = singleEditor.state.doc.nodes[singleEditor.state.selection[0]]
  expect(badgeWrapper.sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: true })
  expect(badgeWrapper.sizing?.widthRatio).toBeUndefined()
  expect(singleEditor.state.doc.nodes[badge.id].sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: false })
  expect(singleEditor.state.doc.nodes[badge.id].sizing?.widthRatio).toBeUndefined()
  validateDocument(structuredClone(singleEditor.state.doc))
})

test('#4863 reparenting out of layout and applying a fixed frame preset clear relative ratios', () => {
  const doc = blank('reparent sizing')
  doc.schemaVersion = 38
  const stack = node('frame', 0, 0, 300, 100)
  stack.layout = { ...defaultLayout(), mode: 'horizontal' }
  const child = node('rectangle', 0, 0, 40, 20)
  child.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.4, height: 'fill', absolute: true }
  stack.children = [child.id]
  doc.nodes[stack.id] = stack
  doc.nodes[child.id] = child
  doc.pages[0].children = [stack.id]
  const editor = editorFor(doc)
  editor.reparentMany([child.id], doc.pages[0].id)
  expect(editor.state.doc.nodes[child.id].sizing).toMatchObject({ width: 'fixed', height: 'fixed', absolute: false })
  expect(editor.state.doc.nodes[child.id].sizing?.widthRatio).toBeUndefined()
  expect(editor.state.doc.nodes[child.id].sizing?.heightRatio).toBeUndefined()
  validateDocument(structuredClone(editor.state.doc))

  const presetDoc = blank('preset sizing')
  presetDoc.schemaVersion = 38
  const frame = node('frame', 0, 0, 200, 100)
  frame.layout = { ...defaultLayout(), mode: 'horizontal' }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed', widthRatio: 0.5, heightRatio: 0.5 }
  presetDoc.nodes[frame.id] = frame
  presetDoc.pages[0].children = [frame.id]
  const presetEditor = editorFor(presetDoc)
  presetEditor.select([frame.id])
  const applied = applyFrameSizePreset(presetEditor, { width: 320, height: 240 })
  expect(applied.ok).toBe(true)
  const sized = presetEditor.state.doc.nodes[frame.id]
  expect(sized).toMatchObject({ width: 320, height: 240 })
  expect(sized.sizing?.width).toBe('fixed')
  expect(sized.sizing?.height).toBe('fixed')
  expect(sized.sizing?.widthRatio).toBeUndefined()
  expect(sized.sizing?.heightRatio).toBeUndefined()
  validateDocument(structuredClone(presetEditor.state.doc))
})

test('#4863 flatten bakes rotated gradient/mesh paint geometry with the baked vector', async () => {
  const doc = blank('rotated paint')
  doc.schemaVersion = 38
  const rect = node('rectangle', 0, 0, 100, 50)
  rect.transform = [0, 1, -1, 0, 100, 100]
  rect.fills = [{
    ...paint('#ff0000', 'linear'),
    angle: 0,
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  rect.strokes = []
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = editorFor(doc, true)
  editor.select([rect.id])
  await editor.flattenSelection()
  const vector = editor.state.doc.nodes[editor.state.selection[0]]
  expect(vector.kind).toBe('vector')
  expect(vector.transform.slice(0, 4)).toEqual([1, 0, 0, 1])
  expect(vector.fills[0].kind).toBe('linear')
  expect(vector.fills[0].angle).toBeCloseTo(90, 6)
  expect(vector.fills[0].transform).toBeUndefined()

  const meshDoc = blank('rotated mesh')
  meshDoc.schemaVersion = 38
  const meshRect = node('rectangle', 0, 0, 200, 100)
  meshRect.transform = [0, 1, -1, 0, 100, 100]
  meshRect.fills = [paint('#ffffff', 'mesh')]
  meshRect.strokes = []
  const oldPoints = structuredClone(meshRect.fills[0].mesh?.points ?? [])
  meshDoc.nodes[meshRect.id] = meshRect
  meshDoc.pages[0].children = [meshRect.id]
  const meshEditor = editorFor(meshDoc, true)
  meshEditor.select([meshRect.id])
  await meshEditor.flattenSelection()
  const meshVector = meshEditor.state.doc.nodes[meshEditor.state.selection[0]]
  expect(meshVector.fills[0].kind).toBe('mesh')
  const points = meshVector.fills[0].mesh?.points ?? []
  expect(points).toHaveLength(oldPoints.length)
  points.forEach((point, index) => {
    expect(point.x).toBeCloseTo(1 - oldPoints[index].y, 6)
    expect(point.y).toBeCloseTo(oldPoints[index].x, 6)
  })
})

test('#4863 boolean preserves rotated gradient paint geometry, opacity, blend, fade and style references', () => {
  const doc = designSystemDoc(38)
  const a = node('rectangle', 0, 0, 100, 50)
  a.transform = [0, 1, -1, 0, 100, 100]
  a.fills = [{
    ...paint('#ff0000', 'linear'),
    angle: 0,
    stops: [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }],
  }]
  a.strokes = []
  const b = node('rectangle', 0, 0, 100, 50)
  b.transform = [0, 1, -1, 0, 100, 100]
  b.fills = structuredClone(a.fills)
  b.strokes = []
  b.opacity = 0.6
  b.blend = 'multiply'
  b.sketchFade = defaultSketchFade()
  b.bindings = { 'fills.0.color': 'accent' }
  b.variableModes = { theme: 'Light' }
  doc.nodes[a.id] = a
  doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const editor = editorFor(doc)
  editor.select([a.id, b.id])
  editor.group(false, 'union')
  const wrapper = editor.state.doc.nodes[editor.state.selection[0]]
  expect(wrapper.booleanOperation).toBe('union')
  expect(wrapper.fills[0].kind).toBe('linear')
  expect(wrapper.fills[0].angle).toBeCloseTo(90, 6)
  expect(wrapper.opacity).toBe(0.6)
  expect(wrapper.blend).toBe('multiply')
  expect(wrapper.sketchFade).toEqual(defaultSketchFade())
  expect(wrapper.bindings).toEqual({ 'fills.0.color': 'accent' })
  expect(wrapper.variableModes).toEqual({ theme: 'Light' })
  validateDocument(structuredClone(editor.state.doc))
})

test('#4863 flatten evaluates boolean geometry in parent-local axes under rotated and mirrored parents', async () => {
  for (const parentTransform of [[Math.SQRT1_2, Math.SQRT1_2, -Math.SQRT1_2, Math.SQRT1_2, 140, 60], [-1, 0, 0, 1, 300, 40]] as const) {
    const doc = blank('parent local boolean')
    doc.schemaVersion = 38
    const parent = node('frame', 0, 0, 400, 300)
    parent.transform = [...parentTransform] as typeof parent.transform
    const a = node('rectangle', 20, 20, 80, 60)
    a.fills = [paint('#ff0000')]
    const b = node('rectangle', 50, 40, 80, 60)
    b.fills = [paint('#0000ff')]
    parent.children = [a.id, b.id]
    doc.nodes[parent.id] = parent
    doc.nodes[a.id] = a
    doc.nodes[b.id] = b
    doc.pages[0].children = [parent.id]
    const editor = editorFor(doc, true)
    editor.select([a.id, b.id])
    editor.group(false, 'union')
    const booleanId = editor.state.selection[0]
    expect(editor.state.doc.nodes[booleanId].booleanOperation).toBe('union')
    editor.select([booleanId])
    await editor.flattenSelection()
    const vector = editor.state.doc.nodes[editor.state.selection[0]]
    expect(vector.kind).toBe('vector')
    expect(vector.transform[0]).toBeCloseTo(1, 8)
    expect(vector.transform[1]).toBeCloseTo(0, 8)
    expect(vector.transform[2]).toBeCloseTo(0, 8)
    expect(vector.transform[3]).toBeCloseTo(1, 8)
    expect(editor.state.doc.nodes[booleanId]).toBeUndefined()
    validateDocument(structuredClone(editor.state.doc))
  }
})

test('#4863 flatten preserves style metadata and outlines text operands in a single non-nested boolean', async () => {
  const doc = designSystemDoc(38)
  const rect = node('rectangle', 0, 0, 80, 50)
  rect.fills = [paint('#ff0000')]
  rect.strokes = []
  rect.opacity = 0.6
  rect.blend = 'multiply'
  rect.sketchFade = defaultSketchFade()
  rect.bindings = { 'fills.0.color': 'accent' }
  rect.styleRefs = { fills: 'brand' }
  rect.variableModes = { theme: 'Light' }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = editorFor(doc, true)
  editor.select([rect.id])
  await editor.flattenSelection()
  const flat = editor.state.doc.nodes[editor.state.selection[0]]
  expect(flat.kind).toBe('vector')
  expect(flat.opacity).toBe(0.6)
  expect(flat.blend).toBe('multiply')
  expect(flat.sketchFade).toEqual(defaultSketchFade())
  expect(flat.bindings).toEqual({ 'fills.0.color': 'accent' })
  expect(flat.styleRefs).toEqual({ fills: 'brand' })
  expect(flat.variableModes).toEqual({ theme: 'Light' })

  const booleanDoc = designSystemDoc(38)
  const first = node('rectangle', 0, 0, 60, 40)
  first.fills = [paint('#ff0000')]
  first.strokes = []
  const second = node('rectangle', 30, 10, 60, 40)
  second.fills = [paint('#ff0000')]
  second.strokes = []
  second.styleRefs = { fills: 'brand' }
  second.bindings = { 'fills.0.color': 'accent' }
  second.variableModes = { theme: 'Light' }
  booleanDoc.nodes[first.id] = first
  booleanDoc.nodes[second.id] = second
  booleanDoc.pages[0].children = [first.id, second.id]
  const booleanEditor = editorFor(booleanDoc)
  booleanEditor.select([first.id, second.id])
  booleanEditor.group(false, 'union')
  const styledBoolean = booleanEditor.state.doc.nodes[booleanEditor.state.selection[0]]
  expect(styledBoolean.styleRefs).toEqual({ fills: 'brand' })
  expect(styledBoolean.bindings).toEqual({ 'fills.0.color': 'accent' })
  expect(styledBoolean.variableModes).toEqual({ theme: 'Light' })
  validateDocument(structuredClone(booleanEditor.state.doc))

  const textDoc = blank('text boolean flatten')
  textDoc.schemaVersion = 38
  const text = node('text', 10, 10, 120, 32)
  text.text = 'Hi'
  text.fontSize = 24
  text.textStyle = defaultTextStyle()
  text.fills = [paint('#000000')]
  text.strokes = []
  const shape = node('rectangle', 140, 10, 60, 40)
  shape.fills = [paint('#ff0000')]
  shape.strokes = []
  textDoc.nodes[text.id] = text
  textDoc.nodes[shape.id] = shape
  textDoc.pages[0].children = [text.id, shape.id]
  const textEditor = editorFor(textDoc, true)
  textEditor.select([text.id, shape.id])
  textEditor.group(false, 'union')
  const booleanId = textEditor.state.selection[0]
  expect(textEditor.state.doc.nodes[booleanId].children).toEqual([text.id, shape.id])
  textEditor.select([booleanId])
  await textEditor.flattenSelection()
  const flattened = textEditor.state.doc.nodes[textEditor.state.selection[0]]
  expect(flattened.kind).toBe('vector')
  expect(flattened.network?.edges.length ?? 0).toBeGreaterThan(4)
  expect(textEditor.state.doc.nodes[text.id]).toBeUndefined()
  expect(textEditor.state.doc.nodes[booleanId]).toBeUndefined()
  validateDocument(structuredClone(textEditor.state.doc))
})

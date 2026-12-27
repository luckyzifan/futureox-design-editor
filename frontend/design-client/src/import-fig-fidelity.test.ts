import { parseDocumentJson } from './document-compact-json'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { expect, test, vi } from 'vitest'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync, unzipSync, strFromU8 } from 'fflate'
import { decodeFig, figArchive, importFig } from './import-fig'
import { blank, defaultLayout, defaultTextStyle, node, uid, validateDocument, type TextStyle } from './model'
import { emptySystem } from './design-system'
import { kernelSvgPaths, prepareDocumentForEditing } from './kernel/picking'
import { edit_vector_corners_json, export_sketch_json, import_sketch_json, forma_decode_json, forma_encode_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { createImportedCopy } from './import-identity'
import { Editor } from './engine'
import { assignFixedToViewport, prototypeFixedViews } from './prototype'
import * as geometryKernel from './generated/design-kernel/design_kernel'

// Generated regression files use the schema from a real Figma local export.
// They prove preservation/rejection of encoded inputs, not external image parity.
const native = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
const canvas = figArchive(native)['canvas.fig']
const length = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
const schemaPart = canvas.slice(16, 16 + length)
const schema = decodeBinarySchema(inflateSync(schemaPart))
const encoder = compileSchema(schema)
const fields = new Set(schema.definitions.find((d) => d.name === 'NodeChange')!.fields.map((f) => f.name))
const guid = (localID: number) => ({ sessionID: 1, localID })
function encoded(layer: Record<string, unknown>, document: Record<string, unknown> = {}, blobs:Uint8Array[] = [],extra:Record<string,unknown>[] = []) {
  for (const key of [...Object.keys(layer), ...Object.keys(document)])
    expect(fields.has(key), `native schema field ${key}`).toBe(true)
  const message = encoder.encodeMessage({ blobs:blobs.map(bytes=>({bytes})), nodeChanges: [
    { guid: guid(1), type: 'DOCUMENT', name: 'Document', documentColorProfile: 'SRGB', ...document },
    { guid: guid(2), type: 'CANVAS', name: 'Page', parentIndex: { guid: guid(1), position: 'a' } },
    { guid: guid(3), type: 'RECTANGLE', name: 'Subject', parentIndex: { guid: guid(2), position: 'a' },
      size: { x: 40, y: 24 }, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }], ...layer },...extra,
  ] })
  const parts = [schemaPart, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((n, part) => n + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi')); view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) { view.setUint32(offset, part.length, true); bytes.set(part, offset + 4); offset += part.length + 4 }
  return bytes
}
function subject(layer: Record<string, unknown>) {
  const result = importFig(encoded(layer))
  validateDocument(result.document)
  const reopened = prepareDocumentForEditing(JSON.parse(JSON.stringify(result.document)))
  return { ...result, node: Object.values(reopened.nodes).find((n) => n.name === 'Subject')! }
}

const publicFig = (name: string) => new Uint8Array(readFileSync(new URL(
  `../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/${name}.fig`, import.meta.url,
)))

test('Figma frame clipping and two-axis scrolling stay editable across .fig export', () => {
  const header = {
    type: 'RECTANGLE', name: 'Header', guid: guid(4), parentIndex: { guid: guid(3), position: 'a' },
    size: { x: 8, y: 8 }, scrollBehavior: 'FIXED_WHEN_CHILD_OF_SCROLLING_FRAME',
  }
  const input = encoded({ type: 'FRAME', frameMaskDisabled: true, scrollDirection: 'BOTH' }, {}, [], [header])
  const editor = new Editor(importFig(input).document)
  const frame = Object.values(editor.authoredDocument.nodes).find(n => n.name === 'Subject')!
  const pinned = frame.children[0]
  const check = (expectedPin: boolean, expectedClip: boolean) => {
    const doc = editor.authoredDocument
    expect(prototypeFixedViews(doc, frame.id, true)?.topIds ?? []).toEqual(expectedPin ? [pinned] : [])
    const bytes = geometryKernel.export_fig_json(JSON.stringify(doc))
    const changes = decodeFig(bytes).data.nodeChanges
    const rawFrame = changes.find((n: { name?: string }) => n.name === 'Subject')
    expect(rawFrame).toMatchObject({ frameMaskDisabled: !expectedClip, scrollDirection: 'BOTH' })
    const reopened = validateDocument(importFig(bytes).document)
    const reframe = Object.values(reopened.nodes).find(n => n.name === 'Subject')!
    expect(reframe.clip).toBe(expectedClip)
    expect(reframe.prototypeOverflow).toBe('both')
    expect(!!reopened.nodes[reframe.children[0]].fixedToViewport).toBe(expectedPin)
  }
  try {
    check(true, false)
    editor.change('Edit scrolling frame', draft => {
      draft.nodes[frame.id].clip = true
      assignFixedToViewport(draft.nodes[pinned], false)
    })
    check(false, true)
    editor.undo()
    check(true, false)
    editor.redo()
    check(false, true)
  } finally {
    editor.dispose()
  }
})

test('FIG scroll behavior and unrendered noise stay readable in inert source receipts', () => {
  const prototype = importFig(publicFig('prototyping'))
  const prototypeReceipts = prototype.document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings: Record<string, string> }>
  expect(Object.values(prototypeReceipts).filter(entry => entry.bindings.figScrollBehavior)
    .map(entry => entry.bindings.figScrollBehavior)).toEqual(['FIXED_WHEN_CHILD_OF_SCROLLING_FRAME'])
  expect(Object.values(prototype.document.nodes).some(node =>
    node.bindings?.figScrollBehavior)).toBe(false)
  const noise = importFig(publicFig('noise_and_grain'))
  validateDocument(noise.document)
  const noiseEffects = Object.values(noise.document.nodes)
    .flatMap(node => node.effects)
    .filter(effect => effect.kind === 'noise')
  expect(noiseEffects).toEqual([
    expect.objectContaining({ kind: 'noise', noise: expect.objectContaining({ seed: 3426 }) }),
  ])
  expect(noise.warnings.some(warning => warning.includes('未栅格化') && warning.includes('NOISE'))).toBe(false)
})

test('native FIG list spacing is independent of paragraph spacing for plain text', () => {
  const input = encoded({
    type: 'TEXT', textData: { characters: 'Plain' }, fontSize: 14,
    listSpacing: 5, paragraphSpacing: 2,
  })
  const imported = importFig(input)
  const text = Object.values(imported.document.nodes).find(node => node.kind === 'text')!
  expect(text.textStyle).toMatchObject({ listSpacing: 5, paragraphSpacing: 2 })
  expect(text.textStyle?.list).toBeUndefined()
})

test('FIG layers and shared text styles encode the four horizontal alignments', () => {
  const doc = blank()
  doc.schemaVersion = 4
  doc.designSystem = emptySystem()
  const alignments = { start: 'LEFT', center: 'CENTER', end: 'RIGHT', justify: 'JUSTIFIED' } as const
  for (const align of Object.keys(alignments) as TextStyle['align'][]) {
    const text = node('text', 0, 0, 200, 30)
    text.name = `Layer ${align}`
    text.text = 'Alignment'
    text.textStyle = { ...defaultTextStyle(), align }
    doc.nodes[text.id] = text
    doc.pages[0].children.push(text.id)
    doc.designSystem.styles[uid()] = { kind: 'text', name: `Style ${align}`, value: text.textStyle }
  }
  const bytes = geometryKernel.export_fig_json(JSON.stringify(doc))
  const records = decodeFig(bytes).data.nodeChanges
  const opened = importFig(bytes).document
  for (const [align, wire] of Object.entries(alignments)) {
    for (const prefix of ['Layer', 'Style']) {
      expect(records.find((row: { name?: string }) => row.name === `${prefix} ${align}`)?.textAlignHorizontal).toBe(wire)
    }
    expect(Object.values(opened.nodes).find(n => n.name === `Layer ${align}`)?.textStyle?.align).toBe(align)
    expect(Object.values(opened.designSystem!.styles).find(s => s.name === `Style ${align}`)?.value).toMatchObject({ align })
  }
})

test('FIG preserves explicit percentages, pixels and Auto as distinct native line-height units', () => {
  const doc = blank()
  doc.schemaVersion = 21
  doc.designSystem = emptySystem()
  const cases = [
    { name: 'ratio', style: { lineHeight: 1.35 }, units: 'RAW', value: 1.35 },
    { name: 'explicit 100%', style: { lineHeight: 1 }, units: 'RAW', value: 1 },
    { name: 'pixels', style: { lineHeightPixels: 24 }, units: 'PIXELS', value: 24 },
    { name: 'Auto', style: { lineHeightAuto: true }, units: 'PERCENT', value: 100 },
  ]
  for (const example of cases) {
    const text = node('text')
    text.name = example.name
    text.text = 'AB'
    text.textStyle = { ...defaultTextStyle(), ...example.style }
    if (example.name === 'ratio') text.textRuns = [{ start: 1, end: 2, lineHeight: 0.87 }]
    doc.nodes[text.id] = text
    doc.pages[0].children.push(text.id)
    doc.designSystem.styles[uid()] = { kind: 'text', name: `Style ${example.name}`, value: text.textStyle }
  }
  const records = decodeFig(geometryKernel.export_fig_json(JSON.stringify(doc))).data.nodeChanges
  const named = (name: string) => records.find((n: { name?: string }) => n.name === name)
  for (const spec of cases) {
    for (const n of [named(spec.name), named(`Style ${spec.name}`)]) {
      expect(n.lineHeight.units).toBe(spec.units)
      expect(n.lineHeight.value).toBeCloseTo(spec.value, 6)
    }
  }
  const run = named('ratio').textData.styleOverrideTable[0]
  expect(run.lineHeight.units).toBe('RAW')
  expect(run.lineHeight.value).toBeCloseTo(.87, 6)
})

test('native RAW line height survives FIG import and export as a multiplier', () => {
  const original = importFig(publicFig('noise_and_grain')).document
  const reopened = importFig(geometryKernel.export_fig_json(JSON.stringify(original))).document
  for (const doc of [original, reopened]) {
    const text = Object.values(doc.nodes).filter(layer => layer.kind === 'text')
    expect(text).toHaveLength(2)
    for (const layer of text) {
      expect(layer.textStyle?.lineHeight).toBeCloseTo(0.87, 6)
      expect(layer.textStyle?.lineBoxBaseline).toBe('figma-pixel-leading')
      expect(layer.textStyle?.lineHeightPixels).toBeUndefined()
    }
  }
})

test('prototyping.fig keeps the selected filename instead of Figma generic Untitled metadata', () => {
  const imported = importFig(publicFig('prototyping'), 'prototyping')
  expect(imported.document.name).toBe('prototyping')
})

test('legacy FIG Auto accepts a rounded intrinsic line from a real archive', () => {
  const imported = importFig(publicFig('prototyping'))
  const names = new Set(['Scroll', 'No scroll', 'Both directions'])
  const measured = Object.values(imported.document.nodes).filter(node => names.has(node.text ?? ''))
  expect(measured).toHaveLength(3)
  expect(measured.every(node => node.textStyle?.lineHeightAuto &&
    node.textStyle.lineBoxBaseline === 'figma-font-metrics')).toBe(true)
})

test('a real styled FIG vector keeps both windings, all fills, and its stroke', () => {
  const { document } = importFig(publicFig('vector'))
  const authored = Object.values(document.nodes).find(layer => layer.children.length === 7)!
  expect(authored.kind).toBe('group')
  const fills = authored.children.slice(0, 6).map(id => document.nodes[id])
  expect(fills.map(region => region.vectorGeometry?.fillRule))
    .toEqual(['evenodd', 'nonzero', 'nonzero', 'nonzero', 'nonzero', 'nonzero'])
  expect(fills.map(region => region.fills.length)).toEqual([1, 1, 1, 1, 1, 1])
  expect(fills.every(region => (region.vectorGeometry?.fill.length ?? 0) > 0)).toBe(true)
  const stroke = document.nodes[authored.children[6]]
  expect(stroke.strokes).toHaveLength(1)
  expect(stroke.vectorGeometry?.fill).toHaveLength(0)
  expect(stroke.vectorGeometry?.stroke?.length).toBeGreaterThan(0)
  validateDocument(document)
})

test.each([
  [undefined, 'butt', 'none'], ['NONE', 'butt', 'none'], ['ROUND', 'round', 'none'],
  ['SQUARE', 'square', 'none'], ['ARROW_LINES', 'butt', 'arrow'], ['ARROW_EQUILATERAL', 'butt', 'triangle'],
  ['TRIANGLE_FILLED', 'butt', 'triangle'], ['DIAMOND_FILLED', 'butt', 'diamond'], ['CIRCLE_FILLED', 'butt', 'circle'],
  ['WASHI_TAPE_1', 'butt', 'none'],
] as const)('Kiwi stroke cap %s survives import and reopen', (source, cap, marker) => {
  const { node, document, warnings } = subject({
    ...(source === undefined ? {} : { strokeCap: source }),
    strokePaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }],
  })
  expect(node.strokes[0].cap).toBe(cap)
  expect(node.strokes[0].endMarker ?? 'none').toBe(marker)
  expect(document.schemaVersion).toBe(marker === 'none' ? 4 : 8)
  expect(warnings.some(w => w.includes('strokeCap='))).toBe(source === 'WASHI_TAPE_1')
})

test('a native trailing mask cannot erase content painted before it',()=>{
 const {document}=importFig(encoded({type:'FRAME',resizeToFit:true,fillPaints:[]},{},[],[
  {guid:guid(4),type:'RECTANGLE',name:'Before mask',parentIndex:{guid:guid(3),position:'!'},size:{x:40,y:24},fillPaints:[{type:'SOLID',color:{r:1,g:0,b:0,a:1}}]},
  {guid:guid(5),type:'RECTANGLE',name:'Trailing mask',parentIndex:{guid:guid(3),position:'"'},size:{x:20,y:24},mask:true,fillPaints:[{type:'SOLID',color:{r:1,g:1,b:1,a:1}}]},
 ]))
 validateDocument(document)
 const engine=new VectorEngine()
 try{engine.load_document(JSON.stringify(document));const bytes=engine.render_rgba(JSON.stringify({pageId:document.pages[0].id,width:40,height:24,view:{x:0,y:0,zoom:1},transparent:true}))
  for(const x of [5,35])expect(Array.from(bytes.slice((12*40+x)*4,(12*40+x)*4+4))).toEqual([255,0,0,255])
 }finally{engine.free()}
})

test.each([
  { page: true, prefix: true, hidden: false },
  { page: false, prefix: true, hidden: false },
  { page: false, prefix: false, hidden: false },
  { page: false, prefix: true, hidden: true },
])('native FIG alpha runs stop at the next visible mask %j', ({ page, prefix, hidden }) => {
  const paint = (r: number, g: number, b: number) => [{ type: 'SOLID', color: { r, g, b, a: 1 } }]
  const parent = { guid: guid(page ? 2 : 3) }
  const rectangle = (id: number, name: string, position: string, props: Record<string, unknown>) => ({
    guid: guid(id), type: 'RECTANGLE', name, parentIndex: { ...parent, position }, size: { x: 28, y: 16 }, ...props,
  })
  const mask = (id: number, position: string, x: number, visible: boolean) => rectangle(id, 'Mask', position, {
    size: { x: 8, y: 8 }, transform: { m00: 1, m01: 0, m02: x, m10: 0, m11: 1, m12: 4 },
    fillPaints: paint(1, 1, 1), mask: true, maskType: 'ALPHA', visible,
  })
  const first = page ? { size: { x: 28, y: 16 }, fillPaints: paint(1, 0, 0) }
    : { type: 'FRAME', frameMaskDisabled: true, size: { x: 28, y: 16 }, fillPaints: [] }
  const children = [
    ...(!page && prefix ? [rectangle(4, 'Underlay', 'a', { fillPaints: paint(1, 0, 0) })] : []),
    mask(5, 'b', 8, true),
    rectangle(6, 'Green', 'c', { fillPaints: paint(0, 1, 0) }),
    mask(7, 'd', 16, !hidden),
    rectangle(8, 'Blue', 'e', { fillPaints: paint(0, 0, 1) }),
  ]
  const { document } = importFig(encoded(first, {}, [], children))
  validateDocument(document)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    const red = [255, 0, 0, 255], green = [0, 255, 0, 255], blue = [0, 0, 255, 255]
    for (const rasterProfile of ['figma', 'analytic']) {
      const rgba = engine.render_rgba(JSON.stringify({ pageId: document.pages[0].id, width: 28, height: 16,
        view: { x: 0, y: 0, zoom: 1 }, transparent: true, rasterProfile }))
      const sample = (x: number) => Array.from(rgba.slice((8 * 28 + x) * 4, (8 * 28 + x) * 4 + 4))
      expect([sample(2), sample(12), sample(20)]).toEqual([
        prefix ? red : [0, 0, 0, 0], hidden ? blue : green, hidden ? red : blue,
      ])
    }
  } finally { engine.free() }
})

test('repeated FIG geometry is editable per layer and respects each normalized size', () => {
  const network = new Uint8Array(readFileSync(new URL(
    '../../../testing/fixtures/design/fig-card-corners.bin', import.meta.url,
  )))
  const commands = new Uint8Array(28)
  const view = new DataView(commands.buffer)
  for (const [i, point] of [[1, 1], [30, 1], [30, 20]].entries()) {
    commands[9 * i] = i ? 2 : 1
    view.setFloat32(9 * i + 1, point[0], true)
    view.setFloat32(9 * i + 5, point[1], true)
  }
  const layer = { type: 'VECTOR', size: { x: 548, y: 409 },
    vectorData: { normalizedSize: { x: 548, y: 409 }, vectorNetworkBlob: 0 },
    fillGeometry: [{ commandsBlob: 1, windingRule: 'NONZERO' }] }
  const extra = (id: number, name: string, width: number) => ({
    ...layer, guid: guid(id), name, size: { x: width, y: 409 },
    parentIndex: { guid: guid(2), position: String(id) },
  })
  const decodeNetwork = vi.spyOn(geometryKernel, 'decode_fig_network_json')
  const decodeFill = vi.spyOn(geometryKernel, 'decode_fig_fill_commands_json')
  const project = vi.spyOn(geometryKernel, 'network_geometry_json')
  let imported: ReturnType<typeof importFig>
  try {
    imported = importFig(encoded(layer, {}, [network, commands], [
      extra(4, 'Copy', 548), extra(5, 'Wide', 1096),
    ]))
    expect(decodeNetwork).toHaveBeenCalledTimes(2)
    expect(decodeFill).toHaveBeenCalledOnce()
    expect(project).toHaveBeenCalledTimes(2)
  } finally {
    decodeNetwork.mockRestore()
    decodeFill.mockRestore()
    project.mockRestore()
  }
  const find = (name: string) => Object.values(imported.document.nodes).find(n => n.name === name)!
  const base = find('Subject'), copy = find('Copy'), wide = find('Wide')
  const original = base.vectorGeometry!, duplicate = copy.vectorGeometry!
  expect(duplicate).toEqual(original)
  expect(duplicate.fill[0]).not.toBe(original.fill[0])
  expect(original.stroke?.length).toBeGreaterThan(0)
  expect(duplicate.stroke![0]).not.toBe(original.stroke![0])
  const scaledStroke = original.stroke!.map(command => {
    if (command === 'close') return command
    const [kind, coordinates] = Object.entries(command)[0] as [string, number[]]
    return { [kind]: coordinates.map((value, i) => i % 2 === 0 ? 2 * value : value) }
  })
  expect(wide.vectorGeometry!.stroke).toEqual(scaledStroke)
  validateDocument(imported.document)
})

test('FIG brush assets and baked strokes keep the ordinary page and the visible paint order', () => {
  const rectPath = (left: number, right: number) => {
    const points = [[left, 2], [right, 2], [right, 18], [left, 18]]
    const bytes = new Uint8Array(points.length * 9 + 1)
    const view = new DataView(bytes.buffer)
    points.forEach(([x, y], i) => {
      bytes[i * 9] = i ? 2 : 1
      view.setFloat32(i * 9 + 1, x, true)
      view.setFloat32(i * 9 + 5, y, true)
    })
    return bytes
  }
  const outline = (commandsBlob: number) => [{ commandsBlob, windingRule: 'NONZERO', styleID: 0 }]
  const solid = (r: number, g: number, b: number) => ({ type: 'SOLID', color: { r, g, b, a: 1 } })
  const { document, warnings } = importFig(encoded({}, {}, [rectPath(2, 20), rectPath(12, 32)], [
    { guid: guid(4), type: 'CANVAS', name: 'Internal canvas', internalOnly: true, parentIndex: { guid: guid(1), position: 'b' } },
    { guid: guid(5), type: 'BRUSH', name: 'Preset', brushType: 'STRETCH', fillGeometry: outline(0), fillPaints: [solid(0, 0, 1)], parentIndex: { guid: guid(4), position: 'a' } },
    { guid: guid(6), type: 'CANVAS', name: 'Artwork', parentIndex: { guid: guid(1), position: 'c' } },
    { guid: guid(7), type: 'VECTOR', name: 'Brush and fill', size: { x: 40, y: 24 }, fillGeometry: outline(0), fillPaints: [solid(1, 0, 0)], strokeGeometry: outline(1), strokeBrushGuid: guid(5), strokeWeight: 9, strokePaints: [solid(0, 0, 1)], parentIndex: { guid: guid(6), position: 'a' } },
    { guid: guid(8), type: 'VECTOR', name: 'Missing outline', strokeBrushGuid: guid(5), strokePaints: [solid(0, 0, 1)], parentIndex: { guid: guid(6), position: 'b' } },
  ]))
  validateDocument(document)
  expect(warnings).toContain('FIG 笔刷图层「Missing outline」的笔刷外观无法保留，其他图层和该图层的原有填充已导入')
  expect(Object.values(document.nodes).find(n => n.name === 'Preset')?.vectorGeometry?.fill).toHaveLength(5)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    const render = (name: string) => engine.render_rgba(JSON.stringify({ pageId: document.pages.find(p => p.name === name)!.id, width: 40, height: 24, view: { x: 0, y: 0, zoom: 1 }, transparent: true }))
    const sample = (rgba: Uint8Array, x: number) => [...rgba.subarray((8 * 40 + x) * 4, (8 * 40 + x) * 4 + 4)]
    expect(sample(render('Page'), 15)).toEqual([255, 0, 0, 255])
    const pixels = render('Artwork')
    expect(sample(pixels, 5)).toEqual([255, 0, 0, 255])
    expect(sample(pixels, 15)).toEqual([0, 0, 255, 255])
    expect(sample(pixels, 28)).toEqual([0, 0, 255, 255])
    expect(sample(pixels, 36)).toEqual([0, 0, 0, 0])
  } finally { engine.free() }
})

test('FIG automatic axes retain the original measured box until a text edit',()=>{
 for(const [textAutoResize, width, height] of [
   ['WIDTH_AND_HEIGHT', 'hug', 'hug'], ['HEIGHT', 'fixed', 'hug'], ['NONE', 'fixed', 'fixed'],
 ]){
  const {node,document}=subject({type:'TEXT',textAutoResize,textData:{characters:'Completed Tasks'},fontSize:14,size:{x:123,y:20}})
  expect(node.textStyle?.wrap).toBe(textAutoResize!=='WIDTH_AND_HEIGHT')
  expect([node.sizing?.width ?? 'fixed', node.sizing?.height ?? 'fixed']).toEqual([width, height])
  const prepared=prepareDocumentForEditing(document)
  expect(prepared.nodes[node.id]).toMatchObject({ width:123, height:20 })
  const editor=new Editor(prepared)
  editor.updateProperties([node.id], { text:'This edited text has several words that are wider than the source box' },'编辑文字')
  if(width==='hug') expect(editor.state.doc.nodes[node.id].width).toBeGreaterThan(123)
  else expect(editor.state.doc.nodes[node.id].width).toBe(123)
  if(height==='hug' && width==='fixed') expect(editor.state.doc.nodes[node.id].height).toBeGreaterThan(20)
  editor.undo()
  expect(editor.state.doc.nodes[node.id]).toMatchObject({ width:123, height:20, text:'Completed Tasks' })
  editor.dispose()
 }
})

test('FIG vertical fading gradient uses node-to-gradient coordinates, including alpha',()=>{
 const {document}=subject({fillPaints:[{type:'GRADIENT_LINEAR',transform:{m00:0,m01:1,m02:0,m10:-1,m11:0,m12:1},stops:[
  {position:0,color:{r:1,g:0,b:0,a:1}},{position:1,color:{r:1,g:0,b:0,a:0}},
 ]}]})
 const engine=new VectorEngine()
 try{engine.load_document(JSON.stringify(document));const bytes=engine.render_rgba(JSON.stringify({pageId:document.pages[0].id,width:40,height:24,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'}))
  expect(bytes[(2*40+20)*4+3]).toBeGreaterThan(220)
  expect(bytes[(21*40+20)*4+3]).toBeLessThan(35)
 }finally{engine.free()}
})

test('actual FIG vector card radius is rendered rather than silently kept as unused rectangle radii',()=>{
 // The 200-byte network is the geometry shared by the native 548×409 dashboard cards.
 const bytes=new Uint8Array(readFileSync(new URL('../../../testing/fixtures/design/fig-card-corners.bin', import.meta.url)))
 const {document,warnings}=importFig(encoded({type:'VECTOR',size:{x:548,y:409},cornerRadius:6,vectorData:{normalizedSize:{x:548,y:409},vectorNetworkBlob:0}}, {},[bytes]))
 const n=Object.values(document.nodes).find(n=>n.name==='Subject')!
 expect(n.kind).toBe('vector');expect(n.vectorGeometry).toBeDefined();expect(n.network).toBeUndefined()
 const original=n.vectorGeometry!
 expect(original.cornerSource?.radii).toEqual([6,6,6,6])
 expect(original.cornerSource?.network.vertices).toHaveLength(4)
 const wider=JSON.parse(edit_vector_corners_json(JSON.stringify(original),Float64Array.of(12,6,0,6),0))
 expect(wider.cornerSource.network).toEqual(original.cornerSource!.network)
 expect(wider.cornerSource.radii).toEqual([12,6,0,6])
 expect(wider.fill).not.toEqual(original.fill)
 expect(() => edit_vector_corners_json(JSON.stringify(original),Float64Array.of(-1,6,0,6),0)).toThrow(/corner/)
 const stored=structuredClone(document)
 stored.nodes[n.id].vectorGeometry=wider
 const fd=forma_decode_json(forma_encode_json(JSON.stringify(stored)))
 expect(JSON.parse(fd).nodes[n.id].vectorGeometry.cornerSource).toEqual(wider.cornerSource)
 expect(warnings.some(w=>w.includes('圆角'))).toBe(false)
 const engine=new VectorEngine()
 try{engine.load_document(JSON.stringify(document));const pixels=engine.render_rgba(JSON.stringify({pageId:document.pages[0].id,width:12,height:12,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'}))
  expect(pixels[3]).toBe(0);expect(pixels[(6*12+6)*4+3]).toBe(255)
 }finally{engine.free()}
})

test('same-name repeated FIG adoption creates independent new documents, never overwriting the earlier edit',()=>{
  const bytes=encoded({name:'Repeated layer'}),source=importFig(bytes,'Same filename').document
  const first=createImportedCopy(source),editor=new Editor(first)
  try {
    const firstId=editor.state.doc.id,layerId=Object.keys(editor.state.doc.nodes)[0],session=editor.sessionGeneration
    editor.change('Retain first edit',d=>{d.nodes[layerId].name='Local edit'})
    const edited=editor.state.doc
    const second=createImportedCopy(importFig(bytes,'Same filename').document)
    expect(second.id).not.toBe(firstId);expect(second.id).not.toBe(source.id)
    expect(second.name).toBe(first.name)
    expect(editor.load(second)).toBe(true);expect(editor.sessionGeneration).toBeGreaterThan(session)
    expect(edited.nodes[layerId].name).toBe('Local edit')
    expect(Object.values(editor.state.doc.nodes).some(n=>n.name==='Local edit')).toBe(false)
    const changed=createImportedCopy(importFig(encoded({name:'Changed layer',size:{x:52,y:24}}),'Same filename').document)
    expect(new Set([source.id,firstId,second.id,changed.id]).size).toBe(4)
    expect(changed.name).toBe(first.name);expect(editor.load(changed)).toBe(true)
    expect(Object.values(editor.state.doc.nodes).find(n=>n.name==='Changed layer')?.width).toBe(52)
    expect(source.nodes[layerId]?.name).not.toBe('Local edit')
  } finally {editor.dispose()}
})
const blackStroke = { type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }

test('native FIG text casing and styled ranges remain authored through WASM reopening',()=>{
  const result=subject({type:'TEXT',textData:{characters:'aßCD',characterStyleIDs:[0,1,1,0],styleOverrideTable:[
    {styleID:1,textCase:'ORIGINAL',fontSize:18,fillPaints:[{type:'SOLID',color:{r:.2,g:.4,b:.6,a:1}}]},
  ]},textCase:'UPPER',fontSize:14,fontName:{family:'Poppins',style:'SemiBold',postscript:'Poppins-SemiBold'},lineHeight:{units:'PIXELS',value:21},letterSpacing:{units:'PERCENT',value:2}})
  expect(result.document.schemaVersion).toBe(15)
  expect(result.node.text).toBe('aßCD')
  expect(result.node.textStyle).toMatchObject({textCase:'upper',weight:600,lineHeight:1.5,lineBoxBaseline:'figma-pixel-leading',letterSpacing:.28})
  expect(result.node.textRuns?.[0]).toMatchObject({start:1,end:3,textCase:'original',fontSize:18})
})

test('a measured FIG Auto line box survives import without changing literal 100% heights', () => {
  const layer = {
    type: 'TEXT', textData: { characters: 'Test\nAuto' }, fontSize: 30,
    textAutoResize: 'WIDTH_AND_HEIGHT', lineHeight: { units: 'PERCENT', value: 100 },
    size: { x: 69, y: 98 },
    derivedTextData: {
      layoutSize: { x: 69, y: 98 },
      baselines: [0, 49].map(lineY => ({ position: { x: 0, y: lineY + 33.35 },
        lineHeight: 49.2, lineY, lineAscent: 33, width: 68 })),
      fontMetaData: [{ key: { family: 'Poppins', style: 'Bold', postscript: '' }, fontLineHeight: 1.64 }],
    },
  }
  expect(subject(layer).node.textStyle).toMatchObject({
    lineHeight: 1, lineHeightAuto: true, lineBoxBaseline: 'figma-font-metrics',
  })
  const explicitHeight = { ...layer, derivedTextData: { ...layer.derivedTextData, layoutSize: { x: 69, y: 60 } } }
  expect(subject(explicitHeight).node.textStyle?.lineHeight).toBe(1)
  expect(subject(explicitHeight).node.textStyle?.lineHeightAuto).toBeFalsy()
  expect(subject(explicitHeight).node.textStyle?.lineBoxBaseline).toBe('figma-pixel-leading')
})

test.each(['GRADIENT_LINEAR', 'GRADIENT_RADIAL', 'GRADIENT_ANGULAR', 'GRADIENT_DIAMOND'])(
  'FIG %s retains independent stop alpha through document reopening', type => {
    const gradient = { type, opacity: .4, stops: [
      { position: 0, color: { r: .2, g: .4, b: .8, a: .0001 } },
      { position: 1, color: { r: .2, g: .4, b: .8, a: .75 } },
    ] }
    const result = subject({ fillPaints: [gradient], strokePaints: [gradient], strokeWeight: 2 })
    expect(result.document.colorManagement).toBeUndefined()
    for (const paint of [result.node.fills[0], result.node.strokes[0].paint]) {
      expect(paint.opacity).toBeCloseTo(.4, 6)
      expect(paint.stops.map(s => Number(s.color.split('/')[1].slice(0, -1))))
        .toEqual([Math.fround(.0001), .75])
    }
  },
)

test('FIG transparent gradient survives Sketch export/import and encoded GPU constants keep alpha', () => {
  const result = subject({ fillPaints: [{ type: 'GRADIENT_LINEAR', opacity: .5,
    transform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 }, stops: [
    { position: 0, color: { r: 0, g: 0, b: 1, a: .0001 } },
    { position: 1, color: { r: 0, g: 0, b: 1, a: .75 } },
  ] }] })
  const reopen = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(result.document)))).document
  reopen.id = uid()
  validateDocument(reopen)
  const paint = Object.values(reopen.nodes).find((n: any) => n.name === 'Subject') as any
  expect(paint.fills[0].stops).toEqual(result.node.fills[0].stops)
  expect(paint.fills[0].opacity).toBe(.5)
  expect(reopen.colorManagement).toBeUndefined()
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(result.document))
    const options = { pageId: result.document.pages[0].id, width: 40, height: 24,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true, grid: false, rasterProfile: 'analytic' }
    const scene = JSON.parse(engine.compile_gpu(JSON.stringify(options)))
    const stop = result.node.fills[0].stops[0].color
    expect(scene.colors[stop].map(Math.fround)).toEqual([0, 0, 1, Math.fround(.0001)])
    const pixels = engine.render_rgba(JSON.stringify(options))
    const alpha = (x: number) => pixels[(12 * 40 + x) * 4 + 3]
    expect(alpha(2)).toBeLessThan(alpha(20))
    expect(alpha(20)).toBeLessThan(alpha(37))
    expect(alpha(37)).toBeLessThanOrEqual(96)
  } finally { engine.free() }
})

test.each([{ x: 40, y: 0 }, { x: 0, y: 24 }])('FIG zero-dimension line %j keeps its exact endpoints through Rust reopening', (size) => {
  const result = subject({ type: 'LINE', size, fillPaints: [], strokePaints: [blackStroke], strokeWeight: 2 })
  expect(result.node.network?.vertices.map((v) => [v.x, v.y])).toEqual([[0, 0], [size.x, size.y]])
  const paths = kernelSvgPaths(result.node)!
  expect(paths.stroke).toContain(`L${size.x} ${size.y}`)
  expect(result.warnings.some((w) => w.includes('零尺寸线条'))).toBe(true)
})

test('FIG polygon and star retain authored point counts and inner radius', () => {
  expect(subject({ type: 'REGULAR_POLYGON', count: 7 }).node.points).toBe(7)
  const star = subject({ type: 'STAR', count: 8, starInnerScale: 0.25 }).node
  expect(star.points).toBe(8)
  expect(star.innerRadius).toBe(0.25)
})

test('FIG dash pattern and a zero-width stroke are not replaced with a solid one-pixel stroke', () => {
  const dashed = subject({ strokePaints: [blackStroke], strokeWeight: 3, dashPattern: [4, 2] }).node
  expect(dashed.strokes[0].dash).toBe('4 2')
  expect(subject({ strokePaints: [blackStroke], strokeWeight: 0 }).node.strokes[0].width).toBe(0)
})

test('a file-level Display P3 profile preserves paint channels, alpha and its working space', () => {
  const color = { r: 1, g: 0.625, b: 0.25, a: 0.5 }
  const { document } = importFig(encoded({ fillPaints: [
    { type: 'SOLID', color },
    { type: 'GRADIENT_LINEAR', stops: [{ position: 0, color }, { position: 1, color: { ...color, a: 1 } }] },
  ], strokePaints: [{ type: 'SOLID', color }], strokeWeight: 1 }, { documentColorProfile: 'DISPLAY_P3' }))
  expect(validateDocument(document)).toBe(document)
  expect(document.colorManagement?.documentSpace).toBe('display-p3')
  expect(document.rasterProfile).toBe('figma')
  const n = Object.values(document.nodes)[0]
  expect(n.fills[0].color).toBe('color(display-p3 1 0.625 0.25 / 1)')
  expect(n.fills[0].opacity).toBe(.5)
  expect(n.strokes[0].paint.color).toBe(n.fills[0].color)
  expect(n.fills[1].stops[0].color).toBe('color(display-p3 1 0.625 0.25 / 0.5)')
})

test('signed stack alignment survives both FD and Sketch when the native alignment is unchanged', () => {
  const { document } = importFig(encoded({ type:'FRAME', stackMode:'HORIZONTAL', stackWrap:'WRAP',
    stackPrimaryAlignItems:'MAX', stackCounterAlignItems:'CENTER', stackSpacing:4, stackCounterSpacing:8 }))
  const frame = Object.values(document.nodes)[0]
  expect(frame.layout).toMatchObject({wrap:true, lineGap:8, justify:'unsafe-end', align:'unsafe-center'})
  const fdRound = parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(document))))
  expect(fdRound.nodes[frame.id].layout).toMatchObject({wrap:true, gap:4, lineGap:8, justify:'unsafe-end', align:'unsafe-center'})
  const round = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(document)))).document
  expect(round.nodes[frame.id].layout).toMatchObject({wrap:true, gap:4, lineGap:8, justify:'unsafe-end', align:'unsafe-center'})
})

test('a layer-level P3 declaration without a P3 document is not silently reinterpreted', () => {
  expect(() => importFig(encoded({ documentColorProfile: 'DISPLAY_P3' }))).toThrow(/色域|色彩/)
})

test('FIG kiwi stroke caps map to kernel caps and end markers', () => {
  expect(subject({ strokePaints: [blackStroke], strokeWeight: 2, strokeCap: 'NONE' }).node.strokes[0].cap).toBe('butt')
  expect(subject({ strokePaints: [blackStroke], strokeWeight: 2, strokeCap: 'SQUARE' }).node.strokes[0].cap).toBe('square')
  const arrow = subject({ type: 'VECTOR', strokePaints: [blackStroke], strokeWeight: 2, strokeCap: 'ARROW_LINES' })
  expect(arrow.node.strokes[0]).toMatchObject({ cap: 'butt', endMarker: 'arrow' })
  expect(arrow.document.schemaVersion).toBeGreaterThanOrEqual(8)
  const washi = importFig(encoded({ strokePaints: [blackStroke], strokeWeight: 2, strokeCap: 'WASHI_TAPE_1' }))
  validateDocument(washi.document)
  expect(Object.values(washi.document.nodes).find((n) => n.name === 'Subject')!.strokes[0].cap).toBe('butt')
  expect(washi.warnings.some((w) => w.includes('WASHI_TAPE_1'))).toBe(true)
})

test('FIG showShadowBehindNode survives import and WASM reopening', () => {
  const shadow = { type: 'DROP_SHADOW', color: { r: 0, g: 0, b: 0, a: 0.5 }, offset: { x: 2, y: 3 }, radius: 4, spread: 1, visible: true, showShadowBehindNode: true }
  const result = subject({ effects: [shadow] })
  expect(result.node.effects[0]).toMatchObject({ kind: 'shadow', showShadowBehindNode: true, x: 2, y: 3 })
  const plain = subject({ effects: [{ ...shadow, showShadowBehindNode: false }] })
  expect(plain.node.effects[0].showShadowBehindNode).toBe(false)
})

test('OKLAB/OKLCH gradient interpolation imports natively and HSL/SRGB_LINEAR warn cleanly (#2818)', () => {
  const stops = [{ position: 0, color: { r: 0, g: 0, b: 0, a: 1 } }, { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } }]
  expect(subject({ fillPaints: [{ type: 'GRADIENT_LINEAR', interpolationColorSpace: 'OKLCH', stops }] }).node.fills[0].colorInterpolation).toBe('oklch')
  expect(subject({ fillPaints: [{ type: 'GRADIENT_LINEAR', interpolationColorSpace: 'OKLAB', stops }] }).node.fills[0].colorInterpolation).toBe('oklab')
  const hsl = importFig(encoded({ fillPaints: [{ type: 'GRADIENT_LINEAR', interpolationColorSpace: 'HSL', stops }] }))
  expect(hsl.warnings.some((w) => w.includes('HSL'))).toBe(true)
})

test('non-uniform FIG border weights import per-side strokeWeights on rectangles and report on ellipses', () => {
  const result = importFig(encoded({ strokePaints: [blackStroke], strokeWeight: 2,
    borderStrokeWeightsIndependent: true, borderTopWeight: 1, borderRightWeight: 2,
    borderBottomWeight: 3, borderLeftWeight: 4 }))
  validateDocument(result.document)
  expect(result.document.schemaVersion).toBe(38)
  const layer = Object.values(result.document.nodes).find((n) => n.name === 'Subject')!
  expect(layer.strokes[0].width).toBe(2)
  expect(layer.strokeWeights).toEqual([1, 2, 3, 4])
  expect(result.warnings.some((w) => w.includes('非均匀'))).toBe(false)
  expect(layer.bindings).toBeUndefined()

  const ellipseResult = importFig(encoded({ type: 'ELLIPSE', strokePaints: [blackStroke], strokeWeight: 2,
    borderStrokeWeightsIndependent: true, borderTopWeight: 1, borderRightWeight: 2,
    borderBottomWeight: 3, borderLeftWeight: 4 }))
  validateDocument(ellipseResult.document)
  const ellipseLayer = Object.values(ellipseResult.document.nodes).find((n) => n.name === 'Subject')!
  expect(ellipseLayer.strokeWeights).toBeUndefined()
  const note = (ellipseResult.document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { figUntranslated?: string } }>)[ellipseLayer.id].bindings?.figUntranslated
  expect(note).toContain('borderStrokeWeightsIndependent(non-uniform)')
  expect(ellipseResult.warnings.some((w) => w.includes('非均匀'))).toBe(true)
})

test('FIG glass bevel width and independent Splay survive import and Rust reopening', () => {
  const glass = { type: 'GLASS', radius: 1, bevelSize: 2.5, refractionRadius: 8,
    refractionIntensity: 0.5, chromaticAberration: 0.2, specularAngle: 45, specularIntensity: 0.5, reflectionDistance: 0.5 }
  expect(subject({ effects: [glass] }).node.effects[0].glass).toMatchObject({ bevelSize: 2.5, splay: 0.5 })
  const clamped = importFig(encoded({ effects: [{ ...glass, bevelSize: -1 }] }))
  validateDocument(clamped.document)
  expect(Object.values(clamped.document.nodes).find(n => n.name === 'Subject')!.effects[0].glass).toMatchObject({ bevelSize: 0.001 })
  expect(clamped.warnings.some(w => w.includes('倒角') && w.includes('-1'))).toBe(true)
  expect(() => importFig(encoded({ effects: [{ ...glass, reflectionDistance: 2 }] }))).toThrow(/光线扩散/)
})

test('native v106 XOR and OUTLINE retain their executable semantics', () => {
  const node=Object.values(importFig(encoded({type:'BOOLEAN_OPERATION',booleanOperation:'XOR'})).document.nodes)[0]
  expect(node.booleanOperation).toBe('exclude')
  expect(subject({mask:true,maskType:'OUTLINE'}).node.maskType).toBe('outline')
})


test('native resizeToFit frames without a stack are un-clipped groups, while auto-layout and component sets stay frames',()=>{
 const {node:group}=subject({type:'FRAME',resizeToFit:true,frameMaskDisabled:false,fillPaints:[]})
 expect(group.kind).toBe('group');expect(group.clip).toBe(false)
 expect(subject({type:'FRAME',resizeToFit:false,frameMaskDisabled:false}).node).toMatchObject({kind:'frame',clip:true})
 expect(subject({type:'FRAME',resizeToFit:true,stackMode:'HORIZONTAL'}).node.kind).toBe('frame')
 expect(subject({type:'FRAME',resizeToFit:true,isStateGroup:true}).node.kind).toBe('frame')
})

test('empty slices and v106 WIDGET import while painted slices or unknown nodes stay rejected', () => {
  const slice = importFig(encoded({ type: 'SLICE', fillPaints: [] }))
  validateDocument(slice.document)
  const layer = Object.values(slice.document.nodes).find((n) => n.name === 'Subject')!
  expect(layer.kind).toBe('slice')
  expect(slice.document.schemaVersion).toBeGreaterThanOrEqual(10)
  const widget = importFig(encoded({ type: 'WIDGET', fillPaints: [] }))
  validateDocument(widget.document)
  expect(() => importFig(encoded({ type: 'SLICE' }))).toThrow(/切片/)
  expect(() => importFig(encoded({ type: 'FUTURE_UNKNOWN_NODE', fillPaints: [] }))).toThrow(/FUTURE_UNKNOWN_NODE/)
})

test('connectors, stickies and text style extras use the native schema', () => {
  const connected = importFig(encoded({
    type: 'CONNECTOR', fillPaints: [], connectorLineStyle: 'ELBOWED',
    connectorStart: { endpointNodeID: guid(4), position: { x: 10, y: 20 }, magnet: 'TOP' },
    connectorEnd: { endpointNodeID: guid(5), position: { x: 30, y: 40 }, magnet: 'RIGHT' },
  }, {}, [], [
    { guid: guid(4), type: 'RECTANGLE', name: 'Left', parentIndex: { guid: guid(2), position: '!' }, size: { x: 10, y: 10 }, fillPaints: [] },
    { guid: guid(5), type: 'RECTANGLE', name: 'Right', parentIndex: { guid: guid(2), position: '"' }, size: { x: 10, y: 10 }, fillPaints: [] },
  ]))
  validateDocument(connected.document)
  const connector = Object.values(connected.document.nodes).find((n) => n.name === 'Subject')!
  expect(connector.kind).toBe('vector')
  expect(connector.connector).toMatchObject({
    style: 'elbow',
    from: { anchor: { x: 0.5, y: 0 } },
    to: { anchor: { x: 1, y: 0.5 } },
  })
  expect(connector.connector?.from.nodeId).toBe(Object.values(connected.document.nodes).find((n) => n.name === 'Left')!.id)
  const sticky = importFig(encoded({ type: 'STICKY', fontSize: 18, textData: { characters: 'remember' }, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0.9, b: 0.2, a: 1 } }] }))
  validateDocument(sticky.document)
  const note = Object.values(sticky.document.nodes).find((n) => n.name === 'Subject')!
  expect(note.board).toEqual({ kind: 'sticky' })
  expect(note.text).toBe('remember')
  expect(note.fontSize).toBe(18)
  const text = importFig(encoded({
    type: 'TEXT', fontSize: 14, textData: { characters: 'fi' }, textAlignVertical: 'BOTTOM', textDecoration: 'UNDERLINE',
    toggledOnOTFeatures: ['LIGA'], toggledOffOTFeatures: ['DLIG'],
    fontVariations: [{ axisTag: 0x77676874, value: 700 }, { axisTag: 0x736c6e74, value: -8 }],
  }))
  validateDocument(text.document)
  const styled = Object.values(text.document.nodes).find((n) => n.name === 'Subject')!
  expect(styled.textStyle).toMatchObject({ verticalAlign: 'bottom', features: ['liga', '-dlig'], variations: [{ tag: 'slnt', value: -8 }] })
  expect(styled.textRuns?.[0]).toMatchObject({ start: 0, end: 2, underline: true })
  expect(text.document.schemaVersion).toBeGreaterThanOrEqual(20)
})

test('effect blends map natively and prototype clicks become playable', () => {
  const shadow = importFig(encoded({ effects: [{ type: 'DROP_SHADOW', radius: 4, visible: true, blendMode: 'MULTIPLY', color: { r: 0, g: 0, b: 0, a: 0.5 }, offset: { x: 1, y: 2 } }] }))
  validateDocument(shadow.document)
  const layer = Object.values(shadow.document.nodes).find((n) => n.name === 'Subject')!
  expect(layer.effects[0]).toMatchObject({ kind: 'shadow', blend: 'multiply', showShadowBehindNode: false })
  const note = (shadow.document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { figUntranslated?: string } }> | undefined)?.[layer.id]?.bindings?.figUntranslated
  expect(note).toBeUndefined()
  const flow = importFig(encoded({
    fillPaints: [],
    prototypeInteractions: [{ event: { interactionType: 'ON_CLICK' }, actions: [{ navigationType: 'NAVIGATE', transitionType: 'DISSOLVE', transitionDuration: 1, transitionNodeID: guid(3) }] }],
  }))
  validateDocument(flow.document)
  const source = Object.values(flow.document.nodes).find((n) => n.name === 'Subject')!
  const stored = (flow.document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: { prototypeFlow?: string } }> | undefined)?.[source.id]?.bindings?.prototypeFlow
  expect(stored).toBeUndefined()
  expect(flow.warnings.some((w) => w.includes('尚不能直接播放'))).toBe(false)
  expect(flow.document.prototype?.interactions[source.id]).toEqual([{
    trigger: 'click',
    actions: [{ kind: 'navigate', target: source.id, transitionStyle: 'dissolve', durationMs: 1000 }],
  }])
  expect(flow.document.schemaVersion).toBeGreaterThanOrEqual(20)
})

test('FIG frame keeps simultaneous row/column guides, export settings, and overflow through FD', () => {
  const { document } = importFig(encoded({
    type: 'FRAME',
    scrollDirection: 'VERTICAL',
    layoutGrids: [
      { type: 'MIN', pattern: 'STRIPES', axis: 'Y', numSections: 0x7fffffff, sectionSize: 30, gutterSize: 8, visible: false },
      { type: 'MIN', pattern: 'STRIPES', axis: 'X', numSections: 2, sectionSize: 13, gutterSize: 5, offset: 1, visible: true },
    ],
    exportSettings: [{ imageType: 'PNG', suffix: '@2x', constraint: { type: 'CONTENT_SCALE', value: 2 } }],
  }))
  const reopened = validateDocument(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(document)))))
  const frame = Object.values(reopened.nodes).find(node => node.name === 'Subject')!
  expect(frame.layoutGrids).toMatchObject([
    { axis: 'row', count: 0, sectionSize: 30, gutter: 8, visible: false },
    { axis: 'column', count: 2, sectionSize: 13, gutter: 5, margin: 1, visible: true },
  ])
  expect(frame.exportSettings).toEqual([{ id: 'fig-export-0', format: 'png', scale: 2, suffix: '@2x' }])
  expect(frame.prototypeOverflow).toBe('vertical')
})

test('FIG stroke-only boolean renders the source outline and recomputes after an operand moves', () => {
  const points = [[2, 4], [26, 4], [26, 9], [2, 9]]
  const outline = new Uint8Array(points.length * 9 + 1)
  const view = new DataView(outline.buffer)
  points.forEach(([x, y], i) => {
    outline[i * 9] = i ? 2 : 1
    view.setFloat32(i * 9 + 1, x, true)
    view.setFloat32(i * 9 + 5, y, true)
  })
  const strokePaints = [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 } }]
  const { document } = importFig(encoded({
    type: 'BOOLEAN_OPERATION', booleanOperation: 'UNION', fillPaints: [],
    strokeGeometry: [{ commandsBlob: 0, windingRule: 'NONZERO', styleID: 0 }],
    strokePaints, strokeWeight: 2,
  }, {}, [outline], [{
    guid: guid(4), type: 'LINE', name: 'Stroke path', parentIndex: { guid: guid(3), position: 'a' },
    size: { x: 24, y: 0 }, transform: { m00: 1, m01: 0, m02: 2, m10: 0, m11: 1, m12: 6 },
    strokePaints, strokeWeight: 2,
  }]))
  const engine = new VectorEngine()
  const render = (x: number, y: number) => {
    engine.load_document(JSON.stringify(document))
    const bytes = engine.render_rgba(JSON.stringify({ pageId: document.pages[0].id, width: 40, height: 24,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true }))
    return bytes[(y * 40 + x) * 4 + 3]
  }
  try {
    expect(render(12, 4)).toBe(255)
    const operand = Object.values(document.nodes).find(node => node.name === 'Stroke path')!
    operand.transform[5] += 8
    expect(render(12, 4)).toBe(0)
    expect(render(12, 14)).toBeGreaterThan(200)
  } finally { engine.free() }
})

test('FIG union without a baked outline strokes open operands and closed results', () => {
  // Two network anchors, one open segment, no fill regions.
  const network = new Uint8Array(64)
  const view = new DataView(network.buffer)
  view.setUint32(0, 2, true)
  view.setUint32(4, 1, true)
  view.setFloat32(28, 24, true)
  view.setUint32(52, 1, true)
  const strokePaints = [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }]
  const { document } = importFig(encoded({
    type: 'BOOLEAN_OPERATION', booleanOperation: 'UNION', fillPaints: [], strokePaints, strokeWeight: 4, strokeCap: 'ROUND',
  }, {}, [network], [
    { guid: guid(4), type: 'VECTOR', name: 'Open path', parentIndex: { guid: guid(3), position: 'a' },
      size: { x: 24, y: 1 }, vectorData: { vectorNetworkBlob: 0, normalizedSize: { x: 24, y: 1 } },
      transform: { m00: 1, m01: 0, m02: 4, m10: 0, m11: 1, m12: 6 }, fillPaints: [] },
    { guid: guid(5), type: 'ELLIPSE', name: 'Wheel', parentIndex: { guid: guid(3), position: 'b' },
      size: { x: 8, y: 8 }, transform: { m00: 1, m01: 0, m02: 14, m10: 0, m11: 1, m12: 16 }, fillPaints: [] },
  ]))
  const engine = new VectorEngine()
  try {
    const render = () => {
      engine.load_document(JSON.stringify(document))
      const bytes = engine.render_rgba(JSON.stringify({ pageId: document.pages[0].id, width: 40, height: 24,
        view: { x: 0, y: 0, zoom: 1 }, transparent: true }))
      return (x: number, y: number) => [...bytes.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 4)]
    }
    const before = render()
    expect(before(12, 6)).toEqual([0, 0, 255, 255])
    expect(before(3, 6)).toEqual([0, 0, 255, 255])
    expect(before(17, 16)).toEqual([0, 0, 255, 255])
    expect(before(17, 20)).toEqual([0, 0, 0, 0])
    const operand = Object.values(document.nodes).find(node => node.name === 'Open path')!
    operand.transform[5] += 6
    const after = render()
    expect(after(12, 6)).toEqual([0, 0, 0, 0])
    expect(after(12, 12)).toEqual([0, 0, 255, 255])
    expect(after(17, 16)).toEqual(before(17, 16))
  } finally { engine.free() }
})

test('legacy FIG unions use stroke-only operands without filling their holes', () => {
  const strokePaints = [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }]
  const { document } = importFig(encoded({
    type: 'BOOLEAN_OPERATION', booleanOperation: 'UNION',
  }, {}, [], [{
    guid: guid(4), type: 'ROUNDED_RECTANGLE', name: 'Outlined square', parentIndex: { guid: guid(3), position: 'a' },
    size: { x: 10, y: 10 }, transform: { m00: 1, m01: 0, m02: 8, m10: 0, m11: 1, m12: 7 },
    fillPaints: [], strokePaints, strokeWeight: 2, strokeAlign: 'CENTER',
  }]))
  const operand = Object.values(document.nodes).find(node => node.name === 'Outlined square')!
  const engine = new VectorEngine()
  try {
    const sample = () => {
      engine.load_document(JSON.stringify(document))
      const pixels = engine.render_rgba(JSON.stringify({ pageId: document.pages[0].id, width: 40, height: 24,
        view: { x: 0, y: 0, zoom: 1 }, transparent: true }))
      return (x: number, y: number) => [...pixels.subarray((y * 40 + x) * 4, (y * 40 + x) * 4 + 4)]
    }
    const before = sample()
    expect(before(7, 12)).toEqual([255, 0, 0, 255])
    expect(before(12, 12)).toEqual([0, 0, 0, 0])
    operand.transform[4] += 8
    const after = sample()
    expect(after(7, 12)).toEqual([0, 0, 0, 0])
    expect(after(15, 12)).toEqual(before(7, 12))
    expect(after(20, 12)).toEqual(before(12, 12))
  } finally { engine.free() }
})

const zeroMatrix = { m00: 0, m01: 0, m02: 0, m10: 0, m11: 0, m12: 0 }

function measuredClip(
  maskTransform: Record<string, number>,
  maskSize: { x: number; y: number } = { x: 0.5, y: 1 },
  mask = true,
  childTransform?: Record<string, number>,
  maskType: 'ALPHA' | 'OUTLINE' = 'ALPHA',
) {
  const solid = (r: number, g: number, b: number) => [{ type: 'SOLID', color: { r, g, b, a: 1 } }]
  return encoded({
    type: 'FRAME', name: 'Parent artboard', size: { x: 120, y: 80 }, fillPaints: [],
  }, {}, [], [
    { guid: guid(9), type: 'CANVAS', name: 'Internal', internalOnly: true,
      parentIndex: { guid: guid(1), position: '!' } },
    { guid: guid(4), type: 'FRAME', resizeToFit: true, name: 'Clip path group',
      parentIndex: { guid: guid(3), position: 'a' }, size: { x: 0, y: 0 }, fillPaints: [] },
    { guid: guid(5), type: 'FRAME', resizeToFit: true, name: 'left-half', mask, maskType,
      parentIndex: { guid: guid(4), position: 'a' }, size: maskSize, transform: maskTransform, fillPaints: [] },
    { guid: guid(6), type: 'RECTANGLE', name: 'Mask fill', parentIndex: { guid: guid(5), position: 'a' },
      size: { x: 0.5, y: 1 }, fillPaints: solid(1, 1, 1), ...(childTransform ? { transform: childTransform } : {}) },
    { guid: guid(7), type: 'FRAME', resizeToFit: true, name: 'Content group',
      parentIndex: { guid: guid(4), position: 'b' }, size: { x: 120, y: 80 }, fillPaints: [] },
    { guid: guid(8), type: 'RECTANGLE', name: 'Content fill', parentIndex: { guid: guid(7), position: 'a' },
      size: { x: 120, y: 80 }, fillPaints: solid(1, 0, 0) },
  ])
}

test('a normalized objectBoundingBox mask with a zero matrix opens and clips the following object', () => {
  const bytes = measuredClip(zeroMatrix)
  const originalBytes = bytes.slice()
  const result = importFig(bytes, 'Synthetic object bounding box clip')
  validateDocument(result.document)
  const named = (name: string) => Object.values(result.document.nodes).find(node => node.name === name)!
  const mask = named('left-half')
  const content = named('Content group')
  expect(result.document.pages.map(page => page.name).sort()).toEqual(['Internal', 'Page'])
  expect(Object.keys(result.document.nodes)).toHaveLength(6)
  expect(mask).toMatchObject({ width: 0.5, height: 1, mask: true, transform: [120, 0, 0, 80, 0, 0] })
  expect(mask.children).toHaveLength(1)
  expect(result.warnings.some(warning => warning.includes('left-half') && warning.includes('0.5×1') &&
    warning.includes('120×80') && warning.includes('userSpaceOnUse') && warning.includes('重新导入'))).toBe(true)
  const receipts = result.document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings: Record<string, string> }>
  expect(receipts[mask.id].bindings.figUntranslated).toContain('[0,0,0,0,0,0]')
  expect(receipts[mask.id].bindings.figUntranslated).toContain('userSpaceOnUse')
  const saved = forma_encode_json(JSON.stringify(result.document))
  expect(parseDocumentJson(forma_decode_json(saved))).toEqual(result.document)
  expect(bytes).toEqual(originalBytes)
  const page = result.document.pages.find(item => item.name === 'Page')!
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(result.document))
    const pixels = engine.render_rgba(JSON.stringify({
      pageId: page.id, width: 120, height: 80, view: { x: 0, y: 0, zoom: 1 }, transparent: true,
    }))
    const pixel = (x: number, y: number) => [...pixels.subarray((y * 120 + x) * 4, (y * 120 + x) * 4 + 4)]
    expect(pixel(20, 40)).toEqual([255, 0, 0, 255])
    expect(pixel(90, 40)).toEqual([0, 0, 0, 0])
    expect(content.width).toBe(120)
  } finally { engine.free() }
})

test('a singular normalized mask child stays inside the mapped mask', () => {
  const result = importFig(measuredClip(zeroMatrix, { x: 0.5, y: 1 }, true, zeroMatrix))
  validateDocument(result.document)
  const child = Object.values(result.document.nodes).find(node => node.name === 'Mask fill')!
  expect(child.transform).toEqual([1, 0, 0, 1, 0, 0])
  expect(result.warnings.some(warning => warning.includes('Mask fill') && warning.includes('userSpaceOnUse'))).toBe(true)
})

test('a singular outline inside a collapsed clip remains an empty mask after FD round-trip', () => {
  const { document } = importFig(measuredClip(zeroMatrix, { x: 0.5, y: 1 }, true, undefined, 'OUTLINE'))
  const mask = Object.values(document.nodes).find(layer => layer.name === 'left-half')!
  expect(mask).toMatchObject({ mask: true, maskType: 'alpha', opacity: 0, transform: [1, 0, 0, 1, 0, 0] })
  expect(mask.children).toHaveLength(1)
  const reopened = validateDocument(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(document)))))
  const page = reopened.pages.find(item => item.name === 'Page')!
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(reopened))
    const rgba = engine.render_rgba(JSON.stringify({
      pageId: page.id, width: 120, height: 80, view: { x: 0, y: 0, zoom: 1 }, transparent: true,
    }))
    expect(rgba.every((component, index) => index % 4 !== 3 || component === 0)).toBe(true)
  } finally { engine.free() }
})

test('an editable page after the normalized mask can be changed and reopened', () => {
  const extra = encoded({
    type: 'FRAME', name: 'Parent artboard', size: { x: 120, y: 80 }, fillPaints: [],
  }, {}, [], [
    { guid: guid(4), type: 'FRAME', resizeToFit: true, name: 'Clip path group',
      parentIndex: { guid: guid(3), position: 'a' }, size: { x: 0, y: 0 }, fillPaints: [] },
    { guid: guid(5), type: 'FRAME', resizeToFit: true, name: 'left-half', mask: true, maskType: 'ALPHA',
      parentIndex: { guid: guid(4), position: 'a' }, size: { x: 0.5, y: 1 }, transform: zeroMatrix, fillPaints: [] },
    { guid: guid(6), type: 'RECTANGLE', name: 'Mask fill', parentIndex: { guid: guid(5), position: 'a' },
      size: { x: 0.5, y: 1 }, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 } }] },
    { guid: guid(7), type: 'FRAME', resizeToFit: true, name: 'Content group',
      parentIndex: { guid: guid(4), position: 'b' }, size: { x: 120, y: 80 }, fillPaints: [] },
    { guid: guid(8), type: 'RECTANGLE', name: 'Content fill', parentIndex: { guid: guid(7), position: 'a' },
      size: { x: 120, y: 80 }, fillPaints: [{ type: 'SOLID', color: { r: 1, g: 0, b: 0, a: 1 } }] },
    { guid: guid(10), type: 'CANVAS', name: 'Editable following page',
      parentIndex: { guid: guid(1), position: 'b' } },
    { guid: guid(11), type: 'RECTANGLE', name: 'Following page rectangle',
      parentIndex: { guid: guid(10), position: 'a' }, size: { x: 32, y: 20 },
      fillPaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }] },
  ])
  const originalBytes = extra.slice()
  const result = importFig(extra)
  validateDocument(result.document)
  expect(extra).toEqual(originalBytes)
  const workingCopy = createImportedCopy(result.document)
  const reopened = prepareDocumentForEditing(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(workingCopy)))))
  validateDocument(reopened)
  const following = Object.values(reopened.nodes).find(node => node.name === 'Following page rectangle')!
  const editor = new Editor(reopened)
  try {
    editor.change('Edit following page', doc => { doc.nodes[following.id].width = 48 })
    expect(editor.state.doc.nodes[following.id].width).toBe(48)
    editor.undo()
    expect(editor.state.doc.nodes[following.id].width).toBe(32)
    editor.redo()
    expect(editor.state.doc.nodes[following.id].width).toBe(48)
  } finally { editor.dispose() }
})

test('positive singular layers and invertible normalized masks keep the existing admission boundary', () => {
  expect(() => validateDocument(importFig(measuredClip(zeroMatrix, { x: 10, y: 10 })).document)).toThrow('图层数据无效')
  expect(() => validateDocument(importFig(measuredClip(zeroMatrix, { x: 0.5, y: 1 }, false)).document)).toThrow('图层数据无效')
  const invertible = importFig(measuredClip({ m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 }))
  validateDocument(invertible.document)
  expect(invertible.warnings.some(warning => warning.includes('userSpaceOnUse'))).toBe(false)
})

test('legacy FIG instances retain the outer ring of a union with a collapsed stroke interior', () => {
  const strokePaints = [{ type: 'SOLID', color: { r: 0, g: 0, b: 1, a: 1 } }]
  const { document } = importFig(encoded({
    type: 'SYMBOL', fillPaints: [],
  }, {}, [], [
    { guid: guid(4), type: 'BOOLEAN_OPERATION', name: 'Ring', booleanOperation: 'UNION',
      parentIndex: { guid: guid(3), position: 'a' }, size: { x: 13, y: 13 },
      fillPaints: [], strokePaints, strokeWeight: 2, strokeAlign: 'CENTER' },
    { guid: guid(5), type: 'ELLIPSE', name: 'Circle', parentIndex: { guid: guid(4), position: 'a' },
      size: { x: 1.875, y: 1.875 }, transform: { m00: 1, m10: 0, m01: 0, m11: 1, m02: 9.5625, m12: 7.5625 },
      fillPaints: [], strokePaints, strokeWeight: 2, strokeAlign: 'CENTER' },
    { guid: guid(6), type: 'INSTANCE', name: 'Instance', parentIndex: { guid: guid(2), position: 'b' },
      size: { x: 40, y: 24 }, transform: { m00: 1, m10: 0, m01: 0, m11: 1, m02: 20, m12: 0 },
      symbolData: { symbolID: guid(3) } },
  ]))
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    const pixels = engine.render_rgba(JSON.stringify({ pageId: document.pages[0].id, width: 64, height: 24,
      view: { x: 0, y: 0, zoom: 1 }, transparent: true }))
    const alpha = (x: number, y: number) => pixels[(y * 64 + x) * 4 + 3]
    expect(alpha(8, 8)).toBe(255)
    expect(alpha(10, 8)).toBe(0)
    expect(alpha(28, 8)).toBe(255)
    expect(alpha(30, 8)).toBe(0)
  } finally { engine.free() }
})

test('FIG image CROP transform, showShadowBehindNode knockout, NOISE, mixed-run decoration, and maxLines survive WASM render (#1526)', () => {
  // 1) showShadowBehindNode: false knocks out interior shadow behind translucent fill; true preserves it.
  const makeShadowDoc = (behind: boolean) => importFig(encoded({
    size: { x: 32, y: 32 },
    fillPaints: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 0.2 } }],
    effects: [{
      type: 'DROP_SHADOW', visible: true, radius: 6, spread: 0, offset: { x: 0, y: 0 },
      color: { r: 0, g: 0, b: 0, a: 0.8 }, showShadowBehindNode: behind,
    }],
  })).document
  const knockedDoc = makeShadowDoc(false)
  const behindDoc = makeShadowDoc(true)
  validateDocument(knockedDoc)
  validateDocument(behindDoc)

  // 2) Native NOISE (DUOTONE) and LINEAR_DODGE / LINEAR_BURN effect blends.
  const noisyDoc = importFig(encoded({
    size: { x: 32, y: 32 },
    fillPaints: [{ type: 'SOLID', color: { r: 0.5, g: 0.5, b: 0.5, a: 1 } }],
    effects: [
      {
        type: 'NOISE', visible: true, noiseType: 'DUOTONE', density: 0.8, noiseSize: { x: 2, y: 2 },
        opacity: 0.15, color: { r: 1, g: 0.1, b: 0.1, a: 0.85 },
        secondaryColor: { r: 0.1, g: 0.2, b: 1, a: 0.9 }, blendMode: 'OVERLAY', seed: 101,
      },
      {
        type: 'INNER_SHADOW', visible: true, radius: 3, spread: 0, offset: { x: 1, y: 1 },
        color: { r: 1, g: 1, b: 1, a: 0.5 }, blendMode: 'LINEAR_DODGE',
      },
    ],
  })).document
  validateDocument(noisyDoc)
  const noisyLayer = Object.values(noisyDoc.nodes).find(n => n.name === 'Subject')!
  expect(noisyLayer.effects[0]).toMatchObject({
    kind: 'noise', blend: 'overlay', opacity: Math.fround(0.85),
    noise: { mode: 'duotone', density: Math.fround(0.8), noiseSize: [2, 2], seed: 101 },
  })
  expect(noisyLayer.effects[1]).toMatchObject({ kind: 'inner-shadow', blend: 'linear-dodge' })

  // 3) Mixed-run textDecoration inheritance + maxLines with ENDING truncation.
  const textRes = subject({
    type: 'TEXT', fontSize: 14, size: { x: 64, y: 80 },
    textAutoResize: 'HEIGHT', textTruncation: 'ENDING', maxLines: 2,
    textDecoration: 'UNDERLINE',
    textData: {
      characters: 'AB CD EF\nSecond line\nThird line overflow',
      characterStyleIDs: [0, 0, 1, 1, 1, 1, 2, 2],
      styleOverrideTable: [
        { styleID: 1, fontSize: 16 },
        { styleID: 2, textDecoration: 'NONE' },
      ],
    },
  })
  expect(textRes.document.schemaVersion).toBeGreaterThanOrEqual(37)
  expect(textRes.node.textStyle).toMatchObject({ truncation: 'ending', maxLines: 2 })
  expect(textRes.node.textRuns?.slice(0, 3)).toEqual([
    { start: 0, end: 2, underline: true },
    { start: 2, end: 6, fontSize: 16, underline: true },
    { start: 6, end: 8 },
  ])

  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(knockedDoc))
    const knocked = engine.render_rgba(JSON.stringify({
      pageId: knockedDoc.pages[0].id, width: 48, height: 48, view: { x: 8, y: 8, zoom: 1 }, transparent: true,
    }))
    engine.load_document(JSON.stringify(behindDoc))
    const behind = engine.render_rgba(JSON.stringify({
      pageId: behindDoc.pages[0].id, width: 48, height: 48, view: { x: 8, y: 8, zoom: 1 }, transparent: true,
    }))
    const centerIdx = (24 * 48 + 24) * 4
    expect(knocked[centerIdx + 3]).toBeLessThanOrEqual(55)
    expect(knocked[centerIdx]).toBeGreaterThanOrEqual(250)
    expect(behind[centerIdx + 3]).toBeGreaterThanOrEqual(75)
    expect(behind[centerIdx]).toBeLessThan(180)
  } finally {
    engine.free()
  }
})

test.each(['BALANCE', 'PRETTY'] as const)('FIG re-export keeps %s and the native typography message types', wrap => {
  const toggles = {
    toggledOnOTFeatures: ['PCAP', 'CALT', 'SS01', 'SS20', 'CV99'],
    toggledOffOTFeatures: ['LIGA', 'KERN', 'CV01'],
  }
  const source = encoded({
    type: 'TEXT', textData: { characters: 'Balance across lines' }, fontSize: 21,
    textWrapStyle: wrap, textTruncation: 'ENDING', listSpacing: 6.5,
    ...toggles,
    fontVariations: [{ axisTag: 0x77647468, value: 90 }, { axisTag: 0x736c6e74, value: -8 }],
  })
  const bytes = geometryKernel.export_fig_json(JSON.stringify(importFig(source).document))
  const archive = figArchive(bytes)['canvas.fig']
  const length = new DataView(archive.buffer, archive.byteOffset, archive.byteLength).getUint32(12, true)
  const output = decodeBinarySchema(inflateSync(archive.subarray(16, 16 + length)))
  const signature = (s: typeof schema, name: string) => {
    const type = s.definitions.find(t => t.name === name)!
    return { kind: type.kind, fields: type.fields.map(f => [f.name, f.value, f.type, f.isArray]) }
  }
  for (const name of ['FontVariation', 'TextWrapStyle', 'TextTruncation', 'OpenTypeFeature'])
    expect(signature(output, name)).toEqual(signature(schema, name))
  const fields = signature(output, 'NodeChange').fields
  expect(new Set(fields.map(f => f[1])).size).toBe(fields.length)
  for (const name of ['fontVariations', 'textWrapStyle', 'listSpacing', ...Object.keys(toggles)])
    expect(fields.find(f => f[0] === name)).toEqual(signature(schema, 'NodeChange').fields.find(f => f[0] === name))
  const raw = decodeFig(bytes).data.nodeChanges.find((n: { type: string }) => n.type === 'TEXT')
  expect(raw).toMatchObject({ textWrapStyle: wrap, textTruncation: 'ENDING', listSpacing: 6.5, ...toggles })
  expect(raw.maxLines).toBeUndefined()
  // Independently round-trip the exported field values through the native
  // fixture's schema. This is not an external Figma application check.
  const encodedAgain = encoded({
    type: 'TEXT', textData: { characters: 'Balance across lines' }, textWrapStyle: raw.textWrapStyle,
    textTruncation: raw.textTruncation, listSpacing: raw.listSpacing, fontVariations: raw.fontVariations,
    toggledOnOTFeatures: raw.toggledOnOTFeatures, toggledOffOTFeatures: raw.toggledOffOTFeatures,
  })
  const style = Object.values(importFig(encodedAgain).document.nodes).find(n => n.kind === 'text')!.textStyle
  expect(style).toMatchObject({ wrapStyle: wrap.toLowerCase(), truncation: 'ending', listSpacing: 6.5,
    features: ['pcap', 'calt', 'ss01', 'ss20', 'cv99', '-liga', '-kern', '-cv01'],
    variations: [{ tag: 'wdth', value: 90 }, { tag: 'slnt', value: -8 }] })
})

test('FIG re-export preserves Pretty in a shared text style and explicit instance wrapping', () => {
  const text = {
    type: 'TEXT', name: 'Label', guid: guid(5), parentIndex: { guid: guid(4), position: 'a' },
    size: { x: 80, y: 96 }, fontSize: 16, textAutoResize: 'HEIGHT', textWrapStyle: 'BALANCE',
    textData: { characters: 'Alpha delta gamma. Last word.' },
  }
  const inputs = [
    { type: 'SYMBOL', name: 'Example', guid: guid(4), parentIndex: { guid: guid(2), position: 'b' },
      size: { x: 100, y: 100 } },
    text,
    ...['PRETTY', 'AUTO'].map((wrap, i) => ({
      type: 'INSTANCE', name: wrap, guid: guid(6 + i), parentIndex: { guid: guid(2), position: '' + (i + 1) },
      size: { x: 100, y: 100 }, symbolData: { symbolID: guid(4),
        symbolOverrides: [{ guidPath: { guids: [guid(5)] }, textWrapStyle: wrap }],
      },
    })),
  ]
  const doc = importFig(encoded({ type: 'RECTANGLE' }, {}, [], inputs)).document
  const label = Object.values(doc.nodes).find(n => n.name === 'Label')!
  doc.designSystem ??= emptySystem()
  doc.designSystem.styles['pretty-style'] = { name: 'Body Pretty', kind: 'text', value: { ...label.textStyle!, wrapStyle: 'pretty' } }

  const exported = geometryKernel.export_fig_json(JSON.stringify(doc))
  const records = decodeFig(exported).data.nodeChanges
  expect(records.find((row: { name?: string }) => row.name === 'Body Pretty')).toMatchObject({ textWrapStyle: 'PRETTY' })
  for (const name of ['PRETTY', 'AUTO']) {
    const record = records.find((row: { name?: string }) => row.name === name)
    expect(record.symbolData.symbolOverrides).toMatchObject([{ textWrapStyle: name }])
  }
  const reopened = importFig(exported).document
  const styles = Object.values(reopened.designSystem!.styles)
  expect(styles.find(s => s.name === 'Body Pretty')?.value).toMatchObject({ wrapStyle: 'pretty' })
  for (const [name, wrap] of [['PRETTY', 'pretty'], ['AUTO', undefined]] as const) {
    const instance = Object.values(reopened.nodes).find(n => n.name === name)!
    const [override] = Object.values(instance.instance!.overrides)
    expect((override.textStyle as typeof label.textStyle)?.wrapStyle).toBe(wrap)
  }
})

test('FIG range axes round-trip in the native NodeChange dictionary without replacing inherited defaults', () => {
  const axis = (tag: string, value: number) => ({ axisTag: Buffer.from(tag).readUInt32BE(), axisName: tag, value })
  const axes = [axis('GRAD', .25), axis('slnt', Math.fround(-7.1))]
  const characters = 'A🙂e\u0301Z'
  const ids = [0, 1, 1, 2, 2, 3]
  const overrides = [
    { styleID: 1, fontVariations: axes },
    { styleID: 2, fontVariations: [] },
    { styleID: 3, fontSize: 20 },
  ]
  for (const base of [undefined, [axis('wdth', 97.25)]]) {
    const payload = { type: 'TEXT', fontSize: 16, fontVariations: base,
      textData: { characters, characterStyleIDs: ids, styleOverrideTable: overrides } }
    const doc = validateDocument(importFig(encoded(payload)).document)
    const layer = Object.values(doc.nodes).find(n => n.kind === 'text')!
    expect(doc.schemaVersion).toBe(38)
    expect(layer.textRuns?.map(r => [r.start, r.end, r.variations])).toEqual([
      [1, 3, axes.map(a => ({tag:a.axisName, value:a.value}))],
      [3, 5, []], [5, 6, undefined],
    ])
    const bytes = geometryKernel.export_fig_json(JSON.stringify(doc))
    const row = decodeFig(bytes).data.nodeChanges.find((n: {type:string}) => n.type==='TEXT')
    expect(row.fontVariations).toEqual(base)
    expect(row.textData.characterStyleIDs).toEqual([0,1,2,2,3])
    expect(row.textData.styleOverrideTable).toMatchObject(overrides)
    expect(row.textData.styleOverrideTable[2].fontVariations).toBeUndefined()
    // Independently encode the actual output with the original file's schema.
    const restored = importFig(encoded({ ...payload, textData:row.textData })).document
    expect(Object.values(restored.nodes).find(n=>n.kind==='text')?.textRuns).toEqual(layer.textRuns)
    // Arbitrary FD decimals remain exportable at the target Kiwi float precision.
    layer.textRuns![0].variations![0].value = .123456789
    const changed = importFig(geometryKernel.export_fig_json(JSON.stringify(doc))).document
    expect(Object.values(changed.nodes).find(n=>n.kind==='text')?.textRuns?.[0].variations?.[0].value)
      .toBe(Math.fround(.123456789))
  }
})

test('FIG separates an explicit numeric wght from named Bold and stores no duplicate editable axis', () => {
  const axis = (tag:string, value:number) => ({axisTag:Buffer.from(tag).readUInt32BE(),axisName:tag,value})
  const base = [axis('wght',510.25),axis('wdth',97.25)]
  const custom = [axis('GRAD',.25),axis('wght',675.5)]
  const explicit = [axis('wght',700)]
  const bold = {family:'Kefa III',style:'Bold',postscript:'KefaIII-Regular'}
  const ids = [0,1,1,2,2,3,4,5]
  const fig = encoded({type:'TEXT',fontSize:22,fontVariations:base,fontName:{...bold,style:'Regular'},
    textData:{characters:'A🙂e\u0301BCD',characterStyleIDs:ids,styleOverrideTable:[
      {styleID:1,fontName:bold,fontVariations:custom}, {styleID:2,fontVariations:[]},
      {styleID:3,fontSize:18}, {styleID:4,fontName:bold}, {styleID:5,fontVariations:explicit},
    ]},
  })
  const doc = validateDocument(importFig(fig).document)
  const n = Object.values(doc.nodes).find(n=>n.kind==='text')!
  expect(n.textStyle).toMatchObject({weight:510.25,variations:[{tag:'wdth',value:97.25}]})
  expect(n.textRuns?.map(r=>[r.weight,r.variations])).toEqual([
    [675.5,[{tag:'GRAD',value:.25}]],[400,[]],[undefined,undefined],[700,undefined],[700,[]],
  ])
  const exported = () => decodeFig(geometryKernel.export_fig_json(JSON.stringify(doc)))
    .data.nodeChanges.find((n:{type:string})=>n.type==='TEXT')
  const row = exported()
  expect(row.textData.characterStyleIDs).toEqual([0,1,2,2,3,4,5])
  expect(row.fontName).toEqual({...bold,style:'Regular'})
  expect(row.textData.styleOverrideTable.map((r:{fontName?:unknown}) => r.fontName))
    .toEqual([bold,undefined,undefined,bold,undefined])
  expect(row.fontVariations).toEqual(base)
  expect(row.textData.styleOverrideTable.map((r:{fontVariations?:unknown}) => r.fontVariations))
    .toEqual([custom,[],undefined,undefined,explicit])
  n.textRuns![0].weight = 521.25
  expect(exported().textData.styleOverrideTable[0].fontVariations[1]).toEqual(axis('wght',521.25))
  n.text = 'X🙂e\u0301BCD'
  expect(exported().textData.styleOverrideTable[4].fontVariations).toEqual([])
  expect(exported().textData.styleOverrideTable[0].fontName?.postscript).not.toBe(bold.postscript)
  doc.designSystem!.fontSources![n.id].resolved = [bold.postscript]
  expect(exported().fontName).not.toEqual({...bold,style:'Regular'})
})

test('FIG exports and reopens the authored Borders take space setting', () => {
  const doc = blank()
  doc.schemaVersion = 30
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Stack with borders'
  frame.layout = { ...defaultLayout(), mode: 'horizontal', bordersAffectLayout: true }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const bytes = geometryKernel.export_fig_json(JSON.stringify(doc))
  const entry = decodeFig(bytes).data.nodeChanges.find((item: { name?: string }) => item.name === frame.name)
  expect(entry).toMatchObject({ bordersTakeSpace: true })
  const reopened = importFig(bytes).document
  const imported = Object.values(reopened.nodes).find(item => item.name === frame.name)
  expect(imported?.layout?.bordersAffectLayout).toBe(true)
})

test('a hidden filled Sketch outline keeps its clip when exported as a native FIG outline', () => {
  const document = blank('Hidden outline')
  document.schemaVersion = 4
  const group = node('group', 0, 0, 24, 20)
  const mask = node('ellipse', 4, 4, 10, 10)
  mask.name = 'Sketch hidden outline'
  mask.visible = false
  mask.mask = true
  mask.maskType = 'shape'
  const content = node('rectangle', 0, 0, 24, 20)
  group.children = [mask.id, content.id]
  document.pages[0].children = [group.id]
  document.nodes = { [group.id]: group, [mask.id]: mask, [content.id]: content }
  const render = (doc: typeof document) => {
    const engine = new VectorEngine()
    try {
      engine.load_document(JSON.stringify(doc))
      return Buffer.from(engine.render_rgba(JSON.stringify({
        pageId: doc.pages[0].id, width: 24, height: 20,
        view: { x: 0, y: 0, zoom: 1 }, transparent: true, rasterProfile: 'analytic',
      })))
    } finally { engine.free() }
  }
  const source = JSON.stringify(document)
  const fig = geometryKernel.export_fig_json(source)
  const record = decodeFig(fig).data.nodeChanges.find((entry: { name?: string }) => entry.name === mask.name)
  expect(record).toMatchObject({ visible: true, mask: true, maskType: 'OUTLINE' })
  const pixels = render(document)
  expect(pixels[3]).toBe(0)
  expect(pixels[(9 * 24 + 9) * 4 + 3]).toBe(255)
  expect(render(importFig(fig).document)).toEqual(pixels)
  expect(JSON.stringify(document)).toBe(source)

  // A visible painted Sketch mask also draws its underpaint, which a FIG
  // outline alone cannot represent.
  mask.visible = true
  expect(() => geometryKernel.export_fig_json(JSON.stringify(document))).toThrow(/painted or hidden Sketch outline mask/)
})

test('117.sketch still exports its 106 editable strings despite native line boxes', () => {
  const original = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
  const document = parseDocumentJson(import_sketch_json(original)).document
  const source = (Object.values(document.nodes) as {kind: string; text: string}[])
    .filter(n => n.kind === 'text').map(n => n.text).sort()
  expect(source).toHaveLength(106)
  const bytes = geometryKernel.export_fig_json(JSON.stringify(document))
  // The native archive preserves six right-aligned layers, emits explicit
  // fixed line heights in PIXELS units (#5261), and writes the inverted FIG transform
  // for 117.sketch's radial gradient (#2645). Pin the full canvas as well as those fields.
  // The hidden Sketch mask becomes an active FIG outline; vector endpoint
  // arrowheads remain native FIG vertex strokeCap styles (#2865).
  //
  // #3598 re-pinned a schema-only move. The fingerprint moved again after
  // 94feab0af when #4366 made every layer with proportionsConstrained also
  // write targetAspectRatio (198 layers here, each equal to its layer size)
  // and later schema work (#4381, #4391, #4403, #4407, #4624) grew the
  // embedded schema from 5402 to 6201 deflated bytes; #5010/#5054 added
  // `inheritGridStyleID` (170) and `styleIdForGrid` (336) for executable
  // grid styles, growing only the embedded schema to 6214 deflated bytes
  // while keeping the message payload and all 575 blobs byte-identical.
  // #5261 preserves fixed Sketch advances and #5445 emits only changed override
  // fields. The subsequent native VariableMap and ComponentPropAssignment
  // varValue schema additions grow the embedded schema to 6252 bytes without
  // changing this document's message payload or image/vector blobs. Pin each
  // independently; also assert the new native field numbers.
  // #5906 aligns foreign Sketch solid border import opacity with native Sketch
  // 2026.4.2 (`color.alpha * contextSettings.opacity`), updating 57 borders on
  // 117.sketch while keeping the embedded 6252-byte schema identical.
  // Later native checked-line, scroll/video and prototype variable-target
  // additions grow the schema to 6304 bytes. The 117.sketch message and
  // all 575 blobs stay byte-identical; preserve their independent oracles.
  // 80ea2523a then removed non-native MediaAction.STOP and TriggerDevice.GAMEPAD
  // (native schema_ordinals asserts both exclusions). The compact schema is
  // now 6292 bytes. Only normalizedSize.y for 30 thin vectors changed
  // in the payload below. The independent schema and blob hashes still hold.
  // The variance-matched Sketch effects now include seven uniform backdrop
  // blurs and the knockout text shadow alongside the Gaussian image layer.
  // The embedded schema and every image/vector blob keep their own oracles.
  const canvas = figArchive(bytes)['canvas.fig']
  expect(createHash('sha256').update(canvas).digest('hex'))
    .toBe('339a9c79018b839237eb159d3fbb12c4aa6fad16ae42400d26687638a7119085')
  const schemaLength = new DataView(canvas.buffer, canvas.byteOffset, canvas.byteLength).getUint32(12, true)
  expect(schemaLength).toBe(6292)
  expect(createHash('sha256').update(canvas.slice(16, 16 + schemaLength)).digest('hex'))
    .toBe('043c64f9358f2c0970217c68eb69d198a8c625d021cf6923e42478a0dfcb0a52')
  expect(createHash('sha256').update(canvas.slice(16 + schemaLength)).digest('hex'))
    .toBe('7922365d91209a164a1cff31772d30658d10f6d7e53d0afae9e90eadf5131dd4')
  const nativeSchema = decodeBinarySchema(inflateSync(canvas.slice(16, 16 + schemaLength)))
  const nativeField = (type: string, name: string) => nativeSchema.definitions.find(d => d.name === type)?.fields.find(f => f.name === name)
  expect(nativeField('TriggerDevice', 'GAMEPAD')).toBeUndefined()
  expect(nativeField('MediaAction', 'STOP')).toBeUndefined()
  expect(nativeField('VariableDataType', 'MAP')?.value).toBe(6)
  expect(nativeField('VariableResolvedDataType', 'MAP')?.value).toBe(5)
  expect(nativeField('VariableAnyValue', 'mapValue')).toMatchObject({ value: 7, type: 'VariableMap' })
  expect(nativeField('ComponentPropAssignment', 'varValue')).toMatchObject({ value: 3, type: 'VariableData' })
  expect(nativeField('VariableMapValue', 'key')?.type).toBe('string')
  expect(nativeField('VariableMapValue', 'value')?.type).toBe('VariableData')
  expect(nativeField('VariableMap', 'values')).toMatchObject({ type: 'VariableMapValue', isArray: true })
  expect(nativeField('TextLineData', 'isLineChecked')).toMatchObject({ value: 5, type: 'bool' })
  expect(nativeField('PrototypeAction', 'extraScrollOffset')).toMatchObject({ value: 13, type: 'Vector' })
  expect(nativeField('PrototypeAction', 'transitionResetVideoPosition')).toMatchObject({ value: 17, type: 'bool' })
  expect(nativeField('PrototypeAction', 'targetVariable')).toMatchObject({ value: 19, type: 'PrototypeVariableTarget' })
  expect(nativeField('PrototypeVariableTarget', 'id')).toMatchObject({ value: 1, type: 'VariableID' })

  const message = decodeFig(bytes).data
  const thinVectors = message.nodeChanges.filter((n: { type: string; size?: { y: number } }) =>
    n.type === 'VECTOR' && n.size?.y === Math.fround(1e-6))
  expect(thinVectors).toHaveLength(30)
  for (const n of thinVectors) expect(n.vectorData.normalizedSize).toEqual(n.size)
  const constrained = message.nodeChanges.filter((n: { proportionsConstrained?: boolean }) =>
    n.proportionsConstrained === true)
  const targetAspects = message.nodeChanges.filter((n: { targetAspectRatio?: unknown }) =>
    n.targetAspectRatio !== undefined)
  expect(constrained).toHaveLength(198)
  expect(targetAspects).toEqual(constrained)
  for (const n of targetAspects as { targetAspectRatio: { value: unknown }; size: unknown }[]) {
    expect(n.targetAspectRatio).toEqual({ value: n.size })
  }
  const blobs = (message.blobs as { bytes?: Uint8Array }[]).map(b => Uint8Array.from(b.bytes ?? []))
  const blobHash = () => blobs.reduce((hash, b) => hash.update(b), createHash('sha256')).digest('hex')
  expect(blobHash()).toBe('8deaa67719aed742dec4f8eb8535843506e6112795dc8f0d170642b65d2cced6')
  // Keep the previous byte oracle. Only the new vertex style references
  // may differ. Leave coordinates, edges, regions and all other blobs intact.
  let mirrored = 0
  for (const { vectorData } of message.nodeChanges) {
    if (!vectorData?.styleOverrideTable) continue
    const network = new DataView(blobs[vectorData.vectorNetworkBlob].buffer)
    for (let i = 0; i < network.getUint32(0, true); i++) {
      const pos = 12 + i * 12
      const id = network.getUint32(pos, true)
      if (!id) continue
      expect(vectorData.styleOverrideTable[id - 1]).toEqual({styleID: id, handleMirroring: 'ANGLE_AND_LENGTH'})
      network.setUint32(pos, 0, true)
      mirrored++
    }
  }
  expect(mirrored).toBe(252)
  expect(blobHash()).toBe('79d32c4b2b1940a809237fd52ec8769292aa06c0768ba3bf82f5fce7edd69e09')
  const reopened = importFig(bytes).document
  expect(Object.values(reopened.nodes).filter(n => n.kind === 'vector' && n.height === Math.fround(1e-6))).toHaveLength(30)
  expect(Object.values(reopened.nodes).filter(n => n.kind === 'text').map(n => n.text).sort()).toEqual(source)
  expect(message.type).toBe('NODE_CHANGES')
  expect(message.nodeChanges).toHaveLength(754)
  expect(message.blobs).toHaveLength(575)
  expect(message.nodeChanges[0]).toMatchObject({ type: 'DOCUMENT', visible: true, opacity: 1 })
  expect(message.nodeChanges[1]).toMatchObject({ type: 'CANVAS', visible: true, opacity: 1, parentIndex: { position: '!' } })
  expect(message.nodeChanges.find((n: { name?: string; mask?: boolean }) => n.name === '椭圆 63' && n.mask))
    .toMatchObject({ maskType: 'OUTLINE', visible: true })
  const output = message.nodeChanges.filter((n: { type: string }) => n.type === 'TEXT')
  expect(output.map((n: { textData: { characters: string } }) => n.textData.characters).sort()).toEqual(source)
  expect(output.filter((n: { textAlignHorizontal: string }) => n.textAlignHorizontal === 'RIGHT')).toHaveLength(6)
  const nativePixelLines = (Object.values(document.nodes) as {
    kind: string; name: string; text: string; textStyle?: { lineHeightPixels?: number }
  }[]).filter(n => n.kind === 'text').map(n => {
    expect(Number.isFinite(n.textStyle?.lineHeightPixels)).toBe(true)
    return JSON.stringify([n.name, n.text, Math.fround(n.textStyle!.lineHeightPixels!)])
  }).sort()
  const figPixelLines = output.map((n: {
    name: string; textData: { characters: string }; lineHeight: { units: string; value: number }
  }) => {
    expect(n.lineHeight.units).toBe('PIXELS')
    return JSON.stringify([n.name, n.textData.characters, Math.fround(n.lineHeight.value)])
  }).sort()
  expect(figPixelLines).toEqual(nativePixelLines)
  expect(output.filter((n: { fontName?: { family?: string; style?: string; postscript?: string } }) =>
    n.fontName?.family === 'DINPro' && n.fontName?.style === 'Medium' && n.fontName?.postscript === 'DINPro-Medium')).toHaveLength(45)
}, 30000)

test('117 Sketch optics match FIG filter variance without changing the editable radii on reopen', () => {
  const raw = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
  const doc = parseDocumentJson(import_sketch_json(raw)).document as ReturnType<typeof blank>
  const bytes = geometryKernel.export_fig_json(JSON.stringify(doc))
  const records = decodeFig(bytes).data.nodeChanges.flatMap((n: { effects?: unknown[] }) => n.effects ?? [])
  const source = Object.values(doc.nodes).flatMap(n => n.effects)
  const restored = Object.values(importFig(bytes).document.nodes).flatMap(n => n.effects)
  const backdrops = source.filter(f => f.kind === 'background-blur' && f.sketchBackdrop)
  const title = source.find(f => f.kind === 'shadow' && f.shadowKnockout)!
  expect(backdrops).toHaveLength(7)
  const native = records.filter((e: { type: string }) => e.type === 'BACKGROUND_BLUR')
  expect(native).toHaveLength(7)
  for (const e of native) expect(e.radius).toBeCloseTo(backdrops[0].radius * Math.sqrt(6), 4)
  expect(title.radius).toBe(15)
  expect(records.find((e: { type: string }) => e.type === 'DROP_SHADOW').radius).toBeCloseTo(7.05 * Math.sqrt(6), 4)
  expect(restored.filter(f => f.kind === 'background-blur' && f.sketchBackdrop).map(f => f.radius))
    .toEqual(backdrops.map(f => f.radius))
  expect(restored.find(f => f.kind === 'shadow' && f.shadowKnockout)?.radius).toBe(title.radius)
}, 30000)

test('117.sketch isolated Image keeps the Gaussian blur and exact pixels on desktop FIG reopen (#3668)', () => {
  const raw = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
  const source = parseDocumentJson(import_sketch_json(raw)).document as ReturnType<typeof blank>
  const bundle = geometryKernel.export_fig_json(JSON.stringify(source))
  const imageEffect = decodeFig(bundle).data.nodeChanges.find((n: { name?: string }) => n.name === 'Image')?.effects[0]
  const sigma = Object.values(source.nodes).find(n => n.name === 'Image')?.effects[0].radius
  expect(imageEffect).toMatchObject({ type: 'FOREGROUND_BLUR', futureoxEffectKind: 'gaussian-blur-sigma:' + sigma })
  expect(imageEffect.radius).toBeCloseTo(Math.sqrt(6) * Number(sigma), 4)
  const reopened = importFig(bundle).document
  const renderImage = (d: typeof source) => {
    const board = d.pages[0].children.map(id => d.nodes[id]).find(n => n.name === '117')!
    const image = board.children.map(id => d.nodes[id]).find(n => n.name === 'Image')!
    expect(image.effects[0]).toMatchObject({ kind: 'gaussian-blur', radius: sigma })
    for (const id of board.children) d.nodes[id].visible = id === image.id
    const engine = new VectorEngine()
    try {
      engine.load_font(readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
      engine.load_document(JSON.stringify(d))
      const pixels = engine.render_rgba(JSON.stringify({
        pageId: d.pages[0].id, width: 256, height: 192, transparent: true, rasterProfile: 'analytic',
        view: { zoom: 0.09573361082206035, x: 75.25078043704474, y: 10.03121748178981 },
      }))
      expect(pixels.some((v, i) => i % 4 === 3 && v > 0)).toBe(true)
      return createHash('sha256').update(pixels).digest('hex')
    } finally {
      engine.free()
    }
  }
  expect(renderImage(reopened)).toBe(renderImage(source))
}, 30_000)

test('FIG thumbnail uses only the exported page and is optional for authoring data', () => {
  const rectangle = (id: string, color: string, width: number) => ({
    id, name: id, kind: 'rectangle', width, height: 24, fills: [{ kind: 'solid', color }],
  })
  const source = JSON.stringify({ id: 'test', name: 'Test', schemaVersion: 38, pages: [
    { id: 'a', name: 'First', children: ['red'], background: '#ffffff' },
    { id: 'b', name: 'Second', children: ['blue'], background: '#ffffff' },
  ], nodes: {red: rectangle('red','#ff0000',32), blue: rectangle('blue','#0000ff',80)} })
  const pack = (font: Uint8Array) => {
    const bytes = geometryKernel.export_fig_json(source, 'b', font)
    const archive = unzipSync(bytes, {filter(entry) {
      if (entry.name === 'canvas.fig' || entry.name === 'thumbnail.png') expect(entry.compression).toBe(0)
      return true
    }})
    const view = archive['thumbnail.png']
    const png = new DataView(view.buffer, view.byteOffset, view.byteLength)
    expect(png.getUint32(0)).toBe(0x89504e47)
    const meta = JSON.parse(strFromU8(archive['meta.json']))
    return {kind: meta.thumbnail_source, width: png.getUint32(16), canvas: figArchive(bytes)['canvas.fig']}
  }
  const preview = pack(new Uint8Array())
  expect(preview).toMatchObject({kind: 'first-page', width: 80})
  const failed = pack(new Uint8Array([42]))
  expect(failed).toMatchObject({kind: 'application-icon', width: 32})
  expect(preview.canvas).toEqual(failed.canvas)
})

test('FIG client importer round-trips progressive background blur, dynamic stroke, variable width profile, and component slots', () => {
  const doc = {
    schemaVersion: 38,
    rasterProfile: 'analytic',
    id: 'fig-2026-roundtrip',
    name: 'Figma 2026 Roundtrip',
    pages: [{ id: 'p1', name: 'Page 1', background: '#f5f5f7', children: ['comp1', 'card1'] }],
    nodes: {
      comp1: {
        id: 'comp1', name: 'SlotCard', kind: 'frame', transform: [1, 0, 0, 1, 40, 40], width: 240, height: 160,
        children: ['slot1'], visible: true, locked: false, opacity: 1, blend: 'normal',
        fills: [{ id: 'f1', kind: 'solid', color: '#f2f5fa', opacity: 1, visible: true, angle: 90, stops: [{ offset: 0, color: '#f2f5fa' }, { offset: 1, color: '#ffffff' }], fit: 'cover', blend: 'normal' }],
        strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: true, mask: false, points: 3, innerRadius: 0.45, text: '', fontSize: 16,
        component: { variants: {}, properties: {}, slots: { body: { name: 'Body', targetKey: 'slot1' } } },
      },
      slot1: {
        id: 'slot1', name: 'BodySlot', kind: 'frame', transform: [1, 0, 0, 1, 16, 16], width: 208, height: 128,
        children: [], visible: true, locked: false, opacity: 1, blend: 'normal',
        fills: [{ id: 'f2', kind: 'solid', color: '#ffffff', opacity: 1, visible: true, angle: 90, stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#ffffff' }], fit: 'cover', blend: 'normal' }],
        strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: true, mask: false, points: 3, innerRadius: 0.45, text: '', fontSize: 16,
      },
      card1: {
        id: 'card1', name: 'GlassAndDraw', kind: 'frame', transform: [1, 0, 0, 1, 320, 40], width: 260, height: 180,
        children: [], visible: true, locked: false, opacity: 1, blend: 'normal',
        fills: [{ id: 'f3', kind: 'solid', color: '#ffffff', opacity: 0.35, visible: true, angle: 90, stops: [{ offset: 0, color: '#ffffff' }, { offset: 1, color: '#ffffff' }], fit: 'cover', blend: 'normal' }],
        strokes: [{
          id: 's1',
          paint: { id: 'sp1', kind: 'solid', color: '#1a40e6', opacity: 1, visible: true, angle: 90, stops: [{ offset: 0, color: '#1a40e6' }, { offset: 1, color: '#1a40e6' }], fit: 'cover', blend: 'normal' },
          width: 8, align: 'center', cap: 'round', join: 'round', dash: '', visible: true,
          widthProfile: [
            { position: 0, left: 0.4, right: 0.4 },
            { position: 0.5, left: 1.8, right: 1.8 },
            { position: 1, left: 0.4, right: 0.4 },
          ],
        }],
        dynamicStroke: { frequency: 0.42, wiggle: 0.31, smoothen: 0.65, seed: 4242 },
        effects: [{
          id: 'e1', kind: 'background-blur', visible: true, radius: 24, x: 0, y: 0, spread: 0, color: '#172033', opacity: 1, amount: 0,
          gradientBlur: { start: [0.5, 0.1], end: [0.5, 0.9], startCount: 4 / 24, endCount: 1, smooth: false },
        }],
        radii: [0, 0, 0, 0], smoothing: 0, clip: true, mask: false, points: 3, innerRadius: 0.45, text: '', fontSize: 16,
      },
    },
  }
  const [exported, omitted] = geometryKernel.export_fig_report_json(JSON.stringify(doc), undefined, undefined)
  expect(omitted).toEqual([])
  const reopened = importFig(new Uint8Array(exported), 'fig-2026-roundtrip.fig')
  expect(reopened.document.schemaVersion).toBeGreaterThanOrEqual(15)
  expect(() => validateDocument(reopened.document)).not.toThrow()
  const nodes = Object.values(reopened.document.nodes)
  const card = nodes.find(n => n.name === 'GlassAndDraw')!
  const comp = nodes.find(n => n.name === 'SlotCard')!
  expect(card.dynamicStroke).toBeDefined()
  expect(card.dynamicStroke!.frequency).toBeCloseTo(0.42, 4)
  expect(card.dynamicStroke!.wiggle).toBeCloseTo(0.31, 4)
  expect(card.dynamicStroke!.smoothen).toBeCloseTo(0.65, 4)
  expect(card.dynamicStroke!.seed).toBe(4242)
  expect(card.strokes[0].widthProfile).toHaveLength(3)
  expect(card.strokes[0].widthProfile![1].left).toBeCloseTo(1.8, 4)
  expect(card.effects[0].gradientBlur).toBeDefined()
  expect(card.effects[0].gradientBlur!.startCount).toBeCloseTo(4, 3)
  expect(card.effects[0].gradientBlur!.endCount).toBeCloseTo(24, 3)
  expect(Object.values(comp.component?.slots ?? {})).toHaveLength(1)
  expect(Object.values(comp.component?.slots ?? {})[0].name).toBe('Body')
})

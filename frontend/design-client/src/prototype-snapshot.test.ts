import { expect, test } from 'vitest'
import { createClip } from './animation'
import { componentFixture } from './component-fixtures'
import { emptySystem } from './design-system'
import { prepareDocumentJsonForEditing } from './kernel/picking'
import { blank, node, paint, stroke, validateDocument } from './model'
import { fitsPreviewWindow, sketchPreviewSnapshot } from './prototype-snapshot'

test('the preview transport checks UTF-8 byte limits including boundary and surrogate pairs',()=>{
  for (const text of ['abcd','画板','Café','𝄞😀',JSON.stringify('\ud800')]) {
    const length=new TextEncoder().encode(text).length
    expect(fitsPreviewWindow(text,length)).toBe(true)
    expect(fitsPreviewWindow(text,length-1)).toBe(false)
  }
})

test('the native window admits the component closure and excludes unrelated resources on internal pages', () => {
  const { doc, ids } = componentFixture(), page = doc.pages[0], main = doc.nodes[ids.a]
  const other = { ...page, id: crypto.randomUUID(), children: page.children.filter(id => id !== main.id) }
  doc.pages.push(other)
  page.children = [main.id]
  main.instance!.propertyValues[ids.icon] = ids.iconB
  doc.schemaVersion = 38
  doc.designSystem = { ...emptySystem(), sketchContainers: { figDocument: { source: 'figma', internalPages: [other.id] } } }
  const preview = sketchPreviewSnapshot(doc, main.id)
  expect(preview.pages[1].children).toEqual([ids.iconA, ids.iconB, ids.button])
  const prepared = prepareDocumentJsonForEditing(JSON.stringify(preview))
  expect(prepared.nodes[ids.a].children.length).toBeGreaterThan(0)
  expect(prepared.nodes[ids.b]).toBeUndefined()
  expect(doc.nodes[ids.b]).toBeDefined()
})

test('retains hidden branch targets, alias modes and used fonts inside a section', () => {
  const doc = blank(), section = node('section', 0, 0, 500, 300)
  const home = node('frame', 0, 0, 320, 240), external = node('frame', 600, 0, 80, 40)
  const loose = node('rectangle', 400, 0, 40, 30)
  doc.pages[0].children = [section.id, external.id]
  section.children = [home.id, loose.id]
  for (const n of [section, home, loose, external]) doc.nodes[n.id] = n
  external.visible = false
  doc.schemaVersion = 38
  doc.prototype = { interactions: {
    [home.id]: [{ trigger: 'click', condition: { variable: 'on', equals: true }, actions: [
      { kind: 'if', expression: { kind: 'variable', id: 'on' }, thenActions: [{ kind: 'navigate', target: external.id }], elseActions: [] },
    ] }],
  } }
  const system = doc.designSystem = emptySystem()
  const base = { name: 'Visible', kind: 'boolean', collection: 'v', values: { day: false, night: true } } as const
  system.variables = { on: { ...base, values: { day: true, night: { alias: 'fallback' } } }, fallback: base, orphan: base }
  external.styleRefs = { text: 'caption' }
  system.styles.caption = { name: 'Caption', kind: 'text', value: { fontId: 'used' } }
  doc.fonts = { used: { family: 'A', data: 'bytes' }, unused: { family: 'B', data: 'bytes' } }
  const preview = sketchPreviewSnapshot(doc, home.id)
  expect(preview.nodes[section.id].children).toEqual([home.id])
  expect(preview.nodes[external.id]).toBeDefined()
  expect(Object.keys(preview.designSystem!.variables)).toEqual(['on', 'fallback'])
  expect(Object.keys(preview.fonts!)).toEqual(['used'])
})

test('preview snapshot retains referenced rasters, component-set swaps, style and override variable closure, and filters animations without mutating the source', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const keyNode = 'fd-raster:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const keyStroke = 'fd-raster:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
  const keyOverride = 'fd-raster:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
  const keyStyle = 'fd-raster:dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const keyUnused = 'fd-raster:eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  const doc = blank('Preview closure')
  doc.schemaVersion = 40
  const page = doc.pages[0]
  const system = doc.designSystem = {
    ...emptySystem(),
    rasterAssets: { [keyNode]: png, [keyStroke]: png, [keyOverride]: png, [keyStyle]: png, [keyUnused]: png },
  }
  system.collections = {
    base: { name: 'Base', modes: ['Light', 'Dark'], defaultMode: 'Light' },
    child: {
      name: 'Child', modes: ['Light', 'Dark'], defaultMode: 'Light', extendsCollectionId: 'base',
      overrides: { overrideVar: { Light: { alias: 'tailVar' }, Dark: { alias: 'tailVar' } } },
    },
    tokens: { name: 'Tokens', modes: ['Light', 'Dark'], defaultMode: 'Light' },
    other: { name: 'Other', modes: ['Light', 'Dark'], defaultMode: 'Light' },
  }
  system.activeModes = { base: 'Light', child: 'Light', tokens: 'Light', other: 'Light' }
  system.variables = {
    nodeVar: { name: 'Node', kind: 'color', collection: 'base', values: { Light: { alias: 'styleVar' }, Dark: { alias: 'styleVar' } } },
    overrideVar: { name: 'Override', kind: 'color', collection: 'base', values: { Light: '#111111', Dark: '#222222' } },
    styleVar: { name: 'Style', kind: 'color', collection: 'tokens', values: { Light: '#ff0000', Dark: '#00ff00' } },
    tailVar: { name: 'Tail', kind: 'color', collection: 'other', values: { Light: '#abcdef', Dark: '#123456' } },
  }
  system.styles.paintStyle = {
    name: 'Surface', kind: 'paint',
    value: [paint('#ffffff'), { ...paint('#ffffff', 'image'), image: keyStyle }],
    strokes: [],
    bindings: { 'fills.0.color': 'styleVar' },
  }
  const home = node('frame', 0, 0, 320, 240)
  home.name = 'Home'
  home.fills = [paint('#ffffff'), { ...paint('#ffffff', 'image'), image: keyNode }]
  home.strokes = [{ ...stroke('#000000', 1), paint: { ...paint('#ffffff', 'image'), image: keyStroke } }]
  home.bindings = { 'fills.0.color': 'nodeVar' }
  home.styleRefs = { fills: 'paintStyle' }
  const master = node('frame', 0, 0, 80, 60)
  master.name = 'Master'; master.component = { variants: {}, properties: {} }; master.componentKey = '$root'; master.visible = false
  const slot = node('rectangle', 0, 0, 20, 20)
  slot.name = 'Slot'; slot.componentKey = 'slot'
  master.children = [slot.id]
  const inst = node('frame', 20, 20, 80, 60)
  inst.name = 'Instance'; inst.componentKey = 'inst'
  inst.fills = []
  inst.instance = {
    componentId: master.id,
    overrides: { slot: { fills: [{ ...paint('#ffffff', 'image'), image: keyOverride }] } },
    propertyValues: {},
  }
  const line = node('line', 10, 150, 100, 1)
  line.name = 'Line'
  const text = node('text', 10, 170, 120, 30)
  text.name = 'Text'; text.text = 'Hi'
  home.children = [inst.id, line.id, text.id]
  const set = node('section', 0, 0, 400, 300)
  set.name = 'Vendor Set'; set.componentSet = true
  const variantA = node('frame', 0, 0, 200, 200)
  variantA.name = 'State=A'; variantA.component = { variants: { State: 'A' }, properties: {} }; variantA.componentKey = '$root'
  const variantB = node('frame', 220, 0, 200, 200)
  variantB.name = 'State=B'; variantB.component = { variants: { State: 'B' }, properties: {} }; variantB.componentKey = '$root'
  variantA.children = [home.id]
  set.children = [variantA.id, variantB.id]
  const targetDefault = node('frame', 0, 0, 40, 40)
  targetDefault.name = 'Target Default'; targetDefault.component = { variants: {}, properties: {} }; targetDefault.componentKey = '$root'; targetDefault.visible = false
  const targetVariant = node('frame', 50, 0, 40, 40)
  targetVariant.name = 'Target Variant'; targetVariant.component = { variants: {}, properties: {} }; targetVariant.componentKey = '$root'; targetVariant.visible = false
  set.componentSetProperties = {
    swap: {
      name: 'Icon', kind: 'instance-swap', targetKey: '', defaultValue: targetDefault.id,
      variantValues: { [variantA.id]: targetVariant.id, [variantB.id]: targetDefault.id },
    },
  }
  const outside = node('rectangle', 500, 300, 80, 60)
  outside.name = 'Outside'
  const outsideLine = node('line', 500, 0, 100, 1)
  outsideLine.name = 'OutsideLine'
  const outsideText = node('text', 500, 50, 120, 30)
  outsideText.name = 'OutsideText'; outsideText.text = 'No'
  doc.nodes = {}
  for (const n of [home, master, slot, inst, line, text, set, variantA, variantB, targetDefault, targetVariant, outside, outsideLine, outsideText]) doc.nodes[n.id] = n
  page.children = [set.id, master.id, targetDefault.id, targetVariant.id, outside.id, outsideLine.id, outsideText.id]
  const linear = { kind: 'linear' as const }
  const audioData = 'UklGRgAAAABXQVZFZm10IBAAAAABAAEAgD4AAAB9AAACABAAZGF0YQAAAAA='
  const asset = { format: 'wav' as const, data: audioData, durationMs: 1000 }
  const clip = createClip(doc, page.id, [line.id, text.id, outsideLine.id, outsideText.id])
  clip.durationMs = 1000
  clip.motion = {
    pathTrims: [
      { nodeId: line.id, start: [{ timeMs: 0, value: 0, easing: linear }], end: [{ timeMs: 1000, value: 1, easing: linear }] },
      { nodeId: outsideLine.id, start: [{ timeMs: 0, value: 0, easing: linear }], end: [{ timeMs: 1000, value: 1, easing: linear }] },
    ],
    textAnimations: [
      { nodeId: text.id, effects: [{ property: 'opacity', unit: 'character', amount: 1, durationMs: 500, staggerMs: 0, reverse: false, exit: false, easing: linear }] },
      { nodeId: outsideText.id, effects: [{ property: 'opacity', unit: 'character', amount: 1, durationMs: 500, staggerMs: 0, reverse: false, exit: false, easing: linear }] },
    ],
    audioAssets: { asset1: asset },
    audio: [{ id: 'audio1', assetId: 'asset1', name: 'Tone', startMs: 0, offsetMs: 0, durationMs: 500, volume: 0.5, muted: false }],
  }
  const unrelatedClip = createClip(doc, page.id, [outside.id])
  unrelatedClip.motion = {
    audioAssets: { asset2: { ...asset } },
    audio: [{ id: 'audio2', assetId: 'asset2', name: 'Other', startMs: 0, offsetMs: 0, durationMs: 500, volume: 0.4, muted: false }],
  }
  doc.animations = [clip, unrelatedClip]
  validateDocument(doc)
  const before = structuredClone(doc)
  const preview = sketchPreviewSnapshot(doc, home.id)
  validateDocument(preview)
  expect(() => prepareDocumentJsonForEditing(JSON.stringify(preview))).not.toThrow()
  expect(doc).toEqual(before)
  expect(preview.nodes[targetDefault.id]).toBeDefined()
  expect(preview.nodes[targetVariant.id]).toBeDefined()
  expect(preview.nodes[master.id]).toBeDefined()
  expect(preview.nodes[outside.id]).toBeUndefined()
  expect(Object.keys(preview.designSystem!.rasterAssets!).sort()).toEqual([keyNode, keyOverride, keyStyle, keyStroke].sort())
  expect(Object.keys(preview.designSystem!.variables).sort()).toEqual(['nodeVar', 'overrideVar', 'styleVar', 'tailVar'].sort())
  expect(preview.animations).toHaveLength(1)
  expect(preview.animations![0].tracks.map(track => track.nodeId).sort()).toEqual([line.id, text.id].sort())
  expect(preview.animations![0].motion!.pathTrims!.map(track => track.nodeId)).toEqual([line.id])
  expect(preview.animations![0].motion!.textAnimations!.map(track => track.nodeId)).toEqual([text.id])
  expect(Object.keys(preview.animations![0].motion!.audioAssets!)).toEqual(['asset1'])
  expect(JSON.stringify(preview)).not.toContain('asset2')
})

import { serializeLayoutDocument } from '../../design-desktop/src/document-compact-json.mjs'
import { expect, test } from 'vitest'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { hydrateDocumentValue, hydrateNodePatches, parseDocumentJson, serializeDocumentJson } from './document-compact-json'
import { assertDocumentBytes, capacityFromMemory, utf8Bytes } from './document-capacity'

function richDocument(count = 0): DesignDocument {
  const doc = blank('Compact document')
  const frame = node('frame', 10, 20, 200, 120)
  frame.opacity = 0.5
  frame.clip = true
  const solid = node('rectangle', 4, 6, 24, 16)
  solid.fills = [paint('#112233')]
  solid.strokes = [stroke('#445566', 2)]
  solid.sizing = { width: 'fixed', height: 'fixed', minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7, absolute: false, alignSelf: null, columnSpan: 1, rowSpan: 1 }
  const gradient = node('rectangle', 40, 6, 24, 16)
  gradient.fills = [paint('#ffffff', 'linear')]
  gradient.fills[0].stops = [{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }]
  const text = node('text', 8, 40, 100, 24)
  text.text = 'Hello'
  text.textStyle = { fontId: 'default', fallbacks: [], weight: 700, lineHeight: 1.35, letterSpacing: 0, wrap: true, align: 'start', direction: 'auto', paragraphSpacing: 0, paragraphIndent: 0 }
  text.sizing = { width: 'hug', height: 'hug', minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7, absolute: false, alignSelf: null, columnSpan: 1, rowSpan: 1 }
  const master = node('frame', 0, 0, 30, 20)
  master.component = { variants: {}, properties: {} }
  const instance = node('frame', 80, 0, 30, 20)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  frame.children = [solid.id, gradient.id, text.id]
  doc.nodes = { [frame.id]: frame, [solid.id]: solid, [gradient.id]: gradient, [text.id]: text, [master.id]: master, [instance.id]: instance }
  doc.pages[0].children = [frame.id, master.id, instance.id]
  for (let i = 0; i < count; i++) {
    const leaf = node('rectangle', i, 0, 10, 10)
    leaf.fills = [paint('#010203')]
    doc.nodes[leaf.id] = leaf
    doc.pages[0].children.push(leaf.id)
  }
  return doc
}

test('compact authored JSON omits only canonical defaults and hydrates exact editable values', () => {
  const doc = validateDocument(richDocument())
  const full = JSON.stringify(doc)
  const compact = serializeDocumentJson(doc)
  expect(compact.length).toBeLessThan(full.length)
  expect(compact).not.toContain('"stops":[]')
  expect(compact).not.toContain('"visible":true')
  expect(compact).not.toContain('"overrides":{}')
  const parsed = validateDocument(parseDocumentJson(compact)) as DesignDocument
  expect(serializeDocumentJson(parsed)).toBe(compact)
  const solid = Object.values(parsed.nodes).find(node => node.kind === 'rectangle' && node.width === 24 && node.fills[0].color === '#112233')!
  expect(solid.fills[0]).toMatchObject({ kind: 'solid', opacity: 1, visible: true, fit: 'cover', blend: 'normal' })
  expect(solid.fills[0].stops).toEqual([{ offset: 0, color: '#112233' }, { offset: 1, color: '#f5b8dc' }])
  expect(solid.strokes[0]).toMatchObject({ align: 'center', cap: 'round', join: 'round', dash: '', visible: true })
  expect(solid.sizing).toEqual({ width: 'fixed', height: 'fixed', minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7, absolute: false, alignSelf: null, justifySelf: null, columnSpan: 1, rowSpan: 1 })
  const gradient = Object.values(parsed.nodes).find(node => node.kind === 'rectangle' && node.width === 24 && node.fills[0].kind === 'linear')!
  expect(gradient.fills[0].stops).toEqual([{ offset: 0, color: '#ff0000' }, { offset: 1, color: '#0000ff' }])
  const text = Object.values(parsed.nodes).find(node => node.kind === 'text')!
  expect(text.textStyle).toMatchObject({ fontId: 'default', weight: 700, wrap: true, align: 'start', direction: 'auto' })
  expect(text.sizing).toMatchObject({ width: 'hug', height: 'hug', minWidth: 0.01, maxWidth: 1e7 })
  const instance = Object.values(parsed.nodes).find(node => node.instance)!
  expect(instance.instance).toEqual({ componentId: instance.instance!.componentId, overrides: {}, propertyValues: {} })
  const master = Object.values(parsed.nodes).find(node => node.component)!
  expect(master.component).toEqual({ variants: {}, properties: {} })
})

test('compact representation admits documents rejected in full form at the same trusted byte allowance', () => {
  const doc = validateDocument(richDocument(2000))
  const fullBytes = utf8Bytes(JSON.stringify(doc))
  const compactBytes = utf8Bytes(serializeDocumentJson(doc))
  expect(compactBytes).toBeLessThan(fullBytes)
  const allowance = compactBytes + Math.floor((fullBytes - compactBytes) / 2)
  const policy = capacityFromMemory(allowance * 8, 'synthetic-trusted-host')
  expect(() => assertDocumentBytes(compactBytes, policy)).not.toThrow()
  expect(() => assertDocumentBytes(fullBytes, policy)).toThrow(/DOCUMENT_RESOURCE_LIMIT/)
  const parsed = validateDocument(parseDocumentJson(serializeDocumentJson(doc))) as DesignDocument
  expect(Object.keys(parsed.nodes)).toHaveLength(6 + 2000)
  expect(serializeDocumentJson(parsed)).toBe(serializeDocumentJson(doc))
  expect(parseDocumentJson(serializeDocumentJson(parsed))).toEqual(parsed)
})

test('hydrateDocumentValue restores defaults on kernel node maps and patches without touching unknowns', () => {
  const compact = {
    nodes: {
      a: { id: 'a', kind: 'frame', width: 10, height: 10, points: 3 },
      b: { id: 'b', kind: 'rectangle', width: 2, height: 2, fills: [{ id: 'p', kind: 'solid', color: '#fff', angle: 90 }] },
    },
    removed: [],
    receipt: 1,
    extra: { keep: true },
  }
  const hydrated = hydrateDocumentValue(compact) as any
  expect(hydrated.nodes.a).toMatchObject({ visible: true, locked: false, opacity: 1, blend: 'normal', fills: [], strokes: [], effects: [], radii: [0, 0, 0, 0], smoothing: 0, clip: false, mask: false, innerRadius: 0.45, text: '', fontSize: 28, children: [], transform: [1, 0, 0, 1, 0, 0] })
  expect(hydrated.nodes.b.fills[0]).toMatchObject({ opacity: 1, visible: true, fit: 'cover', blend: 'normal' })
  expect(hydrated.nodes.b.fills[0].stops).toEqual([{ offset: 0, color: '#fff' }, { offset: 1, color: '#f5b8dc' }])
  expect(hydrated.extra).toEqual({ keep: true })
  const patches: Record<string, unknown> = { p: { sizing: { width: 'hug', height: 'hug' }, constraints: {}, strokes: [{ width: 2, paint: { kind: 'solid', color: '#112233' } }] } }
  hydrateNodePatches(patches)
  expect((patches.p as any).sizing).toMatchObject({ minWidth: 0.01, maxWidth: 1e7, columnSpan: 1, rowSpan: 1 })
  expect((patches.p as any).constraints).toEqual({ horizontal: 'start', vertical: 'start' })
  expect((patches.p as any).strokes[0]).toMatchObject({ align: 'center', cap: 'round', join: 'round', dash: '', visible: true, paint: { opacity: 1, visible: true, fit: 'cover', blend: 'normal' } })
})

test('override sizing stays exact and partial while safe override facets hydrate defaults', () => {
  const doc = richDocument()
  const instance = Object.values(doc.nodes).find(node => node.instance)!
  instance.instance!.overrides = {
    $root: {
      sizing: { width: 'fill', height: 'hug' },
      layout: { mode: 'horizontal', gap: 12, lineGap: 12, padding: [16, 16, 16, 16], wrap: false, justify: 'start', align: 'start', columns: 3, fillRows: false },
      textStyle: { fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35, letterSpacing: 0, wrap: false, align: 'start', direction: 'auto', paragraphSpacing: 0, paragraphIndent: 0 },
      fills: [paint('#010203')],
    },
  }
  const compact = serializeDocumentJson(validateDocument(doc))
  expect(compact).toContain('"sizing":{"width":"fill","height":"hug"}')
  expect(compact).not.toContain('"minWidth":0.01')
  const parsed = validateDocument(parseDocumentJson(compact)) as DesignDocument
  const parsedInstance = Object.values(parsed.nodes).find(node => node.instance)!
  const fields = parsedInstance.instance!.overrides.$root as Record<string, any>
  expect(fields.sizing).toEqual({ width: 'fill', height: 'hug' })
  expect(fields.layout).toEqual({ mode: 'horizontal', gap: 12, lineGap: 12, padding: [16, 16, 16, 16], wrap: false, justify: 'start', align: 'start', columns: 3, fillRows: false })
  expect(fields.textStyle).toMatchObject({ fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35, wrap: false })
  expect(fields.fills[0]).toMatchObject({ opacity: 1, visible: true, fit: 'cover', blend: 'normal' })
  expect(fields.fills[0].stops).toEqual([{ offset: 0, color: '#010203' }, { offset: 1, color: '#f5b8dc' }])
  expect(serializeDocumentJson(parsed)).toBe(compact)
})

test('raw sketch containers stay untouched while measured text signatures and fig metadata compact safely', () => {
  const doc = richDocument()
  const rawMetadata = { format: 'fig', bindings: { sourceWeightAxes: '{"raw":true}', custom: '{"opacity":1}' } }
  ;(doc as any).designSystem = {
    sketchContainers: {
      figDocument: { source: 'figma' },
      customRaw: { kind: 'solid', color: '#fff', opacity: 1, visible: true, stops: [], nested: { id: 'n', kind: 'rectangle', width: 1, height: 1, opacity: 1 } },
      nodeMetadata: { [instanceOf(doc)]: rawMetadata },
      textSourceLayouts: {
        [instanceOf(doc)]: {
          format: 'fig', width: 100, height: 20, transform: [1, 0, 0, 1, 0, 0],
          signature: {
            text: 'Hi', fontSize: 20, textRuns: [],
            textStyle: { fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35, letterSpacing: 0, wrap: false, align: 'start', direction: 'auto', paragraphSpacing: 0, paragraphIndent: 0 },
            sizing: { width: 'fixed', height: 'fixed', minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7, absolute: false, alignSelf: null, columnSpan: 1, rowSpan: 1 },
          },
        },
      },
    },
  }
  const compact = serializeDocumentJson(doc)
  expect(compact).toContain('"customRaw":{"kind":"solid","color":"#fff","opacity":1,"visible":true,"stops":[],"nested":{"id":"n","kind":"rectangle","width":1,"height":1,"opacity":1}}')
  expect(compact).toContain('"format":"fig","width":100')
  expect(compact).not.toContain('"weight":400')
  expect(compact).not.toContain('"minWidth":0.01')
  expect(compact).not.toContain('"textRuns":[]')
  const parsed = parseDocumentJson(compact) as any
  expect(parsed.designSystem.sketchContainers.customRaw).toEqual(doc.designSystem!.sketchContainers!.customRaw)
  expect(parsed.designSystem.sketchContainers.nodeMetadata[instanceOf(doc)]).toMatchObject({ format: 'fig', bindings: rawMetadata.bindings })
  expect(parsed.designSystem.sketchContainers.textSourceLayouts[instanceOf(doc)].format).toBe('fig')
  expect(parsed.designSystem.sketchContainers.textSourceLayouts[instanceOf(doc)].signature.textRuns).toEqual([])
  expect(serializeDocumentJson(parsed).length).toBe(compact.length)
})

test('kernel animation poses and property channels hydrate compact paint defaults', () => {
  const compact = JSON.stringify({
    schemaVersion: 42, id: 'anim', name: 'Anim', pages: [{ id: 'p', name: 'Page', children: [], background: '#ffffff' }],
    nodes: {},
    animations: [{
      id: 'c', name: 'Clip', pageId: 'p', durationMs: 100, delayMs: 0, repeat: 'once',
      tracks: [{
        nodeId: 'n', rotationTurns: 0,
        keyframes: [{ timeMs: 0, easing: { kind: 'linear' }, value: { kind: 'rectangle', transform: [1, 0, 0, 1, 0, 0], width: 10, height: 10, opacity: 1, radii: [0, 0, 0, 0], smoothing: 0, fills: [{ kind: 'solid', color: '#123456' }], strokes: [{ paint: { kind: 'solid', color: '#654321' }, width: 2 }], effects: [] } }],
        properties: {
          fills: [{ timeMs: 0, easing: { kind: 'linear' }, value: [{ kind: 'solid', color: '#abcdef' }] }],
          strokes: [{ timeMs: 0, easing: { kind: 'linear' }, value: [{ paint: { kind: 'solid', color: '#fedcba' }, width: 1 }] }],
        },
      }],
    }],
  })
  const parsed = parseDocumentJson<any>(compact)
  const pose = parsed.animations[0].tracks[0].keyframes[0].value
  expect(pose.fills[0]).toMatchObject({ opacity: 1, visible: true, fit: 'cover', blend: 'normal' })
  expect(pose.fills[0].stops).toEqual([{ offset: 0, color: '#123456' }, { offset: 1, color: '#f5b8dc' }])
  expect(pose.strokes[0]).toMatchObject({ align: 'center', cap: 'round', join: 'round', dash: '', visible: true })
  expect(parsed.animations[0].tracks[0].properties.fills[0].value[0]).toMatchObject({ opacity: 1, visible: true })
  expect(parsed.animations[0].tracks[0].properties.fills[0].value[0].stops).toEqual([{ offset: 0, color: '#abcdef' }, { offset: 1, color: '#f5b8dc' }])
  expect(parsed.animations[0].tracks[0].properties.strokes[0].value[0]).toMatchObject({ align: 'center', cap: 'round', visible: true })
})

test('shared-style values stay opaque authored JSON while typed strokes hydrate', () => {
  const doc = richDocument()
  const textValue = {
    fontId: 'default', fallbacks: [], weight: 400, lineHeight: 1.35,
    letterSpacing: 0, wrap: false, align: 'start', direction: 'auto',
  }
  const paintValue = [paint('#123456')]
  ;(doc as any).designSystem = {
    styles: {
      text: { name: 'Body', kind: 'text', value: textValue },
      paint: { name: 'Accent', kind: 'paint', value: paintValue, strokes: [stroke('#654321', 3)] },
    },
  }
  const compact = serializeDocumentJson(doc)
  expect(compact).toContain('"value":{"align":"start","direction":"auto"}')
  expect(compact).not.toContain('"weight":400')
  expect(compact).not.toContain('"stops":[{"offset":0,"color":"#123456"}')
  const parsed = parseDocumentJson<any>(compact)
  expect(parsed.designSystem.styles.text.value).toEqual(textValue)
  expect(parsed.designSystem.styles.text.value).toMatchObject({ align: 'start', direction: 'auto' })
  expect(parsed.designSystem.styles.paint.value).toEqual(paintValue)
  const partial = parseDocumentJson<any>(JSON.stringify({
    schemaVersion: 42, id: 'partial', name: 'Partial', pages: [], nodes: {},
    designSystem: { styles: { text: { name: 'Sketch partial', kind: 'text', value: { weight: 700, wrap: false } } } },
  }))
  expect(partial.designSystem.styles.text.value).not.toHaveProperty('align')
  expect(partial.designSystem.styles.text.value).not.toHaveProperty('direction')
  expect(partial.designSystem.styles.text.value).toMatchObject({ weight: 700, wrap: false, fontId: 'default' })

  const kernel = {
    schemaVersion: 42, id: 'shared', name: 'Shared', pages: [], nodes: {},
    designSystem: {
      styles: {
        paint: {
          name: 'Accent', kind: 'paint', value: [],
          strokes: [{ id: 's', paint: { id: 'p', kind: 'solid', color: '#abcdef' }, width: 2 }],
        },
      },
    },
  }
  const kernelCompact = JSON.stringify(kernel)
  const hydrated = parseDocumentJson<any>(kernelCompact)
  const styleStroke = hydrated.designSystem.styles.paint.strokes[0]
  expect(styleStroke).toMatchObject({ align: 'center', cap: 'round', join: 'round', dash: '', visible: true })
  expect(styleStroke.paint).toMatchObject({ opacity: 1, visible: true, fit: 'cover', blend: 'normal' })
  expect(styleStroke.paint.stops).toEqual([{ offset: 0, color: '#abcdef' }, { offset: 1, color: '#f5b8dc' }])
  expect(serializeDocumentJson(hydrated)).toBe(kernelCompact)

  const sketchLayout = {
    schemaVersion: 42, id: 'sketch', name: 'Sketch', pages: [], nodes: {},
    designSystem: {
      sketchContainers: {
        textSourceLayouts: {
          node: { frame: { width: 10 }, signature: { text: 'Hi', fontSize: 12, textRuns: [], sizing: { width: 'fixed', height: 'fixed', minWidth: 0.01, minHeight: 0.01, maxWidth: 1e7, maxHeight: 1e7, absolute: false, alignSelf: null, columnSpan: 1, rowSpan: 1 } } },
        },
      },
    },
  }
  const hydratedSketch = parseDocumentJson<any>(JSON.stringify(sketchLayout))
  expect(hydratedSketch.designSystem.sketchContainers.textSourceLayouts.node).not.toHaveProperty('format')
})

function instanceOf(doc: DesignDocument): string {
  return Object.values(doc.nodes).find(node => node.instance)!.id
}

test('opaque metadata keeps empty keys and node properties retain their JSON descriptors', () => {
  const doc = richDocument()
  const leaf = Object.values(doc.nodes)[0]
  const raw = { '': { kind: 'frame', id: 'opaque', width: 2, height: 4, visible: true, opacity: 1 } }
  Object.assign(leaf, { customRaw: raw })
  Object.defineProperty(leaf, '__proto__', { value: { custom: 'data' }, enumerable: true })
  const restored = parseDocumentJson(serializeDocumentJson(doc)).nodes[leaf.id]
  expect(restored.customRaw).toEqual(raw)
  expect(Object.getPrototypeOf(restored)).toBe(Object.prototype)
  expect(Object.hasOwn(restored, '__proto__')).toBe(true)
  expect(restored.__proto__).toEqual({ custom: 'data' })
})

test('full and incremental layouts preserve authored solid stops without repairing unrelated paints', () => {
  const shape = node('rectangle')
  shape.strokes = [stroke('#123456', 3)]
  const read = () => {
    const nodes = { [shape.id]: shape }
    const doc = blank('Paint layout')
    doc.nodes = nodes
    doc.pages[0].children = [shape.id]
    for (const input of [doc, { nodes }]) {
      const row = JSON.parse(serializeLayoutDocument(input)).nodes[shape.id]
      expect(row.fills[0].stops).toEqual(shape.fills[0].stops)
      expect(row.strokes[0].paint.stops).toEqual(shape.strokes[0].paint.stops)
    }
  }
  read()
  shape.fills[0].stops = []
  shape.strokes[0].paint.color = '#000000'
  read()
  shape.fills = [paint('#123456', 'linear')]
  read()
})

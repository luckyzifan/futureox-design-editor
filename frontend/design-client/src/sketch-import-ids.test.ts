import { expect, test } from 'vitest'
import { emptySystem } from './design-system'
import { blank, isDocumentUuid, node, validateDocument } from './model'
import { prepareSketchLayers } from './sketch-import-ids'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

test('only the fresh Sketch graph gets local layer IDs, without rewriting symbol keys or text', () => {
  const doc = blank()
  const master = node('frame'), label = node('text'), instance = node('group')
  master.id = 'short-master'
  master.component = { variants: {}, properties: {} }
  master.componentKey = master.id
  label.id = 'label'
  label.componentKey = label.id
  label.text = 'short-master'
  master.children.push(label.id)
  instance.instance = { componentId: master.id, propertyValues: {}, overrides: { label: { text: 'label' } } }
  const fixed = instance.id
  doc.nodes = Object.fromEntries([master, label, instance].map(n => [n.id, n]))
  doc.pages[0].children = [master.id, fixed]
  expect(() => validateDocument(doc)).toThrow()
  prepareSketchLayers(doc)
  expect(doc.pages[0].children).toEqual([master.id, fixed])
  expect(isDocumentUuid(master.id)).toBe(true)
  expect(isDocumentUuid(label.id)).toBe(true)
  expect(master.children).toEqual([label.id])
  expect(doc.nodes[fixed].instance?.componentId).toBe(master.id)
  expect(doc.nodes[fixed].instance?.overrides).toEqual({ label: { text: 'label' } })
  expect(doc.nodes[label.id].text).toBe('short-master')
  expect(master.componentKey).toBe('short-master')
  expect(label.componentKey).toBe('label')
  const roundTrip = validateDocument(decodeDocumentBinary(encodeDocumentBinary(validateDocument(doc))))
  expect(roundTrip.nodes[fixed].instance?.componentId).toBe(master.id)
  expect(roundTrip.nodes[master.id].children).toEqual([label.id])
})

test('preserves valid IDs and refuses inconsistent source identities', () => {
  const doc = blank(), child = node('rectangle')
  const id = child.id
  doc.nodes[id] = child
  prepareSketchLayers(doc)
  expect(doc.nodes[id].id).toBe(id)
  doc.nodes.alias = child
  expect(() => prepareSketchLayers(doc)).toThrow(/标识/)
})

test('#7766 normalizes 5-char legacy and 21-char non-UUID Sketch page IDs consistently across containers and reviews', () => {
  for (const rawPageId of ['ab12c', 'page_1234567890123456']) {
    const doc = blank()
    doc.schemaVersion = 10
    const layer = node('frame')
    doc.nodes[layer.id] = layer
    doc.pages[0].id = rawPageId
    doc.pages[0].children = [layer.id]
    doc.designSystem = {
      ...emptySystem(),
      sketchContainers: {
        sketchCurrentPageId: rawPageId,
        sketchPageMetadata: { [rawPageId]: { canvasColor: { enabled: true, color: '#ffffff' } } },
        sketchAuxiliaryPages: { [rawPageId]: 'Aux' },
        rulerData: { [rawPageId]: { horizontalRulerData: { base: 0, guides: [12] } } },
        sketchCanvasGrids: { [rawPageId]: { square: { blockSize: 8, thickEvery: 4 } } },
        sketchUser: { document: { pageListHeight: 120 }, [rawPageId]: { scrollOrigin: '{0, 0}', zoomValue: 1 } },
      },
    }
    doc.reviews = [{
      id: 'rev-1',
      pageId: rawPageId,
      nodeId: layer.id,
      position: { x: 10, y: 10 },
      kind: 'comment',
      resolved: false,
      messages: [{ id: 'm1', author: 'A', text: 'Note', createdAt: 1 }],
    }]

    // Before normalization, validateDocument rejects the non-UUID page ID.
    expect(() => validateDocument(doc)).toThrow(/页面数据无效/)

    prepareSketchLayers(doc)
    const normalizedPageId = doc.pages[0].id
    expect(isDocumentUuid(normalizedPageId)).toBe(true)
    expect(normalizedPageId).not.toBe(rawPageId)
    expect(doc.pages[0].children).toEqual([layer.id])

    const containers = doc.designSystem?.sketchContainers
    expect(containers).toBeDefined()
    expect(containers?.sketchCurrentPageId).toBe(normalizedPageId)
    expect((containers?.sketchPageMetadata as Record<string, unknown>)[normalizedPageId]).toEqual({ canvasColor: { enabled: true, color: '#ffffff' } })
    expect((containers?.sketchPageMetadata as Record<string, unknown>)[rawPageId]).toBeUndefined()
    expect((containers?.sketchAuxiliaryPages as Record<string, unknown>)[normalizedPageId]).toBe('Aux')
    expect((containers?.rulerData as Record<string, unknown>)[normalizedPageId]).toEqual({ horizontalRulerData: { base: 0, guides: [12] } })
    expect((containers?.sketchCanvasGrids as Record<string, unknown>)[normalizedPageId]).toEqual({ square: { blockSize: 8, thickEvery: 4 } })
    expect((containers?.sketchUser as Record<string, unknown>)[normalizedPageId.toUpperCase()]).toEqual({ scrollOrigin: '{0, 0}', zoomValue: 1 })
    expect((containers?.sketchUser as Record<string, unknown>).document).toEqual({ pageListHeight: 120 })
    expect(doc.reviews[0].pageId).toBe(normalizedPageId)

    // Admitted document passes validateDocument and FD binary round-trip cleanly.
    const roundTrip = validateDocument(decodeDocumentBinary(encodeDocumentBinary(validateDocument(doc))))
    expect(roundTrip.pages[0].id).toBe(normalizedPageId)
    expect(roundTrip.pages[0].children).toEqual([layer.id])
  }
})

test('#7766 rejects duplicate, empty, control-char, or prototype-key Sketch page IDs fail-closed', () => {
  for (const badId of ['', 'ab\u0000c', '__proto__', 'constructor']) {
    const doc = blank()
    doc.pages[0].id = badId
    expect(() => prepareSketchLayers(doc)).toThrow(/页面数据无效/)
  }
  const dup = blank()
  dup.pages = [
    { ...dup.pages[0], id: 'ab12c', children: [] },
    { ...dup.pages[0], id: 'ab12c', name: 'Page 2', children: [] },
  ]
  expect(() => prepareSketchLayers(dup)).toThrow(/页面数据无效/)
})

test('#7671 prepareSketchLayers remaps figDocument.internalPages when non-UUID page IDs are normalized', () => {
  const doc = blank('FIG Internal Page Sketch Roundtrip')
  doc.schemaVersion = 4
  const visiblePageId = 'fig-0-1'
  const internalPageId = 'fig-0-2'
  doc.pages = [
    { ...doc.pages[0], id: visiblePageId, name: 'Main Page', children: [] },
    { ...doc.pages[0], id: internalPageId, name: 'Internal Only Canvas', children: [] },
  ]
  doc.designSystem = {
    collections: {},
    variables: {},
    activeModes: {},
    styles: {},
    libraries: {},
    sketchContainers: {
      figDocument: {
        source: 'figma',
        internalPages: [internalPageId],
      },
    },
  }

  prepareSketchLayers(doc)
  expect(isDocumentUuid(doc.pages[0].id)).toBe(true)
  expect(isDocumentUuid(doc.pages[1].id)).toBe(true)
  const figDoc = doc.designSystem.sketchContainers?.figDocument as { source?: string; internalPages?: string[] }
  expect(figDoc.source).toBe('figma')
  expect(figDoc.internalPages).toEqual([doc.pages[1].id])
  expect(figDoc.internalPages).not.toContain(internalPageId)
  validateDocument(doc)
})

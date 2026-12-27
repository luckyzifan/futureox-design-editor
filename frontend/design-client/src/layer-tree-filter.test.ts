import { expect, test, vi } from 'vitest'
import { blank, defaultLayout, node, type DesignDocument, type DesignNode } from './model'
import { documentPatch, produceNodeTransformsDraft } from './document-patch'
import { freezeOwnedDocument, projectionShape } from './immutable-document'
import { Editor } from './engine'
import { dormantVariantSet } from './sketch-variants'
import { isSketchHotspot } from './sketch-hotspot'
import { sketchOverlay } from './sketch-overlay'
import { normalizedOverrideInteractions } from './prototype'
import { layerFlowOrder } from './layer-order'
import {
  LayerRowsCache,
  loweredLayerName,
  matchesSketchLayerFilter,
  type SketchLayerFilter,
} from './layer-tree'

type Filter = SketchLayerFilter
type Row = { id: string; depth: number; context: boolean }

const ALL_FILTERS: readonly Filter[] = ['frame', 'text', 'shape', 'image', 'group', 'symbol', 'prototyping', 'exportable', 'slice', 'section']
const filterSet = (...filters: Filter[]) => new Set<Filter>(filters)

/** Differential reference oracle for layer filter classification. */
function oldMatchesSketchLayerFilter(doc: DesignDocument, node: DesignNode, filter: Filter): boolean {
  const image = (n: DesignNode) => n.fills.some(fill => fill.visible !== false && fill.kind === 'image')
  switch (filter) {
    case 'frame':
      return (node.kind === 'frame' || node.kind === 'section') && !node.component && !node.instance && !node.componentSet
    case 'text':
      return node.kind === 'text'
    case 'image':
      return image(node)
    case 'shape':
      return (['rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector'].includes(node.kind) || !!node.booleanOperation) &&
        !image(node) && !node.component && !node.instance && !node.componentSet
    case 'group':
      return node.kind === 'group' && !node.booleanOperation && !node.component && !node.instance && !node.componentSet
    case 'symbol':
      return !!node.component || !!node.instance || !!node.componentSet || dormantVariantSet(doc, node)
    case 'prototyping':
      return !!doc.prototype?.interactions?.[node.id]?.length ||
        doc.prototype?.startNode === node.id ||
        !!doc.prototype?.flows?.some(flow => flow.startNode === node.id) ||
        isSketchHotspot(doc, node) ||
        !!sketchOverlay(doc, node) ||
        !!node.fixedToViewport ||
        !!node.stickyScroll ||
        (!!node.prototypeOverflow && node.prototypeOverflow !== 'none') ||
        Object.values(node.instance?.overrides ?? {}).some(fields => !!normalizedOverrideInteractions(fields)?.length)
    case 'exportable':
      return node.kind === 'slice' || (node.exportSettings?.length ?? 0) > 0
    case 'slice':
      return node.kind === 'slice'
    case 'section':
      return node.kind === 'section'
    case 'graphic':
      return !!node.graphic
    case 'instance':
      return !!node.instance
    case 'hotspot':
      return isSketchHotspot(doc, node)
  }
}

function oldFilteredRows(
  doc: DesignDocument,
  pageId: string,
  filters: ReadonlySet<Filter>,
  search: string,
  figmaFlow: boolean,
): Row[] {
  const needle = search.trim().toLocaleLowerCase()
  const roots = doc.pages.find(page => page.id === pageId)?.children || []
  const filtersArray = [...filters]
  const matched: Row[] = []
  const seen = new Set<string>()
  const visit = (id: string) => {
    if (seen.has(id)) return
    seen.add(id)
    const n = doc.nodes[id]
    if (!n) return
    const matchesType = filtersArray.some(filter => oldMatchesSketchLayerFilter(doc, n, filter))
    const matchesText = !needle || loweredLayerName(n).includes(needle)
    if (matchesType && matchesText) matched.push({ id, depth: 0, context: false })
    const children = n.children
    if (layerFlowOrder(n, figmaFlow)) {
      for (let i = 0; i < children.length; i++) visit(children[i])
    } else {
      for (let i = children.length - 1; i >= 0; i--) visit(children[i])
    }
  }
  for (let i = roots.length - 1; i >= 0; i--) visit(roots[i])
  return matched
}

const imageFill = () => ({
  id: 'image-fill', kind: 'image' as const, color: '#000000', opacity: 1, visible: true, angle: 0,
  stops: [], image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover' as const, blend: 'normal' as const,
})
const hiddenImageFill = () => ({ ...imageFill(), id: 'hidden-image-fill', visible: false })
const exportSetting = () => ({ id: 'export-1', format: 'png' as const, scale: 1, suffix: '' })

function richDocument() {
  const doc = blank('Layer filters')
  const layout = (patch: Partial<ReturnType<typeof defaultLayout>>) => ({ ...defaultLayout(), ...patch })
  const add = (id: string, kind: DesignNode['kind'], patch: Partial<DesignNode> = {}) => {
    const n = node(kind, 0, 0, 10, 10)
    n.id = id
    n.name = id
    Object.assign(n, patch)
    doc.nodes[id] = n
    return n
  }
  const root = add('frame-root', 'frame', { name: 'Root Frame', layout: layout({ mode: 'vertical' }) })
  add('text-alpha', 'text', { name: 'Alpha Card', text: 'Alpha' })
  add('rect-beta', 'rectangle', { name: 'Beta Shape' })
  add('img-rect', 'rectangle', { name: 'Photo Layer', fills: [imageFill()] })
  add('img-hidden', 'rectangle', { name: 'Hidden Photo', fills: [hiddenImageFill()] })
  add('ellipse', 'ellipse', { name: 'Ellipse' })
  add('polygon', 'polygon', { name: 'Polygon' })
  add('star', 'star', { name: 'Star' })
  add('line', 'line', { name: 'Line' })
  add('vector', 'vector', { name: 'Vector' })
  add('bool-rect', 'rectangle', { name: 'Bool Rect', booleanOperation: 'union' })
  const boolGroup = add('bool-group', 'group', { name: 'Bool Group', booleanOperation: 'union' })
  add('nested-text', 'text', { name: 'Nested Card', text: 'Nested' })
  add('nested-rect', 'rectangle', { name: 'Nested Shape' })
  add('bool-nested-text', 'text', { name: 'Boolean Nested Card', text: 'Boolean' })
  add('bool-nested-rect', 'rectangle', { name: 'Boolean Nested Shape' })
  const group = add('group-root', 'group', { name: 'Group Root' })
  add('component', 'frame', { name: 'Component', component: { variants: {}, properties: {} } })
  add('instance', 'frame', {
    name: 'Instance',
    instance: { componentId: 'component', overrides: {}, propertyValues: {} },
  })
  add('component-set', 'frame', { name: 'Component Set', componentSet: true })
  add('variant-set', 'section', {
    name: 'Variant Set',
    bindings: { sketchInactiveVariantSpecs: '[]' },
  })
  add('nested-section', 'section', { name: 'Nested Section' })
  add('hotspot', 'rectangle', {
    name: 'Hotspot',
    kind: 'rectangle',
    bindings: { sketchSourceHotspot: 'true' },
  })
  add('prototype-node', 'text', { name: 'Prototype Node', text: 'Open' })
  add('fixed-node', 'rectangle', { name: 'Fixed Node', fixedToViewport: true })
  add('export-slice', 'slice', { name: 'Export Slice' })
  add('page-slice', 'slice', { name: 'Page Slice' })
  add('export-rect', 'rectangle', { name: 'Export Rect', exportSettings: [exportSetting()] })
  add('auto-layout', 'frame', {
    name: 'Auto Layout',
    layout: layout({ mode: 'horizontal', stackingOrder: 'first-on-top' }),
  })
  add('grid-layout', 'frame', { name: 'Grid Layout', layout: layout({ mode: 'grid' }) })
  add('first-top', 'rectangle', { name: 'First Top' })
  add('last-top', 'rectangle', { name: 'Last Top' })
  add('flow-child', 'text', { name: 'Flow Child', text: 'Flow' })
  add('grid-child', 'text', { name: 'Grid Child', text: 'Grid' })
  add('grid-rect', 'rectangle', { name: 'Grid Rect' })
  add('graphic-layer', 'frame', { name: 'Graphic Layer', graphic: true })
  root.children = [
    'text-alpha', 'rect-beta', 'img-rect', 'img-hidden', 'ellipse', 'polygon', 'star', 'line', 'vector',
    'bool-rect', 'bool-group', 'group-root', 'component', 'instance', 'component-set', 'graphic-layer', 'hotspot',
    'prototype-node', 'fixed-node', 'export-slice', 'export-rect', 'auto-layout', 'grid-layout', 'missing-child',
  ]
  boolGroup.children = ['bool-nested-text', 'bool-nested-rect', 'missing-child']
  group.children = ['nested-text', 'nested-rect', 'missing-grandchild']
  doc.nodes['auto-layout'].children = ['first-top', 'last-top', 'flow-child']
  doc.nodes['grid-layout'].children = ['grid-child', 'grid-rect']
  doc.prototype = { interactions: { 'prototype-node': [{ trigger: 'click', actions: [] }] } }
  doc.pages[0].children = ['frame-root', 'variant-set', 'nested-section', 'page-slice', 'missing-root']
  return doc
}

test('all filter combinations, queries, case and flow modes match the old traversal', () => {
  const doc = richDocument(), page = doc.pages[0].id, cache = new LayerRowsCache()
  for (const figmaFlow of [false, true]) {
    for (let mask = 0; mask < 1 << ALL_FILTERS.length; mask++) {
      const filters = new Set<Filter>()
      for (let bit = 0; bit < ALL_FILTERS.length; bit++) if (mask & (1 << bit)) filters.add(ALL_FILTERS[bit])
      for (const search of ['', '  ', 'ALPHA', ' alpha ', 'card', 'shape', 'photo', 'missing', 'ROOT', 'flow']) {
        const expected = oldFilteredRows(doc, page, filters, search, figmaFlow)
        const actual = cache.readFiltered(doc, page, filters, search, figmaFlow)
        expect(actual).toEqual(expected)
      }
    }
  }
})

test('moved predicate agrees with the old predicate for every filter and node', () => {
  const doc = richDocument()
  for (const filter of [...ALL_FILTERS, 'graphic', 'instance', 'hotspot'] as const)
    for (const node of Object.values(doc.nodes))
      expect(matchesSketchLayerFilter(doc, node, filter)).toBe(oldMatchesSketchLayerFilter(doc, node, filter))
})

test('filtered rows ignore expansion and accept cached page/filter switches', () => {
  const doc = richDocument(), page = doc.pages[0].id, cache = new LayerRowsCache()
  const text = filterSet('text'), shapes = filterSet('shape')
  const rows = cache.readFiltered(doc, page, text, '', false)
  expect(cache.readFiltered(doc, page, text, '', false)).toBe(rows)
  const shapeRows = cache.readFiltered(doc, page, shapes, '', false)
  expect(shapeRows).toEqual(oldFilteredRows(doc, page, shapes, '', false))
  expect(cache.readFiltered(doc, page, text, '', false)).toBe(rows)
  expect(cache.readFiltered(doc, page, text, 'nested', true)).toEqual(oldFilteredRows(doc, page, text, 'nested', true))
  expect(cache.readFiltered(doc, page, filterSet(), '', false)).toEqual([])
})

test('certified edits reuse safe rows, rebuild membership changes, and undo restores rows', () => {
  const doc = blank('Filtered edits')
  const frame = node('frame', 0, 0, 300, 200); frame.name = 'Frame'
  const alpha = node('text', 0, 0, 80, 20); alpha.name = 'Alpha Card'; alpha.text = 'Alpha'
  const rect = node('rectangle', 0, 30, 80, 20); rect.name = 'Beta Shape'
  const group = node('group', 0, 60, 100, 40); group.name = 'Group'
  frame.children = [alpha.id, rect.id, group.id]
  doc.nodes = { [frame.id]: frame, [alpha.id]: alpha, [rect.id]: rect, [group.id]: group }
  doc.pages[0].children = [frame.id]
  const editor = new Editor(doc), cache = new LayerRowsCache()
  const read = (filters: Set<Filter>, search: string) =>
    cache.readFiltered(editor.state.doc, editor.state.page, filters, search, false)
  const oracle = (filters: Set<Filter>, search: string) =>
    oldFilteredRows(editor.state.doc, editor.state.page, filters, search, false)
  try {
    const textFilter = filterSet('text')
    const first = read(textFilter, 'alpha')
    expect(first.map(row => row.id)).toEqual([alpha.id])
    expect(first).toEqual(oracle(textFilter, 'alpha'))
    editor.change('Opacity', draft => { draft.nodes[alpha.id].opacity = 0.5 })
    expect(editor.state.doc.nodes[alpha.id].opacity).toBe(0.5)
    expect(read(textFilter, 'alpha')).toBe(first)
    expect(cache.stats.certificateHits).toBeGreaterThan(0)

    editor.change('Rename', draft => { draft.nodes[alpha.id].name = 'Gamma Card' })
    expect(read(textFilter, 'alpha')).toEqual(oracle(textFilter, 'alpha'))
    expect(read(textFilter, 'alpha')).toEqual([])
    expect(read(textFilter, ' gamma ')).toEqual(oracle(textFilter, ' gamma '))
    expect(read(textFilter, ' gamma ').map(row => row.id)).toEqual([alpha.id])

    const shapeFilter = filterSet('shape')
    expect(read(shapeFilter, '')).toEqual(oracle(shapeFilter, ''))
    expect(read(shapeFilter, '')).toEqual([{ id: rect.id, depth: 0, context: false }])
    editor.change('Image', draft => { draft.nodes[rect.id].fills = [imageFill()] })
    expect(read(shapeFilter, '')).toEqual(oracle(shapeFilter, ''))
    expect(read(shapeFilter, '')).toEqual([])
    expect(read(filterSet('image'), '')).toEqual(oracle(filterSet('image'), ''))

    editor.undo()
    expect(read(shapeFilter, '').map(row => row.id)).toEqual([rect.id])
    expect(read(shapeFilter, '')).toEqual(oracle(shapeFilter, ''))
    editor.redo()
    expect(read(shapeFilter, '')).toEqual([])
    expect(read(shapeFilter, '')).toEqual(oracle(shapeFilter, ''))
  } finally { editor.dispose() }
})

test('plain document patches reuse safe filtered rows and rebuild changed masks', () => {
  const doc = richDocument(), page = doc.pages[0].id, cache = new LayerRowsCache()
  const textFilter = filterSet('text')
  const rows = cache.readFiltered(doc, page, textFilter, '', false)
  const edit = (next: DesignDocument, id: string, patch: object) => {
    const changed = { ...next, nodes: { ...next.nodes, [id]: { ...next.nodes[id], ...patch } } }
    documentPatch(next, changed)
    return changed
  }
  const safe = edit(doc, 'rect-beta', { opacity: 0.25 })
  expect(cache.readFiltered(safe, page, textFilter, '', false)).toBe(rows)
  expect(cache.readFiltered(safe, page, textFilter, '', false)).toEqual(oldFilteredRows(safe, page, textFilter, '', false))
  expect(cache.stats.certificateHits).toBeGreaterThan(0)
  const changedMask = edit(safe, 'text-alpha', { kind: 'rectangle' })
  expect(cache.readFiltered(changedMask, page, textFilter, '', false)).toEqual(oldFilteredRows(changedMask, page, textFilter, '', false))
  expect(cache.readFiltered(changedMask, page, textFilter, '', false).some(row => row.id === 'text-alpha')).toBe(false)
})

test('paged filtered traversal and repair avoid materializing the node table', () => {
  const base = blank('Paged filters')
  const page = base.pages[0].id
  const root = node('frame', 0, 0, 500, 500); root.id = 'frame-root'
  base.nodes[root.id] = root
  for (let i = 0; i < 600; i++) {
    const kind = i % 5 === 0 ? 'text' : 'rectangle'
    const n = node(kind, 0, 0, 10, 10)
    n.id = `row-${i}`
    n.name = `Row ${i}`
    if (kind === 'rectangle' && i % 13 === 0) n.fills = [imageFill()]
    root.children.push(n.id)
    base.nodes[n.id] = n
  }
  base.pages[0].children = [root.id]
  expect(freezeOwnedDocument(base)).toBe(true)
  const doc = produceNodeTransformsDraft(base, { 'row-5': [1, 0, 0, 1, 7, 3] })
  if (!doc) throw Error('Expected paged document')
  expect(projectionShape(doc, base)).toEqual({ copiedPages: 1, materialized: false })
  const cache = new LayerRowsCache(), textFilter = filterSet('text'), imageFilter = filterSet('image')
  for (const [filters, search] of [
    [textFilter, ''],
    [textFilter, 'ROW 1'],
    [imageFilter, ''],
    [filterSet('shape', 'text'), ' 2 '],
  ] as const) {
    const actual = cache.readFiltered(doc, page, filters, search, false)
    expect(actual).toEqual(oldFilteredRows(base, page, filters, search, false))
    expect(projectionShape(doc, base)).toEqual({ copiedPages: 1, materialized: false })
  }
})

test('prewarmed index tracks the current document identity', () => {
  const doc = blank('Prewarm'), page = doc.pages[0].id
  const frame = node('frame', 0, 0, 10, 10); frame.id = 'frame'
  doc.nodes = { frame }; doc.pages[0].children = ['frame']
  for (let i = 0; i < 200; i++) {
    const n = node('text', 0, 0, 10, 10); n.id = `n${i}`; n.name = `Layer ${i}`
    doc.nodes[n.id] = n; frame.children.push(n.id)
  }
  const cache = new LayerRowsCache()
  cache.read(doc, page, new Set<string>(), '')
  const next: DesignDocument = {
    ...doc,
    nodes: { ...doc.nodes, n0: { ...doc.nodes.n0, name: 'Renamed Layer' } },
  }
  cache.read(next, page, new Set<string>(['frame']), '')

  const original = String.prototype.toLocaleLowerCase
  let lowered = 0
  const spy = vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (this: string) {
    lowered++
    return original.call(this)
  })
  try {
    const rows = cache.readFiltered(next, page, filterSet('text'), 'Renamed', false)
    expect(rows.map(row => row.id)).toEqual(['n0'])
    expect(lowered).toBeLessThanOrEqual(2)
  } finally { spy.mockRestore() }
})

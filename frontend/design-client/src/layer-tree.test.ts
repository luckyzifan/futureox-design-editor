import { expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { blank, defaultLayout, node, type DesignDocument } from './model'
import { documentPatch } from './document-patch'
import { allParents } from './geometry'
import { LayerRowsCache, layerTreeRows, relatedLayerRows } from './layer-tree'
import { layerSelection } from './layer-selection'
import { Editor } from './engine'
function fixture(count = 20) {
  const doc = blank(), frame = node('frame', 0, 0, 10, 10)
  frame.id = 'frame'; doc.nodes = { frame }; doc.pages[0].children = ['frame']
  for (let i = 0; i < count; i++) {
    const n = node('text', 0, 0, 10, 10); n.id = `n${i}`; n.name = `Layer ${i}`
    doc.nodes[n.id] = n; frame.children.push(n.id)
  }
  return doc
}
const edit = (doc: DesignDocument, id: string, patch: object) => ({ ...doc, nodes: { ...doc.nodes, [id]: { ...doc.nodes[id], ...patch } } })
test('certified paint/text/visibility/lock edits reuse ordering', () => {
  let doc = fixture(10000)
  const cache = new LayerRowsCache(), collapsed = new Set<string>(), page = doc.pages[0].id
  const rows = cache.read(doc, page, collapsed, '')
  for (const patch of [{ text: 'new content' }, { visible: false }, { locked: true }, { opacity: .5 }, { name: 'Renamed' }]) {
    const next = edit(doc, 'n0', patch); documentPatch(doc, next); doc = next
    expect(cache.read(doc, page, collapsed, '')).toBe(rows)
    expect(rows).toEqual(layerTreeRows(doc, page, collapsed, ''))
  }
  expect(doc.nodes.n0.name).toBe('Renamed')
  expect(cache.stats).toEqual({ builds: 1, certificateHits: 5, nodeChecks: 0, rowAllocations: 10001 })
})
test('oracle for reorder, collapse, search, rename, removal, reparent, undo, pages and purge', () => {
  let doc = fixture(), collapsed = new Set<string>(), search = ''
  const cache = new LayerRowsCache(); let page = doc.pages[0].id
  const check = () => {
    const actual = cache.read(doc, page, collapsed, search), expected = layerTreeRows(doc, page, collapsed, search)
    expect(actual).toEqual(expected)
    expect(layerSelection(actual.map(r => r.id), [], 'n0', 'n10', { range: true }))
      .toEqual(layerSelection(expected.map(r => r.id), [], 'n0', 'n10', { range: true }))
  }
  const update = (next: DesignDocument) => { documentPatch(doc, next); doc = next; check() }
  check(); const initial = doc
  update(edit(doc, 'frame', { children: [...doc.nodes.frame.children].reverse() }))
  collapsed = new Set(['frame']); check(); search = 'Layer 1'; check()
  update(edit(doc, 'n0', { name: 'Layer 100' })); update(edit(doc, 'n1', { name: 'Gone' }))
  const absent = { ...doc, nodes: { ...doc.nodes } }; delete absent.nodes.n2; update(absent)
  search = ''; collapsed = new Set(); check()
  update({ ...doc, nodes: { ...doc.nodes, frame: { ...doc.nodes.frame, children: doc.nodes.frame.children.filter(id => id !== 'n0') } }, pages: [{ ...doc.pages[0], children: ['n0', 'frame'] }] })
  update(initial)
  doc = { ...doc, pages: [...doc.pages, { ...doc.pages[0], id: 'page2', children: ['n0'] }] }; page = 'page2'; check()
  page = 'missing'; check(); cache.clear(); check()
})
test('uncertified and skipped transitions fall back safely, including instance descendants', () => {
  const cache = new LayerRowsCache(), collapsed = new Set<string>(); let doc = fixture(), page = doc.pages[0].id
  const rows = cache.read(doc, page, collapsed, 'layer')
  let next = edit(doc, 'n0', { text: 'preview' })
  expect(cache.read(next, page, collapsed, 'layer')).toBe(rows); doc = next
  const skipped = edit(doc, 'n0', { name: 'does not match' }); documentPatch(doc, skipped)
  next = edit(skipped, 'frame', { instance: { componentId: 'component' }, children: ['n1'] }); documentPatch(skipped, next)
  expect(cache.read(next, page, collapsed, 'layer')).toEqual(layerTreeRows(next, page, collapsed, 'layer'))
  expect(cache.stats.nodeChecks).toBeGreaterThan(0)
})
test('deterministic mixed-edit differential sequence', () => {
  let doc = fixture(60), seed = 7; const cache = new LayerRowsCache(), page = doc.pages[0].id
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0)
  for (let i = 0; i < 400; i++) {
    const id = `n${random() % 60}`, old = doc
    if (i % 7 === 0) doc = edit(doc, 'frame', { children: [...doc.nodes.frame.children.slice(1), doc.nodes.frame.children[0]] })
    else doc = edit(doc, id, i % 3 ? { text: String(i), locked: !!(i % 2) } : { name: `Layer ${random() % 20}` })
    if (i % 4) documentPatch(old, doc)
    const collapsed = new Set(i % 11 ? [] : ['frame']), search = i % 5 ? '' : 'Layer 1'
    expect(cache.read(doc, page, collapsed, search)).toEqual(layerTreeRows(doc, page, collapsed, search))
  }
})

test('operation-count benchmark: wide, balanced and deep trees match the full traversal oracle', () => {
  const results: object[] = []
  for (const shape of ['wide', 'balanced', 'deep'] as const) {
    let doc = fixture(shape === 'deep' ? 400 : 10000)
    if (shape !== 'wide') {
      doc.nodes.frame.children = ['n0']
      const count = Object.keys(doc.nodes).length - 1
      for (let i = 1; i < count; i++) {
        const parent = shape === 'deep' ? i - 1 : Math.floor((i - 1) / 4)
        doc.nodes[`n${parent}`].children.push(`n${i}`)
      }
    }
    const cache = new LayerRowsCache(), page = doc.pages[0].id, collapsed = new Set<string>()
    const first = cache.read(doc, page, collapsed, ''), baselineRows = first.length * 21
    for (let i = 0; i < 20; i++) {
      const next = edit(doc, 'n20', { text: `Edit ${i}`, opacity: i / 20 }); documentPatch(doc, next); doc = next
      const rows = cache.read(doc, page, collapsed, '')
      expect(rows).toBe(first); expect(rows).toEqual(layerTreeRows(doc, page, collapsed, ''))
    }
    expect(cache.stats.builds).toBe(1); expect(cache.stats.nodeChecks).toBe(0)
    results.push({ shape, rows: first.length, updates: 20, baselineRowsAllocated: baselineRows, cachedRowsAllocated: cache.stats.rowAllocations, certifiedHits: cache.stats.certificateHits, fallbackNodeChecks: cache.stats.nodeChecks })
  }
  console.log('LAYER_ROW_OPERATION_BENCHMARK', JSON.stringify(results))
})


test('unfiltered render warms the lowercase index so the first search does not re-lower node names', () => {
  const doc = fixture(200), page = doc.pages[0].id, cache = new LayerRowsCache(), collapsed = new Set<string>()
  cache.read(doc, page, collapsed, '')
  const original = String.prototype.toLocaleLowerCase
  let lowered = 0
  const spy = vi.spyOn(String.prototype, 'toLocaleLowerCase').mockImplementation(function (this: string) {
    lowered++
    return original.call(this)
  })
  try {
    const rows = cache.read(doc, page, collapsed, 'Layer 19')
    expect(rows.length).toBeGreaterThan(0)
    // Only the search query itself may be lowered; node names come from the prebuilt index.
    expect(lowered).toBeLessThanOrEqual(2)
  } finally {
    spy.mockRestore()
  }
})

test('prebuilt search index matches the recursive oracle including context siblings', () => {
  const doc = blank('Search index')
  const root = node('frame', 0, 0, 400, 300); root.id = 'root'; root.name = 'Root'
  const group = node('group', 10, 10, 200, 100); group.id = 'group'; group.name = 'Group'
  const leaf = node('text', 0, 0, 80, 20); leaf.id = 'leaf'; leaf.name = 'Card 12'
  const sibling = node('rectangle', 0, 40, 80, 20); sibling.id = 'sibling'; sibling.name = 'Sibling'
  const other = node('text', 0, 0, 80, 20); other.id = 'other'; other.name = 'Other'
  group.children = [leaf.id, sibling.id]
  root.children = [group.id, other.id]
  doc.nodes = { [root.id]: root, [group.id]: group, [leaf.id]: leaf, [sibling.id]: sibling, [other.id]: other }
  doc.pages[0].children = [root.id]
  const page = doc.pages[0].id, cache = new LayerRowsCache(), collapsed = new Set<string>()
  expect(cache.read(doc, page, collapsed, '')).toEqual(layerTreeRows(doc, page, collapsed, ''))
  for (const search of ['Card 12', 'Sibling', 'Group', 'Other', 'missing', '', 'card']) {
    const actual = cache.read(doc, page, collapsed, search)
    expect(actual).toEqual(layerTreeRows(doc, page, collapsed, search))
  }
  const hit = cache.read(doc, page, collapsed, 'Card 12')
  expect(hit).toEqual([
    { id: 'root', depth: 0, context: true },
    { id: 'group', depth: 1, context: true },
    { id: 'sibling', depth: 2, context: true },
    { id: 'leaf', depth: 2, context: false },
  ])
})

test('large collapsed trees warm in cancellable slices and search can finish a partial index', () => {
  const doc = fixture(1600), page = doc.pages[0].id, cache = new LayerRowsCache()
  const collapsed = new Set(['frame'])
  const pending: IdleRequestCallback[] = []
  installTestGlobals({
    requestIdleCallback: (callback: IdleRequestCallback) => pending.push(callback),
    cancelIdleCallback: vi.fn(),
  })
  const run = () => pending.shift()?.({ didTimeout: false, timeRemaining: () => 0 })
  try {
    expect(cache.read(doc, page, collapsed, '')).toHaveLength(1)
    const cancel = cache.warmSearch(doc, page, false)
    run()
    expect(pending).toHaveLength(1)
    const query = 'Layer 1599'
    expect(cache.read(doc, page, collapsed, query, false)).toEqual(layerTreeRows(doc, page, collapsed, query, false))
    cancel?.()
    run()
    expect(pending).toHaveLength(0)
    cache.clear()
    const stop = cache.warmSearch(doc, page, false)
    stop?.()
    run()
    expect(pending).toHaveLength(0)
  } finally { vi.unstubAllGlobals() }
})

test('auto layout lists children in flow order and a mode change rebuilds the rows', () => {
  let doc = fixture(3)
  const cache = new LayerRowsCache(), page = doc.pages[0].id, collapsed = new Set<string>()
  expect(cache.read(doc, page, collapsed, '').slice(1).map(row => row.id)).toEqual(['n2', 'n1', 'n0'])
  const next = edit(doc, 'frame', { layout: { ...defaultLayout(), mode: 'vertical' } })
  documentPatch(doc, next)
  expect(cache.read(next, page, collapsed, '').slice(1).map(row => row.id)).toEqual(['n0', 'n1', 'n2'])
  expect(cache.stats.builds).toBe(2)
})

test('Figma panel keeps the flow order through both stacking choices and caches by interface', () => {
  const source = fixture(3), page = source.pages[0].id, expansion = new Set<string>()
  const cache = new LayerRowsCache()
  const flow = ['n0', 'n1', 'n2']
  const display = (doc: DesignDocument, figma: boolean) =>
    cache.read(doc, page, expansion, '', figma).slice(1).map(row => row.id)
  const implicit = edit(source, 'frame', { layout: { ...defaultLayout(), mode: 'horizontal' } })
  const first = edit(implicit, 'frame', { children: [...flow].reverse(),
    layout: { ...defaultLayout(), mode: 'horizontal', stackingOrder: 'first-on-top' } })
  const last = edit(first, 'frame', { children: flow,
    layout: { ...defaultLayout(), mode: 'horizontal', stackingOrder: 'last-on-top' } })
  documentPatch(implicit, first)
  documentPatch(first, last)
  expect(display(implicit, true)).toEqual(flow)
  expect(display(first, true)).toEqual(flow)
  expect(display(last, true)).toEqual(flow)
  expect(display(last, false)).toEqual(flow)
  expect(display(last, true)).toEqual(flow)
})

test('related rows keep ancestors, scopes and descendants in exact row order', () => {
  const doc = fixture(8)
  const nested = node('frame', 0, 0, 10, 10); nested.id = 'nested'; nested.name = 'Nested'
  const section = node('section', 0, 0, 10, 10); section.id = 'section'; section.name = 'Section'
  const insideSection = node('frame', 0, 0, 10, 10); insideSection.id = 'inside'; insideSection.name = 'Inside'
  const leaf = node('text', 0, 0, 10, 10); leaf.id = 'leaf'; leaf.name = 'Leaf'
  const outside = node('text', 0, 0, 10, 10); outside.id = 'outside'; outside.name = 'Outside'
  const pageTop = node('text', 0, 0, 10, 10); pageTop.id = 'pageTop'; pageTop.name = 'Page Top'
  for (const extra of [nested, section, insideSection, leaf, outside, pageTop]) doc.nodes[extra.id] = extra
  doc.nodes.frame.children = [doc.nodes.frame.children[0], 'section', ...doc.nodes.frame.children.slice(1)]
  doc.nodes.section.children = ['nested', 'outside']
  doc.nodes.nested.children = ['inside']
  doc.nodes.inside.children = ['leaf']
  doc.pages[0].children = ['frame', 'pageTop']
  const rows = layerTreeRows(doc, doc.pages[0].id, new Set(), '')
  const parents = allParents(doc)
  const oracle = (selection: string[]) => {
    if (!selection.length) return rows
    const scopes = new Set<string>()
    for (const selected of selection) {
      let scope: string | undefined
      for (let id = parents.get(selected); id && doc.nodes[id]; id = parents.get(id)) {
        const node = doc.nodes[id]
        if (node.kind === 'section' && scope) break
        if (node.kind === 'frame' || node.kind === 'section') scope = id
      }
      if (!scope) return rows
      scopes.add(scope)
    }
    const ancestors = new Set<string>()
    for (const scope of scopes)
      for (let id = parents.get(scope); id && doc.nodes[id]; id = parents.get(id)) ancestors.add(id)
    return rows.filter(row => {
      if (ancestors.has(row.id)) return true
      for (let id: string | undefined = row.id; id && doc.nodes[id]; id = parents.get(id))
        if (scopes.has(id)) return true
      return false
    })
  }
  const flat = rows.map(row => ({ ...row, depth: 0 }))
  const check = (selection: string[]) => {
    const expected = oracle(selection)
    expect(relatedLayerRows(doc, rows, selection, parents).map(row => row.id)).toEqual(expected.map(row => row.id))
    expect(relatedLayerRows(doc, flat, selection, parents, true).map(row => row.id)).toEqual(expected.map(row => row.id))
    if (expected === rows) expect(relatedLayerRows(doc, rows, selection, parents)).toBe(rows)
  }
  for (const selection of [['leaf'], ['inside'], ['section'], ['nested'], ['outside'], ['pageTop'], ['missing'], [],
    ['leaf', 'n2'], ['leaf', 'outside'], ['n3', 'n5']])
    check(selection)
  check(Array.from({ length: 8 }, (_, i) => `n${i}`))
  expect(relatedLayerRows(doc, rows, ['leaf'], parents).map(row => row.id))
    .toEqual(['frame', 'section', 'nested', 'inside', 'leaf'])
  expect(relatedLayerRows(doc, flat, ['leaf'], parents, true).map(row => row.id))
    .toEqual(['frame', 'section', 'nested', 'inside', 'leaf'])
  expect(relatedLayerRows(doc, rows, ['n2'], parents).map(row => row.id))
    .toEqual(['frame', 'n7', 'n6', 'n5', 'n4', 'n3', 'n2', 'n1', 'section', 'outside', 'nested', 'inside', 'leaf', 'n0'])
})

test('indexed layer selection matches linear row lookup semantics', () => {
  const rows = ['top', 'child', 'middle', 'bottom'], index = new Map(rows.map((id, i) => [id, i]))
  for (const selection of [[], ['top'], ['top', 'middle']])
    for (const target of [...rows, 'missing']) for (const anchor of [null, ...rows, 'removed'])
      for (const range of [false, true]) for (const toggle of [false, true]) {
        const modifiers = { range, toggle, family: new Set(['top']) }
        expect(layerSelection(rows, selection, target, anchor, { ...modifiers, index }))
          .toEqual(layerSelection(rows, selection, target, anchor, modifiers))
      }
})

test('real editor commit, undo and redo preserve certified rows; clear releases cached snapshot', () => {
  const document = blank(), text = node('text', 0, 0, 100, 100)
  document.nodes[text.id] = text; document.pages[0].children = [text.id]
  const editor = new Editor(document), cache = new LayerRowsCache(), collapsed = new Set<string>()
  try {
    const read = () => cache.read(editor.state.doc, editor.state.page, collapsed, '')
    const first = read()
    editor.change('Text edit', doc => { doc.nodes[text.id].text = 'Changed' })
    expect(editor.state.doc.nodes[text.id].text, editor.state.message).toBe('Changed')
    expect(read()).toBe(first)
    editor.undo(); expect(read()).toBe(first)
    editor.redo(); expect(read()).toBe(first)
    expect(cache.stats.certificateHits).toBe(3)
    cache.clear(); expect(read()).not.toBe(first)
    expect(read()).toEqual(layerTreeRows(editor.state.doc, editor.state.page, collapsed, ''))
  } finally { editor.dispose() }
})

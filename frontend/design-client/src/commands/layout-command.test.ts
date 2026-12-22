import { expect, test } from 'vitest'
import { Editor } from '../engine'
import { apply, worldMatrix } from '../geometry'
import { interfacePreference } from '../interface-preference'
import { blank, defaultLayout, defaultSizing, LAYOUT_GAP_LIMIT, node, paint, type DesignDocument } from '../model'
import { emptySystem } from '../design-system'
import { selectionMetric } from '../selection-properties'
import { createEditorDesignAutomation } from '../automation/index'
import { prepareLayoutAdd, prepareLayoutRemove } from './layout-command'
const request = (e: Editor, method: string, params: Record<string, unknown>) => ({ method, params, expectedRevision: e.state.version, documentId: e.state.doc.id, session: e.sessionGeneration })
function fixture() {
  const doc = blank(), frame = node('frame', 30, 50, 400, 250), a = node('rectangle', 100, 80, 30, 20), b = node('rectangle', 10, 10, 40, 30), c = node('rectangle', 10, 140, 20, 20)
  frame.children = [a.id, b.id, c.id]; doc.pages[0].children = [frame.id]
  for (const n of [frame, a, b, c]) doc.nodes[n.id] = n
  return { doc, frame, a, b, c }
}
function parity(doc: DesignDocument, ids: string[], mode: 'horizontal' | 'vertical' | 'none', wrapper = false) {
  const ui = new Editor(structuredClone(doc)), mcp = new Editor(structuredClone(doc)), api = createEditorDesignAutomation(mcp)
  try {
    ui.select(ids); mcp.select(ids)
    const before = ui.state.doc
    ui.autoLayout(mode)
    const r = api.execute(request(mcp, mode === 'none' ? 'layout.remove' : 'layout.add', { ids: [...ids].reverse(), ...(mode === 'none' ? {} : { mode }), ...(wrapper ? { id: ui.state.selection[0] } : {}) }))
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(mcp.state.doc).toEqual(ui.state.doc)
    // add selects the shared target; remove preserves explicit request order.
    if (mode !== 'none' || ids.length === 1) expect(mcp.state.selection).toEqual(ui.state.selection)
    expect(mcp.state.version).toBe(ui.state.version)
    const after = ui.state.doc
    if (ui.canUndo) {
      ui.undo(); mcp.undo(); expect(ui.state.doc).toEqual(before); expect(mcp.state.doc).toEqual(before)
      ui.redo(); mcp.redo(); expect(ui.state.doc).toEqual(after); expect(mcp.state.doc).toEqual(after)
    }
    return structuredClone(after)
  } finally { api.dispose(); ui.dispose(); mcp.dispose() }
}
test('ordinary scattered selection reflows, stable axis ties ignore request ordering; one undo/redo', () => {
  const f = fixture(), after = parity(f.doc, [f.a.id, f.b.id, f.c.id], 'horizontal', true)
  const wrapper = after.nodes[after.nodes[f.frame.id].children[0]]
  expect(wrapper.children).toEqual([f.b.id, f.c.id, f.a.id])
  expect(wrapper.layout).toMatchObject({ gap: 12, padding: [16, 16, 16, 16] })
  expect(after.nodes[f.b.id].transform[4]).toBe(16)
  expect(after.nodes[f.c.id].transform[5]).toBe(16)
})
test('layout automation authors signed gaps and rejects invalid bounds atomically', () => {
  const { doc, frame, a, b } = fixture()
  const editor = new Editor(doc), api = createEditorDesignAutomation(editor)
  const execute = (method: string, params: Record<string, unknown>) =>
    api.execute(request(editor, method, { ids: [frame.id], ...params }))
  try {
    expect(execute('layout.add', { mode: 'horizontal', gap: -16 }).ok).toBe(true)
    expect(editor.state.doc.nodes[frame.id].layout?.gap).toBe(-16)
    const separation = () => {
      const first = editor.state.doc.nodes[a.id], second = editor.state.doc.nodes[b.id]
      return second.transform[4] - first.transform[4] - first.width
    }
    expect(separation()).toBe(-16)
    expect(execute('layout.patch', { patch: { layout: { gap: -8, lineGap: -2 } } }).ok).toBe(true)
    expect(separation()).toBe(-8)
    expect(editor.state.doc.nodes[frame.id].layout).toMatchObject({ gap: -8, lineGap: -2 })
    editor.undo()
    expect(separation()).toBe(-16)
    editor.redo()
    expect(separation()).toBe(-8)

    expect(execute('node.update', { patch: { layout: { ...defaultLayout(), gap: -4, lineGap: -3 } } }).ok).toBe(true)
    expect(separation()).toBe(-4)
    const before = editor.authoredDocument, revision = editor.state.version
    expect(execute('layout.patch', { patch: { layout: { gap: -LAYOUT_GAP_LIMIT - 1 } } }).ok).toBe(false)
    expect(execute('layout.add', { mode: 'horizontal', padding: { top: -1, right: 0, bottom: 0, left: 0 } }).ok).toBe(false)
    expect(editor.authoredDocument).toBe(before)
    expect(editor.state.version).toBe(revision)
  } finally { api.dispose(); editor.dispose() }
})
test.each(['horizontal', 'vertical'] as const)('frame add and remove %s preserve normalized geometry and fill->fixed', mode => {
  const f = fixture(); f.frame.layout = { ...defaultLayout(), mode }; f.a.sizing = { ...defaultSizing(), width: 'fill' }
  f.b.constraints = { horizontal: 'end', vertical: 'stretch', referenceWidth: 100, referenceHeight: 80 }
  const e = new Editor(f.doc)
  let normalized: DesignDocument
  try {
    e.change('committed resize', d => { d.nodes[f.frame.id].width = 510; d.nodes[f.frame.id].height = 300 })
    normalized = structuredClone(e.state.doc)
  } finally { e.dispose() }
  const after = parity(normalized!, [f.frame.id], 'none')
  for (const id of [f.frame.id, ...f.frame.children]) {
    const a = after.nodes[id], b = normalized!.nodes[id]
    expect([a.transform, a.width, a.height, a.children]).toEqual([b.transform, b.width, b.height, b.children])
  }
  expect(after.nodes[f.a.id].sizing!.width).toBe('fixed')
  expect(after.nodes[f.b.id].constraints).toMatchObject({ referenceWidth: 510, referenceHeight: 300 })
})
test('empty frame add, single rectangle wrap and ordinary group conversion succeed', () => {
  const f = fixture(); f.frame.children = []; delete f.doc.nodes[f.a.id]; delete f.doc.nodes[f.b.id]; delete f.doc.nodes[f.c.id]
  parity(f.doc, [f.frame.id], 'horizontal')
  const g = fixture(); parity(g.doc, [g.a.id], 'vertical', true)
  g.frame.kind = 'group'; parity(g.doc, [g.frame.id], 'horizontal')
})
test('active equal layout and inactive remove are zero-history no-ops', () => {
  const f = fixture(); f.frame.layout = defaultLayout()
  const e = new Editor(f.doc), api = createEditorDesignAutomation(e)
  try {
    expect(api.execute(request(e, 'layout.add', { ids: [f.frame.id], mode: 'horizontal' })).ok).toBe(true)
    expect(e.canUndo).toBe(false)
    const g = fixture(), other = new Editor(g.doc)
    try { other.autoLayout('none', [g.frame.id]); expect(other.canUndo).toBe(false); expect(other.state.doc.nodes[g.frame.id].sizing).toBeUndefined() } finally { other.dispose() }
  } finally { api.dispose(); e.dispose() }
})
test.each(['target', 'ancestor', 'child'] as const)('in-place frame layout properties permit authored locked %s through UI and MCP', which => {
  const f = fixture()
  if (which === 'ancestor') {
    const outer = node('frame', 0, 0, 800, 600); outer.locked = true; outer.children = [f.frame.id]
    f.doc.nodes[outer.id] = outer; f.doc.pages[0].children = [outer.id]
  } else f.doc.nodes[which === 'child' ? f.a.id : f.frame.id].locked = true
  const added = parity(f.doc, [f.frame.id], 'horizontal')
  expect(added.nodes[f.frame.id].layout?.mode).toBe('horizontal')
  const removed = parity(added, [f.frame.id], 'none')
  expect(removed.nodes[f.frame.id].layout).toBeUndefined()
  for (const id of Object.keys(f.doc.nodes)) expect(removed.nodes[id].locked).toBe(f.doc.nodes[id].locked)
})
test.each(['target', 'ancestor', 'descendant', 'conversion'] as const)('structural layout wrap/type conversion still rejects authored locked %s', which => {
  const f = fixture(), outside = node('rectangle', 700, 0, 20, 20)
  f.doc.nodes[outside.id] = outside; f.doc.pages[0].children.push(outside.id)
  let ids = [f.a.id, f.b.id]
  if (which === 'target') f.a.locked = true
  if (which === 'ancestor') f.frame.locked = true
  if (which === 'descendant') { f.a.locked = true; ids = [f.frame.id, outside.id] }
  if (which === 'conversion') { f.frame.kind = 'group'; f.a.locked = true; ids = [f.frame.id] }
  const e = new Editor(f.doc), api = createEditorDesignAutomation(e)
  try {
    const before = e.state.doc
    expect(() => e.autoLayout('horizontal', ids)).toThrow()
    expect(api.execute(request(e, 'layout.add', { ids, mode: 'horizontal' }))).toMatchObject({ ok: false, error: { code: 'locked_node' } })
    expect(api.execute(request(e, 'layout.add', { ids, mode: 'horizontal', lockIntent: 'property' })).ok).toBe(false)
    expect(e.state.doc).toBe(before); expect(e.canUndo).toBe(false)
  } finally { api.dispose(); e.dispose() }
})
test('mixed remove targets, stale batch geometry and wrapper-only parameters reject without commits', () => {
  const f = fixture(); f.frame.layout = defaultLayout()
  const e = new Editor(f.doc), api = createEditorDesignAutomation(e)
  try {
    const before = e.state.doc
    for (const [method, params] of [
      ['layout.remove', { ids: [f.frame.id, f.a.id] }],
      ['layout.add', { ids: [f.frame.id], mode: 'horizontal', id: f.a.id }],
      ['batch.apply', { operations: [{ method: 'node.update', params: { ids: [f.frame.id], patch: { width: 900 } } }, { method: 'layout.remove', params: { ids: [f.frame.id] } }] }],
    ] as const) {
      expect(api.execute(request(e, method, params)).ok).toBe(false)
      expect(e.state.doc).toBe(before); expect(e.canUndo).toBe(false)
    }
  } finally { api.dispose(); e.dispose() }
})
test('explicit padding works, hidden and absolute slots persist, rotated reflected parent is admitted', () => {
  const f = fixture(); f.frame.transform = [0, -1, -1, 0, 300, 400]; f.b.visible = false; f.c.sizing = { ...defaultSizing(), absolute: true }
  const plan = prepareLayoutAdd(f.doc, [f.c.id, f.b.id, f.a.id], { mode: 'vertical', gap: 7, padding: { top: 1, right: 2, bottom: 3, left: 4 } }, { fresh: true })
  expect(plan.childOrder).toEqual([f.a.id, f.b.id, f.c.id]); expect(plan.layout.padding).toEqual([1, 2, 3, 4])
  f.frame.transform = [0, 0, 0, 0, 0, 0]
  expect(() => prepareLayoutAdd(f.doc, [f.a.id], { mode: 'horizontal' }, { fresh: true })).toThrow('invertible')
})
test('remove is nonrecursive, permits nested Hug/Fill removal cleanly, and still rejects stale geometry', () => {
  const f = fixture(); f.frame.layout = defaultLayout(); f.a.kind = 'frame'; f.a.layout = defaultLayout()
  const after = parity(f.doc, [f.frame.id], 'none'); expect(after.nodes[f.a.id].layout).toEqual(defaultLayout())
  f.a.sizing = { ...defaultSizing(), width: 'fill', height: 'hug' }
  const removedInner = parity(f.doc, [f.a.id], 'none')
  expect(removedInner.nodes[f.a.id].layout).toBeUndefined()
  expect(removedInner.nodes[f.a.id].sizing).toMatchObject({ width: 'fill', height: 'fixed' })
  expect(() => prepareLayoutRemove(f.doc, [f.frame.id], { fresh: false })).toThrow('Commit')
})
test('edit the internal auto layout of a fixed nested frame with the same UI and automation history', () => {
  const { doc, frame, a, b } = fixture()
  const outer = node('frame', 0, 0, 600, 320)
  const sibling = node('rectangle', 0, 0, 32, 24)
  outer.layout = { ...defaultLayout(), mode: 'horizontal' }
  outer.children = [frame.id, sibling.id]
  doc.nodes[outer.id] = outer
  doc.nodes[sibling.id] = sibling
  doc.pages[0].children = [outer.id]
  const row = parity(doc, [frame.id], 'horizontal')
  const column = parity(row, [frame.id], 'vertical')
  expect(row.nodes[b.id].transform[4]).toBeGreaterThan(row.nodes[a.id].transform[4])
  expect(column.nodes[b.id].transform[5]).toBeGreaterThan(column.nodes[a.id].transform[5])
  expect(column.nodes[sibling.id]).toEqual(row.nodes[sibling.id])
  const removed = parity(column, [frame.id], 'none')
  expect(removed.nodes[frame.id].layout).toBeUndefined()
  expect(removed.nodes[outer.id]).toEqual(column.nodes[outer.id])
  expect(removed.nodes[sibling.id]).toEqual(column.nodes[sibling.id])
  expect(removed.nodes[b.id].transform).toEqual(column.nodes[b.id].transform)
})
test('component and instance-origin admission is explicit; no partial target mutation', () => {
  const f = fixture()
  f.a.instanceOrigin = { owner: f.frame.id, key: 'derived', source: f.b.id }
  let failure: unknown
  try { prepareLayoutAdd(f.doc, [f.b.id, f.a.id], { mode: 'horizontal' }, { fresh: true }) } catch (error) { failure = error }
  expect(failure).toMatchObject({ code: 'instance_structure' })
  expect(f.frame.children).toEqual([f.a.id, f.b.id, f.c.id])
})
test('wrapper and leaf permissions, stale fences and unsupported client freshness cannot bypass admission', () => {
  const f = fixture(), e = new Editor(f.doc)
  const api = createEditorDesignAutomation(e, { grants: [{ resource: { documentId: f.doc.id, session: e.sessionGeneration }, operations: ['batch.apply', 'layout.remove'], access: 'write' }] })
  try {
    const before = e.state.doc
    expect(api.methods().map(m => m.name)).not.toContain('layout.add')
    expect(api.execute(request(e, 'batch.apply', { operations: [{ method: 'layout.add', params: { ids: [f.a.id], mode: 'horizontal' } }] }))).toMatchObject({ ok: false, error: { code: 'permission_denied' } })
    expect(api.execute({ ...request(e, 'layout.remove', { ids: [f.frame.id] }), expectedRevision: 999 }).ok).toBe(false)
    expect(api.execute(request(e, 'layout.remove', { ids: [f.frame.id], normalized: true })).ok).toBe(false)
    expect(e.state.doc).toBe(before); expect(e.canUndo).toBe(false)
  } finally { api.dispose(); e.dispose() }
})
test.each(['horizontal', 'vertical'] as const)('remove freezes only %s parent-assigned stretch/hug text axis without text-anchor drift', mode => {
  const doc = blank(), frame = node('frame', 40, 60, 400, 180), text = node('text', 10, 20, 40, 20)
  text.text = 'Stretch then freeze'; text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug', minWidth: 20, maxWidth: 600, minHeight: 10, maxHeight: 300 }
  text.textStyle = { ...text.textStyle!, align: 'center', wrap: true }
  frame.layout = { ...defaultLayout(), mode, align: 'stretch' }; frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }; doc.pages[0].children = [frame.id]
  const e = new Editor(doc)
  let normalized: DesignDocument
  try { normalized = structuredClone(e.state.doc) } finally { e.dispose() }
  const after = parity(normalized!, [frame.id], 'none'), before = normalized!.nodes[text.id], result = after.nodes[text.id]
  expect([result.transform, result.width, result.height]).toEqual([before.transform, before.width, before.height])
  expect(result.sizing![mode === 'vertical' ? 'width' : 'height']).toBe('fixed')
  expect(result.sizing![mode === 'vertical' ? 'height' : 'width']).toBe('hug')
})
test.each(['alignSelf', 'overrideStart', 'absolute', 'hidden'] as const)('remove stretch admission respects %s and preserves unrelated hug intent', behavior => {
  const doc = blank(), frame = node('frame', 0, 0, 300, 100), text = node('text', 10, 10, 30, 30)
  text.text = 'Short'; text.sizing = { ...defaultSizing(), width: 'hug', height: 'fixed', alignSelf: behavior === 'alignSelf' ? 'stretch' : behavior === 'overrideStart' ? 'start' : null, absolute: behavior === 'absolute' }
  if (behavior === 'hidden') text.visible = false
  frame.layout = { ...defaultLayout(), mode: 'vertical', align: behavior === 'alignSelf' ? 'start' : 'stretch' }
  frame.children = [text.id]; doc.nodes = { [frame.id]: frame, [text.id]: text }; doc.pages[0].children = [frame.id]
  const e = new Editor(doc)
  let normalized: DesignDocument
  try { normalized = structuredClone(e.state.doc) } finally { e.dispose() }
  const after = parity(normalized!, [frame.id], 'none'), original = normalized!.nodes[text.id], result = after.nodes[text.id]
  expect([result.transform, result.width, result.height]).toEqual([original.transform, original.width, original.height])
  expect(result.sizing!.width).toBe(behavior === 'alignSelf' ? 'fixed' : 'hug')
})
test.each([['figma', 0], ['sketch', 16]] as const)('inferred %s wrapper respects its default padding and measured spacing', (uiMode, padding) => {
  const previousMode = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode })
  const doc = blank(), a = node('rectangle', 10, 10, 30, 20), b = node('rectangle', 80, 10, 40, 20)
  doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
  const e = new Editor(doc)
  try {
    e.select([a.id, b.id]); const before = e.state.doc
    e.autoLayout()
    const frame = e.state.doc.nodes[e.state.selection[0]]
    expect(frame.layout).toMatchObject({ mode: 'horizontal', gap: 40, padding: [padding, padding, padding, padding] })
    expect(frame.name).toBe(uiMode === 'sketch' ? (interfacePreference.getSnapshot().locale === 'en' ? 'Stack' : '层叠') : '自动布局')
    expect(frame.transform).toEqual([1, 0, 0, 1, 10 - padding, 10 - padding])
    expect(e.state.doc.nodes[a.id].transform).toEqual([1, 0, 0, 1, padding, padding])
    e.undo(); expect(e.state.doc).toEqual(before)
  } finally { e.dispose(); interfacePreference.set({ uiMode: previousMode }) }
})
test('Sketch English names a new stack container Stack', () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank(), a = node('rectangle', 10, 10, 30, 20), b = node('rectangle', 80, 10, 40, 20)
  doc.nodes = { [a.id]: a, [b.id]: b }; doc.pages[0].children = [a.id, b.id]
  const e = new Editor(doc)
  try {
    e.select([a.id, b.id])
    e.autoLayout()
    expect(e.state.doc.nodes[e.state.selection[0]].name).toBe('Stack')
  } finally { e.dispose(); interfacePreference.set({ uiMode: previous.uiMode, locale: previous.locale }) }
})
test.each([[undefined, 'horizontal', 'zh-CN', '层叠'], ['vertical', 'vertical', 'en', 'Stack']] as const)(
  'Sketch %s wraps one editable layer with zero spacing and preserves its canvas pose',
  (requested, mode, locale, name) => {
    const previous = interfacePreference.getSnapshot()
    interfacePreference.set({ uiMode: 'sketch', locale })
    const doc = blank(), art = node('frame', 120, 90, 420, 330)
    const panel = node('rectangle', 16, 22, 208, 190), chip = node('rectangle', 256, 24, 80, 48)
    art.children = [panel.id, chip.id]
    panel.name = 'Panel'
    doc.pages[0].children = [art.id]
    doc.nodes = Object.fromEntries([art, panel, chip].map(node => [node.id, node]))
    const editor = new Editor(doc)
    try {
      editor.select([panel.id])
      const before = editor.state.doc
      const pose = worldMatrix(before, panel.id)
      editor.autoLayout(requested)
      const [id] = editor.state.selection
      const after = editor.state.doc
      expect(after.nodes[art.id].children).toEqual([id, chip.id])
      expect(after.nodes[id]).toMatchObject({
        kind: 'frame', name, width: 208, height: 190,
        transform: [1, 0, 0, 1, 16, 22], children: [panel.id],
        layout: { mode, gap: 0, padding: [0, 0, 0, 0] },
      })
      expect(after.nodes[panel.id]).toMatchObject({
        kind: 'rectangle', name: 'Panel', width: 208, height: 190, fills: before.nodes[panel.id].fills,
      })
      expect(worldMatrix(after, panel.id)).toEqual(pose)
      editor.undo()
      expect(editor.state.doc).toEqual(before)
      expect(editor.state.selection).toEqual([panel.id])
    } finally {
      editor.dispose()
      interfacePreference.set(previous)
    }
  },
)
test.each([
  ['horizontal', 0], ['vertical', 0], ['horizontal', 1e-10], ['vertical', 1e-10],
] as const)('remove %s freezes only the projected Stretch axis of a rotated Hug child with coefficient %s', (mode, coefficient) => {
  const doc = blank(), frame = node('frame', 0, 0, 300, 180), text = node('text', 0, 0, 30, 30)
  text.text = 'Short'; text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  text.transform = [coefficient, 1, -1, coefficient, 0, 0]
  frame.layout = { ...defaultLayout(), mode, align: 'stretch' }; frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }; doc.pages[0].children = [frame.id]
  const e = new Editor(doc)
  let normalized: DesignDocument
  try { normalized = structuredClone(e.state.doc) } finally { e.dispose() }
  const after = parity(normalized!, [frame.id], 'none'), original = normalized!.nodes[text.id], result = after.nodes[text.id]
  expect([result.transform, result.width, result.height]).toEqual([original.transform, original.width, original.height])
  expect(result.sizing).toMatchObject({ width: mode === 'horizontal' ? 'fixed' : 'hug', height: mode === 'vertical' ? 'fixed' : 'hug' })
})
test('remove native grid freezes both parent-assigned stretch/Hug text axes and preserves normalized geometry', () => {
  const doc = blank(), frame = node('frame', 20, 30, 300, 180), text = node('text', 0, 0, 30, 30)
  text.text = 'Short'; text.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  frame.layout = { ...defaultLayout(), mode: 'grid', columns: 1, fillRows: true, align: 'stretch' }; frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }; doc.pages[0].children = [frame.id]
  const e = new Editor(doc)
  let normalized: DesignDocument
  try { normalized = structuredClone(e.state.doc) } finally { e.dispose() }
  expect([normalized!.nodes[text.id].width, normalized!.nodes[text.id].height]).toEqual([268, 148])
  const after = parity(normalized!, [frame.id], 'none'), original = normalized!.nodes[text.id], result = after.nodes[text.id]
  expect([result.transform, result.width, result.height]).toEqual([original.transform, original.width, original.height])
  expect(result.sizing).toMatchObject({ width: 'fixed', height: 'fixed' })
})
test('multi-frame remove is a property intent, while mixed nonframe removal rejects atomically', () => {
  const f = fixture(), other = node('frame', 600, 0, 100, 100)
  f.frame.layout = defaultLayout(); f.frame.locked = true; f.a.locked = true
  other.layout = defaultLayout(); other.locked = true; f.doc.nodes[other.id] = other; f.doc.pages[0].children.push(other.id)
  const e = new Editor(f.doc), api = createEditorDesignAutomation(e)
  try {
    const before = e.state.doc
    expect(api.execute(request(e, 'layout.remove', { ids: [f.frame.id, f.b.id] })).ok).toBe(false)
    expect(e.state.doc).toBe(before); expect(e.canUndo).toBe(false)
    expect(api.execute(request(e, 'layout.remove', { ids: [f.frame.id, other.id] })).ok).toBe(true)
    expect(e.state.doc.nodes[f.frame.id].layout).toBeUndefined(); expect(e.state.doc.nodes[other.id].layout).toBeUndefined()
    expect(e.state.doc.nodes[f.frame.id].locked).toBe(true); expect(e.state.doc.nodes[other.id].locked).toBe(true)
    e.undo(); expect(e.state.doc).toEqual(before)
  } finally { api.dispose(); e.dispose() }
})
test('authored locked property access never grants read-only callers write permission', () => {
  const f = fixture(); f.frame.locked = true
  const e = new Editor(f.doc), api = createEditorDesignAutomation(e, { grants: [{ resource: { documentId: f.doc.id, session: e.sessionGeneration }, operations: ['layout.add', 'layout.remove', 'batch.apply'], access: 'read' }] })
  try {
    const before = e.state.doc
    expect(api.methods()).toEqual([])
    for (const [method, params] of [['layout.add', { ids: [f.frame.id], mode: 'horizontal' }], ['layout.remove', { ids: [f.frame.id] }], ['batch.apply', { operations: [{ method: 'layout.remove', params: { ids: [f.frame.id] } }] }]] as const)
      expect(api.execute(request(e, method, params))).toMatchObject({ ok: false, error: { code: 'permission_denied' } })
    expect(e.state.doc).toBe(before); expect(e.canUndo).toBe(false)
  } finally { api.dispose(); e.dispose() }
})

test('normalized empty binding maps do not disable ordinary layout controls',()=>{
 const f=fixture()
 for(const n of Object.values(f.doc.nodes)){n.bindings={};n.styleRefs={};n.variableModes={}}
 const after=parity(f.doc,[f.frame.id],'horizontal')
 expect(after.nodes[f.frame.id].layout?.mode).toBe('horizontal')
 const removed=parity(after,[f.frame.id],'none')
 expect(removed.nodes[f.frame.id].layout).toBeUndefined()
})

test('#2436 appearance-only fill bindings do not block auto layout on an empty frame; geometry bindings still do', () => {
 const previous = interfacePreference.getSnapshot()
 interfacePreference.set({ uiMode: 'figma' })
 const doc = blank(), frame = node('frame', 24, 24, 212, 110)
 doc.schemaVersion = 6
 doc.designSystem = emptySystem()
 doc.designSystem.collections.theme = { name: 'Theme', modes: ['day'], defaultMode: 'day' }
 doc.designSystem.variables['brand-color'] = { name: 'Brand', collection: 'theme', kind: 'color', values: { day: '#d9d9d9' } }
 doc.designSystem.variables['size-variable'] = { name: 'Size', collection: 'theme', kind: 'number', values: { day: 100 } }
 frame.fills = [{ ...paint('#d9d9d9') }]
 frame.bindings = { 'fills.0.color': 'brand-color' }
 doc.nodes[frame.id] = frame; doc.pages[0].children = [frame.id]
 const editor = new Editor(doc)
 try {
   editor.select([frame.id])
   editor.autoLayout('horizontal')
   expect(editor.state.doc.nodes[frame.id].layout?.mode).toBe('horizontal')
   expect(editor.state.doc.nodes[frame.id].bindings).toEqual({ 'fills.0.color': 'brand-color' })
   const laidOut = editor.state.doc
   editor.undo()
   expect(editor.state.doc.nodes[frame.id].layout).toBeUndefined()
   editor.redo()
   expect(editor.state.doc).toEqual(laidOut)

   // Right-click Add auto layout and Shift+A use the inferred route.
   const inferred = node('frame', 300, 24, 212, 110)
   inferred.fills = [{ ...paint('#d9d9d9') }]
   inferred.bindings = { 'fills.0.color': 'brand-color' }
   editor.change('添加空画框', draft => {
     draft.nodes[inferred.id] = inferred
     draft.pages[0].children.push(inferred.id)
   }, [inferred.id])
   editor.autoLayout()
   expect(editor.state.doc.nodes[inferred.id].layout?.mode).not.toBe('none')

   editor.update([frame.id], { bindings: { 'fills.0.color': 'brand-color', width: 'size-variable' } })
   expect(editor.state.doc.nodes[frame.id].bindings?.width).toBe('size-variable')
   editor.select([frame.id])
   const before = editor.state.doc
   expect(() => editor.autoLayout('horizontal')).toThrow(/Bound or dependent layout geometry/)
   expect(editor.state.doc).toBe(before)
 } finally {
   editor.dispose()
   interfacePreference.set(previous)
 }
})

test('existing master frame layout is a property edit, updates instances and remains undoable',()=>{
 const f=fixture();f.doc.schemaVersion=4;f.frame.component={variants:{},properties:{}}
 const instance=node('frame',600,0,400,250);instance.instance={componentId:f.frame.id,overrides:{},propertyValues:{}}
 f.doc.nodes[instance.id]=instance;f.doc.pages[0].children.push(instance.id)
 const after=parity(f.doc,[f.frame.id],'vertical')
 expect(after.nodes[f.frame.id].layout?.mode).toBe('vertical')
 expect(after.nodes[instance.id].layout?.mode).toBe('vertical')
 const removed=parity(after,[f.frame.id],'none')
 expect(removed.nodes[f.frame.id].layout).toBeUndefined()
 const editor=new Editor(after)
 try{
  const before=editor.state.doc
  expect(editor.autoLayout('horizontal',[instance.id])).toMatchObject({status:'committed'})
  expect(editor.state.doc.nodes[instance.id].layout?.mode).toBe('horizontal')
  editor.undo(); expect(editor.state.doc).toEqual(before)
  const wrapped=editor.autoLayout('horizontal',[f.frame.id,instance.id])
  expect(wrapped).toMatchObject({status:'committed'})
  expect(editor.state.doc.nodes[editor.state.selection[0]].children).toEqual(expect.arrayContaining([f.frame.id,instance.id]))
  editor.undo(); expect(editor.state.doc).toEqual(before)
 }finally{editor.dispose()}
})

function cardsDocument(kind: 'group' | 'frame', origin: { x: number; y: number }) {
  const doc = blank(), board = node('frame', 0, 0, 800, 400), cards = node(kind, 40, 50, 450, 102)
  board.name = 'Board Alpha'; cards.name = 'Cards'
  const children = [0, 150, 300].map(x => node('rectangle', x + origin.x, origin.y, 114, 90))
  cards.children = children.map(child => child.id); board.children = [cards.id]
  doc.pages[0].children = [board.id]
  for (const item of [board, cards, ...children]) doc.nodes[item.id] = item
  return { doc, board, cards, children }
}

test.each(['figma', 'sketch'] as const)('inferred %s layout hugs an imported group to its content bounds and undoes', uiMode => {
  const previous = interfacePreference.getSnapshot().uiMode
  interfacePreference.set({ uiMode })
  const { doc, board, cards, children } = cardsDocument('group', { x: 0, y: 0 })
  const editor = new Editor(doc)
  try {
    editor.select([cards.id])
    const before = editor.state.doc
    expect(selectionMetric(before.nodes[cards.id], 'width', before)).toBe(414)
    expect(selectionMetric(before.nodes[cards.id], 'height', before)).toBe(90)
    const placed = children.map(child => apply(worldMatrix(before, child.id), { x: 0, y: 0 }))
    for (let round = 0; round < 2; round++) {
      editor.autoLayout()
      const next = editor.state.doc.nodes[cards.id]
      expect(next).toMatchObject({
        kind: 'frame', width: 414, height: 90,
        sizing: { width: 'hug', height: 'hug' },
        layout: { mode: 'horizontal', gap: 36, padding: [0, 0, 0, 0] },
      })
      expect(selectionMetric(next, 'width', editor.state.doc)).toBe(414)
      expect(selectionMetric(next, 'height', editor.state.doc)).toBe(90)
      expect(children.map(child => apply(worldMatrix(editor.state.doc, child.id), { x: 0, y: 0 }))).toEqual(placed)
      expect(editor.state.doc.nodes[board.id].width).toBe(800)
      editor.undo()
      expect(editor.state.doc).toEqual(before)
      expect(editor.state.doc.nodes[cards.id].kind).toBe('group')
    }
  } finally { editor.dispose(); interfacePreference.set({ uiMode: previous }) }
})

test('inferred layout keeps an inset group on its content box without moving children', () => {
  const { doc, cards, children } = cardsDocument('group', { x: 10, y: 6 })
  const editor = new Editor(doc)
  try {
    editor.select([cards.id])
    const before = editor.state.doc
    expect(selectionMetric(before.nodes[cards.id], 'width', before)).toBe(414)
    expect(selectionMetric(before.nodes[cards.id], 'height', before)).toBe(90)
    const placed = children.map(child => apply(worldMatrix(before, child.id), { x: 0, y: 0 }))
    editor.autoLayout()
    const next = editor.state.doc.nodes[cards.id]
    expect(next).toMatchObject({
      width: 414, height: 90,
      sizing: { width: 'hug', height: 'hug' },
      layout: { mode: 'horizontal', gap: 36, padding: [0, 0, 0, 0] },
    })
    expect(next.transform).toEqual([1, 0, 0, 1, 50, 56])
    expect(children.map(child => apply(worldMatrix(editor.state.doc, child.id), { x: 0, y: 0 }))).toEqual(placed)
    editor.undo(); expect(editor.state.doc).toEqual(before)
  } finally { editor.dispose() }
})

test('inferred layout on a frame keeps declared padding instead of hugging away the frame box', () => {
  const { doc, cards } = cardsDocument('frame', { x: 0, y: 0 })
  const editor = new Editor(doc)
  try {
    editor.select([cards.id]); const before = editor.state.doc
    editor.autoLayout()
    expect(editor.state.doc.nodes[cards.id]).toMatchObject({
      kind: 'frame', width: 450, height: 102,
      layout: { mode: 'horizontal', gap: 36, padding: [0, 36, 12, 0] },
    })
    expect(editor.state.doc.nodes[cards.id].sizing?.width ?? 'fixed').toBe('fixed')
    expect(editor.state.doc.nodes[cards.id].sizing?.height ?? 'fixed').toBe('fixed')
    editor.undo(); expect(editor.state.doc).toEqual(before)
  } finally { editor.dispose() }
})

test('#2639 Shift+A / layout.add wraps siblings inside an existing Auto Layout / Stack and undoes cleanly', () => {
  const f = fixture()
  f.frame.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12, padding: [16, 16, 16, 16] }
  f.frame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  // Explicit UI/MCP parity for wrapping Icon + Label inside CardAL
  const wrapped = parity(f.doc, [f.a.id, f.b.id], 'vertical', true)
  const wrapperId = wrapped.nodes[f.frame.id].children[0]
  expect(wrapped.nodes[f.frame.id].children).toEqual([wrapperId, f.c.id])
  expect(wrapped.nodes[wrapperId].layout?.mode).toBe('vertical')
  expect(wrapped.nodes[wrapperId].children).toEqual([f.a.id, f.b.id])

  // Inferred Shift+A path on two siblings inside CardAL
  const editor = new Editor(structuredClone(f.doc))
  try {
    const before = editor.state.doc
    editor.select([f.a.id, f.b.id])
    editor.autoLayout()
    const [nestedId] = editor.state.selection
    expect(editor.state.doc.nodes[f.frame.id].children).toEqual([nestedId, f.c.id])
    expect(editor.state.doc.nodes[nestedId].layout?.mode).not.toBe('none')
    expect(editor.state.doc.nodes[nestedId].children).toHaveLength(2)
    // Remove auto layout on the nested Hug wrapper inside CardAL
    editor.autoLayout('none', [nestedId])
    expect(editor.state.doc.nodes[nestedId].layout).toBeUndefined()
    expect(editor.state.doc.nodes[nestedId].sizing).toMatchObject({ width: 'fixed', height: 'fixed' })
    editor.undo()
    expect(editor.state.doc.nodes[nestedId].layout?.mode).not.toBe('none')
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  } finally { editor.dispose() }
})

test('#2639 adding/wrapping/removing Auto Layout inside a Master Component succeeds and propagates to instances', () => {
  const f = fixture()
  f.doc.schemaVersion = 4
  f.frame.component = { variants: {}, properties: {} }
  const sub = node('frame', 0, 0, 120, 60)
  const leaf = node('rectangle', 0, 0, 30, 20)
  sub.children = [leaf.id]
  f.frame.children.push(sub.id)
  f.doc.nodes[sub.id] = sub
  f.doc.nodes[leaf.id] = leaf
  const inst = node('frame', 600, 0, 400, 250)
  inst.instance = { componentId: f.frame.id, overrides: {}, propertyValues: {} }
  f.doc.nodes[inst.id] = inst
  f.doc.pages[0].children.push(inst.id)

  // Wrap two children inside the Master Component
  const wrapped = parity(f.doc, [f.a.id, f.b.id], 'horizontal', true)
  const wrapperId = wrapped.nodes[f.frame.id].children[0]
  expect(wrapped.nodes[wrapperId].layout?.mode).toBe('horizontal')
  expect(wrapped.nodes[inst.id].children.some(id => wrapped.nodes[id].layout?.mode === 'horizontal')).toBe(true)

  // Toggle Auto Layout on a child frame inside the Master Component
  const addedSub = parity(wrapped, [sub.id], 'vertical')
  expect(addedSub.nodes[sub.id].layout?.mode).toBe('vertical')
  const removedSub = parity(addedSub, [sub.id], 'none')
  expect(removedSub.nodes[sub.id].layout).toBeUndefined()
})

test('Figma vertical layout conversion clears Wrap fields while Sketch keeps vertical Wrap', () => {
  const f = fixture()
  f.doc.schemaVersion = 38
  f.frame.layout = { ...defaultLayout(), mode: 'horizontal', wrap: true, alignContent: 'space-between', sketchWrapAlignment: 'center' }
  const figma = prepareLayoutAdd(f.doc, [f.frame.id], { mode: 'vertical' }, { fresh: true }, false)
  expect(figma.layout).toMatchObject({ mode: 'vertical', wrap: false })
  expect(figma.layout.alignContent).toBeUndefined()
  expect(figma.layout.sketchWrapAlignment).toBeUndefined()
  const sketch = prepareLayoutAdd(f.doc, [f.frame.id], { mode: 'vertical' }, { fresh: true }, true)
  expect(sketch.layout).toMatchObject({ mode: 'vertical', wrap: true, alignContent: 'space-between', sketchWrapAlignment: 'center' })
  interfacePreference.set({ uiMode: 'figma' })
  const editor = new Editor(f.doc)
  try {
    editor.select([f.frame.id])
    const before = structuredClone(editor.state.doc)
    editor.autoLayout('vertical')
    expect(editor.state.doc.nodes[f.frame.id].layout).toMatchObject({ mode: 'vertical', wrap: false })
    expect(editor.state.doc.nodes[f.frame.id].layout?.alignContent).toBeUndefined()
    expect(editor.state.doc.nodes[f.frame.id].layout?.sketchWrapAlignment).toBeUndefined()
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    interfacePreference.set({ uiMode: 'sketch' })
    editor.autoLayout('horizontal')
    editor.autoLayout('vertical')
    expect(editor.state.doc.nodes[f.frame.id].layout?.wrap).toBe(true)
  } finally { editor.dispose(); interfacePreference.reset() }
})

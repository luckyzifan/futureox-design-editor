import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { interfaceLayoutFromShortcut } from './interface-layout'
import { adjacentLayerFindResult, canReplaceLayerFindTarget, layerFindExclusions, layerFindResults, layerFindType, locateLayerFindResult, replaceLayerFindText, replaceLayerFindTextDetailed, type LayerFindOptions } from './layer-find'
import { topPerformanceFindDocument } from './layer-find-fixture'
import { closeLayerFind, layerFindMode, layerFindRefocus, layerFindSnapshot } from './layer-find-session'
import { emptySystem } from './design-system'
import { allParents } from './geometry'
import { blank, node, paint, uid, type DesignDocument } from './model'
import { resolveShortcut, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'

const editors: Editor[] = []
afterEach(() => { closeLayerFind(); editors.splice(0).forEach(editor => editor.dispose()) })
function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
const desktop: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true }
function key(value: string, overrides: Partial<ShortcutKey> & { target?: EventTarget | null } = {}) {
  return {
    key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false,
    defaultPrevented: false, target: null, preventDefault: vi.fn(), ...overrides,
  }
}
function options(doc: DesignDocument, patch: Partial<LayerFindOptions> = {}): LayerFindOptions {
  return { query: 'Top Performance', scope: 'page', pageId: doc.pages[0].id, matchCase: false, wholeWords: false, types: new Set(), ...patch }
}

test('fixture text and same-named group stay in panel order on this page and across pages', () => {
  const fixture = topPerformanceFindDocument()
  const page = layerFindResults(fixture.doc, options(fixture.doc))
  expect(page.map(result => [result.type, result.id, result.name])).toEqual([
    ['group', fixture.groupId, 'Top Performance'],
    ['text', fixture.textId, 'Top Performance'],
  ])
  expect(page.some(result => result.id === fixture.frameId)).toBe(false)
  const all = layerFindResults(fixture.doc, options(fixture.doc, { scope: 'file' }))
  expect(all.map(result => [result.pageId, result.type, result.id])).toEqual([
    [fixture.pageId, 'group', fixture.groupId],
    [fixture.pageId, 'text', fixture.textId],
    [fixture.otherPageId, 'text', fixture.otherTextId],
  ])
  expect(layerFindResults(fixture.doc, options(fixture.doc, { scope: 'page', pageId: fixture.otherPageId })).map(result => result.id)).toEqual([fixture.otherTextId])
})

test('freeform siblings use panel order, and text copy matches without a matching name', () => {
  const doc = blank('Order'), frame = node('frame'), back = node('text'), front = node('text'), label = node('text')
  back.name = 'Alpha'; back.text = 'Alpha'
  front.name = 'Alpha'; front.text = 'Alpha'
  label.name = 'Label'; label.text = 'Top Performance'
  frame.children = [back.id, front.id, label.id]
  doc.nodes[frame.id] = frame; doc.nodes[back.id] = back; doc.nodes[front.id] = front; doc.nodes[label.id] = label
  doc.pages[0].children = [frame.id]
  const found = layerFindResults(doc, options(doc, { query: 'Alpha' }))
  expect(found.map(result => result.id)).toEqual([front.id, back.id])
  const copy = layerFindResults(doc, options(doc))
  expect(copy.map(result => [result.type, result.id, result.name])).toEqual([['text', label.id, 'Label']])
  expect(doc.nodes[label.id]).toBe(label)
})

test('match case, whole words, and type filters classify without copying the document', () => {
  const doc = blank('Filters')
  const group = node('group'); group.name = 'Top Performance'
  const text = node('text'); text.name = 'Top Performance'; text.text = 'Top Performance'
  const lower = node('text'); lower.name = 'top performance'; lower.text = 'top performance'
  const glued = node('text'); glued.name = 'TopPerformance'; glued.text = 'TopPerformance'
  const shape = node('rectangle'); shape.name = 'Top Performance'
  const image = node('rectangle'); image.name = 'Top Performance'; image.fills = [{ ...paint(), kind: 'image' }]
  const component = node('frame'); component.name = 'Top Performance'; component.component = { variants: {}, properties: {} }
  const instance = node('frame'); instance.name = 'Top Performance'
  instance.instance = { componentId: component.id, overrides: {}, propertyValues: {} }
  const hidden = node('group'); hidden.name = 'Top Performance'; hidden.visible = false
  for (const item of [group, text, lower, glued, shape, image, component, instance, hidden]) doc.nodes[item.id] = item
  doc.pages[0].children = [group.id, text.id, lower.id, glued.id, shape.id, image.id, component.id, instance.id, hidden.id]
  const all = layerFindResults(doc, options(doc))
  expect(all.map(result => result.id)).toEqual([hidden.id, instance.id, component.id, image.id, shape.id, lower.id, text.id, group.id])
  expect(all.map(result => result.type)).toEqual(['group', 'instance', 'component', 'image', 'shape', 'text', 'text', 'group'])
  expect(all.map(result => result.id)).not.toContain(glued.id)
  expect(layerFindResults(doc, options(doc, { matchCase: true })).map(result => result.id)).not.toContain(lower.id)
  expect(layerFindResults(doc, options(doc, { matchCase: true })).map(result => result.id)).toContain(text.id)
  expect(layerFindResults(doc, options(doc, { query: 'top performance', matchCase: true })).map(result => result.id)).toEqual([lower.id])
  expect(layerFindResults(doc, options(doc, { query: 'Perf' })).map(result => result.id)).toContain(text.id)
  expect(layerFindResults(doc, options(doc, { query: 'Perf', wholeWords: true }))).toEqual([])
  expect(layerFindResults(doc, options(doc, { query: 'Top', wholeWords: true })).map(result => result.id)).toEqual([hidden.id, instance.id, component.id, image.id, shape.id, lower.id, text.id, group.id])
  expect(layerFindResults(doc, options(doc, { query: 'Top', wholeWords: true })).map(result => result.id)).not.toContain(glued.id)
  expect(layerFindResults(doc, options(doc, { types: new Set(['text']) })).map(result => result.id)).toEqual([lower.id, text.id])
  expect(layerFindResults(doc, options(doc, { types: new Set(['group']) })).map(result => result.id)).toEqual([hidden.id, group.id])
  expect(layerFindType(image)).toBe('image')
  expect(layerFindType(shape)).toBe('shape')
  expect(doc.nodes[text.id]).toBe(text)
})

test('next and previous locate the page and layer without writing history', () => {
  const fixture = topPerformanceFindDocument()
  const editor = editorFor(fixture.doc)
  editor.select([fixture.frameId])
  const before = editor.state.doc
  const version = editor.state.version
  const page = layerFindResults(fixture.doc, options(fixture.doc))
  expect(adjacentLayerFindResult(page, null, 1)?.id).toBe(fixture.groupId)
  expect(adjacentLayerFindResult(page, null, -1)?.id).toBe(fixture.textId)
  expect(locateLayerFindResult(editor, page[0])).toBe(true)
  expect(editor.state.selection).toEqual([fixture.groupId])
  expect(editor.state.page).toBe(fixture.pageId)
  expect(locateLayerFindResult(editor, page[1])).toBe(true)
  expect(editor.state.selection).toEqual([fixture.textId])
  expect(adjacentLayerFindResult(page, { id: fixture.groupId, pageId: fixture.pageId }, -1)).toEqual(page[1])
  expect(adjacentLayerFindResult(page, page[1], 1)).toEqual(page[0])
  expect(adjacentLayerFindResult([], null, 1)).toBeNull()
  const all = layerFindResults(fixture.doc, options(fixture.doc, { scope: 'file' }))
  expect(locateLayerFindResult(editor, all[2])).toBe(true)
  expect(editor.state.page).toBe(fixture.otherPageId)
  expect(editor.state.selection).toEqual([fixture.otherTextId])
  expect(editor.revealSnapshot()).toMatchObject({ pageId: fixture.otherPageId, ids: [fixture.otherTextId] })
  expect(editor.state.doc).toBe(before)
  expect(editor.state.version).toBe(version)
  expect(editor.canUndo).toBe(false)
  expect(editor.canRedo).toBe(false)
  editor.set({ page: fixture.pageId, selection: [fixture.frameId] })
  editor.update([fixture.frameId], { name: 'Renamed dashboard' }, '重命名图层')
  const renamed = editor.state.doc
  const renamedVersion = editor.state.version
  expect(editor.canUndo).toBe(true)
  expect(locateLayerFindResult(editor, all[2])).toBe(true)
  expect(editor.state.page).toBe(fixture.otherPageId)
  expect(editor.state.selection).toEqual([fixture.otherTextId])
  expect(editor.state.doc).toBe(renamed)
  expect(editor.state.version).toBe(renamedVersion)
  expect(editor.canUndo).toBe(true)
  editor.undo()
  expect(editor.state.doc.nodes[fixture.frameId].name).toBe('01_Dashboard')
  expect(editor.state.page).toBe(fixture.pageId)
  expect(editor.state.selection).toEqual([fixture.frameId])
  expect(editor.canUndo).toBe(false)
  expect(locateLayerFindResult(editor, { ...all[2], id: 'missing' })).toBe(false)
  expect(editor.state.selection).toEqual([fixture.frameId])
})

test('desktop figma Mod+F opens find and does not edit; browser, sketch, text, and layout chords do not', async () => {
  const fixture = topPerformanceFindDocument()
  const editor = editorFor(fixture.doc)
  editor.select([fixture.frameId])
  const before = editor.state.doc
  expect(resolveShortcut(key('f', { metaKey: true }), desktop)?.command).toBe('open-layer-find')
  expect(resolveShortcut(key('f', { ctrlKey: true }), { profile: 'figma-like', platform: 'linux', desktop: true })?.command).toBe('open-layer-find')
  expect(resolveShortcut(key('f', { metaKey: true }), { ...desktop, desktop: false })).toBeNull()
  expect(resolveShortcut(key('f', { ctrlKey: true }), { profile: 'figma-like', platform: 'windows', desktop: false })).toBeNull()
  expect(resolveShortcut(key('f', { metaKey: true }), { profile: 'sketch-like', platform: 'mac', desktop: true })?.command).toBe('frame-selection')
  expect(resolveShortcut(key('f', { metaKey: true, altKey: true }), desktop)?.command).toBe('open-layer-find-replace')
  expect(resolveShortcut(key('f', { ctrlKey: true, altKey: true }), { profile: 'figma-like', platform: 'linux', desktop: true })?.command).toBe('open-layer-find-replace')
  expect(resolveShortcut(key('f', { metaKey: true, altKey: true }), { ...desktop, desktop: false })).toBeNull()
  expect(interfaceLayoutFromShortcut({ key: 'f', code: 'KeyF', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false })).toBe('figma')
  const owned = key('f', { metaKey: true, target: { closest: () => ({}) } as unknown as EventTarget })
  expect(await dispatchEditorShortcut(editor, owned, desktop)).toBe(false)
  expect(owned.preventDefault).not.toHaveBeenCalled()
  expect(layerFindSnapshot()).toBe(0)
  expect(await dispatchEditorShortcut(editor, key('f', { metaKey: true }), desktop)).toBe(true)
  const generation = layerFindSnapshot()
  expect(generation).toBeGreaterThan(0)
  const repeated = key('f', { metaKey: true, repeat: true })
  expect(await dispatchEditorShortcut(editor, repeated, desktop)).toBe(true)
  expect(layerFindSnapshot()).toBe(generation)
  expect(layerFindRefocus()).toBe(0)
  expect(await dispatchEditorShortcut(editor, key('f', { metaKey: true }), desktop)).toBe(true)
  expect(layerFindRefocus()).toBe(1)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  expect(editor.state.tool).toBe('select')
  closeLayerFind()
  const replace = key('f', { metaKey: true, altKey: true })
  expect(await dispatchEditorShortcut(editor, replace, desktop)).toBe(true)
  expect(layerFindSnapshot()).toBeGreaterThan(0)
  expect(layerFindMode()).toBe('replace')
  expect(editor.state.doc).toBe(before); expect(editor.canUndo).toBe(false)
  closeLayerFind()
  editor.begin('pointer gesture')
  expect(await dispatchEditorShortcut(editor, key('f', { metaKey: true }), desktop)).toBe(true)
  expect(layerFindSnapshot()).toBe(0)
  expect(editor.state.doc).toBe(before)
  editor.cancel()
})

test('replace rewrites every text match in one undo and skips locked copy', () => {
  const fixture = topPerformanceFindDocument()
  fixture.doc.nodes[fixture.textId].text = 'Top and Top'
  fixture.doc.nodes[fixture.textId].textRuns = [{ start: 0, end: 11, color: '#ff00aa' }]
  fixture.doc.nodes[fixture.otherTextId].locked = true
  const editor = editorFor(fixture.doc)
  const pageHits = layerFindResults(fixture.doc, options(fixture.doc, { query: 'Top', textOnly: true }))
  expect(pageHits.map(hit => hit.id)).toEqual([fixture.textId])
  const changed = replaceLayerFindText(editor, pageHits, 'Top', 'Best', false, false)
  expect(changed).toBe(1)
  expect(editor.state.doc.nodes[fixture.textId].text).toBe('Best and Best')
  expect(editor.state.doc.nodes[fixture.textId].textRuns?.[0]).toMatchObject({ start: 0, color: '#ff00aa' })
  expect(editor.state.doc.nodes[fixture.otherTextId].text).toBe('Top Performance')
  const fileHits = layerFindResults(editor.state.doc, options(fixture.doc, { query: 'Top', scope: 'file', textOnly: true }))
  expect(fileHits.map(hit => hit.id)).toEqual([fixture.otherTextId])
  editor.undo()
  expect(editor.state.doc.nodes[fixture.textId].text).toBe('Top and Top')
  expect(editor.canUndo).toBe(false)
  expect(replaceLayerFindText(editor, pageHits, 'Top', 'Best', false, false, 'one')).toBe(1)
  expect(editor.state.doc.nodes[fixture.textId].text).toBe('Best and Top')
  editor.undo()
  const locked = replaceLayerFindText(editor, [{ id: fixture.otherTextId }], 'Top', 'Best', false, false)
  expect(locked).toBe(0)
  expect(editor.state.doc.nodes[fixture.otherTextId].text).toBe('Top Performance')
  expect(editor.canUndo).toBe(false)
})

test('read-only library closure follows transitive instance owners and terminates on cycles', () => {
  const doc = blank('Library closure')
  doc.schemaVersion = 4
  const libId = '11111111-1111-4111-8111-111111111111'
  const libPage = { id: uid(), name: 'Library page', background: '#ffffff', children: [] as string[] }
  doc.pages.push(libPage)
  const fromNodeMap = node('text'); fromNodeMap.name = 'Master'; fromNodeMap.text = 'Needle'
  const fromComponentIds = node('frame'); fromComponentIds.name = 'Master frame'
  const hop1 = node('text'); hop1.name = 'Hop 1'; hop1.text = 'Needle'
  hop1.instanceOrigin = { owner: fromNodeMap.id, key: 'a', source: libId }
  const hop2 = node('frame'); hop2.name = 'Hop 2'
  hop2.instanceOrigin = { owner: hop1.id, key: 'b', source: libId }
  const hop3 = node('text'); hop3.name = 'Hop 3'; hop3.text = 'Needle'
  hop3.instanceOrigin = { owner: hop2.id, key: 'c', source: libId }
  // Reachable owner cycle: the componentIds seed points back into the hop chain.
  fromComponentIds.instanceOrigin = { owner: hop3.id, key: 'd', source: libId }
  // Unreachable cycle and dangling owner must stay out of the closure.
  const cycleA = node('text'); const cycleB = node('text')
  cycleA.instanceOrigin = { owner: cycleB.id, key: 'ca', source: libId }
  cycleB.instanceOrigin = { owner: cycleA.id, key: 'cb', source: libId }
  const orphan = node('text')
  orphan.instanceOrigin = { owner: 'missing-owner', key: 'x', source: libId }
  const free = node('text'); free.name = 'Free'
  for (const item of [fromNodeMap, fromComponentIds, hop1, hop2, hop3, cycleA, cycleB, orphan, free]) doc.nodes[item.id] = item
  doc.designSystem = emptySystem()
  doc.designSystem.libraries[libId] = {
    name: 'Library', version: 1, digest: 'd',
    componentIds: [fromComponentIds.id],
    nodeMap: { [fromNodeMap.id]: fromNodeMap.id },
    pageId: libPage.id,
  }
  const exclusions = layerFindExclusions(doc)
  expect([...exclusions.readOnlyLibraryNodes].sort()).toEqual(
    [fromNodeMap.id, fromComponentIds.id, hop1.id, hop2.id, hop3.id].sort(),
  )
  expect([...exclusions.hiddenPageIds]).toEqual([libPage.id])
  expect(exclusions.readOnlyLibraryNodes.has(cycleA.id)).toBe(false)
  expect(exclusions.readOnlyLibraryNodes.has(orphan.id)).toBe(false)
  expect(exclusions.readOnlyLibraryNodes.has(free.id)).toBe(false)
  const plain = blank('No library')
  expect(layerFindExclusions(plain).readOnlyLibraryNodes.size).toBe(0)
  expect(layerFindExclusions(plain).hiddenPageIds.size).toBe(0)
})

test('find exclusions combine hidden pages, portable library closure and cached replace checks', () => {
  const doc = blank('Find exclusions')
  doc.schemaVersion = 4
  const visible = doc.pages[0]
  const internal = { id: uid(), name: 'Internal', background: '#ffffff', children: [] as string[] }
  const auxiliary = { id: uid(), name: 'Auxiliary', background: '#ffffff', children: [] as string[] }
  const libraryPage = { id: uid(), name: 'Library', background: '#ffffff', children: [] as string[] }
  doc.pages.push(internal, auxiliary, libraryPage)
  const libraryNode = node('text'); libraryNode.name = 'Library text'; libraryNode.text = 'Needle'
  const derived = node('text'); derived.name = 'Derived text'; derived.text = 'Needle'
  derived.instanceOrigin = { owner: libraryNode.id, key: 'derived', source: 'lib' }
  const userText = node('text'); userText.name = 'User text'; userText.text = 'Needle'
  const lockedText = node('text'); lockedText.name = 'Locked text'; lockedText.text = 'Needle'; lockedText.locked = true
  const hiddenText = node('text'); hiddenText.name = 'Hidden text'; hiddenText.text = 'Needle'
  const shape = node('rectangle'); shape.name = 'Needle shape'
  doc.nodes = {
    [libraryNode.id]: libraryNode, [derived.id]: derived, [userText.id]: userText,
    [lockedText.id]: lockedText, [hiddenText.id]: hiddenText, [shape.id]: shape,
  }
  visible.children = [userText.id, libraryNode.id, derived.id, lockedText.id, shape.id]
  internal.children = [hiddenText.id]
  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = {
    figDocument: { source: 'figma', internalPages: [internal.id] },
    sketchAuxiliaryPages: { [auxiliary.id]: auxiliary.name },
  }
  doc.designSystem.libraries.lib = {
    name: 'Library', version: 1, digest: 'd', componentIds: [],
    nodeMap: { [libraryNode.id]: libraryNode.id }, pageId: libraryPage.id,
  }
  const exclusions = layerFindExclusions(doc)
  expect([...exclusions.hiddenPageIds].sort()).toEqual([internal.id, auxiliary.id, libraryPage.id].sort())
  expect([...exclusions.readOnlyLibraryNodes].sort()).toEqual([libraryNode.id, derived.id].sort())
  const parents = allParents(doc)
  const cached = Object.keys(doc.nodes).map(id => canReplaceLayerFindTarget(doc, id, parents, exclusions))
  const uncached = Object.keys(doc.nodes).map(id => canReplaceLayerFindTarget(doc, id, parents))
  expect(cached).toEqual(uncached)
  expect(canReplaceLayerFindTarget(doc, userText.id, parents, exclusions)).toBe(true)
  expect(canReplaceLayerFindTarget(doc, libraryNode.id, parents, exclusions)).toBe(false)
  expect(canReplaceLayerFindTarget(doc, derived.id, parents, exclusions)).toBe(false)
  expect(canReplaceLayerFindTarget(doc, hiddenText.id, parents, exclusions)).toBe(false)
  expect(canReplaceLayerFindTarget(doc, lockedText.id, parents, exclusions)).toBe(false)
  expect(canReplaceLayerFindTarget(doc, shape.id, parents, exclusions)).toBe(false)
  expect(layerFindResults(doc, options(doc, { query: 'Needle', scope: 'file' })).map(result => result.id))
    .toEqual([shape.id, lockedText.id, userText.id])
})

test('replace detaches text variables, updates auto layer titles, and reports same-text no-ops as editable', () => {
  const fixture = topPerformanceFindDocument()
  fixture.doc.schemaVersion = 4
  fixture.doc.nodes[fixture.textId].bindings = { text: 'label' }
  fixture.doc.designSystem = emptySystem()
  fixture.doc.designSystem.collections.c = { name: 'C', modes: ['Mode 1'], defaultMode: 'Mode 1' }
  fixture.doc.designSystem.variables.label = {
    name: 'Label', collection: 'c', kind: 'string', values: { 'Mode 1': 'Top Performance' },
  }
  fixture.doc.nodes[fixture.otherTextId].text = 'top performance'
  fixture.doc.nodes[fixture.otherTextId].name = 'top performance'
  const editor = editorFor(fixture.doc)
  const outcome = replaceLayerFindTextDetailed(
    editor, [{ id: fixture.textId }], 'Top Performance', 'Best', false, false, 'one',
  )
  expect(outcome).toMatchObject({ changed: 1, editable: 1 })
  expect(editor.state.doc.nodes[fixture.textId].text).toBe('Best')
  expect(editor.state.doc.nodes[fixture.textId].name).toBe('Best')
  expect(editor.state.doc.nodes[fixture.textId].bindings?.text).toBeUndefined()

  // Same text under case-insensitive matching changes nothing but is not locked.
  const noop = replaceLayerFindTextDetailed(
    editor, [{ id: fixture.otherTextId }], 'TOP', 'top', false, false, 'one',
  )
  expect(noop).toEqual({ changed: 0, editable: 1 })
  expect(editor.state.doc.nodes[fixture.otherTextId].text).toBe('top performance')
  const locked = replaceLayerFindTextDetailed(
    editor, [{ id: 'missing' }], 'Top', 'Best', false, false, 'one',
  )
  expect(locked).toEqual({ changed: 0, editable: 0 })
})

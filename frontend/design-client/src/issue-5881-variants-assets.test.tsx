// @vitest-environment jsdom
// Issue #5881: Sketch component variants, assets view, color variable assets
// entry, one-click override reset, component page reuse and English text naming.
import { act, createRef, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ComponentPanel } from './ComponentPanel'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { emptySystem, installLibrary, prepareSketchLibrary } from './design-system'
import { assetLink, unlinkAsset } from './sketch-library-links'
import { insertInstance, stampKeys } from './components'
import { interfacePreference } from './interface-preference'
import { Inspector } from './Inspector'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { PendingEditContext } from './pending-edit-context'
import { blank, defaultTextStyle, node, paint, uid, type DesignDocument } from './model'
import { querySelection } from './selection-queries'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchLibraryActions } from './SketchLibraryActions'
import { requestOpenAssetInView, subscribeOpenAssetInView } from './sketch-text-style'
import { sketchAssetComponentId, sketchSymbolItems, variantMembers, variantOwner } from './sketch-variants'
import { updateTextLayerTitle } from './text'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const editors: Editor[] = []
const mounted: Array<{ root: Root; host: HTMLElement }> = []

beforeEach(() => {
  document.body.replaceChildren()
  interfacePreference.reset()
})

afterEach(async () => {
  for (const { root, host } of mounted.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  act(() => { root.render(element) })
  return host
}

function variantDoc() {
  const doc = blank('Variants')
  doc.schemaVersion = 38
  const set = node('section', 0, 0, 260, 80)
  set.name = 'BtnPrimary'
  set.componentSet = true
  set.fills = []
  const first = node('frame', 0, 0, 100, 40)
  first.name = 'Value 1'
  first.component = { variants: { 'Property 1': 'Value 1' }, properties: {} }
  const second = node('frame', 120, 0, 100, 40)
  second.name = 'Value 2'
  second.component = { variants: { 'Property 1': 'Value 2' }, properties: {} }
  set.children = [first.id, second.id]
  doc.nodes = { [set.id]: set, [first.id]: first, [second.id]: second }
  doc.pages[0].children = [set.id]
  stampKeys(doc, set.id)
  return { doc, set, first, second }
}

test('variant sets render as one editable assets card without a fake folder', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, set, first, second } = variantDoc()
  const editor = editorFor(doc)
  expect(sketchSymbolItems(editor.authoredDocument).map(item => item.name)).toEqual(['BtnPrimary'])
  expect(sketchAssetComponentId(editor.authoredDocument, second.id)).toBe(first.id)
  expect(sketchAssetComponentId(editor.authoredDocument, set.id)).toBe(first.id)
  const host = mount(
    <SketchComponentsView
      document={editor.authoredDocument}
      editor={editor}
      category="symbols"
      onCategory={() => {}}
      searchField={createRef<HTMLInputElement>()}
      onInsert={() => {}}
    />,
  )
  const cards = [...host.querySelectorAll<HTMLButtonElement>('.asset-select')]
  expect(cards).toHaveLength(1)
  expect(cards[0].getAttribute('aria-label')).toBe('BtnPrimary')
  const folders = [...host.querySelectorAll<HTMLButtonElement>('.asset-folder')]
    .map(button => button.textContent?.trim())
  expect(folders).not.toContain('BtnPrimary')
  await act(async () => { cards[0].click() })
  expect(host.textContent).not.toContain('只读资源')
  expect(host.querySelector<HTMLInputElement>('input[aria-label="资源名称"]')?.disabled).toBe(false)
})

test('cross-document paste imports a nested variant set and reuses the existing components page', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc: sourceDoc, set, second } = variantDoc()
  const inner = node('section', 0, 0, 260, 80)
  inner.name = 'States'
  inner.fills = []
  const { children: _children, ...setWithoutChildren } = set
  const nestedSet = { ...setWithoutChildren, children: [inner.id] }
  inner.children = [second.id, set.children[0]]
  sourceDoc.nodes[set.id] = nestedSet
  sourceDoc.nodes[inner.id] = inner
  const source = editorFor(sourceDoc)
  const sourceInstance = source.insertComponent(second.id, { x: 320, y: 40 })
  source.select([sourceInstance])
  const packet = source.exportClipboard()
  if (!packet) throw new Error('Expected clipboard packet')

  const targetDoc = blank('Target')
  targetDoc.schemaVersion = 38
  const symbols = { id: uid(), name: 'Symbols', background: '#ffffff', children: [] as string[] }
  targetDoc.pages.push(symbols)
  const target = editorFor(targetDoc)
  target.importClipboard(packet)
  target.pasteToSelection()
  const pasted = target.authoredDocument.nodes[target.state.selection[0]]
  expect(pasted.instance).toBeTruthy()
  const componentId = pasted.instance!.componentId
  const pastedSet = variantOwner(target.authoredDocument, componentId)
  expect(pastedSet?.componentSet).toBe(true)
  expect(pastedSet?.name).toBe('BtnPrimary')
  expect(variantMembers(target.authoredDocument, pastedSet!).length).toBeGreaterThan(1)
  const targetSymbols = target.authoredDocument.pages.filter(page => page.name === 'Symbols')
  expect(targetSymbols).toHaveLength(1)
  expect(targetSymbols[0].children).toContain(pastedSet!.id)
  expect(target.authoredDocument.pages.some(page => page.name === '组件资源')).toBe(false)

  const freshDoc = blank('Fresh')
  freshDoc.schemaVersion = 38
  const fresh = editorFor(freshDoc)
  fresh.importClipboard(packet)
  fresh.pasteToSelection()
  expect(fresh.authoredDocument.pages.some(page => page.name === 'Components')).toBe(true)
  expect(fresh.authoredDocument.pages.some(page => page.name === '组件资源')).toBe(false)
})

test('unlinking a library symbol reuses an existing Symbols page', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const libraryDoc = blank('Library')
  libraryDoc.id = uid()
  libraryDoc.schemaVersion = 38
  libraryDoc.designSystem = emptySystem()
  const master = node('frame', 0, 0, 120, 60)
  master.name = 'Card'
  master.component = { variants: {}, properties: {} }
  libraryDoc.nodes[master.id] = master
  libraryDoc.pages[0].children = [master.id]
  stampKeys(libraryDoc, master.id)
  const release = await prepareSketchLibrary(libraryDoc, blank('consumer'))
  const consumer = blank('Consumer')
  consumer.schemaVersion = 38
  consumer.pages.push({ id: uid(), name: 'Symbols', background: '#ffffff', children: [] })
  installLibrary(consumer, release)
  const editor = editorFor(consumer)
  const local = editor.authoredDocument.designSystem!.libraries[release.id].nodeMap[master.id]
  const link = assetLink(editor.authoredDocument, 'symbols', local)
  if (!link) throw new Error('Expected library link')
  expect(unlinkAsset(editor, editor.authoredDocument, link)).toBe(local)
  const doc = editor.authoredDocument
  expect(doc.pages.find(page => page.name === 'Symbols')?.children).toContain(local)
  expect(doc.pages.filter(page => page.name === '组件')).toHaveLength(0)
})

test('Open in Assets View supports bound color variables and component variant sets', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Colors')
  doc.schemaVersion = 38
  const system = (doc.designSystem = emptySystem())
  system.collections.brand = { name: 'Brand', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.brand = 'Default'
  system.variables.accent = { name: 'Accent', kind: 'color', collection: 'brand', values: { Default: '#3366ff' } }
  const rect = node('rectangle', 0, 0, 40, 40)
  rect.fills = [paint('#3366ff')]
  rect.bindings = { 'fills.0.color': 'accent' }
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = editorFor(doc)
  const opened: Array<{ category: string; assetId: string }> = []
  const unsubscribe = subscribeOpenAssetInView(request => opened.push(request))
  try {
    editor.select([rect.id])
    await act(async () => { await dispatchEditorCommand(editor, 'sketch-style-open-assets') })
    expect(opened).toMatchObject([{ category: 'color', assetId: 'accent' }])
    expect(requestOpenAssetInView('color', 'accent')).toBe(true)
    expect(opened).toHaveLength(2)
  } finally {
    unsubscribe()
  }
})

test('single instance, graphics-only override section and multi-selection reset overrides in one click', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Reset')
  doc.schemaVersion = 38
  const master = node('frame', 0, 0, 100, 40)
  master.name = 'Pure Graphic'
  master.component = { variants: {}, properties: {} }
  master.children = []
  doc.nodes[master.id] = master
  doc.pages[0].children = [master.id]
  const editor = editorFor(doc)
  const first = editor.insertComponent(master.id, { x: 200, y: 0 })
  const second = editor.insertComponent(master.id, { x: 320, y: 0 })
  editor.change('size overrides', draft => {
    for (const id of [first, second]) {
      draft.nodes[id].width = 160
      draft.nodes[id].instance!.overrides = { $root: { width: 160 } }
    }
  })
  editor.select([first])

  const actions = mount(
    <PendingEditContext.Provider value={editor}>
      <SketchLibraryActions editor={editor} category="symbols" id={master.id} instance={first} />
    </PendingEditContext.Provider>,
  )
  const direct = actions.querySelector<HTMLButtonElement>('[data-testid="sketch-instance-reset-overrides"]')
  expect(direct).not.toBeNull()
  expect(direct!.disabled).toBe(false)
  await act(async () => { direct!.click() })
  expect(editor.state.doc.nodes[first].instance!.overrides).toEqual({})

  const panelHost = mount(
    <PendingEditContext.Provider value={editor}>
      <ComponentPanel editor={editor} node={editor.state.doc.nodes[second]} ids={[second]} />
    </PendingEditContext.Provider>,
  )
  expect(panelHost.querySelector('[data-testid="sketch-symbol-overrides"]')).not.toBeNull()
  const panelReset = panelHost.querySelector<HTMLButtonElement>('[data-testid="sketch-reset-overrides"]')
  expect(panelReset).not.toBeNull()
  await act(async () => { panelReset!.click() })
  expect(editor.state.doc.nodes[second].instance!.overrides).toEqual({})

  editor.change('restore overrides', draft => {
    for (const id of [first, second]) draft.nodes[id].instance!.overrides = { $root: { width: 160 } }
  })
  editor.select([first, second])
  const multiHost = mount(
    <PendingEditContext.Provider value={editor}>
      <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[first], editor.state.doc.nodes[second]]} />
    </PendingEditContext.Provider>,
  )
  const multiReset = multiHost.querySelector<HTMLButtonElement>('[data-testid="multi-reset-overrides"]')
  expect(multiReset).not.toBeNull()
  expect(multiReset!.disabled).toBe(false)
  await act(async () => { multiReset!.click() })
  expect(editor.state.doc.nodes[first].instance!.overrides).toEqual({})
  expect(editor.state.doc.nodes[second].instance!.overrides).toEqual({})
  editor.undo()
  expect(editor.state.doc.nodes[first].instance!.overrides).toEqual({ $root: { width: 160 } })
  expect(editor.state.doc.nodes[second].instance!.overrides).toEqual({ $root: { width: 160 } })

  editor.select([first])
  const singleHost = mount(
    <PendingEditContext.Provider value={editor}>
      <Inspector editor={editor} />
    </PendingEditContext.Provider>,
  )
  const titleReset = singleHost.querySelector<HTMLButtonElement>('[data-testid="sketch-title-reset-overrides"]')
  expect(titleReset).not.toBeNull()
  expect(titleReset!.disabled).toBe(false)
})

test('English new text layers auto-sync their name and match text style on Select Matching', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Text')
  doc.schemaVersion = 38
  const frameA = node('frame', 0, 0, 160, 100)
  const frameB = node('frame', 200, 0, 160, 100)
  const first = node('text', 10, 10, 120, 24)
  first.name = 'Text'
  first.text = ''
  first.textStyle = defaultTextStyle()
  const second = node('text', 10, 10, 120, 24)
  second.name = 'Other'
  second.text = 'Other'
  second.textStyle = defaultTextStyle()
  frameA.children = [first.id]
  frameB.children = [second.id]
  doc.nodes = {
    [frameA.id]: frameA, [frameB.id]: frameB, [first.id]: first, [second.id]: second,
  }
  doc.pages[0].children = [frameA.id, frameB.id]
  updateTextLayerTitle(first, 'Hello\nSecond line')
  first.text = 'Hello\nSecond line'
  expect(first.name).toBe('Hello')
  const editor = editorFor(doc)
  editor.select([first.id])
  expect(querySelection(editor.state.doc, editor.state.page, [first.id], 'matching', 'sketch')).toEqual([first.id, second.id])
})

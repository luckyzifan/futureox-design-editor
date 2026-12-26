// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, defaultTextStyle, node, paint, uid } from './model'
import { emptySystem, installLibrary, publishLibrary } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { PendingEditContext } from './pending-edit-context'
import { SketchLayerStyle } from './SketchLayerStyle'
import { SketchMultiLayerStylePicker, SketchMultiTextStylePicker } from './SketchMultiLayerStylePicker'
import { SketchComponentsView } from './SketchComponentsView'
import { SketchInsertionDialog } from './SketchInsertionDialog'
import { SketchLibrariesManager } from './SketchLibrariesManager'
import { assetLink, bindLibraryActions, unlinkAsset } from './sketch-library-links'
import { SketchLibraryUnlinkBanner } from './SketchLibraryUnlinkBanner'
import { resetSketchLibraryRegistry } from './sketch-library-registry'
import { quickInsertEntries, runCommandSearch } from './command-search'
import { buildAppMenuBarModel } from './app-menu-bar'

let host: HTMLDivElement
let root: Root
const editors: Editor[] = []

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  localStorage.clear()
  resetSketchLibraryRegistry()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  const current = root
  if (current) await act(async () => current.unmount())
  host.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  resetSketchLibraryRegistry()
  localStorage.clear()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function makeEditor(doc = blank('Test')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function render(element: React.ReactNode) {
  await act(async () => { root.render(element) })
  await act(async () => { await Promise.resolve() })
}

describe('#6041 completion — shared styles', () => {
  test('groups styles by document/library and marks modified style with * and italic', async () => {
    const doc = blank('Styles')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    const libId = uid()
    system.libraries[libId] = { name: 'Lib A', version: 1, digest: 'd', componentIds: [], nodeMap: {} }
    system.styles.local = { name: 'Local Style', kind: 'paint', value: [paint('#111111')] }
    system.styles[`${libId}/remote`] = { name: 'Library Style', kind: 'paint', value: [paint('#222222')] }
    const rect = node('rectangle', 0, 0, 40, 40)
    rect.styleRefs = { fills: 'local' }
    rect.sketchLayerStyleOverridden = true
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])
    await render(<PendingEditContext.Provider value={editor}><SketchLayerStyle editor={editor} node={rect} /></PendingEditContext.Provider>)
    const trigger = host.querySelector<HTMLButtonElement>('[data-testid="sketch-layer-style-select"]')!
    expect(trigger.textContent).toContain('Local Style *')
    expect(trigger.querySelector('.menu-select-value')?.getAttribute('style') ?? '').toContain('italic')
    await act(async () => { trigger.click() })
    const groups = [...document.querySelectorAll<HTMLElement>('.menu-select-group')].map(el => el.textContent)
    expect(groups).toEqual(['*This Document*', 'Lib A'])
    const localOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="local"]')!
    expect(localOption.textContent).toBe('Local Style *')
    expect(localOption.style.fontStyle).toBe('italic')
    const libraryOption = document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="' + `${libId}/remote` + '"]')!
    expect(libraryOption.style.fontStyle).toBe('')
  })

  test('library style shows Open in Library and opens the source library', async () => {
    const doc = blank('Library style')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    const libId = uid()
    system.libraries[libId] = { name: 'Lib A', version: 1, digest: 'd', componentIds: [], nodeMap: {} }
    system.styles[`${libId}/remote`] = { name: 'Library Style', kind: 'paint', value: [paint('#222222')] }
    const rect = node('rectangle', 0, 0, 40, 40)
    rect.styleRefs = { fills: `${libId}/remote` }
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = makeEditor(doc)
    editor.select([rect.id])
    const edit = vi.fn()
    const stop = bindLibraryActions(editor, { edit, visit: () => {} })
    try {
      await render(<PendingEditContext.Provider value={editor}><SketchLayerStyle editor={editor} node={rect} /></PendingEditContext.Provider>)
      const button = host.querySelector<HTMLButtonElement>('button[aria-label="Open in Library"]')!
      expect(button).toBeTruthy()
      await act(async () => { button.click() })
      expect(edit).toHaveBeenCalledTimes(1)
      expect(edit.mock.calls[0][0]).toMatchObject({ library: libId, category: 'layer', id: `${libId}/remote` })
    } finally { stop() }
  })

  test('multi-selection style pickers show Mixed and expose Create/Update/Reset actions', async () => {
    const doc = blank('Multi styles')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    system.styles.a = { name: 'Card A', kind: 'paint', value: [paint('#111111')], strokes: [], effects: [] }
    system.styles.b = { name: 'Card B', kind: 'paint', value: [paint('#222222')], strokes: [], effects: [] }
    system.styles.t1 = { name: 'Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 16 } }
    system.styles.t2 = { name: 'Title', kind: 'text', value: { ...defaultTextStyle(), fontSize: 24 } }
    const r1 = node('rectangle', 0, 0, 40, 40)
    const r2 = node('rectangle', 50, 0, 40, 40)
    r1.styleRefs = { fills: 'a' }
    r2.styleRefs = { fills: 'b' }
    const t1 = node('text', 0, 50, 80, 20)
    const t2 = node('text', 0, 80, 80, 24)
    t1.kind = 'text'; t2.kind = 'text'
    t1.styleRefs = { textStyle: 't1' }
    t2.styleRefs = { textStyle: 't2' }
    for (const n of [r1, r2, t1, t2]) doc.nodes[n.id] = n
    doc.pages[0].children = [r1.id, r2.id, t1.id, t2.id]
    const editor = makeEditor(doc)
    await render(<PendingEditContext.Provider value={editor}><SketchMultiLayerStylePicker editor={editor} nodes={[r1, r2]} /></PendingEditContext.Provider>)
    const layerTrigger = host.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-layer-style-select"]')!
    expect(layerTrigger.textContent).toContain('Mixed')
    for (const label of ['Create Layer Style', 'Update Layer Style', 'Reset Layer Style']) {
      expect(host.querySelector(`button[aria-label="${label}"]`)).not.toBeNull()
    }
    await render(<PendingEditContext.Provider value={editor}><SketchMultiTextStylePicker editor={editor} nodes={[t1, t2]} /></PendingEditContext.Provider>)
    expect(host.querySelector<HTMLButtonElement>('[data-testid="multi-sketch-text-style-select"]')?.textContent).toContain('Mixed')
    for (const label of ['Create Text Style', 'Update Text Style', 'Reset Text Style']) {
      expect(host.querySelector(`button[aria-label="${label}"]`)).not.toBeNull()
    }
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Create Text Style"]')!.click() })
    const input = host.querySelector<HTMLInputElement>('input[aria-label="Text style name"]')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(input, 'Shared Body')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { host.querySelector<HTMLFormElement>('form.sketch-layer-style-create')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(Object.values(editor.authoredDocument.designSystem?.styles ?? {}).some(style => style.name === 'Shared Body' && style.kind === 'text')).toBe(true)
  })

  test('multi layer style Update and Reset operate on shared style', async () => {
    const doc = blank('Multi update')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    system.styles.card = { name: 'Card', kind: 'paint', value: [paint('#111111')], strokes: [], effects: [] }
    const r1 = node('rectangle', 0, 0, 40, 40)
    const r2 = node('rectangle', 50, 0, 40, 40)
    r1.styleRefs = { fills: 'card' }; r2.styleRefs = { fills: 'card' }
    r1.fills = [paint('#111111')]; r2.fills = [paint('#111111')]
    r1.sketchLayerStyleOverridden = true
    r1.fills = [paint('#ff0000')]
    doc.nodes[r1.id] = r1; doc.nodes[r2.id] = r2
    doc.pages[0].children = [r1.id, r2.id]
    const editor = makeEditor(doc)
    await render(<PendingEditContext.Provider value={editor}><SketchMultiLayerStylePicker editor={editor} nodes={[r1, r2]} /></PendingEditContext.Provider>)
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Update Layer Style"]')!.click() })
    expect((editor.authoredDocument.designSystem?.styles.card.value as { color: string }[])[0].color).toBe('#ff0000')
    expect(editor.authoredDocument.nodes[r2.id].fills[0].color).toBe('#ff0000')
    editor.update([r1.id], n => { n.sketchLayerStyleOverridden = true; n.fills = [paint('#00ff00')] }, 'override')
    await act(async () => { root.render(<PendingEditContext.Provider value={editor}><SketchMultiLayerStylePicker editor={editor} nodes={[editor.state.doc.nodes[r1.id], editor.state.doc.nodes[r2.id]]} /></PendingEditContext.Provider>) })
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Reset Layer Style"]')!.click() })
    expect(editor.authoredDocument.nodes[r1.id].fills[0].color).toBe('#ff0000')
    expect(editor.authoredDocument.nodes[r1.id].sketchLayerStyleOverridden).toBeUndefined()
  })

  test('command bar inserts shared styles from empty selection and Layer/Insert menus expose new commands', async () => {
    const doc = blank('Insert style')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    system.styles.card = { name: 'Card', kind: 'paint', value: [paint('#123456')], strokes: [], effects: [] }
    const editor = makeEditor(doc)
    const context = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
    const entry = quickInsertEntries(editor, 'en').find(item => item.id === 'apply-style-card')!
    expect(entry.disabled).toBe(false)
    await runCommandSearch(editor, entry, context)
    const inserted = Object.values(editor.authoredDocument.nodes).find(n => n.styleRefs?.fills === 'card')
    expect(inserted).toBeTruthy()
    expect(inserted?.fills[0].color).toBe('#123456')
    const layerMenu = buildAppMenuBarModel('sketch').find(menu => menu.id === 'layer')!
    expect(layerMenu.items.flatMap(item => item.type === 'command' ? [item.command] : [])).toContain('sketch-style-rename')
    const insertMenu = buildAppMenuBarModel('sketch').find(menu => menu.id === 'insert')!
    const insertCommands = insertMenu.items.flatMap(item => item.type === 'command' ? [item.command] : [])
    expect(insertCommands).toContain('sketch-insert-text-style')
    expect(insertCommands).toContain('sketch-insert-layer-style')
  })

  test('Assets View supports shift multi-select insertion', async () => {
    const doc = blank('Multi assets')
    doc.schemaVersion = 38
    const a = node('frame', 0, 0, 80, 40); a.name = 'Alpha'; a.component = { variants: {}, properties: {} }
    const b = node('frame', 100, 0, 80, 40); b.name = 'Beta'; b.component = { variants: {}, properties: {} }
    doc.nodes[a.id] = a; doc.nodes[b.id] = b
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    const onInsert = vi.fn()
    const onInsertMany = vi.fn()
    await render(<SketchComponentsView document={doc} editor={editor} category="symbols" onCategory={() => {}} searchField={{ current: null }}
      onInsert={onInsert} onInsertMany={onInsertMany} />)
    const cards = [...host.querySelectorAll<HTMLButtonElement>('.asset-select')]
    expect(cards).toHaveLength(2)
    await act(async () => { cards[0].click() })
    await act(async () => { cards[1].dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })) })
    const insert = host.querySelector<HTMLButtonElement>('.asset-place')!
    expect(insert.getAttribute('data-count')).toBe('2')
    await act(async () => { insert.click() })
    expect(onInsertMany).toHaveBeenCalledWith([a.id, b.id])
  })

  test('library manager supports enabled filter, Show in Finder, auto-update toggle and missing recovery warning', async () => {
    const doc = blank('Libraries UI')
    doc.schemaVersion = 38
    const editor = makeEditor(doc)
    const libId = uid()
    const otherId = uid()
    const reveal = vi.fn(async () => ({ status: 'ok' as const }))
    Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
      version: 1,
      revealPickedFile: reveal,
      pickedFileExists: vi.fn(async () => ({ status: 'ok' as const, exists: true })),
    } })
    const { registerSketchLibrary, reloadSketchLibraryRegistryFromStorage } = await import('./sketch-library-registry')
    registerSketchLibrary({ id: libId, name: 'Active Kit', version: 1, digest: 'd1', enabled: true, sourceToken: '11111111-1111-4111-8111-111111111111' })
    registerSketchLibrary({ id: otherId, name: 'Disabled Kit', version: 1, digest: 'd2', enabled: false })
    await render(<SketchLibrariesManager editor={editor} />)
    expect(host.textContent).toContain('Active Kit')
    const showInFinder = host.querySelector<HTMLButtonElement>(`[data-testid="sketch-library-reveal-${libId}"]`)!
    expect(showInFinder.disabled).toBe(false)
    await act(async () => { showInFinder.click() })
    expect(reveal).toHaveBeenCalledWith({ token: '11111111-1111-4111-8111-111111111111' })
    const enabledOnly = host.querySelector<HTMLInputElement>('[data-testid="sketch-libraries-enabled-only"]')!
    await act(async () => { enabledOnly.click() })
    expect(host.textContent).toContain('Active Kit')
    expect(host.textContent).not.toContain('Disabled Kit')
    const auto = host.querySelector<HTMLInputElement>('[data-testid="sketch-libraries-auto-update"]')!
    expect(auto.checked).toBe(true)
    await act(async () => { auto.click() })
    expect(auto.checked).toBe(false)

    const movedId = uid()
    registerSketchLibrary({ id: movedId, name: 'Moved Kit', version: 1, digest: 'd3', enabled: true, file: new File(['x'], 'moved.sketch') })
    reloadSketchLibraryRegistryFromStorage()
    await render(<SketchLibrariesManager editor={editor} />)
    expect(host.querySelector(`[data-testid="sketch-library-missing-${movedId}"]`)?.textContent).toContain('Missing Library')
  })

  test('unlinking a library component across pages shows a jump banner to Components', async () => {
    const libDoc = blank('Move Kit')
    libDoc.id = uid()
    libDoc.schemaVersion = 38
    libDoc.designSystem = emptySystem()
    const master = node('frame', 0, 0, 80, 40)
    master.name = 'Moved Master'
    master.component = { variants: {}, properties: {} }
    libDoc.nodes[master.id] = master
    libDoc.pages[0].children = [master.id]
    const pkg = await publishLibrary(libDoc, 1, true)
    const consumer = blank('Move Consumer')
    consumer.schemaVersion = 38
    installLibrary(consumer, pkg)
    const localMaster = consumer.designSystem?.libraries[pkg.id]?.nodeMap[master.id] ?? ''
    expect(localMaster).toBeTruthy()
    const editor = makeEditor(consumer)
    await render(<><PendingEditContext.Provider value={editor}><div /></PendingEditContext.Provider><SketchLibraryUnlinkBanner editor={editor} /></>)
    const link = assetLink(editor.authoredDocument, 'symbols', localMaster)!
    await act(async () => { expect(unlinkAsset(editor, editor.authoredDocument, link)).toBeTruthy() })
    const banner = host.querySelector<HTMLElement>('[data-testid="sketch-library-unlink-banner"]')!
    expect(banner).not.toBeNull()
    expect(banner.textContent).toContain('Moved Master')
    const targetPage = editor.authoredDocument.pages.find(page => page.name === 'Components')
    expect(targetPage).toBeTruthy()
    expect(targetPage?.children).toContain(localMaster)
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="sketch-library-unlink-go"]')!.click() })
    expect(editor.state.page).toBe(targetPage?.id)
    expect(editor.state.selection).toContain(localMaster)
    expect(host.querySelector('[data-testid="sketch-library-unlink-banner"]')).toBeNull()
  })

  test('dropping a local library file onto Settings > Libraries imports it', async () => {
    const libDoc = blank('Dropped Kit')
    libDoc.id = uid()
    libDoc.schemaVersion = 38
    libDoc.designSystem = emptySystem()
    const pkg = await publishLibrary(libDoc, 1, false)
    const file = new File([JSON.stringify(pkg)], 'dropped.fdlib', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: async () => JSON.stringify(pkg) })
    const doc = blank('Drop target')
    doc.schemaVersion = 38
    const editor = makeEditor(doc)
    await render(<SketchLibrariesManager editor={editor} />)
    const manager = host.querySelector<HTMLElement>('[data-testid="sketch-libraries-manager"]')!
    const event = new Event('drop', { bubbles: true, cancelable: true }) as DragEvent
    Object.defineProperty(event, 'dataTransfer', { configurable: true, value: { files: [file], types: ['Files'] } })
    await act(async () => { manager.dispatchEvent(event) })
    await vi.waitFor(() => {
      expect(editor.authoredDocument.designSystem?.libraries[pkg.id]?.digest).toBe(pkg.digest)
    })
  })

  test('Insert menu layer style picker inserts a styled layer', async () => {
    const doc = blank('Insert layer style')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    system.styles.card = { name: 'Card', kind: 'paint', value: [paint('#abcdef')], strokes: [], effects: [] }
    const editor = makeEditor(doc)
    const anchor = { documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 10, y: 20 }, kind: 'layer' as const }
    await render(<PendingEditContext.Provider value={editor}><SketchInsertionDialog editor={editor} anchor={anchor} onClose={() => {}} /></PendingEditContext.Provider>)
    const option = [...document.querySelectorAll<HTMLButtonElement>('.sketch-asset-picker-list [role="option"]')].find(el => el.textContent?.includes('Card'))!
    await act(async () => { option.click() })
    const submit = document.querySelector<HTMLButtonElement>('.sketch-asset-picker-list')!.closest('section')!.querySelector<HTMLButtonElement>('button[type="submit"]')!
    await act(async () => { submit.click() })
    const inserted = Object.values(editor.authoredDocument.nodes).find(n => n.styleRefs?.fills === 'card')
    expect(inserted).toBeTruthy()
    expect(inserted?.fills[0].color).toBe('#abcdef')
  })

  test.each(['editable', 'read-only', 'protected page'] as const)('#7634 text style picker respects %s and uses the style name', async access => {
    const doc = blank('Insert text style')
    doc.schemaVersion = 38
    const system = doc.designSystem = emptySystem()
    system.styles.heading = { name: 'Hero Heading', kind: 'text', value: defaultTextStyle() }
    if (access === 'protected page') {
      system.sketchContainers = { figDocument: { source: 'figma', internalPages: [doc.pages[0].id] } }
    }
    const editor = makeEditor(doc)
    if (access === 'read-only') editor.setMutationRestriction('Read only')
    const anchor = { documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 10, y: 20 }, kind: 'text' as const }
    await render(<SketchInsertionDialog editor={editor} anchor={anchor} onClose={() => {}} />)
    const option = document.querySelector<HTMLButtonElement>('.sketch-asset-picker-list [role="option"]')!
    const form = option.closest('form')!
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!
    expect(option.textContent).toContain('Hero Heading')
    expect(submit.disabled).toBe(access !== 'editable')
    await act(async () => { form.requestSubmit() })
    const placed = Object.values(editor.authoredDocument.nodes).find(layer => layer.styleRefs?.textStyle === 'heading')
    if (access === 'editable') {
      expect(placed?.name).toBe('Hero Heading')
      expect(placed?.text).toBe('Hero Heading')
    } else {
      expect(placed).toBeUndefined()
      expect(editor.authoredDocument.pages[0].children).toEqual([])
    }
  })
})

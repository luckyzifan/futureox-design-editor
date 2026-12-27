// @vitest-environment jsdom
// Focused #5862 contracts: Check designs native/main menu reachability with
// empty or selected scopes, and Figma Multi-edit variants (Q + toggle button).
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { resolveShortcut, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { bindCheckDesignsRequest } from './check-designs-request'
import { FigmaMainMenuSections } from './FigmaMainMenuSections'
import { buildAppMenuBarModel } from './app-menu-bar'
import { MultiSelectionInspector } from './MultiSelectionInspector'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { multiEditVariantsStatus, toggleMultiEditVariants } from './multi-edit-variants'
import { PendingEditContext } from './pending-edit-context'
import { canvasContextItems, canvasMenuItems } from './canvas-menu-model'
import { commandSearchEntries } from './command-search'

let dom: any
const roots: Root[] = []
const editors: Editor[] = []
const figmaMac: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }

function makeEditor(doc = blank('Issue 5862')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function key(value: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey & { target: EventTarget | null; preventDefault: () => void } {
  return {
    key: value, code: `Key${value.toUpperCase()}`, ctrlKey: false, metaKey: false, altKey: false,
    shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false,
    target: null, preventDefault: vi.fn(), ...overrides,
  }
}

function mount(element: ReactNode) {
  const host = document.createElement('div')
  document.body.append(host)
  const mounted = createRoot(host)
  roots.push(mounted)
  return { host, render: (next: ReactNode = element) => act(async () => { mounted.render(next) }) }
}

function componentSetFixture() {
  const doc = blank('Variants')
  doc.schemaVersion = 39
  const set = node('section', 0, 0, 320, 120)
  set.name = 'Button'
  set.componentSet = true
  const variantA = node('frame', 20, 20, 120, 60)
  variantA.name = 'State=Default'
  variantA.component = { variants: { State: 'Default' }, properties: {} }
  const variantB = node('frame', 180, 20, 120, 60)
  variantB.name = 'State=Hover'
  variantB.component = { variants: { State: 'Hover' }, properties: {} }
  const labelA = node('text', 10, 10, 80, 20)
  labelA.name = 'Label'
  labelA.text = 'Button'
  const labelB = node('text', 10, 10, 80, 20)
  labelB.name = 'Label'
  labelB.text = 'Button'
  const iconA = node('rectangle', 10, 34, 16, 16)
  iconA.name = 'Icon'
  const iconB = node('rectangle', 10, 34, 16, 16)
  iconB.name = 'Icon'
  variantA.children = [labelA.id, iconA.id]
  variantB.children = [labelB.id, iconB.id]
  set.children = [variantA.id, variantB.id]
  for (const item of [set, variantA, variantB, labelA, labelB, iconA, iconB]) doc.nodes[item.id] = item
  doc.pages[0].children = [set.id]
  return { doc, set, variantA, variantB, labelA, labelB, iconA, iconB }
}

function frameFixture() {
  const doc = blank('Frames')
  doc.schemaVersion = 39
  const left = node('frame', 0, 0, 200, 100)
  const right = node('frame', 300, 0, 200, 100)
  const leftLabel = node('text', 16, 16, 100, 20)
  leftLabel.name = 'Title'
  leftLabel.text = 'Title'
  const rightLabel = node('text', 16, 16, 100, 20)
  rightLabel.name = 'Title'
  rightLabel.text = 'Title'
  const leftOther = node('rectangle', 16, 50, 40, 20)
  leftOther.name = 'Other'
  const rightOther = node('rectangle', 16, 50, 40, 20)
  rightOther.name = 'Other'
  left.children = [leftLabel.id, leftOther.id]
  right.children = [rightLabel.id, rightOther.id]
  for (const item of [left, right, leftLabel, rightLabel, leftOther, rightOther]) doc.nodes[item.id] = item
  doc.pages[0].children = [left.id, right.id]
  return { doc, left, right, leftLabel, rightLabel, leftOther, rightOther }
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'CompositionEvent', 'PointerEvent', 'localStorage',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  shortcutPreference.set('figma-like')
})

afterEach(async () => {
  for (const mounted of roots.splice(0)) await act(async () => mounted.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom?.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#5862 Q resolves to Multi-edit variants in Figma Design and stays Lasso in Draw/vector editing', () => {
  expect(resolveShortcut(key('q'), figmaMac)?.command).toBe('toggle-multi-edit-variants')
  expect(resolveShortcut(key('q'), { ...figmaMac, figmaDraw: true })?.command).toBe('set-tool-vector-lasso')
  expect(resolveShortcut(key('q'), { ...figmaMac, vectorEdit: true })?.command).toBe('set-tool-vector-lasso')
  expect(resolveShortcut(key('q'), { ...figmaMac, figmaDev: true })).toBeNull()
  expect(resolveShortcut(key('q'), { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' })).toBeNull()
})

test('#5862 Check designs main menu supports empty selection scanning the current page and selected scope', async () => {
  const { doc, variantA } = componentSetFixture()
  const editor = makeEditor(doc)
  const scopes: Array<{ pageId: string; nodeIds: readonly string[] }> = []
  const unbind = bindCheckDesignsRequest(editor, scope => scopes.push({ pageId: scope.pageId, nodeIds: scope.nodeIds }))
  const { host, render } = mount(<FigmaMainMenuSections editor={editor} locale="en" shortcutContext={figmaMac}
    close={() => {}} openSettings={() => {}} />)
  try {
    await render()
    const button = (command: string) => host.querySelector<HTMLButtonElement>(`[data-menu-command="${command}"]`)
    const check = button('check-designs')!
    expect(check).toBeTruthy()
    expect(check.textContent).toContain('Check designs')
    expect(check.disabled).toBe(false)
    await act(async () => { check.click() })
    expect(scopes.at(-1)).toEqual({ pageId: doc.pages[0].id, nodeIds: [] })

    await act(async () => editor.select([variantA.id]))
    await act(async () => { button('check-designs')!.click() })
    expect(scopes.at(-1)).toEqual({ pageId: doc.pages[0].id, nodeIds: [variantA.id] })
    expect(button('toggle-multi-edit-variants')?.disabled).toBe(false)

    const empty = makeEditor(blank('Empty page'))
    await render(<FigmaMainMenuSections editor={empty} locale="en" shortcutContext={figmaMac}
      close={() => {}} openSettings={() => {}} />)
    expect(host.querySelector<HTMLButtonElement>('[data-menu-command="check-designs"]')?.disabled).toBe(true)
  } finally {
    unbind()
  }
})

test('#5862 Check designs appears in the Figma app menu bar model and selection context menu while keeping empty-canvas lean (#8153)', () => {
  const menus = buildAppMenuBarModel('figma')
  const object = menus.find(menu => menu.id === 'object')!
  const commands = object.items.flatMap(item => item.type === 'command' ? [item.command] : [])
  expect(commands).toContain('check-designs')
  expect(commands).toContain('toggle-multi-edit-variants')

  const { doc, set } = componentSetFixture()
  const editor = makeEditor(doc)
  editor.select([set.id])
  expect(canvasContextItems(editor, figmaMac, 'figma', 'canvas').find(item => item.command === 'check-designs'))
    .toMatchObject({ label: 'Check designs', disabled: false })
  editor.select([])
  expect(canvasContextItems(editor, figmaMac, 'figma', 'empty-canvas').find(item => item.command === 'check-designs')).toBeUndefined()
  expect(canvasMenuItems(editor, figmaMac).find(item => item.command === 'check-designs')).toBeUndefined()
})

test('#5862 component-set, variant and nested-layer Multi-edit variants expand, edit together, and restore', async () => {
  const { doc, set, variantA, variantB, labelA, labelB } = componentSetFixture()
  const editor = makeEditor(doc)
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })

  // Component set -> all variants.
  editor.select([set.id])
  expect(multiEditVariantsStatus(editor)).toMatchObject({ available: true, active: false, kind: 'variants' })
  expect(await dispatchEditorShortcut(editor, key('q'), figmaMac)).toBe(true)
  expect(editor.state.selection).toEqual([variantA.id, variantB.id])
  expect(multiEditVariantsStatus(editor)).toMatchObject({ available: true, active: true, kind: 'variants' })
  editor.change('multi-edit variants', draft => {
    for (const id of editor.state.selection) draft.nodes[id].opacity = 0.5
  })
  expect(editor.state.doc.nodes[variantA.id].opacity).toBe(0.5)
  expect(editor.state.doc.nodes[variantB.id].opacity).toBe(0.5)
  expect(await dispatchEditorShortcut(editor, key('q'), figmaMac)).toBe(true)
  expect(editor.state.selection).toEqual([set.id])

  // Variant -> all sibling variants.
  editor.select([variantB.id])
  expect(await dispatchEditorShortcut(editor, key('q'), figmaMac)).toBe(true)
  expect(editor.state.selection).toEqual([variantA.id, variantB.id])
  expect(await dispatchEditorShortcut(editor, key('q'), figmaMac)).toBe(true)
  expect(editor.state.selection).toEqual([variantB.id])

  // Nested layer -> matching layers across variants.
  editor.select([labelA.id])
  expect(multiEditVariantsStatus(editor)).toMatchObject({ available: true, active: false, kind: 'variants' })
  expect(await dispatchEditorShortcut(editor, key('q'), figmaMac)).toBe(true)
  expect(editor.state.selection).toEqual([labelA.id, labelB.id])
  expect(multiEditVariantsStatus(editor).active).toBe(true)
  expect(await dispatchEditorShortcut(editor, key('q'), figmaMac)).toBe(true)
  expect(editor.state.selection).toEqual([labelA.id])

  // Draw Q still selects the lasso tool and never changes the selection state.
  editor.select([set.id])
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  expect(await dispatchEditorShortcut(editor, key('q'), { ...figmaMac, figmaDraw: true })).toBe(true)
  expect(editor.state.tool).toBe('vector-lasso')
  expect(editor.state.selection).toEqual([set.id])
})

test('#5862 multi-frame matching layers support the contextual toggle and restore', async () => {
  const { doc, leftLabel, rightLabel, leftOther } = frameFixture()
  const editor = makeEditor(doc)
  editor.select([leftLabel.id])
  expect(multiEditVariantsStatus(editor)).toMatchObject({ available: true, active: false, kind: 'frames' })
  expect(await dispatchEditorShortcut(editor, key('q'), figmaMac)).toBe(true)
  expect(new Set(editor.state.selection)).toEqual(new Set([leftLabel.id, rightLabel.id]))
  expect(multiEditVariantsStatus(editor)).toMatchObject({ active: true, kind: 'frames' })
  expect(await dispatchEditorShortcut(editor, key('q'), figmaMac)).toBe(true)
  expect(editor.state.selection).toEqual([leftLabel.id])

  editor.select([leftLabel.id, rightLabel.id])
  expect(multiEditVariantsStatus(editor)).toMatchObject({ available: true, active: true, kind: 'frames' })
  expect(toggleMultiEditVariants(editor)).toBe(true)
  expect(editor.state.selection).toEqual([leftLabel.id])

  editor.select([leftOther.id])
  expect(multiEditVariantsStatus(editor).available).toBe(true)
})

test('#5862 toggle button surfaces appear in the inspector and selection floating actions', async () => {
  const { doc, set, variantA, variantB } = componentSetFixture()
  const editor = makeEditor(doc)
  editor.select([set.id])

  const floating = mount(<CanvasSelectionFloatingActions editor={editor} node={set} matrix={[1, 0, 0, 1, 0, 0]}
    uiMode="figma" locale="en" displayView={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} onRestoreFocus={() => {}} />)
  await floating.render()
  const floatingToggle = floating.host.querySelector<HTMLButtonElement>('[data-testid="multi-edit-variants-toggle"]')!
  expect(floatingToggle).toBeTruthy()
  expect(floatingToggle.getAttribute('aria-label')).toBe('Multi-edit variants')
  expect(floatingToggle.getAttribute('title')).toContain('Q')
  expect(floatingToggle.getAttribute('aria-pressed')).toBe('false')
  await act(async () => { floatingToggle.click() })
  expect(editor.state.selection).toEqual([variantA.id, variantB.id])
  expect(floating.host.querySelector<HTMLButtonElement>('[data-testid="multi-edit-variants-toggle"]')?.getAttribute('aria-pressed')).toBe('true')

  const multi = mount(<PendingEditContext.Provider value={editor}>
    <MultiSelectionInspector editor={editor} nodes={[editor.state.doc.nodes[variantA.id], editor.state.doc.nodes[variantB.id]]} />
  </PendingEditContext.Provider>)
  await multi.render()
  expect(multi.host.querySelector('[data-testid="multi-edit-variants-badge"]')).toBeTruthy()
  const inspectorToggle = multi.host.querySelector<HTMLButtonElement>('[data-testid="multi-edit-variants-toggle"]')!
  expect(inspectorToggle.getAttribute('aria-pressed')).toBe('true')
  await act(async () => { inspectorToggle.click() })
  expect(editor.state.selection).toEqual([set.id])

  // Command search and canvas context menu expose the same contextual entry.
  editor.select([variantA.id])
  expect(commandSearchEntries(editor, figmaMac, 'en').find(entry => entry.id === 'toggle-multi-edit-variants'))
    .toMatchObject({ label: 'Multi-edit variants', disabled: false, shortcut: 'Q' })
  expect(canvasMenuItems(editor, figmaMac).find(item => item.command === 'toggle-multi-edit-variants'))
    .toMatchObject({ label: 'Multi-edit variants', checked: false })
  editor.select([])
  expect(canvasMenuItems(editor, figmaMac).find(item => item.command === 'toggle-multi-edit-variants')).toBeUndefined()
})

// @vitest-environment jsdom
// Regression suite for #6705: strict Figma <-> Sketch dual-layout isolation.
// Covers tool reconciliation (comments/annotate/pencil/vector/editingHandle),
// SketchDataDialog mounting & cleanup, PageList search/menu reset, 6 external
// interactive sessions, and 3 layout-specific dialogs.
// jsdom + real Editor only; no Electron or GPU claims.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { PageList } from './PageList'
import { CommandSearch } from './CommandSearch'
import { PendingEditContext } from './pending-edit-context'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { installDom, installTestGlobals } from './test-dom'
import { reconcileUiModeTool, resetUiModeRuntime } from './ui-mode-switch-cleanup'
import { bitmapEditSnapshot, closeBitmapEdit, requestBitmapEdit } from './bitmap-pixel-edit'
import { beginGradientCanvasEdit, endGradientCanvasEdit, gradientCanvasEdit } from './gradient-canvas-edit'
import { cancelPatternSourcePick, patternSourcePickSession, requestPatternSourcePick } from './pattern-source-picker'
import { closeFirstDraft, firstDraftOpen, openFirstDraft } from './design-ai/first-draft-session'
import { closeLocalComponentSearch, localComponentSearchOpen, openLocalComponentSearch } from './design-ai/local-component-search'
import { closeSelectionAiOptions, openSelectionAiOptions, selectionAiOptionsSnapshot } from './design-ai/selection-ai-options-session'

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII='

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('Issue 6705')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'FocusEvent', 'PointerEvent', 'localStorage', 'getComputedStyle',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {}, scrollTo() {} })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 20, top: 20, right: 220, bottom: 60, width: 200, height: 40, x: 20, y: 20, toJSON() {},
  })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  closeBitmapEdit()
  endGradientCanvasEdit()
  cancelPatternSourcePick()
  closeFirstDraft()
  closeLocalComponentSearch()
  closeSelectionAiOptions()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  closeBitmapEdit()
  endGradientCanvasEdit()
  cancelPatternSourcePick()
  closeFirstDraft()
  closeLocalComponentSearch()
  closeSelectionAiOptions()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
})

test('#6705.1 & #6705.3.4 reconcileUiModeTool resets comments, annotate, pencil->figma, targetless vector->sketch, and editingHandle', () => {
  const doc = blank('Tool reconciliation')
  const rect = node('rectangle', 0, 0, 100, 100)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)

  // Figma Comment tool (C) switching into Sketch resets to select instead of hijacking Sketch inspector.
  editor.set({ tool: 'comments', commentSelection: 'c-1' })
  resetUiModeRuntime(editor, 'sketch')
  reconcileUiModeTool(editor, 'sketch')
  expect(editor.state.tool).toBe('select')
  expect(editor.state.commentSelection).toBeUndefined()

  // Sketch Comment tool switching into Figma also resets cleanly to select.
  editor.set({ tool: 'comments' })
  reconcileUiModeTool(editor, 'figma')
  expect(editor.state.tool).toBe('select')

  // Sketch Pencil switching into Figma Design (figmaDraw = false) resets to select instead of mounting CanvasFreehandToolbar.
  editor.set({ tool: 'pencil' })
  reconcileUiModeTool(editor, 'figma')
  expect(editor.state.tool).toBe('select')

  // Figma Vector with empty selection switching into Sketch resets to select and clears editingHandle.
  editor.select([])
  editor.set({
    tool: 'vector',
    editingVertex: 'v1',
    editingVertices: ['v1'],
    editingHandle: { nodeId: rect.id, edgeId: 'e1', control: 'c1' },
  })
  reconcileUiModeTool(editor, 'sketch')
  expect(editor.state.tool).toBe('select')
  expect(editor.state.editingVertex).toBeNull()
  expect(editor.state.editingVertices).toEqual([])
  expect(editor.state.editingHandle).toBeNull()

  // Live vector editing with a single vector-editable selection stays in vector mode.
  const vec = node('vector', 0, 0, 80, 80)
  editor.change('add vector', draft => {
    draft.nodes[vec.id] = vec
    draft.pages[0].children.push(vec.id)
  })
  editor.select([vec.id])
  editor.set({ tool: 'vector' })
  reconcileUiModeTool(editor, 'sketch')
  expect(editor.state.tool).toBe('vector')
})

test('#6705.2 sketch-text-data-button opens SketchDataDialog while text is selected and never leaks into Figma', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Text data')
  const text = node('text', 0, 0, 120, 28)
  text.text = 'Hello'
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = makeEditor(doc)
  editor.select([text.id])

  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} /></PendingEditContext.Provider>)
  })

  const btn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-text-data-button"]')
  expect(btn).not.toBeNull()
  await act(async () => { btn!.click() })
  expect(document.querySelector('[role="dialog"][aria-label="Sketch Data Population"]')).not.toBeNull()

  // Deselecting and switching to Figma must not reopen or leak SketchDataDialog.
  await act(async () => { editor.select([]) })
  expect(document.querySelector('[role="dialog"][aria-label="Sketch Data Population"]')).toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('[role="dialog"][aria-label="Sketch Data Population"]')).toBeNull()

  // Switching directly to Figma while dialog is open with text still selected must close it immediately.
  await act(async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    editor.select([text.id])
  })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-text-data-button"]')!.click() })
  expect(document.querySelector('[role="dialog"][aria-label="Sketch Data Population"]')).not.toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('[role="dialog"][aria-label="Sketch Data Population"]')).toBeNull()
})

test('#6705.3.1 PageList resets search query, hidden-page filter, and context menu on Figma -> Sketch switch', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Pages')
  doc.pages.push(
    { id: 'page-alpha', name: 'Alpha', children: [], background: '#f5f5f5' },
    { id: 'page-beta', name: 'Beta', children: [], background: '#f5f5f5' },
  )
  const editor = makeEditor(doc)

  await act(async () => {
    root.render(<PageList editor={editor} onRename={() => {}} defaultExpanded />)
  })

  // Open search filter in Figma and filter down to "Alpha".
  const toggle = document.querySelector<HTMLButtonElement>('.pages-search-toggle')!
  await act(async () => { toggle.click() })
  const searchInput = document.querySelector<HTMLInputElement>('.page-search input')!
  expect(searchInput).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, 'Alpha')
    searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    searchInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  expect([...document.querySelectorAll('.pages .page-name')].map(el => el.textContent)).toEqual(['Alpha'])

  // Open page context menu.
  await act(async () => { document.querySelector<HTMLElement>('.page-row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })) })
  expect(document.querySelector('.page-menu[role="menu"]')).not.toBeNull()

  // Switch to Sketch: search bar, filter, and menu must all reset so every page is visible.
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(document.querySelector('.page-search')).toBeNull()
  expect(document.querySelector('.page-menu[role="menu"]')).toBeNull()
  expect([...document.querySelectorAll('.pages .page-name')].map(el => el.textContent)).toContain('Beta')
})

test('#6705.3.2 all 6 external interactive sessions close on layout switch', async () => {
  const doc = blank('External sessions')
  const img = node('rectangle', 0, 0, 64, 64)
  img.fills = [{ ...paint('#ffffff', 'image'), image: PNG_1X1 }]
  const target = node('rectangle', 100, 0, 64, 64)
  doc.nodes = { [img.id]: img, [target.id]: target }
  doc.pages[0].children = [img.id, target.id]
  const editor = makeEditor(doc)
  editor.select([img.id])

  await act(async () => { root.render(<CommandSearch editor={editor} />) })

  expect(requestBitmapEdit(editor, img.id, img.fills[0].id)).toBe(true)
  beginGradientCanvasEdit(editor, img.id, img.fills[0].id, 0)
  requestPatternSourcePick({ editor, ownerNodeId: img.id, paintId: img.fills[0].id, onPick: () => {} })
  await act(async () => {
    openFirstDraft()
    openLocalComponentSearch()
    openSelectionAiOptions('translate-text')
  })

  expect(bitmapEditSnapshot()).not.toBeNull()
  expect(gradientCanvasEdit()).not.toBeNull()
  expect(patternSourcePickSession()).not.toBeNull()
  expect(firstDraftOpen()).toBe(true)
  expect(localComponentSearchOpen()).toBe(true)
  expect(selectionAiOptionsSnapshot()).not.toBeNull()
  expect(document.querySelector('[data-testid="first-draft-dialog"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="local-component-search"]')).not.toBeNull()
  expect(document.querySelector('[data-selection-ai-options="translate-text"]')).not.toBeNull()

  await act(async () => { applyInterfaceLayout('sketch') })

  expect(bitmapEditSnapshot()).toBeNull()
  expect(gradientCanvasEdit()).toBeNull()
  expect(patternSourcePickSession()).toBeNull()
  expect(firstDraftOpen()).toBe(false)
  expect(localComponentSearchOpen()).toBe(false)
  expect(selectionAiOptionsSnapshot()).toBeNull()
  expect(document.querySelector('[data-testid="first-draft-dialog"]')).toBeNull()
  expect(document.querySelector('[data-testid="local-component-search"]')).toBeNull()
  expect(document.querySelector('[data-selection-ai-options]')).toBeNull()
})

test('#6705.3.3 Sketch profile-switch dialog, FramePresetPanel, and App NewFromTemplateDialog clean up across layout switches', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Dialogs cleanup')
  const frame = node('frame', 0, 0, 320, 480)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const editor = makeEditor(doc)

  // 1) Profile switch dialog closes when switching Sketch -> Figma.
  editor.select([])
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Inspector editor={editor} onOpenDocumentColors={() => {}} /></PendingEditContext.Provider>)
  })
  const switchBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-document-color-profile-switch"]')!
  expect(switchBtn).not.toBeNull()
  await act(async () => { switchBtn.click() })
  expect(document.querySelector('[data-testid="sketch-color-profile-switch-dialog"]')).not.toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('[data-testid="sketch-color-profile-switch-dialog"]')).toBeNull()

  // 2) FramePresetPanel closes when switching Sketch -> Figma.
  await act(async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    editor.select([frame.id])
  })
  const presetBtn = document.querySelector<HTMLButtonElement>('.frame-size-preset')!
  expect(presetBtn).not.toBeNull()
  await act(async () => { presetBtn.click() })
  expect(document.querySelector('.frame-preset-panel')).not.toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('.frame-preset-panel')).toBeNull()

  // 3) App clears & gates showNewFromTemplate on Sketch mode.
  const appSource = readFileSync(new FileURL('./App.tsx', import.meta.url), 'utf8')
  expect(appSource).toContain('setShowNewFromTemplate(false)')
  expect(appSource).toContain("uiMode === 'sketch' && showNewFromTemplate")
})

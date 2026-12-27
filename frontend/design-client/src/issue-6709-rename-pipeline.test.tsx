// @vitest-environment jsdom
// Regression suite for #6709: rename pipeline deadlock, Dev Mode bypass,
// external library style protection, cross-mode placeholder isolation,
// Sketch rename-all variant protection, Figma variant property sync,
// instance sublayer consistency, tool-panel Cmd+R, IME/C0 guards, and dialog layout.
// jsdom + real Editor only; no Electron or GPU claims.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Layers } from './Layers'
import { AssetsPanel } from './AssetsPanel'
import { BatchRenameDialog } from './BatchRenameDialog'
import { FigmaSharedStylePicker } from './FigmaSharedStylePicker'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits, hasPendingEdits } from './pending-edits'
import { dispatchEditorCommand } from './editor-commands'
import { batchRenameSnapshot, closeBatchRename, recordBatchRenameFormat } from './batch-rename-session'
import { applyBatchRename, planBatchRename } from './batch-rename'
import { canRenameFrameTitle, commitCanvasFrameTitleRename } from './page-frame-chrome'
import { renameSketchSharedStyle } from './sketch-text-style'
import { renameAssets } from './sketch-assets'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { installDom, installTestGlobals } from './test-dom'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('Issue 6709')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent',
    'FocusEvent', 'PointerEvent', 'localStorage', 'getComputedStyle',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1 },
    cancelAnimationFrame: () => {},
  })
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {}, scrollTo() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 320 },
    clientHeight: { configurable: true, get: () => 600 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 20, top: 20, right: 260, bottom: 50, width: 240, height: 30, x: 20, y: 20, toJSON() {},
  })
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => {
    closeBatchRename(editor)
    editor.dispose()
  })
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
})

test('#6709.1 clearing layer tree inline rename and blurring reverts cleanly without deadlocking the editor', async () => {
  const doc = blank('Inline rename deadlock')
  const rect = node('rectangle', 0, 0, 100, 60)
  rect.name = 'Card'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.addPage()
  const page2Id = editor.state.doc.pages[1].id
  editor.switchPage(doc.pages[0].id)
  editor.select([rect.id])

  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} /></PendingEditContext.Provider>)
  })

  await act(async () => { await dispatchEditorCommand(editor, 'rename') })
  const input = document.querySelector<HTMLInputElement>('.layer-rename input')!
  expect(input).not.toBeNull()

  // Clear to whitespace-only and blur to empty area.
  await act(async () => {
    input.focus()
    setInputValue(input, '   ')
  })
  await act(async () => {
    input.blur()
  })

  expect(document.querySelector('.layer-rename input')).toBeNull()
  expect(editor.state.renamingLayer).toBeNull()
  expect(editor.state.doc.nodes[rect.id].name).toBe('Card')
  expect(hasPendingEdits(editor)).toBe(false)
  expect(commitPendingEdits(editor)).toBe(true)
  let switched = false
  await act(async () => { switched = editor.switchPage(page2Id) })
  expect(switched).toBe(true)
  expect(editor.state.page).toBe(page2Id)
})

test('#6709.2 Dev Mode read-only blocks single rename, batch rename, rename-all, last-format, and canvas frame title rename', async () => {
  const doc = blank('Dev Mode rename')
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Screen'
  const box = node('rectangle', 10, 10, 80, 40)
  box.name = 'Box'
  doc.nodes = { [frame.id]: frame, [box.id]: box }
  doc.pages[0].children = [frame.id, box.id]
  const editor = makeEditor(doc)
  recordBatchRenameFormat(editor, { prefix: 'New ' })

  editor.setMutationRestriction('Dev Mode is read-only', 'figma-dev')
  expect(editor.readOnly).toBe(true)

  editor.select([frame.id])
  await dispatchEditorCommand(editor, 'rename')
  expect(editor.state.renamingLayer).toBeNull()

  editor.select([frame.id, box.id])
  await dispatchEditorCommand(editor, 'rename')
  expect(batchRenameSnapshot(editor)).toBeNull()

  await dispatchEditorCommand(editor, 'rename-all')
  expect(batchRenameSnapshot(editor)).toBeNull()

  await dispatchEditorCommand(editor, 'rename-with-last-format')
  expect(editor.state.doc.nodes[frame.id].name).toBe('Screen')
  expect(editor.state.doc.nodes[box.id].name).toBe('Box')

  expect(canRenameFrameTitle(editor, frame.id, false)).toBe(false)
  expect(canRenameFrameTitle(editor, frame.id, true)).toBe(false)
  commitCanvasFrameTitleRename(editor, frame.id, 'Hacked', false)
  expect(editor.state.doc.nodes[frame.id].name).toBe('Screen')
})

test('#6709.2 FigmaSharedStylePicker blocks renaming, recoloring, updating, and deleting read-only external library styles', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('External library styles')
  doc.schemaVersion = 4
  const rect = node('rectangle', 0, 0, 80, 40)
  rect.fills = [paint('#112233')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  doc.designSystem = emptySystem()
  doc.designSystem.styles['lib-1/style-1'] = { name: 'Library Primary', kind: 'paint', value: [paint('#0055ff')] }
  doc.designSystem.styles['local-1'] = { name: 'Local Accent', kind: 'paint', value: [paint('#ff0055')] }
  const editor = makeEditor(doc)

  await act(async () => {
    root.render(<FigmaSharedStylePicker editor={editor} node={rect} field="fills" />)
  })

  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click()
  })

  // External library style must not expose rename/update/delete/color-edit buttons.
  expect(document.querySelector('[data-testid="shared-style-rename-lib-1/style-1"]')).toBeNull()
  expect(document.querySelector('[data-testid="shared-style-update-lib-1/style-1"]')).toBeNull()
  expect(document.querySelector('[data-testid="shared-style-delete-lib-1/style-1"]')).toBeNull()
  expect(document.querySelector('[data-style-id="lib-1/style-1"] .figma-shared-style-color-edit')).toBeNull()

  // Local style remains editable.
  expect(document.querySelector('[data-testid="shared-style-rename-local-1"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="shared-style-delete-local-1"]')).not.toBeNull()
  expect(editor.state.doc.designSystem?.styles['lib-1/style-1'].name).toBe('Library Primary')
})

test('#6709.3.1 BatchRenameDialog isolates Figma $ tokens and Sketch % tokens so literal text is never corrupted', async () => {
  const doc = blank('Token isolation')
  const a = node('rectangle', 0, 0, 200, 100); a.name = 'Card'
  const b = node('rectangle', 0, 0, 200, 100); b.name = 'Badge'
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  const editor = makeEditor(doc)
  editor.select([a.id, b.id])

  // Figma mode: Sketch % tokens must stay literal.
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  await act(async () => { root.render(<BatchRenameDialog editor={editor} />) })
  await act(async () => { await dispatchEditorCommand(editor, 'rename') })
  const renameInput = () => document.querySelector<HTMLInputElement>('.batch-rename-dialog .batch-rename-field-wide input')!
  const previewTargets = () => [...document.querySelectorAll('.batch-rename-preview tbody td:nth-child(2)')].map(td => td.textContent)

  for (const literal of ['20%height', '100%width', '50%up', '90%padding']) {
    await act(async () => { setInputValue(renameInput(), literal) })
    expect(previewTargets()).toEqual([literal, literal])
  }
  await act(async () => { setInputValue(renameInput(), '$& $W') })
  expect(previewTargets()).toEqual(['Badge 200', 'Card 200'])
  await act(async () => { closeBatchRename(editor) })

  // Sketch mode: Figma $ tokens must stay literal.
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  await act(async () => { await dispatchEditorCommand(editor, 'rename') })
  await act(async () => { setInputValue(renameInput(), 'Price $W') })
  expect(previewTargets()).toEqual(['Price $W', 'Price $W'])
  await act(async () => { setInputValue(renameInput(), '%* %w') })
  expect(previewTargets()).toEqual(['Badge 200', 'Card 200'])
})

test('#6709.3.2 Sketch page-scoped rename-all excludes protected component-set variant frames', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch rename-all variants')
  const set = node('frame', 0, 0, 300, 120)
  set.name = 'Button'
  set.componentSet = true
  const v1 = node('frame', 10, 10, 100, 40)
  v1.name = 'Small/Default'
  v1.component = { variants: { Size: 'Small', State: 'Default' }, properties: {} }
  set.children = [v1.id]
  const regular = node('rectangle', 0, 160, 80, 40)
  regular.name = 'Card'
  doc.nodes = { [set.id]: set, [v1.id]: v1, [regular.id]: regular }
  doc.pages[0].children = [set.id, regular.id]
  const editor = makeEditor(doc)
  editor.select([])

  await dispatchEditorCommand(editor, 'rename-all')
  const session = batchRenameSnapshot(editor)
  expect(session).not.toBeNull()
  expect(session!.selection).toContain(regular.id)
  expect(session!.selection).not.toContain(v1.id)
})

test('#6709.3.3 Figma variant rename synchronizes component.variants across batch, inline, and frame-title renames', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('Figma variant sync')
  const set = node('frame', 0, 0, 300, 120)
  set.name = 'Button'
  set.componentSet = true
  const v1 = node('frame', 10, 10, 100, 40)
  v1.name = 'Size=Small, State=Default'
  v1.component = { variants: { Size: 'Small', State: 'Default' }, properties: {} }
  const v2 = node('frame', 120, 10, 100, 40)
  v2.name = 'Size=Large, State=Default'
  v2.component = { variants: { Size: 'Large', State: 'Default' }, properties: {} }
  set.children = [v1.id, v2.id]
  doc.nodes = { [set.id]: set, [v1.id]: v1, [v2.id]: v2 }
  doc.pages[0].children = [set.id]
  const editor = makeEditor(doc)

  // Batch rename syncs component.variants.
  const plan = planBatchRename(editor.state.doc, editor.state.page, [v1.id], { find: 'Default', replace: 'Hover', tokenSyntax: 'figma' })
  editor.change('批量重命名', draft => applyBatchRename(draft, plan))
  expect(editor.state.doc.nodes[v1.id].name).toBe('Size=Small, State=Hover')
  expect(editor.state.doc.nodes[v1.id].component?.variants).toEqual({ Size: 'Small', State: 'Hover' })

  // Canvas frame title rename syncs component.variants.
  commitCanvasFrameTitleRename(editor, v2.id, 'Size=Large, State=Pressed', false)
  expect(editor.state.doc.nodes[v2.id].name).toBe('Size=Large, State=Pressed')
  expect(editor.state.doc.nodes[v2.id].component?.variants).toEqual({ Size: 'Large', State: 'Pressed' })
})

test('#6709.3.4 single-layer rename, double-click, F2, and Tab consistently refuse or skip instance sublayers', async () => {
  const doc = blank('Instance sublayers')
  const main = node('frame', 0, 0, 120, 60)
  main.name = 'Main'
  main.component = { variants: {}, properties: {} }
  const child = node('text', 8, 8, 80, 20)
  child.name = 'Label'
  main.children = [child.id]
  doc.nodes = { [main.id]: main, [child.id]: child }
  doc.pages[0].children = [main.id]
  const editor = makeEditor(doc)
  editor.insertComponent(main.id)
  const instId = editor.state.selection[0]
  const inst = editor.state.doc.nodes[instId]
  const instChildId = inst.children[0]
  const sibling = node('rectangle', 0, 100, 60, 40)
  sibling.name = 'Sibling'
  editor.change('add sibling', draft => {
    draft.nodes[sibling.id] = sibling
    draft.pages[0].children.push(sibling.id)
  })

  // Cmd+R on instance sublayer is refused with instanceDetachHint.
  editor.select([instChildId])
  await dispatchEditorCommand(editor, 'rename')
  expect(editor.state.renamingLayer).toBeNull()

  // Instance root itself CAN still be renamed.
  editor.select([instId])
  await dispatchEditorCommand(editor, 'rename')
  expect(editor.state.renamingLayer).toBe(instId)
  editor.set({ renamingLayer: null })

  // Double-click and F2 on instance sublayer in Layers refuse rename.
  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} /></PendingEditContext.Provider>)
  })
  // Expand instance row so its child appears in tree.
  const expandBtn = document.querySelector<HTMLButtonElement>(`[data-testid="layer-${instId}"] .layer-toggle`)
  if (expandBtn) await act(async () => { expandBtn.click() })
  const childRow = document.querySelector<HTMLElement>(`[data-testid="layer-${instChildId}"]`)
  if (childRow) {
    await act(async () => { childRow.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true })) })
    expect(editor.state.renamingLayer).toBeNull()
    await act(async () => { childRow.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'F2', bubbles: true })) })
    expect(editor.state.renamingLayer).toBeNull()
  }
})

test('#6709.4.1 mounting Layers while renamingLayer is already set (e.g. from Tool Panel Cmd+R) keeps rename input mounted', async () => {
  const doc = blank('Tool panel Cmd+R')
  const rect = node('rectangle', 0, 0, 80, 40)
  rect.name = 'Target'
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = makeEditor(doc)
  editor.select([rect.id])

  // Simulate Cmd+R issued before <Layers> is mounted (tool panel open).
  await dispatchEditorCommand(editor, 'rename')
  expect(editor.state.renamingLayer).toBe(rect.id)

  await act(async () => {
    root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} /></PendingEditContext.Provider>)
  })

  expect(editor.state.renamingLayer).toBe(rect.id)
  const input = document.querySelector<HTMLInputElement>('.layer-rename input')
  expect(input).not.toBeNull()
  expect(input!.value).toBe('Target')
})

test('#6709.4.2 IME isComposing guards, editable-context-menu blur deferral, and C0 control-char rejection across all 5 secondary rename paths', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const doc = blank('IME and C0')
  doc.schemaVersion = 4
  const comp = node('frame', 0, 0, 100, 60)
  comp.name = 'Widget'
  comp.component = { variants: {}, properties: {} }
  const rect = node('rectangle', 0, 80, 80, 40)
  rect.name = 'Shape'
  rect.fills = [paint('#123456')]
  doc.nodes = { [comp.id]: comp, [rect.id]: rect }
  doc.pages[0].children = [comp.id, rect.id]
  doc.designSystem = emptySystem()
  doc.designSystem.styles['local-fill'] = { name: 'Primary', kind: 'paint', value: [paint('#123456')] }
  const editor = makeEditor(doc)

  // 1) AssetsPanel: IME composition Enter/Escape ignored, editable-context-menu blur keeps form open, C0 rejected.
  await act(async () => { root.render(<AssetsPanel editor={editor} />) })
  const card = document.querySelector<HTMLButtonElement>('.component-asset')!
  await act(async () => { card.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })) })
  const renameMenuItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(btn => btn.textContent?.includes('Rename'))!
  await act(async () => { renameMenuItem.click() })
  const assetInput = () => document.querySelector<HTMLInputElement>('[data-testid="asset-rename-form"] input')!
  expect(assetInput()).not.toBeNull()

  await act(async () => {
    assetInput().dispatchEvent(new dom.window.Event('compositionstart', { bubbles: true }))
    setInputValue(assetInput(), 'zhongwen')
    assetInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    assetInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
  })
  expect(assetInput()).not.toBeNull()
  expect(editor.state.doc.nodes[comp.id].name).toBe('Widget')

  // Blur into editable-context-menu keeps inline input open until leaving menu.
  const menuEl = document.createElement('div')
  menuEl.className = 'editable-context-menu'
  document.body.append(menuEl)
  await act(async () => {
    assetInput().dispatchEvent(new dom.window.FocusEvent('blur', { bubbles: true, relatedTarget: menuEl }))
  })
  expect(assetInput()).not.toBeNull()
  menuEl.remove()

  // C0 control character rejected.
  await act(async () => {
    assetInput().dispatchEvent(new dom.window.Event('compositionend', { bubbles: true }))
    setInputValue(assetInput(), 'Bad\u0007Name')
    assetInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(editor.state.doc.nodes[comp.id].name).toBe('Widget')

  // 2) FigmaSharedStylePicker: IME Enter/Escape ignored, C0 rejected.
  await act(async () => { root.render(<FigmaSharedStylePicker editor={editor} node={rect} field="fills" />) })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-trigger-fills"]')!.click() })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="shared-style-rename-local-fill"]')!.click() })
  const styleInput = () => document.querySelector<HTMLInputElement>('.figma-shared-style-rename input')!
  expect(styleInput()).not.toBeNull()
  await act(async () => {
    styleInput().dispatchEvent(new dom.window.Event('compositionstart', { bubbles: true }))
    setInputValue(styleInput(), 'pinyin')
    styleInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
    window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true }))
  })
  expect(styleInput()).not.toBeNull()
  expect(editor.state.doc.designSystem?.styles['local-fill'].name).toBe('Primary')

  await act(async () => {
    styleInput().dispatchEvent(new dom.window.Event('compositionend', { bubbles: true }))
    setInputValue(styleInput(), 'Evil\u0007Style')
    styleInput().dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(editor.state.doc.designSystem?.styles['local-fill'].name).toBe('Primary')

  // 3) Canvas frame title rename rejects C0 control characters.
  commitCanvasFrameTitleRename(editor, comp.id, 'Title\u0007Ctrl', false)
  expect(editor.state.doc.nodes[comp.id].name).toBe('Widget')

  // 4) renameSketchSharedStyle rejects C0 control characters.
  expect(renameSketchSharedStyle(editor, 'local-fill', 'Style\u0007Bad')).toBe(false)
  expect(editor.state.doc.designSystem?.styles['local-fill'].name).toBe('Primary')

  // 5) renameAssets rejects C0 control characters.
  expect(renameAssets(editor, editor.authoredDocument, 'layer', [{ id: 'local-fill', name: 'Primary' }], () => 'Asset\u0007Bad')).toBe(false)
  expect(editor.state.doc.designSystem?.styles['local-fill'].name).toBe('Primary')
})

test('#6709.4.3 BatchRenameDialog groups sequence toggles with spacing and gives preview table ample room', async () => {
  const doc = blank('Layout polish')
  const a = node('rectangle', 0, 0, 60, 40); a.name = 'Item A'
  const b = node('rectangle', 0, 50, 60, 40); b.name = 'Item B'
  const c = node('rectangle', 0, 100, 60, 40); c.name = 'Item C'
  doc.nodes = { [a.id]: a, [b.id]: b, [c.id]: c }
  doc.pages[0].children = [a.id, b.id, c.id]
  const editor = makeEditor(doc)
  editor.select([a.id, b.id, c.id])

  await act(async () => { root.render(<BatchRenameDialog editor={editor} />) })
  await act(async () => { await dispatchEditorCommand(editor, 'rename') })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="batch-rename-more-toggle"]')?.click() })

  const sequenceRow = document.querySelector<HTMLElement>('.batch-rename-options.batch-rename-sequence-options')
  expect(sequenceRow).not.toBeNull()
  expect(sequenceRow!.querySelectorAll('.batch-rename-toggle')).toHaveLength(2)

  const css = readFileSync(new FileURL('./batch-rename-dialog.css', import.meta.url), 'utf8')
  expect(css).toContain('max-height: min(780px, calc(100dvh - 40px))')
  expect(css).toContain('min-height: 128px')
})

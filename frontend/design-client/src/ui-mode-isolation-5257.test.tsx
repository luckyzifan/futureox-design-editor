// Focused regressions for #5257: Figma <-> Sketch layout isolation, mode-only
// overlays/dialogs, shortcuts and command-search admission. jsdom + real
// Editor/WASM only; this is not an Electron, native-menu, or GPU acceptance run.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Canvas } from './Canvas'
import { CanvasTextEditor } from './TextEditor'
import { ReviewsPanel } from './ReviewsPanel'
import { SketchRunScriptDialog } from './SketchRunScriptDialog'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { closeCommandSearch, commandSearchSnapshot, requestCommandSearch } from './command-search-session'
import { dispatchEditorCommand, isSketchRoundedRectangleMode } from './editor-commands'
import { Editor } from './engine'
import { figmaDevMode, resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { figmaDrawMode, setFigmaDrawMode } from './figma-toolbelt'
import { batchRenameSnapshot } from './batch-rename-session'
import { applyInterfaceLayout, interfaceLayoutFromShortcut, SKETCH_LAYOUT_COMBO } from './interface-layout'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import { blank, defaultTextStyle, node, uid } from './model'
import { cancelQuadTransform, quadTransformSnapshot, requestQuadTransform } from './quad-transform-session'
import { closeShortcutReference, requestShortcutReference, shortcutReferenceOpen } from './shortcut-reference-session'
import { shortcutPreference } from './shortcut-preference'
import { closeSketchRunScript, requestSketchRunScript, sketchRunScriptOpen } from './sketch-run-script-session'
import * as startupPreview from './startup-preview'
import { installDom, installTestGlobals } from './test-dom'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => {
      props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
    }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
let editors: Editor[]
let errors: unknown[][]
let appEditor: Editor | undefined

function setPlatform(platform: string) {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
}

function track<T extends Editor>(editor: T) {
  editors.push(editor)
  return editor
}

beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'PointerEvent',
    'localStorage', 'getComputedStyle',
  ])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  dom.window.HTMLElement.prototype.attachEvent = () => {}
  dom.window.HTMLElement.prototype.detachEvent = () => {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editors = []
  appEditor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    if (!editors.includes(this)) editors.push(this)
    appEditor ??= this
    return set.call(this, patch)
  })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  closeCommandSearch()
  closeShortcutReference(false)
  closeSketchRunScript()
  resetFigmaDevMode()
  setFigmaDrawMode(false)
  setPlatform('MacIntel')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  const current = editors.at(-1)
  if (current && quadTransformSnapshot()) cancelQuadTransform(current)
  await act(async () => root.unmount())
  for (const editor of new Set(editors)) editor.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  closeCommandSearch()
  closeShortcutReference(false)
  closeSketchRunScript()
  resetFigmaDevMode()
  setFigmaDrawMode(false)
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  expect(errors).toEqual([])
})

const canvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
const shell = () => document.querySelector<HTMLElement>('.editor-shell')!
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(item => item.textContent?.includes(text))!
const modeButton = (name: 'Figma' | 'Sketch') => [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')]
  .find(item => item.textContent === name)!

async function flush() {
  await act(async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

async function waitFor(selector: string) {
  await act(async () => {
    await vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull())
  })
}

async function renderApp() {
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = button('继续编辑')
  expect(resume).toBeTruthy()
  expect(resume.disabled).toBe(false)
  await act(async () => {
    resume.click()
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  expect(canvas()).not.toBeNull()
  expect(appEditor).toBeDefined()
  return appEditor!
}

async function loadShape(editor: Editor, name = 'Layout isolation') {
  const doc = blank(name)
  const shape = node('rectangle', 20, 30, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  await act(async () => {
    editor.load(doc)
    editor.select([shape.id])
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  })
  return shape
}

async function press(target: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const event = new dom.window.KeyboardEvent('keydown', {
    key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, bubbles: true, cancelable: true, ...init,
  })
  await act(async () => { target.dispatchEvent(event) })
  await flush()
  return event
}

async function switchMode(name: 'Figma' | 'Sketch') {
  await act(async () => {
    modeButton(name).click()
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
}

test('layout chords isolate Figma Save to Version History and reset mode-only sessions', () => {
  expect(SKETCH_LAYOUT_COMBO).toBe('Mod+Alt+Shift+L')
  expect(interfaceLayoutFromShortcut({ key: 's', code: 'KeyS', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false })).toBeNull()
  expect(interfaceLayoutFromShortcut({ key: 'ß', code: 'KeyS', metaKey: true, ctrlKey: false, altKey: true, shiftKey: false })).toBeNull()
  expect(interfaceLayoutFromShortcut({ key: 'Í', code: 'KeyS', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true })).toBeNull()
  expect(interfaceLayoutFromShortcut({ key: '¬', code: 'KeyL', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true })).toBe('sketch')
  expect(interfaceLayoutFromShortcut({ key: 'f', code: 'KeyF', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true })).toBe('figma')

  setFigmaDevMode(true)
  setFigmaDrawMode(true)
  requestSketchRunScript()
  requestCommandSearch(null)
  requestShortcutReference(null)
  expect(figmaDevMode()).toBe(true)
  expect(figmaDrawMode()).toBe(true)
  expect(sketchRunScriptOpen()).toBe(true)
  expect(commandSearchSnapshot()).toBeGreaterThan(0)
  expect(shortcutReferenceOpen()).toBe(true)

  expect(applyInterfaceLayout('sketch')).toBe(true)
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(figmaDevMode()).toBe(false)
  expect(figmaDrawMode()).toBe(false)
  expect(sketchRunScriptOpen()).toBe(false)
  expect(commandSearchSnapshot()).toBe(0)
  expect(shortcutReferenceOpen()).toBe(false)

  // Direct preference updates also clear the session-only Figma modes.
  setFigmaDevMode(true)
  setFigmaDrawMode(true)
  interfacePreference.set({ uiMode: 'figma' })
  expect(figmaDevMode()).toBe(false)
  expect(figmaDrawMode()).toBe(false)
})

test('Command Search exposes Sketch/Draw-only tools only in their owning layouts', async () => {
  const doc = blank('Search isolation')
  const shape = node('rectangle', 10, 20, 40, 30)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = track(new Editor(doc))
  editor.select([shape.id])
  const figmaDesign = { profile: 'figma-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'figma' as const, figmaDraw: false }
  const figmaDraw = { ...figmaDesign, figmaDraw: true }
  const sketch = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
  const sketchOnly = [
    'set-tool-rounded-rectangle', 'set-tool-cut', 'set-tool-offset-path', 'set-tool-text-path',
    'set-tool-brush', 'set-tool-marker', 'set-tool-washi-tape',
  ]
  const designIds = new Set(commandSearchEntries(editor, figmaDesign, 'en').map(entry => entry.id))
  for (const id of sketchOnly) expect(designIds.has(id), id).toBe(false)
  const drawIds = new Set(commandSearchEntries(editor, figmaDraw, 'en').map(entry => entry.id))
  for (const id of ['set-tool-cut', 'set-tool-offset-path', 'set-tool-text-path', 'set-tool-brush', 'set-tool-marker', 'set-tool-washi-tape']) {
    expect(drawIds.has(id), id).toBe(true)
  }
  expect(drawIds.has('set-tool-rounded-rectangle')).toBe(false)
  const sketchIds = new Set(commandSearchEntries(editor, sketch, 'en').map(entry => entry.id))
  for (const id of ['set-tool-rounded-rectangle', 'set-tool-cut', 'set-tool-offset-path', 'set-tool-text-path', 'set-tool-brush']) {
    expect(sketchIds.has(id), id).toBe(true)
  }
  // A stale Draw-only entry cannot execute in Figma Design.
  const stale = { id: 'set-tool-cut', label: 'Scissors', aliases: [], group: 'tools', action: { kind: 'command' as const, command: 'set-tool-cut' as const }, order: 0, disabled: false }
  await act(async () => { await runCommandSearch(editor, stale, figmaDesign) })
  expect(editor.state.tool).toBe('select')
})

test('Figma Dev Mode resets on mode switch, gates Shift+D, and unlocks editing in Sketch', async () => {
  const editor = await renderApp()
  await loadShape(editor, 'Dev mode isolation')
  await act(async () => { canvas().focus() })
  await press(canvas(), 'D', { code: 'KeyD', shiftKey: true })
  expect(figmaDevMode()).toBe(true)
  expect(shell().getAttribute('data-dev-mode')).toBe('on')
  await act(async () => { expect(editor.change('blocked edit', draft => { draft.name = 'blocked' }).status).toBe('rejected') })

  await switchMode('Sketch')
  expect(shell().getAttribute('data-ui-mode')).toBe('sketch')
  expect(figmaDevMode()).toBe(false)
  expect(shell().getAttribute('data-dev-mode')).toBe('off')
  await act(async () => { expect(editor.change('allowed edit', draft => { draft.name = 'Allowed' }).status).toBe('committed') })
  expect(editor.state.doc.name).toBe('Allowed')

  // Shift+D must not toggle a hidden Figma Dev Mode while Sketch is active.
  await act(async () => { canvas().focus() })
  await press(canvas(), 'D', { code: 'KeyD', shiftKey: true })
  expect(figmaDevMode()).toBe(false)
  expect(shell().getAttribute('data-dev-mode')).toBe('off')

  await switchMode('Figma')
  expect(figmaDevMode()).toBe(false)
  expect(shell().getAttribute('data-dev-mode')).toBe('off')
})

test('Sketch quad transform, context menu, toast, drafts and non-shared tools clear on switch', async () => {
  const editor = await renderApp()
  const shape = await loadShape(editor, 'Overlay cleanup')
  await act(async () => { canvas().focus() })

  // Figma -> Sketch: close Figma popovers/menus and reset Draw + comment/toast state.
  await act(async () => { setFigmaDrawMode(true) })
  await act(async () => {
    editor.set({
      tool: 'marker',
      commentDraft: { position: { x: 10, y: 10 }, kind: 'annotation' },
      commentSelection: 'annotation-1',
    })
    editor.notify('stale Figma toast')
  })
  const details = document.querySelector<HTMLDetailsElement>('details.workspace-actions')!
  expect(details).not.toBeNull()
  details.open = true
  await act(async () => {
    canvas().dispatchEvent(new dom.window.MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 460, clientY: 320,
    }))
  })
  expect(document.querySelector('.canvas-context-menu')).not.toBeNull()
  const workspaceToolsTrigger = document.querySelector<HTMLButtonElement>('.workspace-rail button[aria-label="工具"]')
  if (workspaceToolsTrigger) await act(async () => { workspaceToolsTrigger.click() })
  const presentation = document.querySelector<HTMLButtonElement>('button[aria-label="演示选项"]')
  if (presentation && !presentation.disabled) await act(async () => { presentation.click() })

  await switchMode('Sketch')
  expect(figmaDrawMode()).toBe(false)
  expect(document.querySelector('.canvas-context-menu')).toBeNull()
  expect(document.querySelector<HTMLDetailsElement>('details.workspace-actions')!.open).toBe(false)
  expect(document.querySelector('.workspace-tool-panel')).toBeNull()
  expect(document.querySelector('[role="menu"][aria-label="演示选项"]')).toBeNull()
  expect(editor.state.commentDraft).toBeUndefined()
  expect(editor.state.commentSelection).toBeUndefined()
  expect(editor.state.message).not.toBe('stale Figma toast')
  expect(editor.state.tool).toBe('select')

  // Sketch -> Figma: quad transform and Sketch shape presets must not leak.
  await act(async () => { editor.select([shape.id]) })
  let quadOpened = false
  await act(async () => { quadOpened = requestQuadTransform(editor) })
  expect(quadOpened).toBe(true)
  await flush()
  expect(document.querySelector('[data-testid="quad-transform-overlay"]')).not.toBeNull()
  await act(async () => { await dispatchEditorCommand(editor, 'set-tool-rounded-rectangle') })
  expect(isSketchRoundedRectangleMode(editor)).toBe(true)

  await switchMode('Figma')
  expect(quadTransformSnapshot()).toBeNull()
  expect(document.querySelector('[data-testid="quad-transform-overlay"]')).toBeNull()
  expect(document.querySelector('[data-testid="canvas-selection-outline"]')).not.toBeNull()
  expect(isSketchRoundedRectangleMode(editor)).toBe(false)
})

test('#5846 layout switch closes Color, Frame Presets and Batch Rename panels', async () => {
  const editor = await renderApp()
  const shape = await loadShape(editor, 'Layout panel cleanup')
  await act(async () => { editor.select([shape.id]); await dispatchEditorCommand(editor, 'rename-all'); for (let i = 0; i < 8; i++) await Promise.resolve() })
  expect(document.querySelector('.batch-rename-dialog')).not.toBeNull()
  await switchMode('Sketch')
  expect(document.querySelector('.batch-rename-dialog')).toBeNull()
  expect(batchRenameSnapshot(editor)).toBeNull()

  await act(async () => {
    const summary = document.querySelector<HTMLElement>('details.workspace-actions > summary')
    expect(summary).not.toBeNull()
    summary!.click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const colorButton = [...document.querySelectorAll<HTMLButtonElement>('.workspace-actions-menu button')]
    .find(button => button.textContent?.includes('色彩与 HDR'))
  expect(colorButton).toBeTruthy()
  await act(async () => {
    colorButton!.click()
    await vi.dynamicImportSettled()
    for (let i = 0; i < 24; i++) await Promise.resolve()
  })
  expect(document.querySelector('.color-modal')).not.toBeNull()
  await switchMode('Figma')
  expect(document.querySelector('.color-modal')).toBeNull()

  const commandsMenu = document.querySelector<HTMLButtonElement>('button[aria-label="排列与编辑"]')
  expect(commandsMenu).not.toBeNull()
  await act(async () => {
    commandsMenu!.click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const presetButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.trim() === '设备与尺寸预设…')
  expect(presetButton).toBeTruthy()
  await act(async () => {
    presetButton!.click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(document.querySelector('.frame-preset-panel')).not.toBeNull()
  await switchMode('Sketch')
  expect(document.querySelector('.frame-preset-panel')).toBeNull()
})

test('Sketch-only dialogs close and stay guarded after switching to Figma', async () => {
  applyInterfaceLayout('sketch')
  const editor = await renderApp()
  const shape = await loadShape(editor, 'Sketch dialogs')

  // Sketch Symbol dialog via Create Component, closed by the layout switch.
  await act(async () => {
    editor.select([shape.id])
    await dispatchEditorCommand(editor, 'create-component')
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await waitFor('[role="dialog"][aria-label="创建组件"]')
  expect(document.querySelector('[role="dialog"][aria-label="创建组件"]')).not.toBeNull()
  await switchMode('Figma')
  expect(document.querySelector('[role="dialog"][aria-label="创建组件"]')).toBeNull()
  await switchMode('Sketch')
  expect(document.querySelector('[role="dialog"][aria-label="创建组件"]')).toBeNull()

  // Sketch Data dialog via File menu, plus Run Script.
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!.click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const dataItem = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')]
    .find(item => item.textContent?.includes('数据填充'))
  expect(dataItem).toBeTruthy()
  await act(async () => {
    dataItem!.click()
    await vi.dynamicImportSettled()
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  await waitFor('[data-testid="sketch-data-dialog"]')
  expect(document.querySelector('[data-testid="sketch-data-dialog"]')).not.toBeNull()

  await act(async () => { requestSketchRunScript(); for (let i = 0; i < 8; i++) await Promise.resolve() })
  expect(document.querySelector('[data-testid="sketch-run-script-input"]')).not.toBeNull()

  await switchMode('Figma')
  expect(document.querySelector('[data-testid="sketch-data-dialog"]')).toBeNull()
  expect(document.querySelector('[data-testid="sketch-run-script-input"]')).toBeNull()
  expect(sketchRunScriptOpen()).toBe(false)

  await switchMode('Sketch')
  expect(document.querySelector('[data-testid="sketch-data-dialog"]')).toBeNull()
  expect(document.querySelector('[data-testid="sketch-run-script-input"]')).toBeNull()

  // The other Sketch-only dialogs are guarded at their App render sites too.
  const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  for (const guard of [
    "uiMode === 'sketch' && selectionReplacement",
    "uiMode === 'sketch' && sketchReplacement",
    "uiMode === 'sketch' && sketchSymbol",
    "uiMode === 'sketch' && !showHome && showSketchData",
    "uiMode === 'sketch' && sketchMode",
    "uiMode === 'figma' && pluginPanelView === 'widgets'",
  ]) expect(appSource).toContain(guard)
})

test('Mod+Alt+S keeps the Figma layout instead of switching to Sketch', async () => {
  await renderApp()
  await act(async () => { canvas().focus() })
  const chord = await press(canvas(), 'ß', { code: 'KeyS', metaKey: true, altKey: true })
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  expect(shell().getAttribute('data-ui-mode')).toBe('figma')
  expect(chord.defaultPrevented).toBe(true)

  await press(canvas(), '¬', { code: 'KeyL', metaKey: true, altKey: true, shiftKey: true })
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(shell().getAttribute('data-ui-mode')).toBe('sketch')
})

test('Sketch annotations stay hidden from canvas pins and ReviewsPanel', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  shortcutPreference.set('sketch-like')
  const doc = blank('Annotation visibility')
  const shape = node('rectangle', 20, 30, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const pageId = doc.pages[0].id
  doc.reviews = [
    {
      id: uid(), pageId, nodeId: shape.id, position: { x: 10, y: 10 }, kind: 'comment', resolved: false,
      messages: [{ id: uid(), author: 'Designer', text: 'Visible Sketch comment', createdAt: 1 }],
    },
    {
      id: uid(), pageId, nodeId: shape.id, position: { x: 20, y: 20 }, kind: 'annotation', resolved: false,
      messages: [{ id: uid(), author: 'Designer', text: 'Figma-only annotation', createdAt: 2 }],
    },
  ]
  const editor = track(new Editor(doc))
  editor.set({
    view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select',
    commentDraft: { position: { x: 12, y: 12 }, kind: 'annotation' },
  })
  await act(async () => {
    root.render(<><Canvas editor={editor} /><ReviewsPanel editor={editor} /></>)
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  const pins = [...document.querySelectorAll('[data-testid="review-pins"] [role="button"]')]
  expect(pins.map(pin => pin.getAttribute('aria-label'))).toEqual(['评论 1'])
  const panel = document.querySelector<HTMLElement>('.local-reviews')!
  expect(panel.textContent).toContain('Visible Sketch comment')
  expect(panel.textContent).not.toContain('Figma-only annotation')
  expect([...panel.querySelectorAll('.review-filter')].map(item => item.textContent)).not.toContain('标注')
  expect(document.querySelector('[data-testid="comment-draft-pin"]')).toBeNull()
})

test('Sketch text shortcuts keep working when Figma ignore-text-shortcuts is enabled', async () => {
  applyInterfaceLayout('sketch')
  interfacePreference.set({ uiMode: 'sketch', figmaIgnoreTextShortcuts: true })
  shortcutPreference.set('sketch-like')
  const doc = blank('Sketch text shortcuts')
  const layer = node('text', 0, 0, 200, 40)
  layer.text = 'Hello'
  layer.fontSize = 16
  layer.textStyle = defaultTextStyle()
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const editor = track(new Editor(doc))
  editor.select([layer.id])
  await act(async () => {
    root.render(<CanvasTextEditor node={editor.state.doc.nodes[layer.id]} document={editor.state.doc} editor={editor}
      matrix={[1, 0, 0, 1, 0, 0]} onClose={() => {}} onPreview={() => {}} />)
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const input = mount.querySelector<HTMLTextAreaElement>('textarea[data-canvas-text-editor]')!
  expect(input).not.toBeNull()
  const pressText = async (key: string, code: string, modifiers: KeyboardEventInit = {}) => {
    await act(async () => {
      input.focus()
      input.setSelectionRange(0, layer.text.length)
      input.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...modifiers }))
    })
  }
  await pressText('=', 'Equal', { metaKey: true, altKey: true })
  expect(editor.state.doc.nodes[layer.id].fontSize).toBe(17)
  await pressText('-', 'Minus', { metaKey: true, altKey: true })
  expect(editor.state.doc.nodes[layer.id].fontSize).toBe(16)
  await pressText('u', 'KeyU', { metaKey: true })
  await pressText('t', 'KeyT', { ctrlKey: true, altKey: true })
  expect(editor.state.doc.nodes[layer.id].textRuns?.some(run => run.underline)).toBe(true)
  expect(editor.state.doc.nodes[layer.id].textStyle?.letterSpacing).toBeLessThan(0)
  await pressText('l', 'KeyL', { ctrlKey: true, altKey: true })
  expect(Math.abs(editor.state.doc.nodes[layer.id].textStyle?.letterSpacing ?? 0)).toBeLessThan(0.001)
  await pressText('7', 'Digit7', { metaKey: true, shiftKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBe('ordered')
  await pressText('8', 'Digit8', { metaKey: true, shiftKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBe('bullet')
})

test('SketchRunScriptDialog itself refuses to render outside Sketch', async () => {
  const editor = track(new Editor(blank('Run script guard')))
  interfacePreference.set({ uiMode: 'figma' })
  await act(async () => { root.render(<SketchRunScriptDialog editor={editor} />) })
  await act(async () => { requestSketchRunScript(); for (let i = 0; i < 8; i++) await Promise.resolve() })
  expect(document.querySelector('[data-testid="sketch-run-script-input"]')).toBeNull()
  expect(sketchRunScriptOpen()).toBe(false)

  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  await act(async () => { requestSketchRunScript(); for (let i = 0; i < 8; i++) await Promise.resolve() })
  expect(document.querySelector('[data-testid="sketch-run-script-input"]')).not.toBeNull()
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('[data-testid="sketch-run-script-input"]')).toBeNull()
  expect(sketchRunScriptOpen()).toBe(false)
})

test('#5429 Sketch alignment reference is cleared on switch and cannot hijack Figma alignment', async () => {
  applyInterfaceLayout('sketch')
  const editor = await renderApp()
  const doc = blank('Alignment reference isolation')
  const a = node('rectangle', 100, 20, 60, 40)
  const b = node('rectangle', 250, 20, 60, 40)
  const c = node('rectangle', 400, 20, 60, 40)
  for (const shape of [a, b, c]) doc.nodes[shape.id] = shape
  doc.pages[0].children = [a.id, b.id, c.id]
  const ids = [a.id, b.id, c.id]
  const alignedX = () => {
    const plan = editor.selectionAlignmentPlan('x', 'start')
    const patches = new Map(plan.patches.map(({ id, transform }) => [id, transform[4]]))
    return ids.map(id => patches.get(id) ?? editor.state.doc.nodes[id].transform[4])
  }
  await act(async () => {
    editor.load(doc)
    editor.select(ids)
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, alignmentReference: b.id })
  })
  expect(editor.state.alignmentReference).toBe(b.id)
  expect(alignedX()).toEqual([250, 250, 250])

  await switchMode('Figma')
  expect(editor.state.alignmentReference).toBeUndefined()
  expect(editor.state.selection).toEqual(ids)
  expect(alignedX()).toEqual([100, 100, 100])

  // Defense in depth: even a stale reference set directly in Figma cannot redirect alignment.
  await act(async () => { editor.set({ alignmentReference: b.id }) })
  expect(editor.state.alignmentReference).toBe(b.id)
  expect(alignedX()).toEqual([100, 100, 100])
})

function pointer(type: string,x:number,y:number) {
  const e=new dom.window.MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,button:0,buttons:type==='pointerup'?0:1})
  Object.defineProperties(e,{pointerId:{value:7},isPrimary:{value:true},pointerType:{value:'mouse'}})
  canvas().dispatchEvent(e)
}
test.each(['button','preference'] as const)('Sketch eraser cannot survive Figma Design entry (%s) or damage the next drag',async route=>{
  const editor=await renderApp()
  await switchMode('Sketch')
  const shape=await loadShape(editor,'Eraser isolation')
  await act(async()=>{await dispatchEditorCommand(editor,'set-tool-eraser')})
  expect(editor.state.tool).toBe('eraser')
  expect(canvas().classList.contains('canvas-eraser')).toBe(true)
  const before=editor.state.doc
  if(route==='button')await switchMode('Figma')
  else await act(async()=>{interfacePreference.set({uiMode:'figma'})})
  expect(shell().getAttribute('data-ui-mode')).toBe('figma')
  expect(figmaDrawMode()).toBe(false)
  const entered=editor.state.tool
  const ghost=canvas().classList.contains('canvas-eraser')
  expect(editor.state.doc).toEqual(before)
  await act(async()=>{editor.set({view:{x:0,y:0,zoom:1},snap:false,snapPixels:false});canvas().focus()})
  await act(async()=>pointer('pointerdown',60,60))
  await act(async()=>pointer('pointermove',85,72))
  await act(async()=>pointer('pointerup',85,72))
  const result=editor.state.doc.nodes[shape.id]
  expect({entered,ghost,kind:result.kind,x:result.transform[4],y:result.transform[5]}).toEqual({entered:'select',ghost:false,kind:'rectangle',x:45,y:42})
  await act(async()=>editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('leaving Figma Draw explicitly retires its active eraser before the first Design drag',async()=>{
  const editor=await renderApp(),shape=await loadShape(editor,'Draw transition')
  const mode=(label:string)=>document.querySelector<HTMLButtonElement>('.figma-toolbelt-mode button[aria-label="'+label+'"]')!
  await act(async()=>mode('绘制').click())
  expect(figmaDrawMode()).toBe(true)
  await act(async()=>{await dispatchEditorCommand(editor,'set-tool-eraser')})
  expect(editor.state.tool).toBe('eraser')
  const before=editor.state.doc
  await act(async()=>mode('设计').click())
  expect(figmaDrawMode()).toBe(false)
  expect(editor.state.tool).toBe('select')
  expect(canvas().classList.contains('canvas-eraser')).toBe(false)
  await act(async()=>{editor.set({view:{x:0,y:0,zoom:1},snap:false,snapPixels:false});canvas().focus()})
  await act(async()=>pointer('pointerdown',60,60))
  await act(async()=>pointer('pointermove',85,72))
  await act(async()=>pointer('pointerup',85,72))
  const result=editor.state.doc.nodes[shape.id]
  expect([result.kind,result.transform[4],result.transform[5]]).toEqual(['rectangle',45,42])
  await act(async()=>editor.undo())
  expect(editor.state.doc).toEqual(before)
})
test.each(['hand','rectangle'] as const)('shared tool %s remains active across layout switch',async tool=>{
  const editor=await renderApp();await switchMode('Sketch');await loadShape(editor)
  await act(async()=>{await dispatchEditorCommand(editor,('set-tool-'+tool) as import('./editor-commands').EditorCommand)})
  expect(editor.state.tool).toBe(tool)
  const before=editor.state.doc
  await switchMode('Figma')
  expect(editor.state.tool).toBe(tool)
  expect(editor.state.doc).toEqual(before)
})
test('Sketch pencil resets to select when switching into Figma Design (#6705)',async()=>{
  const editor=await renderApp();await switchMode('Sketch');await loadShape(editor)
  await act(async()=>{await dispatchEditorCommand(editor,'set-tool-pencil')})
  expect(editor.state.tool).toBe('pencil')
  const before=editor.state.doc
  await switchMode('Figma')
  expect(figmaDrawMode()).toBe(false)
  expect(editor.state.tool).toBe('select')
  expect(editor.state.doc).toEqual(before)
})

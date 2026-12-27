// Focused regressions for #5358: dual-layout shortcut/menu isolation, Sketch
// search/filter isolation, vector edit retention, overlay-safe layout chords,
// toast cleanup and opposite-profile/keyboard-layout isolation. jsdom + real
// Editor/WASM/React production paths only; no Electron/GPU acceptance claim.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { dispatchEditorCommand, isSketchRoundedRectangleMode } from './editor-commands'
import { Editor } from './engine'
import { FIGMA_LAYOUT_COMBO, SKETCH_LAYOUT_COMBO, applyInterfaceLayout, interfaceLayoutFromShortcut } from './interface-layout'
import { interfacePreference, isReservedSketchCommandBarCombo, sketchCommandBarCombo } from './interface-preference'
import { Layers } from './Layers'
import * as localStore from './local-store'
import { blank, node } from './model'
import { resolveShortcut, shortcutBindingForCommand, shortcutBindings, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { shortcutPreference } from './shortcut-preference'
import * as startupPreview from './startup-preview'
import { installDom, installTestGlobals } from './test-dom'
// @ts-expect-error desktop host module has no TypeScript declarations
import { linuxCommandMenu } from '../../design-desktop/src/app-menu-template.mjs'
import sketchPrototypeMenu from '../../design-desktop/src/sketch-prototype-menu.json'

const bootstrap = await vi.hoisted(async () => {
  const { installDom: installBootstrapDom } = await import('./test-dom')
  return installBootstrapDom(['window', 'document', 'navigator'])
})
bootstrap.window.close()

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
async function flush() {
  await act(async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}
async function waitFor(selector: string) {
  await act(async () => { await vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull()) })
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
  setPlatform('MacIntel')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  for (const editor of new Set(editors)) editor.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  document.body.replaceChildren()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

const canvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
const shell = () => document.querySelector<HTMLElement>('.editor-shell')!
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')]
  .find(item => item.textContent?.includes(text))!
const modeButton = (name: 'Figma' | 'Sketch') => [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')]
  .find(item => item.textContent === name)!

async function renderApp() {
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = button('继续编辑')
  expect(resume).toBeTruthy()
  await act(async () => {
    resume.click()
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  expect(canvas()).not.toBeNull()
  expect(appEditor).toBeDefined()
  return appEditor!
}
async function loadShape(editor: Editor, name = 'Layout isolation 5358') {
  const doc = blank(name)
  const shape = node('rectangle', 20, 30, 80, 60)
  shape.name = 'Rect One'
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  await act(async () => {
    editor.load(doc)
    editor.select([shape.id])
    editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  })
  return shape
}
async function switchMode(name: 'Figma' | 'Sketch') {
  await act(async () => {
    modeButton(name).click()
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
}
async function press(target: EventTarget, key: string, code: string, modifiers: KeyboardEventInit) {
  const event = new dom.window.KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...modifiers })
  await act(async () => {
    target.dispatchEvent(event)
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  return event
}

function menuRows(interfaceMode: 'figma' | 'sketch') {
  return linuxCommandMenu({
    interfaceMode, interfaceLocale: 'en', figmaKeyboardLayout: 'us-qwerty',
    shortcutProfile: interfaceMode === 'sketch' ? 'sketch-like' : 'figma-like',
    sketchView: {
      prototyping: false, selection: true, highlight: true, guides: true, resolved: false,
      rulers: false, grid: false, layout: false, minimap: false, comments: true,
      commandBar: 'Mod+K', renameFormat: false, pixelFitting: false,
    },
    figmaView: { pixelGrid: false, layoutGrids: false, rulers: false, outlines: false, pixelPreview: false },
    figmaPropertyLabels: false, figmaReview: { comments: true, annotations: true }, guidesLocked: false,
    editHistory: { canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' },
    sketchLibrarySwap: 'none', sketchPrototypeMenu, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: false, sketchPathAction: 'close',
    sketchThumbnailChecked: false, sketchStackState: null, sketchSharedStyleState: null,
    enabled: undefined,
  }) as { command: string; label: string; shortcut: string }[][]
}

function key(value: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key: value,
    code: value.length === 1 && /[a-z]/i.test(value) ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
  }
}

test('#5358 Sketch export-design-copy has no colliding chord and layout chords are reserved', () => {
  const sketchFile = menuRows('sketch').flat()
  expect(sketchFile.find(row => row.command === 'saveAs')?.shortcut).toBe('Alt+Shift+Ctrl+S')
  expect(sketchFile.find(row => row.command === 'duplicate-document')?.shortcut).toBe('Ctrl+Shift+S')
  const figmaFile = menuRows('figma').flat()
  expect(figmaFile.find(row => row.command === 'saveAs')?.shortcut).toBe('')
  expect(figmaFile.find(row => row.command === 'convert-to-slot')?.shortcut).toBe('Ctrl+Shift+S')
  expect(isReservedSketchCommandBarCombo(SKETCH_LAYOUT_COMBO)).toBe(true)
  expect(sketchCommandBarCombo(SKETCH_LAYOUT_COMBO)).toBe('Mod+K')
  expect(interfaceLayoutFromShortcut({ key: '¬', code: 'KeyL', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true })).toBe('sketch')
  expect(interfaceLayoutFromShortcut({ key: 'ƒ', code: 'KeyF', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true })).toBe('figma')
  for (const profile of ['figma-like', 'sketch-like'] as const) {
    const combos = shortcutBindings({ profile, platform: 'mac', desktop: true, uiMode: 'figma' }).map(binding => binding.combo)
    expect(combos).not.toContain(FIGMA_LAYOUT_COMBO)
    expect(combos).not.toContain(SKETCH_LAYOUT_COMBO)
  }
})

test('#5358 opposite profiles and Figma keyboard layout do not leak across layouts', async () => {
  const sketchWithFigma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'sketch', profileExplicit: true }
  expect(resolveShortcut(key('b'), sketchWithFigma)?.command).not.toBe('set-tool-code-block')
  expect(resolveShortcut(key('y'), sketchWithFigma)?.command).not.toBe('set-tool-annotate')
  expect(resolveShortcut(key('q'), sketchWithFigma)?.command).not.toBe('set-tool-vector-lasso')

  const figmaWithSketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'figma', profileExplicit: true }
  expect(resolveShortcut(key('g'), figmaWithSketch)?.command).not.toBe('set-tool-graphic')
  expect(resolveShortcut(key('u'), figmaWithSketch)?.command).not.toBe('set-tool-rounded-rectangle')
  expect(resolveShortcut(key('Á', { metaKey: true, altKey: true, shiftKey: true }), figmaWithSketch)?.command)
    .not.toBe('sketch-detach-all-contents')
  expect(resolveShortcut(key('I', { metaKey: true, shiftKey: true }), figmaWithSketch)?.command).not.toBe('sketch-ignore-stack')

  const doc = blank('Opposite profile guard')
  const shape = node('rectangle', 0, 0, 40, 30)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = track(new Editor(doc))
  interfacePreference.set({ uiMode: 'figma' })
  await dispatchEditorCommand(editor, 'set-tool-rounded-rectangle')
  expect(editor.state.tool).toBe('select')
  expect(isSketchRoundedRectangleMode(editor)).toBe(false)
  await dispatchEditorCommand(editor, 'set-tool-graphic')
  expect(editor.state.tool).toBe('select')

  // Sketch's native profile ignores the Figma keyboard layout, while an explicit figma-like profile honors it (#7737).
  const sketchNativeGerman: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch', keyboardLayout: 'de-qwertz' }
  const sketchExplicitFigmaGerman: ShortcutContext = { ...sketchWithFigma, keyboardLayout: 'de-qwertz' }
  const figmaGerman = { ...figmaWithSketch, profile: 'figma-like' as const, keyboardLayout: 'de-qwertz' as const }
  expect(shortcutBindingForCommand(shortcutBindings(sketchNativeGerman), 'toggle-ui')?.combo).toBe('Mod+.')
  expect(shortcutBindingForCommand(shortcutBindings(sketchExplicitFigmaGerman), 'select-parent')?.combo).toBe('#')
  expect(shortcutBindingForCommand(shortcutBindings(figmaGerman), 'select-parent')?.combo).toBe('#')
})

test('#5358 Sketch search and filters stay out of the Figma layer tree and provide their own clear path', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Layer filters')
  const shape = node('rectangle', 10, 20, 80, 60)
  shape.name = 'Rect One'
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = track(new Editor(doc))
  editor.select([shape.id])
  await act(async () => { root.render(<Layers editor={editor} />); for (let i = 0; i < 20; i++) await Promise.resolve() })
  const tree = () => document.querySelector('[role="tree"]')?.textContent ?? ''
  expect(tree()).toContain('Rect One')
  const search = document.querySelector<HTMLInputElement>('.sketch-layer-search input[data-sketch-layer-search]')!
  expect(search).not.toBeNull()
  await act(async () => {
    search.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'nonexistent_xyz')
    search.dispatchEvent(new Event('input', { bubbles: true }))
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await flush()
  expect(search.value).toBe('nonexistent_xyz')
  expect(tree()).not.toContain('Rect One')
  const details = document.querySelector<HTMLDetailsElement>('.sketch-layer-filters')!
  details.open = true
  const groupFilter = details.querySelector<HTMLButtonElement>('[data-layer-filter="group"]')!
  await act(async () => { groupFilter.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(groupFilter.getAttribute('aria-pressed')).toBe('true')
  expect(tree()).not.toContain('Rect One')

  await act(async () => {
    interfacePreference.set({ uiMode: 'figma' })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await flush()
  expect(document.querySelector('.sketch-layer-search')).toBeNull()
  expect(tree()).toContain('Rect One')
  expect(document.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
  const figmaSearch = document.querySelector<HTMLButtonElement>('button[aria-label="搜索图层"]')!
  await act(async () => { figmaSearch.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(document.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
  await act(async () => { document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  const figmaChips = [...document.querySelectorAll<HTMLButtonElement>('.figma-layer-type-filters [data-layer-filter]')]
  expect(figmaChips).toHaveLength(5)
  expect(figmaChips.every(chip => chip.getAttribute('aria-pressed') === 'false')).toBe(true)
  expect(document.querySelector('[data-testid="clear-layer-filters"]')).toBeNull()
  const shapeChip = figmaChips.find(chip => chip.dataset.layerFilter === 'shape')!
  await act(async () => { shapeChip.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(shapeChip.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('[data-testid="clear-layer-filters"]')).not.toBeNull()
  await act(async () => { figmaSearch.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(tree()).toContain('Rect One')
  expect(document.querySelector('[data-testid="figma-layer-type-filters"]')).not.toBeNull()
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="clear-layer-filters"]')!.click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(document.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
  expect(tree()).toContain('Rect One')
})

test('#5358 layout chords override open context menus and the Figma variables workspace', async () => {
  const editor = await renderApp()
  await loadShape(editor)
  await act(async () => {
    canvas().dispatchEvent(new dom.window.MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 460, clientY: 320,
    }))
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(document.querySelector('.canvas-context-menu')).not.toBeNull()
  const menuTarget = document.activeElement ?? document.querySelector('.canvas-context-menu')!
  const toSketch = await press(menuTarget, '¬', 'KeyL', { metaKey: true, altKey: true, shiftKey: true })
  expect(toSketch.defaultPrevented).toBe(true)
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(shell().getAttribute('data-ui-mode')).toBe('sketch')
  expect(document.querySelector('.canvas-context-menu')).toBeNull()

  await act(async () => {
    canvas().dispatchEvent(new dom.window.MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: 460, clientY: 320,
    }))
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(document.querySelector('.canvas-context-menu')).not.toBeNull()
  const toFigma = await press(document.activeElement ?? canvas(), 'ƒ', 'KeyF', { metaKey: true, altKey: true, shiftKey: true })
  expect(toFigma.defaultPrevented).toBe(true)
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  expect(document.querySelector('.canvas-context-menu')).toBeNull()

  const variablesButton = document.querySelector<HTMLButtonElement>('.workspace-rail button[aria-label="变量"]')!
  expect(variablesButton).not.toBeNull()
  await act(async () => {
    variablesButton.click()
    await vi.dynamicImportSettled()
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await waitFor('#variables-workspace')
  const returnButton = document.querySelector<HTMLButtonElement>('#variables-workspace .variables-return')
  expect(returnButton).not.toBeNull()
  await act(async () => { returnButton!.focus() })
  const fromVariables = await press(returnButton!, '¬', 'KeyL', { metaKey: true, altKey: true, shiftKey: true })
  expect(fromVariables.defaultPrevented).toBe(true)
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(document.querySelector('#variables-workspace')).toBeNull()
})

test('#5358 Sketch to Figma keeps vector anchors and neither switch emits a ready toast', async () => {
  const editor = await renderApp()
  const shape = await loadShape(editor)
  expect(editor.state.message).toBe('设计已打开')
  await switchMode('Sketch')
  expect(editor.state.message).not.toBe('就绪')
  await act(async () => {
    editor.select([shape.id])
    editor.set({ tool: 'vector', editingVertex: 'anchor-a', editingVertices: ['anchor-a', 'anchor-b'] })
  })
  await switchMode('Figma')
  expect(shell().getAttribute('data-ui-mode')).toBe('figma')
  expect(editor.state.tool).toBe('vector')
  expect(editor.state.editingVertex).toBe('anchor-a')
  expect(editor.state.editingVertices).toEqual(['anchor-a', 'anchor-b'])
  expect(editor.state.message).not.toBe('就绪')
  expect([...document.querySelectorAll('footer')].some(footer =>
    !footer.hasAttribute('hidden') && footer.textContent?.includes('就绪'))).toBe(false)

  await act(async () => { applyInterfaceLayout('sketch') })
  expect(editor.state.message).not.toBe('就绪')
  await act(async () => { applyInterfaceLayout('figma') })
  expect(editor.state.message).not.toBe('就绪')
})

test('#5849 Layers show zero-match state, Escape clears type filters, and focus hint follows platform', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  setPlatform('Win32')
  const doc = blank('Layers zero match')
  const shape = node('rectangle', 10, 20, 80, 60)
  shape.name = 'Rect One'
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = track(new Editor(doc))
  await act(async () => { root.render(<Layers editor={editor} />); for (let i = 0; i < 20; i++) await Promise.resolve() })
  const search = document.querySelector<HTMLInputElement>('.sketch-layer-search input[data-sketch-layer-search]')!
  const related = document.querySelector<HTMLButtonElement>('.sketch-focus-list')!
  expect(related.getAttribute('aria-keyshortcuts')).toBe('Alt+Shift+F')
  expect(related.getAttribute('title')).toContain('(Alt+Shift+F)')
  await act(async () => {
    search.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'no_such_layer')
    search.dispatchEvent(new Event('input', { bubbles: true }))
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await flush()
  expect(document.querySelector('[data-testid="layers-empty-state"]')?.textContent).toBe('No matching layers')
  const details = document.querySelector<HTMLDetailsElement>('.sketch-layer-filters')!
  const groupFilter = details.querySelector<HTMLButtonElement>('[data-layer-filter="group"]')!
  await act(async () => {
    details.open = true
    details.dispatchEvent(new Event('toggle'))
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  await act(async () => { groupFilter.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(groupFilter.getAttribute('aria-pressed')).toBe('true')
  await act(async () => {
    search.focus()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  await act(async () => {
    search.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(search.value).toBe('')
  expect(details.open).toBe(false)
  expect(groupFilter.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('[data-testid="layers-empty-state"]')).not.toBeNull()
  await act(async () => {
    search.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(groupFilter.getAttribute('aria-pressed')).toBe('false')
  expect(document.querySelector('[data-testid="layers-empty-state"]')).toBeNull()
  expect(document.querySelector('[role="tree"]')?.textContent).toContain('Rect One')

  setPlatform('MacIntel')
  await act(async () => { root.render(<Layers editor={editor} />); for (let i = 0; i < 10; i++) await Promise.resolve() })
  const macRelated = document.querySelector<HTMLButtonElement>('.sketch-focus-list')!
  expect(macRelated.getAttribute('aria-keyshortcuts')).toBe('Control+F')
  expect(macRelated.getAttribute('title')).toContain('(Ctrl+F)')

  await act(async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await flush()
  expect(document.querySelector('[data-testid="figma-layer-type-filters"]')).toBeNull()
  const figmaSearch = document.querySelector<HTMLButtonElement>('button[aria-label="Search layers"]')!
  await act(async () => { figmaSearch.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  await act(async () => { document.querySelector<HTMLButtonElement>('.windows-find-bar button[aria-expanded]')!.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  const textChip = document.querySelector<HTMLButtonElement>('.figma-layer-type-filters [data-layer-filter="text"]')!
  await act(async () => { textChip.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  await act(async () => { figmaSearch.click(); for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(document.querySelector('[data-testid="layers-empty-state"]')?.textContent).toBe('No matching layers')
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-testid="clear-layer-filters"]')!.click()
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(document.querySelector('[data-testid="layers-empty-state"]')).toBeNull()
})


test('#6103 Figma DesignTools and SpecificationDialog close when switching to Sketch', async () => {
  await renderApp()
  await act(async () => {
    window.dispatchEvent(new dom.window.CustomEvent('futureox-open-panel', { detail: { panel: 'variables' } }))
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await waitFor('.design-tools')
  expect(document.querySelector('.design-tools')).not.toBeNull()
  await switchMode('Sketch')
  expect(document.querySelector('.design-tools')).toBeNull()
  const source = await import('node:fs/promises').then(async fs => fs.readFile((await import('node:url')).fileURLToPath(new URL('./App.tsx', import.meta.url)), 'utf8'))
  const cleanup = source.slice(source.indexOf('const uiModeSwitch = useRef(uiMode)'), source.indexOf('useLayoutEffect(() => { setSketchComponents(false) }', source.indexOf('const uiModeSwitch')))
  expect(cleanup).toContain('setSpecification(null)')
  expect(cleanup).toContain('setShowTools(false)')
  expect(cleanup).toContain('setSpecification(null); setShowTools(false)')
})

test('#6104 App chrome shortcuts honor decoupled profiles and per-scheme custom overrides', async () => {
  await renderApp()
  expect(document.querySelector('.layers-panel')?.getAttribute('aria-label')).toBe('页面与图层')
  await act(async () => {
    shortcutPreference.setMode('sketch-like')
    canvas().focus()
  })
  // Option+2 is not a panel chord in the Sketch profile even while Figma is active.
  const ignored = await press(canvas(), '™', 'Digit2', { altKey: true })
  expect(ignored.defaultPrevented).toBe(false)
  expect(document.querySelector('.layers-panel')?.getAttribute('aria-label')).toBe('页面与图层')
  await act(async () => {
    shortcutPreference.reset()
    interfacePreference.set({ shortcutOverrides: { figma: { 'interface-scale-in': 'Mod+Alt+9' }, sketch: {} } })
    canvas().focus()
  })
  const custom = await press(canvas(), '9', 'Digit9', { metaKey: true, altKey: true })
  expect(custom.defaultPrevented).toBe(true)
  expect(interfacePreference.getSnapshot().interfaceScale).toBeCloseTo(1.1, 6)
  await act(async () => { interfacePreference.set({ interfaceScale: 1 }); canvas().focus() })
  const old = await press(canvas(), '=', 'Equal', { metaKey: true, altKey: true, shiftKey: true })
  expect(old.defaultPrevented).toBe(false)
  expect(interfacePreference.getSnapshot().interfaceScale).toBe(1)
})

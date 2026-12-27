import { installDom } from './test-dom'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, paint } from './model'
import { emptySystem } from './design-system'
import { SettingsDialog } from './SettingsDialog'
import { ExportPresetsManager } from './ExportPresetsManager'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import { CanvasGuides } from './CanvasGuides'
import { Layers } from './Layers'
import { SketchGridSettingsDialog } from './SketchGridSettingsDialog'
import { SketchToolbarNotices } from './SketchToolbarNotices'
import { applyDefaultExportPreset, exportPresetsPreference, EXPORT_DEFAULT_PRESET_STORAGE_KEY } from './export-presets'
import { savingPreference, SAVING_PREFERENCES_KEY } from './saving-preferences'
import { BufferedAutosave } from './buffered-autosave'
import { SKETCH_LAYER_PREFERENCE_KEY, sketchLayerPreference } from './sketch-layer-preference'
import { createSketchTextStyle, editSketchSharedStyle, linkedTextStyle } from './sketch-text-style'
import { linkedLayerStyle } from './sketch-layer-style'
import { appendImageFiles } from './append-image-files'
import { resolveShapeCreation, createShapeSeed } from './shape-creation'
import { penPointerDown } from './pen-geometry'
import { requestSketchGridDialog, sketchGridFor, sketchGridMap, sketchGridTarget } from './sketch-canvas-grids'
import { interfacePreference } from './interface-preference'
import { registerSketchLibrary, resetSketchLibraryRegistry } from './sketch-library-registry'
import { interfaceLayoutFromShortcut, SKETCH_LAYOUT_COMBO } from './interface-layout'
import { resolveShortcut } from './shortcut-profiles'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { readDesignFile } from './persistence'

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []

function makeEditor(doc = blank('6042')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Node', 'Element', 'Event',
    'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'StorageEvent', 'localStorage', 'FileReader', 'Document',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {}, scrollTo() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  localStorage.clear()
  interfacePreference.reset()
  savingPreference.reset()
  sketchLayerPreference.reset()
  exportPresetsPreference.reset()
  resetSketchLibraryRegistry()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  savingPreference.reset()
  sketchLayerPreference.reset()
  exportPresetsPreference.reset()
  resetSketchLibraryRegistry()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const setInputValue = (input: HTMLInputElement, value: string) => {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
  input.dispatchEvent(new window.Event('change', { bubbles: true }))
}

test('Sketch Settings exposes Plugins with enable, reveal, Update All and Safe Mode notice', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const manifest = JSON.stringify({ name: 'Local Plugin', identifier: 'local.6042', version: '1.0.0', commands: [{ name: 'Run', identifier: 'run', script: 'code.js', handler: 'onRun' }] })
  const figmaManifest = JSON.stringify({ name: 'Figma-only Plugin', id: 'figma.6042', api: '1.0.0', main: 'code.js', editorType: ['figma'] })
  const grant = '00000000-0000-4000-8000-000000000042'
  const setEnabled = vi.fn(async ({ enabled }: { grant: string; enabled: boolean }) => ({ status: 'ok' as const, disabled: !enabled }))
  const reveal = vi.fn(async () => ({ status: 'ok' as const }))
  const catalog = vi.fn(async ({ source }: { source: 'figma' | 'sketch' }) => ({
    status: 'ok' as const, source, truncated: false, fetchedAt: 1,
    items: source === 'sketch' ? [{ id: 'catalog-plugin', source, title: 'Catalog Plugin', version: '2.0.0', updated: '2026-04-02', downloadable: true }] : [],
  }))
  const installCatalog = vi.fn(async () => ({ status: 'ok' as const, source: 'sketch' as const, id: 'catalog-plugin', pluginId: 'local.6042', name: 'Catalog Plugin' }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: {
      version: 1,
      plugins: {
        list: async () => ({ status: 'ok' as const, plugins: [{ grant, id: 'local.6042', name: 'Local Plugin', displayName: 'Local Plugin', manifestPath: 'Contents/Sketch/manifest.json', sketchFiles: ['code.js'], manifestText: manifest }, { grant: '00000000-0000-4000-8000-000000000043', id: 'figma.6042', name: 'Figma-only Plugin', displayName: 'Figma-only Plugin', manifestText: figmaManifest }] }),
        setEnabled, reveal,
        showFolder: async () => ({ status: 'ok' as const }),
        catalog, installCatalog,
        onChanged: () => () => {},
      },
    },
  })
  localStorage.setItem('futureox.plugin-catalog.installed.v1', JSON.stringify({ 'sketch:catalog-plugin': 'local.6042' }))
  localStorage.setItem('futureox.plugin-catalog.installed-meta.v1', JSON.stringify({ 'sketch:catalog-plugin': { pluginId: 'local.6042', version: '1.0.0', updated: '2026-04-01' } }))
  const editor = makeEditor()
  await act(async () => root.render(<SettingsDialog editor={editor} onClose={() => {}} desktop />))
  const pluginsTab = [...document.querySelectorAll<HTMLButtonElement>('.settings-dialog [role="tab"]')].find(tab => tab.textContent === '插件')!
  expect(pluginsTab).toBeTruthy()
  await act(async () => pluginsTab.click())
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  const panel = document.querySelector<HTMLElement>('[data-testid="plugins-settings-panel"]')!
  expect(panel).not.toBeNull()
  expect(panel.textContent).toContain('Local Plugin')
  expect(panel.textContent).not.toContain('Figma-only Plugin')
  expect(panel.querySelector('[data-testid="plugin-settings-enabled-figma.6042"]')).toBeNull()
  const enabled = panel.querySelector<HTMLInputElement>(`[data-testid="plugin-settings-enabled-local.6042"]`)!
  expect(enabled.checked).toBe(true)
  await act(async () => enabled.click())
  expect(setEnabled).toHaveBeenCalledWith({ grant, enabled: false })
  const revealButton = panel.querySelector<HTMLButtonElement>('[data-testid="plugin-settings-reveal-local.6042"]')!
  await act(async () => revealButton.click())
  expect(reveal).toHaveBeenCalledWith({ grant })
  await act(async () => panel.querySelector<HTMLButtonElement>('[data-testid="plugins-update-all"]')!.click())
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(installCatalog).toHaveBeenCalledWith({ source: 'sketch', id: 'catalog-plugin' })
  expect(JSON.parse(localStorage.getItem('futureox.plugin-catalog.installed-meta.v1')!)['sketch:catalog-plugin'].version).toBe('2.0.0')

  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, plugins: { list: async () => ({ status: 'ok' as const, plugins: [], safeMode: true }), onChanged: () => () => {} } },
  })
  await act(async () => root.render(<SettingsDialog key="safe" editor={editor} onClose={() => {}} desktop initialSection="plugins" />))
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(document.querySelector('[data-testid="plugins-safe-mode-banner"]')?.textContent).toContain('安全模式')
})

test('Auto Save toggle persists and stops background autosave; restoring defaults enables it', async () => {
  vi.useFakeTimers()
  try {
    const editor = makeEditor()
    await act(async () => root.render(<SettingsDialog editor={editor} onClose={() => {}} />))
    const toggle = document.querySelector<HTMLInputElement>('[data-testid="auto-save-toggle"]')!
    expect(toggle.checked).toBe(true)
    await act(async () => toggle.click())
    expect(savingPreference.getSnapshot().autoSave).toBe(false)
    expect(JSON.parse(localStorage.getItem(SAVING_PREFERENCES_KEY)!).autoSave).toBe(false)
    let saves = 0
    const autosave = new BufferedAutosave(async () => { saves += 1 }, () => {})
    autosave.schedule(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(saves).toBe(0)
    savingPreference.set({ autoSave: true })
    autosave.schedule(10)
    savingPreference.set({ autoSave: false })
    await vi.advanceTimersByTimeAsync(1000)
    expect(saves).toBe(0)
    savingPreference.set({ autoSave: true })
    autosave.schedule(0)
    await vi.advanceTimersByTimeAsync(1000)
    expect(saves).toBe(1)
    autosave.cancel()
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.settings-dialog button')].find(button => button.textContent === '恢复偏好默认值')!.click())
    expect(savingPreference.getSnapshot().autoSave).toBe(true)
  } finally { vi.useRealTimers() }
})

test('Layers preferences control new style defaults, image fit, Shift proportions and pen endpoint closing', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const editor = makeEditor()
  const text = node('text', 0, 0, 120, 40)
  text.text = 'Hello'
  text.textStyle = defaultTextStyle()
  const rect = node('rectangle', 0, 0, 120, 60)
  rect.radii = [8, 8, 8, 8]
  editor.change('fixtures', doc => {
    doc.designSystem = emptySystem()
    doc.nodes[text.id] = text
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [text.id, rect.id]
  })
  sketchLayerPreference.set({ newTextStyleIncludeColor: false, newTextStyleIncludeAlignment: false, newLayerStyleIncludeCorners: false })
  editor.select([text.id])
  const plainTextStyle = createSketchTextStyle(editor, 'No Color Style')!
  const plain = linkedTextStyle(editor.state.doc, editor.state.doc.nodes[text.id])!.style.value as Record<string, unknown>
  expect(plain.includeColor).toBe(false)
  expect(plain.includeAlignment).toBe(false)
  // A disabled style keeps its authored value for re-enabling (#6041).
  expect(plain.color).toBe(text.fills[0].color)
  expect(plainTextStyle).toBeTruthy()
  editor.select([rect.id])
  expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(true)
  expect(linkedLayerStyle(editor.state.doc, editor.state.doc.nodes[rect.id])!.style.sketchCorners).toBeUndefined()
  sketchLayerPreference.set({ newTextStyleIncludeColor: true, newTextStyleIncludeAlignment: true, newLayerStyleIncludeCorners: true })
  editor.select([text.id])
  createSketchTextStyle(editor, 'Default Color Style')
  const full = linkedTextStyle(editor.state.doc, editor.state.doc.nodes[text.id])!.style.value as Record<string, unknown>
  expect(full.includeColor).not.toBe(false)
  expect(full.includeAlignment).not.toBe(false)
  expect(full.color).toBeDefined()
  const cornerNode = node('rectangle', 200, 0, 80, 80)
  cornerNode.radii = [6, 6, 6, 6]
  editor.change('add corner node', doc => {
    doc.nodes[cornerNode.id] = cornerNode
    doc.pages[0].children.push(cornerNode.id)
  })
  editor.select([cornerNode.id])
  expect(editSketchSharedStyle(editor, 'sketch-style-create')).toBe(true)
  expect(linkedLayerStyle(editor.state.doc, editor.state.doc.nodes[cornerNode.id])!.style.sketchCorners?.radii).toEqual([6, 6, 6, 6])

  const frame = node('frame', 0, 0, 100, 50)
  editor.change('frame fixture', doc => {
    doc.nodes[frame.id] = frame
    doc.pages[0].children.push(frame.id)
  })
  editor.select([frame.id])
  const file = new File(['x'], 'photo.png', { type: 'image/png' })
  const decode = async () => ({ uri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', width: 400, height: 400 })
  sketchLayerPreference.set({ importImageScaleToFit: false })
  await appendImageFiles(editor, [file], { x: 50, y: 25 }, decode)
  const rootImage = Object.values(editor.state.doc.nodes).find(item => item.fills.some(fill => fill.kind === 'image' && fill.image))!
  expect(rootImage.width).toBe(400)
  editor.undo()
  sketchLayerPreference.set({ importImageScaleToFit: true })
  await appendImageFiles(editor, [file], { x: 50, y: 25 }, decode)
  const fitted = Object.values(editor.state.doc.nodes).find(item => item.fills.some(fill => fill.kind === 'image' && fill.image))!
  expect(editor.state.doc.nodes[frame.id].children).toContain(fitted.id)
  expect(fitted.width).toBe(50)
  expect(fitted.height).toBe(50)

  interfacePreference.set({ uiMode: 'sketch' })
  const seed = createShapeSeed('rectangle', 'shape-seed')
  sketchLayerPreference.set({ lockProportionsWithShift: false })
  const free = resolveShapeCreation(seed, { anchor: { x: 0, y: 0 }, pointer: { x: 120, y: 40 }, screenDistance: 130, shift: true })
  expect(free.node.width).not.toBe(free.node.height)
  sketchLayerPreference.set({ lockProportionsWithShift: true })
  const locked = resolveShapeCreation(seed, { anchor: { x: 0, y: 0 }, pointer: { x: 120, y: 40 }, screenDistance: 130, shift: true })
  expect(locked.node.width).toBe(locked.node.height)

  let draft = penPointerDown({ network: { vertices: [], edges: [], fillRule: 'evenodd' }, last: null, first: null }, { x: 0, y: 0 }, false, 8).draft
  draft = penPointerDown(draft, { x: 80, y: 0 }, false, 8).draft
  sketchLayerPreference.set({ closePathOnEndpoints: true })
  const closedOnLast = penPointerDown(draft, { x: 80, y: 0 }, false, 8)
  expect(closedOnLast.draft.closed).toBe(true)
  sketchLayerPreference.set({ closePathOnEndpoints: false })
  const noClose = penPointerDown(draft, { x: 0, y: 0 }, false, 8)
  expect(noClose.draft.closed).not.toBe(true)
})

test('default export preset radio persists and applies to newly marked exports', async () => {
  await act(async () => root.render(<ExportPresetsManager />))
  const webRadio = document.querySelector<HTMLInputElement>('[data-testid="export-preset-default-web"]')!
  expect(webRadio.checked).toBe(false)
  await act(async () => webRadio.click())
  expect(exportPresetsPreference.getDefaultPresetId()).toBe('web')
  expect(localStorage.getItem(EXPORT_DEFAULT_PRESET_STORAGE_KEY)).toBe('web')
  expect(document.querySelector<HTMLInputElement>('[data-testid="export-preset-default-web"]')!.checked).toBe(true)
  const doc = blank('Default preset')
  const layer = node('rectangle', 0, 0, 20, 20)
  doc.nodes[layer.id] = layer
  doc.pages[0].children.push(layer.id)
  expect(applyDefaultExportPreset(doc, layer)).toBe(true)
  expect(layer.exportSettings?.map(setting => `${setting.scale}x ${setting.format}`)).toEqual(['1x png', '2x png', '1x webp', '2x webp'])
  await act(async () => exportPresetsPreference.deletePreset('web'))
  expect(exportPresetsPreference.getDefaultPresetId()).toBeNull()
})

test('clicking Sketch rulers creates guides while dragging an existing guide to its ruler still deletes it', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  localStorage.setItem('forma.ruler-units.v1', 'px')
  const editor = makeEditor()
  editor.set({ rulers: true, tool: 'select' })
  const view = { x: 0, y: 0, zoom: 1 }, size = { width: 800, height: 600 }
  const Harness = () => {
    const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
    return <CanvasGuides editor={editor} view={view} size={size} intercept={() => false} entries={[]} />
  }
  await act(async () => root.render(<Harness />))
  const layer = document.querySelector<HTMLElement>('.canvas-guide-layer')!
  vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} })
  const fire = (target: Element, type: string, x: number, y: number) => {
    const event = new window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    target.dispatchEvent(event)
  }
  await act(async () => {
    fire(document.querySelector('[data-testid="horizontal-ruler"]')!, 'pointerdown', 40, 5)
    fire(layer, 'pointerup', 40, 5)
  })
  expect(editor.state.doc.pages[0].guides).toHaveLength(1)
  expect(editor.state.doc.pages[0].guides![0].axis).toBe('y')
  await act(async () => {
    fire(document.querySelector('[data-testid="vertical-ruler"]')!, 'pointerdown', 5, 100)
    fire(layer, 'pointerup', 5, 100)
  })
  expect(editor.state.doc.pages[0].guides).toHaveLength(2)
  expect(editor.state.doc.pages[0].guides![1].axis).toBe('x')
  const horizontalGuide = document.querySelectorAll('[data-testid="ruler-guide"] line')[1]
  await act(async () => {
    fire(horizontalGuide, 'pointerdown', 40, 5)
    fire(layer, 'pointermove', 40, 5)
    fire(layer, 'pointerup', 40, 5)
  })
  expect(editor.state.doc.pages[0].guides).toHaveLength(1)
})

test('multi-selected frames open Grid Settings and apply to every selected frame', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Multi frame grid')
  const a = node('frame', 0, 0, 200, 100), b = node('frame', 240, 0, 200, 100)
  a.name = 'A'; b.name = 'B'
  doc.nodes[a.id] = a; doc.nodes[b.id] = b
  doc.pages[0].children = [a.id, b.id]
  const editor = makeEditor(doc)
  editor.select([a.id, b.id])
  expect(sketchGridTarget(editor)?.frameIds).toEqual([a.id, b.id])
  await act(async () => root.render(<SketchGridSettingsDialog available editor={editor} />))
  await act(async () => { expect(requestSketchGridDialog(editor, 'square')).toBe(true); for (let i = 0; i < 5; i++) await Promise.resolve() })
  expect(document.querySelector('[data-testid="sketch-grid-settings"]')?.textContent).toContain('2 个画框')
  await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(button => button.textContent === '确认')!.click())
  const map = sketchGridMap(editor.state.doc)
  expect(sketchGridFor(map, a.id).square).toBeTruthy()
  expect(sketchGridFor(map, b.id).square).toBeTruthy()
  expect(editor.state.grid).toBe(true)
})

test('Sketch layer tree renders component icons purple even when unselected', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const doc = blank('Purple icon')
  const component = node('frame', 0, 0, 80, 40)
  component.name = 'Button'
  component.component = { variants: {}, properties: {} }
  component.fills = []
  component.strokes = []
  doc.nodes[component.id] = component
  doc.pages[0].children = [component.id]
  const editor = makeEditor(doc)
  await act(async () => root.render(<Layers editor={editor} />))
  const row = document.querySelector<HTMLElement>(`[data-testid="layer-${component.id}"]`)!
  expect(row.classList.contains('selected')).toBe(false)
  const icon = row.querySelector<SVGElement>('svg[data-sketch-glyph]')!
  expect(icon.getAttribute('data-sketch-glyph')).toBe('component')
  expect(icon.getAttribute('stroke')).toContain('--figma-component-purple')
  expect(icon.style.color).toContain('--figma-component-purple')
})

test('Sketch toolbar shows missing-font and library-update notices; PDF order defaults follow RTL frame order', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchFrameOrder: 'rtl' })
  const doc = blank('Notices')
  doc.schemaVersion = 4
  const text = node('text', 0, 0, 100, 30)
  text.text = 'Missing'
  text.fontSize = 16
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  text.fills = [paint('#000000')]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const system = emptySystem()
  system.fontSources = { [text.id]: { style: 'MissingFont-Regular' } }
  system.libraries['lib-6042'] = { name: 'Lib', version: 1, digest: 'old-digest', componentIds: [], nodeMap: {} }
  doc.designSystem = system
  const editor = makeEditor(doc)
  registerSketchLibrary({ id: 'lib-6042', name: 'Lib', version: 2, digest: 'new-digest' })
  const onFonts = vi.fn(), onLibraries = vi.fn()
  await act(async () => root.render(<SketchToolbarNotices editor={editor} locale="zh-CN" onOpenFonts={onFonts} onOpenLibraries={onLibraries} />))
  const fontBadge = document.querySelector<HTMLButtonElement>('[data-testid="header-missing-fonts-badge"]')!
  const libraryBadge = document.querySelector<HTMLButtonElement>('[data-testid="header-library-updates-badge"]')!
  expect(fontBadge).not.toBeNull()
  expect(libraryBadge).not.toBeNull()
  await act(async () => fontBadge.click())
  await act(async () => libraryBadge.click())
  expect(onFonts).toHaveBeenCalledOnce()
  expect(onLibraries).toHaveBeenCalledOnce()

  const first = node('frame', 0, 0, 100, 80), second = node('frame', 200, 0, 100, 80)
  editor.change('pdf frames', draft => {
    draft.nodes[first.id] = first; draft.nodes[second.id] = second
    draft.pages[0].children = [first.id, second.id]
  })
  await act(async () => root.render(<ExportFramesPdfDialog editor={editor} onClose={() => {}} />))
  const order = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-order"]')!
  expect(order.textContent).toContain('从右到左')
})

test('Sketch Layers settings expose and persist style, import, drawing and editing defaults', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const editor = makeEditor()
  await act(async () => root.render(<SettingsDialog editor={editor} onClose={() => {}} initialSection="layers" />))
  const controls = [
    ['sketch-new-text-style-include-color', 'newTextStyleIncludeColor'],
    ['sketch-new-text-style-include-alignment', 'newTextStyleIncludeAlignment'],
    ['sketch-new-layer-style-include-corners', 'newLayerStyleIncludeCorners'],
    ['sketch-import-image-scale-to-fit', 'importImageScaleToFit'],
    ['sketch-import-pdf-as-vector', 'importPdfAsVector'],
    ['sketch-lock-proportions-shift', 'lockProportionsWithShift'],
    ['sketch-close-path-on-endpoints', 'closePathOnEndpoints'],
  ] as const
  for (const [testID, key] of controls) {
    const input = document.querySelector<HTMLInputElement>(`[data-testid="${testID}"]`)!
    expect(input).not.toBeNull()
    const before = sketchLayerPreference.getSnapshot()[key]
    await act(async () => input.click())
    expect(sketchLayerPreference.getSnapshot()[key]).toBe(!before)
  }
  const persisted = JSON.parse(localStorage.getItem(SKETCH_LAYER_PREFERENCE_KEY)!) as Record<string, boolean>
  expect(persisted.importImageScaleToFit).toBe(true)
  expect(persisted.importPdfAsVector).toBe(false)
  expect(persisted.newTextStyleIncludeColor).toBe(true)
  expect(persisted.newTextStyleIncludeAlignment).toBe(true)
  expect(persisted.closePathOnEndpoints).toBe(false)
})

test('Sketch shortcuts keep Option+Shift+Cmd+S for Save As and expose Create Version and Copy Link', async () => {
  const context = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true } as const
  expect(SKETCH_LAYOUT_COMBO).toBe('Mod+Alt+Shift+L')
  expect(interfaceLayoutFromShortcut({ key: 'Í', code: 'KeyS', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true })).toBeNull()
  expect(interfaceLayoutFromShortcut({ key: 's', code: 'KeyS', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true })).toBeNull()
  expect(interfaceLayoutFromShortcut({ key: '¬', code: 'KeyL', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true })).toBe('sketch')
  const base = { repeat: false, isComposing: false, defaultPrevented: false }
  expect(resolveShortcut({ ...base, key: 'Í', code: 'KeyS', metaKey: true, ctrlKey: false, altKey: true, shiftKey: true }, context)).toBeNull()
  expect(resolveShortcut({ ...base, key: 's', code: 'KeyS', metaKey: true, ctrlKey: true, altKey: false, shiftKey: false }, context)?.command).toBe('save-version-history')
  expect(resolveShortcut({ ...base, key: 'c', code: 'KeyC', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }, context)?.command).toBe('copy-link')
  expect(resolveShortcut({ ...base, key: 's', code: 'KeyS', metaKey: true, ctrlKey: true, altKey: false, shiftKey: false }, { ...context, uiMode: 'figma', profile: 'figma-like' })).toBeNull()

  const write = vi.fn(async () => ({ status: 'ok' as const }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: { version: 1, clipboard: { write } } })
  const doc = blank('Copy link')
  const shape = node('rectangle', 0, 0, 40, 40)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = makeEditor(doc)
  editor.select([shape.id])
  const prevented = vi.fn()
  const handled = await dispatchEditorShortcut(editor, {
    ...base, key: 'c', code: 'KeyC', metaKey: true, ctrlKey: false, altKey: false, shiftKey: true,
    target: host, preventDefault: prevented,
  }, context)
  expect(handled).toBe(true)
  expect(prevented).toHaveBeenCalledOnce()
  expect(write).toHaveBeenCalledWith({ text: `futureox-design:${doc.id}?node-id=${encodeURIComponent(shape.id)}` })
})

test('PDF import preference rasterizes a local PDF only when vector import is off', async () => {
  const stream = '0 0 m 100 0 l 100 50 l 0 50 l h f'
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 50] /Contents 4 0 R /Resources << >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ]
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = []
  for (const object of objects) { offsets.push(pdf.length); pdf += object }
  const xref = pdf.length
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  expect(sketchLayerPreference.getSnapshot().importPdfAsVector).toBe(true)
  sketchLayerPreference.set({ importPdfAsVector: false })
  const imported = await readDesignFile(new File([pdf], 'poster.pdf', { type: 'application/pdf' }))
  expect(imported.document.pages[0].children).toHaveLength(1)
  const image = imported.document.nodes[imported.document.pages[0].children[0]]
  expect(image.kind).toBe('rectangle')
  expect(image.width).toBe(100)
  expect(image.height).toBe(50)
  expect(image.fills[0]).toMatchObject({ kind: 'image', fit: 'cover' })
  expect(String(image.fills[0].image)).toMatch(/^data:image\/png;base64,/)
})

// Mounted production App + Canvas + Inspector and real Editor/WASM. Only the
// graphics-device and persistence/host boundaries are replaced. Platform names
// exercise policy branches, not real macOS/Windows/Linux acceptance.
import { parseDocumentJson } from './document-compact-json'
import { installDom } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { DesktopSession } from './desktop-session'
import { componentFixture } from './component-fixtures'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { fontTestBytes } from './font-test-fixtures'
import { export_sketch_json, forma_decode_json, forma_encode_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { worldMatrix } from './geometry'
import { selectionParentBounds } from './canvas-view'
import { fitSelectedBounds, fitSketchTopLevelFrameBounds, screenToWorld, zoomAt } from './canvas-camera'
import { kernelFillWorld } from './kernel/picking'
import { blank, defaultLayout, defaultLayoutGrid, defaultSizing, defaultTextStyle, effect, node, paint, stroke, uid } from './model'
import { copyProperties } from './property-clipboard'
import { nudgePreference } from './nudge-preference'
import * as persistence from './persistence'
import { shortcutPreference } from './shortcut-preference'
import { savingPreference } from './saving-preferences'
import { replaceCodeToolFontCache } from './tool-activation'
import { closeCommandSearch } from './command-search-session'
import { closeShortcutReference } from './shortcut-reference-session'
import { setPrototypeTab } from './prototype-chrome'
import { authorSketchHotspot, isSketchHotspot } from './sketch-hotspot'
import * as localStore from './local-store'

// The inline player loads on first use; have the module ready so it mounts
// with the queued work of the command that opens it.
await import('./PrototypePlayer')
import * as startupPreview from './startup-preview'
import type { DesktopBridge } from './desktop'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})
let dom: any, root: Root, mount: HTMLElement, editor: Editor | undefined, errors: unknown[][]
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLSelectElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 } })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set; editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  errors = []; vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  nudgePreference.reset(); shortcutPreference.set('sketch-like')
  mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  closeCommandSearch(); closeShortcutReference()
  await act(async () => root.unmount()); editor?.dispose(); interfacePreference.reset(); nudgePreference.reset(); shortcutPreference.set('figma-like'); replaceCodeToolFontCache()
  dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); expect(errors).toEqual([])
})
async function render() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 30; i++) await Promise.resolve() })
  // App intentionally starts on Home. These are editor operation tests, so
  // enter through the real ready-gated route instead of clicking inert chrome.
  expect(document.querySelector('[aria-label="本机设计首页"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).toBeNull()
  const resume = button('继续编辑')
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
  expect(canvas()).not.toBeNull()
}
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes(text))!
const canvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
async function pickOption(scope: ParentNode, value: string, label?: string, previous?: string) {
  const trigger = scope.querySelector<HTMLButtonElement>('[role="combobox"]' + (label ? '[aria-label="' + label + '"]' : ''))
  if (!trigger && !label) {
    const row = [...scope.querySelectorAll<HTMLButtonElement>('.sketch-asset-picker-list [role="option"]')]
      .find(option => option.dataset.value === value)
    if (!row) throw Error('Expected an asset option')
    await act(async () => row.click())
    expect(row.getAttribute('aria-selected')).toBe('true')
    return
  }
  if (!trigger) throw Error('Expected a mounted combobox')
  await act(async () => trigger.click())
  const list = document.getElementById(trigger.getAttribute('aria-controls') ?? '')
  if (!list) throw Error('Expected open selection list')
  if (previous !== undefined) expect(list.querySelector('[aria-selected="true"]')?.getAttribute('data-value')).toBe(previous)
  const choice = [...list.querySelectorAll<HTMLElement>('[role="option"]')].find(option => option.dataset.value === value)
  if (!choice) throw Error('Expected an available option')
  await act(async () => choice.click())
}
async function key(value: string, options: KeyboardEventInit = {}, type = 'keydown') { await act(async () => canvas().dispatchEvent(new KeyboardEvent(type, { key: value, code: value, bubbles: true, cancelable: true, ...options }))) }

test('German Figma comma reaches Quick actions and returns to Settings in the generic layout', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const setFigmaKeyboardLayout = vi.fn().mockResolvedValue({ status: 'ok' })
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true }, onCommand: () => () => {}, onCloseRequested: () => () => {},
    setDirty: async () => ({}), readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
    setFigmaKeyboardLayout,
  } as unknown as DesktopBridge })
  interfacePreference.set({ uiMode: 'figma', figmaKeyboardLayout: 'de-qwertz' })
  await render()
  expect(setFigmaKeyboardLayout).toHaveBeenLastCalledWith('de-qwertz')
  const before = editor!.authoredDocument, version = editor!.state.version
  await act(async () => canvas().focus())
  await key(',', { code: 'Comma', metaKey: true })
  expect(document.querySelector('.command-search-dialog')).toBeTruthy()
  expect(document.querySelector('.settings-dialog')).toBeNull()
  expect(document.querySelector('.app-settings-button')?.getAttribute('title')).toBe('设置')
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  expect(document.querySelector('.command-search-dialog')).toBeNull()
  await act(async () => interfacePreference.set({ figmaKeyboardLayout: 'us-qwerty' }))
  expect(setFigmaKeyboardLayout).toHaveBeenLastCalledWith('us-qwerty')
  await key(',', { code: 'Comma', metaKey: true })
  expect(document.querySelector('.settings-dialog')).toBeTruthy()
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(version)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch component shortcuts use six local categories and preserve the canvas camera', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const { doc } = componentFixture()
  Object.values(doc.nodes).find(layer => layer.component)!.name = 'Local Symbol'
  const frame = { ...node('frame'), name: 'Wide Template', sketchTemplate: true }
  const graphic = { ...node('frame'), name: 'Icon Template', graphic: true, sketchTemplate: true }
  const ordinary = { ...node('frame'), name: 'Ordinary Frame' }
  doc.schemaVersion = 32
  for (const layer of [frame, graphic, ordinary]) { doc.nodes[layer.id] = layer; doc.pages[0].children.push(layer.id) }
  doc.designSystem = emptySystem()
  doc.designSystem.styles = {
    paragraph: { name: 'Paragraph Style', kind: 'text', value: defaultTextStyle() },
    surface: { name: 'Surface Style', kind: 'paint', value: [paint('#ddeeff')] },
  }
  doc.designSystem.collections.palette = { name: 'Palette', defaultMode: 'light', modes: ['light'] }
  doc.designSystem.variables.brand = { name: 'Brand Blue', collection: 'palette', kind: 'color', values: { light: '#1234ab' } }
  const view = { x: 31, y: 57, zoom: 1.375 }
  await act(async () => { editor!.load(doc) })
  await act(async () => { editor!.set({ view }); canvas().focus() })
  const original = editor!.authoredDocument
  const keptCanvas = canvas()
  await key('2', { code: 'Digit2', ctrlKey: true })
  expect(canvas()).toBe(keptCanvas)
  expect(document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets')).toBe(true)
  const region = document.querySelector<HTMLElement>('section[aria-label="资源视图"]')!
  const search = region.querySelector<HTMLInputElement>('input[aria-label="搜索组件"]')!
  expect(document.activeElement).toBe(search)
  expect(canvas()).toBe(keptCanvas)
  const press = (target: EventTarget, key: string, options: KeyboardEventInit) => act(async () =>
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })))
  for (const [i, [label, resource]] of [
    ['组件', 'Local Symbol'], ['文本样式', 'Paragraph Style'], ['图层样式', 'Surface Style'],
    ['颜色变量', 'Brand Blue'], ['画框模板', 'Wide Template'], ['图形模板', 'Icon Template'],
  ].entries()) {
    await press(search, String(i + 1), { code: `Digit${i + 1}`, metaKey: true })
    expect(region.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(label)
    const list = region.querySelector('[role="tabpanel"]')!
    expect(list.textContent).toContain(resource)
    expect(list.textContent).not.toContain('Ordinary Frame')
    expect(editor!.state.view).toEqual(view)
  }
  const frameTab = [...region.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === '画框模板')!
  await act(async () => frameTab.focus())
  await press(frameTab, 'f', { code: 'KeyF', metaKey: true, altKey: true })
  expect(document.activeElement).toBe(search)
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(search, 'missing asset')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(region.querySelector('[role="tabpanel"]')?.textContent).toContain('暂无匹配的组件')
  await press(search, '1', { code: 'Digit1', ctrlKey: true })
  expect(canvas()).toBe(keptCanvas)
  expect(document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets')).toBe(false)
  expect(editor!.state.view).toEqual(view)
  expect(editor!.authoredDocument).toBe(original)
  await key('2', { code: 'Digit2', ctrlKey: true })
  expect(document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets')).toBe(true)
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  expect(document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets')).toBe(false)
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets')).toBe(false)
  expect(canvas()).toBe(keptCanvas)
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  await key('2', { code: 'Digit2', ctrlKey: true })
  expect(document.querySelector('section[aria-label="资源视图"]')).not.toBeNull()
  expect(canvas()).toBe(keptCanvas)
  expect(editor!.state.view).toEqual(view)
})

test('Sketch Command-E marks only the missing selection presets and opens the selected presets on repeat', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Selection export')
  doc.schemaVersion = 8
  const first = { ...node('rectangle'), name: 'First item' }
  const second = { ...node('rectangle'), name: 'Second item' }
  const marked = { ...node('rectangle'), name: 'Already marked', exportSettings: [{ id: 'svg', format: 'svg' as const, scale: 2, suffix: '-wide' }] }
  const elsewhere = { ...node('rectangle'), name: 'Unrelated asset', exportSettings: [{ id: 'svg', format: 'svg' as const, scale: 1, suffix: '' }] }
  const ids = [first.id, second.id, marked.id]
  doc.nodes = Object.fromEntries([first, second, marked, elsewhere].map(layer => [layer.id, layer]))
  doc.pages[0].children = [...ids, elsewhere.id]
  await act(async () => { editor!.load(doc); editor!.select([]); canvas().focus() })
  const authored = () => editor!.authoredDocument
  const initial = authored()
  // The export panel module loads on first open: settle it inside act so its
  // mount is observed like any other update.
  const exportKey = async () => { await key('e', { code: 'KeyE', metaKey: true }); await act(async () => { await vi.dynamicImportSettled() }) }
  await exportKey()
  expect(authored()).toBe(initial)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await act(async () => editor!.select(ids))
  const version = editor!.state.version
  await exportKey()
  for (const layer of [first, second]) expect(authored().nodes[layer.id].exportSettings).toEqual([
    { id: expect.any(String), format: 'png', scale: 1, suffix: '' },
  ])
  expect(authored().nodes[marked.id].exportSettings).toEqual(marked.exportSettings)
  expect(authored().nodes[elsewhere.id]).toEqual(initial.nodes[elsewhere.id])
  expect(editor!.state.version).toBe(version + 1)
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await act(async () => editor!.undo())
  expect(authored()).toEqual(initial)
  expect(editor!.canUndo).toBe(false)

  await act(async () => editor!.select(ids))
  await exportKey()
  const configured = authored()
  await exportKey()
  await act(async () => { await vi.dynamicImportSettled() })
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(document.querySelector('[aria-label="选区导出预设"]')).not.toBeNull()
  })
  const panel = document.querySelector('[aria-label="选区导出预设"]')!
  expect(panel.textContent).toContain('Already marked-wide.svg')
  expect(panel.textContent).toContain('First item.png')
  expect(panel.textContent).not.toContain('Unrelated asset')
  expect(authored()).toBe(configured)
  await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  })))
  await act(async () => canvas().focus())
  await key('E', { code: 'KeyE', metaKey: true, shiftKey: true })
  await vi.waitFor(async () => {
    await act(async () => {})
    expect(document.querySelector('[role="group"][aria-label="全部资产"]')?.textContent).toContain('Unrelated asset')
  })
})

test('Sketch swaps document and layer inspectors across selections and uses the existing document color controls', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Inspector'), frame = node('frame')
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  const second = { id: uid(), name: 'Second page', children: [], background: '#789abc' }
  doc.pages.push(second)
  const instance = editor!
  await act(async () => instance.load(doc))
  const inspector = () => document.querySelector<HTMLElement>('[data-workspace-host="sketch-inspector"]')!
  const profile = () => inspector().querySelector<HTMLButtonElement>('[aria-label="色彩配置文件"]')
  const authored = instance.authoredDocument
  expect(inspector().querySelector('.properties-tabs')).toBeNull()
  expect(inspector().querySelector('[data-property-section="document"] h3')?.textContent).toBe('文档')
  expect(profile()?.textContent).toContain('sRGB')

  await act(async () => profile()!.click())
  const dialog = document.querySelector<HTMLElement>('.color-modal')!
  expect(dialog).not.toBeNull()
  expect(instance.authoredDocument).toBe(authored)
  await act(async () => [...dialog.querySelectorAll('button')].find(button => button.textContent?.includes('启用广色域'))!.click())
  expect(dialog.querySelector('select[aria-label="默认颜色空间"]')).toBeNull()
  const space = dialog.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="默认颜色空间"]')!
  await act(async () => { space.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="display-p3"]')!.click()
  })
  expect(space.dataset.value).toBe('display-p3')
  expect(instance.authoredDocument.colorManagement?.documentSpace).toBe('srgb')
  await act(async () => dialog.querySelector<HTMLButtonElement>('[data-testid="sketch-apply-color-mode"]')!.click())
  await act(async () => dialog.querySelector<HTMLButtonElement>('.dialog-close-btn')!.click())
  expect(profile()?.textContent).toContain('Display P3')
  expect(instance.authoredDocument.colorManagement?.documentSpace).toBe('display-p3')
  await act(async () => { instance.undo(); instance.undo() })
  expect(instance.authoredDocument.colorManagement).toBeUndefined()

  const canvasColor = () => inspector().querySelector<HTMLButtonElement>('button.color-swatch-trigger[aria-label="画布颜色 色板"]')!
  const originalColor = instance.authoredDocument.pages[0].background
  await act(async () => canvasColor().click())
  const canvasHex = document.querySelector<HTMLInputElement>('.property-color-popover input[aria-label="填充颜色值"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(canvasHex, '#224466')
    canvasHex.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => canvasHex.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(instance.authoredDocument.pages.map(page => page.background)).toEqual(['#224466', '#789abc'])
  const toggleColor = () => inspector().querySelector<HTMLInputElement>('.sketch-canvas-switch input')!
  expect(toggleColor().checked).toBe(true)
  await act(async () => toggleColor().click())
  expect(instance.authoredDocument.pages[0].background).toBe('#f5f5f5')
  expect(canvasColor().dataset.color).toBe('#224466')
  await act(async () => instance.undo())
  expect(toggleColor().checked).toBe(true)
  await act(async () => instance.undo())
  expect(instance.authoredDocument.pages[0].background).toBe(originalColor)
  const views = inspector().querySelector('details')!
  expect(views.querySelector('summary')?.textContent).toBe('视图选项')
  const grid = instance.state.grid
  await act(async () => { views.open = true; views.querySelector<HTMLInputElement>('input[type=checkbox]')!.click() })
  expect(instance.state.grid).toBe(!grid)
  await act(async () => instance.switchPage(second.id))
  expect(canvasColor().dataset.color).toBe('#789abc')
  await act(async () => instance.switchPage(doc.pages[0].id))
  await act(async () => instance.select([frame.id]))
  expect(profile()).toBeNull()
  const prototype = () => document.querySelector<HTMLButtonElement>('#sketch-show-prototype')
  expect(prototype()?.getAttribute('aria-pressed')).toBe('false')
  await act(async () => prototype()!.click())
  await act(async () => instance.select([]))
  // #4740: an empty Sketch selection keeps the document/page inspector available
  // instead of covering it with an empty prototype popup.
  expect(inspector().querySelector('[role=tabpanel]')).toBeNull()
  expect(inspector().querySelector('.sketch-prototype-popup')).toBeNull()
  expect(inspector().querySelector('[data-property-section="document"]')).not.toBeNull()
  expect(inspector().querySelector('[data-property-section="page"]')).not.toBeNull()
  expect(profile()?.textContent).toContain('sRGB')
  await act(async () => prototype()!.click())
  expect(profile()?.textContent).toContain('sRGB')
  expect(inspector().querySelector('.sketch-prototype-popup')).toBeNull()
  await act(async () => prototype()!.click())
  expect(inspector().querySelector('.sketch-prototype-popup')).toBeNull()
  expect(inspector().querySelector('[data-property-section="document"]')).not.toBeNull()
  await act(async () => instance.select([frame.id]))
  expect(prototype()?.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.sketch-prototype-popup .sketch-interaction-panel')).not.toBeNull()
})

test('Sketch Interaction arms the prototype tool and preserves an invisible hotspot in both file formats', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Hotspot QA')
  const frame = node('frame', 30, 50, 300, 200)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  await act(async () => { editor!.load(doc); canvas().focus() })
  try {
    expect(document.querySelector('#design-properties-tab')).toBeNull()
    expect(document.querySelector('.sketch-interaction-panel')).toBeNull()
    await key('i', { code: 'KeyI' })
    expect(editor!.state.tool).toBe('hotspot')
    expect(document.querySelector('#sketch-show-prototype')?.getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('.sketch-interaction-panel')).not.toBeNull()
    const authored = editor!.authoredDocument
    const hotspot = node('rectangle', 20, 30, 80, 55)
    await act(async () => editor!.change('创建热点', draft => {
      authorSketchHotspot(draft, hotspot)
      draft.nodes[hotspot.id] = hotspot
      draft.nodes[frame.id].children.push(hotspot.id)
    }, [hotspot.id]))
    const committed = editor!.authoredDocument
    expect(committed.nodes[hotspot.id].fills).toEqual([])
    expect(committed.prototype?.interactions[hotspot.id]).toEqual([{ trigger: 'click', actions: [] }])
    await pickOption(document.querySelector('.sketch-interaction-panel')!, frame.id, '链接到', '')
    expect(editor!.authoredDocument.prototype?.interactions[hotspot.id][0].actions).toEqual([{ kind: 'navigate', target: frame.id, transitionStyle: 'none' }])
    await act(async () => editor!.undo())
    expect(editor!.authoredDocument).toEqual(committed)
    const fd = parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(committed))))
    const sketch = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(committed)))).document
    for (const reopened of [fd, sketch]) {
      expect(isSketchHotspot(reopened, reopened.nodes[hotspot.id])).toBe(true)
      expect(reopened.nodes[hotspot.id].fills).toEqual([])
      expect(reopened.prototype.interactions[hotspot.id]).toMatchObject([{ trigger: 'click', actions: [] }])
    }
    await act(async () => editor!.undo())
    expect(editor!.authoredDocument).toEqual(authored)
  } finally {
    await act(async () => setPrototypeTab('design'))
  }
})

test('Sketch Control-T inserts a linked text style with the archived size and paragraph metrics in one undo', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const picker = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="置入文字样式"]')!
  const open = () => key('t', { code: 'KeyT', ctrlKey: true })
  await act(async () => { editor!.load(blank('Empty text styles')); canvas().focus() })
  const empty = editor!.authoredDocument
  await open()
  expect(picker().textContent).toContain('没有匹配的文字样式')
  expect(picker().querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
  expect(editor!.authoredDocument).toBe(empty)
  await act(async () => picker().querySelector('button')!.click())

  const doc = blank('Text style insertion')
  doc.schemaVersion = 20
  doc.designSystem = emptySystem()
  doc.designSystem.styles.body = { kind: 'text', name: 'Body 21', value: {
    ...defaultTextStyle(), fontSize: 21, align: 'end', paragraphSpacing: 13, paragraphIndent: 4, lineHeight: 1.5,
  } }
  const restored = parseDocumentJson(import_sketch_json(export_sketch_json(JSON.stringify(doc)))).document
  expect(restored.designSystem.styles.body.value).toMatchObject({ fontSize: 21, paragraphSpacing: 13, paragraphIndent: 4, lineHeight: 1.5 })
  await act(async () => { editor!.load(restored); canvas().focus() })
  const before = editor!.authoredDocument
  await open()
  const revision = editor!.state.version
  expect(picker().textContent).toContain('Body 21')
  await act(async () => picker().querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  expect(picker()).toBeNull()
  const id = editor!.state.selection[0], text = editor!.state.doc.nodes[id]
  expect(text).toMatchObject({
    kind: 'text', fontSize: 21, styleRefs: { textStyle: 'body' },
    textStyle: { align: 'end', paragraphSpacing: 13, paragraphIndent: 4, lineHeight: 1.5 },
  })
  expect(text.text.length).toBeGreaterThan(0)
  expect(editor!.state.version).toBe(revision + 1)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch Ctrl-T inserts a text style on Windows/Linux when no text layer is selected', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  applyInterfaceLayout('sketch')
  await render()
  const picker = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="置入文字样式"]')
  await act(async () => canvas().focus())
  await key('t', { code: 'KeyT', ctrlKey: true })
  expect(picker()).not.toBeNull()
})

test('Space hides Sketch canvas guides and selection feedback until release without rewriting preferences', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Space pan')
  doc.schemaVersion = 12
  const frame = node('frame', 42, 54, 150, 90)
  frame.layoutGrid = { ...defaultLayoutGrid(), count: 4, gutter: 4, margin: 0 }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  doc.pages[0].guides = [{ id: uid(), axis: 'y', position: 32 }]
  await act(async () => { editor!.load(doc) })
  await act(async () => {
    editor!.set({ rulers: true, grid: true, pixelGrid: true, view: { x: 20, y: 40, zoom: 4 } })
    editor!.select([frame.id])
    canvas().focus()
  })
  const authored = editor!.authoredDocument, revision = editor!.state.version
  const chrome = (selector: string) => canvas().querySelector(selector)
  const guides = '[data-testid="ruler-guide"]'
  const layoutGrid = '[data-testid="authored-layout-grid-band"]'
  const pixel = '[data-testid="pixel-grid"]'
  const marks = ['.selection', '[data-testid="resize-edge-3"]', guides, layoutGrid, pixel]
  for (const mark of marks) expect(chrome(mark)).not.toBeNull()

  await key(' ', { code: 'Space' })
  for (const mark of marks) expect(chrome(mark)).toBeNull()
  expect(chrome('[data-testid="horizontal-ruler"]')).not.toBeNull()
  expect(editor!.state).toMatchObject({ rulers: true, grid: true, pixelGrid: true })
  await key(' ', { code: 'Space' }, 'keyup')
  for (const mark of marks) expect(chrome(mark)).not.toBeNull()

  await act(async () => { applyInterfaceLayout('figma'); canvas().focus() })
  await key(' ', { code: 'Space' })
  for (const mark of marks) expect(chrome(mark)).toBeNull()
  await key(' ', { code: 'Space' }, 'keyup')
  for (const mark of ['.selection', guides, layoutGrid, pixel]) expect(chrome(mark)).not.toBeNull()
  expect(editor!.state.selection).toEqual([frame.id])
  expect(editor!.authoredDocument).toBe(authored)
  expect(editor!.state.version).toBe(revision)
})

test('Sketch parents a drawn shape at its start point while Figma uses its center', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Shape placement'), frame = node('frame', 100, 60, 200, 180)
  doc.nodes[frame.id] = frame; doc.pages[0].children = [frame.id]
  await act(async () => { editor!.load(doc) })
  const before = editor!.authoredDocument
  await act(async () => editor!.set({ view: { x: 0, y: 0, zoom: 1 } }))
  dom.window.HTMLElement.prototype.setPointerCapture = () => undefined
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  const draw = async () => {
    await act(async () => { editor!.set({ tool: 'rectangle' }); canvas().focus() })
    for (const [type, x, y] of [['pointerdown', 275, 190], ['pointerup', 365, 220]] as const) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
      Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
      await act(async () => canvas().dispatchEvent(event))
    }
    return editor!.state.selection[0]
  }
  const sketch = await draw()
  expect(editor!.state.doc.nodes[frame.id].children).toEqual([sketch])
  expect(worldMatrix(editor!.state.doc, sketch).slice(4)).toEqual([275, 190])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  await act(async () => applyInterfaceLayout('figma'))
  const figma = await draw()
  expect(editor!.state.doc.pages[0].children).toEqual([frame.id, figma])
  expect(worldMatrix(editor!.state.doc, figma).slice(4)).toEqual([275, 190])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('changing editor layouts retires tools missing from the target toolbar', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Layout tools'), layer = node('rectangle', 90, 60, 140, 120)
  doc.nodes[layer.id] = layer; doc.pages[0].children = [layer.id]
  await act(async () => editor!.load(doc))
  const view = { x: 23, y: -67, zoom: 1.4 }
  await act(async () => { editor!.select([layer.id]); editor!.set({ view, tool: 'graphic' }) })
  const before = editor!.authoredDocument, revision = editor!.state.version
  const switchMode = (name: string) => act(async () => {
    const control = Array.from(document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')).find(button => button.textContent === name)!
    control.click()
  })
  await switchMode('Figma')
  expect(editor!.state.tool).toBe('select')
  await act(async () => document.querySelector<HTMLButtonElement>('.figma-toolbelt-mode [aria-label="绘制"]')!.click())
  for (const tool of ['marker', 'washi-tape'] as const) {
    await act(async () => editor!.set({ tool }))
    await switchMode('Sketch')
    expect(editor!.state.tool).toBe('select')
    await switchMode('Figma')
  }
  await act(async () => editor!.set({ tool: 'rectangle' }))
  await switchMode('Sketch')
  expect(editor!.state.tool).toBe('rectangle')
  expect(editor!.state.selection).toEqual([layer.id])
  expect(editor!.state.view).toEqual(view)
  expect(editor!.state.page).toBe(doc.pages[0].id)
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(revision)
  expect(editor!.canUndo).toBe(false)
})

test('layout switch preserves the page and uses the target layout frame behavior', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Frame layouts'), page = doc.pages[0], alternate = uid()
  const first = node('rectangle', 80, 70, 35, 40), second = node('rectangle', 140, 90, 45, 35)
  const locked = node('rectangle', 110, 125, 25, 25), partial = node('rectangle', 200, 180, 75, 55)
  locked.locked = true
  for (const n of [first, second, locked, partial]) doc.nodes[n.id] = n
  page.children = [first.id, second.id, locked.id, partial.id]
  doc.pages.push({ id: alternate, name: 'Second page', background: '#ffffff', children: [] })
  const view = { x: 0, y: 0, zoom: 1 }
  await act(async () => { editor!.load(doc) })
  await act(async () => { editor!.select([first.id]); editor!.set({ view, tool: 'frame' }); canvas().focus() })
  const before = editor!.authoredDocument
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y })
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
    canvas().dispatchEvent(event)
  }
  dom.window.HTMLElement.prototype.setPointerCapture = () => undefined
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  const draw = async (endX: number, endY: number) => {
    expect(editor!.state.tool).toBe('frame')
    const revision = editor!.state.version
    await act(async () => pointer('pointerdown', 50, 40))
    await act(async () => pointer('pointerup', endX, endY))
    expect(editor!.state.version).toBe(revision + 1)
    return editor!.state.doc.nodes[editor!.state.selection[0]]
  }
  expect(document.querySelector(`[data-layer-drop-page="${alternate}"]`)).not.toBeNull()
  const sketchFrame = await draw(235, 205)
  expect(sketchFrame.children).toEqual([first.id, second.id])
  expect(editor!.state.doc.pages[0].children).toEqual([locked.id, partial.id, sketchFrame.id])
  expect(worldMatrix(editor!.state.doc, first.id)).toEqual(worldMatrix(before, first.id))
  expect(worldMatrix(editor!.state.doc, second.id)).toEqual(worldMatrix(before, second.id))
  expect(sketchFrame.clip).toBe(true)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)

  await act(async () => editor!.set({ tool: 'frame' }))
  const inserted = await draw(50, 40)
  expect(inserted.children).toEqual([])
  expect(inserted.clip).toBe(false)
  await act(async () => editor!.undo())
  await act(async () => applyInterfaceLayout('figma'))
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.state.page).toBe(page.id)
  expect(editor!.state.selection).toEqual([first.id])
  expect(editor!.state.view).toEqual(view)
  await act(async () => editor!.set({ tool: 'frame' }))
  const figmaFrame = await draw(235, 205)
  expect(figmaFrame.children).toEqual([])
  expect(editor!.state.doc.pages[0].children).toEqual([...page.children, figmaFrame.id])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch layer pointer drop and context menu move a selection to another page', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Page move'), source = doc.pages[0], destination = uid()
  const parent = node('frame', 0, 0, 220, 160)
  parent.transform = [0.8, 0.6, -0.4, 1.2, 140, -60]
  const child = node('rectangle', 20, 15, 50, 40), locked = node('rectangle', 190, 20, 30, 30)
  locked.locked = true
  parent.children = [child.id]
  for (const layer of [parent, child, locked]) doc.nodes[layer.id] = layer
  source.children = [parent.id, locked.id]
  doc.pages.push({ id: destination, name: 'Destination', background: '#ffffff', children: [] })
  await act(async () => { editor!.load(doc); editor!.select([child.id]) })
  const before = editor!.authoredDocument, revision = editor!.state.version
  const target = document.querySelector<HTMLElement>(`[data-layer-drop-page="${destination}"]`)!
  Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target })
  dom.window.HTMLElement.prototype.setPointerCapture = () => undefined
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  const row = () => document.querySelector<HTMLElement>(`[data-layer-id="${child.id}"]`)!
  const pointer = (type: string, x: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: 20 })
    Object.defineProperty(event, 'pointerId', { value: 1 })
    return row().dispatchEvent(event)
  }
  const menu = () => document.querySelector<HTMLButtonElement>('[data-page-picker]')
  const openMenu = () => act(async () => row().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })))

  await act(async () => { editor!.select([child.id, locked.id]); pointer('pointerdown', 10); pointer('pointermove', 30) })
  expect(target.getAttribute('data-layer-drop-target')).toBeNull()
  await act(async () => { pointer('pointerup', 30) })
  expect(editor!.authoredDocument).toBe(before)
  await openMenu()
  expect(menu()?.disabled).toBe(true)
  await act(async () => menu()!.parentElement!.closest('[role="menu"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))

  await act(async () => { editor!.select([child.id]); pointer('pointerdown', 10); pointer('pointermove', 30) })
  expect(target.getAttribute('data-layer-drop-target')).toBe('true')
  await act(async () => { pointer('pointerup', 30) })
  expect(editor!.state.page).toBe(destination)
  expect(editor!.state.selection).toEqual([child.id])
  expect(editor!.state.version).toBe(revision + 1)
  expect(editor!.state.doc.pages[1].children).toEqual([child.id])
  expect(worldMatrix(editor!.state.doc, child.id)).toEqual(worldMatrix(before, child.id))
  await act(async () => editor!.undo())
  expect(editor!.state.page).toBe(source.id)
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)

  await openMenu()
  expect(menu()?.disabled).toBe(false)
  await act(async () => menu()!.click())
  const item = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent === 'Destination')!
  await act(async () => item.click())
  expect(editor!.state.page).toBe(destination)
  expect(editor!.state.selection).toEqual([child.id])
})

test('Sketch Option-click aligns and previews against the common top-level frame', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Align to outer frame')
  const outer = node('frame', 100, 50, 300, 200)
  const inner = node('frame', 40, 35, 160, 110)
  const child = node('rectangle', 25, 20, 40, 30)
  const sibling = node('rectangle', 190, 45, 50, 50)
  const outside = node('rectangle', 500, 80, 35, 35)
  outer.children = [inner.id, sibling.id]
  inner.children = [child.id]
  inner.clip = false
  for (const n of [outer, inner, child, sibling, outside]) doc.nodes[n.id] = n
  doc.pages[0].children = [outer.id, outside.id]
  await act(async () => { editor!.load(doc); editor!.select([child.id]); canvas().focus() })
  const before = editor!.authoredDocument
  const align = (name: string) => document.querySelector<HTMLButtonElement>(`.sketch-inspector-alignment [aria-label="${name}"]`)!
  const click = (name: string, altKey = false) => act(async () => align(name).dispatchEvent(new MouseEvent('click', { bubbles: true, altKey })))
  const option = (pressed: boolean) => key('Alt', { code: 'AltLeft', altKey: pressed }, pressed ? 'keydown' : 'keyup')
  const x = (id: string) => editor!.state.doc.nodes[id].transform[4]
  const previewX = () => Number(canvas().querySelector('[data-testid="arrangement-preview"] rect')?.getAttribute('x'))
  await act(async () => align('左对齐').dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  expect(previewX()).toBe(140)
  await option(true)
  expect(previewX()).toBe(100)
  await click('左对齐', true)
  expect(x(child.id)).toBe(-40)
  expect(editor!.state.doc.nodes[inner.id].children).toEqual([child.id])
  await option(false)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  await click('左对齐')
  expect(x(child.id)).toBe(0)
  await act(async () => editor!.undo())

  await act(async () => editor!.select([child.id, sibling.id]))
  await click('右对齐', true)
  expect([x(child.id), x(sibling.id)]).toEqual([220, 250])
  await act(async () => editor!.undo())
  await act(async () => editor!.select([outside.id]))
  expect(align('左对齐').disabled).toBe(true)
  await option(true)
  expect(align('左对齐').disabled).toBe(false)
  await click('左对齐', true)
  expect(editor!.state.message).toContain('同一个顶层画框')
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await option(false)
})

test('Sketch align hover uses the reference layer and leaves history untouched until clicked', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Align preview')
  const first = node('rectangle', 50, 60, 40, 30)
  const middle = node('rectangle', 110, 120, 45, 35)
  const last = node('rectangle', 260, 250, 60, 40)
  for (const n of [first, middle, last]) doc.nodes[n.id] = n
  const ids = [first.id, middle.id, last.id]
  doc.pages[0].children = ids
  await act(async () => { editor!.load(doc); editor!.select(ids); editor!.set({ alignmentReference: middle.id }); canvas().focus() })
  const before = editor!.authoredDocument, revision = editor!.state.version
  const align = () => document.querySelector<HTMLButtonElement>('.sketch-inspector-alignment [aria-label="左对齐"]')!
  const preview = () => [...canvas().querySelectorAll('[data-testid="arrangement-preview"] rect')]
  const hover = () => act(async () => align().dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  await hover()
  expect(preview().map(rect => Number(rect.getAttribute('x')))).toEqual([110, 110])
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(revision)
  await act(async () => align().dispatchEvent(new MouseEvent('pointerout', { bubbles: true })))
  expect(preview()).toHaveLength(0)
  await hover()
  await key('Escape', { code: 'Escape' })
  expect(preview()).toHaveLength(0)
  expect(editor!.state.selection).toEqual(ids)

  await act(async () => editor!.set({ busy: true }))
  await hover()
  expect(preview()).toHaveLength(0)
  await act(async () => editor!.set({ busy: false }))
  await hover()
  expect(preview()).toHaveLength(2)
  await act(async () => align().click())
  expect(ids.map(id => editor!.state.doc.nodes[id].transform[4])).toEqual([110, 110, 110])
  expect(preview()).toHaveLength(0)
  expect(editor!.state.version).toBe(revision + 1)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch Tidy previews its destination, then commits the same arrangement in one step', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Tidy selection')
  const first = node('rectangle', 0, 0, 10, 10)
  const middle = node('rectangle', 4, 30, 10, 10)
  const last = node('rectangle', 1, 50, 10, 10)
  for (const n of [first, middle, last]) doc.nodes[n.id] = n
  doc.pages[0].children = [first.id, middle.id, last.id]
  await act(async () => { editor!.load(doc); editor!.select([first.id]); canvas().focus() })
  const tidy = () => document.querySelector<HTMLButtonElement>('.sketch-inspector-alignment [aria-label="整理"]')!
  expect(tidy().disabled).toBe(true)
  await act(async () => editor!.select([first.id, middle.id, last.id]))
  expect(tidy().disabled).toBe(false)
  const before = editor!.authoredDocument, revision = editor!.state.version
  const hover = () => act(async () => tidy().dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  const previews = () => [...canvas().querySelectorAll('[data-testid="arrangement-preview"] rect')]
  await hover()
  expect(previews().length).toBe(3)
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(revision)
  await key('Escape', { code: 'Escape' })
  expect(previews()).toHaveLength(0)
  expect(editor!.state.selection).toEqual([first.id, middle.id, last.id])
  await hover()
  const destinations = previews().map(rect => [rect.getAttribute('data-node-id')!, Number(rect.getAttribute('x')), Number(rect.getAttribute('y'))] as const)
  expect(destinations).toEqual([[first.id, 2, 0], [middle.id, 2, 25], [last.id, 2, 50]])
  await act(async () => tidy().click())
  expect(previews()).toHaveLength(0)
  for (const [id, x, y] of destinations) expect(editor!.state.doc.nodes[id].transform.slice(4)).toEqual([x, y])
  expect(editor!.state.version).toBe(revision + 1)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await act(async () => applyInterfaceLayout('figma'))
  expect(tidy()).toBeNull()
})

test('Sketch Tidy exposes the uneven row spacing beside its button with one-step undo', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Tidy spacing')
  const row = [0, 50, 90].map((x, index) => node('rectangle', x, [0, 2, 1][index], 20, 20))
  doc.nodes = Object.fromEntries(row.map(layer => [layer.id, layer]))
  doc.pages[0].children = row.map(layer => layer.id)
  await act(async () => { editor!.load(doc); editor!.select(row.map(layer => layer.id)); canvas().focus() })
  const tidy = document.querySelector<HTMLButtonElement>('[aria-label="整理"]')!
  expect(tidy.disabled).toBe(false)
  const alignment = document.querySelector('.sketch-inspector-alignment')!
  const spacing = () => alignment.querySelector<HTMLInputElement>('input[aria-label="水平间距"]')!
  const tidyButton = alignment.querySelector('[aria-label="整理"]')!
  expect(spacing()).not.toBeNull()
  expect(tidyButton.compareDocumentPosition(spacing()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(document.querySelector('.inspector-scroll .selection-spacing-fields')).toBeNull()
  const before = editor!.authoredDocument
  const revision = editor!.state.version
  await act(async () => {
    const field = spacing()
    field.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, '24')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(row.map(layer => editor!.state.doc.nodes[layer.id].transform.slice(4))).toEqual([[0, 0], [44, 2], [88, 1]])
  expect(spacing().value).toBe('24')
  expect(editor!.state.version).toBe(revision + 1)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await act(async () => {
    const field = spacing()
    field.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, '-5')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(row.map(layer => editor!.state.doc.nodes[layer.id].transform.slice(4))).toEqual([[0, 0], [15, 2], [30, 1]])
  expect(spacing().value).toBe('-5')
  expect(editor!.state.version).toBe(revision + 3)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await act(async () => applyInterfaceLayout('figma'))
})

test('Sketch Tidy spacing exposes an uneven column on the vertical axis', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Tidy column spacing')
  const column = [0, 50, 90].map((y, index) => node('rectangle', [0, 2, 1][index], y, 20, 20))
  doc.nodes = Object.fromEntries(column.map(layer => [layer.id, layer]))
  doc.pages[0].children = column.map(layer => layer.id)
  await act(async () => { editor!.load(doc); editor!.select(column.map(layer => layer.id)); canvas().focus() })
  const alignment = document.querySelector('.sketch-inspector-alignment')!
  const spacing = alignment.querySelector<HTMLInputElement>('input[aria-label="垂直间距"]')!
  expect(spacing).not.toBeNull()
  expect(alignment.querySelector('input[aria-label="水平间距"]')).toBeNull()
  expect(document.querySelector('.inspector-scroll .selection-spacing-fields')).toBeNull()
  const before = editor!.authoredDocument
  const revision = editor!.state.version
  await act(async () => {
    spacing.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(spacing, '24')
    spacing.dispatchEvent(new Event('input', { bubbles: true }))
    spacing.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(column.map(layer => editor!.state.doc.nodes[layer.id].transform.slice(4))).toEqual([[0, 0], [2, 44], [1, 88]])
  expect(editor!.state.version).toBe(revision + 1)
  expect(editor!.state.message).toBe('调整智能选区间距')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await act(async () => applyInterfaceLayout('figma'))
})

test('Sketch Tidy spacing keeps an even row editable and supports negative overlap', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Tidy even spacing')
  const row = [0, 40, 80].map(x => node('rectangle', x, 10, 20, 20))
  doc.nodes = Object.fromEntries(row.map(layer => [layer.id, layer]))
  doc.pages[0].children = row.map(layer => layer.id)
  await act(async () => { editor!.load(doc); editor!.select(row.map(layer => layer.id)); canvas().focus() })
  const alignment = document.querySelector('.sketch-inspector-alignment')!
  const spacing = () => alignment.querySelector<HTMLInputElement>('input[aria-label="水平间距"]')!
  expect(spacing().value).toBe('20')
  expect(spacing().getAttribute('aria-valuemin')).toBe('-1000000')
  expect(document.querySelector('.inspector-scroll .selection-spacing-fields')).toBeNull()
  const before = editor!.authoredDocument
  const revision = editor!.state.version
  const enter = async (value: string) => act(async () => {
    const field = spacing()
    field.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await enter('-5')
  expect(editor!.state.version).toBe(revision + 1)
  expect(row.map(layer => editor!.state.doc.nodes[layer.id].transform[4])).toEqual([0, 15, 30])
  expect(spacing().value).toBe('-5')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await enter('30')
  expect(row.map(layer => editor!.state.doc.nodes[layer.id].transform[4])).toEqual([0, 50, 100])
  expect(editor!.state.version).toBe(revision + 3)
  expect(editor!.state.message).toBe('调整智能选区间距')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await act(async () => applyInterfaceLayout('figma'))
})

test('Sketch Tidy spacing opens an overlapping row beside the button and accepts negative entry', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Tidy overlap spacing')
  const row = [0, 15, 50].map(x => node('rectangle', x, 0, 20, 20))
  doc.nodes = Object.fromEntries(row.map(layer => [layer.id, layer]))
  doc.pages[0].children = row.map(layer => layer.id)
  await act(async () => { editor!.load(doc); editor!.select(row.map(layer => layer.id)); canvas().focus() })
  const alignment = document.querySelector('.sketch-inspector-alignment')!
  const spacing = () => alignment.querySelector<HTMLInputElement>('input[aria-label="水平间距"]')!
  const tidy = alignment.querySelector('[aria-label="整理"]')!
  expect(spacing()).not.toBeNull()
  expect(tidy.compareDocumentPosition(spacing()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(alignment.querySelector('input[aria-label="垂直间距"]')).toBeNull()
  expect(document.querySelector('.inspector-scroll .selection-spacing-fields')).toBeNull()
  expect(spacing().placeholder).toBe('混合')
  const before = editor!.authoredDocument
  const revision = editor!.state.version
  const enter = async (value: string) => act(async () => {
    const field = spacing()
    field.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  await enter('-4')
  expect(editor!.state.version).toBe(revision + 1)
  expect(row.map(layer => editor!.state.doc.nodes[layer.id].transform[4])).toEqual([0, 16, 32])
  expect(spacing().value).toBe('-4')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await enter('10')
  expect(row.map(layer => editor!.state.doc.nodes[layer.id].transform[4])).toEqual([0, 30, 60])
  expect(editor!.state.version).toBe(revision + 3)
  expect(editor!.state.message).toBe('调整智能选区间距')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await act(async () => applyInterfaceLayout('figma'))
})

test('Sketch Tidy spacing shows the longer axis of an overlapped stack', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Tidy overlapped stack')
  const stack = [0, 10, 20].map(y => node('rectangle', 0, y, 20, 20))
  doc.nodes = Object.fromEntries(stack.map(layer => [layer.id, layer]))
  doc.pages[0].children = stack.map(layer => layer.id)
  await act(async () => { editor!.load(doc); editor!.select(stack.map(layer => layer.id)); canvas().focus() })
  const alignment = document.querySelector('.sketch-inspector-alignment')!
  const spacing = () => alignment.querySelector<HTMLInputElement>('input[aria-label="垂直间距"]')!
  expect(spacing().value).toBe('-10')
  expect(spacing().getAttribute('aria-valuemin')).toBe('-1000000')
  expect(alignment.querySelector('input[aria-label="水平间距"]')).toBeNull()
  const before = editor!.authoredDocument
  const revision = editor!.state.version
  await act(async () => {
    const field = spacing()
    field.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, '-15')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(editor!.state.version).toBe(revision + 1)
  expect(stack.map(layer => editor!.state.doc.nodes[layer.id].transform.slice(4))).toEqual([[0, 0], [0, 5], [0, 10]])
  expect(spacing().value).toBe('-15')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await act(async () => {
    const field = spacing()
    field.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(field, '8')
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(stack.map(layer => editor!.state.doc.nodes[layer.id].transform.slice(4))).toEqual([[0, 0], [0, 28], [0, 56]])
  expect(editor!.state.version).toBe(revision + 3)
  await act(async () => editor!.undo())
  expect(editor!.canUndo).toBe(false)
  await act(async () => applyInterfaceLayout('figma'))
})

test('Sketch Shift+Command+D duplicates directly behind the original and preserves undo', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Duplicate behind')
  const back = node('rectangle', 20, 20, 80, 80)
  const original = node('rectangle', 60, 50, 100, 100)
  const front = node('rectangle', 90, 80, 60, 60)
  front.locked = true
  for (const n of [back, original, front]) doc.nodes[n.id] = n
  doc.pages[0].children = [back.id, original.id, front.id]
  await act(async () => { editor!.load(doc); editor!.select([front.id]); canvas().focus() })
  const before = editor!.authoredDocument
  const duplicate = (behind = true) => behind ? act(() => dispatchEditorCommand(editor!, 'duplicate-behind')) : key('d', { code: 'KeyD', metaKey: true })
  await duplicate()
  expect(editor!.authoredDocument).toBe(before)
  await act(async () => editor!.select([original.id]))

  const input = document.createElement('input')
  await act(async () => { document.body.append(input); input.focus() })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'd', code: 'KeyD', metaKey: true, bubbles: true,
  })))
  expect(editor!.authoredDocument).toBe(before)
  await act(async () => { input.remove(); canvas().focus() })

  await duplicate()
  const copyBehind = editor!.state.selection[0]
  expect(editor!.state.doc.pages[0].children).toEqual([back.id, copyBehind, original.id, front.id])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.state.selection).toEqual([original.id])
  await act(async () => editor!.select([original.id]))
  await duplicate(false)
  expect(editor!.state.doc.pages[0].children).toEqual([back.id, original.id, editor!.state.selection[0], front.id])
})

test('Sketch Option+Command+V pastes style including corners while Control+Option+Command+V strips corners', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Paste style')
  doc.schemaVersion = 7
  const source = node('star', 60, 40, 100, 90)
  source.fills = [paint('#ee0066')]
  source.strokes = [stroke('#113399', 4)]
  source.effects = [effect('shadow')]
  source.cornerRadius = 8
  source.radii = [12, 12, 12, 12]
  source.smoothing = 0.7
  const rectangle = node('rectangle', 230, 40, 100, 90)
  rectangle.radii = [2, 4, 6, 8]
  rectangle.smoothing = 0.2
  const polygon = node('polygon', 400, 40, 100, 90)
  polygon.cornerRadius = 3
  for (const n of [source, rectangle, polygon]) doc.nodes[n.id] = n
  doc.pages[0].children = [source.id, rectangle.id, polygon.id]
  const readText = async () => copyProperties(doc, source.id)
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText } })
  await act(async () => { editor!.load(doc); editor!.select([rectangle.id, polygon.id]); canvas().focus() })
  const before = editor!.authoredDocument, revision = editor!.state.version
  const pasted = (id: string) => editor!.state.doc.nodes[id]
  await key('v', { code: 'KeyV', metaKey: true, altKey: true, ctrlKey: true })
  for (const id of [rectangle.id, polygon.id]) {
    expect(pasted(id)).toMatchObject({ fills: source.fills, strokes: source.strokes, effects: source.effects })
  }
  expect(pasted(rectangle.id)).toMatchObject({ radii: rectangle.radii, smoothing: rectangle.smoothing })
  expect(pasted(polygon.id).cornerRadius).toBe(3)
  expect(editor!.state.version).toBe(revision + 1)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
  await key('v', { code: 'KeyV', metaKey: true, altKey: true })
  expect(pasted(rectangle.id)).toMatchObject({ radii: [8, 8, 8, 8], smoothing: source.smoothing })
  expect(pasted(polygon.id).cornerRadius).toBe(8)
})

test('Sketch Shift+F restores mixed fill visibility and leaves input typing alone', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Toggle fills')
  const painted = node('rectangle', 60, 40, 100, 90)
  const emptyFill = node('line', 230, 40, 100, 90)
  painted.fills = [paint('#ee0066'), { ...paint('#00bb77'), visible: false }]
  painted.strokes = [stroke('#113399', 4)]
  for (const n of [painted, emptyFill]) doc.nodes[n.id] = n
  doc.pages[0].children = [painted.id, emptyFill.id]
  await act(async () => { editor!.load(doc); editor!.select([painted.id, emptyFill.id]); canvas().focus() })
  const before = editor!.authoredDocument, revision = editor!.state.version
  const fillFlags = () => editor!.state.doc.nodes[painted.id].fills.map(fill => fill.visible)
  const toggle = () => key('F', { code: 'KeyF', shiftKey: true })

  const input = document.createElement('input')
  await act(async () => { document.body.append(input); input.focus() })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', shiftKey: true, bubbles: true })))
  expect(editor!.authoredDocument).toBe(before)
  await act(async () => { input.remove(); canvas().focus() })

  await toggle()
  expect(fillFlags()).toEqual([false, false])
  expect(editor!.state.version).toBe(revision + 1)
  expect(editor!.state.doc.nodes[painted.id].strokes).toEqual(before.nodes[painted.id].strokes)
  expect(editor!.state.doc.nodes[emptyFill.id]).toBe(before.nodes[emptyFill.id])
  await act(async () => { editor!.set({ tool: 'zoom' }) })
  await toggle()
  expect(fillFlags()).toEqual([true, false])
  expect(editor!.authoredDocument).toEqual(before)
  await act(async () => editor!.undo())
  expect(fillFlags()).toEqual([false, false])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch Shift+B hides and restores the selection’s individual border flags', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Toggle borders')
  const first = node('rectangle', 60, 40, 100, 90)
  const second = node('ellipse', 230, 40, 100, 90)
  first.strokes = [stroke('#ff0000', 6), { ...stroke('#00ff00', 3), visible: false }]
  second.strokes = [stroke('#0000ff', 4)]
  for (const n of [first, second]) doc.nodes[n.id] = n
  doc.pages[0].children = [first.id, second.id]
  await act(async () => { editor!.load(doc); editor!.select([first.id, second.id]); canvas().focus() })
  const prior = editor!.authoredDocument, revision = editor!.state.version
  const read = () => [first.id, second.id].map(id => editor!.state.doc.nodes[id].strokes.map(row => row.visible))
  const toggle = () => key('B', { code: 'KeyB', shiftKey: true })
  await toggle()
  expect(read()).toEqual([[false, false], [false]])
  expect(editor!.state.version).toBe(revision + 1)
  await act(async () => { editor!.set({ tool: 'zoom' }) })
  await toggle()
  expect(read()).toEqual([[true, false], [true]])
  expect(editor!.authoredDocument).toEqual(prior)
  await act(async () => editor!.undo())
  expect(read()).toEqual([[false, false], [false]])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(prior)
  expect(editor!.canUndo).toBe(false)
  await key('b', { code: 'KeyB' })
  expect(editor!.state.tool).toBe('select')
})

test('Sketch Shift+X swaps paint rows in order, preserving border geometry and one-step undo', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Swap paints')
  const layer = node('rectangle', 60, 40, 100, 90)
  const fillOnly = node('rectangle', 230, 40, 100, 90)
  const unsupported = node('line', 400, 40, 100, 90)
  const gradient = { ...paint('#f02040'), kind: 'linear' as const, visible: false }
  layer.fills = [gradient, paint('#00bb90')]
  layer.strokes = [
    { ...stroke('#1030f0', 7), align: 'inside', dash: '4 2' },
    { ...stroke('#8866aa', 3), visible: false },
  ]
  for (const n of [layer, fillOnly, unsupported]) doc.nodes[n.id] = n
  doc.pages[0].children = [layer.id, fillOnly.id, unsupported.id]
  await act(async () => { editor!.load(doc); canvas().focus() })
  const before = editor!.authoredDocument, revision = editor!.state.version
  const press = async () => {
    await key('X', { code: 'KeyX', shiftKey: true })
    expect(editor!.authoredDocument).toBe(before)
    await act(async () => canvas().dispatchEvent(new KeyboardEvent('keyup', { key: 'X', code: 'KeyX', shiftKey: true, bubbles: true })))
  }
  await act(async () => editor!.select([layer.id, unsupported.id]))
  await press()
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(revision)
  await act(async () => editor!.select([layer.id, fillOnly.id]))

  const input = document.createElement('input')
  await act(async () => { document.body.append(input); input.focus() })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'X', code: 'KeyX', shiftKey: true, bubbles: true })))
  expect(editor!.authoredDocument).toBe(before)
  await act(async () => { input.remove(); canvas().focus() })

  await press()
  const updated = editor!.state.doc.nodes[layer.id]
  // #6037 pairs enabled rows. Hidden paints keep their original geometry.
  expect(updated.fills).toEqual([gradient, expect.objectContaining({ color: '#1030f0', visible: true })])
  expect(updated.strokes[0]).toMatchObject({
    width: 7, align: 'inside', dash: '4 2', visible: true, paint: { color: '#00bb90' },
  })
  expect(updated.strokes[1]).toEqual(layer.strokes[1])
  const turnedIntoBorder = editor!.state.doc.nodes[fillOnly.id]
  expect(turnedIntoBorder.fills).toEqual([])
  expect(turnedIntoBorder.strokes).toHaveLength(1)
  expect(turnedIntoBorder.strokes[0].paint.color).toBe(fillOnly.fills[0].color)
  expect(editor!.state.version).toBe(revision + 1)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch Shift+A auto-pins the selection, shows its pins, and restores prior constraints', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Auto Pin')
  const frame = node('frame', 70, 80, 300, 200)
  const child = node('rectangle', 246, 157, 40, 30)
  const sibling = node('rectangle', 10, 16, 30, 20)
  child.constraints = { horizontal: 'center', vertical: 'start' }
  frame.children = [child.id, sibling.id]
  for (const n of [frame, child, sibling]) doc.nodes[n.id] = n
  doc.pages[0].children = [frame.id]
  await act(async () => { editor!.load(doc); canvas().focus() })
  const before = editor!.authoredDocument, revision = editor!.state.version
  const read = (id: string) => editor!.state.doc.nodes[id]
  const press = (repeat = false) => key('A', { code: 'KeyA', shiftKey: true, repeat })
  const active = (edge: string) => document.querySelector(`.constraint-box .edge-${edge}`)?.getAttribute('aria-pressed')
  const expectPinned = () => {
    expect(read(child.id).constraints).toMatchObject({ horizontal: 'end', vertical: 'end' })
    expect(active('right')).toBe('true')
    expect(active('bottom')).toBe('true')
  }

  await press()
  await act(async () => editor!.select([frame.id]))
  await press()
  expect(editor!.authoredDocument).toBe(before)
  await act(async () => editor!.select([child.id]))
  await press()
  expect(editor!.state.version).toBe(revision + 1)
  expectPinned()
  expect(read(sibling.id).constraints).toBeUndefined()
  expect(read(child.id).transform).toEqual(before.nodes[child.id].transform)
  expect(read(frame.id).layout).toBeUndefined()
  await press(true)
  expect(editor!.state.version).toBe(revision + 1)
  await press()
  expect(editor!.authoredDocument).toEqual(before)
  expect(active('top')).toBe('true')
  await act(async () => editor!.undo())
  expectPinned()
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch Auto Pin Contents pins only direct children and is a single undoable edit', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Auto Pin Contents')
  const frame = node('frame', 70, 80, 300, 200)
  const bottomRight = node('rectangle', 246, 157, 40, 30)
  const centered = node('ellipse', 130, 85, 40, 30)
  const strip = node('rectangle', 0, 0, 300, 20)
  const group = node('group', 12, 65, 70, 20)
  const grandchild = node('rectangle', 0, 0, 70, 20)
  group.children = [grandchild.id]
  frame.children = [bottomRight.id, centered.id, strip.id, group.id]
  for (const n of [frame, bottomRight, centered, strip, group, grandchild]) doc.nodes[n.id] = n
  doc.pages[0].children = [frame.id]
  await act(async () => { editor!.load(doc) })
  const n = (id: string) => editor!.state.doc.nodes[id]
  const revision = editor!.state.version, before = editor!.authoredDocument
  const press = () => key('Å', { code: 'KeyA', altKey: true, shiftKey: true })

  await act(async () => { editor!.select([bottomRight.id]); canvas().focus() })
  await press()
  expect(editor!.authoredDocument).toBe(before)
  await act(async () => editor!.select([frame.id]))
  await press()
  expect(editor!.state.version).toBe(revision + 1)
  expect(n(bottomRight.id).constraints).toMatchObject({ horizontal: 'end', vertical: 'end' })
  expect(n(centered.id).constraints).toMatchObject({ horizontal: 'scale', vertical: 'scale' })
  expect(n(centered.id).bindings).toMatchObject({ sketchFixedUnpinnedAxes: '[true,true]' })
  expect(n(strip.id).constraints).toMatchObject({ horizontal: 'stretch', vertical: 'start' })
  expect(n(group.id).constraints).toMatchObject({ horizontal: 'start', vertical: 'start' })
  expect(n(grandchild.id).constraints).toBeUndefined()
  expect(n(frame.id).constraints).toBeUndefined()
  for (const id of frame.children) expect(n(id).transform).toEqual(before.nodes[id].transform)
  await press()
  expect(editor!.state.version).toBe(revision + 1)

  await act(async () => { editor!.change('Resize fixture', draft => { draft.nodes[frame.id].width = 400; draft.nodes[frame.id].height = 260 }) })
  expect(n(bottomRight.id).transform.slice(4)).toEqual([346, 217])
  expect(n(centered.id).transform.slice(4)).toEqual([180, 115])
  expect(n(strip.id).width).toBe(400)
  await act(async () => editor!.undo())
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test.each([
  { name: 'wide selection clears the view controls horizontally', width: 1190, height: 968, inset: 60, shapeWidth: 208, shapeHeight: 190,
    viewTools: { left: 798, right: 909, top: 859, bottom: 895 } },
  { name: 'medium tall selection', width: 902, height: 862, inset: 60, shapeWidth: 208, shapeHeight: 190 },
  { name: 'bottom resize handle clears the raised view controls', width: 800, height: 622, inset: 60, shapeWidth: 208, shapeHeight: 190,
    viewTools: { left: 574, right: 685, top: 513, bottom: 549 }, selectionInset: 109 },
  { name: 'narrow horizontal selection', width: 642, height: 702, inset: 60, shapeWidth: 110, shapeHeight: 65 },
  { name: 'narrow square selection', width: 642, height: 702, inset: 60, shapeWidth: 48, shapeHeight: 48 },
])('Figma fit keeps the size label above the floating toolbar: $name', async ({ width, height, inset, shapeWidth, shapeHeight, viewTools, selectionInset }) => {
  applyInterfaceLayout('figma')
  await render()
  const current = editor!, doc = blank('Toolbar-safe fit'), shape = node('rectangle', 0, 0, shapeWidth, shapeHeight)
  const sibling = node('rectangle', 500, -100, 100, 80)
  doc.nodes = { [shape.id]: shape, [sibling.id]: sibling }; doc.pages[0].children = [shape.id, sibling.id]
  await act(async () => { current.load(doc); current.select([shape.id]); canvas().focus() })
  const host = canvas(), toolbar = document.querySelector<HTMLElement>('.canvas-workspace > .floating-toolbar')!
  Object.defineProperties(host, {
    clientWidth: { configurable: true, value: width }, clientHeight: { configurable: true, value: height },
  })
  const rect = (top: number, bottom: number, left = 0, right = width) =>
    ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON() {} })
  host.getBoundingClientRect = () => rect(0, height)
  toolbar.getBoundingClientRect = () => rect(height - inset, height)
  if (viewTools) {
    const actual = toolbar.querySelector<HTMLElement>('[data-testid="figma-view-tools"]')
    const controls = actual ?? document.createElement('div')
    if (!actual) {
      controls.dataset.testid = 'figma-view-tools'
      toolbar.append(controls)
    }
    controls.getBoundingClientRect = () => rect(viewTools.top, viewTools.bottom, viewTools.left, viewTools.right)
  }
  const before = current.authoredDocument, version = current.state.version
  const selectionBox = { x: 0, y: 0, width: shapeWidth, height: shapeHeight }
  const expected = fitSelectedBounds(selectionBox, { width, height: height - (selectionInset ?? inset) }, 'figma')

  await key('2', { code: 'Digit2', shiftKey: true })
  expect(current.state.view).toEqual(expected)
  const toolbarTop = height - inset
  const selectionBottom = shapeHeight * current.state.view.zoom + current.state.view.y
  expect(toolbarTop - selectionBottom).toBeGreaterThanOrEqual(40 - 1e-7)
  if (selectionInset != null) expect(height - selectionInset - selectionBottom).toBeGreaterThanOrEqual(40 - 1e-7)
  const label = document.querySelector<SVGGElement>('[data-testid="canvas-selection-size"]')!
  const labelFrame = label.querySelector<SVGRectElement>('rect')!
  const labelBottom = (Number(labelFrame.getAttribute('y')) + Number(labelFrame.getAttribute('height'))) * current.state.view.zoom + current.state.view.y
  expect(labelBottom).toBeLessThanOrEqual(toolbarTop)
  expect(document.querySelector('[data-testid^="resize-"]')).not.toBeNull()

  const fullBox = { x: 0, y: -100, width: 600, height: shapeHeight + 100 }
  const fullExpected = fitSelectedBounds(fullBox, { width, height: height - inset }, 'figma')
  await key('1', { code: 'Digit1', shiftKey: true })
  expect(current.state.view).toEqual(fullExpected)
  const fullBottom = (fullBox.y + fullBox.height) * current.state.view.zoom + current.state.view.y
  expect(toolbarTop - fullBottom).toBeGreaterThanOrEqual(40 - 1e-7)
  expect(current.state.selection).toEqual([shape.id])
  expect(current.authoredDocument).toBe(before)
  expect(current.state.version).toBe(version)
  expect(current.canUndo).toBe(false)
})

test('Sketch layer search admits view commands but keeps text input isolated and Escape walks parents', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const toolbar = this.classList.contains('sketch-window-toolbar')
    return { left: 0, top: 0, right: 1000, bottom: toolbar ? 0 : 800, width: 1000, height: toolbar ? 0 : 800, x: 0, y: 0, toJSON() {} }
  })
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true }, onCommand: () => () => {}, onCloseRequested: () => () => {},
    setDirty: async () => ({}), readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  applyInterfaceLayout('sketch')
  await render()
  const current = editor!, doc = blank('Search navigation')
  const stack = node('frame', 0, 0, 315, 240), nest = node('frame', 20, 20, 140, 140), spot = node('rectangle', 10, 10, 48, 48)
  const accent = node('rectangle', 70, 10, 30, 30), strip = node('rectangle', 10, 70, 30, 30), panel = node('frame', 500, 0, 200, 200)
  stack.name = 'Stack'; nest.name = 'Nest'; spot.name = 'Spot'; accent.name = 'Accent'; strip.name = 'Strip'; panel.name = 'Panel'
  nest.children = [strip.id, spot.id, accent.id]; stack.children = [nest.id]
  for (const n of [stack, nest, spot, accent, strip, panel]) doc.nodes[n.id] = n
  doc.pages[0].children = [stack.id, panel.id]
  await act(async () => { current.load(doc); current.select([spot.id]); canvas().focus() })
  const before = current.authoredDocument, version = current.state.version
  const field = () => document.querySelector<HTMLInputElement>('.sketch-layer-search input')!
  const setQuery = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value)
      field().dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const pressField = async (key: string, code: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...init })
    await act(async () => { field().dispatchEvent(event) })
    return event
  }
  await key('ƒ', { code: 'KeyF', metaKey: true, altKey: true })
  expect(document.activeElement).toBe(field())
  await setQuery('Spo')
  expect([...document.querySelectorAll('[role="treeitem"]')].map(row => row.getAttribute('aria-label'))).toEqual([
    'Stack', 'Nest', 'Accent', 'Spot', 'Strip',
  ])

  const zooms: number[] = []
  for (const digit of [2, 4, 1]) {
    const previous = current.state.view
    const event = await pressField(String(digit), `Digit${digit}`, { metaKey: true })
    expect(event.defaultPrevented).toBe(true)
    expect(current.state.view).not.toEqual(previous)
    expect(field().value).toBe('Spo')
    expect(document.activeElement).toBe(field())
    expect(current.state.selection).toEqual([spot.id])
    zooms.push(current.state.view.zoom)
  }
  expect(new Set(zooms).size).toBe(3)

  const beforeIme = current.state.view
  const ime = await pressField('2', 'Digit2', { metaKey: true, isComposing: true })
  expect(ime.defaultPrevented).toBe(false)
  expect(current.state.view).toEqual(beforeIme)
  await setQuery('no matching layer')
  expect(document.querySelectorAll('[role="treeitem"]')).toHaveLength(0)
  const beforeEmptyResult = current.state.view
  await pressField('2', 'Digit2', { metaKey: true })
  expect(current.state.view).not.toEqual(beforeEmptyResult)
  expect(field().value).toBe('no matching layer')
  expect(document.activeElement).toBe(field())

  const beforeOtherKeys = { view: current.state.view, tool: current.state.tool }
  for (const [key, code, init] of [
    ['x', 'KeyX', { metaKey: true }], ['Backspace', 'Backspace', {}], ['Delete', 'Delete', {}], ['4', 'Digit4', {}],
  ] as const) await pressField(key, code, init)
  expect(current.state.view).toEqual(beforeOtherKeys.view)
  expect(current.state.tool).toBe(beforeOtherKeys.tool)
  expect(current.state.selection).toEqual([spot.id])
  expect(current.state.doc).toBe(before)

  await setQuery('Spot')
  await pressField('Escape', 'Escape')
  expect(field().value).toBe('')
  expect(document.activeElement).toBe(field())
  expect(current.state.selection).toEqual([spot.id])
  await pressField('Escape', 'Escape')
  expect(document.activeElement).toBe(canvas())
  expect(current.state.selection).toEqual([nest.id])
  await key('Escape', { code: 'Escape' })
  expect(current.state.selection).toEqual([stack.id])
  expect(current.authoredDocument).toBe(before)
  expect(current.state.version).toBe(version)
  expect(current.canUndo).toBe(false)
})

test.each([false, true])('Sketch zooms a nested selection to its top-level frame (desktop: %s)', async desktop => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const toolbar = this.classList.contains('sketch-window-toolbar')
    return { left: 0, top: 0, right: 1000, bottom: toolbar ? 0 : 800, width: 1000, height: toolbar ? 0 : 800, x: 0, y: 0, toJSON() {} }
  })
  if (desktop) Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true }, onCommand: () => () => {}, onCloseRequested: () => () => {},
    setDirty: async () => ({}), readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Frame zoom')
  const frame = node('frame', 430, 190, 340, 240)
  const nested = node('frame', 15, 30, 170, 120)
  const child = node('rectangle', 8, 19, 25, 30)
  const outside = node('rectangle', 45, 60, 60, 40)
  frame.children = [nested.id]; nested.children = [child.id]
  for (const n of [frame, nested, child, outside]) doc.nodes[n.id] = n
  doc.pages[0].children = [frame.id, outside.id]
  await act(async () => { editor!.load(doc) })
  const view = { x: -38, y: 72, zoom: 1.25 }
  await act(async () => { editor!.select([frame.id]); canvas().focus() })
  await key('2', { code: 'Digit2', shiftKey: true })
  const fitted = editor!.state.view
  const topLevelFit = fitSketchTopLevelFrameBounds({ x: 430, y: 190, width: 340, height: 240 }, { width: 1000, height: 800 })
  expect(fitted).not.toEqual(view)
  expect(topLevelFit.zoom).toBeLessThan(fitted.zoom)
  const before = editor!.authoredDocument, revision = editor!.state.version
  await act(async () => { editor!.select([child.id]); editor!.set({ view }) })
  const cmd4 = async () => {
    const event = new KeyboardEvent('keydown', { key: '4', code: 'Digit4', metaKey: true, bubbles: true, cancelable: true })
    await act(async () => canvas().dispatchEvent(event))
    return event.defaultPrevented
  }
  expect(await cmd4()).toBe(desktop)
  expect(editor!.state.view).toEqual(desktop ? topLevelFit : view)
  if (!desktop) {
    const zoom = document.querySelector<HTMLDetailsElement>('.view-menu')!
    await act(async () => { zoom.open = true; zoom.dispatchEvent(new Event('toggle')) })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-zoom-frame"]')!.click() })
    expect(editor!.state.view).toEqual(topLevelFit)
  }
  expect(editor!.state.selection).toEqual([child.id])

  await act(async () => { editor!.select([frame.id]); editor!.set({ view }); canvas().focus() })
  if (desktop) { await cmd4(); await cmd4() }
  else {
    const zoom = document.querySelector<HTMLDetailsElement>('.view-menu')!
    await act(async () => { zoom.open = true; zoom.dispatchEvent(new Event('toggle')) })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-zoom-frame"]')!.click() })
  }
  expect(editor!.state.view).toEqual(topLevelFit)
  expect(editor!.state.selection).toEqual([frame.id])

  await act(async () => { editor!.select([outside.id]); editor!.set({ view }); canvas().focus() })
  if (desktop) await cmd4()
  else {
    const zoom = document.querySelector<HTMLDetailsElement>('.view-menu')!
    await act(async () => { zoom.open = true; zoom.dispatchEvent(new Event('toggle')) })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="sketch-zoom-frame"]')!.click() })
  }
  expect(editor!.state.view).toEqual(view)
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(revision)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch held zoom uses the pointer or center and restores each page’s original camera', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Temporary zoom')
  const page = doc.pages[0].id
  const otherPage = uid()
  doc.pages.push({ id: otherPage, name: 'Second', background: '#ffffff', children: [] })
  const view = { x: -45, y: 84, zoom: 3.5 }
  const point = { x: 240, y: 198 }
  await act(async () => { editor!.load(doc) })
  await act(async () => {
    editor!.setViewCoalesced(view)
    editor!.pointerScreen = point
    canvas().focus()
  })
  const before = editor!.authoredDocument, revision = editor!.state.version
  expect(editor!.effectiveView()).toEqual(view)
  const down = () => key('~', { code: 'Backquote', shiftKey: true })
  const up = () => key('`', { code: 'Backquote' }, 'keyup')
  await down()
  expect(editor!.state.view).toEqual(zoomAt(view, 1, point))
  const previewPoint = screenToWorld(editor!.state.view, point)
  const originalPoint = screenToWorld(view, point)
  expect(previewPoint.x).toBeCloseTo(originalPoint.x, 10)
  expect(previewPoint.y).toBeCloseTo(originalPoint.y, 10)
  await key('~', { code: 'Backquote', shiftKey: true, repeat: true })
  expect(editor!.state.view).toEqual(zoomAt(view, 1, point))
  await up()
  expect(editor!.state.view).toEqual(view)

  editor!.pointerScreen = null
  await key('§', { code: 'IntlBackslash' })
  expect(editor!.state.view).toEqual(zoomAt(view, 1, { x: 500, y: 400 }))
  await act(async () => window.dispatchEvent(new Event('blur')))
  expect(editor!.state.view).toEqual(view)

  await down()
  await act(async () => editor!.switchPage(otherPage))
  const second = editor!.state.view
  await up()
  expect(editor!.state.view).toEqual(second)
  await act(async () => editor!.switchPage(page))
  expect(editor!.state.view).toEqual(view)

  const input = document.createElement('input')
  document.body.append(input)
  try {
    await act(async () => {
      input.focus()
      input.dispatchEvent(new KeyboardEvent('keydown', { key: '~', code: 'Backquote', shiftKey: true, bubbles: true }))
    })
    expect(editor!.state.view).toEqual(view)
  } finally { input.remove() }
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.state.version).toBe(revision)
})

test('Sketch Shift-Command-P rounds coordinates and dimensions independently while preserving rotation', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Round to Pixel')
  const plain = node('rectangle', -10.5, 21.51, 45.5, 18.5)
  const rotated = node('rectangle', 120.43, 78.71, 61.24, 32.59)
  rotated.transform = [.8, .6, -.6, .8, 120.43, 78.71]
  const integer = node('rectangle', 240, 86, 60, 48)
  const text = node('text', 310.27, 110.42, 128, 36)
  doc.nodes = Object.fromEntries([plain, rotated, integer, text].map(layer => [layer.id, layer]))
  doc.pages[0].children = [plain.id, rotated.id, integer.id, text.id]
  const ids = [plain.id, rotated.id, integer.id]
  await act(async () => { editor!.load(doc); editor!.select(ids); canvas().focus() })
  const before = editor!.authoredDocument, revision = editor!.state.version
  const round = () => key('P', { code: 'KeyP', shiftKey: true, metaKey: true })
  await act(async () => editor!.set({ tool: 'hand' }))
  await round()
  expect(editor!.authoredDocument).toBe(before)
  await act(async () => { editor!.set({ tool: 'select' }); editor!.select([text.id]) })
  await key('Enter')
  const textarea = document.querySelector<HTMLTextAreaElement>('.rich-text-editor textarea')!
  expect(textarea).toBeTruthy()
  await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'P', code: 'KeyP', shiftKey: true, metaKey: true, bubbles: true, cancelable: true,
  })))
  expect(editor!.authoredDocument).toBe(before)
  await act(async () => textarea.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  })))
  await act(async () => { editor!.select(ids); canvas().focus() })
  await round()
  const after = editor!.authoredDocument
  expect(after.nodes[plain.id]).toMatchObject({ transform: [1, 0, 0, 1, -11, 22], width: 46, height: 19 })
  expect(after.nodes[integer.id]).toBe(before.nodes[integer.id])
  const layer = after.nodes[rotated.id], box = selectionParentBounds(after, rotated.id), old = selectionParentBounds(before, rotated.id)
  expect(layer.width).toBeCloseTo(61, 8)
  expect(layer.height).toBeCloseTo(33, 8)
  expect(box.x).toBeCloseTo(Math.round(old.x), 8)
  expect(box.y).toBeCloseTo(Math.round(old.y), 8)
  for (const [i,value] of layer.transform.slice(0, 4).entries()) expect(value).toBeCloseTo(rotated.transform[i], 8)
  expect(editor!.state.version).toBe(revision + 1)
  await round()
  expect(editor!.authoredDocument).toBe(after)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
})

test('Sketch Control-Command-X toggles pixel bounds snapping while fit-pixel-bounds fits selected bounds outward', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Pixel fitting')
  const plain = node('rectangle', -12.22, -21.68, 20.38, 10.45)
  const parent = node('frame', 90.3, 75.7, 300, 200)
  const rotated = node('rectangle', 22.2, 16.8, 61.5, 33.4)
  rotated.transform = [.8, .6, -.6, .8, 22.2, 16.8]
  parent.children = [rotated.id]
  doc.nodes = Object.fromEntries([plain, parent, rotated].map(layer => [layer.id, layer]))
  doc.pages[0].children = [plain.id, parent.id]
  const ids = [plain.id, rotated.id]
  await act(async () => { editor!.load(doc); editor!.select(ids); canvas().focus() })
  const before = editor!.authoredDocument, version = editor!.state.version, snap = editor!.state.snapPixels
  await key('x', { code: 'KeyX', ctrlKey: true, metaKey: true })
  expect(editor!.state.snapPixels).toBe(!snap)
  await key('x', { code: 'KeyX', ctrlKey: true, metaKey: true })
  expect(editor!.state.snapPixels).toBe(snap)
  expect(editor!.authoredDocument).toBe(before)
  const edges = (document: typeof doc, id: string) => {
    const box = selectionParentBounds(document, id)
    return [box.x, box.y, box.x + box.width, box.y + box.height]
  }
  const fit = () => act(() => dispatchEditorCommand(editor!, 'fit-pixel-bounds'))
  await fit()
  const after = editor!.authoredDocument
  for (const [index, edge] of edges(after, plain.id).entries()) {
    expect(edge).toBeCloseTo([-13, -22, 9, -11][index], 8)
  }
  for (const [index, edge] of edges(after, rotated.id).entries()) {
    const original = edges(before, rotated.id)[index]
    expect(edge).toBeCloseTo(index < 2 ? Math.floor(original) : Math.ceil(original), 8)
  }
  expect(after.nodes[parent.id]).toBe(before.nodes[parent.id])
  expect(editor!.state.snapPixels).toBe(snap)
  expect(editor!.state.version).toBe(version + 1)
  await fit()
  expect(editor!.authoredDocument).toBe(after)
  expect(editor!.state.version).toBe(version + 1)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
})

test('Sketch Command-Y creates an in-place instance and a source in one undo step', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Create Symbol')
  const parent = node('frame', 30, 60, 600, 340)
  const beforeSibling = node('rectangle', 1, 1, 16, 16)
  const selected = node('frame', 90, 80, 120, 75)
  const child = node('rectangle', 10, 13, 30, 26)
  const afterSibling = node('rectangle', 230, 85, 16, 16)
  selected.name = 'QA Symbol'
  selected.transform = [0.8, 0.6, -0.6, 0.8, 90, 80]
  selected.children = [child.id]
  parent.children = [beforeSibling.id, selected.id, afterSibling.id]
  doc.nodes = Object.fromEntries([parent, beforeSibling, selected, child, afterSibling].map(layer => [layer.id, layer]))
  doc.pages[0].children = [parent.id]
  await act(async () => { editor!.load(doc); editor!.select([selected.id]); canvas().focus() })
  const initial = editor!.authoredDocument
  const open = () => key('y', { code: 'KeyY', metaKey: true })
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="创建组件"]')!
  await open()
  expect(dialog()).toBeTruthy()
  expect(editor!.authoredDocument).toBe(initial)
  await act(async () => dialog().querySelector('header button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  expect(editor!.authoredDocument).toBe(initial)
  for (const send of [false, true]) {
    await act(async () => { editor!.select([selected.id]); canvas().focus() })
    await open()
    await pickOption(dialog(), send ? '' : editor!.state.page, '页面')
    const version = editor!.state.version
    await act(async () => dialog().querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
    expect(dialog()).toBeNull()
    expect(editor!.state.version).toBe(version + 1)
    const result = editor!.authoredDocument, instance = result.nodes[editor!.state.selection[0]]
    expect(instance.instance?.componentId).toBe(selected.id)
    expect(instance.transform).toEqual(selected.transform)
    expect(result.nodes[parent.id].children).toEqual([beforeSibling.id, instance.id, afterSibling.id])
    expect(result.nodes[selected.id].component).toBeDefined()
    expect(result.nodes[selected.id].children).toEqual([child.id])
    expect(result.pages.find(page => page.children.includes(selected.id))?.name).toBe(send ? '组件' : initial.pages[0].name)
    const displayed = editor!.state.doc
    const instanceChild = displayed.nodes[instance.id].children[0]
    expect(worldMatrix(displayed, instanceChild)).toEqual(worldMatrix(initial, child.id))
    await act(async () => editor!.undo())
    expect(editor!.authoredDocument).toEqual(initial)
    expect(editor!.canUndo).toBe(false)
  }
})

test('Sketch Y opens the symbol picker and inserts an existing source only after confirmation', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const picker = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="置入组件"]')!
  const open = () => key('y', { code: 'KeyY' })
  const cancel = () => act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  })))
  await act(async () => { editor!.load(blank('Empty symbols')); canvas().focus() })
  const empty = editor!.authoredDocument
  await open()
  expect(picker().textContent).toContain('没有可置入的组件')
  expect(picker().querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true)
  await cancel()
  expect(picker()).toBeNull()
  expect(editor!.authoredDocument).toBe(empty)

  const { doc } = componentFixture()
  const source = Object.values(doc.nodes).find(layer => layer.component)!
  source.name = 'Source of the inserted symbol'
  await act(async () => { editor!.load(doc); canvas().focus() })
  const initial = editor!.authoredDocument
  await open()
  expect(picker().textContent).toContain(source.name)
  expect(editor!.authoredDocument).toBe(initial)
  await cancel()
  expect(editor!.authoredDocument).toBe(initial)
  await open()
  await pickOption(picker(), source.id)
  const version = editor!.state.version
  await act(async () => picker().querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  const selected = editor!.state.selection[0]
  expect(picker()).toBeNull()
  expect(editor!.authoredDocument.nodes[selected].instance?.componentId).toBe(source.id)
  expect(editor!.authoredDocument.nodes[source.id]).toEqual(initial.nodes[source.id])
  expect(editor!.state.version).toBe(version + 1)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(initial)
})

test('Sketch Shift+C and Shift+Y do not open the component insertion dialog', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const before = editor!.state.doc
  await act(async () => canvas().focus())
  for (const [key, code] of [['C', 'KeyC'], ['Y', 'KeyY']] as const) {
    await act(async () => canvas().dispatchEvent(new KeyboardEvent('keydown', {
      key, code, shiftKey: true, bubbles: true, cancelable: true,
    })))
    expect(document.querySelector('[role="dialog"][aria-label="置入组件"]')).toBeNull()
  }
  expect(editor!.state.doc).toBe(before)
  await key('c', { code: 'KeyC' })
  expect(document.querySelector('[role="dialog"][aria-label="置入组件"]')).not.toBeNull()
})

test('Sketch Option-Command-R replaces the chosen instance or shared style in one undo', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const { doc, ids } = componentFixture()
  const shape = node('rectangle'), text = node('text'), frame = node('frame', 0, 0, 300, 200)
  const fill = paint('#d92454'), newFill = paint('#4180f2')
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.styles = {
    accent: { name: 'Accent', kind: 'paint', value: [fill] },
    neutral: { name: 'Neutral', kind: 'paint', value: [newFill] },
    label: { name: 'Label', kind: 'text', value: defaultTextStyle() },
    caption: { name: 'Caption', kind: 'text', value: { ...defaultTextStyle(), letterSpacing: 2 } },
  }
  shape.fills = [fill]
  shape.styleRefs = { fills: 'accent' }
  text.text = 'Keep this text'
  text.textStyle = defaultTextStyle()
  text.styleRefs = { textStyle: 'label' }
  frame.styleRefs = { fills: 'accent' }
  for (const n of [shape, text, frame]) {
    doc.nodes[n.id] = n
    doc.pages[0].children.push(n.id)
  }
  await act(async () => { editor!.load(doc); canvas().focus() })
  const replace = () => key('®', { code: 'KeyR', altKey: true, metaKey: true })
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
  const select = (id: string) => act(async () => editor!.select([id]))
  const choose = async (id: string) => {
    await pickOption(dialog()!, id)
    await act(async () => dialog()!.querySelector<HTMLButtonElement>('button[type=submit]')!.click())
    expect(dialog()).toBeNull()
  }

  await replace()
  expect(dialog()).toBeNull()
  await select(ids.a)
  const before = editor!.authoredDocument
  await replace()
  expect(dialog()?.getAttribute('aria-label')).toBe('替换组件')
  expect(document.activeElement?.getAttribute('type')).toBe('search')
  expect(editor!.authoredDocument).toBe(before)
  await choose(ids.iconB)
  expect(editor!.authoredDocument.nodes[ids.a].instance?.componentId).toBe(ids.iconB)
  expect(editor!.authoredDocument.nodes[ids.b].instance?.componentId).toBe(ids.button)
  expect(document.activeElement).toBe(canvas())
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)

  await select(shape.id)
  await replace()
  expect(dialog()?.getAttribute('aria-label')).toBe('替换图层样式')
  await choose('neutral')
  expect(editor!.state.doc.nodes[shape.id].styleRefs?.fills).toBe('neutral')
  await act(async () => editor!.undo())
  expect(editor!.state.doc.nodes[shape.id].styleRefs?.fills).toBe('accent')

  await select(text.id)
  await replace()
  expect(dialog()?.getAttribute('aria-label')).toBe('替换文字样式')
  await choose('caption')
  expect(editor!.state.doc.nodes[text.id]).toMatchObject({ text: 'Keep this text', styleRefs: { textStyle: 'caption' } })
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)

  await select(frame.id)
  await replace()
  expect(dialog()?.getAttribute('aria-label')).toBe('选择模板')
  await act(async () => dialog()!.querySelector('button')!.click())
  await act(async () => applyInterfaceLayout('figma'))
  await select(ids.a)
  await replace()
  expect(dialog()).toBeNull()
})

test('Sketch Control-Option-S restores the linked appearance and leaves a single undo', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank(), shape = node('rectangle'), other = node('rectangle', 200)
  const shared = paint('#214989'), override = paint('#d14021')
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.styles.calendar = { kind: 'paint', name: 'Calendar', value: [shared] }
  for (const layer of [shape, other]) {
    layer.styleRefs = { fills: 'calendar' }
    layer.fills = [shared]
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  await act(async () => { editor!.load(doc); editor!.select([shape.id]); canvas().focus() })
  const reset = () => key('ß', { code: 'KeyS', ctrlKey: true, altKey: true })
  const selected = () => editor!.state.doc.nodes[shape.id]
  await reset()
  expect(editor!.canUndo).toBe(false)
  await act(async () => editor!.updateProperties([shape.id], { fills: [override], strokes: [stroke('#144e52', 3)] }))
  expect(selected()).toMatchObject({ fills: [override], styleRefs: { fills: 'calendar' }, sketchLayerStyleOverridden: true })
  const reopened = parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(editor!.authoredDocument))))
  await act(async () => { expect(editor!.load(reopened)).toBe(true); editor!.select([shape.id]) })
  expect(selected().fills[0].color).toBe(override.color)
  const before = editor!.authoredDocument
  await reset()
  expect(selected().styleRefs?.fills).toBe('calendar')
  expect(selected().fills[0].color).toBe(shared.color)
  expect(selected().strokes).toEqual([])
  expect(selected().sketchLayerStyleOverridden).toBeUndefined()
  expect(editor!.state.doc.nodes[other.id]).toEqual(before.nodes[other.id])
  const version = editor!.state.version
  await reset()
  expect(editor!.state.version).toBe(version)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch Control-S groups a styled layer as a section while Inspector Update still syncs shared styles', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank(), source = node('rectangle'), linked = node('rectangle', 200), unlinked = node('rectangle', 400)
  const originalFill = paint('#214989'), newFill = paint('#d14021'), border = stroke('#70879a', 4)
  doc.schemaVersion = 12
  doc.designSystem = emptySystem()
  doc.designSystem.styles.calendar = { kind: 'paint', name: 'Calendar', value: [originalFill], strokes: [border] }
  for (const layer of [source, linked, unlinked]) {
    if (layer !== unlinked) layer.styleRefs = { fills: 'calendar' }
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  const groupSection = () => key('s', { code: 'KeyS', ctrlKey: true })
  await act(async () => { editor!.load(doc); editor!.select([unlinked.id]); canvas().focus() })
  const original = editor!.authoredDocument
  await groupSection()
  expect(editor!.authoredDocument.nodes[editor!.state.selection[0]].kind).toBe('section')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(original)
  await act(async () => {
    editor!.select([source.id])
    editor!.updateProperties([source.id], { fills: [newFill], strokes: [] })
  })
  const beforeSync = editor!.authoredDocument
  await groupSection()
  expect(editor!.authoredDocument.designSystem?.styles).toEqual(beforeSync.designSystem?.styles)
  await act(async () => editor!.undo())
  const revision = editor!.state.version
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="更新图层样式"]')!.click())
  const afterSync = editor!.authoredDocument
  expect(editor!.state.version).toBe(revision + 1)
  expect(afterSync.designSystem?.styles.calendar).toMatchObject({ value: [newFill], strokes: [] })
  expect(afterSync.nodes[linked.id]).toMatchObject({ fills: [newFill], strokes: [], styleRefs: { fills: 'calendar' } })
  expect(afterSync.nodes[source.id].sketchLayerStyleOverridden).toBeUndefined()
  expect(afterSync.nodes[unlinked.id]).toBe(beforeSync.nodes[unlinked.id])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(beforeSync)
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="更新图层样式"]')!.click())
  expect(editor!.authoredDocument).toEqual(afterSync)
})

test('Sketch inspector resolves frame distances and anchored dimensions before writing numbers', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Geometry anchor QA'), frame = node('frame', 50, 60, 300, 220)
  const group = node('group', 40, 25, 180, 160), shape = node('rectangle', 5, 7, 60, 50), free = node('rectangle', 385, 90, 180, 160)
  frame.children = [group.id]; group.children = [shape.id]
  doc.nodes = Object.fromEntries([frame, group, shape, free].map(node => [node.id, node]))
  doc.pages[0].children = [frame.id, free.id]
  await act(async () => { editor!.load(doc); editor!.select([shape.id]); canvas().focus() })
  const before = editor!.authoredDocument
  const field = (label: string) => document.querySelector<HTMLInputElement>(`input[role="spinbutton"][aria-label="${label}"]`)!
  const enter = async (label: string, value: string) => {
    const input = field(label)
    expect(input).not.toBeNull()
    await act(async () => {
      input.focus()
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    return input
  }
  for (const [label, input, x, y, width, height] of [
    ['X', '+10r', -5, 7, 60, 50], ['Y', '+5b', 5, 2, 60, 50],
    ['X', '20r', 180, 7, 60, 50], ['X', '30L', -10, 7, 60, 50], ['X', '0c', 80, 7, 60, 50],
    ['Y', '15b', 5, 130, 60, 50], ['Y', '9T', 5, -16, 60, 50], ['Y', '12m', 5, 72, 60, 50],
    ['W', '(40 * 2)R', -15, 7, 80, 50], ['W', '80l', 5, 7, 80, 50],
    ['H', '100M', 5, -18, 60, 100], ['H', '100b', 5, -43, 60, 100],
  ] as const) {
    const revision = editor!.state.version
    const changedField = await enter(label, input)
    expect(changedField.validity.customError).toBe(false)
    const layer = editor!.authoredDocument.nodes[shape.id]
    expect(layer.transform[4]).toBeCloseTo(x, 8)
    expect(layer.transform[5]).toBeCloseTo(y, 8)
    expect(layer.width).toBe(width)
    expect(layer.height).toBe(height)
    expect(editor!.state.version).toBe(revision + 1)
    expect(changedField.value).toMatch(/^-?\d+(\.\d+)?$/)
    await act(async () => editor!.undo())
    expect(editor!.authoredDocument).toEqual(before)
    expect(editor!.canUndo).toBe(false)
  }
  await act(async () => editor!.select([free.id]))
  const bad = await enter('X', '20r')
  expect(bad.validationMessage).toBe('该图层没有可换算的画框坐标')
  expect(editor!.authoredDocument).toEqual(before)
  await act(async () => bad.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(bad.value).toBe('385')
})

test('Sketch stack percentage modes persist, reflow with the parent and undo with their dimensions', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Relative stack QA')
  const frame = node('frame', 50, 60, 300, 200)
  const fixed = node('rectangle', 0, 0, 50, 80)
  const child = node('rectangle', 0, 0, 40, 35)
  const fill = node('rectangle', 0, 0, 20, 20)
  frame.layout = { ...defaultLayout(), padding: [10, 30, 20, 20], gap: 10 }
  frame.children = [fixed.id, child.id, fill.id]
  fill.sizing = { ...defaultSizing(), width: 'fill' }
  doc.nodes = Object.fromEntries([frame, fixed, child, fill].map(layer => [layer.id, layer]))
  doc.pages[0].children = [frame.id]
  const patch = () => editor!.authoredDocument.nodes[child.id]
  const choose = async (label: string, value: string) => {
    await act(async () => {
      const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
      expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
      trigger.click()
    })
    await act(async () => {
      const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!
      expect(option).not.toBeNull()
      expect(option.disabled).toBe(false)
      option.click()
    })
  }
  const enter = (label: string, value: string) => act(async () => {
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
    input.focus()
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(input.validity.customError).toBe(false)
  })
  await act(async () => { editor!.load(doc); editor!.select([child.id]) })
  const initial = editor!.authoredDocument
  await choose('宽度模式', 'relative')
  // Switching modes starts at the current width within the padded frame.
  expect(patch().sizing).toMatchObject({ width: 'relative', widthRatio: 40 / (300 - 30 - 20) })
  expect(patch().width).toBeCloseTo(40, 8)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(initial)
  expect(editor!.canUndo).toBe(false)

  await choose('宽度模式', 'relative')
  await enter('相对宽度 %', '50%')
  await choose('高度模式', 'relative')
  await enter('相对高度 %', '40')
  expect(patch()).toMatchObject({
    width: 125, height: 68, sizing: { width: 'relative', widthRatio: 0.5, height: 'relative', heightRatio: 0.4 },
  })
  const proportional = editor!.authoredDocument
  expect(proportional.schemaVersion).toBe(29)
  expect(proportional.nodes[fill.id].width).toBeCloseTo(55, 8)
  expect(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(proportional))))).toEqual(proportional)
  await choose('宽度模式', 'fill')
  expect(patch().sizing?.width).toBe('fill')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(proportional)

  await act(async () => editor!.select([frame.id]))
  await enter('W', '400')
  expect(patch().width).toBe(175)
  expect(editor!.authoredDocument.nodes[fill.id].width).toBeCloseTo(105, 8)
  await enter('H', '260')
  expect(patch().height).toBe(92)
  await act(async () => { editor!.undo(); editor!.undo() })
  expect(editor!.authoredDocument).toEqual(proportional)
})

test('Sketch stack border option reflows rendered stroke extents and undoes the layout change', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Stack border layout QA')
  const frame = node('frame', 50, 60, 300, 200)
  const outside = node('rectangle', 0, 0, 55, 80)
  const center = node('rectangle', 0, 0, 40, 60)
  const clean = node('frame', 350, 60, 200, 120)
  const plain = node('rectangle', 0, 0, 60, 40)
  frame.layout = { ...defaultLayout(), padding: [10, 10, 10, 10], gap: 10 }
  frame.sizing = { ...defaultSizing(), width: 'hug', height: 'hug' }
  frame.children = [outside.id, center.id]
  clean.layout = frame.layout
  clean.sizing = frame.sizing
  clean.children = [plain.id]
  outside.strokes = [{ ...stroke('#222222', 10), align: 'outside' }]
  center.strokes = [{ ...stroke('#333333', 10), align: 'center' }]
  doc.nodes = Object.fromEntries([frame, outside, center, clean, plain].map(layer => [layer.id, layer]))
  doc.pages[0].children = [frame.id, clean.id]
  await act(async () => { editor!.load(doc); editor!.select([frame.id]) })
  const authored = () => editor!.authoredDocument
  const boxes = (ids: string[]) => ids.map(id => {
    const layer = authored().nodes[id]
    return [layer.transform[4], layer.transform[5], layer.width, layer.height]
  })
  const toggle = () => act(async () => {
    const label = [...document.querySelectorAll('.layout-panel label')].find(element => element.textContent === '边框计入布局')
    expect(label).toBeDefined()
    label!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click()
  })
  const ids = [frame.id, outside.id, center.id]
  const initial = authored(), originalBoxes = boxes(ids)
  expect(originalBoxes).toEqual([[50, 60, 125, 100], [10, 10, 55, 80], [75, 10, 40, 60]])
  const revision = editor!.state.version
  await toggle()
  expect(editor!.state.version).toBe(revision + 1)
  expect(boxes(ids)).toEqual([[50, 60, 155, 120], [20, 20, 55, 80], [100, 15, 40, 60]])
  const enabled = authored()
  expect(enabled.schemaVersion).toBe(30)
  expect(enabled.nodes[frame.id].layout?.bordersAffectLayout).toBe(true)
  expect(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(enabled))))).toEqual(enabled)
  await act(async () => editor!.updateProperties([outside.id], {
    strokes: [{ ...enabled.nodes[outside.id].strokes[0], width: 15 }],
  }))
  expect(boxes(ids)).toEqual([[50, 60, 165, 130], [25, 25, 55, 80], [110, 15, 40, 60]])
  await act(async () => editor!.undo())
  expect(authored()).toEqual(enabled)

  await toggle()
  expect(boxes(ids)).toEqual(originalBoxes)
  await act(async () => editor!.undo())
  expect(authored()).toEqual(enabled)
  await act(async () => editor!.undo())
  expect(authored()).toEqual(initial)
  expect(editor!.canUndo).toBe(false)
  await act(async () => editor!.select([clean.id]))
  const noStrokeBoxes = boxes([clean.id, plain.id])
  await toggle()
  expect(boxes([clean.id, plain.id])).toEqual(noStrokeBoxes)
})

test.each([
  { source: 'Sketch', figma: false, mode: 'sketch' },
  { source: 'FIG', figma: true, mode: 'sketch' },
  { source: 'FIG', figma: true, mode: 'figma' },
] as const)('stacking controls preserve authored flow for $source in $mode mode', async ({ figma, mode }) => {
  applyInterfaceLayout(mode)
  await render()
  const doc = blank('Stacking order QA')
  if (figma) {
    doc.schemaVersion = 4
    doc.designSystem = {
      collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {},
      sketchContainers: { figDocument: { source: 'figma' } },
    }
  }
  const frame = node('frame', 50, 60, 300, 200)
  const first = node('rectangle', 0, 0, 60, 70)
  const last = node('rectangle', 0, 0, 70, 60)
  const absolute = node('rectangle', 200, 150, 30, 30)
  frame.name = 'Stacking frame'
  first.name = 'First item'
  last.name = 'Last item'
  absolute.name = 'Absolute item'
  frame.layout = { ...defaultLayout(), padding: [10, 10, 10, 10], gap: -30 }
  frame.children = [first.id, absolute.id, last.id]
  absolute.sizing = { ...defaultSizing(), absolute: true }
  doc.nodes = Object.fromEntries([frame, first, last, absolute].map(layer => [layer.id, layer]))
  doc.pages[0].children = [frame.id]
  await act(async () => { editor!.load(doc); editor!.select([frame.id]) })
  const rootRow = document.querySelector<HTMLElement>('[role="treeitem"][aria-label="Stacking frame"]')!
  if (rootRow.getAttribute('aria-expanded') === 'false') {
    await act(async () => rootRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  }
  const layerNames = () => Array.from(document.querySelectorAll('[role="treeitem"][aria-level="2"]'), row => row.getAttribute('aria-label'))
  const order = async (value: string) => {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="重叠顺序"]')
    if (trigger) {
      await act(async () => { trigger.click() })
      await act(async () => {
        const option = document.querySelector<HTMLButtonElement>(
          `[role="listbox"][aria-label="重叠顺序"] [role="option"][data-value="${value}"]`)!
        expect(option).not.toBeNull()
        option.click()
      })
      return
    }
    // Sketch stack controls keep their own native select.
    await act(async () => {
      const select = document.querySelector<HTMLSelectElement>('select[aria-label="重叠顺序"]')!
      select.value = value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }
  const authored = () => editor!.authoredDocument
  const initial = authored()
  const revision = editor!.state.version
  await order('first-on-top')
  expect(editor!.state.version).toBe(revision + 1)
  expect(authored().schemaVersion).toBe(31)
  expect(authored().nodes[frame.id].children).toEqual([last.id, absolute.id, first.id])
  expect(layerNames()).toEqual(['First item', 'Absolute item', 'Last item'])
  for (const item of [first, last, absolute]) expect(authored().nodes[item.id]).toEqual(initial.nodes[item.id])
  const firstOnTop = authored()
  await order('last-on-top')
  // Both layer lists preserve visual stack order across the overlap switch.
  expect(layerNames()).toEqual(['First item', 'Absolute item', 'Last item'])
  for (const item of [first, last, absolute]) expect(authored().nodes[item.id]).toEqual(initial.nodes[item.id])
  expect(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(authored()))))).toEqual(authored())
  await act(async () => editor!.undo())
  expect(authored()).toEqual(firstOnTop)
  await act(async () => editor!.undo())
  expect(authored()).toEqual(initial)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch rich-text shortcuts format the selected range and later input at a collapsed caret', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Text formatting QA'), text = node('text', 60, 80, 240, 60)
  text.text = 'Sketch ABC'
  text.textStyle = defaultTextStyle()
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  await act(async () => { editor!.load(doc); editor!.select([text.id]); canvas().focus() })
  const before = editor!.authoredDocument
  await key('i', { code: 'KeyI', metaKey: true })
  expect(editor!.authoredDocument.nodes[text.id].textStyle?.italic).toBe(true)
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  const enter = async () => {
    await act(async () => canvas().focus())
    await key('Enter')
    const field = document.querySelector<HTMLTextAreaElement>('.rich-text-editor textarea')!
    expect(document.activeElement).toBe(field)
    return field
  }
  const send = (input: HTMLElement, value: string) => act(async () => input.dispatchEvent(new KeyboardEvent('keydown', {
    key: value, code: value.length === 1 ? `Key${value.toUpperCase()}` : value, metaKey: true, bubbles: true, cancelable: true,
  })))
  let input = await enter()
  await act(async () => input.setSelectionRange(0, 6))
  for (const letter of ['b', 'i', 'u']) await send(input, letter)
  await send(input, 'Enter')
  expect(editor!.authoredDocument.schemaVersion).toBe(27)
  expect(editor!.authoredDocument.nodes[text.id].textRuns).toEqual([{ start: 0, end: 6, weight: 700, italic: true, underline: true }])
  expect(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(editor!.authoredDocument))))).toEqual(editor!.authoredDocument)
  // Every formatting command records one step, separate from typed text.
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument.nodes[text.id].textRuns).toEqual([{ start: 0, end: 6, weight: 700, italic: true }])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument.nodes[text.id].textRuns).toEqual([{ start: 0, end: 6, weight: 700 }])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)

  input = await enter()
  await act(async () => input.setSelectionRange(3, 3))
  for (const letter of ['b', 'i', 'u']) await send(input, letter)
  expect(editor!.authoredDocument).toEqual(before)
  await act(async () => {
    input.dispatchEvent(new dom.window.InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'k' }))
    Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Ske' + 'k' + text.text.slice(3))
    input.setSelectionRange(4, 4)
    input.dispatchEvent(new dom.window.InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'k' }))
  })
  await send(input, 'Enter')
  expect(editor!.authoredDocument.nodes[text.id]).toMatchObject({
    text: 'Skektch ABC', textRuns: [{ start: 3, end: 4, weight: 700, italic: true, underline: true }],
  })
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch Command-T opens the contextual typeface picker and keeps the edit range on Escape', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const showPicker = vi.fn()
  Object.defineProperty(dom.window.HTMLSelectElement.prototype, 'showPicker', { value: showPicker, configurable: true })
  const doc = blank('Typeface QA'), text = node('text', 60, 80, 240, 60), shape = node('rectangle', 330, 80, 160, 60)
  text.text = 'Sketch typeface'
  text.textStyle = defaultTextStyle()
  doc.schemaVersion = 4
  doc.fonts = { latin: { family: 'Noto Latin Fixture', data: fontTestBytes('noto-latin').toString('base64'), index: 0 } }
  doc.nodes = { [text.id]: text, [shape.id]: shape }
  doc.pages[0].children = [text.id, shape.id]
  await act(async () => { editor!.load(doc); editor!.select([shape.id]); canvas().focus() })
  const before = editor!.authoredDocument
  const send = (target: HTMLElement, value: string, options: KeyboardEventInit = {}) =>
    act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options })))
  const open = (target: HTMLElement) => send(target, 't', { code: 'KeyT', metaKey: true })
  await open(canvas())
  expect(showPicker).not.toHaveBeenCalled()
  await act(async () => editor!.select([text.id]))
  await open(canvas())
  const layerFont = document.querySelector<HTMLButtonElement>('[data-layer-typeface][role="combobox"]')!
  expect(layerFont?.getAttribute('aria-expanded')).toBe('true')
  expect(showPicker).not.toHaveBeenCalled()
  await send(layerFont, 'Escape')
  expect(layerFont.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(canvas())
  expect(editor!.authoredDocument).toBe(before)
  await open(canvas())
  const latin = document.querySelector<HTMLElement>('[role="option"][data-value="latin"]')
  expect(latin).not.toBeNull()
  await act(async () => latin?.click())
  expect(editor!.authoredDocument.nodes[text.id].textStyle?.fontId).toBe('latin')
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)

  await send(canvas(), 'Enter')
  const input = document.querySelector<HTMLTextAreaElement>('.rich-text-editor textarea')!
  expect(document.activeElement).toBe(input)
  await act(async () => input.setSelectionRange(0, 6))
  await open(input)
  const fontPopoverSearch = document.querySelector<HTMLInputElement>('[data-testid="figma-font-popover"] .figma-font-search input')!
  expect(fontPopoverSearch).not.toBeNull()
  expect(document.activeElement).toBe(fontPopoverSearch)
  await send(fontPopoverSearch, 'Escape')
  expect(document.querySelector('[data-testid="figma-font-popover"]')).toBeNull()
  expect(document.activeElement).toBe(input)
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 6])
  expect(editor!.authoredDocument).toEqual(before)
  await open(input)
  const latinOption = [...document.querySelectorAll<HTMLElement>('[data-testid="figma-font-popover"] button, [data-testid="figma-font-popover"] [role="option"]')].find(el => el.textContent?.includes('Noto Latin Fixture'))!
  expect(latinOption).toBeDefined()
  await act(async () => latinOption.click())
  await send(input, 'Enter', { metaKey: true })
  expect(editor!.authoredDocument.nodes[text.id].textRuns).toEqual([{ start: 0, end: 6, fontId: 'latin', weight: 400, italic: false }])
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(editor!.canUndo).toBe(false)
})

test('Sketch combine shortcuts create the expected editable operands through the layout keyboard route', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank('Keyboard booleans'), a = node('rectangle', 40, 60, 90, 80), b = node('rectangle', 80, 60, 90, 80)
  const grp = node('group', 240, 60, 90, 80)
  for (const layer of [a, b, grp]) { doc.nodes[layer.id] = layer; doc.pages[0].children.push(layer.id) }
  await act(async () => { editor!.load(doc); canvas().focus() })
  const before = editor!.authoredDocument
  const chord = (value: string, letter: string) => key(value, { code: `Key${letter}`, altKey: true, metaKey: true })
  for (const [glyph, letter, operation] of [
    ['å', 'A', 'compoundEvenodd'], ['Dead', 'U', 'union'], ['ß', 'S', 'subtract'],
    ['ˆ', 'I', 'intersect'], ['≈', 'X', 'exclude'],
  ] as const) {
    await act(async () => editor!.select([a.id, b.id]))
    const revision = editor!.state.version
    await act(async () => { await chord(glyph, letter) })
    const current = editor!.authoredDocument, id = editor!.state.selection[0]
    const result = current.nodes[id]
    expect(result).toMatchObject({ booleanOperation: operation, children: [a.id, b.id], name: '形状结合' })
    expect(editor!.state.version).toBe(revision + 1)
    const row = document.querySelector<HTMLElement>(`[data-layer-id="${id}"]`)!
    expect(row.getAttribute('aria-label')).toBe('形状结合')
    expect(row.querySelector('[data-layer-icon-kind]')?.getAttribute('data-layer-icon-kind')).toBe('boolean')
    expect(document.querySelector<HTMLElement>('.inspector')?.getAttribute('data-node-name')).toBe('形状结合')
    expect(document.querySelector<HTMLElement>('[data-testid="boolean-inspector-section"]')?.getAttribute('data-boolean-operation')).toBe(operation)
    if (letter === 'A' || letter === 'U')
      expect(kernelFillWorld(result, { x: 110, y: 80 }, worldMatrix(current, id), 1)).toBe(letter === 'U')
    await act(async () => editor!.undo())
    expect(editor!.authoredDocument).toEqual(before)
    expect(editor!.canUndo).toBe(false)
  }
  await act(async () => editor!.select([a.id, grp.id]))
  await chord('ß', 'S')
  expect(editor!.authoredDocument).toEqual(before)
  // An explicitly renamed result keeps its user name when its operation is
  // changed in the inspector; only newly created wrappers take the default.
  await act(async () => editor!.select([a.id, b.id]))
  await chord('ß', 'S')
  const renamed = editor!.state.selection[0]
  await act(async () => editor!.update([renamed], node => { node.name = '自定义形状' }, '重命名'))
  await act(async () => editor!.update([renamed], node => { node.booleanOperation = 'intersect' }, '切换布尔运算'))
  expect(editor!.authoredDocument.nodes[renamed]).toMatchObject({ name: '自定义形状', booleanOperation: 'intersect' })
  await act(async () => editor!.undo())
  await act(async () => editor!.undo())
  await act(async () => editor!.undo())
  expect(editor!.authoredDocument).toEqual(before)
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  const other = structuredClone(doc), left = node('frame', 0, 0, 240, 180), right = node('frame', 260, 0, 240, 180)
  left.children = [a.id]; right.children = [b.id]
  other.nodes[left.id] = left; other.nodes[right.id] = right
  other.pages[0].children = [left.id, right.id, grp.id]
  await act(async () => { applyInterfaceLayout('figma'); editor!.load(other); editor!.select([a.id]) })
  const uncombined = editor!.authoredDocument
  await chord('å', 'A')
  expect(editor!.state.selection).toContain(b.id)
  expect(editor!.authoredDocument).toBe(uncombined)
})

test('Sketch Command-period, the canvas menu and the header toggle the same interface', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const minimized = () => document.querySelector('.editor-workspace')!.classList.contains('ui-minimized')
  const toggle = () => key('.', { code: 'Period', metaKey: true })
  const before = editor!.authoredDocument
  await act(async () => { editor!.select([]); canvas().focus() })
  expect(minimized()).toBe(false)
  await toggle()
  expect(minimized()).toBe(true)
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="展开界面"]')!.click())
  expect(minimized()).toBe(false)
  await act(async () => canvas().focus())
  await key('ContextMenu')
  expect([...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === '显示/隐藏界面')).toBeUndefined()
  await key('Escape')
  await key('\\', { code: 'Backslash', metaKey: true, shiftKey: true })
  // The Sketch profile uses Command-period. The Figma minimize chord
  // must stay inactive until we switch layouts.
  expect(minimized()).toBe(false)
  await act(async () => applyInterfaceLayout('figma'))
  await toggle()
  expect(minimized()).toBe(false)
  await key('\\', { code: 'Backslash', shiftKey: true })
  expect(minimized()).toBe(true)
  await act(async () => canvas().focus())
  await key('ContextMenu')
  const menuItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(item => item.textContent === '显示/隐藏界面')
  expect(menuItem).toBeDefined()
  await act(async () => menuItem!.click())
  expect(document.querySelector('.app-shell')!.classList.contains('chrome-hidden')).toBe(true)
  await act(async () => applyInterfaceLayout('sketch'))
  // Each workspace restores the state it had when leaving the layout.
  expect(minimized()).toBe(false)
  await toggle()
  expect(minimized()).toBe(true)
  await toggle()
  expect(minimized()).toBe(false)
  expect(editor!.authoredDocument).toBe(before)
})

test('mounted App capture preserves held-key one-undo and both toolbar/Inspector allow parent alignment', async () => {
  applyInterfaceLayout('figma')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await render(); expect(editor).toBeDefined()
  const doc = blank(), frame = node('frame', 0, 0, 300, 200), child = node('rectangle', 30, 40, 50, 60)
  frame.children = [child.id]; doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  await act(async () => { editor!.load(doc); editor!.select([child.id]); nudgePreference.set({ small: .5, big: 5 }); canvas().focus() })
  const before = editor!.state.doc
  for (const repeat of [false, true, true]) await key('ArrowRight', { repeat })
  expect(editor!.interactionActive).toBe(true); expect(editor!.state.doc.nodes[child.id].transform[4]).toBe(31.5)
  await key('ArrowRight', {}, 'keyup'); await act(async () => editor!.undo())
  expect(editor!.state.doc).toEqual(before); expect(editor!.canUndo).toBe(false)
  for (const repeat of [false, true]) await key('ArrowDown', { metaKey: true, repeat })
  await key('ArrowDown', {}, 'keyup'); expect(editor!.state.doc.nodes[child.id].height).toBe(61)
  await act(async () => editor!.undo()); expect(editor!.state.doc).toEqual(before); expect(editor!.canUndo).toBe(false)
  expect(document.querySelector<HTMLButtonElement>('.alignment-controls [aria-label="左对齐"]')!.disabled).toBe(false)
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="排列与编辑"]')!.click())
  const align = document.querySelector<HTMLButtonElement>('[role="menu"] [aria-label="左对齐"]')!
  expect(align.disabled).toBe(false); await act(async () => align.click())
  expect(editor!.state.doc.nodes[child.id].transform[4]).toBe(0)
  await act(async () => editor!.undo()); expect(editor!.state.doc).toEqual(before)
})

test.each([
  { desktop: false, layout: 'figma' }, { desktop: true, layout: 'figma' },
  { desktop: false, layout: 'sketch' }, { desktop: true, layout: 'sketch' },
] as const)('mounted $layout menu gates native Sketch with desktop=$desktop and uses Windows shortcuts', async ({ desktop, layout }) => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  applyInterfaceLayout(layout)
  const inspectSketch = vi.fn(async () => ({ status: 'cancelled' as const })), save = vi.fn(async () => ({ status: 'cancelled' as const }))
  const exportFd = vi.spyOn(persistence, 'exportDocument').mockImplementation(() => {})
  let nativeCommand: ((name: any) => void) | undefined
  if (desktop) Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true }, inspectSketch, saveDocument: save,
    onCommand: (callback: (name: any) => void) => { nativeCommand = callback; return () => {} }, onCloseRequested: () => () => {}, setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  await render()
  await act(async () => canvas().focus())
  await key('s', { code: 'KeyS', ctrlKey: true })
  if (desktop) {
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ saveAs: false }))
    expect(exportFd).not.toHaveBeenCalled()
    save.mockClear()
  } else {
    expect(exportFd).toHaveBeenCalledExactlyOnceWith(editor!.authoredDocument)
    expect(save).not.toHaveBeenCalled()
  }
  const menu = document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!
  const openFigmaFileSubmenu = async () => {
    if (layout !== 'figma') return
    const fileTrigger = document.querySelector<HTMLButtonElement>('[data-figma-submenu-trigger="file"]')!
    expect(fileTrigger).not.toBeNull()
    await act(async () => fileTrigger.click())
  }
  await act(async () => menu.click())
  await openFigmaFileSubmenu()
  const manualSave = button('保存设计文件')
  expect(manualSave).toBeDefined()
  expect(manualSave.textContent).toContain('Ctrl+S')
  exportFd.mockClear()
  await act(async () => manualSave.click())
  if (desktop) {
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ saveAs: false }))
    save.mockClear()
  } else {
    expect(exportFd).toHaveBeenCalledExactlyOnceWith(editor!.authoredDocument)
  }
  await act(async () => menu.click())
  if (layout === 'figma') {
    expect(document.querySelectorAll('.file-menu details.figma-menu-group')).toHaveLength(0)
    const triggers = [...document.querySelectorAll<HTMLButtonElement>('.file-menu [data-figma-submenu-trigger]')]
    expect(triggers.length).toBeGreaterThan(1)
    expect(triggers.every(trigger => trigger.getAttribute('aria-expanded') === 'false')).toBe(true)
    await openFigmaFileSubmenu()
    const filePanel = document.querySelector<HTMLElement>('[data-figma-submenu-panel="file"]')!
    expect(filePanel).not.toBeNull()
    const labels = [...filePanel.querySelectorAll('button')].map(item => item.textContent?.replace(/\s+/g, ' ').trim() ?? '')
    expect(labels.filter(label => label === '导出 SVG')).toEqual([])
    expect(labels.some(label => label.includes('显示版本历史'))).toBe(true)
    const saveVersion = labels.find(label => label.includes('保存到版本历史'))
    expect(saveVersion).toContain('Ctrl+Alt+S')
  }
  expect(button('导出设计副本 (.fd)…')).toBeDefined()
  expect(button('导出所选图层…')).toBeDefined()
  expect(button('导出 SVG（保留视觉效果')).toBeDefined()
  const inspect = button('预览原生 Sketch（只读）'), edit = button('编辑原生 Sketch（有限支持）')
  if (layout === 'figma') {
    expect(inspect).toBeUndefined(); expect(edit).toBeUndefined()
    return
  }
  expect(inspect.disabled).toBe(!desktop); expect(edit.disabled).toBe(true)
  if (!desktop) { expect(inspect.title).toContain('当前宿主未提供'); return }
  expect(button('打开本机设计文件').textContent).toContain('Ctrl+O')
  await act(async () => inspect.click()); expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  expect(inspectSketch).not.toHaveBeenCalled()
  await act(async () => nativeCommand?.('save')); expect(save).not.toHaveBeenCalled()
  await act(async () => { await vi.dynamicImportSettled() })
  await act(async () => button('选择 Sketch 文件…').click()); expect(inspectSketch).toHaveBeenCalledOnce()
  await act(async () => button('取消').click()); expect(document.querySelector('[role="dialog"]')).toBeNull(); expect(document.activeElement).toBe(menu)
})

test('native undo finalizes only the owned keyboard nudge, while modal text commands retain native input ownership', async () => {
  let command!: (name: any) => void
  const performTextCommand = vi.fn(async (_name: string) => ({ status: 'ok' as const })), save = vi.fn(async () => ({ status: 'cancelled' as const }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true }, performTextCommand, saveDocument: save,
    onCommand: (callback: (name: any) => void) => { command = callback; return () => {} }, onCloseRequested: () => () => {}, setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  await render()
  const doc = blank(), shape = node('rectangle', 20, 30, 100, 80); doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  await act(async () => { editor!.load(doc); editor!.select([shape.id]); canvas().focus() })
  const before = editor!.state.doc
  await key('ArrowRight'); expect(editor!.interactionActive).toBe(true)
  await act(async () => command('undo')); expect(editor!.state.doc).toEqual(before); expect(editor!.interactionActive).toBe(false)
  await act(async () => { editor!.begin('Unrelated pointer gesture'); editor!.preview({ [shape.id]: { width: 125 } }) })
  const pointerPreview = editor!.state.doc
  await act(async () => command('undo')); expect(editor!.state.doc).toBe(pointerPreview); expect(editor!.interactionActive).toBe(true)
  await act(async () => { editor!.cancel(); document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!.click() })
  await act(async () => command('settings'))
  expect(document.querySelector('.file-menu')).not.toBeNull()
  expect(document.querySelector('.settings-dialog')).toBeNull()
  await act(async () => button('设置').click())
  const input = document.querySelector<HTMLInputElement>('.nudge-settings input')!
  await act(async () => input.focus())
  for (const name of ['copy', 'cut', 'paste', 'delete', 'select-all', 'undo', 'redo']) await act(async () => command(name))
  expect(performTextCommand.mock.calls.map(args => args[0])).toEqual(['copy', 'cut', 'paste', 'delete', 'selectAll', 'undo', 'redo'])
  await act(async () => command('save')); expect(save).not.toHaveBeenCalled(); expect(editor!.state.doc).toEqual(before)
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!.focus())
  await act(async () => { command('delete'); command('copy') }); expect(editor!.state.doc).toEqual(before)
  expect(performTextCommand).toHaveBeenCalledTimes(7)
})

test('#5215 a page-row click during a live canvas transaction is not swallowed by App capture and switches pages', async () => {
  applyInterfaceLayout('sketch')
  await render()
  await act(async () => {
    editor!.addPage()
    const second = editor!.state.doc.pages.at(-1)!
    editor!.renamePage('Cover', second.id)
    editor!.switchPage(editor!.state.doc.pages[0].id)
    const shape = editor!.add('rectangle', { x: 10, y: 10, width: 80, height: 60 })
    editor!.begin('drag')
    editor!.preview({ [shape]: { width: 120 } })
  })
  expect(editor!.interactionActive).toBe(true)
  const target = editor!.state.doc.pages.at(-1)!.id
  const coverButton = document.querySelector<HTMLButtonElement>(`[data-layer-drop-page="${target}"] button.page`)!
  const pointerDown = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 })
  await act(async () => { coverButton.dispatchEvent(pointerDown) })
  expect(pointerDown.defaultPrevented).toBe(false)
  await act(async () => { coverButton.click() })
  expect(editor!.state.page).toBe(target)
  expect(editor!.interactionActive).toBe(false)
  expect(document.querySelector('[aria-current="page"]')?.textContent).toContain('Cover')
  expect(editor!.state.doc.pages[0].children).toHaveLength(1)
  expect(editor!.state.doc.pages.at(-1)!.children).toHaveLength(0)
})

test('mounted App workspace tabs preserve section on pending-input veto, busy state and active interaction', async () => {
  const { registerPendingEdit } = await import('./pending-edits')
  await render(); expect(editor).toBeDefined()
  const assets = () => document.querySelector<HTMLButtonElement>('.layer-tabs [id$="-assets-tab"]')!
  const layers = () => document.querySelector<HTMLButtonElement>('.layer-tabs [id$="-layers-tab"]')!
  let valid = false, dirty = true
  const commit = vi.fn(() => { if (valid) dirty = false; return valid })
  const unregister = registerPendingEdit(editor!, { dirty: () => dirty, commit })
  try {
    await act(async () => assets().click())
    expect(commit).toHaveBeenCalledOnce(); expect(layers().getAttribute('aria-pressed')).toBe('true')
    expect(dirty).toBe(true)
    await act(async () => editor!.set({ busy: true }))
    await act(async () => assets().click())
    expect(commit).toHaveBeenCalledOnce(); expect(layers().getAttribute('aria-pressed')).toBe('true')
    await act(async () => { editor!.set({ busy: false }); editor!.begin('Active pointer input') })
    await act(async () => assets().click())
    expect(commit).toHaveBeenCalledOnce(); expect(layers().getAttribute('aria-pressed')).toBe('true')
    await act(async () => editor!.cancel())
    valid = true
    await act(async () => assets().click())
    expect(commit).toHaveBeenCalledTimes(2); expect(assets().getAttribute('aria-pressed')).toBe('true')
    expect(dirty).toBe(false); expect(editor!.canUndo).toBe(false)
  } finally { unregister() }
})

test.each([false, true])('Shift+Mod+N never becomes new-document; Sketch page shortcut is desktop-only (%s)', async desktop => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  let nativeCommand: ((name: any) => void) | undefined
  if (desktop) Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true },
    onCommand: (callback: (name: any) => void) => { nativeCommand = callback; return () => {} },
    onCloseRequested: () => () => {}, setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  await render(); await act(async () => canvas().focus())
  const replace = vi.spyOn(DesktopSession.prototype, 'replace').mockResolvedValue(false)
  const open = vi.spyOn(DesktopSession.prototype, 'open').mockResolvedValue(false)
  const before = editor!.state.doc
  await act(async () => shortcutPreference.set('figma-like'))
  await key('N', { code: 'KeyN', metaKey: true, shiftKey: true })
  expect(editor!.state.doc).toBe(before)
  await key('N', { code: 'KeyN', metaKey: true, altKey: true })
  expect(editor!.state.doc).toBe(before)
  await key('O', { code: 'KeyO', metaKey: true, shiftKey: true })
  expect(open).not.toHaveBeenCalled(); expect(replace).not.toHaveBeenCalled()
  await act(async () => applyInterfaceLayout('sketch'))
  const pageEvent = new KeyboardEvent('keydown', { key: 'N', code: 'KeyN', metaKey: true, shiftKey: true, bubbles: true, cancelable: true })
  await act(async () => canvas().dispatchEvent(pageEvent))
  expect(pageEvent.defaultPrevented).toBe(desktop)
  expect(replace).not.toHaveBeenCalled()
  expect(editor!.state.doc.id).toBe(before.id)
  expect(editor!.state.doc.pages).toHaveLength(before.pages.length + (desktop ? 1 : 0))
  if (!desktop) { expect(editor!.state.doc).toBe(before); return }
  const added = editor!.state.doc
  await key('N', { code: 'KeyN', metaKey: true, shiftKey: true, repeat: true })
  expect(editor!.state.doc).toBe(added)
  await act(async () => editor!.undo()); expect(editor!.state.doc).toEqual(before)
  // The accelerator-free native menu enters the same guarded editor command.
  await act(async () => nativeCommand?.('new-page'))
  expect(editor!.state.doc.id).toBe(before.id); expect(editor!.state.doc.pages).toHaveLength(2)
  const input = document.createElement('input'); document.body.append(input); await act(async () => input.focus())
  const afterMenu = editor!.state.doc
  await act(async () => nativeCommand?.('new-page'))
  expect(editor!.state.doc).toBe(afterMenu)
  await act(async () => { input.remove(); canvas().focus() })
  await key('n', { code: 'KeyN', metaKey: true }); expect(replace).toHaveBeenCalledOnce()
})

test('a pending native FD opened at startup enters its editor directly', async () => {
  const incoming = blank('Queued native design')
  const shape = node('rectangle', 20, 30, 80, 50)
  incoming.nodes[shape.id] = shape
  incoming.pages[0].children = [shape.id]
  const acceptDocument = vi.fn(async () => ({ status: 'ok' as const }))
  const openPendingDocument = vi.fn()
    .mockResolvedValue({ status: 'cancelled' })
    .mockResolvedValueOnce({
      status: 'ok', handle: 'opaque:queued', displayName: 'queued.fd', documentJson: JSON.stringify(incoming),
    })
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true }, openPendingDocument, acceptDocument,
    onCommand: () => () => {}, onCloseRequested: () => () => {}, setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }), clearRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  await act(async () => { root.render(<App />); for (let i = 0; i < 30; i++) await Promise.resolve() })
  expect(acceptDocument).toHaveBeenCalledExactlyOnceWith({ handle: 'opaque:queued' })
  expect(editor!.authoredDocument.id).toBe(incoming.id)
  expect(document.querySelector('.local-home')).toBeNull()
  expect(canvas()).not.toBeNull()
})

test('source workset uses normal App panels and never enters FD recovery or browser autosave',async()=>{
 const sourceEditor=new Editor(blank('Loaded board')),layer=node('rectangle',0,0,80,80)
 sourceEditor.change('fixture',doc=>{doc.nodes[layer.id]=layer;doc.pages[0].children=[layer.id]})
 editor=sourceEditor
 const start=vi.spyOn(DesktopSession.prototype,'start'),save=vi.fn(async()=>{}),exportFile=vi.fn(async()=>{})
 Object.defineProperty(window,'coreDesktop',{configurable:true,value:{version:1,renderPolicy:{cpuOnly:true},
  onCommand:()=>()=>{},onCloseRequested:()=>()=>{},setDirty:async()=>({status:'ok'})}as unknown as DesktopBridge})
 const source:import('./LargeDocumentWorkspace').SourceWorkspace={prepareExport:open=>open(),editor:sourceEditor,ready:true,busy:false,locked:false,dirty:false,
  name:'Full source.sketch',notice:'Loaded board',error:'',canvas:{current:null},navigation:<nav>Source pages</nav>,showLayers:true,warnings:[],
  dismissWarnings(){},cancel(){},save,exportFile,leave:async()=>{},openFile:async()=>{}}
 await act(async()=>{root.render(<App sourceWorkspace={source}/>);for(let i=0;i<30;i++)await Promise.resolve()})
 expect(document.querySelector('.app-shell[data-source-document="true"]')).not.toBeNull()
 expect(document.querySelector('.editor-workspace .layers-panel')).not.toBeNull()
 expect(document.querySelector('.layers-panel .pages')).toBeNull()
 expect(document.querySelector('.layers-panel .pages-actions')).toBeNull()
 expect(canvas()).not.toBeNull();expect(document.querySelector('.source-workspace')).toBeNull()
 expect(document.querySelector<HTMLInputElement>('[aria-label="文档名称"]')!.value).toBe('Full source.sketch')
 await act(async()=>sourceEditor.updateProperties([layer.id],n=>{n.width=90}))
 await act(async()=>new Promise(resolve=>setTimeout(resolve,450)))
 expect(start).not.toHaveBeenCalled();expect(localStore.localOpen).not.toHaveBeenCalled()
 expect(localStore.SaveCoordinator.prototype.save).not.toHaveBeenCalled();expect(startupPreview.readStartupPreview).not.toHaveBeenCalled()
 expect(document.querySelector('.header-right .save-status')).not.toBeNull()
 const menu=document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!
 await act(async()=>menu.click())
 const fileSubmenuTrigger=document.querySelector<HTMLButtonElement>('[data-figma-submenu-trigger="file"]')
 if(fileSubmenuTrigger) await act(async()=>fileSubmenuTrigger.click())
 await act(async()=>button('保存修改').click());expect(save).toHaveBeenCalledOnce()
 await act(async()=>menu.click())
 const fileSubmenuTrigger2=document.querySelector<HTMLButtonElement>('[data-figma-submenu-trigger="file"]')
 if(fileSubmenuTrigger2) await act(async()=>fileSubmenuTrigger2.click())
 await act(async()=>button('导出完整文件…').click());expect(exportFile).toHaveBeenCalledOnce()
 expect(localStore.SaveCoordinator.prototype.save).not.toHaveBeenCalled()
})

test('source Sketch prototype tabs and controls stay in sync with the toolbar button', async () => {
 applyInterfaceLayout('sketch')
 const doc = blank('117 source'), image = { ...node('rectangle'), name: 'Image' }, target = node('frame'), other = node('frame')
 doc.schemaVersion = 41
 for (const layer of [image, target, other]) { doc.nodes[layer.id] = layer; doc.pages[0].children.push(layer.id) }
 doc.prototype = { interactions: { [image.id]: [{ trigger: 'click', actions: [
  { kind: 'navigate', target: target.id, transitionStyle: 'none' },
  { kind: 'set-visibility', target: target.id, value: 'show' },
 ] }] } }
 const sourceEditor = new Editor(doc)
 sourceEditor.select([image.id])
 editor = sourceEditor
 const source: import('./LargeDocumentWorkspace').SourceWorkspace = {
  prepareExport: open => open(), editor: sourceEditor, ready: true, busy: false, locked: false, dirty: false,
  name: '117.sketch', notice: '', error: '', canvas: { current: null }, navigation: <nav>Source pages</nav>, showLayers: true, warnings: [],
  dismissWarnings() {}, cancel() {}, save: async () => {}, exportFile: async () => {}, leave: async () => {}, openFile: async () => {},
 }
 await act(async () => { root.render(<App sourceWorkspace={source} />); for (let i = 0; i < 30; i++) await Promise.resolve() })
 const toggle = () => document.querySelector<HTMLButtonElement>('#sketch-show-prototype')!
 const designTab = () => document.querySelector<HTMLButtonElement>('#design-properties-tab')
 const prototypeTab = () => document.querySelector<HTMLButtonElement>('#prototype-properties-tab')
 const panel = () => document.querySelector('.sketch-prototype-inspector .sketch-interaction-panel')
 expect(toggle().getAttribute('aria-pressed')).toBe('false')
 await act(async () => toggle().click())
 expect({
  pressed: toggle().getAttribute('aria-pressed'),
  designVisible: !!document.querySelector('#design-properties .inspector'),
  tabsVisible: !!designTab() && !!prototypeTab(),
  prototypeVisible: !!panel(),
 }).toEqual({ pressed: 'true', designVisible: false, tabsVisible: false, prototypeVisible: true })
 expect(document.querySelector('#prototype-properties')?.contains(panel()!)).toBe(true)

 await pickOption(document.querySelector('.sketch-interaction-panel')!, other.id, '链接到', target.id)
 expect(sourceEditor.authoredDocument.prototype?.interactions[image.id][0].actions[0]).toMatchObject({ kind: 'navigate', target: other.id })
 const preserveScroll = () => document.querySelector<HTMLInputElement>('.sketch-interaction-panel input[aria-label="点击后保持滚动位置"]')!
 await act(async () => preserveScroll().click())
 expect(sourceEditor.authoredDocument.prototype?.interactions[image.id][0].actions[0]).toMatchObject({ transitionPreserveScroll: true })
 await pickOption(document.querySelector('.sketch-interaction-panel')!, 'hide', '显隐方式')
 expect(sourceEditor.authoredDocument.prototype?.interactions[image.id][0].actions[1]).toMatchObject({ kind: 'set-visibility', value: 'hide' })
 const fixed = () => document.querySelector<HTMLInputElement>('.sketch-interaction-panel input[aria-label="滚动时保持固定"]')!
 await act(async () => fixed().click())
 expect(sourceEditor.authoredDocument.nodes[image.id].fixedToViewport).toBe(true)

 await act(async () => toggle().click())
 expect(toggle().getAttribute('aria-pressed')).toBe('false')
 expect(document.querySelector('#design-properties .inspector')).not.toBeNull()
 expect(panel()).toBeNull()
 await act(async () => toggle().click())
 expect(toggle().getAttribute('aria-pressed')).toBe('true')
 expect(panel()).not.toBeNull()
 await act(async () => toggle().click())
 expect(toggle().getAttribute('aria-pressed')).toBe('false')
 expect(document.querySelector('#design-properties .inspector')).not.toBeNull()

 await act(async () => toggle().click())
 expect(toggle().getAttribute('aria-pressed')).toBe('true')
 await act(async () => { root.render(<App sourceWorkspace={{ ...source, showLayers: false }} />); for (let i = 0; i < 30; i++) await Promise.resolve() })
 expect(toggle().disabled).toBe(true)
 expect(toggle().getAttribute('aria-pressed')).toBe('false')
 expect(designTab()).toBeNull()
 expect(prototypeTab()).toBeNull()
 expect(panel()).toBeNull()
})

test('layout switch keeps style ownership while Sketch and Figma edit it through their own controls', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const doc = blank(), layer = node('rectangle'), text = node('text')
  layer.fills = [paint('#113355'), paint('#446688')]
  layer.strokes = [stroke()]
  layer.effects = [effect('shadow')]
  text.text = 'Alignment'
  for (const item of [layer, text]) { doc.nodes[item.id] = item; doc.pages[0].children.push(item.id) }
  const editorInstance = editor!
  await act(async () => { expect(editorInstance.load(doc)).toBe(true); editorInstance.select([layer.id]) })
  const before = editorInstance.authoredDocument
  const current = () => editorInstance.authoredDocument.nodes[layer.id]
  const undo = async () => {
    expect(editorInstance.canUndo).toBe(true)
    await act(async () => editorInstance.undo())
    expect(editorInstance.authoredDocument).toEqual(before)
    expect(editorInstance.canUndo).toBe(false)
    expect(editorInstance.state.selection).toEqual([layer.id])
  }
  const rows = () => [...document.querySelectorAll<HTMLElement>('.sketch-style-row')]
  expect(rows()).toHaveLength(4)
  // #8088 renders Sketch Fill/Border/Shadow rows inline as compact single-line rows.
  expect(rows()[0].classList.contains('sketch-style-row-compact')).toBe(true)
  expect(editorInstance.canUndo).toBe(false)

  for (const [index, field, label] of [[0, 'fills', '填充'], [2, 'strokes', '边框'], [3, 'effects', '阴影']] as const) {
    const checkbox = rows()[index].querySelector<HTMLInputElement>('.sketch-style-check')!
    expect(checkbox.checked).toBe(true)
    await act(async () => checkbox.click())
    expect(current()[field][0].visible).toBe(false)
    await undo()

    await key('Alt', { altKey: true })
    const remove = document.querySelector<HTMLButtonElement>(`button[aria-label="移除全部${label}"]`)!
    expect(remove.disabled).toBe(false)
    await act(async () => remove.click())
    await key('Alt', {}, 'keyup')
    expect(current()[field]).toHaveLength(0)
    await undo()
  }
  await act(async () => applyInterfaceLayout('figma'))
  expect(rows()).toHaveLength(0)
  expect(editorInstance.authoredDocument).toEqual(before)
  expect(editorInstance.state.selection).toEqual([layer.id])
  const cards = [...document.querySelectorAll('.property-card')]
  for (const [index, field] of [[0, 'fills'], [2, 'strokes'], [3, 'effects']] as const) {
    await act(async () => cards[index].querySelector<HTMLButtonElement>('button[title="切换可见性"]')!.click())
    expect(current()[field][0].visible).toBe(false)
    await undo()
  }
  await act(async () => { applyInterfaceLayout('sketch'); editorInstance.select([text.id]) })
  const align = document.querySelector<HTMLButtonElement>('.sketch-text-alignment button[aria-label="居中"]')!
  await act(async () => align.click())
  expect(editorInstance.authoredDocument.nodes[text.id].textStyle?.align).toBe('center')
  await act(async () => applyInterfaceLayout('figma'))
  expect(document.querySelector<HTMLButtonElement>('.figma-text-alignment button[aria-label="居中"]')?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => editorInstance.undo())
  expect(editorInstance.authoredDocument).toEqual(before)
  expect(editorInstance.state.selection).toEqual([text.id])
})


test('Sketch keeps a separate prototype inspector and restores Figma controls on return', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('figma')
  setPrototypeTab('design')
  await render()
  const doc = blank(), frame = node('frame'), next = node('frame')
  for (const layer of [frame, next]) { doc.nodes[layer.id] = layer; doc.pages[0].children.push(layer.id) }
  doc.schemaVersion = 4
  doc.prototype = { interactions: { [frame.id]: [{ trigger: 'click', actions: [{ kind: 'navigate', target: next.id }] }] } }
  const editorInstance = editor!, view = { x: 30, y: 40, zoom: 1.25 }
  await act(async () => { editorInstance.load(doc); editorInstance.select([frame.id]) })
  await act(async () => { editorInstance.set({ view }) })
  const before = editorInstance.authoredDocument
  const preview = () => document.querySelector('.prototype-preview-button')
  const prototype = () => document.querySelector<HTMLButtonElement>('#prototype-properties-tab')
  await act(async () => prototype()!.click())
  expect(document.querySelector('.embedded-design-tools')).not.toBeNull()
  expect(preview()).not.toBeNull()

  await act(async () => applyInterfaceLayout('sketch'))
  const sketchPrototype = () => document.querySelector<HTMLButtonElement>('#sketch-show-prototype')!
  expect(sketchPrototype().getAttribute('aria-pressed')).toBe('false')
  expect(document.querySelector('.embedded-design-tools')).toBeNull()
  // Selected Sketch links remain visible in Design, without edit hit targets.
  const wire = document.querySelector('[data-testid="prototype-link"]')
  expect(wire).not.toBeNull()
  expect(wire?.querySelector('[stroke="transparent"]')).toBeNull()
  expect(document.querySelector('.properties-content .inspector')).not.toBeNull()
  expect(preview()).toBeNull()
  await act(async () => sketchPrototype().click())
  expect(sketchPrototype().getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.sketch-prototype-inspector .sketch-interaction-panel')).not.toBeNull()
  expect(document.querySelector('.embedded-design-tools')).toBeNull()
  await act(async () => shortcutPreference.set('figma-like'))
  await key('End')
  await key('E', { code: 'KeyE', shiftKey: true })
  expect(document.querySelector('.embedded-design-tools')).toBeNull()
  expect(editorInstance.authoredDocument).toBe(before)
  expect(editorInstance.state.selection).toEqual([frame.id])
  expect(editorInstance.state.view).toEqual(view)
  expect(editorInstance.canUndo).toBe(false)

  await act(async () => applyInterfaceLayout('figma'))
  expect(prototype()?.getAttribute('aria-selected')).toBe('true')
  expect(document.querySelector('.embedded-design-tools')).not.toBeNull()
  expect(preview()).not.toBeNull()
  await act(async () => setPrototypeTab('design'))
})


test('Sketch releases Figma-only key events before dispatch, even with a shape selected', async () => {
  applyInterfaceLayout('sketch')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await render()
  const doc = blank(), shape = node('rectangle')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editorInstance = editor!
  await act(async () => { editorInstance.load(doc); editorInstance.select([shape.id]); canvas().focus() })
  const before = [editorInstance.authoredDocument, editorInstance.state.selection, editorInstance.state.view]
  const press = async (key: string, code: string, modifiers: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...modifiers })
    await act(async () => canvas().dispatchEvent(event))
    return event.defaultPrevented
  }
  const modifiers = { metaKey: true, shiftKey: true }
  // Outline view is shared. Check both transitions before probing the
  // Figma-only code tool and PNG copy shortcut.
  expect(await press('O', 'KeyO', { shiftKey: true })).toBe(true)
  expect(editorInstance.state.outlines).toBe(true)
  expect(await press('O', 'KeyO', { shiftKey: true })).toBe(true)
  expect(await press('b', 'KeyB')).toBe(false)
  expect(await press('C', 'KeyC', modifiers)).toBe(false)
  expect(editorInstance.state.tool).toBe('select')
  expect(editorInstance.state.outlines).toBeFalsy()
  expect([editorInstance.authoredDocument, editorInstance.state.selection, editorInstance.state.view]).toEqual(before)
  expect(editorInstance.canUndo).toBe(false)

  await act(async () => applyInterfaceLayout('figma'))
  expect(await press('O', 'KeyO', { shiftKey: true })).toBe(true)
  expect(editorInstance.state.outlines).toBe(true)
  replaceCodeToolFontCache({ id: 'code-tool-test', family: 'Menlo', data: 'QQ==' })
  expect(await press('b', 'KeyB')).toBe(true)
  expect(editorInstance.state.tool).toBe('code-block')
  expect(editorInstance.state.busy).toBe(false)
  expect(editorInstance.authoredDocument).toBe(before[0])
})


test('a mismatched saved shortcut profile cannot override the active layout keyboard and pointer rules', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('figma')
  await render()
  const doc = blank(), shape = node('rectangle')
  doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  const current = editor!
  await act(async () => { current.load(doc); current.select([shape.id]); canvas().focus() })
  const before = () => [current.authoredDocument, current.state.selection, current.state.view, current.state.showAuthoredLayout, current.state.showOverview]
  const press = async (key: string, code: string, modifiers: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...modifiers })
    await act(async () => canvas().dispatchEvent(event))
    return event.defaultPrevented
  }
  await act(async () => shortcutPreference.set('sketch-like'))
  const original = before()
  expect(await press('g','KeyG')).toBe(false)
  expect(await press('x','KeyX')).toBe(false)
  expect(await press('l','KeyL',{ ctrlKey: true })).toBe(false)
  expect(await press('m','KeyM',{ ctrlKey: true })).toBe(false)
  expect(canvas().style.cursor).not.toBe('crosshair')
  expect(current.state.tool).toBe('select')
  expect(before()).toEqual(original)
  expect(await press('s','KeyS')).toBe(true)
  expect(current.state.tool).toBe('sticky')
  expect(document.querySelector('.command-search-dialog')).toBeNull()

  await act(async () => { applyInterfaceLayout('sketch'); shortcutPreference.set('figma-like') })
  expect(await press('E','KeyE',{ shiftKey: true })).toBe(false)
  expect(await press('π','KeyP',{ altKey: true })).toBe(false)
  expect(document.querySelector('.embedded-design-tools')).toBeNull()
  expect(await press('s','KeyS')).toBe(true)
  expect(current.state.tool).toBe('section')
  expect(document.querySelector('.command-search-dialog')).toBeNull()
  expect(await press('k','KeyK',{ metaKey: true })).toBe(true)
  expect(document.querySelector('.command-search-dialog')).not.toBeNull()
  await act(async () => document.querySelector<HTMLButtonElement>('.command-search-dialog button[aria-label="关闭命令搜索"]')!.click())
  expect(await press('p','KeyP')).toBe(true)
  expect(current.state.tool).toBe('pencil')
  expect(before()).toEqual(original)
  expect(current.canUndo).toBe(false)
})


test('layout round trip retains the layers, inspector, canvas, page and history', async () => {
  applyInterfaceLayout('figma')
  setPrototypeTab('design')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await render()
  const doc = blank(), next = blank().pages[0], frame = node('frame'), shape = node('rectangle', 34, 36)
  frame.children = [shape.id]; next.children = [frame.id]
  doc.pages.push(next); doc.nodes = { [frame.id]: frame, [shape.id]: shape }
  const current = editor!
  await act(async () => { current.load(doc); current.switchPage(next.id); current.select([shape.id]) })
  await act(async () => {
    current.update([shape.id], { name: 'Changed before switching' }, 'Rename')
    current.update([shape.id], { opacity: .5 }, 'Opacity')
    current.undo()
    current.set({ view: { x: 34, y: 62, zoom: 1.2 } })
  })
  const initial = current.authoredDocument, session = current.sessionGeneration, version = current.state.version
  const view = { ...current.state.view }, originalCanvas = canvas()
  const hosts = () => [...document.querySelectorAll('[data-workspace-host], .figma-workspace-tools, .sketch-window-tools')]
  const file = () => document.querySelector<HTMLButtonElement>('button[aria-label="文件菜单"]')!
  await act(async () => file().click())
  expect(document.querySelector('.figma-file-menu')).not.toBeNull()
  const before = hosts()
  expect(before).toHaveLength(3)
  const layersHost = document.querySelector('[data-workspace-host="figma-layers"]')
  const inspectorHost = document.querySelector('[data-workspace-host="figma-inspector"]')
  const figmaTools = document.querySelector('.figma-workspace-tools')
  await act(async () => document.querySelector<HTMLButtonElement>('.menu-scrim')!.click())
  await key('¬', { code: 'KeyL', altKey: true, metaKey: true, shiftKey: true })
  expect(document.querySelector('.figma-file-menu')).toBeNull()
  expect(document.querySelector('.workspace-rail')).toBeNull()
  expect(document.querySelector('[data-workspace-host="sketch-layers"]')).toBe(layersHost)
  expect(document.querySelector('[data-workspace-host="sketch-inspector"]')).toBe(inspectorHost)
  expect(figmaTools?.isConnected).toBe(false)
  expect(canvas()).toBe(originalCanvas)

  await act(async () => file().click())
  expect(document.querySelector('.sketch-file-menu')).not.toBeNull()
  const sketch = hosts()
  const sketchTools = document.querySelector('.sketch-window-tools')
  await act(async () => document.querySelector<HTMLButtonElement>('.menu-scrim')!.click())
  await act(async () => document.querySelector<HTMLButtonElement>('.ui-mode-switch button:first-child')!.click())
  expect(sketch).toHaveLength(3)
  expect(sketchTools?.isConnected).toBe(false)
  expect(document.querySelector('.sketch-file-menu')).toBeNull()
  expect(document.querySelector('[data-workspace-host="figma-layers"]')).toBe(layersHost)
  expect(document.querySelector('[data-workspace-host="figma-inspector"]')).toBe(inspectorHost)
  expect(document.querySelector('.workspace-rail')).not.toBeNull()
  expect(canvas()).toBe(originalCanvas)
  expect(current.authoredDocument).toBe(initial)
  expect(current.state.version).toBe(version)
  expect(current.sessionGeneration).toBe(session)
  expect(current.state.page).toBe(next.id)
  expect(current.state.selection).toEqual([shape.id])
  expect(current.state.view).toEqual(view)
  expect(current.canUndo).toBe(true)
  expect(current.canRedo).toBe(true)
  await act(async () => current.redo())
  expect(current.authoredDocument.nodes[shape.id].opacity).toBe(.5)
  await act(async () => current.undo())
  expect(current.authoredDocument).toEqual(initial)
})


for (const layout of ['figma', 'sketch'] as const) test(`${layout} file menu owns keyboard without changing selection or history`, async () => {
  applyInterfaceLayout(layout)
  await render()
  const doc = blank(), frame = node('frame'), panel = node('rectangle', 16, 20), sibling = node('rectangle', 80, 20)
  panel.name = 'Panel'; frame.children = [panel.id, sibling.id]
  doc.nodes = { [frame.id]: frame, [panel.id]: panel, [sibling.id]: sibling }; doc.pages[0].children = [frame.id]
  const current = editor!
  await act(async () => current.load(doc))
  const opener = document.querySelector<HTMLButtonElement>('[aria-label="文件菜单"]')!
  const press = async (key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, code: key === 'r' ? 'KeyR' : key, bubbles: true, cancelable: true, ...options })
    await act(async () => (document.activeElement as HTMLElement).dispatchEvent(event))
    return event.defaultPrevented
  }
  for (const selection of [[], [frame.id], [panel.id], [panel.id, sibling.id]]) {
    await act(async () => { current.select(selection); canvas().focus() })
    const before = current.authoredDocument, version = current.state.version, tool = current.state.tool, view = current.state.view
    if (selection.length === 0 || selection.length > 1) await act(async () => opener.click())
    else {
      await act(async () => opener.focus())
      await press(selection[0] === frame.id ? 'Enter' : ' ')
    }
    const menu = document.querySelector<HTMLElement>('.file-menu')!
    expect(menu.getAttribute('role')).toBe('menu')
    const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    expect(document.activeElement).toBe(items[0])
    await press('ArrowDown'); expect(document.activeElement).toBe(items[1])
    await press('ArrowUp'); expect(document.activeElement).toBe(items[0])
    const focusable = [...menu.querySelectorAll<HTMLElement>('button:not(:disabled), summary')].filter(item =>
      item.tagName === 'SUMMARY' || !item.closest('details:not([open])'))
    await press('Tab', { shiftKey: true }); expect(document.activeElement).toBe(focusable.at(-1))
    await press('Tab'); expect(document.activeElement).toBe(items[0])
    for (const [key, options] of [['Backspace'], ['ArrowRight'], ['r'], ['c', { metaKey: true }], ['v', { metaKey: true }], ['z', { metaKey: true }], [',', { metaKey: true }]] as const) {
      expect(await press(key, options)).toBe(true)
      expect(menu.isConnected).toBe(true)
      expect(menu.contains(document.activeElement)).toBe(true)
      expect(current.authoredDocument).toBe(before)
      expect(current.state.version).toBe(version)
      expect(current.state.selection).toEqual(selection)
      expect(current.state.tool).toBe(tool)
      expect(current.state.view).toEqual(view)
    }
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    await act(async () => (document.activeElement as HTMLElement).dispatchEvent(paste))
    expect(paste.defaultPrevented).toBe(true)
    expect(current.authoredDocument).toBe(before)
    expect(current.canUndo).toBe(false)
    expect(await press('Escape')).toBe(true)
    expect(document.querySelector('.file-menu')).toBeNull()
    expect(document.activeElement).toBe(opener)
    expect(current.authoredDocument).toBe(before)
    expect(current.state.selection).toEqual(selection)
    expect(current.canUndo).toBe(false)
  }
  await act(async () => opener.click())
  if (layout === 'figma') {
    const prefsTrigger = document.querySelector<HTMLButtonElement>('[data-figma-submenu-trigger="preferences"]')!
    await act(async () => prefsTrigger.focus())
    expect(await press('ArrowRight')).toBe(true)
    const openSettingsItem = document.querySelector<HTMLButtonElement>('[data-menu-command="open-settings"]')!
    expect(openSettingsItem).not.toBeNull()
    await act(async () => openSettingsItem.focus())
    expect(await press('Enter')).toBe(true)
  } else {
    const settings = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')].find(item => item.textContent?.includes('设置'))!
    await act(async () => settings.focus())
    expect(await press('Enter')).toBe(true)
  }
  expect(document.querySelector('.file-menu')).toBeNull()
  expect(document.querySelector('.settings-dialog')).not.toBeNull()
  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!.click())
  await act(async () => { current.select([panel.id]); canvas().focus() })
  await key('Backspace')
  expect(current.authoredDocument.nodes[panel.id]).toBeUndefined()
  await act(async () => current.undo())
  expect(current.authoredDocument).toEqual(doc)
  expect(current.canUndo).toBe(false)
})


test('Figma Backslash selects the same parent as Shift+Enter without authoring', async () => {
  applyInterfaceLayout('figma')
  await render()
  const doc = blank(), frame = node('frame'), group = node('group'), shape = node('rectangle')
  frame.children = [group.id]; group.children = [shape.id]
  doc.nodes = { [frame.id]: frame, [group.id]: group, [shape.id]: shape }; doc.pages[0].children = [frame.id]
  const current = editor!
  await act(async () => { current.load(doc); current.select([shape.id]); canvas().focus() })
  const before = current.authoredDocument, view = { ...current.state.view }
  await key('Enter', { shiftKey: true })
  expect(current.state.selection).toEqual([group.id])
  await act(async () => current.select([shape.id]))
  const original = '\\'
  const send = async (target: HTMLElement) => {
    const event = new KeyboardEvent('keydown', { key: original, code: 'Backslash', bubbles: true, cancelable: true })
    await act(async () => target.dispatchEvent(event))
    return event.defaultPrevented
  }
  const name = document.querySelector<HTMLInputElement>('input[aria-label="文档名称"]')!
  await act(async () => name.focus())
  expect(await send(name)).toBe(false)
  expect(current.state.selection).toEqual([shape.id])
  await act(async () => canvas().focus())
  expect(await send(canvas())).toBe(true)
  expect(current.state.selection).toEqual([group.id])
  expect(await send(canvas())).toBe(true)
  expect(current.state.selection).toEqual([frame.id])
  await send(canvas())
  expect(current.state.selection).toEqual([frame.id])
  expect(current.authoredDocument).toBe(before)
  expect(current.state.view).toEqual(view)
  expect(current.canUndo).toBe(false)
  await act(async () => { applyInterfaceLayout('sketch'); current.select([shape.id]); canvas().focus() })
  expect(await send(canvas())).toBe(false)
  expect(current.state.selection).toEqual([shape.id])
})


test('Figma Shift+Quote toggles the pixel grid and Sketch uses Control+X instead of Command+Quote', async () => {
  applyInterfaceLayout('figma')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await render()
  const current = editor!, press = async (key: string, modifiers: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, code: 'Quote', bubbles: true, cancelable: true, ...modifiers })
    await act(async () => canvas().dispatchEvent(event))
    return event.defaultPrevented
  }
  await act(async () => { current.set({ pixelGrid: false, snapPixels: false }); canvas().focus() })
  const before = current.authoredDocument, view = { ...current.state.view }
  expect(await press("'", { metaKey: true })).toBe(false)
  expect(current.state.pixelGrid).toBe(false)
  expect(await press('"', { shiftKey: true })).toBe(true)
  expect(current.state.pixelGrid).toBe(true)
  expect(current.state.snapPixels).toBe(false)
  expect(await press('"', { shiftKey: true, metaKey: true })).toBe(true)
  expect(current.state.pixelGrid).toBe(true)
  expect(current.state.snapPixels).toBe(true)
  await act(async () => applyInterfaceLayout('sketch'))
  expect(await press('"', { shiftKey: true })).toBe(false)
  expect(await press("'", { metaKey: true })).toBe(false)
  expect(await press('"', { metaKey: true, shiftKey: true })).toBe(false)
  expect(current.state.pixelGrid).toBe(true)
  expect(current.state.snapPixels).toBe(true)
  const name = document.querySelector<HTMLInputElement>('input[aria-label="文档名称"]')!
  const title = name.value
  await act(async () => name.focus())
  const typed = new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', ctrlKey: true, bubbles: true, cancelable: true })
  await act(async () => name.dispatchEvent(typed))
  expect(typed.defaultPrevented).toBe(false)
  expect(name.value).toBe(title)
  expect(current.state.pixelGrid).toBe(true)
  await act(async () => canvas().focus())
  const grid = async () => {
    const event = new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', ctrlKey: true, bubbles: true, cancelable: true })
    await act(async () => canvas().dispatchEvent(event))
    return event.defaultPrevented
  }
  // The compact Sketch zoom menu portals into document.body when opened (#8098).
  const zoomMenu = document.querySelector<HTMLDetailsElement>('.view-menu')!
  await act(async () => { zoomMenu.open = true; zoomMenu.dispatchEvent(new Event('toggle')) })
  expect(document.querySelector('[data-testid="sketch-zoom-canvas"]')).toBeTruthy()
  await act(async () => { zoomMenu.open = false; zoomMenu.dispatchEvent(new Event('toggle')) })
  await act(async () => canvas().focus())
  expect(await grid()).toBe(true)
  expect(current.state.pixelGrid).toBe(false)
  expect(current.state.snapPixels).toBe(true)
  expect(await grid()).toBe(true)
  expect(current.state.pixelGrid).toBe(true)
  const cut = new KeyboardEvent('keydown', { key: 'x', code: 'KeyX', metaKey: true, bubbles: true, cancelable: true })
  await act(async () => canvas().dispatchEvent(cut))
  expect(current.state.pixelGrid).toBe(true)
  expect(current.authoredDocument).toBe(before)
  expect(current.state.view).toEqual(view)
  expect(current.canUndo).toBe(false)
})


test('Figma shortcut reference stays interactive, reflects used keys and remaps a selected keyboard layout', async () => {
  applyInterfaceLayout('figma')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await render()
  const current = editor!, doc = blank(), frame = node('frame'), child = node('rectangle')
  frame.children = [child.id]; doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  await act(async () => { current.load(doc); current.select([child.id]); canvas().focus() })
  const before = current.authoredDocument
  const dock = () => document.querySelector<HTMLElement>('.shortcut-reference')
  const tab = (title: string) => [...dock()!.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(tab => tab.textContent === title)!
  await key('?', { code: 'Slash', ctrlKey: true, shiftKey: true })
  expect(dock()).not.toBeNull()
  expect(dock()!.getAttribute('aria-modal')).toBeNull()
  // The reference autofocuses its search. Switch to Tools tab in the 14-tab Figma Design drawer (#8154).
  expect(document.activeElement).toBe(dock()!.querySelector('.shortcut-reference-search'))
  await act(async () => tab('工具').click())
  const arrow = () => dock()!.querySelector('[data-shortcut-command="set-tool-arrow"] kbd')
  expect(arrow()?.getAttribute('data-used')).toBe('false')
  await act(async () => canvas().focus())
  await key('L', { code: 'KeyL', shiftKey: true })
  expect(current.state.tool).toBe('arrow')
  expect(arrow()?.getAttribute('data-used')).toBe('true')

  await act(async () => tab('布局').click())
  expect(dock()!.querySelector('.shortcut-reference-content select')).toBeNull()
  const layoutTrigger = dock()!.querySelector<HTMLButtonElement>('.shortcut-reference-content button[role="combobox"]')!
  expect(layoutTrigger).not.toBeNull()
  expect(layoutTrigger.querySelector('.app-select-label')!.textContent).toBe('US QWERTY / Generic')
  await act(async () => layoutTrigger.click())
  const layoutMenu = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="键盘布局"]')!
  expect(layoutMenu).not.toBeNull()
  const options = [...layoutMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options).toHaveLength(15)
  expect(options.filter(option => !option.disabled).map(option => option.dataset.value))
    .toEqual(['zh-pinyin', 'da-danish', 'fi-finnish', 'fr-azerty', 'de-qwertz', 'it-italian', 'ja-kana', 'ko-korean', 'nb-norwegian', 'pt-portuguese', 'es-spanish', 'es-latam', 'sv-swedish', 'uk-qwerty', 'us-qwerty'])
  expect(options.find(option => option.dataset.value === 'fr-azerty')?.textContent).toBe('French AZERTY')
  expect(options.find(option => option.dataset.value === 'fr-azerty')?.disabled).toBe(false)
  expect(dock()!.querySelector('.shortcut-reference-layout-note')?.textContent).toContain('所有 15 种 Figma 文档布局均已映射')
  await act(async () => options.find(option => option.dataset.value === 'fr-azerty')!.click())
  expect(interfacePreference.getSnapshot().figmaKeyboardLayout).toBe('fr-azerty')
  await act(async () => layoutTrigger.click())
  const reopened = document.body.querySelector<HTMLElement>('[role="listbox"][aria-label="键盘布局"]')!
  await act(async () => reopened.querySelector<HTMLButtonElement>('[role="option"][data-value="de-qwertz"]')!.click())
  expect(interfacePreference.getSnapshot().figmaKeyboardLayout).toBe('de-qwertz')
  expect(document.body.querySelector('[role="listbox"][aria-label="键盘布局"]')).toBeNull()
  await act(async () => tab('选择').click())
  const parent = () => dock()!.querySelector('[data-shortcut-command="select-parent"] kbd')
  expect(parent()?.textContent).toBe('#')
  await act(async () => canvas().focus())
  await key('#', { code: 'Backslash' })
  expect(current.state.selection).toEqual([frame.id])
  expect(parent()?.getAttribute('data-used')).toBe('true')
  await key('Escape')
  expect(dock()).toBeNull()
  expect(document.activeElement).toBe(canvas())
  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)
  await act(async () => applyInterfaceLayout('sketch'))
  await key('?', { code: 'Slash', ctrlKey: true, shiftKey: true })
  expect(dock()?.querySelector('[data-shortcut-command="set-tool-pen"] kbd')?.textContent).toBe('V')
  await key('Escape')
  expect(dock()).toBeNull()
})

test('Sketch layout opens the shortcut reference from the canvas and keeps one layout-adapted vector bar', async () => {
  applyInterfaceLayout('sketch')
  await render()
  const current = editor!, doc = blank(), frame = node('frame'), child = node('rectangle')
  frame.children = [child.id]; doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  const footer = [...document.querySelectorAll('footer')].find(entry => entry.textContent?.includes('空格拖动画布'))!
  expect(footer).toBeTruthy()
  expect(footer.textContent).toContain('空格拖动画布 · Esc 选择 · V 钢笔')
  expect(document.body.textContent).not.toContain('空格拖动画布 · H 平移 · V 选择')
  // Sketch layout does not leak a floating ? button on the canvas (#8154); shortcut reference opens via ⌃⇧?.
  expect(document.querySelector('[data-testid="sketch-help-trigger"]')).toBeNull()
  const dock = () => document.querySelector<HTMLElement>('.shortcut-reference')
  expect(dock()).toBeNull()
  await key('?', { code: 'Slash', ctrlKey: true, shiftKey: true })
  expect(dock()).not.toBeNull()
  expect(dock()!.querySelector('[data-shortcut-command="set-tool-pen"] kbd')?.textContent).toBe('V')
  await key('Escape')
  expect(dock()).toBeNull()
  await act(async () => { current.load(doc); current.select([child.id]); current.set({ tool: 'vector' }) })
  const bars = () => [...document.querySelectorAll('[data-testid="vector-edit-toolbar"]')]
  expect(bars()).toHaveLength(1)
  expect(bars()[0].getAttribute('data-ui-mode')).toBe('sketch')
  expect(bars()[0].textContent).toContain('编辑锚点')
  expect(bars()[0].textContent).not.toContain('弯折')
  await act(async () => applyInterfaceLayout('figma'))
  await act(async () => { current.set({ tool: 'vector' }) })
  expect(bars()).toHaveLength(1)
  expect(bars()[0].getAttribute('data-ui-mode')).toBe('figma')
  expect(bars()[0].textContent).toContain('弯折')
  await act(async () => { current.set({ tool: 'bend' }) })
  await act(async () => applyInterfaceLayout('sketch'))
  expect(current.state.tool).toBe('vector')
  expect(bars()).toHaveLength(1)
  expect(bars()[0].getAttribute('data-ui-mode')).toBe('sketch')
})

test('Figma property labels synchronize inspector captions, navigation text, and native View commands', async () => {
  applyInterfaceLayout('figma')
  const setFigmaPropertyLabels = vi.fn().mockResolvedValue({ status: 'ok' })
  let nativeCommand: ((name: any) => void) | undefined
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true },
    onCommand: (callback: (name: any) => void) => { nativeCommand = callback; return () => {} },
    onCloseRequested: () => () => {}, setDirty: async () => ({}),
    readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
    setFigmaPropertyLabels,
  } as unknown as DesktopBridge })
  await render()
  const current = editor!, doc = blank(), frame = node('frame'), child = node('rectangle')
  frame.children = [child.id]; doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  await act(async () => { current.load(doc); current.select([child.id]) })
  const before = current.authoredDocument, view = { ...current.state.view }
  const icon = (label: string) => document.querySelector<HTMLButtonElement>(`.inspector button[aria-label="${label}"]`)!
  const caption = (label: string) => icon(label).querySelector('.property-control-caption')?.textContent
  const readout = () => document.querySelector<HTMLElement>('[data-testid="zoom-readout"]')!
  const toggle = () => [...document.querySelectorAll('label')].find(label => label.textContent?.trim() === '属性标签')?.querySelector<HTMLInputElement>('input')
  const navigation = () => [...document.querySelectorAll<HTMLButtonElement>('.workspace-rail > button:not(.rail-slot-hidden)')]
  const navigationCaptions = () => document.querySelectorAll('.workspace-rail > button > span')
  const navigationCount = navigation().length
  const names = navigation().map(button => button.getAttribute('aria-label'))
  const titles = navigation().map(button => button.title)
  const selected = navigation().map(button => button.getAttribute('aria-pressed'))
  expect(navigationCount).toBeGreaterThan(0)
  expect(navigationCaptions()).toHaveLength(0)
  expect(setFigmaPropertyLabels).toHaveBeenLastCalledWith(false)
  expect(caption('左对齐')).toBeUndefined()

  await act(async () => readout().click())
  await act(async () => toggle()!.click())
  expect(toggle()?.checked).toBe(true)
  expect(navigation()).toHaveLength(navigationCount)
  expect(navigationCaptions()).toHaveLength(navigationCount)
  expect(setFigmaPropertyLabels).toHaveBeenLastCalledWith(true)
  expect(caption('左对齐')).toBe('左对齐')
  expect(caption('水平翻转')).toBe('水平翻转')
  expect(caption('顺时针旋转 90°')).toBe('顺时针旋转 90°')
  expect(document.querySelectorAll('.geometry-position .property-control-caption')).toHaveLength(0)
  expect(JSON.parse(localStorage.getItem('forma.interface-preferences.v1')!).figmaPropertyLabels).toBe(true)

  await act(async () => applyInterfaceLayout('sketch'))
  expect(toggle()).toBeUndefined()
  expect(document.querySelector('.property-control-caption')).toBeNull()
  expect(document.querySelector('.workspace-rail')).toBeNull()
  await act(async () => applyInterfaceLayout('figma'))
  expect(caption('左对齐')).toBe('左对齐')
  expect(navigationCaptions()).toHaveLength(navigationCount)

  await act(async () => nativeCommand!('toggle-property-labels'))
  expect(interfacePreference.getSnapshot().figmaPropertyLabels).toBe(false)
  expect(navigationCaptions()).toHaveLength(0)
  expect(caption('左对齐')).toBeUndefined()
  expect(setFigmaPropertyLabels).toHaveBeenLastCalledWith(false)
  await act(async () => nativeCommand!('toggle-property-labels'))
  expect(navigationCaptions()).toHaveLength(navigationCount)
  expect(caption('左对齐')).toBe('左对齐')

  await act(async () => readout().click())
  expect(toggle()?.checked).toBe(true)
  await act(async () => toggle()!.click())
  expect(toggle()?.checked).toBe(false)
  expect(navigationCaptions()).toHaveLength(0)
  expect(caption('左对齐')).toBeUndefined()
  expect(setFigmaPropertyLabels).toHaveBeenLastCalledWith(false)
  expect(navigation().map(button => button.getAttribute('aria-label'))).toEqual(names)
  expect(navigation().map(button => button.title)).toEqual(titles)
  expect(navigation().map(button => button.getAttribute('aria-pressed'))).toEqual(selected)
  expect(current.authoredDocument).toBe(before)
  expect(current.state.view).toEqual(view)
  expect(current.state.selection).toEqual([child.id])
  expect(current.canUndo).toBe(false)
})


test('Figma Command+K opens Quick Actions without taking keys from Find, text or menus', async () => {
  applyInterfaceLayout('figma')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await render()
  const current = editor!, doc = blank(), layer = node('frame')
  doc.nodes[layer.id] = layer; doc.pages[0].children = [layer.id]
  await act(async () => { current.load(doc); current.select([layer.id]); canvas().focus() })
  const before = current.authoredDocument, view = { ...current.state.view }
  const dock = () => document.querySelector('.command-search-dialog')
  const shortcut = (target: HTMLElement) => act(async () => target.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true,
  })))
  await shortcut(canvas())
  expect(dock()?.querySelector('header')).toBeNull()
  expect(dock()?.getAttribute('aria-label')).toBe('快速操作')
  const search = dock()!.querySelector('input')!
  // Quick Actions now virtualizes the list. Search for the command to mount
  // its actual result before checking that it can be reached.
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(search, '转换为分区')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(dock()?.querySelector('[data-command="convert-section"]')).not.toBeNull()
  expect(dock()?.querySelector('[data-command="set-tool-graphic"]')).toBeNull()
  expect(document.activeElement).toBe(search)
  await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(dock()).toBeNull()
  expect(document.activeElement).toBe(canvas())

  const name = document.querySelector<HTMLInputElement>('input[aria-label="文档名称"]')!
  await act(async () => name.focus())
  await shortcut(name)
  expect(dock()).toBeNull()
  await act(async () => canvas().focus())
  await key('ContextMenu')
  const menu = document.querySelector<HTMLElement>('.canvas-context-menu')!
  await shortcut(menu)
  expect(dock()).toBeNull()
  await act(async () => menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  await act(async () => canvas().focus())
  await key('s', { code: 'KeyS' })
  expect(current.state.tool).toBe('sticky')
  expect(current.authoredDocument).toBe(before)
  expect(current.state.view).toEqual(view)
  expect(current.canUndo).toBe(false)
})


test('Figma A and F arm the frame tool and display both keys without intercepting text', async () => {
  applyInterfaceLayout('figma')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  await render()
  const current = editor!, doc = blank(), shape = node('rectangle')
  doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  await act(async () => { current.load(doc); canvas().focus() })
  const before = current.authoredDocument
  await key('a', { code: 'KeyA' })
  expect(current.state.tool).toBe('frame')
  const frame = document.querySelector('.figma-workspace-tools button[aria-label="画板"][aria-pressed="true"]')!
  expect(frame.getAttribute('data-tooltip')).toContain('F / A')
  await key('Escape')
  await key('f', { code: 'KeyF' })
  expect(current.state.tool).toBe('frame')
  await key('Escape')
  const name = document.querySelector<HTMLInputElement>('input[aria-label="文档名称"]')!
  await act(async () => name.focus())
  const textKey = new KeyboardEvent('keydown',{ key: 'a', code: 'KeyA', bubbles: true, cancelable: true })
  await act(async () => name.dispatchEvent(textKey))
  expect(textKey.defaultPrevented).toBe(false)
  expect(current.state.tool).toBe('select')
  await act(async () => canvas().focus())
  await key('a', { code: 'KeyA', metaKey: true })
  expect(current.state.selection).toEqual([shape.id])
  expect(current.state.tool).toBe('select')
  await act(async () => applyInterfaceLayout('sketch'))
  await key('a', { code: 'KeyA' })
  expect(current.state.tool).toBe('frame')
  expect(current.authoredDocument).toBe(before)
  expect(current.canUndo).toBe(false)
})

test('lazy animation panel measures bottom chrome after mount and keeps keyframe controls reachable', async () => {
  applyInterfaceLayout('figma')
  await import('./AnimationPanel')
  let panelHeight = 285
  const resizeCallbacks: ResizeObserverCallback[] = []
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const panel = this.classList.contains('animation-panel')
    return { left: 0, top: 0, right: 1000, bottom: panel ? panelHeight : 800, width: 1000, height: panel ? panelHeight : 800, x: 0, y: 0, toJSON() {} }
  })
  vi.stubGlobal('MutationObserver', dom.window.MutationObserver)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resizeCallbacks.push(callback) }
    observe() {} disconnect() {} unobserve() {}
  })
  await render()
  const current = editor!, doc = blank('Animation footer'), shape = node('rectangle')
  doc.nodes[shape.id] = shape; doc.pages[0].children = [shape.id]
  await act(async () => { current.load(doc); current.select([shape.id]) })
  const bottomChrome = () => document.querySelector<HTMLElement>('.app-shell')!.style.getPropertyValue('--editor-bottom-chrome')
  const animationToggle = () => [...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(button => button.textContent?.trim() === '动画')!
  await act(async () => {
    animationToggle().click()
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  expect(animationToggle().getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.animation-panel')).not.toBeNull()
  expect(bottomChrome()).toBe(`${panelHeight}px`)

  await act(async () => button('从选区创建动画').click())
  const time = document.querySelector<HTMLInputElement>('input[aria-label="关键帧时间"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(time, '500')
    time.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => button('记录选区当前状态').click())
  const footer = document.querySelector<HTMLElement>('.editor-shell > footer')!
  expect(footer.hidden).toBe(false)
  expect(footer.textContent).toContain('记录动画关键帧')
  expect(900 - (78 + panelHeight)).toBeLessThan(900 - panelHeight)
  for (const name of ['控制点 X1', '控制点 Y1']) {
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!
    await act(async () => { input.focus() })
    expect(document.activeElement).toBe(input)
  }

  await act(async () => button('收起动画').click())
  expect(bottomChrome()).toBe('')
  await act(async () => {
    animationToggle().click()
    for (let i = 0; i < 100 && !document.querySelector('.animation-panel'); i++) await new Promise(resolve => setTimeout(resolve, 0))
  })
  expect(bottomChrome()).toBe(`${panelHeight}px`)
  panelHeight = 240
  await act(async () => { resizeCallbacks.at(-1)!.call({} as ResizeObserver, [], {} as ResizeObserver) })
  expect(bottomChrome()).toBe(`${panelHeight}px`)
  await act(async () => current.undo())
  expect(bottomChrome()).toBe(`${panelHeight}px`)
})

test('native Sketch Prototype commands edit through history and open the document preview', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  let command!: (name: any) => void
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true }, onCommand: (callback: (name: any) => void) => { command = callback; return () => {} },
    onCloseRequested: () => () => {}, setDirty: async () => ({}), readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  await render()
  const current = editor!, doc = blank('Native prototype')
  const frame = node('frame', 0, 0, 320, 640), button = node('rectangle', 20, 30, 80, 40)
  doc.nodes[frame.id] = frame; doc.nodes[button.id] = button; doc.pages[0].children = [frame.id, button.id]
  await act(async () => { current.load(doc); current.select([frame.id]) })
  await act(async () => command('set-prototype-start'))
  expect(current.state.doc.prototype?.startNode).toBe(frame.id)
  await act(async () => { current.select([button.id]); command('convert-to-hotspot') })
  expect(current.state.doc.nodes[button.id].fills).toEqual([])
  expect(current.state.doc.prototype?.interactions[button.id]).toBeDefined()
  await act(async () => command('remove-prototype-links'))
  expect(current.state.doc.prototype?.interactions[button.id]).toBeUndefined()
  await act(async () => { current.undo(); current.undo(); current.undo() })
  expect(current.state.doc.nodes[button.id].fills.length).toBeGreaterThan(0)
  expect(current.state.doc.prototype?.startNode).toBeUndefined()
  await act(async () => { current.select([frame.id]); command('set-prototype-start') })
  // The player loads on first use; draining the queued work mounts it.
  act(() => command('preview-prototype'))
  for (let frame = 0; frame < 100 && !document.querySelector('.prototype-player'); frame++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }
  expect(document.querySelector('.prototype-player')).not.toBeNull()
  await act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('.prototype-player button')].find(item => item.textContent?.includes('关闭预览'))!.click()
  })
})

test('the displayed canvas receives pointer and keyboard input while the adopted file is being persisted', async () => {
  let finishWrite!: () => void
  const writeRecovery = vi.fn(() => new Promise(resolve => { finishWrite = () => resolve({status:'ok'}) }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true },
    openPendingDocument: async () => ({ status: 'cancelled' }),
    onCommand: () => () => {}, onCloseRequested: () => () => {}, setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }), clearRecovery: async () => ({ status: 'ok' }),
    writeRecovery,
  } as unknown as DesktopBridge })
  const started = vi.spyOn(DesktopSession.prototype, 'start')
  await render()
  const session = started.mock.instances[0]
  if (!(session instanceof DesktopSession)) throw Error('Expected the mounted desktop session')
  const target = blank('Immediate edit'), layer = node('rectangle')
  target.nodes[layer.id] = layer; target.pages[0].children = [layer.id]
  let opening!: ReturnType<DesktopSession['replace']>
  await act(async () => {
    opening = session.replace(target, () => true, () => {})
    await vi.waitFor(() => expect(writeRecovery).toHaveBeenCalled())
  })
  try {
    expect(editor!.state.doc.id).toBe(target.id)
    expect(document.querySelector('.app-shell')?.getAttribute('aria-busy')).toBe('true')
    const events: string[] = []
    const receive = (event: Event) => { events.push(event.type); event.stopPropagation() }
    const stage = canvas()
    stage.addEventListener('pointerdown', receive, {once:true})
    stage.addEventListener('keydown', receive, {once:true})
    await act(async () => {
      stage.dispatchEvent(new MouseEvent('pointerdown', { bubbles:true, cancelable:true, button:0 }))
      stage.dispatchEvent(new KeyboardEvent('keydown', { bubbles:true, cancelable:true, key:'ArrowRight' }))
    })
    expect(events).toEqual(['pointerdown','keydown'])
  } finally {
    await act(async () => { finishWrite(); await opening })
  }
})

test('Sketch preview opens the selected frame, supports viewport shortcuts and returns without editing', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  await render()
  const first = node('frame', 100, 100, 220, 240), second = node('frame', 400, 100, 220, 240)
  const doc = blank('Frames')
  doc.nodes = { [first.id]: first, [second.id]: second }; doc.pages[0].children = [first.id, second.id]
  await act(async () => { editor!.load(doc); editor!.select([second.id]); canvas().focus() })
  const before = editor!.authoredDocument
  await key('i', { code: 'KeyI' })
  expect(document.querySelector('.sketch-prototype-popup')).not.toBeNull()
  expect(document.querySelector('#prototype-properties .sketch-prototype-inspector')).not.toBeNull()
  expect(document.querySelector('.properties-content .inspector')).toBeNull()
  await key('Escape')
  expect(document.querySelector('.sketch-prototype-popup')).toBeNull()
  expect(editor!.state.selection).toEqual([second.id])
  await key('p', { code: 'KeyP', metaKey: true })
  const player = document.querySelector<HTMLElement>('.prototype-player')!
  expect(player).not.toBeNull()
  expect(player.querySelector<HTMLElement>('[data-testid="prototype-frame-picker"]')?.dataset.current).toBe(second.id)
  // #3599: the Sketch preview display mode picker is an in-app listbox, not a native <select>.
  expect(player.querySelector('select[aria-label="显示模式"]')).toBeNull()
  const mode = player.querySelector<HTMLButtonElement>('button[aria-label="显示模式"]')!
  expect(mode).not.toBeNull()
  expect(mode.getAttribute('role')).toBe('combobox')
  for (const [code, expected, label] of [['Digit1', 'width', '填满宽度'], ['KeyZ', 'actual', '实际大小'], ['Digit0', 'fit', '适应窗口']] as const) {
    await act(async () => player.dispatchEvent(new KeyboardEvent('keydown', { code, key: code.slice(-1), shiftKey: code.startsWith('Digit'), bubbles: true, cancelable: true })))
    expect(player.dataset.scaleMode).toBe(expected)
    expect(mode.querySelector('.app-select-label')?.textContent).toContain(label)
  }
  await act(async () => player.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
  expect(document.querySelector('.prototype-player')).toBeNull()
  expect(editor!.authoredDocument).toBe(before)
  expect(editor!.canUndo).toBe(false)
})

test('mounted Sketch Save As, Create Version, Copy Link and Auto Save off routing honor the macOS file chords', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  const save = vi.fn(async () => ({ status: 'cancelled' as const }))
  const clipboardWrite = vi.fn(async () => ({ status: 'ok' as const }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true }, saveDocument: save,
    clipboard: { write: clipboardWrite },
    onCommand: () => () => {}, onCloseRequested: () => () => {}, setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  await render()
  const doc = blank('File shortcuts'), frame = node('frame', 0, 0, 200, 100), child = node('rectangle', 10, 10, 40, 40)
  frame.children = [child.id]; doc.nodes = { [frame.id]: frame, [child.id]: child }; doc.pages[0].children = [frame.id]
  await act(async () => { editor!.load(doc); editor!.select([child.id]); canvas().focus() })
  await key('Í', { code: 'KeyS', metaKey: true, altKey: true, shiftKey: true })
  await vi.waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ saveAs: true })))
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')

  await key('s', { code: 'KeyS', metaKey: true, ctrlKey: true })
  await act(async () => { await vi.dynamicImportSettled() })
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"][aria-label="历史版本"]')).not.toBeNull())
  expect(document.querySelector<HTMLInputElement>('input[aria-label="版本标题"]')).not.toBeNull()
  await act(async () => { document.querySelector<HTMLButtonElement>('[role="dialog"][aria-label="历史版本"] .dialog-close-btn')?.click() })
  await act(async () => { canvas().focus() })

  await key('C', { code: 'KeyC', metaKey: true, shiftKey: true })
  await vi.waitFor(() => expect(clipboardWrite).toHaveBeenCalledWith({
    text: `futureox-design:${editor!.state.doc.id}?node-id=${encodeURIComponent(child.id)}`,
  }))

  try {
    await act(async () => savingPreference.set({ autoSave: false }))
    save.mockClear()
    await key('s', { code: 'KeyS', metaKey: true, shiftKey: true })
    await vi.waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ saveAs: true })))
  } finally {
    await act(async () => savingPreference.set({ autoSave: true }))
  }
})

test('#5845 mounted Sketch Cmd+5/Cmd+6 open templates from canvas, Assets view disables native canvas menus, and Cmd+P gives empty-frame feedback', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  applyInterfaceLayout('sketch')
  const menuStates: Array<import('./desktop').DesktopEditorMenuState> = []
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: {
    version: 1, renderPolicy: { cpuOnly: true },
    setEditorMenuState: vi.fn(async (state: import('./desktop').DesktopEditorMenuState) => {
      menuStates.push(state)
      return { status: 'ok' as const }
    }),
    onCommand: () => () => {}, onCloseRequested: () => () => {}, setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }), writeRecovery: async () => ({ status: 'ok' }),
  } as unknown as DesktopBridge })
  await render()
  const doc = blank('Sketch 5845')
  const rect = node('rectangle', 20, 20, 100, 80)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  await act(async () => { editor!.load(doc); editor!.select([rect.id]); canvas().focus() })

  // Cmd+P on a page with no frames notifies instead of failing silently.
  await key('p', { code: 'KeyP', metaKey: true })
  expect(document.querySelector('.prototype-player')).toBeNull()
  expect(editor!.state.message).toBe('当前页面没有可预览的画框')
  expect(editor!.state.messagePresentation?.status.key).toBe('prototypeNoFrames')

  // Cmd+5 from canvas opens Sketch Assets view directly on Frame Templates.
  await key('5', { code: 'Digit5', metaKey: true })
  await act(async () => { await vi.dynamicImportSettled() })
  await vi.waitFor(() => expect(document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets')).toBe(true))
  await vi.waitFor(() => expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('画框模板'))
  // In Assets view, native canvas menus are disabled even while rect stays selected on the hidden canvas.
  const assetsMenuState = menuStates.at(-1)
  expect(assetsMenuState?.mode).toBe('sketch')
  expect(assetsMenuState?.enabled.rename).toBe(false)
  expect(assetsMenuState?.enabled.group).toBe(false)
  expect(assetsMenuState?.enabled['copy-as-png']).toBe(false)
  expect(assetsMenuState?.sketchCapabilities?.canvas).toBe(false)
  expect(assetsMenuState?.sketchCapabilities?.hasSelection).toBe(false)
  // Blurring the search input disables copy/cut/delete too (no canvas selection bleed).
  await act(async () => { (document.activeElement as HTMLElement | null)?.blur() })
  await vi.waitFor(() => expect(menuStates.at(-1)?.enabled.copy).toBe(false))
  expect(menuStates.at(-1)?.enabled.rename).toBe(false)
  expect(menuStates.at(-1)?.sketchCapabilities?.canvas).toBe(false)

  // Return to canvas via Ctrl+1, then Cmd+6 opens Graphic Templates.
  await key('1', { code: 'Digit1', ctrlKey: true })
  await vi.waitFor(() => expect(document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets')).toBe(false))
  await act(async () => { canvas().focus() })
  await key('6', { code: 'Digit6', metaKey: true })
  await act(async () => { await vi.dynamicImportSettled() })
  await vi.waitFor(() => expect(document.querySelector('.editor-shell')?.hasAttribute('data-sketch-assets')).toBe(true))
  await vi.waitFor(() => expect(document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain('图形模板'))
})

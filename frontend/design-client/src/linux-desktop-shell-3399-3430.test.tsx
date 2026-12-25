// Linux desktop shell regressions (#3399 #3410 #3412 #3430). jsdom + real
// Editor/DOM; no Linux Electron GUI or native dialog claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AppMenuBar } from './AppMenuBar'
import { appMenuLabel, buildAppMenuBarModel } from './app-menu-bar'
import type { DesktopBridge, DesktopCommand } from './desktop'
import { Editor } from './engine'
import { isSketchRoundedRectangleMode, isSketchTriangleMode } from './editor-commands'
import { pickedFilesToFiles } from './host-picked-files'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import { blank, defaultTextStyle, node } from './model'
import { shortcutPreference } from './shortcut-preference'
import { handleSketchPluginCommand } from './sketch-plugin-command-router'
import { SketchWindowTools } from './SketchWindowTools'
import { TextStylePanel } from './TextStylePanel'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  return dom
})
bootstrap.window.close()

const fontBytes = new Uint8Array(readFileSync(new URL('../public/fonts/inter/Inter-Regular.ttf', import.meta.url)))
const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

let dom: any, root: Root, mount: HTMLDivElement, errors: unknown[][]
const editors: Editor[] = []
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'CompositionEvent', 'localStorage',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name] ?? dom.window.Event)
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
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
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

function bridge(extra: Partial<DesktopBridge> = {}): DesktopBridge {
  return {
    version: 1,
    platform: 'linux',
    renderPolicy: { cpuOnly: true },
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
    ...extra,
  } as DesktopBridge
}

function buttonsIn(element: ParentNode) {
  return [...element.querySelectorAll<HTMLButtonElement>('button')]
}
async function settle(check: () => boolean, rounds = 200) {
  for (let i = 0; i < rounds && !check(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  expect(check()).toBe(true)
}

test('#3399 app menu model mirrors the native top-level groups in both layouts', () => {
  const figma = buildAppMenuBarModel('figma')
  expect(figma.map(menu => appMenuLabel(menu.label, 'zh-CN'))).toEqual(
    ['文件', '编辑', '视图', '对象', '文本', '排列', '矢量', '插件', '小组件', '自动化', '帮助'])
  expect(figma.map(menu => appMenuLabel(menu.label, 'en'))).toEqual(
    ['File', 'Edit', 'View', 'Object', 'Text', 'Arrange', 'Vector', 'Plugins', 'Widgets', 'Automation', 'Help'])
  const sketch = buildAppMenuBarModel('sketch')
  expect(sketch.map(menu => appMenuLabel(menu.label, 'zh-CN'))).toEqual(
    ['文件', '编辑', '插入', '图层', '文本', '原型', '排列', '插件', '视图', '帮助'])
  expect(sketch.map(menu => appMenuLabel(menu.label, 'en'))).toEqual(
    ['File', 'Edit', 'Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'Plugins', 'View', 'Help'])
  const commands = (mode: 'figma' | 'sketch', id: string) => buildAppMenuBarModel(mode)
    .find(menu => menu.id === id)!.items.flatMap(item => item.type === 'command' ? [item.command] : [])
  for (const mode of ['figma', 'sketch'] as const) {
    expect(commands(mode, 'file')).toEqual(expect.arrayContaining(['new', 'open', 'save', 'saveAs', 'export-fig', 'export-sketch']))
    expect(commands(mode, 'edit')).toEqual(expect.arrayContaining(['undo', 'redo', 'cut', 'copy', 'paste', 'settings']))
    expect(commands(mode, 'view')).toEqual(expect.arrayContaining(['zoom-fit', 'zoom-selection', 'zoomIn', 'zoomOut', 'toggle-outlines']))
    expect(commands(mode, 'help')).toEqual(expect.arrayContaining(['shortcut-reference', 'command-search']))
  }
  expect(commands('sketch', 'insert')).toContain('place-image')
  expect(commands('figma', 'file')).toContain('place-image')
  expect(commands('figma', 'object')).toContain('create-component')
  expect(commands('figma', 'vector')).toContain('outline-stroke')
})

test('#3399 AppMenuBar opens an app-owned top menu in both layouts and dispatches commands', async () => {
  const received: DesktopCommand[] = []
  await act(async () => {
    root.render(<AppMenuBar uiMode="sketch" locale="zh-CN" onCommand={command => received.push(command)} />)
  })
  const bar = () => document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
  expect(bar().getAttribute('role')).toBe('menubar')
  const triggers = () => [...bar().querySelectorAll<HTMLButtonElement>('.app-menu-trigger')].map(button => button.textContent)
  expect(triggers()).toEqual(['文件', '编辑', '插入', '图层', '文本', '原型', '排列', '插件', '视图', '帮助'])
  expect(document.querySelector('.app-menu-dropdown')).toBeNull()
  const trigger = (label: string) => buttonsIn(bar()).find(button => button.textContent === label)!
  await act(async () => trigger('文件').click())
  expect(trigger('文件').getAttribute('aria-expanded')).toBe('true')
  let dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown).not.toBeNull()
  const item = (label: string) => buttonsIn(dropdown).find(button => button.textContent === label)!
  expect(item('新建')).toBeTruthy()
  expect(item('打开…')).toBeTruthy()
  await act(async () => item('导出设计副本 (.fd)…').click())
  expect(received).toEqual(['saveAs'])
  expect(document.querySelector('.app-menu-dropdown')).toBeNull()
  // Sketch Insert > Image… is the app menu entry for #3412.
  await act(async () => trigger('插入').click())
  dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  await act(async () => item('图片…').click())
  expect(received).toEqual(['saveAs', 'place-image'])
  // Escape closes an open dropdown without dispatching.
  await act(async () => trigger('视图').click())
  expect(document.querySelector('.app-menu-dropdown')).not.toBeNull()
  await act(async () => {
    document.querySelector<HTMLElement>('.app-menu-dropdown')!.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(document.querySelector('.app-menu-dropdown')).toBeNull()
  expect(document.activeElement).toBe(trigger('视图'))
  expect(received).toEqual(['saveAs', 'place-image'])

  // Figma layout renders its own top-level group order and English labels.
  await act(async () => {
    root.render(<AppMenuBar uiMode="figma" locale="en" onCommand={command => received.push(command)} />)
  })
  expect(triggers()).toEqual(['File', 'Edit', 'View', 'Object', 'Text', 'Arrange', 'Vector', 'Plugins', 'Widgets', 'Automation', 'Help'])
  await act(async () => trigger('File').click())
  dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(buttonsIn(dropdown).some(button => button.textContent === 'Place Image…')).toBe(true)
  expect(buttonsIn(dropdown).some(button => button.textContent === 'Export design copy (.fd)…')).toBe(true)
})

test('#3399 the app menu bar reserves its own grid row above both layouts', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
  expect(css).toContain('.editor-shell.app-shell[data-app-menu][data-ui-mode] > .editor-header { grid-row: 3; }')
  expect(css).toContain('grid-template-rows: var(--editor-app-menu-row) 52px 0 minmax(0, 1fr) auto;')
  expect(css).toContain('.editor-shell.app-shell[data-app-menu][data-ui-mode="sketch"] .canvas-workspace { grid-row: 2 / 5; }')
  expect(css).toContain('.app-menu-bar {')
  expect(css).toContain('.app-menu-dropdown {')
})

test('#3410/#3412 helpers convert host-picked bytes into renderer Files without paths', () => {
  const files = pickedFilesToFiles([{ displayName: 'photo.png', bytes: pngBytes }], () => 'image/png')
  expect(files).toHaveLength(1)
  expect(files[0].name).toBe('photo.png')
  expect(files[0].type).toBe('image/png')
  expect(files[0].size).toBe(pngBytes.byteLength)
})

test('#3430 font import uses the host picker instead of the hidden file input and applies real bytes', async () => {
  const doc = blank('Font import 3430')
  const text = node('text', 0, 0, 200, 30)
  text.text = 'ABC'
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  text.textRuns = [{ start: 0, end: 1, fontId: 'default', weight: 600 }]
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  const editor = new Editor(doc)
  editors.push(editor)
  const pickFontFiles = vi.fn(async () => ({ status: 'ok' as const, files: [{ displayName: 'Inter-Regular.ttf', bytes: fontBytes }] }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: bridge({ pickFontFiles }) })
  const inputClick = vi.spyOn(dom.window.HTMLInputElement.prototype, 'click')
  const version = editor.state.version
  await act(async () => {
    root.render(<TextStylePanel editor={editor} ids={[text.id]} node={editor.state.doc.nodes[text.id]} />)
  })
  const importButton = buttonsIn(mount).find(button => button.textContent === '导入 TTF / OTF 字体')!
  expect(importButton).toBeTruthy()
  await act(async () => importButton.click())
  await settle(() => editor.state.version === version + 1)
  expect(pickFontFiles).toHaveBeenCalledOnce()
  expect(inputClick).not.toHaveBeenCalled()
  const fontId = editor.state.doc.nodes[text.id].textStyle!.fontId
  expect(fontId).not.toBe('default')
  expect(editor.state.doc.fonts?.[fontId]?.family).toContain('Inter')
})

test('#3412 Sketch Insert > Image uses the host picker instead of the hidden file input', async () => {
  const doc = blank('Insert image 3412')
  const editor = new Editor(doc)
  editors.push(editor)
  const pickImageFiles = vi.fn(async () => ({ status: 'ok' as const, files: [{ displayName: 'photo.png', bytes: pngBytes }] }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: bridge({ pickImageFiles }) })
  const inputClick = vi.spyOn(dom.window.HTMLInputElement.prototype, 'click')
  const onImages = vi.fn()
  const noop = () => {}
  await act(async () => {
    root.render(<SketchWindowTools editor={editor} disabled={false} onPresets={noop} onImages={onImages}
      onSystems={noop} onShapeBuilder={noop} onSection={noop} onEditText={noop} />)
  })
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="置入"]')!.click())
  const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="置入"]')!
  expect(menu).toBeTruthy()
  const imageItem = buttonsIn(menu).find(button => button.textContent === '图片…')!
  expect(imageItem).toBeTruthy()
  await act(async () => imageItem.click())
  await settle(() => onImages.mock.calls.length === 1)
  expect(pickImageFiles).toHaveBeenCalledOnce()
  expect(inputClick).not.toHaveBeenCalled()
  const files = onImages.mock.calls[0][0] as File[]
  expect(files.map(file => file.name)).toEqual(['photo.png'])
  expect(files[0].size).toBe(pngBytes.byteLength)

  // Browser/no-bridge fallback keeps the hidden input path.
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="置入"]')!.click())
  const fallbackItem = buttonsIn(document.querySelector<HTMLElement>('[role="menu"][aria-label="置入"]')!).find(button => button.textContent === '图片…')!
  await act(async () => fallbackItem.click())
  expect(inputClick).toHaveBeenCalled()
})

test('#3399/#3410 Linux App renders the app-owned top menu bar and sends the document name on export copy', async () => {
  const { default: App } = await import('./App')
  const saveDocument = vi.fn(async () => ({ status: 'cancelled' as const }))
  const pickImageFiles = vi.fn(async () => ({ status: 'cancelled' as const }))
  let command: ((name: DesktopCommand) => void) | undefined
  const host = bridge({
    saveDocument,
    pickImageFiles,
    onCommand: callback => { command = callback; return () => {} },
  })
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = buttonsIn(document).find(button => button.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => resume!.click())
  const shell = () => document.querySelector<HTMLElement>('.app-shell')!
  expect(shell().getAttribute('data-app-menu')).toBe('true')
  const bar = () => document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
  expect(bar()).not.toBeNull()
  expect([...bar().querySelectorAll('.app-menu-trigger')].map(button => button.textContent))
    .toEqual(['文件', '编辑', '视图', '对象', '文本', '排列', '矢量', '插件', '小组件', '自动化', '帮助'])
  const trigger = (label: string) => buttonsIn(bar()).find(button => button.textContent === label)!
  await act(async () => trigger('文件').click())
  const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  const exportCopy = buttonsIn(dropdown).find(button => button.textContent === '导出设计副本 (.fd)…')!
  await act(async () => exportCopy.click())
  await settle(() => saveDocument.mock.calls.length > 0)
  expect(saveDocument).toHaveBeenCalledWith(expect.objectContaining({ saveAs: true, documentName: '未命名设计' }))
  // Native menu Place Image / Insert > Image command also uses the host picker.
  const inputClick = vi.spyOn(dom.window.HTMLInputElement.prototype, 'click')
  await act(async () => { command!('place-image'); for (let i = 0; i < 20; i++) await Promise.resolve() })
  await settle(() => pickImageFiles.mock.calls.length === 1)
  expect(inputClick).not.toHaveBeenCalled()
  // Switching layout keeps the app-owned menu bar with the Sketch groups.
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }); for (let i = 0; i < 20; i++) await Promise.resolve() })
  await settle(() => [...bar().querySelectorAll('.app-menu-trigger')].some(button => button.textContent === '插入'))
  expect([...bar().querySelectorAll('.app-menu-trigger')].map(button => button.textContent))
    .toEqual(['文件', '编辑', '插入', '图层', '文本', '原型', '排列', '插件', '视图', '帮助'])
})

test('#5155.3 Linux App menu arms Rounded Rectangle and Triangle from canvas and assets view', async () => {
  const { default: App } = await import('./App')
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.set('sketch-like')
  const set = Editor.prototype.set
  let active: Editor | undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    active ??= this
    return set.call(this, patch)
  })
  const setSketchViewOptions = vi.fn(async (_options: { commandBar?: string }) => ({ status: 'ok' as const }))
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: bridge({ setSketchViewOptions }) })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = buttonsIn(document).find(button => button.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => resume!.click())
  expect(active).toBeDefined()
  editors.push(active!)
  const bar = () => document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
  const pick = async (menu: string, itemText: string) => {
    const trigger = buttonsIn(bar()).find(button => button.textContent === menu)!
    await act(async () => trigger.click())
    const item = buttonsIn(document.querySelector<HTMLElement>('.app-menu-dropdown')!)
      .find(button => button.textContent?.includes(itemText))!
    expect(item, `${menu} > ${itemText}`).toBeTruthy()
    await act(async () => { item.click(); for (let i = 0; i < 12; i++) await Promise.resolve() })
  }
  const assetSwitch = () => document.querySelector<HTMLButtonElement>('.sketch-asset-switch')!
  await pick('插入', '圆角矩形')
  expect(active!.state.tool).toBe('rectangle')
  expect(isSketchRoundedRectangleMode(active!)).toBe(true)

  await act(async () => { assetSwitch().click(); for (let i = 0; i < 12; i++) await Promise.resolve() })
  expect(assetSwitch().getAttribute('aria-pressed')).toBe('true')
  await pick('插入', '三角形')
  expect(active!.state.tool).toBe('polygon')
  expect(isSketchTriangleMode(active!)).toBe(true)
  expect(assetSwitch().getAttribute('aria-pressed')).toBe('false')

  await settle(() => setSketchViewOptions.mock.calls.at(-1)?.[0]?.commandBar === 'Mod+K')
  await act(async () => {
    interfacePreference.set({ shortcutOverrides: { figma: {}, sketch: { ...interfacePreference.getSnapshot().shortcutOverrides.sketch, 'open-command-search': 'Mod+/' } } })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  // Windows/Linux hide Sketch's Command Bar preference and keep the fixed Mod+K chord.
  expect(setSketchViewOptions.mock.calls.at(-1)?.[0]).toMatchObject({ commandBar: 'Mod+K' })
}, 120_000)

test('#5258 Linux AppMenuBar closes an open dropdown on mode change and retries a stale host menu response', async () => {
  const groupsFor = (mode: 'figma' | 'sketch') => buildAppMenuBarModel(mode).map(menu => menu.id !== 'file' ? [] : [
    { command: 'open' as const, label: mode === 'sketch' ? '实时 Sketch 菜单' : '实时 Figma 菜单', group: '', disabled: false, shortcut: 'Ctrl+O' },
  ])
  let currentMode: 'figma' | 'sketch' = 'figma'
  let staleOnce = false
  const linuxMenuModel = vi.fn(async () => {
    if (staleOnce) {
      staleOnce = false
      return { status: 'ok' as const, mode: 'figma' as const, locale: 'zh-CN' as const, groups: groupsFor('figma') }
    }
    return { status: 'ok' as const, mode: currentMode, locale: 'zh-CN' as const, groups: groupsFor(currentMode) }
  })
  const desktop = { linuxMenuModel } as unknown as DesktopBridge
  await act(async () => {
    root.render(<AppMenuBar uiMode="figma" locale="zh-CN" desktop={desktop} onCommand={() => {}} />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  const trigger = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.app-menu-trigger')]
    .find(button => button.textContent === label)!
  await act(async () => trigger('文件').click())
  expect(document.querySelector('.app-menu-dropdown')?.textContent).toContain('实时 Figma 菜单')
  currentMode = 'sketch'
  staleOnce = true
  await act(async () => {
    root.render(<AppMenuBar uiMode="sketch" locale="zh-CN" desktop={desktop} onCommand={() => {}} />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(document.querySelector('.app-menu-dropdown')).toBeNull()
  await settle(() => linuxMenuModel.mock.calls.length >= 3)
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  await act(async () => trigger('文件').click())
  expect(document.querySelector('.app-menu-dropdown')?.textContent).toContain('实时 Sketch 菜单')
})

test('#5466 Linux plugin menu targets the plugin panel in both layouts and never starts local automation', async () => {
  for (const [uiMode, label] of [['sketch', '管理插件…'], ['figma', '打开插件宿主…']] as const) {
    const received: DesktopCommand[] = []
    await act(async () => root.render(<AppMenuBar uiMode={uiMode} locale="zh-CN" onCommand={command => received.push(command)} />))
    const bar = () => document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
    const trigger = buttonsIn(bar()).find(button => button.textContent === '插件')!
    await act(async () => trigger.click())
    const item = buttonsIn(document.querySelector<HTMLElement>('.app-menu-dropdown')!)
      .find(button => button.textContent?.includes(label))!
    expect(item).toBeTruthy()
    await act(async () => item.click())
    expect(received).toEqual(['plugins'])

    const automation = { enable: vi.fn(async () => { throw new Error('automation must not start from the plugin menu') }) }
    const options = {
      editor: {} as Editor,
      desktop: { automation } as unknown as DesktopBridge,
      uiMode,
      setMenu: vi.fn(),
      setPluginPanelView: vi.fn(),
      setPluginLaunch: vi.fn(),
      pluginLaunchToken: { current: 0 },
    }
    expect(handleSketchPluginCommand(received[0], options)).toBe(true)
    expect(options.setMenu).toHaveBeenCalledWith(false)
    expect(options.setPluginPanelView).toHaveBeenCalledWith('plugins')
    expect(options.setPluginLaunch).not.toHaveBeenCalled()
    expect(automation.enable).not.toHaveBeenCalled()
  }
})

test('#5359 Linux AppMenuBar reloads live checked rows when the host pushes menu-updated', async () => {
  let dark = false
  let push: ((state: { mode: 'figma' | 'sketch'; locale: 'zh-CN' | 'en' }) => void) | undefined
  const linuxMenuModel = vi.fn(async () => ({
    status: 'ok' as const, mode: 'sketch' as const, locale: 'zh-CN' as const,
    groups: buildAppMenuBarModel('sketch').map(menu => menu.id !== 'view' ? [] : [{
      command: 'appearance-dark' as const, label: dark ? 'Dark checked' : 'Dark unchecked', group: '', disabled: false, shortcut: '', checked: dark,
    }]),
  }))
  const desktop = {
    linuxMenuModel,
    onMenuUpdated: (callback: typeof push) => {
      push = callback
      return () => { push = undefined }
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<AppMenuBar uiMode="sketch" locale="zh-CN" desktop={desktop} onCommand={() => {}} />)
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  const trigger = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.app-menu-trigger')]
    .find(button => button.textContent === label)!
  await act(async () => trigger('视图').click())
  expect(document.querySelector('.app-menu-dropdown')?.textContent).toContain('Dark unchecked')
  expect(document.querySelector('.app-menu-dropdown')?.textContent).not.toContain('✓')
  dark = true
  await act(async () => {
    push?.({ mode: 'sketch', locale: 'zh-CN' })
    for (let i = 0; i < 10; i++) await Promise.resolve()
  })
  expect(document.querySelector('.app-menu-dropdown')?.textContent).toContain('Dark checked')
  expect(document.querySelector('.app-menu-dropdown')?.textContent).toContain('✓')
})

test('Linux menu displays the current host commands, disabled states and literal punctuation separately', async () => {
  const received: DesktopCommand[] = []
  const desktop = {
    linuxMenuModel: async () => ({
      status: 'ok', mode: 'sketch', locale: 'zh-CN',
      groups: buildAppMenuBarModel('sketch').map(menu => menu.id !== 'file' ? [] : [
        { command: 'sketch-document-settings', label: '文档设置…', group: '', disabled: false, shortcut: 'Ctrl+Shift+,' },
        { command: 'sketch-reduce-file-size', label: '缩减文件大小', group: '', disabled: true, shortcut: '' },
      ]),
    }),
  } as unknown as DesktopBridge
  await act(async () => {
    root.render(<AppMenuBar uiMode="sketch" locale="zh-CN" desktop={desktop} onCommand={command => received.push(command)} />)
  })
  await act(async () => document.querySelector<HTMLButtonElement>('.app-menu-trigger')!.click())
  const entries = document.querySelectorAll<HTMLButtonElement>('.app-menu-dropdown button')
  expect(entries[0].querySelector('span')?.textContent).toBe('文档设置…')
  expect(entries[0].querySelector('kbd')?.textContent).toBe('Ctrl+Shift+,')
  expect(entries[1].disabled).toBe(true)
  await act(async () => { entries[1].click(); entries[0].click() })
  expect(received).toEqual(['sketch-document-settings'])
})

test('#5978 home blocks automation settings and does not register the hidden document', async () => {
  const { default: App } = await import('./App')
  const automation = {
    status: vi.fn(async () => ({ enabled: false, connectedClients: 0, pendingRequests: 0, journal: [] })),
    onStatus: vi.fn(() => () => {}),
    register: vi.fn(async () => ({ status: 'ok' })),
    respond: vi.fn(async () => ({ accepted: true })),
    recordEdit: vi.fn(async () => ({ accepted: true })),
    onRequest: vi.fn(() => () => {}),
    onCancel: vi.fn(() => () => {}),
  }
  let command: ((name: DesktopCommand) => void) | undefined
  const host = bridge({ automation: automation as unknown as NonNullable<DesktopBridge['automation']>, onCommand: callback => { command = callback; return () => {} } })
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 60; i++) await Promise.resolve()
  })
  expect(command).toBeTruthy()
  await act(async () => { command!('automation-settings') })
  expect(document.querySelector('.automation-dialog')).toBeNull()
  expect(automation.register).not.toHaveBeenCalled()
  const resume = buttonsIn(document).find(button => button.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => { resume!.click(); for (let i = 0; i < 80; i++) await Promise.resolve() })
  await act(async () => { command!('automation-settings') })
  await act(async () => { for (let i = 0; i < 100; i++) await Promise.resolve() })
  expect(document.querySelector('.automation-dialog')).not.toBeNull()
})

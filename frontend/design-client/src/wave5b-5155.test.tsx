// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { blank, node } from './model'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { isChromeCommand, registerChromeCommands, type ChromeCommand } from './chrome-commands'
import { commandSearchEntries, runCommandSearch } from './command-search'
import { recordSketchCommandBar, resolveShortcut, shortcutBindings, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { applyShortcutOverride, resetShortcutOverride, shortcutConflictCommand } from './shortcut-customization'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference } from './shortcut-reference-session'
import { CanvasContextMenu } from './CanvasContextMenu'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import type { DesktopBridge } from './desktop'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

const roots: Root[] = []
const editors: Editor[] = []
let savedPlatform: PropertyDescriptor | undefined

function key(k: string, extra: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key: k,
    code: extra.code ?? (k.length === 1 && /[a-z]/i.test(k) ? `Key${k.toUpperCase()}` : k),
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    ...extra,
  }
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  savedPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
  interfacePreference.reset()
  shortcutPreference.reset()
  registerChromeCommands(undefined)
  closeShortcutReference(false)
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount() })
  }
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.innerHTML = ''
  registerChromeCommands(undefined)
  closeShortcutReference(false)
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  if (savedPlatform) Object.defineProperty(navigator, 'platform', savedPlatform)
  interfacePreference.reset()
  shortcutPreference.reset()
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// #5155 Part 1: ⌘K sidebar/tab commands are live chrome commands & no duplicate border/stroke
// ---------------------------------------------------------------------------
test('#5155.1: Sketch ⌘K executes toggle-left-sidebar, toggle-right-inspector, toggle-both-sidebars, sketch-design-tab, sketch-prototype-tab and deduplicates Add Border/Stroke', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Sketch 5155')
  const rect = node('rectangle', 10, 10, 80, 60)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([rect.id])

  const calls: string[] = []
  const proxy = new Proxy({} as Record<ChromeCommand, () => boolean>, {
    get(_target, prop: string) {
      return () => { calls.push(prop); return true }
    },
  })
  registerChromeCommands(proxy)

  for (const id of ['toggle-left-sidebar', 'toggle-right-inspector', 'toggle-both-sidebars', 'sketch-design-tab', 'sketch-prototype-tab'] as const) {
    expect(isChromeCommand(id)).toBe(true)
  }

  const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  const entries = commandSearchEntries(editor, context, 'zh-CN')
  for (const id of ['toggle-left-sidebar', 'toggle-right-inspector', 'toggle-both-sidebars', 'sketch-design-tab', 'sketch-prototype-tab'] as const) {
    const entry = entries.find(item => item.action.kind === 'command' && item.action.command === id)
    expect(entry, `missing ⌘K entry for ${id}`).toBeDefined()
    expect(entry!.disabled).toBe(false)
    await runCommandSearch(editor, entry!, context)
  }
  expect(calls).toEqual(['toggle-left-sidebar', 'toggle-right-inspector', 'toggle-both-sidebars', 'sketch-design-tab', 'sketch-prototype-tab'])

  // No duplicate Add Border + Add Stroke in Sketch mode
  const strokeEntries = entries.filter(item =>
    item.id === 'style-add-border' || item.id === 'style-add-stroke' ||
    (item.action.kind === 'command' && item.action.command === 'style-add-border'))
  expect(strokeEntries).toHaveLength(1)
  expect(strokeEntries[0].label).toBe('添加边框')

  // Figma mode still retains style-add-stroke
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const figmaEntries = commandSearchEntries(editor, { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true }, 'zh-CN')
  expect(figmaEntries.some(item => item.id === 'style-add-stroke')).toBe(true)
})

// ---------------------------------------------------------------------------
// #5155 Part 2: Sketch command bar conflict with Mod+., sync with shortcutOverrides, Reset
// ---------------------------------------------------------------------------
test('#5155.2: Sketch command bar rejects Mod+., syncs with shortcutOverrides[open-command-search], and Reset clears both', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchCommandBar: 'Mod+K', shortcutOverrides: {} })
  shortcutPreference.setMode('follow-layout')

  const macSketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  expect(recordSketchCommandBar(key('.', { code: 'Period', metaKey: true }))).toBeUndefined()
  expect(shortcutConflictCommand('Mod+.', 'open-command-search', macSketch)).toBe('toggle-ui')

  // Rebinding open-command-search through the general shortcut table syncs sketchCommandBar
  const applied = applyShortcutOverride('open-command-search', 'Mod+/', macSketch)
  expect(applied).toEqual({ ok: true })
  expect(interfacePreference.getSnapshot().shortcutOverrides['open-command-search']).toBe('Mod+/')
  expect(interfacePreference.getSnapshot().sketchCommandBar).toBe('Mod+/')

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  await act(async () => { root.render(<KeyboardProfileSettings />) })

  const barInput = document.querySelector<HTMLInputElement>('[data-testid="sketch-command-key"]')
  expect(barInput).not.toBeNull()
  expect(barInput!.value).toBe('⌘/')

  // Resetting via Sketch Command Bar Reset button clears both sketchCommandBar and shortcutOverrides['open-command-search']
  const resetBtn = document.querySelector<HTMLButtonElement>('[data-testid="sketch-reset-command-key"]')!
  await act(async () => { resetBtn.click() })
  expect(interfacePreference.getSnapshot().sketchCommandBar).toBe('Mod+K')
  expect(interfacePreference.getSnapshot().shortcutOverrides['open-command-search']).toBeUndefined()
  expect(barInput!.value).toBe('⌘K')

  // Rebinding again and resetting via resetShortcutOverride also restores sketchCommandBar
  expect(applyShortcutOverride('open-command-search', 'Mod+Ctrl+W', macSketch)).toEqual({ ok: true })
  expect(interfacePreference.getSnapshot().sketchCommandBar).toBe('Mod+Ctrl+W')
  resetShortcutOverride('open-command-search')
  expect(interfacePreference.getSnapshot().sketchCommandBar).toBe('Mod+K')
})

// ---------------------------------------------------------------------------
// #5155 Part 3: insert-rounded-rectangle / insert-triangle work in Assets View & Linux AppMenuBar
// ---------------------------------------------------------------------------
test('#5155.3: Linux AppMenuBar Insert > Rounded Rectangle and Triangle work even from Sketch Assets View', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    })
  }
  if (typeof ResizeObserver === 'undefined') {
    ;(globalThis as Record<string, unknown>).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  }
  HTMLElement.prototype.scrollTo = () => {}
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)

  const capturedSetView = vi.fn(async () => ({ status: 'ok' as const }))
  const host: DesktopBridge = {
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
    setSketchViewOptions: capturedSetView,
  } as DesktopBridge
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })

  let mountedEditor: Editor | undefined
  const origSet = Editor.prototype.set
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    mountedEditor ??= this
    return origSet.call(this, patch)
  })

  const { default: App } = await import('./App')
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  roots.push(root)
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => { resume!.click() })

  // Switch to Sketch Assets View (⌃2) so SketchWindowTools is unmounted
  const assetsSwitch = document.querySelector<HTMLButtonElement>('button[aria-label*="资源"], button[title*="资源"]')
  if (assetsSwitch) await act(async () => { assetsSwitch.click() })

  const clickInsertMenu = async (label: string) => {
    const bar = document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
    expect(bar).not.toBeNull()
    const insertTrigger = [...bar.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('插入'))!
    expect(insertTrigger).toBeTruthy()
    await act(async () => { insertTrigger.click() })
    const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
    const item = [...dropdown.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes(label))!
    expect(item).toBeTruthy()
    await act(async () => { item.click() })
  }

  await clickInsertMenu('圆角矩形')
  await vi.waitFor(() => expect(mountedEditor?.state.tool).toBe('rectangle'))

  await clickInsertMenu('三角形')
  await vi.waitFor(() => expect(mountedEditor?.state.tool).toBe('polygon'))
})

// ---------------------------------------------------------------------------
// #5155 Part 4: Q does not leak vector-lasso in sketch-like; ShortcutReference & ContextMenu clean
// ---------------------------------------------------------------------------
test('#5155.4: Q never triggers vector-lasso in Sketch, ShortcutReference hides Figma shortcuts and lists core Sketch chords, ContextMenu hides Alt+L in Sketch', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const sketchCtx: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  expect(resolveShortcut(key('q', { code: 'KeyQ' }), sketchCtx)).toBeNull()
  expect(resolveShortcut(key('3', { code: 'Digit3', metaKey: true, altKey: true }), sketchCtx)?.command).toBe('toggle-both-sidebars')

  // Figma still maps Q -> set-tool-vector-lasso
  const figmaCtx: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true }
  expect(resolveShortcut(key('q', { code: 'KeyQ' }), figmaCtx)?.command).toBe('set-tool-vector-lasso')

  // ShortcutReference in Sketch mode
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  shortcutPreference.setMode('follow-layout')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  requestShortcutReference(null)
  await act(async () => { root.render(<ShortcutReference />) })

  const openTab = async (name: string) => {
    const tab = [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(b => b.textContent?.includes(name))!
    expect(tab).toBeTruthy()
    await act(async () => { tab.click() })
  }

  await openTab('文件与窗口')
  const fileText = document.querySelector('.shortcut-reference-content')?.textContent ?? ''
  expect(fileText).not.toContain('打印')
  expect(fileText).toContain('⇧⌘O')

  await openTab('编辑与选区')
  const collapseRow = document.querySelector<HTMLElement>('[data-shortcut-command="collapse-layers"]')
  expect(collapseRow).not.toBeNull()
  expect(collapseRow!.textContent).not.toContain('⌥L')
  expect(collapseRow!.textContent).toContain('⌃⌘C')

  await openTab('视图')
  const viewText = document.querySelector('.shortcut-reference-content')?.textContent ?? ''
  expect(viewText).toContain('⌥⌘3')
  expect(viewText).toContain('⌘.')
  expect(viewText).toContain('⌘P')
  expect(viewText).toContain('⌃1')
  expect(viewText).toContain('⌃2')

  // CanvasContextMenu in Sketch mode never advertises ⌥ L for collapse-layers
  const doc = blank('Context 5155')
  const rect = node('rectangle', 0, 0, 40, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([rect.id])

  const menuHost = document.createElement('div')
  document.body.append(menuHost)
  const menuRoot = createRoot(menuHost)
  roots.push(menuRoot)
  await act(async () => {
    menuRoot.render(
      <CanvasContextMenu
        editor={editor}
        x={20}
        y={20}
        origin="layers"
        onClose={() => {}}
        onCollapseLayers={() => {}}
      />,
    )
  })
  const collapseBtn = document.querySelector<HTMLButtonElement>('[data-menu-command="collapse-layers"]')
  expect(collapseBtn).not.toBeNull()
  expect(collapseBtn!.textContent).not.toContain('⌥ L')
  expect(collapseBtn!.textContent).toContain('⌃⌘C')
})

// ---------------------------------------------------------------------------
// #5155 Part 5: Windows/Linux Sketch shortcut profile has zero collisions
// ---------------------------------------------------------------------------
test('#5155.5: Windows/Linux Sketch shortcut profile resolves boolean-subtract, sketch-transform, remove-auto-layout, kerning, and Move to Parent without collisions', () => {
  for (const platform of ['windows', 'linux'] as const) {
    const ctx: ShortcutContext = { profile: 'sketch-like', platform, uiMode: 'sketch', desktop: true }
    // Ctrl+Alt+S belongs to boolean-subtract; Reset Overrides uses Ctrl+Alt+Shift+R
    expect(resolveShortcut(key('s', { code: 'KeyS', ctrlKey: true, altKey: true }), ctx)?.command).toBe('boolean-subtract')
    expect(resolveShortcut(key('r', { code: 'KeyR', ctrlKey: true, altKey: true, shiftKey: true }), ctx)?.command).toBe('sketch-style-reset')
    // Ctrl+Alt+T / Ctrl+Alt+L stay sketch-transform / remove-auto-layout; kerning uses Shift
    expect(resolveShortcut(key('t', { code: 'KeyT', ctrlKey: true, altKey: true }), ctx)?.command).toBe('sketch-transform')
    expect(resolveShortcut(key('l', { code: 'KeyL', ctrlKey: true, altKey: true }), ctx)?.command).toBe('remove-auto-layout')
    expect(resolveShortcut(key('t', { code: 'KeyT', ctrlKey: true, altKey: true, shiftKey: true }), ctx)?.command).toBe('decrease-letter-spacing')
    expect(resolveShortcut(key('l', { code: 'KeyL', ctrlKey: true, altKey: true, shiftKey: true }), ctx)?.command).toBe('increase-letter-spacing')
    // Ctrl+Alt+Shift+ArrowUp belongs to Move to Parent; z-order uses brackets
    expect(resolveShortcut(key('ArrowUp', { code: 'ArrowUp', ctrlKey: true, altKey: true, shiftKey: true }), ctx)?.command).toBe('sketch-move-up')
    expect(resolveShortcut(key(']', { code: 'BracketRight', ctrlKey: true, altKey: true }), ctx)?.command).toBe('bring-to-front')
    // Eyedropper uses Shift+I (never Ctrl+C)
    expect(resolveShortcut(key('c', { code: 'KeyC', ctrlKey: true }), ctx)?.command).toBe('copy')
    expect(shortcutBindings(ctx).find(b => b.command === 'set-tool-eyedropper')?.combo).toBe('Shift+I')
  }
})

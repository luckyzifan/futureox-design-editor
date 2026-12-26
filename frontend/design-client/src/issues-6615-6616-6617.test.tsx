// @vitest-environment jsdom
// Focused regression tests for GitHub issues #6615, #6616, and #6617 in the client.
// Runs in Vitest/jsdom with synthetic events and mock desktop bridge (not real-GPU Windows Electron GUI acceptance).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Canvas } from './Canvas'
import { CanvasQuadTransform } from './CanvasQuadTransform'
import { PluginsSettingsPanel } from './PluginsSettingsPanel'
import { isSketchMoveFromAnywhereChord, rulersToggleEvent } from './canvas-workflow-shortcuts'
import type { DesktopBridge } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import { blank, defaultLayoutGrid, node } from './model'
import { declaredPluginEcosystem, pluginMatchesLayout } from './plugins/catalog'
import { cancelQuadTransform, requestQuadTransform } from './quad-transform-session'
import { shortcutPreference } from './shortcut-preference'
import {
  resolveShortcut,
  shortcutBindings,
  shortcutLabel,
  type ShortcutContext,
  type ShortcutKey,
} from './shortcut-profiles'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch ?? 0, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const originalPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
const originalMatchMedia = window.matchMedia
const originalResizeObserver = globalThis.ResizeObserver
const originalRAF = globalThis.requestAnimationFrame
const originalCAF = globalThis.cancelAnimationFrame
const originalScrollTo = HTMLElement.prototype.scrollTo
const originalSetPointerCapture = HTMLElement.prototype.setPointerCapture
const originalHasPointerCapture = HTMLElement.prototype.hasPointerCapture
const originalReleasePointerCapture = HTMLElement.prototype.releasePointerCapture
const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
const originalClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight')

let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function setPlatform(value: string) {
  Object.defineProperty(navigator, 'platform', { configurable: true, value })
}

function makeEditor(title = 'Issues 6615-6617'): Editor {
  const editor = new Editor(blank(title))
  editors.push(editor)
  return editor
}

function keyInput(key: string, code: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key,
    code,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    ...overrides,
  }
}

async function dispatchKey(target: EventTarget, key: string, code: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...init })
  await act(async () => {
    target.dispatchEvent(event)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  return event
}

function makeWinDesktopBridge(): DesktopBridge {
  return {
    version: 1,
    platform: 'win32',
    renderPolicy: { cpuOnly: true },
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    onMenuUpdated: () => () => {},
    setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
  } as unknown as DesktopBridge
}

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  setPlatform('Win32')
  window.matchMedia = (() => ({
    matches: false,
    media: '',
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  globalThis.requestAnimationFrame = (() => 1) as typeof requestAnimationFrame
  globalThis.cancelAnimationFrame = () => {}
  HTMLElement.prototype.scrollTo = () => {}
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.releasePointerCapture = () => {}
  Object.defineProperties(HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  mount?.remove()
  mount = undefined
  for (const editor of editors.splice(0)) {
    cancelQuadTransform(editor)
    editor.dispose()
  }
  interfacePreference.reset()
  shortcutPreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  if (originalPlatform) Object.defineProperty(navigator, 'platform', originalPlatform)
  else Reflect.deleteProperty(navigator, 'platform')
  window.matchMedia = originalMatchMedia
  globalThis.ResizeObserver = originalResizeObserver
  globalThis.requestAnimationFrame = originalRAF
  globalThis.cancelAnimationFrame = originalCAF
  HTMLElement.prototype.scrollTo = originalScrollTo
  HTMLElement.prototype.setPointerCapture = originalSetPointerCapture
  HTMLElement.prototype.hasPointerCapture = originalHasPointerCapture
  HTMLElement.prototype.releasePointerCapture = originalReleasePointerCapture
  if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth)
  if (originalClientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalClientHeight)
  vi.restoreAllMocks()
})

test('#6615 PluginsSettingsPanel filters by active uiMode, isolates same-ID toggles by grant, and unifies native ecosystem', async () => {
  const figmaGrant = '11111111-1111-4111-8111-111111116615'
  const sketchGrant = '22222222-2222-4222-8222-222222226615'
  const nativeGrant = '33333333-3333-4333-8333-333333336615'
  const nativeRecord = {
    grant: nativeGrant,
    id: 'com.vendor.native',
    name: 'Native Utility',
    displayName: 'Native Utility',
    native: true as const,
    manifestText: JSON.stringify({
      schema: 'futureox.native-plugin@1',
      id: 'com.vendor.native',
      name: 'Native Utility',
      version: '1.0.0',
      protocol: 2,
      executables: { [`${process.platform}-${process.arch}`]: 'bin/run' },
      permissions: ['notify'],
    }),
  }
  const figmaRecord = {
    grant: figmaGrant,
    id: 'com.vendor.tokens',
    name: 'Vendor Tokens (Figma)',
    displayName: 'Vendor Tokens (Figma)',
    manifestText: JSON.stringify({
      name: 'Vendor Tokens (Figma)',
      id: 'com.vendor.tokens',
      api: '1.0.0',
      main: 'code.js',
      editorType: ['figma'],
    }),
  }
  const sketchRecord = {
    grant: sketchGrant,
    id: 'com.vendor.tokens',
    name: 'Vendor Tokens (Sketch)',
    displayName: 'Vendor Tokens (Sketch)',
    manifestPath: 'Contents/Sketch/manifest.json',
    sketchFiles: ['run.js'],
    manifestText: JSON.stringify({
      name: 'Vendor Tokens (Sketch)',
      identifier: 'com.vendor.tokens',
      version: '1.0.0',
      commands: [{ name: 'Sync', identifier: 'sync', script: 'run.js', handler: 'onRun' }],
    }),
  }

  expect(declaredPluginEcosystem(nativeRecord)).toBe('native')
  expect(declaredPluginEcosystem(figmaRecord)).toBe('figma')
  expect(declaredPluginEcosystem(sketchRecord)).toBe('sketch')
  expect(pluginMatchesLayout(nativeRecord, 'figma')).toBe(true)
  expect(pluginMatchesLayout(nativeRecord, 'sketch')).toBe(true)
  expect(pluginMatchesLayout(figmaRecord, 'sketch')).toBe(false)
  expect(pluginMatchesLayout(sketchRecord, 'figma')).toBe(false)

  const toggled: Array<{ grant: string; enabled: boolean }> = []
  ;(window as { coreDesktop?: DesktopBridge }).coreDesktop = {
    ...makeWinDesktopBridge(),
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [figmaRecord, sketchRecord, nativeRecord] }),
      setEnabled: async (request: { grant: string; enabled: boolean }) => {
        toggled.push(request)
        return { status: 'ok' as const, disabled: !request.enabled }
      },
      onChanged: () => () => {},
    },
  } as unknown as DesktopBridge

  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const editor = makeEditor('Settings isolation')
  await act(async () => { root?.render(<PluginsSettingsPanel editor={editor} />) })
  await vi.waitFor(() => {
    expect(document.querySelectorAll('.plugins-settings-row').length).toBe(2)
  })
  const sketchTexts = [...document.querySelectorAll('.plugins-settings-row')].map(el => el.textContent ?? '')
  expect(sketchTexts.some(text => text.includes('Vendor Tokens (Sketch)'))).toBe(true)
  expect(sketchTexts.some(text => text.includes('Native Utility'))).toBe(true)
  expect(sketchTexts.some(text => text.includes('Vendor Tokens (Figma)'))).toBe(false)

  // Disable Sketch plugin — must target sketchGrant only.
  const sketchCheckbox = document.querySelector<HTMLInputElement>('[data-testid="plugin-settings-enabled-com.vendor.tokens"]')
  expect(sketchCheckbox?.checked).toBe(true)
  await act(async () => { sketchCheckbox?.click() })
  expect(toggled).toEqual([{ grant: sketchGrant, enabled: false }])
  expect(sketchCheckbox?.checked).toBe(false)

  // Switch to Figma layout — same-ID Figma plugin must appear and remain enabled.
  await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
  const figmaTexts = [...document.querySelectorAll('.plugins-settings-row')].map(el => el.textContent ?? '')
  expect(figmaTexts.some(text => text.includes('Vendor Tokens (Figma)'))).toBe(true)
  expect(figmaTexts.some(text => text.includes('Native Utility'))).toBe(true)
  expect(figmaTexts.some(text => text.includes('Vendor Tokens (Sketch)'))).toBe(false)
  const figmaCheckbox = document.querySelector<HTMLInputElement>('[data-testid="plugin-settings-enabled-com.vendor.tokens"]')
  expect(figmaCheckbox?.checked).toBe(true)
})

test('#6616 Windows desktop shell mounts AppMenuBar in both Figma and Sketch layouts', async () => {
  ;(window as { coreDesktop?: DesktopBridge }).coreDesktop = makeWinDesktopBridge()
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  shortcutPreference.set('figma-like')
  await act(async () => {
    root?.render(<App />)
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Continue editing') || btn.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  if (resume) await act(async () => { resume.click() })

  const shell = document.querySelector<HTMLElement>('.editor-shell')
  expect(shell?.getAttribute('data-app-menu')).toBe('true')
  const figmaTriggers = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="app-menu-bar"] .app-menu-trigger')].map(b => b.textContent)
  expect(figmaTriggers).toEqual(['File', 'Edit', 'View', 'Object', 'Text', 'Arrange', 'Vector', 'Plugins', 'Widgets', 'Automation', 'Help'])

  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  const sketchTriggers = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="app-menu-bar"] .app-menu-trigger')].map(b => b.textContent)
  expect(sketchTriggers).toEqual(['File', 'Edit', 'Insert', 'Layer', 'Text', 'Prototype', 'Arrange', 'Plugins', 'View', 'Help'])
})

test('#6616 CanvasQuadTransform adapts modifier hint to Ctrl on Windows and ⌘ on macOS', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  const editor = makeEditor('Quad transform')
  const rect = node('rectangle', 40, 40, 120, 80)
  editor.state.doc.nodes[rect.id] = rect
  editor.state.doc.pages[0].children = [rect.id]
  editor.select([rect.id])
  expect(requestQuadTransform(editor)).toBe(true)

  setPlatform('Win32')
  await act(async () => { root?.render(<CanvasQuadTransform editor={editor} view={{ x: 0, y: 0, zoom: 1 }} />) })
  for (const modifiers of [{metaKey:true}, {ctrlKey:true}, {altKey:true}]) {
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles:true, ...modifiers })) })
    expect(document.querySelector('[data-testid="quad-transform-overlay"]')).toBeTruthy()
  }
  expect(document.querySelector('[data-testid="quad-transform-outline"]')?.getAttribute('stroke')).toBe('#595bff')
  const winHint = document.querySelector('[data-testid="quad-transform-overlay"] text')?.textContent ?? ''
  expect(winHint).toContain('Ctrl')
  expect(winHint).not.toContain('⌘')

  setPlatform('MacIntel')
  await act(async () => { root?.render(<CanvasQuadTransform editor={editor} view={{ x: 0, y: 0, zoom: 1 }} />) })
  const macHint = document.querySelector('[data-testid="quad-transform-overlay"] text')?.textContent ?? ''
  expect(macHint).toContain('⌘')
})

test('#6616 Windows/Linux Sketch supports Ctrl+Alt moveFromAnywhere (rejecting AltGraph) without Alt-duplicating', async () => {
  expect(isSketchMoveFromAnywhereChord({ ctrlKey: true, altKey: true, metaKey: false }, 'windows')).toBe(true)
  expect(isSketchMoveFromAnywhereChord({ ctrlKey: true, altKey: true, metaKey: false }, 'linux')).toBe(true)
  expect(isSketchMoveFromAnywhereChord({ ctrlKey: true, altKey: true, metaKey: false, getModifierState: k => k === 'AltGraph' }, 'windows')).toBe(false)
  expect(isSketchMoveFromAnywhereChord({ ctrlKey: false, altKey: true, metaKey: true }, 'windows')).toBe(false)
  expect(isSketchMoveFromAnywhereChord({ ctrlKey: false, altKey: true, metaKey: true }, 'mac')).toBe(true)
  expect(isSketchMoveFromAnywhereChord({ ctrlKey: true, altKey: true, metaKey: false }, 'mac')).toBe(false)

  setPlatform('Win32')
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  shortcutPreference.set('sketch-like')
  const editor = makeEditor('Move from anywhere')
  const doc = blank('Move from anywhere')
  const rect = node('rectangle', 50, 50, 80, 60)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
  editor.select([rect.id])

  await act(async () => {
    root?.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
  expect(canvas).not.toBeNull()

  // Pointer down outside the rectangle at (300, 300) with Ctrl+Alt, drag by (+40, +25).
  const pointer = (type: string, init: MouseEventInit) => Object.assign(
    new MouseEvent(type, { bubbles: true, cancelable: true, ...init }),
    { pointerId: 1, isPrimary: true, pointerType: 'mouse' },
  )
  await act(async () => {
    canvas?.dispatchEvent(pointer('pointerdown', { button: 0, clientX: 300, clientY: 300, ctrlKey: true, altKey: true }))
  })
  await act(async () => {
    canvas?.dispatchEvent(pointer('pointermove', { buttons: 1, clientX: 340, clientY: 325, ctrlKey: true, altKey: true }))
  })
  await act(async () => {
    canvas?.dispatchEvent(pointer('pointerup', { button: 0, clientX: 340, clientY: 325, ctrlKey: true, altKey: true }))
  })

  expect(Object.keys(editor.state.doc.nodes).length).toBe(1)
  expect(editor.state.doc.nodes[rect.id].transform[4]).toBe(90)
  expect(editor.state.doc.nodes[rect.id].transform[5]).toBe(75)
})

test('#6617 Windows Sketch Ctrl+L adds Stack Layout, Alt+L toggles layout guides, Ctrl+M/Alt+M and Alt+R/Alt+Shift+R route cleanly', async () => {
  ;(window as { coreDesktop?: DesktopBridge }).coreDesktop = makeWinDesktopBridge()
  setPlatform('Win32')
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  shortcutPreference.set('sketch-like')
  const editor = makeEditor('Win32 Sketch Canvas Shortcuts')
  const doc = blank('Win32 Sketch Canvas Shortcuts')
  doc.schemaVersion = 12
  const frame = node('frame', 20, 20, 400, 300)
  frame.layoutGrid = defaultLayoutGrid()
  const boxA = node('rectangle', 40, 40, 80, 60)
  const boxB = node('rectangle', 160, 40, 80, 60)
  doc.nodes = { [frame.id]: frame, [boxA.id]: boxA, [boxB.id]: boxB }
  doc.pages[0].children = [frame.id, boxA.id, boxB.id]
  editor.load(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select', showOverview: false, rulers: false })

  await act(async () => {
    root?.render(<Canvas editor={editor} />)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')
  expect(canvas).not.toBeNull()
  canvas?.focus()

  // 1. Ctrl+L on multi-selection executes auto-layout (creates Stack container), NOT layout guides.
  await act(async () => { editor.select([boxA.id, boxB.id]) })
  const countBefore = Object.keys(editor.state.doc.nodes).length
  const layoutBefore = editor.state.showAuthoredLayout
  await dispatchKey(canvas!, 'l', 'KeyL', { ctrlKey: true })
  expect(Object.keys(editor.state.doc.nodes).length).toBe(countBefore + 1)
  expect(editor.state.showAuthoredLayout).toBe(layoutBefore)

  // 2. Alt+L toggles Sketch layout guides.
  await dispatchKey(canvas!, 'l', 'KeyL', { altKey: true })
  expect(editor.state.showAuthoredLayout).not.toBe(layoutBefore)

  // 3. Ctrl+M does NOT toggle overview; Alt+M DOES toggle overview.
  expect(editor.state.showOverview).toBe(false)
  await dispatchKey(canvas!, 'm', 'KeyM', { ctrlKey: true })
  expect(editor.state.showOverview).toBe(false)
  await dispatchKey(canvas!, 'm', 'KeyM', { altKey: true })
  expect(editor.state.showOverview).toBe(true)

  // 4. Alt+R toggles rulers (and does NOT open rotation origin); Alt+Shift+R opens rotation origin.
  await act(async () => { editor.select([frame.id]) })
  const winSketchCtx = { profile: 'sketch-like' as const, platform: 'windows' as const }
  expect(rulersToggleEvent(keyInput('r', 'KeyR', { altKey: true }), winSketchCtx)).toBe(true)
  expect(rulersToggleEvent(keyInput('r', 'KeyR', { altKey: true, getModifierState: k => k === 'AltGraph' }), winSketchCtx)).toBe(false)
  expect(editor.state.rulers).toBe(false)
  await dispatchKey(canvas!, 'r', 'KeyR', { altKey: true })
  expect(editor.state.rulers).toBe(true)
  expect(document.querySelector('[data-testid="rotation-origin"]')).toBeNull()

  await dispatchKey(canvas!, 'R', 'KeyR', { altKey: true, shiftKey: true })
  expect(editor.state.rulers).toBe(true)
  expect(document.querySelector('[data-testid="rotation-origin"]')).not.toBeNull()
})

test('#6617 zero shortcut collisions across full platform/uiMode/profile matrix and Figma Mod+Shift+\\ toggles left sidebar', async () => {
  // Full 12-way collision audit.
  for (const platform of ['mac', 'windows', 'linux'] as const) {
    for (const uiMode of ['figma', 'sketch'] as const) {
      for (const profile of ['figma-like', 'sketch-like'] as const) {
        const context: ShortcutContext = { profile, platform, uiMode, desktop: true, profileExplicit: true }
        const seen = new Map<string, string>()
        for (const binding of shortcutBindings(context)) {
          expect(seen.has(binding.combo), `collision in ${platform}/${uiMode}/${profile}: ${binding.combo} (${seen.get(binding.combo)} vs ${binding.command})`).toBe(false)
          seen.set(binding.combo, binding.command)
        }
      }
    }
  }

  // Distinct Windows/Linux Sketch chords for Show Prototyping vs Run Last Plugin.
  for (const platform of ['windows', 'linux'] as const) {
    const sketch: ShortcutContext = { profile: 'sketch-like', platform, uiMode: 'sketch', desktop: true }
    expect(resolveShortcut(keyInput('p', 'KeyP', { ctrlKey: true, altKey: true }), sketch)?.command).toBe('sketch-show-prototyping')
    expect(resolveShortcut(keyInput('L', 'KeyL', { altKey: true, shiftKey: true }), sketch)?.command).toBe('sketch-run-last-plugin')
    expect(shortcutLabel('sketch-run-last-plugin', sketch)).toBe('Alt+Shift+L')
  }

  // Official Figma Mod+Shift+\ maps to toggle-left-sidebar on mac/windows/linux.
  for (const [platform, init] of [
    ['windows', { ctrlKey: true, shiftKey: true }],
    ['linux', { ctrlKey: true, shiftKey: true }],
    ['mac', { metaKey: true, shiftKey: true }],
  ] as const) {
    const figma: ShortcutContext = { profile: 'figma-like', platform, uiMode: 'figma', desktop: true }
    expect(resolveShortcut(keyInput('|', 'Backslash', init), figma)?.command).toBe('toggle-left-sidebar')
    expect(resolveShortcut(keyInput('|', 'Backslash', { shiftKey: true }), figma)?.command).toBe('minimize-ui')
  }

  // Mounted Figma App toggles left sidebar (chrome-hide-layers) on Ctrl+Shift+\ on Windows.
  setPlatform('Win32')
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  shortcutPreference.set('figma-like')
  await act(async () => {
    root?.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes('Continue editing') || btn.textContent?.includes('继续编辑'))
  if (resume) await act(async () => { resume.click() })

  const shell = document.querySelector<HTMLElement>('.editor-shell')
  expect(shell, document.body.innerHTML.slice(0, 200)).not.toBeNull()
  expect(shell?.classList.contains('chrome-hide-layers')).toBe(false)
  expect(shell?.classList.contains('chrome-minimized')).toBe(false)

  await dispatchKey(window, '|', 'Backslash', { ctrlKey: true, shiftKey: true })
  expect(shell?.classList.contains('chrome-hide-layers')).toBe(true)
  expect(shell?.classList.contains('chrome-minimized')).toBe(false)

  await dispatchKey(window, '|', 'Backslash', { ctrlKey: true, shiftKey: true })
  expect(shell?.classList.contains('chrome-hide-layers')).toBe(false)
})

// jsdom + React component contracts for #5258. No real Electron/GPU window claim.
import { readFileSync } from 'node:fs'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installDom } from './test-dom'
import type { DesktopBridge } from './desktop'
import { useDesktopInterfaceSync } from './desktop-interface-sync'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference, shortcutOverridesForProfile, useInterfacePreferences } from './interface-preference'
import { useLayoutTransition } from './layout-transition'
import { blank } from './model'
import { shortcutPreference, useShortcutProfile } from './shortcut-preference'
import { UiModeSwitch } from './UiModeSwitch'
import { useBodyWorkspaceState } from './workspace-body-state'

let dom: any, root: Root, host: HTMLElement, editor: Editor
let renders = 0

beforeEach(async () => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'Element', 'Node', 'Event', 'KeyboardEvent', 'localStorage', 'getComputedStyle',
  ])
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('matchMedia', dom.window.matchMedia)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN', reducedMotion: false })
  shortcutPreference.reset()
  editor = new Editor(blank('Layout switch 5258'))
  host = document.createElement('div')
  document.body.append(host)
  root = (await import('react-dom/client')).createRoot(host)
  renders = 0
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  shortcutPreference.reset()
  document.body.replaceChildren()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function LayoutHarness() {
  const { uiMode } = useInterfacePreferences()
  const profile = useShortcutProfile()
  useLayoutTransition(uiMode)
  useBodyWorkspaceState({ uiMode, insetWindowControls: false, colorPicking: false })
  renders++
  return <div className="editor-shell" data-ui-mode={uiMode} data-profile={profile}>
    {uiMode === 'sketch'
      ? <div key="sketch-switch" className="sketch-workspace-switch"><UiModeSwitch /></div>
      : <div key="figma-switch" className="header-right"><span>status</span><UiModeSwitch /></div>}
  </div>
}

test('#5258 layout switch renders once, restores focus across remount, and transitions only without reduced motion', async () => {
  await act(async () => root.render(<LayoutHarness />))
  expect(document.querySelector('.editor-shell')?.getAttribute('data-ui-mode')).toBe('figma')
  expect(document.body.dataset.uiMode).toBe('figma')
  expect(document.documentElement.dataset.uiMode).toBe('figma')
  renders = 0
  const oldSketch = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(button => button.textContent === 'Sketch')!
  oldSketch.focus()
  expect(document.activeElement).toBe(oldSketch)
  await act(async () => oldSketch.click())
  expect(renders).toBe(1)
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(shortcutPreference.getSnapshot()).toBe('sketch-like')
  expect(document.querySelector('.editor-shell')?.getAttribute('data-ui-mode')).toBe('sketch')
  expect(document.body.dataset.uiMode).toBe('sketch')
  expect(document.documentElement.dataset.uiMode).toBe('sketch')
  const newSketch = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(button => button.textContent === 'Sketch')!
  expect(newSketch).not.toBe(oldSketch)
  expect(document.activeElement).toBe(newSketch)
  expect(newSketch.getAttribute('aria-pressed')).toBe('true')
  expect(document.querySelector('.editor-shell')?.getAttribute('data-layout-transition')).toBe('sketch')

  await act(async () => { interfacePreference.set({ reducedMotion: true }) })
  const figma = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(button => button.textContent === 'Figma')!
  figma.focus()
  await act(async () => figma.click())
  expect(interfacePreference.getSnapshot().uiMode).toBe('figma')
  expect(document.body.dataset.uiMode).toBe('figma')
  expect(document.documentElement.dataset.uiMode).toBe('figma')
  expect(document.querySelector('.editor-shell')?.hasAttribute('data-layout-transition')).toBe(false)
  const newFigma = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(button => button.textContent === 'Figma')!
  expect(document.activeElement).toBe(newFigma)
})

test('#5258 keyboard layout switch from a focused switch button keeps focus on the new mode button', async () => {
  await act(async () => root.render(<LayoutHarness />))
  const figma = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(button => button.textContent === 'Figma')!
  figma.focus()
  await act(async () => { applyInterfaceLayout('sketch') })
  const sketch = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(button => button.textContent === 'Sketch')!
  expect(document.activeElement).toBe(sketch)
})

function SyncHarness({ desktop, enabled = true }: { desktop: DesktopBridge; enabled?: boolean }) {
  const { locale, uiMode, figmaComments, figmaAnnotations, figmaMaskOutlines, figmaFrameOutlines, figmaShowSlices, shortcutOverrides } = useInterfacePreferences()
  const profile = useShortcutProfile()
  renders++
  useDesktopInterfaceSync({
    desktop, enabled, editor, uiMode, locale,
    sketchOutlines: true, sketchHighlights: true, sketchGuides: true, sketchComments: true, sketchResolved: false,
    sketchPrototyping: false, sketchCommandBar: 'Mod+K', sketchFrameOrder: 'ltr', sketchPause: null,
    librarySwap: 'none', libraryEdit: 'none', shortcutOverrides: shortcutOverridesForProfile(shortcutOverrides, profile),
    snapPixels: true, grid: false, rulers: false, showOverview: false, pixelPreview: false,
    pixelGrid: true, showAuthoredLayout: false, outlines: false, doc: editor.state.doc, selection: [],
    figmaComments, figmaAnnotations, figmaMaskOutlines, figmaFrameOutlines, figmaShowSlices,
  })
  return <div className="editor-shell" data-ui-mode={uiMode} data-profile={profile}><UiModeSwitch /></div>
}

test('#5258 a mode switch sends one consolidated IPC payload instead of four menu updates', async () => {
  const setInterfaceMode = vi.fn(async (..._args: unknown[]) => ({ status: 'ok' as const }))
  const setEditHistory = vi.fn(async (..._args: unknown[]) => ({ status: 'ok' as const }))
  const setSketchViewOptions = vi.fn(async (..._args: unknown[]) => ({ status: 'ok' as const }))
  const setSketchSmartLayoutPause = vi.fn(async (..._args: unknown[]) => ({ status: 'ok' as const }))
  const setFigmaReviewVisibility = vi.fn(async (..._args: unknown[]) => ({ status: 'ok' as const }))
  const setFigmaViewOptions = vi.fn(async (..._args: unknown[]) => ({ status: 'ok' as const }))
  const desktop = {
    version: 1, platform: 'darwin', renderPolicy: { cpuOnly: true },
    setInterfaceMode, setEditHistory, setSketchViewOptions, setSketchSmartLayoutPause,
    setFigmaReviewVisibility, setFigmaViewOptions,
  } as unknown as DesktopBridge
  await act(async () => root.render(<SyncHarness desktop={desktop} />))
  expect(setInterfaceMode).toHaveBeenCalledWith('figma')
  expect(setFigmaViewOptions).toHaveBeenCalledOnce()
  expect(setFigmaReviewVisibility).toHaveBeenCalledOnce()
  for (const method of [setInterfaceMode, setEditHistory, setSketchViewOptions,
    setSketchSmartLayoutPause, setFigmaReviewVisibility, setFigmaViewOptions]) method.mockClear()
  renders = 0
  const sketch = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(button => button.textContent === 'Sketch')!
  await act(async () => sketch.click())
  expect(renders).toBe(1)
  expect(setInterfaceMode).toHaveBeenCalledOnce()
  const [mode, state] = setInterfaceMode.mock.calls[0] as [string, Record<string, unknown>]
  expect(mode).toBe('sketch')
  expect(state).toMatchObject({
    sketchPause: null,
    sketchView: { commandBar: 'Mod+K', selection: true, layout: false },
    figmaView: { pixelGrid: true, layoutGrids: false, rulers: false, outlines: false, pixelPreview: false },
    figmaReview: { comments: true, annotations: true, maskOutlines: false, frameOutlines: false, showSlices: true },
    editHistory: { canUndo: false, canRedo: false },
    shortcutOverrides: {},
  })
  expect(setEditHistory).not.toHaveBeenCalled()
  expect(setSketchViewOptions).not.toHaveBeenCalled()
  expect(setSketchSmartLayoutPause).not.toHaveBeenCalled()
  expect(setFigmaReviewVisibility).not.toHaveBeenCalled()
  expect(setFigmaViewOptions).not.toHaveBeenCalled()
})

test('#5258 styles expose the controlled transition, reduced-motion opt-out, and body-scoped select menus', () => {
  const chrome = readFileSync(new URL('./chrome-polish.css', import.meta.url), 'utf8')
  expect(chrome).toContain('@keyframes layout-switch-enter')
  expect(chrome).toContain('.editor-shell[data-layout-transition]')
  expect(chrome).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*data-layout-transition[\s\S]*animation: none/)
  expect(chrome).toMatch(/html\[data-reduced-motion="true"\] \.editor-shell\[data-layout-transition\][\s\S]*animation: none/)
  const modals = readFileSync(new URL('./modal-system.css', import.meta.url), 'utf8')
  expect(modals).toMatch(/body\[data-ui-mode="figma"\] :is\([\s\S]*?\.menu-select-menu,\s*\.app-select-menu/)
  expect(modals).toMatch(/:root:not\(\[data-sketch-appearance="dark"\]\) body\[data-ui-mode="sketch"\] :is\([\s\S]*?\.menu-select-menu,\s*\.app-select-menu/)
  expect(modals).toMatch(/:root\[data-sketch-appearance="dark"\] body\[data-ui-mode="sketch"\] :is\([\s\S]*?\.menu-select-menu,\s*\.app-select-menu/)
  const sketch = readFileSync(new URL('./sketch-workspace.css', import.meta.url), 'utf8')
  expect(sketch).toMatch(/\.editor-shell\[data-ui-mode="sketch"\] \.app-menu-bar \{[\s\S]*?--chrome-surface: var\(--editor-chrome-fill\)/)
  expect(sketch).toMatch(/:root\[data-sketch-appearance="dark"\] \.editor-shell\[data-ui-mode="sketch"\] \.app-menu-bar \{[\s\S]*?--chrome-surface: var\(--sketch-panel\)/)
})
test('#5359 layout transition avoids transform and retags the persistent shell on rapid switches', async () => {
  const chrome = readFileSync(new URL('./chrome-polish.css', import.meta.url), 'utf8')
  const keyframes = [...chrome.matchAll(/@keyframes layout-switch-enter(?:-sketch)?\s*\{([\s\S]*?)\n\}/g)]
  expect(keyframes).toHaveLength(2)
  for (const [, body] of keyframes) expect(body).not.toMatch(/\btransform\b/)
  expect(chrome).toMatch(/\[data-layout-transition="sketch"\][\s\S]*?animation-name:\s*layout-switch-enter-sketch/)

  await act(async () => root.render(<LayoutHarness />))
  const shell = document.querySelector('.editor-shell')
  await act(async () => applyInterfaceLayout('sketch'))
  expect(shell?.getAttribute('data-layout-transition')).toBe('sketch')
  await act(async () => applyInterfaceLayout('figma'))
  expect(shell?.getAttribute('data-layout-transition')).toBe('figma')
  await act(async () => applyInterfaceLayout('sketch'))
  expect(shell?.getAttribute('data-layout-transition')).toBe('sketch')
})

test('#5359 layout switch from a non-switcher shell control hands focus to the new layout switch', async () => {
  function ToolbarHarness() {
    const { uiMode } = useInterfacePreferences()
    useLayoutTransition(uiMode)
    return <div className="editor-shell" data-ui-mode={uiMode}>
      {uiMode === 'figma'
        ? <div className="floating-toolbar"><button type="button">Tool</button></div>
        : <div className="sketch-window-tools"><button type="button">Sketch tool</button></div>}
      <div key={uiMode} className="header-right"><UiModeSwitch /></div>
    </div>
  }
  await act(async () => root.render(<ToolbarHarness />))
  const tool = document.querySelector<HTMLButtonElement>('.floating-toolbar button')
  expect(tool).not.toBeNull()
  tool?.focus()
  expect(document.activeElement).toBe(tool)
  await act(async () => applyInterfaceLayout('sketch'))
  expect(document.activeElement).not.toBe(document.body)
  const sketch = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(button => button.textContent === 'Sketch')
  expect(document.activeElement).toBe(sketch)
})

test('#5359 disabled interface sync stops hidden App menu writes and re-enables with full state', async () => {
  const ok = async (..._args: unknown[]) => ({ status: 'ok' as const })
  const setInterfaceMode = vi.fn(ok), setShortcutProfile = vi.fn(ok), setEditHistory = vi.fn(ok)
  const setSketchViewOptions = vi.fn(ok), setSketchSmartLayoutPause = vi.fn(ok)
  const setFigmaReviewVisibility = vi.fn(ok), setFigmaViewOptions = vi.fn(ok)
  const desktop = {
    version: 1, platform: 'darwin', renderPolicy: { cpuOnly: true },
    setInterfaceMode, setShortcutProfile, setEditHistory, setSketchViewOptions, setSketchSmartLayoutPause,
    setFigmaReviewVisibility, setFigmaViewOptions,
  } as unknown as DesktopBridge
  await act(async () => root.render(<SyncHarness desktop={desktop} />))
  expect(setInterfaceMode).toHaveBeenCalledOnce()
  for (const spy of [setInterfaceMode, setShortcutProfile, setEditHistory, setSketchViewOptions, setSketchSmartLayoutPause, setFigmaReviewVisibility, setFigmaViewOptions]) spy.mockClear()

  await act(async () => root.render(<SyncHarness desktop={desktop} enabled={false} />))
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(setInterfaceMode).not.toHaveBeenCalled()
  expect(setFigmaViewOptions).not.toHaveBeenCalled()
  expect(setSketchViewOptions).not.toHaveBeenCalled()
  expect(setEditHistory).not.toHaveBeenCalled()

  await act(async () => root.render(<SyncHarness desktop={desktop} enabled />))
  expect(setInterfaceMode).toHaveBeenCalledOnce()
  expect(setInterfaceMode.mock.calls[0]?.[0]).toBe('sketch')
  expect(setEditHistory).toHaveBeenCalledOnce()
  expect(setSketchViewOptions).toHaveBeenCalledOnce()
})

test('#6104 mode switch carries destination shortcutOverrides in the atomic interface payload', async () => {
  const setInterfaceMode = vi.fn(async (..._args: unknown[]) => ({ status: 'ok' as const }))
  const desktop = {
    version: 1, platform: 'darwin', renderPolicy: { cpuOnly: true },
    setInterfaceMode,
  } as unknown as DesktopBridge
  interfacePreference.set({ shortcutOverrides: { figma: {}, sketch: { rename: 'Mod+Alt+R' } } })
  await act(async () => root.render(<SyncHarness desktop={desktop} />))
  expect(setInterfaceMode).toHaveBeenCalledWith('figma')
  setInterfaceMode.mockClear()
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  const [mode, state] = setInterfaceMode.mock.calls[0] as [string, Record<string, unknown>]
  expect(mode).toBe('sketch')
  expect(state.shortcutOverrides).toEqual({ rename: 'Mod+Alt+R' })
  expect(state.shortcutProfile).toBe('sketch-like')
})

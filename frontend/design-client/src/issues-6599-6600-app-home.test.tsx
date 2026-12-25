// Mounted App regression tests for #6599 and #6600 (ColorEditSession layout switch & Return Home,
// Home modal/popover isolation, OPEN_PANEL_EVENT Home gate, and QuadTransform Home cleanup).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { ColorEditSession } from './color-edit-session'
import { OPEN_PANEL_EVENT } from './command-search-copy'
import { Editor } from './engine'
import { applyInterfaceLayout } from './interface-layout'
import { interfacePreference } from './interface-preference'
import { closeLayerFind, layerFindSnapshot, requestLayerFind } from './layer-find-session'
import * as localStore from './local-store'
import { blank, node, paint } from './model'
import { cancelQuadTransform, quadTransformSnapshot, requestQuadTransform } from './quad-transform-session'
import { shortcutPreference } from './shortcut-preference'
import * as startupPreview from './startup-preview'
import { installDom, installTestGlobals } from './test-dom'

const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom(['window', 'document', 'navigator'], '<!doctype html><html><body></body></html>')
})
bootstrap.window.close()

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

let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
let editor: Editor | undefined

beforeEach(() => {
  dom = installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'FocusEvent', 'CustomEvent', 'localStorage', 'SVGElement',
  ], '<!doctype html><html><body></body></html>', 'https://design.invalid/')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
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
  const originalSet = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return originalSet.call(this, patch)
  })
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  applyInterfaceLayout('figma')
  closeLayerFind(false)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  if (editor && quadTransformSnapshot()) cancelQuadTransform(editor)
  closeLayerFind(false)
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  shortcutPreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const findButton = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent?.includes(text))

async function mountOnCanvas() {
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resumeBtn = findButton('继续编辑')
  expect(resumeBtn).toBeDefined()
  await act(async () => {
    resumeBtn?.click()
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  expect(document.querySelector('.local-home')).toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
  expect(editor).toBeDefined()
  return editor as Editor
}

async function clickReturnHomeViaFileMenu() {
  const trigger = document.querySelector<HTMLButtonElement>('button.brand[aria-haspopup="menu"]')
  expect(trigger).not.toBeNull()
  await act(async () => {
    trigger?.click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  const homeBtn = findButton('本机首页')
  expect(homeBtn).toBeDefined()
  await act(async () => {
    homeBtn?.click()
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
}

test('#6599 mounted App: Figma↔Sketch switch commits valid ColorEditSession and Return Home works with clean or dirty ColorEditSession', async () => {
  const ed = await mountOnCanvas()
  const doc = blank('App color test')
  const rect = node('rectangle', 20, 20, 120, 80)
  rect.fills = [paint('#818cf8')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  await act(async () => {
    ed.load(doc)
    ed.select([rect.id])
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })

  const target = { kind: 'solid-fill' as const, nodeId: rect.id, fillId: rect.fills[0].id, fillIndex: 0 }

  // 1. Valid dirty ColorEditSession + Figma -> Sketch layout switch commits #00ff00 (never rolls back).
  let dirtySession: ColorEditSession | null = null
  await act(async () => {
    dirtySession = ColorEditSession.open(ed, target)
    expect(dirtySession).not.toBeNull()
    expect(dirtySession?.update({ color: '#00ff00' })).toBe('preview')
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  // UiModeSwitch button must not be disabled just because a ColorEditSession is open.
  const sketchBtn = [...document.querySelectorAll<HTMLButtonElement>('.ui-mode-switch button')].find(b => b.textContent === 'Sketch')
  expect(sketchBtn).toBeDefined()
  expect(sketchBtn?.disabled).toBe(false)
  await act(async () => {
    sketchBtn?.click()
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(ed.state.doc.nodes[rect.id].fills[0].color).toBe('#00ff00')
  expect(ed.interactionActive).toBe(false)

  // 2. Clean (unmodified) open ColorEditSession must NOT deadlock Return Home.
  let cleanSession: ColorEditSession | null = null
  await act(async () => {
    cleanSession = ColorEditSession.open(ed, target)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(cleanSession).not.toBeNull()
  expect(ed.interactionActive).toBe(true)
  expect((cleanSession as ColorEditSession | null)?.dirty).toBe(false)
  await clickReturnHomeViaFileMenu()
  expect(document.querySelector('.local-home')).not.toBeNull()
  expect(ed.propertyPreviewActive).toBe(false)
  expect(ed.interactionActive).toBe(false)

  // Resume canvas and verify dirty valid ColorEditSession commits and enters Home.
  await act(async () => {
    findButton('继续编辑')?.click()
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  expect(document.querySelector('.local-home')).toBeNull()
  await act(async () => {
    const dirtyHomeSession = ColorEditSession.open(ed, target)
    expect(dirtyHomeSession?.update({ color: '#11aacc' })).toBe('preview')
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  await clickReturnHomeViaFileMenu()
  expect(document.querySelector('.local-home')).not.toBeNull()
  expect(ed.state.doc.nodes[rect.id].fills[0].color).toBe('#11aacc')

  // Invalid ColorEditSession blocks Return Home with notification and keeps draft intact.
  await act(async () => {
    findButton('继续编辑')?.click()
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  let invalidSession: ColorEditSession | null = null
  await act(async () => {
    invalidSession = ColorEditSession.open(ed, target)
    expect(invalidSession?.update({ color: '#invalid' })).toBe('blocked')
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  // Even clicking file menu trigger with an invalid draft fails closed instead of silently deadlocking.
  const trigger = document.querySelector<HTMLButtonElement>('button.brand[aria-haspopup="menu"]')
  await act(async () => {
    trigger?.click()
    for (let i = 0; i < 8; i++) await Promise.resolve()
  })
  expect(document.querySelector('.local-home')).toBeNull()
  expect(ed.propertyPreviewActive).toBe(true)
  expect(ed.state.message).toBeTruthy()
  await act(async () => { invalidSession?.cancel() })
})

test('#6600 mounted App: Return Home closes QuadTransform, LayerFind, and canvas dialogs, and OPEN_PANEL_EVENT is gated on Home', async () => {
  const ed = await mountOnCanvas()
  const doc = blank('App home isolation')
  const rect = node('rectangle', 20, 20, 120, 80)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  await act(async () => {
    applyInterfaceLayout('sketch')
    ed.load(doc)
    ed.select([rect.id])
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })

  // Open QuadTransform (before first drag), LayerFind, and a canvas panel via OPEN_PANEL_EVENT.
  await act(async () => {
    expect(requestQuadTransform(ed)).toBe(true)
    requestLayerFind(null)
    window.dispatchEvent(new dom.window.CustomEvent(OPEN_PANEL_EVENT, { detail: { panel: 'export' } }))
    window.dispatchEvent(new dom.window.CustomEvent(OPEN_PANEL_EVENT, { detail: { panel: 'history' } }))
    window.dispatchEvent(new dom.window.CustomEvent(OPEN_PANEL_EVENT, { detail: { panel: 'variables' } }))
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  expect(quadTransformSnapshot()).not.toBeNull()
  expect(layerFindSnapshot()).toBeGreaterThan(0)

  // Return Home must dismiss QuadTransform, LayerFind, and every canvas dialog.
  await clickReturnHomeViaFileMenu()
  expect(document.querySelector('.local-home')).not.toBeNull()
  expect(quadTransformSnapshot()).toBeNull()
  expect(layerFindSnapshot()).toBe(0)
  expect(document.querySelector('.export-panel, .workspace-library, .design-tools-dialog, .color-panel')).toBeNull()

  // While on Home, OPEN_PANEL_EVENT must be ignored and must not leak canvas dialogs over Home.
  await act(async () => {
    window.dispatchEvent(new dom.window.CustomEvent(OPEN_PANEL_EVENT, { detail: { panel: 'export' } }))
    window.dispatchEvent(new dom.window.CustomEvent(OPEN_PANEL_EVENT, { detail: { panel: 'history' } }))
    window.dispatchEvent(new dom.window.CustomEvent(OPEN_PANEL_EVENT, { detail: { panel: 'variables' } }))
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  expect(document.querySelector('.local-home')).not.toBeNull()
  expect(document.querySelector('.export-panel, .workspace-library, .design-tools-dialog, .color-panel')).toBeNull()
})

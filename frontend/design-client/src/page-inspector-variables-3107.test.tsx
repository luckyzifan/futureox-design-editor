// Mounted regression for #3107: with no canvas selection the Figma page
// inspector must show the UI3 Local variables block and its open button must
// reach the existing Variables workspace. jsdom proves the DOM contract and the
// shared surface wiring only; it is not an Electron, pixel, or Figma visual run.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import App from './App'
import './VariablesWorkspace'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { blank, node } from './model'
import { defaultColorSettings } from './color'
import { emptySystem } from './design-system'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let dom: any
let root: Root
let appMount: HTMLDivElement
let capturedEditor: Editor | undefined
const mountedEditors: Editor[] = []

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLSelectElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'localStorage', 'getComputedStyle',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name] ?? dom.window.MouseEvent)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, ch => `\\${ch}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  dom.window.HTMLElement.prototype.scrollIntoView = function () {}
  for (const name of ['attachEvent', 'detachEvent'] as const) {
    Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true, value: () => {} })
  }
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1280 },
    clientHeight: { configurable: true, get: () => 840 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 100, top: 100, right: 820, bottom: 580, width: 720, height: 480, x: 100, y: 100, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const originalSet = Editor.prototype.set
  capturedEditor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    capturedEditor ??= this
    return originalSet.call(this, patch)
  })
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  appMount = document.createElement('div')
  document.body.append(appMount)
  root = (await import('react-dom/client')).createRoot(appMount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  while (mountedEditors.length) mountedEditors.pop()!.dispose()
  capturedEditor?.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type InspectorOptions = {
  mode: 'figma' | 'sketch'
  collections?: boolean
  selected?: boolean
  background?: string
  /** Pass null to simulate a host that never wires the variables entry point. */
  open?: (() => void) | null
}

async function mountInspector({ mode, collections = false, selected = false, background, open }: InspectorOptions) {
  interfacePreference.set({ uiMode: mode, locale: 'zh-CN' })
  const doc = blank('Page inspector variables')
  doc.schemaVersion = 4
  if (background) {
    doc.pages[0].background = background
    doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3' }
  }
  if (collections) {
    doc.designSystem = emptySystem()
    doc.designSystem.collections.primitives = { name: 'Primitives', modes: ['Mode 1', 'Mode 2'], defaultMode: 'Mode 1' }
  }
  const rect = node('rectangle', 10, 10, 80, 60)
  if (selected) {
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
  }
  const editor = new Editor(doc)
  if (selected) editor.select([rect.id])
  mountedEditors.push(editor)
  const host = document.createElement('div')
  host.className = 'editor-shell'
  host.dataset.uiMode = mode
  const content = document.createElement('div')
  content.className = mode === 'figma' ? 'properties-content' : 'properties-content sketch-properties'
  host.append(content)
  document.body.append(host)
  const inspectorRoot = createRoot(content)
  const onOpen = vi.fn()
  const opener = open === null ? undefined : open ?? onOpen
  await act(async () => {
    inspectorRoot.render(
      <PendingEditContext.Provider value={editor}>
        <Inspector editor={editor} onOpenPageVariables={opener} onOpenPageStyles={() => {}} onOpenPageExport={() => {}} />
      </PendingEditContext.Provider>,
    )
  })
  const unmount = async () => {
    await act(async () => inspectorRoot.unmount())
    host.remove()
  }
  return { content, onOpen, unmount }
}

describe('Figma empty-selection page inspector (#3107)', () => {
  test('shows one Local variables block with page modes and an open button', async () => {
    const { content, onOpen, unmount } = await mountInspector({ mode: 'figma', collections: true })
    try {
      const section = content.querySelector<HTMLElement>('[data-property-section="variables"]')
      expect(section).not.toBeNull()
      expect(section!.querySelector('h3')?.textContent).toBe('本地变量')
      expect(section!.getAttribute('data-variable-collections')).toBe('1')
      expect(section!.querySelector('.page-variables-empty')).toBeNull()
      expect(section!.querySelector<HTMLButtonElement>('button[aria-label="页面变量模式 Primitives"]')).not.toBeNull()
      expect(section!.querySelector('select[aria-label="页面变量模式 Primitives"]')).toBeNull()
      // Figma must not render the legacy read-only mode block a second time.
      expect(content.querySelector('[data-property-section="page-variable-modes"]')).toBeNull()
      const open = section!.querySelector<HTMLButtonElement>('[aria-label="打开本地变量"]')
      expect(open).not.toBeNull()
      expect(open!.disabled).toBe(false)
      expect(open!.getAttribute('aria-haspopup')).toBe('dialog')
      await act(async () => open!.click())
      expect(onOpen).toHaveBeenCalledOnce()
    } finally {
      await unmount()
    }
  })

  test('keeps the block and its open button without empty-state boilerplate when no variable collection exists', async () => {
    const { content, onOpen, unmount } = await mountInspector({ mode: 'figma' })
    try {
      const section = content.querySelector<HTMLElement>('[data-property-section="variables"]')
      expect(section).not.toBeNull()
      expect(section!.getAttribute('data-variable-collections')).toBe('0')
      // #8101: Figma 126 omits the redundant "No local variables" paragraph when 0 collections exist.
      expect(section!.querySelector('.page-variables-empty')).toBeNull()
      const open = section!.querySelector<HTMLButtonElement>('[aria-label="打开本地变量"]')
      expect(open).not.toBeNull()
      // Opening the shared panel is how a designer creates the first collection,
      // so the standard entry point stays live and is never a dead button.
      expect(open!.disabled).toBe(false)
      await act(async () => open!.click())
      expect(onOpen).toHaveBeenCalledOnce()
    } finally {
      await unmount()
    }
  })

  test('negative control: no block is rendered when the host does not provide the opener', async () => {
    const { content, unmount } = await mountInspector({ mode: 'figma', collections: true, open: null })
    try {
      expect(content.querySelector('[data-property-section="variables"]')).toBeNull()
      expect(content.querySelector('[aria-label="打开本地变量"]')).toBeNull()
      // Without the opener the pre-existing read-only mode list still renders,
      // so read-only/source Figma pages lose nothing.
      expect(content.querySelector('[data-property-section="page-variable-modes"]')).not.toBeNull()
      expect(content.querySelector('[data-property-section="styles"]')).not.toBeNull()
    } finally {
      await unmount()
    }
  })

  test('Display P3 page background readout keeps the full three-channel value', async () => {
    const background = 'color(display-p3 0.961 0.9 0.8)'
    const { content, unmount } = await mountInspector({ mode: 'figma', background })
    try {
      const input = content.querySelector<HTMLInputElement>('[data-property-section="page"] input.color-readout')
      expect(input).not.toBeNull()
      expect(input!.value).toBe('0.961 0.9 0.8')
      expect(Number(input!.getAttribute('size'))).toBeGreaterThanOrEqual('0.961 0.9 0.8'.length)
      const css = readFileSync(new URL('./figma-editor-workspace.css', import.meta.url), 'utf8')
      expect(css).toMatch(/\.page-inspector \[data-property-section="page"\] \.paint-row input\.color-readout\s*\{[^}]*min-width:\s*max-content/)
    } finally {
      await unmount()
    }
  })

  test('negative: a selected layer renders the layer inspector without the page variables block', async () => {
    const { content, unmount } = await mountInspector({ mode: 'figma', collections: true, selected: true })
    try {
      expect(content.querySelector('[data-property-section="page"]')).toBeNull()
      expect(content.querySelector('[data-property-section="variables"]')).toBeNull()
      expect(content.querySelector('[aria-label="打开本地变量"]')).toBeNull()
    } finally {
      await unmount()
    }
  })

  test('negative: Sketch keeps its existing page inspector without the Figma variables block', async () => {
    const { content, unmount } = await mountInspector({ mode: 'sketch', collections: true })
    try {
      expect(content.querySelector('.page-inspector')).toBeNull()
      expect(content.querySelector('[data-property-section="variables"]')).toBeNull()
      expect(content.querySelector('[aria-label="打开本地变量"]')).toBeNull()
      // The Sketch page inspector still renders its own mode list unchanged.
      const modes = content.querySelector<HTMLElement>('[data-property-section="page-variable-modes"]')
      expect(modes).not.toBeNull()
      expect(modes!.querySelector('h3')?.textContent).toBe('页面变量模式')
      expect(modes!.querySelector('[aria-label="页面变量模式 Primitives"]')).not.toBeNull()
    } finally {
      await unmount()
    }
  })
})

test('the page inspector button opens the existing Variables workspace in the mounted App', async () => {
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('继续编辑'))
  if (resume) await act(async () => resume.click())
  for (let i = 0; i < 20; i++) await Promise.resolve()

  const section = document.querySelector<HTMLElement>('.page-inspector [data-property-section="variables"]')
  expect(section).not.toBeNull()
  expect(section!.querySelector('h3')?.textContent).toBe('本地变量')
  const open = section!.querySelector<HTMLButtonElement>('[aria-label="打开本地变量"]')
  expect(open).not.toBeNull()
  expect(open!.disabled).toBe(false)

  await act(async () => {
    open!.click()
    for (let i = 0; i < 12; i++) await Promise.resolve()
  })
  const dialog = document.querySelector<HTMLElement>('#variables-workspace')
  expect(dialog).not.toBeNull()
  expect(dialog!.getAttribute('role')).toBe('dialog')
  expect(dialog!.getAttribute('aria-label')).toBe('本地变量')
  expect(dialog!.getAttribute('data-floating')).toBe('true')
  // Same production surface as the rail entry: the collection sidebar and empty-state actions are there.
  expect(dialog!.querySelector('.variables-collections')).not.toBeNull()
  expect(dialog!.querySelector('[data-testid="variables-create-collection"]')).not.toBeNull()
  expect(dialog!.querySelector('[data-testid="variables-empty-create"]')).not.toBeNull()
  expect(document.querySelector('.workspace-rail button[aria-label="变量"]')?.getAttribute('aria-pressed')).toBe('true')

  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
  expect(document.querySelector('#variables-workspace')).toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
})

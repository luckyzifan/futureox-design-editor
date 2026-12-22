import { readFileSync } from 'node:fs'
import { act, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from './test-dom'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, paint } from './model'
import { presentationMatches } from './kernel/presentation'
import type { KernelOptions } from './kernel/client'
import type { PrototypeWindowBridge, PrototypeWindowState } from './prototype-window-contract'

const recordedRenderOptions: KernelOptions[] = []
const recordedContextOptions: Array<Record<string, unknown> | undefined> = []

vi.mock('./kernel/ProgressiveSurface', () => ({
  ProgressiveSurface: () => <div data-testid="mock-progressive-surface" />,
}))

vi.mock('./kernel/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./kernel/client')>()
  class MockKernelClient {
    async render(_doc: unknown, options: KernelOptions) {
      recordedRenderOptions.push(options)
      const width = Math.max(1, options.width)
      const height = Math.max(1, options.height)
      return {
        bytes: new Uint8Array(width * height * 4),
        backend: 'cpu',
        drawCalls: 1,
        triangles: 2,
        compileMs: 0.1,
        renderMs: 0.2,
        milliseconds: 0.3,
        stats: { nodes: 1 },
        reason: '',
        description: '',
      }
    }
    cancelPreview() {}
    bindNavigationInput() { return () => {} }
    releaseRetainedDocument() {}
    dispose() {}
  }
  return { ...actual, KernelClient: MockKernelClient }
})

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
  'HTMLSelectElement', 'HTMLCanvasElement', 'HTMLDetailsElement', 'SVGElement', 'Element',
  'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'InputEvent', 'ResizeObserver',
  'requestAnimationFrame', 'cancelAnimationFrame', 'localStorage', 'sessionStorage', 'crypto', 'DOMRect',
  'getComputedStyle',
]

let dom: ReturnType<typeof installDom> | null = null
let mount: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(() => {
  recordedRenderOptions.length = 0
  recordedContextOptions.length = 0
  dom = installDom(DOM_GLOBALS, '<!doctype html><html><body><div id="root"></div></body></html>')
  const matchMedia = (media: string) => ({
    matches: false,
    media,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })
  Object.defineProperty(dom.window, 'matchMedia', { configurable: true, value: matchMedia })
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    ImageData: class {
      constructor(readonly data: Uint8ClampedArray, readonly width: number, readonly height: number) {}
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => window.setTimeout(() => cb(performance.now()), 0),
    cancelAnimationFrame: (id: number) => window.clearTimeout(id),
    matchMedia,
  })
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: (_kind: string, options?: Record<string, unknown>) => {
      recordedContextOptions.push(options)
      return {
        clearRect() {},
        drawImage() {},
        putImageData() {},
      }
    },
  })
  mount = document.getElementById('root') as HTMLDivElement
  root = createRoot(mount)
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch', sketchAppearance: 'light', sketchFrameOrder: 'ltr', reducedMotion: false })
})

afterEach(async () => {
  if (root) {
    await act(async () => { root?.unmount() })
    root = null
  }
  mount = null
  document.documentElement.removeAttribute('data-sketch-appearance')
  document.documentElement.removeAttribute('data-prototype-window')
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma', sketchAppearance: 'system', sketchFrameOrder: 'ltr', reducedMotion: false })
  dom?.window.close()
  dom = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#4687 — Sketch Prototype Preview transparent fixed/sticky layers & Dark Mode window sync', () => {
  test('KernelSurface defaults to opaque workspace backdrop and only opts into transparent compositing when transparent={true}', async () => {
    const { KernelSurface } = await import('./kernel/Surface')
    const doc = blank('Transparency')
    const pageId = doc.pages[0].id

    await act(async () => {
      root!.render(
        <KernelSurface document={doc} pageId={pageId} width={320} height={240} view={{ x: 0, y: 0, zoom: 1 }} grid={false} suppressLoadingPlaceholder />,
      )
    })
    expect(mount!.querySelector('.kernel-workspace-backdrop')).not.toBeNull()

    recordedRenderOptions.length = 0
    recordedContextOptions.length = 0
    await act(async () => {
      root!.render(
        <KernelSurface document={doc} pageId={pageId} width={320} height={240} view={{ x: 0, y: 0, zoom: 1 }} grid={false} suppressLoadingPlaceholder transparent />,
      )
      await Promise.resolve()
    })
    expect(mount!.querySelector('.kernel-workspace-backdrop')).toBeNull()
    const reference = mount!.querySelector<HTMLElement>('.kernel-reference')
    expect(reference).not.toBeNull()
    // No opaque page backdrop div inside transparent ReferenceSurface.
    expect(reference!.querySelector('div[aria-hidden="true"]')).toBeNull()
    expect(recordedRenderOptions.some(opt => opt.transparent === true)).toBe(true)
    expect(recordedContextOptions.some(opt => opt?.alpha === true)).toBe(true)

    const base = { document: doc, pageId, epoch: 0, view: { x: 0, y: 0, zoom: 1 }, width: 320, height: 240, pixelRatio: 1 }
    expect(presentationMatches({ ...base, transparent: false }, { ...base, transparent: true })).toBe(false)
    expect(presentationMatches({ ...base, transparent: true }, { ...base, transparent: true })).toBe(true)
  })

  test('PrototypePlayer renders fixed and sticky overlay layers with transparent KernelSurface while keeping the scrolling base opaque', async () => {
    const { PrototypePlayer } = await import('./PrototypePlayer')
    const doc = blank('FixedAndSticky')
    const frame = node('frame', 0, 0, 390, 844)
    frame.name = 'Proto_Home'
    frame.prototypeOverflow = 'vertical'
    const fixedHeader = node('rectangle', 0, 0, 390, 64)
    fixedHeader.name = 'FixedHeader'
    fixedHeader.fixedToViewport = true
    const stickyBar = node('rectangle', 0, 100, 390, 48)
    stickyBar.name = 'StickyBar'
    stickyBar.stickyScroll = true
    const bodyButton = node('rectangle', 40, 520, 310, 52)
    bodyButton.name = 'GoScreen2'
    frame.children = [fixedHeader.id, stickyBar.id, bodyButton.id]
    doc.nodes[frame.id] = frame
    doc.nodes[fixedHeader.id] = fixedHeader
    doc.nodes[stickyBar.id] = stickyBar
    doc.nodes[bodyButton.id] = bodyButton
    doc.pages[0].children = [frame.id]

    await act(async () => {
      root!.render(<PrototypePlayer sketch document={doc} pageId={doc.pages[0].id} startNode={frame.id} onClose={() => {}} />)
      await Promise.resolve()
    })

    const scrollHost = mount!.querySelector<HTMLElement>('[data-testid="prototype-scroll"]')
    const fixedLayer = mount!.querySelector<HTMLElement>('[data-testid="prototype-fixed-layer"]')
    const stickyLayer = mount!.querySelector<HTMLElement>('[data-testid="prototype-sticky-layer"]')
    expect(scrollHost).not.toBeNull()
    expect(fixedLayer).not.toBeNull()
    expect(stickyLayer).not.toBeNull()

    // Scrolling base frame retains its opaque workspace backdrop.
    expect(scrollHost!.querySelector('.kernel-workspace-backdrop')).not.toBeNull()
    // Fixed and sticky overlay layers omit the opaque workspace backdrop and render transparently.
    expect(fixedLayer!.querySelector('.kernel-workspace-backdrop')).toBeNull()
    expect(fixedLayer!.querySelector('.kernel-reference > div[aria-hidden="true"]')).toBeNull()
    expect(stickyLayer!.querySelector('.kernel-workspace-backdrop')).toBeNull()
    expect(stickyLayer!.querySelector('.kernel-reference > div[aria-hidden="true"]')).toBeNull()
    expect(recordedRenderOptions.some(opt => opt.transparent === true)).toBe(true)
  })

  test('SketchDesktopPreview sends sketchAppearance on open/update and PrototypeWindow applies data-sketch-appearance="dark"', async () => {
    const { SketchDesktopPreview } = await import('./SketchDesktopPreview')
    const { Preview } = await import('./PrototypeWindow')
    const doc = blank('DarkPreview')
    const frame = node('frame', 0, 0, 360, 640)
    frame.name = 'Home'
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)

    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch', sketchAppearance: 'dark', reducedMotion: true })
    const openCalls: Array<{ sketchAppearance?: string; reducedMotion?: boolean }> = []
    const updateCalls: Array<{ sketchAppearance?: string; reducedMotion?: boolean }> = []
    const ok = async () => ({ status: 'ok' } as const)
    const host = {
      open: (value: { sketchAppearance?: string; reducedMotion?: boolean }) => { openCalls.push(value); return ok() },
      update: (value: { sketchAppearance?: string; reducedMotion?: boolean }) => { updateCalls.push(value); return ok() },
      close: ok,
      subscribe: () => () => {},
    }

    await act(async () => {
      root!.render(<SketchDesktopPreview editor={editor} host={host as never} locale="zh-CN" sequence={1} start={frame.id} restart={false} close={() => {}} />)
      await Promise.resolve()
    })
    expect(openCalls[0]?.sketchAppearance).toBe('dark')
    expect(openCalls[0]?.reducedMotion).toBe(true)

    await act(async () => {
      interfacePreference.set({ sketchAppearance: 'light', reducedMotion: false })
      await Promise.resolve()
    })
    expect(updateCalls.at(-1)?.sketchAppearance).toBe('light')
    expect(updateCalls.at(-1)?.reducedMotion).toBe(false)

    // Isolated PrototypeWindow starts with light preference, then reads dark appearance over IPC.
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch', sketchAppearance: 'light', reducedMotion: false })
    let listener: (() => void) | undefined
    let currentState: PrototypeWindowState = {
      locale: 'zh-CN',
      frameOrder: 'ltr',
      sketchAppearance: 'dark',
      reducedMotion: true,
      revision: 1,
      start: frame.id,
      page: doc.pages[0].id,
      selection: frame.id,
      follow: true,
      floating: false,
      playbackRequest: 0,
      snapshot: JSON.stringify(doc),
    }
    const bridge: PrototypeWindowBridge = {
      async close() {},
      async read(last) {
        return last === currentState.revision
          ? { ...currentState, snapshot: undefined }
          : currentState
      },
      onChange(cb) { listener = cb; return () => { listener = undefined } },
      async follow() {},
      async floating() {},
      async flag() {},
      async reveal() {},
    }

    await act(async () => {
      root!.render(<Preview host={bridge} />)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.documentElement.getAttribute('data-prototype-window')).toBe('true')
    expect(document.documentElement.getAttribute('data-sketch-appearance')).toBe('dark')
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true')
    expect(interfacePreference.getSnapshot().reducedMotion).toBe(true)

    currentState = { ...currentState, sketchAppearance: 'light', reducedMotion: false }
    await act(async () => {
      listener?.()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(document.documentElement.getAttribute('data-sketch-appearance')).toBeNull()
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('false')
    expect(interfacePreference.getSnapshot().reducedMotion).toBe(false)

    const prototypingCss = readFileSync(new URL('./sketch-prototyping.css', import.meta.url), 'utf8')
    expect(prototypingCss).toContain(':root[data-sketch-appearance="dark"][data-prototype-window="true"]')
    expect(prototypingCss).toContain('--workspace-canvas: #191919')
  })
})

describe('#4688 — Sketch Asset View top-bar zoom unmount & docked library source filter', () => {
  test('App.tsx unmounts .sketch-window-zoom while Sketch Asset View is visible and SketchComponentsView docks .asset-source-filter in .sketch-asset-folders', async () => {
    const appSource = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
    expect(appSource).toContain("{uiMode === 'sketch' && !sketchComponentsVisible && <div ref={setSketchZoomHost} className=\"sketch-window-zoom\" />}")

    const { SketchComponentsView } = await import('./SketchComponentsView')
    const doc = blank('Assets')
    doc.schemaVersion = 4
    const localComp = node('frame', 0, 0, 80, 40)
    localComp.name = 'Local/Button'
    localComp.component = { variants: {}, properties: {} }
    const extComp = node('frame', 120, 0, 80, 40)
    extComp.name = 'UIKit/Card'
    extComp.component = { variants: {}, properties: {} }
    doc.nodes[localComp.id] = localComp
    doc.nodes[extComp.id] = extComp
    doc.pages[0].children = [localComp.id, extComp.id]
    doc.designSystem = emptySystem()
    doc.designSystem.libraries['lib-uikit'] = {
      name: 'UIKit Library',
      version: 1,
      digest: 'd1',
      componentIds: [extComp.id],
      nodeMap: { orig: extComp.id },
      pageId: doc.pages[0].id,
    }
    const editor = new Editor(doc)

    function Harness() {
      const searchRef = useRef<HTMLInputElement | null>(null)
      return (
        <SketchComponentsView
          document={editor.authoredDocument}
          editor={editor}
          category="symbols"
          onCategory={() => {}}
          searchField={searchRef}
          onInsert={() => {}}
        />
      )
    }

    await act(async () => { root!.render(<Harness />) })

    const controls = mount!.querySelector<HTMLElement>('.sketch-components-controls')
    const foldersSidebar = mount!.querySelector<HTMLElement>('aside.sketch-asset-folders')
    const sourceFilter = mount!.querySelector<HTMLElement>('.asset-source-filter')
    expect(controls).not.toBeNull()
    expect(foldersSidebar).not.toBeNull()
    expect(sourceFilter).not.toBeNull()
    // Source filter must live inside the left folders column, never floating out of .sketch-components-controls.
    expect(controls!.contains(sourceFilter)).toBe(false)
    expect(foldersSidebar!.contains(sourceFilter)).toBe(true)

    const assetsCss = readFileSync(new URL('./sketch-assets.css', import.meta.url), 'utf8')
    expect(assetsCss).toContain('.sketch-asset-folders .asset-source-filter')
    const stylesCss = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
    const sourceFilterRule = stylesCss.match(/\.asset-source-filter\s*\{[^}]*\}/)?.[0] ?? ''
    expect(sourceFilterRule).not.toContain('margin-left: auto')
  })
})

describe('#4692 — Sketch Insertion Dialog checkbox alignment, Offset Path Inspector focus/placement, and LayoutPanel relative sizing labels', () => {
  test('SketchInsertionDialog checkbox label uses flex-start override in frame-presets.css instead of space-between', async () => {
    const { SketchInsertionDialog } = await import('./SketchInsertionDialog')
    const doc = blank('Templates')
    const tpl = node('frame', 0, 0, 320, 200)
    tpl.name = 'Card Template'
    tpl.sketchTemplate = true
    doc.nodes[tpl.id] = tpl
    doc.pages[0].children = [tpl.id]
    const editor = new Editor(doc)

    await act(async () => {
      root!.render(
        <SketchInsertionDialog
          editor={editor}
          anchor={{ documentId: doc.id, page: doc.pages[0].id, generation: editor.sessionGeneration, point: { x: 0, y: 0 }, kind: 'frame-template' }}
          onClose={() => {}}
        />,
      )
    })

    const label = document.body.querySelector<HTMLLabelElement>('.sketch-replacement-panel form label.sketch-insert-hide-toggle')
    expect(label).not.toBeNull()
    const checkbox = label!.querySelector<HTMLInputElement>('input[type="checkbox"]')
    expect(checkbox).not.toBeNull()
    expect(label!.textContent).toContain('置入组件后隐藏窗口')

    const framePresetsCss = readFileSync(new URL('./frame-presets.css', import.meta.url), 'utf8')
    expect(framePresetsCss).toMatch(/\.sketch-replacement-panel\s+form\s+label\.sketch-insert-hide-toggle\s*\{[^}]*justify-content:\s*flex-start/)
  })

  test('Inspector promotes SketchOffsetPathPanel to the top, resets scrollTop, and focuses the offset input when offset-path tool activates', async () => {
    const { Inspector } = await import('./Inspector')
    const doc = blank('OffsetInspector')
    const rect = node('rectangle', 40, 40, 120, 80)
    rect.name = 'Curve4'
    rect.strokes = [{ id: 's1', paint: paint('#111827'), width: 2, align: 'center', cap: 'round', join: 'round', dash: '', visible: true }]
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    const editor = new Editor(doc)
    editor.select([rect.id])

    const renderInspector = () => act(async () => {
      root!.render(<Inspector editor={editor} />)
    })

    await renderInspector()
    expect(mount!.querySelector('[data-testid="sketch-offset-path-panel"]')).toBeNull()

    const scrollHost = mount!.querySelector<HTMLElement>('.inspector-scroll')!
    scrollHost.scrollTop = 900

    await act(async () => {
      editor.set({ tool: 'offset-path' })
    })
    await renderInspector()

    const panels = mount!.querySelectorAll<HTMLElement>('[data-testid="sketch-offset-path-panel"]')
    expect(panels).toHaveLength(1)
    const offsetPanel = panels[0]
    expect(offsetPanel.getAttribute('data-active-tool')).toBe('true')
    const positionSection = mount!.querySelector<HTMLElement>('[data-property-section="position"]')!
    // Offset panel must precede Position (rendered at the top of the inspector, not buried below Export).
    expect(offsetPanel.compareDocumentPosition(positionSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(scrollHost.scrollTop).toBe(0)
    const offsetInput = offsetPanel.querySelector<HTMLInputElement>('input[type="text"]')
    expect(offsetInput).not.toBeNull()
    expect(document.activeElement).toBe(offsetInput)

    // With passive unbaked pathOffset under select tool, panel still appears once without activeTool highlight.
    await act(async () => {
      editor.update([rect.id], target => { target.pathOffset = 8 }, '偏移')
      editor.set({ tool: 'select' })
    })
    await renderInspector()
    const passivePanels = mount!.querySelectorAll<HTMLElement>('[data-testid="sketch-offset-path-panel"]')
    expect(passivePanels).toHaveLength(1)
    expect(passivePanels[0].getAttribute('data-active-tool')).toBeNull()
  })

  test('LayoutPanel relative sizing inputs render unambiguous W / H prefixes with % suffix and full accessible labels', async () => {
    const { LayoutPanel } = await import('./LayoutPanel')
    for (const [uiMode, locale, stacked, expectedWidthAria, expectedHeightAria] of [
      ['sketch', 'zh-CN', false, '相对宽度 %', '相对高度 %'],
      ['sketch', 'en', false, 'Relative width %', 'Relative height %'],
      ['figma', 'zh-CN', true, '相对宽度 %', '相对高度 %'],
    ] as const) {
      const caseDoc = blank('RelativeSizing')
      caseDoc.schemaVersion = 29
      const caseFrame = node('frame', 0, 0, 400, 300)
      if (stacked) caseFrame.layout = { ...defaultLayout(), mode: 'vertical' }
      const caseChild = node('rectangle', 20, 20, 325, 150)
      caseChild.name = 'Curve4'
      caseChild.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.8125, height: 'relative', heightRatio: 0.5 }
      caseFrame.children = [caseChild.id]
      caseDoc.nodes[caseFrame.id] = caseFrame
      caseDoc.nodes[caseChild.id] = caseChild
      caseDoc.pages[0].children = [caseFrame.id]
      const caseEditor = new Editor(caseDoc)
      caseEditor.select([caseChild.id])

      interfacePreference.set({ uiMode, locale })
      await act(async () => {
        root!.render(<LayoutPanel editor={caseEditor} node={caseEditor.state.doc.nodes[caseChild.id]} ids={[caseChild.id]} uiMode={uiMode} />)
      })

      const widthInput = mount!.querySelector<HTMLInputElement>(`input[aria-label="${expectedWidthAria}"]`)
      const heightInput = mount!.querySelector<HTMLInputElement>(`input[aria-label="${expectedHeightAria}"]`)
      expect(widthInput).not.toBeNull()
      expect(heightInput).not.toBeNull()

      const widthField = widthInput!.closest('label.number-field')!
      const heightField = heightInput!.closest('label.number-field')!
      expect(widthField.querySelector('.number-scrub')?.textContent).toBe('W')
      expect(widthField.querySelector('.number-unit')?.textContent).toBe('%')
      expect(widthField.querySelector('.number-scrub')?.getAttribute('title')).toContain(expectedWidthAria)

      expect(heightField.querySelector('.number-scrub')?.textContent).toBe('H')
      expect(heightField.querySelector('.number-unit')?.textContent).toBe('%')
      expect(heightField.querySelector('.number-scrub')?.getAttribute('title')).toContain(expectedHeightAria)
    }
  })
})

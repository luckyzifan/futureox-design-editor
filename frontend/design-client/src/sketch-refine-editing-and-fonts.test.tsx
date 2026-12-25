// @ts-expect-error jsdom is a test runtime dependency
import { JSDOM } from 'jsdom'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Canvas } from './Canvas'
import { emptySystem } from './design-system'
import type { LargeDocumentBridge, SourceCanvasItem, SourceCanvasSnapshot } from './desktop'
import { Editor } from './engine'
import { FontManagementPanel } from './FontManagementPanel'
import { interfacePreference } from './interface-preference'
import { initializePicking } from './kernel/picking'
import { LargeDocumentWorkspace, type SourceWorkspace } from './LargeDocumentWorkspace'
import { blank, defaultTextStyle, node } from './model'
import { HOVER_BLUE, selectionStroke } from './selection-blue'
import { TextStylePanel } from './TextStylePanel'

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
      }, [
        props.document,
        props.pageId,
        props.view,
        props.width,
        props.height,
        props.presentationEpoch,
        props.onPresentation,
      ])
      return <div data-testid="editable-kernel-surface" />
    },
  }
})

vi.mock('./kernel/NativeSourceSurface', () => ({
  NativeSourceSurface: () => <div data-testid="native-source-surface" />,
}))

vi.mock('./CanvasEditPreview', () => ({
  CanvasEditPreview: () => null,
}))

let dom: any
let root: Root
let parentEditor: Editor
const liveBinding: { source: SourceWorkspace | null } = { source: null }

beforeEach(async () => {
  dom = new JSDOM('<html><body><div id="root"></div></body></html>', {
    url: 'https://design.invalid/',
  })
  for (const key of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLButtonElement',
    'HTMLSelectElement',
    'HTMLCanvasElement',
    'SVGElement',
    'Element',
    'Node',
    'Event',
    'MouseEvent',
    'KeyboardEvent',
    'localStorage',
  ]) {
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  }
  if (!dom.window.PointerEvent) {
    class MockPointerEvent extends dom.window.MouseEvent {
      pointerId: number
      pointerType: string
      isPrimary: boolean
      constructor(type: string, init: Record<string, any> = {}) {
        super(type, init)
        this.pointerId = init.pointerId ?? 1
        this.pointerType = init.pointerType ?? 'mouse'
        this.isPrimary = init.isPrimary ?? true
      }
    }
    dom.window.PointerEvent = MockPointerEvent
    vi.stubGlobal('PointerEvent', MockPointerEvent)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    return setTimeout(() => cb(performance.now()), 0) as unknown as number
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
  dom.window.Element.prototype.setPointerCapture ??= () => {}
  dom.window.Element.prototype.hasPointerCapture ??= () => false
  dom.window.Element.prototype.releasePointerCapture ??= () => {}
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1200 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0,
    top: 0,
    width: 1200,
    height: 800,
    right: 1200,
    bottom: 800,
    x: 0,
    y: 0,
    toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  interfacePreference.set({ uiMode: 'figma', sketchHighlights: true })
  await initializePicking()
  parentEditor = new Editor(blank('Parent'))
  root = createRoot(document.getElementById('root')!)
  liveBinding.source = null
})

afterEach(async () => {
  await act(async () => root.unmount())
  parentEditor.dispose()
  interfacePreference.set({ uiMode: 'figma', sketchHighlights: true })
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  liveBinding.source = null
})

async function settle(predicate: () => boolean, attempts = 80) {
  for (let i = 0; i < attempts && !predicate(); i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  }
  expect(predicate()).toBe(true)
}

function build111LikeFixture() {
  const artboardDoc = blank('111-1')
  const board = node('frame', 0, 0, 1920, 1080)
  board.name = '111-1'
  const outerGroup = node('group', 100, 120, 400, 300)
  outerGroup.name = 'Outer Group'
  const innerGroup = node('group', 0, 0, 400, 300)
  innerGroup.name = 'Inner Group'
  const card = node('rectangle', 20, 30, 200, 120)
  card.name = 'Hero Card'
  const title = node('text', 40, 180, 240, 40)
  title.name = 'Hero Title'
  title.text = '智能体工作流平台'
  title.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 500 }
  // Large locked overlay covering the whole artboard (mirrors 111.sketch's locked layers)
  const lockedOverlay = node('rectangle', 0, 0, 1920, 1080)
  lockedOverlay.name = 'Locked Background Overlay'
  lockedOverlay.locked = true

  innerGroup.children = [card.id, title.id]
  outerGroup.children = [innerGroup.id]
  board.children = [outerGroup.id, lockedOverlay.id]
  artboardDoc.nodes = {
    [board.id]: board,
    [outerGroup.id]: outerGroup,
    [innerGroup.id]: innerGroup,
    [card.id]: card,
    [title.id]: title,
    [lockedOverlay.id]: lockedOverlay,
  }
  artboardDoc.pages[0].children = [board.id]

  const owner = { documentId: 'doc-111', sessionEpoch: 1 }
  let currentStatus = {
    owner,
    revision: 0,
    name: '111.sketch',
    format: 'sketch' as const,
    expandedBytes: 18_500_000,
    maxExpandedBytes: 2 ** 42,
    indexedObjects: 1192,
    dirty: false,
    undoCount: 0,
    redoCount: 0,
  }
  // Placed at x=2400, y=1200 on the multi-page overview stage while authored source is x=0, y=0
  const item: SourceCanvasItem = {
    key: '1:1',
    id: board.id,
    name: '111-1',
    kind: 'artboard',
    pageId: artboardDoc.pages[0].id,
    pageName: '页面 1',
    source: { x: 0, y: 0, width: 1920, height: 1080 },
    placed: { x: 2400, y: 1200, width: 1920, height: 1080 },
    bytes: 4096,
  }
  const overviewBounds = { x: 0, y: 0, width: 5000, height: 3000 }
  let latestSceneJson = JSON.stringify(artboardDoc)
  const snapshot: SourceCanvasSnapshot = {
    owner,
    revision: 0,
    token: 'snap-111',
    bytes: 4096,
    nodes: 6,
    roots: 1,
    pageId: artboardDoc.pages[0].id,
    stageId: 'stage-111',
    bounds: overviewBounds,
    warnings: [],
    rasterProfile: 'analytic',
    colorManaged: false,
  }
  const sceneMock = vi.fn(async () => ({
    status: 'ok' as const,
    key: '1:1',
    json: latestSceneJson,
    warnings: [],
    nodes: 6,
    bytes: 4096,
  }))
  const sceneCommit = vi.fn(async (req: { json: string }) => {
    const edits = JSON.parse(req.json) as Record<string, { patch?: Record<string, unknown> }>
    const parsed = JSON.parse(latestSceneJson)
    for (const [id, entry] of Object.entries(edits)) {
      if (parsed.nodes[id] && entry.patch) Object.assign(parsed.nodes[id], entry.patch)
    }
    latestSceneJson = JSON.stringify(parsed)
    currentStatus = {
      ...currentStatus,
      revision: currentStatus.revision + 1,
      dirty: true,
      undoCount: currentStatus.undoCount + 1,
    }
    return {
      status: 'ok' as const,
      ...currentStatus,
      key: '1:1',
    }
  })
  const canvasSnapshot = vi.fn(async (req?: { expectedRevision?: number; materialKeys?: string[] }) => ({
    status: 'ok' as const,
    ...snapshot,
    revision: req?.expectedRevision ?? currentStatus.revision,
    token: `snap-111-${req?.expectedRevision ?? currentStatus.revision}-${req?.materialKeys?.join(',') ?? 'full'}`,
    ...(req?.materialKeys ? { materialKeys: req.materialKeys, roots: req.materialKeys.length } : {}),
  }))
  const bridge = {
    open: async () => ({ status: 'ok' as const, ...currentStatus }),
    canvasLayout: async () => ({
      status: 'ok' as const,
      items: [item],
      offset: 0,
      total: 1,
      hasMore: false,
      boundsAreLayoutHints: true as const,
      bounds: overviewBounds,
    }),
    canvasSnapshot,
    scene: sceneMock,
    sceneCommit,
    children: async () => ({ status: 'ok' as const, items: [], total: 0, hasMore: false }),
    cancel: async () => ({ status: 'ok' as const }),
  } as unknown as LargeDocumentBridge

  return {
    artboardDoc,
    board,
    outerGroup,
    innerGroup,
    card,
    title,
    lockedOverlay,
    item,
    bridge,
    sceneMock,
    sceneCommit,
    canvasSnapshot,
  }
}

function SourceCanvasWorkbench({ source }: { source: SourceWorkspace }) {
  liveBinding.source = source
  return (
    <div ref={source.canvas} style={{ width: 1200, height: 800 }}>
      {source.navigation}
      <Canvas
        editor={source.editor}
        loading={!source.ready}
        onSelectSourcePoint={source.selectMaterialAt}
        onInteractSourcePoint={source.interactCanvasPoint}
        selectedMaterialBox={source.selectedMaterialBox}
        pickSourceMaterial={source.pickMaterial}
        prepareSourceDisplay={source.prepareSourceDisplay}
        nativeSource={source.nativeCanvas?.snapshot}
        openingSource={source.openingPreview}
        openingPage={source.openingPage}
        focusedMaterial={source.focusedMaterial}
        onSourceDetail={source.onDetail}
        onSourceViewport={source.onViewport}
        hideNative={source.hideNative}
        parkNative={source.parkNative}
        sourcePageBoxes={source.pageBoxes}
        onSourcePresented={source.onSourcePresented}
        onNativeSourceStatus={source.nativeCanvas?.onStatus}
        onOpenSourcePoint={source.nativeCanvas?.openPoint ?? source.openPreviewPoint}
      />
    </div>
  )
}

test('Figma layout on source canvas keeps select tool active, rebases camera without jump, skips locked overlays, and drags layer on first gesture', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const f = build111LikeFixture()

  await act(async () => {
    root.render(
      <LargeDocumentWorkspace
        bridge={f.bridge}
        parentEditor={parentEditor}
        onExit={() => {}}
        onWindowClose={async () => {}}
        renderWorkbench={(source) => <SourceCanvasWorkbench source={source} />}
      />,
    )
  })
  await settle(() => !!liveBinding.source?.nativeCanvas)
  const editor = liveBinding.source!.editor

  // Default tool stays 'select' (Move), NOT locked into 'hand'
  expect(editor.state.tool).toBe('select')

  // Position camera at zoom=0.5 looking at placed artboard (x=2400, y=1200)
  // Card in authored space is at (100+20, 120+30) = (120, 150) size (200x120) -> center (220, 210)
  // In placed overview space: (2400+220, 1200+210) = (2620, 1410)
  // With view = { x: -1000, y: -500, zoom: 0.5 }, screen = (2620*0.5 - 1000, 1410*0.5 - 500) = (310, 205)
  act(() => {
    editor.set({ snap: false, snapPixels: false, view: { x: -1000, y: -500, zoom: 0.5 } })
  })

  const hoverPath = document.querySelector<SVGPathElement>('[data-testid="source-hover-outline"]')!
  expect(hoverPath.getAttribute('fill')).toBe(HOVER_BLUE)

  const canvasEl = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
  // Press on Hero Card inside Outer Group and drag +40px right, +25px down in screen space (= +80, +50 world)
  await act(async () => {
    canvasEl.dispatchEvent(
      new dom.window.PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        pointerId: 11,
        clientX: 310,
        clientY: 205,
      }),
    )
  })
  await settle(() => !liveBinding.source?.nativeCanvas && f.sceneMock.mock.calls.length === 1)

  // Camera was rebased by (+2400 * 0.5, +1200 * 0.5) = (+1200, +600) -> { x: 200, y: 100, zoom: 0.5 }
  // so local world (220, 210) maps to 220*0.5 + 200 = 310, 210*0.5 + 100 = 205 (exact zero-jump screen invariance!)
  expect(editor.state.view).toEqual({ x: 200, y: 100, zoom: 0.5 })
  // Figma single-click rule: skips locked overlay, selects top-level Outer Group inside artboard
  expect(editor.state.selection).toEqual([f.outerGroup.id])

  // Continue dragging the held pointer and release
  await act(async () => {
    canvasEl.dispatchEvent(
      new dom.window.PointerEvent('pointermove', {
        bubbles: true,
        button: 0,
        buttons: 1,
        pointerId: 11,
        clientX: 350,
        clientY: 230,
      }),
    )
  })
  await act(async () => {
    canvasEl.dispatchEvent(
      new dom.window.PointerEvent('pointerup', {
        bubbles: true,
        button: 0,
        pointerId: 11,
        clientX: 350,
        clientY: 230,
      }),
    )
  })

  // Outer Group moved by (+80, +50) from (100, 120) -> (180, 170) on the very first gesture!
  const movedGroup = editor.state.doc.nodes[f.outerGroup.id]
  expect(movedGroup.transform[4]).toBeCloseTo(180, 3)
  expect(movedGroup.transform[5]).toBeCloseTo(170, 3)

  // Return to overview and test Figma double-click group-by-group drill-down (Outer Group -> Inner Group)
  const backBtn = document.querySelector<HTMLButtonElement>('button[data-source-page-picker]')!
  await act(async () => backBtn.click())
  await settle(() => !!liveBinding.source?.nativeCanvas)
  expect(f.sceneCommit).toHaveBeenCalledTimes(1)
  expect(f.canvasSnapshot.mock.calls.some(([request]) =>
    request?.expectedRevision === 1 && request.materialKeys?.join(',') === f.item.key)).toBe(true)
  expect(liveBinding.source!.nativeCanvas!.snapshot.materialKeys).toEqual([f.item.key])
  act(() => {
    editor.set({ view: { x: -1000, y: -500, zoom: 0.5 } })
  })
  // Moved Outer Group is now at (180, 170); Hero Title is at (180+40, 170+180) = (220, 350) -> placed (2620, 1550)
  // Screen at zoom=0.5, view=(-1000, -500): (2620*0.5 - 1000, 1550*0.5 - 500) = (310, 275)
  await act(async () => {
    canvasEl.dispatchEvent(
      new dom.window.MouseEvent('dblclick', {
        bubbles: true,
        button: 0,
        clientX: 310,
        clientY: 275,
      }),
    )
  })
  await settle(() => !liveBinding.source?.nativeCanvas)
  // Figma double-click drills one group level at a time: Outer Group -> Inner Group
  expect(editor.state.selection).toEqual([f.innerGroup.id])
})

test('Sketch layout on source canvas skips intermediate group levels on double-click to edit text directly and respects Sketch hover highlight preferences', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const f = build111LikeFixture()

  await act(async () => {
    root.render(
      <LargeDocumentWorkspace
        bridge={f.bridge}
        parentEditor={parentEditor}
        onExit={() => {}}
        onWindowClose={async () => {}}
        renderWorkbench={(source) => <SourceCanvasWorkbench source={source} />}
      />,
    )
  })
  await settle(() => !!liveBinding.source?.nativeCanvas)
  const editor = liveBinding.source!.editor
  expect(editor.state.tool).toBe('select')

  const hoverPath = document.querySelector<SVGPathElement>('[data-testid="source-hover-outline"]')!
  expect(hoverPath.getAttribute('fill')).toBe(selectionStroke('sketch'))

  act(() => {
    editor.set({ view: { x: -1000, y: -500, zoom: 0.5 } })
  })
  // Hero Title authored at (100+40, 120+180) = (140, 300) -> placed (2540, 1500) -> screen (270, 250)
  const canvasEl = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
  await act(async () => {
    canvasEl.dispatchEvent(
      new dom.window.MouseEvent('dblclick', {
        bubbles: true,
        button: 0,
        clientX: 270,
        clientY: 250,
      }),
    )
  })
  await settle(() => !liveBinding.source?.nativeCanvas && editor.state.selection[0] === f.title.id)

  // Sketch double-click skips Outer Group & Inner Group directly to Hero Title and opens inline text editing!
  expect(editor.state.selection).toEqual([f.title.id])
  await settle(() => !!document.querySelector('.rich-text-editor'))
})

test('Electron desktop font catalog recognizes installed Sketch system fonts without mutating doc.fonts while keeping genuinely missing fonts flagged', async () => {
  const list = vi.fn(async () => ({
    status: 'ok' as const,
    fonts: [
      {
        id: 'mac-pf-reg',
        family: 'PingFang SC',
        style: 'Regular',
        postscript: 'PingFangSC-Regular',
        index: 0,
        weight: 400,
        italic: false,
      },
      {
        id: 'mac-pf-med',
        family: 'PingFang SC',
        style: 'Medium',
        postscript: 'PingFangSC-Medium',
        index: 1,
        weight: 500,
        italic: false,
      },
      {
        id: 'mac-din-bold',
        family: 'DIN Alternate',
        style: 'Bold',
        postscript: 'DINAlternate-Bold',
        index: 0,
        weight: 700,
        italic: false,
      },
    ],
    truncated: false,
    skippedCollections: 0,
  }))
  const read = vi.fn()
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, fonts: { list, read } },
  })

  const doc = blank('111-fonts')
  doc.schemaVersion = 20
  const installedText = node('text', 20, 20, 200, 32)
  installedText.text = '苹方标题'
  installedText.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 500 }
  installedText.textRuns = [{ start: 0, end: 4, fontId: 'default', weight: 500 }]

  const missingText = node('text', 20, 80, 200, 32)
  missingText.text = '字魂飞驰标题'
  missingText.textStyle = { ...defaultTextStyle(), fontId: 'default', weight: 700 }
  missingText.textRuns = [{ start: 0, end: 6, fontId: 'default', weight: 700 }]

  doc.nodes = { [installedText.id]: installedText, [missingText.id]: missingText }
  doc.pages[0].children = [installedText.id, missingText.id]
  doc.designSystem = emptySystem()
  doc.designSystem.sketchContainers = {
    nodeMetadata: {
      [installedText.id]: {
        bindings: {
          sketchSourceFonts: JSON.stringify({
            style: 'PingFangSC-Medium',
            runs: { '0': 'PingFangSC-Medium' },
          }),
        },
      },
      [missingText.id]: {
        bindings: {
          sketchSourceFonts: JSON.stringify({
            style: 'zihun181hao-feichibiaotiti',
            runs: { '0': 'zihun181hao-feichibiaotiti' },
          }),
        },
      },
    },
  }

  const editor = new Editor(doc)
  editor.select([installedText.id])

  function HostInspector() {
    const snap = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    return (
      <div>
        <TextStylePanel
          editor={editor}
          ids={[installedText.id]}
          node={snap.doc.nodes[installedText.id]}
          fontSizeField={<input aria-label="字号" defaultValue="16" />}
        />
        <FontManagementPanel editor={editor} />
      </div>
    )
  }

  await act(async () => {
    root.render(<HostInspector />)
  })

  await settle(() => list.mock.calls.length === 1 && !document.querySelector('[aria-label="原字体匹配状态"]'))

  // 1. Installed host font is NOT reported as unmatched, and picker shows PingFang SC · Medium!
  expect(document.querySelector('[aria-label="原字体匹配状态"]')).toBeNull()
  const trigger = document.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!
  expect(trigger.textContent).toContain('PingFang SC')
  const styleSelect = document.querySelector<HTMLElement>('[data-testid="figma-font-style-select"]')!
  expect(styleSelect.querySelector('.figma-font-style-label')?.textContent ?? styleSelect.textContent).toContain('Medium')

  // 2. Host machine font bytes were NOT silently read or embedded into doc.fonts!
  expect(read).not.toHaveBeenCalled()
  expect(editor.state.doc.fonts).toBeUndefined()

  // 3. FontManagementPanel reports ONLY genuinely missing zihun181hao-feichibiaotiti (NOT PingFangSC-Medium)!
  const mgmtText = document.querySelector('.font-management-panel')!.textContent ?? ''
  expect(mgmtText).toContain('缺失字体 (1)')
  expect(mgmtText).toContain('zihun181hao-feichibiaotiti')
  expect(mgmtText).not.toContain('PingFangSC-Medium')

  editor.dispose()
})

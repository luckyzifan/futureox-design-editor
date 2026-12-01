// @vitest-environment jsdom
import React, { act, Profiler } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { CanvasGuides } from '../CanvasGuides'
import { CanvasLayoutHandles } from '../CanvasLayoutHandles'
import { CanvasSmartSelection } from '../CanvasSmartSelection'
import { canvasOverlayCommands } from '../canvas-overlay-commands'
import { selectionLocalBounds } from '../canvas-view'
import { Editor } from '../engine'
import { ExportPanel } from '../ExportPanel'
import { apply, bounds, boxPoints, scene } from '../geometry'
import { blank, node } from '../model'
import { ReviewsPanel } from '../ReviewsPanel'
import * as layoutHandlesMod from '../canvas-layout-handles'
import * as smartSelectionMod from '../smart-selection'
import * as rulerGuidesMod from '../ruler-guides'
import { MemoizedViewControls } from '../ViewControls'
import { NAVIGATION_BACKING_BYTES } from './navigation-backing'
import { ResidentCompositeSurface } from './ResidentCompositeSurface'
import { KernelSurface } from './Surface'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('ResidentCompositeSurface skips doomed >2x active preview composites that keepCompleteCameraBacking would discard, and yields immediately on sharper focal tile or settle (#1507, #59)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() { return null }
  })
  vi.stubGlobal('ImageBitmapRenderingContext', class {})
  const bitmapContext = { transferFromImageBitmap: vi.fn() } as unknown as ImageBitmapRenderingContext
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) =>
    kind === 'bitmaprenderer' ? bitmapContext : null) as typeof HTMLCanvasElement.prototype.getContext)

  const doc = blank('Deep wheel zoom')
  const board = node('frame', 0, 0, 1440, 1030)
  board.name = '02_E-Commerce_Products'
  const card = node('rectangle', 120, 90, 320, 240)
  board.children = [card.id]
  doc.nodes = { [board.id]: board, [card.id]: card }
  doc.pages[0].children = [board.id]
  const pageId = doc.pages[0].id
  const entries = scene(doc, pageId)
  const boardEntry = entries.find(e => e.id === board.id)!
  const cardEntry = entries.find(e => e.id === card.id)!
  const local = selectionLocalBounds(doc, card.id)
  const corners = boxPoints(local).map(point => apply(cardEntry.matrix, point))
  const box = bounds(corners)

  const client = {
    attachPresentation: vi.fn(),
    present: vi.fn(),
    acceptPresentation: vi.fn(),
    releasePresented: vi.fn(),
    cancelTileFill: vi.fn(),
    presentationDiagnosticsEnabled: () => false,
    onPresentation: undefined as ((stats: Record<string, unknown>) => void) | undefined,
  }
  const baseTile = {
    key: 'base:0',
    serial: 1,
    gpuTile: 10,
    x: 0,
    y: 0,
    width: 2560,
    height: 1640,
    zoom: 2,
    gutter: 0,
    bytes: new Uint8Array(0),
    document: doc,
    revision: 1,
  }
  const baseItems = [{ tile: baseTile, active: true, gutter: 0, layer: 0 }]

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const renderAt = async (view: { x: number; y: number; zoom: number }, zoomInputActive: boolean, items = baseItems) => {
    const overlay = canvasOverlayCommands({
      document: doc, pageId, epoch: 1, tool: 'select', pixelGrid: false, canTransform: true,
      selected: [cardEntry], owners: [card.id], frameTitles: [boardEntry],
      localSelection: local, selectionCorners: corners, selectionBox: box,
      measurementTarget: null, uiMode: 'figma', zoom: view.zoom,
    })
    await act(async () => {
      root.render(React.createElement(ResidentCompositeSurface, {
        client: client as never,
        items: items as never,
        view,
        width: 1280,
        height: 820,
        dpr: 2,
        pageId,
        rasterProfile: 'analytic',
        backend: 'webgpu',
        sourceDocument: doc,
        contentRevision: 1,
        translationItems: items as never,
        allowPageTranslation: true,
        allowPanPreview: true,
        preserveZoomBasis: true,
        zoomInputActive,
        overlay,
        onReady: () => {},
        onGone: () => {},
        onFailure: message => { throw new Error(message) },
        presentation: {
          document: doc, pageId, epoch: 1, view, width: 1280, height: 820,
          pixelRatio: 2, rasterProfile: 'analytic', managed: false,
          grid: false, checkerboard: false, pixelPreview: 0,
        } as never,
      }))
    })
  }

  try {
    await renderAt({ x: 0, y: 0, zoom: 1 }, false)
    expect(client.present).toHaveBeenCalledTimes(1)
    const initial = client.present.mock.calls[0][0]
    await act(async () => {
      client.onPresentation?.({
        bitmap: { width: 2560, height: 1640, close: vi.fn() },
        presented: {
          presentationId: initial.presentationId,
          presentationToken: 1,
          view: { x: 0, y: 0, zoom: 1 },
          width: 1280,
          height: 820,
          dpr: 2,
          gpuOverlay: true,
          gpuSelection: true,
          interaction: false,
          preview: false,
          navigationBackingBytes: NAVIGATION_BACKING_BYTES,
          ids: [10],
        },
      })
    })

    // Deep continuous wheel zoom past 2x (2.4x -> 4.8x -> 9.6x -> 13.48x) with only the 1x baseTile:
    // CameraReprojection CSS-projects the held backing and ResidentCompositeSurface sends 0 doomed worker presents!
    for (const zoom of [1.4, 2.4, 4.8, 9.6, 13.48]) {
      await renderAt({ x: -120 * zoom, y: -80 * zoom, zoom }, true)
    }
    expect(client.present).toHaveBeenCalledTimes(1)
    const compositor = host.querySelector<HTMLCanvasElement>('canvas.kernel-compositor')!
    expect(compositor.dataset.cameraReprojected).toBe('true')
    expect(compositor.dataset.previewUpscaleRejected).toBe('true')

    // As soon as a sharper focal tile (zoom = 28 > backingDensity = 2) arrives during active zoom, present() fires immediately with zoomUnderlay: true!
    const focalTile = {
      key: 'focal:0', serial: 2, gpuTile: 42, x: 2400, y: 1600, width: 514, height: 514,
      zoom: 28, gutter: 1, bytes: new Uint8Array(0), document: doc, revision: 1,
    }
    await renderAt({ x: -120 * 14, y: -80 * 14, zoom: 14 }, true, [{ tile: focalTile, active: true, gutter: 1, layer: 2 }])
    expect(client.present).toHaveBeenCalledTimes(2)
    expect(client.present.mock.calls[1][0].zoomUnderlay).toBe(true)

    // Settling at zoom = 14 submits the exact view without suppression.
    await renderAt({ x: -120 * 14, y: -80 * 14, zoom: 14 }, false, baseItems)
    expect(client.present).toHaveBeenCalledTimes(3)
    expect(client.present.mock.calls[2][0].view).toEqual({ x: -120 * 14, y: -80 * 14, zoom: 14 })
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('KernelSurface commits camera updates in a single render pass without synchronous useLayoutEffect double-render (#1507)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Worker', class {
    postMessage() {}
    terminate() {}
    addEventListener() {}
    removeEventListener() {}
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  const doc = blank('Single-pass camera commit')
  const rect = node('rectangle', 20, 20, 100, 80)
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  const pageId = doc.pages[0].id

  let commits = 0
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => {
      root.render(
        React.createElement(
          Profiler,
          { id: 'surface', onRender: () => { commits++ } },
          React.createElement(KernelSurface, {
            document: doc,
            pageId,
            width: 800,
            height: 600,
            view: { x: 0, y: 0, zoom: 1 },
            grid: false,
            pixelPreview: 1,
          }),
        ),
      )
    })
    commits = 0
    for (let step = 1; step <= 10; step++) {
      await act(async () => {
        root.render(
          React.createElement(
            Profiler,
            { id: 'surface', onRender: () => { commits++ } },
            React.createElement(KernelSurface, {
              document: doc,
              pageId,
              width: 800,
              height: 600,
              view: { x: -step * 10, y: -step * 6, zoom: 1 + step * 0.08 },
              grid: false,
              pixelPreview: 1,
            }),
          ),
        )
      })
    }
    expect(commits).toBe(10)
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})

test('Canvas chrome overlays and view-independent panels skip re-rendering when only editor.state.view changes (#1507)', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const doc = blank('Panel & overlay isolation')
  const autoFrame = node('frame', 0, 0, 600, 400)
  autoFrame.layout = {
    mode: 'horizontal',
    gap: 16,
    lineGap: 12,
    wrap: false,
    padding: [24, 24, 24, 24],
    align: 'start',
    justify: 'start',
    columns: 2,
    fillRows: false,
  }
  const childA = node('rectangle', 24, 24, 100, 80)
  const childB = node('rectangle', 140, 24, 100, 80)
  autoFrame.children = [childA.id, childB.id]
  doc.nodes = { [autoFrame.id]: autoFrame, [childA.id]: childA, [childB.id]: childB }
  doc.pages[0].children = [autoFrame.id]
  const editor = new Editor(doc)
  editor.set({ selection: [autoFrame.id], rulers: true })
  const entries = scene(editor.state.doc, editor.state.page)
  const fixedDisplayView = { x: 0, y: 0, zoom: 1 }
  const size = { width: 1280, height: 820 }
  const fit = () => {}
  const intercept = () => false

  const layoutSpy = vi.spyOn(layoutHandlesMod, 'layoutHandles')
  const smartSpy = vi.spyOn(smartSelectionMod, 'smartSelectionForLayer')
  const guidesSpy = vi.spyOn(rulerGuidesMod, 'worldGuides')

  let panelShellRenders = 0
  function PanelHost() {
    React.useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
    panelShellRenders++
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(ExportPanel, { editor, onClose: () => {} }),
      React.createElement(ReviewsPanel, { editor }),
    )
  }
  function CanvasChromeHost() {
    React.useSyncExternalStore(editor.subscribe, editor.snapshot)
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(CanvasLayoutHandles, { editor, view: fixedDisplayView, size, visible: true }),
      React.createElement(CanvasSmartSelection, { editor, view: fixedDisplayView, size, entries, visible: true }),
      React.createElement(CanvasGuides, { editor, view: fixedDisplayView, size, entries, intercept }),
      React.createElement(MemoizedViewControls, { editor, size, fit, compact: true }),
    )
  }

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)

  try {
    await act(async () => {
      root.render(React.createElement(React.Fragment, null, React.createElement(CanvasChromeHost), React.createElement(PanelHost)))
    })
    layoutSpy.mockClear()
    smartSpy.mockClear()
    guidesSpy.mockClear()
    panelShellRenders = 0

    // Simulate 12 camera pan frames and 12 wheel zoom frames on editor.state.view while displayView stays pinned:
    for (let i = 1; i <= 12; i++) {
      await act(async () => {
        editor.set({ view: { x: -i * 15, y: -i * 10, zoom: 1 } })
      })
    }
    expect(layoutSpy).toHaveBeenCalledTimes(0)
    expect(smartSpy).toHaveBeenCalledTimes(0)
    expect(guidesSpy).toHaveBeenCalledTimes(0)
    expect(panelShellRenders).toBe(0)

    for (let i = 1; i <= 12; i++) {
      await act(async () => {
        editor.set({ view: { x: -i * 20, y: -i * 12, zoom: 1 + i * 0.05 } })
      })
    }
    expect(layoutSpy).toHaveBeenCalledTimes(0)
    expect(smartSpy).toHaveBeenCalledTimes(0)
    expect(guidesSpy).toHaveBeenCalledTimes(0)
    expect(panelShellRenders).toBe(0)
    expect(host.querySelector('[data-testid="zoom-readout"]')?.textContent).toBe('160%')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    editor.dispose()
  }
})

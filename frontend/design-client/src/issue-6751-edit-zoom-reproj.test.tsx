// @vitest-environment jsdom
import React, { act } from 'react'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument } from './model'
import { CameraReprojection } from './kernel/camera-reprojection'
import { KernelClient } from './kernel/client'
import { referenceOverlayCamera } from './kernel/reference-zoom-frame'
import { ResidentCompositeSurface } from './kernel/ResidentCompositeSurface'
import { ReferenceSurface, type PresentedFrame } from './kernel/Surface'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Issue #6751 (Defects 1–3): ReferenceSurface edit+zoom-out, CameraReprojection 25600%->100% cold jump, and ResidentCompositeSurface edit+zoom', () => {
  test('Defect 1: ReferenceSurface accepts newly rendered doc_v1 frame when zooming out immediately after an edit instead of comparing coverage against stale doc_v0', async () => {
    const docV0 = blank('Edit zoom-out')
    const rect = node('rectangle', 0, 0, 100, 100)
    docV0.nodes = { [rect.id]: rect }
    docV0.pages[0].children = [rect.id]
    const docV1: DesignDocument = {
      ...docV0,
      nodes: {
        [rect.id]: { ...rect, fills: [{ ...rect.fills[0], color: '#ff0000' }] },
      },
    }

    type DeferredRender = {
      doc: DesignDocument
      zoom: number
      resolve: (value: Awaited<ReturnType<KernelClient['render']>>) => void
    }
    const queue: DeferredRender[] = []
    vi.spyOn(KernelClient.prototype as unknown as { startWorker(): void }, 'startWorker').mockImplementation(() => {})
    vi.spyOn(KernelClient.prototype, 'render').mockImplementation((doc, options) => {
      return new Promise((resolve) => {
        queue.push({ doc, zoom: options.view.zoom, resolve })
      })
    })
    vi.spyOn(KernelClient.prototype, 'cancelPreview').mockImplementation(() => {})
    vi.spyOn(KernelClient.prototype, 'dispose').mockImplementation(() => {})
    if (typeof window.matchMedia !== 'function') {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      })
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => {
      if (kind !== '2d') return null
      return {
        clearRect() {},
        drawImage() {},
        putImageData() {},
      } as unknown as CanvasRenderingContext2D
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext)
    if (typeof globalThis.ImageData === 'undefined') {
      Object.defineProperty(globalThis, 'ImageData', {
        configurable: true,
        value: class FakeImageData {
          constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
        },
      })
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const presentations: (PresentedFrame | null)[] = []

    const makeResult = (width: number, height: number) => ({
      backend: 'cpu' as const,
      bytes: new Uint8Array(width * height * 4),
      milliseconds: 1,
      compileMs: 0.2,
      renderMs: 0.8,
      drawCalls: 1,
      triangles: 2,
      reason: '',
      description: '',
      stats: { nodes: 1 },
    })

    const renderSurface = async (doc: DesignDocument, zoom: number) => {
      await act(async () => {
        root.render(
          <ReferenceSurface
            backend="cpu"
            document={doc}
            pageId={doc.pages[0].id}
            width={800}
            height={600}
            view={{ x: 0, y: 0, zoom }}
            requestedView={{ x: 0, y: 0, zoom }}
            grid={false}
            onPresentation={(frame) => presentations.push(frame)}
          />,
        )
      })
    }

    try {
      // 1. Complete initial doc_v0 @ zoom = 1
      await renderSurface(docV0, 1)
      expect(queue).toHaveLength(1)
      await act(async () => {
        queue.shift()!.resolve(makeResult(800, 600) as never)
        await Promise.resolve()
      })
      expect(presentations.at(-1)?.document).toBe(docV0)

      // 2. Edit doc_v0 -> doc_v1 @ zoom = 1 (starts render for doc_v1 @ zoom = 1)
      await renderSurface(docV1, 1)
      expect(queue).toHaveLength(1)
      expect(queue[0].doc).toBe(docV1)

      // 3. Immediately zoom out to zoom = 0.5 BEFORE doc_v1 @ zoom = 1 resolves
      await renderSurface(docV1, 0.5)

      // 4. doc_v1 @ zoom = 1 completes while live camera is zoom = 0.5
      await act(async () => {
        queue.shift()!.resolve(makeResult(800, 600) as never)
        await Promise.resolve()
      })

      // Must accept the freshly computed doc_v1 frame instead of discarding it
      // against stale doc_v0 coverage!
      expect(presentations.at(-1)?.document).toBe(docV1)
    } finally {
      await act(async () => root.unmount())
      host.remove()
    }
  })

  test('Defect 2: CameraReprojection cold command jump from 25600% to 100% avoids 256x canvas-vs-stage tear', () => {
    const canvasHost = document.createElement('div')
    canvasHost.dataset.testid = 'canvas'
    const surfaceHost = document.createElement('div')
    const canvas = document.createElement('canvas')
    const stage = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    stage.setAttribute('class', 'stage')
    surfaceHost.append(canvas)
    canvasHost.append(surfaceHost, stage)
    document.body.append(canvasHost)

    const projection = new CameraReprojection(canvas, surfaceHost)
    try {
      const bounds = { x: 0, y: 0, width: 1000, height: 800 }
      const backing = {
        presentationId: 'high-zoom',
        view: { x: -128000, y: -25600, zoom: 256 },
        width: 1000,
        height: 800,
        dpr: 2,
        interaction: false,
        ids: [1],
      }
      projection.update(backing, backing.view, 1000, 800, true, bounds, false, false)

      // Live camera jumps to 100% via Cmd+0 / Cmd+1 (cold history)
      const target = { x: 0, y: 0, zoom: 1 }
      const overlayCam = referenceOverlayCamera({
        cpu: false,
        live: target,
        presented: backing.view,
        scopeMatches: true,
        editPreview: false,
        viewport: { width: 1000, height: 800 },
      })
      expect(overlayCam).toEqual(target)
      stage.style.setProperty('--canvas-chrome-x', `${overlayCam.x}px`)
      stage.style.setProperty('--canvas-chrome-y', `${overlayCam.y}px`)
      stage.style.setProperty('--canvas-chrome-zoom', String(overlayCam.zoom))

      const result = projection.update(backing, target, 1000, 800, true, bounds, false, true)
      expect(projection.holdingCommandJump).toBe(false)
      expect(result.active).toBe(true)
      expect(result.view).toEqual(target)
      expect(canvas.dataset.cameraReprojected).toBe('true')
      expect(canvas.style.transform).toContain(`scale(${1 / 256})`)
      expect(JSON.parse(canvas.dataset.projectedCamera ?? '{}')).toEqual(target)
      // Stage stays aligned at scale(1) with the reprojected canvas (no 256x tear).
      expect(stage.style.transform).toContain('scale(1)')
    } finally {
      projection.dispose()
      canvasHost.remove()
    }
  })

  test('Defect 3: ResidentCompositeSurface reprojects visible doc_v0 canvas across immediate 100%->25600% zoom after edit without deferring doc_v1', async () => {
    const docV0 = blank('Resident edit+zoom')
    const rect = node('rectangle', 0, 0, 100, 100)
    docV0.nodes = { [rect.id]: rect }
    docV0.pages[0].children = [rect.id]
    const docV1: DesignDocument = {
      ...docV0,
      nodes: { [rect.id]: { ...rect, transform: [1, 0, 0, 1, 20, 0] } },
    }
    const pageId = docV0.pages[0].id

    const hadOffscreen = 'OffscreenCanvas' in globalThis
    const hadBitmapCtx = 'ImageBitmapRenderingContext' in globalThis
    if (!hadOffscreen) {
      Object.defineProperty(globalThis, 'OffscreenCanvas', {
        configurable: true,
        value: class FakeOffscreenCanvas { constructor(public width: number, public height: number) {} },
      })
    }
    if (!hadBitmapCtx) {
      Object.defineProperty(globalThis, 'ImageBitmapRenderingContext', {
        configurable: true,
        value: class FakeBitmapCtx {},
      })
    }
    const transferFromImageBitmap = vi.fn()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string) => {
      if (kind === 'bitmaprenderer') return { transferFromImageBitmap } as unknown as ImageBitmapRenderingContext
      return null
    }) as unknown as typeof HTMLCanvasElement.prototype.getContext)

    const canvasHost = document.createElement('div')
    canvasHost.dataset.testid = 'canvas'
    const stage = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    stage.setAttribute('class', 'stage')
    const mount = document.createElement('div')
    canvasHost.append(mount, stage)
    document.body.append(canvasHost)

    const client = {
      presentationInputOwner: '',
      attachPresentation: vi.fn(),
      present: vi.fn(),
      acceptPresentation: vi.fn(),
      releasePresented: vi.fn(),
      importPresentation: vi.fn(),
      presentationDiagnosticsEnabled: () => false,
      onPresentation: undefined as ((stats: Record<string, unknown>) => void) | undefined,
    }
    const tile = { key: 't0', serial: 1, gpuTile: 10, x: 0, y: 0, width: 256, height: 256, zoom: 2, gutter: 0, document: docV0, revision: 1 }
    const items = [{ tile, active: true, layer: 0 }]

    const root = createRoot(mount)
    const renderAt = async (doc: DesignDocument, view: { x: number; y: number; zoom: number }, rev: number, presentedDoc: DesignDocument) => {
      stage.style.setProperty('--canvas-chrome-x', `${view.x}px`)
      stage.style.setProperty('--canvas-chrome-y', `${view.y}px`)
      stage.style.setProperty('--canvas-chrome-zoom', String(view.zoom))
      await act(async () => {
        root.render(
          <ResidentCompositeSurface
            client={client as never}
            items={items as never}
            view={view}
            width={1000}
            height={800}
            dpr={2}
            pageId={pageId}
            rasterProfile="analytic"
            backend="webgpu"
            sourceDocument={doc}
            presentationEpoch={1}
            contentRevision={rev}
            translationItems={items as never}
            allowPageTranslation={true}
            allowPanPreview={true}
            zoomInputActive={view.zoom > 1}
            onReady={() => {}}
            onGone={() => {}}
            onFailure={(msg) => { throw new Error(msg) }}
            presentation={{
              document: presentedDoc,
              pageId,
              epoch: 1,
              view: { x: 0, y: 0, zoom: 1 },
              width: 1000,
              height: 800,
              pixelRatio: 2,
              rasterProfile: 'analytic',
              managed: false,
              grid: false,
              checkerboard: false,
              pixelPreview: 0,
            } as never}
          />,
        )
      })
    }

    try {
      // 1. Initial doc_v0 @ 100% accepted
      await renderAt(docV0, { x: 0, y: 0, zoom: 1 }, 1, docV0)
      expect(client.present).toHaveBeenCalledTimes(1)
      const firstId = client.present.mock.calls[0][0].presentationId
      await act(async () => {
        client.onPresentation?.({
          bitmap: { width: 2000, height: 1600, close: vi.fn() },
          presented: {
            presentationId: firstId,
            presentationToken: 1,
            view: { x: 0, y: 0, zoom: 1 },
            width: 1000,
            height: 800,
            dpr: 2,
            interaction: false,
            preview: false,
            ids: [10],
          },
        })
      })

      // 2. Edit doc_v0 -> doc_v1 AND immediately jump zoom 1 -> 256 before doc_v1 arrives
      const zoom256 = { x: -12000, y: -8000, zoom: 256 }
      await renderAt(docV1, zoom256, 2, docV1)
      const canvas = mount.querySelector<HTMLCanvasElement>('canvas.kernel-compositor')!
      // Canvas must CSS-reproject to 256x in sync with svg.stage instead of freezing at 100%!
      expect(canvas.dataset.cameraReprojected).toBe('true')
      expect(canvas.style.transform).toContain('scale(256)')
      expect(JSON.parse(canvas.dataset.projectedCamera ?? '{}')).toEqual(zoom256)
      // Must still submit doc_v1 to the worker (never deferred by doc_v0)
      expect(client.present.mock.calls.length).toBeGreaterThanOrEqual(2)
      const secondId = client.present.mock.calls.at(-1)![0].presentationId

      // 3. When doc_v1 @ 256x arrives, it must be accepted immediately (never vetoed by doc_v0)
      await act(async () => {
        client.onPresentation?.({
          bitmap: { width: 2000, height: 1600, close: vi.fn() },
          presented: {
            presentationId: secondId,
            presentationToken: 2,
            view: zoom256,
            width: 1000,
            height: 800,
            dpr: 2,
            interaction: false,
            preview: false,
            ids: [10],
          },
        })
      })
      expect(canvas.dataset.cameraReprojected).toBe('false')
      expect(canvas.style.transform).toBe('')
    } finally {
      await act(async () => root.unmount())
      canvasHost.remove()
      if (!hadOffscreen) delete (globalThis as Record<string, unknown>).OffscreenCanvas
      if (!hadBitmapCtx) delete (globalThis as Record<string, unknown>).ImageBitmapRenderingContext
    }
  })
})

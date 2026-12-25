// @vitest-environment jsdom
// Regression suite for Linux CPU canvas/preview issues #5822, #5791, #5490, and #5354.
// Verification scope: jsdom + Vitest unit/mounted tests exercising KernelClient
// watchdogs, reference-zoom-frame slot/preview selection, ReferenceSurface /
// KernelSurface timeout recovery and undo invalidation (not real Linux Electron GPU).
import React, { act } from 'react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node, type DesignDocument } from './model'
import { paperDocument } from './sketch-appearance'
import { KERNEL_ERROR_CODES } from './kernel/error-codes'
import { PREVIEW_SILENCE_MS } from './kernel/gpu-cold-start'
import {
  REFERENCE_RESIZE_PREVIEW_MAX_PIXELS,
  coveringReferenceIndex,
  nextReferenceSlot,
  referenceCameraPreviewMaxPixels,
  referenceMutationPreviewMaxPixels,
} from './kernel/reference-zoom-frame'
import type { KernelClient as RealKernelClient, KernelOptions, KernelResult } from './kernel/client'

type SurfaceJob = {
  document: DesignDocument
  options: { width: number; height: number; pageId: string; view: { x: number; y: number; zoom: number } }
  resolve: (result: unknown) => void
  reject: (error: unknown) => void
  settled: boolean
}

const surfaceState = vi.hoisted(() => ({
  jobs: [] as SurfaceJob[],
  markers: new WeakMap<object, number>(),
  cancels: 0,
}))

vi.mock('./kernel/client', async (original) => {
  const actual = await original<typeof import('./kernel/client')>()
  class MockSurfaceKernelClient {
    render(document: DesignDocument, options: SurfaceJob['options']) {
      return new Promise((resolve, reject) => {
        surfaceState.jobs.push({ document, options, resolve, reject, settled: false })
      })
    }
    cancelPreview() {
      surfaceState.cancels++
    }
    bindNavigationInput() {
      return () => {}
    }
    releaseRetainedDocument() {}
    dispose() {}
  }
  return {
    ...actual,
    backendPreference: () => 'cpu',
    gpuColdStartReference: false,
    renderExecutionPolicy: {
      desktopDisplay: false,
      desktopFullMath: true,
      cpuOnly: true,
      hdrCompositing: false,
      imageMips: false,
      imageAtlas: false,
    },
    KernelClient: MockSurfaceKernelClient,
  }
})

vi.mock('./kernel/ProgressiveSurface', () => ({ ProgressiveSurface: () => null }))
vi.mock('./kernel/use-navigation-zoom', () => ({
  useNavigationZoom: () => ({
    active: false,
    suspended: false,
    panEnabled: false,
    zoomingIn: false,
    zoomingOut: false,
    panAfterZoomOut: false,
    sample: undefined,
  }),
}))
vi.mock('./kernel/presentation', async (original) => ({
  ...(await original<typeof import('./kernel/presentation')>()),
  useDevicePixelRatio: () => 1,
  useDisplayCapability: () => undefined,
}))

import { KernelSurface, ReferenceSurface, type PresentedFrame } from './kernel/Surface'

const flush = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve()
}

function makeDoc(name: string, count = 1): DesignDocument {
  const doc = blank(name)
  const children: string[] = []
  for (let i = 0; i < count; i++) {
    const item = node('rectangle', 10 + i * 12, 10 + i * 12, 16, 16)
    item.name = i === 0 ? 'Print icon' : `Print icon ${i + 1}`
    doc.nodes[item.id] = item
    children.push(item.id)
  }
  doc.pages[0].children = children
  return doc
}

function resolveSurfaceJob(job: SurfaceJob) {
  expect(job.settled).toBe(false)
  job.settled = true
  const marker = surfaceState.markers.get(job.document) ?? 0
  job.resolve({
    backend: 'cpu' as const,
    bytes: new Uint8Array(job.options.width * job.options.height * 4).fill(marker),
    milliseconds: 12,
    renderMs: 12,
    compileMs: 0,
    drawCalls: 1,
    triangles: 2,
    stats: { nodes: 1 },
    reason: '',
  })
}

function rejectSurfaceJob(job: SurfaceJob, error: Error | string) {
  expect(job.settled).toBe(false)
  job.settled = true
  job.reject(typeof error === 'string' ? new Error(error) : error)
}

describe('pure reference-zoom-frame scheduling (#5791, #5354, #5490)', () => {
  test('#5791 / #5354: high-zoom command jumps past 2x scale schedule a bounded preview even when overview geometrically covers the target', () => {
    const overview = { view: { x: 100, y: 80, zoom: 0.697 }, width: 1200, height: 800 }
    // Shift+2 to 10x10 Vector 2 at 9340% lies completely inside the 69.7% overview box.
    const zoomed9340 = { x: 600 - 1125 * 93.4, y: 400 - 265 * 93.4, zoom: 93.4 }
    expect(referenceCameraPreviewMaxPixels({
      requested: zoomed9340,
      frames: [overview],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      commandCamera: true,
    })).toBe(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS)

    // #5354: Fit Selection from 4091% -> 1265% with 50% overview retained.
    const overview50 = { view: { x: 0, y: 0, zoom: 0.5 }, width: 1200, height: 800 }
    const tight4091 = { view: { x: -4000, y: -3000, zoom: 40.91 }, width: 1200, height: 800 }
    const fit1265 = { x: -1200, y: -900, zoom: 12.65 }
    expect(referenceCameraPreviewMaxPixels({
      requested: fit1265,
      frames: [overview50, tight4091],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      commandCamera: true,
    })).toBe(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS)

    // Negative controls: Shift+1 back to retained 69.7% overview or within-2x zoom needs no extra pass.
    expect(referenceCameraPreviewMaxPixels({
      requested: overview.view,
      frames: [overview],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      commandCamera: true,
    })).toBeUndefined()
    expect(referenceCameraPreviewMaxPixels({
      requested: { x: 50, y: 40, zoom: 1.0 },
      frames: [overview],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      commandCamera: true,
    })).toBeUndefined()
    expect(referenceCameraPreviewMaxPixels({
      requested: zoomed9340,
      frames: [overview],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      commandCamera: false,
    })).toBeUndefined()
  })

  test('#5490: nextReferenceSlot recycles preview slots and stale-revision overviews before evicting current-zoom undo frames', () => {
    const doc0 = { id: 'doc0' }
    const doc1 = { id: 'doc1' }
    const doc2 = { id: 'doc2' }
    const overview0 = { view: { x: 0, y: 0, zoom: 0.5 }, width: 1200, height: 800, document: doc0, preview: false }
    const preview0 = { view: { x: -100, y: -50, zoom: 13.831 }, width: 1200, height: 800, document: doc0, preview: true }
    const exact0 = { view: { x: -100, y: -50, zoom: 13.831 }, width: 1200, height: 800, document: doc0, preview: false }

    // Paste (doc1) while displaying exact0 (slot 2): must recycle dead preview slot 1.
    expect(nextReferenceSlot([overview0, preview0, exact0], 2, { currentDocument: doc1 })).toBe(1)

    const exact1 = { view: { x: -100, y: -50, zoom: 13.831 }, width: 1200, height: 800, document: doc1, preview: false }
    // Follow-up edit (doc2) while displaying exact1 (slot 1): must evict stale off-zoom overview0 (slot 0),
    // keeping both exact1 (displayed) and exact0 (current-zoom undo snapshot) intact.
    expect(nextReferenceSlot([overview0, exact1, exact0], 1, { currentDocument: doc2 })).toBe(0)
  })

  test('#5490: coveringReferenceIndex picks crisp 1383.1% retained undo frame over blurry 50% overview on 100% coverage tie', () => {
    const live = { x: 600 - 1322 * 13.831, y: 400 - 154 * 13.831, zoom: 13.831 }
    const overview = { view: { x: 0, y: 0, zoom: 0.5 }, width: 1200, height: 800 }
    const crispUndo = { view: live, width: 1200, height: 800 }
    // Slot 1 (latest pasted frame) was invalidated (null); slots 0 and 2 both cover 100%.
    expect(coveringReferenceIndex(live, [overview, null, crispUndo], 1200, 800, 1)).toBe(2)
  })

  test('#5490: referenceMutationPreviewMaxPixels schedules bounded preview only when no usable-scale retained slot exists', () => {
    const view = { x: -100, y: -50, zoom: 13.831 }
    const crisp = { view, width: 1200, height: 800 }
    const distantOverview = { view: { x: 0, y: 0, zoom: 0.5 }, width: 1200, height: 800 }

    expect(referenceMutationPreviewMaxPixels({
      requested: view,
      frames: [null, null, null],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      mutationPreviewEligible: true,
    })).toBe(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS)

    // Distant overview exceeds 2x scale limit, so bounded preview still runs.
    expect(referenceMutationPreviewMaxPixels({
      requested: view,
      frames: [distantOverview],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      mutationPreviewEligible: true,
    })).toBe(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS)

    // Crisp retained frame already covers target within 2x scale: skip redundant preview.
    expect(referenceMutationPreviewMaxPixels({
      requested: view,
      frames: [crisp],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      mutationPreviewEligible: true,
    })).toBeUndefined()

    // Small viewport or ineligible edit keeps exact-only path.
    expect(referenceMutationPreviewMaxPixels({
      requested: view,
      frames: [],
      width: 300,
      height: 200,
      pixelRatio: 1,
      mutationPreviewEligible: true,
    })).toBeUndefined()
    expect(referenceMutationPreviewMaxPixels({
      requested: view,
      frames: [],
      width: 1200,
      height: 800,
      pixelRatio: 1,
      mutationPreviewEligible: false,
    })).toBeUndefined()
  })
})

describe('mounted ReferenceSurface & KernelSurface CPU preview/recovery/undo (#5822, #5791, #5490, #5354)', () => {
  let root: Root | undefined
  let host: HTMLDivElement
  let presented: (PresentedFrame | null)[]
  const paintedByCanvas = new WeakMap<HTMLCanvasElement, number>()
  let originalMatchMedia: PropertyDescriptor | undefined
  let originalImageData: PropertyDescriptor | undefined
  let originalActFlag: unknown

  function activeCanvasMarker(): number | undefined {
    const visible = host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')
    expect(visible).toHaveLength(1)
    return paintedByCanvas.get(visible[0])
  }

  beforeEach(() => {
    originalActFlag = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    })
    originalImageData = Object.getOwnPropertyDescriptor(globalThis, 'ImageData')
    Object.defineProperty(globalThis, 'ImageData', {
      configurable: true,
      value: class FakeImageData {
        data: Uint8ClampedArray
        constructor(data: Uint8ClampedArray, public width: number, public height: number) {
          this.data = data
        }
      },
    })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      return {
        putImageData: (image: { data: Uint8ClampedArray }) => paintedByCanvas.set(this, image.data[0]),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
      }
    } as unknown as HTMLCanvasElement['getContext'])
    host = document.createElement('div')
    document.body.append(host)
    surfaceState.jobs.length = 0
    surfaceState.cancels = 0
    surfaceState.markers = new WeakMap()
    presented = []
    root = createRoot(host)
  })

  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    root = undefined
    host.remove()
    if (originalMatchMedia) Object.defineProperty(window, 'matchMedia', originalMatchMedia)
    else delete (window as unknown as { matchMedia?: unknown }).matchMedia
    if (originalImageData) Object.defineProperty(globalThis, 'ImageData', originalImageData)
    else delete (globalThis as unknown as { ImageData?: unknown }).ImageData
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: unknown }).IS_REACT_ACT_ENVIRONMENT = originalActFlag
    vi.restoreAllMocks()
  })

  test('#5822: cold inline prototype preview recovers automatically from first CPU timeout via bounded preview + exact pass, and fails closed if retry also times out', async () => {
    const doc = makeDoc('117', 2)
    surfaceState.markers.set(doc, 77)
    const onPresentation = (frame: PresentedFrame | null) => { presented.push(frame) }
    const onRenderFailure = vi.fn()
    const props = {
      document: doc,
      pageId: doc.pages[0].id,
      width: 800,
      height: 600,
      view: { x: 0, y: 0, zoom: 0.75 },
      grid: false,
      suppressLoadingPlaceholder: true,
      gpuFallbackOnBusy: true,
      onPresentation,
      onRenderFailure,
    }

    await act(async () => {
      root?.render(React.createElement(KernelSurface, props))
      await flush()
    })
    expect(surfaceState.jobs).toHaveLength(1)
    expect(surfaceState.jobs[0].options.width).toBe(800)
    expect(surfaceState.jobs[0].options.height).toBe(600)

    // Cold inline preview hits the 30s watchdog timeout.
    rejectSurfaceJob(surfaceState.jobs[0], '画布预览超时，请重试或切换渲染后端')
    await act(async () => { await flush() })

    // Must not fail closed immediately or strand the inline preview white blank:
    // automatically queues a bounded low-density recovery preview first.
    expect(onRenderFailure).not.toHaveBeenCalled()
    expect(host.querySelector('.kernel-status.error')).toBeNull()
    expect(host.querySelector('.kernel-first-frame')).toBeNull()
    expect(surfaceState.jobs).toHaveLength(2)
    const recoveryPreview = surfaceState.jobs[1]
    expect(recoveryPreview.options.width * recoveryPreview.options.height)
      .toBeLessThanOrEqual(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS + 800 + 600)

    // Preview resolves promptly -> dashboard pixels appear immediately before exact finishes.
    resolveSurfaceJob(recoveryPreview)
    await act(async () => { await flush() })
    expect(activeCanvasMarker()).toBe(77)
    expect(host.querySelector('.kernel-presentation')?.getAttribute('data-presentation-state')).toBe('preview')
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')

    // Exact full-res pass runs right behind the preview and certifies readiness.
    expect(surfaceState.jobs).toHaveLength(3)
    const exactFollowUp = surfaceState.jobs[2]
    expect(exactFollowUp.options.width).toBe(800)
    expect(exactFollowUp.options.height).toBe(600)
    resolveSurfaceJob(exactFollowUp)
    await act(async () => { await flush() })
    expect(host.querySelector('.kernel-presentation')?.getAttribute('data-presentation-state')).toBe('ready')
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
    expect(host.querySelector('.kernel-status.error')).toBeNull()
    expect(onRenderFailure).not.toHaveBeenCalled()
  })

  test('#5822 / #5791 negative control: persistent CPU timeout fails closed after one bounded recovery attempt, and Shift+2 clears the stale red timeout banner', async () => {
    const doc = makeDoc('117', 1)
    surfaceState.markers.set(doc, 88)
    const onRenderFailure = vi.fn()
    const baseProps = {
      document: doc,
      pageId: doc.pages[0].id,
      width: 1000,
      height: 800,
      view: { x: 0, y: 0, zoom: 0.697 },
      grid: false,
      onRenderFailure,
    }

    await act(async () => {
      root?.render(React.createElement(KernelSurface, baseProps))
      await flush()
    })
    expect(surfaceState.jobs).toHaveLength(1)
    rejectSurfaceJob(surfaceState.jobs[0], '画布预览超时，请重试或切换渲染后端')
    await act(async () => { await flush() })
    expect(surfaceState.jobs).toHaveLength(2)

    // Even the bounded recovery preview times out: must fail closed without queueing a 3rd job.
    rejectSurfaceJob(surfaceState.jobs[1], '画布预览超时，请重试或切换渲染后端')
    await act(async () => { await flush() })
    expect(surfaceState.jobs).toHaveLength(2)
    expect(onRenderFailure).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.kernel-status.error')?.textContent).toContain('画布预览超时')
    expect(host.querySelector('.kernel-first-frame')?.textContent).toBe('画布暂未绘制完成')

    // User presses Shift+2 to zoom to 9340%: stale red timeout banner must clear immediately while rendering.
    await act(async () => {
      root?.render(React.createElement(KernelSurface, {
        ...baseProps,
        view: { x: -10000, y: -5000, zoom: 93.4 },
        commandCamera: true,
      }))
      await flush()
    })
    expect(surfaceState.jobs).toHaveLength(3)
    expect(host.querySelector('.kernel-status.error')).toBeNull()
    expect(host.querySelector('.kernel-first-frame')).toBeNull()
    resolveSurfaceJob(surfaceState.jobs[2])
    await act(async () => { await flush() })
    expect(activeCanvasMarker()).toBe(88)
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  })

  test('#5791: Shift+2 from 69.7% overview to 9340% Vector 2 paints a bounded preview first instead of waiting for full-res exact pass', async () => {
    const doc = makeDoc('117', 1)
    surfaceState.markers.set(doc, 42)
    const overviewView = { x: 100, y: 80, zoom: 0.697 }
    const zoom9340 = { x: 600 - 1125 * 93.4, y: 400 - 265 * 93.4, zoom: 93.4 }

    await act(async () => {
      root?.render(React.createElement(ReferenceSurface, {
        document: doc,
        pageId: doc.pages[0].id,
        width: 1200,
        height: 800,
        view: overviewView,
        grid: false,
        backend: 'cpu',
        onPresentation: (frame) => { presented.push(frame) },
      }))
      await flush()
    })
    expect(surfaceState.jobs).toHaveLength(1)
    resolveSurfaceJob(surfaceState.jobs[0])
    await act(async () => { await flush() })
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')

    // Shift+2 command zoom to 9340% on tiny 10x10 layer inside the overview bounds.
    await act(async () => {
      root?.render(React.createElement(ReferenceSurface, {
        document: doc,
        pageId: doc.pages[0].id,
        width: 1200,
        height: 800,
        view: zoom9340,
        grid: false,
        backend: 'cpu',
        commandCamera: true,
        onPresentation: (frame) => { presented.push(frame) },
      }))
      await flush()
    })
    expect(surfaceState.jobs).toHaveLength(2)
    const previewJob = surfaceState.jobs[1]
    expect(previewJob.options.width * previewJob.options.height)
      .toBeLessThanOrEqual(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS + 1200 + 800)

    resolveSurfaceJob(previewJob)
    await act(async () => { await flush() })
    expect(presented.at(-1)).toMatchObject({ document: doc, preview: true, view: zoom9340 })
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')

    expect(surfaceState.jobs).toHaveLength(3)
    expect(surfaceState.jobs[2].options.width).toBe(1200)
    expect(surfaceState.jobs[2].options.height).toBe(800)
    resolveSurfaceJob(surfaceState.jobs[2])
    await act(async () => { await flush() })
    expect(presented.at(-1)).toMatchObject({ document: doc, preview: false, view: zoom9340 })
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  })

  test('#5490: Undo paste at 1383.1% after overview -> Shift+2 immediately restores crisp pre-paste pixels instead of stale duplicate or blurry overview', async () => {
    const docBefore = makeDoc('01有料素材', 1)
    const docPasted = makeDoc('01有料素材', 2)
    docPasted.id = docBefore.id
    docPasted.pages[0].id = docBefore.pages[0].id
    surfaceState.markers.set(docBefore, 15)
    surfaceState.markers.set(docPasted, 99)

    let historyListener: ((document?: DesignDocument) => void) | undefined
    const subscribeHistoryChanges = (listener: (document?: DesignDocument) => void) => {
      historyListener = listener
      return () => { historyListener = undefined }
    }
    const overviewView = { x: 0, y: 0, zoom: 0.5 }
    const zoom1383 = { x: 600 - 1322 * 13.831, y: 400 - 154 * 13.831, zoom: 13.831 }

    const renderAt = async (document: DesignDocument, view: typeof overviewView, commandCamera = false) => {
      await act(async () => {
        root?.render(React.createElement(ReferenceSurface, {
          document,
          pageId: docBefore.pages[0].id,
          width: 1200,
          height: 800,
          view,
          grid: false,
          backend: 'cpu',
          commandCamera,
          subscribeHistoryChanges,
          onPresentation: (frame) => { presented.push(frame) },
        }))
        await flush()
      })
    }

    // 1. Render 50% overview into slot 0.
    await renderAt(docBefore, overviewView)
    resolveSurfaceJob(surfaceState.jobs[0])
    await act(async () => { await flush() })

    // 2. Shift+2 to 1383.1% -> preview into slot 1, exact into slot 2.
    await renderAt(docBefore, zoom1383, true)
    expect(surfaceState.jobs).toHaveLength(2)
    resolveSurfaceJob(surfaceState.jobs[1])
    await act(async () => { await flush() })
    expect(surfaceState.jobs).toHaveLength(3)
    resolveSurfaceJob(surfaceState.jobs[2])
    await act(async () => { await flush() })
    expect(activeCanvasMarker()).toBe(15)

    // 3. Paste Print icon -> docPasted must recycle dead preview slot 1 (preserving slot 2 = docBefore @ 1383.1%).
    await renderAt(docPasted, zoom1383)
    expect(surfaceState.jobs).toHaveLength(4)
    resolveSurfaceJob(surfaceState.jobs[3])
    await act(async () => { await flush() })
    expect(activeCanvasMarker()).toBe(99)

    // 4. Ctrl+Z Undo -> immediately switches to crisp slot 2 (docBefore @ 1383.1%), not slot 0 (50% overview)
    // and not stale docPasted, with NO redundant low-res preview pass.
    await act(async () => {
      historyListener?.(docBefore)
    })
    await renderAt(docBefore, zoom1383)
    expect(activeCanvasMarker()).toBe(15)
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-camera-zoom')).toBe(String(zoom1383.zoom))
    expect(presented.at(-1)?.document).toBe(docBefore)
    expect(surfaceState.jobs).toHaveLength(5)
    expect(surfaceState.jobs[4].options.width).toBe(1200)
    expect(surfaceState.jobs[4].options.height).toBe(800)

    resolveSurfaceJob(surfaceState.jobs[4])
    await act(async () => { await flush() })
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  })

  test('#5490: uncached structural deletion / undo schedules a fast bounded preview first, while same-authored layout switch stays exact-only', async () => {
    const docPasted = makeDoc('01有料素材', 2)
    docPasted.pages[0].background = '#ffffff'
    const docDeleted = makeDoc('01有料素材', 1)
    docDeleted.id = docPasted.id
    docDeleted.pages[0].id = docPasted.pages[0].id
    docDeleted.pages[0].background = '#ffffff'
    surfaceState.markers.set(docPasted, 99)
    surfaceState.markers.set(docDeleted, 15)
    const zoom1383 = { x: -500, y: -200, zoom: 13.831 }

    const renderDoc = async (document: DesignDocument) => {
      await act(async () => {
        root?.render(React.createElement(ReferenceSurface, {
          document,
          pageId: docPasted.pages[0].id,
          width: 1200,
          height: 800,
          view: zoom1383,
          grid: false,
          backend: 'cpu',
          onPresentation: (frame) => { presented.push(frame) },
        }))
        await flush()
      })
    }

    // Start directly on docPasted (docDeleted was never in retainedFrames).
    await renderDoc(docPasted)
    resolveSurfaceJob(surfaceState.jobs[0])
    await act(async () => { await flush() })
    expect(activeCanvasMarker()).toBe(99)

    // Negative control: same-authored Sketch paper projection switch stays exact-only.
    const sketchPaper = paperDocument(docPasted, docPasted.pages[0].id, '#f5f5f5')
    surfaceState.markers.set(sketchPaper, 99)
    await renderDoc(sketchPaper)
    expect(surfaceState.jobs).toHaveLength(2)
    expect(surfaceState.jobs[1].options.width).toBe(1200)
    expect(surfaceState.jobs[1].options.height).toBe(800)
    resolveSurfaceJob(surfaceState.jobs[1])
    await act(async () => { await flush() })

    // Structural deletion removes the duplicate node -> fast bounded preview runs first!
    await renderDoc(docDeleted)
    expect(surfaceState.jobs).toHaveLength(3)
    const previewJob = surfaceState.jobs[2]
    expect(previewJob.options.width * previewJob.options.height)
      .toBeLessThanOrEqual(REFERENCE_RESIZE_PREVIEW_MAX_PIXELS + 1200 + 800)
    resolveSurfaceJob(previewJob)
    await act(async () => { await flush() })
    expect(activeCanvasMarker()).toBe(15)
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('false')

    // Exact full-res frame follows immediately and certifies detail readiness.
    expect(surfaceState.jobs).toHaveLength(4)
    expect(surfaceState.jobs[3].options.width).toBe(1200)
    expect(surfaceState.jobs[3].options.height).toBe(800)
    resolveSurfaceJob(surfaceState.jobs[3])
    await act(async () => { await flush() })
    expect(host.querySelector('.kernel-reference')?.getAttribute('data-detail-ready')).toBe('true')
  })

  test('#5822: small-viewport inline preview recovers via one exact retry and fails closed on second timeout', async () => {
    const doc = makeDoc('117-mobile', 1)
    surfaceState.markers.set(doc, 63)
    const onRenderFailure = vi.fn()
    const props = {
      document: doc,
      pageId: doc.pages[0].id,
      width: 375,
      height: 600,
      view: { x: 0, y: 0, zoom: 1 },
      grid: false,
      suppressLoadingPlaceholder: true,
      gpuFallbackOnBusy: true,
      onRenderFailure,
    }
    await act(async () => {
      root?.render(React.createElement(KernelSurface, props))
      await flush()
    })
    expect(surfaceState.jobs).toHaveLength(1)
    rejectSurfaceJob(surfaceState.jobs[0], '画布预览超时，请重试或切换渲染后端')
    await act(async () => { await flush() })
    expect(surfaceState.jobs).toHaveLength(2)
    expect(surfaceState.jobs[1].options.width).toBe(375)
    expect(surfaceState.jobs[1].options.height).toBe(600)
    expect(onRenderFailure).not.toHaveBeenCalled()

    // Second timeout fails closed.
    rejectSurfaceJob(surfaceState.jobs[1], '画布预览超时，请重试或切换渲染后端')
    await act(async () => { await flush() })
    expect(surfaceState.jobs).toHaveLength(2)
    expect(onRenderFailure).toHaveBeenCalledTimes(1)
    expect(host.querySelector('.kernel-status.error')?.textContent).toContain('画布预览超时')
  })
})

describe('KernelClient cancelled-predecessor watchdog renewal (#5791, #5354, #5822)', () => {
  let originalWorker: PropertyDescriptor | undefined

  class FakeWorker {
    static instances: FakeWorker[] = []
    messages: Array<{ id?: number; command?: string }> = []
    onmessage?: (event: { data: unknown }) => void
    onerror?: ((event: { message?: string }) => void) | null
    onmessageerror?: () => void
    terminated = false
    constructor() {
      FakeWorker.instances.push(this)
    }
    postMessage(value: { id?: number; command?: string }) {
      if (value.command === 'wasm-module') return
      this.messages.push(value)
    }
    terminate() {
      this.terminated = true
    }
  }

  beforeEach(() => {
    FakeWorker.instances = []
    originalWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: FakeWorker })
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalWorker) Object.defineProperty(globalThis, 'Worker', originalWorker)
    else delete (globalThis as unknown as { Worker?: unknown }).Worker
  })

  test('draining a client-cancelled predecessor renews queued preview watchdogs once, while duplicate/unknown replies never extend a stall', async () => {
    vi.useFakeTimers()
    const { KernelClient } = await vi.importActual<typeof import('./kernel/client')>('./kernel/client')
    const client: RealKernelClient = new KernelClient()
    const worker = FakeWorker.instances[0]
    const doc = makeDoc('117', 1)
    const options: KernelOptions = {
      pageId: doc.pages[0].id,
      width: 1200,
      height: 800,
      view: { x: 0, y: 0, zoom: 40.91 },
      transparent: false,
      grid: false,
      livePreview: true,
    }
    try {
      // Request #1 starts and is superseded by Fit Selection (1265%).
      const first = client.render(doc, options, false, 'cpu')
      const firstCancelled = expect(first).rejects.toThrow(KERNEL_ERROR_CODES.PREVIEW_CANCELLED)
      const firstId = worker.messages[0].id
      expect(typeof firstId).toBe('number')

      client.cancelPreview()
      await firstCancelled

      // Request #2 queues behind Request #1 inside the worker.
      const second = client.render(doc, { ...options, view: { x: 0, y: 0, zoom: 12.65 } }, false, 'cpu')
      const secondMsg = worker.messages.find(msg => typeof msg.id === 'number' && msg.id !== firstId)
      expect(secondMsg?.id).toBeDefined()

      // 20s pass while Request #1 unwinds inside the worker; then Request #1 posts its terminal cancellation reply.
      await vi.advanceTimersByTimeAsync(20_000)
      worker.onmessage?.({ data: { id: firstId, error: KERNEL_ERROR_CODES.PREVIEW_CANCELLED } })

      // Request #2 now has a full fresh 30s execution window, so it survives past t=30s and completes at t=45s.
      await vi.advanceTimersByTimeAsync(25_000)
      expect(worker.terminated).toBe(false)
      worker.onmessage?.({
        data: {
          id: secondMsg?.id,
          backend: 'cpu',
          buffer: new ArrayBuffer(0),
          milliseconds: 15,
          compileMs: 0,
          renderMs: 15,
          drawCalls: 0,
          triangles: 0,
          stats: { nodes: 1 },
        },
      })
      const result: KernelResult = await second
      expect(result.backend).toBe('cpu')

      // Negative control: a stalled request is NOT kept alive by duplicate cancelled replies or unknown IDs.
      const third = client.render(doc, { ...options, view: { x: 10, y: 0, zoom: 12.65 } }, false, 'cpu')
      const thirdRejected = expect(third).rejects.toThrow(/预览超时/)
      const thirdMsg = worker.messages.at(-1)
      await vi.advanceTimersByTimeAsync(20_000)
      worker.onmessage?.({ data: { id: firstId, error: KERNEL_ERROR_CODES.PREVIEW_CANCELLED } })
      worker.onmessage?.({ data: { id: (thirdMsg?.id ?? 0) + 99, error: KERNEL_ERROR_CODES.PREVIEW_CANCELLED } })
      await vi.advanceTimersByTimeAsync(PREVIEW_SILENCE_MS - 20_000)
      await thirdRejected
      expect(worker.terminated).toBe(true)
    } finally {
      client.dispose()
    }
  })

  test('render-worker emits CPU live-preview liveness milestones without altering exact PNG export path', () => {
    const workerSource = readFileSync(path.resolve(__dirname, './kernel/render-worker.ts'), 'utf8')
    expect(workerSource).toContain(
      "if (backend === 'cpu' && !request.png && !request.readback && (request.options?.livePreview === true || !!request.options?.tileViewport)) reportWorkProgress(1)",
    )
    expect(workerSource).toContain(
      'if (!request.png && !request.readback && livePreview) reportWorkProgress(1)',
    )
  })
})

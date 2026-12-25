// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { scene } from './geometry'
import { blank, node, paint, type Paint } from './model'
import { nestedPrototypeView } from './prototype-nested-scroll'
import { Overlay } from './PrototypeOverlay'
import {
  computeFigmaPreviewMetrics,
  computeInitialInlineSize,
  computeInlinePreviewArea,
  fitInlinePreviewWindow,
} from './prototype-preview-layout'
import { findPrototypeGifFill, PrototypeGifFromFill, PrototypeVideoFromFill } from './prototype-player-media'
import { computeVideoLocalClipPath, PrototypeVideoLayer } from './PrototypeVideoLayer'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { TransparentOverlay } from './TransparentOverlay'
import { resetSharedTransparentOverlayClientForTest, warmTransparentOverlayClient } from './transparent-overlay-client'

type DeferredRender = {
  resolve: (result: { bytes: Uint8Array }) => void
  reject: (reason: unknown) => void
}

const mockKernelState = vi.hoisted(() => ({
  constructed: 0,
  disposed: 0,
  pending: [] as DeferredRender[],
  immediate: true,
  renderCalls: 0,
}))

vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => React.createElement('div', { 'data-testid': 'mock-kernel-surface' }),
}))

vi.mock('./kernel/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./kernel/client')>()
  return {
    ...actual,
    KernelClient: class {
      fatalError: Error | undefined = undefined
      constructor() {
        mockKernelState.constructed += 1
      }
      render = vi.fn(() => {
        mockKernelState.renderCalls += 1
        if (mockKernelState.immediate) {
          return Promise.resolve({ bytes: new Uint8Array([137, 80, 78, 71]) })
        }
        return new Promise<{ bytes: Uint8Array }>((resolve, reject) => {
          mockKernelState.pending.push({ resolve, reject })
        })
      })
      dispose() {
        mockKernelState.disposed += 1
      }
    },
  }
})

const GIF_DATA_URI = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'
const POSTER_DATA_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const VIDEO_DATA_URI = 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28y'
const GIF_REF = 'fd-raster:11111111-1111-1111-1111-111111111111'
const POSTER_REF = 'fd-raster:22222222-2222-2222-2222-222222222222'
const MISSING_REF = 'fd-raster:33333333-3333-3333-3333-333333333333'

let root: Root
let host: HTMLDivElement
const originalWorker = globalThis.Worker
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL
const originalAnimate = HTMLElement.prototype.animate

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  mockKernelState.constructed = 0
  mockKernelState.disposed = 0
  mockKernelState.pending = []
  mockKernelState.immediate = true
  mockKernelState.renderCalls = 0
  resetSharedTransparentOverlayClientForTest()
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: 1 })
  let blobSeq = 0
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => `blob:test-${++blobSeq}` })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  Object.defineProperty(window.HTMLMediaElement.prototype, 'play', { configurable: true, value: vi.fn(() => Promise.resolve()) })
  Object.defineProperty(window.HTMLMediaElement.prototype, 'pause', { configurable: true, value: vi.fn() })
  Object.defineProperty(window.HTMLMediaElement.prototype, 'load', { configurable: true, value: vi.fn() })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  resetSharedTransparentOverlayClientForTest()
  host.remove()
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: originalWorker })
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL })
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: originalAnimate })
  vi.restoreAllMocks()
})

async function flush(times = 6) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve()
  })
}

describe('#6662 defect 1: warm shared KernelClient and pixel-ready enter animation for TransparentOverlay', () => {
  test('reuses one shared warm KernelClient across overlay mounts, swaps, and pre-warming', async () => {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: function MockWorker() {} })
    const releaseWarm = warmTransparentOverlayClient()
    expect(mockKernelState.constructed).toBe(1)

    const doc = blank('Warm overlay')
    const modalA = node('frame', 0, 0, 280, 190)
    modalA.radii = [16, 16, 16, 16]
    const modalB = node('frame', 320, 0, 280, 190)
    modalB.radii = [16, 16, 16, 16]
    doc.nodes[modalA.id] = modalA
    doc.nodes[modalB.id] = modalB
    doc.pages[0].children = [modalA.id, modalB.id]

    await act(async () => {
      root.render(
        <TransparentOverlay doc={doc} pageId={doc.pages[0].id} id={modalA.id} box={{ x: 0, y: 0, width: 280, height: 190 }} zoom={1} />,
      )
    })
    await flush()
    expect(host.querySelector('img')).not.toBeNull()
    expect(mockKernelState.constructed).toBe(1)

    // Unmount and mount a swapped overlay -> still reuses the exact same warm KernelClient.
    await act(async () => { root.render(null) })
    await act(async () => {
      root.render(
        <TransparentOverlay doc={doc} pageId={doc.pages[0].id} id={modalB.id} box={{ x: 320, y: 0, width: 280, height: 190 }} zoom={1} />,
      )
    })
    await flush()
    expect(host.querySelector('img')).not.toBeNull()
    expect(mockKernelState.constructed).toBe(1)
    expect(mockKernelState.disposed).toBe(0)
    releaseWarm()
  })

  test('PrototypeOverlay waits for TransparentOverlay first-frame pixels before starting enter animation', async () => {
    mockKernelState.immediate = false
    const animateSpy = vi.fn((_frames: Keyframe[] | PropertyIndexedKeyframes | null, _options?: number | KeyframeAnimationOptions) => ({ cancel: vi.fn() }) as unknown as Animation)
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animateSpy })

    const doc = blank('Overlay animation readiness')
    const modal = node('frame', 0, 0, 280, 190)
    modal.name = 'ModalSheet'
    modal.radii = [16, 16, 16, 16]
    modal.fills = [paint('#1f2937')]
    doc.nodes[modal.id] = modal
    doc.pages[0].children = [modal.id]
    const entries = scene(doc, doc.pages[0].id)

    await act(async () => {
      root.render(
        <div data-prototype-overlay={modal.id}>
          <Overlay
            sketch={false}
            motion={{ style: 'dissolve', duration: 180, serial: 1 }}
            doc={doc}
            id={modal.id}
            pageId={doc.pages[0].id}
            entries={entries}
            box={{ x: 0, y: 0, width: 280, height: 190 }}
            zoom={1}
            blocked={() => false}
            dispatch={() => {}}
            hotspotEvents={() => ({})}
          />
        </div>,
      )
    })
    await flush()

    // While first frame PNG is still pending, enter animation must NOT burn on an empty container.
    expect(mockKernelState.pending).toHaveLength(1)
    expect(host.querySelector('img')).toBeNull()
    expect(animateSpy).not.toHaveBeenCalled()
    const overlayEl = host.querySelector<HTMLElement>('.prototype-overlay')
    expect(overlayEl?.style.opacity).toBe('0')

    // Complete first-frame PNG render -> <img> mounts, opacity clears, and enter animation begins now.
    await act(async () => {
      mockKernelState.pending[0].resolve({ bytes: new Uint8Array([137, 80, 78, 71]) })
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })

    expect(host.querySelector('img')).not.toBeNull()
    expect(overlayEl?.style.opacity).toBe('')
    expect(animateSpy).toHaveBeenCalledTimes(1)
    expect(animateSpy.mock.calls[0]?.[1]).toEqual({ duration: 180 })
  })
})

describe('#6662 defect 2: no white 1px bleed under fractional scale and 1024x700 mini-preview toolbar clearance', () => {
  test('chrome-polish.css does not hardcode white background on prototype-scroll', () => {
    const cssPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), 'chrome-polish.css')
    const css = readFileSync(cssPath, 'utf8')
    const rule = css.match(/\.prototype-device-frame\s+\[data-testid="prototype-scroll"\]\s*\{[^}]*\}/)?.[0] ?? ''
    expect(rule).not.toBe('')
    expect(rule).not.toMatch(/background\s*:\s*#fff\b/i)
  })

  test('fractional scale floors viewport dimensions so dark frames never expose a 1px white strip', () => {
    // 360x640 dark HomeScreen inside a 1024x700 Present stage (~563px tall -> zoom ~0.88 -> 360 * zoom = 316.8)
    const metrics = computeFigmaPreviewMetrics({
      frameWidth: 360,
      frameHeight: 640,
      stageWidth: 984,
      stageHeight: 563,
      scaleMode: 'fit',
    })
    expect(metrics.width).toBeLessThanOrEqual(360 * metrics.zoom + 1e-6)
    expect(metrics.height).toBeLessThanOrEqual(640 * metrics.zoom + 1e-6)
    expect(metrics.width).toBe(316)
    expect(metrics.height).toBe(563)
  })

  test('1024x700 inline mini-preview default dock stays strictly above the bottom floating toolbar band', () => {
    const preferred = computeInitialInlineSize(360, 640, 1024, 700)
    const area = computeInlinePreviewArea(1024, 700, { left: 240, top: 42, right: 784, bottom: 700 })
    const docked = fitInlinePreviewWindow(area, preferred, null)
    expect(area.defaultBottom).toBe(588)
    expect(docked.top).toBeGreaterThanOrEqual(area.top)
    expect(docked.top + docked.height).toBeLessThanOrEqual(area.defaultBottom)
    expect(docked.top + docked.height).toBeLessThanOrEqual(588)
  })
})

describe('#6662 defect 3: fd-raster GIF/poster resolution, GIF transform/opacity/clip, and Sketch custom viewport video clip', () => {
  test('findPrototypeGifFill and PrototypeGifFromFill resolve fd-raster GIFs and preserve transform, opacity, radii, and clipPath', async () => {
    const doc = blank('Dedup GIF')
    doc.designSystem = emptySystem()
    doc.designSystem.rasterAssets = { [GIF_REF]: GIF_DATA_URI }
    const screen = node('frame', 0, 0, 400, 600)
    const scroller = node('frame', 20, 20, 160, 120)
    scroller.prototypeOverflow = 'vertical'
    scroller.clip = true
    scroller.opacity = 0.5
    const gifNode = node('rectangle', 10, 10, 100, 80)
    const rad = (30 * Math.PI) / 180
    gifNode.transform = [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 10, 10]
    gifNode.opacity = 0.8
    gifNode.radii = [12, 12, 12, 12]
    const gifFill: Paint = { ...paint('#000000'), kind: 'image', opacity: 0.5, image: GIF_REF, fit: 'cover' }
    gifNode.fills = [gifFill]
    scroller.children = [gifNode.id]
    screen.children = [scroller.id]
    for (const item of [screen, scroller, gifNode]) doc.nodes[item.id] = item
    doc.pages[0].children = [screen.id]

    expect(findPrototypeGifFill(gifNode, doc)).toBe(gifFill)

    const nested = nestedPrototypeView(doc, screen.id, { [scroller.id]: { x: 0, y: 20 } }, true)
    const entries = scene(nested.doc, doc.pages[0].id)
    const table = new Map(entries.map(item => [item.id, item]))
    const gifEntry = table.get(gifNode.id)
    expect(gifEntry).toBeDefined()

    await act(async () => {
      root.render(
        <PrototypeGifFromFill
          document={nested.doc}
          entry={gifEntry!}
          node={nested.doc.nodes[gifNode.id]}
          frame={{ x: 0, y: 0 }}
          zoom={1}
          opacityRoot={screen.id}
          table={table}
          nestedRanges={nested.ranges}
        />,
      )
    })

    const img = host.querySelector<HTMLImageElement>(`[data-testid="prototype-gif-${gifNode.id}"]`)
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe(GIF_DATA_URI)
    expect(img?.style.transform).toContain('matrix(')
    expect(Number(img?.style.opacity)).toBeCloseTo(0.5 * 0.8 * 0.5, 4)
    expect(img?.style.clipPath).toMatch(/^polygon\(/)
    expect(img?.style.borderRadius).toBe('12px 12px 12px 12px')
  })

  test('PrototypeOverlay resolves fd-raster GIFs & video posters and clips videos to Sketch custom viewport', async () => {
    const doc = blank('Overlay media')
    doc.designSystem = emptySystem()
    doc.designSystem.rasterAssets = {
      [GIF_REF]: GIF_DATA_URI,
      [POSTER_REF]: POSTER_DATA_URI,
    }
    const overlayFrame = node('frame', 0, 0, 200, 300)
    overlayFrame.prototypeOverflow = 'vertical'
    overlayFrame.clip = true
    setSketchNodeBinding(doc, overlayFrame, 'sketchCustomViewport', JSON.stringify({ width: 200, height: 100 }))

    const gifNode = node('rectangle', 10, 10, 80, 60)
    gifNode.opacity = 0.6
    gifNode.radii = [8, 8, 8, 8]
    gifNode.fills = [{ ...paint('#000000'), kind: 'image', opacity: 0.5, image: GIF_REF, fit: 'contain' }]

    const videoNode = node('rectangle', 10, 80, 120, 80)
    videoNode.fills = [{
      ...paint('#000000'),
      kind: 'image',
      image: POSTER_REF,
      video: VIDEO_DATA_URI,
      fit: 'cover',
    }]

    overlayFrame.children = [gifNode.id, videoNode.id]
    for (const item of [overlayFrame, gifNode, videoNode]) doc.nodes[item.id] = item
    doc.pages[0].children = [overlayFrame.id]

    const entries = scene(doc, doc.pages[0].id)
    await act(async () => {
      root.render(
        <div data-prototype-overlay={overlayFrame.id}>
          <Overlay
            sketch={true}
            doc={doc}
            id={overlayFrame.id}
            pageId={doc.pages[0].id}
            entries={entries}
            box={{ x: 0, y: 0, width: 200, height: 100 }}
            zoom={1}
            blocked={() => false}
            dispatch={() => {}}
            hotspotEvents={() => ({})}
          />
        </div>,
      )
    })
    await flush()

    const gifEl = host.querySelector<HTMLImageElement>(`[data-testid="prototype-gif-${gifNode.id}"]`)
    expect(gifEl).not.toBeNull()
    expect(gifEl?.getAttribute('src')).toBe(GIF_DATA_URI)
    expect(Number(gifEl?.style.opacity)).toBeCloseTo(0.3, 4)
    expect(gifEl?.style.borderRadius).toBe('8px 8px 8px 8px')
    expect(gifEl?.style.transform).toContain('matrix(')

    const videoEl = host.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${videoNode.id}"]`)
    expect(videoEl).not.toBeNull()
    expect(videoEl?.getAttribute('poster')).toBe(POSTER_DATA_URI)
    // Video starts at y=80 (height 80 -> extends to y=160), while Sketch custom viewport height is 100 -> clipped to 20px height in local space!
    expect(videoEl?.style.clipPath).toContain('20px')

    // Direct computeVideoLocalClipPath also honors nestedRanges viewport override and PrototypeVideoLayer fails closed on missing fd-raster poster.
    const nested = nestedPrototypeView(doc, overlayFrame.id, {}, true, true, { width: 200, height: 100 })
    const table = new Map(scene(nested.doc, doc.pages[0].id).map(item => [item.id, item]))
    const clip = computeVideoLocalClipPath(nested.doc, table, table.get(videoNode.id)!, overlayFrame.id, nested.ranges)
    expect(clip).toContain('20px')

    await act(async () => {
      root.render(
        <PrototypeVideoLayer
          document={doc}
          nodeId="broken-poster"
          src={VIDEO_DATA_URI}
          poster={MISSING_REF}
          width={100}
          height={60}
          transform="matrix(1,0,0,1,0,0)"
          radii={[0, 0, 0, 0]}
        />,
      )
    })
    const brokenVideo = host.querySelector<HTMLVideoElement>('[data-testid="prototype-video-broken-poster"]')
    expect(brokenVideo?.getAttribute('poster')).toBeNull()

    // PrototypeVideoFromFill resolves fd-raster poster cleanly as well.
    await act(async () => {
      root.render(
        <PrototypeVideoFromFill
          document={nested.doc}
          entry={table.get(videoNode.id)!}
          node={nested.doc.nodes[videoNode.id]}
          frame={{ x: 0, y: 0 }}
          zoom={1}
          opacityRoot={overlayFrame.id}
          table={table}
          nestedRanges={nested.ranges}
        />,
      )
    })
    const fromFillVideo = host.querySelector<HTMLVideoElement>(`[data-testid="prototype-video-${videoNode.id}"]`)
    expect(fromFillVideo?.getAttribute('poster')).toBe(POSTER_DATA_URI)
  })
})

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { DesktopCloseFlow, type DesktopCloseContext } from './desktop-close-flow'
import { useLocalWindows } from './LocalWindows'
import { blank } from './model'
import { ResidentCompositeSurface } from './kernel/ResidentCompositeSurface'
import type { KernelClient } from './kernel/client'
import type { PresentedFrame } from './kernel/Surface'
import { installDom, installTestGlobals } from './test-dom'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.restoreAllMocks()
})

describe('DesktopCloseFlow error recovery', () => {
  test('responds allow=false to host when requestClose throws so window close never deadlocks', async () => {
    const respondToClose = vi.fn().mockResolvedValue({ accepted: true })
    const acknowledgeClose = vi.fn().mockResolvedValue({ accepted: true })
    const cancelClose = vi.fn()
    const notify = vi.fn()
    const ctx = {
      ready: true,
      startupError: '',
      switching: false,
      desktopBusy: false,
      desktopTransitioning: false,
      editor: { notify, state: { doc: blank('Doc'), busy: false }, interactionActive: false, sessionGeneration: 1 },
      desktop: { respondToClose, acknowledgeClose },
      desktopSession: {
        requestClose: vi.fn().mockRejectedValue(new Error('STORAGE_ERROR')),
        cancelClose,
        closeReady: false,
      },
      multipleWorkspaceTabs: false,
      documentChooser: { current: null },
      isModalActive: () => false,
      commitEdits: () => true,
      resumeEditor: () => {},
      cancelPrompt: () => {},
      dismissForLeave: () => {},
    } as unknown as DesktopCloseContext

    const flow = new DesktopCloseFlow()
    flow.handle({ requestId: 'req-err-1' }, ctx)
    await Promise.resolve()
    await Promise.resolve()
    await new Promise(resolve => setTimeout(resolve, 10))

    expect(acknowledgeClose).toHaveBeenCalledWith({ requestId: 'req-err-1', state: 'awaiting-user' })
    expect(cancelClose).toHaveBeenCalledTimes(1)
    expect(respondToClose).toHaveBeenCalledWith({ allow: false, requestId: 'req-err-1' })
    expect(notify).toHaveBeenCalledTimes(1)
  })
})

describe('#6563 Defect 3: ResidentCompositeSurface clears CSS reprojection, stage transform, and gaps on contract exit', () => {
  test('page switch, pixelPreview toggle, and drag start clear stale svg.stage transform and gaps', () => {
    const dom = installDom(['window', 'document', 'HTMLElement', 'HTMLCanvasElement', 'HTMLDivElement', 'SVGElement', 'Node', 'Element'])
    ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    cleanups.push(() => { ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false; vi.unstubAllGlobals(); dom.window.close() })

    vi.stubEnv('VITE_DESIGN_WORKER_OFFSCREEN_PRESENT', '0')
    cleanups.push(() => vi.unstubAllEnvs())

    const origOffscreen = (globalThis as Record<string, unknown>).OffscreenCanvas
    const origBitmapCtx = (globalThis as Record<string, unknown>).ImageBitmapRenderingContext
    class FakeOffscreen {
      width: number
      height: number
      constructor(w: number, h: number) { this.width = w; this.height = h }
    }
    class FakeBitmapCtx {
      transferFromImageBitmap() {}
    }
    ;(globalThis as Record<string, unknown>).OffscreenCanvas = FakeOffscreen
    ;(globalThis as Record<string, unknown>).ImageBitmapRenderingContext = FakeBitmapCtx
    const origGetContext = dom.window.HTMLCanvasElement.prototype.getContext
    ;(dom.window.HTMLCanvasElement.prototype as unknown as { getContext: (id: string) => unknown }).getContext = function (id: string) {
      if (id === 'bitmaprenderer') return new FakeBitmapCtx()
      return origGetContext.call(this, id as '2d')
    }
    cleanups.push(() => {
      ;(globalThis as Record<string, unknown>).OffscreenCanvas = origOffscreen
      ;(globalThis as Record<string, unknown>).ImageBitmapRenderingContext = origBitmapCtx
      dom.window.HTMLCanvasElement.prototype.getContext = origGetContext
    })

    const hostWrap = document.createElement('div')
    hostWrap.setAttribute('data-testid', 'canvas')
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('class', 'stage')
    svg.style.setProperty('--canvas-chrome-zoom', '1')
    svg.style.setProperty('--canvas-chrome-x', '0px')
    svg.style.setProperty('--canvas-chrome-y', '0px')
    const mount = document.createElement('div')
    hostWrap.append(mount, svg)
    document.body.append(hostWrap)
    cleanups.push(() => hostWrap.remove())

    let onPresentation: ((stats: Record<string, unknown>) => void) | undefined
    let lastPresentedFrame: { presentationId?: string } | undefined
    const client = {
      attachPresentation: vi.fn(),
      present: vi.fn((frame: { presentationId?: string }) => { lastPresentedFrame = frame }),
      releasePresented: vi.fn(),
      acceptPresentation: vi.fn(),
      presentationDiagnosticsEnabled: () => false,
      get onPresentation() { return onPresentation },
      set onPresentation(fn) { onPresentation = fn },
    } as unknown as KernelClient

    const doc = blank('Reprojection')
    const page1 = doc.pages[0].id
    const page2 = '20000000-0000-4000-8000-000000000002'
    doc.pages.push({ id: page2, name: 'Page 2', background: '#ffffff', children: [] })

    const makePresented = (overrides: Partial<PresentedFrame> = {}): PresentedFrame => ({
      document: doc,
      pageId: page1,
      epoch: 1,
      view: { x: 0, y: 0, zoom: 1 },
      width: 400,
      height: 300,
      pixelRatio: 2,
      rasterProfile: 'analytic',
      displayCapability: 'sdr',
      managed: false,
      ...overrides,
    })

    const root = createRoot(mount)
    cleanups.push(() => { act(() => { root.unmount() }) })

    const renderSurface = (overrides: Record<string, unknown> = {}) => {
      act(() => {
        root.render(
          <ResidentCompositeSurface
            client={client}
            items={[]}
            view={{ x: 0, y: 0, zoom: 1 }}
            width={400}
            height={300}
            dpr={2}
            pageId={page1}
            rasterProfile="analytic"
            backend="webgpu"
            onReady={() => {}}
            sourceDocument={doc}
            contentRevision={1}
            translationItems={[]}
            allowPageTranslation={false}
            onGone={() => {}}
            onFailure={() => {}}
            presentation={makePresented()}
            allowPanPreview={true}
            {...overrides}
          />,
        )
      })
    }

    renderSurface()
    const canvas = mount.querySelector('canvas.kernel-compositor') as HTMLCanvasElement
    expect(canvas).toBeTruthy()

    // Acknowledge an initial 1x frame at (0, 0, zoom=1)
    expect(lastPresentedFrame?.presentationId).toBeTruthy()
    act(() => {
      onPresentation?.({
        presented: {
          presentationId: lastPresentedFrame?.presentationId,
          view: { x: 0, y: 0, zoom: 1 },
          width: 400,
          height: 300,
          dpr: 2,
          ids: [],
          presentationToken: 1,
        },
        bitmap: { width: 800, height: 600, close() {} },
      })
    })

    // Zoom & pan to activate CSS reprojection, svg.stage transform, and gap masks
    renderSurface({ view: { x: 120, y: 40, zoom: 2 } })
    expect(canvas.dataset.cameraReprojected).toBe('true')
    expect(canvas.style.transform).toContain('scale(2)')
    expect(svg.style.transform).toContain('scale(2)')
    const visibleGapsBefore = [...mount.querySelectorAll<HTMLDivElement>('div[aria-hidden="true"]')]
      .filter(el => el.style.display === 'block').length
    expect(visibleGapsBefore).toBeGreaterThan(0)

    // 1. Switching pages MUST clear canvas transform, imageRendering, svg.stage transform, and gaps
    renderSurface({
      pageId: page2,
      view: { x: 120, y: 40, zoom: 2 },
      presentation: makePresented({ pageId: page2 }),
    })
    expect(canvas.dataset.cameraReprojected).toBe('false')
    expect(canvas.style.transform).toBe('')
    expect(canvas.style.imageRendering).toBe('')
    expect(svg.style.transform).toBe('')
    const visibleGapsAfterPage = [...mount.querySelectorAll<HTMLDivElement>('div[aria-hidden="true"]')]
      .filter(el => el.style.display === 'block').length
    expect(visibleGapsAfterPage).toBe(0)

    // Re-enter reprojection on page1, then toggle pixelPreview -> MUST clear everything
    renderSurface({ pageId: page1, view: { x: 120, y: 40, zoom: 2 }, presentation: makePresented({ pageId: page1 }) })
    expect(canvas.dataset.cameraReprojected).toBe('true')
    renderSurface({
      pageId: page1,
      view: { x: 120, y: 40, zoom: 2 },
      presentation: makePresented({ pageId: page1, pixelPreview: 1 }),
    })
    expect(canvas.dataset.cameraReprojected).toBe('false')
    expect(canvas.style.transform).toBe('')
    expect(svg.style.transform).toBe('')

    // Re-enter reprojection on page1, then start an interaction -> svg.stage transform MUST clear immediately
    renderSurface({ pageId: page1, view: { x: 120, y: 40, zoom: 2 }, presentation: makePresented({ pageId: page1 }) })
    expect(svg.style.transform).toContain('scale(2)')
    renderSurface({
      pageId: page1,
      view: { x: 120, y: 40, zoom: 2 },
      presentation: makePresented({ pageId: page1 }),
      interaction: { active: true, gestureKind: 'move', document: doc, epoch: 1, selection: [], control: { current: null }, onReady: () => {} },
    })
    expect(svg.style.transform).toBe('')
  })
})

describe('useLocalWindows exponential backoff on repeated observe errors', () => {
  test('backs off polling interval on consecutive STORAGE_ERROR failures and resets after recovery', async () => {
    vi.useFakeTimers()
    cleanups.push(() => vi.useRealTimers())
    const dom = installDom(['window', 'document', 'HTMLElement', 'HTMLDivElement', 'Node', 'Element'])
    ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    cleanups.push(() => { ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = false; vi.unstubAllGlobals(); dom.window.close() })

    let call = 0
    const observe = vi.fn().mockImplementation(async () => {
      call += 1
      if (call <= 3) return { status: 'error', code: 'STORAGE_ERROR', message: 'db busy' }
      return { status: 'ok', viewHash: 'h1', peers: [], documents: [], writable: true }
    })
    ;(dom.window as unknown as Record<string, unknown>).coreDesktop = { version: 1, live: { observe } }
    installTestGlobals({ coreDesktop: { version: 1, live: { observe } } })

    const doc = blank('Poll')
    const fakeEditor = {
      state: { doc, page: doc.pages[0].id, view: { x: 0, y: 0, zoom: 1 } },
      subscribe: () => () => {},
    }
    const fakeSession = { noteWorkspaceLease: vi.fn(), refreshLocalHead: vi.fn() }

    function Probe() {
      const state = useLocalWindows(fakeEditor as never, fakeSession as never, true)
      return <div data-error={state.error} />
    }
    const mount = document.createElement('div')
    document.body.append(mount)
    cleanups.push(() => mount.remove())
    const root = createRoot(mount)
    cleanups.push(() => { act(() => { root.unmount() }) })

    await act(async () => { root.render(<Probe />); await Promise.resolve(); await Promise.resolve() })
    expect(observe).toHaveBeenCalledTimes(1)

    // 1st failure -> 3s backoff (not 1s)
    await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
    expect(observe).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(observe).toHaveBeenCalledTimes(2)

    // 2nd failure -> 6s backoff
    await act(async () => { await vi.advanceTimersByTimeAsync(5500) })
    expect(observe).toHaveBeenCalledTimes(2)
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(observe).toHaveBeenCalledTimes(3)

    // 3rd failure -> 12s backoff, 4th call succeeds and clears error
    await act(async () => { await vi.advanceTimersByTimeAsync(11500) })
    expect(observe).toHaveBeenCalledTimes(3)
    await act(async () => { await vi.advanceTimersByTimeAsync(600) })
    expect(observe).toHaveBeenCalledTimes(4)
    expect(mount.querySelector('[data-error]')?.getAttribute('data-error')).toBe('')
  })
})

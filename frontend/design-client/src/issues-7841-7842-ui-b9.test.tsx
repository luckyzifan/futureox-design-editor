// @vitest-environment jsdom
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { WorkspaceRootBridge } from './desktop'
import { emptySystem } from './design-system'
import { Editor } from './engine'
import { ErrorBoundary } from './ErrorBoundary'
import { interfacePreference } from './interface-preference'
import type { SourceWorkspace } from './LargeDocumentWorkspace'
import { blank, node, paint, type Paint } from './model'
import {
  ExitingOverlayLayer,
  useExitingOverlays,
  type ActiveOverlayRenderSnapshot,
} from './prototype-overlay-transitions'
import {
  findPrototypeGifFill,
  findPrototypeVideoFill,
  resolvePrototypeGifUri,
} from './prototype-player-media'
import { SourceDocumentStatus } from './SourceDocumentStatus'
import { SourcePageInspector } from './SourcePageInspector'
import { installTestGlobals } from './test-dom'
import { resetSharedTransparentOverlayClientForTest } from './transparent-overlay-client'
import { TransparentOverlay } from './TransparentOverlay'
import { chooseWorkspaceRoot, WorkspaceRootControls } from './WorkspaceRootControls'

type DeferredRender = {
  resolve: (result: { bytes: Uint8Array }) => void
  reject: (reason: unknown) => void
}

const overlayMockState = vi.hoisted(() => ({
  calls: [] as Array<Record<string, unknown>>,
  pending: [] as DeferredRender[],
  immediate: true,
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
      render = vi.fn((_doc: unknown, options: Record<string, unknown>) => {
        overlayMockState.calls.push(options)
        if (overlayMockState.immediate) {
          return Promise.resolve({ bytes: new Uint8Array([137, 80, 78, 71]) })
        }
        return new Promise<{ bytes: Uint8Array }>((resolve, reject) => {
          overlayMockState.pending.push({ resolve, reject })
        })
      })
      dispose() {}
    },
  }
})

let root: Root
let host: HTMLDivElement
const originalAnimate = HTMLElement.prototype.animate
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL
const editors: Editor[] = []

async function flush(times = 6) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve()
  })
}

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.reset()
  overlayMockState.calls = []
  overlayMockState.pending = []
  overlayMockState.immediate = true
  resetSharedTransparentOverlayClientForTest()
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: 1 })
  let blobSeq = 0
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => `blob:b9-${++blobSeq}` })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => {
    root.unmount()
  })
  for (const ed of editors.splice(0)) ed.dispose()
  resetSharedTransparentOverlayClientForTest()
  host.remove()
  document.body.replaceChildren()
  interfacePreference.reset()
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: originalAnimate })
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreateObjectURL })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevokeObjectURL })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('#7841 WorkspaceRootControls, SourceDocumentStatus, SourcePageInspector, ErrorBoundary', () => {
  test('chooseWorkspaceRoot stays atomic on conflict/error/cancel and only invokes beforeActivate after activation succeeds', async () => {
    const events: string[] = []
    const beforeActivate = vi.fn(() => { events.push('beforeActivate') })
    const bridge: WorkspaceRootBridge = {
      status: vi.fn(),
      select: vi.fn(async () => {
        events.push('select')
        return { status: 'ok' as const, selectionId: 'sel-1', displayName: 'Work', isDefault: false }
      }),
      useDefault: vi.fn(),
      activate: vi.fn(async () => {
        events.push('activate')
        return { status: 'conflict' as const, code: 'windows_open', message: 'Other windows open' }
      }),
    }

    expect(await chooseWorkspaceRoot(bridge, false, beforeActivate)).toBe('Other windows open')
    expect(beforeActivate).not.toHaveBeenCalled()
    expect(events).toEqual(['select', 'activate'])

    bridge.activate = vi.fn(async () => ({ status: 'error' as const, code: 'io', message: 'Disk full' }))
    expect(await chooseWorkspaceRoot(bridge, false, beforeActivate)).toBe('Disk full')
    expect(beforeActivate).not.toHaveBeenCalled()

    bridge.activate = vi.fn(async () => ({ status: 'cancelled' as const }))
    expect(await chooseWorkspaceRoot(bridge, false, beforeActivate)).toBeUndefined()
    expect(beforeActivate).not.toHaveBeenCalled()

    events.length = 0
    bridge.activate = vi.fn(async () => {
      events.push('activate')
      return { status: 'ok' as const, restarting: true }
    })
    expect(await chooseWorkspaceRoot(bridge, false, beforeActivate)).toBeUndefined()
    expect(beforeActivate).toHaveBeenCalledOnce()
    expect(events).toEqual(['select', 'activate', 'beforeActivate'])
  })

  test('WorkspaceRootControls guards unmounted async choose callbacks and hides raw exception text', async () => {
    interfacePreference.set({ locale: 'en' })
    const bridge: WorkspaceRootBridge = {
      status: vi.fn(async () => ({ status: 'ok' as const, displayName: 'Project', isDefault: false, canSwitch: true })),
      select: vi.fn(),
      useDefault: vi.fn(),
      activate: vi.fn(),
    }

    // Rejecting choose shows localized fallback, not raw internal exception text.
    await act(async () => {
      root.render(
        <WorkspaceRootControls
          bridge={bridge}
          busy={false}
          onChoose={async () => { throw new Error('INTERNAL_IPC_EPIPE_SECRET') }}
        />,
      )
    })
    await flush()
    const switchBtn = host.querySelector<HTMLButtonElement>('.settings-btn-row button')!
    await act(async () => { switchBtn.click() })
    await flush()
    const alertText = host.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alertText).not.toContain('INTERNAL_IPC_EPIPE_SECRET')
    expect(alertText).toContain('Could not switch the local workspace. Try again.')

    // Unmounting while choose() is pending does not throw or touch state after unmount.
    let resolvePending: ((value?: string) => void) | undefined
    const pendingChoose = vi.fn(() => new Promise<string | undefined>(resolve => { resolvePending = resolve }))
    await act(async () => {
      root.render(<WorkspaceRootControls bridge={bridge} busy={false} onChoose={pendingChoose} />)
    })
    await flush()
    const btn = host.querySelector<HTMLButtonElement>('.settings-btn-row button')!
    await act(async () => { btn.click() })
    expect(pendingChoose).toHaveBeenCalledOnce()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => { root.render(null) })
    await act(async () => { resolvePending?.('late error') })
    await flush()
    expect(consoleError).not.toHaveBeenCalled()
  })

  test('SourceDocumentStatus adds type="button" to all 3 close buttons and prevents Save As concurrent re-entry', async () => {
    let finishExport: (() => void) | undefined
    const exportFile = vi.fn(() => new Promise<void>(resolve => { finishExport = resolve }))
    const baseSource = {
      error: '',
      notice: '文件已就绪',
      busy: false,
      warnings: ['Sketch extended RGB fills'],
      sourceChanged: true,
      exportFile,
      dismissSourceChanged: vi.fn(),
      dismissWarnings: vi.fn(),
    } as unknown as SourceWorkspace

    await act(async () => { root.render(<SourceDocumentStatus source={baseSource} />) })
    const closeButtons = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label^="关闭"]')]
    expect(closeButtons).toHaveLength(3)
    for (const btn of closeButtons) {
      expect(btn.getAttribute('type')).toBe('button')
    }

    const saveAs = host.querySelector<HTMLButtonElement>('[data-testid="source-changed-banner"] .source-window-action')!
    expect(saveAs.disabled).toBe(false)
    // Rapid double click before re-render only invokes exportFile once.
    await act(async () => {
      saveAs.click()
      saveAs.click()
    })
    expect(exportFile).toHaveBeenCalledTimes(1)
    expect(saveAs.disabled).toBe(true)

    await act(async () => { finishExport?.() })
    await flush()
    expect(saveAs.disabled).toBe(false)

    // When source.busy is true, Save As is disabled and ignores clicks.
    await act(async () => { root.render(<SourceDocumentStatus source={{ ...baseSource, busy: true } as unknown as SourceWorkspace} />) })
    const busySaveAs = host.querySelector<HTMLButtonElement>('[data-testid="source-changed-banner"] .source-window-action')!
    expect(busySaveAs.disabled).toBe(true)
    await act(async () => { busySaveAs.click() })
    expect(exportFile).toHaveBeenCalledTimes(1)
  })

  test('SourcePageInspector tolerates 1e-12 camera float drift while rejecting real camera mismatch and NaN', async () => {
    const ed = new Editor(blank('Source view float'))
    editors.push(ed)
    const view = ed.effectiveView()
    const makeSource = (shown: { x: number; y: number; zoom: number }) => ({
      hideNative: false,
      nativeCanvas: { snapshot: { roots: 1 }, status: { phase: 'ready' as const, done: 1, total: 1, sharp: true, view: shown } },
    }) as unknown as SourceWorkspace

    await act(async () => {
      root.render(<SourcePageInspector editor={ed} source={makeSource({ x: view.x + 1e-12, y: view.y - 1e-12, zoom: view.zoom + 1e-12 })} />)
    })
    expect(host.querySelector('.source-picture-state')?.getAttribute('data-sharp')).toBe('true')

    await act(async () => {
      root.render(<SourcePageInspector editor={ed} source={makeSource({ x: view.x + 5, y: view.y, zoom: view.zoom })} />)
    })
    expect(host.querySelector('.source-picture-state')?.getAttribute('data-sharp')).toBe('false')

    await act(async () => {
      root.render(<SourcePageInspector editor={ed} source={makeSource({ x: Number.NaN, y: view.y, zoom: view.zoom })} />)
    })
    expect(host.querySelector('.source-picture-state')?.getAttribute('data-sharp')).toBe('false')
  })

  test('ErrorBoundary disables panel retry during recovery, prevents concurrent onRecover, and does not reset on failed recovery', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let shouldThrow = true
    let resolveAutoRecover: (() => void) | undefined
    let failManualRecover = true
    const onRecover = vi.fn(() => {
      if (onRecover.mock.calls.length === 1) {
        return new Promise<void>(resolve => { resolveAutoRecover = resolve })
      }
      if (failManualRecover) return Promise.reject(new Error('recovery failed'))
      shouldThrow = false
      return Promise.resolve()
    })
    const onReset = vi.fn()
    function BrokenPanel() {
      if (shouldThrow) throw new Error('panel crash')
      return <div data-testid="panel-ok">Recovered</div>
    }

    await act(async () => {
      root.render(
        <ErrorBoundary variant="panel" label="测试面板" onRecover={onRecover} onReset={onReset}>
          <BrokenPanel />
        </ErrorBoundary>,
      )
    })

    const retryBtn = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="panel-error-boundary"] button')].find(b => b.textContent === '重试')!
    expect(onRecover).toHaveBeenCalledTimes(1)
    expect(retryBtn().disabled).toBe(true)

    // Clicking while auto-recovery is in flight cannot trigger a second concurrent onRecover.
    await act(async () => { retryBtn().click() })
    expect(onRecover).toHaveBeenCalledTimes(1)

    // Complete initial auto-recovery -> Retry button re-enables.
    await act(async () => { resolveAutoRecover?.() })
    await flush()
    expect(retryBtn().disabled).toBe(false)

    // Failed manual recovery keeps fallback mounted (no crash loop) and never calls onReset.
    await act(async () => { retryBtn().click() })
    await flush()
    expect(onRecover).toHaveBeenCalledTimes(2)
    expect(host.querySelector('[data-testid="panel-error-boundary"]')).not.toBeNull()
    expect(onReset).not.toHaveBeenCalled()
    expect(retryBtn().disabled).toBe(false)

    // Successful manual recovery resets cleanly.
    failManualRecover = false
    await act(async () => { retryBtn().click() })
    await flush()
    expect(onRecover).toHaveBeenCalledTimes(3)
    expect(host.querySelector('[data-testid="panel-ok"]')?.textContent).toBe('Recovered')
    expect(onReset).toHaveBeenCalledOnce()
  })
})

describe('#7842 prototype-overlay-transitions, prototype-player-media, TransparentOverlay', () => {
  test('useExitingOverlays keeps stable callbacks so parent re-renders do not cancel/restart ExitingOverlayLayer animation, and rejects non-finite durations', async () => {
    const cancelSpy = vi.fn()
    const animateSpy = vi.fn(() => ({ cancel: cancelSpy, onfinish: null as null | (() => void) }) as unknown as Animation)
    Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animateSpy })

    const doc = blank('Exiting overlay')
    const modal = node('frame', 0, 0, 200, 120)
    doc.nodes[modal.id] = modal
    doc.pages[0].children = [modal.id]

    const makeSnapshot = (duration: number): ActiveOverlayRenderSnapshot => ({
      id: modal.id,
      index: 0,
      pageId: doc.pages[0].id,
      box: { x: 0, y: 0, width: 200, height: 120 },
      left: 10,
      top: 10,
      zIndex: 5,
      backdrop: 'rgba(0,0,0,0.4)',
      transparent: false,
      sketch: false,
      motion: { style: 'dissolve', duration, serial: 1 },
      document: doc,
    })

    const removeRefs: Array<(key: string) => void> = []
    let triggerRerender: (() => void) | undefined
    let closeOverlay: (() => void) | undefined
    let openInvalidDuration: (() => void) | undefined

    function Harness() {
      const [overlays, setOverlays] = useState<ActiveOverlayRenderSnapshot[]>(() => [makeSnapshot(300)])
      const [tick, setTick] = useState(0)
      const { exitingOverlays, removeExitingOverlay } = useExitingOverlays({
        currentFrame: 'home',
        activeOverlays: overlays,
      })
      removeRefs.push(removeExitingOverlay)
      triggerRerender = () => setTick(v => v + 1)
      closeOverlay = () => setOverlays([])
      openInvalidDuration = () => setOverlays([makeSnapshot(Number.NaN)])
      return (
        <div data-tick={tick}>
          {exitingOverlays.map(item => (
            <ExitingOverlayLayer key={item.key} item={item} zoom={1} onDone={removeExitingOverlay} />
          ))}
        </div>
      )
    }

    await act(async () => { root.render(<Harness />) })
    await act(async () => { closeOverlay?.() })
    expect(host.querySelectorAll('[data-testid="prototype-exiting-overlay"]')).toHaveLength(1)
    const initialAnimateCount = animateSpy.mock.calls.length
    expect(initialAnimateCount).toBeGreaterThanOrEqual(1)

    // Unrelated parent re-renders must keep removeExitingOverlay referentially stable and never cancel/restart animation.
    await act(async () => { triggerRerender?.() })
    await act(async () => { triggerRerender?.() })
    expect(removeRefs.every(fn => fn === removeRefs[0])).toBe(true)
    expect(cancelSpy).not.toHaveBeenCalled()
    expect(animateSpy.mock.calls.length).toBe(initialAnimateCount)

    // Non-finite duration must not queue an exiting overlay.
    await act(async () => { openInvalidDuration?.() })
    await act(async () => { closeOverlay?.() })
    expect(host.querySelectorAll('[data-testid="prototype-exiting-overlay"]')).toHaveLength(1)
  })

  test('prototype-player-media selects the topmost visible GIF/video fill and matches uppercase GIF data URIs', () => {
    const gifBottom: Paint = { ...paint('#000000'), kind: 'image', image: 'data:image/gif;base64,BOTTOM' }
    const gifTop: Paint = { ...paint('#000000'), kind: 'image', image: 'data:image/GIF;base64,TOP' }
    const gifHidden: Paint = { ...paint('#000000'), kind: 'image', visible: false, image: 'data:image/gif;base64,HIDDEN' }
    const gifNode = node('rectangle', 0, 0, 100, 100)
    gifNode.fills = [gifBottom, gifTop, gifHidden]
    expect(findPrototypeGifFill(gifNode)).toBe(gifTop)

    const vidBottom: Paint = { ...paint('#000000'), kind: 'image', video: 'data:video/mp4;base64,BOTTOM' }
    const vidTop: Paint = { ...paint('#000000'), kind: 'image', video: 'data:video/mp4;base64,TOP' }
    const vidHidden: Paint = { ...paint('#000000'), kind: 'image', visible: false, video: 'data:video/mp4;base64,HIDDEN' }
    const vidNode = node('rectangle', 0, 0, 100, 100)
    vidNode.fills = [vidBottom, vidTop, vidHidden]
    expect(findPrototypeVideoFill(vidNode)).toBe(vidTop)

    expect(resolvePrototypeGifUri(undefined, 'data:image/GIF;base64,UPPER')).toBe('data:image/GIF;base64,UPPER')
    expect(resolvePrototypeGifUri(undefined, 'DATA:IMAGE/GIF;charset=binary;BASE64,PARAMS')).toBe('DATA:IMAGE/GIF;charset=binary;BASE64,PARAMS')
    expect(resolvePrototypeGifUri(undefined, 'data:image/png;base64,PNG')).toBeUndefined()

    const doc = blank('Raster GIF')
    doc.schemaVersion = 4
    doc.designSystem = emptySystem()
    const gifRef = 'fd-raster:11111111-1111-1111-1111-111111111111'
    doc.designSystem.rasterAssets = { [gifRef]: 'data:image/GIF;base64,EMBEDDED' }
    expect(resolvePrototypeGifUri(doc, gifRef)).toBe('data:image/GIF;base64,EMBEDDED')
  })

  test('TransparentOverlay guards non-finite zoom/box dimensions and clears stale error + ready state on retry', async () => {
    interfacePreference.set({ locale: 'en' })
    overlayMockState.immediate = false
    const doc = blank('Transparent retry')
    const frame = node('frame', 0, 0, 120, 80)
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    const readyStates: boolean[] = []

    // Non-finite zoom and dimensions must produce finite positive render dimensions.
    await act(async () => {
      root.render(
        <TransparentOverlay
          doc={doc}
          pageId={doc.pages[0].id}
          id={frame.id}
          box={{ x: Number.NaN, y: Number.POSITIVE_INFINITY, width: Number.NaN, height: 0 }}
          zoom={Number.NaN}
          onReadyStateChange={ready => readyStates.push(ready)}
        />,
      )
    })
    await flush()
    expect(overlayMockState.calls).toHaveLength(1)
    const firstCall = overlayMockState.calls[0]
    expect(Number.isFinite(firstCall.width as number)).toBe(true)
    expect(Number.isFinite(firstCall.height as number)).toBe(true)
    expect((firstCall.width as number)).toBeGreaterThanOrEqual(1)
    expect((firstCall.height as number)).toBeGreaterThanOrEqual(1)

    // Reject first attempt -> shows localized safe error (not raw secret) and ready === true.
    await act(async () => {
      overlayMockState.pending.shift()?.reject(new Error('RAW_WORKER_STACK_TRACE'))
    })
    await flush()
    const alert = host.querySelector('[role="alert"]')
    expect(alert?.textContent).toBe('Could not render the transparent overlay. Try again.')
    expect(alert?.textContent).not.toContain('RAW_WORKER_STACK_TRACE')
    expect(readyStates.at(-1)).toBe(true)

    // Retry with valid props -> immediately clears stale error & reports ready === false until resolved.
    await act(async () => {
      root.render(
        <TransparentOverlay
          doc={doc}
          pageId={doc.pages[0].id}
          id={frame.id}
          box={{ x: 0, y: 0, width: 120, height: 80 }}
          zoom={1}
          onReadyStateChange={ready => readyStates.push(ready)}
        />,
      )
    })
    await flush()
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(readyStates.at(-1)).toBe(false)

    await act(async () => {
      overlayMockState.pending.shift()?.resolve({ bytes: new Uint8Array([137, 80, 78, 71]) })
    })
    await flush()
    expect(host.querySelector('img')).not.toBeNull()
    expect(readyStates.at(-1)).toBe(true)
  })
})

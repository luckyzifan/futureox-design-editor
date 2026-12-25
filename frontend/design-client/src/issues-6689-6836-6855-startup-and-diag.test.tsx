import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { emptySystem } from './design-system'
import { ErrorBoundary } from './ErrorBoundary'
import { Editor } from './engine'
import { LocalDiagnosticsPanel, diagnosticDisplay } from './LocalDiagnosticsPanel'
import { useLocalWindows } from './LocalWindows'
import { localDiagnostics } from './local-diagnostics'
import { blank, blankForLocale } from './model'
import { installBuiltinSketchLibrariesIntoDocument } from './sketch-builtin-libraries'
import { installDom, installTestGlobals } from './test-dom'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) {
    const fn = cleanups.pop()
    fn?.()
  }
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('#6689 startup empty Sketch document and ErrorBoundary Retry recovery', () => {
  test('zero-node document with designSystem short-circuits kernelLayout and Sketch blank startup before layoutEngine does not crash App', async () => {
    vi.resetModules()
    const freshPicking = await import('./kernel/picking')
    // A freshly loaded module has not called ensureKernelLayoutEngine yet.
    expect(freshPicking.kernelLayoutReady()).toBe(false)

    // 1. A zero-node document with designSystem must short-circuit instead of throwing '布局内核尚未就绪'.
    const emptyWithSystem = blankForLocale('zh-CN')
    emptyWithSystem.designSystem = emptySystem()
    expect(Object.keys(emptyWithSystem.nodes)).toHaveLength(0)
    expect(() => freshPicking.kernelLayout(emptyWithSystem)).not.toThrow()

    // 2. Builtin Sketch libraries populate component master nodes, which is why constructing
    //    Editor(installBuiltinSketchLibrariesIntoDocument(...)) before layoutEngine threw '布局内核尚未就绪'.
    const sketchWithLibraries = installBuiltinSketchLibrariesIntoDocument(blankForLocale('zh-CN'))
    expect(Object.keys(sketchWithLibraries.nodes).length).toBeGreaterThan(0)
    expect(() => freshPicking.kernelLayout(sketchWithLibraries)).toThrow('布局内核尚未就绪')

    // 3. Deferring builtin libraries while !kernelLayoutReady() lets App mount cleanly to Home
    //    even when persisted localStorage has uiMode === 'sketch'.
    const dom = installDom([
      'window', 'document', 'navigator', 'HTMLElement', 'HTMLDivElement', 'HTMLButtonElement',
      'Element', 'Node', 'Event', 'CustomEvent', 'localStorage',
    ])
    installTestGlobals({
      IS_REACT_ACT_ENVIRONMENT: true,
      ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
      matchMedia: () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
    })
    cleanups.push(() => { dom.window.close() })
    window.localStorage.setItem('forma.interface-preferences.v1', JSON.stringify({ locale: 'zh-CN', uiMode: 'sketch' }))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    cleanups.push(() => consoleError.mockRestore())

    const { interfacePreference } = await import('./interface-preference')
    interfacePreference.set({ uiMode: 'sketch' })
    expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
    const { default: App } = await import('./App')
    const { ErrorBoundary: FreshErrorBoundary } = await import('./ErrorBoundary')

    const mount = document.createElement('div')
    document.body.append(mount)
    cleanups.push(() => mount.remove())
    const root = createRoot(mount)
    cleanups.push(() => { act(() => { root.unmount() }) })

    await act(async () => {
      root.render(
        <FreshErrorBoundary variant="root">
          <App />
        </FreshErrorBoundary>,
      )
      await Promise.resolve()
    })
    expect(mount.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
    expect(mount.textContent).not.toContain('界面渲染出现异常')
  })

  test('ErrorBoundary awaits onRecover before Retry so kernel-not-ready startup errors recover cleanly to Home', async () => {
    const dom = installDom(['window', 'document', 'HTMLElement', 'HTMLDivElement', 'Node', 'Element'])
    installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
    cleanups.push(() => { dom.window.close() })
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    cleanups.push(() => consoleError.mockRestore())

    let kernelReady = false
    let recoverCalls = 0
    const onRecover = vi.fn(async () => {
      recoverCalls += 1
      await Promise.resolve()
      kernelReady = true
    })
    function StartupView() {
      if (!kernelReady) throw new Error('布局内核尚未就绪')
      return <main data-testid="home-recovered">首页已恢复</main>
    }
    const mount = document.createElement('div')
    document.body.append(mount)
    cleanups.push(() => mount.remove())
    const root = createRoot(mount)
    cleanups.push(() => { act(() => { root.unmount() }) })

    await act(async () => {
      root.render(
        <ErrorBoundary variant="root" onRecover={onRecover}>
          <StartupView />
        </ErrorBoundary>,
      )
      await Promise.resolve()
    })
    expect(mount.querySelector('[data-testid="root-error-boundary"]')).not.toBeNull()
    expect(recoverCalls).toBeGreaterThanOrEqual(1)

    const retryButton = [...mount.querySelectorAll('button')].find(btn => btn.textContent === '重试')
    expect(retryButton).toBeTruthy()
    await act(async () => {
      retryButton?.click()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(mount.querySelector('[data-testid="root-error-boundary"]')).toBeNull()
    expect(mount.querySelector('[data-testid="home-recovered"]')?.textContent).toBe('首页已恢复')
  })
})

describe('#6836 LocalWindows polling circuit-breaker and diagnostic coalescing', () => {
  test('pauses background polling after 5 consecutive STORAGE_ERROR failures and resumes on window focus', async () => {
    vi.useFakeTimers()
    const dom = installDom(['window', 'document', 'HTMLElement', 'HTMLDivElement', 'Node', 'Element'])
    installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
    cleanups.push(() => { dom.window.close() })

    let focused = false
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)

    let failObserve = true
    const observe = vi.fn(async () => {
      if (failObserve) return { status: 'error' as const, code: 'STORAGE_ERROR', message: 'workspace missing' }
      return { status: 'ok' as const, viewHash: 'h-recovered', peers: [], documents: [], writable: true }
    })
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, live: { observe } }

    const doc = blank('Circuit')
    const fakeEditor = {
      state: { doc, page: doc.pages[0].id, view: { x: 0, y: 0, zoom: 1 } },
      subscribe: () => () => {},
    } as unknown as Editor
    const fakeSession = { noteWorkspaceLease: vi.fn(), refreshLocalHead: vi.fn() }

    function Probe() {
      const state = useLocalWindows(fakeEditor, fakeSession as never, true)
      return <div data-error={state.error} />
    }
    const mount = document.createElement('div')
    document.body.append(mount)
    cleanups.push(() => mount.remove())
    const root = createRoot(mount)
    cleanups.push(() => { act(() => { root.unmount() }) })

    await act(async () => { root.render(<Probe />); await Promise.resolve(); await Promise.resolve() })
    expect(observe).toHaveBeenCalledTimes(1)

    // Backoff schedule: 3s -> 6s -> 12s -> 24s -> 5th call trips circuit breaker when unfocused.
    for (const stepMs of [3_100, 6_100, 12_100, 24_100]) {
      await act(async () => { await vi.advanceTimersByTimeAsync(stepMs) })
    }
    expect(observe).toHaveBeenCalledTimes(5)

    // Advance 10 minutes: circuit breaker keeps polling paused (0 additional calls).
    await act(async () => { await vi.advanceTimersByTimeAsync(600_000) })
    expect(observe).toHaveBeenCalledTimes(5)

    // Recover storage and refocus window -> polling resumes and clears error.
    failObserve = false
    focused = true
    await act(async () => {
      window.dispatchEvent(new dom.window.Event('focus'))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(observe).toHaveBeenCalledTimes(6)
    expect(mount.querySelector('[data-error]')?.getAttribute('data-error')).toBe('')
  })

  test('localDiagnostics coalesces repeated identical STORAGE_ERROR bursts without evicting earlier history', async () => {
    await localDiagnostics.ready
    localDiagnostics.clear()
    localDiagnostics.record({ component: 'render', code: 'DEVICE_LOST' })
    for (let i = 0; i < 50; i += 1) {
      localDiagnostics.record({ component: 'desktop', code: 'STORAGE_ERROR' })
    }
    const snap = localDiagnostics.snapshot()
    // First event preserved, first two STORAGE_ERROR rows retained, remaining 48 coalesced into tail row count=49.
    expect(snap.records.length).toBe(3)
    expect(snap.records[0].code).toBe('DEVICE_LOST')
    expect(snap.records[1].code).toBe('STORAGE_ERROR')
    expect(snap.records[2].code).toBe('STORAGE_ERROR')
    expect(snap.records[2].count).toBe(49)
    expect(snap.dropped).toBe(0)
  })
})

describe('#6855 frontend worker crash diagnostics and LocalDiagnosticsPanel display', () => {
  test('document-preparation-worker error records WORKER_CRASHED without leaking worker paths', async () => {
    await localDiagnostics.ready
    localDiagnostics.clear()
    const dom = installDom(['window', 'document'])
    const prepWorkers: Array<{ onerror: ((e: { preventDefault(): void; message?: string }) => void) | null; terminate(): void; postMessage(): void }> = []
    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null
      onerror: ((e: { preventDefault(): void; message?: string }) => void) | null = null
      onmessageerror: (() => void) | null = null
      constructor() { prepWorkers.push(this) }
      postMessage() {}
      terminate() {}
    }
    installTestGlobals({ Worker: FakeWorker as unknown as typeof Worker })
    cleanups.push(() => { dom.window.close() })

    vi.resetModules()
    const diagMod = await import('./local-diagnostics')
    const identityMod = await import('./document-preparation-identity')
    vi.spyOn(identityMod, 'documentPreparationRuntime').mockReturnValue({
      build: { sourceSha256: 'c'.repeat(64), wasmInputSha256: 'd'.repeat(64) },
      wasmSha256: 'a'.repeat(64),
      fontSha256: 'b'.repeat(64),
    })
    const prepMod = await import('./document-preparation-worker-client')
    await diagMod.localDiagnostics.ready
    const before = diagMod.localDiagnostics.snapshot().records.length
    const controller = new AbortController()
    const promise = prepMod.requestDocumentPreparation(
      '{}',
      { documentId: 'doc-secret-1', version: 1, generation: 1, session: 1 },
      controller.signal,
    )
    expect(prepWorkers.length).toBeGreaterThanOrEqual(1)
    prepWorkers[0].onerror?.({ preventDefault() {}, message: 'RuntimeError: unreachable at /Users/alice/secret.wasm' })
    await expect(promise).rejects.toThrow('文档准备线程失败')
    const rows = diagMod.localDiagnostics.snapshot().records.slice(before)
    expect(rows.some(row => row.component === 'workspace' && row.code === 'WORKER_CRASHED')).toBe(true)
    expect(JSON.stringify(rows)).not.toContain('alice')
    expect(JSON.stringify(rows)).not.toContain('doc-secret-1')
  })

  test('KernelClient records WORKER_CRASHED on render worker crash and KERNEL_RESET_LOOP on budget exhaustion', async () => {
    const dom = installDom(['window', 'document'])
    const workers: Array<{
      onmessage: ((e: MessageEvent) => void) | null
      onerror: ((e: { message?: string }) => void) | null
      onmessageerror: (() => void) | null
      terminate(): void
      postMessage(): void
    }> = []
    class FakeRenderWorker {
      onmessage: ((e: MessageEvent) => void) | null = null
      onerror: ((e: { message?: string }) => void) | null = null
      onmessageerror: (() => void) | null = null
      constructor() { workers.push(this) }
      postMessage() {}
      terminate() {}
    }
    installTestGlobals({ Worker: FakeRenderWorker as unknown as typeof Worker })
    cleanups.push(() => { dom.window.close() })

    vi.resetModules()
    const diagMod = await import('./local-diagnostics')
    const kernelMod = await import('./kernel/client')
    await diagMod.localDiagnostics.ready
    diagMod.localDiagnostics.clear()

    const client = new kernelMod.KernelClient({ maxConsecutiveResets: 2, resetBackoffBaseMs: 0 })
    cleanups.push(() => client.dispose())
    expect(workers.length).toBeGreaterThanOrEqual(1)
    workers[0].onerror?.({ message: 'RuntimeError: unreachable at /Users/alice/render.wasm' })

    // Trigger a second request so KernelClient spawns a replacement worker, then crash it to hit KERNEL_RESET_LOOP.
    const pending = client.navigationCapture('snapshot').catch(() => undefined)
    expect(workers.length).toBeGreaterThanOrEqual(2)
    workers[1].onerror?.({ message: 'RuntimeError: unreachable again' })
    await pending

    const rows = diagMod.localDiagnostics.snapshot().records
    expect(rows.some(row => row.component === 'render' && row.code === 'WORKER_CRASHED')).toBe(true)
    expect(rows.some(row => row.component === 'render' && row.code === 'KERNEL_RESET_LOOP')).toBe(true)
    expect(JSON.stringify(rows)).not.toContain('alice')
    expect(JSON.stringify(rows)).not.toContain('render.wasm')
  })

  test('LocalDiagnosticsPanel displays new diagnostic code labels and coalesced repeat count badge', async () => {
    const dom = installDom(['window', 'document', 'HTMLElement', 'HTMLDivElement', 'Node', 'Element'])
    installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
    cleanups.push(() => { dom.window.close() })

    expect(diagnosticDisplay({ time: 1, severity: 'error', component: 'render', code: 'KERNEL_RESET_LOOP' }, 'zh-CN').code).toBe('渲染线程连续重置')
    expect(diagnosticDisplay({ time: 1, severity: 'error', component: 'render', code: 'WORKER_CRASHED' }, 'zh-CN').code).toBe('后台工作线程异常')
    expect(diagnosticDisplay({ time: 1, severity: 'error', component: 'desktop', code: 'SIDECAR_EXITED' }, 'zh-CN').code).toBe('本地服务进程退出')

    await localDiagnostics.ready
    localDiagnostics.clear()
    localDiagnostics.record({ component: 'desktop', code: 'STORAGE_ERROR', count: 42 })
    const mount = document.createElement('div')
    document.body.append(mount)
    cleanups.push(() => mount.remove())
    const root = createRoot(mount)
    cleanups.push(() => { act(() => { root.unmount() }) })
    await act(async () => { root.render(<LocalDiagnosticsPanel />) })
    expect(mount.textContent).toContain('×42')
  })
})

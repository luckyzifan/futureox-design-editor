// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from './ErrorBoundary'
import { KernelClient } from './kernel/client'
import { displayTextureBudgetBytes, DISPLAY_TEXTURE_BUDGET, MAX_DISPLAY_TEXTURE_BUDGET } from './kernel/gpu/display-budget'
import { displayTileBudget, maxDisplayTileBytes, MAX_DISPLAY_TILE_BYTES } from './kernel/tile-cache'

class MockWorker {
  static instances: MockWorker[] = []
  onmessage: ((event: { data: any }) => void) | null = null
  onerror: ((event: { message?: string }) => void) | null = null
  onmessageerror: (() => void) | null = null
  messages: any[] = []
  terminated = false
  constructor() {
    MockWorker.instances.push(this)
  }
  postMessage(message: any) {
    this.messages.push(message)
  }
  terminate() {
    this.terminated = true
  }
}

let mountedRoot: Root | null = null
let mountNode: HTMLElement | null = null
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  if (mountedRoot) {
    act(() => {
      mountedRoot!.unmount()
    })
    mountedRoot = null
  }
  mountNode?.remove()
  mountNode = null
  vi.unstubAllGlobals()
  MockWorker.instances.length = 0
})

describe('issue #2320: React ErrorBoundary isolation and content-free recovery', () => {
  it('isolates panel crash without unmounting sibling editor content or leaking raw error text', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let shouldThrow = true
      function FlakyPanel() {
        if (shouldThrow) throw new Error('SECRET_PATH_/private/doc-12345_BOOM')
        return <div data-testid="panel-recovered">panel ok</div>
      }
      mountNode = document.createElement('div')
      document.body.append(mountNode)
      mountedRoot = createRoot(mountNode)
      act(() => {
        mountedRoot!.render(
          <div>
            <div data-testid="editor-canvas">canvas stays alive</div>
            <ErrorBoundary scope="test-panel" variant="panel">
              <FlakyPanel />
            </ErrorBoundary>
          </div>,
        )
      })
      const canvas = mountNode.querySelector('[data-testid="editor-canvas"]')
      expect(canvas?.textContent).toBe('canvas stays alive')
      const alert = mountNode.querySelector('[data-testid="error-boundary-test-panel"]')
      expect(alert?.textContent).toContain('该面板暂时不可用')
      expect(alert?.textContent).not.toContain('SECRET_PATH_')
      expect(alert?.textContent).not.toContain('doc-12345')

      shouldThrow = false
      const retryButton = alert?.querySelector('button') as HTMLButtonElement | null
      expect(retryButton?.textContent).toBe('重试')
      act(() => {
        retryButton!.click()
      })
      expect(mountNode.querySelector('[data-testid="panel-recovered"]')?.textContent).toBe('panel ok')
    } finally {
      errSpy.mockRestore()
    }
  })
})

describe('issue #2320: KernelClient reset recovery, onmessageerror, and bounded reset loop circuit breaker', () => {
  it('restarts worker cleanly on gpuMemorySnapshot after reset and trips fail-closed KERNEL_RESET_LOOP on crash storms', async () => {
    vi.stubGlobal('Worker', MockWorker as unknown as typeof Worker)
    const client = new KernelClient({
      maxConsecutiveResets: 3,
      resetWindowMs: 10_000,
      resetBackoffBaseMs: 0,
      resetBackoffMaxMs: 0,
    })
    try {
      expect(MockWorker.instances).toHaveLength(1)
      // First crash via onmessageerror resets worker cleanly.
      MockWorker.instances[0].onmessageerror?.()
      expect(MockWorker.instances[0].terminated).toBe(true)

      // Control command gpuMemorySnapshot must restart worker cleanly instead of throwing TypeError.
      const pendingSnapshot = client.gpuMemorySnapshot()
      expect(MockWorker.instances).toHaveLength(2)
      const req = MockWorker.instances[1].messages.find(m => m.command === 'gpu-memory')
      expect(req).toBeDefined()
      MockWorker.instances[1].onmessage?.({
        data: {
          id: req.id,
          buffer: new ArrayBuffer(0),
          gpuMemory: { kernelBreakdown: null, backend: 'webgpu', driverStats: null, deviceLost: false },
        },
      })
      const snap = await pendingSnapshot
      expect(snap.backend).toBe('webgpu')
      expect(client.fatalError).toBeUndefined()

      // Three rapid crashes without any succeeding call trip the fail-closed terminal error state.
      MockWorker.instances[1].onerror?.({ message: 'crash-1' })
      const p2 = client.gpuMemorySnapshot()
      expect(MockWorker.instances).toHaveLength(3)
      MockWorker.instances[2].onerror?.({ message: 'crash-2' })
      await expect(p2).rejects.toThrow(/crash-2/)

      const p3 = client.gpuMemorySnapshot()
      expect(MockWorker.instances).toHaveLength(4)
      MockWorker.instances[3].onerror?.({ message: 'crash-3' })
      await expect(p3).rejects.toThrow(/连续异常重置/)

      expect(client.fatalError).toBeDefined()
      expect((client.fatalError as Error & { code?: string }).code).toBe('KERNEL_RESET_LOOP')

      // Subsequent calls fail closed without spawning any additional workers.
      const countBefore = MockWorker.instances.length
      await expect(client.gpuMemorySnapshot()).rejects.toThrow(/连续异常重置/)
      expect(MockWorker.instances).toHaveLength(countBefore)
    } finally {
      client.dispose()
    }
  })

  it('closes newly created ImageBitmap when importPresentation fails before transfer', async () => {
    vi.stubGlobal('Worker', MockWorker as unknown as typeof Worker)
    const closed = vi.fn()
    vi.stubGlobal('ImageData', class FakeImageData {
      constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
    } as unknown as typeof ImageData)
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ close: closed } as unknown as ImageBitmap)))

    const client = new KernelClient()
    client.dispose()
    await expect(
      client.importPresentation({ bytes: new Uint8Array(16), width: 2, height: 2 }),
    ).rejects.toThrow(/渲染器已关闭/)
    expect(closed).toHaveBeenCalledOnce()
  })
})

describe('issue #2321: host-adaptive bounded display and tile budgets', () => {
  it('scales display residency and tile budgets with trusted host budget and fails closed on invalid input', () => {
    expect(displayTextureBudgetBytes(undefined)).toBe(DISPLAY_TEXTURE_BUDGET)
    expect(displayTextureBudgetBytes(512)).toBe(DISPLAY_TEXTURE_BUDGET)
    expect(displayTextureBudgetBytes(4096)).toBe(2048 * 1024 * 1024)
    expect(displayTextureBudgetBytes(16384)).toBe(MAX_DISPLAY_TEXTURE_BUDGET)
    expect(() => displayTextureBudgetBytes(255)).toThrow(/Invalid GPU working budget/)
    expect(() => displayTextureBudgetBytes(16385)).toThrow(/Invalid GPU working budget/)

    expect(maxDisplayTileBytes(undefined)).toBe(MAX_DISPLAY_TILE_BYTES)
    expect(maxDisplayTileBytes(4096)).toBe(2048 * 1024 * 1024)
    expect(() => maxDisplayTileBytes(16385)).toThrow(/Invalid GPU working budget/)

    // A large 6K HDR viewport exceeds the default 512 MiB tile ceiling but fits under a 4096 MiB host budget.
    expect(() => displayTileBudget(3200, 2000, 2, true)).toThrow(/budget/)
    expect(displayTileBudget(3200, 2000, 2, true, 4096)).toBeGreaterThan(MAX_DISPLAY_TILE_BYTES)
  })
})

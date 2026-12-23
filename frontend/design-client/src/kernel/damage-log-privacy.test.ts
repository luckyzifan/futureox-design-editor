// @vitest-environment node
import { afterEach, expect, test, vi } from 'vitest'
import { KernelClient } from './client'

class WorkerStub {
  static instances: WorkerStub[] = []
  onmessage?: (event: { data: unknown }) => void
  onerror?: ((event: { message?: string }) => void) | null
  onmessageerror?: () => void
  terminated = false
  constructor() { WorkerStub.instances.push(this) }
  postMessage() {}
  terminate() { this.terminated = true }
}

const globalEnv = globalThis as Record<string, unknown>
const previousWorker = globalEnv.Worker
const previousWindow = globalEnv.window
afterEach(() => {
  if (previousWorker === undefined) delete globalEnv.Worker
  else globalEnv.Worker = previousWorker
  if (previousWindow === undefined) delete globalEnv.window
  else globalEnv.window = previousWindow
  WorkerStub.instances = []
})

test('window.__damageLog is absent and unwritten by default when render diagnostics are off (#5436)', () => {
  globalEnv.Worker = WorkerStub
  globalEnv.window = { coreDesktop: { renderDiagnostics: false } }
  const client = new KernelClient()
  try {
    const worker = WorkerStub.instances[0]
    worker.onmessage?.({ data: { damage: { full: true, reason: 'doc-level:structural-field' } } })
    expect((window as unknown as { __damageLog?: unknown }).__damageLog).toBeUndefined()
    expect(Object.hasOwn(window, '__damageLog')).toBe(false)
  } finally {
    client.dispose()
  }
})

test('opt-in render diagnostics keep a bounded 50-entry damage ring without document content or node IDs (#5436)', () => {
  globalEnv.Worker = WorkerStub
  globalEnv.window = { coreDesktop: { renderDiagnostics: true } }
  const client = new KernelClient()
  try {
    const worker = WorkerStub.instances[0]
    for (let index = 0; index < 80; index++) {
      worker.onmessage?.({ data: { damage: { full: index % 2 === 0, reason: `reason-${index}`, bounds: [index, 0, 10, 10] } } })
    }
    const log = (window as unknown as { __damageLog?: Array<{ reason?: string; full?: boolean; bounds?: unknown }> })
      .__damageLog
    expect(log).toHaveLength(50)
    expect(log?.[0]?.reason).toBe('reason-30')
    expect(log?.at(-1)?.reason).toBe('reason-79')
    expect(log?.at(-1)?.full).toBe(false)
    expect(log?.at(-1)?.bounds).toEqual([79, 0, 10, 10])
    const serialized = JSON.stringify(log)
    expect(serialized).not.toContain('/Users/')
    expect(serialized).not.toContain('nodeId')
    expect(serialized).not.toContain('documentJson')
  } finally {
    client.dispose()
  }
})

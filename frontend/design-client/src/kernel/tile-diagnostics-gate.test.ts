import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { KernelClient } from './client'
import { blank } from '../model'

const counts = vi.hoisted(() => ({ sanitized: 0 }))
vi.mock('../../../design-desktop/src/render-terminal-diagnostics.mjs', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../design-desktop/src/render-terminal-diagnostics.mjs')>()
  return {
    ...actual,
    sanitizeFields: (value: unknown) => { counts.sanitized++; return actual.sanitizeFields(value) },
  }
})

class WorkerStub {
  static instances: WorkerStub[] = []
  messages: { id: number; command?: string }[] = []
  onmessage?: (event: { data: unknown }) => void
  constructor() { WorkerStub.instances.push(this) }
  postMessage(value: (typeof this.messages)[number] | { command: string }) {
    if (value.command !== 'wasm-module') this.messages.push(value as (typeof this.messages)[number])
  }
  terminate() {}
}

// Three requests, each answered by one tile progress message and one result.
async function deliverTilesAndResults() {
  const client = new KernelClient(), doc = blank()
  const options = { pageId: doc.pages[0].id, width: 8, height: 8, view: { x: 0, y: 0, zoom: 1 }, grid: false, transparent: false }
  try {
    for (let i = 0; i < 3; i++) {
      const worker = WorkerStub.instances[0]
      const progress = vi.fn()
      const result = client.render(doc, options, false, 'cpu', false, false, undefined, progress)
      const id = worker.messages.at(-1)!.id
      worker.onmessage?.({ data: { id,
        tile: { key: `k${i}`, width: 8, height: 8, x: 0, y: 0, zoom: 1, compileMs: 1, graphMs: 1, finishMs: 1 }, buffer: new ArrayBuffer(8 * 8 * 4) } })
      expect(progress).toHaveBeenCalledTimes(1)
      worker.onmessage?.({ data: { id, error: undefined, backend: 'cpu', milliseconds: 0, stats: { nodes: 0 } } })
      await result
    }
  } finally { client.dispose() }
}

beforeEach(() => {
  WorkerStub.instances = []
  counts.sanitized = 0
  vi.stubGlobal('Worker', WorkerStub)
})
afterEach(() => vi.unstubAllGlobals())

test('tile and result messages skip the diagnostics allowlist while diagnostics are off', async () => {
  await deliverTilesAndResults()
  expect(counts.sanitized).toBe(0)
})

test('the enabled diagnostics path still sanitizes every tile and result message', async () => {
  vi.stubGlobal('window', { coreDesktop: { renderDiagnostics: true } })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  await deliverTilesAndResults()
  expect(counts.sanitized).toBe(6)
})

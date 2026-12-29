import { afterEach, expect, test, vi } from 'vitest'
import { blank } from '../model'
import { installTestGlobals } from '../test-dom'
import { VectorEngine } from '../generated/design-kernel/design_kernel'
import { PreparationChannel } from './preparation-channel'
import { RenderKernel } from './render-kernel'
import type { KernelOptions } from './client'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

const limit = 32 * 1024 * 1024
type Request = { id: number; document: string; nativePageSource?: boolean }
type Message = { command?: string; port?: MessagePort; hostFonts?: boolean } & Request

// Observe both ends of the same preparation port: the worker sends a small
// reference, but the desktop bridge must still receive the exact source.
async function setup(size: number, pagePng = true) {
  const doc = blank('页面 🌍')
  const json = (' \n' + JSON.stringify(doc)).padEnd(size)
  const loads: unknown[] = [], posted: unknown[] = []
  const native = {
    open: async () => 'owned', close: async () => {},
    request: async (_session: string, request: { method: string; args: unknown[] }) => {
      if (request.method === 'serialize') return { id: 1, value: json }
      if (request.method === 'load_document') loads.push(request.args[0])
      return { id: 1, value: '[]' }
    },
  }
  let worker!: WorkerStub
  class WorkerStub {
    channel!: PreparationChannel
    request?: Request
    onmessage?: (event: { data: unknown }) => void
    constructor() { worker = this }
    postMessage(message: Message) {
      if (message.command === 'prepare-port') {
        const port = message.port!
        const post = port.postMessage.bind(port)
        port.postMessage = (value: { method?: string; args: unknown[] }) => {
          if (value.method === 'load_document') posted.push(value.args[0])
          post(value)
        }
        this.channel = new PreparationChannel(port, undefined, message.hostFonts)
      } else if (message.id) this.request = message
    }
    terminate() { this.channel?.close() }
  }
  installTestGlobals({ Worker: WorkerStub, window: { coreDesktop: { version: 1, renderPolicy: { cpuOnly: true }, preparation: native } } })
  const { KernelClient } = await import('./client')
  const client = new KernelClient({ cpuOnly: true })
  const options: KernelOptions = {
    pageId: doc.pages[0].id, width: 8, height: 8, view: { x: 0, y: 0, zoom: 1 }, grid: false, transparent: true,
    exportRegion: { bounds: { x: 0, y: 0, width: 8, height: 8 }, scale: 1 },
    ...(pagePng ? { exportPngBlob: true } : {}),
  }
  const pending = client.render(doc, options, true, 'cpu')
  void pending.catch(() => {})
  await vi.waitFor(() => expect(worker.request).toBeDefined())
  const request = worker.request!
  const finish = () => {
    worker.onmessage?.({ data: { id: request.id, backend: 'cpu', milliseconds: 0, stats: { nodes: 0 } } })
    return pending
  }
  return { client, worker, request, json, posted, loads, finish, pending }
}

test.each([[limit + 1, true], [limit, true], [limit + 1, false]] as const)(
  '#8080 native page PNG source transfer (%i units, page %s)', async (size, page) => {
    const { client, worker, request, json, posted, loads, finish } = await setup(size, page)
    const assets = new VectorEngine()
    try {
      expect(request.document === json).toBe(true)
      const kernel = new RenderKernel(assets, 'canvas', worker.channel)
      await kernel.load_document(request.document, undefined, request.nativePageSource ? request.id : undefined)
      expect(loads.length).toBe(1)
      expect(loads[0] === json).toBe(true)
      expect(posted.length).toBe(1)
      if (size > limit && page) {
        expect(typeof posted[0]).toBe('object')
        expect(posted[0]).toEqual({ pagePngSource: request.id, units: size })
      } else {
        expect(request.nativePageSource).toBeUndefined()
        expect(posted[0] === json).toBe(true)
      }
      await finish()
    } finally { client.dispose(); assets.free() }
  },
)

test.each(['wrong request', 'wrong length', 'other lane', 'extra argument', 'replay', 'completed'])(
  '#8080 a %s reference cannot substitute JSON at the desktop boundary', async mode => {
    const { client, worker, request, json, loads, finish } = await setup(limit + 1)
    try {
      expect(request.nativePageSource).toBe(true)
      const ref = { pagePngSource: request.id, units: json.length }
      if (mode === 'replay') {
        await worker.channel.request('canvas', 'load_document', [ref])
        expect(loads[0] === json).toBe(true)
      }
      if (mode === 'completed') await finish()
      if (mode === 'wrong request') ref.pagePngSource++
      if (mode === 'wrong length') ref.units--
      const args = mode === 'extra argument' ? [ref, '[]'] : [ref]
      const lane = mode === 'other lane' ? 'interaction' : 'canvas'
      await expect(worker.channel.request(lane, 'load_document', args)).rejects.toThrow()
      expect(loads).toHaveLength(mode === 'replay' ? 1 : 0)
    } finally { client.dispose() }
  },
)

test('#8080 a WASM preparation port always receives its own text, even with a request id', async () => {
  const { port1, port2 } = new MessageChannel()
  const channel = new PreparationChannel(port1)
  const assets = new VectorEngine()
  const input = JSON.stringify(blank('browser'))
  const posted: unknown[] = []
  port2.onmessage = ({ data }) => {
    if (data.method === 'load_document') posted.push(data.args[0])
    port2.postMessage({ id: data.id })
  }
  try {
    const kernel = new RenderKernel(assets, 'canvas', channel)
    await kernel.load_document(input, undefined, 1)
    expect(posted).toEqual([input])
  } finally { channel.close(); port2.close(); assets.free() }
})

import { afterEach, expect, test, vi } from 'vitest'
import { createExportSession } from './export'
import { ensureKernelLayoutEngine } from './kernel/picking'
import { blank, node, uid } from './model'
import { installTestGlobals } from './test-dom'

vi.mock('./kernel/kernel-resources', () => ({ loadKernelResources: async () => undefined }))

const channels: MessageChannel[] = []
afterEach(() => {
  for (const { port1, port2 } of channels.splice(0)) { port1.close(); port2.close() }
  vi.unstubAllGlobals()
})

test('#8080 page PNGs cross the worker boundary as exact Blobs without a second byte payload', async () => {
  await ensureKernelLayoutEngine()
  const doc = blank('Page PNG')
  doc.pages = []
  for (let i = 0; i < 25; i++) {
    const layer = node('rectangle', i, i, 8 + i, 12)
    layer.fills[0].color = i % 2 ? '#157bc2' : '#ef8144'
    doc.nodes[layer.id] = layer
    doc.pages.push({ id: uid(), name: String(i), background: '#ffffff', children: [layer.id] })
  }

  // Run the production worker and CPU kernel in-process, cloning replies with
  // the worker's actual transfer list. Replay with the byte protocol as oracle.
  type Reply = { backend?: string; pngBlob?: Blob; buffer?: ArrayBuffer }
  const replies: Reply[] = []
  // Observe the producer's original bytes before cloning a reply. An empty
  // byte field alone does not release the input copied by the Blob constructor.
  const snapshots = new WeakMap<Blob, ArrayBuffer>()
  const remaining: number[] = []
  let bytesOnly = false
  let receive: ((event: { data: Reply }) => void) | undefined
  const scope = {
    onmessage: (_event: { data: unknown }) => {},
    postMessage(data: Reply, options?: StructuredSerializeOptions) {
      if (data.pngBlob) remaining.push(snapshots.get(data.pngBlob)?.byteLength ?? -1)
      const reply = structuredClone(data, options)
      if (reply.backend) replies.push(reply)
      receive?.({ data: reply })
    },
  }
  const Channel = MessageChannel
  installTestGlobals({
    self: scope,
    Blob: new Proxy(Blob, {
      construct(target, args) {
        const blob = Reflect.construct(target, args) as Blob
        const input = args[0]?.[0]
        if (input instanceof ArrayBuffer && input.byteLength === blob.size && blob.size > 0) snapshots.set(blob, input)
        return blob
      },
    }),
    MessageChannel: class extends Channel {
      constructor() { super(); channels.push(this) }
    },
  })
  await import('./kernel/render-worker')
  class WorkerBridge {
    onmessage?: typeof receive
    postMessage(data: { options?: { exportPngBlob?: boolean } }) {
      receive = this.onmessage
      if (bytesOnly && data.options) delete data.options.exportPngBlob
      queueMicrotask(() => scope.onmessage({ data }))
    }
    terminate() {}
  }
  installTestGlobals({ Worker: WorkerBridge })
  const session = createExportSession(doc)
  const saved: Blob[] = []
  try {
    for (const replay of [false, true]) {
      bytesOnly = replay
      for (const [i, page] of doc.pages.entries()) {
        const asset = await session.exportImage(page.id, 'png', 2, undefined, { kind: 'page', padding: 0 }, undefined, i % 2 ? 16 : 8)
        if (!replay) saved.push(asset.blob)
        else {
          const bytes = new Uint8Array(await saved[i].arrayBuffer())
          expect(bytes).toEqual(new Uint8Array(await asset.blob.arrayBuffer()))
          expect(bytes[24]).toBe(i % 2 ? 16 : 8)
        }
      }
    }
    bytesOnly = false
    await session.exportImage(doc.pages[0].id, 'jpeg', 1)
    await session.exportImage(doc.pages[0].id, 'png', 2, undefined, { kind: 'selection', nodeIds: doc.pages[0].children })
    expect(replies).toHaveLength(52)
    for (const [i, reply] of replies.entries()) {
      if (i < saved.length) {
        expect(reply.buffer?.byteLength).toBe(0)
        expect(reply.pngBlob?.type).toBe('image/png')
        expect(reply.pngBlob).toBe(saved[i])
      } else {
        expect(reply.buffer?.byteLength).toBeGreaterThan(0)
        expect(reply.pngBlob).toBeUndefined()
      }
    }
    // A failed snapshot must reject instead of publishing an empty file.
    let refused: ArrayBuffer | undefined
    installTestGlobals({ Blob: class {
      constructor(parts: ArrayBuffer[]) {
        refused = parts[0]
        throw new RangeError('PNG allocation refused')
      }
    } })
    await expect(session.exportImage(doc.pages[0].id, 'png', 2)).rejects.toThrow('PNG allocation refused')
    expect(replies).toHaveLength(52)
    expect.soft(remaining).toEqual(Array(25).fill(0))
    expect(refused?.byteLength).toBe(0)
  } finally { session.dispose() }
}, 30_000)

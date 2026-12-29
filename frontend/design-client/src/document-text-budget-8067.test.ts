import { afterEach, expect, test, vi } from 'vitest'
import { pinDocumentCapacity } from './document-capacity'
import { receiveDocumentText, sendDocumentText } from './document-text-transfer'
import { installTestGlobals } from './test-dom'

const chunk = 512 * 1024
const limit = 32 * 1024 * 1024 + 8
pinDocumentCapacity(limit * 8)
const build = { sourceSha256: 'a'.repeat(64), wasmInputSha256: 'b'.repeat(64) }
vi.mock('./document-preparation-identity', async importOriginal => ({
  ...await importOriginal<typeof import('./document-preparation-identity')>(), documentPreparationBuild: () => build,
}))
vi.mock('./kernel/picking', () => ({ ensureKernelLayoutEngine: vi.fn(), prepareDocumentJsonForEditing: vi.fn() }))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

test.each(['binary', 'string', 'elided'])('#8066/#8067 stop granting credits once UTF-8 cannot fit (%s)', async mode => {
  const { port1, port2 } = new MessageChannel()
  const complete = vi.fn()
  const description = { length: limit - 1, fragments: mode === 'elided' ? [chunk, limit - chunk - 5] : undefined }
  const reply = new Promise<unknown>(resolve => {
    port2.onmessage = ({ data }) => {
      if (data.at !== 0) { resolve(data); return }
      const source = '文'.padEnd(chunk, 'a')
      port2.postMessage({ at: 0, text: mode === 'string' ? source : new TextEncoder().encode(source) })
    }
    receiveDocumentText(port1, description, complete, resolve)
  })
  try {
    expect(await reply).toMatchObject({ message: expect.stringContaining('DOCUMENT_RESOURCE_LIMIT') })
    expect(complete).not.toHaveBeenCalled()
  } finally { port1.close(); port2.close() }
})

test('#8067 counts excess bytes cumulatively and stops at the first over-budget block', async () => {
  const { port1, port2 } = new MessageChannel()
  const credits: number[] = []
  const reply = new Promise<unknown>(resolve => {
    port2.onmessage = ({ data }) => {
      credits.push(data.at)
      if (credits.length > 2) { resolve(data); return }
      port2.postMessage({ at: data.at, text: '文'.padEnd(chunk, 'a') })
    }
    receiveDocumentText(port1, { length: limit - 3 }, resolve, resolve)
  })
  try {
    expect(await reply).toMatchObject({ message: expect.stringContaining('DOCUMENT_RESOURCE_LIMIT') })
    expect(credits).toEqual([0, chunk])
  } finally { port1.close(); port2.close() }
})

test('#8067 an exact fit preserves a split pair, isolated surrogate and BOM while retiring binary chunks', async () => {
  const source = 'a'.repeat(chunk - 1) + '🌍' + '\ud800' + '\ufeff' + 'b'.repeat(limit - chunk - 9)
  expect(Buffer.byteLength(source)).toBe(limit)
  const { port1, port2 } = new MessageChannel()
  const buffers: ArrayBuffer[] = []
  port2.addEventListener('message', ({ data }: MessageEvent) => {
    if (data.text instanceof Uint8Array) buffers.push(data.text.buffer as ArrayBuffer)
  })
  try {
    sendDocumentText(port1, [source], () => port1.close())
    const result = await new Promise<string[]>((resolve, reject) =>
      receiveDocumentText(port2, { length: source.length }, resolve, reject))
    expect(result[0] === source).toBe(true)
    expect(buffers.length).toBeGreaterThan(1)
    expect(buffers.every(buffer => buffer.byteLength === 0)).toBe(true)
  } finally { port1.close(); port2.close() }
})

test.each(['over budget', 'malformed', 'oversized backing', 'wrong offset'])(
  '#8067 only a real source size failure may request codec error transport (%s)', async mode => {
    vi.resetModules()
    const { port1, port2 } = new MessageChannel()
    const scope = { onmessage: async (_event: { data: unknown }) => {}, postMessage: vi.fn() }
    installTestGlobals({ self: scope })
    await import('./document-preparation-worker')
    const { ensureKernelLayoutEngine } = await import('./kernel/picking')
    let observed: ArrayBuffer | undefined
    port1.addEventListener('message', ({ data }: MessageEvent) => { if (data?.text) observed = data.text.buffer })
    let credits = 0
    port2.onmessage = () => {
      if (++credits > 1) {
        // Terminate an unexpectedly continued stream without sending a whole document.
        port2.postMessage(null)
        return
      }
      const bytes = mode === 'malformed' ? new Uint8Array(chunk).fill(255)
        : mode === 'oversized backing' ? new Uint8Array(chunk + 1).subarray(0, chunk)
        : new TextEncoder().encode('文'.padEnd(chunk, 'a'))
      port2.postMessage({ at: mode === 'wrong offset' ? 1 : 0, text: bytes }, [bytes.buffer])
    }
    try {
      await scope.onmessage({ data: {
        protocol: 1, id: 'source', source: '', runtime: { build }, memoryBytes: limit * 8,
        identity: { documentId: 'current', version: 1, generation: 1, session: null },
        sourceStream: { port: port1, length: limit },
      } })
      expect(credits).toBe(1)
      expect(ensureKernelLayoutEngine).not.toHaveBeenCalled()
      expect(scope.postMessage).toHaveBeenCalledOnce()
      expect(scope.postMessage.mock.calls[0][0]).toMatchObject({
        sourceFailure: mode === 'over budget',
        error: expect.stringMatching(mode === 'over budget' ? /DOCUMENT_RESOURCE_LIMIT/ : /分批/),
      })
      expect(observed?.byteLength).toBe(mode === 'oversized backing' ? chunk + 1 : 0)
    } finally { port1.close(); port2.close() }
  },
)

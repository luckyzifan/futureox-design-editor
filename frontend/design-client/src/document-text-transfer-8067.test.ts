import { afterEach, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { emptySystem } from './design-system'
import { prepareDocumentJsonForEditing } from './kernel/picking'
import { pinDocumentCapacity } from './document-capacity'
import { requestDocumentPreparation, type DocumentPreparationRequest } from './document-preparation-worker-client'
import { blank, node } from './model'
import { postPrepared, receivePrepared } from './prepared-node-transfer'

const runtime = {
  build: { sourceSha256: 'a'.repeat(64), wasmInputSha256: 'b'.repeat(64) },
  wasmSha256: 'b'.repeat(64), fontSha256: 'c'.repeat(64),
}
vi.mock('./kernel/picking', () => ({ ensureKernelLayoutEngine: vi.fn(), prepareDocumentJsonForEditing: vi.fn() }))
vi.mock('./document-preparation-identity', async importOriginal => ({
  ...await importOriginal<typeof import('./document-preparation-identity')>(),
  documentPreparationRuntime: () => runtime,
  documentPreparationBuild: () => runtime.build,
}))
pinDocumentCapacity(1024 ** 3)
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals() })

const limit = 32 * 1024 ** 2
const chunk = 512 * 1024
const identity = { documentId: 'current', version: 1, generation: 1, session: null }
function largeText() {
  // Valid JSON with a split surrogate pair, a literal lone surrogate,
  // preserved spelling and whitespace. No raster table can elide this wire.
  const prefix = ' \n{"name":"'
  return prefix + 'x'.repeat(chunk - 1 - prefix.length) + '🌍文\ud800' +
    'y'.repeat(chunk - 3) + '\ufeff' + 'z'.repeat(limit - 2 * chunk) + '","opaque":-0.00e2}\n'
}

function units(text: string | Uint8Array) {
  return typeof text === 'string' ? text.length : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(text).length
}

test('#8067 a large source is not cloned in the initial worker request', async () => {
  const c = new AbortController()
  let posted!: DocumentPreparationRequest
  installTestGlobals({ Worker: class {
    postMessage(value: DocumentPreparationRequest, transfer: Transferable[] = []) {
      if (value.protocol === 1) posted = structuredClone(value, { transfer })
    }
    terminate() {}
  } })
  const result = requestDocumentPreparation(largeText(), identity, c.signal).catch(error => error)
  try {
    expect(posted.source.length).toBe(0)
    expect(posted.sourceStream?.port).toBeInstanceOf(MessagePort)
  } finally {
    c.abort()
    posted?.sourceStream?.port.close()
    expect((await result).name).toBe('AbortError')
  }
})

test('#8067 a large non-raster wire leaves the header and survives exact reassembly before publication', async () => {
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  const document = blank('FD')
  const shape = node('rectangle')
  document.nodes[shape.id] = shape
  document.pages[0].children.push(shape.id)
  const validatedJson = largeText()
  postPrepared({ document, validatedJson }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  const { header, stream, kind } = structuredClone(message, options)
  try {
    expect(kind).toBe('prepared-rows')
    expect(header.validatedJson.length).toBe(0)
    expect(Object.keys(header.document.nodes)).toEqual([])
    const lengths: number[] = []
    let binary = 0
    stream.port.addEventListener('message', ({ data }: MessageEvent) => {
      if (data.text instanceof Uint8Array) binary++
      if (data.text) lengths.push(units(data.text))
    })
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(Math.max(...lengths)).toBe(chunk)
    expect(lengths.reduce((a, b) => a + b, 0)).toBe(validatedJson.length)
    expect(binary).toBe(lengths.length - 2) // both halves of the split pair use exact strings
    expect(header.validatedJson === validatedJson).toBe(true)
    expect(header.document).toEqual(document)
  } finally { stream?.port.close() }
})

test('#8067 the owned worker receives exact source text before calling the existing admission entry once', async () => {
  const source = largeText()
  const c = new AbortController()
  const document = blank('received')
  const scope = {} as {
    onmessage(event: { data: DocumentPreparationRequest }): Promise<void>
    postMessage(reply: unknown): void
  }
  installTestGlobals({ self: scope })
  await import('./document-preparation-worker')
  vi.mocked(prepareDocumentJsonForEditing).mockImplementationOnce((text, capture) => {
    expect(text === source).toBe(true)
    capture!(JSON.stringify(document))
    return document
  })
  const lengths: number[] = []
  installTestGlobals({ Worker: class {
    onmessage?: (event: { data: unknown }) => void
    postMessage(value: DocumentPreparationRequest, transfer: Transferable[] = []) {
      if (value.protocol !== 1) return
      const data = structuredClone(value, { transfer })
      data.sourceStream!.port.addEventListener('message', (event: MessageEvent) => lengths.push(units(event.data.text)))
      scope.postMessage = (reply: unknown) => this.onmessage?.({ data: structuredClone(reply) })
      void scope.onmessage({ data })
    }
    terminate() {}
  } })
  try {
    const result = await requestDocumentPreparation(source, identity, c.signal)
    expect(result.document).toEqual(document)
    expect(prepareDocumentJsonForEditing).toHaveBeenCalledOnce()
    expect(lengths.reduce((a, b) => a + b, 0)).toBe(source.length)
    expect(Math.max(...lengths)).toBe(chunk)
  } finally { c.abort() }
})

test('#8067 a large residual wire omits the shared images even across fragment and message boundaries', async () => {
  const postMessage = vi.fn()
  installTestGlobals({ self: { postMessage } })
  const document = blank('mixed')
  const key = 'fd-raster:00000000-0000-4000-8000-000000000001'
  const uri = 'data:image/png;base64,' + 'A'.repeat(8 * 1024 ** 2)
  document.designSystem = { ...emptySystem(), rasterAssets: { [key]: uri } }
  const validatedJson = ' '.repeat(limit) + JSON.stringify(document)
  postPrepared({ document, validatedJson }, value => value)
  const [message, options] = postMessage.mock.calls[0]
  const { header, stream } = structuredClone(message, options)
  try {
    expect(header.validatedJson).toBe('')
    expect(stream.text.fragments.length).toBe(2)
    let sent = 0
    stream.port.addEventListener('message', ({ data }: MessageEvent) => { if (data.text) sent += units(data.text) })
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(sent).toBe(validatedJson.length - uri.length)
    expect(header.validatedJson === validatedJson).toBe(true)
    expect(header.document.designSystem.rasterAssets[key] === uri).toBe(true)
  } finally { stream.port.close() }
})

test.each(['offset', 'short', 'oversize', 'mixed', 'early row', 'invalid UTF-8', 'wrong decoded length', 'cancel'])(
  '#8067 no text or graph published on %s', async mode => {
    const { port1, port2 } = new MessageChannel()
    const prepared = { document: blank(), validatedJson: '' }
    const complete = vi.fn(), fail = vi.fn()
    const stream = { port: port1, nodeCount: 0, rasterCount: 0, text: { length: limit + 1 } }
    const close = receivePrepared(stream, prepared, complete, fail)
    const credit = () => new Promise(resolve => { port2.onmessage = e => resolve(e.data) })
    try {
      expect(await credit()).toEqual({ at: 0 })
      const text = 'a'.repeat(chunk)
      port2.postMessage({ at: 0, text })
      expect(await credit()).toEqual({ at: chunk })
      if (mode === 'cancel') close()
      port2.postMessage(mode === 'early row' ? { offset: 0, block: {} } : {
        at: mode === 'offset' ? 0 : chunk,
        text: mode === 'invalid UTF-8' ? new Uint8Array(chunk).fill(255)
          : mode === 'wrong decoded length' ? new Uint8Array(chunk + 1)
          : mode === 'short' ? text.slice(1) : mode === 'oversize' ? text + '!' : text,
        ...(mode === 'mixed' ? { block: {} } : {}),
      })
      if (mode === 'cancel') expect(fail).not.toHaveBeenCalled()
      else await vi.waitFor(() => expect(fail).toHaveBeenCalledOnce())
      expect(complete).not.toHaveBeenCalled()
      expect(prepared.validatedJson).toBe('')
      expect(prepared.document.nodes).toEqual({})
    } finally { close(); port2.close() }
  },
)

test.each([
  { length: limit }, { length: limit + 0.5 }, { length: limit * 4 + 1 },
  { length: limit + 2, fragments: [limit + 1, 1] }, { length: limit + 1, fragments: [] },
])('#8067 rejects bad or over-budget header before granting credit %j', text => {
  const { port1, port2 } = new MessageChannel()
  const prepared = { document: blank(), validatedJson: '' }
  try {
    expect(() => receivePrepared({ port: port1, nodeCount: 0, rasterCount: 0, text }, prepared, vi.fn(), vi.fn())).toThrow(/分批/)
  } finally { port1.close(); port2.close() }
})

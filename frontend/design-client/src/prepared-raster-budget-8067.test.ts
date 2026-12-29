import { afterEach, expect, test, vi } from 'vitest'
import { pinDocumentCapacity } from './document-capacity'
import { emptySystem } from './design-system'
import { blank } from './model'
import { sendDocumentText } from './document-text-transfer'
import { postPrepared, receivePrepared, SPECULATIVE_STAGE_CANVAS_MAX_BYTES } from './prepared-node-transfer'
import { installTestGlobals } from './test-dom'

const limit = SPECULATIVE_STAGE_CANVAS_MAX_BYTES + 1024 * 1024
pinDocumentCapacity(limit * 8)
const chunk = 320 * 1024
const key = (n: number) => 'fd-raster:00000000-0000-4000-8000-' + String(n).padStart(12, '0')
const image = 'data:image/png;base64,'
const parts = ['{"文":{"' + key(1) + '":"', '"}}']
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

function preparedHeader() {
  const document = blank()
  document.designSystem = { ...emptySystem(), rasterAssets: {} }
  return { document, validatedJson: '' }
}

test('#8066/#8067 release short and full final transfers across an image table', async () => {
  const source = preparedHeader()
  const table = {
    [key(1)]: image.padEnd(2 * chunk, 'A'),
    [key(2)]: image.padEnd(2 * chunk + 19, 'B'),
    [key(3)]: image.padEnd(chunk + 1, 'C'),
  }
  source.document.designSystem!.rasterAssets = table
  source.validatedJson = JSON.stringify(source.document)
  const postMessage = vi.fn()
  const returned: ArrayBuffer[] = []
  class TrackedChannel extends MessageChannel {
    constructor() {
      super()
      this.port1.addEventListener('message', ({ data }: MessageEvent) => {
        if (data?.buffer) returned.push(data.buffer)
      })
    }
  }
  installTestGlobals({ self: { postMessage }, MessageChannel: TrackedChannel })
  postPrepared(source, value => value)
  const [message, options] = postMessage.mock.calls[0]
  const { header, stream } = structuredClone(message, options)
  const buffers: ArrayBuffer[] = []
  const lengths: number[] = []
  stream.port.addEventListener('message', ({ data }: MessageEvent) => {
    const { bytes } = data.rasterChunk
    lengths.push(bytes.byteLength)
    buffers.push(bytes.buffer)
  })
  try {
    await new Promise<void>((resolve, reject) => receivePrepared(stream, header, resolve, reject))
    expect(lengths).toEqual([chunk, chunk, chunk, chunk, 19, chunk, 1])
    expect(header.document.designSystem.rasterAssets).toEqual(table)
    expect(JSON.stringify(header.document) === source.validatedJson).toBe(true)
    expect.soft(buffers.map(buffer => buffer.byteLength)).toEqual(lengths.map(() => 0))
    expect(returned.map(buffer => buffer.byteLength)).toEqual([0, 0, 0, 0])
  } finally { stream.port.close() }
})

test.each(['units', 'UTF-8', 'oversized parts', 'bad part'])(
  '#8067 reject an invalid compact raster header before any credit (%s)', mode => {
    const { port1, port2 } = new MessageChannel()
    const post = vi.spyOn(port1, 'postMessage')
    const wire = {
      length: mode === 'units' ? limit + 1 : mode === 'UTF-8' ? limit - 1 : limit - 2,
      parts: mode === 'bad part' ? [parts[0], 7 as unknown as string]
        : mode === 'oversized parts' ? ['x'.repeat(SPECULATIVE_STAGE_CANVAS_MAX_BYTES), parts[1]] : parts,
    }
    try {
      const stream = { port: port1, nodeCount: 0, rasterCount: 1, wire }
      expect(() => receivePrepared(stream, preparedHeader(), vi.fn(), vi.fn())).toThrow(/分批/)
      expect(post).not.toHaveBeenCalled()
    } finally { port1.close(); port2.close() }
  },
)

test('#8067 the compact header admits an exact UTF-8 fit and rejects an oversized image on the first slice', async () => {
  const { port1, port2 } = new MessageChannel()
  const wire = { length: limit - 2, parts }
  const remaining = wire.length - parts[0].length - parts[1].length
  const prepared = preparedHeader()
  const complete = vi.fn()
  let credits = 0
  const reply = new Promise<unknown>(resolve => {
    port2.onmessage = () => {
      if (++credits > 1) { resolve('extra credit'); return }
      const bytes = new TextEncoder().encode(image.padEnd(chunk, 'A'))
      port2.postMessage({ offset: 0, rasterChunk: { key: key(1), length: remaining + 1, at: 0, bytes } }, [bytes.buffer])
    }
    receivePrepared({ port: port1, nodeCount: 0, rasterCount: 1, wire }, prepared, complete, resolve)
  })
  try {
    expect(await reply).toBeInstanceOf(Error)
    expect(credits).toBe(1)
    expect(complete).not.toHaveBeenCalled()
    expect(prepared.validatedJson).toBe('')
    expect(prepared.document.designSystem!.rasterAssets).toEqual({})
  } finally { port1.close(); port2.close() }
})

test('#8067 a streamed residual wire also reserves exactly the missing ASCII bytes', async () => {
  const { port1, port2 } = new MessageChannel()
  const residual = [' '.repeat(SPECULATIVE_STAGE_CANVAS_MAX_BYTES) + parts[0], parts[1]]
  const fragments = residual.map(part => part.length)
  const length = fragments[0] + fragments[1] + chunk
  const prepared = preparedHeader()
  const complete = vi.fn()
  const reply = new Promise<unknown>(resolve => {
    sendDocumentText(port2, residual, () => {
      port2.onmessage = ({ data }) => {
        if (data !== 0) { resolve('extra credit'); return }
        const bytes = new TextEncoder().encode(image.padEnd(chunk, 'A'))
        port2.postMessage({ offset: 0, rasterChunk: { key: key(1), length: chunk + 1, at: 0, bytes } }, [bytes.buffer])
      }
    })
    receivePrepared({ port: port1, nodeCount: 0, rasterCount: 1, text: { length, fragments } }, prepared, complete, resolve)
  })
  try {
    expect(await reply).toBeInstanceOf(Error)
    expect(complete).not.toHaveBeenCalled()
    expect(prepared.validatedJson).toBe('')
    expect(prepared.document.designSystem!.rasterAssets).toEqual({})
  } finally { port1.close(); port2.close() }
})

test.each(['bad byte', 'out of order', 'oversized backing'])(
  '#8067 release only private full buffers on rejected image transfers (%s)', async mode => {
    const { port1, port2 } = new MessageChannel()
    const prepared = preparedHeader()
    const complete = vi.fn()
    let received: ArrayBuffer | undefined
    port1.addEventListener('message', ({ data }: MessageEvent) => { received = data.rasterChunk.bytes.buffer })
    const result = new Promise<Error>(resolve => {
      receivePrepared({ port: port1, nodeCount: 0, rasterCount: 1 }, { ...prepared, validatedJson: '{}' }, complete, resolve)
    })
    try {
      const bytes = mode === 'oversized backing' ? new Uint8Array(chunk + 1).subarray(0, chunk) : new Uint8Array(chunk).fill(255)
      port2.postMessage({ offset: mode === 'out of order' ? 1 : 0,
        rasterChunk: { key: key(1), at: 0, length: chunk + 3, bytes } }, [bytes.buffer])
      expect(await result).toBeInstanceOf(Error)
      expect(received?.byteLength).toBe(mode === 'oversized backing' ? chunk + 1 : 0)
      expect(complete).not.toHaveBeenCalled()
      expect(prepared.document.designSystem!.rasterAssets).toEqual({})
    } finally { port1.close(); port2.close() }
  },
)

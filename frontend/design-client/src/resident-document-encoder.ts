import { Inflate } from 'fflate'
import { documentPatch } from './document-patch'
import { yieldToHost } from './kernel/host-yield'
import { adler32Update } from './shared/checksums'
import { equalBytes } from './shared/encoding'
import type { DesignDocument } from './model'

export type CodecDelta = {
  owner: string; base: number; sequence: number; install: boolean
  fieldOrder: string[]; nodeOrder: string[]
  fields: [string, unknown][]; nodes: [string, unknown][]
  /** Exact prepared JSON for the initial base; decoded only in the host worker. */
  installJson?: string
}
export type CodecReceipt = { owner: string; sequence: number } & (
  { json: string; documentDeflate?: never } | { json?: never; documentDeflate: Uint8Array<ArrayBuffer> }
)
export type DocumentText = Readonly<{
  json: string
  chunks?: readonly string[]
  documentDeflate?: Uint8Array
}>

const chunkBytes = 256 * 1024
const inflateStepBytes = 16 * 1024
const nextTask = () => yieldToHost()

type LazyDeflateState = {
  readonly documentDeflate: Uint8Array<ArrayBuffer>
  json?: string
  chunks?: readonly string[]
  inflating?: Promise<string>
  readonly onError?: () => void
}

const lazyStates = new WeakMap<DocumentText, LazyDeflateState>()

export function validZlibEnvelope(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 8 &&
    (bytes[0] & 0x0f) === 8 &&
    (bytes[0] >> 4) <= 7 &&
    (((bytes[0] << 8) | bytes[1]) % 31) === 0 &&
    (bytes[1] & 0x20) === 0
}

function zlibTrailerAdler32(bytes: Uint8Array): number {
  const o = bytes.byteLength - 4
  return ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0
}

function sameChunkText(a: string, b: string, aOffset: number, bOffset: number, length: number): boolean {
  for (let i = 0; i < length; i++) {
    if (a.charCodeAt(aOffset + i) !== b.charCodeAt(bOffset + i)) return false
  }
  return true
}

function inflateDeflateSync(bytes: Uint8Array): { json: string; chunks: readonly string[] } {
  if (!validZlibEnvelope(bytes)) throw Error('Invalid document codec receipt')
  const raw = bytes.subarray(2, bytes.byteLength - 4)
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const chunks: string[] = []
  let pending = ''
  let adler = 1
  const stream = new Inflate(chunk => {
    adler = adler32Update(adler, chunk)
    const text = decoder.decode(chunk, { stream: true })
    if (!text) return
    pending += text
    let offset = 0
    while (pending.length - offset >= chunkBytes) {
      chunks.push(pending.slice(offset, offset + chunkBytes))
      offset += chunkBytes
    }
    if (offset) pending = pending.slice(offset)
  })
  for (let offset = 0; offset < raw.byteLength; offset += inflateStepBytes) {
    const end = Math.min(offset + inflateStepBytes, raw.byteLength)
    stream.push(raw.subarray(offset, end), end === raw.byteLength)
  }
  const state = stream as unknown as { s?: { f?: number; l?: unknown; p?: number; i?: number }; p?: Uint8Array }
  if (!state.s || state.s.f !== 1 || state.s.i !== 1 ||
      (state.s.l !== null && state.s.l !== undefined) || !Number.isInteger(state.s.p) ||
      state.s.p! < 0 || state.s.p! > 7 || !(state.p instanceof Uint8Array) ||
      state.p.length !== (state.s.p ? 1 : 0)) {
    throw Error('Invalid document codec receipt')
  }
  if (adler !== zlibTrailerAdler32(bytes)) throw Error('Invalid document codec receipt')
  const tail = decoder.decode()
  if (tail) pending += tail
  if (pending) chunks.push(pending)
  const json = chunks.join('')
  if (!json) throw Error('Invalid document codec receipt')
  return { json, chunks }
}

function deflateTextReader(documentDeflate: Uint8Array<ArrayBuffer>) {
  let offset = 0
  const stream = new ReadableStream<BufferSource>({
    async pull(controller) {
      // Give input and paint a task boundary between decompression chunks.
      if (offset) await nextTask()
      const end = Math.min(offset + chunkBytes, documentDeflate.length)
      controller.enqueue(documentDeflate.subarray(offset, end))
      offset = end
      if (offset === documentDeflate.length) controller.close()
    },
  })
  return stream.pipeThrough(new DecompressionStream('deflate'))
    .pipeThrough(new TextDecoderStream('utf-8', { fatal: true, ignoreBOM: true })).getReader()
}

async function inflateDeflateAsync(bytes: Uint8Array<ArrayBuffer>): Promise<{ json: string; chunks: readonly string[] }> {
  if (!validZlibEnvelope(bytes)) throw Error('Invalid document codec receipt')
  if (typeof DecompressionStream !== 'function' || typeof TextDecoderStream !== 'function' || typeof ReadableStream !== 'function') {
    return inflateDeflateSync(bytes)
  }
  const reader = deflateTextReader(bytes)
  const chunks: string[] = []
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const json = chunks.length === 1 ? chunks[0] : chunks.join('')
  if (!json) throw Error('Invalid document codec receipt')
  return { json, chunks }
}

export function createDeflateDocumentText(documentDeflate: Uint8Array, onError?: () => void): DocumentText {
  if (!validZlibEnvelope(documentDeflate)) throw Error('Invalid document codec receipt')
  const owned: Uint8Array<ArrayBuffer> = documentDeflate.buffer instanceof ArrayBuffer
    ? documentDeflate as Uint8Array<ArrayBuffer>
    : new Uint8Array(documentDeflate)
  const state: LazyDeflateState = { documentDeflate: owned, ...(onError ? { onError } : {}) }
  const ensureSync = () => {
    if (state.json === undefined) {
      try {
        const decoded = inflateDeflateSync(state.documentDeflate)
        state.json = decoded.json
        state.chunks = decoded.chunks
      } catch (error) {
        state.onError?.()
        throw error
      }
    }
    return state
  }
  const text: DocumentText = Object.freeze({
    get json() { return ensureSync().json ?? '' },
    get chunks() { return ensureSync().chunks },
    documentDeflate: owned,
  })
  lazyStates.set(text, state)
  return text
}

export function hasMaterializedDocumentJson(text: DocumentText): boolean {
  const state = lazyStates.get(text)
  return !state || state.json !== undefined
}

export function documentEncodedByteHint(text: DocumentText): number {
  return hasMaterializedDocumentJson(text) ? text.json.length : (text.documentDeflate?.byteLength ?? 0)
}

/** An inactive workspace entry keeps one representation. Inflating a read
 * never attaches the expanded text to the retained compressed bytes. */
export function retainDocumentText(text: DocumentText) {
  const state = lazyStates.get(text)
  if (state) {
    const bytes = state.documentDeflate
    return { bytes: bytes.buffer.byteLength, read: () => createDeflateDocumentText(bytes) }
  }
  const plain = { json: text.json }
  return { bytes: plain.json.length * 2, read: () => plain }
}

export async function materializeDocumentJson(text: DocumentText): Promise<string> {
  const state = lazyStates.get(text)
  if (!state) return text.json
  if (state.json !== undefined) return state.json
  if (!state.inflating) {
    state.inflating = inflateDeflateAsync(state.documentDeflate).then(decoded => {
      if (state.json === undefined) {
        state.json = decoded.json
        state.chunks = decoded.chunks
      }
      return state.json
    }, error => {
      state.onError?.()
      throw error
    }).finally(() => {
      state.inflating = undefined
    })
  }
  return state.inflating
}

async function sameChunkArrays(left: readonly string[], right: readonly string[]): Promise<boolean> {
  let leftIndex = 0, rightIndex = 0, leftOffset = 0, rightOffset = 0
  let deadline = performance.now() + 4
  while (leftIndex < left.length && rightIndex < right.length) {
    const first = left[leftIndex], second = right[rightIndex]
    const length = Math.min(first.length - leftOffset, second.length - rightOffset, chunkBytes)
    if (!sameChunkText(first, second, leftOffset, rightOffset, length)) return false
    leftOffset += length
    rightOffset += length
    if (leftOffset === first.length) { leftIndex++; leftOffset = 0 }
    if (rightOffset === second.length) { rightIndex++; rightOffset = 0 }
    if (performance.now() >= deadline) {
      await nextTask()
      deadline = performance.now() + 4
    }
  }
  return leftIndex === left.length && rightIndex === right.length
}

async function sameStreamAndChunks(deflateBytes: Uint8Array<ArrayBuffer>, plain: readonly string[]): Promise<boolean> {
  const reader = deflateTextReader(deflateBytes)
  let rightIndex = 0, rightOffset = 0
  let deadline = performance.now() + 4
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      let leftOffset = 0
      while (leftOffset < value.length) {
        while (rightIndex < plain.length && rightOffset === plain[rightIndex].length) {
          rightIndex++
          rightOffset = 0
        }
        if (rightIndex >= plain.length) {
          await reader.cancel()
          return false
        }
        const right = plain[rightIndex]
        const length = Math.min(value.length - leftOffset, right.length - rightOffset, chunkBytes)
        if (!sameChunkText(value, right, leftOffset, rightOffset, length)) {
          await reader.cancel()
          return false
        }
        leftOffset += length
        rightOffset += length
        if (performance.now() >= deadline) {
          await nextTask()
          deadline = performance.now() + 4
        }
      }
    }
    while (rightIndex < plain.length && rightOffset === plain[rightIndex].length) {
      rightIndex++
      rightOffset = 0
    }
    return rightIndex === plain.length
  } finally {
    reader.releaseLock()
  }
}

async function sameDeflateStreams(leftBytes: Uint8Array<ArrayBuffer>, rightBytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
  const leftReader = deflateTextReader(leftBytes)
  const rightReader = deflateTextReader(rightBytes)
  let leftBuf = '', rightBuf = '', leftOffset = 0, rightOffset = 0, leftDone = false, rightDone = false
  let deadline = performance.now() + 4
  try {
    for (;;) {
      while (!leftDone && leftOffset === leftBuf.length) {
        const next = await leftReader.read()
        if (next.done) { leftDone = true; break }
        if (next.value) { leftBuf = next.value; leftOffset = 0 }
      }
      while (!rightDone && rightOffset === rightBuf.length) {
        const next = await rightReader.read()
        if (next.done) { rightDone = true; break }
        if (next.value) { rightBuf = next.value; rightOffset = 0 }
      }
      if (leftOffset === leftBuf.length && rightOffset === rightBuf.length) {
        return leftDone && rightDone
      }
      if (leftOffset === leftBuf.length || rightOffset === rightBuf.length) {
        await Promise.all([leftReader.cancel(), rightReader.cancel()])
        return false
      }
      const length = Math.min(leftBuf.length - leftOffset, rightBuf.length - rightOffset, chunkBytes)
      if (!sameChunkText(leftBuf, rightBuf, leftOffset, rightOffset, length)) {
        await Promise.all([leftReader.cancel(), rightReader.cancel()])
        return false
      }
      leftOffset += length
      rightOffset += length
      if (performance.now() >= deadline) {
        await nextTask()
        deadline = performance.now() + 4
      }
    }
  } finally {
    leftReader.releaseLock()
    rightReader.releaseLock()
  }
}

/** Preserve exact JSON equality without flattening a decoded document in one task. */
export async function sameDocumentText(a: DocumentText, b: DocumentText): Promise<boolean> {
  if (a === b) return true
  const aReady = hasMaterializedDocumentJson(a)
  const bReady = hasMaterializedDocumentJson(b)
  if (aReady && bReady) {
    if (a.json.length !== b.json.length) return false
    if (!a.chunks && !b.chunks) return a.json === b.json
    return sameChunkArrays(a.chunks ?? [a.json], b.chunks ?? [b.json])
  }
  if (!aReady && !bReady) {
    const left = lazyStates.get(a)!.documentDeflate, right = lazyStates.get(b)!.documentDeflate
    if (zlibTrailerAdler32(left) !== zlibTrailerAdler32(right)) return false
    if (equalBytes(left, right)) return true
    return sameDeflateStreams(left, right)
  }
  const compressed = aReady ? b : a
  const plain = aReady ? a : b
  return sameStreamAndChunks(lazyStates.get(compressed)!.documentDeflate, plain.chunks ?? [plain.json])
}

/** One bounded codec owner, with immutable authored snapshots across awaits.
 * Authored deltas carry their key order so encoding stays byte-identical to
 * JSON.stringify. Full JSON stays paired with its compressed storage bytes. */
export class ResidentDocumentEncoder {
  private readonly owner = crypto.randomUUID()
  private sequence = 0
  private previous?: DesignDocument
  private text?: DocumentText
  private installJson?: string
  private tail: Promise<unknown> = Promise.resolve()
  private pending = 0
  constructor(private send: (request: CodecDelta) => Promise<CodecReceipt>,
    prepared?: { document: DesignDocument; json: string }) {
    // The session supplies this only after its private adoption certificate and
    // version/session fences pass. Never infer encoded bytes from a document ID.
    if (prepared) {
      this.previous = prepared.document
      this.installJson = prepared.json
      this.text = { json: prepared.json }
    }
  }
  /** Resolve after all queued codec sends settle; used to order host reset. */
  settled(): Promise<void> {
    return this.tail.then(() => undefined, () => undefined)
  }
  hasPending(): boolean {
    return this.pending > 0
  }
  /** Drop cached JSON after a delta save. The codec base and previous root stay. */
  releaseRetainedText() {
    this.installJson = undefined
    this.text = undefined
  }
  retainedTextBytes() {
    return (this.text ? documentEncodedByteHint(this.text) : 0) + (this.installJson?.length ?? 0)
  }
  async encode(document: DesignDocument): Promise<string> {
    return materializeDocumentJson(await this.encodeText(document))
  }
  encodeText(document: DesignDocument): Promise<DocumentText> {
    this.pending++
    const work = this.tail.then(() => this.perform(document))
    this.tail = work.then(() => { this.pending-- }, () => { this.pending-- })
    return work
  }
  private async perform(document: DesignDocument): Promise<DocumentText> {
    if (document === this.previous && this.text) return this.text
    const previous = this.previous?.id === document.id ? this.previous : undefined
    const installJson = previous ? this.installJson : undefined
    const changed = previous ? documentPatch(previous, document) : undefined
    const fieldOrder = Object.keys(document).filter(key => document[key as keyof DesignDocument] !== undefined)
    const nodeOrder = Object.keys(document.nodes)
    const request = (install: boolean): CodecDelta => {
      const preparedInstall = install ? installJson : undefined
      const delta = install && preparedInstall === undefined ? undefined : changed
      return {
        owner: this.owner, base: install ? 0 : this.sequence, sequence: this.sequence + 1, install,
        ...(preparedInstall !== undefined ? { installJson: preparedInstall } : {}),
        fieldOrder, nodeOrder,
        fields: fieldOrder.filter(key => key !== 'nodes' && (delta ? Object.hasOwn(delta.fields, key) : true))
          .map(key => [key, document[key as keyof DesignDocument]]),
        nodes: (delta ? Object.keys(delta.nodes).filter(id => !!document.nodes[id]) : nodeOrder)
          .map(id => [id, document.nodes[id]]),
      }
    }
    let receipt: CodecReceipt
    try { receipt = await this.send(request(!previous || installJson !== undefined)) }
    catch (error) {
      // A retired/restarted worker has no authority to apply a patch. Install
      // once; validation/size/transport failures remain visible to the caller.
      if (!previous || !String(error).includes('CODEC_BASE_MISSING')) throw error
      receipt = await this.send(request(true))
    }
    if (receipt.owner !== this.owner || receipt.sequence !== this.sequence + 1)
      throw Error('Invalid document codec receipt')
    const json = receipt.json
    const documentDeflate = receipt.documentDeflate
    let text: DocumentText
    if (typeof json === 'string') {
      if (documentDeflate !== undefined) throw Error('Invalid document codec receipt')
      text = { json }
    } else {
      if (!(documentDeflate instanceof Uint8Array) || !validZlibEnvelope(documentDeflate))
        throw Error('Invalid document codec receipt')
      text = createDeflateDocumentText(documentDeflate)
    }
    this.sequence = receipt.sequence
    this.previous = document
    this.text = text
    this.installJson = undefined
    return this.text
  }
}

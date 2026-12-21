import { deflateSync } from 'fflate'

type SwapCompressRequest = { id: string; utf8: Uint8Array }

// One-shot worker so workspace tab page-out compresses cold documents away
// from the renderer main thread.
self.onmessage = (event: MessageEvent<SwapCompressRequest>) => {
  const request = event.data
  try {
    const compressed = deflateSync(new Uint8Array(request.utf8), { level: 1 })
    const bytes = compressed.byteOffset === 0 && compressed.byteLength === compressed.buffer.byteLength &&
      compressed.buffer instanceof ArrayBuffer ? compressed : compressed.slice()
    self.postMessage({ id: request.id, bytes }, { transfer: [bytes.buffer as ArrayBuffer] })
  } catch (error) {
    self.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) })
  }
}

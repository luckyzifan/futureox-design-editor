import { zipSync } from 'fflate'

type ZipWorkerRequest = { protocol: 1; id: string; files: Record<string, Uint8Array> }

self.onmessage = (event: MessageEvent<ZipWorkerRequest>) => {
  const request = event.data
  const id = typeof request?.id === 'string' ? request.id : ''
  try {
    if (!request || request.protocol !== 1 || !id || !request.files || typeof request.files !== 'object') {
      throw new Error('Invalid zip worker request')
    }
    const bytes = zipSync(request.files)
    const copy = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength &&
      bytes.buffer instanceof ArrayBuffer ? bytes : bytes.slice()
    self.postMessage({ protocol: 1, id, bytes: copy.buffer as ArrayBuffer }, { transfer: [copy.buffer as ArrayBuffer] })
  } catch (error) {
    self.postMessage({ protocol: 1, id, error: error instanceof Error ? error.message : String(error) })
  }
}

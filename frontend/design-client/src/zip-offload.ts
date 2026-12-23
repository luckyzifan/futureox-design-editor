import { zipSync } from 'fflate'

let zipSequence = 0

function transferableBytes(bytes: Uint8Array): { view: Uint8Array; transfer?: ArrayBuffer } {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return { view: bytes, transfer: bytes.buffer }
  }
  const copy = bytes.slice()
  return { view: copy, transfer: copy.buffer as ArrayBuffer }
}

/** Exact fflate ZIP encoding, off the renderer main thread when Worker exists. */
export async function zipOffThread(files: Record<string, Uint8Array>): Promise<Uint8Array> {
  if (typeof Worker !== 'function') return zipSync(files)
  const id = `zip-${++zipSequence}-${Date.now()}`
  const transfers: ArrayBuffer[] = []
  const moved: Record<string, Uint8Array> = {}
  for (const [name, bytes] of Object.entries(files)) {
    const entry = transferableBytes(bytes)
    moved[name] = entry.view
    if (entry.transfer) transfers.push(entry.transfer)
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    let worker: Worker | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (result?: Uint8Array, error?: unknown) => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      if (worker) {
        worker.onmessage = null
        worker.onerror = null
        worker.onmessageerror = null
        worker.terminate()
      }
      if (result) resolve(result)
      else reject(error instanceof Error ? error : new Error(String(error ?? 'ZIP worker failed')))
    }
    try {
      worker = new Worker(new URL('./zip-worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = event => {
        const reply = event.data as { protocol?: number; id?: string; bytes?: ArrayBuffer; error?: string }
        if (!reply || reply.protocol !== 1 || reply.id !== id) return
        if (reply.error !== undefined || !(reply.bytes instanceof ArrayBuffer)) {
          finish(undefined, new Error(reply.error ?? 'ZIP worker failed'))
          return
        }
        finish(new Uint8Array(reply.bytes))
      }
      worker.onerror = event => { event.preventDefault(); finish(undefined, new Error('ZIP worker failed')) }
      worker.onmessageerror = () => finish(undefined, new Error('ZIP worker response could not be decoded'))
      timer = setTimeout(() => finish(undefined, new Error('ZIP worker timed out')), 120_000)
      worker.postMessage({ protocol: 1, id, files: moved }, { transfer: [...new Set(transfers)] })
    } catch (error) {
      finish(undefined, error)
    }
  })
}

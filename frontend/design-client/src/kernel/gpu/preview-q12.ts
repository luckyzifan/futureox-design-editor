import { minifiedPreviewRgba8 } from './rgba8'
import { q12ModuleBytes } from './preview-q12-module'

const HEADER = 64
const MIN_BYTES = 1024 * 1024
const MAX_BYTES = 16 * MIN_BYTES
let program: WebAssembly.Module | undefined
let busy = false
let idle: ReturnType<typeof setTimeout> | undefined
const workers: Worker[] = []

function releaseWorkers() {
  for (const worker of workers.splice(0)) worker.terminate()
  clearTimeout(idle)
  idle = undefined
}

/** The isolated desktop may use two workers for large minified previews.
 * Only the Q12 resolve has the half-up integer contract. Do not substitute
 * this for ordinary unpremultiplication, HDR, export or software reference. */
export async function resolvePreviewBytes(bytes: Uint8Array) {
  if (import.meta.env?.VITE_DESIGN_WASM_THREADS !== '1' || busy ||
      bytes.byteLength < MIN_BYTES || bytes.byteLength > MAX_BYTES ||
      !globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined' ||
      typeof Worker === 'undefined' || (globalThis.navigator?.hardwareConcurrency ?? 1) < 4)
    return minifiedPreviewRgba8(bytes)
  if (bytes.byteLength % 4 !== 0) throw Error('Invalid Q12 preview length')

  busy = true
  clearTimeout(idle)
  const waits: ReturnType<typeof setTimeout>[] = []
  try {
    const module = program ??= new WebAssembly.Module(q12ModuleBytes)
    const end = HEADER + bytes.byteLength
    const memory = new WebAssembly.Memory({ initial: Math.ceil(end / 65536), maximum: 257, shared: true })
    const pixels = new Uint8Array(memory.buffer, HEADER, bytes.byteLength)
    pixels.set(bytes)
    Atomics.store(new Int32Array(memory.buffer), 0, HEADER)
    while (workers.length < 2)
      workers.push(new Worker(new URL('./preview-q12-worker.ts', import.meta.url), { type: 'module' }))
    const completed = await Promise.all(workers.map(worker => new Promise<number>((resolve, reject) => {
      const fail = () => reject(Error('WASM preview worker failed'))
      waits.push(setTimeout(fail, 10000))
      worker.onmessage = ({ data }) => {
        if (!Number.isSafeInteger(data) || data < 0 || data % 4 || data > bytes.byteLength) fail()
        else resolve(data)
      }
      worker.onerror = fail
      worker.onmessageerror = fail
      worker.postMessage({ module, memory, end })
    })))
    if (completed[0] + completed[1] !== bytes.byteLength) throw Error('Incomplete WASM preview')
    bytes.set(pixels)
    idle = setTimeout(releaseWorkers, 1500)
    return bytes
  } catch (error) {
    releaseWorkers()
    throw error
  } finally {
    for (const timer of waits) clearTimeout(timer)
    for (const worker of workers) worker.onmessage = worker.onerror = worker.onmessageerror = null
    busy = false
  }
}

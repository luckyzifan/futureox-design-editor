import { encodeMotionExportSync, type MotionExportFormat, type MotionExportRequest, type MotionExportResult } from './motion-export-codec'

export type MotionExportInput = {
  format: MotionExportFormat
  name: string
  fps: number
  repeatOnce: boolean
  pngFrames: readonly Uint8Array[]
  rgbaFrames?: readonly { rgba: Uint8Array; delayMs: number }[]
}

let workerSequence = 0

function transferableBytes(bytes: Uint8Array): { view: Uint8Array; transfer?: ArrayBuffer } {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return { view: bytes, transfer: bytes.buffer }
  }
  const copy = bytes.slice()
  return { view: copy, transfer: copy.buffer as ArrayBuffer }
}

export async function encodeMotionExport(input: MotionExportInput): Promise<MotionExportResult> {
  if (typeof Worker !== 'function') return encodeMotionExportSync(input)
  const id = `motion-export-${++workerSequence}-${Date.now()}`
  const transfers: ArrayBuffer[] = []
  const pngFrames: Uint8Array[] = []
  for (const frame of input.pngFrames) {
    const moved = transferableBytes(frame)
    pngFrames.push(moved.view)
    if (moved.transfer) transfers.push(moved.transfer)
  }
  let rgbaFrames: { rgba: Uint8Array; delayMs: number }[] | undefined
  if (input.rgbaFrames) {
    rgbaFrames = []
    for (const frame of input.rgbaFrames) {
      const moved = transferableBytes(frame.rgba)
      rgbaFrames.push({ rgba: moved.view, delayMs: frame.delayMs })
      if (moved.transfer) transfers.push(moved.transfer)
    }
  }
  const request: MotionExportRequest = {
    protocol: 1, id, format: input.format, name: input.name, fps: input.fps,
    repeatOnce: input.repeatOnce, pngFrames, ...(rgbaFrames ? { rgbaFrames } : {}),
  }
  return new Promise<MotionExportResult>((resolve, reject) => {
    let worker: Worker | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const finish = (result?: MotionExportResult, error?: unknown) => {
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
      else reject(error instanceof Error ? error : new Error(String(error ?? 'Motion export worker failed')))
    }
    try {
      worker = new Worker(new URL('./motion-export-worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = event => {
        const reply = event.data as { protocol?: number; id?: string; bytes?: ArrayBuffer; mime?: string; ext?: string; error?: string }
        if (!reply || reply.protocol !== 1 || reply.id !== id) return
        if (reply.error !== undefined || !(reply.bytes instanceof ArrayBuffer) ||
            typeof reply.mime !== 'string' || typeof reply.ext !== 'string') {
          finish(undefined, new Error(reply.error ?? 'Motion export worker failed'))
          return
        }
        finish({ bytes: new Uint8Array(reply.bytes), mime: reply.mime, ext: reply.ext })
      }
      worker.onerror = event => { event.preventDefault(); finish(undefined, new Error('Motion export worker failed')) }
      worker.onmessageerror = () => finish(undefined, new Error('Motion export worker response could not be decoded'))
      timer = setTimeout(() => finish(undefined, new Error('Motion export worker timed out')), 300_000)
      worker.postMessage(request, { transfer: [...new Set(transfers)] })
    } catch (error) {
      finish(undefined, error)
    }
  })
}

import {
  decodePngRgba,
  encodeAnimatedGif,
  encodeAnimatedPng,
  exportPngSequenceZip,
} from './animation-export'

export type MotionExportFormat = 'gif' | 'apng' | 'zip'
export type MotionExportFrame = { rgba: Uint8Array; delayMs: number }
export type MotionExportRequest = {
  protocol: 1
  id: string
  format: MotionExportFormat
  name: string
  fps: number
  repeatOnce: boolean
  pngFrames: readonly Uint8Array[]
  rgbaFrames?: readonly MotionExportFrame[]
}
export type MotionExportResult = { bytes: Uint8Array; mime: string; ext: string }
export type MotionExportEncodeOptions = {
  /** Worker-owned requests may release consumed frame references while encoding. */
  consume?: boolean
}

function takePngFrame(frames: readonly Uint8Array[], index: number, consume: boolean): Uint8Array {
  const frame = frames[index] as Uint8Array
  if (consume && Array.isArray(frames)) {
    const mutable = frames as unknown as Array<Uint8Array | undefined>
    mutable[index] = undefined
  }
  return frame
}

function releaseFrames<T>(frames: readonly T[] | undefined): void {
  if (!frames || !Array.isArray(frames)) return
  const mutable = frames as unknown as Array<T | undefined>
  mutable.fill(undefined)
}

const EMPTY_FRAMES_ERROR = 'Motion export requires at least one PNG frame'

function decodeFirstPngSize(frames: readonly Uint8Array[], consume: boolean): { width: number; height: number } {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error(EMPTY_FRAMES_ERROR)
  const png = takePngFrame(frames, 0, consume)
  const { width, height } = decodePngRgba(png)
  return { width, height }
}

function decodePngSequence(
  pngFrames: readonly Uint8Array[],
  delayMs: number,
  consume: boolean,
): { width: number; height: number; frames: MotionExportFrame[] } {
  if (!Array.isArray(pngFrames) || pngFrames.length === 0) throw new Error(EMPTY_FRAMES_ERROR)
  const frames: MotionExportFrame[] = []
  let width = 0
  let height = 0
  for (let index = 0; index < pngFrames.length; index++) {
    const png = takePngFrame(pngFrames, index, consume)
    const decoded = decodePngRgba(png)
    if (index === 0) {
      width = decoded.width
      height = decoded.height
    }
    frames.push({ rgba: decoded.rgba, delayMs })
  }
  return { width, height, frames }
}

function encodeMotionExportRequest(
  request: Omit<MotionExportRequest, 'protocol' | 'id'>,
  consume: boolean,
): MotionExportResult {
  if (!Array.isArray(request.pngFrames) || request.pngFrames.length === 0) {
    throw new Error(EMPTY_FRAMES_ERROR)
  }
  if (request.format === 'zip') {
    return {
      bytes: exportPngSequenceZip({ name: request.name, fps: request.fps, frames: request.pngFrames }),
      mime: 'application/zip',
      ext: '.zip',
    }
  }
  const delayMs = Math.max(10, 1000 / Math.max(1, request.fps))
  let width = 0
  let height = 0
  let frames: readonly MotionExportFrame[]
  if (request.rgbaFrames) {
    const first = decodeFirstPngSize(request.pngFrames, consume)
    width = first.width
    height = first.height
    if (consume) releaseFrames(request.pngFrames)
    frames = request.rgbaFrames
  } else {
    const decoded = decodePngSequence(request.pngFrames, delayMs, consume)
    width = decoded.width
    height = decoded.height
    frames = decoded.frames
  }
  if (request.format === 'gif') {
    return {
      bytes: encodeAnimatedGif({
        width,
        height,
        frames,
        repeat: request.repeatOnce ? 1 : 0,
      }),
      mime: 'image/gif',
      ext: '.gif',
    }
  }
  return {
    bytes: encodeAnimatedPng({
      width,
      height,
      frames,
      plays: request.repeatOnce ? 1 : 0,
    }),
    mime: 'image/apng',
    ext: '.png',
  }
}

/** Shared exact encoder used both by the main-thread fallback and the worker. */
export function encodeMotionExportSync(
  request: Omit<MotionExportRequest, 'protocol' | 'id'>,
  options: MotionExportEncodeOptions = {},
): MotionExportResult {
  const consume = options.consume === true
  try {
    return encodeMotionExportRequest(request, consume)
  } finally {
    if (consume) {
      releaseFrames(request.pngFrames)
      releaseFrames(request.rgbaFrames)
    }
  }
}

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

/** Shared exact encoder used both by the main-thread fallback and the worker. */
export function encodeMotionExportSync(request: Omit<MotionExportRequest, 'protocol' | 'id'>): MotionExportResult {
  if (request.format === 'zip') {
    return {
      bytes: exportPngSequenceZip({ name: request.name, fps: request.fps, frames: request.pngFrames }),
      mime: 'application/zip',
      ext: '.zip',
    }
  }
  const delayMs = Math.max(10, Math.round(1000 / Math.max(1, request.fps)))
  const frames = request.rgbaFrames ?? request.pngFrames.map(png => ({
    rgba: decodePngRgba(png).rgba,
    delayMs,
  }))
  const firstInfo = decodePngRgba(request.pngFrames[0]!)
  if (request.format === 'gif') {
    return {
      bytes: encodeAnimatedGif({
        width: firstInfo.width,
        height: firstInfo.height,
        frames,
        repeat: request.repeatOnce ? 1 : 0,
      }),
      mime: 'image/gif',
      ext: '.gif',
    }
  }
  return {
    bytes: encodeAnimatedPng({
      width: firstInfo.width,
      height: firstInfo.height,
      frames,
      plays: request.repeatOnce ? 1 : 0,
    }),
    mime: 'image/apng',
    ext: '.png',
  }
}

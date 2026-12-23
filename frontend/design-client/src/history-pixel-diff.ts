import { bytesToBase64 } from './shared/encoding'
import { decodePngRgba, encodePngFromRgba } from './animation-export'
import { renderDocumentRegionPng } from './home-artboard-preview'
import type { DesignDocument } from './model'

export type PixelDiffSummary = {
  dataUrl: string
  width: number
  height: number
  changedPixels: number
  totalPixels: number
  maxDelta: number
}

/** Deterministic RGBA heatmap: unchanged pixels are dimmed to grayscale, while
 * changed pixels are painted hot orange/red with intensity proportional to the
 * largest channel delta. Inputs must have identical dimensions; mismatches fail
 * closed instead of silently aligning unrelated frames. */
export function diffRgbaPixels(
  before: Uint8Array,
  after: Uint8Array,
  width: number,
  height: number,
  options: { threshold?: number } = {},
) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 4096 || height > 4096) throw new Error('Invalid pixel diff dimensions')
  const expected = width * height * 4
  if (before.byteLength !== expected || after.byteLength !== expected) throw new Error('Pixel diff buffers do not match dimensions')
  const threshold = options.threshold ?? 0
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 255) throw new Error('Invalid pixel diff threshold')
  const rgba = new Uint8Array(expected)
  const totalPixels = width * height
  let changedPixels = 0, maxDelta = 0
  for (let index = 0; index < totalPixels; index++) {
    const offset = index * 4
    const delta = Math.max(
      Math.abs(before[offset] - after[offset]),
      Math.abs(before[offset + 1] - after[offset + 1]),
      Math.abs(before[offset + 2] - after[offset + 2]),
      Math.abs(before[offset + 3] - after[offset + 3]),
    )
    if (delta > threshold) {
      changedPixels++
      if (delta > maxDelta) maxDelta = delta
      const intensity = Math.max(0.25, delta / 255)
      rgba[offset] = 255
      rgba[offset + 1] = Math.round(240 - 180 * intensity)
      rgba[offset + 2] = Math.round(90 - 60 * intensity)
      rgba[offset + 3] = 255
    } else {
      const luma = Math.round((before[offset] * 0.2126 + before[offset + 1] * 0.7152 + before[offset + 2] * 0.0722) * 0.35)
      rgba[offset] = luma
      rgba[offset + 1] = luma
      rgba[offset + 2] = luma
      rgba[offset + 3] = 255
    }
  }
  return { rgba, changedPixels, totalPixels, maxDelta }
}

export function pixelDiffDataUrl(before: Uint8Array, after: Uint8Array, width: number, height: number): PixelDiffSummary {
  const diff = diffRgbaPixels(before, after, width, height)
  const png = encodePngFromRgba(diff.rgba, width, height)
  return {
    dataUrl: `data:image/png;base64,${bytesToBase64(png)}`,
    width,
    height,
    changedPixels: diff.changedPixels,
    totalPixels: diff.totalPixels,
    maxDelta: diff.maxDelta,
  }
}

export async function renderHistoryPixelDiff(input: {
  before: DesignDocument
  after: DesignDocument
  pageId: string
  bounds: { x: number; y: number; width: number; height: number }
  scale: number
  signal?: AbortSignal
}): Promise<PixelDiffSummary> {
  input.signal?.throwIfAborted()
  const leftPng = await renderDocumentRegionPng(input.before, input.pageId, input.bounds, input.scale, input.signal)
  input.signal?.throwIfAborted()
  const rightPng = await renderDocumentRegionPng(input.after, input.pageId, input.bounds, input.scale, input.signal)
  input.signal?.throwIfAborted()
  if (!leftPng || !rightPng) throw new Error('无法渲染此页面的像素差异')
  const left = decodePngRgba(leftPng), right = decodePngRgba(rightPng)
  if (left.width !== right.width || left.height !== right.height)
    throw new Error('两个版本的渲染尺寸不一致')
  return pixelDiffDataUrl(left.rgba, right.rgba, left.width, left.height)
}

import { multiply, translate } from './commands/affine'
import type { Bounds, Matrix, Paint, Point } from './model'

/**
 * Image crop math. The kernel maps image UV space through `paint.transform`
 * into the node's unit square (paint.rs ImageCoordinates samples with the
 * inverse of the authored transform), so `uv_node = transform · uv_image`.
 * When no transform is authored, `fit` defines an implicit affine mapping
 * that depends on the image's natural size.
 *
 * The crop tool (`cropImageNode`) rewrites the node frame and the fill
 * transform so surviving pixels stay stationary. Fill-mode Crop leaves the
 * node frame fixed and edits only the image transform: dragging inside pans
 * the image, and the handles scale it. Parts of the image outside the frame
 * are the overflow preview.
 */

/** Image-UV → normalized node-space (0..1) transform of an image fill. */
export function imageUvTransform(
  fill: Pick<Paint, 'transform' | 'fit'>,
  width: number,
  height: number,
  natural?: { width: number; height: number },
): Matrix {
  if (fill.transform) return fill.transform
  if (fill.fit === 'stretch') return [1, 0, 0, 1, 0, 0]
  if (!natural || !(natural.width > 0) || !(natural.height > 0))
    throw new Error('需要图片原始尺寸来计算裁切映射')
  const iw = natural.width, ih = natural.height
  const ratio = fill.fit === 'contain' ? Math.min(width / iw, height / ih) : Math.max(width / iw, height / ih)
  return [
    (ratio * iw) / width,
    0,
    0,
    (ratio * ih) / height,
    (width - iw * ratio) / (2 * width),
    (height - ih * ratio) / (2 * height),
  ]
}

export type CropResult = {
  /** Replacement node transform; the crop origin becomes the new origin. */
  transform: Matrix
  width: number
  height: number
  /** Fill transform that keeps the cropped window's pixels in place. */
  fillTransform: Matrix
}

/** Crop a node with an image fill to `rect`, given in node-local units. */
export function cropImageNode(
  node: { width: number; height: number; transform: Matrix },
  fill: Pick<Paint, 'transform' | 'fit'>,
  rect: Bounds,
  natural?: { width: number; height: number },
): CropResult {
  const inside =
    Number.isFinite(rect.x) && Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) && Number.isFinite(rect.height) &&
    rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 &&
    rect.x + rect.width <= node.width + 1e-9 && rect.y + rect.height <= node.height + 1e-9
  if (!inside) throw new Error('裁切区域必须位于图层内部')
  const uv = imageUvTransform(fill, node.width, node.height, natural)
  // Translate and rescale the mapping in node pixels instead of composing
  // inverse normalized windows: normalizing both sides first introduces a
  // half-pixel rounding error at Fit/contain image edges after cropping.
  const pixels = imagePixelMatrix(uv, node.width, node.height)
  pixels[4] -= rect.x
  pixels[5] -= rect.y
  return {
    transform: multiply(node.transform, translate(rect.x, rect.y)),
    width: rect.width,
    height: rect.height,
    fillTransform: transformFromImagePixels(pixels, rect.width, rect.height),
  }
}

const MIN_IMAGE_EDGE = 1

/** Node-pixel matrix of an image-UV → node-UV fill transform. */
export function imagePixelMatrix(transform: Matrix, width: number, height: number): Matrix {
  return [
    transform[0] * width,
    transform[1] * height,
    transform[2] * width,
    transform[3] * height,
    transform[4] * width,
    transform[5] * height,
  ]
}

function transformFromImagePixels(pixels: Matrix, width: number, height: number): Matrix {
  return [
    pixels[0] / width,
    pixels[1] / height,
    pixels[2] / width,
    pixels[3] / height,
    pixels[4] / width,
    pixels[5] / height,
  ]
}

function finiteMatrix(candidate: Matrix, fallback: Matrix): Matrix {
  return candidate.every(value => Number.isFinite(value)) ? candidate : fallback
}

/** Explicit transform for the current fill, including implicit Fill/Fit/Stretch. */
export function materializedImageTransform(
  fill: Pick<Paint, 'transform' | 'fit'>,
  width: number,
  height: number,
  natural?: { width: number; height: number },
): Matrix {
  if (!(width > 0) || !(height > 0)) throw new Error('裁切区域必须位于图层内部')
  if (fill.transform) return fill.transform
  if (fill.fit === 'stretch') return [1, 0, 0, 1, 0, 0]
  return imageUvTransform({ fit: fill.fit === 'contain' ? 'contain' : 'cover' }, width, height, natural)
}

/** Composite matrix mapping image-local handle axes through the placed image
 * transform and node world matrix to world axes for cursor selection. */
export function imageCursorMatrix(world: Matrix, transform: Matrix, width: number, height: number): Matrix {
  const pixels = imagePixelMatrix(transform, width, height)
  return [
    world[0] * pixels[0] + world[2] * pixels[1],
    world[1] * pixels[0] + world[3] * pixels[1],
    world[0] * pixels[2] + world[2] * pixels[3],
    world[1] * pixels[2] + world[3] * pixels[3],
    0, 0,
  ]
}

/** Width and height of the image rectangle in node pixels. */
export function imageFrameSize(transform: Matrix, width: number, height: number): { width: number; height: number } {
  const pixels = imagePixelMatrix(transform, width, height)
  return { width: Math.hypot(pixels[0], pixels[1]), height: Math.hypot(pixels[2], pixels[3]) }
}

/** Pan the image by node-pixel `dx`/`dy` without changing its scale. */
export function panImageTransform(
  transform: Matrix,
  dx: number,
  dy: number,
  width: number,
  height: number,
): Matrix {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(dx) || !Number.isFinite(dy)) return transform
  const pixels = imagePixelMatrix(transform, width, height)
  pixels[4] += dx
  pixels[5] += dy
  return finiteMatrix(transformFromImagePixels(pixels, width, height), transform)
}

/** Rotate the placed image a quarter turn inside the crop frame. Figma keeps
 * the frame fixed and scales the turned image to cover it, so the transform
 * composes a box rotation with a cover scale and stays representable as the
 * fill's 2×3 matrix (no new schema field). */
export function rotateImageTransform(
  transform: Matrix,
  width: number,
  height: number,
  clockwise = true,
): Matrix {
  if (!(width > 0) || !(height > 0)) return transform
  const pixels = imagePixelMatrix(transform, width, height)
  const cx = width / 2, cy = height / 2
  const turn = (point: Point) => clockwise
    ? { x: cx - (point.y - cy), y: cy + (point.x - cx) }
    : { x: cx + (point.y - cy), y: cy - (point.x - cx) }
  const corners = [0, 1].flatMap(u => [0, 1].map(v => turn(mapPixel(pixels, u, v))))
  const left = Math.min(...corners.map(point => point.x)), right = Math.max(...corners.map(point => point.x))
  const top = Math.min(...corners.map(point => point.y)), bottom = Math.max(...corners.map(point => point.y))
  const spanX = right - left, spanY = bottom - top
  if (!(spanX > 1e-8) || !(spanY > 1e-8)) return transform
  // Cover the fixed crop frame with one uniform scale so the image keeps its
  // aspect ratio. Per-axis sx/sy (width/spanX, height/spanY) stretched a 16:9
  // Fill image 3.56x when turned 90 degrees in a wide container.
  const scale = Math.max(width / spanX, height / spanY)
  const centerX = (left + right) / 2, centerY = (top + bottom) / 2
  const place = (point: Point) => ({ x: cx + (point.x - centerX) * scale, y: cy + (point.y - centerY) * scale })
  const origin = place(turn(mapPixel(pixels, 0, 0)))
  const alongU = place(turn(mapPixel(pixels, 1, 0)))
  const alongV = place(turn(mapPixel(pixels, 0, 1)))
  return finiteMatrix(transformFromImagePixels([
    alongU.x - origin.x, alongU.y - origin.y,
    alongV.x - origin.x, alongV.y - origin.y,
    origin.x, origin.y,
  ], width, height), transform)
}

/** Mirror the placed image across the crop frame. A reflection is affine and
 * needs no scale, so the authored crop box and pixel count stay unchanged. */
export function flipImageTransform(
  transform: Matrix,
  width: number,
  height: number,
  axis: 'horizontal' | 'vertical',
): Matrix {
  if (!(width > 0) || !(height > 0)) return transform
  const mirror: Matrix = axis === 'horizontal'
    ? [-1, 0, 0, 1, width, 0]
    : [1, 0, 0, -1, 0, height]
  const pixels = imagePixelMatrix(transform, width, height)
  return finiteMatrix(transformFromImagePixels(multiply(mirror, pixels), width, height), transform)
}


const HANDLE_EDGE: Record<Exclude<CropHandleName, 'move'>, { u: -1 | 0 | 1; v: -1 | 0 | 1 }> = {
  e: { u: 1, v: 0 },
  w: { u: -1, v: 0 },
  n: { u: 0, v: -1 },
  s: { u: 0, v: 1 },
  ne: { u: 1, v: -1 },
  nw: { u: -1, v: -1 },
  se: { u: 1, v: 1 },
  sw: { u: -1, v: 1 },
}

type CropHandleName = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'move'

function mapPixel(pixels: Matrix, u: number, v: number) {
  return {
    x: pixels[0] * u + pixels[2] * v + pixels[4],
    y: pixels[1] * u + pixels[3] * v + pixels[5],
  }
}

function scaleColumn(column: { x: number; y: number }, delta: { x: number; y: number }, edge: -1 | 1) {
  const length = Math.hypot(column.x, column.y)
  if (!(length > 1e-8)) return column
  const dirX = column.x / length
  const dirY = column.y / length
  const amount = (delta.x * dirX + delta.y * dirY) * edge
  const next = Math.max(MIN_IMAGE_EDGE, length + amount)
  return { x: dirX * next, y: dirY * next }
}

function withColumns(
  anchor: { x: number; y: number },
  anchorU: number,
  anchorV: number,
  columnU: { x: number; y: number },
  columnV: { x: number; y: number },
): Matrix {
  return [
    columnU.x,
    columnU.y,
    columnV.x,
    columnV.y,
    anchor.x - columnU.x * anchorU - columnV.x * anchorV,
    anchor.y - columnU.y * anchorU - columnV.y * anchorV,
  ]
}

/**
 * Scale the image from a corner or edge. The opposite edge stays fixed.
 * Corner drags keep the image aspect unless `lockAspect` is false.
 * The node frame is not part of this transform.
 */
export function resizeImageTransform(
  transform: Matrix,
  handle: Exclude<CropHandleName, 'move'>,
  dx: number,
  dy: number,
  width: number,
  height: number,
  lockAspect: boolean,
): Matrix {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(dx) || !Number.isFinite(dy)) return transform
  const pixels = imagePixelMatrix(transform, width, height)
  const spec = HANDLE_EDGE[handle]
  const anchorU = spec.u === -1 ? 1 : 0
  const anchorV = spec.v === -1 ? 1 : 0
  const anchor = mapPixel(pixels, anchorU, anchorV)
  if (lockAspect && spec.u !== 0 && spec.v !== 0) {
    const corner = mapPixel(pixels, spec.u === 1 ? 1 : 0, spec.v === 1 ? 1 : 0)
    const vx = corner.x - anchor.x
    const vy = corner.y - anchor.y
    const length2 = vx * vx + vy * vy
    if (!(length2 > 1e-8)) return transform
    let scale = ((vx + dx) * vx + (vy + dy) * vy) / length2
    const minScale = MIN_IMAGE_EDGE / Math.hypot(vx, vy)
    if (scale < minScale) scale = minScale
    return finiteMatrix(transformFromImagePixels(withColumns(
      anchor,
      anchorU,
      anchorV,
      { x: pixels[0] * scale, y: pixels[1] * scale },
      { x: pixels[2] * scale, y: pixels[3] * scale },
    ), width, height), transform)
  }
  const columnU = spec.u === 0
    ? { x: pixels[0], y: pixels[1] }
    : scaleColumn({ x: pixels[0], y: pixels[1] }, { x: dx, y: dy }, spec.u)
  const columnV = spec.v === 0
    ? { x: pixels[2], y: pixels[3] }
    : scaleColumn({ x: pixels[2], y: pixels[3] }, { x: dx, y: dy }, spec.v)
  return finiteMatrix(transformFromImagePixels(withColumns(anchor, anchorU, anchorV, columnU, columnV), width, height), transform)
}

/** Best-effort synchronous size read from a data-URL image header (PNG, GIF,
 * JPEG, WebP). Used by quarter-turn controls before an image decode completes. */
export function dataUrlImageSize(data: string): { width: number; height: number } | undefined {
  const comma = data.indexOf(',')
  if (comma < 0 || !/;base64/i.test(data.slice(0, comma)) || typeof atob !== 'function') return undefined
  let binary: string
  try {
    const sample = data.slice(comma + 1).replace(/\s+/g, '').slice(0, 2048)
    binary = atob(sample.slice(0, sample.length - (sample.length % 4)))
  } catch {
    return undefined
  }
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  const u16be = (at: number) => ((bytes[at] << 8) | bytes[at + 1]) >>> 0
  const u16le = (at: number) => ((bytes[at + 1] << 8) | bytes[at]) >>> 0
  const u32be = (at: number) => ((bytes[at] * 0x1000000) + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3])) >>> 0
  const valid = (width: number, height: number) => width > 0 && height > 0 ? { width, height } : undefined
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return valid(u32be(16), u32be(20))
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)
    return valid(u16le(6), u16le(8))
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    for (let at = 2; at + 9 < bytes.length;) {
      if (bytes[at] !== 0xff) { at++; continue }
      const marker = bytes[at + 1]
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue }
      const length = u16be(at + 2)
      if (length < 2) return undefined
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf))
        return valid(u16be(at + 7), u16be(at + 5))
      at += 2 + length
    }
    return undefined
  }
  if (bytes.length >= 30 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
    if (chunk === 'VP8X') {
      const width = 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16)
      const height = 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16)
      return valid(width, height)
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) return valid(u16le(26) & 0x3fff, u16le(28) & 0x3fff)
  }
  return undefined
}

/** Decode the natural pixel size of a stored data-URL image fill. */
export async function imageNaturalSize(data: string): Promise<{ width: number; height: number }> {
  const image = new Image()
  image.src = data
  await image.decode()
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('无法读取图片尺寸')
  return { width: image.naturalWidth, height: image.naturalHeight }
}

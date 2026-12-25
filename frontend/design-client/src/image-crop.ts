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

/** Rotate the image a quarter turn in the fixed frame. Fill and explicit
 * Crop keep cover semantics; Fit keeps the entire rotated image contained.
 * One uniform scale preserves image aspect ratio in either mode. */
export function rotateImageTransform(
  transform: Matrix,
  width: number,
  height: number,
  clockwise = true,
  fit: Paint['fit'] = 'cover',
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
  // Fit must use the smaller factor; Fill/Crop use the larger one.
  const scale = fit === 'contain' ? Math.min(width / spanX, height / spanY) : Math.max(width / spanX, height / spanY)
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

/** Read the primary IFD's EXIF Orientation tag (274) from a classic TIFF
 * header embedded in `bytes[start..end)`. Returns undefined for absent or
 * malformed orientation metadata so callers keep the raw dimensions. */
function tiffExifOrientation(bytes: Uint8Array, start: number, end: number): number | undefined {
  if (end - start < 8) return undefined
  const little = bytes[start] === 0x49 && bytes[start + 1] === 0x49 && bytes[start + 2] === 0x2a && bytes[start + 3] === 0x00
  const big = bytes[start] === 0x4d && bytes[start + 1] === 0x4d && bytes[start + 2] === 0x00 && bytes[start + 3] === 0x2a
  if (!little && !big) return undefined
  const u16 = (at: number) => little
    ? (((bytes[at + 1] << 8) | bytes[at]) >>> 0)
    : (((bytes[at] << 8) | bytes[at + 1]) >>> 0)
  const u32 = (at: number) => little
    ? ((bytes[at + 3] * 0x1000000) + ((bytes[at + 2] << 16) | (bytes[at + 1] << 8) | bytes[at])) >>> 0
    : ((bytes[at] * 0x1000000) + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3])) >>> 0
  const ifdOffset = u32(start + 4)
  if (ifdOffset < 8) return undefined
  const ifd = start + ifdOffset
  if (ifd + 2 > end) return undefined
  const count = u16(ifd)
  if (ifd + 2 + count * 12 > end) return undefined
  let orientation: number | undefined
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12
    if (u16(entry) !== 274) continue
    if (u16(entry + 2) !== 3 || u32(entry + 4) !== 1) return undefined
    const value = u16(entry + 8)
    if (value < 1 || value > 8) return undefined
    if (orientation !== undefined && orientation !== value) return undefined
    orientation = value
  }
  return orientation
}

/** Best-effort synchronous size read from a data-URL image header (PNG, GIF,
 * JPEG, WebP, TIFF, HEIC). Decodes base64 incrementally so large EXIF/ICC
 * headers before the SOF marker are scanned rather than truncated. */
export function dataUrlImageSize(data: string): { width: number; height: number } | undefined {
  const comma = data.indexOf(',')
  if (comma < 0 || !/;base64/i.test(data.slice(0, comma)) || typeof atob !== 'function') return undefined
  const raw = data.slice(comma + 1)
  const payload = /\s/.test(raw) ? raw.replace(/\s+/g, '') : raw
  let bytes = new Uint8Array(0)
  let offset = 0
  const chunkChars = 16384
  const parse = (available: Uint8Array, complete: boolean): { done: true; size?: { width: number; height: number } } | { done: false } => {
    const b = available
    const u16be = (at: number) => ((b[at] << 8) | b[at + 1]) >>> 0
    const u16le = (at: number) => ((b[at + 1] << 8) | b[at]) >>> 0
    const u32be = (at: number) => ((b[at] * 0x1000000) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3])) >>> 0
    const u32le = (at: number) => ((b[at + 3] * 0x1000000) + ((b[at + 2] << 16) | (b[at + 1] << 8) | b[at])) >>> 0
    const valid = (width: number, height: number) => width > 0 && height > 0 ? { width, height } : undefined
    const done = (size?: { width: number; height: number }) => size ? { done: true as const, size } : complete ? { done: true as const } : { done: false as const }
    if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
      if (b.length < 24) return done()
      return done(valid(u32be(16), u32be(20)))
    }
    if (b.length >= 4 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
      if (b.length < 10) return done()
      return done(valid(u16le(6), u16le(8)))
    }
    if (b.length >= 2 && b[0] === 0xff && b[1] === 0xd8) {
      let at = 2
      let orientation: number | undefined
      for (;;) {
        while (at < b.length && b[at] === 0xff) at++
        if (at >= b.length) return done()
        const marker = b[at++]
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
        if (marker === 0xd9 || marker === 0xda) return done()
        if (at + 2 > b.length) return done()
        const length = u16be(at)
        if (length < 2) return done()
        if (at + length > b.length) return done()
        if (marker === 0xe1 && length >= 8) {
          const payload = at + 2
          const payloadEnd = at + length
          const hasExifHeader = payload + 6 <= payloadEnd &&
            b[payload] === 0x45 && b[payload + 1] === 0x78 && b[payload + 2] === 0x69 &&
            b[payload + 3] === 0x66 && b[payload + 4] === 0x00 && b[payload + 5] === 0x00
          const tiffStart = hasExifHeader ? payload + 6
            : payload + 4 <= payloadEnd && ((b[payload] === 0x49 && b[payload + 1] === 0x49) ||
                (b[payload] === 0x4d && b[payload + 1] === 0x4d)) ? payload : -1
          if (tiffStart >= 0) {
            const parsed = tiffExifOrientation(b, tiffStart, payloadEnd)
            if (parsed !== undefined) orientation = parsed
          }
        }
        if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
          if (length < 7) return done()
          const width = u16be(at + 5), height = u16be(at + 3)
          return done(orientation !== undefined && orientation >= 5 ? valid(height, width) : valid(width, height))
        }
        at += length
      }
    }
    if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
        b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
      const chunk = String.fromCharCode(b[12], b[13], b[14], b[15])
      if (chunk === 'VP8X') {
        if (b.length < 30) return done()
        return done(valid(1 + b[24] + (b[25] << 8) + (b[26] << 16), 1 + b[27] + (b[28] << 8) + (b[29] << 16)))
      }
      if (chunk === 'VP8L') {
        if (b.length < 25) return done()
        if (b[20] !== 0x2f) return done()
        const b0 = b[21], b1 = b[22], b2 = b[23], b3 = b[24]
        return done(valid(1 + (((b1 & 0x3f) << 8) | b0), 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))))
      }
      if (chunk === 'VP8 ') {
        if (b.length < 30) return done()
        if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return done()
        return done(valid(u16le(26) & 0x3fff, u16le(28) & 0x3fff))
      }
      return done()
    }
    if (b.length >= 8 && ((b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0x00) ||
        (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0x00 && b[3] === 0x2a))) {
      const little = b[0] === 0x49
      const u16 = (at: number) => little ? u16le(at) : u16be(at)
      const u32 = (at: number) => little ? u32le(at) : u32be(at)
      const ifd = u32(4)
      if (ifd + 2 > b.length) return done()
      const count = u16(ifd)
      const entries = ifd + 2 + count * 12
      if (entries > b.length) return done()
      let width = 0, height = 0
      const orientation = tiffExifOrientation(b, 0, b.length)
      for (let i = 0; i < count; i++) {
        const entry = ifd + 2 + i * 12
        const tag = u16(entry), type = u16(entry + 2), valueCount = u32(entry + 4)
        if ((tag !== 256 && tag !== 257) || valueCount < 1) continue
        const value = type === 3 ? u16(entry + 8) : type === 4 ? u32(entry + 8) : 0
        if (!value) continue
        if (tag === 256) width = value
        else height = value
      }
      return done(orientation !== undefined && orientation >= 5 ? valid(height, width) : valid(width, height))
    }
    if (b.length >= 12 && b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
      // ISO BMFF (HEIC/HEIF): locate the `ispe` image spatial extents box and
      // an `irot` quarter-turn property when present.
      let spatial: { width: number; height: number } | undefined
      let quarterTurns = 0
      for (let i = 4; i + 4 <= b.length; i++) {
        if (b[i] === 0x69 && b[i + 1] === 0x73 && b[i + 2] === 0x70 && b[i + 3] === 0x65 && i + 16 <= b.length) {
          const size = valid(u32be(i + 8), u32be(i + 12))
          if (size) spatial = size
        } else if (b[i] === 0x69 && b[i + 1] === 0x72 && b[i + 2] === 0x6f && b[i + 3] === 0x74 && i + 5 <= b.length) {
          if (b[i + 4] <= 3) quarterTurns = b[i + 4]
        }
      }
      if (spatial) {
        return done(quarterTurns % 2 === 1 ? valid(spatial.height, spatial.width) : valid(spatial.width, spatial.height))
      }
      return done()
    }
    if (b.length >= 32 || complete) return { done: true }
    return { done: false }
  }
  for (;;) {
    const end = Math.min(payload.length, offset + chunkChars)
    if (end > offset) {
      const aligned = end === payload.length ? end : offset + Math.floor((end - offset) / 4) * 4
      const chunk = payload.slice(offset, aligned)
      if (chunk.length % 4 !== 0 && aligned === payload.length) {
        // Keep a trailing fragment for the next iteration if it is just whitespace-free base64.
      }
      try {
        const binary = atob(chunk)
        const next = new Uint8Array(bytes.length + binary.length)
        next.set(bytes, 0)
        for (let i = 0; i < binary.length; i++) next[bytes.length + i] = binary.charCodeAt(i)
        bytes = next
      } catch {
        return undefined
      }
      offset = aligned > offset ? aligned : end
    }
    const result = parse(bytes, offset >= payload.length)
    if (result.done) return result.size
    if (offset >= payload.length) {
      const final = parse(bytes, true)
      return final.done ? final.size : undefined
    }
  }
}

/** Decode the natural pixel size of a stored data-URL image fill. */
export async function imageNaturalSize(data: string): Promise<{ width: number; height: number }> {
  const image = new Image()
  image.src = data
  await image.decode()
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('无法读取图片尺寸')
  return { width: image.naturalWidth, height: image.naturalHeight }
}

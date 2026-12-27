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

function isFiniteMatrix(matrix: readonly number[] | undefined): matrix is Matrix {
  return !!matrix && matrix.length === 6 && matrix.every(Number.isFinite)
}

/** Image-UV → normalized node-space (0..1) transform of an image fill. */
export function imageUvTransform(
  fill: Pick<Paint, 'transform' | 'fit'>,
  width: number,
  height: number,
  natural?: { width: number; height: number },
): Matrix {
  if (fill.transform) {
    if (!isFiniteMatrix(fill.transform)) throw new Error('图片变换矩阵无效')
    return fill.transform
  }
  if (fill.fit === 'stretch') return [1, 0, 0, 1, 0, 0]
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0))
    throw new Error('裁切区域必须位于图层内部')
  if (!natural || !Number.isFinite(natural.width) || !Number.isFinite(natural.height) || !(natural.width > 0) || !(natural.height > 0))
    throw new Error('需要图片原始尺寸来计算裁切映射')
  const iw = natural.width, ih = natural.height
  const ratio = fill.fit === 'contain' ? Math.min(width / iw, height / ih) : Math.max(width / iw, height / ih)
  const matrix: Matrix = [
    (ratio * iw) / width,
    0,
    0,
    (ratio * ih) / height,
    (width - iw * ratio) / (2 * width),
    (height - ih * ratio) / (2 * height),
  ]
  if (!isFiniteMatrix(matrix)) throw new Error('图片变换矩阵无效')
  return matrix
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
  const xTol = Number.isFinite(rect.width) && rect.width > 0 ? Math.min(1e-9, rect.width * 1e-6) : 0
  const yTol = Number.isFinite(rect.height) && rect.height > 0 ? Math.min(1e-9, rect.height * 1e-6) : 0
  const inside =
    Number.isFinite(node.width) && Number.isFinite(node.height) &&
    node.width > 0 && node.height > 0 &&
    Number.isFinite(rect.x) && Number.isFinite(rect.y) &&
    Number.isFinite(rect.width) && Number.isFinite(rect.height) &&
    rect.x >= 0 && rect.y >= 0 && rect.x < node.width && rect.y < node.height &&
    rect.width > 0 && rect.height > 0 &&
    rect.x + rect.width <= node.width + xTol && rect.y + rect.height <= node.height + yTol
  if (!inside) throw new Error('裁切区域必须位于图层内部')
  if (!isFiniteMatrix(node.transform)) throw new Error('图层变换矩阵无效')
  if (fill.transform !== undefined && !isFiniteMatrix(fill.transform)) throw new Error('图片变换矩阵无效')
  const uv = imageUvTransform(fill, node.width, node.height, natural)
  // Translate and rescale the mapping in node pixels instead of composing
  // inverse normalized windows: normalizing both sides first introduces a
  // half-pixel rounding error at Fit/contain image edges after cropping.
  const pixels = imagePixelMatrix(uv, node.width, node.height)
  pixels[4] -= rect.x
  pixels[5] -= rect.y
  const nextTransform = multiply(node.transform, translate(rect.x, rect.y))
  const nextFillTransform = transformFromImagePixels(pixels, rect.width, rect.height)
  const invalidSentinel: Matrix = [Number.NaN, 0, 0, 0, 0, 0]
  if (
    finiteMatrix(nextTransform, invalidSentinel) === invalidSentinel ||
    finiteMatrix(nextFillTransform, invalidSentinel) === invalidSentinel
  ) {
    throw new Error('裁切变换超出有效数值范围')
  }
  return {
    transform: nextTransform,
    width: rect.width,
    height: rect.height,
    fillTransform: nextFillTransform,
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
  return isFiniteMatrix(candidate) ? candidate : fallback
}

/** Explicit transform for the current fill, including implicit Fill/Fit/Stretch. */
export function materializedImageTransform(
  fill: Pick<Paint, 'transform' | 'fit'>,
  width: number,
  height: number,
  natural?: { width: number; height: number },
): Matrix {
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0))
    throw new Error('裁切区域必须位于图层内部')
  if (fill.transform) {
    if (!isFiniteMatrix(fill.transform)) throw new Error('图片变换矩阵无效')
    return fill.transform
  }
  if (fill.fit === 'stretch') return [1, 0, 0, 1, 0, 0]
  return imageUvTransform({ fit: fill.fit === 'contain' ? 'contain' : 'cover' }, width, height, natural)
}

/** Composite matrix mapping image-local handle axes through the placed image
 * transform and node world matrix to world axes for cursor selection. */
export function imageCursorMatrix(world: Matrix, transform: Matrix, width: number, height: number): Matrix {
  if (!isFiniteMatrix(world)) throw new Error('图层变换矩阵无效')
  if (!isFiniteMatrix(transform)) throw new Error('图片变换矩阵无效')
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0)) {
    throw new Error('裁切区域必须位于图层内部')
  }
  const pixels = imagePixelMatrix(transform, width, height)
  const result: Matrix = [
    world[0] * pixels[0] + world[2] * pixels[1],
    world[1] * pixels[0] + world[3] * pixels[1],
    world[0] * pixels[2] + world[2] * pixels[3],
    world[1] * pixels[2] + world[3] * pixels[3],
    0, 0,
  ]
  if (!isFiniteMatrix(result)) throw new Error('图片变换矩阵无效')
  return result
}

/** Width and height of the image rectangle in node pixels. */
export function imageFrameSize(transform: Matrix, width: number, height: number): { width: number; height: number } {
  if (!isFiniteMatrix(transform)) throw new Error('图片变换矩阵无效')
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0)) {
    throw new Error('裁切区域必须位于图层内部')
  }
  const pixels = imagePixelMatrix(transform, width, height)
  const w = Math.hypot(pixels[0], pixels[1])
  const h = Math.hypot(pixels[2], pixels[3])
  if (!Number.isFinite(w) || !Number.isFinite(h)) throw new Error('图片变换矩阵无效')
  return { width: w, height: h }
}

/** Pan the image by node-pixel `dx`/`dy` without changing its scale. */
export function panImageTransform(
  transform: Matrix,
  dx: number,
  dy: number,
  width: number,
  height: number,
): Matrix {
  if (!isFiniteMatrix(transform)) throw new Error('图片变换矩阵无效')
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0) || !Number.isFinite(dx) || !Number.isFinite(dy)) return transform
  const pixels = imagePixelMatrix(transform, width, height)
  pixels[4] += dx
  pixels[5] += dy
  return finiteMatrix(transformFromImagePixels(pixels, width, height), transform)
}

/** Rotate the image a quarter turn in the fixed frame. Default centered Fill
 * and Fit keep exact cover/contain normalization across 4 turns; user-zoomed
 * or panned Crop placements rotate rigidly around the frame center so zoom and
 * pan framing stay intact, expanding/clamping minimally only when needed to
 * keep covering the frame. */
export function rotateImageTransform(
  transform: Matrix,
  width: number,
  height: number,
  clockwise = true,
  fit: Paint['fit'] = 'cover',
): Matrix {
  if (!isFiniteMatrix(transform)) throw new Error('图片变换矩阵无效')
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0)) {
    return transform
  }
  if (fit === 'stretch') {
    // Stretch fills the frame in normalized UV space (0..1 × 0..1), so a quarter
    // turn rotates the UV square directly without cover's aspect-ratio blowup.
    const turnUv: Matrix = clockwise ? [0, 1, -1, 0, 1, 0] : [0, -1, 1, 0, 0, 1]
    const rotated = multiply(turnUv, transform).map(value => (Object.is(value, -0) ? 0 : value)) as Matrix
    return finiteMatrix(rotated, transform)
  }
  const pixels = imagePixelMatrix(transform, width, height)
  const cx = width / 2, cy = height / 2
  const beforeCorners = [0, 1].flatMap(u => [0, 1].map(v => mapPixel(pixels, u, v)))
  const beforeLeft = Math.min(...beforeCorners.map(point => point.x))
  const beforeRight = Math.max(...beforeCorners.map(point => point.x))
  const beforeTop = Math.min(...beforeCorners.map(point => point.y))
  const beforeBottom = Math.max(...beforeCorners.map(point => point.y))
  const beforeSpanX = beforeRight - beforeLeft, beforeSpanY = beforeBottom - beforeTop
  if (!(beforeSpanX > 1e-8) || !(beforeSpanY > 1e-8)) return transform
  const beforeCenterX = (beforeLeft + beforeRight) / 2, beforeCenterY = (beforeTop + beforeBottom) / 2
  const beforeFitRatio = fit === 'contain'
    ? Math.min(width / beforeSpanX, height / beforeSpanY)
    : Math.max(width / beforeSpanX, height / beforeSpanY)
  const isDefaultFit =
    Math.abs(beforeCenterX - cx) <= 1e-4 &&
    Math.abs(beforeCenterY - cy) <= 1e-4 &&
    Math.abs(beforeFitRatio - 1) <= 1e-4

  const turn = (point: Point) => clockwise
    ? { x: cx - (point.y - cy), y: cy + (point.x - cx) }
    : { x: cx + (point.y - cy), y: cy - (point.x - cx) }
  const corners = beforeCorners.map(turn)
  const left = Math.min(...corners.map(point => point.x)), right = Math.max(...corners.map(point => point.x))
  const top = Math.min(...corners.map(point => point.y)), bottom = Math.max(...corners.map(point => point.y))
  const spanX = right - left, spanY = bottom - top
  if (!(spanX > 1e-8) || !(spanY > 1e-8)) return transform

  let place: (point: Point) => Point
  if (fit === 'contain' || isDefaultFit) {
    // Fit must use the smaller factor; default centered Fill uses the larger one.
    const scale = fit === 'contain' ? Math.min(width / spanX, height / spanY) : Math.max(width / spanX, height / spanY)
    const centerX = (left + right) / 2, centerY = (top + bottom) / 2
    place = (point: Point) => ({ x: cx + (point.x - centerX) * scale, y: cy + (point.y - centerY) * scale })
  } else {
    // Preserve explicit crop zoom and pan around frame center; boost scale or
    // nudge edges minimally only if the turned box no longer covers the frame.
    const scale = Math.max(1, width / spanX, height / spanY)
    const sLeft = cx + (left - cx) * scale
    const sRight = cx + (right - cx) * scale
    const sTop = cy + (top - cy) * scale
    const sBottom = cy + (bottom - cy) * scale
    const dx = sLeft > 0 ? -sLeft : sRight < width ? width - sRight : 0
    const dy = sTop > 0 ? -sTop : sBottom < height ? height - sBottom : 0
    place = (point: Point) => ({ x: cx + (point.x - cx) * scale + dx, y: cy + (point.y - cy) * scale + dy })
  }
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
  if (!isFiniteMatrix(transform)) throw new Error('图片变换矩阵无效')
  if (!Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0)) return transform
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
  if (!isFiniteMatrix(transform)) throw new Error('图片变换矩阵无效')
  if (!Object.hasOwn(HANDLE_EDGE, handle) || !Number.isFinite(width) || !Number.isFinite(height) || !(width > 0) || !(height > 0) || !Number.isFinite(dx) || !Number.isFinite(dy)) return transform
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
    const edgeU = Math.hypot(pixels[0], pixels[1])
    const edgeV = Math.hypot(pixels[2], pixels[3])
    const shortEdge = Math.min(edgeU, edgeV)
    if (!(shortEdge > 1e-8)) return transform
    let scale = ((vx + dx) * vx + (vy + dy) * vy) / length2
    const minScale = MIN_IMAGE_EDGE / shortEdge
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

/** Parse ISO-BMFF (HEIC/HEIF/AVIF) dimensions from `meta` (`pitm` + `iprp`/`ipco`/`ipma`)
 * so primary image `ispe`/`irot` properties win over trailing thumbnail or auxiliary
 * `ispe` boxes. Falls back to the largest-area valid `ispe` box for minimal streams
 * that omit full item-property tables. */
function parseIsoBmffImageSize(
  b: Uint8Array,
  complete: boolean,
): { done: true; size?: { width: number; height: number } } | { done: false } {
  const u16be = (at: number) => ((b[at] << 8) | b[at + 1]) >>> 0
  const u32be = (at: number) => ((b[at] * 0x1000000) + ((b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3])) >>> 0
  const valid = (width: number, height: number) => width > 0 && height > 0 ? { width, height } : undefined
  const orient = (size: { width: number; height: number } | undefined, turns: number) =>
    size ? (turns % 2 === 1 ? valid(size.height, size.width) : valid(size.width, size.height)) : undefined
  const fourcc = (at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])
  const readBox = (at: number, limit: number): { type: string; payload: number; end: number; truncated: boolean } | null => {
    if (at + 8 > limit) return null
    const rawSize = u32be(at)
    const type = fourcc(at + 4)
    let size: number
    let header = 8
    if (rawSize === 0) {
      size = limit - at
    } else if (rawSize === 1) {
      if (at + 16 > limit) return null
      const hi = u32be(at + 8)
      const lo = u32be(at + 12)
      size = hi * 0x100000000 + lo
      header = 16
    } else {
      size = rawSize
    }
    if (!Number.isFinite(size) || size < header) return null
    const end = at + size
    return { type, payload: at + header, end, truncated: end > limit }
  }
  const looksLikeChildBox = (at: number, limit: number): boolean => {
    const child = readBox(at, limit)
    if (!child || child.end > limit) return false
    for (let i = 0; i < 4; i++) {
      const code = child.type.charCodeAt(i)
      if (code < 0x20 || code > 0x7e) return false
    }
    return true
  }
  const parseMeta = (metaPayload: number, metaEnd: number): { width: number; height: number } | undefined => {
    const start = metaPayload + 4 <= metaEnd && looksLikeChildBox(metaPayload + 4, metaEnd)
      ? metaPayload + 4
      : looksLikeChildBox(metaPayload, metaEnd)
        ? metaPayload
        : metaEnd
    let primaryItemId: number | undefined
    const props = new Map<number, { kind: 'ispe'; width: number; height: number } | { kind: 'irot'; turns: number }>()
    const associations = new Map<number, number[]>()
    let largestIspe: { width: number; height: number } | undefined
    let fallbackTurns = 0
    for (let at = start; at + 8 <= metaEnd;) {
      const child = readBox(at, metaEnd)
      if (!child || child.truncated) break
      if (child.type === 'pitm' && child.payload + 6 <= child.end) {
        const version = b[child.payload]
        if (version === 0) primaryItemId = u16be(child.payload + 4)
        else if (child.payload + 8 <= child.end) primaryItemId = u32be(child.payload + 4)
      } else if (child.type === 'iprp') {
        for (let p = child.payload; p + 8 <= child.end;) {
          const sub = readBox(p, child.end)
          if (!sub || sub.truncated) break
          if (sub.type === 'ipco') {
            let propIndex = 0
            for (let q = sub.payload; q + 8 <= sub.end;) {
              const prop = readBox(q, sub.end)
              if (!prop || prop.truncated) break
              propIndex += 1
              if (prop.type === 'ispe' && prop.payload + 12 <= prop.end) {
                const size = valid(u32be(prop.payload + 4), u32be(prop.payload + 8))
                if (size) {
                  props.set(propIndex, { kind: 'ispe', ...size })
                  if (!largestIspe || size.width * size.height > largestIspe.width * largestIspe.height) largestIspe = size
                }
              } else if (prop.type === 'irot' && prop.payload + 1 <= prop.end) {
                const turns = b[prop.payload] & 0x03
                props.set(propIndex, { kind: 'irot', turns })
                fallbackTurns = turns
              }
              q = prop.end
            }
          } else if (sub.type === 'ipma' && sub.payload + 8 <= sub.end) {
            const version = b[sub.payload]
            const flags = (b[sub.payload + 1] << 16) | (b[sub.payload + 2] << 8) | b[sub.payload + 3]
            const entryCount = u32be(sub.payload + 4)
            let cursor = sub.payload + 8
            for (let e = 0; e < entryCount && cursor < sub.end; e++) {
              const idLen = version < 1 ? 2 : 4
              if (cursor + idLen + 1 > sub.end) break
              const itemId = version < 1 ? u16be(cursor) : u32be(cursor)
              cursor += idLen
              const assocCount = b[cursor++]
              let list = associations.get(itemId)
              if (!list) { list = []; associations.set(itemId, list) }
              const wide = (flags & 1) !== 0
              for (let a = 0; a < assocCount; a++) {
                if (cursor + (wide ? 2 : 1) > sub.end) break
                const index = wide ? (u16be(cursor) & 0x7fff) : (b[cursor] & 0x7f)
                cursor += wide ? 2 : 1
                if (index > 0) list.push(index)
              }
            }
          }
          p = sub.end
        }
      }
      at = child.end
    }
    if (primaryItemId !== undefined) {
      const linked = associations.get(primaryItemId)
      if (linked?.length) {
        let primarySize: { width: number; height: number } | undefined
        let primaryTurns = 0
        for (const index of linked) {
          const entry = props.get(index)
          if (!entry) continue
          if (entry.kind === 'ispe') primarySize = { width: entry.width, height: entry.height }
          else if (entry.kind === 'irot') primaryTurns = entry.turns
        }
        if (primarySize) return orient(primarySize, primaryTurns)
      }
    }
    return orient(largestIspe, fallbackTurns)
  }

  let sawMeta = false
  for (let at = 0; at + 8 <= b.length;) {
    const box = readBox(at, b.length)
    if (!box) break
    if (box.type === 'meta') {
      sawMeta = true
      if (box.truncated) return complete ? { done: true } : { done: false }
      const resolved = parseMeta(box.payload, box.end)
      if (resolved) return { done: true, size: resolved }
    }
    if (box.truncated) break
    at = box.end
  }
  if (!complete) return { done: false }
  if (sawMeta) return { done: true }
  // Minimal/flat ISO-BMFF fallback (e.g. `ftyp` + top-level `ispe`/`irot` boxes
  // without a full `meta` container): select the largest-area valid `ispe` box
  // rather than blindly letting a trailing thumbnail overwrite the main image.
  let best: { width: number; height: number } | undefined
  let quarterTurns = 0
  for (let i = 4; i + 4 <= b.length; i++) {
    if (b[i] === 0x69 && b[i + 1] === 0x73 && b[i + 2] === 0x70 && b[i + 3] === 0x65 && i + 16 <= b.length) {
      const size = valid(u32be(i + 8), u32be(i + 12))
      if (size && (!best || size.width * size.height > best.width * best.height)) best = size
    } else if (b[i] === 0x69 && b[i + 1] === 0x72 && b[i + 2] === 0x6f && b[i + 3] === 0x74 && i + 5 <= b.length) {
      if (b[i + 4] <= 3) quarterTurns = b[i + 4]
    }
  }
  return { done: true, size: orient(best, quarterTurns) }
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
        if (at >= b.length || b[at] !== 0xff) return done()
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
        const vp8xSize = u32le(16)
        if (vp8xSize < 10) return done()
        const flags = b[20]
        const hasExifFlag = (flags & 0x08) !== 0
        const width = 1 + b[24] + (b[25] << 8) + (b[26] << 16)
        const height = 1 + b[27] + (b[28] << 8) + (b[29] << 16)
        const riffEnd = Math.min(b.length, 8 + u32le(4))
        let at = 20 + vp8xSize + (vp8xSize & 1)
        let orientation: number | undefined
        let truncated = false
        while (at + 8 <= riffEnd) {
          const sub = String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])
          const subSize = u32le(at + 4)
          const subStart = at + 8
          const subEnd = subStart + subSize
          if (subEnd > b.length) {
            truncated = true
            break
          }
          if (sub === 'EXIF') {
            const hasExifHeader = subStart + 6 <= subEnd &&
              b[subStart] === 0x45 && b[subStart + 1] === 0x78 && b[subStart + 2] === 0x69 &&
              b[subStart + 3] === 0x66 && b[subStart + 4] === 0x00 && b[subStart + 5] === 0x00
            const tiffStart = hasExifHeader ? subStart + 6 : subStart
            const parsed = tiffExifOrientation(b, tiffStart, subEnd)
            if (parsed !== undefined) orientation = parsed
            break
          }
          at = subEnd + (subSize & 1)
        }
        if (orientation === undefined && hasExifFlag && !complete && (truncated || at + 8 > b.length)) {
          return { done: false }
        }
        return done(orientation !== undefined && orientation >= 5 ? valid(height, width) : valid(width, height))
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
      return parseIsoBmffImageSize(b, complete)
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

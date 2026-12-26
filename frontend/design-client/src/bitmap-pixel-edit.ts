import { rebaseNodeAnimations, rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { base64ToBytes, bytesToDataUrl } from './shared/encoding'
import type { Editor } from './engine'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import { isProtectedPage } from './fig-document'
import { multiply, translate } from './geometry'
import { imageNaturalSize, imagePixelMatrix, imageUvTransform } from './image-crop'
import { kernelScaleGeometry } from './kernel/picking'
import { embeddedRasterUri } from './raster-assets'
import { isEffectivelyLocked } from './layer-lock'
import { interfacePreference } from './interface-preference'
import { container, defaultSizing, type DesignDocument, type DesignNode, type Matrix, type Paint } from './model'
import { commitPendingEdits } from './pending-edits'
import { isNodeOnProtectedPage } from './protected-page-guard'
import { setNodeTransformWithRepeat } from './repeat-transforms'
import { adler32, crc32 } from './shared/checksums'
import { convertEncoded, parseCssColorEntry, parsePickerColor } from './color-field'
import { keepSketchLayerStyleEdit } from './sketch-layer-style'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { unbindNodeBindings } from './node-binding-unbind'

export const MAX_BITMAP_EDIT_PIXELS = 16_777_216 // 16 MP hard bound

export type PixelRect = { x: number; y: number; width: number; height: number }
export type PixelBuffer = { width: number; height: number; data: Uint8ClampedArray }
export type RgbaTuple = readonly [number, number, number, number]

export function primaryImageFill(layer: DesignNode | undefined, paintId?: string): Paint | undefined {
  if (!layer) return undefined
  return layer.fills.find(
    fill => fill.kind === 'image' && fill.visible && !!fill.image && !fill.video && (paintId === undefined || fill.id === paintId),
  )
}

function scaleLayerVectorGeometry(
  layer: DesignNode,
  oldWidth: number,
  oldHeight: number,
  nextWidth: number,
  nextHeight: number,
) {
  if (!(oldWidth > 1e-6) || !(oldHeight > 1e-6)) return
  const sx = nextWidth / oldWidth
  const sy = nextHeight / oldHeight
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || !(sx > 0) || !(sy > 0)) return
  if (Math.abs(sx - 1) <= 1e-12 && Math.abs(sy - 1) <= 1e-12) return
  if (layer.vectorGeometry) {
    layer.vectorGeometry = kernelScaleGeometry(layer.vectorGeometry, sx, sy)
  }
  if (layer.network) {
    layer.network = {
      ...layer.network,
      vertices: layer.network.vertices.map(v => ({ ...v, x: v.x * sx, y: v.y * sy })),
      edges: layer.network.edges.map(e => ({
        ...e,
        ...(e.c1 ? { c1: { x: e.c1.x * sx, y: e.c1.y * sy } } : {}),
        ...(e.c2 ? { c2: { x: e.c2.x * sx, y: e.c2.y * sy } } : {}),
      })),
    }
  }
}

function pinResizableAxesToFixed(layer: DesignNode) {
  if (!layer.sizing) return
  if (
    layer.sizing.width === 'fixed' &&
    layer.sizing.height === 'fixed' &&
    layer.sizing.widthRatio === undefined &&
    layer.sizing.heightRatio === undefined
  ) return
  const next = { ...defaultSizing(), ...layer.sizing, width: 'fixed' as const, height: 'fixed' as const }
  delete next.widthRatio
  delete next.heightRatio
  layer.sizing = next
}

function preserveBitmapFillStyleOverride(draft: DesignDocument, layer: DesignNode, beforeLayer: DesignNode | undefined) {
  if (!beforeLayer || layer.instance || layer.instanceOrigin || !layer.styleRefs?.fills) return
  if (equalValue(layer.fills, beforeLayer.fills)) return
  if (interfacePreference.getSnapshot().uiMode === 'figma') {
    delete layer.styleRefs.fills
    if (!Object.keys(layer.styleRefs).length) delete layer.styleRefs
    delete layer.sketchLayerStyleOverridden
  } else {
    keepSketchLayerStyleEdit(draft, layer, beforeLayer)
  }
}

export function isBitmapLayer(layer: DesignNode | undefined): boolean {
  if (!layer || container(layer) || layer.kind === 'text' || layer.kind === 'slice') return false
  if (layer.locked || layer.instance || layer.instanceOrigin) return false
  return !!primaryImageFill(layer)
}

function layoutlessInstanceOriginalSize(doc: DesignDocument, layer: DesignNode | undefined): { width: number; height: number } | undefined {
  if (!layer?.instance) return undefined
  const source = doc.nodes[layer.instance.componentId]
  if (!source) return undefined
  if (layer.layout && layer.layout.mode !== 'none') return undefined
  if (source.layout && source.layout.mode !== 'none') return undefined
  if (readSketchNodeBinding(doc, source, 'sketchSmartLayout') !== undefined ||
      readSketchNodeBinding(doc, source, 'sketchInferredGroupLayout') !== undefined) return undefined
  if (Math.abs(layer.width - source.width) <= 1e-6 && Math.abs(layer.height - source.height) <= 1e-6) return undefined
  return { width: source.width, height: source.height }
}

function syncAnimatedImagePaint(doc: DesignDocument, nodeId: string, paintId: string, committed: Paint) {
  if (!doc.animations?.length) return
  const applyToFills = (fills: Paint[] | undefined) => {
    if (!fills?.length) return
    for (let i = 0; i < fills.length; i++) {
      if (fills[i].id !== paintId || fills[i].kind !== 'image' || fills[i].video) continue
      const next: Paint = { ...fills[i], image: committed.image, fit: committed.fit }
      if (committed.transform) next.transform = cloneValue(committed.transform)
      else delete next.transform
      if (committed.tile) next.tile = cloneValue(committed.tile)
      else delete next.tile
      fills[i] = next
    }
  }
  for (const clip of doc.animations) {
    for (const track of clip.tracks) {
      if (track.nodeId !== nodeId) continue
      for (const kf of track.keyframes) applyToFills(kf.value.fills)
      if (track.authoredKeyframes) for (const kf of track.authoredKeyframes) applyToFills(kf.value.fills)
      if (track.properties?.fills) for (const kf of track.properties.fills) applyToFills(kf.value)
    }
  }
}

export function canResizeBitmapToOriginalSize(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive || editor.readOnly) return false
  const ids = editor.topSelection()
  if (!ids.length) return false
  const { doc, page, selection } = editor.state
  if (isProtectedPage(doc, page)) return false
  const parents = editor.parentMap(doc)
  if (selection.some(id => isEffectivelyLocked(doc, id, parents) || isNodeOnProtectedPage(doc, id, parents))) return false
  return ids.some(id => {
    const layer = doc.nodes[id]
    return !!layer && !isEffectivelyLocked(doc, id, parents) && !isNodeOnProtectedPage(doc, id, parents) && !layer.instanceOrigin &&
      (!!primaryImageFill(layer) || !!layoutlessInstanceOriginalSize(doc, layer))
  })
}

export function canEditBitmapSelection(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive || editor.readOnly) return false
  const ids = editor.topSelection()
  if (ids.length !== 1) return false
  const { doc, page } = editor.state
  if (isProtectedPage(doc, page)) return false
  const parents = editor.parentMap(doc)
  const layer = doc.nodes[ids[0]]
  return !!layer && !isEffectivelyLocked(doc, layer.id, parents) && !isNodeOnProtectedPage(doc, layer.id, parents) && isBitmapLayer(layer)
}

function decodeBase64Bytes(dataUri: string): Uint8Array | null {
  const comma = dataUri.indexOf(',')
  if (comma < 0) return null
  const header = dataUri.slice(0, comma)
  if (!/;base64$/i.test(header)) return null
  try {
    return base64ToBytes(dataUri.slice(comma + 1))
  } catch {
    return null
  }
}

/** Fast, exact binary header parser for embedded PNG/GIF/BMP/JPEG/WebP data URIs. */
export function parseImageHeaderDimensions(dataUri: string): { width: number; height: number } | null {
  if (!dataUri.startsWith('data:image/')) return null
  const bytes = decodeBase64Bytes(dataUri)
  if (!bytes || bytes.length < 10) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  // PNG: 89 50 4E 47 0D 0A 1A 0A, IHDR at byte 12, width @ 16, height @ 20 (big-endian u32)
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52
  ) {
    const width = view.getUint32(16, false)
    const height = view.getUint32(20, false)
    if (width > 0 && height > 0) return { width, height }
  }

  // GIF: GIF87a / GIF89a, width @ 6, height @ 8 (little-endian u16)
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    const width = view.getUint16(6, true)
    const height = view.getUint16(8, true)
    if (width > 0 && height > 0) return { width, height }
  }

  // BMP: 'BM', width @ 18, height @ 22 (little-endian i32)
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const width = Math.abs(view.getInt32(18, true))
    const height = Math.abs(view.getInt32(22, true))
    if (width > 0 && height > 0) return { width, height }
  }

  // JPEG: FF D8 ... SOF0..SOF3 (FF C0..FF C3)
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) break
      const marker = bytes[offset + 1]
      offset += 2
      if (marker === 0xd9 || marker === 0xda) break
      const segmentLength = view.getUint16(offset, false)
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break
      if ((marker >= 0xc0 && marker <= 0xc3) && segmentLength >= 7) {
        const height = view.getUint16(offset + 3, false)
        const width = view.getUint16(offset + 5, false)
        if (width > 0 && height > 0) return { width, height }
      }
      offset += segmentLength
    }
  }

  // WebP: RIFF .... WEBP
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16))
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16))
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const b0 = bytes[21], b1 = bytes[22], b2 = bytes[23], b3 = bytes[24]
      const width = 1 + (((b1 & 0x3f) << 8) | b0)
      const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6))
      if (width > 0 && height > 0) return { width, height }
    } else if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = view.getUint16(26, true) & 0x3fff
      const height = view.getUint16(28, true) & 0x3fff
      if (width > 0 && height > 0) return { width, height }
    }
  }

  return null
}

export async function decodeImageNaturalSize(dataUri: string): Promise<{ width: number; height: number }> {
  const fast = parseImageHeaderDimensions(dataUri)
  if (fast) return fast
  return imageNaturalSize(dataUri)
}

/** Restore selected bitmap/image-filled layer(s) to their intrinsic naturalWidth × naturalHeight
 * in one atomic undoable change. */
export async function resizeSelectionToOriginalSize(
  editor: Editor,
  options: {
    ids?: readonly string[]
    anchor?: 'top-left' | 'center'
    resolveSize?: (uri: string) => Promise<{ width: number; height: number }>
  } = {},
): Promise<boolean> {
  if (editor.state.busy || editor.interactionActive || editor.readOnly || !commitPendingEdits(editor)) return false
  const before = editor.state.doc
  if (isProtectedPage(before, editor.state.page)) return false
  const epoch = editor.sessionGeneration
  const version = editor.state.version
  const parents = editor.parentMap(before)
  const rawIds = options.ids ?? editor.topSelection()
  if (!rawIds.length) return false
  if (
    rawIds.some(id => isEffectivelyLocked(before, id, parents) || isNodeOnProtectedPage(before, id, parents)) ||
    (options.ids === undefined && editor.state.selection.some(id => isEffectivelyLocked(before, id, parents) || isNodeOnProtectedPage(before, id, parents)))
  ) {
    return false
  }
  const targetIds = rawIds.filter(id => {
    const layer = before.nodes[id]
    return !!layer && !layer.instanceOrigin &&
      (!!primaryImageFill(layer) || !!layoutlessInstanceOriginalSize(before, layer))
  })
  if (!targetIds.length) return false

  const resolver = options.resolveSize ?? decodeImageNaturalSize
  const resolved = new Map<string, { width: number; height: number; paintId?: string }>()
  for (const id of targetIds) {
    const layer = before.nodes[id]
    const fill = primaryImageFill(layer)
    if (!fill?.image) {
      const original = layoutlessInstanceOriginalSize(before, layer)
      if (!original || !(original.width > 0) || !(original.height > 0)) continue
      resolved.set(id, { width: original.width, height: original.height })
      continue
    }
    const sourceUri = embeddedRasterUri(before, fill.image)
    if (!sourceUri) throw new Error('缺少文档内嵌图片')
    const size = await resolver(sourceUri)
    if (
      !Number.isFinite(size.width) ||
      !Number.isFinite(size.height) ||
      size.width < 1 ||
      size.height < 1 ||
      size.width > 1e6 ||
      size.height > 1e6
    ) {
      throw new Error('图片原始尺寸无效')
    }
    resolved.set(id, { width: Math.round(size.width), height: Math.round(size.height), paintId: fill.id })
  }

  if (
    editor.state.doc !== before ||
    editor.sessionGeneration !== epoch ||
    editor.state.version !== version ||
    editor.state.busy ||
    editor.interactionActive ||
    editor.readOnly ||
    isProtectedPage(editor.state.doc, editor.state.page) ||
    !resolved.size
  ) {
    return false
  }

  const anchor = options.anchor ?? 'top-left'
  const result = editor.change(
    '恢复原始尺寸',
    draft => {
      for (const [id, spec] of resolved) {
        const layer = draft.nodes[id]
        if (!layer) continue
        const previousLayer = cloneValue(layer)
        const oldWidth = layer.width
        const oldHeight = layer.height
        const dx = anchor === 'center' ? (oldWidth - spec.width) / 2 : 0
        const dy = anchor === 'center' ? (oldHeight - spec.height) / 2 : 0
        if (dx !== 0 || dy !== 0) {
          layer.transform = multiply(layer.transform, translate(dx, dy))
        }
        layer.width = spec.width
        layer.height = spec.height
        scaleLayerVectorGeometry(layer, oldWidth, oldHeight, spec.width, spec.height)
        pinResizableAxesToFixed(layer)
        if ((dx !== 0 || dy !== 0) && !layer.instance && layer.children.length > 0) {
          const childShift: Matrix = translate(-dx, -dy)
          for (const childId of layer.children) {
            const child = draft.nodes[childId]
            if (!child) continue
            setNodeTransformWithRepeat(child, multiply(childShift, child.transform))
            if (child.constraints) {
              child.constraints = { ...child.constraints, referenceWidth: layer.width, referenceHeight: layer.height }
            }
          }
          rebaseNodeAnimations(draft, layer.children, childShift)
          if (layer.guides) {
            layer.guides = layer.guides.map(guide => ({
              ...guide,
              position: guide.position - (guide.axis === 'x' ? dx : dy),
            }))
          }
        }
        if (layer.bindings) {
          delete layer.bindings.width
          delete layer.bindings.height
          if (!Object.keys(layer.bindings).length) delete layer.bindings
        }
        let committedFill: Paint | undefined
        if (spec.paintId) {
          const fill = layer.fills.find(item => item.id === spec.paintId && item.kind === 'image' && !item.video)
          if (fill) {
            delete fill.transform
            delete fill.tile
            fill.fit = 'cover'
            committedFill = fill
          }
          preserveBitmapFillStyleOverride(draft, layer, before.nodes[id])
        } else if (layer.instance?.overrides?.$root) {
          const root = layer.instance.overrides.$root
          delete root.width
          delete root.height
          if (root.bindings && typeof root.bindings === 'object' && !Array.isArray(root.bindings)) {
            const rootBindings = root.bindings as Record<string, string>
            delete rootBindings.width
            delete rootBindings.height
            if (!Object.keys(rootBindings).length) delete root.bindings
          }
          if (!Object.keys(root).length) delete layer.instance.overrides.$root
        }
        rebaseNodeLocalGeometryAnimations(draft, previousLayer, layer, { syncNetwork: false })
        if (spec.paintId && committedFill) {
          syncAnimatedImagePaint(draft, layer.id, spec.paintId, committedFill)
        }
      }
    },
    undefined,
    [...resolved.keys()],
  )
  return result.status === 'committed'
}

// ---------------------------------------------------------------------------
// Pure RGBA Pixel Selection & Destructive Bitmap Edit Helpers
// ---------------------------------------------------------------------------

function assertValidBuffer(width: number, height: number, data?: Uint8ClampedArray): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width * height > MAX_BITMAP_EDIT_PIXELS) {
    throw new RangeError('Bitmap dimensions out of bounds')
  }
  if (data && data.length !== width * height * 4) {
    throw new RangeError('RGBA buffer length does not match bitmap dimensions')
  }
}

export function createRectSelectionMask(width: number, height: number, rect: PixelRect): Uint8Array {
  assertValidBuffer(width, height)
  const mask = new Uint8Array(width * height)
  const x0 = Math.max(0, Math.min(width, Math.floor(Math.min(rect.x, rect.x + rect.width))))
  const y0 = Math.max(0, Math.min(height, Math.floor(Math.min(rect.y, rect.y + rect.height))))
  const x1 = Math.max(0, Math.min(width, Math.ceil(Math.max(rect.x, rect.x + rect.width))))
  const y1 = Math.max(0, Math.min(height, Math.ceil(Math.max(rect.y, rect.y + rect.height))))
  for (let y = y0; y < y1; y++) {
    const row = y * width
    for (let x = x0; x < x1; x++) {
      mask[row + x] = 1
    }
  }
  return mask
}

/** Pure iterative BFS magic-wand flood fill selection over RGBA pixels.
 * Tolerance is in 0..255 per channel (Chebyshev distance). */
export function magicWandSelect(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  tolerance: number,
  contiguous = true,
): Uint8Array {
  assertValidBuffer(width, height, rgba)
  const total = width * height
  const mask = new Uint8Array(total)
  const sx = Math.floor(seedX)
  const sy = Math.floor(seedY)
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) return mask

  const tol = Math.max(0, Math.min(255, Math.round(Number.isFinite(tolerance) ? tolerance : 0)))
  const seedIdx = (sy * width + sx) * 4
  const sr = rgba[seedIdx]
  const sg = rgba[seedIdx + 1]
  const sb = rgba[seedIdx + 2]
  const sa = rgba[seedIdx + 3]

  const matches = (pixelIndex: number) => {
    const o = pixelIndex * 4
    return (
      Math.abs(rgba[o] - sr) <= tol &&
      Math.abs(rgba[o + 1] - sg) <= tol &&
      Math.abs(rgba[o + 2] - sb) <= tol &&
      Math.abs(rgba[o + 3] - sa) <= tol
    )
  }

  if (!contiguous) {
    for (let i = 0; i < total; i++) {
      if (matches(i)) mask[i] = 1
    }
    return mask
  }

  const start = sy * width + sx
  const visited = new Uint8Array(total)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0
  visited[start] = 1
  mask[start] = 1
  queue[tail++] = start

  while (head < tail) {
    const current = queue[head++]
    const cx = current % width
    const cy = (current - cx) / width

    if (cx > 0) {
      const n = current - 1
      if (!visited[n]) {
        visited[n] = 1
        if (matches(n)) { mask[n] = 1; queue[tail++] = n }
      }
    }
    if (cx + 1 < width) {
      const n = current + 1
      if (!visited[n]) {
        visited[n] = 1
        if (matches(n)) { mask[n] = 1; queue[tail++] = n }
      }
    }
    if (cy > 0) {
      const n = current - width
      if (!visited[n]) {
        visited[n] = 1
        if (matches(n)) { mask[n] = 1; queue[tail++] = n }
      }
    }
    if (cy + 1 < height) {
      const n = current + width
      if (!visited[n]) {
        visited[n] = 1
        if (matches(n)) { mask[n] = 1; queue[tail++] = n }
      }
    }
  }
  return mask
}

export function invertSelectionMask(mask: Uint8Array): Uint8Array {
  const out = new Uint8Array(mask.length)
  for (let i = 0; i < mask.length; i++) out[i] = mask[i] ? 0 : 1
  return out
}

export type SelectionCombineMode = 'replace' | 'add' | 'subtract'

/** Combine a fresh marquee/wand selection with the existing mask:
 * Shift adds, Option/Alt subtracts, and an unmodified drag replaces it. */
export function combineSelectionMasks(
  base: Uint8Array | null,
  next: Uint8Array,
  mode: SelectionCombineMode,
): Uint8Array {
  if (mode === 'replace' || !base) return next
  if (base.length !== next.length) throw new RangeError('Selection mask length mismatch')
  const out = new Uint8Array(base.length)
  if (mode === 'add') {
    for (let i = 0; i < base.length; i++) out[i] = base[i] || next[i] ? 1 : 0
  } else {
    for (let i = 0; i < base.length; i++) out[i] = base[i] && !next[i] ? 1 : 0
  }
  return out
}

export function selectionMaskBounds(
  mask: Uint8Array,
  width: number,
  height: number,
): (PixelRect & { count: number }) | null {
  assertValidBuffer(width, height)
  if (mask.length !== width * height) throw new RangeError('Mask length mismatch')
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  let count = 0
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      if (!mask[row + x]) continue
      count++
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
  }
  if (!count) return null
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, count }
}

function cssRgba(text: string): { r: number; g: number; b: number; alpha: number } | null {
  const entry = parseCssColorEntry(text, '#000000', 8, 'srgb')
  if (!entry) return null
  const parsed = parsePickerColor(entry.color)
  if (!parsed) return null
  const srgb = parsed.space === 'srgb' ? parsed.rgb : convertEncoded(parsed.rgb, parsed.space, 'srgb')
  if (srgb.some(channel => !Number.isFinite(channel))) return null
  const alpha = parsed.alpha ?? (entry.opacity !== undefined ? Number(entry.opacity) / 100 : 1)
  if (!Number.isFinite(alpha)) return null
  return {
    r: Math.round(Math.max(0, Math.min(1, srgb[0])) * 255),
    g: Math.round(Math.max(0, Math.min(1, srgb[1])) * 255),
    b: Math.round(Math.max(0, Math.min(1, srgb[2])) * 255),
    alpha: Math.max(0, Math.min(1, alpha)),
  }
}

export function parseHexRgba(hex: string, opacity = 1): RgbaTuple {
  const trimmed = hex.trim()
  const clean = trimmed.replace(/^#/, '')
  let r = 0, g = 0, b = 0, a = 255
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    r = parseInt(clean[0] + clean[0], 16)
    g = parseInt(clean[1] + clean[1], 16)
    b = parseInt(clean[2] + clean[2], 16)
  } else if (/^[0-9a-f]{6}$/i.test(clean)) {
    r = parseInt(clean.slice(0, 2), 16)
    g = parseInt(clean.slice(2, 4), 16)
    b = parseInt(clean.slice(4, 6), 16)
  } else if (/^[0-9a-f]{8}$/i.test(clean)) {
    r = parseInt(clean.slice(0, 2), 16)
    g = parseInt(clean.slice(2, 4), 16)
    b = parseInt(clean.slice(4, 6), 16)
    a = parseInt(clean.slice(6, 8), 16)
  } else {
    const parsed = cssRgba(trimmed)
    if (!parsed) return [0, 0, 0, 0]
    r = parsed.r; g = parsed.g; b = parsed.b
    a = Math.round(parsed.alpha * 255)
  }
  const scaledAlpha = Math.max(0, Math.min(255, Math.round(a * Math.max(0, Math.min(1, opacity)))))
  return [r, g, b, scaledAlpha]
}

export function fillSelectionRgba(
  rgba: Uint8ClampedArray,
  mask: Uint8Array,
  color: RgbaTuple,
): Uint8ClampedArray {
  if (rgba.length !== mask.length * 4) throw new RangeError('Mask and RGBA size mismatch')
  const out = new Uint8ClampedArray(rgba)
  const [sr, sg, sb, sa] = color
  const srcA = sa / 255
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    const o = i * 4
    if (sa === 255) {
      out[o] = sr
      out[o + 1] = sg
      out[o + 2] = sb
      out[o + 3] = 255
    } else if (sa === 0) {
      out[o] = 0
      out[o + 1] = 0
      out[o + 2] = 0
      out[o + 3] = 0
    } else {
      const dstA = out[o + 3] / 255
      const outA = srcA + dstA * (1 - srcA)
      if (outA <= 0) {
        out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0
      } else {
        out[o] = Math.round((sr * srcA + out[o] * dstA * (1 - srcA)) / outA)
        out[o + 1] = Math.round((sg * srcA + out[o + 1] * dstA * (1 - srcA)) / outA)
        out[o + 2] = Math.round((sb * srcA + out[o + 2] * dstA * (1 - srcA)) / outA)
        out[o + 3] = Math.round(outA * 255)
      }
    }
  }
  return out
}

export function clearSelectionRgba(rgba: Uint8ClampedArray, mask: Uint8Array): Uint8ClampedArray {
  if (rgba.length !== mask.length * 4) throw new RangeError('Mask and RGBA size mismatch')
  const out = new Uint8ClampedArray(rgba)
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue
    const o = i * 4
    out[o] = 0
    out[o + 1] = 0
    out[o + 2] = 0
    out[o + 3] = 0
  }
  return out
}

export function cropRgbaToSelection(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  mask: Uint8Array,
): { width: number; height: number; data: Uint8ClampedArray; bounds: PixelRect } | null {
  assertValidBuffer(width, height, rgba)
  const box = selectionMaskBounds(mask, width, height)
  if (!box) return null
  const out = new Uint8ClampedArray(box.width * box.height * 4)
  for (let y = 0; y < box.height; y++) {
    const sy = box.y + y
    for (let x = 0; x < box.width; x++) {
      const sx = box.x + x
      const srcPixel = sy * width + sx
      if (!mask[srcPixel]) continue
      const srcOffset = srcPixel * 4
      const dstOffset = (y * box.width + x) * 4
      out[dstOffset] = rgba[srcOffset]
      out[dstOffset + 1] = rgba[srcOffset + 1]
      out[dstOffset + 2] = rgba[srcOffset + 2]
      out[dstOffset + 3] = rgba[srcOffset + 3]
    }
  }
  return {
    width: box.width,
    height: box.height,
    data: out,
    bounds: { x: box.x, y: box.y, width: box.width, height: box.height },
  }
}

// ---------------------------------------------------------------------------
// Deterministic Pure-JS PNG Encoder (exact RGBA -> data:image/png;base64,...)
// ---------------------------------------------------------------------------

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  out[4] = type.charCodeAt(0)
  out[5] = type.charCodeAt(1)
  out[6] = type.charCodeAt(2)
  out[7] = type.charCodeAt(3)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false)
  return out
}

/** Encode RGBA pixels into an exact, spec-valid uncompressed PNG byte stream. */
export function encodeRgbaToPngBytes(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  assertValidBuffer(width, height, rgba)
  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1)
    raw[rowStart] = 0 // filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowStart + 1)
  }

  // Zlib stream using uncompressed DEFLATE stored blocks (max 65535 bytes each).
  const maxBlock = 65535
  const blockCount = Math.max(1, Math.ceil(raw.length / maxBlock))
  const zlib = new Uint8Array(2 + raw.length + blockCount * 5 + 4)
  zlib[0] = 0x78
  zlib[1] = 0x01
  let offset = 2
  for (let i = 0; i < blockCount; i++) {
    const start = i * maxBlock
    const end = Math.min(raw.length, start + maxBlock)
    const len = end - start
    const isFinal = i === blockCount - 1 ? 1 : 0
    zlib[offset++] = isFinal
    zlib[offset++] = len & 0xff
    zlib[offset++] = (len >>> 8) & 0xff
    const nlen = (~len) & 0xffff
    zlib[offset++] = nlen & 0xff
    zlib[offset++] = (nlen >>> 8) & 0xff
    zlib.set(raw.subarray(start, end), offset)
    offset += len
  }
  const adler = adler32(raw)
  zlib[offset++] = (adler >>> 24) & 0xff
  zlib[offset++] = (adler >>> 16) & 0xff
  zlib[offset++] = (adler >>> 8) & 0xff
  zlib[offset++] = adler & 0xff

  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width, false)
  ihdrView.setUint32(4, height, false)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const sig = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
  const cIhdr = pngChunk('IHDR', ihdr)
  const cIdat = pngChunk('IDAT', zlib)
  const cIend = pngChunk('IEND', new Uint8Array(0))
  const png = new Uint8Array(sig.length + cIhdr.length + cIdat.length + cIend.length)
  let pos = 0
  for (const part of [sig, cIhdr, cIdat, cIend]) {
    png.set(part, pos)
    pos += part.length
  }
  return png
}

export function bytesToPngDataUrl(bytes: Uint8Array): string {
  return bytesToDataUrl(bytes, 'image/png')
}

export function encodeRgbaToPngDataUrl(rgba: Uint8ClampedArray, width: number, height: number): string {
  if (typeof document !== 'undefined') {
    try {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (ctx && typeof ImageData !== 'undefined') {
        const imgData = ctx.createImageData(width, height)
        imgData.data.set(rgba)
        ctx.putImageData(imgData, 0, 0)
        const url = canvas.toDataURL('image/png')
        if (url.startsWith('data:image/png;base64,')) return url
      }
    } catch {
      // Fall through to pure deterministic PNG encoder.
    }
  }
  return bytesToPngDataUrl(encodeRgbaToPngBytes(rgba, width, height))
}

export async function decodeImageToRgba(dataUri: string): Promise<PixelBuffer> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    throw new Error('当前环境不支持位图解码')
  }
  const img = new Image()
  img.src = dataUri
  await img.decode()
  const width = img.naturalWidth
  const height = img.naturalHeight
  if (!width || !height || width * height > MAX_BITMAP_EDIT_PIXELS) {
    throw new Error('位图尺寸超出编辑上限')
  }
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('无法创建位图编辑上下文')
  ctx.drawImage(img, 0, 0)
  const imageData = ctx.getImageData(0, 0, width, height)
  return { width, height, data: new Uint8ClampedArray(imageData.data) }
}

// ---------------------------------------------------------------------------
// Bitmap Pixel Edit Session Store (non-persistent UI shell state)
// ---------------------------------------------------------------------------

export type BitmapEditTarget = {
  nodeId: string
  paintId: string
  session: number
  docId: string
  pageId: string
}

type Listener = () => void
const bitmapEditListeners = new Set<Listener>()
let activeBitmapEditTarget: BitmapEditTarget | null = null

function emitBitmapEdit() {
  for (const listener of [...bitmapEditListeners]) listener()
}

export function subscribeBitmapEdit(listener: Listener): () => void {
  bitmapEditListeners.add(listener)
  return () => { bitmapEditListeners.delete(listener) }
}

export function bitmapEditSnapshot(): BitmapEditTarget | null {
  return activeBitmapEditTarget
}

export function requestBitmapEdit(editor: Editor, nodeId?: string, paintId?: string): boolean {
  if (editor.state.busy || editor.interactionActive || editor.readOnly) return false
  if (isProtectedPage(editor.state.doc, editor.state.page)) return false
  const id = nodeId ?? (editor.topSelection().length === 1 ? editor.topSelection()[0] : undefined)
  if (!id) return false
  const layer = editor.state.doc.nodes[id]
  if (!isBitmapLayer(layer)) return false
  const parents = editor.parentMap(editor.state.doc)
  if (isEffectivelyLocked(editor.state.doc, id, parents) || isNodeOnProtectedPage(editor.state.doc, id, parents)) return false
  const fill = primaryImageFill(layer, paintId)
  if (!fill?.image) return false
  activeBitmapEditTarget = {
    nodeId: id,
    paintId: fill.id,
    session: editor.sessionGeneration,
    docId: editor.state.doc.id,
    pageId: editor.state.page,
  }
  emitBitmapEdit()
  return true
}

export function closeBitmapEdit(): void {
  if (!activeBitmapEditTarget) return
  activeBitmapEditTarget = null
  emitBitmapEdit()
}

/** Commit an edited bitmap PNG back to the target layer atomically in one undo step.
 * If cropBox is supplied (in original bitmap pixel coordinates), the layer bounds and
 * transform are adjusted proportionally so cropped pixels remain aligned in place. */
export function commitEditedBitmapToLayer(
  editor: Editor,
  target: Pick<BitmapEditTarget, 'nodeId' | 'paintId'>,
  nextDataUrl: string,
  crop?: { sourceWidth: number; sourceHeight: number; rect: PixelRect },
): boolean {
  if (!nextDataUrl.startsWith('data:image/png;base64,')) return false
  if (editor.state.busy || editor.interactionActive || editor.readOnly || !commitPendingEdits(editor)) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const existing = doc.nodes[target.nodeId]
  if (!isBitmapLayer(existing) || !primaryImageFill(existing, target.paintId)) return false
  const parents = editor.parentMap(doc)
  if (isEffectivelyLocked(doc, target.nodeId, parents) || isNodeOnProtectedPage(doc, target.nodeId, parents)) return false

  const result = editor.change(
    crop ? '裁剪位图选区' : '编辑位图像素',
    draft => {
      const layer = draft.nodes[target.nodeId]
      if (!layer) return
      const fill = layer.fills.find(item => item.id === target.paintId && item.kind === 'image' && !item.video)
      if (!fill) return
      const previousLayer = cloneValue(layer)
      const oldWidth = layer.width
      const oldHeight = layer.height
      fill.image = nextDataUrl
      const natural = crop && crop.sourceWidth > 0 && crop.sourceHeight > 0
        ? { width: crop.sourceWidth, height: crop.sourceHeight }
        : undefined
      let pixels: ReturnType<typeof imagePixelMatrix> | undefined
      if (natural) {
        try {
          pixels = imagePixelMatrix(
            imageUvTransform(
              { fit: fill.fit === 'contain' ? 'contain' : fill.fit === 'stretch' ? 'stretch' : 'cover', transform: fill.transform },
              Math.max(1, layer.width),
              Math.max(1, layer.height),
              natural,
            ),
            Math.max(1, layer.width),
            Math.max(1, layer.height),
          )
        } catch {
          pixels = undefined
        }
      }
      if (crop && natural) {
        const nextFit: Paint['fit'] =
          interfacePreference.getSnapshot().uiMode === 'figma'
            ? (fill.fit === 'stretch' ? 'cover' : fill.fit)
            : 'stretch'
        delete fill.transform
        delete fill.tile
        // Map the crop rect from source pixels through the actual Fill/Fit/Crop
        // placement instead of assuming stretch, so cropped pixels stay pinned
        // (including horizontally/vertically flipped or rotated image transforms).
        if (pixels && pixels.every(Number.isFinite)) {
          const u0 = crop.rect.x / natural.width
          const v0 = crop.rect.y / natural.height
          const du = crop.rect.width / natural.width
          const dv = crop.rect.height / natural.height
          const croppedPixels: Matrix = [
            pixels[0] * du,
            pixels[1] * du,
            pixels[2] * dv,
            pixels[3] * dv,
            pixels[0] * u0 + pixels[2] * v0 + pixels[4],
            pixels[1] * u0 + pixels[3] * v0 + pixels[5],
          ]
          const c00x = croppedPixels[4], c00y = croppedPixels[5]
          const c10x = croppedPixels[0] + croppedPixels[4], c10y = croppedPixels[1] + croppedPixels[5]
          const c01x = croppedPixels[2] + croppedPixels[4], c01y = croppedPixels[3] + croppedPixels[5]
          const c11x = croppedPixels[0] + croppedPixels[2] + croppedPixels[4], c11y = croppedPixels[1] + croppedPixels[3] + croppedPixels[5]
          const left = Math.min(c00x, c10x, c01x, c11x)
          const right = Math.max(c00x, c10x, c01x, c11x)
          const top = Math.min(c00y, c10y, c01y, c11y)
          const bottom = Math.max(c00y, c10y, c01y, c11y)
          const rawWidth = right - left
          const rawHeight = bottom - top
          const nextWidth = Number(Math.max(1, rawWidth).toFixed(4))
          const nextHeight = Number(Math.max(1, rawHeight).toFixed(4))
          layer.transform = multiply(layer.transform, translate(left, top))
          layer.width = nextWidth
          layer.height = nextHeight
          const denomW = rawWidth >= 1 ? rawWidth : nextWidth
          const denomH = rawHeight >= 1 ? rawHeight : nextHeight
          const clean = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v)
          const candidate: Matrix = [
            clean(croppedPixels[0] / denomW),
            clean(croppedPixels[1] / denomH),
            clean(croppedPixels[2] / denomW),
            clean(croppedPixels[3] / denomH),
            clean((croppedPixels[4] - left) / denomW),
            clean((croppedPixels[5] - top) / denomH),
          ]
          const det = candidate[0] * candidate[3] - candidate[1] * candidate[2]
          const validCandidate = candidate.every(Number.isFinite) && Number.isFinite(det) && Math.abs(det) >= 1e-12
          if (validCandidate) {
            const implicit = imageUvTransform(
              { fit: nextFit === 'contain' ? 'contain' : nextFit === 'stretch' ? 'stretch' : 'cover' },
              nextWidth,
              nextHeight,
              { width: Math.max(1, crop.rect.width), height: Math.max(1, crop.rect.height) },
            )
            const matchesImplicit = candidate.every((value, idx) => Math.abs(value - implicit[idx]) <= 1e-6)
            if (!matchesImplicit) {
              if (draft.schemaVersion < 4) draft.schemaVersion = 4
              fill.transform = candidate
            }
          }
        } else {
          const sx = layer.width / crop.sourceWidth
          const sy = layer.height / crop.sourceHeight
          const dx = crop.rect.x * sx
          const dy = crop.rect.y * sy
          layer.transform = multiply(layer.transform, translate(dx, dy))
          layer.width = Math.max(1, Number((crop.rect.width * sx).toFixed(4)))
          layer.height = Math.max(1, Number((crop.rect.height * sy).toFixed(4)))
        }
        fill.fit = nextFit
        unbindNodeBindings(layer, ['width', 'height'])
        scaleLayerVectorGeometry(layer, oldWidth, oldHeight, layer.width, layer.height)
        pinResizableAxesToFixed(layer)
        rebaseNodeLocalGeometryAnimations(draft, previousLayer, layer, { syncNetwork: false })
      }
      preserveBitmapFillStyleOverride(draft, layer, existing)
      syncAnimatedImagePaint(draft, layer.id, target.paintId, fill)
    },
    undefined,
    [target.nodeId],
  )
  return result.status === 'committed'
}

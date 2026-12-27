/** Sketch 2026.4.1 Layer > Image suite & File > Reduce File Size… */
import type { Editor } from './engine'
import { rebaseNodeAnimations, rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { cloneValue } from './draft'
import { isEmbeddedRasterUri } from './embedded-raster'
import { embeddedRasterUri } from './raster-assets'
import { allParents, multiply, worldMatrix, type ParentMap } from './geometry'
import { imageUvTransform } from './image-crop'
import { interfacePreference } from './interface-preference'
import { desktopBridge, type DesktopResult } from './desktop'
import { uid, type DesignDocument, type DesignNode, type Matrix, type Paint, type Sizing, type Stroke } from './model'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { setNodeTransformWithRepeat } from './repeat-transforms'
import { editableAsset } from './sketch-assets'
import {
  dataUriByteLength,
  decodeEmbeddedRasterRgba,
  downsampleRgba,
  isOpaqueRgba,
  trimRgbaTransparency,
} from './png-rgba'
import { bytesToBase64 } from './shared/encoding'
import { kernelTranscodeExportPngWithQuality } from './kernel/picking'
import { managedRasterReducible, managedRasterTrimmable, encodePngBytesWithColorMetadata, encodePngDataUriWithColorMetadata } from './png-color-metadata'
import { deleteSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'

export const sketchImageCommandIds = [
  'sketch-image-replace',
  'sketch-image-remove-bg-people',
  'sketch-image-remove-bg-object',
  'sketch-image-trim-transparency',
  'sketch-image-reduce-size',
  'sketch-image-replace-with-fill',
  'sketch-reduce-file-size',
] as const

export type SketchImageCommand = (typeof sketchImageCommandIds)[number]

export function isSketchImageCommand(command: string): command is SketchImageCommand {
  return (sketchImageCommandIds as readonly string[]).includes(command)
}

function primaryImageFillIndex(node: DesignNode | undefined): number {
  if (!node || node.kind === 'slice') return -1
  for (let i = node.fills.length - 1; i >= 0; i--) {
    const f = node.fills[i]
    if (f.kind === 'image' && f.visible !== false && !!f.image && !f.video) return i
  }
  return -1
}

export function primaryImageFill(node: DesignNode | undefined): Paint | undefined {
  const index = primaryImageFillIndex(node)
  return index >= 0 ? node?.fills[index] : undefined
}

export function isImageLayer(node: DesignNode | undefined): boolean {
  return !!primaryImageFill(node)
}

function hasLockedSelection(editor: Editor): boolean {
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  for (const selected of editor.state.selection) {
    let id: string | undefined = selected
    while (id && doc.nodes[id]) {
      if (doc.nodes[id].locked) return true
      id = parents.get(id)
    }
  }
  return false
}

function mutableSelectedImageIds(editor: Editor): string[] {
  if (
    editor.state.busy ||
    editor.interactionActive ||
    editor.readOnly ||
    editor.selectionSplitsLocked() ||
    hasLockedSelection(editor)
  ) {
    return []
  }
  const ids = editor.topSelection()
  if (!ids.length) return []
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return []
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  return ids.filter(id => {
    const n = doc.nodes[id]
    return !!n && !n.instance && !n.instanceOrigin &&
      protectedNodeReason(doc, id, protectedScope) === null &&
      isImageLayer(n)
  })
}

export function canReplaceImageLayer(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  return ids.length === 1 && editor.topSelection().length === 1
}

function hasLockedDescendant(doc: DesignDocument, rootId: string): boolean {
  const root = doc.nodes[rootId]
  if (!root || !root.children.length) return false
  const visited = new Set<string>([rootId])
  const stack = [...root.children]
  while (stack.length) {
    const id = stack.pop()
    if (!id || visited.has(id)) continue
    visited.add(id)
    const child = doc.nodes[id]
    if (!child) continue
    if (child.locked) return true
    for (const nextId of child.children) stack.push(nextId)
  }
  return false
}

function hasActiveAutoLayout(node: DesignNode | undefined): boolean {
  return Boolean(node?.layout && node.layout.mode !== 'none')
}

export function canTrimImageTransparency(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  if (!ids.length || ids.length !== editor.topSelection().length) return false
  const doc = editor.state.doc
  return ids.every(id => {
    const n = doc.nodes[id]
    if (!n || hasActiveAutoLayout(n) || hasLockedDescendant(doc, id)) return false
    const fill = primaryImageFill(n)
    const uri = embeddedRasterUri(doc, fill?.image)
    if (!uri || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(uri) || n.network ||
      fill?.transform || (fill?.tile && fill.tile.mode !== 'none')) return false
    // Managed documents re-encode the exact 8-bit samples with source PNG
    // color chunks copied verbatim; profile-bearing JPEG/WebP fail closed.
    return !doc.colorManagement || managedRasterTrimmable(uri)
  })
}

export function canReplaceImageWithFill(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  return ids.length > 0 && ids.length === editor.topSelection().length
}

export function canReduceImageSize(editor: Editor): boolean {
  if (editor.readOnly) return false
  const ids = mutableSelectedImageIds(editor)
  return ids.length > 0 && ids.length === editor.topSelection().length
}

export function canRemoveImageBackground(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  if (!ids.length || ids.length !== editor.topSelection().length) return false
  const doc = editor.state.doc
  return ids.every(id => {
    const uri = embeddedRasterUri(doc, primaryImageFill(doc.nodes[id])?.image)
    return !!uri && /^data:image\/(png|jpeg|webp|heic|heif);base64,/.test(uri)
  })
}

function collectProtectedImageScope(doc: DesignDocument, parents: ParentMap) {
  const protectedScope = createProtectedNodeScope(doc, parents)
  const protectedNodeIds = new Set<string>()
  const protectedStyleIds = new Set<string>()
  const protectedRasterKeys = new Set<string>()
  const recordProtectedRaster = (p: Paint | undefined) => {
    if (p?.kind === 'image' && typeof p.image === 'string' && p.image.startsWith('fd-raster:') && !p.video) {
      protectedRasterKeys.add(p.image)
    }
  }
  for (const styleId of Object.keys(doc.designSystem?.styles ?? {})) {
    if (!editableAsset(doc, 'layer', styleId)) protectedStyleIds.add(styleId)
  }
  for (const n of Object.values(doc.nodes)) {
    const lockedOrProtected =
      isEffectivelyLocked(doc, n.id, parents) ||
      protectedNodeReason(doc, n.id, protectedScope) !== null
    if (!lockedOrProtected) continue
    protectedNodeIds.add(n.id)
    for (const fill of n.fills) recordProtectedRaster(fill)
    for (const stroke of n.strokes) recordProtectedRaster(stroke?.paint)
    for (const [field, styleId] of Object.entries(n.styleRefs ?? {})) {
      if ((field === 'fills' || field === 'strokes') && typeof styleId === 'string' && styleId) {
        protectedStyleIds.add(styleId)
      }
    }
    for (const fields of Object.values(n.instance?.overrides ?? {})) {
      if (!fields || typeof fields !== 'object') continue
      const fills = (fields as { fills?: unknown }).fills
      if (Array.isArray(fills)) for (const fill of fills) recordProtectedRaster(fill as Paint)
      const strokes = (fields as { strokes?: unknown }).strokes
      if (Array.isArray(strokes)) {
        for (const stroke of strokes) recordProtectedRaster((stroke as { paint?: Paint } | null)?.paint)
      }
      const styleRefs = (fields as { styleRefs?: unknown }).styleRefs
      if (styleRefs && typeof styleRefs === 'object' && !Array.isArray(styleRefs)) {
        for (const [field, styleId] of Object.entries(styleRefs as Record<string, unknown>)) {
          if ((field === 'fills' || field === 'strokes') && typeof styleId === 'string' && styleId) {
            protectedStyleIds.add(styleId)
          }
        }
      }
    }
  }
  for (const styleId of protectedStyleIds) {
    const style = doc.designSystem?.styles[styleId]
    if (!style || style.kind !== 'paint') continue
    if (Array.isArray(style.value)) {
      for (const fill of style.value) recordProtectedRaster(fill as Paint)
    }
    if (Array.isArray(style.strokes)) {
      for (const stroke of style.strokes) recordProtectedRaster((stroke as { paint?: Paint } | null)?.paint)
    }
  }
  return { protectedScope, protectedNodeIds, protectedStyleIds, protectedRasterKeys }
}

export function canReduceFileSize(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive || editor.readOnly) return false
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const { protectedNodeIds, protectedStyleIds, protectedRasterKeys } = collectProtectedImageScope(doc, parents)
  const hasEmbedded = (p: Paint | undefined) =>
    p?.kind === 'image' && !!p.image && !p.video &&
    !protectedRasterKeys.has(p.image) &&
    embeddedRasterUri(doc, p.image) !== undefined
  const hasOverride = (n: DesignNode) => Object.values(n.instance?.overrides ?? {}).some(fields => {
    const fills = (fields as { fills?: unknown }).fills
    const strokes = (fields as { strokes?: unknown }).strokes
    return (Array.isArray(fills) && fills.some(p => hasEmbedded(p as Paint))) ||
      (Array.isArray(strokes) && strokes.some(s => hasEmbedded((s as { paint?: Paint } | null)?.paint)))
  })
  if (Object.values(doc.nodes).some(
    n => !n.instanceOrigin && !protectedNodeIds.has(n.id) &&
      (n.fills.some(hasEmbedded) || n.strokes.some(s => hasEmbedded(s.paint)) || hasOverride(n)),
  )) return true
  if (Object.entries(doc.designSystem?.styles ?? {}).some(([styleId, style]) => {
    if (style.kind !== 'paint' || protectedStyleIds.has(styleId)) return false
    return (Array.isArray(style.value) && style.value.some(p => hasEmbedded(p as Paint))) ||
      (Array.isArray(style.strokes) && style.strokes.some(s => hasEmbedded((s as { paint?: Paint } | null)?.paint)))
  })) return true
  return Object.entries(doc.designSystem?.rasterAssets ?? {}).some(
    ([key, uri]) => !protectedRasterKeys.has(key) && isEmbeddedRasterUri(uri),
  )
}

function detachOrOverrideFillStyle(draft: DesignDocument, layer: DesignNode) {
  const styleId = layer.styleRefs?.fills
  if (!styleId) return
  const linked = draft.designSystem?.styles[styleId]
  if (interfacePreference.getSnapshot().uiMode === 'sketch' && linked?.kind === 'paint') {
    layer.sketchLayerStyleOverridden = true
    if (draft.schemaVersion < 26) draft.schemaVersion = 26
    return
  }
  if (layer.styleRefs) {
    delete layer.styleRefs.fills
    if (!Object.keys(layer.styleRefs).length) delete layer.styleRefs
  }
  delete layer.sketchLayerStyleOverridden
}

/** Replace the image fill source of a single image layer while preserving transform, corners, borders, shadows, and constraints. */
export function replaceImageLayerSource(editor: Editor, nodeId: string, imageUri: string): boolean {
  if (!isEmbeddedRasterUri(imageUri) || editor.state.busy || editor.interactionActive || editor.readOnly) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const target = doc.nodes[nodeId]
  if (!target || target.instance || target.instanceOrigin || !primaryImageFill(target)) return false
  const parents = editor.parentMap(doc)
  if (isEffectivelyLocked(doc, nodeId, parents)) return false
  if (protectedNodeReason(doc, nodeId, createProtectedNodeScope(doc, parents)) !== null) return false
  const res = editor.change('替换图像', draft => {
    const draftParents = allParents(draft)
    const n = draft.nodes[nodeId]
    if (!n || isEffectivelyLocked(draft, nodeId, draftParents)) return
    if (protectedNodeReason(draft, nodeId, createProtectedNodeScope(draft, draftParents)) !== null) return
    const idx = primaryImageFillIndex(n)
    if (idx < 0) return
    const next = { ...n.fills[idx], image: imageUri }
    delete next.video
    delete next.transform
    n.fills[idx] = next
    detachOrOverrideFillStyle(draft, n)
  })
  return res.status === 'committed'
}

type TrimPlacement = {
  rect: { x: number; y: number; width: number; height: number }
  fillTransform?: Matrix
}

function mappedTrimPlacement(
  node: DesignNode,
  fill: Paint,
  imgW: number,
  imgH: number,
  cropX: number,
  cropY: number,
  cropW: number,
  cropH: number,
): TrimPlacement | null {
  if (fill.fit === 'stretch') {
    return {
      rect: {
        x: (cropX / imgW) * node.width,
        y: (cropY / imgH) * node.height,
        width: Math.max(0.01, (cropW / imgW) * node.width),
        height: Math.max(0.01, (cropH / imgH) * node.height),
      },
    }
  }
  const fit = fill.fit === 'contain' ? 'contain' : 'cover'
  const scale = fit === 'contain'
    ? Math.min(node.width / imgW, node.height / imgH)
    : Math.max(node.width / imgW, node.height / imgH)
  const drawW = imgW * scale
  const drawH = imgH * scale
  const drawX = (node.width - drawW) / 2
  const drawY = (node.height - drawH) / 2
  const imgLeft = drawX + cropX * scale
  const imgTop = drawY + cropY * scale
  const imgRight = drawX + (cropX + cropW) * scale
  const imgBottom = drawY + (cropY + cropH) * scale
  const left = Math.max(0, Math.min(node.width, imgLeft))
  const top = Math.max(0, Math.min(node.height, imgTop))
  const right = Math.max(left, Math.min(node.width, imgRight))
  const bottom = Math.max(top, Math.min(node.height, imgBottom))
  const spanW = right - left
  const spanH = bottom - top
  if (!(spanW > 1e-9) || !(spanH > 1e-9)) return null
  const width = Math.max(0.01, spanW)
  const height = Math.max(0.01, spanH)
  const clean = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v)
  const candidate: Matrix = [
    clean((cropW * scale) / width),
    0,
    0,
    clean((cropH * scale) / height),
    clean((imgLeft - left) / width),
    clean((imgTop - top) / height),
  ]
  const implicit = imageUvTransform({ fit }, width, height, { width: cropW, height: cropH })
  const matchesImplicit = candidate.every((value, idx) => Math.abs(value - implicit[idx]) <= 1e-9)
  const det = candidate[0] * candidate[3]
  const fillTransform = !matchesImplicit && candidate.every(Number.isFinite) && Math.abs(det) >= 1e-12
    ? candidate
    : undefined
  return {
    rect: { x: left, y: top, width, height },
    ...(fillTransform ? { fillTransform } : {}),
  }
}

export type TrimTransparencyOutcome = {
  status: 'trimmed' | 'optimal' | 'empty' | 'unsupported' | 'stale' | 'ineligible'
  trimmedCount: number
}

/** Layer > Image > Trim Transparency:
 * Finds exact tight bounding box of pixels with alpha > 0 at full source resolution,
 * crops the bitmap, and compensates node width/height/transform atomically so visible pixels stay pinned. */
export async function trimImageTransparency(editor: Editor): Promise<TrimTransparencyOutcome> {
  if (!canTrimImageTransparency(editor)) return { status: 'ineligible', trimmedCount: 0 }
  const en = interfacePreference.getSnapshot().locale === 'en'
  const before = editor.state.doc
  const epoch = editor.sessionGeneration
  const version = editor.state.version
  const page = editor.state.page
  const selectionKey = editor.state.selection.join('\n')
  const ids = mutableSelectedImageIds(editor)

  const current = () =>
    editor.state.doc === before &&
    editor.sessionGeneration === epoch &&
    editor.state.version === version &&
    editor.state.page === page &&
    editor.state.selection.join('\n') === selectionKey &&
    !editor.state.busy &&
    !editor.interactionActive &&
    !editor.readOnly

  type Plan = {
    id: string
    fillIndex: number
    nextUri: string
    rect: { x: number; y: number; width: number; height: number }
    fillTransform?: Matrix
  }
  const plans: Plan[] = []
  let sawEmpty = false
  let sawOptimal = false
  let sawUnsupported = false

  for (const id of ids) {
    const layer = before.nodes[id]
    const fillIndex = primaryImageFillIndex(layer)
    if (fillIndex < 0) continue
    const fill = layer.fills[fillIndex]
    const sourceUri = embeddedRasterUri(before, fill.image)
    if (!sourceUri) {
      sawUnsupported = true
      continue
    }
    const decoded = await decodeEmbeddedRasterRgba(sourceUri)
    if (!current()) return { status: 'stale', trimmedCount: 0 }
    if (!decoded) {
      sawUnsupported = true
      continue
    }
    const trimmed = trimRgbaTransparency(decoded.width, decoded.height, decoded.rgba)
    if (trimmed.status === 'empty') {
      sawEmpty = true
      continue
    }
    if (trimmed.status === 'optimal') {
      sawOptimal = true
      continue
    }
    const placement = mappedTrimPlacement(layer, fill, decoded.width, decoded.height, trimmed.x, trimmed.y, trimmed.width, trimmed.height)
    if (!placement) {
      sawEmpty = true
      continue
    }
    const nextUri = encodePngDataUriWithColorMetadata(sourceUri, trimmed.width, trimmed.height, trimmed.rgba)
    plans.push({
      id,
      fillIndex,
      nextUri,
      rect: placement.rect,
      ...(placement.fillTransform ? { fillTransform: placement.fillTransform } : {}),
    })
  }

  if (!current()) return { status: 'stale', trimmedCount: 0 }

  if (!plans.length) {
    if (sawEmpty) {
      editor.notify(en ? 'Image is completely transparent; nothing to trim.' : '图像完全透明，无可修剪内容。')
      return { status: 'empty', trimmedCount: 0 }
    }
    if (sawOptimal) {
      editor.notify(en ? 'Image has no transparent borders to trim.' : '图像四周没有可修剪的透明区域。')
      return { status: 'optimal', trimmedCount: 0 }
    }
    editor.notify(en ? 'Unable to decode image pixels for trimming.' : '无法解码图像像素以执行修剪。')
    return { status: 'unsupported', trimmedCount: 0 }
  }

  const res = editor.change('修剪透明区域', draft => {
    for (const plan of plans) {
      const layer = draft.nodes[plan.id]
      if (!layer || !layer.fills[plan.fillIndex] || hasActiveAutoLayout(layer) || hasLockedDescendant(draft, plan.id)) continue
      const beforeLayer = cloneValue(layer)
      const beforeFillImage = beforeLayer.fills[plan.fillIndex]?.image
      const matchingKeyframeFillKeys = new Set<string>()
      if (beforeFillImage && draft.animations?.length) {
        draft.animations.forEach((clip, clipIdx) => {
          clip.tracks.forEach((track, trackIdx) => {
            if (track.nodeId !== layer.id) return
            track.keyframes.forEach((kf, kfIdx) => {
              if (kf.value.fills[plan.fillIndex]?.image === beforeFillImage) {
                matchingKeyframeFillKeys.add(`${clipIdx}:${trackIdx}:k:${kfIdx}`)
              }
            })
            ;(track.authoredKeyframes ?? []).forEach((kf, kfIdx) => {
              if (kf.value.fills[plan.fillIndex]?.image === beforeFillImage) {
                matchingKeyframeFillKeys.add(`${clipIdx}:${trackIdx}:a:${kfIdx}`)
              }
            })
          })
        })
      }
      const nextFill: Paint = {
        ...cloneValue(layer.fills[plan.fillIndex]),
        image: plan.nextUri,
      }
      if (plan.fillTransform) {
        if (draft.schemaVersion < 4) draft.schemaVersion = 4
        nextFill.transform = plan.fillTransform
      } else {
        delete nextFill.transform
      }
      layer.fills[plan.fillIndex] = cloneValue(nextFill)
      detachOrOverrideFillStyle(draft, layer)
      setNodeTransformWithRepeat(layer, multiply(layer.transform, [1, 0, 0, 1, plan.rect.x, plan.rect.y]))
      layer.width = plan.rect.width
      layer.height = plan.rect.height
      if (layer.sizing) {
        const fixAxis = (mode: Sizing['width']): Sizing['width'] =>
          mode === 'fill' || mode === 'relative' || (layer.kind !== 'text' && mode === 'hug')
            ? 'fixed' : mode
        const width = fixAxis(layer.sizing.width)
        const height = fixAxis(layer.sizing.height)
        const clearWRatio = width !== 'relative' && layer.sizing.widthRatio !== undefined
        const clearHRatio = height !== 'relative' && layer.sizing.heightRatio !== undefined
        const clearAlignStretch = layer.sizing.alignSelf === 'stretch'
        const clearJustifyStretch = layer.sizing.justifySelf === 'stretch'
        if (
          width !== layer.sizing.width ||
          height !== layer.sizing.height ||
          clearWRatio ||
          clearHRatio ||
          clearAlignStretch ||
          clearJustifyStretch
        ) {
          const nextSizing: Sizing = { ...layer.sizing, width, height }
          if (width !== 'relative') delete nextSizing.widthRatio
          if (height !== 'relative') delete nextSizing.heightRatio
          if (clearAlignStretch) nextSizing.alignSelf = null
          if (clearJustifyStretch) delete nextSizing.justifySelf
          layer.sizing = nextSizing
        }
      }
      rebaseNodeLocalGeometryAnimations(draft, beforeLayer, layer, { syncNetwork: false })
      if (matchingKeyframeFillKeys.size && draft.animations?.length) {
        draft.animations.forEach((clip, clipIdx) => {
          clip.tracks.forEach((track, trackIdx) => {
            if (track.nodeId !== layer.id) return
            track.keyframes.forEach((kf, kfIdx) => {
              if (matchingKeyframeFillKeys.has(`${clipIdx}:${trackIdx}:k:${kfIdx}`) && kf.value.fills[plan.fillIndex]) {
                kf.value.fills[plan.fillIndex] = cloneValue(nextFill)
              }
            })
            ;(track.authoredKeyframes ?? []).forEach((kf, kfIdx) => {
              if (matchingKeyframeFillKeys.has(`${clipIdx}:${trackIdx}:a:${kfIdx}`) && kf.value.fills[plan.fillIndex]) {
                kf.value.fills[plan.fillIndex] = cloneValue(nextFill)
              }
            })
          })
        })
      }
      if ((plan.rect.x !== 0 || plan.rect.y !== 0) && layer.children.length > 0) {
        const childShift: Matrix = [1, 0, 0, 1, -plan.rect.x, -plan.rect.y]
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
            position: guide.position - (guide.axis === 'x' ? plan.rect.x : plan.rect.y),
          }))
        }
      }
      if (layer.bindings) {
        delete layer.bindings.width
        delete layer.bindings.height
        if (!Object.keys(layer.bindings).length) delete layer.bindings
      }
    }
  })
  return { status: res.status === 'committed' ? 'trimmed' : 'stale', trimmedCount: plans.length }
}

/** Layer > Image > Replace Image with Fill:
 * Losslessly converts standalone image layer(s) into standard shape layer(s)
 * carrying an `image` fill, preserving crop/transform/tile, fill stack order,
 * opacity, blend, corners, borders, shadows, and constraints. */
export function replaceImageWithFill(editor: Editor): boolean {
  if (!canReplaceImageWithFill(editor)) return false
  const ids = mutableSelectedImageIds(editor)
  const res = editor.change('将图像替换为填充样式', draft => {
    for (const id of ids) {
      const layer = draft.nodes[id]
      if (!layer || layer.locked) continue
      const fillIndex = primaryImageFillIndex(layer)
      if (fillIndex < 0) continue
      const fill = layer.fills[fillIndex]
      const convertedFill: Paint = {
        ...cloneValue(fill),
        id: uid(),
        kind: 'image',
        fit: fill.fit ?? 'cover',
      }
      layer.fills[fillIndex] = convertedFill
      // Imported Sketch bitmaps are image-filled rectangles tagged
      // sketchSourceBitmap; older documents may carry the legacy sketchBitmap
      // marker. Clear both so the layer exports as a normal shape fill.
      for (const key of ['sketchSourceBitmap', 'sketchBitmap']) {
        if (readSketchNodeBinding(draft, layer, key) !== undefined) deleteSketchNodeBinding(draft, layer, key)
      }
    }
  })
  return res.status === 'committed'
}

export type ImageReductionItem = {
  sourceUri: string
  reducedUri: string
  layerNames: string[]
  nodeIds: string[]
  naturalWidth: number
  naturalHeight: number
  targetWidth: number
  targetHeight: number
  beforeBytes: number
  afterBytes: number
  savedBytes: number
  /** Number of stored inline references this savings total accounts for. */
  references: number
  /** True when an unreferenced fd-raster table entry is removed. */
  removed?: boolean
}

export type ImageReductionPlan = {
  scope: 'selection' | 'document'
  items: ImageReductionItem[]
  totalBeforeBytes: number
  totalAfterBytes: number
  totalSavedBytes: number
}

type ReductionGeometry = {
  nodeWidth: number
  nodeHeight: number
  scaleX: number
  scaleY: number
}

type ReductionPaint = ReductionGeometry & {
  fit: Paint['fit']
  transform?: Paint['transform']
  tiled: boolean
  tile?: { size: [number, number]; scale?: number }
}

type ReductionUsage = {
  paints: ReductionPaint[]
  nodeIds: Set<string>
  layerNames: Set<string>
  storageCopies: number
  orphan: boolean
}

const JPEG_REDUCTION_QUALITY = 90

function nodeGeometry(node: Pick<DesignNode, 'width' | 'height'>, sx: number, sy: number): ReductionGeometry {
  return {
    nodeWidth: Math.max(1, node.width),
    nodeHeight: Math.max(1, node.height),
    scaleX: sx,
    scaleY: sy,
  }
}

/** The stroke expands the paint mapping envelope: center is half outside the
 * path box on each side, outside adds the full width per side, inside stays in. */
function strokeEnvelope(node: Pick<DesignNode, 'strokeWeights'>, stroke: Partial<Pick<Stroke, 'width' | 'align' | 'sideWeights'>> | undefined): number {
  const weights = stroke?.sideWeights ?? node.strokeWeights
  const width = weights ? Math.max(...weights) : (stroke?.width ?? 0)
  if (!Number.isFinite(width) || width <= 0) return 0
  if (stroke?.align === 'inside') return 0
  if (stroke?.align === 'outside') return 2 * width
  return width
}

function strokeGeometry(
  node: Pick<DesignNode, 'width' | 'height' | 'strokeWeights'>,
  sx: number,
  sy: number,
  stroke: Partial<Pick<Stroke, 'width' | 'align' | 'sideWeights'>> | undefined,
): ReductionGeometry {
  const expansion = strokeEnvelope(node, stroke)
  return {
    nodeWidth: Math.max(1, node.width + expansion),
    nodeHeight: Math.max(1, node.height + expansion),
    scaleX: sx,
    scaleY: sy,
  }
}

function encodeReducedImageUri(sourceUri: string, width: number, height: number, rgba: Uint8Array): string {
  const pngBytes = encodePngBytesWithColorMetadata(sourceUri, width, height, rgba)
  // Preserve JPEG for opaque JPEG sources instead of inflating a photograph
  // into an untagged, unfiltered 32-bit RGBA PNG. Fall back to exact PNG only
  // when transparency or an unavailable encoder requires it.
  if (sourceUri.startsWith('data:image/jpeg;base64,') && isOpaqueRgba(rgba)) {
    let jpegBytes: Uint8Array | undefined
    try {
      jpegBytes = kernelTranscodeExportPngWithQuality(pngBytes, 'jpeg', 1, JPEG_REDUCTION_QUALITY)
    } catch {
      jpegBytes = undefined // Keep the lossless fallback; the byte comparison still skips growth.
    }
    if (jpegBytes?.byteLength) return `data:image/jpeg;base64,${bytesToBase64(jpegBytes)}`
  }
  return `data:image/png;base64,${bytesToBase64(pngBytes)}`
}

function animationRasterRefs(doc: DesignDocument): Set<string> {
  const refs = new Set<string>()
  const scanPaints = (paints: unknown) => {
    if (!Array.isArray(paints)) return
    for (const paint of paints) {
      const image = (paint as Paint | null)?.image
      if (typeof image === 'string' && image.startsWith('fd-raster:')) refs.add(image)
    }
  }
  const scanStrokes = (strokes: unknown) => {
    if (!Array.isArray(strokes)) return
    scanPaints(strokes.map(item => (item as { paint?: Paint } | null)?.paint))
  }
  const scanPoseKeyframes = (keyframes: ReadonlyArray<{ value?: unknown }> | undefined) => {
    for (const key of keyframes ?? []) {
      const value = key.value as { fills?: unknown; strokes?: unknown } | undefined
      scanPaints(value?.fills)
      scanStrokes(value?.strokes)
    }
  }
  const seen = new WeakSet<object>()
  const scanNested = (value: unknown, depth: number) => {
    if (depth > 16 || value == null) return
    if (typeof value === 'string') {
      if (value.startsWith('fd-raster:')) refs.add(value)
      return
    }
    if (typeof value !== 'object') return
    if (seen.has(value)) return
    seen.add(value)
    if (Array.isArray(value)) {
      for (const item of value) scanNested(item, depth + 1)
      return
    }
    for (const entry of Object.values(value as Record<string, unknown>)) scanNested(entry, depth + 1)
  }
  for (const clip of doc.animations ?? []) {
    for (const track of clip.tracks ?? []) {
      scanPoseKeyframes(track.keyframes)
      scanPoseKeyframes(track.authoredKeyframes)
      if (track.properties) {
        for (const key of track.properties.fills ?? []) scanPaints(key.value)
        for (const key of track.properties.strokes ?? []) scanStrokes(key.value)
      }
    }
    if (clip.motion) scanNested(clip.motion, 0)
  }
  return refs
}

/** Analyze oversized bitmap assets in selected layers or across the entire document. */
export async function analyzeImageSizeReduction(
  doc: DesignDocument,
  targetNodeIds?: readonly string[],
  maxScale = 2,
): Promise<ImageReductionPlan> {
  const scope: 'selection' | 'document' = targetNodeIds ? 'selection' : 'document'
  const parents = allParents(doc)
  const { protectedNodeIds, protectedStyleIds, protectedRasterKeys } = collectProtectedImageScope(doc, parents)
  const scopedIds = targetNodeIds ? new Set(targetNodeIds) : null
  const maxFactor = Number.isFinite(maxScale) && maxScale > 0 ? maxScale : 2

  const usageByUri = new Map<string, ReductionUsage>()
  const ensureUsage = (rawUri: string) => {
    let entry = usageByUri.get(rawUri)
    if (!entry) {
      entry = { paints: [], nodeIds: new Set(), layerNames: new Set(), storageCopies: 0, orphan: false }
      usageByUri.set(rawUri, entry)
    }
    return entry
  }
  const addStorageCopy = (rawUri: string, entry: ReductionUsage) => {
    if (rawUri.startsWith('data:')) entry.storageCopies += 1
    else if (rawUri.startsWith('fd-raster:')) entry.storageCopies = 1
  }
  const record = (
    id: string | undefined,
    name: string | undefined,
    geometry: ReductionGeometry,
    paint: Paint | undefined,
    countStorage = true,
  ) => {
    if (!paint || paint.kind !== 'image' || !paint.image || paint.video) return
    if (!embeddedRasterUri(doc, paint.image)) return
    const rawUri = paint.image
    const entry = ensureUsage(rawUri)
    if (countStorage) addStorageCopy(rawUri, entry)
    entry.paints.push({
      ...geometry,
      fit: paint.fit,
      ...(paint.transform ? { transform: paint.transform } : {}),
      tiled: !!paint.tile && paint.tile.mode !== 'none',
      ...(paint.tile ? {
        tile: {
          size: [paint.tile.size[0], paint.tile.size[1]] as [number, number],
          ...(paint.tile.scale !== undefined ? { scale: paint.tile.scale } : {}),
        },
      } : {}),
    })
    if (id) entry.nodeIds.add(id)
    if (name) entry.layerNames.add(name)
  }
  const styleUserMap = new Map<string, Array<{ node: DesignNode; sx: number; sy: number; field: 'fills' | 'strokes'; derived: boolean; ownerId?: string }>>()
  const addStyleUser = (
    styleId: string,
    field: 'fills' | 'strokes',
    node: DesignNode,
    sx: number,
    sy: number,
    derived = false,
    ownerId?: string,
  ) => {
    let users = styleUserMap.get(styleId)
    if (!users) {
      users = []
      styleUserMap.set(styleId, users)
    }
    users.push({ node, sx, sy, field, derived, ownerId })
  }

  const scaleById = new Map<string, { sx: number; sy: number }>()
  for (const n of Object.values(doc.nodes)) {
    const wm = worldMatrix(doc, n.id, parents)
    scaleById.set(n.id, { sx: Math.hypot(wm[0], wm[1]), sy: Math.hypot(wm[2], wm[3]) })
  }
  const originIndex = new Map<string, DesignNode>()
  for (const n of Object.values(doc.nodes)) {
    if (n.instanceOrigin) originIndex.set(`${n.instanceOrigin.owner}\0${n.instanceOrigin.key}`, n)
  }

  for (const n of Object.values(doc.nodes)) {
    // Generated instance children derive from their master component (or owner
    // instance overrides); never count them as independent storage copies or
    // node-scope blockers (#7147). Protected library/hidden/auxiliary pages and
    // locked layers are never rewritten by Reduce File Size (#7446).
    if (n.instanceOrigin || protectedNodeIds.has(n.id)) continue
    const scale = scaleById.get(n.id) ?? { sx: 1, sy: 1 }
    const fillGeometry = nodeGeometry(n, scale.sx, scale.sy)
    for (const fill of n.fills) record(n.id, n.name, fillGeometry, fill)
    for (const stroke of n.strokes) {
      if (!stroke) continue
      record(n.id, n.name, strokeGeometry(n, scale.sx, scale.sy, stroke), stroke.paint)
    }
    for (const [field, styleId] of Object.entries(n.styleRefs ?? {})) {
      if ((field === 'fills' || field === 'strokes') && typeof styleId === 'string' && styleId) {
        addStyleUser(styleId, field, n, scale.sx, scale.sy, false)
      }
    }
    for (const [key, fields] of Object.entries(n.instance?.overrides ?? {})) {
      if (!fields || typeof fields !== 'object') continue
      // A materialized descendant carries the actual size/placement of the
      // overridden layer; using the parent instance bounds overestimates the
      // required source resolution and can skip otherwise valid reductions.
      const target = key === '$root' ? n : originIndex.get(`${n.id}\0${key}`) ?? n
      const targetScale = scaleById.get(target.id) ?? scale
      const targetFillGeometry = nodeGeometry(target, targetScale.sx, targetScale.sy)
      const fills = (fields as { fills?: unknown }).fills
      if (Array.isArray(fills)) {
        for (const fill of fills) record(n.id, target.name, targetFillGeometry, fill as Paint)
      }
      const strokes = (fields as { strokes?: unknown }).strokes
      if (Array.isArray(strokes)) {
        for (const stroke of strokes) {
          const candidate = stroke as Partial<Stroke> | null
          if (!candidate?.paint) continue
          record(
            n.id,
            target.name,
            strokeGeometry(target, targetScale.sx, targetScale.sy, candidate),
            candidate.paint,
          )
        }
      }
      const styleRefs = (fields as { styleRefs?: unknown }).styleRefs
      if (styleRefs && typeof styleRefs === 'object' && !Array.isArray(styleRefs)) {
        for (const [field, styleId] of Object.entries(styleRefs as Record<string, unknown>)) {
          if ((field === 'fills' || field === 'strokes') && typeof styleId === 'string' && styleId) {
            addStyleUser(styleId, field, target, targetScale.sx, targetScale.sy, false, n.id)
          }
        }
      }
    }
  }

  // Factor scaled instance-derived display extents into already-tracked authored
  // assets without adding storage copies or nodeIds, so scaled instances are
  // never over-downsampled while master selection reduction still works (#7147).
  for (const n of Object.values(doc.nodes)) {
    if (!n.instanceOrigin) continue
    const scale = scaleById.get(n.id) ?? { sx: 1, sy: 1 }
    const fillGeometry = nodeGeometry(n, scale.sx, scale.sy)
    for (const fill of n.fills) {
      if (fill.kind === 'image' && fill.image && !fill.video && usageByUri.has(fill.image)) {
        record(undefined, undefined, fillGeometry, fill, false)
      }
    }
    for (const stroke of n.strokes) {
      const p = stroke?.paint
      if (p?.kind === 'image' && p.image && !p.video && usageByUri.has(p.image)) {
        record(undefined, undefined, strokeGeometry(n, scale.sx, scale.sy, stroke), p, false)
      }
    }
    for (const [field, styleId] of Object.entries(n.styleRefs ?? {})) {
      if ((field === 'fills' || field === 'strokes') && typeof styleId === 'string' && styleId) {
        addStyleUser(styleId, field, n, scale.sx, scale.sy, true)
      }
    }
  }

  for (const [styleId, style] of Object.entries(doc.designSystem?.styles ?? {})) {
    if (style.kind !== 'paint' || protectedStyleIds.has(styleId)) continue
    const users = styleUserMap.get(styleId) ?? []
    const paints = Array.isArray(style.value) ? style.value as Paint[] : []
    for (const paint of paints) {
      if (!paint || paint.kind !== 'image' || !paint.image || paint.video) continue
      if (!embeddedRasterUri(doc, paint.image)) continue
      // The style stores one shared copy regardless of how many layers link it.
      addStorageCopy(paint.image, ensureUsage(paint.image))
      for (const user of users) {
        const geometry = user.field === 'strokes'
          ? strokeGeometry(user.node, user.sx, user.sy, user.node.strokes[0] ?? { width: 1, align: 'center' })
          : nodeGeometry(user.node, user.sx, user.sy)
        record(
          user.derived ? undefined : (user.ownerId ?? user.node.id),
          user.derived ? undefined : user.node.name,
          geometry,
          paint,
          false,
        )
      }
    }
    for (const stroke of style.strokes ?? []) {
      const paint = stroke?.paint
      if (!paint || paint.kind !== 'image' || !paint.image || paint.video) continue
      if (!embeddedRasterUri(doc, paint.image)) continue
      addStorageCopy(paint.image, ensureUsage(paint.image))
      for (const user of users) {
        record(
          user.derived ? undefined : (user.ownerId ?? user.node.id),
          user.derived ? undefined : user.node.name,
          strokeGeometry(user.node, user.sx, user.sy, stroke),
          paint,
          false,
        )
      }
    }
  }

  const animationRefs = animationRasterRefs(doc)
  // Factor animation keyframes (pose dimensions/transforms, property size/fills/strokes,
  // and ancestor scale animations) into required resolution so animated zoom-ins never
  // over-downsample shared rasters or inline bitmaps (#7639).
  if (doc.animations?.length) {
    const ancestorMaxScale = new Map<string, { sx: number; sy: number }>()
    const bumpScale = (nodeId: string, sx: number, sy: number) => {
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) return
      const prev = ancestorMaxScale.get(nodeId)
      if (!prev) ancestorMaxScale.set(nodeId, { sx: Math.max(1, sx), sy: Math.max(1, sy) })
      else {
        prev.sx = Math.max(prev.sx, sx)
        prev.sy = Math.max(prev.sy, sy)
      }
    }
    const worldScaleForLocalTransform = (nodeId: string, localTransform: Matrix | undefined): { sx: number; sy: number } => {
      const parentId = parents.get(nodeId)
      const parentWm = parentId && doc.nodes[parentId] ? worldMatrix(doc, parentId, parents) : ([1, 0, 0, 1, 0, 0] as Matrix)
      const local = localTransform && localTransform.length === 6 ? localTransform : ([1, 0, 0, 1, 0, 0] as Matrix)
      const wm = multiply(parentWm, local)
      return { sx: Math.hypot(wm[0], wm[1]), sy: Math.hypot(wm[2], wm[3]) }
    }
    for (const clip of doc.animations) {
      for (const track of clip.tracks ?? []) {
        const node = doc.nodes[track.nodeId]
        if (!node) continue
        const restScale = scaleById.get(node.id) ?? { sx: 1, sy: 1 }
        const restLocalSx = Math.hypot(node.transform[0], node.transform[1])
        const restLocalSy = Math.hypot(node.transform[2], node.transform[3])
        const targetNodeId = node.instanceOrigin ? undefined : node.id
        const targetNodeName = node.instanceOrigin ? undefined : node.name
        let maxW = node.width
        let maxH = node.height
        let maxSx = restScale.sx
        let maxSy = restScale.sy

        const recordPose = (pose: {
          width?: number
          height?: number
          transform?: Matrix
          fills?: Paint[]
          strokes?: Stroke[]
        } | undefined) => {
          if (!pose) return
          const w = typeof pose.width === 'number' && Number.isFinite(pose.width) && pose.width > 0 ? pose.width : node.width
          const h = typeof pose.height === 'number' && Number.isFinite(pose.height) && pose.height > 0 ? pose.height : node.height
          const sc = pose.transform ? worldScaleForLocalTransform(node.id, pose.transform) : restScale
          maxW = Math.max(maxW, w)
          maxH = Math.max(maxH, h)
          maxSx = Math.max(maxSx, sc.sx)
          maxSy = Math.max(maxSy, sc.sy)
          if (pose.transform) {
            const kfLocalSx = Math.hypot(pose.transform[0], pose.transform[1])
            const kfLocalSy = Math.hypot(pose.transform[2], pose.transform[3])
            if (restLocalSx > 1e-6 && restLocalSy > 1e-6) {
              bumpScale(node.id, kfLocalSx / restLocalSx, kfLocalSy / restLocalSy)
            }
          }
          const poseBox = { width: w, height: h }
          const fillGeo = nodeGeometry(poseBox, sc.sx, sc.sy)
          const poseFills = Array.isArray(pose.fills) ? pose.fills : node.fills
          for (const fill of poseFills) {
            if (fill?.kind === 'image' && fill.image && !fill.video && (usageByUri.has(fill.image) || !protectedNodeIds.has(node.id))) {
              record(targetNodeId, targetNodeName, fillGeo, fill, false)
            }
          }
          const poseStrokes = Array.isArray(pose.strokes) ? pose.strokes : node.strokes
          for (const stroke of poseStrokes) {
            const p = stroke?.paint
            if (p?.kind === 'image' && p.image && !p.video && (usageByUri.has(p.image) || !protectedNodeIds.has(node.id))) {
              record(targetNodeId, targetNodeName, strokeGeometry({ width: w, height: h, strokeWeights: node.strokeWeights }, sc.sx, sc.sy, stroke), p, false)
            }
          }
          for (const [field, styleId] of Object.entries(node.styleRefs ?? {})) {
            if (field !== 'fills' && field !== 'strokes') continue
            const style = doc.designSystem?.styles[styleId]
            if (!style || style.kind !== 'paint' || protectedStyleIds.has(styleId)) continue
            if (Array.isArray(style.value)) {
              for (const paint of style.value as Paint[]) {
                if (paint?.kind === 'image' && paint.image && !paint.video && usageByUri.has(paint.image)) {
                  const geo = field === 'strokes'
                    ? strokeGeometry({ width: w, height: h, strokeWeights: node.strokeWeights }, sc.sx, sc.sy, node.strokes[0] ?? { width: 1, align: 'center' })
                    : fillGeo
                  record(undefined, undefined, geo, paint, false)
                }
              }
            }
            for (const stroke of style.strokes ?? []) {
              const p = stroke?.paint
              if (p?.kind === 'image' && p.image && !p.video && usageByUri.has(p.image)) {
                record(undefined, undefined, strokeGeometry({ width: w, height: h, strokeWeights: node.strokeWeights }, sc.sx, sc.sy, stroke), p, false)
              }
            }
          }
        }

        for (const kf of track.keyframes ?? []) recordPose(kf.value)
        for (const kf of track.authoredKeyframes ?? []) recordPose(kf.value)
        for (const kf of track.properties?.size ?? []) {
          const val = kf.value
          if (val && typeof val.width === 'number' && Number.isFinite(val.width) && val.width > 0) maxW = Math.max(maxW, val.width)
          if (val && typeof val.height === 'number' && Number.isFinite(val.height) && val.height > 0) maxH = Math.max(maxH, val.height)
        }
        if (maxW > node.width || maxH > node.height || maxSx > restScale.sx || maxSy > restScale.sy) {
          const peakGeo = nodeGeometry({ width: maxW, height: maxH }, maxSx, maxSy)
          for (const fill of node.fills) {
            if (fill.kind === 'image' && fill.image && !fill.video && usageByUri.has(fill.image)) {
              record(targetNodeId, targetNodeName, peakGeo, fill, false)
            }
          }
          for (const stroke of node.strokes) {
            const p = stroke?.paint
            if (p?.kind === 'image' && p.image && !p.video && usageByUri.has(p.image)) {
              record(targetNodeId, targetNodeName, strokeGeometry({ width: maxW, height: maxH, strokeWeights: node.strokeWeights }, maxSx, maxSy, stroke), p, false)
            }
          }
        }
        for (const kf of track.properties?.fills ?? []) {
          if (!Array.isArray(kf.value)) continue
          const peakGeo = nodeGeometry({ width: maxW, height: maxH }, maxSx, maxSy)
          for (const fill of kf.value) {
            if (fill?.kind === 'image' && fill.image && !fill.video && (usageByUri.has(fill.image) || !protectedNodeIds.has(node.id))) {
              record(targetNodeId, targetNodeName, peakGeo, fill, false)
            }
          }
        }
        for (const kf of track.properties?.strokes ?? []) {
          if (!Array.isArray(kf.value)) continue
          for (const stroke of kf.value) {
            const p = stroke?.paint
            if (p?.kind === 'image' && p.image && !p.video && (usageByUri.has(p.image) || !protectedNodeIds.has(node.id))) {
              record(targetNodeId, targetNodeName, strokeGeometry({ width: maxW, height: maxH, strokeWeights: node.strokeWeights }, maxSx, maxSy, stroke), p, false)
            }
          }
        }
      }
    }
    if (ancestorMaxScale.size > 0) {
      for (const n of Object.values(doc.nodes)) {
        let factorX = 1
        let factorY = 1
        let cur = parents.get(n.id)
        const visited = new Set<string>([n.id])
        while (cur && !visited.has(cur)) {
          visited.add(cur)
          const boost = ancestorMaxScale.get(cur)
          if (boost) {
            factorX *= boost.sx
            factorY *= boost.sy
          }
          cur = parents.get(cur)
        }
        if (factorX <= 1 + 1e-6 && factorY <= 1 + 1e-6) continue
        const base = scaleById.get(n.id) ?? { sx: 1, sy: 1 }
        const boostedGeo = nodeGeometry(n, base.sx * factorX, base.sy * factorY)
        for (const fill of n.fills) {
          if (fill.kind === 'image' && fill.image && !fill.video && usageByUri.has(fill.image)) {
            record(undefined, undefined, boostedGeo, fill, false)
          }
        }
        for (const stroke of n.strokes) {
          const p = stroke?.paint
          if (p?.kind === 'image' && p.image && !p.video && usageByUri.has(p.image)) {
            record(undefined, undefined, strokeGeometry(n, base.sx * factorX, base.sy * factorY, stroke), p, false)
          }
        }
      }
    }
  }
  for (const key of Object.keys(doc.designSystem?.rasterAssets ?? {})) {
    if (usageByUri.has(key) || animationRefs.has(key) || protectedRasterKeys.has(key) || !embeddedRasterUri(doc, key)) continue
    const entry = ensureUsage(key)
    entry.orphan = true
    entry.storageCopies = 1
  }

  const items: ImageReductionItem[] = []
  let totalBeforeBytes = 0
  let totalAfterBytes = 0

  for (const [rawUri, usage] of usageByUri.entries()) {
    if (protectedRasterKeys.has(rawUri)) continue
    if (!usage.orphan && usage.nodeIds.size === 0) continue
    if (scopedIds) {
      if (usage.orphan) continue
      const nodeIds = [...usage.nodeIds]
      if (!nodeIds.some(id => scopedIds.has(id))) continue
      // Selection scope must not fork a shared asset into a duplicate copy while
      // unselected layers still reference the original. Document scope updates all.
      if (nodeIds.some(id => !scopedIds.has(id))) continue
    }
    const resolvedUri = embeddedRasterUri(doc, rawUri)
    if (!resolvedUri) continue
    if (!usage.orphan && doc.colorManagement && !managedRasterReducible(resolvedUri)) continue
    const beforeBytes = dataUriByteLength(resolvedUri)
    const decoded = await decodeEmbeddedRasterRgba(resolvedUri)
    if (!decoded) continue
    const { width: natW, height: natH, rgba } = decoded
    if (usage.orphan) {
      items.push({
        sourceUri: rawUri,
        reducedUri: '',
        layerNames: [],
        nodeIds: [],
        naturalWidth: natW,
        naturalHeight: natH,
        targetWidth: 0,
        targetHeight: 0,
        beforeBytes,
        afterBytes: 0,
        savedBytes: beforeBytes,
        references: 1,
        removed: true,
      })
      totalBeforeBytes += beforeBytes
      continue
    }
    const references = Math.max(1, usage.storageCopies)
    let requiredScale = 0
    for (const paint of usage.paints) {
      const boxW = Math.max(1, paint.nodeWidth * paint.scaleX * maxFactor)
      const boxH = Math.max(1, paint.nodeHeight * paint.scaleY * maxFactor)
      let width: number
      let height: number
      if (paint.tiled) {
        // A tiled image occupies its resolved cell content extent, not just the
        // layer box; intrinsic (size 0) cells depend on the source dimensions.
        const tile = paint.tile
        const tileScale = tile?.scale !== undefined && Number.isFinite(tile.scale) && tile.scale > 0 ? tile.scale : 1
        const baseW = tile && tile.size[0] > 0 ? tile.size[0] : natW
        const baseH = tile && tile.size[1] > 0 ? tile.size[1] : natH
        width = Math.max(1, baseW * tileScale * paint.scaleX * maxFactor)
        height = Math.max(1, baseH * tileScale * paint.scaleY * maxFactor)
      } else if (paint.transform) {
        // imagePixelMatrix: image UV -> node-local pixels. Its column lengths
        // are the full placed image extent in node pixels, so crops and zooms
        // request the resolution actually displayed, not the source frame.
        const a = paint.transform[0] * paint.nodeWidth
        const b = paint.transform[1] * paint.nodeHeight
        const c = paint.transform[2] * paint.nodeWidth
        const d = paint.transform[3] * paint.nodeHeight
        width = Math.max(1, Math.hypot(a, b) * paint.scaleX * maxFactor)
        height = Math.max(1, Math.hypot(c, d) * paint.scaleY * maxFactor)
      } else if (paint.fit === 'stretch') {
        width = boxW
        height = boxH
      } else {
        const ratio = paint.fit === 'contain'
          ? Math.min(paint.nodeWidth / natW, paint.nodeHeight / natH)
          : Math.max(paint.nodeWidth / natW, paint.nodeHeight / natH)
        width = Math.max(1, natW * ratio * paint.scaleX * maxFactor)
        height = Math.max(1, natH * ratio * paint.scaleY * maxFactor)
      }
      requiredScale = Math.max(requiredScale, width / natW, height / natH)
    }
    if (!Number.isFinite(requiredScale) || requiredScale <= 0) continue
    if (requiredScale >= 1) continue
    const scale = requiredScale
    const dstW = Math.min(natW, Math.max(1, Math.round(natW * scale)))
    const dstH = Math.min(natH, Math.max(1, Math.round(natH * scale)))
    if (dstW >= natW && dstH >= natH) continue
    const resized = downsampleRgba(rgba, natW, natH, dstW, dstH)
    const reducedUri = encodeReducedImageUri(resolvedUri, dstW, dstH, resized)
    const afterBytes = dataUriByteLength(reducedUri)
    if (afterBytes >= beforeBytes) continue
    const beforeTotal = beforeBytes * references
    const afterTotal = afterBytes * references
    totalBeforeBytes += beforeTotal
    totalAfterBytes += afterTotal
    items.push({
      sourceUri: rawUri,
      reducedUri,
      layerNames: [...usage.layerNames],
      nodeIds: [...usage.nodeIds],
      naturalWidth: natW,
      naturalHeight: natH,
      targetWidth: dstW,
      targetHeight: dstH,
      beforeBytes: beforeTotal,
      afterBytes: afterTotal,
      savedBytes: beforeTotal - afterTotal,
      references,
    })
  }

  return {
    scope,
    items,
    totalBeforeBytes,
    totalAfterBytes,
    totalSavedBytes: Math.max(0, totalBeforeBytes - totalAfterBytes),
  }
}
/** Apply an analyzed image reduction plan in ONE single atomic editor.change transaction. */
export function applyImageSizeReduction(
  editor: Editor,
  plan: ImageReductionPlan,
  expectedDoc: DesignDocument,
  expectedEpoch: number,
  expectedVersion: number,
  targetNodeIds?: readonly string[],
): boolean {
  if (!plan.items.length) return false
  if (
    editor.readOnly ||
    editor.state.doc !== expectedDoc ||
    editor.sessionGeneration !== expectedEpoch ||
    editor.state.version !== expectedVersion ||
    editor.state.busy ||
    editor.interactionActive
  ) {
    return false
  }
  const planBySource = new Map(plan.items.map(item => [item.sourceUri, item]))
  const inlineReplacements = new Map<string, string>()
  for (const item of plan.items) {
    if (!item.removed && !item.sourceUri.startsWith('fd-raster:') && item.reducedUri) {
      inlineReplacements.set(item.sourceUri, item.reducedUri)
    }
  }
  const scoped = targetNodeIds ? new Set(targetNodeIds) : null
  const label = plan.scope === 'document' ? '减小文件大小' : '减小图像大小'
  const replacePaint = (paint: Paint | undefined) => {
    if (!paint || paint.kind !== 'image' || !paint.image) return
    const item = planBySource.get(paint.image)
    if (!item || item.removed) return
    const inline = inlineReplacements.get(paint.image)
    if (inline) paint.image = inline
    const tile = paint.tile
    if (tile && tile.mode !== 'none') {
      const nextSize: [number, number] = [
        tile.size[0] > 0 ? tile.size[0] : item.naturalWidth,
        tile.size[1] > 0 ? tile.size[1] : item.naturalHeight,
      ]
      if (nextSize[0] !== tile.size[0] || nextSize[1] !== tile.size[1]) {
        paint.tile = { ...tile, size: nextSize }
      }
    }
  }
  const res = editor.change(label, draft => {
    const draftParents = allParents(draft)
    const { protectedNodeIds, protectedStyleIds, protectedRasterKeys } = collectProtectedImageScope(draft, draftParents)
    const table = draft.designSystem?.rasterAssets
    if (table) {
      for (const item of plan.items) {
        if (!item.sourceUri.startsWith('fd-raster:') || !Object.hasOwn(table, item.sourceUri)) continue
        if (protectedRasterKeys.has(item.sourceUri)) continue
        if (item.removed || !item.reducedUri) delete table[item.sourceUri]
        else table[item.sourceUri] = item.reducedUri
      }
    }
    for (const n of Object.values(draft.nodes)) {
      if (n.instanceOrigin || protectedNodeIds.has(n.id)) continue
      if (scoped && !scoped.has(n.id)) continue
      for (const fill of n.fills) replacePaint(fill)
      for (const stroke of n.strokes) replacePaint(stroke.paint)
      for (const fields of Object.values(n.instance?.overrides ?? {})) {
        const fills = (fields as { fills?: unknown }).fills
        if (Array.isArray(fills)) for (const fill of fills) replacePaint(fill as Paint)
        const strokes = (fields as { strokes?: unknown }).strokes
        if (Array.isArray(strokes)) {
          for (const stroke of strokes) replacePaint((stroke as { paint?: Paint } | null)?.paint)
        }
      }
    }
    let linkedStyles: Set<string> | null = null
    if (scoped) {
      linkedStyles = new Set()
      for (const n of Object.values(draft.nodes)) {
        if (!scoped.has(n.id) || protectedNodeIds.has(n.id)) continue
        for (const styleId of Object.values(n.styleRefs ?? {})) {
          if (typeof styleId === 'string' && styleId) linkedStyles.add(styleId)
        }
        for (const fields of Object.values(n.instance?.overrides ?? {})) {
          const refs = (fields as { styleRefs?: unknown }).styleRefs
          if (!refs || typeof refs !== 'object' || Array.isArray(refs)) continue
          for (const styleId of Object.values(refs as Record<string, unknown>)) {
            if (typeof styleId === 'string' && styleId) linkedStyles.add(styleId)
          }
        }
      }
    }
    for (const [styleId, style] of Object.entries(draft.designSystem?.styles ?? {})) {
      if (protectedStyleIds.has(styleId)) continue
      if (linkedStyles && !linkedStyles.has(styleId)) continue
      if (style.kind !== 'paint') continue
      if (Array.isArray(style.value)) {
        for (const paint of style.value) replacePaint(paint as Paint)
      }
      if (Array.isArray(style.strokes)) {
        for (const stroke of style.strokes) replacePaint((stroke as { paint?: Paint } | null)?.paint)
      }
    }
    for (const clip of draft.animations ?? []) {
      for (const track of clip.tracks ?? []) {
        if (protectedNodeIds.has(track.nodeId)) continue
        if (scoped && !scoped.has(track.nodeId)) continue
        const syncPoseKeyframes = (keyframes: ReadonlyArray<{ value?: { fills?: Paint[]; strokes?: Stroke[] } }> | undefined) => {
          for (const kf of keyframes ?? []) {
            if (Array.isArray(kf.value?.fills)) {
              for (const fill of kf.value.fills) replacePaint(fill)
            }
            if (Array.isArray(kf.value?.strokes)) {
              for (const stroke of kf.value.strokes) replacePaint(stroke?.paint)
            }
          }
        }
        syncPoseKeyframes(track.keyframes)
        syncPoseKeyframes(track.authoredKeyframes)
        if (track.properties) {
          for (const kf of track.properties.fills ?? []) {
            if (Array.isArray(kf.value)) {
              for (const fill of kf.value) replacePaint(fill)
            }
          }
          for (const kf of track.properties.strokes ?? []) {
            if (Array.isArray(kf.value)) {
              for (const stroke of kf.value) replacePaint(stroke?.paint)
            }
          }
        }
      }
    }
  })
  return res.status === 'committed'
}

export type BackgroundRemovalMode = 'people' | 'object'
export type BackgroundRemovalResult =
  | { status: 'ok' }
  | { status: 'cancelled' }
  | { status: 'unavailable'; code: 'IMAGE_SEGMENTATION_UNAVAILABLE'; message: string }
  | { status: 'error'; code: string; message: string }

/** Host-policy-gated local background removal (AGENTS.md Rules #2 & #3):
 * Never silently uploads user images to external networks; fails closed with a structured
 * error when no trusted desktop vision capability is configured. */
export async function runHostBackgroundRemoval(
  editor: Editor,
  mode: BackgroundRemovalMode,
  options: {
    signal?: AbortSignal
    onProgress?: (percent: number, message: string) => void
  } = {},
): Promise<BackgroundRemovalResult> {
  const en = interfacePreference.getSnapshot().locale === 'en'
  if (!canRemoveImageBackground(editor)) {
    return {
      status: 'error',
      code: 'INVALID_SELECTION',
      message: en ? 'Select unlocked image layers.' : '请选择未锁定的图像图层。',
    }
  }

  const bridge = desktopBridge()?.imageSegmentation
  if (!bridge) {
    return {
      status: 'unavailable',
      code: 'IMAGE_SEGMENTATION_UNAVAILABLE',
      message: en
        ? 'Local background removal is unavailable: no trusted host vision segmentation provider is configured in this environment.'
        : '本地背景移除不可用：当前环境未配置受信任的本机视觉抠图能力（绝不会未经配置上传图像到外部网络）。',
    }
  }

  const before = editor.state.doc
  const epoch = editor.sessionGeneration
  const version = editor.state.version
  const page = editor.state.page
  const targets: { nodeId: string; fillIndex: number; sourceImage: string }[] = []
  for (const nodeId of editor.topSelection()) {
    const target = before.nodes[nodeId]
    const fillIndex = primaryImageFillIndex(target)
    const sourceImage = fillIndex >= 0 ? embeddedRasterUri(before, target.fills[fillIndex]?.image) : undefined
    if (fillIndex < 0 || !sourceImage) {
      return {
        status: 'error',
        code: 'NO_IMAGE_FILL',
        message: en ? 'The selected layer has no bitmap image.' : '所选图层没有位图图像。',
      }
    }
    targets.push({ nodeId, fillIndex, sourceImage })
  }
  if (!targets.length) {
    return {
      status: 'error',
      code: 'INVALID_SELECTION',
      message: en ? 'Select unlocked image layers.' : '请选择未锁定的图像图层。',
    }
  }

  const isCurrent = () =>
    !options.signal?.aborted &&
    editor.state.doc === before &&
    editor.sessionGeneration === epoch &&
    editor.state.version === version &&
    editor.state.page === page &&
    !editor.state.busy &&
    !editor.interactionActive &&
    !editor.readOnly

  options.onProgress?.(15, en ? 'Checking local vision capability…' : '正在检查本机视觉能力…')
  let status: Awaited<ReturnType<typeof bridge.status>>
  try {
    status = await bridge.status()
  } catch (error) {
    void error
    if (options.signal?.aborted) return { status: 'cancelled' }
    return {
      status: 'error',
      code: 'IMAGE_SEGMENTATION_HOST_ERROR',
      message: en
        ? 'Failed to query local background removal host capability.'
        : '查询本机背景移除宿主能力失败。',
    }
  }
  if (options.signal?.aborted) return { status: 'cancelled' }
  if (status.status !== 'ok' || !status.available || (status.modes && !status.modes.includes(mode))) {
    return {
      status: 'unavailable',
      code: 'IMAGE_SEGMENTATION_UNAVAILABLE',
      message:
        (status.status === 'ok' && status.reason) ||
        (status.status === 'error' && status.message) ||
        (en
          ? 'Local background removal is unavailable on this host.'
          : '本机宿主未启用本地背景移除引擎。'),
    }
  }

  const requestBase = uid()
  const activeRequests = new Set<string>()
  const onAbort = () => {
    for (const requestId of activeRequests) void bridge.cancel({ requestId }).catch(() => {})
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const removed: { nodeId: string; fillIndex: number; image: string }[] = []
    for (let index = 0; index < targets.length; index++) {
      const target = targets[index]
      const progress = 20 + Math.round((index / targets.length) * 65)
      options.onProgress?.(
        progress,
        targets.length > 1
          ? (en
              ? `Removing background ${index + 1}/${targets.length}…`
              : `正在移除背景 ${index + 1}/${targets.length}…`)
          : mode === 'people'
            ? (en ? 'Removing background from people…' : '正在从人物移除背景…')
            : (en ? 'Removing background from object…' : '正在从物体移除背景…'),
      )
      const requestId = `${requestBase}-${index}`
      activeRequests.add(requestId)
      let response: DesktopResult<{ image: string }>
      try {
        response = await bridge.removeBackground({ requestId, mode, image: target.sourceImage })
      } catch (error) {
        void error
        if (options.signal?.aborted) return { status: 'cancelled' }
        return {
          status: 'error',
          code: 'IMAGE_SEGMENTATION_HOST_ERROR',
          message: en
            ? 'Local background removal host request failed.'
            : '本机背景移除请求执行失败。',
        }
      } finally {
        activeRequests.delete(requestId)
      }
      if (options.signal?.aborted || response.status === 'cancelled') return { status: 'cancelled' }
      if (response.status !== 'ok') {
        return { status: 'error', code: response.code, message: response.message }
      }
      if (!isEmbeddedRasterUri(response.image)) {
        return {
          status: 'error',
          code: 'INVALID_HOST_IMAGE',
          message: en ? 'Host returned an unsupported image format.' : '宿主返回的图像格式不受支持。',
        }
      }
      removed.push({ nodeId: target.nodeId, fillIndex: target.fillIndex, image: response.image })
    }
    if (!isCurrent()) {
      return {
        status: 'error',
        code: 'STALE_SESSION',
        message: en ? 'Document changed while removing background.' : '移除背景期间文档已变化，未应用更改。',
      }
    }
    options.onProgress?.(90, en ? 'Applying transparent mask…' : '正在应用抠图结果…')
    const res = editor.change(mode === 'people' ? '从人物移除背景' : '从物体移除背景', draft => {
      for (const item of removed) {
        const layer = draft.nodes[item.nodeId]
        if (!layer || !layer.fills[item.fillIndex]) continue
        layer.fills[item.fillIndex] = { ...layer.fills[item.fillIndex], image: item.image }
        detachOrOverrideFillStyle(draft, layer)
      }
    })
    return res.status === 'committed'
      ? { status: 'ok' }
      : { status: 'error', code: 'COMMIT_FAILED', message: en ? 'Failed to apply result.' : '应用背景移除结果失败。' }
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
  }
}

// ── Lightweight shell dialog request buses ────────────────────────────────

type ReplaceRequest = { editor: Editor; nodeId: string; id: number }
type ReduceRequest = { editor: Editor; scope: 'selection' | 'document'; id: number }
type RemoveBgRequest = { editor: Editor; mode: BackgroundRemovalMode; id: number }

let nextReqId = 1
const replaceListeners = new Set<(req: ReplaceRequest) => void>()
const reduceListeners = new Set<(req: ReduceRequest) => void>()
const removeBgListeners = new Set<(req: RemoveBgRequest) => void>()

export function subscribeReplaceImagePicker(fn: (req: ReplaceRequest) => void) {
  replaceListeners.add(fn)
  return () => { replaceListeners.delete(fn) }
}
export function requestReplaceImagePicker(editor: Editor, nodeId?: string): boolean {
  if (editor.state.busy || editor.interactionActive || editor.readOnly) return false
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return false
  const id = nodeId ?? (canReplaceImageLayer(editor) ? editor.topSelection()[0] : undefined)
  if (!id) return false
  const target = doc.nodes[id]
  if (!target || target.instance || target.instanceOrigin || !isImageLayer(target)) return false
  const parents = editor.parentMap(doc)
  if (isEffectivelyLocked(doc, id, parents) || protectedNodeReason(doc, id, createProtectedNodeScope(doc, parents)) !== null) {
    return false
  }
  const req = { editor, nodeId: id, id: nextReqId++ }
  for (const fn of [...replaceListeners]) fn(req)
  return replaceListeners.size > 0
}

export function subscribeReduceSizeDialog(fn: (req: ReduceRequest) => void) {
  reduceListeners.add(fn)
  return () => { reduceListeners.delete(fn) }
}
export function requestReduceSizeDialog(editor: Editor, scope: 'selection' | 'document'): boolean {
  if (scope === 'selection' ? !canReduceImageSize(editor) : !canReduceFileSize(editor)) return false
  const req = { editor, scope, id: nextReqId++ }
  for (const fn of [...reduceListeners]) fn(req)
  return reduceListeners.size > 0
}

export function subscribeRemoveBackgroundSheet(fn: (req: RemoveBgRequest) => void) {
  removeBgListeners.add(fn)
  return () => { removeBgListeners.delete(fn) }
}
export function requestRemoveBackgroundSheet(editor: Editor, mode: BackgroundRemovalMode): boolean {
  if (!canRemoveImageBackground(editor)) return false
  const req = { editor, mode, id: nextReqId++ }
  for (const fn of [...removeBgListeners]) fn(req)
  return removeBgListeners.size > 0
}

/** Sketch 2026.4.1 Layer > Image suite & File > Reduce File Size… */
import type { Editor } from './engine'
import { cloneValue } from './draft'
import { isEmbeddedRasterUri } from './embedded-raster'
import { embeddedRasterUri } from './raster-assets'
import { allParents, multiply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { desktopBridge } from './desktop'
import { uid, type DesignDocument, type DesignNode, type Paint } from './model'
import {
  dataUriByteLength,
  decodeEmbeddedRasterRgba,
  downsampleRgba,
  encodePngDataUri,
  trimRgbaTransparency,
} from './png-rgba'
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

export function primaryImageFill(node: DesignNode | undefined): Paint | undefined {
  if (!node || node.kind === 'slice') return undefined
  return node.fills.find(f => f.kind === 'image' && !!f.image && !f.video)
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
  if (editor.state.busy || editor.interactionActive || hasLockedSelection(editor)) return []
  const ids = editor.topSelection()
  if (!ids.length) return []
  const doc = editor.state.doc
  return ids.filter(id => {
    const n = doc.nodes[id]
    return !!n && !n.instance && !n.instanceOrigin && isImageLayer(n)
  })
}

export function canReplaceImageLayer(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  return ids.length === 1 && editor.topSelection().length === 1
}

export function canTrimImageTransparency(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  if (!ids.length || ids.length !== editor.topSelection().length) return false
  const doc = editor.state.doc
  // Exact RGBA trimming re-encodes as untagged PNG: do not strip managed
  // wide-gamut profiles, and only offer formats the exact decoder supports.
  if (doc.colorManagement) return false
  return ids.every(id => {
    const n = doc.nodes[id]
    const fill = primaryImageFill(n)
    const uri = embeddedRasterUri(doc, fill?.image)
    return !!uri && /^data:image\/(png|jpeg|webp|gif);base64,/.test(uri) && !n.network &&
      !fill?.transform && (!fill?.tile || fill.tile.mode === 'none')
  })
}

export function canReplaceImageWithFill(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  return ids.length > 0 && ids.length === editor.topSelection().length
}

export function canReduceImageSize(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  return ids.length > 0 && ids.length === editor.topSelection().length
}

export function canRemoveImageBackground(editor: Editor): boolean {
  const ids = mutableSelectedImageIds(editor)
  if (ids.length !== 1 || editor.topSelection().length !== 1) return false
  const doc = editor.state.doc
  const fill = primaryImageFill(doc.nodes[ids[0]])
  const uri = embeddedRasterUri(doc, fill?.image)
  return !!uri && /^data:image\/(png|jpeg|webp|heic|heif);base64,/.test(uri)
}

export function canReduceFileSize(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  const hasEmbedded = (p: Paint | undefined) =>
    p?.kind === 'image' && !!p.image && !p.video && embeddedRasterUri(doc, p.image) !== undefined
  const hasOverride = (n: DesignNode) => Object.values(n.instance?.overrides ?? {}).some(fields => {
    const fills = (fields as { fills?: unknown }).fills
    const strokes = (fields as { strokes?: unknown }).strokes
    return (Array.isArray(fills) && fills.some(p => hasEmbedded(p as Paint))) ||
      (Array.isArray(strokes) && strokes.some(s => hasEmbedded((s as { paint?: Paint } | null)?.paint)))
  })
  return Object.values(doc.nodes).some(
    n => !n.instanceOrigin && (n.fills.some(hasEmbedded) || n.strokes.some(s => hasEmbedded(s.paint)) || hasOverride(n)),
  )
}

/** Replace the image fill source of a single image layer while preserving transform, corners, borders, shadows, and constraints. */
export function replaceImageLayerSource(editor: Editor, nodeId: string, imageUri: string): boolean {
  if (!isEmbeddedRasterUri(imageUri) || editor.state.busy || editor.interactionActive) return false
  const target = editor.state.doc.nodes[nodeId]
  if (!target || target.locked || target.instance || target.instanceOrigin || !primaryImageFill(target)) return false
  const res = editor.change('替换图像', draft => {
    const n = draft.nodes[nodeId]
    if (!n || n.locked) return
    const idx = n.fills.findIndex(f => f.kind === 'image' && !!f.image && !f.video)
    if (idx < 0) return
    const next = { ...n.fills[idx], image: imageUri }
    delete next.video
    delete next.transform
    n.fills[idx] = next
  })
  return res.status === 'committed'
}

function mappedTrimRect(
  node: DesignNode,
  fill: Paint,
  imgW: number,
  imgH: number,
  cropX: number,
  cropY: number,
  cropW: number,
  cropH: number,
): { x: number; y: number; width: number; height: number } {
  if (fill.fit === 'stretch') {
    return {
      x: (cropX / imgW) * node.width,
      y: (cropY / imgH) * node.height,
      width: Math.max(0.01, (cropW / imgW) * node.width),
      height: Math.max(0.01, (cropH / imgH) * node.height),
    }
  }
  const scale = fill.fit === 'contain'
    ? Math.min(node.width / imgW, node.height / imgH)
    : Math.max(node.width / imgW, node.height / imgH)
  const drawW = imgW * scale
  const drawH = imgH * scale
  const drawX = (node.width - drawW) / 2
  const drawY = (node.height - drawH) / 2
  const left = Math.max(0, Math.min(node.width, drawX + cropX * scale))
  const top = Math.max(0, Math.min(node.height, drawY + cropY * scale))
  const right = Math.max(left, Math.min(node.width, drawX + (cropX + cropW) * scale))
  const bottom = Math.max(top, Math.min(node.height, drawY + (cropY + cropH) * scale))
  return {
    x: left,
    y: top,
    width: Math.max(0.01, right - left),
    height: Math.max(0.01, bottom - top),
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
    !editor.interactionActive

  type Plan = {
    id: string
    fillIndex: number
    nextUri: string
    rect: { x: number; y: number; width: number; height: number }
  }
  const plans: Plan[] = []
  let sawEmpty = false
  let sawOptimal = false
  let sawUnsupported = false

  for (const id of ids) {
    const layer = before.nodes[id]
    const fillIndex = layer.fills.findIndex(f => f.kind === 'image' && !!f.image && !f.video)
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
    const nextUri = encodePngDataUri(trimmed.width, trimmed.height, trimmed.rgba)
    const rect = mappedTrimRect(layer, fill, decoded.width, decoded.height, trimmed.x, trimmed.y, trimmed.width, trimmed.height)
    plans.push({ id, fillIndex, nextUri, rect })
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
      if (!layer || !layer.fills[plan.fillIndex]) continue
      layer.fills[plan.fillIndex] = {
        ...layer.fills[plan.fillIndex],
        image: plan.nextUri,
      }
      layer.transform = multiply(layer.transform, [1, 0, 0, 1, plan.rect.x, plan.rect.y])
      layer.width = plan.rect.width
      layer.height = plan.rect.height
    }
  })
  return { status: res.status === 'committed' ? 'trimmed' : 'stale', trimmedCount: plans.length }
}

/** Layer > Image > Replace Image with Fill:
 * Losslessly converts standalone image layer(s) into standard rectangle shape layer(s)
 * carrying an `image` fill (`fit: 'cover'`), preserving transform, opacity, blend, corners, borders, shadows, and constraints. */
export function replaceImageWithFill(editor: Editor): boolean {
  if (!canReplaceImageWithFill(editor)) return false
  const ids = mutableSelectedImageIds(editor)
  const res = editor.change('将图像替换为填充样式', draft => {
    for (const id of ids) {
      const layer = draft.nodes[id]
      if (!layer || layer.locked) continue
      const fill = primaryImageFill(layer)
      if (!fill?.image) continue
      const convertedFill: Paint = {
        ...cloneValue(fill),
        id: uid(),
        kind: 'image',
        fit: 'cover',
      }
      delete convertedFill.transform
      delete convertedFill.tile
      const others = layer.fills.filter(item => item.id !== fill.id)
      layer.fills = [convertedFill, ...others]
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
}

export type ImageReductionPlan = {
  scope: 'selection' | 'document'
  items: ImageReductionItem[]
  totalBeforeBytes: number
  totalAfterBytes: number
  totalSavedBytes: number
}

/** Analyze oversized bitmap assets in selected layers or across the entire document. */
export async function analyzeImageSizeReduction(
  doc: DesignDocument,
  targetNodeIds?: readonly string[],
  maxScale = 2,
): Promise<ImageReductionPlan> {
  const scope: 'selection' | 'document' = targetNodeIds ? 'selection' : 'document'
  const parents = allParents(doc)
  const scopedIds = targetNodeIds ? new Set(targetNodeIds) : null
  const maxFactor = Number.isFinite(maxScale) && maxScale > 0 ? maxScale : 2

  // Required source resolution is computed after decoding each URI, because
  // implicit cover/contain placement depends on the image's natural extent.
  type Usage = {
    paints: Array<{
      nodeWidth: number
      nodeHeight: number
      scaleX: number
      scaleY: number
      fit: Paint['fit']
      transform?: Paint['transform']
      tiled: boolean
    }>
    nodeIds: Set<string>
    layerNames: Set<string>
  }
  const usageByUri = new Map<string, Usage>()
  const record = (id: string, name: string, width: number, height: number, sx: number, sy: number, p: Paint) => {
    if (p.kind !== 'image' || !p.image || p.video) return
    if (!embeddedRasterUri(doc, p.image)) return
    let entry = usageByUri.get(p.image)
    if (!entry) {
      entry = { paints: [], nodeIds: new Set(), layerNames: new Set() }
      usageByUri.set(p.image, entry)
    }
    entry.paints.push({
      nodeWidth: Math.max(1, width),
      nodeHeight: Math.max(1, height),
      scaleX: sx,
      scaleY: sy,
      fit: p.fit,
      transform: p.transform,
      tiled: !!p.tile && p.tile.mode !== 'none',
    })
    entry.nodeIds.add(id)
    entry.layerNames.add(name)
  }
  const inspectNode = (n: DesignNode) => {
    const wm = worldMatrix(doc, n.id, parents)
    const sx = Math.hypot(wm[0], wm[1])
    const sy = Math.hypot(wm[2], wm[3])
    for (const fill of n.fills) record(n.id, n.name, n.width, n.height, sx, sy, fill)
    for (const stroke of n.strokes) record(n.id, n.name, n.width, n.height, sx, sy, stroke.paint)
    for (const [key, fields] of Object.entries(n.instance?.overrides ?? {})) {
      const fills = (fields as { fills?: unknown }).fills
      if (Array.isArray(fills)) for (const fill of fills) record(n.id, n.name, n.width, n.height, sx, sy, fill as Paint)
      const strokes = (fields as { strokes?: unknown }).strokes
      if (Array.isArray(strokes)) {
        for (const stroke of strokes) {
          const paint = (stroke as { paint?: Paint } | null)?.paint
          if (paint) record(n.id, n.name, n.width, n.height, sx, sy, paint)
        }
      }
    }
  }
  for (const n of Object.values(doc.nodes)) inspectNode(n)

  const items: ImageReductionItem[] = []
  let totalBeforeBytes = 0
  let totalAfterBytes = 0

  for (const [rawUri, usage] of usageByUri.entries()) {
    // The exact RGBA codec cannot carry a source ICC/cICP profile; never strip
    // managed wide-gamut/HDR color by re-encoding an untagged PNG.
    if (doc.colorManagement) continue
    if (scopedIds && ![...usage.nodeIds].some(id => scopedIds.has(id))) continue
    // Selection scope must not fork a shared asset into a duplicate copy while
    // unselected layers still reference the original. Document scope updates all.
    if (scopedIds && [...usage.nodeIds].some(id => !scopedIds.has(id))) continue
    const resolvedUri = embeddedRasterUri(doc, rawUri)
    if (!resolvedUri) continue
    const beforeBytes = dataUriByteLength(resolvedUri)
    const decoded = await decodeEmbeddedRasterRgba(resolvedUri)
    if (!decoded) continue
    const { width: natW, height: natH, rgba } = decoded
    let requiredScale = 0
    for (const paint of usage.paints) {
      const boxW = Math.max(1, paint.nodeWidth * paint.scaleX * maxFactor)
      const boxH = Math.max(1, paint.nodeHeight * paint.scaleY * maxFactor)
      let width: number
      let height: number
      if (paint.tiled) {
        width = boxW
        height = boxH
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
    const scale = Math.min(1, requiredScale)
    if (scale >= 1) continue
    const dstW = Math.min(natW, Math.max(1, Math.round(natW * scale)))
    const dstH = Math.min(natH, Math.max(1, Math.round(natH * scale)))
    if (dstW >= natW && dstH >= natH) continue
    const resized = downsampleRgba(rgba, natW, natH, dstW, dstH)
    const reducedUri = encodePngDataUri(dstW, dstH, resized)
    const afterBytes = dataUriByteLength(reducedUri)
    if (afterBytes >= beforeBytes) continue
    totalBeforeBytes += beforeBytes
    totalAfterBytes += afterBytes
    items.push({
      sourceUri: rawUri,
      reducedUri,
      layerNames: [...usage.layerNames],
      nodeIds: [...usage.nodeIds],
      naturalWidth: natW,
      naturalHeight: natH,
      targetWidth: dstW,
      targetHeight: dstH,
      beforeBytes,
      afterBytes,
      savedBytes: beforeBytes - afterBytes,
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
    editor.state.doc !== expectedDoc ||
    editor.sessionGeneration !== expectedEpoch ||
    editor.state.version !== expectedVersion ||
    editor.state.busy ||
    editor.interactionActive
  ) {
    return false
  }
  const replacements = new Map(plan.items.map(item => [item.sourceUri, item.reducedUri]))
  const scoped = targetNodeIds ? new Set(targetNodeIds) : null
  const label = plan.scope === 'document' ? '缩减文件大小' : '减少图像大小'
  const inlineReplacements = new Map<string, string>()
  for (const [source, reduced] of replacements) {
    if (source.startsWith('fd-raster:')) continue
    inlineReplacements.set(source, reduced)
  }
  const replacePaint = (paint: Paint | undefined) => {
    if (paint?.kind === 'image' && paint.image && inlineReplacements.has(paint.image)) {
      paint.image = inlineReplacements.get(paint.image)!
    }
  }
  const res = editor.change(label, draft => {
    const table = draft.designSystem?.rasterAssets
    if (table) {
      for (const [source, reduced] of replacements) {
        if (source.startsWith('fd-raster:') && Object.hasOwn(table, source)) table[source] = reduced
      }
    }
    for (const n of Object.values(draft.nodes)) {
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
      message: en ? 'Select one unlocked image layer.' : '请选择一个未锁定的图像图层。',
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
  const nodeId = editor.topSelection()[0]
  const target = before.nodes[nodeId]
  const fillIndex = target.fills.findIndex(f => f.kind === 'image' && !!f.image && !f.video)
  const sourceImage = embeddedRasterUri(before, target.fills[fillIndex]?.image)
  if (fillIndex < 0 || !sourceImage) {
    return {
      status: 'error',
      code: 'NO_IMAGE_FILL',
      message: en ? 'The selected layer has no bitmap image.' : '所选图层没有位图图像。',
    }
  }

  const isCurrent = () =>
    !options.signal?.aborted &&
    editor.state.doc === before &&
    editor.sessionGeneration === epoch &&
    editor.state.version === version &&
    editor.state.page === page &&
    !editor.state.busy &&
    !editor.interactionActive

  options.onProgress?.(15, en ? 'Checking local vision capability…' : '正在检查本机视觉能力…')
  const status = await bridge.status()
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

  const requestId = uid()
  const onAbort = () => {
    void bridge.cancel({ requestId }).catch(() => {})
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })
  try {
    options.onProgress?.(
      45,
      mode === 'people'
        ? (en ? 'Removing background from people…' : '正在从人物移除背景…')
        : (en ? 'Removing background from object…' : '正在从物体移除背景…'),
    )
    const response = await bridge.removeBackground({
      requestId,
      mode,
      image: sourceImage,
    })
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
    if (!isCurrent()) {
      return {
        status: 'error',
        code: 'STALE_SESSION',
        message: en ? 'Document changed while removing background.' : '移除背景期间文档已变化，未应用更改。',
      }
    }
    options.onProgress?.(90, en ? 'Applying transparent mask…' : '正在应用抠图结果…')
    const res = editor.change(mode === 'people' ? '从人物移除背景' : '从物体移除背景', draft => {
      const layer = draft.nodes[nodeId]
      if (!layer || !layer.fills[fillIndex]) return
      layer.fills[fillIndex] = { ...layer.fills[fillIndex], image: response.image }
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
  const id = nodeId ?? (canReplaceImageLayer(editor) ? editor.topSelection()[0] : undefined)
  if (!id) return false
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

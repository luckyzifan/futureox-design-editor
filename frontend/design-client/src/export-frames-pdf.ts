import { withDocumentSpace } from './color'
import { rewriteDocumentColorsForSpace } from './color-field'
import { exportRasterBatch, filename, visualExportDocument } from './export'
import { resourceLimits } from './resource-budget'
import { bytesToDataUrl } from './shared/encoding'
import { isSketchFrameFillIncludedInExport, pageShowsBackgroundInExports, pdfVectorIssues, rotatedFrameViewport } from './export-metadata'
import { realPages } from './fig-document'
import { apply, inverse, scene } from './geometry'
import { immutableDocument } from './immutable-document'
import {
  kernelExportLayout,
  kernelExportPlan,
  kernelLayout,
  kernelLayoutReady,
  kernelPdfVectorPages,
  kernelPdfVectorPageSets,
  kernelSpatialDocument,
  requiresSpatialRaster,
  type KernelPdfBookPageSpec,
} from './kernel/picking'
import { displayedLayerChildren } from './layer-order'
import type { DesignDocument, DesignNode, Matrix } from './model'
import { expandRepeats } from './repeat-transforms'

export type FramePdfOrder =
  | 'reading-row'
  | 'reading-row-rtl'
  | 'reading-column'
  | 'layer-order'
  | 'reverse-layer-order'

export interface ExportablePdfFrame {
  id: string
  pageId: string
  pageName: string
  name: string
  x: number
  y: number
  width: number
  height: number
  pageBackground: string
  vectorIssues: string[]
  layerIndex: number
  blocked?: FramePdfBlock
  worldToPage?: Matrix
  rotated?: boolean
  rasterFallback?: boolean
  maxRasterScale?: number
}

export type FramePdfBlock = 'bounds' | 'title-bounds' | 'extended-srgb' | 'linear-hdr' | 'inspection' | 'raster-scale'
export type FramePdfQuality = 'high' | 'medium' | 'low'
export type FramePdfColorProfile = 'srgb' | 'display-p3'
export const FRAME_PDF_SCALES: Readonly<Record<FramePdfQuality, number>> = { high: 2, medium: 1.5, low: 1 }
export const FRAME_PDF_TITLE_BAND = 28
export function maxPdfBookFrames() {
  return resourceLimits().maxPdfBookFrames
}
export function maxPdfBookBytes() {
  return resourceLimits().maxPdfBookBytes
}
export const MAX_PDF_BOOK_FRAMES = maxPdfBookFrames()
export const MAX_PDF_BOOK_BYTES = maxPdfBookBytes()
const MAX_PDF_SIDE_POINTS = 14400
// Mirrors the kernel's managed/Figma export and PDF image decode ceilings.
const MAX_PDF_RASTER_SIDE = 8192
const MAX_PDF_RASTER_PIXELS = 8_388_608

function frameRasterPlan(width: number, height: number, scale: number) {
  let widthPx: number
  let heightPx: number
  try {
    const plan = kernelExportPlan({ x: 0, y: 0, width, height }, scale)
    widthPx = plan.width
    heightPx = plan.height
  } catch {
    widthPx = Math.ceil(width * scale)
    heightPx = Math.ceil(height * scale)
  }
  const fits = widthPx <= MAX_PDF_RASTER_SIDE && heightPx <= MAX_PDF_RASTER_SIDE &&
    widthPx * heightPx <= MAX_PDF_RASTER_PIXELS
  const safe = Math.min(
    MAX_PDF_RASTER_SIDE / width,
    MAX_PDF_RASTER_SIDE / height,
    Math.sqrt(MAX_PDF_RASTER_PIXELS / (width * height)),
  )
  return { width: widthPx, height: heightPx, fits, maxScale: Math.floor(safe * 100) / 100 }
}

function frameBlock(
  width: number,
  height: number,
  issues: readonly string[],
  rasterFallback: boolean,
  rasterScale: number,
  includeFrameTitles = false,
): FramePdfBlock | undefined {
  if (![width, height].every(size => Number.isFinite(size) && size >= 1 && size <= MAX_PDF_SIDE_POINTS)) return 'bounds'
  if (includeFrameTitles && height + FRAME_PDF_TITLE_BAND > MAX_PDF_SIDE_POINTS) return 'title-bounds'
  if (issues.includes('扩展 sRGB 预览')) return 'extended-srgb'
  if (issues.includes('线性光广色域/HDR 合成')) return 'linear-hdr'
  if (rasterFallback && !frameRasterPlan(width, height, rasterScale).fits) return 'raster-scale'
  return undefined
}

function frameExportError(frame: ExportablePdfFrame, rasterScale = FRAME_PDF_SCALES.high) {
  switch (frame.blocked) {
    case 'bounds': return `Frame “${frame.name}” (${frame.width}×${frame.height} pt) exceeds PDF 1–14400 pt page bounds`
    case 'title-bounds': return `Frame “${frame.name}” (${frame.width}×${frame.height} pt) with its ${FRAME_PDF_TITLE_BAND} pt frame title exceeds the 14400 pt PDF height limit`
    case 'extended-srgb': return `Frame “${frame.name}” uses extended sRGB values that PDF cannot preserve losslessly`
    case 'linear-hdr': return `Frame “${frame.name}” uses linear wide-gamut/HDR mask compositing; export PNG instead`
    case 'inspection': return `Frame “${frame.name}” could not be checked for PDF export`
    case 'raster-scale': {
      const plan = frameRasterPlan(frame.width, frame.height, rasterScale)
      return `Frame “${frame.name}” raster fallback at ${rasterScale}× is ${plan.width}×${plan.height} px, exceeding the PDF limit of ${MAX_PDF_RASTER_SIDE} px per side or ${MAX_PDF_RASTER_PIXELS} pixels; use at most ${plan.maxScale}×`
    }
    default: return 'Frame cannot be exported to PDF'
  }
}

function sortPageReadingOrder(
  pageFrames: ExportablePdfFrame[],
  axis: 'row' | 'column',
  direction: 'ltr' | 'rtl' = 'ltr',
): ExportablePdfFrame[] {
  const primary = (frame: ExportablePdfFrame) => axis === 'row' ? frame.y : frame.x
  const secondary = (frame: ExportablePdfFrame) => (axis === 'row' ? frame.x : frame.y) * (direction === 'rtl' ? -1 : 1)
  const extent = (frame: ExportablePdfFrame) => axis === 'row' ? frame.height : frame.width
  const byPrimary = [...pageFrames].sort((a, b) =>
    primary(a) - primary(b)
    || secondary(a) - secondary(b)
    || a.layerIndex - b.layerIndex
    || a.id.localeCompare(b.id),
  )
  const ordered: ExportablePdfFrame[] = []
  let band: ExportablePdfFrame[] = []
  let anchor: ExportablePdfFrame | null = null
  const flush = () => {
    if (!band.length) return
    band.sort((a, b) =>
      secondary(a) - secondary(b)
      || primary(a) - primary(b)
      || a.layerIndex - b.layerIndex
      || a.id.localeCompare(b.id),
    )
    ordered.push(...band)
    band = []
    anchor = null
  }
  for (const frame of byPrimary) {
    if (!anchor) {
      anchor = frame
      band.push(frame)
      continue
    }
    const threshold = Math.max(8, Math.min(extent(anchor), extent(frame)) * 0.25)
    if (primary(frame) - primary(anchor) <= threshold) {
      band.push(frame)
    } else {
      flush()
      anchor = frame
      band.push(frame)
    }
  }
  flush()
  return ordered
}

export function sortExportablePdfFrames(
  frames: readonly ExportablePdfFrame[],
  order: FramePdfOrder,
): ExportablePdfFrame[] {
  const list = [...frames]
  if (order === 'layer-order') {
    return list.sort((a, b) => a.layerIndex - b.layerIndex || a.id.localeCompare(b.id))
  }
  const byPage = new Map<string, { minLayer: number; frames: ExportablePdfFrame[] }>()
  for (const frame of list) {
    const group = byPage.get(frame.pageId)
    if (group) {
      group.minLayer = Math.min(group.minLayer, frame.layerIndex)
      group.frames.push(frame)
    } else {
      byPage.set(frame.pageId, { minLayer: frame.layerIndex, frames: [frame] })
    }
  }
  const pageGroups = [...byPage.values()].sort((a, b) => a.minLayer - b.minLayer)
  if (order === 'reverse-layer-order') {
    return pageGroups.flatMap(group =>
      [...group.frames].sort((a, b) => b.layerIndex - a.layerIndex || a.id.localeCompare(b.id)),
    )
  }
  const axis = order === 'reading-column' ? 'column' : 'row'
  const direction = order === 'reading-row-rtl' ? 'rtl' : 'ltr'
  return pageGroups.flatMap(group => sortPageReadingOrder(group.frames, axis, direction))
}

export function collectExportablePdfFrames(
  inputDoc: DesignDocument,
  options: {
    pageId?: string
    order?: FramePdfOrder
    rasterScale?: number
    renderAsBitmaps?: boolean
    includeFrameTitles?: boolean
    laidOut?: boolean
  } = {},
): ExportablePdfFrame[] {
  const visualDoc = visualExportDocument(inputDoc)
  const doc = options.laidOut || !kernelLayoutReady()
    ? visualDoc
    : kernelExportLayout(visualDoc, options.pageId)
  const rasterScale = options.rasterScale ?? FRAME_PDF_SCALES.high
  const includeFrameTitles = options.includeFrameTitles === true
  const pages = options.pageId
    ? realPages(doc).filter(page => page.id === options.pageId)
    : realPages(doc)
  const collected: ExportablePdfFrame[] = []
  let layerIndex = 0
  for (const page of pages) {
    const entries = new Map(scene(doc, page.id).map(entry => [entry.id, entry]))
    const seen = new Set<string>()
    const visitRoots = (children: readonly string[], container?: DesignNode, depth = 0) => {
      if (depth > 64) return
      for (const id of displayedLayerChildren(container, children)) {
        if (seen.has(id)) continue
        seen.add(id)
        const current = doc.nodes[id]
        if (!current || !current.visible || current.componentSet || current.component || current.instanceOrigin) continue
        if ((current.kind === 'section' || current.kind === 'group') && !current.instance) {
          visitRoots(current.children, current, depth + 1)
          continue
        }
        if (current.kind !== 'frame') continue
        const entry = entries.get(id)
        const bounds = entry?.bounds ?? {
          x: current.transform[4],
          y: current.transform[5],
          width: current.width,
          height: current.height,
        }
        let axes: ReturnType<typeof rotatedFrameViewport>
        let width = bounds.width
        let height = bounds.height
        let issues: string[] = []
        let blocked: FramePdfBlock | undefined
        let rasterFallback = false
        let maxRasterScale: number | undefined
        let worldToPage: Matrix | undefined
        try {
          axes = entry && rotatedFrameViewport(current, entry.matrix)
          // Keep physical point dimensions unrounded for the page MediaBox.
          // Raster fallback pixel sizes are planned separately at the requested
          // scale (ceil in the kernel region planner), so pixel integrality
          // must not round the vector or bitmap page's physical size.
          width = axes?.bounds.width ?? bounds.width
          height = axes?.bounds.height ?? bounds.height
          worldToPage = axes ? inverse(axes.transform) : undefined
          if (worldToPage && !worldToPage.every(Number.isFinite)) {
            throw new Error('Frame transform is not invertible')
          }
          issues = pdfVectorIssues(doc, page.id, { kind: 'selection', nodeIds: [id] })
          rasterFallback = options.renderAsBitmaps === true || issues.length > 0 || requiresSpatialRaster(doc, [id])
          const plan = rasterFallback ? frameRasterPlan(width, height, rasterScale) : undefined
          blocked = frameBlock(width, height, issues, rasterFallback, rasterScale, includeFrameTitles)
          if (blocked === 'raster-scale' && plan) maxRasterScale = plan.maxScale
        } catch {
          axes = undefined
          worldToPage = undefined
          blocked = 'inspection'
        }
        collected.push({
          id,
          pageId: page.id,
          pageName: page.name,
          name: current.name || 'Frame',
          x: bounds.x,
          y: bounds.y,
          width,
          height,
          pageBackground: page.background,
          vectorIssues: issues,
          ...(blocked ? { blocked } : {}),
          layerIndex: layerIndex++,
          ...(worldToPage ? { worldToPage } : {}),
          ...(axes ? { rotated: true } : {}),
          ...(rasterFallback ? { rasterFallback: true } : {}),
          ...(maxRasterScale !== undefined ? { maxRasterScale } : {}),
        })
      }
    }
    visitRoots(page.children)
  }
  return sortExportablePdfFrames(collected, options.order ?? 'reading-row')
}

export type FramePdfOptions = {
  frameIds: readonly string[]
  pageId?: string
  order?: FramePdfOrder
  includePageBackground?: boolean
  includeFrameTitles?: boolean
  renderAsBitmaps?: boolean
  includeComments?: boolean
  rasterScale?: number
  colorProfile?: FramePdfColorProfile
  signal?: AbortSignal
}

function frameCommentAnnotations(doc: DesignDocument, frame: ExportablePdfFrame): { text: string; author?: string }[] {
  const subtree = new Set<string>()
  const stack = [frame.id]
  while (stack.length) {
    const id = stack.pop()
    if (!id || subtree.has(id)) continue
    const node = doc.nodes[id]
    if (!node || !node.visible) continue
    subtree.add(id)
    stack.push(...node.children)
  }
  const comments: { text: string; author?: string }[] = []
  for (const review of doc.reviews ?? []) {
    if (review.kind !== 'comment' || review.resolved || review.pageId !== frame.pageId) continue
    const onNode = review.nodeId !== undefined && subtree.has(review.nodeId)
    let onFrame = false
    if (review.nodeId === undefined) {
      if (frame.worldToPage) {
        const local = apply(frame.worldToPage, review.position)
        onFrame =
          local.x >= -1e-9 && local.x <= frame.width + 1e-9 &&
          local.y >= -1e-9 && local.y <= frame.height + 1e-9
      } else {
        onFrame =
          review.position.x >= frame.x && review.position.x <= frame.x + frame.width &&
          review.position.y >= frame.y && review.position.y <= frame.y + frame.height
      }
    }
    if (!onNode && !onFrame) continue
    for (const message of review.messages) {
      const text = message.text.trim()
      if (text) comments.push({ text, ...(message.author.trim() ? { author: message.author.trim() } : {}) })
    }
  }
  return comments
}

async function preparePdfPages(inputDoc: DesignDocument, options: FramePdfOptions) {
  const bookFrameLimit = maxPdfBookFrames()
  const bookByteLimit = maxPdfBookBytes()
  if (!options.frameIds.length) {
    throw new Error('Select at least one frame to export to PDF')
  }
  if (options.frameIds.length > bookFrameLimit) {
    throw new Error(`Export at most ${bookFrameLimit} frames per PDF document`)
  }
  if (new Set(options.frameIds).size !== options.frameIds.length) throw new Error('PDF frame selection contains duplicate layers')
  const rasterScale = options.rasterScale ?? 2
  if (!Number.isFinite(rasterScale) || rasterScale < 0.001 || rasterScale > 128) {
    throw new Error('PDF raster fallback scale must be between 0.001× and 128×')
  }
  const visualDoc = visualExportDocument(inputDoc)
  const laidOut = kernelLayout(
    visualDoc,
    immutableDocument(inputDoc) && visualDoc === inputDoc ? inputDoc : undefined,
  )
  const spatial = kernelSpatialDocument(expandRepeats(laidOut))
  const available = collectExportablePdfFrames(spatial, {
    pageId: options.pageId,
    order: options.order ?? 'reading-row',
    rasterScale,
    renderAsBitmaps: options.renderAsBitmaps,
    includeFrameTitles: options.includeFrameTitles,
    laidOut: true,
  })
  const byId = new Map(available.map(frame => [frame.id, frame]))
  const selectedFrames: ExportablePdfFrame[] = []
  for (const id of options.frameIds) {
    const found = byId.get(id)
    if (!found) throw new Error('The PDF frame selection changed. Refresh the export list.')
    if (found.blocked) throw new Error(frameExportError(found, rasterScale))
    selectedFrames.push(found)
  }
  const ordered = options.order
    ? sortExportablePdfFrames(selectedFrames, options.order)
    : selectedFrames
  const fallbackIds = new Set(ordered.filter(frame =>
    options.renderAsBitmaps === true || frame.vectorIssues.length > 0 || requiresSpatialRaster(laidOut, [frame.id])).map(frame => frame.id))
  for (const frame of ordered) {
    if (fallbackIds.has(frame.id) && !frameRasterPlan(frame.width, frame.height, rasterScale).fits) {
      throw new Error(frameExportError({ ...frame, blocked: 'raster-scale' }, rasterScale))
    }
  }

  const colorManagement = spatial.colorManagement
  const p3Document = colorManagement?.documentSpace === 'display-p3' ||
    colorManagement?.compositingSpace === 'display-p3'
  const sourceColorProfile: FramePdfColorProfile = p3Document ? 'display-p3' : 'srgb'
  const resolvedColorProfile: FramePdfColorProfile =
    options.colorProfile === 'display-p3' || options.colorProfile === 'srgb'
      ? options.colorProfile
      : sourceColorProfile
  const colorOutput = resolvedColorProfile === 'display-p3'
    ? ({ space: 'display-p3', toneMap: 'none' } as const)
    : colorManagement
      ? ({ space: 'srgb', toneMap: 'clip' } as const)
      : undefined

  const omittedFills = new Set(
    ordered.flatMap(frame => {
      const node = inputDoc.nodes[frame.id]
      return node?.kind === 'frame' && node.fills.length && !isSketchFrameFillIncludedInExport(inputDoc, node)
        ? [frame.id]
        : []
    }),
  )

  const specs: KernelPdfBookPageSpec[] = []
  let vectorCount = 0
  let rasterFallbackCount = 0
  let rasterBytes = 0

  for (const frame of ordered) {
    options.signal?.throwIfAborted?.()
    let rasterPngDataUri: string | undefined
    // Projected 3D composition cannot be represented by the flat vector PDF
    // writer (strokes and preserve3d depth ordering). Rasterize that frame.
    if (options.renderAsBitmaps || fallbackIds.has(frame.id)) {
      // Unrotated frame fallbacks must rasterize at the frame's exact layer box
      // so outer drop-shadow/blur expansion is never squashed into the PDF MediaBox.
      // Rotated frames project to their local axes (`localAxes: true`) before
      // clipping to the same local box so shadow expansion cannot squash the
      // MediaBox image and the frame is never sampled at world origin.
      const rendered = await exportRasterBatch(
        visualDoc,
        frame.pageId,
        [rasterScale],
        {
          kind: 'selection',
          nodeIds: [frame.id],
          ...(frame.rotated
            ? { bounds: { x: 0, y: 0, width: frame.width, height: frame.height }, localAxes: true }
            : { boundsMode: 'layer-box' as const }),
          ...(omittedFills.has(frame.id) ? { transparentBackground: true } : {}),
        },
        colorOutput,
        options.signal,
        'png',
      )
      const pngBytes = new Uint8Array(await rendered[0].blob.arrayBuffer())
      rasterBytes += pngBytes.length
      if (rasterBytes > bookByteLimit) throw new Error('Selected raster pages exceed the PDF export size limit')
      rasterPngDataUri = bytesToDataUrl(pngBytes, 'image/png')
      rasterFallbackCount += 1
    } else {
      vectorCount += 1
    }

    const comments = options.includeComments ? frameCommentAnnotations(laidOut, frame) : []
    specs.push({
      pageId: frame.pageId,
      nodeIds: [frame.id],
      originX: frame.worldToPage ? 0 : frame.x,
      originY: frame.worldToPage ? 0 : frame.y,
      width: frame.width,
      height: frame.height,
      background: options.includePageBackground && pageShowsBackgroundInExports(inputDoc, frame.pageId)
        ? frame.pageBackground
        : null,
      ...(rasterPngDataUri ? { rasterPngDataUri } : {}),
      ...(!rasterPngDataUri && frame.worldToPage ? { worldToPage: frame.worldToPage } : {}),
      ...(options.includeFrameTitles ? { title: frame.name || 'Frame' } : {}),
      ...(comments.length ? { comments } : {}),
    })
  }

  options.signal?.throwIfAborted?.()
  const baseVectorSpatial = omittedFills.size
    ? {
        ...spatial,
        nodes: Object.fromEntries(Object.entries(spatial.nodes).map(([id, node]) => [
          id,
          omittedFills.has(id) ? { ...node, fills: [] } : node,
        ])),
      }
    : spatial
  const vectorSpatial = resolvedColorProfile !== sourceColorProfile
    ? (() => {
        const cloned = structuredClone(baseVectorSpatial)
        rewriteDocumentColorsForSpace(cloned, sourceColorProfile, resolvedColorProfile, 'convert')
        cloned.colorManagement = withDocumentSpace(cloned.colorManagement, resolvedColorProfile)
        if (cloned.schemaVersion < 3) cloned.schemaVersion = 3
        return cloned
      })()
    : baseVectorSpatial
  if (resolvedColorProfile !== sourceColorProfile) {
    const convertedBackgrounds = new Map(vectorSpatial.pages.map(page => [page.id, page.background]))
    for (const spec of specs) {
      if (spec.background !== null) {
        const converted = convertedBackgrounds.get(spec.pageId)
        if (converted !== undefined) spec.background = converted
      }
    }
  }
  const baseTitle = options.pageId
    ? (vectorSpatial.pages.find(page => page.id === options.pageId)?.name || vectorSpatial.name)
    : vectorSpatial.name
  return { spatial: vectorSpatial, ordered, specs, baseTitle, pageCount: specs.length, vectorCount, rasterFallbackCount, colorProfile: resolvedColorProfile }
}

export async function exportFramesToPdfBook(inputDoc: DesignDocument, options: FramePdfOptions) {
  const { spatial, specs, baseTitle, vectorCount, rasterFallbackCount } = await preparePdfPages(inputDoc, options)
  const pdfBytes = kernelPdfVectorPages(spatial, specs)
  if (pdfBytes.length > maxPdfBookBytes()) throw new Error('PDF exceeds the export size limit')
  return {
    name: `${safePdfBase(baseTitle)}.pdf`,
    blob: new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' }),
    pageCount: specs.length,
    vectorCount,
    rasterFallbackCount,
  }
}

function safePdfBase(value: string) {
  const name = filename(value.normalize('NFC')).replace(/[\u007f-\u009f]/g, '_')
    .slice(0, 65).replace(/[\ud800-\udbff]$/, '').replace(/[. ]+$/g, '')
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name)) return `Frame-${name}`
  return name || 'Frame'
}

export async function exportFramesToPdfFiles(inputDoc: DesignDocument, options: FramePdfOptions) {
  const { spatial, ordered, specs, baseTitle, vectorCount, rasterFallbackCount } = await preparePdfPages(inputDoc, options)
  const names = new Set<string>()
  let total = 0
  const bookByteLimit = maxPdfBookBytes()
  const files = kernelPdfVectorPageSets(spatial, specs.map(page => [page]), bytes => {
    total += bytes.length
    if (total > bookByteLimit) throw new Error('PDF set exceeds the export size limit')
  }).map((bytes, index) => {
    const base = safePdfBase(ordered[index].name)
    let name = `${base}.pdf`, suffix = 2
    while (names.has(name.toLowerCase())) name = `${base}-${suffix++}.pdf`
    names.add(name.toLowerCase())
    return { filename: name, bytes }
  })
  return { filename: `${safePdfBase(baseTitle)}.pdf`, files, pageCount: specs.length, vectorCount, rasterFallbackCount }
}

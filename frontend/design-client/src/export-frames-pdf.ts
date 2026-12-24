import { exportRasterBatch, filename } from './export'
import { resourceLimits } from './resource-budget'
import { bytesToDataUrl } from './shared/encoding'
import { isSketchFrameFillIncludedInExport, pdfVectorIssues, rotatedFrameViewport } from './export-metadata'
import { realPages } from './fig-document'
import { inverse, scene } from './geometry'
import { immutableDocument } from './immutable-document'
import {
  kernelLayout,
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
}

export type FramePdfBlock = 'bounds' | 'extended-srgb' | 'linear-hdr' | 'inspection'
export type FramePdfQuality = 'high' | 'medium' | 'low'
export const FRAME_PDF_SCALES: Readonly<Record<FramePdfQuality, number>> = { high: 2, medium: 1.5, low: 1 }
const pdfBookLimits = resourceLimits()
export const MAX_PDF_BOOK_FRAMES = pdfBookLimits.maxPdfBookFrames
export const MAX_PDF_BOOK_BYTES = pdfBookLimits.maxPdfBookBytes
const MAX_PDF_SIDE_POINTS = 14400

function frameBlock(width: number, height: number, issues: readonly string[]): FramePdfBlock | undefined {
  if (![width, height].every(size => Number.isFinite(size) && size >= 1 && size <= MAX_PDF_SIDE_POINTS)) return 'bounds'
  if (issues.includes('扩展 sRGB 预览')) return 'extended-srgb'
  if (issues.includes('线性光广色域/HDR 合成')) return 'linear-hdr'
  return undefined
}

function frameExportError(frame: ExportablePdfFrame) {
  switch (frame.blocked) {
    case 'bounds': return `Frame “${frame.name}” (${frame.width}×${frame.height} pt) exceeds PDF 1–14400 pt page bounds`
    case 'extended-srgb': return `Frame “${frame.name}” uses extended sRGB values that PDF cannot preserve losslessly`
    case 'linear-hdr': return `Frame “${frame.name}” uses linear wide-gamut/HDR mask compositing; export PNG instead`
    case 'inspection': return `Frame “${frame.name}” could not be checked for PDF export`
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
  doc: DesignDocument,
  options: { pageId?: string; order?: FramePdfOrder } = {},
): ExportablePdfFrame[] {
  const pages = options.pageId
    ? realPages(doc).filter(page => page.id === options.pageId)
    : realPages(doc)
  const collected: ExportablePdfFrame[] = []
  let layerIndex = 0
  for (const page of pages) {
    const entries = new Map(scene(doc, page.id).map(entry => [entry.id, entry]))
    const visitRoots = (children: readonly string[], container?: DesignNode) => {
      for (const id of displayedLayerChildren(container, children)) {
        const current = doc.nodes[id]
        if (!current || !current.visible) continue
        if (current.kind === 'section') {
          visitRoots(current.children, current)
          continue
        }
        if (current.kind !== 'frame' || current.componentSet) continue
        const entry = entries.get(id)
        const bounds = entry?.bounds ?? {
          x: current.transform[4],
          y: current.transform[5],
          width: current.width,
          height: current.height,
        }
        const axes = entry && rotatedFrameViewport(current, entry.matrix)
        // Keep physical point dimensions unrounded for the page MediaBox.
        // Raster fallback pixel sizes are planned separately at the requested
        // scale (ceil in the kernel region planner), so pixel integrality
        // must not round the vector or bitmap page's physical size.
        const width = axes?.bounds.width ?? bounds.width
        const height = axes?.bounds.height ?? bounds.height
        let issues: string[] = []
        let blocked: FramePdfBlock | undefined
        try {
          issues = pdfVectorIssues(doc, page.id, { kind: 'selection', nodeIds: [id] })
          blocked = frameBlock(width, height, issues)
        } catch {
          blocked = 'inspection'
        }
        const worldToPage = axes ? inverse(axes.transform) : undefined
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
  signal?: AbortSignal
}

function frameCommentAnnotations(doc: DesignDocument, frame: ExportablePdfFrame): { text: string; author?: string }[] {
  const subtree = new Set<string>()
  const stack = [frame.id]
  while (stack.length) {
    const id = stack.pop()
    if (!id || subtree.has(id)) continue
    subtree.add(id)
    const node = doc.nodes[id]
    if (node) stack.push(...node.children)
  }
  const comments: { text: string; author?: string }[] = []
  for (const review of doc.reviews ?? []) {
    if (review.kind !== 'comment' || review.pageId !== frame.pageId) continue
    const onNode = review.nodeId !== undefined && subtree.has(review.nodeId)
    const onFrame = review.nodeId === undefined &&
      review.position.x >= frame.x && review.position.x <= frame.x + frame.width &&
      review.position.y >= frame.y && review.position.y <= frame.y + frame.height
    if (!onNode && !onFrame) continue
    for (const message of review.messages) {
      const text = message.text.trim()
      if (text) comments.push({ text, ...(message.author.trim() ? { author: message.author.trim() } : {}) })
    }
  }
  return comments
}

async function preparePdfPages(inputDoc: DesignDocument, options: FramePdfOptions) {
  if (!options.frameIds.length) {
    throw new Error('Select at least one frame to export to PDF')
  }
  if (options.frameIds.length > MAX_PDF_BOOK_FRAMES) {
    throw new Error(`Export at most ${MAX_PDF_BOOK_FRAMES} frames per PDF document`)
  }
  if (new Set(options.frameIds).size !== options.frameIds.length) throw new Error('PDF frame selection contains duplicate layers')
  const laidOut = kernelLayout(inputDoc, immutableDocument(inputDoc) ? inputDoc : undefined)
  const spatial = kernelSpatialDocument(expandRepeats(laidOut))
  const available = collectExportablePdfFrames(spatial, {
    pageId: options.pageId,
    order: options.order ?? 'reading-row',
  })
  const byId = new Map(available.map(frame => [frame.id, frame]))
  const selectedFrames: ExportablePdfFrame[] = []
  for (const id of options.frameIds) {
    const found = byId.get(id)
    if (!found) throw new Error('The PDF frame selection changed. Refresh the export list.')
    if (found.blocked) throw new Error(frameExportError(found))
    selectedFrames.push(found)
  }
  const ordered = options.order
    ? sortExportablePdfFrames(selectedFrames, options.order)
    : selectedFrames

  const colorOutput = spatial.colorManagement?.compositingSpace === 'display-p3'
    ? ({ space: 'display-p3', toneMap: 'none' } as const)
    : undefined
  const rasterScale = options.rasterScale ?? 2

  const specs: KernelPdfBookPageSpec[] = []
  let vectorCount = 0
  let rasterFallbackCount = 0
  let rasterBytes = 0

  for (const frame of ordered) {
    options.signal?.throwIfAborted?.()
    let rasterPngDataUri: string | undefined
    // Projected 3D composition cannot be represented by the flat vector PDF
    // writer (strokes and preserve3d depth ordering). Rasterize that frame.
    const spatialRaster = requiresSpatialRaster(laidOut, [frame.id])
    if (options.renderAsBitmaps || frame.vectorIssues.length > 0 || spatialRaster) {
      // Unrotated frame fallbacks must rasterize at the frame's exact layer box
      // so outer drop-shadow/blur expansion is never squashed into the PDF MediaBox.
      // Rotated frames omit boundsMode so exportAxes projects them to their exact local axes.
      const rendered = await exportRasterBatch(
        inputDoc,
        frame.pageId,
        [rasterScale],
        {
          kind: 'selection',
          nodeIds: [frame.id],
          ...(frame.rotated ? {} : { boundsMode: 'layer-box' as const }),
        },
        colorOutput,
        options.signal,
        'png',
      )
      const pngBytes = new Uint8Array(await rendered[0].blob.arrayBuffer())
      rasterBytes += pngBytes.length
      if (rasterBytes > MAX_PDF_BOOK_BYTES) throw new Error('Selected raster pages exceed the PDF export size limit')
      rasterPngDataUri = bytesToDataUrl(pngBytes, 'image/png')
      rasterFallbackCount += 1
    } else {
      vectorCount += 1
    }

    const comments = options.includeComments ? frameCommentAnnotations(inputDoc, frame) : []
    specs.push({
      pageId: frame.pageId,
      nodeIds: [frame.id],
      originX: frame.worldToPage ? 0 : frame.x,
      originY: frame.worldToPage ? 0 : frame.y,
      width: frame.width,
      height: frame.height,
      background: options.includePageBackground ? frame.pageBackground : null,
      ...(rasterPngDataUri ? { rasterPngDataUri } : {}),
      ...(!rasterPngDataUri && frame.worldToPage ? { worldToPage: frame.worldToPage } : {}),
      ...(options.includeFrameTitles ? { title: frame.name || 'Frame' } : {}),
      ...(comments.length ? { comments } : {}),
    })
  }

  options.signal?.throwIfAborted?.()
  const omittedFills = new Set(
    ordered.flatMap(frame => {
      const node = inputDoc.nodes[frame.id]
      return node?.kind === 'frame' && node.fills.length && !isSketchFrameFillIncludedInExport(inputDoc, node)
        ? [frame.id]
        : []
    }),
  )
  const vectorSpatial = omittedFills.size
    ? {
        ...spatial,
        nodes: Object.fromEntries(Object.entries(spatial.nodes).map(([id, node]) => [
          id,
          omittedFills.has(id) ? { ...node, fills: [] } : node,
        ])),
      }
    : spatial
  const baseTitle = options.pageId
    ? (vectorSpatial.pages.find(page => page.id === options.pageId)?.name || vectorSpatial.name)
    : vectorSpatial.name
  return { spatial: vectorSpatial, ordered, specs, baseTitle, pageCount: specs.length, vectorCount, rasterFallbackCount }
}

export async function exportFramesToPdfBook(inputDoc: DesignDocument, options: FramePdfOptions) {
  const { spatial, specs, baseTitle, vectorCount, rasterFallbackCount } = await preparePdfPages(inputDoc, options)
  const pdfBytes = kernelPdfVectorPages(spatial, specs)
  if (pdfBytes.length > MAX_PDF_BOOK_BYTES) throw new Error('PDF exceeds the export size limit')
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
  const files = kernelPdfVectorPageSets(spatial, specs.map(page => [page]), bytes => {
    total += bytes.length
    if (total > MAX_PDF_BOOK_BYTES) throw new Error('PDF set exceeds the export size limit')
  }).map((bytes, index) => {
    const base = safePdfBase(ordered[index].name)
    let name = `${base}.pdf`, suffix = 2
    while (names.has(name.toLowerCase())) name = `${base}-${suffix++}.pdf`
    names.add(name.toLowerCase())
    return { filename: name, bytes }
  })
  return { filename: `${safePdfBase(baseTitle)}.pdf`, files, pageCount: specs.length, vectorCount, rasterFallbackCount }
}

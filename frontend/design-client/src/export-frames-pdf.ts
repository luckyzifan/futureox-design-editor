import { exportRasterBatch, filename } from './export'
import { pdfVectorIssues } from './export-metadata'
import { userPages } from './fig-document'
import { scene } from './geometry'
import { immutableDocument } from './immutable-document'
import {
  kernelLayout,
  kernelPdfVectorPages,
  kernelSpatialDocument,
  type KernelPdfBookPageSpec,
} from './kernel/picking'
import type { DesignDocument } from './model'
import { expandRepeats } from './repeat-transforms'

export type FramePdfOrder =
  | 'reading-row'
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
  /** A rotated frame pages at its own orthogonal viewport (width × height),
   * exactly like Figma and the single-frame export; its page is rendered as
   * an exact local-axis bitmap because one PDF page cannot un-rotate a shared
   * vector scene. */
  rotated?: boolean
}

const MAX_PDF_BOOK_FRAMES = 512
const MAX_PDF_SIDE_POINTS = 14400

function bytesToBase64DataUri(bytes: Uint8Array, mime: string): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return `data:${mime};base64,${btoa(binary)}`
}

export function sortExportablePdfFrames(
  frames: readonly ExportablePdfFrame[],
  order: FramePdfOrder,
): ExportablePdfFrame[] {
  const list = [...frames]
  if (order === 'layer-order') {
    return list.sort((a, b) => a.layerIndex - b.layerIndex)
  }
  if (order === 'reverse-layer-order') {
    return list.sort((a, b) => b.layerIndex - a.layerIndex)
  }
  if (order === 'reading-column') {
    return list.sort((a, b) => {
      if (a.pageId !== b.pageId) return a.layerIndex - b.layerIndex
      const threshold = Math.max(8, Math.min(a.width, b.width) * 0.25)
      if (Math.abs(a.x - b.x) > threshold) return a.x - b.x
      return a.y - b.y || a.layerIndex - b.layerIndex
    })
  }
  return list.sort((a, b) => {
    if (a.pageId !== b.pageId) return a.layerIndex - b.layerIndex
    const threshold = Math.max(8, Math.min(a.height, b.height) * 0.25)
    if (Math.abs(a.y - b.y) > threshold) return a.y - b.y
    return a.x - b.x || a.layerIndex - b.layerIndex
  })
}

export function collectExportablePdfFrames(
  doc: DesignDocument,
  options: { pageId?: string; order?: FramePdfOrder } = {},
): ExportablePdfFrame[] {
  const pages = options.pageId
    ? userPages(doc).filter(page => page.id === options.pageId)
    : userPages(doc)
  const collected: ExportablePdfFrame[] = []
  let layerIndex = 0
  for (const page of pages) {
    const entries = new Map(scene(doc, page.id).map(entry => [entry.id, entry]))
    const visitRoots = (children: readonly string[]) => {
      for (const id of children) {
        const current = doc.nodes[id]
        if (!current || !current.visible) continue
        if (current.kind === 'section') {
          visitRoots(current.children)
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
        const matrix = entry?.matrix ?? current.transform
        const sx = Math.hypot(matrix[0], matrix[1])
        const sy = Math.hypot(matrix[2], matrix[3])
        const rotated = !!sx && !!sy && (Math.abs(matrix[1]) > 1e-9 || Math.abs(matrix[2]) > 1e-9)
        const width = Math.round(rotated ? current.width * sx : bounds.width)
        const height = Math.round(rotated ? current.height * sy : bounds.height)
        if (width < 1 || height < 1) continue
        let issues: string[] = []
        try {
          issues = pdfVectorIssues(doc, page.id, { kind: 'selection', nodeIds: [id] })
        } catch {
          issues = []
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
          layerIndex: layerIndex++,
          ...(rotated ? { rotated: true } : {}),
        })
      }
    }
    visitRoots(page.children)
  }
  return sortExportablePdfFrames(collected, options.order ?? 'reading-row')
}

export async function exportFramesToPdfBook(
  inputDoc: DesignDocument,
  options: {
    frameIds: readonly string[]
    pageId?: string
    order?: FramePdfOrder
    includePageBackground?: boolean
    rasterScale?: number
    /** Explicit SDR bitmap degrade for extended sRGB / linear HDR frames. */
    sdrRasterFallback?: boolean
    signal?: AbortSignal
  },
): Promise<{
  name: string
  blob: Blob
  pageCount: number
  vectorCount: number
  rasterFallbackCount: number
}> {
  if (!options.frameIds.length) {
    throw new Error('Select at least one frame to export to PDF')
  }
  if (options.frameIds.length > MAX_PDF_BOOK_FRAMES) {
    throw new Error(`Export at most ${MAX_PDF_BOOK_FRAMES} frames per PDF document`)
  }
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
    if (found) selectedFrames.push(found)
  }
  if (!selectedFrames.length) {
    throw new Error('No visible exportable frames matched the selection')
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

  for (const frame of ordered) {
    options.signal?.throwIfAborted?.()
    if (frame.width < 1 || frame.height < 1 || frame.width > MAX_PDF_SIDE_POINTS || frame.height > MAX_PDF_SIDE_POINTS) {
      throw new Error(`Frame “${frame.name}” (${frame.width}×${frame.height} pt) exceeds PDF 1–14400 pt page bounds`)
    }
    const blockingColor = frame.vectorIssues.includes('扩展 sRGB 预览') || frame.vectorIssues.includes('线性光广色域/HDR 合成')
    if (blockingColor && !options.sdrRasterFallback) {
      throw new Error(`Frame “${frame.name}” uses extended sRGB or linear wide-gamut/HDR values that PDF cannot preserve losslessly`)
    }

    let rasterPngDataUri: string | undefined
    if (frame.vectorIssues.length > 0 || frame.rotated) {
      const rendered = await exportRasterBatch(
        inputDoc,
        frame.pageId,
        [rasterScale],
        { kind: 'selection', nodeIds: [frame.id] },
        blockingColor ? { space: 'srgb', toneMap: 'clip' } : colorOutput,
        options.signal,
        'png',
      )
      const pngBytes = new Uint8Array(await rendered[0].blob.arrayBuffer())
      rasterPngDataUri = bytesToBase64DataUri(pngBytes, 'image/png')
      rasterFallbackCount += 1
    } else {
      vectorCount += 1
    }

    specs.push({
      pageId: frame.pageId,
      nodeIds: [frame.id],
      originX: frame.x,
      originY: frame.y,
      width: frame.width,
      height: frame.height,
      background: options.includePageBackground ? frame.pageBackground : null,
      ...(rasterPngDataUri ? { rasterPngDataUri } : {}),
    })
  }

  options.signal?.throwIfAborted?.()
  const pdfBytes = kernelPdfVectorPages(spatial, specs)
  const baseTitle = options.pageId
    ? (spatial.pages.find(page => page.id === options.pageId)?.name || spatial.name)
    : spatial.name
  return {
    name: `${filename(baseTitle || 'frames')}.pdf`,
    blob: new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' }),
    pageCount: specs.length,
    vectorCount,
    rasterFallbackCount,
  }
}

import type { DesktopPrintPageSize, DesktopPrintRequest } from './desktop'
import { selectionLocalBounds } from './canvas-view'
import { selectionExportTarget, type ExportTarget } from './export-metadata'
import { collectExportablePdfFrames } from './export-frames-pdf'
import { allParents, apply, bounds, boxPoints, unionBounds, worldMatrix } from './geometry'
import { isEffectivelyHidden } from './layer-lock'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { escapeHtml } from './shared/format-helpers'
import type { Bounds, DesignDocument } from './model'

export type PrintPaperPreset = 'A4' | 'A3' | 'Letter' | 'Legal' | 'Tabloid' | 'custom'
export type PrintOrientation = 'portrait' | 'landscape'
export type PrintMarginPreset = 'default' | 'minimum' | 'none' | 'custom'
export type PrintScaleMode = 'fit' | 'actual' | 'custom'
export type PrintScope = 'current-page' | 'selection' | 'page-frames' | 'all-frames'

export type PageSetupConfig = {
  paperSize: PrintPaperPreset
  customWidthMm: number
  customHeightMm: number
  orientation: PrintOrientation
  marginPreset: PrintMarginPreset
  marginsMm: { top: number; right: number; bottom: number; left: number }
  scaleMode: PrintScaleMode
  scalePercent: number
  printBackground: boolean
  showFrameTitles: boolean
}

export const PRINT_PAGE_SETUP_KEY = 'forma.print-page-setup.v1'

export const PAPER_SIZES_MM: Readonly<Record<Exclude<PrintPaperPreset, 'custom'>, Readonly<{ widthMm: number; heightMm: number; label: string }>>> = Object.freeze({
  A4: { widthMm: 210, heightMm: 297, label: 'A4 (210 × 297 mm)' },
  A3: { widthMm: 297, heightMm: 420, label: 'A3 (297 × 420 mm)' },
  Letter: { widthMm: 215.9, heightMm: 279.4, label: 'Letter (8.5 × 11 in)' },
  Legal: { widthMm: 215.9, heightMm: 355.6, label: 'Legal (8.5 × 14 in)' },
  Tabloid: { widthMm: 279.4, heightMm: 431.8, label: 'Tabloid (11 × 17 in)' },
})

export const DEFAULT_PAGE_SETUP: PageSetupConfig = Object.freeze({
  paperSize: 'A4',
  customWidthMm: 210,
  customHeightMm: 297,
  orientation: 'portrait',
  marginPreset: 'default',
  marginsMm: Object.freeze({ top: 10, right: 10, bottom: 10, left: 10 }),
  scaleMode: 'fit',
  scalePercent: 100,
  printBackground: true,
  showFrameTitles: false,
})

/** Render every normalized numeric field as the exact draft text shown in
 * PrintDialog. Refreshing the whole map after each normalization keeps the
 * displayed values equal to the values handed to save/print. */
export function pageSetupNumericDrafts(setup: PageSetupConfig): Record<string, string> {
  return {
    customWidthMm: String(setup.customWidthMm),
    customHeightMm: String(setup.customHeightMm),
    scalePercent: String(setup.scalePercent),
    'margin-top': String(setup.marginsMm.top),
    'margin-right': String(setup.marginsMm.right),
    'margin-bottom': String(setup.marginsMm.bottom),
    'margin-left': String(setup.marginsMm.left),
  }
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, value))
}

export function normalizePageSetup(raw: unknown): PageSetupConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_PAGE_SETUP, marginsMm: { ...DEFAULT_PAGE_SETUP.marginsMm } }
  }
  const obj = raw as Record<string, unknown>
  const paperSize: PrintPaperPreset =
    typeof obj.paperSize === 'string' && ['A4', 'A3', 'Letter', 'Legal', 'Tabloid', 'custom'].includes(obj.paperSize)
      ? (obj.paperSize as PrintPaperPreset)
      : DEFAULT_PAGE_SETUP.paperSize
  const orientation: PrintOrientation = obj.orientation === 'landscape' ? 'landscape' : 'portrait'
  const marginPreset: PrintMarginPreset =
    typeof obj.marginPreset === 'string' && ['default', 'minimum', 'none', 'custom'].includes(obj.marginPreset)
      ? (obj.marginPreset as PrintMarginPreset)
      : DEFAULT_PAGE_SETUP.marginPreset
  const scaleMode: PrintScaleMode =
    typeof obj.scaleMode === 'string' && ['fit', 'actual', 'custom'].includes(obj.scaleMode)
      ? (obj.scaleMode as PrintScaleMode)
      : DEFAULT_PAGE_SETUP.scaleMode
  const rawMargins = obj.marginsMm && typeof obj.marginsMm === 'object' ? (obj.marginsMm as Record<string, unknown>) : {}
  const customWidthMm = clampNumber(obj.customWidthMm, 50, 1000, DEFAULT_PAGE_SETUP.customWidthMm)
  const customHeightMm = clampNumber(obj.customHeightMm, 50, 1000, DEFAULT_PAGE_SETUP.customHeightMm)
  const base =
    paperSize === 'custom'
      ? { widthMm: customWidthMm, heightMm: customHeightMm }
      : PAPER_SIZES_MM[paperSize]
  const pageWidth = orientation === 'landscape' ? base.heightMm : base.widthMm
  const pageHeight = orientation === 'landscape' ? base.widthMm : base.heightMm
  const margins = {
    top: clampNumber(rawMargins.top, 0, 100, 10),
    right: clampNumber(rawMargins.right, 0, 100, 10),
    bottom: clampNumber(rawMargins.bottom, 0, 100, 10),
    left: clampNumber(rawMargins.left, 0, 100, 10),
  }
  // Custom margins never consume the entire printable sheet. Keep at least
  // 1 mm of content on each axis and clamp proportionally (negative printable
  // sizes previously broke Chromium @page rendering).
  const clampAxis = (first: number, second: number, page: number) => {
    const limit = Math.max(0, page - 1)
    const total = first + second
    if (total <= limit || total <= 0) return [first, second] as const
    const factor = limit / total
    return [Number((first * factor).toFixed(4)), Number((second * factor).toFixed(4))] as const
  }
  const [left, right] = clampAxis(margins.left, margins.right, pageWidth)
  const [top, bottom] = clampAxis(margins.top, margins.bottom, pageHeight)
  return {
    paperSize,
    customWidthMm,
    customHeightMm,
    orientation,
    marginPreset,
    marginsMm: { top, right, bottom, left },
    scaleMode,
    scalePercent: Math.round(clampNumber(obj.scalePercent, 10, 400, 100)),
    printBackground: typeof obj.printBackground === 'boolean' ? obj.printBackground : true,
    showFrameTitles: typeof obj.showFrameTitles === 'boolean' ? obj.showFrameTitles : false,
  }
}

export function loadPageSetup(storage?: Pick<Storage, 'getItem'>): PageSetupConfig {
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
    if (!target) return normalizePageSetup(null)
    const raw = target.getItem(PRINT_PAGE_SETUP_KEY)
    return raw ? normalizePageSetup(JSON.parse(raw)) : normalizePageSetup(null)
  } catch {
    return normalizePageSetup(null)
  }
}

export function savePageSetup(setup: PageSetupConfig, storage?: Pick<Storage, 'setItem'>): boolean {
  const clean = normalizePageSetup(setup)
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
    if (!target) return false
    target.setItem(PRINT_PAGE_SETUP_KEY, JSON.stringify(clean))
    return true
  } catch {
    return false
  }
}

export function pageDimensionsMm(setup: PageSetupConfig): { widthMm: number; heightMm: number } {
  const base =
    setup.paperSize === 'custom'
      ? { widthMm: setup.customWidthMm, heightMm: setup.customHeightMm }
      : PAPER_SIZES_MM[setup.paperSize]
  return setup.orientation === 'landscape'
    ? { widthMm: base.heightMm, heightMm: base.widthMm }
    : { widthMm: base.widthMm, heightMm: base.heightMm }
}

export function resolvedMarginsMm(setup: PageSetupConfig): { top: number; right: number; bottom: number; left: number } {
  const raw = setup.marginPreset === 'none'
    ? { top: 0, right: 0, bottom: 0, left: 0 }
    : setup.marginPreset === 'minimum'
      ? { top: 5, right: 5, bottom: 5, left: 5 }
      : setup.marginPreset === 'custom'
        ? { ...setup.marginsMm }
        : { top: 10, right: 10, bottom: 10, left: 10 }
  const { widthMm, heightMm } = pageDimensionsMm(setup)
  const clampAxis = (first: number, second: number, page: number) => {
    const safe = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0
    let a = safe(first), b = safe(second)
    const limit = Math.max(0, page - 1)
    if (a + b > limit) {
      const factor = limit / (a + b)
      a = Number((a * factor).toFixed(4))
      b = Number((b * factor).toFixed(4))
    }
    return [a, b] as const
  }
  const [left, right] = clampAxis(raw.left, raw.right, widthMm)
  const [top, bottom] = clampAxis(raw.top, raw.bottom, heightMm)
  return { top, right, bottom, left }
}

export type PrintableSheetPlan = {
  id: string
  title: string
  pageId: string
  pageName: string
  target: ExportTarget
  width: number
  height: number
}

export function collectPrintableSheets(
  doc: DesignDocument,
  pageId: string,
  selection: readonly string[],
  scope: PrintScope,
  figmaMode = false,
): PrintableSheetPlan[] {
  const activePage = doc.pages.find(p => p.id === pageId)
  if (!activePage) return []
  const parents = allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)

  if (scope === 'selection') {
    const seen = new Set<string>()
    const valid = selection.filter(id => {
      if (seen.has(id)) return false
      seen.add(id)
      return !!doc.nodes[id] &&
        !isEffectivelyHidden(doc, id, parents) &&
        protectedNodeReason(doc, id, protectedScope) === null
    })
    if (!valid.length) return []
    const label = valid.length === 1 ? doc.nodes[valid[0]].name : `${activePage.name} (${valid.length})`
    const first = doc.nodes[valid[0]]
    const target = selectionExportTarget(doc, valid, figmaMode)
    const sliceTransform = target.kind === 'slice' ? target.transform : undefined
    let selectionBox =
      target.kind === 'slice'
        ? (sliceTransform
            ? bounds(boxPoints(target.bounds).map(point => apply(sliceTransform, point)))
            : target.bounds)
        : undefined
    if (!selectionBox) {
      const boxes = valid.map(id => {
        const local = selectionLocalBounds(doc, id)
        const matrix = worldMatrix(doc, id, parents)
        return bounds(boxPoints(local).map(point => apply(matrix, point)))
      })
      selectionBox = unionBounds(boxes)
    }
    return [{
      id: `selection:${valid.join(',')}`,
      title: label,
      pageId: activePage.id,
      pageName: activePage.name,
      target,
      width: Math.max(1, Number.isFinite(selectionBox.width) ? selectionBox.width : first.width),
      height: Math.max(1, Number.isFinite(selectionBox.height) ? selectionBox.height : first.height),
    }]
  }

  if (scope === 'page-frames' || scope === 'all-frames') {
    const frames = collectExportablePdfFrames(doc, {
      pageId: scope === 'page-frames' ? activePage.id : undefined,
      order: 'reading-row',
    })
    return frames.map(frame => ({
      id: `frame:${frame.id}`,
      title: frame.name,
      pageId: frame.pageId,
      pageName: frame.pageName,
      target: { kind: 'selection', nodeIds: [frame.id] },
      width: Math.max(1, frame.width),
      height: Math.max(1, frame.height),
    }))
  }

  if (protectedScope.protectedPages.has(activePage.id)) return []
  const contentBoxes: Bounds[] = []
  const seen = new Set<string>()
  const visitVisible = (ids: readonly string[], depth = 0) => {
    if (depth > 64) return
    for (const id of ids) {
      if (seen.has(id)) continue
      seen.add(id)
      const current = doc.nodes[id]
      if (!current || !current.visible) continue
      if (protectedNodeReason(doc, id, protectedScope) !== null) continue
      if (current.kind === 'group' && !current.booleanOperation) {
        visitVisible(current.children, depth + 1)
        continue
      }
      const local = selectionLocalBounds(doc, id)
      const matrix = worldMatrix(doc, id, parents)
      const box = bounds(boxPoints(local).map(point => apply(matrix, point)))
      if (Number.isFinite(box.width) && Number.isFinite(box.height) && (box.width > 0 || box.height > 0)) {
        contentBoxes.push(box)
      }
      if (!current.clip && current.children.length) visitVisible(current.children, depth + 1)
    }
  }
  visitVisible(activePage.children)
  if (!contentBoxes.length) return []
  const pageBox = unionBounds(contentBoxes)
  return [{
    id: `page:${activePage.id}`,
    title: activePage.name,
    pageId: activePage.id,
    pageName: activePage.name,
    target: { kind: 'page', padding: 16, includePageBackground: true },
    width: Math.max(1, Number.isFinite(pageBox.width) ? pageBox.width : 1),
    height: Math.max(1, Number.isFinite(pageBox.height) ? pageBox.height : 1),
  }]
}

export type RenderedPrintSheet = {
  id: string
  title: string
  pageName: string
  dataUrl: string
  width: number
  height: number
  /** Rasterization scale factor used when rendering `width`/`height` pixels (defaults to 1 = logical CSS px). */
  scale?: number
}

function logicalSheetDimensions(sheet: RenderedPrintSheet): { width: number; height: number } {
  const rasterScale = typeof sheet.scale === 'number' && Number.isFinite(sheet.scale) && sheet.scale > 0 ? sheet.scale : 1
  return {
    width: sheet.width / rasterScale,
    height: sheet.height / rasterScale,
  }
}

const SAFE_PRINT_DATA_URL_RE =
  /^data:image\/(?:png|jpe?g|webp|gif|bmp|avif|tiff|x-icon)(?:;[a-z0-9.+-]+=[a-z0-9.+-]+)*;base64,[A-Za-z0-9+/=]+$/i
const SAFE_PRINT_BLOB_URL_RE =
  /^blob:(?:(?:https?|file|app):\/\/|null\/)[^\s"'<>\\]+$/i

function validatePrintableImageSrc(raw: string): string {
  if (typeof raw !== 'string') throw new Error('Invalid printable sheet image source')
  const trimmed = raw.trim()
  if (!trimmed || /[\u0000-\u001f\u007f"'<>]/.test(trimmed)) {
    throw new Error('Invalid printable sheet image source')
  }
  if (SAFE_PRINT_DATA_URL_RE.test(trimmed) || SAFE_PRINT_BLOB_URL_RE.test(trimmed)) {
    return trimmed
  }
  throw new Error('Unsupported printable sheet image source')
}

function pxToPhysicalMm(px: number, scaleFactor = 1): number {
  const safePx = Number.isFinite(px) ? Math.max(1, px) : 1
  return Number((((safePx / 96) * 25.4) * scaleFactor).toFixed(2))
}

/** Build a static, script-free HTML document framing exact rendered artboard/page
 * sheets with explicit @page rules for Electron webContents.print / printToPDF. */
export function buildPrintableHtmlDocument(
  sheets: readonly RenderedPrintSheet[],
  setup: PageSetupConfig,
  documentTitle: string,
): string {
  const clean = normalizePageSetup(setup)
  const { widthMm, heightMm } = pageDimensionsMm(clean)
  const margins = resolvedMarginsMm(clean)
  // Desktop print / printToPDF applies scaleFactor up to 200% (Chromium printToPDF
  // max is 2.0). Never also apply width:scale% in HTML for <=200% (which would
  // square the scale). Only apply residual CSS scaling above 200%, and size
  // actual/custom images using true physical mm from 96 CSS px/in.
  const residualCssScale =
    clean.scaleMode === 'custom' && clean.scalePercent > 200 ? clean.scalePercent / 200 : 1

  const sheetBlocks = sheets
    .map((sheet, index) => {
      const safeTitle = escapeHtml(sheet.title)
      const safeSrc = escapeHtml(validatePrintableImageSrc(sheet.dataUrl))
      const isLast = index === sheets.length - 1
      const logical = logicalSheetDimensions(sheet)
      const imgStyle =
        clean.scaleMode === 'fit'
          ? 'max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;'
          : `max-width:none;width:${(pxToPhysicalMm(logical.width) * residualCssScale).toFixed(2)}mm;height:${(pxToPhysicalMm(logical.height) * residualCssScale).toFixed(2)}mm;`
      return `<section class="sheet${isLast ? ' last' : ''}">${
        clean.showFrameTitles ? `<header class="sheet-title">${safeTitle}</header>` : ''
      }<div class="sheet-stage"><img src="${safeSrc}" alt="${safeTitle}" style="${imgStyle}" /></div></section>`
    })
    .join('')

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; style-src 'unsafe-inline';" />
<title>${escapeHtml(documentTitle || 'Print')}</title>
<style>
@page { size: ${widthMm}mm ${heightMm}mm; margin: ${margins.top}mm ${margins.right}mm ${margins.bottom}mm ${margins.left}mm; }
html, body { margin: 0; padding: 0; background: ${clean.printBackground ? '#ffffff' : 'transparent'}; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.sheet { width: 100%; height: 100vh; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: center; page-break-after: always; break-after: page; overflow: hidden; }
.sheet.last { page-break-after: auto; break-after: auto; }
.sheet-title { font-size: 11pt; color: #333333; margin: 0 0 4mm; align-self: flex-start; }
.sheet-stage { flex: 1; min-height: 0; width: 100%; display: flex; align-items: center; justify-content: center; overflow: hidden; }
</style>
</head>
<body>${sheetBlocks}</body>
</html>`
}

export function toDesktopPrintRequest(
  setup: PageSetupConfig,
  options: { mode: 'print' | 'pdf'; html: string; filename: string; requestId?: string; deviceName?: string },
): DesktopPrintRequest {
  const clean = normalizePageSetup(setup)
  let pageSize: DesktopPrintPageSize
  if (clean.paperSize === 'custom') {
    pageSize = {
      width: Math.round(clean.customWidthMm * 1000),
      height: Math.round(clean.customHeightMm * 1000),
    }
  } else {
    pageSize = clean.paperSize
  }
  const mmToInches = (mm: number) => Number((mm / 25.4).toFixed(4))
  return {
    mode: options.mode,
    landscape: clean.orientation === 'landscape',
    pageSize,
    marginsType: clean.marginPreset === 'custom' ? 'default' : clean.marginPreset,
    ...(clean.marginPreset === 'custom'
      ? {
          margins: {
            top: mmToInches(clean.marginsMm.top),
            right: mmToInches(clean.marginsMm.right),
            bottom: mmToInches(clean.marginsMm.bottom),
            left: mmToInches(clean.marginsMm.left),
          },
        }
      : {}),
    scaleFactor: clean.scaleMode === 'custom' ? Math.min(200, clean.scalePercent) : 100,
    printBackground: clean.printBackground,
    html: options.html,
    filename: options.filename,
    ...(options.requestId ? { requestId: options.requestId } : {}),
    ...(options.deviceName ? { deviceName: options.deviceName } : {}),
  }
}

/** Browser fallback when window.coreDesktop.printDocument is unavailable:
 * mounts a clean printable sheet container, triggers window.print(), and tears it down. */
export function runWebPrintFallback(
  sheets: readonly RenderedPrintSheet[],
  setup: PageSetupConfig,
): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return () => {}
  const clean = normalizePageSetup(setup)
  const validatedSources = sheets.map(sheet => validatePrintableImageSrc(sheet.dataUrl))
  const existing = document.querySelector('[data-print-portal="true"]')
  existing?.remove()

  const container = document.createElement('div')
  container.className = 'print-sheet-portal'
  container.setAttribute('data-print-portal', 'true')
  container.setAttribute('aria-hidden', 'true')

  const { widthMm, heightMm } = pageDimensionsMm(clean)
  const margins = resolvedMarginsMm(clean)
  const style = document.createElement('style')
  style.textContent = `@media print { @page { size: ${widthMm}mm ${heightMm}mm; margin: ${margins.top}mm ${margins.right}mm ${margins.bottom}mm ${margins.left}mm; } }`
  container.appendChild(style)

  for (let i = 0; i < sheets.length; i++) {
    const sheet = sheets[i]
    const section = document.createElement('section')
    section.className = 'print-sheet-page'
    if (clean.showFrameTitles) {
      const heading = document.createElement('div')
      heading.className = 'print-sheet-title'
      heading.textContent = sheet.title
      section.appendChild(heading)
    }
    const img = document.createElement('img')
    img.src = validatedSources[i]
    img.alt = sheet.title
    img.className = clean.scaleMode === 'fit' ? 'print-sheet-img-fit' : 'print-sheet-img-scaled'
    if (clean.scaleMode === 'actual' || clean.scaleMode === 'custom') {
      const logical = logicalSheetDimensions(sheet)
      const scaleFactor = clean.scaleMode === 'custom' ? clean.scalePercent / 100 : 1
      img.style.width = `${pxToPhysicalMm(logical.width, scaleFactor).toFixed(2)}mm`
      img.style.height = `${pxToPhysicalMm(logical.height, scaleFactor).toFixed(2)}mm`
    }
    section.appendChild(img)
    container.appendChild(section)
  }

  document.body.appendChild(container)
  document.documentElement.setAttribute('data-printing-sheets', 'true')

  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    window.removeEventListener('afterprint', cleanup)
    document.documentElement.removeAttribute('data-printing-sheets')
    container.remove()
  }
  window.addEventListener('afterprint', cleanup)
  try {
    window.print?.()
  } catch (error) {
    cleanup()
    throw error
  } finally {
    // Environments without afterprint (e.g. jsdom) or synchronous print dialogs clean up cleanly.
    if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) {
      cleanup()
    }
  }
  return cleanup
}

import type { Editor } from './engine'
import { applySelectionFont, matchSourceFontsInDocument, withFontResource, type FontEditOptions, type FontEditResult } from './font-management'
import { type FontResource } from './font-matching'
import { font_faces_json } from './generated/design-kernel/design_kernel'
import { importStep, type ImportRequest } from './import-ownership'
import { initializeKernelModule } from './kernel/module'
import type { DesignDocument } from './model'
import { translateProperty } from './property-interface-messages'
import { bytesToBase64 as encodeBase64, digestToHex } from './shared/encoding'

import { resourceLimits } from './resource-budget'

export const FONT_IMPORT_ACCEPT = '.ttf,.otf,.ttc,.otc,.woff,.woff2'
const fontLimits = resourceLimits()
export const MAX_IMPORT_FONT_BYTES = fontLimits.maxDocumentFontBytes
export const MAX_DOCUMENT_FONT_RESOURCES = fontLimits.maxDocumentFonts
export const MAX_IMPORT_FONT_TOTAL_BYTES = fontLimits.maxDocumentFontTotalBytes

export type FontUploadFile = {
  name?: string
  size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

export type ParsedFontAxis = {
  tag: string
  min: number
  default?: number
  max: number
}

export type ImportedFontFace = {
  id: string
  familyName: string
  styleName: string
  postscript: string
  index: number
  weight: number
  italic: boolean
  variable: boolean
  axes: ParsedFontAxis[]
  resource: FontResource
}

type RawKernelFace = {
  index: number
  family: string
  style: string
  postscript: string
  typographicFamily?: string
  typographicStyle?: string
  weight?: number
  italic?: boolean
  variable?: boolean
  axes?: ParsedFontAxis[]
}

/** WOFF/WOFF2 are valid font containers but ttf-parser only reads SFNT bytes. */
function isWoffContainer(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 &&
    ((bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x46) ||
      (bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x32))
}

async function sha256Hex(bytes: Uint8Array, request?: ImportRequest): Promise<string> {
  const digest = await (request
    ? importStep(request, () => crypto.subtle.digest('SHA-256', bytes as BufferSource))
    : crypto.subtle.digest('SHA-256', bytes as BufferSource))
  return digestToHex(digest)
}

/**
 * Parses all faces inside one `.ttf` / `.otf` / `.ttc` / `.otc` byte buffer.
 * All imported faces, including face 0, use `${digest}-${index}`.
 */
export async function parseFontFileBytes(
  bytes: Uint8Array,
  locale: 'zh-CN' | 'en' = 'zh-CN',
  request?: ImportRequest,
): Promise<ImportedFontFace[]> {
  if (bytes.byteLength > MAX_IMPORT_FONT_BYTES) {
    throw new Error(translateProperty(`字体文件超过 ${Math.round(MAX_IMPORT_FONT_BYTES / 1024 / 1024)} MB`, locale))
  }
  if (isWoffContainer(bytes)) {
    // Fail closed with an actionable message instead of the raw English
    // "Invalid font face" that ttf-parser would report for wOF2 bytes.
    throw new Error(translateProperty('暂不支持 WOFF/WOFF2 字体，请先转换为 TTF/OTF', locale))
  }
  await (request ? importStep(request, () => initializeKernelModule()) : initializeKernelModule())
  let rawFaces: RawKernelFace[]
  try {
    rawFaces = JSON.parse(font_faces_json(bytes)) as RawKernelFace[]
  } catch (error) {
    // Preserve the localized budget message, localize parser failures.
    const message = error instanceof Error ? error.message : String(error)
    if (/exceeds 20 MiB|decoded byte budget|trusted font budget/i.test(message)) throw new Error(translateProperty(`字体文件超过 ${Math.round(MAX_IMPORT_FONT_BYTES / 1024 / 1024)} MB`, locale))
    if (/collection exceeds 256 faces/i.test(message)) throw new Error(translateProperty('字体集合超过 256 个字形切面', locale))
    throw new Error(translateProperty('无法解析字体文件', locale))
  }
  if (!Array.isArray(rawFaces) || rawFaces.length === 0) {
    throw new Error(translateProperty('字体文件中没有可用字形', locale))
  }
  const digest = await sha256Hex(bytes, request)
  const data = encodeBase64(bytes)
  const faces: ImportedFontFace[] = []
  for (const face of rawFaces) {
    const familyName = (face.typographicFamily || '').trim() || (face.family || '').trim()
    let styleName = (face.typographicStyle || '').trim() || (face.style || '').trim()
    if (!familyName) continue
    const index = Number.isSafeInteger(face.index) && face.index >= 0 ? face.index : 0
    const id = `${digest}-${index}`
    const postscript = (face.postscript || '').trim()
    const axes = Array.isArray(face.axes) ? face.axes : []
    const variable = !!face.variable
    let weight = typeof face.weight === 'number' && Number.isFinite(face.weight) ? face.weight : 400
    const wghtAxis = variable ? axes.find(axis => axis.tag === 'wght') : undefined
    if (wghtAxis && wghtAxis.min <= 400 && wghtAxis.max >= 400 && weight <= 100 && (!styleName || /^(thin|hairline|extralight|ultralight)(\s+italic)?$/i.test(styleName))) {
      weight = 400
      styleName = face.italic ? 'Italic' : 'Regular'
    }
    const resolvedStyle = styleName || (face.italic ? 'Italic' : 'Regular')
    const fullLabel = `${familyName} ${resolvedStyle}`.trim().slice(0, 200)
    faces.push({
      id,
      familyName,
      styleName: resolvedStyle,
      postscript,
      index,
      weight,
      italic: !!face.italic,
      variable,
      axes,
      resource: {
        family: fullLabel,
        ...(postscript ? { postscript } : {}),
        index,
        data,
      },
    })
  }
  if (faces.length === 0) {
    throw new Error(translateProperty('字体文件中没有可用字形', locale))
  }
  return faces
}

/**
 * Parses one or more uploaded font files (`.ttf`, `.otf`, `.ttc`, `.otc`) in order,
 * deduplicating identical face IDs while respecting `ImportRequest` cancellation.
 */
export async function parseImportedFontFiles(
  files: Iterable<FontUploadFile>,
  request: ImportRequest | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN',
): Promise<ImportedFontFace[]> {
  const list = Array.from(files)
  if (list.length === 0) return []
  for (const file of list) {
    if (file.size > MAX_IMPORT_FONT_BYTES) {
      throw new Error(translateProperty(`字体文件超过 ${Math.round(MAX_IMPORT_FONT_BYTES / 1024 / 1024)} MB`, locale))
    }
  }
  const seen = new Map<string, ImportedFontFace>()
  for (const file of list) {
    const buffer = await (request ? importStep(request, () => file.arrayBuffer()) : file.arrayBuffer())
    const parsed = await parseFontFileBytes(new Uint8Array(buffer), locale, request)
    for (const face of parsed) {
      if (!seen.has(face.id)) seen.set(face.id, face)
    }
  }
  request?.assertCurrent()
  return [...seen.values()]
}

/**
 * Chooses the best primary face to apply when a user imports a batch of font files
 * (e.g. Regular + Medium + Bold + Italic), preferring matching weight/italic or Regular (400).
 */
export function pickPrimaryImportedFace(
  faces: readonly ImportedFontFace[],
  preferredWeight = 400,
  preferredItalic = false,
): ImportedFontFace | undefined {
  if (faces.length === 0) return undefined
  if (faces.length === 1) return faces[0]
  const firstFamily = faces[0]!.familyName.toLowerCase()
  const sameFamily = faces.filter((f) => f.familyName.toLowerCase() === firstFamily)
  const pool = sameFamily.length > 0 ? sameFamily : faces
  const ranked = [...pool].sort((a, b) => {
    const italicPenaltyA = a.italic === preferredItalic ? 0 : 1
    const italicPenaltyB = b.italic === preferredItalic ? 0 : 1
    if (italicPenaltyA !== italicPenaltyB) return italicPenaltyA - italicPenaltyB
    const weightDiffA = Math.abs(a.weight - preferredWeight)
    const weightDiffB = Math.abs(b.weight - preferredWeight)
    if (weightDiffA !== weightDiffB) return weightDiffA - weightDiffB
    return a.index - b.index
  })
  return ranked[0]
}

export function boundedBatchFacesForDocument(
  existingFonts: DesignDocument['fonts'],
  faces: readonly ImportedFontFace[],
  primaryId?: string,
): { accepted: ImportedFontFace[]; skippedCap: number } {
  const existingIds = new Set(Object.keys(existingFonts ?? {}))
  const ordered = primaryId
    ? [...faces.filter((f) => f.id === primaryId), ...faces.filter((f) => f.id !== primaryId)]
    : [...faces]
  const accepted: ImportedFontFace[] = []
  let skippedCap = 0
  let count = existingIds.size
  let totalBytes = Object.values(existingFonts ?? {}).reduce((sum, font) => sum + Math.floor((font.data?.length ?? 0) * 3 / 4), 0)
  for (const face of ordered) {
    if (existingIds.has(face.id)) {
      accepted.push(face)
      continue
    }
    const decodedBytes = Math.floor((face.resource.data?.length ?? 0) * 3 / 4)
    if (count >= MAX_DOCUMENT_FONT_RESOURCES || totalBytes + decodedBytes > MAX_IMPORT_FONT_TOTAL_BYTES) {
      skippedCap++
      continue
    }
    existingIds.add(face.id)
    count++
    totalBytes += decodedBytes
    accepted.push(face)
  }
  return { accepted, skippedCap }
}

export type BatchFontImportResult = {
  primary?: ImportedFontFace
  installedCount: number
  skippedCap: number
  families: string[]
  editResult?: FontEditResult
}

/**
 * Installs all accepted faces from a multi-file / TTC import into `doc.fonts` and
 * applies the primary face to `ids` (if any) in one atomic undoable transaction.
 */
export function installAndApplyImportedFonts(
  editor: Editor,
  ids: readonly string[],
  faces: readonly ImportedFontFace[],
  options: FontEditOptions & { preferredWeight?: number; preferredItalic?: boolean; locale?: 'zh-CN' | 'en' } = {},
): BatchFontImportResult {
  const locale = options.locale ?? 'zh-CN'
  if (faces.length === 0) {
    return { installedCount: 0, skippedCap: 0, families: [] }
  }
  const primaryCandidate = pickPrimaryImportedFace(
    faces,
    options.preferredWeight ?? 400,
    options.preferredItalic ?? false,
  )!
  const { accepted, skippedCap } = boundedBatchFacesForDocument(
    editor.state.doc.fonts,
    faces,
    primaryCandidate.id,
  )
  if (accepted.length === 0) {
    throw new Error(translateProperty(`字体资源超过 ${MAX_DOCUMENT_FONT_RESOURCES} 项`, locale))
  }
  const primary = accepted.find((f) => f.id === primaryCandidate.id) ?? accepted[0]!
  const families = [...new Set(accepted.map((f) => f.familyName))]

  // Single-face selection path delegates directly when only 1 face is imported and targets exist,
  // preserving exact historical messages and shared-style checks.
  if (accepted.length === 1 && ids.length > 0) {
    const editResult = applySelectionFont(
      editor,
      ids,
      primary.id,
      {
        matchSourceFonts: true,
        detachSharedStyle: options.detachSharedStyle,
        weight: primary.weight,
        italic: primary.italic,
      },
      primary.resource,
    )
    return {
      primary,
      installedCount: editResult.status === 'committed' || editResult.status === 'unchanged' ? 1 : 0,
      skippedCap,
      families,
      editResult,
    }
  }

  // Multi-face batch import: install every face in the batch + match source fonts + apply primary to selection
  // in ONE atomic undoable Editor.change!
  const sourceMatches = new Map<string, { id: string; resource: FontResource }>()
  for (const face of accepted) {
    if (face.postscript && !sourceMatches.has(face.postscript)) sourceMatches.set(face.postscript, { id: face.id, resource: face.resource })
    if (!sourceMatches.has(face.resource.family)) sourceMatches.set(face.resource.family, { id: face.id, resource: face.resource })
    if (!sourceMatches.has(face.familyName)) sourceMatches.set(face.familyName, { id: face.id, resource: face.resource })
  }

  // If text layers are selected, run applySelectionFont with a batch companion installer so shared-style
  // and pending-edit barriers behave identically to single-font selection.
  if (ids.length > 0) {
    const editResult = applySelectionFont(
      editor,
      ids,
      primary.id,
      {
        matchSourceFonts: true,
        detachSharedStyle: options.detachSharedStyle,
        weight: primary.weight,
        italic: primary.italic,
        extraResources: accepted.map((f) => ({ id: f.id, resource: f.resource })),
        extraSourceMatches: sourceMatches,
      },
      primary.resource,
    )
    return {
      primary,
      installedCount: editResult.status === 'committed' || editResult.status === 'unchanged' ? accepted.length : 0,
      skippedCap,
      families,
      editResult,
    }
  }

  // Document-only font installation when no text layer is currently targeted.
  const change = editor.change('批量导入字体资源', (doc) => {
    for (const face of accepted) {
      doc.fonts = withFontResource(doc.fonts, face.id, face.resource)
    }
    if (options.matchSourceFonts !== false && sourceMatches.size > 0) {
      matchSourceFontsInDocument(doc, sourceMatches)
    }
  })
  if (change?.status === 'rejected') {
    throw new Error(change.message)
  }
  return {
    primary,
    installedCount: accepted.length,
    skippedCap,
    families,
  }
}

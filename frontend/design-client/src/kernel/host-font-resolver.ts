import type { DesktopBridge, DesktopFont, DesktopFontData } from '../desktop'
import { catalogEntryFor, matchFontStyle, recognizedFontStyle, resolveListedFace, unshippedAbeezeeFace } from '../font-catalog'
import type { DesignDocument } from '../model'

export type HostFontSource = (
  documentJson: string,
  document?: DesignDocument,
) => Promise<Uint8Array | string | null | undefined> | Uint8Array | string | null | undefined

const MAX_HOST_FONT_BYTES = 20 * 1024 * 1024
const MAX_HOST_FONT_PAYLOAD_BYTES = 24 * 1024 * 1024
const MAX_HOST_FONTS = 16
const MAX_WIRE_HOST_FONT_BYTES = 48 * 1024 * 1024

type RawSourceNames = {
  style?: unknown
  runs?: Record<string, unknown> | null
  fallbacks?: readonly unknown[] | null
}

function validSourceFontName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) return false
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false
  }
  return true
}

export function compactHostFontName(value: string): string {
  let out = ''
  for (const ch of value) {
    if (ch === ' ' || ch === '_' || ch === '-' || ch === '\u00a0') continue
    out += ch.toLowerCase()
  }
  return out
}

function collectRawSourceNames(target: Set<string>, raw: RawSourceNames | null | undefined) {
  if (!raw || typeof raw !== 'object') return
  if (validSourceFontName(raw.style)) target.add(raw.style)
  if (raw.runs && typeof raw.runs === 'object') {
    for (const value of Object.values(raw.runs)) {
      if (validSourceFontName(value)) target.add(value)
    }
  }
  if (Array.isArray(raw.fallbacks)) {
    for (const value of raw.fallbacks) {
      if (validSourceFontName(value)) target.add(value)
    }
  }
}

function parseSourceFontsBinding(raw: unknown): RawSourceNames | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 65536) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as RawSourceNames)
      : undefined
  } catch {
    return undefined
  }
}

/** Extract retained Sketch source font names using the same precedence as
 * `font.rs::sketch_source_names_by_node`: `sketchContainers.nodeMetadata`,
 * `designSystem.fontSources`, then text node `bindings.sketchSourceFonts`. */
export function extractSketchSourceFontNames(input: DesignDocument | string): string[] {
  let doc: Record<string, unknown>
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return []
      doc = parsed as Record<string, unknown>
    } catch {
      return []
    }
  } else if (input && typeof input === 'object') {
    doc = input as unknown as Record<string, unknown>
  } else {
    return []
  }

  const seenNodes = new Set<string>()
  const names = new Set<string>()
  const system = doc.designSystem as Record<string, unknown> | undefined
  if (system && typeof system === 'object') {
    const containers = system.sketchContainers as Record<string, unknown> | undefined
    const nodeMetadata = containers?.nodeMetadata as Record<string, unknown> | undefined
    if (nodeMetadata && typeof nodeMetadata === 'object' && !Array.isArray(nodeMetadata)) {
      for (const [id, entry] of Object.entries(nodeMetadata)) {
        const bindings = (entry as { bindings?: Record<string, unknown> } | null)?.bindings
        const parsed = parseSourceFontsBinding(bindings?.sketchSourceFonts)
        if (parsed) {
          seenNodes.add(id)
          collectRawSourceNames(names, parsed)
        }
      }
    }
    const fontSources = system.fontSources as Record<string, RawSourceNames> | undefined
    if (fontSources && typeof fontSources === 'object' && !Array.isArray(fontSources)) {
      for (const [id, source] of Object.entries(fontSources)) {
        if (seenNodes.has(id) || !source || typeof source !== 'object') continue
        const hasStyle = validSourceFontName(source.style)
        const hasRuns = !!source.runs && typeof source.runs === 'object' && Object.keys(source.runs).length > 0
        if (!hasStyle && !hasRuns) continue
        seenNodes.add(id)
        collectRawSourceNames(names, { style: source.style, runs: source.runs })
      }
    }
  }

  const nodes = doc.nodes as Record<string, Record<string, unknown>> | undefined
  if (nodes && typeof nodes === 'object' && !Array.isArray(nodes)) {
    for (const [id, node] of Object.entries(nodes)) {
      if (!node || typeof node !== 'object' || node.kind !== 'text' || seenNodes.has(id)) continue
      const bindings = node.bindings as Record<string, unknown> | undefined
      const parsed = parseSourceFontsBinding(bindings?.sketchSourceFonts)
      if (parsed) {
        seenNodes.add(id)
        collectRawSourceNames(names, parsed)
      }
    }
  }
  return [...names].sort()
}

function toLocalFontPayloadItem(read: DesktopFontData, sketchSystemFallback = false) {
  if (!Number.isSafeInteger(read.index) || read.index < 0 || (read.extracted && read.index !== 0)) return undefined
  if (typeof read.data !== 'string' || read.data.length === 0) return undefined
  const estimatedBytes = Math.floor((read.data.length * 3) / 4)
  if (estimatedBytes <= 0 || estimatedBytes > MAX_HOST_FONT_BYTES) return undefined
  const family = (read.font?.family || '').trim().slice(0, 128)
  const postscript = (read.font?.postscript || '').trim().slice(0, 128)
  if (!family) return undefined
  return {
    estimatedBytes,
    entry: {
      family,
      ...(postscript ? { postscript } : {}),
      data: read.data,
      index: read.index,
      ...(sketchSystemFallback ? { sketchSystemFallback: true as const } : {}),
    },
  }
}

export function decodeHostFontPayload(
  payload: Uint8Array | string | null | undefined,
): string | undefined {
  if (payload == null) return undefined
  if (typeof payload === 'string') {
    return payload.length <= MAX_WIRE_HOST_FONT_BYTES ? payload : undefined
  }
  if (payload instanceof Uint8Array) {
    if (payload.byteLength > MAX_WIRE_HOST_FONT_BYTES) return undefined
    return new TextDecoder().decode(payload)
  }
  return undefined
}

export async function resolveHostFontPayload(
  documentJson: string,
  source: HostFontSource | undefined,
  document?: DesignDocument,
): Promise<string | undefined> {
  if (!source) return undefined
  try {
    return decodeHostFontPayload(await source(documentJson, document))
  } catch {
    return undefined
  }
}

type FontBridge = NonNullable<DesktopBridge['fonts']>
type FamilyBucket = { regular?: DesktopFont; fallback?: DesktopFont; faces: DesktopFont[] }
type IndexedCatalog = {
  byPostscript: Map<string, DesktopFont>
  byFull: Map<string, DesktopFont>
  byFamily: Map<string, FamilyBucket>
  latinFallback?: DesktopFont
  cjkFallback?: DesktopFont
}
const listedFontsCache = new WeakMap<FontBridge, Promise<readonly DesktopFont[]>>()
const indexedCatalogCache = new WeakMap<readonly DesktopFont[], IndexedCatalog>()

function indexDesktopFonts(catalog: readonly DesktopFont[]): IndexedCatalog {
  let cached = indexedCatalogCache.get(catalog)
  if (cached) return cached
  const byPostscript = new Map<string, DesktopFont>()
  const byFull = new Map<string, DesktopFont>()
  const byFamily = new Map<string, FamilyBucket>()
  let sfnsFallback: DesktopFont | undefined
  let helveticaFallback: DesktopFont | undefined
  let cjkFallback: DesktopFont | undefined
  for (const font of catalog) {
    if (typeof font.id !== 'string' || !font.id) continue
    const ps = compactHostFontName(font.postscript || '')
    const family = compactHostFontName(font.family || '')
    const style = compactHostFontName(font.style || '')
    const full = family && style ? compactHostFontName(`${font.family} ${font.style}`) : ''
    if (ps && !byPostscript.has(ps)) byPostscript.set(ps, font)
    if (full && !byFull.has(full)) byFull.set(full, font)
    if (family) {
      let bucket = byFamily.get(family)
      if (!bucket) {
        bucket = { faces: [] }
        byFamily.set(family, bucket)
      }
      bucket.faces.push(font)
      const isRegular = style === 'regular' || style === 'book' || style === 'normal'
      if (isRegular && !bucket.regular) bucket.regular = font
      else if (!isRegular && !bucket.fallback) bucket.fallback = font
    }
    if (!sfnsFallback && ps === '.sfnsregular') sfnsFallback = font
    if (!helveticaFallback && (ps === 'helvetica' || (family === 'helvetica' && style === 'regular'))) {
      helveticaFallback = font
    }
    if (!cjkFallback && ps === 'pingfangscregular') cjkFallback = font
  }
  cached = {
    byPostscript,
    byFull,
    byFamily,
    latinFallback: sfnsFallback ?? helveticaFallback,
    cjkFallback,
  }
  indexedCatalogCache.set(catalog, cached)
  return cached
}

function resolveAliasedHostFont(rawName: string, indexed: IndexedCatalog): DesktopFont | undefined {
  const catalogMatch = catalogEntryFor(rawName)
  if (catalogMatch) {
    const candidates: DesktopFont[] = []
    const seen = new Set<string>()
    for (const label of [catalogMatch.entry.family, ...catalogMatch.entry.aliases]) {
      const bucket = indexed.byFamily.get(compactHostFontName(label))
      if (!bucket) continue
      for (const face of bucket.faces) {
        if (seen.has(face.id)) continue
        seen.add(face.id)
        candidates.push(face)
      }
    }
    if (candidates.length) {
      const exact = resolveListedFace(rawName, candidates)
      if (exact) return exact
      if (unshippedAbeezeeFace(rawName)) return undefined
      const nearest = matchFontStyle(rawName, candidates)
      if (nearest) return nearest.face
      const canonicalBucket = indexed.byFamily.get(compactHostFontName(catalogMatch.entry.family))
      return canonicalBucket?.regular ?? canonicalBucket?.fallback ?? candidates[0]
    }
  }
  const dash = rawName.lastIndexOf('-')
  const space = rawName.lastIndexOf(' ')
  const splitAt = Math.max(dash, space)
  if (splitAt > 0) {
    const baseFamily = rawName.slice(0, splitAt).trim()
    const styleTail = rawName.slice(splitAt + 1).trim()
    if (baseFamily && styleTail && recognizedFontStyle(styleTail)) {
      const bucket = indexed.byFamily.get(compactHostFontName(baseFamily))
      if (bucket?.faces.length) {
        return resolveListedFace(rawName, bucket.faces)
          ?? (unshippedAbeezeeFace(rawName) ? undefined : matchFontStyle(rawName, bucket.faces)?.face)
          ?? bucket.regular
          ?? bucket.fallback
      }
    }
  }
  return undefined
}

function listDesktopFontsOnce(bridge: FontBridge): Promise<readonly DesktopFont[]> {
  let pending = listedFontsCache.get(bridge)
  if (!pending) {
    pending = bridge.list().then(
      result => {
        if (result.status === 'ok' && Array.isArray(result.fonts)) return result.fonts
        listedFontsCache.delete(bridge)
        return []
      },
      () => {
        listedFontsCache.delete(bridge)
        return []
      },
    )
    listedFontsCache.set(bridge, pending)
  }
  return pending
}

async function readFontsConcurrent(
  bridge: FontBridge,
  ids: readonly string[],
  concurrency = 4,
): Promise<Array<Awaited<ReturnType<FontBridge['read']>> | undefined>> {
  const results = new Array<Awaited<ReturnType<FontBridge['read']>> | undefined>(ids.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, ids.length) }, async () => {
    while (cursor < ids.length) {
      const idx = cursor++
      try {
        results[idx] = await bridge.read({ id: ids[idx] })
      } catch {
        results[idx] = undefined
      }
    }
  })
  await Promise.all(workers)
  return results
}

/** Build a `HostFontSource` backed by `DesktopBridge.fonts` (`list` + `read`)
 * for WASM lanes running without native `design-prepare`. */
export function createDesktopHostFontSource(bridge: FontBridge): HostFontSource {
  return async (documentJson: string, document?: DesignDocument) => {
    const names = extractSketchSourceFontNames(document ?? documentJson)
    if (!names.length) return '[]'
    const catalog = await listDesktopFontsOnce(bridge)
    if (!catalog.length) return '[]'
    const indexed = indexDesktopFonts(catalog)

    const selectedIds: string[] = []
    const seenIds = new Set<string>()
    const fallbackIds = new Set<string>()
    let unresolvedCount = 0
    for (const rawName of names) {
      const wanted = compactHostFontName(rawName)
      if ([...wanted].length < 4) {
        unresolvedCount++
        continue
      }
      const familyBucket = indexed.byFamily.get(wanted)
      const bestFont =
        indexed.byPostscript.get(wanted) ??
        indexed.byFull.get(wanted) ??
        familyBucket?.regular ??
        familyBucket?.fallback ??
        resolveAliasedHostFont(rawName, indexed)
      if (bestFont) {
        if (selectedIds.length < MAX_HOST_FONTS && !seenIds.has(bestFont.id)) {
          seenIds.add(bestFont.id)
          selectedIds.push(bestFont.id)
        }
      } else {
        unresolvedCount++
      }
    }

    if (unresolvedCount > 0) {
      for (const fallback of [indexed.latinFallback, indexed.cjkFallback]) {
        if (!fallback || selectedIds.length >= MAX_HOST_FONTS || seenIds.has(fallback.id)) continue
        seenIds.add(fallback.id)
        fallbackIds.add(fallback.id)
        selectedIds.push(fallback.id)
      }
    }

    if (!selectedIds.length) return '[]'

    const replies = await readFontsConcurrent(bridge, selectedIds, 4)
    const items: Array<{
      family: string
      postscript?: string
      data: string
      index: number
      sketchSystemFallback?: true
    }> = []
    let decodedBytes = 0
    let wireBytes = 2
    for (let i = 0; i < selectedIds.length; i++) {
      const id = selectedIds[i]
      const reply = replies[i]
      if (!reply || reply.status !== 'ok') continue
      const parsed = toLocalFontPayloadItem(reply, fallbackIds.has(id))
      if (!parsed) continue
      const serialized = JSON.stringify(parsed.entry)
      const nextDecoded = decodedBytes + parsed.estimatedBytes
      const nextWire = wireBytes + (items.length > 0 ? 1 : 0) + serialized.length
      if (nextDecoded > MAX_HOST_FONT_PAYLOAD_BYTES || nextWire > MAX_WIRE_HOST_FONT_BYTES) break
      decodedBytes = nextDecoded
      wireBytes = nextWire
      items.push(parsed.entry)
    }
    return JSON.stringify(items)
  }
}

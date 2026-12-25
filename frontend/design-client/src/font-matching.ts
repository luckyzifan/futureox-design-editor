import { parseEmbeddedFontVariations } from './font-fvar'
import { defaultTextStyle, type DesignDocument, type DesignNode } from './model'

export type FontResource = NonNullable<DesignDocument['fonts']>[string]
export type FontIdentity = { family: string; style: string; postscript: string }
export type FontSourceRecord = {
  style?: string
  runs?: Record<string, string>
  resolved?: string[]
  /** SHA-1 of the font file the source measured. A family name is not this. */
  digest?: string
  runDigests?: Record<string, string>
}
export type SourceFontRequest = { name: string; digest?: string }
/** Digest-qualified identities must not collapse onto a same-named different file. */
export function fontMatchKey(name: string, digest?: string) {
  return digest ? `${name}\0${digest}` : name
}
type Source = FontSourceRecord
export function sourceNameResolved(source: Source, name: string) {
  return !!source.resolved?.includes(name)
}
export function sourceFonts(document: DesignDocument, node: DesignNode): Source {
  const direct = document.designSystem?.fontSources?.[node.id]
  if (direct) return direct
  if (node.instanceOrigin) {
    const owner = document.nodes[node.instanceOrigin.owner]
    const override = owner?.instance?.overrides?.[node.instanceOrigin.key]
    if (override && (Object.hasOwn(override, 'textStyle') || Object.hasOwn(override, 'textRuns'))) {
      const ownerSource = document.designSystem?.fontSources?.[node.instanceOrigin.owner]
      if (ownerSource) return ownerSource
    }
  }
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as Record<string, { bindings?: Record<string, unknown> }> | undefined
  const raw = metadata?.[node.id]?.bindings?.sketchSourceFonts
  if (typeof raw !== 'string') return {}
  try {
    const source = JSON.parse(raw)
    return source && typeof source === 'object' && !Array.isArray(source) ? source : {}
  } catch { return {} }
}

/** Source identities follow the old runs that supplied the new ranges. */
export function remapSourceFontRuns(source: Source | undefined, origins: readonly number[]): Source | undefined {
  const oldRuns = source?.runs
  if (!source || !oldRuns || !Object.keys(oldRuns).length) return
  const runs: Record<string, string> = {}, runDigests: Record<string, string> = {}
  for (const [next, old] of origins.entries()) {
    if (old < 0 || !oldRuns[old]) continue
    runs[next] = oldRuns[old]
    if (source.runDigests?.[old]) runDigests[next] = source.runDigests[old]
  }
  const keys = Object.keys(runs)
  if (keys.length === Object.keys(oldRuns).length &&
      keys.every(key => runs[key] === oldRuns[key] && runDigests[key] === source.runDigests?.[key])) return
  const names = new Set([source.style, ...Object.values(runs)])
  const resolved = source.resolved?.filter(name => names.has(name))
  return {
    ...(source.style ? { style: source.style } : {}),
    ...(source.digest ? { digest: source.digest } : {}),
    ...(keys.length ? { runs } : {}),
    ...(Object.keys(runDigests).length ? { runDigests } : {}),
    ...(resolved?.length ? { resolved } : {}),
  }
}

/** An empty record masks the original archive's index table after deletion. */
export function storeRemappedSourceFonts(document: DesignDocument, id: string, source: Source | undefined) {
  if (source && document.designSystem) (document.designSystem.fontSources ??= {})[id] = source
}

/** Record an explicit replacement while keeping the imported face identities. */
export function resolveSourceFonts(document: DesignDocument, node: DesignNode, source: Source, names: readonly string[]): number {
  const system = document.designSystem
  if (!system) return 0
  const unresolved = [...new Set(names)].filter(name => name && !sourceNameResolved(source, name))
  if (!unresolved.length) return 0
  const records = system.fontSources ??= {}
  const record = records[node.id] ??= {
    ...(source.style ? { style: source.style } : {}),
    ...(source.runs ? { runs: { ...source.runs } } : {}),
    ...(source.digest ? { digest: source.digest } : {}),
    ...(source.runDigests ? { runDigests: { ...source.runDigests } } : {}),
  }
  record.resolved = [...(source.resolved ?? []), ...unresolved]
  return unresolved.length
}

export function unmatchedSourceFonts(document: DesignDocument, node: DesignNode): string[] {
  return [...new Set(unmatchedSourceFontRequests(document, node).map(request => request.name))]
}
export function unmatchedSourceFontRequests(document: DesignDocument, node: DesignNode): SourceFontRequest[] {
  const source = sourceFonts(document, node), requests: SourceFontRequest[] = []
  const font = node.textStyle?.fontId ?? 'default'
  if (typeof source.style === 'string' && font === 'default' && !sourceNameResolved(source, source.style))
    requests.push({ name: source.style, ...(source.digest ? { digest: source.digest } : {}) })
  for (const [index, name] of Object.entries(source.runs || {})) {
    const run = node.textRuns?.[Number(index)]
    const digest = source.runDigests?.[index]
    if (run && typeof name === 'string' && (run.fontId ?? font) === 'default' && !sourceNameResolved(source, name))
      requests.push({ name, ...(digest ? { digest } : {}) })
  }
  return requests
}
/** Before replacing a missing layer font, pin unresolved imported run faces to
 * their existing fallback. FIG runs can carry only a source identity, so leaving
 * fontId omitted would silently retarget them to the newly matched layer font. */
export function preserveUnmatchedSourceRuns(node: DesignNode, source: Source) {
  for (const [index, name] of Object.entries(source.runs || {})) {
    const run = node.textRuns?.[Number(index)]
    if (run && typeof name === 'string' && run.fontId === undefined) run.fontId = 'default'
  }
}
const normalize = (s: string) => s.normalize('NFKC').replace(/[\s_-]/g, '').toLowerCase()
/** Exact identity matching only. Ambiguous family names never pick a random weight. */
export function matchFont<T extends FontIdentity>(name: string, fonts: T[]): T | undefined {
  const key = normalize(name)
  const postscript = fonts.filter(f => f.postscript && normalize(f.postscript) === key)
  if (postscript.length === 1) return postscript[0]
  if (postscript.length) return undefined
  const full = fonts.filter(f => normalize(`${f.family} ${f.style}`) === key ||
    (/^(regular|normal|roman)$/i.test(f.style) && normalize(f.family) === key))
  return full.length === 1 ? full[0] : undefined
}
/** Resolve a source face name against the named instances declared by the
 * loaded variable font itself. Static/procedural faces and ambiguous or
 * unknown instance names return undefined so the existing weight stays put. */
export function namedInstanceWeight(resource: FontResource | undefined, sourceName: string | undefined): number | undefined {
  if (!resource || !sourceName) return
  const source = normalize(sourceName)
  if (!source) return
  const variations = parseEmbeddedFontVariations(resource)
  if (!variations?.instances.length) return
  const wght = variations.axes.find(axis => axis.tag === 'wght')
  if (!wght || !Number.isFinite(wght.min) || !Number.isFinite(wght.max)) return
  let best: { length: number; weight: number; conflicting: boolean } | undefined
  for (const instance of variations.instances) {
    const name = normalize(instance.name)
    if (!name || (source !== name && !source.endsWith(name))) continue
    const weight = instance.coordinates.wght
    if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 1 || weight > 1000) continue
    if (weight < wght.min - 1e-6 || weight > wght.max + 1e-6) continue
    if (!best || name.length > best.length) best = { length: name.length, weight, conflicting: false }
    else if (name.length === best.length && weight !== best.weight) best.conflicting = true
  }
  return best && !best.conflicting ? best.weight : undefined
}

export type ExplicitWeightSlots = { layer: boolean; ranges: readonly (readonly [number, number])[] }

/** Authored variable-weight slots from a FIG or Sketch receipt. Their presence
 * means the current weight is explicit even when it is the default 400. */
export function explicitWeightSlots(document: DesignDocument, node: DesignNode): ExplicitWeightSlots {
  const metadata = document.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  const raw = node.bindings?.sourceWeightAxes ?? metadata?.[node.id]?.bindings?.sourceWeightAxes
  const empty: ExplicitWeightSlots = { layer: false, ranges: [] }
  if (typeof raw !== 'string' || raw.length > 160 * 1024) return empty
  try {
    const parsed = JSON.parse(raw) as { slots?: { layer?: unknown; ranges?: unknown } } | null
    const slots = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed.slots : undefined
    if (!slots || typeof slots !== 'object' || Array.isArray(slots)) return empty
    const layer = typeof slots.layer === 'number' && Number.isInteger(slots.layer) && slots.layer >= 0 && slots.layer <= 16
    const ranges: [number, number][] = []
    if (Array.isArray(slots.ranges)) {
      for (const item of slots.ranges.slice(0, 4096)) {
        if (!Array.isArray(item) || item.length !== 3) continue
        const [start, end, slot] = item as unknown[]
        if (typeof start !== 'number' || typeof end !== 'number' || typeof slot !== 'number' ||
            !Number.isInteger(start) || !Number.isInteger(end) || !Number.isInteger(slot) ||
            start < 0 || end <= start || end > 100_000 || slot < 0 || slot > 16) continue
        ranges.push([start, end])
      }
    }
    return { layer, ranges }
  } catch { return empty }
}

export function hasExplicitRunWeight(slots: ExplicitWeightSlots, run: { start: number; end: number }): boolean {
  return slots.ranges.some(([start, end]) => start <= run.start && run.end <= end)
}

/** Install only real bytes, then replace still-unmatched references, preserving
 * per-run weight, size, colour and the user's explicitly assigned fonts. */
export function applyMatchedFonts(document: DesignDocument, matches: Map<string, { id: string; resource: FontResource }>) {
  let changed = 0
  for (const node of Object.values(document.nodes)) {
    if (node.kind !== 'text') continue
    const source = sourceFonts(document, node), original = node.textStyle?.fontId ?? 'default'
    const explicit = explicitWeightSlots(document, node)
    // Assign runs first: changing the layer font must not hide their fallback state.
    for (const [index, name] of Object.entries(source.runs || {})) {
      const run = node.textRuns?.[Number(index)]
      const match = lookupMatchedFont(matches, name, source.runDigests?.[index])
      if (run && match && (run.fontId ?? original) === 'default') {
        document.fonts = { ...document.fonts, [match.id]: match.resource }
        run.fontId = match.id
        if (run.weight === undefined && !hasExplicitRunWeight(explicit, run)) {
          const weight = namedInstanceWeight(match.resource, name)
          if (weight !== undefined) run.weight = weight
        }
        changed++
      }
    }
    const styleName = source.style
    const match = styleName ? lookupMatchedFont(matches, styleName, source.digest) : undefined
    if (match && original === 'default') {
      preserveUnmatchedSourceRuns(node, source)
      document.fonts = { ...document.fonts, [match.id]: match.resource }
      const style = { ...defaultTextStyle(), ...node.textStyle, fontId: match.id }
      const currentWeight = node.textStyle?.weight ?? 400
      if (!explicit.layer && currentWeight === 400) {
        const weight = namedInstanceWeight(match.resource, styleName)
        if (weight !== undefined) style.weight = weight
      }
      node.textStyle = style; changed++
    }
  }
  return changed
}
export function lookupMatchedFont(matches: Map<string, { id: string; resource: FontResource }>, name: string, digest?: string) {
  if (digest) return matches.get(fontMatchKey(name, digest))
  return matches.get(name)
}

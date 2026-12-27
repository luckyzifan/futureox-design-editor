import type { Editor } from './engine'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { MAX_TEXT_CODE_UNITS, type DesignDocument, type DesignNode } from './model'
import { displayedLayerChildren } from './layer-order'
import { loweredLayerName } from './layer-tree'
import { isEffectivelyLocked } from './layer-lock'
import { replaceTextSpans, updateTextLayerTitle } from './text'
import { graphemeBoundarySet, isPrintableAscii } from './intl-text'
import { commitPendingEdits } from './pending-edits'
import { internalPageIds } from './fig-document'
import { clearBindingOverride, templateMap } from './components'
import { disabledOverrideFields } from './disabled-override-fields'
import { componentPropertyBindingPath, componentPropertyBindingVariable, removeComponentPropertyBinding } from './component-property-variables'
import { immutableDocument } from './immutable-document'
import { safeRegex } from './batch-rename'

/** Find classifications. Empty `types` means every classification. */
export const layerFindTypes = ['text', 'frame', 'group', 'component', 'instance', 'shape', 'image', 'video', 'section', 'other'] as const
export type LayerFindType = (typeof layerFindTypes)[number]
export type LayerFindScope = 'page' | 'file'
export type LayerFindResult = {
  id: string
  pageId: string
  pageName: string
  name: string
  type: LayerFindType
}
export type LayerFindOptions = {
  query: string
  scope: LayerFindScope
  pageId: string
  matchCase: boolean
  wholeWords: boolean
  /** Empty includes every type. A non-empty set keeps only those classifications. */
  types: ReadonlySet<LayerFindType>
  /** Replace mode lists text layers whose copy matches. Names are ignored. */
  textOnly?: boolean
  /** Treat query as a Unicode regular expression. Invalid or unsafe patterns fail closed. */
  useRegex?: boolean
}

const shapeKinds = new Set<DesignNode['kind']>(['rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector'])

function hasVisibleVideoFill(node: DesignNode): boolean {
  return node.fills.some(fill => fill.visible && fill.kind === 'image' && Boolean(fill.video))
}

function hasVisibleImageFill(node: DesignNode): boolean {
  return node.fills.some(fill => fill.visible && fill.kind === 'image' && !fill.video)
}

/** Instance and component win over the underlying frame or shape, matching the layer's role. */
export function layerFindType(node: DesignNode): LayerFindType {
  if (node.instance) return 'instance'
  if (node.component || node.componentSet) return 'component'
  if (node.kind === 'text') return 'text'
  if (node.kind === 'group') return 'group'
  if (node.kind === 'section') return 'section'
  if (node.kind === 'slice') return 'other'
  if (node.kind === 'frame') {
    if (hasVisibleVideoFill(node)) return 'video'
    if (hasVisibleImageFill(node)) return 'image'
    return 'frame'
  }
  if (shapeKinds.has(node.kind)) {
    if (hasVisibleVideoFill(node)) return 'video'
    if (hasVisibleImageFill(node)) return 'image'
    return 'shape'
  }
  return 'other'
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** One regex for both the list and the replace spans: Unicode `i`+`u` folding
 * (e.g. Σ/ς/σ and S/s/ſ), deterministic on the original string. */
function findPattern(query: string, matchCase: boolean, wholeWords: boolean, useRegex = false): RegExp | null {
  if (!query) return null
  if (useRegex) {
    const body = wholeWords ? `(?<![\\p{L}\\p{N}_])(?:${query})(?![\\p{L}\\p{N}_])` : query
    try { return new RegExp(body, matchCase ? 'gu' : 'giu') } catch { return null }
  }
  const body = wholeWords
    ? `(?<![\\p{L}\\p{N}_])${escapeRegExp(query)}(?![\\p{L}\\p{N}_])`
    : escapeRegExp(query)
  return new RegExp(body, matchCase ? 'gu' : 'giu')
}

/** Validate optional regex mode without throwing so the panel can show a
 * localized, content-free notice and the finder fails closed. */
export function layerFindRegexStatus(
  query: string,
  matchCase: boolean,
  wholeWords: boolean,
  useRegex: boolean,
): 'ok' | 'invalid' | 'unsafe' | null {
  if (!useRegex || !query) return null
  if (!findPattern(query, matchCase, wholeWords, true)) return 'invalid'
  return safeRegex(query, { ignoreCase: !matchCase }) ? 'ok' : 'unsafe'
}

type PatternHit = { start: number; end: number; groups: RegExpExecArray }

/** A rejected partial match must not consume a later complete grapheme.
 * Reset the shared expression on every layer, including after a first hit. */
function patternHits(text: string, pattern: RegExp, firstOnly = false): PatternHit[] {
  const hits: PatternHit[] = []
  pattern.lastIndex = 0
  let match = pattern.exec(text)
  if (!match) return hits
  const boundaries = isPrintableAscii(text) ? null : graphemeBoundarySet(text)
  do {
    const start = match.index, end = pattern.lastIndex
    if (!boundaries || (boundaries.has(start) && boundaries.has(end))) {
      hits.push({ start, end, groups: match })
      if (firstOnly) break
      if (end === start) {
        if (pattern.lastIndex >= text.length) break
        const code = text.codePointAt(pattern.lastIndex)
        if (code === undefined) break
        pattern.lastIndex += code > 0xffff ? 2 : 1
      }
    } else {
      // The next cluster can start inside this rejected span. Advancing to
      // its boundary also prevents re-entering a surrogate pair with /u.
      let next = start + 1
      while (next < end && !boundaries.has(next)) next++
      pattern.lastIndex = next
    }
    match = pattern.exec(text)
  } while (match)
  return hits
}

function spansFromPattern(text: string, pattern: RegExp, firstOnly = false): Array<[number, number]> {
  return patternHits(text, pattern, firstOnly).map(hit => [hit.start, hit.end])
}

/** Spans of `query` in `text`. Case-insensitive search uses the Unicode `i` flag
 * so indexes stay on the original string and case folding is deterministic.
 * A span is only replaceable when both ends are grapheme boundaries; a match
 * that cuts a combined cluster (e.g. `か` inside `か`+U+3099, `a` inside
 * `a`+U+0301, `👩` inside the woman-technician ZWJ sequence) is not offered. */
export function layerFindTextSpans(text: string, query: string, matchCase: boolean, wholeWords: boolean, useRegex = false): Array<[number, number]> {
  if (useRegex && layerFindRegexStatus(query, matchCase, wholeWords, true) !== 'ok') return []
  const pattern = findPattern(query, matchCase, wholeWords, useRegex)
  return pattern ? spansFromPattern(text, pattern) : []
}

export type LayerFindExcerptSegment = { text: string; hit: boolean }

/**
 * One-line excerpt of a text layer around the first match with the keyword
 * spans marked, so same-named results are distinguishable in the hit list.
 * Whitespace runs collapse because the excerpt renders on a single row.
 * Returns undefined when the text has no match (name matches keep the plain row).
 */
export function layerFindTextExcerpt(
  text: string,
  query: string,
  matchCase: boolean,
  wholeWords: boolean,
  max = 120,
  useRegex = false,
): LayerFindExcerptSegment[] | undefined {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (!flat) return undefined
  const spans = layerFindTextSpans(flat, query, matchCase, wholeWords, useRegex)
  if (!spans.length) return undefined
  const maxLen = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : 120
  const overflow = flat.length - maxLen
  const boundaries = isPrintableAscii(flat) ? null : graphemeBoundarySet(flat)
  const snapDown = (offset: number) => {
    let at = Math.max(0, Math.min(flat.length, Math.floor(offset)))
    if (!boundaries) return at
    while (at > 0 && !boundaries.has(at)) at--
    return at
  }
  const snapUp = (offset: number) => {
    let at = Math.max(0, Math.min(flat.length, Math.ceil(offset)))
    if (!boundaries) return at
    while (at < flat.length && !boundaries.has(at)) at++
    return at
  }
  const desiredStart = overflow > 0
    ? Math.min(Math.max(0, spans[0][0] - Math.floor((maxLen - (spans[0][1] - spans[0][0])) / 2)), overflow)
    : 0
  const start = overflow > 0 ? snapDown(desiredStart) : 0
  let end = overflow > 0 ? snapDown(Math.min(flat.length, start + maxLen)) : flat.length
  // Snapping the leading edge left may trim the trailing edge into the first
  // hit. Keep that whole hit when it still fits within the window budget.
  if (end < spans[0][1] && spans[0][1] - start <= maxLen) end = spans[0][1]
  if (overflow > 0 && end <= start && start < flat.length) end = snapUp(start + 1)
  const segments: LayerFindExcerptSegment[] = []
  if (start > 0) segments.push({ text: '…', hit: false })
  let cursor = start
  for (const [from, to] of spans) {
    if (to <= start) continue
    if (from >= end) break
    const hitStart = Math.max(from, start), hitEnd = Math.min(to, end)
    if (hitStart > cursor) segments.push({ text: flat.slice(cursor, hitStart), hit: false })
    segments.push({ text: flat.slice(hitStart, hitEnd), hit: true })
    cursor = hitEnd
  }
  if (cursor < end) segments.push({ text: flat.slice(cursor, end), hit: false })
  if (end < flat.length) segments.push({ text: '…', hit: false })
  return segments
}

function hiddenPageIds(doc: DesignDocument): Set<string> {
  const hidden = new Set(internalPageIds(doc))
  for (const library of Object.values(doc.designSystem?.libraries || {}))
    if (library.pageId) hidden.add(library.pageId)
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary))
    for (const id of Object.keys(auxiliary)) hidden.add(id)
  return hidden
}

export type LayerFindExclusions = {
  hiddenPageIds: ReadonlySet<string>
  readOnlyLibraryNodes: ReadonlySet<string>
}

function readOnlyLibraryNodes(doc: DesignDocument): Set<string> {
  const ids = new Set<string>()
  for (const library of Object.values(doc.designSystem?.libraries || {})) {
    for (const id of Object.values(library.nodeMap)) ids.add(id)
    for (const id of library.componentIds) ids.add(id)
  }
  if (!ids.size) return ids
  const childrenByOwner = new Map<string, string[]>()
  for (const node of Object.values(doc.nodes)) {
    const origin = node.instanceOrigin
    if (!origin) continue
    const children = childrenByOwner.get(origin.owner)
    if (children) children.push(node.id)
    else childrenByOwner.set(origin.owner, [node.id])
  }
  const queue = [...ids]
  for (let owner = queue.pop(); owner !== undefined; owner = queue.pop()) {
    const children = childrenByOwner.get(owner)
    if (!children) continue
    for (const id of children) {
      if (ids.has(id)) continue
      ids.add(id)
      queue.push(id)
    }
  }
  return ids
}

const exclusionCache = new WeakMap<DesignDocument, LayerFindExclusions>()
export function layerFindExclusions(doc: DesignDocument): LayerFindExclusions {
  if (!immutableDocument(doc)) return { hiddenPageIds: hiddenPageIds(doc), readOnlyLibraryNodes: readOnlyLibraryNodes(doc) }
  const cached = exclusionCache.get(doc)
  if (cached) return cached
  const next = { hiddenPageIds: hiddenPageIds(doc), readOnlyLibraryNodes: readOnlyLibraryNodes(doc) }
  exclusionCache.set(doc, next)
  return next
}

function owningPageId(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>): string | undefined {
  let at: string | undefined = id
  const seen = new Set<string>()
  while (at && doc.nodes[at]) {
    if (seen.has(at)) return undefined
    seen.add(at)
    at = parents.get(at)
  }
  return at && doc.pages.some(page => page.id === at) ? at : undefined
}

function overrideRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function hasTextOverrideOrBinding(fields: Record<string, unknown> | undefined): boolean {
  if (!fields) return false
  if (Object.hasOwn(fields, 'text')) return true
  const bindings = overrideRecord(fields.bindings)
  return !!bindings && typeof bindings.text === 'string' && bindings.text.length > 0
}

function componentTextPropertyId(doc: DesignDocument, compId: string, key: string): string | undefined {
  const ownerProps = doc.nodes[compId]?.component?.properties || {}
  for (const [propId, prop] of Object.entries(ownerProps)) {
    if (prop.kind === 'text' && (prop.targetKey === key || prop.alsoTargets?.includes(key))) return propId
  }
  const setNode = Object.values(doc.nodes).find(n => n.componentSet && n.children.includes(compId))
  for (const [propId, prop] of Object.entries(setNode?.componentSetProperties || {})) {
    if (prop.kind !== 'text') continue
    const targets = prop.variantTargets?.[compId] ?? []
    if (targets.includes(key) || prop.targetKey === key || prop.alsoTargets?.includes(key)) return propId
  }
  return undefined
}

function ownerTextPropertyId(doc: DesignDocument, owner: DesignNode, key: string): string | undefined {
  if (!owner.instance) return undefined
  return componentTextPropertyId(doc, owner.instance.componentId, key)
}

function fieldsOverrideTextProperty(
  fields: Record<string, unknown> | undefined,
  rootFields: Record<string, unknown> | undefined,
  propId: string,
): boolean {
  const propValues = overrideRecord(fields?.propertyValues)
  if (propValues && Object.hasOwn(propValues, propId)) return true
  const bindingPath = componentPropertyBindingPath(propId)
  const bindings = overrideRecord(fields?.bindings)
  if (bindings && typeof bindings[bindingPath] === 'string' && bindings[bindingPath].length > 0) return true
  const rootBindings = overrideRecord(rootFields?.bindings)
  return !!rootBindings && typeof rootBindings[bindingPath] === 'string' && rootBindings[bindingPath].length > 0
}

function instanceOverridesNestedText(
  doc: DesignDocument,
  compId: string,
  overrides: Record<string, Record<string, unknown>>,
  rest: string,
): boolean {
  if (hasTextOverrideOrBinding(overrides[rest])) return true
  const segments = rest.split('/')
  let currentComp = compId
  for (let i = 0; i < segments.length - 1; i++) {
    const mapped = templateMap(doc, currentComp).get(segments[i])
    if (!mapped) return false
    const prefix = segments.slice(0, i + 1).join('/')
    const tail = segments.slice(i + 1).join('/')
    const prefixFields = overrideRecord(overrides[prefix])
    const swapped = typeof prefixFields?.swapComponent === 'string' ? prefixFields.swapComponent : undefined
    const nestedComp = swapped ?? doc.nodes[mapped]?.instance?.componentId
    if (!nestedComp) return false
    const nestedPropId = componentTextPropertyId(doc, nestedComp, tail)
    if (nestedPropId && fieldsOverrideTextProperty(prefixFields, overrideRecord(overrides[`${prefix}/$root`]), nestedPropId)) {
      return true
    }
    currentComp = nestedComp
  }
  return false
}

function inheritedTextSource(doc: DesignDocument, node: DesignNode): string | undefined {
  const origin = node.instanceOrigin
  if (!origin) return undefined
  const owner = doc.nodes[origin.owner]
  if (!owner?.instance) return undefined
  const key = origin.key
  const directOverride = overrideRecord(owner.instance.overrides[key])
  if (hasTextOverrideOrBinding(directOverride)) return undefined
  const propId = ownerTextPropertyId(doc, owner, key)
  if (propId && (Object.hasOwn(owner.instance.propertyValues, propId) || componentPropertyBindingVariable(doc, owner.id, propId))) return undefined
  const segments = key.split('/')
  let compId = owner.instance.componentId
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const mapped = templateMap(doc, compId).get(seg)
    if (!mapped) return undefined
    if (i === segments.length - 1) {
      if (doc.nodes[mapped]?.bindings?.text && directOverride && Object.hasOwn(directOverride, 'bindings')) {
        const directBindings = overrideRecord(directOverride.bindings)
        if (!directBindings?.text) return undefined
      }
      return mapped
    }
    const prefix = segments.slice(0, i + 1).join('/')
    const rest = segments.slice(i + 1).join('/')
    const prefixFields = overrideRecord(owner.instance.overrides[prefix])
    const prefixRootFields = overrideRecord(owner.instance.overrides[`${prefix}/$root`])
    const swapped = typeof prefixFields?.swapComponent === 'string' ? prefixFields.swapComponent : undefined
    const mid = doc.nodes[mapped]
    const nestedCompId = swapped ?? mid?.instance?.componentId
    if (!nestedCompId) return undefined
    const nestedPropId = componentTextPropertyId(doc, nestedCompId, rest)
    if (nestedPropId && fieldsOverrideTextProperty(prefixFields, prefixRootFields, nestedPropId)) return undefined
    if (typeof swapped === 'string') {
      compId = swapped
      continue
    }
    if (!mid?.instance) return undefined
    const midOverridesText =
      instanceOverridesNestedText(doc, mid.instance.componentId, mid.instance.overrides, rest) ||
      (!!nestedPropId && (
        Object.hasOwn(mid.instance.propertyValues ?? {}, nestedPropId) ||
        !!componentPropertyBindingVariable(doc, mid.id, nestedPropId)
      ))
    if (midOverridesText) {
      return Object.values(doc.nodes).find(
        candidate => candidate.instanceOrigin?.owner === mid.id && candidate.instanceOrigin.key === rest,
      )?.id
    }
    compId = mid.instance.componentId
  }
  return undefined
}

/**
 * Results follow the layers panel: pages in document order, and within a page
 * the displayed child order, parent before descendants. Only the current page
 * is scanned for scope `page`. Hidden and locked layers are included; hidden
 * Figma internal canvases and read-only library pages/nodes are excluded.
 * The document is not copied.
 */
type LoweredNodeText = { text: string; lower: string; ascii: boolean }
const loweredTextCache = new WeakMap<DesignNode, LoweredNodeText>()
function loweredNodeText(node: DesignNode): LoweredNodeText {
  if (node.kind !== 'text' || !node.text) return { text: '', lower: '', ascii: true }
  const cached = loweredTextCache.get(node)
  if (cached && cached.text === node.text) return cached
  const next = { text: node.text, lower: node.text.toLocaleLowerCase(), ascii: isPrintableAscii(node.text) }
  loweredTextCache.set(node, next)
  return next
}

/** Prebuilt, query-independent index of findable layers in panel order. Names
 * and text are lowered once per node; a keystroke filters strings in O(n)
 * without walking the document tree or running a Unicode regex per layer. */
export type LayerFindIndexEntry = {
  id: string
  pageId: string
  pageName: string
  name: string
  type: LayerFindType
  kind: DesignNode['kind']
  nameLower: string
  nameAscii: boolean
  text: LoweredNodeText
}
export type LayerFindIndex = {
  readonly doc: DesignDocument
  readonly hiddenPageIds: ReadonlySet<string>
  readonly readOnlyLibraryNodes: ReadonlySet<string>
  entries(scope: LayerFindScope, pageId: string): readonly LayerFindIndexEntry[]
}

type LayerFindPageShards = {
  entries: LayerFindIndexEntry[]
  textEntries?: LayerFindIndexEntry[]
  byType?: Map<LayerFindType, LayerFindIndexEntry[]>
}
const layerFindShards = new WeakMap<LayerFindIndex, { pages: Map<string, LayerFindPageShards>; allEntries?: LayerFindIndexEntry[]; allShards?: { textEntries?: LayerFindIndexEntry[]; byType?: Map<LayerFindType, LayerFindIndexEntry[]> } }>()
function shardsForPage(state: NonNullable<ReturnType<typeof layerFindShards.get>>, pageId: string): LayerFindPageShards | undefined {
  const page = state.pages.get(pageId)
  if (!page) return undefined
  if (!page.textEntries) page.textEntries = page.entries.filter(entry => entry.kind === 'text')
  if (!page.byType) {
    const byType = new Map<LayerFindType, LayerFindIndexEntry[]>()
    for (const entry of page.entries) {
      const list = byType.get(entry.type)
      if (list) list.push(entry)
      else byType.set(entry.type, [entry])
    }
    page.byType = byType
  }
  return page
}
function shardsForAll(state: NonNullable<ReturnType<typeof layerFindShards.get>>): { textEntries?: LayerFindIndexEntry[]; byType?: Map<LayerFindType, LayerFindIndexEntry[]> } {
  if (!state.allShards) {
    const entries = state.allEntries ?? []
    const byType = new Map<LayerFindType, LayerFindIndexEntry[]>()
    for (const entry of entries) {
      const list = byType.get(entry.type)
      if (list) list.push(entry)
      else byType.set(entry.type, [entry])
    }
    state.allShards = { textEntries: entries.filter(entry => entry.kind === 'text'), byType }
  }
  return state.allShards
}

export function createLayerFindIndex(doc: DesignDocument): LayerFindIndex {
  const { hiddenPageIds: hidden, readOnlyLibraryNodes: libraryNodes } = layerFindExclusions(doc)
  const pages = new Map<string, LayerFindPageShards>()
  let all: LayerFindIndexEntry[] | undefined
  const state: NonNullable<ReturnType<typeof layerFindShards.get>> = { pages }
  const build = (page: DesignDocument['pages'][number]) => {
    const entries: LayerFindIndexEntry[] = []
    const seen = new Set<string>()
    const frames: { ids: readonly string[]; index: number }[] = [{ ids: displayedLayerChildren(undefined, page.children), index: 0 }]
    while (frames.length) {
      const frame = frames[frames.length - 1]
      if (frame.index >= frame.ids.length) { frames.pop(); continue }
      const id = frame.ids[frame.index]
      frame.index += 1
      if (seen.has(id) || libraryNodes.has(id)) continue
      seen.add(id)
      const node = doc.nodes[id]
      if (!node) continue
      const name = node.name, lowered = loweredLayerName(node)
      entries.push({
        id, pageId: page.id, pageName: page.name, name, type: layerFindType(node), kind: node.kind,
        nameLower: lowered, nameAscii: isPrintableAscii(name), text: loweredNodeText(node),
      })
      if (node.children.length) frames.push({ ids: displayedLayerChildren(node, node.children, true), index: 0 })
    }
    const shards: LayerFindPageShards = { entries }
    pages.set(page.id, shards)
    state.pages.set(page.id, shards)
    return entries
  }
  const index: LayerFindIndex = {
    doc, hiddenPageIds: hidden, readOnlyLibraryNodes: libraryNodes,
    entries(scope, pageId) {
      if (scope === 'page') {
        const page = doc.pages.find(item => item.id === pageId)
        if (!page || hidden.has(pageId)) return []
        return pages.get(pageId)?.entries ?? build(page)
      }
      if (!all) {
        all = []
        for (const page of doc.pages) {
          if (hidden.has(page.id)) continue
          const pageEntries = build(page)
          for (const entry of pageEntries) all.push(entry)
        }
        state.allEntries = all
      }
      return all
    },
  }
  layerFindShards.set(index, state)
  return index
}

export function layerFindResultsFromIndex(index: LayerFindIndex, options: LayerFindOptions): LayerFindResult[] {
  if (!options.query) return []
  const regexMode = options.useRegex === true
  if (regexMode && layerFindRegexStatus(options.query, options.matchCase, options.wholeWords, true) !== 'ok') return []
  const asciiQuery = !regexMode && isPrintableAscii(options.query)
  const fastInsensitive = asciiQuery && !options.matchCase && !options.wholeWords
  const fastSensitive = asciiQuery && options.matchCase && !options.wholeWords
  const lowerQuery = fastInsensitive ? options.query.toLocaleLowerCase() : ''
  let pattern: RegExp | null | undefined
  const fallback = (value: string) => {
    // Compile the Unicode regex only when an entry cannot use the ASCII fast path.
    if (pattern === undefined) pattern = findPattern(options.query, options.matchCase, options.wholeWords, regexMode)
    return pattern !== null && spansFromPattern(value, pattern, true).length > 0
  }
  const matches = (value: string, lower: string, ascii: boolean) => {
    if (fastInsensitive) return ascii ? lower.includes(lowerQuery) : fallback(value)
    if (fastSensitive) return ascii ? value.includes(options.query) : fallback(value)
    return fallback(value)
  }
  const results: LayerFindResult[] = []
  const fullEntries = index.entries(options.scope, options.pageId)
  const state = layerFindShards.get(index)
  let candidates: readonly LayerFindIndexEntry[] = fullEntries
  if (state) {
    const shards = options.scope === 'page'
      ? shardsForPage(state, options.pageId)
      : state.allEntries ? shardsForAll(state) : undefined
    if (shards) {
      if (options.textOnly) candidates = shards.textEntries ?? fullEntries
      else if (options.types.size === 1) {
        const [only] = options.types
        candidates = shards.byType?.get(only) ?? fullEntries
      }
    }
  }
  for (const entry of candidates) {
    if (options.types.size && !options.types.has(entry.type) &&
        !(options.textOnly && entry.kind === 'text' && options.types.has('text'))) continue
    if (options.textOnly && entry.kind !== 'text') continue
    const matched = (!options.textOnly && matches(entry.name, entry.nameLower, entry.nameAscii)) ||
      (entry.kind === 'text' && entry.text.text.length > 0 &&
        matches(entry.text.text, entry.text.lower, entry.text.ascii))
    if (matched) results.push({ id: entry.id, pageId: entry.pageId, pageName: entry.pageName, name: entry.name, type: entry.type })
  }
  return results
}

export function layerFindResults(doc: DesignDocument, options: LayerFindOptions): LayerFindResult[] {
  return layerFindResultsFromIndex(createLayerFindIndex(doc), options)
}

function resultOnPage(doc: DesignDocument, result: LayerFindResult) {
  const page = doc.pages.find(item => item.id === result.pageId)
  if (!page || !doc.nodes[result.id]) return false
  const stack = [...page.children]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()!
    if (id === result.id) return true
    if (seen.has(id)) continue
    seen.add(id)
    const node = doc.nodes[id]
    if (node) for (const child of node.children) stack.push(child)
  }
  return false
}

/**
 * Select the result and, when it lives on another page, show that page via
 * switchPage so camera preservation and pending edit commits stay intact.
 * Publishes a reveal request. Does not call `change`, so it adds no history
 * of its own. Returns false when the editor is busy, the node is gone or on a
 * hidden/library page, or a pending edit commit advanced the document.
 */
export function locateLayerFindResult(editor: Editor, result: LayerFindResult): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  const before = editor.state.doc
  const version = editor.state.version
  const undo = editor.canUndo
  if (!commitPendingEdits(editor)) return false
  if (editor.state.doc !== before || editor.state.version !== version || editor.canUndo !== undo) return false
  const exclusions = layerFindExclusions(before)
  if (exclusions.hiddenPageIds.has(result.pageId) || exclusions.readOnlyLibraryNodes.has(result.id) || !resultOnPage(before, result))
    return false
  if (editor.state.page !== result.pageId) {
    if (!editor.switchPage(result.pageId)) return false
    if (editor.state.doc !== before || editor.state.version !== version || editor.canUndo !== undo) return false
    editor.select([result.id])
  } else if (editor.state.selection.length !== 1 || editor.state.selection[0] !== result.id) {
    editor.select([result.id])
  }
  if (editor.state.doc !== before || editor.state.version !== version || editor.canUndo !== undo) return false
  if (editor.state.page !== result.pageId || !editor.state.selection.includes(result.id)) return false
  editor.requestReveal([result.id])
  return editor.state.doc === before && editor.state.version === version && editor.canUndo === undo
    && editor.revealSnapshot()?.pageId === result.pageId
    && editor.revealSnapshot()?.ids.includes(result.id) === true
}

/**
 * Replace the first selected occurrence or every match in one undoable edit.
 * Locked, hidden-canvas, and read-only library layers are skipped. When
 * replacing all matches, inheriting instance text layers whose source master
 * is also replaced in the same batch rely on component resolution instead of
 * recording redundant overrides that sever inheritance.
 * Returns how many layers changed.
 */
type LayerFindReplaceability = {
  parents: ReadonlyMap<string, string>
  exclusions: LayerFindExclusions
  values: Map<string, boolean>
}
const layerFindReplaceabilityCache = new WeakMap<DesignDocument, LayerFindReplaceability>()
export function canReplaceLayerFindTarget(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string>,
  exclusions?: LayerFindExclusions,
  readOnly = false,
): boolean {
  if (readOnly) return false
  const excluded = exclusions ?? layerFindExclusions(doc)
  let cache: LayerFindReplaceability | undefined
  if (immutableDocument(doc)) {
    cache = layerFindReplaceabilityCache.get(doc)
    if (!cache || cache.parents !== parents || cache.exclusions !== excluded) {
      cache = { parents, exclusions: excluded, values: new Map() }
      layerFindReplaceabilityCache.set(doc, cache)
    } else {
      const hit = cache.values.get(id)
      if (hit !== undefined) return hit
    }
  }
  const node = doc.nodes[id]
  let value = false
  if (node?.kind === 'text' && !excluded.readOnlyLibraryNodes.has(id)) {
    const ownerPage = owningPageId(doc, id, parents)
    value = !!ownerPage &&
      !excluded.hiddenPageIds.has(ownerPage) &&
      !isEffectivelyLocked(doc, id, parents) &&
      !disabledOverrideFields(doc, id, parents)?.has('stringValue')
  }
  cache?.values.set(id, value)
  return value
}

export type LayerFindReplaceOutcome = {
  /** Number of layers whose text actually changed. */
  changed: number
  /** Number of unlocked editable target layers, even when replacement is a no-op. */
  editable: number
  /** Structured reason when a committed transaction was rolled back by the
   * editor (e.g. the grapheme protection). Absent on success or a no-op, so a
   * caller can tell a rejection apart from a locked/read-only target. */
  rejection?: string
  /** Character offset immediately after a single (`mode === 'one'`) replacement
   * so repeated Replace advances past superstring replacements (#4984). */
  nextOffset?: number
}

type LayerFindReplacement = { start: number; end: number; value: string }

function expandRegexReplacement(template: string, hit: PatternHit, maxLength: number): string | null {
  const tokenRe = /\$(?:\$|&|<([^>]+)>|\d{1,2})/g
  const namedGroups = hit.groups.groups
  const parts: string[] = []
  let outLength = 0
  let cursor = 0
  const push = (chunk: string): boolean => {
    outLength += chunk.length
    if (outLength > maxLength) return false
    if (chunk.length) parts.push(chunk)
    return true
  }
  for (let match = tokenRe.exec(template); match; match = tokenRe.exec(template)) {
    if (match.index > cursor && !push(template.slice(cursor, match.index))) return null
    const token = match[0]
    const named = match[1]
    let resolved = token
    if (token === '$$') {
      resolved = '$'
    } else if (token === '$&') {
      resolved = hit.groups[0]
    } else if (named !== undefined) {
      if (namedGroups !== undefined) {
        resolved = Object.hasOwn(namedGroups, named) ? (namedGroups[named] ?? '') : ''
      }
    } else {
      const index = Number(token.slice(1))
      if (index >= 1 && index < hit.groups.length) {
        resolved = hit.groups[index] ?? ''
      } else if (token.length === 3) {
        const first = Number(token[1])
        if (first >= 1 && first < hit.groups.length) resolved = (hit.groups[first] ?? '') + token[2]
      }
    }
    if (!push(resolved)) return null
    cursor = match.index + token.length
  }
  if (cursor < template.length && !push(template.slice(cursor))) return null
  return parts.join('')
}

const REPLACE_ONE_UNDO_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '替换文字',
  en: 'Replace Text',
}
const REPLACE_ALL_UNDO_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '全部替换文字',
  en: 'Replace All Text',
}
const REPLACE_TOO_LONG_MESSAGE: Record<InterfaceLocale, (limit: number) => string> = {
  'zh-CN': limit => `文字不能超过 ${limit} 个 UTF-16 单元`,
  en: limit => `Text cannot exceed ${limit} UTF-16 code units`,
}

/** Replace with a structured outcome so a rejected transaction keeps its
 * grapheme reason instead of being collapsed into a plain zero count. */
export function replaceLayerFindTextDetailed(
  editor: Editor,
  targets: readonly { id: string }[],
  query: string,
  replacement: string,
  matchCase: boolean,
  wholeWords: boolean,
  mode: 'one' | 'all' = 'all',
  fromOffset = 0,
  useRegex = false,
): LayerFindReplaceOutcome {
  if (useRegex && layerFindRegexStatus(query, matchCase, wholeWords, true) !== 'ok') return { changed: 0, editable: 0 }
  const pattern = findPattern(query, matchCase, wholeWords, useRegex)
  if (!pattern || editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return { changed: 0, editable: 0 }
  if (replacement.length > MAX_TEXT_CODE_UNITS) return { changed: 0, editable: 0 }
  const parents = editor.parentMap()
  const before = editor.state.doc
  const exclusions = layerFindExclusions(before)
  const replacements = new Map<string, LayerFindReplacement[]>()
  let editable = 0
  let nextOffset: number | undefined
  const minOffset = Number.isFinite(fromOffset) ? Math.max(0, Math.floor(fromOffset)) : 0
  const locale = interfacePreference.getSnapshot().locale
  const tooLongMessage = REPLACE_TOO_LONG_MESSAGE[locale](MAX_TEXT_CODE_UNITS)
  for (const id of new Set(targets.map(target => target.id))) {
    const node = before.nodes[id]
    if (!node || !canReplaceLayerFindTarget(before, id, parents, exclusions)) continue
    editable += 1
    const all = patternHits(node.text, pattern, false)
    const selected = mode === 'one' ? all.find(hit => hit.start >= minOffset) : undefined
    const hits = mode === 'one' ? (selected ? [selected] : []) : all
    const maxAllowedLength = Math.max(MAX_TEXT_CODE_UNITS, node.text.length)
    let projectedLength = node.text.length
    const mapped: LayerFindReplacement[] = []
    for (const hit of hits) {
      const removedLen = hit.end - hit.start
      const budget = maxAllowedLength - (projectedLength - removedLen)
      if (budget < 0) return { changed: 0, editable, rejection: tooLongMessage }
      const value = useRegex
        ? expandRegexReplacement(replacement, hit, budget)
        : (replacement.length <= budget ? replacement : null)
      if (value === null) return { changed: 0, editable, rejection: tooLongMessage }
      projectedLength = projectedLength - removedLen + value.length
      if (projectedLength > MAX_TEXT_CODE_UNITS && projectedLength > node.text.length) {
        return { changed: 0, editable, rejection: tooLongMessage }
      }
      mapped.push({ start: hit.start, end: hit.end, value })
    }
    if (!mapped.length) continue
    replacements.set(id, mapped)
    if (mode === 'one' && selected) {
      nextOffset = selected.start + mapped[0].value.length
      break
    }
  }
  if (!replacements.size) return { changed: 0, editable }
  const directReplacements = new Map<string, LayerFindReplacement[]>()
  for (const [id, spans] of replacements) {
    let inheritedFromBatch = false
    if (mode === 'all') {
      const seen = new Set<string>([id])
      let current = before.nodes[id]
      while (current?.instanceOrigin) {
        const sourceId = inheritedTextSource(before, current)
        if (!sourceId || seen.has(sourceId)) break
        seen.add(sourceId)
        if (replacements.has(sourceId)) {
          inheritedFromBatch = true
          break
        }
        current = before.nodes[sourceId]
      }
    }
    if (!inheritedFromBatch) directReplacements.set(id, spans)
  }
  if (!directReplacements.size) return { changed: 0, editable }
  const undoLabel = mode === 'one' ? REPLACE_ONE_UNDO_LABEL[locale] : REPLACE_ALL_UNDO_LABEL[locale]
  const result = editor.change(undoLabel, draft => {
    for (const [id, spans] of directReplacements) {
      const node = draft.nodes[id]
      const previousText = node.text
      // Replacing a variable-bound text layer detaches its text variable so
      // the resolved variable value cannot restore the old copy.
      if (node.bindings?.text) {
        const next = { ...node.bindings }
        delete next.text
        if (Object.keys(next).length) node.bindings = next
        else delete node.bindings
        clearBindingOverride(draft, id, 'text')
      }
      replaceTextSpans(node, spans)
      updateTextLayerTitle(node, node.text, previousText)
      if (node.instanceOrigin) {
        const owner = draft.nodes[node.instanceOrigin.owner]
        if (owner?.instance) {
          const propId = ownerTextPropertyId(draft, owner, node.instanceOrigin.key)
          if (propId) {
            const bindingPath = componentPropertyBindingPath(propId)
            const hasBinding = !!componentPropertyBindingVariable(draft, owner.id, propId)
            if (hasBinding) {
              removeComponentPropertyBinding(owner, propId)
              if (owner.instanceOrigin) {
                const outer = draft.nodes[owner.instanceOrigin.owner]?.instance
                const nestedFields = outer?.overrides?.[owner.instanceOrigin.key] as Record<string, unknown> | undefined
                const nestedBindings = nestedFields?.bindings && typeof nestedFields.bindings === 'object' && !Array.isArray(nestedFields.bindings)
                  ? { ...(nestedFields.bindings as Record<string, string>) }
                  : undefined
                if (nestedFields && nestedBindings && Object.hasOwn(nestedBindings, bindingPath)) {
                  delete nestedBindings[bindingPath]
                  if (Object.keys(nestedBindings).length) nestedFields.bindings = nestedBindings
                  else delete nestedFields.bindings
                }
              }
            }
            if (hasBinding || Object.hasOwn(owner.instance.propertyValues, propId)) {
              owner.instance.propertyValues = { ...owner.instance.propertyValues, [propId]: node.text }
            }
          }
          // Sync nested component text properties & detach their variable bindings
          // hosted in outer instance overrides so component resolution never snaps back.
          const segments = node.instanceOrigin.key.split('/')
          if (segments.length > 1) {
            let compId = owner.instance.componentId
            for (let i = 0; i < segments.length - 1; i++) {
              const mapped = templateMap(draft, compId).get(segments[i])
              if (!mapped) break
              const prefix = segments.slice(0, i + 1).join('/')
              const rest = segments.slice(i + 1).join('/')
              const prefixFields = overrideRecord(owner.instance.overrides[prefix])
              const prefixRootFields = overrideRecord(owner.instance.overrides[`${prefix}/$root`])
              const swapped = typeof prefixFields?.swapComponent === 'string' ? prefixFields.swapComponent : undefined
              const nextCompId = swapped ?? draft.nodes[mapped]?.instance?.componentId
              if (!nextCompId) break
              const nestedPropId = componentTextPropertyId(draft, nextCompId, rest)
              if (nestedPropId && fieldsOverrideTextProperty(prefixFields, prefixRootFields, nestedPropId)) {
                const bindingPath = componentPropertyBindingPath(nestedPropId)
                const detachBinding = (record: Record<string, unknown> | undefined) => {
                  const raw = overrideRecord(record?.bindings)
                  if (!record || !raw || !Object.hasOwn(raw, bindingPath)) return
                  const nextBindings = { ...raw }
                  delete nextBindings[bindingPath]
                  if (Object.keys(nextBindings).length) record.bindings = nextBindings
                  else delete record.bindings
                }
                detachBinding(prefixFields)
                detachBinding(prefixRootFields)
                if (prefixFields) {
                  const prevProps = overrideRecord(prefixFields.propertyValues) ?? {}
                  prefixFields.propertyValues = { ...prevProps, [nestedPropId]: node.text }
                } else if (prefixRootFields) {
                  const prevProps = overrideRecord(prefixRootFields.propertyValues) ?? {}
                  prefixRootFields.propertyValues = { ...prevProps, [nestedPropId]: node.text }
                }
              }
              compId = nextCompId
            }
          }
        }
      }
    }
  })
  if (result?.status !== 'committed') {
    return { changed: 0, editable, rejection: result?.status === 'rejected' ? result.message : undefined }
  }
  return {
    changed: [...replacements.keys()].filter(id => editor.state.doc.nodes[id]?.text !== before.nodes[id]?.text).length,
    editable,
    ...(nextOffset !== undefined ? { nextOffset } : {}),
  }
}

/** Count-only facade retained for callers that only need the changed count. */
export function replaceLayerFindText(editor: Editor, targets: readonly { id: string }[], query: string, replacement: string, matchCase: boolean, wholeWords: boolean, mode: 'one' | 'all' = 'all', useRegex = false): number {
  return replaceLayerFindTextDetailed(editor, targets, query, replacement, matchCase, wholeWords, mode, 0, useRegex).changed
}

/** Next is direction 1, previous is -1. No current hit starts at the corresponding end. */
export function adjacentLayerFindResult(results: readonly LayerFindResult[], selected: { id: string; pageId: string } | null, direction: 1 | -1): LayerFindResult | null {
  if (!results.length) return null
  const index = selected ? results.findIndex(result => result.id === selected.id && result.pageId === selected.pageId) : -1
  if (index < 0) return direction > 0 ? results[0] : results[results.length - 1]
  return results[(index + direction + results.length) % results.length]
}

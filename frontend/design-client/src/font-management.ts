import { isBundledCjkTypeface, isBundledTypeface } from './bundled-import-fonts'
import { bundledCjkFaceById, documentFontBudgetAllows } from './bundled-cjk-fonts'
import { resolveListedFace, type FontFaceInfo } from './font-catalog'
import type { Editor } from './engine'
import { defaultTextStyle, type DesignDocument, type DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { resourceLimits } from './resource-budget'
import { explicitWeightSlots, hasExplicitRunWeight, lookupMatchedFont, namedInstanceWeight, preserveUnmatchedSourceRuns, resolveSourceFonts, sourceFonts, sourceNameResolved, type FontResource, type SourceFontRequest } from './font-matching'
import { documentTransition, documentTransitionNodeIds } from './document-patch'
import { immutableDocument } from './immutable-document'
import { DEFAULT_FONT_FAMILY } from './font-family-resolution'
import { allParents } from './geometry'
import { protectedPageIds } from './fig-document'
import { isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { unbindNodeProperties } from './node-bindings'

export const FONT_PAGE_SIZE = 40
export type FontChoice = { id: string; family: string; style?: string; postscript?: string }
const normalized = (value: string) => value.normalize('NFKC').toLocaleLowerCase().trim()
const fontSearchTextCache = new WeakMap<FontChoice, { fields: string; text: string }>()
function fontSearchText(font: FontChoice): string {
  const fields = `${font.family}\u0000${font.style ?? ''}\u0000${font.postscript ?? ''}`
  const cached = fontSearchTextCache.get(font)
  if (cached && cached.fields === fields) return cached.text
  const text = normalized(`${font.family} ${font.style || ''} ${font.postscript || ''}`)
  fontSearchTextCache.set(font, { fields, text })
  return text
}
/** Metadata only: searching/paging never reads bytes or creates font previews. */
export function searchFontChoices<T extends FontChoice>(fonts: readonly T[], query: string): T[] {
  const tokens = normalized(query).split(/\s+/).filter(Boolean)
  if (!tokens.length) return fonts.slice()
  return fonts.filter(font => {
    const text = fontSearchText(font)
    return tokens.every(token => text.includes(token))
  })
}
export function documentFontStyleLabel(font: { family: string; style?: string; postscript?: string }): string | undefined {
  const explicit = font.style?.trim()
  if (explicit) return explicit
  const ps = font.postscript?.trim()
  if (!ps) return undefined
  const dash = ps.lastIndexOf('-')
  if (dash > 0 && dash < ps.length - 1) return ps.slice(dash + 1)
  return undefined
}
export function documentFontChoices(doc: DesignDocument, locale: 'zh-CN' | 'en' = 'zh-CN'): FontChoice[] {
  return [{ id: 'default', family: DEFAULT_FONT_FAMILY, style: locale === 'en' ? 'Built-in' : '内置' },
    ...Object.entries(doc.fonts || {}).map(([id, font]) => ({ id, family: font.family, style: documentFontStyleLabel(font), postscript: font.postscript }))]
}
export type FontScope = { kind: 'selection'; ids: readonly string[] } | { kind: 'document' }
export type FontEditOptions = {
  detachSharedStyle?: boolean
  includeFallbacks?: boolean
  matchSourceFonts?: boolean
  weight?: number
  /** Resolved face style. Absent leaves explicit run italics untouched. */
  italic?: boolean
  /** Sketch keeps the text style link while the local font becomes an override. */
  allowSharedOverride?: boolean
  extraResources?: ReadonlyArray<{ id: string; resource: FontResource }>
  extraSourceMatches?: Map<string, { id: string; resource: FontResource }>
}
type Target = { id: string; style: boolean; runs: boolean }
export type FontTargets = { targets: Target[]; skippedLocked: number; skippedLinked: number; inherited: number; visitedNodes: number }

/** True when `styleId` belongs to an installed or foreign external library and
 * must not be reported as a local missing font or mutated by local font edits. */
export function isForeignSharedStyle(doc: DesignDocument, styleId: string): boolean {
  const system = doc.designSystem
  if (!system) return false
  const slash = styleId.indexOf('/')
  if (slash > 0) {
    const prefix = styleId.slice(0, slash)
    if (Object.hasOwn(system.libraries ?? {}, prefix) || /^[0-9a-f-]{36}$/i.test(prefix)) return true
  }
  const containers = system.sketchContainers
  if (!containers || typeof containers !== 'object') return false
  const installed = containers.sketchInstalledStyles
  if (installed && typeof installed === 'object' && !Array.isArray(installed) && Object.hasOwn(installed, styleId)) {
    return true
  }
  for (const key of ['foreignTextStyles', 'foreignLayerStyles'] as const) {
    const rows = containers[key]
    if (
      Array.isArray(rows) &&
      rows.some(
        row =>
          row &&
          typeof row === 'object' &&
          (row as { localSharedStyle?: { do_objectID?: unknown } }).localSharedStyle?.do_objectID === styleId,
      )
    ) {
      return true
    }
  }
  return false
}

/** One tree traversal for document locks and protected pages; selection scope
 * also enforces direct/ancestor locks and protected-page isolation (#7488). */
export function fontTargets(doc: DesignDocument, scope: FontScope, options: FontEditOptions = {}): FontTargets {
  const result: FontTargets = { targets: [], skippedLocked: 0, skippedLinked: 0, inherited: 0, visitedNodes: 0 }
  const blocked = new Set<string>()
  const protectedPages = protectedPageIds(doc)
  const editableIds: string[] = []
  if (scope.kind === 'document') {
    const libraryOwned = doc.designSystem && Object.keys(doc.designSystem.libraries ?? {}).length
      ? createProtectedNodeScope(doc).libraryOwned
      : undefined
    const stack: [string, boolean][] = doc.pages
      .filter(page => !protectedPages.has(page.id))
      .flatMap(page => page.children.map(id => [id, false] as [string, boolean])).reverse()
    const seen = new Set<string>()
    while (stack.length) {
      const [id, parentLocked] = stack.pop()!, n = doc.nodes[id]
      if (!n || seen.has(id) || libraryOwned?.has(id)) continue
      seen.add(id)
      editableIds.push(id)
      const locked = parentLocked || n.locked
      if (locked) blocked.add(id)
      for (let i = n.children.length - 1; i >= 0; --i) stack.push([n.children[i], locked])
    }
  }
  const selectionParents = scope.kind === 'selection' ? allParents(doc) : undefined
  const selectionProtected = scope.kind === 'selection' ? createProtectedNodeScope(doc, selectionParents) : undefined
  const ids = scope.kind === 'document' ? editableIds : [...new Set(scope.ids)]
  const allowSharedOverride = options.allowSharedOverride ??
    (interfacePreference.getSnapshot().uiMode === 'sketch' && !options.detachSharedStyle)
  for (const id of ids) {
    result.visitedNodes++
    const n = doc.nodes[id]
    if (n?.kind !== 'text') continue
    if (scope.kind === 'selection') {
      if (protectedNodeReason(doc, id, selectionProtected) !== null) continue
      if (isEffectivelyLocked(doc, id, selectionParents)) { result.skippedLocked++; continue }
    } else if (blocked.has(id)) {
      result.skippedLocked++
      continue
    }
    if (n.styleRefs?.textStyle && !options.detachSharedStyle && !(allowSharedOverride && scope.kind === 'selection')) { result.skippedLinked++; continue }
    // Document replacement changes authored master fields and existing overrides.
    // Never turn an inherited instance copy into an accidental local override.
    if (scope.kind === 'document' && (n.instanceOrigin || n.instance)) {
      const owner = n.instanceOrigin?.owner || n.id, key = n.instanceOrigin?.key || '$root'
      const fields = doc.nodes[owner]?.instance?.overrides[key]
      const style = !!fields && Object.hasOwn(fields, 'textStyle'), runs = !!fields && Object.hasOwn(fields, 'textRuns')
      if (!style && !runs) { result.inherited++; continue }
      result.targets.push({ id, style, runs })
    } else result.targets.push({ id, style: true, runs: true })
  }
  return result
}

/** Read only identities the document operation is allowed to change. Locked
 * and inherited-only fields must not consume the resource cap; shared styles
 * are editable through their shared definition or explicit detach. */
function scanUnmatchedEditableSourceFonts(doc: DesignDocument, visit: (name: string, digest: string | undefined) => void) {
  for (const target of fontTargets(doc, { kind: 'document' }, { detachSharedStyle: true }).targets) {
    const n = doc.nodes[target.id], source = sourceFonts(doc, n), base = n.textStyle?.fontId ?? 'default'
    if (target.style && typeof source.style === 'string' && base === 'default' && !sourceNameResolved(source, source.style))
      visit(source.style, source.digest)
    if (target.runs) for (const [index, name] of Object.entries(source.runs || {})) {
      const run = n.textRuns?.[Number(index)]
      const digest = source.runDigests?.[index]
      if (run && typeof name === 'string' && (run.fontId ?? base) === 'default' && !sourceNameResolved(source, name))
        visit(name, digest)
    }
  }
  for (const [id, style] of Object.entries(doc.designSystem?.styles ?? {})) {
    if (isForeignSharedStyle(doc, id)) continue
    if (style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
    const value = style.value as { fontId?: unknown }
    if ((typeof value.fontId === 'string' ? value.fontId : 'default') !== 'default') continue
    const { name, source } = sharedTextStyleFontSource(doc, id)
    if (name && !sourceNameResolved(source, name))
      visit(name, source.digest)
  }
}
export function unmatchedEditableSourceFontRequests(doc: DesignDocument): SourceFontRequest[] {
  const requests: SourceFontRequest[] = []
  scanUnmatchedEditableSourceFonts(doc, (name, digest) => {
    requests.push({ name, ...(digest ? { digest } : {}) })
  })
  return requests
}
export type UnmatchedEditableSourceFontUsage = { name: string; references: number; digestReferences: number }
const usageCache = new WeakMap<DesignDocument, readonly UnmatchedEditableSourceFontUsage[]>()
function hasFontSourceRelevantChange(before: DesignDocument, after: DesignDocument, changed: ReadonlySet<string>): boolean {
  for (const id of changed) {
    const a = before.nodes[id], b = after.nodes[id]
    if (!a || !b) return true
    if (a.kind !== b.kind || a.locked !== b.locked || a.children !== b.children ||
        a.styleRefs !== b.styleRefs || a.instance !== b.instance || a.instanceOrigin !== b.instanceOrigin ||
        a.textStyle !== b.textStyle || a.textRuns !== b.textRuns) return true
  }
  return false
}
/** Cached per immutable document; unrelated edits reuse the previous unique-name summary. */
export function unmatchedEditableSourceFontUsage(doc: DesignDocument): readonly UnmatchedEditableSourceFontUsage[] {
  const immutable = immutableDocument(doc)
  const cached = immutable ? usageCache.get(doc) : undefined
  if (cached) return cached
  if (immutable) {
    const transition = documentTransition(doc)
    if (transition && immutableDocument(transition.before) && transition.before.designSystem === doc.designSystem &&
        transition.before.pages === doc.pages) {
      const previous = usageCache.get(transition.before)
      const changed = previous ? documentTransitionNodeIds(transition.before, doc) : undefined
      if (previous && changed && !hasFontSourceRelevantChange(transition.before, doc, changed)) {
        usageCache.set(doc, previous)
        return previous
      }
    }
  }
  const usage = new Map<string, { references: number; digestReferences: number }>()
  scanUnmatchedEditableSourceFonts(doc, (name, digest) => {
    const row = usage.get(name) ?? { references: 0, digestReferences: 0 }
    row.references++
    if (digest) row.digestReferences++
    usage.set(name, row)
  })
  const result = Array.from(usage, ([name, row]) => ({ name, ...row }))
  if (immutable) usageCache.set(doc, result)
  return result
}
export function unmatchedEditableSourceFonts(doc: DesignDocument): string[] {
  return unmatchedEditableSourceFontUsage(doc).map(row => row.name)
}
export type MissingEditableSourceFontUsage = { name: string; references: number; digestReferences: number; requiresDigest: boolean }
/** A source identity is missing when it requires a verified digest or no
 * installed face matches its name. Locally matched plain names are not missing. */
export function sourceFontNameMissing(name: string, digest: string | undefined, localFonts: readonly FontFaceInfo[]): boolean {
  return !!digest || !resolveListedFace(name, localFonts)
}
/** Shared badge/panel/audit missing-font criterion. Plain source names matched
 * by an installed local face are omitted; digest-qualified references stay missing. */
export function missingEditableSourceFontUsage(doc: DesignDocument, localFonts: readonly FontFaceInfo[] = []): readonly MissingEditableSourceFontUsage[] {
  const rows: MissingEditableSourceFontUsage[] = []
  for (const usage of unmatchedEditableSourceFontUsage(doc)) {
    const plain = usage.references - usage.digestReferences
    const resolvedPlain = plain > 0 && localFonts.length > 0 && !!resolveListedFace(usage.name, localFonts)
    const references = resolvedPlain ? usage.digestReferences : usage.references
    if (!references) continue
    rows.push({
      name: usage.name,
      references,
      digestReferences: usage.digestReferences,
      requiresDigest: usage.digestReferences > 0,
    })
  }
  return rows
}
export function detachTextStyle(node: DesignNode) {
  if (!node.styleRefs?.textStyle) return
  delete node.styleRefs.textStyle
  if (!Object.keys(node.styleRefs).length) delete node.styleRefs
}
export function sharedTextStyleFontSource(doc: DesignDocument, styleId: string) {
  const system = doc.designSystem
  const direct = system?.fontSources?.[styleId]
  const stored = (system?.sketchContainers?.sharedStyleFidelity as
    Record<string, { model?: { value?: { fontId?: unknown } } }> | undefined)?.[styleId]?.model?.value?.fontId
  const name = typeof direct?.style === 'string' ? direct.style
    : typeof stored === 'string' && stored !== 'default' ? stored : undefined
  const source = direct?.style ? direct : name ? { ...(direct ?? {}), style: name } : direct ?? {}
  return { name, source }
}

export function pruneNonEmbeddedFontReferences(doc: DesignDocument, names: readonly (string | undefined)[]) {
  const containers = doc.designSystem?.sketchContainers
  const entries = containers?.nonEmbeddedFontReferences
  if (!Array.isArray(entries) || !names.length) return
  const gone = new Set(names.filter((name): name is string => typeof name === 'string' && name.length > 0)
    .map(name => name.toLowerCase()))
  if (!gone.size) return
  const next = entries.filter(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return true
    const record = entry as { fontFamilyName?: unknown; postscriptNames?: unknown }
    if (typeof record.fontFamilyName === 'string' && gone.has(record.fontFamilyName.toLowerCase())) return false
    return !(Array.isArray(record.postscriptNames) && record.postscriptNames.some(name =>
      typeof name === 'string' && gone.has(name.toLowerCase())))
  })
  if (next.length === entries.length) return
  if (next.length) containers!.nonEmbeddedFontReferences = next
  else delete containers!.nonEmbeddedFontReferences
}
/** Keep a linked shared text style in sync with a confirmed replacement or
 * source-font match. resolve_node derives the effective layer fontId from the
 * shared definition, so updating only the node snapshot would be overwritten. */
export function applySharedTextStyleFont(doc: DesignDocument, styleId: string, fontId: string): boolean {
  const style = doc.designSystem?.styles?.[styleId]
  if (!style || style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) return false
  const value = style.value as Record<string, unknown>
  const current = typeof value.fontId === 'string' ? value.fontId : 'default'
  let changed = current !== fontId
  if (changed) {
    value.fontId = fontId
    delete value.variations
  }
  const fidelity = doc.designSystem?.sketchContainers?.sharedStyleFidelity as
    | Record<string, { model?: { value?: unknown } }>
    | undefined
  const modelValue = fidelity?.[styleId]?.model?.value
  if (modelValue && typeof modelValue === 'object' && !Array.isArray(modelValue)) {
    const record = modelValue as Record<string, unknown>
    if (record.fontId !== fontId) {
      record.fontId = fontId
      delete record.variations
      changed = true
    }
  }
  return changed
}
function assertFont(doc: DesignDocument, id: string) {
  if (id !== 'default' && !Object.hasOwn(doc.fonts || {}, id)) throw Error('字体资源不存在，请重新选择')
}

export function withFontResource(fonts: DesignDocument['fonts'], id: string, resource: FontResource) {
  const existing = fonts && Object.hasOwn(fonts, id) ? fonts[id] : undefined
  if (existing && (existing.data !== resource.data || (existing.index || 0) !== (resource.index || 0)))
    throw Error('字体标识冲突，原字体已保留')
  if (fonts && existing?.family === resource.family && existing.postscript === resource.postscript) return fonts
  if (!existing && Object.keys(fonts ?? {}).length >= resourceLimits().maxDocumentFonts) throw Error(`字体资源超过 ${resourceLimits().maxDocumentFonts} 项`)
  return { ...fonts, [id]: resource }
}

function resolveWholeLayerSourceFonts(doc: DesignDocument, node: DesignNode) {
  const source = sourceFonts(doc, node)
  const names = Object.values(source.runs ?? {})
  if (source.style) names.push(source.style)
  return resolveSourceFonts(doc, node, source, names)
}

export type FontEditResult = { status: 'committed' | 'unchanged' | 'blocked' | 'rejected'; changedNodes: number; changedReferences: number; visitedNodes: number; visitedRuns: number; skippedLocked: number; skippedLinked: number; inherited: number; message: string }
const emptyResult = (message: string): FontEditResult => ({ status: 'blocked', changedNodes: 0, changedReferences: 0, visitedNodes: 0, visitedRuns: 0, skippedLocked: 0, skippedLinked: 0, inherited: 0, message })

function variableReferencesFontId(
  system: DesignDocument['designSystem'],
  variableId: string | undefined,
  fontId: string,
  visited = new Set<string>(),
): boolean {
  if (!system || !variableId || visited.has(variableId)) return false
  visited.add(variableId)
  const variable = system.variables?.[variableId]
  if (!variable || variable.kind !== 'string') return false
  const checkValue = (value: unknown): boolean => {
    if (value === fontId) return true
    if (value && typeof value === 'object' && !Array.isArray(value) && 'alias' in value) {
      const alias = (value as { alias?: unknown }).alias
      return typeof alias === 'string' && variableReferencesFontId(system, alias, fontId, visited)
    }
    return false
  }
  for (const value of Object.values(variable.values ?? {})) {
    if (checkValue(value)) return true
  }
  for (const collection of Object.values(system.collections ?? {})) {
    const overrides = collection?.overrides?.[variableId]
    if (!overrides) continue
    for (const value of Object.values(overrides)) {
      if (checkValue(value)) return true
    }
  }
  return false
}

export function isFontReferencedInDocument(doc: DesignDocument, fontId: string): boolean {
  const system = doc.designSystem
  for (const node of Object.values(doc.nodes)) {
    if (node.textStyle?.fontId === fontId) return true
    if (node.textStyle?.fallbacks?.includes(fontId)) return true
    if (node.textRuns?.some(run => run.fontId === fontId)) return true
    if (variableReferencesFontId(system, node.bindings?.['textStyle.fontId'], fontId)) return true
    if (node.instance?.overrides) {
      for (const override of Object.values(node.instance.overrides)) {
        const ts = override.textStyle as { fontId?: string; fallbacks?: string[] } | undefined
        if (ts?.fontId === fontId || ts?.fallbacks?.includes(fontId)) return true
        const runs = Array.isArray(override.textRuns) ? (override.textRuns as Array<{ fontId?: string }>) : undefined
        if (runs?.some(run => run?.fontId === fontId)) return true
        const ovBindings = override.bindings as Record<string, string> | undefined
        if (variableReferencesFontId(system, ovBindings?.['textStyle.fontId'], fontId)) return true
      }
    }
  }
  for (const style of Object.values(system?.styles ?? {})) {
    if (style.kind !== 'text' || !style.value || typeof style.value !== 'object') continue
    const ts = style.value as { fontId?: string; fallbacks?: string[] }
    if (ts.fontId === fontId) return true
    if (Array.isArray(ts.fallbacks) && ts.fallbacks.includes(fontId)) return true
    if (
      variableReferencesFontId(system, style.bindings?.['textStyle.fontId'], fontId) ||
      variableReferencesFontId(system, style.bindings?.fontId, fontId)
    ) return true
  }
  const sourceLayouts = system?.sketchContainers?.textSourceLayouts as Record<string, { instances?: Record<string, { fontId?: string }> }> | undefined
  if (sourceLayouts) {
    for (const entry of Object.values(sourceLayouts)) {
      if (entry?.instances && Object.values(entry.instances).some(inst => inst?.fontId === fontId)) return true
    }
  }
  return false
}

function pruneReplacedBundledFonts(doc: DesignDocument, candidates: ReadonlySet<string>, keepId: string) {
  if (!doc.fonts || !candidates.size) return
  let next: DesignDocument['fonts'] | undefined
  for (const id of candidates) {
    if (id === keepId || !Object.hasOwn(doc.fonts, id)) continue
    if (isFontReferencedInDocument(doc, id)) continue
    next ??= { ...doc.fonts }
    delete next[id]
  }
  if (next) doc.fonts = Object.keys(next).length ? next : undefined
}

/** Whole-layer application intentionally clears only run font overrides. */
export function applySelectionFont(editor: Editor, ids: readonly string[], fontId: string, options: FontEditOptions = {}, resource?: FontResource): FontEditResult {
  if (!commitPendingEdits(editor)) return emptyResult(editor.state.message)
  const bundledCjk = resource ? bundledCjkFaceById(fontId) : undefined
  const isBundled = (id: string) => isBundledTypeface(id) || isBundledCjkTypeface(id)
  const targets = fontTargets(editor.state.doc, { kind: 'selection', ids }, options)
  if (targets.skippedLinked) { editor.notify('所选文字引用共享样式；请先勾选「转为本地文字样式」', { key: 'sharedFontStyleNeedsLocalOverride' }); return emptyResult(editor.state.message) }
  if (!targets.targets.length) return emptyResult('请选择文字图层')
  let changedNodes = 0, changedReferences = 0, visitedRuns = 0
  const change = editor.change('应用所选文字字体', doc => {
    const replacedBundled = new Set<string>()
    for (const { id } of targets.targets) {
      const n = doc.nodes[id]
      if (n.textStyle?.fontId && isBundled(n.textStyle.fontId)) replacedBundled.add(n.textStyle.fontId)
      for (const run of n.textRuns || []) {
        if (run.fontId && isBundled(run.fontId)) replacedBundled.add(run.fontId)
      }
    }
    if (options.extraResources) {
      for (const item of options.extraResources) {
        doc.fonts = withFontResource(doc.fonts, item.id, item.resource)
      }
    }
    if (resource && !bundledCjk) doc.fonts = withFontResource(doc.fonts, fontId, resource)
    if (options.extraSourceMatches?.size) matchSourceFontsInDocument(doc, options.extraSourceMatches)
    else if (options.matchSourceFonts && resource?.postscript) matchSourceFontsInDocument(doc, new Map([[resource.postscript, { id: fontId, resource }]]))
    for (const { id } of targets.targets) {
      const n = doc.nodes[id]
      visitedRuns += n.textRuns?.length || 0
      const resolvedSource = fontId === 'default' && resolveWholeLayerSourceFonts(doc, n) > 0
      const nextWeight = options.weight
      const nextItalic = options.italic
      const weightChanged = nextWeight !== undefined && ((n.textStyle?.weight ?? 400) !== nextWeight || !!n.textRuns?.some(run => run.weight !== undefined))
      const italicChanged = nextItalic !== undefined &&
        ((n.textStyle?.italic ?? false) !== nextItalic || !!n.textRuns?.some(run => run.italic !== undefined))
      const previousFontId = n.textStyle?.fontId ?? 'default'
      const fontChanged = previousFontId !== fontId || resolvedSource || !!n.textRuns?.some(run => run.fontId !== undefined)
      if (!fontChanged && !weightChanged && !italicChanged && !(options.detachSharedStyle && n.styleRefs?.textStyle)) continue
      changedNodes++; changedReferences++
      if (options.detachSharedStyle) detachTextStyle(n)
      else if (n.styleRefs?.textStyle &&
        (options.allowSharedOverride ?? interfacePreference.getSnapshot().uiMode === 'sketch')) {
        n.sketchTextStyleOverridden = true
        if (doc.schemaVersion < 26) doc.schemaVersion = 26
      }
      const unbindPaths: string[] = []
      if (previousFontId !== fontId || resolvedSource) unbindPaths.push('textStyle.fontId')
      if (weightChanged) unbindPaths.push('textStyle.weight')
      unbindNodeProperties(n, unbindPaths)
      if (n.textStyle) {
        n.textStyle.fontId = fontId
        if (previousFontId !== fontId) delete n.textStyle.variations
        if (nextWeight !== undefined) n.textStyle.weight = nextWeight
        if (nextItalic !== undefined) n.textStyle.italic = nextItalic
      } else {
        n.textStyle = { ...defaultTextStyle(), fontId,
          ...(nextWeight !== undefined ? { weight: nextWeight } : {}),
          ...(nextItalic !== undefined ? { italic: nextItalic } : {}) }
      }
      for (const run of n.textRuns || []) {
        delete run.fontId
        delete run.variations
        if (nextWeight !== undefined) delete run.weight
        // The chosen face carries the italic style; a stale per-run italic
        // flag would keep synthetic italic after picking Regular.
        if (nextItalic !== undefined) delete run.italic
      }
    }
    pruneReplacedBundledFonts(doc, replacedBundled, fontId)
    {
      const embeddedNames: (string | undefined)[] = [resource?.postscript, resource?.family, fontId]
      for (const item of options.extraResources ?? []) embeddedNames.push(item.resource.postscript, item.resource.family, item.id)
      for (const id of [fontId, ...(options.extraResources ?? []).map(item => item.id)]) {
        const font = doc.fonts?.[id]
        if (font) embeddedNames.push(font.postscript, font.family)
      }
      pruneNonEmbeddedFontReferences(doc, embeddedNames)
    }
    if (resource && bundledCjk) {
      // Test the final referenced resources after replacing the previous face.
      const otherFonts = { ...doc.fonts }
      delete otherFonts[fontId]
      if (!documentFontBudgetAllows(otherFonts, bundledCjk))
        throw Error('文档字体预算不足，无法加入内置 CJK 字体')
      doc.fonts = withFontResource(doc.fonts, fontId, resource)
    }
    assertFont(doc, fontId)
  }, undefined, targets.targets.map(target => target.id))
  return { ...targets, status: change?.status === 'rejected' ? 'rejected' : change?.status === 'committed' ? 'committed' : 'unchanged', changedNodes, changedReferences, visitedRuns,
    message: change?.status === 'rejected' ? change.message : `已应用 ${changedNodes} 个文字图层` }
}

/** Replace references, never flatten mixed runs or change weight, size, colors or fallback order. */
export function replaceFontReferences(editor: Editor, scope: FontScope, from: string, to: string, options: FontEditOptions = {}): FontEditResult {
  if (!commitPendingEdits(editor)) return emptyResult(editor.state.message)
  const targets = fontTargets(editor.state.doc, scope, options)
  let changedNodes = 0, changedReferences = 0, visitedRuns = 0
  if (from === to) return { ...emptyResult('原字体与目标字体相同'), ...targets, status: 'unchanged' }
  const change = editor.change('批量替换文字字体', doc => {
    assertFont(doc, from); assertFont(doc, to)
    const detachedStyles = new Set<string>()
    for (const target of targets.targets) {
      const n = doc.nodes[target.id], base = n.textStyle?.fontId ?? 'default'
      let changed = 0
      const changesBaseFace = target.style && base === from
      if (changesBaseFace) {
        unbindNodeProperties(n, ['textStyle.fontId'])
        if (n.textStyle) {
          n.textStyle.fontId = to
          delete n.textStyle.variations
        } else n.textStyle = { ...defaultTextStyle(), fontId: to }
        changed++
      }
      if (target.style && options.includeFallbacks && n.textStyle?.fallbacks.includes(from)) {
        n.textStyle.fallbacks = n.textStyle.fallbacks.map(id => id === from ? to : id); changed++
      }
      if (target.runs) for (const run of n.textRuns || []) {
        visitedRuns++
        if (run.fontId === from) {
          run.fontId = to
          delete run.variations
          changed++
        } else if (changesBaseFace && run.fontId === undefined) {
          delete run.variations
        }
      }
      if (changed) {
        if (options.detachSharedStyle) {
          if (n.styleRefs?.textStyle) detachedStyles.add(n.styleRefs.textStyle)
          detachTextStyle(n)
        }
        else if (n.styleRefs?.textStyle &&
          (options.allowSharedOverride ?? interfacePreference.getSnapshot().uiMode === 'sketch')) {
          n.sketchTextStyleOverridden = true
          if (doc.schemaVersion < 26) doc.schemaVersion = 26
        }
        changedNodes++; changedReferences += changed
      }
    }
    if (scope.kind === 'document') {
      for (const [styleId, style] of Object.entries(doc.designSystem?.styles ?? {})) {
        if (detachedStyles.has(styleId) || isForeignSharedStyle(doc, styleId) || style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
        const value = style.value as { fontId?: string; fallbacks?: string[]; variations?: unknown }
        let changed = false
        if (value.fontId === from) {
          value.fontId = to
          delete value.variations
          applySharedTextStyleFont(doc, styleId, to)
          changed = true
        }
        if (options.includeFallbacks && Array.isArray(value.fallbacks) && value.fallbacks.includes(from)) {
          value.fallbacks = value.fallbacks.map(id => id === from ? to : id)
          changed = true
        }
        if (changed) changedReferences++
      }
    }
    if (scope.kind === 'document' && !detachedStyles.size) {
      // Detachment retains the shared style's original font identity, so its
      // global Sketch font declarations must not be pruned. A selection replacement can leave other layers using the original
      // installed font declaration, so prune global Sketch metadata only for
      // document-wide replacements.
      pruneNonEmbeddedFontReferences(doc, [from, to, doc.fonts?.[from]?.postscript, doc.fonts?.[from]?.family,
        doc.fonts?.[to]?.postscript, doc.fonts?.[to]?.family])
    }
  }, undefined, targets.targets.map(target => target.id))
  const skipped = targets.skippedLocked + targets.skippedLinked
  return { ...targets, status: change?.status === 'rejected' ? 'rejected' : change?.status === 'committed' ? 'committed' : 'unchanged', changedNodes, changedReferences, visitedRuns,
    message: change?.status === 'rejected' ? change.message : `已替换 ${changedReferences} 处引用（${changedNodes} 个文字图层）${skipped ? `；跳过 ${targets.skippedLocked} 个锁定、${targets.skippedLinked} 个共享样式图层` : ''}` }
}

/** Match source identities only on authored fields and existing instance overrides. */
export function matchSourceFontsInDocument(doc: DesignDocument, matches: Map<string, { id: string; resource: FontResource }>) {
  const targets = fontTargets(doc, { kind: 'document' }, { detachSharedStyle: true })
  let changed = 0, deferredInherited = 0
  const resolvedNames = new Set<string>()
  const install = (match: { id: string; resource: FontResource }) => {
    doc.fonts = withFontResource(doc.fonts, match.id, match.resource)
    changed++
  }
  for (const target of targets.targets) {
    const n = doc.nodes[target.id], source = sourceFonts(doc, n), original = n.textStyle?.fontId ?? 'default'
    const explicit = explicitWeightSlots(doc, n)
    if (target.runs) for (const [index, name] of Object.entries(source.runs || {})) {
      const run = n.textRuns?.[Number(index)], match = lookupMatchedFont(matches, name, source.runDigests?.[index])
      if (run && match && (run.fontId ?? original) === 'default') {
        install(match); run.fontId = match.id
        resolvedNames.add(name)
        if (run.weight === undefined && !hasExplicitRunWeight(explicit, run)) {
          const weight = namedInstanceWeight(match.resource, name)
          if (weight !== undefined) run.weight = weight
        }
      }
    }
    const styleName = source.style
    const match = styleName ? lookupMatchedFont(matches, styleName, source.digest) : undefined
    if (target.style && match && original === 'default') {
      // A style-only instance override cannot author inherited run fields. If
      // changing its base would retarget another source face, leave the base
      // unmatched as well rather than creating a new textRuns override.
      if (!target.runs && Object.entries(source.runs || {}).some(([index, name]) => {
        const run = n.textRuns?.[Number(index)]
        return run && typeof name === 'string' && run.fontId === undefined
      })) { deferredInherited++; continue }
      // Inherited run fields remain owned by their component master.
      if (target.runs) preserveUnmatchedSourceRuns(n, source)
      install(match)
      if (styleName) resolvedNames.add(styleName)
      const currentWeight = n.textStyle?.weight ?? 400
      const weight = !explicit.layer && currentWeight === 400 ? namedInstanceWeight(match.resource, styleName) : undefined
      if (n.textStyle) {
        n.textStyle.fontId = match.id
        if (weight !== undefined) n.textStyle.weight = weight
      } else n.textStyle = { ...defaultTextStyle(), fontId: match.id, ...(weight !== undefined ? { weight } : {}) }
      if (n.styleRefs?.textStyle && !isForeignSharedStyle(doc, n.styleRefs.textStyle)) applySharedTextStyleFont(doc, n.styleRefs.textStyle, match.id)
    }
  }
  for (const [styleId, style] of Object.entries(doc.designSystem?.styles ?? {})) {
    if (isForeignSharedStyle(doc, styleId) || style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
    const value = style.value as { fontId?: unknown; weight?: number; variations?: unknown }
    if ((typeof value.fontId === 'string' ? value.fontId : 'default') !== 'default') continue
    const { name, source } = sharedTextStyleFontSource(doc, styleId)
    if (!name) continue
    const match = lookupMatchedFont(matches, name, source.digest)
    if (!match) continue
    install(match)
    applySharedTextStyleFont(doc, styleId, match.id)
    resolvedNames.add(name)
    const weight = namedInstanceWeight(match.resource, name)
    if (weight !== undefined && (value.weight ?? 400) === 400) value.weight = weight
    changed++
  }
  const stillUnmatched = new Set(unmatchedEditableSourceFontRequests(doc).map(request => request.name))
  pruneNonEmbeddedFontReferences(doc, [
    ...[...resolvedNames].filter(name => !stillUnmatched.has(name)),
    ...[...matches.values()].flatMap(match => [match.id, match.resource.postscript, match.resource.family]),
  ])
  return { ...targets, changed, deferredInherited }
}

export type DocumentFontAuditEntry = {
  key: string
  fontId: string | null
  family: string
  postscript?: string
  status: 'embedded' | 'builtin' | 'installed' | 'missing'
  /** Installed local source-face name for an unembedded reference. */
  sourceName?: string
  embedded: boolean
  unused: boolean
  layerCount: number
  styleCount: number
  weights: number[]
  byteSize: number
}

export type DocumentFontAudit = {
  entries: DocumentFontAuditEntry[]
  totalEmbeddedCount: number
  totalEmbeddedBytes: number
  unusedEmbeddedIds: string[]
  unusedEmbeddedBytes: number
  missingCount: number
}

export function base64DecodedByteLength(base64: string): number {
  if (!base64) return 0
  const cleaned = base64.replace(/\s+/g, '')
  const len = cleaned.length
  if (!len) return 0
  const padding = cleaned.endsWith('==') ? 2 : cleaned.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((len * 3) / 4) - padding)
}

export function formatFontByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

/** Complete read-only audit of all fonts used or embedded in a document:
 * embedded binaries (with decoded byte size & reference count), built-in font usage,
 * and missing/unmatched source fonts. */
export function auditDocumentFonts(doc: DesignDocument, localFonts: readonly FontFaceInfo[] = []): DocumentFontAudit {
  const layerUsage = new Map<string, Set<string>>()
  const weightUsage = new Map<string, Set<number>>()
  const styleUsage = new Map<string, number>()

  const noteLayer = (fontId: string, nodeId: string, weight?: number) => {
    let nodes = layerUsage.get(fontId)
    if (!nodes) {
      nodes = new Set()
      layerUsage.set(fontId, nodes)
    }
    nodes.add(nodeId)
    if (typeof weight === 'number' && Number.isFinite(weight)) {
      let weights = weightUsage.get(fontId)
      if (!weights) {
        weights = new Set()
        weightUsage.set(fontId, weights)
      }
      weights.add(Math.round(weight))
    }
  }

  for (const layer of Object.values(doc.nodes)) {
    if (layer.kind === 'text') {
      const baseId = layer.textStyle?.fontId ?? 'default'
      const baseWeight = layer.textStyle?.weight ?? 400
      noteLayer(baseId, layer.id, baseWeight)
      for (const fb of layer.textStyle?.fallbacks ?? []) noteLayer(fb, layer.id, baseWeight)
      for (const run of layer.textRuns ?? []) {
        const runFont = run.fontId ?? baseId
        noteLayer(runFont, layer.id, run.weight ?? baseWeight)
      }
    }
    if (layer.instance?.overrides) {
      for (const override of Object.values(layer.instance.overrides)) {
        const ts = override.textStyle as { fontId?: string; fallbacks?: string[]; weight?: number } | undefined
        if (ts?.fontId) noteLayer(ts.fontId, layer.id, ts.weight)
        if (Array.isArray(ts?.fallbacks)) {
          for (const fb of ts.fallbacks) noteLayer(fb, layer.id, ts.weight)
        }
        const runs = Array.isArray(override.textRuns)
          ? (override.textRuns as Array<{ fontId?: string; weight?: number }>)
          : undefined
        if (runs) {
          for (const run of runs) {
            if (run?.fontId) noteLayer(run.fontId, layer.id, run.weight)
          }
        }
      }
    }
  }

  for (const style of Object.values(doc.designSystem?.styles ?? {})) {
    if (style.kind !== 'text' || !style.value || typeof style.value !== 'object') continue
    const ts = style.value as { fontId?: string; fallbacks?: string[]; weight?: number }
    if (ts.fontId) {
      styleUsage.set(ts.fontId, (styleUsage.get(ts.fontId) ?? 0) + 1)
      if (typeof ts.weight === 'number') {
        const set = weightUsage.get(ts.fontId) ?? new Set<number>()
        set.add(Math.round(ts.weight))
        weightUsage.set(ts.fontId, set)
      }
    }
    if (Array.isArray(ts.fallbacks)) {
      for (const fb of ts.fallbacks) styleUsage.set(fb, (styleUsage.get(fb) ?? 0) + 1)
    }
  }

  const entries: DocumentFontAuditEntry[] = []
  let totalEmbeddedCount = 0
  let totalEmbeddedBytes = 0
  const unusedEmbeddedIds: string[] = []
  let unusedEmbeddedBytes = 0

  for (const [id, font] of Object.entries(doc.fonts ?? {})) {
    const byteSize = base64DecodedByteLength(font.data)
    const layerCount = layerUsage.get(id)?.size ?? 0
    const styleCount = styleUsage.get(id) ?? 0
    const referenced = layerCount > 0 || styleCount > 0 || isFontReferencedInDocument(doc, id)
    totalEmbeddedCount += 1
    totalEmbeddedBytes += byteSize
    if (!referenced) {
      unusedEmbeddedIds.push(id)
      unusedEmbeddedBytes += byteSize
    }
    entries.push({
      key: `embedded:${id}`,
      fontId: id,
      family: font.family,
      postscript: font.postscript,
      status: 'embedded',
      embedded: true,
      unused: !referenced,
      layerCount,
      styleCount,
      weights: [...(weightUsage.get(id) ?? [])].sort((a, b) => a - b),
      byteSize,
    })
  }

  const defaultLayers = layerUsage.get('default')?.size ?? 0
  const defaultStyles = styleUsage.get('default') ?? 0
  if (defaultLayers > 0 || defaultStyles > 0) {
    entries.push({
      key: 'builtin:default',
      fontId: 'default',
      family: DEFAULT_FONT_FAMILY,
      status: 'builtin',
      embedded: false,
      unused: false,
      layerCount: defaultLayers,
      styleCount: defaultStyles,
      weights: [...(weightUsage.get('default') ?? [])].sort((a, b) => a - b),
      byteSize: 0,
    })
  }

  const editableTargetIds = new Set(fontTargets(doc, { kind: 'document' }, { detachSharedStyle: true }).targets.map(target => target.id))

  // Installed local faces referenced by source names but not embedded yet.
  // They remain local references until the user explicitly embeds bytes.
  const installedRows = localFonts.length
    ? unmatchedEditableSourceFontUsage(doc).filter(row =>
        row.digestReferences === 0 && !!resolveListedFace(row.name, localFonts))
    : []
  if (installedRows.length) {
    const installedNameSet = new Set(installedRows.map(row => row.name))
    const installedLayers = new Map<string, Set<string>>()
    const installedWeights = new Map<string, Set<number>>()
    const installedStyles = new Map<string, number>()
    const noteInstalled = (name: string, layerId: string, weight?: number) => {
      const layers = installedLayers.get(name) ?? new Set<string>()
      layers.add(layerId)
      installedLayers.set(name, layers)
      if (typeof weight === 'number' && Number.isFinite(weight)) {
        const weights = installedWeights.get(name) ?? new Set<number>()
        weights.add(Math.round(weight))
        installedWeights.set(name, weights)
      }
    }
    for (const layer of Object.values(doc.nodes)) {
      if (layer.kind !== 'text' || !editableTargetIds.has(layer.id)) continue
      const src = sourceFonts(doc, layer)
      const baseId = layer.textStyle?.fontId ?? 'default'
      const baseWeight = layer.textStyle?.weight ?? 400
      if (typeof src.style === 'string' && baseId === 'default' && installedNameSet.has(src.style)) {
        noteInstalled(src.style, layer.id, baseWeight)
      }
      for (const [index, name] of Object.entries(src.runs ?? {})) {
        const run = layer.textRuns?.[Number(index)]
        if (run && typeof name === 'string' && (run.fontId ?? baseId) === 'default' && installedNameSet.has(name)) {
          noteInstalled(name, layer.id, run.weight ?? baseWeight)
        }
      }
    }
    for (const styleId of Object.keys(doc.designSystem?.styles ?? {})) {
      if (isForeignSharedStyle(doc, styleId)) continue
      const style = doc.designSystem?.styles?.[styleId]
      if (!style || style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
      const { name } = sharedTextStyleFontSource(doc, styleId)
      if (!name || !installedNameSet.has(name)) continue
      installedStyles.set(name, (installedStyles.get(name) ?? 0) + 1)
      const weight = (style.value as { weight?: unknown }).weight
      if (typeof weight === 'number' && Number.isFinite(weight)) {
        const weights = installedWeights.get(name) ?? new Set<number>()
        weights.add(Math.round(weight))
        installedWeights.set(name, weights)
      }
    }
    for (const row of installedRows) {
      const face = resolveListedFace(row.name, localFonts)
      entries.push({
        key: `installed:${row.name}`,
        fontId: null,
        family: row.name,
        postscript: face?.postscript ?? row.name,
        sourceName: row.name,
        status: 'installed',
        embedded: false,
        unused: false,
        layerCount: installedLayers.get(row.name)?.size ?? 0,
        styleCount: installedStyles.get(row.name) ?? 0,
        weights: [...(installedWeights.get(row.name) ?? [])].sort((a, b) => a - b),
        byteSize: 0,
      })
    }
  }

  const missingNames = missingEditableSourceFontUsage(doc, localFonts).map(row => row.name)
  const missingNameSet = new Set(missingNames)
  const sourceLayerCounts = new Map<string, Set<string>>()
  const sourceStyleCounts = new Map<string, number>()
  const sourceWeights = new Map<string, Set<number>>()
  for (const layer of Object.values(doc.nodes)) {
    if (layer.kind !== 'text' || !editableTargetIds.has(layer.id)) continue
    const src = sourceFonts(doc, layer)
    const baseId = layer.textStyle?.fontId ?? 'default'
    const baseWeight = layer.textStyle?.weight ?? 400
    const trackSource = (name: string, digest: string | undefined, weight: number) => {
      if (!(missingNameSet.has(name) && sourceFontNameMissing(name, digest, localFonts))) return
      const set = sourceLayerCounts.get(name) ?? new Set<string>()
      set.add(layer.id)
      sourceLayerCounts.set(name, set)
      const wSet = sourceWeights.get(name) ?? new Set<number>()
      wSet.add(Math.round(weight))
      sourceWeights.set(name, wSet)
    }
    if (typeof src.style === 'string' && baseId === 'default' && !sourceNameResolved(src, src.style))
      trackSource(src.style, src.digest, baseWeight)
    for (const [index, name] of Object.entries(src.runs ?? {})) {
      const run = layer.textRuns?.[Number(index)]
      if (run && typeof name === 'string' && (run.fontId ?? baseId) === 'default' && !sourceNameResolved(src, name))
        trackSource(name, src.runDigests?.[index], run.weight ?? baseWeight)
    }
  }
  for (const [styleId, style] of Object.entries(doc.designSystem?.styles ?? {})) {
    if (isForeignSharedStyle(doc, styleId)) continue
    if (!style || style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
    const value = style.value as { fontId?: unknown; weight?: unknown }
    if ((typeof value.fontId === 'string' ? value.fontId : 'default') !== 'default') continue
    const { name, source } = sharedTextStyleFontSource(doc, styleId)
    if (!name || sourceNameResolved(source, name)) continue
    if (!(missingNameSet.has(name) && sourceFontNameMissing(name, source.digest, localFonts))) continue
    sourceStyleCounts.set(name, (sourceStyleCounts.get(name) ?? 0) + 1)
    if (typeof value.weight === 'number' && Number.isFinite(value.weight)) {
      const wSet = sourceWeights.get(name) ?? new Set<number>()
      wSet.add(Math.round(value.weight))
      sourceWeights.set(name, wSet)
    }
  }
  for (const name of missingNames) {
    entries.push({
      key: `missing:${name}`,
      fontId: null,
      family: name,
      status: 'missing',
      embedded: false,
      unused: false,
      layerCount: sourceLayerCounts.get(name)?.size ?? 0,
      styleCount: sourceStyleCounts.get(name) ?? 0,
      weights: [...(sourceWeights.get(name) ?? [])].sort((a, b) => a - b),
      byteSize: 0,
    })
  }

  return {
    entries,
    totalEmbeddedCount,
    totalEmbeddedBytes,
    unusedEmbeddedIds,
    unusedEmbeddedBytes,
    missingCount: missingNames.length,
  }
}

export type EmbeddedFontPruneResult = {
  status: 'committed' | 'unchanged' | 'blocked' | 'rejected'
  removedCount: number
  embeddedCount?: number
  freedBytes: number
  reassignedLayers: number
  message: string
}

function isFontReferencedByProtectedAsset(doc: DesignDocument, fontId: string): boolean {
  const system = doc.designSystem
  const protectedScope = createProtectedNodeScope(doc)
  for (const layer of Object.values(doc.nodes)) {
    if (protectedNodeReason(doc, layer.id, protectedScope) === null) continue
    if (layer.textStyle?.fontId === fontId) return true
    if (layer.textStyle?.fallbacks?.includes(fontId)) return true
    if (layer.textRuns?.some(run => run.fontId === fontId)) return true
    if (variableReferencesFontId(system, layer.bindings?.['textStyle.fontId'], fontId)) return true
    if (layer.instance?.overrides) {
      for (const override of Object.values(layer.instance.overrides)) {
        const ts = override.textStyle as { fontId?: string; fallbacks?: string[] } | undefined
        if (ts?.fontId === fontId || ts?.fallbacks?.includes(fontId)) return true
        const runs = Array.isArray(override.textRuns) ? (override.textRuns as Array<{ fontId?: string }>) : undefined
        if (runs?.some(run => run?.fontId === fontId)) return true
        const ovBindings = override.bindings as Record<string, string> | undefined
        if (variableReferencesFontId(system, ovBindings?.['textStyle.fontId'], fontId)) return true
      }
    }
  }
  for (const [styleId, style] of Object.entries(system?.styles ?? {})) {
    if (!isForeignSharedStyle(doc, styleId)) continue
    if (style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
    const ts = style.value as { fontId?: string; fallbacks?: string[] }
    if (ts.fontId === fontId || (Array.isArray(ts.fallbacks) && ts.fallbacks.includes(fontId))) return true
    const fidelity = (system?.sketchContainers?.sharedStyleFidelity as
      Record<string, { model?: { value?: unknown } }> | undefined)?.[styleId]?.model?.value
    const fidelityValue = fidelity && typeof fidelity === 'object' && !Array.isArray(fidelity)
      ? fidelity as { fontId?: string; fallbacks?: string[] }
      : undefined
    if (fidelityValue?.fontId === fontId || (Array.isArray(fidelityValue?.fallbacks) && fidelityValue.fallbacks.includes(fontId))) return true
    if (
      variableReferencesFontId(system, style.bindings?.['textStyle.fontId'], fontId) ||
      variableReferencesFontId(system, style.bindings?.fontId, fontId)
    ) return true
  }
  return false
}

/** Atomically prune all unreferenced embedded font binaries from doc.fonts in one undo step. */
export function pruneUnusedEmbeddedFonts(editor: Editor): EmbeddedFontPruneResult {
  if (!commitPendingEdits(editor)) {
    return { status: 'blocked', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: editor.state.message }
  }
  const audit = auditDocumentFonts(editor.state.doc)
  if (!audit.unusedEmbeddedIds.length) {
    return { status: 'unchanged', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: '没有未使用的嵌入字体' }
  }
  const targets = new Set(audit.unusedEmbeddedIds)
  const freedBytes = audit.unusedEmbeddedBytes
  const result = editor.change('清理未使用的嵌入字体', doc => {
    if (!doc.fonts) return
    const next = { ...doc.fonts }
    for (const id of targets) delete next[id]
    doc.fonts = Object.keys(next).length ? next : undefined
  })
  return {
    status: result.status === 'committed' ? 'committed' : result.status === 'rejected' ? 'rejected' : 'unchanged',
    removedCount: result.status === 'committed' ? targets.size : 0,
    freedBytes: result.status === 'committed' ? freedBytes : 0,
    reassignedLayers: 0,
    message:
      result.status === 'rejected'
        ? result.message
        : `已清理 ${targets.size} 个未使用的嵌入字体（释放 ${formatFontByteSize(freedBytes)}）`,
  }
}

function ensureDesignSystem(doc: DesignDocument) {
  return doc.designSystem ??= { collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {} }
}

function addInstalledFontReference(doc: DesignDocument, family: string, primary: string) {
  const system = ensureDesignSystem(doc)
  const containers = system.sketchContainers ??= {}
  const current = Array.isArray(containers.nonEmbeddedFontReferences)
    ? containers.nonEmbeddedFontReferences as unknown[]
    : []
  const familyKey = family.toLowerCase()
  const names = [primary || family].filter(Boolean)
  const present = current.some(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const record = entry as { fontFamilyName?: unknown; postscriptNames?: unknown }
    if (typeof record.fontFamilyName === 'string' && record.fontFamilyName.toLowerCase() === familyKey) return true
    return Array.isArray(record.postscriptNames) && record.postscriptNames.some(name =>
      typeof name === 'string' && names.some(candidate => candidate.toLowerCase() === name.toLowerCase()))
  })
  if (present) return
  current.push({ _class: 'fontReference', fontFamilyName: family, postscriptNames: names })
  containers.nonEmbeddedFontReferences = current
}

function clearResolvedSourceNames(source: {
  style?: string
  runs?: Record<string, string>
  resolved?: string[]
  digest?: string
  runDigests?: Record<string, string>
}, reverted: ReadonlySet<string>) {
  const activeNames = new Set<string>()
  if (source.style) activeNames.add(source.style)
  for (const name of Object.values(source.runs ?? {})) if (name) activeNames.add(name)
  if (source.resolved) {
    const resolved = source.resolved.filter(name => activeNames.has(name) && !reverted.has(name))
    if (resolved.length) source.resolved = resolved
    else delete source.resolved
  }
  if (source.runDigests) {
    const digests = Object.fromEntries(Object.entries(source.runDigests).filter(([index]) => source.runs?.[index]))
    if (Object.keys(digests).length) source.runDigests = digests
    else delete source.runDigests
  }
}

/** Remove only the embedded bytes of a document font. Text keeps a local
 * installed-font reference (source metadata + Sketch fontReference) instead
 * of resetting to the default typeface. */
export function unembedFont(editor: Editor, fontId: string): EmbeddedFontPruneResult {
  if (!commitPendingEdits(editor)) {
    return { status: 'blocked', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: editor.state.message }
  }
  const fonts = editor.state.doc.fonts
  const existing = fonts && Object.hasOwn(fonts, fontId) ? fonts[fontId] : undefined
  if (!existing) {
    return { status: 'unchanged', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: '嵌入字体不存在' }
  }
  if (isFontReferencedByProtectedAsset(editor.state.doc, fontId)) {
    return { status: 'blocked', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: '外部只读库正在引用该嵌入字体，无法取消嵌入' }
  }
  const freedBytes = base64DecodedByteLength(existing.data)
  const primary = (existing.postscript?.trim() || existing.family?.trim() || fontId).slice(0, 512)
  const family = (existing.family?.trim() || primary).slice(0, 512)
  let reassignedLayers = 0
  const result = editor.change('取消嵌入字体', doc => {
    if (!doc.fonts || !Object.hasOwn(doc.fonts, fontId)) return
    const protectedScope = createProtectedNodeScope(doc)
    const system = ensureDesignSystem(doc)
    const records = system.fontSources ??= {}
    addInstalledFontReference(doc, family, primary)
    for (const layer of Object.values(doc.nodes)) {
      if (protectedNodeReason(doc, layer.id, protectedScope) !== null) continue
      const isHydratedCopy = !!layer.instanceOrigin
      let touched = false
      const boundFontRef = variableReferencesFontId(system, layer.bindings?.['textStyle.fontId'], fontId)
      const baseChanged = layer.textStyle?.fontId === fontId || boundFontRef
      const nextSource = isHydratedCopy
        ? {}
        : {
            ...(() => {
              const source = sourceFonts(doc, layer)
              return {
                ...(source.style ? { style: source.style } : {}),
                ...(source.runs ? { runs: { ...source.runs } } : {}),
                ...(source.resolved ? { resolved: [...source.resolved] } : {}),
                ...(source.digest ? { digest: source.digest } : {}),
                ...(source.runDigests ? { runDigests: { ...source.runDigests } } : {}),
              }
            })(),
          } as { style?: string; runs?: Record<string, string>; resolved?: string[]; digest?: string; runDigests?: Record<string, string> }
      const reverted = new Set<string>()
      if (baseChanged) {
        unbindNodeProperties(layer, ['textStyle.fontId'])
        if (layer.textStyle) {
          layer.textStyle.fontId = 'default'
          delete layer.textStyle.variations
        }
        if (!isHydratedCopy) {
          if (!nextSource.style) nextSource.style = primary
          reverted.add(nextSource.style ?? primary)
        }
        touched = true
      }
      if (layer.textStyle?.fallbacks?.includes(fontId)) {
        layer.textStyle.fallbacks = [...new Set(layer.textStyle.fallbacks.map(id => id === fontId ? 'default' : id))]
        touched = true
      }
      for (const [index, run] of (layer.textRuns ?? []).entries()) {
        if (run.fontId === fontId) {
          run.fontId = 'default'
          delete run.variations
          if (!isHydratedCopy) {
            nextSource.runs ??= {}
            nextSource.runs[String(index)] ||= primary
            reverted.add(nextSource.runs[String(index)])
          }
          touched = true
        } else if (baseChanged && run.fontId === undefined) {
          delete run.variations
        }
      }
      if (touched && !isHydratedCopy) {
        clearResolvedSourceNames(nextSource, reverted)
        if (nextSource.style || nextSource.runs || nextSource.resolved || nextSource.digest) {
          records[layer.id] = nextSource
        } else {
          delete records[layer.id]
        }
        const metadata = system.sketchContainers?.nodeMetadata as
          | Record<string, { bindings?: Record<string, unknown> }>
          | undefined
        const metadataEntry = metadata?.[layer.id]
        if (metadataEntry?.bindings && Object.hasOwn(metadataEntry.bindings, 'sketchSourceFonts')) {
          delete metadataEntry.bindings.sketchSourceFonts
        }
        reassignedLayers += 1
      }
      if (isHydratedCopy) continue
      if (layer.instance?.overrides) {
        let overrideSourceChanged = false
        const existingOverrideRecord = records[layer.id]
        const overrideSource = {
          ...(existingOverrideRecord?.style ? { style: existingOverrideRecord.style } : {}),
          ...(existingOverrideRecord?.runs ? { runs: { ...existingOverrideRecord.runs } } : {}),
          ...(existingOverrideRecord?.resolved ? { resolved: [...existingOverrideRecord.resolved] } : {}),
          ...(existingOverrideRecord?.digest ? { digest: existingOverrideRecord.digest } : {}),
          ...(existingOverrideRecord?.runDigests ? { runDigests: { ...existingOverrideRecord.runDigests } } : {}),
        } as { style?: string; runs?: Record<string, string>; resolved?: string[]; digest?: string; runDigests?: Record<string, string> }
        const overrideReverted = new Set<string>()
        for (const override of Object.values(layer.instance.overrides)) {
          const ts = override.textStyle as { fontId?: string; fallbacks?: string[]; variations?: unknown } | undefined
          const ovBindings = override.bindings && typeof override.bindings === 'object' && !Array.isArray(override.bindings)
            ? override.bindings as Record<string, string>
            : undefined
          const ovBoundRef = variableReferencesFontId(system, ovBindings?.['textStyle.fontId'], fontId)
          const ovBaseChanged = ts?.fontId === fontId || ovBoundRef
          if (ovBaseChanged) {
            if (ovBindings && Object.hasOwn(ovBindings, 'textStyle.fontId')) delete ovBindings['textStyle.fontId']
            if (ts) {
              ts.fontId = 'default'
              delete ts.variations
            }
            if (!overrideSource.style) overrideSource.style = primary
            overrideReverted.add(overrideSource.style ?? primary)
            overrideSourceChanged = true
          }
          if (Array.isArray(ts?.fallbacks) && ts.fallbacks.includes(fontId)) {
            ts.fallbacks = [...new Set(ts.fallbacks.map(id => id === fontId ? 'default' : id))]
          }
          const runs = Array.isArray(override.textRuns)
            ? (override.textRuns as Array<{ fontId?: string; variations?: unknown }>)
            : undefined
          if (runs) {
            for (const [index, run] of runs.entries()) {
              if (run?.fontId === fontId) {
                run.fontId = 'default'
                delete run.variations
                overrideSource.runs ??= {}
                overrideSource.runs[String(index)] ||= primary
                overrideReverted.add(overrideSource.runs[String(index)])
                overrideSourceChanged = true
              } else if (run && ovBaseChanged && run.fontId === undefined) {
                delete run.variations
              }
            }
          }
        }
        if (overrideSourceChanged) {
          clearResolvedSourceNames(overrideSource, overrideReverted)
          if (overrideSource.style || overrideSource.runs || overrideSource.resolved || overrideSource.digest) {
            records[layer.id] = overrideSource
          }
        }
      }
    }
    for (const [styleId, style] of Object.entries(system.styles)) {
      if (isForeignSharedStyle(doc, styleId)) continue
      if (style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
      const value = style.value as { fontId?: string; fallbacks?: string[]; variations?: unknown }
      const fidelity = (system.sketchContainers?.sharedStyleFidelity as
        Record<string, { model?: { value?: unknown } }> | undefined)?.[styleId]?.model?.value
      const fidelityValue = fidelity && typeof fidelity === 'object' && !Array.isArray(fidelity)
        ? fidelity as { fontId?: string; fallbacks?: string[]; variations?: unknown }
        : undefined
      let styleChanged = false
      const styleBoundRef =
        variableReferencesFontId(system, style.bindings?.['textStyle.fontId'], fontId) ||
        variableReferencesFontId(system, style.bindings?.fontId, fontId)
      if (value.fontId === fontId || styleBoundRef) {
        value.fontId = 'default'
        delete value.variations
        if (style.bindings) {
          delete style.bindings['textStyle.fontId']
          delete style.bindings.fontId
          if (!Object.keys(style.bindings).length) delete style.bindings
        }
        styleChanged = true
      }
      if (fidelityValue?.fontId === fontId || (styleBoundRef && fidelityValue)) {
        fidelityValue.fontId = 'default'
        delete fidelityValue.variations
        styleChanged = true
      }
      if (Array.isArray(value.fallbacks) && value.fallbacks.includes(fontId)) {
        value.fallbacks = [...new Set(value.fallbacks.map(id => id === fontId ? 'default' : id))]
        styleChanged = true
      }
      if (Array.isArray(fidelityValue?.fallbacks) && fidelityValue.fallbacks.includes(fontId)) {
        fidelityValue.fallbacks = [...new Set(fidelityValue.fallbacks.map(id => id === fontId ? 'default' : id))]
        styleChanged = true
      }
      if (!styleChanged) continue
      const previous = records[styleId] ?? sharedTextStyleFontSource(doc, styleId).source
      const nextSource = {
        ...(previous.style ? { style: previous.style } : {}),
        ...(previous.runs ? { runs: { ...previous.runs } } : {}),
        ...(previous.resolved ? { resolved: [...previous.resolved] } : {}),
        ...(previous.digest ? { digest: previous.digest } : {}),
        ...(previous.runDigests ? { runDigests: { ...previous.runDigests } } : {}),
      } as { style?: string; runs?: Record<string, string>; resolved?: string[]; digest?: string; runDigests?: Record<string, string> }
      if (!nextSource.style) nextSource.style = primary
      clearResolvedSourceNames(nextSource, new Set([nextSource.style ?? primary, primary]))
      records[styleId] = nextSource
    }
    const sourceLayouts = system.sketchContainers?.textSourceLayouts as
      | Record<string, { instances?: Record<string, { fontId?: string }> }>
      | undefined
    if (sourceLayouts) {
      for (const entry of Object.values(sourceLayouts)) {
        if (!entry?.instances) continue
        for (const inst of Object.values(entry.instances)) if (inst?.fontId === fontId) inst.fontId = 'default'
      }
    }
    if (doc.fonts) {
      const next = { ...doc.fonts }
      delete next[fontId]
      doc.fonts = Object.keys(next).length ? next : undefined
    }
  })
  return {
    status: result.status === 'committed' ? 'committed' : result.status === 'rejected' ? 'rejected' : 'unchanged',
    removedCount: result.status === 'committed' ? 1 : 0,
    freedBytes: result.status === 'committed' ? freedBytes : 0,
    reassignedLayers: result.status === 'committed' ? reassignedLayers : 0,
    message:
      result.status === 'rejected'
        ? result.message
        : `已取消嵌入字体「${existing.family}」（释放 ${formatFontByteSize(freedBytes)}，保留本机字体引用）`,
  }
}

/** Embed bytes for a locally installed source font and bind the matching text
 * references to the new document resource in one undo step. */
export function embedSourceFont(
  editor: Editor,
  sourceName: string,
  fontId: string,
  resource: FontResource,
): EmbeddedFontPruneResult {
  if (!commitPendingEdits(editor)) {
    return { status: 'blocked', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: editor.state.message }
  }
  if (!sourceName || !fontId || fontId === 'default' || fontId === '__proto__' || fontId === 'constructor' || fontId === 'prototype') {
    return { status: 'blocked', removedCount: 0, embeddedCount: 0, freedBytes: 0, reassignedLayers: 0, message: '字体标识无效' }
  }
  let changed = 0
  const result = editor.change('嵌入字体', doc => {
    const edit = matchSourceFontsInDocument(doc, new Map([[sourceName, { id: fontId, resource }]]))
    changed = edit.changed
    if (!changed) throw Error('未找到使用该字体的文本引用')
  })
  const freedBytes = base64DecodedByteLength(resource.data)
  return {
    status: result.status === 'committed' ? 'committed' : result.status === 'rejected' ? 'rejected' : 'unchanged',
    removedCount: 0,
    embeddedCount: result.status === 'committed' ? 1 : 0,
    freedBytes: 0,
    reassignedLayers: result.status === 'committed' ? changed : 0,
    message:
      result.status === 'rejected'
        ? result.message
        : `已嵌入字体「${sourceName}」（${formatFontByteSize(freedBytes)}）`,
  }
}

/** Atomically remove one embedded font binary from doc.fonts (unembed), reassigning any
 * active document references to replacementFontId (default 'default') so document validation stays exact. */
export function removeEmbeddedFont(
  editor: Editor,
  fontId: string,
  replacementFontId = 'default',
): EmbeddedFontPruneResult {
  if (!commitPendingEdits(editor)) {
    return { status: 'blocked', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: editor.state.message }
  }
  const fonts = editor.state.doc.fonts
  const existing = fonts && Object.hasOwn(fonts, fontId) ? fonts[fontId] : undefined
  if (!existing) {
    return { status: 'unchanged', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: '嵌入字体不存在' }
  }
  if (replacementFontId === fontId) {
    return { status: 'blocked', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: '替换字体不能与移除的字体相同' }
  }
  if (isFontReferencedByProtectedAsset(editor.state.doc, fontId)) {
    return { status: 'blocked', removedCount: 0, freedBytes: 0, reassignedLayers: 0, message: '外部只读库正在引用该嵌入字体，无法移除' }
  }
  const freedBytes = base64DecodedByteLength(existing.data)
  let reassignedLayers = 0
  const result = editor.change('移除嵌入字体', doc => {
    if (!doc.fonts || !Object.hasOwn(doc.fonts, fontId)) return
    assertFont(doc, replacementFontId)
    const protectedScope = createProtectedNodeScope(doc)
    const system = doc.designSystem
    for (const layer of Object.values(doc.nodes)) {
      if (protectedNodeReason(doc, layer.id, protectedScope) !== null) continue
      const isHydratedCopy = !!layer.instanceOrigin
      let touched = false
      const boundFontRef = variableReferencesFontId(system, layer.bindings?.['textStyle.fontId'], fontId)
      const changesBaseFace = layer.textStyle?.fontId === fontId || boundFontRef
      if (changesBaseFace) {
        unbindNodeProperties(layer, ['textStyle.fontId'])
        if (layer.textStyle) {
          layer.textStyle.fontId = replacementFontId
          delete layer.textStyle.variations
        }
        touched = true
      }
      if (layer.textStyle?.fallbacks?.includes(fontId)) {
        layer.textStyle.fallbacks = [...new Set(layer.textStyle.fallbacks.map(id => (id === fontId ? replacementFontId : id)))]
        touched = true
      }
      for (const run of layer.textRuns ?? []) {
        if (run.fontId === fontId) {
          run.fontId = replacementFontId
          delete run.variations
          touched = true
        } else if (changesBaseFace && run.fontId === undefined) {
          delete run.variations
        }
      }
      if (!isHydratedCopy && layer.instance?.overrides) {
        for (const override of Object.values(layer.instance.overrides)) {
          const ts = override.textStyle as { fontId?: string; fallbacks?: string[]; variations?: unknown } | undefined
          const ovBindings = override.bindings && typeof override.bindings === 'object' && !Array.isArray(override.bindings)
            ? override.bindings as Record<string, string>
            : undefined
          const ovBoundRef = variableReferencesFontId(system, ovBindings?.['textStyle.fontId'], fontId)
          const ovBaseChanged = ts?.fontId === fontId || ovBoundRef
          if (ovBaseChanged) {
            if (ovBindings && Object.hasOwn(ovBindings, 'textStyle.fontId')) delete ovBindings['textStyle.fontId']
            if (ts) {
              ts.fontId = replacementFontId
              delete ts.variations
            }
            touched = true
          }
          if (Array.isArray(ts?.fallbacks) && ts.fallbacks.includes(fontId)) {
            ts.fallbacks = [...new Set(ts.fallbacks.map(id => (id === fontId ? replacementFontId : id)))]
            touched = true
          }
          const runs = Array.isArray(override.textRuns) ? (override.textRuns as Array<{ fontId?: string; variations?: unknown }>) : undefined
          if (runs) {
            for (const run of runs) {
              if (run?.fontId === fontId) {
                run.fontId = replacementFontId
                delete run.variations
                touched = true
              } else if (run && ovBaseChanged && run.fontId === undefined) {
                delete run.variations
              }
            }
          }
        }
      }
      if (touched && !isHydratedCopy) reassignedLayers += 1
    }
    for (const [styleId, style] of Object.entries(system?.styles ?? {})) {
      if (isForeignSharedStyle(doc, styleId)) continue
      if (style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
      const ts = style.value as { fontId?: string; fallbacks?: string[]; variations?: unknown }
      const fidelityValue = (system?.sketchContainers?.sharedStyleFidelity as
        Record<string, { model?: { value?: unknown } }> | undefined)?.[styleId]?.model?.value
      const fidelity = fidelityValue && typeof fidelityValue === 'object' && !Array.isArray(fidelityValue)
        ? fidelityValue as { fontId?: string; fallbacks?: string[]; variations?: unknown }
        : undefined
      const styleBoundRef =
        variableReferencesFontId(system, style.bindings?.['textStyle.fontId'], fontId) ||
        variableReferencesFontId(system, style.bindings?.fontId, fontId)
      if (ts.fontId === fontId || fidelity?.fontId === fontId || styleBoundRef) {
        if (style.bindings) {
          delete style.bindings['textStyle.fontId']
          delete style.bindings.fontId
          if (!Object.keys(style.bindings).length) delete style.bindings
        }
        applySharedTextStyleFont(doc, styleId, replacementFontId)
      }
      if (Array.isArray(ts.fallbacks) && ts.fallbacks.includes(fontId)) {
        ts.fallbacks = [...new Set(ts.fallbacks.map(id => (id === fontId ? replacementFontId : id)))]
      }
      if (fidelity && Array.isArray(fidelity.fallbacks) && fidelity.fallbacks.includes(fontId)) {
        fidelity.fallbacks = [...new Set(fidelity.fallbacks.map(id => (id === fontId ? replacementFontId : id)))]
      }
    }
    const sourceLayouts = doc.designSystem?.sketchContainers?.textSourceLayouts as
      | Record<string, { instances?: Record<string, { fontId?: string }> }>
      | undefined
    if (sourceLayouts) {
      for (const entry of Object.values(sourceLayouts)) {
        if (!entry?.instances) continue
        for (const inst of Object.values(entry.instances)) {
          if (inst?.fontId === fontId) inst.fontId = replacementFontId
        }
      }
    }
    const replacementFont = doc.fonts && Object.hasOwn(doc.fonts, replacementFontId) ? doc.fonts[replacementFontId] : undefined
    pruneNonEmbeddedFontReferences(doc, [
      fontId, existing.postscript, existing.family,
      replacementFontId, replacementFont?.postscript, replacementFont?.family,
    ])
    if (doc.fonts) {
      const next = { ...doc.fonts }
      delete next[fontId]
      doc.fonts = Object.keys(next).length ? next : undefined
    }
  })
  return {
    status: result.status === 'committed' ? 'committed' : result.status === 'rejected' ? 'rejected' : 'unchanged',
    removedCount: result.status === 'committed' ? 1 : 0,
    freedBytes: result.status === 'committed' ? freedBytes : 0,
    reassignedLayers: result.status === 'committed' ? reassignedLayers : 0,
    message:
      result.status === 'rejected'
        ? result.message
        : `已移除嵌入字体「${existing.family}」（释放 ${formatFontByteSize(freedBytes)}${reassignedLayers ? `，${reassignedLayers} 个图层改用替换字体` : ''}）`,
  }
}

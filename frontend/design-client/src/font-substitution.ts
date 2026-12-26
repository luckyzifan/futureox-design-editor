import type { Editor } from './engine'
import { BUNDLED_NOTO_SANS_SC, suggestFontFace, type FontFaceInfo, type FontScript, type SuggestionKind } from './font-catalog'
import { bundledCjkFaceById, bundledCjkFontId } from './bundled-cjk-fonts'
import { applySharedTextStyleFont, detachTextStyle, fontTargets, isForeignSharedStyle, pruneNonEmbeddedFontReferences, sharedTextStyleFontSource, withFontResource, type FontEditOptions, type FontEditResult } from './font-management'
import { preserveUnmatchedSourceRuns, resolveSourceFonts, sourceFonts, sourceNameResolved, type FontResource } from './font-matching'
import { defaultTextStyle, type DesignDocument } from './model'
import { commitPendingEdits } from './pending-edits'

/** `resource` is present only for a bundled regional CJK face the caller has
 * already fetched and verified; it is added to the document before the
 * substitution is applied so `fontId` resolves on WASM and native alike. */
export type FontDecision = { name: string; fontId: string; resource?: FontResource; weight?: number; italic?: boolean }
export type DocumentFace = FontFaceInfo & { id: string }

export function bundledFaceChoices(faces: readonly DocumentFace[]): DocumentFace[] {
  if (faces.some(face => face.id === 'default')) return [...faces]
  return [{ id: 'default', family: BUNDLED_NOTO_SANS_SC.family, style: 'Regular', postscript: 'NotoSansSC-Regular', weight: BUNDLED_NOTO_SANS_SC.weight, italic: false, variable: true, axes: BUNDLED_NOTO_SANS_SC.axes }, ...faces]
}

const bundledChoiceCache = new WeakMap<readonly DocumentFace[], readonly DocumentFace[]>()
export function suggestDocumentFont(name: string, faces: readonly DocumentFace[]) {
  let bundled = bundledChoiceCache.get(faces)
  if (!bundled) {
    bundled = bundledFaceChoices(faces)
    bundledChoiceCache.set(faces, bundled)
  }
  return suggestFontFace(name, bundled)
}

const blocked = (message: string): FontEditResult => ({ status: 'blocked', changedNodes: 0, changedReferences: 0, visitedNodes: 0, visitedRuns: 0, skippedLocked: 0, skippedLinked: 0, inherited: 0, message })

/** Confirm a missing source name onto a document font id, including the
 * built-in face. Original names stay in fontSources; `resolved` is what
 * clears the missing-font warning when the substitute is still `default`. */
export function applyFontSubstitutions(document: DesignDocument, decisions: readonly FontDecision[], options: FontEditOptions = {}) {
  const byName = new Map<string, FontDecision>()
  for (const decision of decisions) {
    if (!decision.name || decision.name.length > 512 || decision.fontId.length > 128) continue
    if (byName.size >= 256) break
    byName.set(decision.name, decision)
  }
  for (const decision of byName.values()) {
    if (decision.fontId !== 'default' && !Object.hasOwn(document.fonts || {}, decision.fontId)) throw Error('字体资源不存在，请重新选择')
  }
  const targets = fontTargets(document, { kind: 'document' }, { detachSharedStyle: true })
  let changedNodes = 0
  let changedReferences = 0
  let deferredInherited = 0
  const linkedDecisions = new Map<string, FontDecision>()
  for (const target of targets.targets) {
    const node = document.nodes[target.id]
    const source = sourceFonts(document, node)
    const base = node.textStyle?.fontId ?? 'default'
    const linkedStyleId = node.styleRefs?.textStyle
    const styleName = target.style && typeof source.style === 'string' ? source.style : undefined
    const styleDecision = styleName ? byName.get(styleName) : undefined
    // A style-only override cannot pin inherited runs. Leave the base unmatched
    // rather than retargeting a run this edit is not allowed to write.
    const inheritedRun = !target.runs && Object.entries(source.runs || {}).some(([index, name]) => {
      const run = node.textRuns?.[Number(index)]
      return run && typeof name === 'string' && run.fontId === undefined && !sourceNameResolved(source, name)
    })
    if (styleDecision && base === 'default' && !sourceNameResolved(source, styleName!) && inheritedRun) {
      deferredInherited++
      continue
    }
    let changed = 0
    const resolved: string[] = []
    if (target.runs) {
      for (const [index, name] of Object.entries(source.runs || {})) {
        const run = node.textRuns?.[Number(index)]
        const decision = typeof name === 'string' ? byName.get(name) : undefined
        if (!run || !decision || sourceNameResolved(source, name) || (run.fontId ?? base) !== 'default') continue
        run.fontId = decision.fontId
        delete run.variations
        if (decision.weight !== undefined) run.weight = Math.max(1, Math.min(1000, decision.weight))
        if (decision.italic !== undefined) {
          if (decision.italic) run.italic = true
          else delete run.italic
        }
        resolved.push(name)
        changed++
      }
    }
    if (styleDecision && styleName && base === 'default' && !sourceNameResolved(source, styleName)) {
      if (target.runs) preserveUnmatchedSourceRuns(node, source)
      if (node.textStyle) {
        node.textStyle.fontId = styleDecision.fontId
        delete node.textStyle.variations
        if (styleDecision.weight !== undefined) node.textStyle.weight = Math.max(1, Math.min(1000, styleDecision.weight))
        if (styleDecision.italic !== undefined) {
          if (styleDecision.italic) node.textStyle.italic = true
          else delete node.textStyle.italic
        }
      } else {
        node.textStyle = {
          ...defaultTextStyle(),
          fontId: styleDecision.fontId,
          ...(styleDecision.weight !== undefined ? { weight: Math.max(1, Math.min(1000, styleDecision.weight)) } : {}),
          ...(styleDecision.italic ? { italic: true } : {}),
        }
      }
      if (linkedStyleId && !options.detachSharedStyle && !isForeignSharedStyle(document, linkedStyleId)) linkedDecisions.set(linkedStyleId, styleDecision)
      resolved.push(styleName)
      changed++
    }
    // Source metadata confirms the same references already counted above.
    resolveSourceFonts(document, node, source, resolved)
    if (changed) {
      if (options.detachSharedStyle && linkedStyleId) detachTextStyle(node)
      changedNodes++; changedReferences += changed
    }
  }
  // Local-style detachment applies only editable layer references. Keep
  // unresolved shared style definitions and their import metadata intact.
  const preservedSharedNames = new Set<string>()
  for (const [styleId, style] of Object.entries(document.designSystem?.styles ?? {})) {
    if (isForeignSharedStyle(document, styleId)) continue
    if (style.kind !== 'text' || !style.value || typeof style.value !== 'object' || Array.isArray(style.value)) continue
    const value = style.value as { fontId?: unknown; weight?: number; italic?: boolean; variations?: unknown }
    const previousFont = typeof value.fontId === 'string' ? value.fontId : 'default'
    const linked = linkedDecisions.get(styleId)
    const { name, source } = sharedTextStyleFontSource(document, styleId)
    // Keep linked-layer choices until this pass, before rewriting the stored
    // identity, so the shared definition and its fidelity metadata agree.
    const sourceName = name ?? linked?.name
    const unresolved = !!sourceName && !sourceNameResolved(source, sourceName)
    if (!linked && (previousFont !== 'default' || !unresolved)) continue
    const decision = linked ?? (sourceName ? byName.get(sourceName) : undefined)
    if (!decision) continue
    if (options.detachSharedStyle) {
      if (sourceName) preservedSharedNames.add(sourceName)
      continue
    }
    const confirmed = unresolved && sourceName === decision.name
    const weight = decision.weight === undefined ? undefined : Math.max(1, Math.min(1000, decision.weight))
    const changed = previousFont !== decision.fontId || value.variations !== undefined ||
      (weight !== undefined && value.weight !== weight) ||
      (decision.italic !== undefined && !!value.italic !== decision.italic)
    value.fontId = decision.fontId
    delete value.variations
    if (weight !== undefined) value.weight = weight
    if (decision.italic !== undefined) {
      if (decision.italic) value.italic = true
      else delete value.italic
    }
    if (decision.fontId !== 'default') applySharedTextStyleFont(document, styleId, decision.fontId)
    const system = document.designSystem!
    const fidelityValue = (system.sketchContainers?.sharedStyleFidelity as
      Record<string, { model?: { value?: unknown } }> | undefined)?.[styleId]?.model?.value
    if (fidelityValue && typeof fidelityValue === 'object' && !Array.isArray(fidelityValue)) {
      const fidelity = fidelityValue as Record<string, unknown>
      delete fidelity.variations
      if (weight !== undefined) fidelity.weight = weight
      if (decision.italic !== undefined) {
        if (decision.italic) fidelity.italic = true
        else delete fidelity.italic
      }
    }
    if (confirmed && sourceName) {
      const records = system.fontSources ??= {}
      const record = records[styleId] ??= {
        style: sourceName,
        ...(source.digest ? { digest: source.digest } : {}),
      }
      record.resolved = [...new Set([...(record.resolved ?? []), sourceName])]
    }
    if (changed || confirmed) changedReferences++
  }
  pruneNonEmbeddedFontReferences(document, decisions.filter(decision => !preservedSharedNames.has(decision.name)).flatMap(decision => [
    decision.name, decision.fontId, decision.resource?.postscript, decision.resource?.family,
    document.fonts?.[decision.fontId]?.postscript, document.fonts?.[decision.fontId]?.family,
  ]))
  return { ...targets, changedNodes, changedReferences, deferredInherited }
}

export function substituteMissingFonts(editor: Editor, decisions: readonly FontDecision[], options: FontEditOptions = {}): FontEditResult {
  if (!commitPendingEdits(editor)) return blocked(editor.state.message)
  if (!decisions.length) return blocked('没有可替换的缺失字体')
  let changedNodes = 0
  let changedReferences = 0
  let deferredInherited = 0
  const targets = fontTargets(editor.state.doc, { kind: 'document' }, { detachSharedStyle: true })
  const change = editor.change('替换缺失字体', document => {
    // Attach confirmed document resources first so the substitution below can
    // point at a real resource. Bundled CJK faces must match the exact shipped
    // digest and size; local faces are validated by the kernel document check.
    for (const decision of decisions) {
      if (!decision.resource) continue
      const face = bundledCjkFaceById(decision.fontId)
      if (face) {
        const decoded = Math.floor((decision.resource.data.length * 3) / 4)
        if (bundledCjkFontId(face) !== decision.fontId || decision.resource.index !== 0 ||
            decoded > face.bytes + 2) {
          throw Error('内置字体资源与字体标识不匹配')
        }
      }
      document.fonts = withFontResource(document.fonts, decision.fontId, decision.resource)
    }
    const applied = applyFontSubstitutions(document, decisions, options)
    changedNodes = applied.changedNodes
    changedReferences = applied.changedReferences
    deferredInherited = applied.deferredInherited
  }, undefined, targets.targets.map(target => target.id))
  const skipped = targets.skippedLocked + targets.skippedLinked
  return {
    ...targets,
    inherited: targets.inherited + deferredInherited,
    status: change?.status === 'rejected' ? 'rejected' : change?.status === 'committed' ? 'committed' : 'unchanged',
    changedNodes, changedReferences, visitedRuns: 0,
    message: change?.status === 'rejected' ? change.message : `已确认 ${changedReferences} 处缺失字体（${changedNodes} 个文字图层）${skipped ? `；跳过 ${targets.skippedLocked} 个锁定、${targets.skippedLinked} 个共享样式图层` : ''}${deferredInherited ? `；跳过 ${deferredInherited} 个含继承字体片段的图层` : ''}`,
  }
}

export function suggestionNote(kind: SuggestionKind, scripts: readonly FontScript[]): 'exact' | 'nearest' | 'han-variant' | 'builtin' {
  if (kind === 'exact' || kind === 'alias' || kind === 'variable') return 'exact'
  if (kind === 'nearest') return 'nearest'
  if (scripts.some(script => script === 'tc' || script === 'jp' || script === 'kr') && !scripts.includes('sc')) return 'han-variant'
  return 'builtin'
}

import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { effectiveVariableModesForNode, variableValue } from './design-system'
import { applyWholeTextStyle, compactEmptyTextRuns, styleTextRange } from './text'
import { parseFontStyle, recognizedFontStyle } from './font-catalog'
import { parseEmbeddedFontVariations } from './font-fvar'
import { splitFamilyAndStyle, normalizeFamilyKey } from './font-family-groups'
import { bundledImportFonts, loadBundledTypeface, peekVerifiedBundledFont } from './bundled-import-fonts'
import { sourceFonts, storeRemappedSourceFonts, type FontResource } from './font-matching'
import { withFontResource } from './font-management'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { disabledOverrideFields } from './disabled-override-fields'
import { interfacePreference } from './interface-preference'
import { detachSharedStyleFieldInDraft } from './shared-style-apply'
import { keepSketchTextStyleEdit } from './sketch-text-style'
import { unbindNodeProperties } from './node-bindings'

interface ResolvedFaceInfo {
  familyKey: string
  family: string
  weight: number
  italic: boolean
  variable: boolean
  weightMin?: number
  weightMax?: number
}

function resolvedBoundWeight(doc: DesignDocument, node: DesignNode): number | undefined {
  const variableId = node.bindings?.['textStyle.weight']
  const system = doc.designSystem
  if (!variableId || !system?.variables?.[variableId]) return undefined
  if (system.variables[variableId].kind !== 'number') return undefined
  try {
    const value = variableValue(system, variableId, effectiveVariableModesForNode(doc, node.id))
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined
  } catch (error) {
    void error
    return undefined
  }
}

function resolveFaceInfo(doc: DesignDocument, fontId: string | undefined): ResolvedFaceInfo | undefined {
  if (!fontId || fontId === 'default') return undefined
  const embedded = doc.fonts?.[fontId]
  const bundled = bundledImportFonts.find(face => `${face.sha}-0` === fontId)
  if (bundled) {
    const parsed = splitFamilyAndStyle(`${bundled.family} ${bundled.style}`, bundled.postscript)
    return {
      familyKey: normalizeFamilyKey(bundled.family),
      family: bundled.family,
      weight: parsed.weight,
      italic: parsed.italic,
      variable: !!bundled.variable,
    }
  }
  if (!embedded) return undefined
  const rawFamily = (embedded.family || '').trim()
  const rawStyle = ((embedded as { style?: string }).style || '').trim()
  const ps = (embedded.postscript || '').trim()
  const psDash = ps.lastIndexOf('-')
  const fallbackFamily = !rawFamily && psDash > 0 ? ps.slice(0, psDash).trim() : rawFamily || ps
  const parsed = splitFamilyAndStyle(fallbackFamily, ps || undefined)
  const styleParsed = rawStyle && recognizedFontStyle(rawStyle) ? parseFontStyle(rawStyle) : undefined
  const variations = parseEmbeddedFontVariations(embedded)
  const wghtAxis = variations?.axes.find(axis => axis.tag === 'wght')
  return {
    familyKey: normalizeFamilyKey(parsed.family),
    family: parsed.family,
    weight: styleParsed?.weight ?? parsed.weight,
    italic: styleParsed ? styleParsed.italic : parsed.italic,
    variable: !!wghtAxis,
    ...(wghtAxis ? { weightMin: wghtAxis.min, weightMax: wghtAxis.max } : {}),
  }
}

export interface SiblingFontMatch {
  fontId: string
  weight: number
  italic: boolean
  resource?: FontResource
  needsLoad: boolean
}

function candidateWeightForTarget(
  candidate: { weight: number; variable: boolean; weightMin?: number; weightMax?: number },
  targetWeight: number,
): number | undefined {
  if (candidate.variable) {
    const min = candidate.weightMin ?? 100
    const max = candidate.weightMax ?? 900
    const clamped = Math.max(min, Math.min(max, targetWeight))
    if (targetWeight >= 600 ? clamped >= 600 : clamped < 600) return clamped
    return undefined
  }
  if (targetWeight >= 600 ? candidate.weight >= 600 : candidate.weight < 600) {
    return candidate.weight
  }
  return undefined
}

export function findSiblingFontFace(
  doc: DesignDocument,
  currentFontId: string | undefined,
  targetWeight: number,
  targetItalic: boolean,
): SiblingFontMatch | undefined {
  const current = resolveFaceInfo(doc, currentFontId)
  if (!current) return undefined

  let bestStaticDoc: { fontId: string; weight: number; italic: boolean; dist: number } | undefined
  let bestVariableDoc: { fontId: string; weight: number; italic: boolean; dist: number } | undefined
  for (const [id] of Object.entries(doc.fonts ?? {})) {
    const info = resolveFaceInfo(doc, id)
    if (!info || info.familyKey !== current.familyKey || info.italic !== targetItalic) continue
    const matchesNamedSide = targetWeight >= 600 ? info.weight >= 600 : info.weight < 600
    if (matchesNamedSide) {
      const dist = Math.abs(info.weight - targetWeight)
      if (!bestStaticDoc || dist < bestStaticDoc.dist) {
        bestStaticDoc = { fontId: id, weight: info.weight, italic: info.italic, dist }
      }
    }
    if (info.variable) {
      const matchedWeight = candidateWeightForTarget(info, targetWeight)
      if (matchedWeight !== undefined) {
        const dist = id === currentFontId ? 0 : 1
        if (!bestVariableDoc || dist < bestVariableDoc.dist) {
          bestVariableDoc = { fontId: id, weight: matchedWeight, italic: info.italic, dist }
        }
      }
    }
  }
  const bestDoc = bestStaticDoc ?? bestVariableDoc
  if (bestDoc) {
    return { fontId: bestDoc.fontId, weight: bestDoc.weight, italic: bestDoc.italic, needsLoad: false }
  }

  let bestBundled: { fontId: string; weight: number; italic: boolean; dist: number } | undefined
  for (const face of bundledImportFonts) {
    if (normalizeFamilyKey(face.family) !== current.familyKey) continue
    const parsed = splitFamilyAndStyle(`${face.family} ${face.style}`, face.postscript)
    if (parsed.italic !== targetItalic) continue
    const matchedWeight = candidateWeightForTarget({ weight: parsed.weight, variable: !!face.variable }, targetWeight)
    if (matchedWeight === undefined) continue
    const dist = face.variable ? 0 : Math.abs(matchedWeight - targetWeight)
    const id = `${face.sha}-0`
    if (!bestBundled || dist < bestBundled.dist) {
      bestBundled = { fontId: id, weight: matchedWeight, italic: parsed.italic, dist }
    }
  }
  if (bestBundled) {
    const inDoc = !!(doc.fonts && Object.hasOwn(doc.fonts, bestBundled.fontId))
    const cached = inDoc ? undefined : peekVerifiedBundledFont(bestBundled.fontId)
    return {
      fontId: bestBundled.fontId,
      weight: bestBundled.weight,
      italic: bestBundled.italic,
      resource: cached,
      needsLoad: !inDoc && !cached,
    }
  }
  return undefined
}

export function isNodeBold(doc: DesignDocument, node: DesignNode): boolean {
  const face = resolveFaceInfo(doc, node.textStyle?.fontId)
  const baseWeight = resolvedBoundWeight(doc, node) ?? node.textStyle?.weight ?? face?.weight ?? 400
  if (!node.textRuns?.length || node.text.length === 0) return baseWeight >= 600
  let cursor = 0
  for (const run of [...node.textRuns].sort((a, b) => a.start - b.start)) {
    if (run.end <= cursor) continue
    if (run.start > cursor && baseWeight < 600) return false
    const runFace = run.fontId ? resolveFaceInfo(doc, run.fontId) : undefined
    if ((run.weight ?? runFace?.weight ?? baseWeight) < 600) return false
    cursor = Math.min(node.text.length, run.end)
  }
  return cursor >= node.text.length || baseWeight >= 600
}

export function isNodeItalic(doc: DesignDocument, node: DesignNode): boolean {
  const face = resolveFaceInfo(doc, node.textStyle?.fontId)
  const baseItalic = node.textStyle?.italic ?? face?.italic ?? false
  if (!node.textRuns?.length || node.text.length === 0) return baseItalic
  let cursor = 0
  for (const run of [...node.textRuns].sort((a, b) => a.start - b.start)) {
    if (run.end <= cursor) continue
    if (run.start > cursor && !baseItalic) return false
    const runFace = run.fontId ? resolveFaceInfo(doc, run.fontId) : undefined
    const runItalic = run.italic !== undefined ? run.italic : (runFace?.italic ?? baseItalic)
    if (!runItalic) return false
    cursor = Math.min(node.text.length, run.end)
  }
  return cursor >= node.text.length || baseItalic
}

function isTextStyleOverrideDisabled(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const node = doc.nodes[id]
  return !!node?.instanceOrigin && !!disabledOverrideFields(doc, id, parents)?.has('textStyle')
}

export function applyCanvasBoldItalicToggle(
  editor: Editor,
  ids: readonly string[],
  kind: 'bold' | 'italic',
  label: string,
): boolean {
  if (!ids.length || editor.readOnly || editor.state.busy || editor.interactionActive) return false
  if (!commitPendingEdits(editor)) return false
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, version } = editor.state
  const parents = editor.parentMap(doc)
  const textIds = [...new Set(ids)].filter(id => doc.nodes[id]?.kind === 'text')
  if (!textIds.length) return false
  const protectedScope = createProtectedNodeScope(doc, parents)
  // Fail closed atomically when any selected text layer is on a protected page,
  // effectively locked, effectively hidden, or has Sketch symbol textStyle overrides disabled (#7298, #7488, #7959).
  if (textIds.some(id =>
    protectedNodeReason(doc, id, protectedScope) !== null ||
    isEffectivelyLocked(doc, id, parents) ||
    isEffectivelyHidden(doc, id, parents) ||
    isTextStyleOverrideDisabled(doc, id, parents),
  )) return false
  const editableIds = textIds

  const allActive = kind === 'bold'
    ? editableIds.every(id => isNodeBold(doc, doc.nodes[id]))
    : editableIds.every(id => isNodeItalic(doc, doc.nodes[id]))
  const nextActive = !allActive
  const uiMode = interfacePreference.getSnapshot().uiMode

  const pendingLoads = new Map<
    string,
    { nodeId: string; fontId: string; expectedFontId: string; weight: number; italic: boolean }[]
  >()
  const session = editor.sessionGeneration

  const changeResult = editor.change(label, draft => {
    if (kind === 'italic' && nextActive && draft.schemaVersion < 27) draft.schemaVersion = 27
    const draftParents = editor.parentMap(draft)
    for (const id of editableIds) {
      const node = draft.nodes[id]
      if (
        !node ||
        node.kind !== 'text' ||
        isEffectivelyLocked(draft, id, draftParents) ||
        isEffectivelyHidden(draft, id, draftParents) ||
        isTextStyleOverrideDisabled(draft, id, draftParents)
      ) continue
      const beforeNode = doc.nodes[id]
      const currentItalic = isNodeItalic(draft, node)
      const currentWeight = resolvedBoundWeight(draft, node) ?? node.textStyle?.weight ?? resolveFaceInfo(draft, node.textStyle?.fontId)?.weight ?? 400
      const targetWeight = kind === 'bold' ? (nextActive ? 700 : 400) : currentWeight
      const targetItalic = kind === 'italic' ? nextActive : currentItalic
      const sibling = findSiblingFontFace(draft, node.textStyle?.fontId, targetWeight, targetItalic)
      const previousFontId = node.textStyle?.fontId ?? 'default'

      if (kind === 'bold') {
        const matchesBoldSide = sibling !== undefined &&
          (targetWeight >= 600 ? sibling.weight >= 600 : sibling.weight < 600)
        const resolvedWeight = matchesBoldSide ? sibling.weight : targetWeight
        const patch: { weight: number; fontId?: string } = { weight: resolvedWeight }
        if (matchesBoldSide && sibling && !sibling.needsLoad) {
          if (sibling.resource) draft.fonts = withFontResource(draft.fonts, sibling.fontId, sibling.resource)
          patch.fontId = sibling.fontId
        } else if (matchesBoldSide && sibling?.needsLoad) {
          const list = pendingLoads.get(sibling.fontId) ?? []
          list.push({
            nodeId: id,
            fontId: sibling.fontId,
            expectedFontId: previousFontId,
            weight: resolvedWeight,
            italic: targetItalic,
          })
          pendingLoads.set(sibling.fontId, list)
        }
        const fontChanged = patch.fontId !== undefined && patch.fontId !== previousFontId
        const weightChanged = currentWeight !== resolvedWeight ||
          Boolean(node.bindings?.['textStyle.weight']) ||
          Boolean(node.textRuns?.some(run => run.weight !== undefined))
        if (!weightChanged && !fontChanged) continue
        if (uiMode === 'figma' && node.styleRefs?.textStyle) {
          detachSharedStyleFieldInDraft(node, 'textStyle', draft)
        }
        const unbindPaths = ['textStyle.weight']
        if (fontChanged) unbindPaths.push('textStyle.fontId')
        unbindNodeProperties(node, unbindPaths)
        applyWholeTextStyle(node, patch)
      } else {
        const patch: { italic: boolean; fontId?: string } = { italic: nextActive }
        if (sibling && !sibling.needsLoad) {
          if (sibling.resource) draft.fonts = withFontResource(draft.fonts, sibling.fontId, sibling.resource)
          patch.fontId = sibling.fontId
        } else if (sibling?.needsLoad) {
          const list = pendingLoads.get(sibling.fontId) ?? []
          list.push({
            nodeId: id,
            fontId: sibling.fontId,
            expectedFontId: previousFontId,
            weight: targetWeight,
            italic: targetItalic,
          })
          pendingLoads.set(sibling.fontId, list)
        }
        const fontChanged = patch.fontId !== undefined && patch.fontId !== previousFontId
        const italicChanged = currentItalic !== nextActive ||
          (node.textStyle?.italic ?? false) !== nextActive ||
          Boolean(node.textRuns?.some(run => run.italic !== undefined && Boolean(run.italic) !== nextActive))
        if (!italicChanged && !fontChanged) continue
        if (uiMode === 'figma' && node.styleRefs?.textStyle) {
          detachSharedStyleFieldInDraft(node, 'textStyle', draft)
        }
        if (fontChanged) unbindNodeProperties(node, ['textStyle.fontId'])
        const hadRuns = Boolean(node.textRuns?.length)
        applyWholeTextStyle(node, patch)
        if (node.text.length > 0 && hadRuns) {
          const fonts = styleTextRange(node, 0, node.text.length, { italic: nextActive ? true : undefined }, sourceFonts(draft, node))
          storeRemappedSourceFonts(draft, node.id, fonts)
          compactEmptyTextRuns(node)
        }
      }
      if (uiMode === 'sketch') keepSketchTextStyleEdit(draft, node, beforeNode)
    }
  })

  if (pendingLoads.size > 0) {
    const receipt = editor.committedEditReceipt(changeResult)
    const signal = new AbortController().signal
    const stillMatchesPendingTarget = (
      currentDoc: DesignDocument,
      currentParents: ReadonlyMap<string, string>,
      currentProtectedScope: ReturnType<typeof createProtectedNodeScope>,
      target: { nodeId: string; fontId: string; expectedFontId: string; weight: number; italic: boolean },
    ): boolean => {
      const node = currentDoc.nodes[target.nodeId]
      if (
        !node ||
        node.kind !== 'text' ||
        protectedNodeReason(currentDoc, target.nodeId, currentProtectedScope) !== null ||
        isEffectivelyLocked(currentDoc, target.nodeId, currentParents) ||
        isEffectivelyHidden(currentDoc, target.nodeId, currentParents) ||
        isTextStyleOverrideDisabled(currentDoc, target.nodeId, currentParents)
      ) return false
      if ((node.textStyle?.fontId ?? 'default') !== target.expectedFontId) return false
      if (kind === 'bold') {
        const currentWeight = resolvedBoundWeight(currentDoc, node) ?? node.textStyle?.weight ?? resolveFaceInfo(currentDoc, node.textStyle?.fontId)?.weight ?? 400
        return currentWeight === target.weight && isNodeBold(currentDoc, node) === nextActive
      }
      return (node.textStyle?.italic ?? false) === nextActive && isNodeItalic(currentDoc, node) === nextActive
    }
    void Promise.all(
      Array.from(pendingLoads.entries()).map(async ([fontId, targets]) => {
        try {
          const resource = await loadBundledTypeface(fontId, signal)
          return { fontId, resource, targets }
        } catch {
          return undefined
        }
      }),
    ).then(results => {
      if (editor.sessionGeneration !== session || editor.readOnly || editor.state.busy || editor.interactionActive) return
      const loaded = results.filter((item): item is NonNullable<typeof item> => !!item)
      if (!loaded.length) return
      const currentDoc = editor.state.doc
      const currentParents = editor.parentMap(currentDoc)
      const currentProtectedScope = createProtectedNodeScope(currentDoc, currentParents)
      const eligible = loaded
        .map(item => ({
          ...item,
          targets: item.targets.filter(target => stillMatchesPendingTarget(currentDoc, currentParents, currentProtectedScope, target)),
        }))
        .filter(item => item.targets.length > 0)
      if (!eligible.length) return
      const currentUiMode = interfacePreference.getSnapshot().uiMode
      editor.change(label, draft => {
        const draftParents = editor.parentMap(draft)
        const draftProtectedScope = createProtectedNodeScope(draft, draftParents)
        for (const { fontId, resource, targets } of eligible) {
          const applicable = targets.filter(target => stillMatchesPendingTarget(draft, draftParents, draftProtectedScope, target))
          if (!applicable.length) continue
          draft.fonts = withFontResource(draft.fonts, fontId, resource)
          for (const target of applicable) {
            const node = draft.nodes[target.nodeId]
            const beforeNode = currentDoc.nodes[target.nodeId]
            if (currentUiMode === 'figma' && node.styleRefs?.textStyle) {
              detachSharedStyleFieldInDraft(node, 'textStyle', draft)
            }
            if ((node.textStyle?.fontId ?? 'default') !== fontId) {
              unbindNodeProperties(node, ['textStyle.fontId'])
            }
            applyWholeTextStyle(node, { fontId })
            if (currentUiMode === 'sketch') keepSketchTextStyleEdit(draft, node, beforeNode)
          }
        }
      }, undefined, undefined, 'user', 'other', undefined, receipt ?? false)
    })
  }

  return editor.state.version !== version
}

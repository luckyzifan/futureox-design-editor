import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'
import { applyWholeTextStyle, styleTextRange } from './text'
import { splitFamilyAndStyle, normalizeFamilyKey } from './font-family-groups'
import { bundledImportFonts, loadBundledTypeface, peekVerifiedBundledFont } from './bundled-import-fonts'
import { sourceFonts, storeRemappedSourceFonts, type FontResource } from './font-matching'
import { withFontResource } from './font-management'
import { isEffectivelyLocked } from './layer-lock'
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
  const psDash = embedded.postscript?.indexOf('-') ?? -1
  const psSuffix = psDash >= 0 ? embedded.postscript!.slice(psDash + 1).replace(/([a-z])([A-Z])/g, '$1 $2').trim() : ''
  const combined = psSuffix && !rawFamily.toLowerCase().endsWith(psSuffix.toLowerCase())
    ? `${rawFamily} ${psSuffix}`.trim()
    : rawFamily || embedded.postscript || ''
  const parsed = splitFamilyAndStyle(combined, embedded.postscript)
  return {
    familyKey: normalizeFamilyKey(parsed.family),
    family: parsed.family,
    weight: parsed.weight,
    italic: parsed.italic,
    variable: false,
  }
}

export interface SiblingFontMatch {
  fontId: string
  weight: number
  italic: boolean
  resource?: FontResource
  needsLoad: boolean
}

export function findSiblingFontFace(
  doc: DesignDocument,
  currentFontId: string | undefined,
  targetWeight: number,
  targetItalic: boolean,
): SiblingFontMatch | undefined {
  const current = resolveFaceInfo(doc, currentFontId)
  if (!current) return undefined

  let bestDoc: { fontId: string; weight: number; italic: boolean; dist: number } | undefined
  for (const [id, resource] of Object.entries(doc.fonts ?? {})) {
    const info = resolveFaceInfo(doc, id)
    if (!info || info.familyKey !== current.familyKey || info.italic !== targetItalic) continue
    const dist = info.variable ? 0 : Math.abs(info.weight - targetWeight)
    if (!bestDoc || dist < bestDoc.dist) bestDoc = { fontId: id, weight: info.variable ? targetWeight : info.weight, italic: info.italic, dist }
  }
  if (bestDoc && (bestDoc.dist <= 100 || (targetWeight >= 600 ? bestDoc.weight >= 600 : bestDoc.weight < 600))) {
    return { fontId: bestDoc.fontId, weight: bestDoc.weight, italic: bestDoc.italic, needsLoad: false }
  }

  let bestBundled: { fontId: string; weight: number; italic: boolean; dist: number } | undefined
  for (const face of bundledImportFonts) {
    if (normalizeFamilyKey(face.family) !== current.familyKey) continue
    const parsed = splitFamilyAndStyle(`${face.family} ${face.style}`, face.postscript)
    if (parsed.italic !== targetItalic) continue
    const dist = face.variable ? 0 : Math.abs(parsed.weight - targetWeight)
    const id = `${face.sha}-0`
    if (!bestBundled || dist < bestBundled.dist) {
      bestBundled = { fontId: id, weight: face.variable ? targetWeight : parsed.weight, italic: parsed.italic, dist }
    }
  }
  if (bestBundled && (bestBundled.dist <= 100 || (targetWeight >= 600 ? bestBundled.weight >= 600 : bestBundled.weight < 600))) {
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
  return bestDoc ? { fontId: bestDoc.fontId, weight: bestDoc.weight, italic: bestDoc.italic, needsLoad: false } : undefined
}

export function isNodeBold(doc: DesignDocument, node: DesignNode): boolean {
  const face = resolveFaceInfo(doc, node.textStyle?.fontId)
  const baseWeight = node.textStyle?.weight ?? face?.weight ?? 400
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

export function applyCanvasBoldItalicToggle(
  editor: Editor,
  ids: readonly string[],
  kind: 'bold' | 'italic',
  label: string,
): boolean {
  if (!ids.length) return false
  const { doc, version } = editor.state
  const parents = editor.parentMap(doc)
  const editableIds = ids.filter(id => {
    const node = doc.nodes[id]
    return !!node && node.kind === 'text' && !isEffectivelyLocked(doc, id, parents)
  })
  if (!editableIds.length) return false

  const allActive = kind === 'bold'
    ? editableIds.every(id => isNodeBold(doc, doc.nodes[id]))
    : editableIds.every(id => isNodeItalic(doc, doc.nodes[id]))
  const nextActive = !allActive
  const uiMode = interfacePreference.getSnapshot().uiMode

  const pendingLoads = new Map<string, { nodeId: string; fontId: string; weight: number; italic: boolean }[]>()
  const session = editor.sessionGeneration

  editor.change(label, draft => {
    if (kind === 'italic' && nextActive && draft.schemaVersion < 27) draft.schemaVersion = 27
    const draftParents = editor.parentMap(draft)
    for (const id of editableIds) {
      const node = draft.nodes[id]
      if (!node || node.kind !== 'text' || isEffectivelyLocked(draft, id, draftParents)) continue
      const beforeNode = doc.nodes[id]
      const currentItalic = isNodeItalic(draft, node)
      const currentWeight = node.textStyle?.weight ?? resolveFaceInfo(draft, node.textStyle?.fontId)?.weight ?? 400
      const targetWeight = kind === 'bold' ? (nextActive ? 700 : 400) : currentWeight
      const targetItalic = kind === 'italic' ? nextActive : currentItalic
      const sibling = findSiblingFontFace(draft, node.textStyle?.fontId, targetWeight, targetItalic)
      const previousFontId = node.textStyle?.fontId ?? 'default'

      if (kind === 'bold') {
        const patch: { weight: number; fontId?: string } = { weight: targetWeight }
        if (sibling && !sibling.needsLoad) {
          if (sibling.resource) draft.fonts = withFontResource(draft.fonts, sibling.fontId, sibling.resource)
          patch.fontId = sibling.fontId
        } else if (sibling?.needsLoad) {
          const list = pendingLoads.get(sibling.fontId) ?? []
          list.push({ nodeId: id, fontId: sibling.fontId, weight: targetWeight, italic: targetItalic })
          pendingLoads.set(sibling.fontId, list)
        }
        const fontChanged = patch.fontId !== undefined && patch.fontId !== previousFontId
        const weightChanged = currentWeight !== targetWeight ||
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
          list.push({ nodeId: id, fontId: sibling.fontId, weight: targetWeight, italic: targetItalic })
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
        applyWholeTextStyle(node, patch)
        if (node.text.length > 0) {
          const fonts = styleTextRange(node, 0, node.text.length, { italic: nextActive ? true : undefined }, sourceFonts(draft, node))
          storeRemappedSourceFonts(draft, node.id, fonts)
          if (node.textRuns) {
            node.textRuns = node.textRuns.filter(run =>
              Object.keys(run).some(key => key !== 'start' && key !== 'end' && run[key as keyof typeof run] !== undefined),
            )
            if (!node.textRuns.length) delete node.textRuns
          }
        }
      }
      if (uiMode === 'sketch') keepSketchTextStyleEdit(draft, node, beforeNode)
    }
  })

  if (pendingLoads.size > 0) {
    const signal = new AbortController().signal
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
      if (editor.sessionGeneration !== session) return
      const loaded = results.filter((item): item is NonNullable<typeof item> => !!item)
      if (!loaded.length) return
      editor.change(label, draft => {
        for (const { fontId, resource, targets } of loaded) {
          draft.fonts = withFontResource(draft.fonts, fontId, resource)
          for (const target of targets) {
            const node = draft.nodes[target.nodeId]
            if (!node || node.kind !== 'text' || node.locked) continue
            if ((node.textStyle?.fontId ?? 'default') !== fontId) {
              unbindNodeProperties(node, ['textStyle.fontId'])
            }
            applyWholeTextStyle(node, { fontId })
          }
        }
      }, undefined, undefined, 'user', 'other', undefined, true)
    })
  }

  return editor.state.version !== version
}

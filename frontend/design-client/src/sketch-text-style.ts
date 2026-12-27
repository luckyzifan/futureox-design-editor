/** Sketch 2026.4.1 Text Shared Styles, Include Color/Alignment/Corners, and Layer > Shared Style (11 commands). */
import { editInstanceOverride, instanceDescendantSource } from './components'
import { emptySystem, variableValue } from './design-system'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { uid, type DesignDocument, type DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { hasControlCharacters } from './shared/text'
import { editableAsset } from './sketch-assets'
import {
  bumpStyleEffectsSchema,
  captureLayerStyle,
  copyLayerStyle,
  hasActiveProtectedStyleConsumer,
  isSketchStyleOverrideBlocked,
  linkedLayerStyle,
  reconcileUpdatedStyleBindings,
  resetSketchLayerStyle,
  updateSketchLayerStyle,
  type LayerStyle,
} from './sketch-layer-style'
import { captureSharedContext, readSharedStyleContext, writeSharedStyleContext } from './sketch-shared-context'
import { readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { assetLink, editLibrary, unlinkAsset } from './sketch-library-links'
import { inheritSketchTypography } from './sketch-library-resources'
import { sketchLayerPreference } from './sketch-layer-preference'
import { defaultSharedCorners } from './sketch-shared-corners'
import {
  applyAssetTextStyle,
  captureTextStyle,
  editAssetStyles,
  isSketchTextStyleOverridden,
  linkedTextStyle,
  type Typography,
} from './sketch-shared-style'
import { clearSketchStyleBindings, clearSketchTextRunStyleBindings } from './sketch-style-variable-bindings'
import { pageOfNode } from './canvas-navigation'
import { equalValue } from './document-patch'

export { captureTextStyle, isSketchTextStyleOverridden, linkedTextStyle }

export const sketchSharedStyleCommandIds = [
  'sketch-style-create',
  'sketch-style-rename',
  'sketch-style-detach',
  'sketch-style-update',
  'sketch-style-reset',
  'sketch-style-unlink',
  'sketch-style-unlink-update',
  'sketch-style-include-corners',
  'sketch-style-include-color',
  'sketch-style-include-alignment',
  'sketch-style-select-layers',
  'sketch-style-open-assets',
] as const

export type SketchSharedStyleCommand = (typeof sketchSharedStyleCommandIds)[number]

export function isSketchSharedStyleCommand(command: string): command is SketchSharedStyleCommand {
  return (sketchSharedStyleCommandIds as readonly string[]).includes(command)
}

export function applySketchTextStyle(doc: DesignDocument, node: DesignNode, id: string, style: LayerStyle) {
  if (style.kind !== 'text' || node.kind !== 'text') return
  applyAssetTextStyle(doc, node, id, style.value as Typography)
  delete node.sketchTextStyleOverridden
  node.styleRefs = { ...node.styleRefs, textStyle: id }
}

/** Sketch keeps the shared text style link while local typography is edited. */
export function keepSketchTextStyleEdit(doc: DesignDocument, node: DesignNode, before: DesignNode | undefined) {
  if (!before || node.kind !== 'text' || node.sketchTextStyleOverridden || node.instance || node.instanceOrigin) return
  const linked = linkedTextStyle(doc, node)
  if (!linked) return
  const shared = linked.style.value as Typography
  const colorChanged = shared.includeColor !== false && shared.color !== undefined && !equalValue(node.fills, before.fills)
  const changed = before.fontSize !== node.fontSize || colorChanged ||
    !equalValue(node.textStyle, before.textStyle) || !equalValue(node.textRuns, before.textRuns)
  if (!changed) return
  node.sketchTextStyleOverridden = true
  if (doc.schemaVersion < 26) doc.schemaVersion = 26
}

const SKETCH_STYLE_HISTORY_LABELS: Record<InterfaceLocale, {
  detachText: string
  resetText: string
  updateText: string
  createText: string
  renameShared: string
  createLayer: string
  detachLayer: string
}> = {
  'zh-CN': {
    detachText: '解除字符样式',
    resetText: '还原字符样式',
    updateText: '更新字符样式',
    createText: '保存字符样式',
    renameShared: '重命名共享样式',
    createLayer: '保存共享样式',
    detachLayer: '解除图层样式',
  },
  en: {
    detachText: 'Detach Text Style',
    resetText: 'Reset Text Style',
    updateText: 'Update Text Style',
    createText: 'Save Text Style',
    renameShared: 'Rename Shared Style',
    createLayer: 'Save Shared Style',
    detachLayer: 'Detach Layer Style',
  },
}

function sketchStyleHistoryLabels() {
  return SKETCH_STYLE_HISTORY_LABELS[interfacePreference.getSnapshot().locale]
}

function mutableSingleSelection(editor: Editor): DesignNode | undefined {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || editor.state.selection.length !== 1) return undefined
  const id = editor.state.selection[0]
  if (editor.topSelection()[0] !== id) return undefined
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return undefined
  const node = doc.nodes[id]
  if (!node || node.instance) return undefined
  const parents = editor.parentMap()
  const scope = createProtectedNodeScope(doc, parents)
  if (isEffectivelyLocked(doc, node.id, parents) || isEffectivelyHidden(doc, node.id, parents) || protectedNodeReason(doc, node.id, scope) !== null) return undefined
  if (isSketchStyleOverrideBlocked(doc, node, parents, node.kind === 'text' ? 'text' : 'layer', scope)) return undefined
  return node
}

function canMutateDraftStyleNode(
  draft: DesignDocument,
  pageId: string,
  node: DesignNode | undefined,
  category: 'layer' | 'text',
): node is DesignNode {
  if (!node || node.instance || isProtectedPage(draft, pageId)) return false
  const parents = allParents(draft)
  const scope = createProtectedNodeScope(draft, parents)
  if (isEffectivelyLocked(draft, node.id, parents) || isEffectivelyHidden(draft, node.id, parents) || protectedNodeReason(draft, node.id, scope) !== null) return false
  return !isSketchStyleOverrideBlocked(draft, node, parents, category, scope)
}

function clearInstanceTextOverrideBindings(fields: Record<string, unknown>, includeColor: boolean) {
  const raw = fields.bindings
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const prefixes = [
    'fontSize', 'textStyle.fontId', 'textStyle.weight', 'textStyle.italic',
    'textStyle.textCase', 'textStyle.letterSpacing', 'textStyle.lineHeight',
    'textStyle.lineHeightPixels', 'textStyle.paragraphSpacing', 'textStyle.paragraphIndent',
    'textStyle.align', 'textStyle.verticalAlign',
  ]
  if (includeColor) prefixes.push('fills')
  const next = { ...(raw as Record<string, string>) }
  let changed = false
  for (const key of Object.keys(next)) {
    const runColor = includeColor && /^textRuns\.\d+\.color(?:\.|$)/.test(key)
    const runTypo = /^textRuns\.\d+\.(?:fontId|fontSize|weight|italic|letterSpacing|textCase|lineHeight|features|variations|underline|strikethrough)(?:\.|$)/.test(key)
    if (runColor || runTypo || prefixes.some(prefix => key === prefix || key.startsWith(`${prefix}.`))) {
      delete next[key]
      changed = true
    }
  }
  if (!changed) return
  if (Object.keys(next).length) fields.bindings = next
  else delete fields.bindings
}

function detachInstanceStyleRef(
  draft: DesignDocument,
  selected: DesignNode,
  channel: 'textStyle' | 'fills',
) {
  const sourceNode = instanceDescendantSource(draft, selected.id)
  const nextRefs = { ...(selected.styleRefs ?? {}) }
  delete nextRefs[channel]
  editInstanceOverride(draft, selected.id, fields => {
    if (channel === 'textStyle') {
      if (sourceNode && selected.fontSize !== sourceNode.fontSize) fields.fontSize = selected.fontSize
      if (sourceNode && !equalValue(selected.textStyle, sourceNode.textStyle)) fields.textStyle = cloneValue(selected.textStyle)
      if (sourceNode && !equalValue(selected.fills, sourceNode.fills)) fields.fills = cloneValue(selected.fills)
      if (sourceNode && !equalValue(selected.textRuns, sourceNode.textRuns)) fields.textRuns = cloneValue(selected.textRuns)
      delete fields.sketchTextStyleOverridden
    } else {
      if (sourceNode && !equalValue(selected.fills, sourceNode.fills)) fields.fills = cloneValue(selected.fills)
      if (sourceNode && !selected.styleRefs?.strokes && !equalValue(selected.strokes, sourceNode.strokes)) fields.strokes = cloneValue(selected.strokes)
      if (sourceNode && !selected.styleRefs?.effects && !equalValue(selected.effects, sourceNode.effects)) fields.effects = cloneValue(selected.effects)
      delete fields.sketchLayerStyleOverridden
    }
    if (equalValue(sourceNode?.styleRefs ?? {}, nextRefs)) delete fields.styleRefs
    else fields.styleRefs = nextRefs
  })
}

export function detachSketchTextStyle(editor: Editor): boolean {
  const node = mutableSingleSelection(editor)
  if (!node || !linkedTextStyle(editor.state.doc, node)) return false
  if (!commitPendingEdits(editor)) return false
  const pageId = editor.state.page
  const res = editor.change(sketchStyleHistoryLabels().detachText, draft => {
    const selected = draft.nodes[node.id]
    if (!canMutateDraftStyleNode(draft, pageId, selected, 'text') || selected.kind !== 'text' || !selected.styleRefs?.textStyle) return
    if (selected.instanceOrigin) {
      detachInstanceStyleRef(draft, selected, 'textStyle')
      return
    }
    delete selected.styleRefs.textStyle
    delete selected.sketchTextStyleOverridden
    if (!Object.keys(selected.styleRefs).length) delete selected.styleRefs
  })
  return res.status === 'committed'
}

export function resetSketchTextStyle(editor: Editor): boolean {
  const node = mutableSingleSelection(editor)
  const linked = node ? linkedTextStyle(editor.state.doc, node) : undefined
  if (!node || !linked) return false
  if (!commitPendingEdits(editor)) return false
  const pageId = editor.state.page
  const res = editor.change(sketchStyleHistoryLabels().resetText, draft => {
    const selected = draft.nodes[node.id]
    const style = draft.designSystem?.styles[linked.id]
    if (!canMutateDraftStyleNode(draft, pageId, selected, 'text') || selected.kind !== 'text' || style?.kind !== 'text') return
    if (selected.instanceOrigin) {
      const typ = style.value as Typography
      const includeColor = typ.includeColor !== false && typ.color !== undefined && !selected.styleRefs?.fills
      const sourceNode = instanceDescendantSource(draft, selected.id)
      const nextRefs = { ...(selected.styleRefs ?? {}), textStyle: linked.id }
      editInstanceOverride(draft, selected.id, fields => {
        delete fields.fontSize
        delete fields.textStyle
        delete fields.textRuns
        if (includeColor) delete fields.fills
        delete fields.sketchTextStyleOverridden
        clearInstanceTextOverrideBindings(fields, includeColor)
        if (equalValue(sourceNode?.styleRefs ?? {}, nextRefs)) delete fields.styleRefs
        else fields.styleRefs = nextRefs
      })
      return
    }
    applyAssetTextStyle(draft, selected, linked.id, style.value as Typography)
    delete selected.sketchTextStyleOverridden
  })
  return res.status === 'committed' || res.status === 'unchanged'
}

export function updateSketchTextStyle(editor: Editor, styleId?: string): boolean {
  const node = mutableSingleSelection(editor)
  if (!node || node.kind !== 'text') return false
  const targetId = styleId ?? node.styleRefs?.textStyle
  if (!targetId) return false
  const doc = editor.state.doc
  const style = doc.designSystem?.styles[targetId]
  if (!style || style.kind !== 'text' || !editableAsset(doc, 'text', targetId)) return false
  const initialScope = createProtectedNodeScope(doc, editor.parentMap())
  if (hasActiveProtectedStyleConsumer(doc, targetId, 'textStyle', initialScope)) return false
  if (!commitPendingEdits(editor)) return false
  const pageId = editor.state.page
  const res = editor.change(sketchStyleHistoryLabels().updateText, draft => {
    const source = draft.nodes[node.id]
    const current = draft.designSystem?.styles[targetId]
    if (!canMutateDraftStyleNode(draft, pageId, source, 'text') || source.kind !== 'text' || current?.kind !== 'text') return
    const draftParents = allParents(draft)
    const protectedScope = createProtectedNodeScope(draft, draftParents)
    if (hasActiveProtectedStyleConsumer(draft, targetId, 'textStyle', protectedScope)) return
    const previousValue = cloneValue(current.value) as Typography
    const resolvedPreviousValue = cloneValue(previousValue)
    const draftSystem = draft.designSystem
    if (current.bindings && draftSystem) {
      const resolveBound = (varId: string) => {
        try {
          return variableValue(draftSystem, varId)
        } catch {
          return undefined
        }
      }
      for (const [path, varId] of Object.entries(current.bindings)) {
        const resolved = resolveBound(varId)
        if (resolved === undefined) continue
        if (path === 'fontSize' && typeof resolved === 'number') resolvedPreviousValue.fontSize = resolved
        else if (path.startsWith('textStyle.')) {
          const key = path.slice('textStyle.'.length) as keyof Typography
          ;(resolvedPreviousValue as Record<string, unknown>)[key] = resolved
        }
      }
    }
    const next = captureTextStyle(source, current.name, previousValue)
    const nextValue = next.value as Typography
    const nextBindings = reconcileUpdatedStyleBindings(
      draft,
      source,
      current,
      next,
      source.styleRefs?.textStyle === targetId,
      draftParents,
    )
    Object.assign(current, next)
    if (nextBindings) current.bindings = nextBindings
    else delete current.bindings
    if (draft.schemaVersion < 4) draft.schemaVersion = 4
    const includeColor = nextValue.includeColor !== false && nextValue.color !== undefined
    const includeAlignment = nextValue.includeAlignment !== false
    if (source.instanceOrigin) {
      const sourceNode = instanceDescendantSource(draft, source.id)
      const nextRefs = { ...(source.styleRefs ?? {}), textStyle: targetId }
      editInstanceOverride(draft, source.id, fields => {
        delete fields.fontSize
        delete fields.textStyle
        delete fields.textRuns
        if (includeColor && !source.styleRefs?.fills) delete fields.fills
        delete fields.sketchTextStyleOverridden
        clearInstanceTextOverrideBindings(fields, includeColor && !source.styleRefs?.fills)
        if (equalValue(sourceNode?.styleRefs ?? {}, nextRefs)) delete fields.styleRefs
        else fields.styleRefs = nextRefs
      })
    } else {
      source.styleRefs = { ...source.styleRefs, textStyle: targetId }
      delete source.sketchTextStyleOverridden
      const clearFields = ['fontSize', 'textStyle.fontId', 'textStyle.weight', 'textStyle.italic',
        'textStyle.textCase', 'textStyle.letterSpacing', 'textStyle.lineHeight',
        'textStyle.lineHeightPixels', 'textStyle.paragraphSpacing', 'textStyle.paragraphIndent']
      if (includeAlignment) clearFields.push('textStyle.align', 'textStyle.verticalAlign')
      if (includeColor && !source.styleRefs.fills) clearFields.push('fills')
      clearSketchStyleBindings(source, clearFields)
      clearSketchTextRunStyleBindings(source, includeColor && !source.styleRefs.fills)
    }
    const hadResolvedDelta = !equalValue(resolvedPreviousValue, previousValue)
    for (const candidate of Object.values(draft.nodes)) {
      if (candidate.kind !== 'text' || candidate.instanceOrigin || candidate.styleRefs?.textStyle !== targetId) continue
      if (candidate.id === source.id || candidate.sketchTextStyleOverridden) continue
      if (protectedNodeReason(draft, candidate.id, protectedScope) !== null) continue
      if (isEffectivelyLocked(draft, candidate.id, draftParents)) continue
      inheritSketchTypography(candidate, previousValue, nextValue)
      if (hadResolvedDelta) inheritSketchTypography(candidate, resolvedPreviousValue, nextValue)
    }
  })
  return res.status === 'committed' || res.status === 'unchanged'
}

export function createSketchTextStyle(editor: Editor, name: string): string | null {
  const title = name.trim()
  const node = mutableSingleSelection(editor)
  if (!title || title.length > 512 || hasControlCharacters(title) || !node || node.kind !== 'text') return null
  if (!commitPendingEdits(editor)) return null
  let createdId: string | null = null
  const pageId = editor.state.page
  const res = editor.change(sketchStyleHistoryLabels().createText, draft => {
    const selected = draft.nodes[node.id]
    if (!canMutateDraftStyleNode(draft, pageId, selected, 'text') || selected.kind !== 'text') return
    const system = (draft.designSystem ??= emptySystem())
    const id = uid()
    system.styles[id] = captureTextStyle(selected, title)
    if (selected.instanceOrigin) {
      const nextRefs = { ...(selected.styleRefs ?? {}), textStyle: id }
      editInstanceOverride(draft, selected.id, fields => {
        fields.styleRefs = nextRefs
        delete fields.sketchTextStyleOverridden
      })
    } else {
      selected.styleRefs = { ...selected.styleRefs, textStyle: id }
      delete selected.sketchTextStyleOverridden
    }
    if (draft.schemaVersion < 4) draft.schemaVersion = 4
    createdId = id
  })
  return res.status === 'committed' ? createdId : null
}

/** Select all layers on the current page using the active shared style. */
export function selectLayersUsingSharedStyle(
  editor: Editor,
  explicit?: { category: 'layer' | 'text'; styleId: string },
): string[] {
  const doc = editor.state.doc
  const page = editor.state.page
  let category = explicit?.category
  let styleId = explicit?.styleId
  if (!styleId || !category) {
    const first = editor.state.selection.length === 1 ? doc.nodes[editor.state.selection[0]] : undefined
    if (!first) return []
    const textLink = linkedTextStyle(doc, first)
    const layerLink = linkedLayerStyle(doc, first)
    if (textLink) {
      category = 'text'
      styleId = textLink.id
    } else if (layerLink) {
      category = 'layer'
      styleId = layerLink.id
    } else {
      const strokeId = first.styleRefs?.strokes
      const effectId = first.styleRefs?.effects
      const strokeStyle = strokeId ? doc.designSystem?.styles[strokeId] : undefined
      const effectStyle = effectId ? doc.designSystem?.styles[effectId] : undefined
      if (strokeId && strokeStyle && strokeStyle.kind !== 'text') {
        category = 'layer'
        styleId = strokeId
      } else if (effectId && effectStyle && effectStyle.kind !== 'text') {
        category = 'layer'
        styleId = effectId
      }
    }
  }
  if (!styleId || !category) return []
  // One topology read for the whole scan; pageOfNode rebuilds it per call.
  const parents = editor.parentMap()
  const matches = Object.values(doc.nodes)
    .filter(n => {
      if (n.instanceOrigin || isEffectivelyHidden(doc, n.id, parents) || pageOfNode(doc, n.id, parents) !== page) return false
      return category === 'text'
        ? n.kind === 'text' && n.styleRefs?.textStyle === styleId
        : n.styleRefs?.fills === styleId || n.styleRefs?.strokes === styleId || n.styleRefs?.effects === styleId
    })
    .map(n => n.id)
  if (matches.length) editor.select(matches)
  const en = interfacePreference.getSnapshot().locale === 'en'
  editor.notify(
    matches.length
      ? (en ? `Selected ${matches.length} layer(s) using style` : `已选中 ${matches.length} 个使用此样式的图层`)
      : (en ? 'No layers on this page use this style' : '当前页面没有图层使用此样式'),
  )
  return matches
}

// ── Open in Assets View request bus ──────────────────────────────────────────

export type OpenAssetCategory = 'layer' | 'text' | 'color'
export type OpenAssetRequest = { category: OpenAssetCategory; assetId: string; seq: number }
let openAssetSeq = 1
const openAssetListeners = new Set<(req: OpenAssetRequest) => void>()

export function subscribeOpenAssetInView(listener: (req: OpenAssetRequest) => void) {
  openAssetListeners.add(listener)
  return () => { openAssetListeners.delete(listener) }
}

export function requestOpenAssetInView(category: OpenAssetCategory, assetId: string): boolean {
  const req: OpenAssetRequest = { category, assetId, seq: openAssetSeq++ }
  for (const listener of [...openAssetListeners]) listener(req)
  return openAssetListeners.size > 0
}

export type SketchStyleRenameRequest = { category: 'layer' | 'text'; styleId: string; currentName: string; seq: number }
let renameStyleSeq = 1
const renameStyleListeners = new Set<(req: SketchStyleRenameRequest) => void>()

export function subscribeSketchStyleRename(listener: (req: SketchStyleRenameRequest) => void) {
  renameStyleListeners.add(listener)
  return () => { renameStyleListeners.delete(listener) }
}

export function requestSketchStyleRename(category: 'layer' | 'text', styleId: string, currentName: string): boolean {
  const req: SketchStyleRenameRequest = { category, styleId, currentName, seq: renameStyleSeq++ }
  for (const listener of [...renameStyleListeners]) listener(req)
  return renameStyleListeners.size > 0
}

/** Rename a local shared style; library and foreign styles stay read-only. */
export function renameSketchSharedStyle(editor: Editor, styleId: string, rawName: string): boolean {
  const name = rawName.trim()
  const style = editor.state.doc.designSystem?.styles[styleId]
  if (editor.readOnly || !name || name.length > 512 || hasControlCharacters(name) || !style) return false
  const category = style.kind === 'text' ? 'text' : 'layer'
  if (!editableAsset(editor.state.doc, category, styleId)) return false
  if (style.name === name) return true
  if (!commitPendingEdits(editor)) return false
  const result = editor.change(sketchStyleHistoryLabels().renameShared, draft => {
    const target = draft.designSystem?.styles[styleId]
    if (target) target.name = name
  })
  return result.status === 'committed' || result.status === 'unchanged'
}

export type SketchSharedStyleMenuState = {
  kind: 'none' | 'layer' | 'text'
  linked: boolean
  library: boolean
  overridden: boolean
  includeCorners: boolean
  includeColor: boolean
  includeAlignment: boolean
}

export function sketchSharedStyleMenuState(editor: Editor): SketchSharedStyleMenuState {
  const empty: SketchSharedStyleMenuState = {
    kind: 'none',
    linked: false,
    library: false,
    overridden: false,
    includeCorners: false,
    includeColor: true,
    includeAlignment: true,
  }
  const node = mutableSingleSelection(editor)
  if (!node || node.kind === 'slice') return empty
  const doc = editor.state.doc
  if (node.kind === 'text') {
    const linked = linkedTextStyle(doc, node)
    const typ = linked?.style.value as Typography | undefined
    return {
      kind: 'text',
      linked: !!linked,
      library: !!(linked && assetLink(doc, 'text', linked.id)),
      overridden: !!linked && isSketchTextStyleOverridden(doc, node),
      includeCorners: false,
      includeColor: typ ? typ.includeColor !== false : true,
      includeAlignment: typ ? typ.includeAlignment !== false : true,
    }
  }
  const linked = linkedLayerStyle(doc, node)
  return {
    kind: 'layer',
    linked: !!linked,
    library: !!(linked && assetLink(doc, 'layer', linked.id)),
    overridden: !!linked && !!node.sketchLayerStyleOverridden,
    includeCorners: !!linked?.style.sketchCorners?.enabled,
    includeColor: true,
    includeAlignment: true,
  }
}

export function editSketchSharedStyle(editor: Editor, command: SketchSharedStyleCommand): boolean {
  if (interfacePreference.getSnapshot().uiMode !== 'sketch') return false
  const node = mutableSingleSelection(editor)
  if (!node || node.kind === 'slice') return false
  const doc = editor.state.doc
  const isText = node.kind === 'text'
  const textLink = isText ? linkedTextStyle(doc, node) : undefined
  const layerLink = !isText ? linkedLayerStyle(doc, node) : undefined
  const activeId = isText ? textLink?.id : layerLink?.id
  const activeCategory: 'text' | 'layer' = isText ? 'text' : 'layer'
  const libraryRef = activeId ? assetLink(doc, activeCategory, activeId) : undefined

  switch (command) {
    case 'sketch-style-create': {
      const title = node.name.trim() || (isText ? 'Text Style' : 'Layer Style')
      if (title.length > 512 || hasControlCharacters(title)) return false
      if (isText) return createSketchTextStyle(editor, title) !== null
      if (!commitPendingEdits(editor)) return false
      const pageId = editor.state.page
      return editor.change(sketchStyleHistoryLabels().createLayer, draft => {
        const selected = draft.nodes[node.id]
        if (!canMutateDraftStyleNode(draft, pageId, selected, 'layer')) return
        const system = (draft.designSystem ??= emptySystem())
        const id = uid()
        if (selected.instanceOrigin) {
          const captured = captureLayerStyle(selected, title, sketchLayerPreference.getSnapshot().newLayerStyleIncludeCorners)
          system.styles[id] = captured
          if (selected.sketchFade) writeSharedStyleFade(draft, id, selected.sketchFade)
          writeSharedStyleContext(draft, id, captureSharedContext(selected))
          const nextRefs = { ...(selected.styleRefs ?? {}), fills: id }
          editInstanceOverride(draft, selected.id, fields => {
            fields.styleRefs = nextRefs
            delete fields.sketchLayerStyleOverridden
          })
          draft.schemaVersion = Math.max(12, draft.schemaVersion) as DesignDocument['schemaVersion']
          bumpStyleEffectsSchema(draft, captured.effects, selected.sketchFade)
          return
        }
        const previousKey = selected.styleRefs?.fills
        const previous = system.styles[previousKey || '']
        if (previous?.kind === 'paint' && !selected.sketchLayerStyleOverridden)
          copyLayerStyle(selected, previous, previousKey ? readSharedStyleFade(draft, previousKey) : undefined, draft, previousKey ? readSharedStyleContext(draft, previousKey) : undefined)
        delete selected.sketchLayerStyleOverridden
        const captured = captureLayerStyle(selected, title, sketchLayerPreference.getSnapshot().newLayerStyleIncludeCorners)
        system.styles[id] = captured
        if (selected.sketchFade) writeSharedStyleFade(draft, id, selected.sketchFade)
        writeSharedStyleContext(draft, id, captureSharedContext(selected))
        selected.styleRefs = { ...selected.styleRefs, fills: id }
        draft.schemaVersion = Math.max(12, draft.schemaVersion) as DesignDocument['schemaVersion']
        bumpStyleEffectsSchema(draft, captured.effects, selected.sketchFade)
      }).status === 'committed'
    }
    case 'sketch-style-rename': {
      if (!activeId || libraryRef) return false
      const style = doc.designSystem?.styles[activeId]
      if (!style || !editableAsset(doc, activeCategory, activeId)) return false
      return requestSketchStyleRename(activeCategory, activeId, style.name)
    }
    case 'sketch-style-detach': {
      if (isText) return detachSketchTextStyle(editor)
      if (!layerLink) return false
      if (!commitPendingEdits(editor)) return false
      const pageId = editor.state.page
      return editor.change(sketchStyleHistoryLabels().detachLayer, draft => {
        const selected = draft.nodes[node.id]
        if (!canMutateDraftStyleNode(draft, pageId, selected, 'layer') || selected.styleRefs?.fills !== layerLink.id) return
        if (selected.instanceOrigin) {
          detachInstanceStyleRef(draft, selected, 'fills')
          return
        }
        delete selected.sketchLayerStyleOverridden
        delete selected.styleRefs.fills
        if (!Object.keys(selected.styleRefs).length) delete selected.styleRefs
      }).status === 'committed'
    }
    case 'sketch-style-update':
      if (libraryRef) return false
      return isText ? updateSketchTextStyle(editor) : updateSketchLayerStyle(editor)
    case 'sketch-style-reset':
      return isText ? resetSketchTextStyle(editor) : resetSketchLayerStyle(editor)
    case 'sketch-style-unlink':
      if (!libraryRef) return false
      if (!commitPendingEdits(editor)) return false
      return !!unlinkAsset(editor, doc, libraryRef)
    case 'sketch-style-unlink-update':
      if (!libraryRef) return false
      if (!commitPendingEdits(editor)) return false
      return !!unlinkAsset(editor, doc, libraryRef, node.id)
    case 'sketch-style-include-corners': {
      if (!layerLink || libraryRef) return false
      const enabled = !layerLink.style.sketchCorners?.enabled
      return editAssetStyles(editor, doc, [layerLink.id], style => {
        ;(style.sketchCorners ??= defaultSharedCorners()).enabled = enabled
      })
    }
    case 'sketch-style-include-color': {
      if (!textLink || libraryRef) return false
      const next = (textLink.style.value as Typography).includeColor === false
      return editAssetStyles(editor, doc, [textLink.id], style => {
        const val = style.value as Typography
        if (next) delete val.includeColor
        else val.includeColor = false
      })
    }
    case 'sketch-style-include-alignment': {
      if (!textLink || libraryRef) return false
      const next = (textLink.style.value as Typography).includeAlignment === false
      return editAssetStyles(editor, doc, [textLink.id], style => {
        const val = style.value as Typography
        if (next) delete val.includeAlignment
        else val.includeAlignment = false
      })
    }
    case 'sketch-style-select-layers':
      return selectLayersUsingSharedStyle(editor).length > 0
    case 'sketch-style-open-assets': {
      if (activeId) {
        if (libraryRef) {
          editLibrary(editor, libraryRef)
          return true
        }
        return requestOpenAssetInView(activeCategory, activeId)
      }
      for (const [path, variableId] of Object.entries(node.bindings ?? {})) {
        if (!/(?:^|\.)color$/.test(path)) continue
        if (doc.designSystem?.variables[variableId]?.kind === 'color')
          return requestOpenAssetInView('color', variableId)
      }
      return false
    }
  }
}

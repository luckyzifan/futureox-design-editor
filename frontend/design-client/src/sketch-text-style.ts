/** Sketch 2026.4.1 Text Shared Styles, Include Color/Alignment/Corners, and Layer > Shared Style (11 commands). */
import { emptySystem } from './design-system'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { interfacePreference } from './interface-preference'
import { defaultTextStyle, uid, type DesignDocument, type DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { hasControlCharacters } from './shared/text'
import { editableAsset } from './sketch-assets'
import {
  bumpStyleEffectsSchema,
  captureLayerStyle,
  copyLayerStyle,
  linkedLayerStyle,
  resetSketchLayerStyle,
  updateSketchLayerStyle,
  type LayerStyle,
} from './sketch-layer-style'
import { readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { assetLink, editLibrary, unlinkAsset } from './sketch-library-links'
import { inheritSketchTypography } from './sketch-library-resources'
import { sketchLayerPreference } from './sketch-layer-preference'
import { defaultSharedCorners } from './sketch-shared-corners'
import { applyAssetTextStyle, editAssetStyles, type Typography } from './sketch-shared-style'
import { clearSketchStyleBindings, clearSketchTextRunStyleBindings } from './sketch-style-variable-bindings'
import { pageOfNode } from './canvas-navigation'
import { equalValue } from './document-patch'
import { wholeTextRunValues } from './text'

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

export function captureTextStyle(node: DesignNode, name: string, existing?: Typography): LayerStyle {
  const {
    wrap: _wrap,
    wrapStyle: _wrapStyle,
    truncation: _truncation,
    maxLines: _maxLines,
    lineBoxBaseline: _lineBoxBaseline,
    writingMode: _writingMode,
    direction: _direction,
    ...typography
  } = { ...defaultTextStyle(), ...cloneValue(node.textStyle) }
  const solid = node.fills.find(f => f.kind === 'solid' && f.visible) ?? node.fills[0]
  const hasWhole = (field: 'underline' | 'strikethrough') =>
    node.text.length > 0 && wholeTextRunValues(node, run => !!run?.[field]).every(Boolean)
  const defaults = sketchLayerPreference.getSnapshot()
  const includeColor = existing ? existing.includeColor !== false : defaults.newTextStyleIncludeColor
  const includeAlignment = existing ? existing.includeAlignment !== false : defaults.newTextStyleIncludeAlignment
  const value: Typography = {
    ...typography,
    wrap: false,
    fontSize: node.fontSize,
    ...(hasWhole('underline') ? { underline: true } : {}),
    ...(hasWhole('strikethrough') ? { strikethrough: true } : {}),
    ...(solid?.kind === 'solid' ? { color: solid.color } : existing?.color ? { color: existing.color } : {}),
    // Sketch excludes Color and Alignment by default for new Text Styles;
    // existing styles keep their authored include flags (absent means included).
    ...(existing?.includeColor !== undefined ? { includeColor: existing.includeColor } : !existing && !includeColor ? { includeColor: false } : {}),
    ...(existing?.includeAlignment !== undefined ? { includeAlignment: existing.includeAlignment } : !existing && !includeAlignment ? { includeAlignment: false } : {}),
  }
  return { kind: 'text', name, value }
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

export function linkedTextStyle(doc: DesignDocument, node: DesignNode) {
  if (node.kind !== 'text') return undefined
  const id = node.styleRefs?.textStyle
  const style = id && doc.designSystem?.styles[id]
  if (id && style && style.kind === 'text') return { id, style }
  return undefined
}

export function isSketchTextStyleOverridden(doc: DesignDocument, node: DesignNode): boolean {
  const linked = linkedTextStyle(doc, node)
  if (!linked) return false
  const shared = linked.style.value as Typography
  const current = { ...defaultTextStyle(), ...node.textStyle }
  if (node.sketchTextStyleOverridden) return true
  if (shared.fontSize !== undefined && Math.abs(node.fontSize - shared.fontSize) > 1e-6) return true
  if (shared.fontId !== undefined && current.fontId !== shared.fontId) return true
  if (shared.weight !== undefined && current.weight !== shared.weight) return true
  if (shared.italic !== undefined && (current.italic ?? false) !== shared.italic) return true
  if (shared.textCase !== undefined && (current.textCase ?? 'original') !== shared.textCase) return true
  if (shared.letterSpacing !== undefined && Math.abs(current.letterSpacing - shared.letterSpacing) > 1e-6) return true
  if (shared.lineHeightPixels !== undefined) {
    if (current.lineHeightPixels === undefined || Math.abs(current.lineHeightPixels - shared.lineHeightPixels) > 1e-6) return true
  } else if (shared.lineHeight !== undefined && Math.abs(current.lineHeight - shared.lineHeight) > 1e-6) {
    return true
  }
  if (shared.paragraphSpacing !== undefined && (current.paragraphSpacing ?? 0) !== shared.paragraphSpacing) return true
  if (shared.paragraphIndent !== undefined && (current.paragraphIndent ?? 0) !== shared.paragraphIndent) return true
  if (shared.includeAlignment !== false && shared.align !== undefined && current.align !== shared.align) return true
  if (shared.includeAlignment !== false && shared.verticalAlign !== undefined &&
      (current.verticalAlign ?? 'top') !== shared.verticalAlign) return true
  if (shared.includeColor !== false && shared.color !== undefined) {
    const primaryColor = node.fills[0]?.kind === 'solid' ? node.fills[0].color : undefined
    if (primaryColor?.toLowerCase() !== shared.color.toLowerCase()) return true
  }
  if (node.text.length > 0) {
    const whole = (field: 'underline' | 'strikethrough') =>
      wholeTextRunValues(node, run => !!run?.[field]).every(Boolean)
    if (!!shared.underline !== whole('underline')) return true
    if (!!shared.strikethrough !== whole('strikethrough')) return true
  }
  return false
}

function mutableSingleSelection(editor: Editor): DesignNode | undefined {
  if (editor.state.busy || editor.interactionActive || editor.state.selection.length !== 1) return undefined
  const id = editor.state.selection[0]
  if (editor.topSelection()[0] !== id) return undefined
  const node = editor.state.doc.nodes[id]
  if (!node || isEffectivelyLocked(editor.state.doc, node.id, editor.parentMap()) || node.instance) return undefined
  return node
}

export function detachSketchTextStyle(editor: Editor): boolean {
  const node = mutableSingleSelection(editor)
  if (!node || !linkedTextStyle(editor.state.doc, node)) return false
  if (!commitPendingEdits(editor)) return false
  const res = editor.change('解除字符样式', draft => {
    const selected = draft.nodes[node.id]
    if (!selected || selected.kind !== 'text' || !selected.styleRefs?.textStyle) return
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
  const res = editor.change('还原字符样式', draft => {
    const selected = draft.nodes[node.id]
    const style = draft.designSystem?.styles[linked.id]
    if (!selected || selected.kind !== 'text' || style?.kind !== 'text') return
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
  const style = editor.state.doc.designSystem?.styles[targetId]
  if (!style || style.kind !== 'text' || !editableAsset(editor.state.doc, 'text', targetId)) return false
  if (!commitPendingEdits(editor)) return false
  const res = editor.change('更新字符样式', draft => {
    const source = draft.nodes[node.id]
    const current = draft.designSystem?.styles[targetId]
    if (!source || source.kind !== 'text' || current?.kind !== 'text') return
    const previousValue = cloneValue(current.value) as Typography
    const next = captureTextStyle(source, current.name, previousValue)
    const nextValue = next.value as Typography
    Object.assign(current, next)
    if (draft.schemaVersion < 4) draft.schemaVersion = 4
    source.styleRefs = { ...source.styleRefs, textStyle: targetId }
    delete source.sketchTextStyleOverridden
    const includeColor = nextValue.includeColor !== false && nextValue.color !== undefined
    const includeAlignment = nextValue.includeAlignment !== false
    const clearFields = ['fontSize', 'textStyle.fontId', 'textStyle.weight', 'textStyle.italic',
      'textStyle.textCase', 'textStyle.letterSpacing', 'textStyle.lineHeight',
      'textStyle.lineHeightPixels', 'textStyle.paragraphSpacing', 'textStyle.paragraphIndent']
    if (includeAlignment) clearFields.push('textStyle.align', 'textStyle.verticalAlign')
    if (includeColor && !source.styleRefs.fills) clearFields.push('fills')
    clearSketchStyleBindings(source, clearFields)
    clearSketchTextRunStyleBindings(source, includeColor && !source.styleRefs.fills)
    const draftParents = allParents(draft)
    for (const candidate of Object.values(draft.nodes)) {
      if (candidate.kind !== 'text' || candidate.instanceOrigin || candidate.styleRefs?.textStyle !== targetId) continue
      if (candidate.id === source.id || candidate.sketchTextStyleOverridden) continue
      if (isEffectivelyLocked(draft, candidate.id, draftParents)) continue
      inheritSketchTypography(candidate, previousValue, nextValue)
    }
  })
  return res.status === 'committed' || res.status === 'unchanged'
}

export function createSketchTextStyle(editor: Editor, name: string): string | null {
  const title = name.trim()
  const node = mutableSingleSelection(editor)
  if (!title || !node || node.kind !== 'text') return null
  if (!commitPendingEdits(editor)) return null
  let createdId: string | null = null
  const res = editor.change('保存字符样式', draft => {
    const selected = draft.nodes[node.id]
    if (!selected || selected.kind !== 'text') return
    const system = (draft.designSystem ??= emptySystem())
    const id = uid()
    system.styles[id] = captureTextStyle(selected, title)
    selected.styleRefs = { ...selected.styleRefs, textStyle: id }
    delete selected.sketchTextStyleOverridden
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
    }
  }
  if (!styleId || !category) return []
  // One topology read for the whole scan; pageOfNode rebuilds it per call.
  const parents = editor.parentMap()
  const matches = Object.values(doc.nodes)
    .filter(n => {
      if (n.instanceOrigin || pageOfNode(doc, n.id, parents) !== page) return false
      return category === 'text'
        ? n.kind === 'text' && n.styleRefs?.textStyle === styleId
        : n.styleRefs?.fills === styleId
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
  const result = editor.change('重命名共享样式', draft => {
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
      if (isText) return createSketchTextStyle(editor, title) !== null
      if (!commitPendingEdits(editor)) return false
      return editor.change('保存共享样式', draft => {
        const selected = draft.nodes[node.id]
        if (!selected || selected.locked) return
        const system = (draft.designSystem ??= emptySystem())
        const id = uid()
        const previousKey = selected.styleRefs?.fills
        const previous = system.styles[previousKey || '']
        if (previous?.kind === 'paint' && !selected.sketchLayerStyleOverridden)
          copyLayerStyle(selected, previous, previousKey ? readSharedStyleFade(draft, previousKey) : undefined, draft)
        delete selected.sketchLayerStyleOverridden
        const captured = captureLayerStyle(selected, title, sketchLayerPreference.getSnapshot().newLayerStyleIncludeCorners)
        system.styles[id] = captured
        if (selected.sketchFade) writeSharedStyleFade(draft, id, selected.sketchFade)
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
      return editor.change('解除图层样式', draft => {
        const selected = draft.nodes[node.id]
        if (!selected || selected.styleRefs?.fills !== layerLink.id) return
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

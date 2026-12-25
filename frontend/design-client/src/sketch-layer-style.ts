import { clearSketchStyleBindings, clearSketchStyleCornerBindings } from './sketch-style-variable-bindings'
import { captureNodeStyleBindings, variableValue, type DesignSystem } from './design-system'
import { applySharedContext, captureSharedContext, readSharedStyleContext, writeSharedStyleContext, type SharedStyleContext } from './sketch-shared-context'
import { applySharedCorners, captureSharedCorners } from './sketch-shared-corners'
import { sketchLayerPreference } from './sketch-layer-preference'
import { applySharedFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Effect, Paint, SketchFade } from './model'
import { commitPendingEdits } from './pending-edits'
import { editableAsset } from './sketch-assets'

export type LayerStyle = DesignSystem['styles'][string]

function effectiveNodeModes(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): Record<string, string> {
  const modes: Record<string, string> = { ...(doc.designSystem?.activeModes ?? {}) }
  const chain: string[] = []
  let cursor: string | undefined = nodeId
  let pageId: string | undefined
  while (cursor) {
    if (doc.nodes[cursor]) {
      chain.unshift(cursor)
      cursor = parents.get(cursor)
    } else {
      pageId = cursor
      break
    }
  }
  const page = pageId ? doc.pages.find(candidate => candidate.id === pageId) : undefined
  if (page?.variableModes) Object.assign(modes, page.variableModes)
  for (const id of chain) {
    const nodeModes = doc.nodes[id]?.variableModes
    if (nodeModes) Object.assign(modes, nodeModes)
  }
  return modes
}

function readPathValue(root: unknown, segments: readonly string[]): unknown {
  let cursor: unknown = root
  for (const segment of segments) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') return undefined
    if (Array.isArray(cursor)) {
      if (!/^\d+$/.test(segment)) return undefined
      cursor = cursor[Number(segment)]
    } else {
      const record = cursor as Record<string, unknown>
      if (!Object.hasOwn(record, segment)) return undefined
      cursor = record[segment]
    }
  }
  return cursor
}

function readStyleSlotValue(style: LayerStyle, source: DesignNode, path: string): unknown {
  if (style.kind === 'paint') {
    const parts = path.split('.')
    if (parts[0] === 'fills') return readPathValue(style.value, parts.slice(1))
    if (parts[0] === 'strokes') return readPathValue(style.strokes ?? [], parts.slice(1))
    if (parts[0] === 'effects') return readPathValue(style.effects ?? [], parts.slice(1))
    return undefined
  }
  if (style.kind === 'text') {
    const value = style.value as Record<string, unknown> | undefined
    if (!value || typeof value !== 'object') return undefined
    if (path === 'fontSize') return value.fontSize
    if (path === 'opacity') return source.opacity
    if (path.startsWith('textStyle.')) return value[path.slice('textStyle.'.length)]
  }
  return undefined
}

function styleBindingMatchesValue(authored: unknown, resolved: unknown): boolean {
  if (typeof authored === 'string' && typeof resolved === 'string') {
    return authored === resolved ||
      (authored.startsWith('#') && resolved.startsWith('#') && authored.toLowerCase() === resolved.toLowerCase())
  }
  if (typeof authored === 'number' && typeof resolved === 'number') {
    return Number.isFinite(authored) && Number.isFinite(resolved) && Math.abs(authored - resolved) <= 1e-6
  }
  if (typeof authored === 'boolean' && typeof resolved === 'boolean') return authored === resolved
  return false
}

/** Reconcile a shared style's variable bindings when updated from a source
 * layer: adopt bindings explicitly present on the source, retain untouched
 * style bindings only when the source is linked to the same style and its
 * captured value still matches the variable, and drop stale bindings so the
 * kernel never snaps updated literal edits back to old variable values (#7253). */
export function reconcileUpdatedStyleBindings(
  doc: DesignDocument,
  source: DesignNode,
  previousStyle: LayerStyle,
  nextStyle: LayerStyle,
  sameStyleLinked: boolean,
  parents: ReadonlyMap<string, string>,
): Record<string, string> | undefined {
  const system = doc.designSystem
  const variables = system?.variables
  const next: Record<string, string> = {}
  const captured = captureNodeStyleBindings(
    nextStyle.kind === 'text' ? 'textStyle' : 'fills',
    source,
    nextStyle.kind === 'paint',
  )
  if (captured && variables) {
    for (const [path, varId] of Object.entries(captured)) {
      if (Object.hasOwn(variables, varId)) next[path] = varId
    }
  }
  if (sameStyleLinked && previousStyle.bindings && system && variables) {
    const modes = effectiveNodeModes(doc, source.id, parents)
    const resolveBound = (varId: string) => {
      try {
        return variableValue(system, varId, modes)
      } catch {
        return undefined
      }
    }
    for (const [path, varId] of Object.entries(previousStyle.bindings)) {
      if (Object.hasOwn(next, path) || !Object.hasOwn(variables, varId)) continue
      const authored = readStyleSlotValue(nextStyle, source, path)
      if (authored === undefined) continue
      const resolved = resolveBound(varId)
      if (resolved !== undefined && styleBindingMatchesValue(authored, resolved)) next[path] = varId
    }
  }
  return Object.keys(next).length ? next : undefined
}

export function bumpStyleEffectsSchema(doc: DesignDocument, effects?: readonly Effect[], fade?: SketchFade) {
  if (fade && doc.schemaVersion < 38) doc.schemaVersion = 38
  if (!effects?.length) return
  for (const fx of effects) {
    if (fx.kind === 'zoom-blur' && doc.schemaVersion < 19) doc.schemaVersion = 19
    else if ((fx.kind === 'gaussian-blur' || fx.kind === 'motion-blur') && doc.schemaVersion < 18) doc.schemaVersion = 18
    else if (fx.colorControls && doc.schemaVersion < 17) doc.schemaVersion = 17
    else if ((fx.gradientBlur || fx.inactiveGradientBlur) && doc.schemaVersion < 9) doc.schemaVersion = 9
    else if ((fx.glass || fx.texture) && doc.schemaVersion < 5) doc.schemaVersion = 5
  }
}

export function captureLayerStyle(node: DesignNode, name: string, includeCorners = true): LayerStyle {
  const corners = includeCorners ? captureSharedCorners(node) : undefined
  return {
    ...(corners ? { sketchCorners: corners } : {}),
    kind: 'paint', name, value: cloneValue(node.fills),
    strokes: cloneValue(node.strokes), effects: cloneValue(node.effects),
  }
}

export function copyLayerStyle(
  node: DesignNode,
  style: LayerStyle,
  fade?: SketchFade,
  doc?: DesignDocument,
  context?: SharedStyleContext,
) {
  clearSketchStyleCornerBindings(node, style.sketchCorners)
  clearSketchStyleBindings(node, ['fills', 'strokes', 'effects'])
  applySharedCorners(node, style.sketchCorners)
  node.fills = cloneValue(style.value as Paint[])
  node.strokes = cloneValue(style.strokes ?? [])
  node.effects = cloneValue(style.effects ?? [])
  if (node.styleRefs) {
    delete node.styleRefs.strokes
    delete node.styleRefs.effects
  }
  if (fade !== undefined) applySharedFade(node, fade, doc)
  if (context !== undefined) applySharedContext(node, context)
  delete node.sketchLayerStyleOverridden
}

export function applySketchLayerStyle(node: DesignNode, id: string, style: LayerStyle, doc?: DesignDocument) {
  const fade = doc ? readSharedStyleFade(doc, id) : undefined
  const context = doc ? readSharedStyleContext(doc, id) : undefined
  copyLayerStyle(node, style, fade, doc, context)
  if (doc && fade === undefined) applySharedFade(node, undefined, doc)
  node.styleRefs = { ...node.styleRefs, fills: id }
}

export function linkedLayerStyle(doc: DesignDocument, node: DesignNode) {
  const id = node.styleRefs?.fills
  const style = id && doc.designSystem?.styles[id]
  if (id && style && style.kind === 'paint') return { id, style }
}

export function keepSketchLayerStyleEdit(doc: DesignDocument, node: DesignNode, before: DesignNode) {
  if (node.sketchLayerStyleOverridden || node.instance || node.instanceOrigin || !linkedLayerStyle(doc, node)) return
  const shared = linkedLayerStyle(doc, node)
  if ((shared && shared.style.sketchCorners?.enabled &&
        (!equalValue(node.cornerStyles, before.cornerStyles) ||
          !equalValue(captureSharedCorners(node), captureSharedCorners(before)))) ||
      !equalValue(node.fills, before.fills) ||
      !equalValue(node.sketchFade, before.sketchFade) ||
      Math.abs(node.opacity - before.opacity) > 1e-6 ||
      node.blend !== before.blend ||
      (!node.styleRefs?.strokes && !equalValue(node.strokes, before.strokes)) ||
      (!node.styleRefs?.effects && !equalValue(node.effects, before.effects))) {
    node.sketchLayerStyleOverridden = true
    if (doc.schemaVersion < 26) doc.schemaVersion = 26
  }
}

function editLayerStyle(editor: Editor, styleId: string | undefined, label: string,
  edit: (doc: DesignDocument, node: DesignNode, id: string, style: LayerStyle) => void,
  requireEditable = false) {
  const { doc, page, selection } = editor.state
  const [id] = selection
  const generation = editor.sessionGeneration
  const selectedStyle = () => {
    if (editor.sessionGeneration !== generation || editor.state.page !== page || editor.state.doc.id !== doc.id ||
        editor.state.selection.length !== 1 || editor.state.selection[0] !== id || editor.interactionActive ||
        editor.state.busy || editor.topSelection()[0] !== id) return
    const selected = editor.state.doc.nodes[id]
    if (!selected || selected.instance || isEffectivelyLocked(editor.state.doc, selected.id, editor.parentMap())) return
    const styleKey = styleId ?? selected.styleRefs?.fills
    const style = styleKey && editor.state.doc.designSystem?.styles[styleKey]
    if (style && style.kind === 'paint' && (!requireEditable || !!editableAsset(editor.state.doc, 'layer', styleKey))) return styleKey
  }
  const linked = selectedStyle()
  if (!linked || !commitPendingEdits(editor) || selectedStyle() !== linked) return false
  const result = editor.change(label, draft => {
    const node = draft.nodes[id]
    const style = draft.designSystem?.styles[linked]
    if (style?.kind === 'paint') edit(draft, node, linked, style)
  })
  return result.status === 'committed' || result.status === 'unchanged'
}

function restoreLayerStyle(
  node: DesignNode,
  style: LayerStyle,
  fade?: SketchFade,
  doc?: DesignDocument,
  context?: SharedStyleContext,
) {
  clearSketchStyleCornerBindings(node, style.sketchCorners)
  clearSketchStyleBindings(node, ['fills', ...(!node.styleRefs?.strokes ? ['strokes'] : []), ...(!node.styleRefs?.effects ? ['effects'] : [])])
  applySharedCorners(node, style.sketchCorners)
  node.fills = cloneValue(style.value as Paint[])
  if (!node.styleRefs?.strokes) node.strokes = cloneValue(style.strokes ?? [])
  if (!node.styleRefs?.effects) node.effects = cloneValue(style.effects ?? [])
  applySharedFade(node, fade, doc)
  applySharedContext(node, context)
  delete node.sketchLayerStyleOverridden
}

export function resetSketchLayerStyle(editor: Editor) {
  return editLayerStyle(editor, undefined, '还原共享样式', (doc, node, id, style) =>
    restoreLayerStyle(node, style, readSharedStyleFade(doc, id), doc, readSharedStyleContext(doc, id)))
}

export function updateSketchLayerStyle(editor: Editor, styleId?: string) {
  return editLayerStyle(editor, styleId, '更新共享样式', (doc, source, id, style) => {
    const updated = captureLayerStyle(source, style.name)
    const previousFade = readSharedStyleFade(doc, id)
    const nextFade = source.sketchFade ? cloneValue(source.sketchFade) : undefined
    const previousContext = readSharedStyleContext(doc, id)
    const nextContext = captureSharedContext(source)
    // Updating paint does not opt a legacy or disabled style into corners.
    if (!style.sketchCorners) delete updated.sketchCorners
    else updated.sketchCorners = cloneValue(style.sketchCorners.enabled
      ? captureSharedCorners(source, style.sketchCorners) ?? style.sketchCorners : style.sketchCorners)
    const draftParents = allParents(doc)
    const nextBindings = reconcileUpdatedStyleBindings(
      doc,
      source,
      style,
      updated,
      source.styleRefs?.fills === id,
      draftParents,
    )
    if (!source.sketchLayerStyleOverridden && equalValue(updated.sketchCorners, style.sketchCorners) &&
        equalValue(updated.value, style.value) &&
        equalValue(updated.strokes, style.strokes ?? []) && equalValue(updated.effects, style.effects ?? []) &&
        equalValue(nextBindings, style.bindings) &&
        equalValue(nextFade, previousFade) && equalValue(nextContext, previousContext)) return
    Object.assign(style, updated)
    if (nextBindings) style.bindings = nextBindings
    else delete style.bindings
    writeSharedStyleFade(doc, id, nextFade)
    writeSharedStyleContext(doc, id, nextContext)
    if (doc.schemaVersion < 12) doc.schemaVersion = 12
    bumpStyleEffectsSchema(doc, updated.effects, nextFade)
    for (const node of Object.values(doc.nodes)) {
      if (node.styleRefs?.fills === id && (!node.sketchLayerStyleOverridden || node.id === source.id) &&
          !isEffectivelyLocked(doc, node.id, draftParents))
        restoreLayerStyle(node, updated, nextFade, doc, nextContext)
    }
  }, true)
}

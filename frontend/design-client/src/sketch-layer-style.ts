import { editInstanceOverride, instanceDescendantSource } from './components'
import { disabledOverrideFields } from './disabled-override-fields'
import { clearSketchStyleBindings, clearSketchStyleCornerBindings } from './sketch-style-variable-bindings'
import { captureNodeStyleBindings, variableValue, type DesignSystem } from './design-system'
import { applySharedContext, captureSharedContext, readSharedStyleContext, writeSharedStyleContext, type SharedStyleContext } from './sketch-shared-context'
import { applySharedCorners, captureSharedCorners } from './sketch-shared-corners'
import { sketchLayerPreference } from './sketch-layer-preference'
import { applySharedFade, readSharedStyleFade, writeSharedStyleFade } from './sketch-shared-fade'
import { syncInstanceOverrideSharedCorners } from './sketch-library-resources'
import { cloneValue } from './draft'
import { equalValue } from './document-patch'
import type { Editor } from './engine'
import { allParents, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Effect, Paint, SketchFade } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
import { editableAsset } from './sketch-assets'
import { readSketchNodeBinding } from './sketch-node-bindings'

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

/** True when a materialized `instanceOrigin` sublayer is disallowed from
 * shared-style overrides by `allowsOverrides: false`, `sketchAllowsOverrides: 'false'`,
 * `disabledOverrideFields`, `component.disabledOverrides`, or a locked/protected owner. */
export function isSketchStyleOverrideBlocked(
  doc: DesignDocument,
  node: DesignNode,
  parents: ParentMap = allParents(doc),
  category: 'layer' | 'text' = node.kind === 'text' ? 'text' : 'layer',
  scope: ProtectedNodeScope = createProtectedNodeScope(doc, parents),
): boolean {
  if (!node.instanceOrigin) return false
  const explicitlyDisallowed = (target: DesignNode | undefined) =>
    !!target && readSketchNodeBinding(doc, target, 'sketchAllowsOverrides') === 'false'
  if (explicitlyDisallowed(node)) return true
  const disabled = disabledOverrideFields(doc, node.id, parents)
  if (disabled) {
    if (category === 'text') {
      if (disabled.has('textStyle')) return true
    } else if (disabled.has('layerStyle') || disabled.has('fillColor') || disabled.has('fills')) {
      return true
    }
  }
  const sourceLeaf = instanceDescendantSource(doc, node.id) ?? doc.nodes[node.instanceOrigin.source]
  if (explicitlyDisallowed(sourceLeaf)) return true
  for (let at: string | undefined = sourceLeaf?.id; at && doc.nodes[at]; at = parents.get(at)) {
    if (doc.nodes[at].component && explicitlyDisallowed(doc.nodes[at])) return true
  }
  let cursor: DesignNode | undefined = node
  for (let guard = 0; cursor?.instanceOrigin && guard < 32; guard++) {
    const owner: DesignNode | undefined = doc.nodes[cursor.instanceOrigin.owner]
    if (!owner?.instance) return true
    if (isEffectivelyLocked(doc, owner.id, parents) || protectedNodeReason(doc, owner.id, scope) !== null) return true
    if (explicitlyDisallowed(owner)) return true
    const master: DesignNode | undefined = doc.nodes[owner.instance.componentId]
    if (!master?.component) return true
    if (explicitlyDisallowed(master)) return true
    const disabledKeys = master.component.disabledOverrides
    if (disabledKeys?.length) {
      const { key, source: sourceId } = cursor.instanceOrigin
      if (disabledKeys.includes(key) || (sourceId && disabledKeys.includes(sourceId))) return true
    }
    cursor = owner
  }
  for (let at: string | undefined = node.id; at && doc.nodes[at]; at = parents.get(at)) {
    const current = doc.nodes[at]
    const compId = current.instance?.componentId
    if (compId && explicitlyDisallowed(doc.nodes[compId])) return true
  }
  return false
}

function clearInstanceOverrideStyleBindings(fields: Record<string, unknown>, prefixes: readonly string[]) {
  const raw = fields.bindings
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const next = { ...(raw as Record<string, string>) }
  let changed = false
  for (const key of Object.keys(next)) {
    if (prefixes.some(prefix => key === prefix || key.startsWith(`${prefix}.`))) {
      delete next[key]
      changed = true
    }
  }
  if (!changed) return
  if (Object.keys(next).length) fields.bindings = next
  else delete fields.bindings
}

function restoreInstanceLayerStyleOverride(
  doc: DesignDocument,
  node: DesignNode,
  styleId: string,
  style: LayerStyle,
  fade?: SketchFade,
) {
  const origin = node.instanceOrigin
  if (!origin) return
  const owner = doc.nodes[origin.owner]
  if (!owner?.instance) return
  const sourceNode = instanceDescendantSource(doc, node.id)
  const resetStrokes = !node.styleRefs?.strokes
  const resetEffects = !node.styleRefs?.effects
  editInstanceOverride(doc, node.id, fields => {
    const prefixes = ['fills']
    if (resetStrokes) prefixes.push('strokes')
    if (resetEffects) prefixes.push('effects')
    if (style.sketchCorners?.enabled && (node.kind === 'rectangle' || node.kind === 'frame')) {
      prefixes.push('radii', 'cornerRadius')
    }
    clearInstanceOverrideStyleBindings(fields, prefixes)
    delete fields.fills
    if (resetStrokes) {
      delete fields.strokes
      delete fields.strokeWeights
    }
    if (resetEffects) delete fields.effects
    delete fields.opacity
    delete fields.blend
    delete fields.sketchLayerStyleOverridden
    if (style.sketchCorners?.enabled) {
      delete fields.radii
      delete fields.smoothing
      delete fields.cornerStyle
      delete fields.cornerStyles
      delete fields.autoCorners
    }
    if (fade !== undefined) {
      if (equalValue(sourceNode?.sketchFade, fade)) delete fields.sketchFade
      else fields.sketchFade = cloneValue(fade)
    } else {
      delete fields.sketchFade
    }
    const nextRefs = { ...(node.styleRefs ?? {}), fills: styleId }
    if (equalValue(sourceNode?.styleRefs ?? {}, nextRefs)) delete fields.styleRefs
    else fields.styleRefs = nextRefs
  })
  if (style.sketchCorners?.enabled && owner.instance.overrides[origin.key]) {
    syncInstanceOverrideSharedCorners(doc, owner, origin.key, style.sketchCorners)
  }
  if (fade && doc.schemaVersion < 38) doc.schemaVersion = 38
}

function hasActiveProtectedStyleConsumer(
  doc: DesignDocument,
  styleId: string,
  channel: 'fills' | 'textStyle',
  scope: ProtectedNodeScope,
): boolean {
  for (const node of Object.values(doc.nodes)) {
    if (node.instanceOrigin) continue
    if (channel === 'fills') {
      if (node.styleRefs?.fills !== styleId || node.sketchLayerStyleOverridden) continue
    } else {
      if (node.kind !== 'text' || node.styleRefs?.textStyle !== styleId || node.sketchTextStyleOverridden) continue
    }
    if (protectedNodeReason(doc, node.id, scope) !== null) return true
  }
  return false
}

export { hasActiveProtectedStyleConsumer }

function editLayerStyle(editor: Editor, styleId: string | undefined, label: string,
  edit: (doc: DesignDocument, node: DesignNode, id: string, style: LayerStyle) => void,
  requireEditable = false) {
  const { doc, page, selection } = editor.state
  const [id] = selection
  const generation = editor.sessionGeneration
  const selectedStyle = () => {
    if (editor.readOnly || editor.sessionGeneration !== generation || editor.state.page !== page || editor.state.doc.id !== doc.id ||
        editor.state.selection.length !== 1 || editor.state.selection[0] !== id || editor.interactionActive ||
        editor.state.busy || editor.topSelection()[0] !== id) return
    const currentDoc = editor.state.doc
    if (isProtectedPage(currentDoc, page)) return
    const selected = currentDoc.nodes[id]
    const parents = editor.parentMap()
    const scope = createProtectedNodeScope(currentDoc, parents)
    if (!selected || selected.instance || isEffectivelyLocked(currentDoc, selected.id, parents) ||
        protectedNodeReason(currentDoc, selected.id, scope) !== null ||
        isSketchStyleOverrideBlocked(currentDoc, selected, parents, 'layer', scope)) return
    const styleKey = styleId ?? selected.styleRefs?.fills
    const style = styleKey && currentDoc.designSystem?.styles[styleKey]
    if (!style || style.kind !== 'paint') return
    if (requireEditable && (!editableAsset(currentDoc, 'layer', styleKey) ||
        hasActiveProtectedStyleConsumer(currentDoc, styleKey, 'fills', scope))) return
    return styleKey
  }
  const linked = selectedStyle()
  if (!linked || !commitPendingEdits(editor) || selectedStyle() !== linked) return false
  const result = editor.change(label, draft => {
    if (isProtectedPage(draft, editor.state.page)) return
    const node = draft.nodes[id]
    const draftParents = allParents(draft)
    const draftScope = createProtectedNodeScope(draft, draftParents)
    if (!node || node.instance || isEffectivelyLocked(draft, node.id, draftParents) ||
        protectedNodeReason(draft, node.id, draftScope) !== null ||
        isSketchStyleOverrideBlocked(draft, node, draftParents, 'layer', draftScope)) return
    if (requireEditable && hasActiveProtectedStyleConsumer(draft, linked, 'fills', draftScope)) return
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
  return editLayerStyle(editor, undefined, '还原共享样式', (doc, node, id, style) => {
    const fade = readSharedStyleFade(doc, id)
    if (node.instanceOrigin) {
      restoreInstanceLayerStyleOverride(doc, node, id, style, fade)
      return
    }
    restoreLayerStyle(node, style, fade, doc, readSharedStyleContext(doc, id))
  })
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
    const protectedScope = createProtectedNodeScope(doc, draftParents)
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
    if (source.instanceOrigin && source.styleRefs?.fills === id) {
      restoreInstanceLayerStyleOverride(doc, source, id, updated, nextFade)
    }
    for (const node of Object.values(doc.nodes)) {
      if (node.instanceOrigin) continue
      if (node.styleRefs?.fills === id && (!node.sketchLayerStyleOverridden || node.id === source.id) &&
          protectedNodeReason(doc, node.id, protectedScope) === null &&
          !isEffectivelyLocked(doc, node.id, draftParents))
        restoreLayerStyle(node, updated, nextFade, doc, nextContext)
    }
  }, true)
}

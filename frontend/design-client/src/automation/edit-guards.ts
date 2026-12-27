/** Shared fail-closed write guards for automation operations: protected pages,
 * variable/shared-style bindings, variant-name sync, slot root ownership, and
 * Sketch symbol override locks. */
import { disabledOverrideFields } from '../disabled-override-fields'
import { allParents, type ParentMap } from '../geometry'
import type { DesignDocument, DesignNode } from '../model'
import {
  createProtectedNodeScope,
  isProtectedPage,
  protectedNodeReason,
  type ProtectedNodeScope,
} from '../protected-node'
import { readSketchNodeBinding } from '../sketch-node-bindings'
import { syncVariantPropertiesFromName } from '../variant-names'
import { AutomationError } from './types'

export type Obj = Record<string, unknown>

export function assertEditablePage(doc: DesignDocument, pageId: string): void {
  if (isProtectedPage(doc, pageId)) {
    throw new AutomationError('protected_page', 'Cannot modify a protected or read-only page')
  }
}

export function assertEditableNode(
  doc: DesignDocument,
  nodeId: string,
  scope?: ProtectedNodeScope,
): void {
  const reason = protectedNodeReason(doc, nodeId, scope ?? createProtectedNodeScope(doc))
  if (reason === 'library') {
    throw new AutomationError('protected_page', 'Cannot modify a read-only external library layer')
  }
  if (reason === 'page') {
    throw new AutomationError('protected_page', 'Cannot modify a layer on a protected or read-only page')
  }
  if (reason === 'cycle') {
    throw new AutomationError('invalid_structure', 'Cyclic layer ancestry')
  }
}

export function assertUnbound(doc: DesignDocument, n: DesignNode, paths: readonly string[]): void {
  const fillStyle = n.styleRefs?.fills ? doc.designSystem?.styles[n.styleRefs.fills] : undefined
  const bindingKeys = Object.keys(n.bindings || {})
  const styleKeys = Object.keys(n.styleRefs || {})
  for (const path of paths) {
    if (bindingKeys.some(binding => binding === path || binding.startsWith(`${path}.`) || path.startsWith(`${binding}.`))) {
      throw new AutomationError('bound_property', `${path} is variable-bound; unbind it explicitly before editing its authored value`)
    }
    if (
      styleKeys.some(field => field === path || path.startsWith(`${field}.`)) ||
      (path === 'fontSize' && !!n.styleRefs?.textStyle) ||
      (fillStyle?.kind === 'paint' && !!fillStyle.strokes?.length && (path === 'strokes' || path.startsWith('strokes.'))) ||
      (fillStyle?.kind === 'paint' && !!fillStyle.effects?.length && (path === 'effects' || path.startsWith('effects.')))
    ) {
      throw new AutomationError('shared_style_property', `${path} is controlled by a shared style; unapply that style explicitly first`)
    }
  }
}

export function textRunStylePaths(patch: Obj): string[] {
  const paths: string[] = []
  if (Object.hasOwn(patch, 'fontId')) paths.push('textStyle.fontId')
  if (Object.hasOwn(patch, 'fontSize')) paths.push('fontSize', 'textStyle.fontSize')
  if (Object.hasOwn(patch, 'weight')) paths.push('textStyle.weight')
  if (Object.hasOwn(patch, 'textCase')) paths.push('textStyle.textCase')
  if (Object.hasOwn(patch, 'underline') || Object.hasOwn(patch, 'strikethrough')) paths.push('textStyle')
  if (Object.hasOwn(patch, 'color')) paths.push('fills.0.color')
  return paths
}

export function isComponentSetVariant(
  doc: DesignDocument,
  nodeId: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const n = doc.nodes[nodeId]
  if (!n?.component) return false
  let current = parents.get(nodeId)
  for (let depth = 0; current && depth < 128; depth++) {
    const parent = doc.nodes[current]
    if (!parent) break
    if (parent.componentSet) return true
    if (parent.kind !== 'section' || parent.component || parent.instance) break
    current = parents.get(parent.id)
  }
  return false
}

export function syncAndValidateVariantRename(
  doc: DesignDocument,
  n: DesignNode,
  parents: ReadonlyMap<string, string>,
): void {
  if (!isComponentSetVariant(doc, n.id, parents)) return
  if (!syncVariantPropertiesFromName(doc, n.id, parents)) {
    throw new AutomationError('invalid_params', 'Variant name must use valid Axis=Value syntax')
  }
}

export function isOwnedSlotRoot(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const parent = parents.get(id)
  const origin = parent ? doc.nodes[parent]?.instanceOrigin : undefined
  if (!origin || doc.nodes[id]?.instanceOrigin) return false
  const spec = doc.nodes[origin.owner]?.instance
  if (!spec?.slotContents) return false
  const slots = doc.nodes[spec.componentId]?.component?.slots
  for (const [slot, roots] of Object.entries(spec.slotContents)) {
    if (slots?.[slot]?.targetKey === origin.key && roots.includes(id)) return true
  }
  return false
}

function sourceHasAllowsOverridesFalse(doc: DesignDocument, source: DesignNode): boolean {
  const raw = readSketchNodeBinding(doc, source, 'sketchLayerFlags')
  if (raw === undefined) return false
  try {
    const parsed = JSON.parse(raw) as { allowsOverrides?: unknown }
    return parsed?.allowsOverrides === false
  } catch (error) {
    void error
    return false
  }
}

function instanceDisablesAllOverrides(doc: DesignDocument, id: string, parents: ParentMap): boolean {
  const node = doc.nodes[id]
  if (!node?.instanceOrigin) return false
  const components = new Set<string>()
  const owner = doc.nodes[node.instanceOrigin.owner]
  if (owner?.instance && doc.nodes[owner.instance.componentId]?.component) {
    components.add(owner.instance.componentId)
  }
  const sourceNode = doc.nodes[node.instanceOrigin.source]
  if (sourceNode) {
    for (let at: string | undefined = sourceNode.id; at && doc.nodes[at]; at = parents.get(at)) {
      if (doc.nodes[at].component) components.add(at)
    }
  }
  for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
    const componentId = doc.nodes[at].instance?.componentId
    if (componentId && doc.nodes[componentId]?.component) components.add(componentId)
  }
  let cursor: DesignNode | undefined = node
  for (let guard = 0; cursor?.instanceOrigin && guard < 32; guard++) {
    const next: DesignNode | undefined = doc.nodes[cursor.instanceOrigin.owner]
    if (!next) break
    if (next.instance && doc.nodes[next.instance.componentId]?.component) components.add(next.instance.componentId)
    cursor = next
  }
  for (const componentId of components) {
    const component = doc.nodes[componentId]
    if (component?.component && sourceHasAllowsOverridesFalse(doc, component)) return true
  }
  return false
}

const DISALLOWED_INSTANCE_ORIGIN_FIELDS = new Set([
  'locked', 'mask', 'maskType', 'name',
  'width', 'height', 'transform', 'clip',
  'points', 'innerRadius',
  'layout', 'sizing', 'constraints', 'constrainProportions',
])

const LAYER_STYLE_PATCH_FIELDS = ['opacity', 'blend', 'radii', 'smoothing', 'cornerRadius', 'fills', 'strokes', 'effects'] as const

export type InstanceOriginEditIntent =
  | { kind: 'node'; patch: Obj }
  | { kind: 'paint'; target: 'fill' | 'stroke'; paintKind: string }
  | { kind: 'text-replace' }
  | { kind: 'text-style'; patch: Obj }

export function assertInstanceOriginEditable(
  doc: DesignDocument,
  n: DesignNode,
  parents: ParentMap,
  intent: InstanceOriginEditIntent,
): void {
  if (!n.instanceOrigin) return
  if (intent.kind === 'node') {
    for (const field of Object.keys(intent.patch)) {
      if (DISALLOWED_INSTANCE_ORIGIN_FIELDS.has(field)) {
        throw new AutomationError(
          'instance_structure',
          `Cannot modify ${field} directly on a generated instance descendant; detach the instance or edit the main component`,
        )
      }
    }
  }
  if (instanceDisablesAllOverrides(doc, n.id, parents)) {
    throw new AutomationError('override_disabled', 'Overrides are disabled on this component instance')
  }
  const disabled = disabledOverrideFields(doc, n.id, parents)
  if (!disabled?.size) return
  if (intent.kind === 'text-replace') {
    if (disabled.has('stringValue')) {
      throw new AutomationError('override_disabled', 'Text override is disabled on this component instance')
    }
    return
  }
  if (intent.kind === 'text-style') {
    const hasColor = Object.hasOwn(intent.patch, 'color')
    const hasTypo = ['fontId', 'fontSize', 'weight', 'underline', 'strikethrough', 'textCase']
      .some(k => Object.hasOwn(intent.patch, k))
    if (
      (hasTypo && (disabled.has('textStyle') || disabled.has('stringValue'))) ||
      (hasColor && (disabled.has('fillColor') || disabled.has('fills') || disabled.has('layerStyle')))
    ) {
      throw new AutomationError('override_disabled', 'Text style override is disabled on this component instance')
    }
    return
  }
  if (intent.kind === 'paint') {
    const blocked = intent.target === 'fill'
      ? disabled.has('fills') || disabled.has('fillColor') || disabled.has('layerStyle') ||
        (intent.paintKind === 'image' && disabled.has('image'))
      : disabled.has('strokes') || disabled.has('layerStyle')
    if (blocked) {
      throw new AutomationError('override_disabled', 'Paint override is disabled on this component instance')
    }
    return
  }
  if (Object.hasOwn(intent.patch, 'visible') && disabled.has('isVisible')) {
    throw new AutomationError('override_disabled', 'Visibility override is disabled on this component instance')
  }
  if (Object.hasOwn(intent.patch, 'text') && disabled.has('stringValue')) {
    throw new AutomationError('override_disabled', 'Text override is disabled on this component instance')
  }
  if (
    (Object.hasOwn(intent.patch, 'textStyle') || Object.hasOwn(intent.patch, 'fontSize')) &&
    (disabled.has('textStyle') || disabled.has('stringValue'))
  ) {
    throw new AutomationError('override_disabled', 'Text style override is disabled on this component instance')
  }
  if (LAYER_STYLE_PATCH_FIELDS.some(field => Object.hasOwn(intent.patch, field)) && disabled.has('layerStyle')) {
    throw new AutomationError('override_disabled', 'Layer style override is disabled on this component instance')
  }
}

export function nodeParents(doc: DesignDocument, parents?: ParentMap): ParentMap {
  return parents ?? allParents(doc)
}

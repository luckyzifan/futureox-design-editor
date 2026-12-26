import { identity, type Bounds, type DesignDocument, type DesignNode, type Matrix } from './model'
import type { CommittedEditReceipt, Editor } from './engine'
import { allParents, apply, around, bounds, boxPoints, inverse, multiply, scene, subtreeWorldBox, translate, tryInverse, unionBounds, worldMatrix } from './geometry'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { hasFlippedFrameChanges, hasLockedFlippedLayoutChild, mirrorFlippedFrameNode } from './figma-flip'
import type { AlignCommand } from './align-engine'
import { uprightTransformPatches, type WorldTransformTarget } from './text-transform'
import { isEffectivelyLocked } from './layer-lock'
import { disabledOverrideFields } from './disabled-override-fields'
import { clearBindingOverride } from './components'
import { componentPropertyBindingPath, componentPropertyBindingVariable, removeComponentPropertyBinding } from './component-property-variables'
import { kernelBounds } from './kernel/picking'
import { remapTextRunBindings, updateTextLayerTitle } from './text'
import { variantOwner } from './sketch-variants'

/** Resolve the nearest enclosing frame or section ancestor of `id`, if any. */
export function enclosingFrameId(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string> = allParents(doc),
): string | undefined {
  let cur = parents.get(id)
  while (cur && doc.nodes[cur]) {
    const node = doc.nodes[cur]
    if (node.kind === 'frame' || node.kind === 'section') return cur
    cur = parents.get(cur)
  }
  return undefined
}

/** True when `ids` spans >= 2 distinct parent frames/sections (Figma Multi-edit mode). */
export function isMultiFrameSelection(
  doc: DesignDocument,
  ids: readonly string[],
  parents: ReadonlyMap<string, string> = allParents(doc),
): boolean {
  if (ids.length < 2) return false
  const selected = new Set(ids)
  const frames = new Set<string>()
  for (const id of ids) {
    const node = doc.nodes[id]
    if (!node) continue
    // Ignore nodes whose ancestor is also selected.
    let p = parents.get(id)
    let ancestorSelected = false
    while (p && doc.nodes[p]) {
      if (selected.has(p)) {
        ancestorSelected = true
        break
      }
      p = parents.get(p)
    }
    if (ancestorSelected) continue
    // Variants inside the same Component Set are peer siblings in that set
    // container, not children of distinct parent frames (#7295). Aligning
    // multiple variants must align them to each other's union bounds rather
    // than snapping every variant onto the Component Set border.
    if (node.kind === 'frame' && node.component && !node.instanceOrigin) {
      const ownerSet = variantOwner(doc, id, parents)
      if (ownerSet?.componentSet) {
        frames.add(ownerSet.id)
        continue
      }
    }
    const frameId = enclosingFrameId(doc, id, parents)
    if (!frameId) return false
    frames.add(frameId)
  }
  return frames.size >= 2
}

/** Distinct target frame/section ids for simultaneous multi-frame paste. */
export function multiFramePasteTargets(
  doc: DesignDocument,
  selection: readonly string[],
  parents: ReadonlyMap<string, string> = allParents(doc),
): string[] {
  if (selection.length < 2) return []
  const targets: string[] = []
  const seen = new Set<string>()
  for (const id of selection) {
    const node = doc.nodes[id]
    if (!node || isEffectivelyLocked(doc, id, parents) || node.instanceOrigin) continue
    const targetId =
      node.kind === 'frame' || node.kind === 'section'
        ? id
        : enclosingFrameId(doc, id, parents)
    if (!targetId || seen.has(targetId)) continue
    const targetNode = doc.nodes[targetId]
    if (!targetNode || isEffectivelyLocked(doc, targetId, parents) || targetNode.instanceOrigin) continue
    seen.add(targetId)
    targets.push(targetId)
  }
  return targets.length >= 2 ? targets : []
}

function measureNodeInBasis(
  doc: DesignDocument,
  id: string,
  basis: Matrix,
  parents: ReadonlyMap<string, string>,
  cache: Map<string, Bounds>,
): Bounds | null {
  const existing = cache.get(id)
  if (existing) return existing
  const node = doc.nodes[id]
  if (!node) return null
  const inBasis = multiply(basis, worldMatrix(doc, id, parents))
  let rect: Bounds | null
  if (node.kind === 'group' && node.children.length) {
    const childBounds: Bounds[] = []
    for (const childId of node.children) {
      const childRect = measureNodeInBasis(doc, childId, basis, parents, cache)
      if (childRect) childBounds.push(childRect)
    }
    rect = childBounds.length
      ? unionBounds(childBounds)
      : bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map((p) => apply(inBasis, p)))
  } else if (node.network || node.vectorGeometry || node.textPath || node.pathOffset || node.vectorBrush || node.booleanOperation) {
    rect = kernelBounds({ ...node }, inBasis) ??
      bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map((p) => apply(inBasis, p)))
  } else {
    rect = bounds(boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map((p) => apply(inBasis, p)))
  }
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return null
  cache.set(id, rect)
  return rect
}

/** Per-frame local alignment patches: aligns each selected node against its own parent frame bounds. */
export function multiFrameAlignPatches(
  doc: DesignDocument,
  page: string,
  ids: readonly string[],
  command: AlignCommand,
): Record<string, { transform: Matrix }> | null {
  const parents = allParents(doc)
  if (!isMultiFrameSelection(doc, ids, parents)) return null
  const entries = scene(doc, page)
  const byId = new Map(entries.map((entry) => [entry.id, entry]))
  // Fail closed atomically when any selected target (or its ancestor) is locked (#4944/#7295).
  for (const id of ids) {
    const node = doc.nodes[id]
    if (!node || isEffectivelyLocked(doc, id, parents) || byId.get(id)?.locked) return null
  }
  const selected = new Set(ids)
  const patches: Record<string, { transform: Matrix }> = {}
  let changed = false

  for (const id of ids) {
    const entry = byId.get(id)
    const node = doc.nodes[id]
    if (!entry || !node || node.instanceOrigin) continue
    if (entry.ancestors.some((ancestor) => selected.has(ancestor))) continue
    const parentId = parents.get(id)
    const parent = parentId ? doc.nodes[parentId] : undefined
    if (parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute) continue
    const frameId = enclosingFrameId(doc, id, parents)
    const frameNode = frameId ? doc.nodes[frameId] : undefined
    if (!frameId || !frameNode || !byId.has(frameId)) continue

    // Align inside the enclosing frame's local coordinate space so rotated parent
    // frames align children against [0, width] x [0, height] instead of world AABB (#7295).
    const frameWorld = worldMatrix(doc, frameId, parents)
    const toFrame = tryInverse(frameWorld)
    if (!toFrame) continue
    const rect = measureNodeInBasis(doc, id, toFrame, parents, new Map())
    if (!rect) continue
    const container: Bounds = { x: 0, y: 0, width: frameNode.width, height: frameNode.height }
    let dx = 0
    let dy = 0
    switch (command) {
      case 'align-left': dx = container.x - rect.x; break
      case 'align-hcenter': dx = container.x + (container.width - rect.width) / 2 - rect.x; break
      case 'align-right': dx = container.x + container.width - (rect.x + rect.width); break
      case 'align-top': dy = container.y - rect.y; break
      case 'align-vcenter': dy = container.y + (container.height - rect.height) / 2 - rect.y; break
      case 'align-bottom': dy = container.y + container.height - (rect.y + rect.height); break
    }
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) continue
    if (parentId === frameId) {
      patches[id] = { transform: multiply(translate(dx, dy), node.transform) }
    } else {
      const worldDx = frameWorld[0] * dx + frameWorld[2] * dy
      const worldDy = frameWorld[1] * dx + frameWorld[3] * dy
      const parentWorld = parentId && doc.nodes[parentId] ? worldMatrix(doc, parentId, parents) : identity()
      const parentInv = tryInverse(parentWorld)
      if (!parentInv) continue
      const nextWorld = multiply(translate(worldDx, worldDy), worldMatrix(doc, id, parents))
      patches[id] = { transform: multiply(parentInv, nextWorld) }
    }
    changed = true
  }

  return changed ? patches : null
}

export type LocalTransformMode =
  | 'flip-horizontal'
  | 'flip-vertical'
  | 'rotate-180'
  | 'rotate-90-left'
  | 'rotate-90-right'

/** Transform each selected node around its own individual center (Figma Multi-edit). */
export function multiFrameLocalTransform(
  editor: Editor,
  ids: readonly string[],
  mode: LocalTransformMode,
): boolean {
  const doc = editor.state.doc
  if (ids.some((id) => doc.nodes[id]?.kind === 'section')) return false
  const parents = allParents(doc)
  const label =
    mode === 'flip-horizontal'
      ? '水平翻转'
      : mode === 'flip-vertical'
        ? '垂直翻转'
        : mode === 'rotate-180'
          ? '旋转 180°'
          : mode === 'rotate-90-right'
            ? '顺时针旋转 90°'
            : '逆时针旋转 90°'

  const targets: WorldTransformTarget[] = []
  const flips = new Map<string, import('./figma-flip').FlipAxis>()
  // #5830: desktop Sketch also keeps Artboard/Frame containers upright on
  // Shift+H / Shift+V, so upright flipping is no longer a Figma-only rule.
  const keepFramesUpright =
    mode === 'flip-horizontal' || mode === 'flip-vertical'
  const eligible = ids.filter((id) => {
    const node = doc.nodes[id]
    return !!node && !isEffectivelyLocked(doc, id, parents) && !node.instanceOrigin && node.kind !== 'section'
  })
  const eligibleSet = new Set(eligible)
  for (const id of eligible) {
    let ancestor = parents.get(id)
    let ancestorSelected = false
    while (ancestor && doc.nodes[ancestor]) {
      if (eligibleSet.has(ancestor)) { ancestorSelected = true; break }
      ancestor = parents.get(ancestor)
    }
    if (ancestorSelected) continue
    const node = doc.nodes[id]
    if (!node) continue
    const wm = worldMatrix(doc, id, parents)
    // Sketch groups measure their children at render time; measure the subtree
    // so a stale stored frame cannot misplace the rotation center (#5833).
    const worldBox = subtreeWorldBox(doc, id, parents) ?? bounds(
      boxPoints({ x: 0, y: 0, width: node.width, height: node.height }).map((p) => apply(wm, p)),
    )
    const cx = worldBox.x + worldBox.width / 2
    const cy = worldBox.y + worldBox.height / 2
    let worldOp: Matrix
    if (mode === 'flip-horizontal') {
      worldOp = [-1, 0, 0, 1, 2 * cx, 0]
    } else if (mode === 'flip-vertical') {
      worldOp = [1, 0, 0, -1, 0, 2 * cy]
    } else {
      const rot: Matrix =
        mode === 'rotate-180'
          ? [-1, 0, 0, -1, 0, 0]
          : mode === 'rotate-90-right'
            ? [0, 1, -1, 0, 0, 0]
            : [0, -1, 1, 0, 0, 0]
      worldOp = around({ x: cx, y: cy }, rot)
    }
    const raw = multiply(worldOp, wm)
    targets.push({ id, world: raw })
  }
  if (!targets.length) return false
  const patches = uprightTransformPatches(doc, targets, parents, { keepFramesUpright, frameFlips: flips })
  const targetIds = Object.keys(patches)
  if (hasLockedFlippedLayoutChild(doc, flips, parents) ||
      (flips.size && targetIds.some(id => isEffectivelyLocked(doc, id, parents)))) return false
  if (!targetIds.length && !hasFlippedFrameChanges(doc, flips)) return true
  const result = editor.change(label, (draft) => {
    for (const id of targetIds) {
      const target = draft.nodes[id]
      if (!target) continue
      if (target.repeat) target.repeat = repeatAfterLocalTransform(target.transform, patches[id], target.repeat)
      target.transform = patches[id]
    }
    for (const [id, axis] of flips) {
      const target = draft.nodes[id]
      if (target) mirrorFlippedFrameNode(target, axis, draft)
    }
  })
  return result?.status !== 'rejected'
}

export type MultiEditTextOutcome = {
  applied: boolean
  /** Trusted receipt for merging consecutive input events into this undo entry. */
  receipt?: CommittedEditReceipt
}

function ownerTextPropertyId(
  doc: DesignDocument,
  owner: DesignNode,
  key: string,
  parents: ReadonlyMap<string, string>,
): string | undefined {
  if (!owner.instance) return undefined
  const compId = owner.instance.componentId
  const ownerProps = doc.nodes[compId]?.component?.properties || {}
  for (const [propId, prop] of Object.entries(ownerProps)) {
    if (prop.kind === 'text' && (prop.targetKey === key || prop.alsoTargets?.includes(key))) return propId
  }
  const ownerSet = variantOwner(doc, compId, parents)
  const setNode = ownerSet?.componentSet ? ownerSet : Object.values(doc.nodes).find(n => n.componentSet && n.children.includes(compId))
  for (const [propId, prop] of Object.entries(setNode?.componentSetProperties || {})) {
    if (prop.kind !== 'text') continue
    const targets = prop.variantTargets?.[compId] ?? []
    if (targets.includes(key) || prop.targetKey === key || prop.alsoTargets?.includes(key)) return propId
  }
  return undefined
}

function detachInstanceTextPropertyBinding(
  draft: DesignDocument,
  owner: DesignNode,
  key: string,
  nextText: string,
  parents: ReadonlyMap<string, string>,
): void {
  if (!owner.instance) return
  const propId = ownerTextPropertyId(draft, owner, key, parents)
  if (!propId) return
  const bindingPath = componentPropertyBindingPath(propId)
  const hasBinding = !!componentPropertyBindingVariable(draft, owner.id, propId)
  if (hasBinding) {
    removeComponentPropertyBinding(owner, propId)
    let cursor: DesignNode | undefined = owner
    for (let depth = 0; cursor?.instanceOrigin && depth < 32; depth++) {
      const outerNode: DesignNode | undefined = draft.nodes[cursor.instanceOrigin.owner]
      const nestedFields = outerNode?.instance?.overrides?.[cursor.instanceOrigin.key] as Record<string, unknown> | undefined
      const nestedBindings = nestedFields?.bindings && typeof nestedFields.bindings === 'object' && !Array.isArray(nestedFields.bindings)
        ? { ...(nestedFields.bindings as Record<string, string>) }
        : undefined
      if (nestedFields && nestedBindings && Object.hasOwn(nestedBindings, bindingPath)) {
        delete nestedBindings[bindingPath]
        if (Object.keys(nestedBindings).length) nestedFields.bindings = nestedBindings
        else delete nestedFields.bindings
      }
      cursor = outerNode
    }
  }
  if (hasBinding || Object.hasOwn(owner.instance.propertyValues, propId)) {
    owner.instance.propertyValues = { ...owner.instance.propertyValues, [propId]: nextText }
  }
}

/**
 * Edit text content of all selected text nodes simultaneously in one atomic
 * undo step. Passing the previous call's receipt as `amendLast` merges
 * consecutive keystrokes into that same undo entry; the editor rejects stale
 * or unrelated receipts so a new edit never merges across undo/redo or other
 * operations.
 */
export function editMultiEditText(
  editor: Editor,
  ids: readonly string[],
  nextText: string,
  amendLast: boolean | CommittedEditReceipt = false,
): MultiEditTextOutcome {
  const doc = editor.state.doc
  const parents = allParents(doc)
  const targets = ids.filter((id) => {
    const n = doc.nodes[id]
    if (!n || n.kind !== 'text' || isEffectivelyLocked(doc, id, parents)) return false
    if (n.instanceOrigin && disabledOverrideFields(doc, id, parents)?.has('stringValue')) return false
    return true
  })
  if (!targets.length) return { applied: false }
  const result = editor.change('批量编辑文字', (draft) => {
    const draftParents = allParents(draft)
    for (const id of targets) {
      const node: DesignNode | undefined = draft.nodes[id]
      if (!node || node.kind !== 'text') continue
      const previousText = node.text
      const runBindingKeys = node.bindings
        ? Object.keys(node.bindings).filter((key) => key.startsWith('textRuns.'))
        : []
      // Editing bound copy detaches the text variable so the variable value
      // cannot restore the old text on the next resolve, matching Find/Replace.
      if (node.bindings?.text) {
        const next = { ...node.bindings }
        delete next.text
        if (Object.keys(next).length) node.bindings = next
        else delete node.bindings
        clearBindingOverride(draft, id, 'text')
      }
      node.text = nextText
      // Clear stale run boundaries that could exceed the new grapheme length.
      if (node.textRuns?.length) {
        delete node.textRuns
      }
      remapTextRunBindings(node, [])
      for (const key of runBindingKeys) clearBindingOverride(draft, id, key)
      updateTextLayerTitle(node, node.text, previousText)
      // Also detach host component-property variable bindings (`componentOverrides.<propId>`)
      // on direct or nested enclosing instances so instance resolution does not
      // immediately overwrite the edited copy with the bound variable (#7299).
      if (node.instanceOrigin) {
        const owner = draft.nodes[node.instanceOrigin.owner]
        if (owner?.instance) {
          detachInstanceTextPropertyBinding(draft, owner, node.instanceOrigin.key, node.text, draftParents)
        }
        const originOwnerId = node.instanceOrigin.owner
        const originKey = node.instanceOrigin.key
        for (let at = draftParents.get(id); at && at !== originOwnerId && draft.nodes[at]; at = draftParents.get(at)) {
          const anc = draft.nodes[at]
          if (!anc?.instance || !anc.instanceOrigin || anc.instanceOrigin.owner !== originOwnerId) continue
          const prefix = `${anc.instanceOrigin.key}/`
          if (!originKey.startsWith(prefix)) continue
          detachInstanceTextPropertyBinding(draft, anc, originKey.slice(prefix.length), node.text, draftParents)
        }
      }
    }
  }, undefined, undefined, 'user', 'other', undefined, amendLast)
  if (result?.status === 'rejected') return { applied: false }
  return { applied: true, receipt: editor.committedEditReceipt(result) }
}

/** Backward-compatible boolean wrapper for one atomic multi-edit text change. */
export function applyMultiEditText(editor: Editor, ids: readonly string[], nextText: string): boolean {
  return editMultiEditText(editor, ids, nextText).applied
}

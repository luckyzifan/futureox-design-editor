import type { Bounds, DesignDocument, DesignNode, Matrix } from './model'
import type { CommittedEditReceipt, Editor } from './engine'
import { allParents, apply, around, bounds, boxPoints, inverse, multiply, scene, subtreeWorldBox, translate, worldMatrix } from './geometry'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { hasFlippedFrameChanges, mirrorFlippedFrameNode } from './figma-flip'
import type { AlignCommand } from './align-engine'
import { uprightTransformPatches, type WorldTransformTarget } from './text-transform'
import { isEffectivelyLocked } from './layer-lock'
import { disabledOverrideFields } from './disabled-override-fields'
import { clearBindingOverride } from './components'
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
    // Variants inside a Component Set act as distinct peer frames during
    // Figma Multi-edit variants (`Q`) even though they share one set container.
    if (node.kind === 'frame' && node.component && !node.instanceOrigin && variantOwner(doc, id, parents)?.componentSet) {
      frames.add(id)
      continue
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
  const selected = new Set(ids)
  const patches: Record<string, { transform: Matrix }> = {}
  let changed = false

  for (const id of ids) {
    const entry = byId.get(id)
    const node = doc.nodes[id]
    if (!entry || !node || entry.locked || node.instanceOrigin) continue
    if (entry.ancestors.some((ancestor) => selected.has(ancestor))) continue
    const parentId = parents.get(id)
    const parent = parentId ? doc.nodes[parentId] : undefined
    if (parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute) continue
    const frameId = enclosingFrameId(doc, id, parents)
    const frameEntry = frameId ? byId.get(frameId) : undefined
    if (!frameEntry) continue

    const rect: Bounds = entry.bounds
    const container: Bounds = frameEntry.bounds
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
    const parentWorld = parentId && doc.nodes[parentId] ? worldMatrix(doc, parentId, parents) : ([1, 0, 0, 1, 0, 0] as Matrix)
    const nextWorld = multiply(translate(dx, dy), worldMatrix(doc, id, parents))
    patches[id] = { transform: multiply(inverse(parentWorld), nextWorld) }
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
    }
  }, undefined, undefined, 'user', 'other', undefined, amendLast)
  if (result?.status === 'rejected') return { applied: false }
  return { applied: true, receipt: editor.committedEditReceipt(result) }
}

/** Backward-compatible boolean wrapper for one atomic multi-edit text change. */
export function applyMultiEditText(editor: Editor, ids: readonly string[], nextText: string): boolean {
  return editMultiEditText(editor, ids, nextText).applied
}

import { allParents, pointInContours, type ParentMap } from './geometry'
import { projectedNode } from './immutable-document'
import type { DesignDocument, Point } from './model'
import type { UiMode } from './interface-preference'
import type { ShortcutPlatform } from './shortcut-profiles'

/** Self or any ancestor is locked. Page ids are not nodes and stop the walk. */
export function hasLockedAncestor(doc: DesignDocument, id: string, parents?: ParentMap): boolean {
  const map = parents ?? allParents(doc)
  const parent = map.get(id)
  if (!parent || !projectedNode(doc, parent)) return false
  let seen: Set<string> | undefined
  let steps = 0
  for (let current: string | undefined = parent; current; current = map.get(current)) {
    const node = projectedNode(doc, current)
    if (!node) break
    if (current === id) return true
    if (++steps > 8) {
      seen ??= new Set<string>([id])
      if (seen.has(current)) return true
      seen.add(current)
    }
    if (node.locked) return true
  }
  return false
}

export function isEffectivelyLocked(doc: DesignDocument, id: string, parents?: ParentMap): boolean {
  const node = projectedNode(doc, id)
  return !!node && (node.locked || hasLockedAncestor(doc, id, parents))
}

export function hasHiddenAncestor(doc: DesignDocument, id: string, parents?: ParentMap): boolean {
  const map = parents ?? allParents(doc)
  const parent = map.get(id)
  if (!parent || !projectedNode(doc, parent)) return false
  let seen: Set<string> | undefined
  let steps = 0
  for (let current: string | undefined = parent; current; current = map.get(current)) {
    const node = projectedNode(doc, current)
    if (!node) break
    if (current === id) return true
    if (++steps > 8) {
      seen ??= new Set<string>([id])
      if (seen.has(current)) return true
      seen.add(current)
    }
    if (!node.visible) return true
  }
  return false
}

export function isEffectivelyHidden(doc: DesignDocument, id: string, parents?: ParentMap): boolean {
  const node = projectedNode(doc, id)
  return !!node && (!node.visible || hasHiddenAncestor(doc, id, parents))
}

/** A pointer press on selected locked geometry must not fall through to the
 * unlocked parent frame behind it and start a layout/reparent interaction. */
export function blocksLockedSelectionPointer(
  doc: DesignDocument,
  selection: readonly string[],
  point: Point,
  corners: readonly Point[],
  hit: string | null,
  parents: ParentMap = allParents(doc),
): boolean {
  const locked = selection.filter(id => !!projectedNode(doc, id) && isEffectivelyLocked(doc, id, parents))
  if (!locked.length) return false
  // Picking includes device-pixel tolerance, so a thin locked divider can own
  // the press even slightly outside its exact mathematical bounds.
  if (hit && locked.includes(hit)) return true
  if (corners.length < 3 || !pointInContours(point, [corners as Point[]])) return false
  if (!hit) return true
  for (let at: string | undefined = hit; at && projectedNode(doc, at); at = parents.get(at))
    if (locked.includes(at)) return true
  for (const id of locked)
    for (let at = parents.get(id); at && projectedNode(doc, at); at = parents.get(at))
      if (at === hit) return true
  return false
}

/** Sketch Shift+right-click, and Figma ⌘/Ctrl+right-click, open Select layer directly. */
export function opensDirectLayerPicker(uiMode: UiMode, event: { shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }, platform: ShortcutPlatform): boolean {
  if (uiMode === 'sketch') return event.shiftKey
  if (uiMode !== 'figma' || event.shiftKey || event.altKey) return false
  return platform === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

/** Flow-controlled children keep layout ownership even when locked layers are
 * selected explicitly in the layer list; free layers remain transformable. */
export function lockedFlowMove(doc: DesignDocument, ids: readonly string[], parents: ParentMap = allParents(doc)): boolean {
  return ids.length > 0 && ids.every(id => {
    const node = projectedNode(doc, id), parent = doc.nodes[parents.get(id) ?? '']
    return !!node && isEffectivelyLocked(doc, id, parents) && !!parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute
  })
}

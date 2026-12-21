import { allParents, type ParentMap } from './geometry'
import { projectedNode } from './immutable-document'
import type { DesignDocument } from './model'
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

/** Sketch Shift+right-click, and Figma ⌘/Ctrl+right-click, open Select layer directly. */
export function opensDirectLayerPicker(uiMode: UiMode, event: { shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean }, platform: ShortcutPlatform): boolean {
  if (uiMode === 'sketch') return event.shiftKey
  if (uiMode !== 'figma' || event.shiftKey || event.altKey) return false
  return platform === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
}

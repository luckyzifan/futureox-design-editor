import type { DesignDocument, DesignNode } from './model'
import { isSketchHotspot } from './sketch-hotspot'

/** Mac desktop Figma and Sketch share this entry. Double-click still moves one
 * container level. Text edits. An already selected outline enters point
 * editing without converting the shape; the first anchor edit does that. */
export type DoubleClickFollowUp = 'edit-text' | 'edit-vector' | 'instance' | 'select'

/** Parametric outlines that already have a detached editable network. Frames,
 * sections, groups, text, and slices keep their own Enter and double-click. */
const OUTLINE_EDIT_KINDS = new Set(['rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector'])

export function canEnterOutlineEdit(node: {
  id?: string
  kind: string
  locked?: boolean
  instance?: unknown
  instanceOrigin?: unknown
  connector?: unknown
} | null | undefined, doc?: DesignDocument): boolean {
  if (!node || node.locked === true || node.instance != null || node.instanceOrigin != null ||
      node.connector || !OUTLINE_EDIT_KINDS.has(node.kind)) return false
  // Sketch hotspots are paintless interaction rectangles. Vector point edits
  // rewrite their kind and permanently break hit tests and export exclusion (#5835).
  return !(doc && node.id != null && isSketchHotspot(doc, node as DesignNode))
}

/** Single unlocked top-level outline. Callers still give containers and text
 * priority, so Enter keeps selecting children and editing text. */
export function enterKeyEditsOutline(
  selection: readonly string[],
  topSelection: readonly string[],
  node: { id: string; kind: string; locked?: boolean; instance?: unknown; instanceOrigin?: unknown; connector?: unknown } | null | undefined,
  doc?: DesignDocument,
): boolean {
  return selection.length === 1 && !!node && selection[0] === node.id && topSelection.includes(node.id) && canEnterOutlineEdit(node, doc)
}

export function doubleClickFollowUp(
  result: { id: string; changed: boolean } | null,
  node: { id: string; kind: string; locked?: boolean; instance?: unknown; instanceOrigin?: unknown; connector?: unknown; network?: unknown; children?: readonly string[] } | null,
  topLevel: boolean,
  doc?: DesignDocument,
): DoubleClickFollowUp {
  if (!result || !node || node.id !== result.id || !topLevel) return 'select'
  if (node.kind === 'text' || node.connector) return 'edit-text'
  if (!result.changed && node.instance && !node.children?.length) return 'instance'
  if (!result.changed && canEnterOutlineEdit(node, doc)) return 'edit-vector'
  return 'select'
}

/** Enter selects children when the container has any. On a text layer or a
 * connector label it starts editing. Outline entry is a separate decision and
 * does not convert. */
export function enterKeyEditsText(node: { kind: string; connector?: unknown } | null, blockedByParent: boolean): boolean {
  return !!node && !blockedByParent && (node.kind === 'text' || !!node.connector)
}

/** Mac desktop Figma deep-selects with Command. Control-click is the context
 * menu. Other platforms deep-select with Control. */
export function deepSelectChord(
  event: { metaKey: boolean; ctrlKey: boolean },
  platform: 'mac' | 'windows' | 'linux',
): boolean {
  return platform === 'mac' ? event.metaKey : event.ctrlKey
}

/** Figma's "Ignore auto layout" drag modifier: macOS holds Control (⌃),
 * independent of Command (⌘) deep-nesting/reparenting (#7389). */
export function ignoreAutoLayoutDragChord(
  event: { metaKey?: boolean; ctrlKey?: boolean },
  platform: 'mac' | 'windows' | 'linux',
  uiMode: 'figma' | 'sketch' = 'figma',
): boolean {
  return uiMode === 'figma' && platform === 'mac' && !!event.ctrlKey
}

import { keyboardNudgeActive } from './keyboard-nudge-gesture'
import { nudgePreference } from './nudge-preference'
import type { Editor } from './engine'
import { container, type DesignDocument } from './model'
import { allParents } from './geometry'
import { propertyUnits } from './property-units'
import { excludeSelectionAncestors, interactivePath, marqueeScope } from './selection-hierarchy'
import { editableFrameCrop, frameCropPatches, resizeNodeDimension, selectionMetric } from './selection-properties'
import { interfacePreference } from './interface-preference'
import { canAutoPinChild } from './layout-constraints'
import type { ShortcutContext, ShortcutProfile } from './shortcut-profiles'

const dimensionNudges = {
  'resize-width-increase': { axis: 'width', direction: 1, large: false },
  'resize-width-decrease': { axis: 'width', direction: -1, large: false },
  'resize-height-increase': { axis: 'height', direction: 1, large: false },
  'resize-height-decrease': { axis: 'height', direction: -1, large: false },
  'resize-width-increase-large': { axis: 'width', direction: 1, large: true },
  'resize-width-decrease-large': { axis: 'width', direction: -1, large: true },
  'resize-height-increase-large': { axis: 'height', direction: 1, large: true },
  'resize-height-decrease-large': { axis: 'height', direction: -1, large: true },
} as const
export type DimensionNudgeCommand = keyof typeof dimensionNudges
export const dimensionNudgeCommands = Object.keys(dimensionNudges) as DimensionNudgeCommand[]
export function isDimensionNudgeCommand(command: string): command is DimensionNudgeCommand {
  return Object.hasOwn(dimensionNudges, command)
}

/** Keyboard dimensions share the Inspector/canvas resize contract. Compute all
 * values against one immutable snapshot before publishing a single history step.
 * This is per-layer sizing, not Scale-tool stretching or a multi-box transform. */
export function nudgeSelectionDimensions(editor: Editor, command: DimensionNudgeCommand, ownedGesture = false, preserveFrameContents = false): void {
  if (editor.state.busy || (editor.interactionActive && !(ownedGesture && keyboardNudgeActive(editor))) || !['select', 'scale'].includes(editor.state.tool)) return
  const crop = preserveFrameContents || editor.state.frameCrop ? editableFrameCrop(editor) : undefined
  const { axis, direction, large } = dimensionNudges[command]
  const preference = nudgePreference.getSnapshot()
  const delta = direction * (large ? preference.big : preference.small)
  const document = editor.state.doc, parents = editor.parentMap(), sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  const ids = editor.topSelection()
  // Sketch's Option+Command+arrows keep a frame's contents in place. They only
  // resize ordinary layers or one editable frame; a group or another container
  // cannot express that intent, so the whole chord fails closed.
  if (preserveFrameContents && !crop && ids.some(id => document.nodes[id] && container(document.nodes[id]))) return
  const edits = new Map(ids.flatMap(id => {
    if (!interactivePath(document, editor.state.page, id, false, parents).length) return []
    const node = document.nodes[id], units = propertyUnits(document, id, parents)
    const current = selectionMetric(node, axis, document, units)
    // Match the existing dimension fields' representable range. Degenerate
    // axes cannot be recovered by multiplying a zero geometry extent.
    if (!Number.isFinite(current) || current <= 0) return []
    const value = Math.max(.01, Math.min(1e6, current + delta))
    return value === current ? [] : [[id, { value, units }] as const]
  }))
  if (!edits.size) return
  editor.update([...edits.keys()], (node, draft) => {
    const { value, units } = edits.get(node.id)!
    // Sketch resizes against the pinned edge, matching the Inspector's
    // Sketch dimension fields. Figma keeps the shared top-left anchor.
    const parent = sketch ? document.nodes[parents.get(node.id) ?? ''] : undefined
    const pins = parent && canAutoPinChild(parent, node) ? node.constraints : undefined
    resizeNodeDimension(node, axis, value, document, units, pins)
    if (node.id === crop) {
      const { transform, width, height } = node
      const patches = frameCropPatches(document, node.id, { transform, width, height })
      for (const id of node.children) if (patches[id]) Object.assign(draft.nodes[id], patches[id])
    }
  }, '键盘调整图层尺寸')
}

/** Figma toggles rulers with ⇧R; the Sketch Mac app uses ⌃R. ⇧R stays valid in
 * both presets, while Control+R is admitted only for the Sketch-like preset.
 * Alt+R (origin) and any Cmd-variant are left to their own handlers. */
export function rulersToggleEvent(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'code'>,
  { profile, platform }: Pick<ShortcutContext, 'profile' | 'platform'>,
): boolean {
  if (event.code !== 'KeyR' || event.altKey || event.metaKey) return false
  if (!event.ctrlKey && event.shiftKey) return true
  return platform === 'mac' && profile === 'sketch-like' && event.ctrlKey && !event.shiftKey
}

/** Sketch expands each explicitly entered container across a multi-selection.
 * A top-level, empty or inactive selection uses the active page. The force
 * command can include hidden and locked children of an eligible scope. */
function selectAllSketchIds(document: DesignDocument, page: string, selection: readonly string[], includeInactive: boolean): string[] {
  const parents = allParents(document)
  const eligible = (id: string) => interactivePath(document, page, id, false, parents).length > 0
  const includeChild = (id: string) => includeInactive || eligible(id)
  if (selection.length && selection.every(id => eligible(id) && parents.get(id) !== page)) {
    const scopes = new Set(selection.map(id => marqueeScope(document, page, [id], parents)))
    if (!scopes.has(page)) {
      const candidates = [...scopes].flatMap(scope => document.nodes[scope].children).filter(includeChild)
      return excludeSelectionAncestors(document, page, candidates, parents)
    }
  }
  return containerChildren(document, page, selection, parents).filter(includeChild)
}

export function selectAllCanvasIds(document: DesignDocument, page: string, selection: readonly string[], profile: ShortcutProfile): string[] {
  if (profile === 'sketch-like') return selectAllSketchIds(document, page, selection, false)
  if (profile !== 'figma-like') return []
  const parents = allParents(document)
  return containerChildren(document, page, selection, parents)
    .filter(id => interactivePath(document, page, id, false, parents).length > 0)
}

function containerChildren(document: DesignDocument, page: string, selection: readonly string[], parents: ReturnType<typeof allParents>): readonly string[] {
  const scope = marqueeScope(document, page, selection, parents)
  const children = scope === page ? document.pages.find(value => value.id === page)?.children : document.nodes[scope]?.children
  return children ?? []
}

export function selectAllForceCanvasIds(document: DesignDocument, page: string, selection: readonly string[]): string[] {
  return selectAllSketchIds(document, page, selection, true)
}

export function selectTopLevelCanvasIds(document: DesignDocument, page: string): string[] {
  const result: string[] = []
  const visit = (ids: readonly string[]) => {
    for (const id of ids) {
      const node = document.nodes[id]
      if (!node?.visible || node.locked) continue
      if (node.kind === 'section') visit(node.children)
      else if (node.kind === 'frame' || node.graphic) result.push(id)
    }
  }
  visit(document.pages.find(value => value.id === page)?.children ?? [])
  return result
}

import { keyboardNudgeActive } from './keyboard-nudge-gesture'
import { nudgePreference } from './nudge-preference'
import type { Editor } from './engine'
import { container, type DesignDocument } from './model'
import { allParents, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { figmaDevMode } from './figma-dev-mode'
import { propertyUnits } from './property-units'
import { excludeSelectionAncestors, interactivePath, marqueeScope, structuralPath } from './selection-hierarchy'
import { editableFrameCrop, frameCropPatches, resizeNodeDimension, selectionMetric } from './selection-properties'
import { sketchFrameAdjustsContent } from './sketch-frame-resize'
import type { ShortcutContext, ShortcutPlatform, ShortcutProfile } from './shortcut-profiles'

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

export function canResizeKeepingContents(editor: Editor, command: DimensionNudgeCommand): boolean {
  if (editableFrameCrop(editor)) return true
  if (dimensionNudges[command].large) return false
  const ids = editor.topSelection()
  return ids.length > 0 && ids.every(id => {
    const node = editor.state.doc.nodes[id]
    return node && !container(node) && !node.children.length && !node.instance &&
      !node.instanceOrigin && !node.component && !node.componentSet
  })
}

/** Keyboard dimensions share the Inspector/canvas resize contract. Compute all
 * values against one immutable snapshot before publishing a single history step.
 * This is per-layer sizing, not Scale-tool stretching or a multi-box transform. */
export function nudgeSelectionDimensions(editor: Editor, command: DimensionNudgeCommand, ownedGesture = false, preserveFrameContents = false): void {
  if (editor.readOnly || (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) || editor.state.busy || (editor.interactionActive && !(ownedGesture && keyboardNudgeActive(editor))) || !['select', 'scale'].includes(editor.state.tool)) return
  const { doc: document, page, selection } = editor.state
  const single = selection.length === 1 ? document.nodes[selection[0]] : undefined
  const adjustFrameKeepContents = single?.kind === 'frame' && !single.graphic && !sketchFrameAdjustsContent(document, single)
  const crop = preserveFrameContents || editor.state.frameCrop || adjustFrameKeepContents ? editableFrameCrop(editor) : undefined
  if (preserveFrameContents && !crop && !canResizeKeepingContents(editor, command)) return
  const { axis, direction, large } = dimensionNudges[command]
  const preference = nudgePreference.getSnapshot()
  const delta = direction * (large ? preference.big : preference.small)
  const parents = editor.parentMap(document)
  const inactive = new Set(selection.filter(id =>
    document.nodes[id] && !interactivePath(document, page, id, false, parents).length))
  const edits = new Map(editor.topSelection().flatMap(id => {
    if (inactive.has(id)) return []
    const node = document.nodes[id], units = propertyUnits(document, id, parents)
    const current = selectionMetric(node, axis, document, units)
    // Match the existing dimension fields' representable range. Degenerate
    // axes cannot be recovered by multiplying a zero geometry extent.
    if (!Number.isFinite(current) || current <= 0) return []
    const value = Math.max(.01, Math.min(1e6, current + delta))
    return value === current ? [] : [[id, { value, units }] as const]
  }))
  if (!edits.size) return
  // Resolved layout may affect a selected descendant or sibling even when the
  // edit plan targets only interactive layers. Preserve both data and pose.
  const protectedLayers = Array.from(inactive, id => ({ id, pose: worldMatrix(document, id, parents) }))
  const admitResolved = protectedLayers.length ? (resolved: DesignDocument) => {
    const afterParents = editor.parentMap(resolved)
    if (protectedLayers.some(({ id, pose }) => resolved.nodes[id] !== document.nodes[id] ||
        worldMatrix(resolved, id, afterParents).some((value, index) => value !== pose[index]))) {
      throw new Error(interfacePreference.getSnapshot().locale === 'en'
        ? 'Resizing would affect a locked or hidden layer in the selection'
        : '尺寸变更会影响选中的锁定或隐藏图层')
    }
  } : undefined
  editor.update([...edits.keys()], (node, draft) => {
    const { value, units } = edits.get(node.id)!
    const anchor = preserveFrameContents && !crop ? node.constraints ?? 0 : 0
    resizeNodeDimension(node, axis, value, document, units, anchor)
    if (node.id === crop) {
      const { transform, width, height } = node
      const patches = frameCropPatches(document, node.id, { transform, width, height })
      for (const id of node.children) if (patches[id]) Object.assign(draft.nodes[id], patches[id])
    }
  }, '键盘调整图层尺寸', undefined, false, admitResolved)
}

export function rotateSelectionShortcutEvent(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'code'>,
  { profile, platform }: Pick<ShortcutContext, 'profile' | 'platform'>,
): boolean {
  return platform === 'mac' && profile === 'sketch-like' && event.code === 'KeyR' &&
    event.metaKey && event.ctrlKey && !event.altKey && !event.shiftKey
}

/** Sketch move-from-anywhere modifier drag: Option+Command on macOS and
 * Ctrl+Alt on Windows/Linux (excluding AltGraph). */
export function isSketchMoveFromAnywhereChord(
  event: Pick<PointerEvent, 'altKey' | 'metaKey' | 'ctrlKey'> & { getModifierState?: (key: 'AltGraph') => boolean },
  platform: ShortcutPlatform,
): boolean {
  if (!event.altKey || event.getModifierState?.('AltGraph')) return false
  return platform === 'mac' ? event.metaKey : event.ctrlKey && !event.metaKey
}

/** Figma toggles rulers with ⇧R; Sketch Mac uses ⌃R and Sketch Win/Linux uses
 * Alt+R. ⇧R stays valid in both presets, while Control+R is Mac Sketch only. */
export function rulersToggleEvent(
  event: Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'code'> & { getModifierState?: (key: string) => boolean },
  { profile, platform }: Pick<ShortcutContext, 'profile' | 'platform'>,
): boolean {
  if (event.code !== 'KeyR' || event.metaKey || event.getModifierState?.('AltGraph')) return false
  if (profile === 'sketch-like' && platform !== 'mac' && event.altKey && !event.ctrlKey && !event.shiftKey) return true
  if (event.altKey) return false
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
  const selected = new Set(selection)
  const pageChildren = document.pages.find(value => value.id === page)?.children ?? []
  const childrenOf = (scope: string) => scope === page ? pageChildren : document.nodes[scope]?.children ?? []
  // A selected locked or hidden child still scopes to its authored container.
  // Only a page-level or missing member falls back to the page.
  if (selection.length && selection.every(id =>
      structuralPath(document, page, id, parents).length > 0 && parents.get(id) !== page)) {
    const scopes = new Set(selection.map(id => parents.get(id)!))
    if (!scopes.has(page)) {
      const levels = [...scopes].map(scope => childrenOf(scope).filter(includeChild))
      // Sketch Select All expands to the container; pressing it again when
      // every selectable sibling is already selected climbs one level.
      const complete = levels.length > 0 && levels.every(level =>
        level.length > 0 && level.every(id => selected.has(id)))
      if (complete) {
        const parentsLevel = [...new Set([...scopes].flatMap(scope =>
          childrenOf(parents.get(scope) ?? page).filter(includeChild)))]
        return excludeSelectionAncestors(document, page, parentsLevel, parents)
      }
      return excludeSelectionAncestors(document, page, levels.flat(), parents)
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

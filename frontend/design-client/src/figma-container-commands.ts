import { rebaseNodeAnimations } from './animation-rebase'
import { findDeclaredSlot } from './component-slot-commands'
import { migrateContainerAnimationTrack, type ContainerAnimationMigration } from './container-animation-migrate'
import { containerContentBounds } from './commands/selection-command'
import type { Editor } from './engine'
import { multiply, translate } from './geometry'
import { interfacePreference } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { clearNonLayoutSizing } from './layout-sizing'
import { localizedGeneratedName, type DesignNode } from './model'
import { unbindNodeBindings } from './node-binding-unbind'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { pruneDemotedFrameTargets, prunePrototypeReferences } from './prototype'
import { frameCropPatches } from './selection-properties'
import { deleteSketchNodeBinding } from './sketch-node-bindings'
import { canChangeSketchContainer } from './sketch-sections'

const DEFAULT_CONTAINER_NAMES: Record<'frame' | 'group' | 'section', readonly string[]> = {
  frame: ['画框', '画板', 'Frame', 'Artboard'],
  group: ['编组', 'Group'],
  section: ['分区', 'Section'],
}

function localizedDefaultContainerName(targetKind: 'frame' | 'group' | 'section', locale: 'zh-CN' | 'en'): string {
  if (targetKind === 'section') return localizedGeneratedName(locale, '分区', 'Section')
  if (targetKind === 'frame') return localizedGeneratedName(locale, '画框', 'Frame')
  return localizedGeneratedName(locale, '编组', 'Group')
}

/** Convert selected Figma containers between Frame, Group and Section while
 * preserving Group Tint safety, rebasing Group content bounds & child repeat
 * pivots, stripping non-layout child sizing, and pruning demoted frame
 * prototype targets (#6999). */
export function convertFigmaContainerType(editor: Editor, targetKind: 'frame' | 'group' | 'section') {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return
  const before = editor.state.doc
  if (isProtectedPage(before, editor.state.page)) return
  const containerParents = editor.parentMap(before)
  const locale = interfacePreference.getSnapshot().locale
  const selected = editor.topSelection(true)
  if (!selected.length) return
  const protectedScope = createProtectedNodeScope(before, containerParents)
  if (selected.some(id => protectedNodeReason(before, id, protectedScope) !== null)) return
  if (selected.some(id => isEffectivelyLocked(before, id, containerParents))) {
    editor.notify('请先解锁选中的图层及其父级', { key: 'lockedLayerEditBlocked' })
    return
  }
  if (selected.some(id => {
    const n = before.nodes[id]
    return !!n && n.kind !== targetKind && !!findDeclaredSlot(before, id, containerParents)
  })) {
    return
  }
  const ids = selected.filter(id => {
    const n = before.nodes[id]
    if (!n || n.kind === targetKind) return false
    const parentId = containerParents.get(id)
    const parentNode = parentId ? before.nodes[parentId] : undefined
    return canChangeSketchContainer(before, n, parentNode, targetKind)
  })
  if (!ids.length) return
  // A plain group's visible fills are a Sketch Group Tint stack; converting it
  // directly into a frame or section would turn the tint into an opaque
  // background rectangle and corrupt the composited artwork.
  if (
    targetKind !== 'group' &&
    ids.some(id => before.nodes[id].kind === 'group' && before.nodes[id].fills.some(paint => paint.visible && paint.opacity > 0))
  ) {
    editor.notify('请先移除编组色调，再将编组转换为画框。', { key: 'groupTintConvertBlocked' })
    return
  }

  const cropPatches = new Map<string, Partial<DesignNode>>()
  const unboundSizeAxes = new Map<string, ('width' | 'height')[]>()
  const childAnimRebase = new Map<string, [number, number]>()
  const groupAnimRebase = new Map<string, ContainerAnimationMigration>()
  if (targetKind !== 'group') {
    for (const id of ids) {
      const n = before.nodes[id]
      if (n.kind !== 'group' || !n.children.length) continue
      const box = containerContentBounds(before, id, containerParents)
      const nextWidth = Math.max(0.01, box.width)
      const nextHeight = Math.max(0.01, box.height)
      const changedAxes: ('width' | 'height')[] = []
      if (nextWidth !== n.width) changedAxes.push('width')
      if (nextHeight !== n.height) changedAxes.push('height')
      if (changedAxes.length) unboundSizeAxes.set(id, changedAxes)
      if (box.x !== 0 || box.y !== 0) childAnimRebase.set(id, [-box.x, -box.y])
      groupAnimRebase.set(id, {
        boxShift: { x: box.x, y: box.y },
        beforeTransform: [...n.transform],
        nextWidth,
        nextHeight,
      })
      const rebased = frameCropPatches(before, id, {
        transform: multiply(n.transform, translate(box.x, box.y)),
        width: nextWidth,
        height: nextHeight,
      })
      for (const [nodeId, patch] of Object.entries(rebased)) {
        cropPatches.set(nodeId, { ...cropPatches.get(nodeId), ...patch })
      }
    }
  }

  const label = targetKind === 'section' ? '转换为分区' : targetKind === 'frame' ? '转换为画框' : '转换为编组'
  editor.change(label, draft => {
    for (const [nodeId, patch] of cropPatches) {
      const target = draft.nodes[nodeId]
      if (target) Object.assign(target, patch)
    }
    for (const [id, axes] of unboundSizeAxes) {
      const target = draft.nodes[id]
      if (target) unbindNodeBindings(target, axes)
    }
    for (const [id, [dx, dy]] of childAnimRebase) {
      const target = draft.nodes[id]
      if (target) rebaseNodeAnimations(draft, target.children, translate(dx, dy))
    }
    for (const id of ids) {
      const n = draft.nodes[id]
      if (!n || n.kind === targetKind) continue
      const prevKind = n.kind as 'frame' | 'group' | 'section'
      if (DEFAULT_CONTAINER_NAMES[prevKind]?.includes(n.name)) {
        n.name = localizedDefaultContainerName(targetKind, locale)
      }
      n.kind = targetKind
      delete n.graphic
      if (targetKind === 'section' || targetKind === 'group') {
        delete n.codeLayer
        delete n.devStatus
        delete n.guides
        delete n.strokeWeights
        for (const s of n.strokes) {
          delete s.sideWeights
          delete s.strokeSide
        }
        delete n.layout
        if (n.sizing && (n.sizing.width === 'hug' || n.sizing.height === 'hug')) {
          n.sizing = {
            ...n.sizing,
            width: n.sizing.width === 'hug' ? 'fixed' : n.sizing.width,
            height: n.sizing.height === 'hug' ? 'fixed' : n.sizing.height,
          }
        }
        for (const childId of n.children) {
          const child = draft.nodes[childId]
          if (!child?.sizing) continue
          const cleaned = clearNonLayoutSizing(child.sizing)
          if (cleaned) child.sizing = cleaned
        }
        delete n.layoutGrid
        delete n.layoutGrids
        delete n.prototypeOverflow
        delete n.sketchTemplate
        delete n.spatial
        for (const key of ['sketchOverlay', 'sketchPrototypeViewport', 'sketchPrototypePaging', 'figOverlayFrameSettings', 'prototypeDevicePreset', 'prototypeOverlayBackdrop'])
          deleteSketchNodeBinding(draft, n, key)
        if (n.bindings) {
          for (const key of Object.keys(n.bindings)) {
            if (
              key === 'layout' ||
              key.startsWith('layout.') ||
              key.startsWith('layoutGrids.') ||
              key.startsWith('strokeWeights.')
            ) {
              delete n.bindings[key]
            }
          }
          if (!Object.keys(n.bindings).length) delete n.bindings
        }
        if (n.styleRefs) {
          delete n.styleRefs.layoutGrids
          if (!Object.keys(n.styleRefs).length) delete n.styleRefs
        }
      }
      if (targetKind === 'group') {
        n.clip = false
        n.radii = [0, 0, 0, 0]
        n.smoothing = 0
        delete n.cornerStyle
        delete n.cornerStyles
        delete n.autoCorners
        n.fills = []
        n.strokes = []
        delete n.sketchLayerStyleOverridden
        if (n.bindings) {
          for (const key of Object.keys(n.bindings)) {
            if (
              key === 'cornerRadius' ||
              key.startsWith('radii.') ||
              key.startsWith('fills.') ||
              key.startsWith('strokes.')
            ) {
              delete n.bindings[key]
            }
          }
          if (!Object.keys(n.bindings).length) delete n.bindings
        }
        if (n.styleRefs) {
          delete n.styleRefs.fills
          delete n.styleRefs.strokes
          if (!Object.keys(n.styleRefs).length) delete n.styleRefs
        }
      }
      migrateContainerAnimationTrack(draft, id, n, {
        ...groupAnimRebase.get(id),
        clearFills: targetKind === 'group',
        clearStrokes: targetKind === 'group',
      })
    }
    if (targetKind === 'group') {
      pruneDemotedFrameTargets(draft, ids)
      prunePrototypeReferences(before, draft)
    } else if (targetKind === 'section') {
      pruneDemotedFrameTargets(draft, ids, ['overlay', 'swap-overlay', 'swap-with', 'change-to'])
      prunePrototypeReferences(before, draft)
    }
  }, selected)
}

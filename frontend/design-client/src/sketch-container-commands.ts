import { containerContentBounds, SelectionCommandError } from './commands/selection-command'
import { applyLayoutRemove, prepareLayoutRemove } from './commands/layout-command'
import { rebaseNodeAnimations } from './animation-rebase'
import { findDeclaredSlot } from './component-slot-commands'
import { migrateContainerAnimationTrack, type ContainerAnimationMigration } from './container-animation-migrate'
import type { Editor } from './engine'
import { multiply, translate } from './geometry'
import { interfacePreference } from './interface-preference'
import { pageMoveRoots } from './layer-drop'
import { commitPendingEdits } from './pending-edits'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { unbindNodeBindings } from './node-binding-unbind'
import { hasSketchSmartLayout } from './page-edit-scope'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { frameCropPatches } from './selection-properties'
import { readSketchSmartLayoutDirection, rebaseSketchSmartLayout } from './SketchSmartLayoutEditor'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'
import { suspendSketchContainerFit } from './sketch-container-sizing'
import { prunePrototypeReferences, pruneDemotedFrameTargets } from './prototype'
import { canChangeSketchContainer } from './sketch-sections'
import type { DesignDocument, DesignNode } from './model'

type ContainerType = 'frame' | 'graphic' | 'group' | 'section'
const FRAME_OVERLAY_BINDING_KEYS = [
  'sketchOverlay',
  'sketchFlowOverlay',
  'sketchPrototypeViewport', 'sketchPrototypePaging',
  'figOverlayFrameSettings',
  'prototypeDevicePreset',
  'prototypeOverlayBackdrop',
] as const
const names = { section: ['分区', 'Section'], frame: ['画框', 'Frame'], graphic: ['图形', 'Graphic'], group: ['编组', 'Group'] } as const
const typeOf = (n: DesignNode): ContainerType => n.kind === 'section' ? 'section' : n.graphic ? 'graphic' : n.kind === 'group' ? 'group' : 'frame'

export function nextUniqueSketchFrameName(doc: DesignDocument, pageId: string, base: string): string {
  const page = doc.pages.find(p => p.id === pageId)
  if (!page) return base
  const used = new Set<string>()
  const seen = new Set<string>()
  const stack = [...page.children]
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const item = doc.nodes[id]
    if (!item) continue
    used.add(item.name)
    for (const child of item.children) stack.push(child)
  }
  if (!used.has(base)) return base
  let index = 2
  while (used.has(`${base} ${index}`)) index += 1
  return `${base} ${index}`
}

function readLayerFlags(doc: DesignDocument, node: DesignNode): Record<string, unknown> | undefined {
  const raw = readSketchNodeBinding(doc, node, 'sketchLayerFlags')
  if (raw === undefined) return {}
  try {
    const flags: unknown = JSON.parse(raw)
    if (flags && typeof flags === 'object' && !Array.isArray(flags)) return flags as Record<string, unknown>
  } catch { /* An invalid source binding cannot be rewritten losslessly. */ }
}

function isDefaultTypeName(name: string, bases: readonly string[]): boolean {
  return bases.some(base => name === base || (name.startsWith(`${base} `) && /^\d+$/.test(name.slice(base.length + 1))))
}

function automaticName(layer: DesignNode, type: ContainerType, flags: Record<string, unknown>) {
  // Custom document names stay meaningful even without a Sketch source flag.
  if (flags.nameIsFixed === true) return false
  return isDefaultTypeName(layer.name, names[type]) ||
    (type === 'frame' && isDefaultTypeName(layer.name, ['画板', 'Artboard']))
}

function clippingCode(source: DesignNode, flags: Record<string, unknown>) {
  const code = flags.clippingBehavior
  if ((code === 0 || code === 1 || code === 2) && (source.kind === 'group' || (code !== 2) === source.clip)) return code
  return source.kind === 'group' ? 0 : source.clip ? 1 : 2
}

function captureStackPadding(source: DesignNode, flags: Record<string, unknown>) {
  const [top, right, bottom, left] = source.layout!.padding
  const paired = top === bottom && right === left, mode = flags.paddingSelection
  const valid = mode === 2 || paired && (mode === 1 || mode === 0 && top === right)
  Object.assign(flags, { topPadding: top, rightPadding: right, bottomPadding: bottom, leftPadding: left,
    paddingSelection: valid ? mode : paired ? 1 : 2 })
}

export function changeSketchContainerType(editor: Editor, target: ContainerType) {
  if (editor.readOnly || interfacePreference.getSnapshot().uiMode !== 'sketch' || !commitPendingEdits(editor)) return
  const { doc, page, selection } = editor.state, parents = editor.parentMap()
  const { uiMode, locale } = interfacePreference.getSnapshot()
  if (editor.readOnly || uiMode !== 'sketch' || isProtectedPage(doc, page)) return
  const roots = pageMoveRoots(doc, page, selection, parents, true)
  if (!roots?.length) return
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (roots.some(id => isEffectivelyHidden(doc, id, parents) || protectedNodeReason(doc, id, protectedScope) !== null)) return
  if (roots.some(id => !canChangeSketchContainer(doc, doc.nodes[id], doc.nodes[parents.get(id) ?? ''], target))) return
  const ids = roots.filter(id => typeOf(doc.nodes[id]) !== target)
  if (!ids.length) return
  if (ids.some(id => !!findDeclaredSlot(doc, id, parents))) return
  const en = locale === 'en'
  // A plain group's fill stack is its tint stack (including hidden/0-opacity
  // tints that could later be toggled on). A frame would silently treat those
  // paints as its own background, changing the composited result and losing the
  // Sketch tint semantics. Fail closed until the person removes the tint.
  if (target !== 'group' && ids.some(id => doc.nodes[id].kind === 'group' && doc.nodes[id].fills.length > 0)) {
    editor.notify(en
      ? 'Remove the group tints before converting this group to a frame.'
      : '请先移除编组色调，再将编组转换为画框。')
    return
  }
  // Frames and Sections both host native Sketch Stacks. Keep an existing
  // Stack when converting between them instead of stripping layout and
  // forcing the user to re-author it. Conversions to groups/graphics still
  // freeze and retire the stack, as do layout-bearing groups.
  const stacks = ids.filter(id => {
    const source = doc.nodes[id], mode = source.layout?.mode
    const preservesStack = (target === 'frame' || target === 'section') &&
      (source.kind === 'frame' || source.kind === 'section')
    return (mode === 'horizontal' || mode === 'vertical') && !preservesStack
  })
  const flagsById = new Map(ids.map(id => [id, readLayerFlags(doc, doc.nodes[id])]))
  if (ids.some(id => {
    const n = doc.nodes[id]
    return !flagsById.get(id) || n.layout?.mode === 'grid' ||
      hasSketchSmartLayout(doc, n) && readSketchSmartLayoutDirection(doc, n) === 'none' ||
      target === 'group' && (n.sketchTemplate || n.layoutGrid || n.layoutGrids?.length || n.prototypeOverflow || n.spatial?.perspective || n.spatial?.preserve3d)
  })) {
    editor.notify(en ? 'This container uses layout or frame properties that cannot be preserved by this conversion.' : '此转换无法保留容器现有的布局或画框属性。')
    return
  }
  let remove: ReturnType<typeof prepareLayoutRemove> | undefined
  try {
    if (stacks.length) remove = prepareLayoutRemove(doc, stacks, { fresh: true }, true)
  } catch (error) {
    if (!(error instanceof SelectionCommandError)) throw error
    editor.notify(error.message, { key: 'operationFailedCanvasRetained', error: error.message })
    return
  }
  const removedStacks = new Set(remove?.changedIds ?? [])
  // Sketch materializes a group's content bounds when changing it into a frame
  // or graphic. In the opposite direction it retains the authored frame, and
  // the layer-list/selection geometry derives its visible bounds from the children.
  const patches = new Map<string, Partial<DesignNode>>()
  const unboundSizeAxes = new Map<string, string[]>()
  const childAnimRebase = new Map<string, [number, number]>()
  const groupAnimRebase = new Map<string, ContainerAnimationMigration>()
  for (const id of ids) {
    const n = doc.nodes[id]
    if (n.kind !== 'group' || !n.children.length) continue
    const box = containerContentBounds(doc, id, parents)
    const nextWidth = Math.max(0.01, box.width)
    const nextHeight = Math.max(0.01, box.height)
    const changedAxes: string[] = []
    if (nextWidth !== n.width) changedAxes.push('width', 'sizing.minWidth', 'sizing.maxWidth')
    if (nextHeight !== n.height) changedAxes.push('height', 'sizing.minHeight', 'sizing.maxHeight')
    if (changedAxes.length) unboundSizeAxes.set(id, changedAxes)
    if (box.x !== 0 || box.y !== 0) childAnimRebase.set(id, [-box.x, -box.y])
    groupAnimRebase.set(id, {
      boxShift: { x: box.x, y: box.y },
      beforeTransform: [...n.transform],
      nextWidth,
      nextHeight,
    })
    // Cropping changes the local origin, not the parent-space repeat pivot.
    const rebased = frameCropPatches(doc, id, {
      ...(n.repeat ? { repeat: n.repeat } : {}),
      transform: multiply(n.transform, translate(box.x, box.y)), width: nextWidth, height: nextHeight,
    })
    for (const [child, patch] of Object.entries(rebased)) patches.set(child, patch)
  }
  const result = editor.change(en ? 'Convert Container Type' : '转换容器类型', draft => {
    if (remove) {
      applyLayoutRemove(draft, remove)
      // Sketch bakes the arranged rectangle but keeps each child's declared
      // sizing for later reuse, including Fill on a now-freeform child.
      for (const id of remove.changedIds) {
        for (const childId of doc.nodes[id].children) {
          const sizing = doc.nodes[childId].sizing
          if (sizing) draft.nodes[childId].sizing = { ...sizing }
        }
      }
    }
    for (const [id, patch] of patches) Object.assign(draft.nodes[id], patch)
    for (const [id, axes] of unboundSizeAxes) unbindNodeBindings(draft.nodes[id], axes)
    for (const [id, [dx, dy]] of childAnimRebase) {
      rebaseNodeAnimations(draft, draft.nodes[id].children, translate(dx, dy))
    }
    for (const id of ids) {
      const n = draft.nodes[id], source = doc.nodes[id], flags = flagsById.get(id)!
      const code = target === 'section' ? 2 : clippingCode(source, flags)
      if (automaticName(source, typeOf(source), flags)) {
        n.name = nextUniqueSketchFrameName(draft, page, names[target][en ? 1 : 0])
      }
      if (removedStacks.has(id)) {
        captureStackPadding(source, flags)
        suspendSketchContainerFit(draft, n, source)
      }
      if (target === 'graphic' || source.graphic) {
        for (const childId of n.children) {
          const child = draft.nodes[childId]
          if (target === 'graphic' && !doc.nodes[childId].constraints) {
            setSketchNodeBinding(draft, child, 'sketchGraphicReferenceOnly', 'true')
          } else if (source.graphic && readSketchNodeBinding(doc, doc.nodes[childId], 'sketchGraphicReferenceOnly') === 'true') {
            // The Graphic solver creates these two references to scale its children.
            // Discard only its default anchors when the Graphic no longer owns them.
            if (child.constraints?.horizontal === 'start' && child.constraints.vertical === 'start') delete child.constraints
            deleteSketchNodeBinding(draft, child, 'sketchGraphicReferenceOnly')
          }
        }
      }
      flags.clippingBehavior = code
      if (target === 'group') {
        // Frame-only fields make the kernel reject a group conversion or leak orphan metadata.
        delete n.codeLayer
        delete n.devStatus
        delete n.guides
        delete n.strokeWeights
        for (const s of n.strokes) {
          delete s.sideWeights
          delete s.strokeSide
        }
        n.radii = [0, 0, 0, 0]
        n.smoothing = 0
        delete n.cornerStyle
        delete n.cornerStyles
        delete n.autoCorners
        delete n.layoutGrid
        delete n.layoutGrids
        delete n.prototypeOverflow
        delete n.spatial
        for (const key of FRAME_OVERLAY_BINDING_KEYS)
          deleteSketchNodeBinding(draft, n, key)
        // Fills on a Sketch Group act as a Group Tint over all descendants;
        // clear an artboard/frame's background fill when demoting to a Group (#4569).
        const clearedFills = source.kind !== 'group'
        if (clearedFills) {
          n.fills = []
          delete n.sketchLayerStyleOverridden
        }
        if (n.bindings) {
          for (const key of Object.keys(n.bindings)) {
            if (
              key === 'cornerRadius' ||
              key.startsWith('radii.') ||
              key.startsWith('strokeWeights.') ||
              key.startsWith('layoutGrids.') ||
              (!n.layout && (key === 'layout' || key.startsWith('layout.'))) ||
              (clearedFills && key.startsWith('fills.'))
            ) {
              delete n.bindings[key]
            }
          }
          if (!Object.keys(n.bindings).length) delete n.bindings
        }
        if (n.styleRefs) {
          delete n.styleRefs.layoutGrids
          if (clearedFills) delete n.styleRefs.fills
          if (!Object.keys(n.styleRefs).length) delete n.styleRefs
        }
      }
      if (target === 'section') {
        flags.groupBehavior = 4
        delete n.codeLayer
        delete n.devStatus
        delete n.guides
        delete n.strokeWeights
        for (const s of n.strokes) {
          delete s.sideWeights
          delete s.strokeSide
        }
        delete n.prototypeOverflow
        delete n.sketchTemplate
        delete n.layoutGrid
        delete n.layoutGrids
        delete n.spatial
        for (const key of FRAME_OVERLAY_BINDING_KEYS)
          deleteSketchNodeBinding(draft, n, key)
        if (n.bindings) {
          for (const key of Object.keys(n.bindings)) {
            if (
              key.startsWith('strokeWeights.') ||
              key.startsWith('layoutGrids.') ||
              (!n.layout && (key === 'layout' || key.startsWith('layout.')))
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
      } else if (target === 'group') flags.groupBehavior = 0
      else {
        delete flags.groupBehavior
        if (target === 'graphic') {
          delete n.codeLayer
          delete n.devStatus
          delete n.guides
          delete n.sketchTemplate
          delete n.layoutGrid
          delete n.layoutGrids
          delete n.prototypeOverflow
          delete n.spatial
          for (const key of FRAME_OVERLAY_BINDING_KEYS)
            deleteSketchNodeBinding(draft, n, key)
          if (n.styleRefs) {
            delete n.styleRefs.layoutGrids
            if (!Object.keys(n.styleRefs).length) delete n.styleRefs
          }
        }
        if (n.bindings) {
          for (const key of Object.keys(n.bindings)) {
            if (
              (target === 'graphic' && key.startsWith('layoutGrids.')) ||
              (!n.layout && (key === 'layout' || key.startsWith('layout.')))
            ) {
              delete n.bindings[key]
            }
          }
          if (!Object.keys(n.bindings).length) delete n.bindings
        }
      }
      setSketchNodeBinding(draft, n, 'sketchLayerFlags', JSON.stringify(flags))
      n.kind = target === 'graphic' ? 'frame' : target
      n.clip = target !== 'group' && code !== 2
      if (target === 'graphic') {
        n.graphic = true
        if (draft.schemaVersion < 23) draft.schemaVersion = 23
      } else delete n.graphic
      migrateContainerAnimationTrack(draft, id, n, {
        ...groupAnimRebase.get(id),
        clearFills: target === 'group' && source.kind !== 'group',
        clearStrokes: false,
      })
      if (hasSketchSmartLayout(doc, source)) rebaseSketchSmartLayout(draft, n)
    }
    if (target === 'section') prunePrototypeReferences(doc, draft, ids)
    if (target === 'group' || target === 'graphic') {
      if (target === 'graphic' && draft.prototype) {
        const demoted = new Set(ids)
        if (draft.prototype.startNode && demoted.has(draft.prototype.startNode)) delete draft.prototype.startNode
        if (draft.prototype.flows?.some(flow => demoted.has(flow.startNode))) {
          draft.prototype.flows = draft.prototype.flows.filter(flow => !demoted.has(flow.startNode))
          if (!draft.prototype.flows.length) delete draft.prototype.flows
        }
      }
      pruneDemotedFrameTargets(draft, ids)
      prunePrototypeReferences(doc, draft)
    }
  }, roots)
  if (result.status === 'rejected' && result.message) {
    editor.notify(result.message, { key: 'operationFailedCanvasRetained', error: result.message })
  }
}

/** Convert all unlocked, convertible groups on the current page (including
 * nested groups inside frames, sections, or outer groups) to frames in one
 * undoable step. Locked groups are skipped without blocking unlocked ones or
 * hijacking the selection. */
export function convertPageGroupsToFrames(editor: Editor): boolean {
  if (editor.readOnly || interfacePreference.getSnapshot().uiMode !== 'sketch' || !commitPendingEdits(editor)) return false
  const { doc, page } = editor.state
  const { uiMode, locale } = interfacePreference.getSnapshot()
  if (editor.readOnly || uiMode !== 'sketch' || isProtectedPage(doc, page)) return false
  const en = locale === 'en'
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const pageRoots = doc.pages.find(entry => entry.id === page)?.children ?? []
  let convertible: string[] = []
  const flagsById = new Map<string, Record<string, unknown>>()
  const visited = new Set<string>()
  const visit = (id: string) => {
    if (visited.has(id)) return
    visited.add(id)
    const n = doc.nodes[id]
    if (!n || !n.visible || n.locked || protectedNodeReason(doc, id, protectedScope) !== null) return
    if (n.instance) {
      const slotContents = n.instance.slotContents
      if (slotContents) {
        for (const roots of Object.values(slotContents)) {
          for (const rootId of roots) {
            if (!isEffectivelyHidden(doc, rootId, parents) && !isEffectivelyLocked(doc, rootId, parents)) visit(rootId)
          }
        }
      }
      return
    }
    if (n.component || n.componentSet || n.instanceOrigin || n.booleanOperation) return
    for (const childId of n.children) visit(childId)
    if (n.kind !== 'group') return
    if (findDeclaredSlot(doc, id, parents)) return
    const parentNode = doc.nodes[parents.get(id) ?? '']
    if (n.layout && n.layout.mode !== 'none' && parentNode?.instanceOrigin) return
    if (!canChangeSketchContainer(doc, n, parentNode, 'frame')) return
    const flags = readLayerFlags(doc, n)
    if (!flags || n.layout?.mode === 'grid' ||
        n.fills.length > 0 ||
        (hasSketchSmartLayout(doc, n) && readSketchSmartLayoutDirection(doc, n) === 'none')) return
    flagsById.set(id, flags)
    convertible.push(id)
  }
  for (const id of pageRoots) visit(id)
  if (!convertible.length) {
    editor.notify(en ? 'This page has no groups to convert.' : '当前页面没有可转换的编组。')
    return false
  }
  const stacks = convertible.filter(id => {
    const mode = doc.nodes[id].layout?.mode
    return mode === 'horizontal' || mode === 'vertical'
  })
  let remove: ReturnType<typeof prepareLayoutRemove> | undefined
  try {
    if (stacks.length) {
      try {
        remove = prepareLayoutRemove(doc, stacks, { fresh: true }, true)
      } catch (error) {
        // Only the page-wide command discovers targets automatically. Keep
        // aggregate limits and revalidate the entire surviving batch.
        if (!(error instanceof SelectionCommandError) || error.code === 'request_budget' || error.code === 'invalid_params') throw error
        const skipped = new Set<string>()
        for (const id of stacks) {
          try { prepareLayoutRemove(doc, [id], { fresh: true }, true) }
          catch (reason) {
            if (!(reason instanceof SelectionCommandError) || reason.code === 'request_budget') throw reason
            skipped.add(id)
          }
        }
        convertible = convertible.filter(id => !skipped.has(id))
        if (!convertible.length) throw error
        const valid = stacks.filter(id => !skipped.has(id))
        if (valid.length) remove = prepareLayoutRemove(doc, valid, { fresh: true }, true)
        editor.notify(en ? 'Skipped groups whose layout could not be removed.' : '已跳过无法移除布局的编组。')
      }
    }
  } catch (error) {
    if (!(error instanceof SelectionCommandError)) throw error
    editor.notify(error.message, { key: 'operationFailedCanvasRetained', error: error.message })
    return false
  }
  // `convertible` is collected in post-order (innermost groups first) so
  // rebasing each group's bounds onto the live draft composes cleanly even
  // when a group is nested inside another group.
  const result = editor.change(en ? 'Convert Groups to Frames' : '将编组转换为画框', draft => {
    if (remove) {
      applyLayoutRemove(draft, remove)
      for (const id of remove.changedIds) {
        for (const childId of doc.nodes[id].children) {
          const sizing = doc.nodes[childId].sizing
          if (sizing) draft.nodes[childId].sizing = { ...sizing }
        }
      }
    }
    for (const id of convertible) {
      const n = draft.nodes[id], source = doc.nodes[id], flags = { ...flagsById.get(id)! }
      let groupMigration: ContainerAnimationMigration | undefined
      if (n.children.length) {
        const beforeTransform = [...n.transform] as DesignNode['transform']
        const prevWidth = n.width
        const prevHeight = n.height
        const box = containerContentBounds(draft, id, parents)
        const nextWidth = Math.max(0.01, box.width)
        const nextHeight = Math.max(0.01, box.height)
        groupMigration = {
          boxShift: { x: box.x, y: box.y },
          beforeTransform,
          nextWidth,
          nextHeight,
        }
        const rebased = frameCropPatches(draft, id, {
          ...(n.repeat ? { repeat: n.repeat } : {}),
          transform: multiply(n.transform, translate(box.x, box.y)),
          width: nextWidth,
          height: nextHeight,
        })
        for (const [child, patch] of Object.entries(rebased)) Object.assign(draft.nodes[child], patch)
        const changedAxes: string[] = []
        if (nextWidth !== prevWidth) changedAxes.push('width', 'sizing.minWidth', 'sizing.maxWidth')
        if (nextHeight !== prevHeight) changedAxes.push('height', 'sizing.minHeight', 'sizing.maxHeight')
        if (changedAxes.length) unbindNodeBindings(n, changedAxes)
        if (box.x !== 0 || box.y !== 0) {
          rebaseNodeAnimations(draft, n.children, translate(-box.x, -box.y))
        }
      }
      const code = clippingCode(source, flags)
      if (automaticName(source, 'group', flags)) {
        n.name = nextUniqueSketchFrameName(draft, page, names.frame[en ? 1 : 0])
      }
      if (source.layout?.mode === 'horizontal' || source.layout?.mode === 'vertical') {
        captureStackPadding(source, flags)
        suspendSketchContainerFit(draft, n, source)
      }
      flags.clippingBehavior = code
      delete flags.groupBehavior
      setSketchNodeBinding(draft, n, 'sketchLayerFlags', JSON.stringify(flags))
      n.kind = 'frame'
      n.clip = code !== 2
      delete n.graphic
      migrateContainerAnimationTrack(draft, id, n, groupMigration)
      if (hasSketchSmartLayout(doc, source)) rebaseSketchSmartLayout(draft, n)
    }
  })
  return result.status === 'committed'
}

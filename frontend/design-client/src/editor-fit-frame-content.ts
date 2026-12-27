import { rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import type { Editor } from './engine'
import { selectionParentBounds } from './canvas-view'
import { canFitFrameContents, frameCropPatches, instanceUsesAutoLayout, rebaseFrameCropAnimations } from './selection-properties'
import { apply, unionBounds } from './geometry'
import { interfacePreference } from './interface-preference'
import { defaultSizing, type DesignDocument, type DesignNode, type Matrix } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { SKETCH_SECTION_PADDING } from './sketch-sections'
import { applyWholeTextStyle } from './text'
import { unbindNodeProperties } from './node-bindings'

export function executeFitFrameContent(
  editor: Editor,
  before: DesignDocument,
  lockedSelectionIds: (editor: Editor) => string[],
  fitAxes?: readonly ('width' | 'height')[],
): void {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  const ids = editor.topSelection()
  const frame = ids.length === 1 ? before.nodes[ids[0]] : undefined
  const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
  const parents = editor.parentMap(before)
  const protectedScope = createProtectedNodeScope(before, parents)
  if (
    !frame ||
    protectedScope.protectedPages.has(editor.state.page) ||
    protectedNodeReason(before, frame.id, protectedScope) !== null ||
    !canFitFrameContents(before, frame, sketch) ||
    lockedSelectionIds(editor).length
  ) return
  const axes = fitAxes ?? ['width', 'height']
  if (frame.instance) {
    const source = before.nodes[frame.instance.componentId]
    const autoLayout = instanceUsesAutoLayout(before, frame)
    const children = frame.children
      .map(id => before.nodes[id])
      .filter((child): child is DesignNode => !!child?.visible && (!autoLayout || !child.sizing?.absolute))
    if (!source || !children.length) return
    const content = unionBounds(children.map(child => selectionParentBounds(before, child.id)))
    let smart: { axis?: number; anchor?: number; minSize?: number; maxSize?: number; leading?: number; trailing?: number } | undefined
    const rawSmart = readSketchNodeBinding(before, source, 'sketchSmartLayout')
    if (rawSmart) { try { smart = JSON.parse(rawSmart) } catch { smart = undefined } }
    let width = frame.width, height = frame.height
    if (smart && (smart.axis === 0 || smart.axis === 1)) {
      const axis = smart.axis
      const leading = typeof smart.leading === 'number' && Number.isFinite(smart.leading) ? smart.leading : 0
      const trailing = typeof smart.trailing === 'number' && Number.isFinite(smart.trailing) ? smart.trailing : 0
      const start = axis === 0 ? content.x : content.y
      const end = axis === 0 ? content.x + content.width : content.y + content.height
      let target = Math.max(start, leading) + (end - start) + trailing
      const minSize = typeof smart.minSize === 'number' && smart.minSize > 0 ? smart.minSize : 0
      const maxSize = typeof smart.maxSize === 'number' && smart.maxSize > 0 ? smart.maxSize : 0
      if (minSize > 0) target = Math.max(target, minSize)
      if (maxSize > 0) target = Math.min(target, maxSize)
      target = Math.max(0.01, target)
      if (axis === 0 && axes.includes('width')) width = target
      else if (axis === 1 && axes.includes('height')) height = target
    } else {
      const padding = (frame.layout && frame.layout.mode !== 'none' ? frame.layout : source.layout)?.padding ?? [0, 0, 0, 0]
      if (axes.includes('width')) width = Math.max(0.01, content.width + padding[1] + padding[3])
      if (axes.includes('height')) height = Math.max(0.01, content.height + padding[0] + padding[2])
    }
    let dx = 0, dy = 0
    if (smart?.axis === 0 && smart.anchor === 1) dx = (frame.width - width) / 2
    else if (smart?.axis === 0 && smart.anchor === 2) dx = frame.width - width
    if (smart?.axis === 1 && smart.anchor === 1) dy = (frame.height - height) / 2
    else if (smart?.axis === 1 && smart.anchor === 2) dy = frame.height - height
    const rootOverride = frame.instance.overrides.$root
    const fitInstanceAxes: ('width' | 'height')[] = smart && (smart.axis === 0 || smart.axis === 1)
      ? (smart.axis === 0 && axes.includes('width') ? ['width'] : smart.axis === 1 && axes.includes('height') ? ['height'] : [])
      : [...axes]
    const hasBoundAxis = fitInstanceAxes.some(axis => Boolean(frame.bindings?.[axis]))
    const overrideMatches = fitInstanceAxes.every(axis => {
      const fitted = axis === 'width' ? width : height
      const matchesMaster = Math.abs(fitted - source[axis]) <= 1e-6
      const hasOverride = !!rootOverride && Object.hasOwn(rootOverride, axis)
      return matchesMaster ? !hasOverride : hasOverride && rootOverride[axis] === fitted
    })
    if (width === frame.width && height === frame.height && !dx && !dy && overrideMatches && !hasBoundAxis) return
    editor.change('调整尺寸以适应内容', draft => {
      const target = draft.nodes[frame.id]
      target.width = width
      target.height = height
      unbindNodeProperties(target, fitInstanceAxes)
      if (dx || dy) {
        const beforeTransform: Matrix = [...target.transform]
        const origin = apply(target.transform, { x: dx, y: dy })
        target.transform = [target.transform[0], target.transform[1], target.transform[2], target.transform[3], origin.x, origin.y]
        if (target.repeat) {
          target.repeat = repeatAfterLocalTransform(beforeTransform, target.transform, target.repeat)
        }
      }
      rebaseNodeLocalGeometryAnimations(draft, frame, target, { syncNetwork: false })
      const instance = target.instance
      if (instance) {
        for (const axis of fitInstanceAxes) {
          const fitted = axis === 'width' ? width : height
          if (Math.abs(fitted - source[axis]) <= 1e-6) {
            if (instance.overrides.$root) delete instance.overrides.$root[axis]
          } else {
            const root = (instance.overrides.$root ??= {})
            root[axis] = fitted
          }
        }
        if (instance.overrides.$root && !Object.keys(instance.overrides.$root).length) {
          delete instance.overrides.$root
        }
      }
    })
    return
  }
  const sizing = { ...defaultSizing(), ...frame.sizing }
  if (frame.kind === 'text') {
    const unboundAxes: ('width' | 'height')[] = []
    for (const axis of axes) {
      sizing[axis] = 'hug'
      unboundAxes.push(axis)
      if (axis === 'width') delete sizing.widthRatio
      else delete sizing.heightRatio
    }
    if (sizing.width === 'hug') {
      sizing.height = 'hug'
      delete sizing.heightRatio
      if (!unboundAxes.includes('height')) unboundAxes.push('height')
    }
    editor.updateProperties(ids, node => {
      node.sizing = sizing
      unbindNodeProperties(node, unboundAxes)
      applyWholeTextStyle(node, { wrap: sizing.width !== 'hug' })
    }, '调整尺寸以适应内容')
    return
  }
  const autoLayout = frame.layout?.mode === 'horizontal' || frame.layout?.mode === 'vertical' || frame.layout?.mode === 'grid'
  for (const axis of axes) {
    sizing[axis] = autoLayout ? 'hug' : 'fixed'
    if (axis === 'width') delete sizing.widthRatio
    else delete sizing.heightRatio
  }
  if (autoLayout) {
    const hasBoundAxis = axes.some(axis => Boolean(frame.bindings?.[axis]))
    if (axes.every(axis => frame.sizing?.[axis] === 'hug') && !hasBoundAxis) return
    editor.change('调整尺寸以适应内容', draft => {
      const target = draft.nodes[frame.id]
      target.sizing = sizing
      unbindNodeProperties(target, axes)
    })
    return
  }
  const children = frame.children.filter(id => before.nodes[id].visible)
  const box = unionBounds(children.map(id => selectionParentBounds(before, id)))
  if (frame.kind === 'section') {
    box.x -= SKETCH_SECTION_PADDING
    box.y -= SKETCH_SECTION_PADDING
    box.width += SKETCH_SECTION_PADDING * 2
    box.height += SKETCH_SECTION_PADDING * 2
  }
  if (axes.some(axis => !(box[axis] > 0))) return
  const fitWidth = axes.includes('width'), fitHeight = axes.includes('height')
  const origin = apply(frame.transform, { x: fitWidth ? box.x : 0, y: fitHeight ? box.y : 0 })
  const patches = frameCropPatches(before, frame.id, {
    transform: [...frame.transform.slice(0, 4), origin.x, origin.y] as DesignNode['transform'],
    width: fitWidth ? box.width : frame.width, height: fitHeight ? box.height : frame.height,
    sizing,
  })
  editor.change('调整尺寸以适应内容', draft => {
    for (const [id, patch] of Object.entries(patches)) Object.assign(draft.nodes[id], patch)
    rebaseFrameCropAnimations(draft, before, frame.id, patches[frame.id]?.transform)
    unbindNodeProperties(draft.nodes[frame.id], axes)
  })
}

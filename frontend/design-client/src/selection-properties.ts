import { desktopBridge } from './desktop'
import { defaultSizing, defaultTextStyle, type Constraints, type DesignDocument, type DesignNode, type Matrix } from './model'
import { rebaseNodeAnimations, rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { repeatAfterLocalTransform, transformRepeatPivot, translateRepeatPivot } from './repeat-transforms'
import { localBounds, parentBounds, selectionLocalBounds, selectionParentBounds } from './canvas-view'
import { figmaRotationDegrees } from './rotation-field'
import { propertyUnits, type PropertyUnits } from './property-units'
import { apply, bounds, boxPoints, inverse, multiply } from './geometry'
import { kernelScaleGeometry } from './kernel/picking'
import type { Editor } from './engine'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { interactivePath } from './selection-hierarchy'
import type { SketchAnchor } from './sketch-numeric-anchor'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { relativeBase } from './layout-sizing'
import { unbindBindingsPatch, unbindNodeBindings } from './node-binding-unbind'
export { figmaPositionOffset } from './sketch-frame-distance'

export function commonValue<T>(values: T[]): T | undefined {
  return values.length && values.every((value) => Object.is(value, values[0])) ? values[0] : undefined
}
/** Handle intent is explicit; a zero movement in one axis of a corner drag
 * still authors both axes. For a world-axis multi-selection edge, map that
 * axis to each node's local dimension directions. */
export function resizeGestureAxes(handle: number, proportional: boolean, world?: Matrix): readonly ('width' | 'height')[] {
  if (handle < 4 || proportional) return ['width', 'height']
  const horizontal = (handle - 4) % 2 === 1
  if (!world) return horizontal ? ['width'] : ['height']
  const component = horizontal ? 0 : 1
  const axes: ('width' | 'height')[] = []
  if (Math.abs(world[component]) > 1e-10 * Math.hypot(world[0], world[1])) axes.push('width')
  if (Math.abs(world[component + 2]) > 1e-10 * Math.hypot(world[2], world[3])) axes.push('height')
  return axes
}
type FlipAxis = 'x' | 'y'
function multiplyLinear2(a: readonly number[], b: readonly number[]) {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
  ]
}
/** Which local axis the current reflected scaling reverses. When the resize
 * basis follows the layer's own axes, D = source⁻¹·transform is diagonal;
 * when it is fixed in parent space, transform·source⁻¹ carries the scaling
 * independently of the layer's rotation, so its reflection axis is stable
 * across 45°. */
function flippedLocalAxis(sourceLinear: Matrix, transform: Matrix, detSource: number): FlipAxis {
  if (!Number.isFinite(detSource) || Math.abs(detSource) <= 1e-12) return 'x'
  const s = [sourceLinear[0], sourceLinear[1], sourceLinear[2], sourceLinear[3]]
  const t = [transform[0], transform[1], transform[2], transform[3]]
  const inverseSource = [s[3] / detSource, -s[1] / detSource, -s[2] / detSource, s[0] / detSource]
  const H = multiplyLinear2(t, inverseSource)
  const D = multiplyLinear2(inverseSource, t)
  const diagonal = (m: number[]) => {
    const scale = Math.hypot(m[0], m[1], m[2], m[3])
    return scale > 0 && Math.abs(m[1]) <= 1e-8 * scale && Math.abs(m[2]) <= 1e-8 * scale
  }
  if (diagonal(H)) {
    if (H[0] < 0 && H[3] >= 0) return 'x'
    if (H[3] < 0 && H[0] >= 0) return 'y'
  }
  if (diagonal(D)) {
    if (D[0] < 0 && D[3] >= 0) return 'x'
    if (D[3] < 0 && D[0] >= 0) return 'y'
  }
  const b = (H[1] + H[2]) / 2
  const tr = H[0] + H[3], det = H[0] * H[3] - b * b
  const disc = Math.sqrt(Math.max(0, tr * tr - 4 * det))
  const lambda = (tr - disc) / 2
  let vx = b, vy = lambda - H[0]
  if (Math.hypot(vx, vy) <= 1e-12) { vx = lambda - H[3]; vy = b }
  if (Math.hypot(vx, vy) <= 1e-12) return 'x'
  return Math.abs(vx) >= Math.abs(vy) ? 'x' : 'y'
}
export type SelectionMetric = 'x' | 'y' | 'width' | 'height' | 'rotation' | 'opacity'
export function selectionMetric(node: DesignNode, field: SelectionMetric, doc?: DesignDocument, resolvedUnits?: PropertyUnits): number {
  if (field === 'rotation') return figmaRotationDegrees(node.transform, node.id)
  if (field === 'opacity') return node.opacity * 100
  const units = resolvedUnits ?? (doc ? propertyUnits(doc, node.id) : { parentX: 1, parentY: 1, width: 1, height: 1 })
  if (field === 'x' || field === 'y') return (doc ? selectionParentBounds(doc, node.id, node.transform) : parentBounds(node))[field] * (field === 'x' ? units.parentX : units.parentY)
  const bounds = doc ? selectionLocalBounds(doc, node.id) : localBounds(node)
  return field === 'width'
    ? bounds.width * Math.hypot(node.transform[0], node.transform[1]) * units.width
    : bounds.height * Math.hypot(node.transform[2], node.transform[3]) * units.height
}
/** Shared single/multi Inspector position edit, preserving local geometry. */
export function setNodePosition(node: DesignNode, axis: 'x' | 'y', value: number, doc: DesignDocument, resolvedUnits?: PropertyUnits) {
  const units = resolvedUnits ?? propertyUnits(doc, node.id), scale = axis === 'x' ? units.parentX : units.parentY
  if (!Number.isFinite(value) || !Number.isFinite(scale) || scale <= 0) throw new Error('图层位置必须为有限数值')
  const index = axis === 'x' ? 4 : 5
  const currentTranslate = node.transform[index]
  const origin = selectionParentBounds(doc, node.id, node.transform)[axis]
  const delta = value / scale - origin
  const nextTranslate = currentTranslate + delta
  if (!Number.isFinite(currentTranslate) || !Number.isFinite(delta) || !Number.isFinite(nextTranslate)) {
    throw new Error('图层位置必须为有限数值')
  }
  node.transform[index] = nextTranslate
  if (node.repeat) {
    node.repeat = translateRepeatPivot(node.repeat, axis === 'x' ? delta : 0, axis === 'y' ? delta : 0)
  }
}
export function resizeNodeDimension(node: DesignNode, axis: 'width' | 'height', value: number, doc?: DesignDocument, resolvedUnits?: PropertyUnits, anchor: SketchAnchor | Constraints = 0): boolean {
  const nodeUnits = resolvedUnits ?? (doc ? propertyUnits(doc, node.id) : undefined)
  const units = nodeUnits?.[axis] ?? 1
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(units) || units <= 0) throw new Error('图层尺寸必须为正数')
  const current = selectionMetric(node, axis, doc, nodeUnits)
  if (current <= 1e-6) {
    // A zero-extent axis (e.g. a horizontal line with height 0) has no valid
    // aspect ratio; scaling by value / 1e-10 would blow up the orthogonal axis
    // or translation and roll back the whole batch.
    if (node.kind !== 'group' && !node.network && !node.vectorGeometry) {
      const scale = axis === 'width' ? Math.hypot(node.transform[0], node.transform[1]) : Math.hypot(node.transform[2], node.transform[3])
      if (!Number.isFinite(scale) || scale <= 0) return false
      const nextSize = value / (units * scale)
      if (!Number.isFinite(nextSize) || nextSize <= 0) throw new Error('图层尺寸必须为正数')
      node[axis] = nextSize
      if (node.sizing || node.kind === 'text') {
        const nextSizing = { ...defaultSizing(), ...node.sizing, [axis]: 'fixed' as const }
        if (axis === 'width') delete nextSizing.widthRatio
        else delete nextSizing.heightRatio
        node.sizing = nextSizing
      }
      if (node.kind === 'text') node.textStyle = { ...defaultTextStyle(), ...node.textStyle, wrap: node.sizing?.width !== 'hug' }
      unbindNodeBindings(node, [axis])
      return true
    }
    return false
  }
  const ratio = value / current
  if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('图层尺寸必须为正数')
  const sx = axis === 'width' || node.constrainProportions ? ratio : 1
  const sy = axis === 'height' || node.constrainProportions ? ratio : 1
  const box = doc ? selectionLocalBounds(doc, node.id) : localBounds(node)
  const localAnchor = typeof anchor === 'number' ? anchor : 0
  const centered = localAnchor === 0.5 && node.constrainProportions
  const pivotX = localAnchor && (axis === 'width' || centered) ? box.x + localAnchor * box.width : box.x
  const pivotY = localAnchor && (axis === 'height' || centered) ? box.y + localAnchor * box.height : box.y
  const next = multiply(node.transform, [sx, 0, 0, sy, pivotX * (1 - sx), pivotY * (1 - sy)])
  if (typeof anchor !== 'number') {
    const { horizontal, vertical } = anchor
    const fixedX = horizontal === 'start' || horizontal === 'end'
    const fixedY = vertical === 'start' || vertical === 'end'
    if (fixedX || fixedY) {
      // Pins refer to the parent-space bounds, including for a flipped or
      // rotated layer. `next` still scales the original local geometry.
      const corners = boxPoints(box)
      const before = bounds(corners.map(point => apply(node.transform, point)))
      const after = bounds(corners.map(point => apply(next, point)))
      if (fixedX) next[4] += before.x - after.x + (horizontal === 'end' ? before.width - after.width : 0)
      if (fixedY) next[5] += before.y - after.y + (vertical === 'end' ? before.height - after.height : 0)
    }
  }
  const beforeTransform: Matrix = [...node.transform]
  Object.assign(node, resizedNode(node, next, node.constrainProportions ? ['width', 'height'] : [axis]))
  if (Object.hasOwn(node, 'bindings') && node.bindings === undefined) delete node.bindings
  if (node.repeat) {
    node.repeat = repeatAfterLocalTransform(beforeTransform, node.transform, node.repeat)
  }
  // Explicit values must not acquire oldSize*(newSize/oldSize) rounding;
  // otherwise equal batch edits can incorrectly display as mixed values.
  if (node.kind !== 'group' && !node.network && !node.vectorGeometry) {
    const scale = axis === 'width' ? Math.hypot(node.transform[0], node.transform[1]) : Math.hypot(node.transform[2], node.transform[3])
    const nextSize = value / (units * scale)
    if (Number.isFinite(nextSize) && nextSize > 0) node[axis] = nextSize
  }
  return true
}

export function editableFrameCrop(editor: Editor): string | undefined {
  const { doc, page, selection } = editor.state
  if (selection.length !== 1) return
  const id = selection[0], frame = doc.nodes[id], parents = editor.parentMap(doc)
  if (!frame || (frame.kind !== 'frame' && frame.kind !== 'section') ||
      !interactivePath(doc, page, id, false, parents).length) return
  // Stacks, component instances, and frames nested inside a Stack all support
  // Command-crop through their box dimensions; rebasing children (including
  // relative sizing ratios) keeps their contents stable while resizing.
  return id
}

export function instanceUsesAutoLayout(doc: DesignDocument, frame: DesignNode): boolean {
  if (!frame.instance) return false
  if (frame.layout && frame.layout.mode !== 'none') return true
  const source = doc.nodes[frame.instance.componentId]
  return Boolean(source?.layout && source.layout.mode !== 'none')
}

export function instanceHasLayout(doc: DesignDocument, frame: DesignNode): boolean {
  if (!frame.instance) return false
  if (instanceUsesAutoLayout(doc, frame)) return true
  const source = doc.nodes[frame.instance.componentId]
  if (!source) return false
  return readSketchNodeBinding(doc, source, 'sketchSmartLayout') !== undefined ||
    readSketchNodeBinding(doc, source, 'sketchInferredGroupLayout') !== undefined
}

export function canFitFrameContents(doc: DesignDocument, frame: DesignNode, sketch = false): boolean {
  if (frame.locked || frame.instanceOrigin) return false
  if (protectedNodeReason(doc, frame.id, createProtectedNodeScope(doc)) !== null) return false
  if (frame.instance) {
    if (!instanceHasLayout(doc, frame)) return false
    const autoLayout = instanceUsesAutoLayout(doc, frame)
    return frame.children.some(id => {
      const child = doc.nodes[id]
      return !!child?.visible && (!autoLayout || !child.sizing?.absolute)
    })
  }
  // Text hug is a Figma text property too, not a Sketch-only fit.
  if (frame.kind === 'text') return !frame.textPath
  if (frame.kind !== 'frame' && !(sketch && frame.kind === 'section')) return false
  const autoLayout = frame.layout?.mode === 'horizontal' || frame.layout?.mode === 'vertical' || frame.layout?.mode === 'grid'
  // Explicit Windows Resize to fit crops a free frame once. Edge double-click
  // still requires auto layout (see canvas-handle-double-click).
  if (!sketch && !autoLayout && !frame.graphic && desktopBridge()?.platform !== 'win32') return false
  return frame.children.some(id => {
    const child = doc.nodes[id]
    return child?.visible && (!autoLayout || !child.sizing?.absolute)
  })
}

function isConstraintGroup(node: DesignNode | undefined): boolean {
  return !!node && node.kind === 'group' && !node.graphic && !node.instance && !node.booleanOperation
}

/** Resize the frame in its own axes. Rebase direct children so their world
 * transforms and the pin modes used by the next ordinary resize stay intact. */
export function frameCropPatches(doc: DesignDocument, id: string, patch: Partial<DesignNode>): Record<string, Partial<DesignNode>> {
  const frame = doc.nodes[id]
  const width = patch.width ?? frame.width, height = patch.height ?? frame.height
  const transform = patch.transform ?? frame.transform
  const offset = transform.every((value, index) => value === frame.transform[index])
    ? undefined : multiply(inverse(transform), frame.transform)
  const resized = width !== frame.width || height !== frame.height
  const patches: Record<string, Partial<DesignNode>> = {
    [id]: offset && frame.repeat && patch.repeat === undefined
      ? { ...patch, repeat: repeatAfterLocalTransform(frame.transform, transform, frame.repeat) }
      : patch,
  }
  const visitedGroups = new Set<string>()
  const rebaseGroupMembers = (groupId: string) => {
    if (visitedGroups.has(groupId)) return
    visitedGroups.add(groupId)
    const group = doc.nodes[groupId]
    if (!group) return
    for (const memberId of group.children) {
      const member = doc.nodes[memberId]
      if (!member) continue
      if (member.constraints?.frameScoped && resized) {
        patches[memberId] = {
          constraints: { ...member.constraints, referenceWidth: width, referenceHeight: height },
        }
      }
      if (isConstraintGroup(member)) {
        rebaseGroupMembers(memberId)
      }
    }
  }
  const croppedFrame: DesignNode = resized
    ? {
        ...frame,
        width,
        height,
        ...(patch.layout ? { layout: patch.layout } : {}),
        ...(patch.bindings ? { bindings: patch.bindings } : {}),
      }
    : frame
  for (const childId of frame.children) {
    const child = doc.nodes[childId]
    if (!child) continue
    let sizing: DesignNode['sizing'] | undefined
    if (resized && child.sizing) {
      const nextSizing = { ...child.sizing }
      if (child.sizing.width === 'relative' && width !== frame.width) {
        const baseX = relativeBase(doc, croppedFrame, child, 'width')
        if (baseX > 0 && Number.isFinite(baseX)) {
          const ratio = child.width / baseX
          if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 100) nextSizing.widthRatio = ratio
        }
      }
      if (child.sizing.height === 'relative' && height !== frame.height) {
        const baseY = relativeBase(doc, croppedFrame, child, 'height')
        if (baseY > 0 && Number.isFinite(baseY)) {
          const ratio = child.height / baseY
          if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 100) nextSizing.heightRatio = ratio
        }
      }
      if (nextSizing.widthRatio !== child.sizing.widthRatio || nextSizing.heightRatio !== child.sizing.heightRatio) {
        sizing = nextSizing
      }
    }
    if (offset || (child.constraints && resized) || sizing) {
      patches[childId] = {
        ...(offset && { transform: multiply(offset, child.transform) }),
        ...(offset && child.repeat && { repeat: transformRepeatPivot(child.repeat, offset) }),
        ...(child.constraints && resized && { constraints: { ...child.constraints, referenceWidth: width, referenceHeight: height } }),
        ...(sizing && { sizing }),
      }
    }
    if (resized && isConstraintGroup(child)) {
      rebaseGroupMembers(childId)
    }
  }
  return patches
}

/** Rebase the frame's own animation tracks and direct-child animation tracks
 * when a frame or section crop moves its local origin or changes its dimensions. */
export function rebaseFrameCropAnimations(
  draft: DesignDocument,
  before: DesignDocument,
  id: string,
  nextTransform: Matrix | undefined,
): void {
  if (!draft.animations?.length) return
  const frame = before.nodes[id]
  const nextFrame = draft.nodes[id]
  if (!frame || !nextFrame) return
  rebaseNodeLocalGeometryAnimations(draft, frame, nextFrame, { syncNetwork: false })
  if (!nextTransform || !frame.children.length) return
  if (nextTransform.every((value, index) => value === frame.transform[index])) return
  const offset = multiply(inverse(nextTransform), frame.transform)
  rebaseNodeAnimations(draft, frame.children, offset)
}

/** One resize contract for canvas handles and Inspector dimensions. Groups
 * derive their bounds from children, so their transform owns the resize.
 * Text changes its fixed layout box; only the Scale tool stretches glyphs. */
export function resizedNode(source: DesignNode, transform: Matrix, editedAxes?: readonly ('width' | 'height')[], exactPixelFit = false, flipAxis?: 'x' | 'y'): Partial<DesignNode> {
  const axes = editedAxes ?? ['width', 'height'] as const
  const unbound = unbindBindingsPatch(source, axes)
  if (source.kind === 'group') return { transform, ...unbound }
  const sourceLinear = source.transform
  if (exactPixelFit) {
    // Pixel fitting must land on the requested integer edges; keep the
    // historical normalized-basis result for this explicit command path.
    const sx = Math.hypot(transform[0], transform[1]) / Math.hypot(sourceLinear[0], sourceLinear[1])
    const sy = Math.hypot(transform[2], transform[3]) / Math.hypot(sourceLinear[2], sourceLinear[3])
    if (![sx, sy].every(v => Number.isFinite(v) && v > 0)) throw new Error('图层缩放矩阵无效')
    const near = (a: number, b: number) => Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(b))
    const b0 = transform[0] / sx, b1 = transform[1] / sx, b2 = transform[2] / sy, b3 = transform[3] / sy
    const sameLinear = near(b0, sourceLinear[0]) && near(b1, sourceLinear[1]) &&
      near(b2, sourceLinear[2]) && near(b3, sourceLinear[3])
    const sameOrigin = near(transform[4], sourceLinear[4]) && near(transform[5], sourceLinear[5])
    const normalizedTransform: Matrix = [
      sameLinear ? sourceLinear[0] : b0, sameLinear ? sourceLinear[1] : b1,
      sameLinear ? sourceLinear[2] : b2, sameLinear ? sourceLinear[3] : b3,
      sameOrigin ? sourceLinear[4] : transform[4], sameOrigin ? sourceLinear[5] : transform[5],
    ]
    const sizing = { ...defaultSizing(), ...source.sizing }
    for (const axis of axes) {
      sizing[axis] = 'fixed'
      if (axis === 'width') delete sizing.widthRatio
      else delete sizing.heightRatio
    }
    const unchangedSizing = !!source.sizing &&
      Object.keys(sizing).length === Object.keys(source.sizing).length &&
      (Object.keys(sizing) as (keyof typeof sizing)[]).every(k => Object.is(sizing[k], source.sizing![k]))
    return { transform: normalizedTransform, width: source.width * sx, height: source.height * sy,
      ...(source.vectorGeometry ? { vectorGeometry: kernelScaleGeometry(source.vectorGeometry, sx, sy) } : {}),
      ...(source.network ? { network: { ...source.network,
        vertices: source.network.vertices.map(v => ({ ...v, x: v.x * sx, y: v.y * sy })),
        edges: source.network.edges.map(e => ({ ...e,
          ...(e.c1 ? { c1: { x: e.c1.x * sx, y: e.c1.y * sy } } : {}),
          ...(e.c2 ? { c2: { x: e.c2.x * sx, y: e.c2.y * sy } } : {}) })),
      } } : {}),
      ...((source.sizing || source.kind === 'text') && !unchangedSizing ? { sizing } : {}),
      ...(source.kind === 'text' ? { textStyle: { ...defaultTextStyle(), ...source.textStyle, wrap: sizing.width !== 'hug' } } : {}),
      ...unbound,
    }
  }
  const lengthSquared = (x: number, y: number) => x * x + y * y
  const xAxis = lengthSquared(sourceLinear[0], sourceLinear[1])
  const yAxis = lengthSquared(sourceLinear[2], sourceLinear[3])
  if (!(xAxis > 0) || !(yAxis > 0)) throw new Error('图层缩放矩阵无效')
  // Authored-axis projection. A non-uniform scale in a differently oriented
  // selection basis must not become a permanent shear, so the magnitude moves
  // into width/height and the axis direction stays.
  const detSource = sourceLinear[0] * sourceLinear[3] - sourceLinear[1] * sourceLinear[2]
  const detTransform = transform[0] * transform[3] - transform[1] * transform[2]
  const flipped = detSource * detTransform < 0
  const sourceXLength = Math.sqrt(xAxis), sourceYLength = Math.sqrt(yAxis)
  let scaleX: number, scaleY: number
  let normalizedTransform: Matrix
  const sizing = { ...defaultSizing(), ...source.sizing }
  for (const axis of axes) {
    sizing[axis] = 'fixed'
    if (axis === 'width') delete sizing.widthRatio
    else delete sizing.heightRatio
  }
  // Auto-width text has no valid `{ width: 'hug', height: 'fixed' }` state:
  // resizing its vertical edge converts it into fixed-size wrapping text (#4969).
  if (source.kind === 'text' && sizing.width === 'hug' && sizing.height === 'fixed') {
    sizing.width = 'fixed'
    delete sizing.widthRatio
  }
  const unchangedSizing = !!source.sizing &&
    Object.keys(sizing).length === Object.keys(source.sizing).length &&
    (Object.keys(sizing) as (keyof typeof sizing)[]).every(k => Object.is(sizing[k], source.sizing![k]))
  if (flipped) {
    // 2x2 orthogonal polar decomposition of the reflected linear transform:
    // preserves local width/height continuously across all angles (including
    // 44° and 45°) without shear or cosine-projection collapse (#4944).
    const signDet = detTransform < 0 ? -1 : 1
    const qa = transform[0] + signDet * transform[3]
    const qb = transform[1] - signDet * transform[2]
    const qNorm = Math.hypot(qa, qb)
    let u0: number, u1: number, v0: number, v1: number
    if (qNorm > 1e-12) {
      u0 = qa / qNorm; u1 = qb / qNorm
      v0 = -signDet * u1; v1 = signDet * u0
    } else {
      const lx = Math.hypot(transform[0], transform[1])
      if (!(lx > 1e-12)) throw new Error('图层缩放矩阵无效')
      u0 = transform[0] / lx; u1 = transform[1] / lx
      v0 = -signDet * u1; v1 = signDet * u0
    }
    const rawSx = (transform[0] * u0 + transform[1] * u1) / sourceXLength
    const rawSy = (transform[2] * v0 + transform[3] * v1) / sourceYLength
    scaleX = Math.abs(rawSx) > 1e-12 ? Math.abs(rawSx) : Math.hypot(transform[0], transform[1]) / sourceXLength
    scaleY = Math.abs(rawSy) > 1e-12 ? Math.abs(rawSy) : Math.hypot(transform[2], transform[3]) / sourceYLength
    if (![scaleX, scaleY].every(v => Number.isFinite(v) && v > 0)) throw new Error('图层缩放矩阵无效')
    const sxSign = rawSx < 0 ? -1 : 1, sySign = rawSy < 0 ? -1 : 1
    let bx0 = u0 * sxSign * sourceXLength, bx1 = u1 * sxSign * sourceXLength
    let by0 = v0 * sySign * sourceYLength, by1 = v1 * sySign * sourceYLength
    let translateX = transform[4], translateY = transform[5]
    if (source.kind === 'text' || source.kind === 'frame' || source.kind === 'section') {
      const corners = (matrix: Matrix) => boxPoints({ x: 0, y: 0, width: source.width * scaleX, height: source.height * scaleY }).map(point => apply(matrix, point))
      const signed = bounds(corners([bx0, bx1, by0, by1, translateX, translateY]))
      // Flip back to source orientation so text/frame never mirrors its glyphs or child coordinate space.
      // Undo the axis the reflected scaling actually reversed instead of a source-axis dot product whose
      // sign changes at 45° (#5377, #6272).
      if ((flipAxis ?? flippedLocalAxis(sourceLinear, transform, detSource)) === 'x') { bx0 = -bx0; bx1 = -bx1 }
      else { by0 = -by0; by1 = -by1 }
      const positive = bounds(corners([bx0, bx1, by0, by1, translateX, translateY]))
      translateX += signed.x - positive.x
      translateY += signed.y - positive.y
    }
    normalizedTransform = [bx0, bx1, by0, by1, translateX, translateY]
  } else {
    let sx = (transform[0] * sourceLinear[0] + transform[1] * sourceLinear[1]) / xAxis
    let sy = (transform[2] * sourceLinear[2] + transform[3] * sourceLinear[3]) / yAxis
    const sxLength = Math.hypot(transform[0], transform[1]), syLength = Math.hypot(transform[2], transform[3])
    const degenerateX = Math.abs(sx) <= 1e-6 * sxLength / sourceXLength
    const degenerateY = Math.abs(sy) <= 1e-6 * syLength / sourceYLength
    const magnitudeX = sxLength / sourceXLength, magnitudeY = syLength / sourceYLength
    if (degenerateX && degenerateY) { sx = magnitudeX; sy = magnitudeY }
    else if (degenerateX) sx = Math.sign(sy) * magnitudeX
    else if (degenerateY) sy = Math.sign(sx) * magnitudeY
    if (![sx, sy].every(v => Number.isFinite(v) && v !== 0)) throw new Error('图层缩放矩阵无效')
    let mirrorX = sx < 0 ? -1 : 1, mirrorY = sy < 0 ? -1 : 1
    scaleX = Math.abs(sx); scaleY = Math.abs(sy)
    let translateX = transform[4], translateY = transform[5]
    // Pulling a text or frame handle across the opposite edge moves the origin in
    // Figma/Sketch; it never mirrors glyphs or inverts the child coordinate space.
    if ((source.kind === 'text' || source.kind === 'frame' || source.kind === 'section') && (mirrorX < 0 || mirrorY < 0)) {
      const corners = (matrix: Matrix) => boxPoints({ x: 0, y: 0, width: source.width * scaleX, height: source.height * scaleY }).map(point => apply(matrix, point))
      const signed = bounds(corners([sourceLinear[0] * mirrorX, sourceLinear[1] * mirrorX, sourceLinear[2] * mirrorY, sourceLinear[3] * mirrorY, translateX, translateY]))
      const positive = bounds(corners([sourceLinear[0], sourceLinear[1], sourceLinear[2], sourceLinear[3], translateX, translateY]))
      translateX += signed.x - positive.x
      translateY += signed.y - positive.y
      mirrorX = 1; mirrorY = 1
    }
    normalizedTransform = [
      sourceLinear[0] * mirrorX, sourceLinear[1] * mirrorX,
      sourceLinear[2] * mirrorY, sourceLinear[3] * mirrorY,
      translateX, translateY,
    ]
  }
  const point = (p: { x: number; y: number }) => ({ x: p.x * scaleX, y: p.y * scaleY })
  return {
    transform: normalizedTransform,
    width: source.width * scaleX, height: source.height * scaleY,
    ...(source.vectorGeometry?{vectorGeometry:kernelScaleGeometry(source.vectorGeometry,scaleX,scaleY)}:{}),
    ...(source.network ? { network: { ...source.network,
      vertices: source.network.vertices.map(v => ({ ...v, ...point(v) })),
      edges: source.network.edges.map(e => ({ ...e, ...(e.c1 ? { c1: point(e.c1) } : {}), ...(e.c2 ? { c2: point(e.c2) } : {}) })),
    } } : {}),
    ...((source.sizing || source.kind === 'text') && !unchangedSizing ? { sizing } : {}),
    ...(source.kind === 'text' ? { textStyle: { ...defaultTextStyle(), ...source.textStyle, wrap: sizing.width !== 'hug' } } : {}),
    ...unbound,
  }
}

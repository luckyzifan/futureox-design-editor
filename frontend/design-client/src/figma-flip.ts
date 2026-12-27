import { multiply } from './commands/affine'
import { allParents, type ParentMap } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { defaultSizing, type DesignDocument, type DesignNode, type Matrix, type Paint } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'

export type FlipAxis = 'horizontal' | 'vertical'

/** Classify an axis-aligned local reflection. Rotated/oblique mirrors stay
 * with the generic transform path instead of guessing a layout direction. */
export function flipAxisFromLocalDelta(matrix: Matrix): FlipAxis | undefined {
  if (Math.abs(matrix[1]) > 1e-8 || Math.abs(matrix[2]) > 1e-8) return undefined
  if (matrix[0] < 0 && matrix[3] > 0) return 'horizontal'
  if (matrix[0] > 0 && matrix[3] < 0) return 'vertical'
  return undefined
}

function swapStartEnd(value: string): string {
  if (value === 'start') return 'end'
  if (value === 'end' || value === 'unsafe-end') return 'start'
  return value
}

function swapBindingKeys(node: DesignNode, first: string, second: string): boolean {
  const bindings = node.bindings
  if (!bindings) return false
  const a = bindings[first], b = bindings[second]
  if (a === b) return false
  if (b === undefined) delete bindings[first]
  else bindings[first] = b
  if (a === undefined) delete bindings[second]
  else bindings[second] = a
  return true
}

function hasSwappedBindingDiff(node: DesignNode, first: string, second: string): boolean {
  const bindings = node.bindings
  return !!bindings && bindings[first] !== bindings[second]
}

function normalizeAngle(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0
  const normalized = ((degrees % 360) + 360) % 360
  return Object.is(normalized, -0) ? 0 : normalized
}

function mirrorUvMatrix(axis: FlipAxis): Matrix {
  return axis === 'horizontal' ? [-1, 0, 0, 1, 1, 0] : [1, 0, 0, -1, 0, 1]
}

function normalizeMatrixZeros(matrix: Matrix): Matrix {
  return matrix.map(value => (Object.is(value, -0) ? 0 : value)) as Matrix
}

function reflectUnitCoordinate(value: number): number {
  const reflected = Math.round((1 - value) * 1e12) / 1e12
  return Object.is(reflected, -0) ? 0 : reflected
}

function isFrameFlipBlocked(node: DesignNode, doc?: DesignDocument): boolean {
  if (node.locked) return true
  if (!doc) return false
  const parents = allParents(doc)
  if (isEffectivelyLocked(doc, node.id, parents)) return true
  return protectedNodeReason(doc, node.id, createProtectedNodeScope(doc, parents)) !== null
}

function paintChangesOnMirror(paint: Paint, axis: FlipAxis): boolean {
  if (paint.kind === 'solid') return false
  if (paint.transform) {
    const next = normalizeMatrixZeros(multiply(mirrorUvMatrix(axis), paint.transform))
    return next.some((value, index) => value !== paint.transform?.[index])
  }
  if (paint.kind === 'linear' || paint.kind === 'diamond') {
    const before = normalizeAngle(paint.angle)
    const after = normalizeAngle(axis === 'horizontal' ? 180 - paint.angle : -paint.angle)
    return Math.abs(after - before) > 1e-9
  }
  if (paint.kind === 'angular' || paint.kind === 'image' || paint.kind === 'pattern') return true
  if (paint.kind === 'mesh' && paint.mesh && paint.mesh.points.length === paint.mesh.rows * paint.mesh.columns) {
    const { rows, columns, points } = paint.mesh
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const src = points[r * columns + c]
        const dst = axis === 'horizontal'
          ? points[r * columns + (columns - 1 - c)]
          : points[(rows - 1 - r) * columns + c]
        const mirroredX = axis === 'horizontal' ? 1 - dst.x : dst.x
        const mirroredY = axis === 'vertical' ? 1 - dst.y : dst.y
        if (src.color !== dst.color || src.opacity !== dst.opacity ||
            Math.abs(src.x - mirroredX) > 1e-9 || Math.abs(src.y - mirroredY) > 1e-9) return true
      }
    }
  }
  return false
}

function mirrorPaint(paint: Paint, axis: FlipAxis): boolean {
  if (paint.kind === 'solid') return false
  if (paint.transform) {
    const next = normalizeMatrixZeros(multiply(mirrorUvMatrix(axis), paint.transform))
    const changed = next.some((value, index) => value !== paint.transform?.[index])
    if (changed) paint.transform = next
    return changed
  }
  if (paint.kind === 'linear' || paint.kind === 'diamond') {
    const before = normalizeAngle(paint.angle)
    const after = normalizeAngle(axis === 'horizontal' ? 180 - paint.angle : -paint.angle)
    if (Math.abs(after - before) <= 1e-9) return false
    paint.angle = after
    return true
  }
  if (paint.kind === 'angular' || paint.kind === 'image' || paint.kind === 'pattern') {
    paint.transform = mirrorUvMatrix(axis)
    return true
  }
  if (paint.kind === 'mesh' && paint.mesh && paint.mesh.points.length === paint.mesh.rows * paint.mesh.columns) {
    const { rows, columns, points } = paint.mesh
    const next = new Array(points.length)
    let changed = false
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const src = axis === 'horizontal'
          ? points[r * columns + (columns - 1 - c)]
          : points[(rows - 1 - r) * columns + c]
        const cur = points[r * columns + c]
        const mapped = {
          ...src,
          x: axis === 'horizontal' ? reflectUnitCoordinate(src.x) : src.x,
          y: axis === 'vertical' ? reflectUnitCoordinate(src.y) : src.y,
        }
        if (mapped.color !== cur.color || mapped.opacity !== cur.opacity ||
            Math.abs(mapped.x - cur.x) > 1e-9 || Math.abs(mapped.y - cur.y) > 1e-9) changed = true
        next[r * columns + c] = mapped
      }
    }
    if (changed) paint.mesh = { ...paint.mesh, points: next }
    return changed
  }
  return false
}

function mirrorStrokeSide(
  side: 'top' | 'right' | 'bottom' | 'left' | undefined,
  axis: FlipAxis,
): 'top' | 'right' | 'bottom' | 'left' | undefined {
  if (!side) return undefined
  if (axis === 'horizontal') return side === 'left' ? 'right' : side === 'right' ? 'left' : side
  return side === 'top' ? 'bottom' : side === 'bottom' ? 'top' : side
}

/** The command preflight and draft mutation must agree even for an otherwise
 * symmetric frame. Fade/zoom use UV space, gradient blur uses local pixels. */
function directionalFrameChanges(node: DesignNode, axis: FlipAxis, apply: boolean): boolean {
  const horizontal = axis === 'horizontal'
  const i = horizontal ? 0 : 1
  const size = horizontal ? node.width : node.height
  let changed = false
  const reflect = (point: [number, number] | undefined, extent = 1) => {
    if (!point || point[i] === extent / 2) return
    changed = true
    if (apply) point[i] = extent - point[i]
  }
  const angle = (value: number) => normalizeAngle(horizontal ? 180 - value : -value)
  reflect(node.sketchFade?.from)
  reflect(node.sketchFade?.to)
  for (const effect of node.effects) {
    if (effect.kind === 'shadow' || effect.kind === 'inner-shadow') {
      const key = horizontal ? 'x' : 'y'
      if (effect[key] !== 0) {
        changed = true
        if (apply) effect[key] = -effect[key]
      }
    }
    const gradient = effect.gradientBlur ?? effect.inactiveGradientBlur?.parameters
    reflect(gradient?.start, size)
    reflect(gradient?.end, size)
    reflect(effect.zoomBlur?.center)
    reflect(effect.motionZoomOrigin)
    if (effect.motionAngle != null && angle(effect.motionAngle) !== normalizeAngle(effect.motionAngle)) {
      changed = true
      if (apply) effect.motionAngle = angle(effect.motionAngle)
    }
    if (effect.glass && angle(effect.glass.lightAngle) !== normalizeAngle(effect.glass.lightAngle)) {
      changed = true
      if (apply) effect.glass.lightAngle = angle(effect.glass.lightAngle)
    }
  }
  const grids = new Set(node.layoutGrids)
  if (node.layoutGrid) grids.add(node.layoutGrid)
  for (const grid of grids) {
    if (grid.axis !== (horizontal ? 'column' : 'row')) continue
    if (grid.alignment !== 'start' && grid.alignment !== 'end') continue
    changed = true
    if (apply) grid.alignment = grid.alignment === 'start' ? 'end' : 'start'
  }
  return changed
}

function pinnedChild(node: DesignNode, child: DesignNode | undefined, axis: FlipAxis) {
  if (node.layout && node.layout.mode !== 'none' && !child?.sizing?.absolute) return false
  const pin = child?.constraints?.[axis]
  return pin === 'start' || pin === 'end'
}

/** Check whether an upright-kept frame has asymmetric appearance properties
 * (radii, cornerStyles, individual strokes, directional gradients, bindings)
 * that change when mirrored along `axis` (#7064). */
export function hasUprightFrameAppearanceMirror(node: DesignNode, axis: FlipAxis): boolean {
  const [tl, tr, br, bl] = node.radii
  if (axis === 'horizontal' ? (tl !== tr || bl !== br) : (tl !== bl || tr !== br)) return true
  if (axis === 'horizontal'
    ? (hasSwappedBindingDiff(node, 'radii.0', 'radii.1') || hasSwappedBindingDiff(node, 'radii.2', 'radii.3'))
    : (hasSwappedBindingDiff(node, 'radii.0', 'radii.3') || hasSwappedBindingDiff(node, 'radii.1', 'radii.2'))) return true
  if (node.cornerStyles) {
    const [stl, str, sbr, sbl] = node.cornerStyles
    if (axis === 'horizontal' ? (stl !== str || sbl !== sbr) : (stl !== sbl || str !== sbr)) return true
  }
  if (node.strokeWeights) {
    const [t, r, b, l] = node.strokeWeights
    if (axis === 'horizontal' ? r !== l : t !== b) return true
  }
  if (axis === 'horizontal'
    ? hasSwappedBindingDiff(node, 'strokeWeights.1', 'strokeWeights.3')
    : hasSwappedBindingDiff(node, 'strokeWeights.0', 'strokeWeights.2')) return true
  for (const stroke of node.strokes) {
    if (stroke.sideWeights) {
      const [t, r, b, l] = stroke.sideWeights
      if (axis === 'horizontal' ? r !== l : t !== b) return true
    }
    if (mirrorStrokeSide(stroke.strokeSide, axis) !== stroke.strokeSide) return true
    if (paintChangesOnMirror(stroke.paint, axis)) return true
  }
  for (const fill of node.fills) {
    if (paintChangesOnMirror(fill, axis)) return true
  }
  return directionalFrameChanges(node, axis, false)
}

/** Mirror an upright-kept frame's own asymmetric geometry and paint properties
 * (radii, cornerStyles, individual stroke weights/sides, variable bindings, and
 * directional gradients) so flipping a frame matches flipping a shape (#7064). */
export function mirrorUprightFrameAppearance(node: DesignNode, axis: FlipAxis, doc?: DesignDocument): boolean {
  if (isFrameFlipBlocked(node, doc)) return false
  let changed = directionalFrameChanges(node, axis, true)
  const [tl, tr, br, bl] = node.radii
  if (axis === 'horizontal' ? (tl !== tr || bl !== br) : (tl !== bl || tr !== br)) {
    node.radii = axis === 'horizontal' ? [tr, tl, bl, br] : [bl, br, tr, tl]
    changed = true
  }
  if (axis === 'horizontal') {
    if (swapBindingKeys(node, 'radii.0', 'radii.1')) changed = true
    if (swapBindingKeys(node, 'radii.2', 'radii.3')) changed = true
  } else {
    if (swapBindingKeys(node, 'radii.0', 'radii.3')) changed = true
    if (swapBindingKeys(node, 'radii.1', 'radii.2')) changed = true
  }
  if (node.cornerStyles) {
    const [stl, str, sbr, sbl] = node.cornerStyles
    if (axis === 'horizontal' ? (stl !== str || sbl !== sbr) : (stl !== sbl || str !== sbr)) {
      node.cornerStyles = axis === 'horizontal' ? [str, stl, sbl, sbr] : [sbl, sbr, str, stl]
      changed = true
    }
  }
  if (node.strokeWeights) {
    const [t, r, b, l] = node.strokeWeights
    if (axis === 'horizontal' ? r !== l : t !== b) {
      node.strokeWeights = axis === 'horizontal' ? [t, l, b, r] : [b, r, t, l]
      changed = true
    }
  }
  if (axis === 'horizontal') {
    if (swapBindingKeys(node, 'strokeWeights.1', 'strokeWeights.3')) changed = true
  } else {
    if (swapBindingKeys(node, 'strokeWeights.0', 'strokeWeights.2')) changed = true
  }
  for (const stroke of node.strokes) {
    if (stroke.sideWeights) {
      const [t, r, b, l] = stroke.sideWeights
      if (axis === 'horizontal' ? r !== l : t !== b) {
        stroke.sideWeights = axis === 'horizontal' ? [t, l, b, r] : [b, r, t, l]
        changed = true
      }
    }
    const nextSide = mirrorStrokeSide(stroke.strokeSide, axis)
    if (nextSide !== stroke.strokeSide) {
      stroke.strokeSide = nextSide
      changed = true
    }
    if (mirrorPaint(stroke.paint, axis)) changed = true
  }
  for (const fill of node.fills) {
    if (mirrorPaint(fill, axis)) changed = true
  }
  if (changed && doc && doc.schemaVersion < 4 &&
      (node.fills.some(fill => fill.transform != null) || node.strokes.some(stroke => stroke.paint.transform != null))) {
    doc.schemaVersion = 4
  }
  return changed
}

/** True when any flipped auto-layout or grid container is locked or holds a
 * locked child whose layout placement or order would be rewritten on flip. */
export function hasLockedFlippedLayoutChild(
  doc: DesignDocument,
  flips: ReadonlyMap<string, FlipAxis>,
  parents?: ParentMap,
): boolean {
  for (const [id, axis] of flips) {
    const node = doc.nodes[id]
    if (!node) continue
    const flow = node.layout && node.layout.mode !== 'none'
    if (node.locked || isEffectivelyLocked(doc, id, parents)) return true
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (child && (flow || pinnedChild(node, child, axis)) && child.locked) return true
    }
  }
  return false
}

/** True if any upright-kept frame flip mutates auto layout or frame appearance. */
export function hasFlippedFrameChanges(doc: DesignDocument, flips: ReadonlyMap<string, FlipAxis>): boolean {
  for (const [id, axis] of flips) {
    const node = doc.nodes[id]
    if (!node) continue
    if (node.layout && node.layout.mode !== 'none') return true
    if (hasUprightFrameAppearanceMirror(node, axis)) return true
    if (node.children.some(id => pinnedChild(node, doc.nodes[id], axis))) return true
  }
  return false
}

/** Mirror both auto-layout flow and upright frame appearance for a flipped frame. */
export function mirrorFlippedFrameNode(node: DesignNode, axis: FlipAxis, doc?: DesignDocument): boolean {
  if (isFrameFlipBlocked(node, doc)) return false
  if (doc) {
    const flow = node.layout && node.layout.mode !== 'none'
    if (node.children.some(childId => {
      const child = doc.nodes[childId]
      return !!child && (flow || pinnedChild(node, child, axis)) && child.locked
    })) return false
  }
  const layoutChanged = mirrorAutoLayoutNode(node, axis, doc)
  const appearanceChanged = mirrorUprightFrameAppearance(node, axis, doc)
  let anchorsChanged = false
  if (doc) {
    const parents = allParents(doc)
    const scope = createProtectedNodeScope(doc, parents)
    for (const id of node.children) {
      const child = doc.nodes[id]
      if (!child?.constraints || child.locked || isEffectivelyLocked(doc, id, parents) ||
          protectedNodeReason(doc, id, scope) !== null || !pinnedChild(node, child, axis)) continue
      child.constraints[axis] = child.constraints[axis] === 'start' ? 'end' : 'start'
      anchorsChanged = true
    }
  }
  return layoutChanged || appearanceChanged || anchorsChanged
}

/** Padding bindings follow their reflected edge, not the old array index. */
function mirrorLayoutPadding(node: DesignNode, layout: NonNullable<DesignNode['layout']>, axis: FlipAxis): void {
  const [top, right, bottom, left] = layout.padding
  layout.padding = axis === 'horizontal' ? [top, left, bottom, right] : [bottom, right, top, left]
  const [first, second] = axis === 'horizontal' ? ['layout.padding.1', 'layout.padding.3'] : ['layout.padding.0', 'layout.padding.2']
  const bindings = node.bindings
  if (!bindings || (bindings[first] === undefined && bindings[second] === undefined)) return
  const a = bindings[first], b = bindings[second]
  if (b === undefined) delete bindings[first]
  else bindings[first] = b
  if (a === undefined) delete bindings[second]
  else bindings[second] = a
}

type GridSlot = { id: string; row: number; col: number; rowSpan: number; colSpan: number }

function gridReversesFlow(layout: NonNullable<DesignNode['layout']>): boolean {
  return layout.stackingOrder ? layout.stackingOrder === 'first-on-top' : layout.reverseFlow === true
}

function isGridFlowChild(node: DesignNode): boolean {
  if (!node.visible || node.kind === 'slice' || node.sizing?.absolute) return false
  return !(node.mask && node.maskType !== 'shape')
}

function validGridColumns(columns: unknown): number | null {
  return typeof columns === 'number' && Number.isFinite(columns) && Number.isInteger(columns) && columns >= 1 && columns <= 64
    ? columns
    : null
}

function safePositiveInt(value: unknown, fallback: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 1
    ? Math.min(max, value)
    : fallback
}

function safeOptionalStart(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 1
    ? Math.min(256, value)
    : undefined
}

/** CSS Grid placement matching design-kernel grid_solver.rs, including the
 * explicit row/column anchor passes and auto-flow cursor advancement. */
function gridPlacements(node: DesignNode, doc: DesignDocument): { slots: GridSlot[]; rows: number; columns: number } {
  const layout = node.layout
  const columns = layout ? validGridColumns(layout.columns) : null
  if (!layout || columns === null) {
    return { slots: [], rows: Math.max(1, layout?.gridRows?.length ?? 0), columns: 1 }
  }
  const order = node.children
    .map((id) => doc.nodes[id])
    .filter((child): child is DesignNode => !!child && isGridFlowChild(child))
    .map((child) => child.id)
  if (gridReversesFlow(layout)) order.reverse()
  const occupied: boolean[][] = []
  const ensureRows = (end: number) => {
    const bounded = Math.min(512, Math.max(0, Math.trunc(end)))
    while (occupied.length < bounded) occupied.push(new Array<boolean>(columns).fill(false))
  }
  const mark = (row: number, col: number, rowSpan: number, colSpan: number) => {
    ensureRows(row + rowSpan)
    for (let r = row; r < row + rowSpan && r < occupied.length; r++) {
      for (let c = col; c < Math.min(columns, col + colSpan); c++) occupied[r][c] = true
    }
  }
  const isFree = (row: number, col: number, rowSpan: number, colSpan: number) => {
    if (col + colSpan > columns || row + rowSpan > 512) return false
    ensureRows(row + rowSpan)
    for (let r = row; r < row + rowSpan; r++) {
      for (let c = col; c < col + colSpan; c++) if (occupied[r][c]) return false
    }
    return true
  }
  const placed = new Map<string, GridSlot>()
  const spans = (id: string) => {
    const sizing = doc.nodes[id].sizing
    return {
      colSpan: safePositiveInt(sizing?.columnSpan, 1, columns),
      rowSpan: safePositiveInt(sizing?.rowSpan, 1, 256),
      columnStart: safeOptionalStart(sizing?.columnStart),
      rowStart: safeOptionalStart(sizing?.rowStart),
    }
  }
  // Pass 1: definite row + column placement.
  for (const id of order) {
    const { colSpan, rowSpan, columnStart, rowStart } = spans(id)
    if (rowStart === undefined || columnStart === undefined) continue
    const row = Math.max(0, rowStart - 1)
    const col = Math.max(0, Math.min(columns - colSpan, columnStart - 1))
    mark(row, col, rowSpan, colSpan)
    placed.set(id, { id, row, col, rowSpan, colSpan })
  }
  // Pass 2: definite row only, scanning columns then overflowing to the next row.
  for (const id of order) {
    if (placed.has(id)) continue
    const { colSpan, rowSpan, columnStart, rowStart } = spans(id)
    if (rowStart === undefined || columnStart !== undefined) continue
    let row = Math.max(0, rowStart - 1)
    let col = 0
    for (let guard = 0; guard < 100000; guard++) {
      if (isFree(row, col, rowSpan, colSpan)) {
        mark(row, col, rowSpan, colSpan)
        placed.set(id, { id, row, col, rowSpan, colSpan })
        break
      }
      col += 1
      if (col + colSpan > columns) { col = 0; row += 1 }
    }
  }
  // Pass 3: definite column only and auto-placed items in flow order.
  let cursor = 0
  for (const id of order) {
    if (placed.has(id)) continue
    const { colSpan, rowSpan, columnStart } = spans(id)
    if (columnStart !== undefined) {
      const col = Math.max(0, Math.min(columns - colSpan, columnStart - 1))
      let row = Math.floor(cursor / columns) + (cursor % columns > col ? 1 : 0)
      for (let guard = 0; guard < 100000 && row + rowSpan <= 256; guard++) {
        if (isFree(row, col, rowSpan, colSpan)) {
          mark(row, col, rowSpan, colSpan)
          placed.set(id, { id, row, col, rowSpan, colSpan })
          cursor = row * columns + col + colSpan
          break
        }
        row += 1
      }
    } else {
      for (let guard = 0; guard < 100000; guard++) {
        const row = Math.floor(cursor / columns), col = cursor % columns
        if (row + rowSpan > 256) break
        if (isFree(row, col, rowSpan, colSpan)) {
          mark(row, col, rowSpan, colSpan)
          placed.set(id, { id, row, col, rowSpan, colSpan })
          cursor += colSpan
          break
        }
        cursor += 1
      }
    }
  }
  const slots = [...placed.values()]
  let maxRow = layout.gridRows?.length ?? 0
  for (const slot of slots) maxRow = Math.max(maxRow, slot.row + slot.rowSpan)
  return { slots, rows: Math.max(1, maxRow), columns }
}

function mirrorGridLayout(node: DesignNode, axis: FlipAxis, doc?: DesignDocument): boolean {
  const layout = node.layout
  if (!layout) return false
  if (isFrameFlipBlocked(node, doc) || (doc && node.children.some(childId => Boolean(doc.nodes[childId]?.locked)))) {
    return false
  }
  const columns = validGridColumns(layout.columns)
  if (columns === null) return false
  const placements = doc ? gridPlacements(node, doc) : undefined
  const rows = placements?.rows ?? Math.max(1, layout.gridRows?.length ?? 0)
  mirrorLayoutPadding(node, layout, axis)
  if (axis === 'horizontal') {
    if (layout.gridColumns?.length) {
      // Explicit column tracks are a prefix; materialize implicit flex tracks
      // symmetrically with gridRows so fixed tracks follow mirrored children.
      const tracks = layout.gridColumns
      if (columns <= 64) {
        const implicit = () => ({ mode: 'flex' as const, value: 1 })
        layout.gridColumns = Array.from({ length: columns }, (_, index) => tracks[index] ?? implicit()).reverse()
      } else if (tracks.length > 1) {
        layout.gridColumns = [...tracks].reverse()
      }
    }
    layout.justify = swapStartEnd(layout.justify) as typeof layout.justify
  } else {
    if (layout.gridRows?.length) {
      // Explicit tracks are a prefix. Materialize the implicit rows when
      // representable before reflecting, so the existing fixed tracks follow
      // the mirrored children. Keep the kernel's explicit-track limit intact.
      const tracks = layout.gridRows
      if (rows <= 64) {
        const implicit = () => layout.fillRows ? { mode: 'flex' as const, value: 1 } : { mode: 'hug' as const }
        layout.gridRows = Array.from({ length: rows }, (_, index) => tracks[index] ?? implicit()).reverse()
      } else if (tracks.length > 1) {
        layout.gridRows = [...tracks].reverse()
      }
    }
    layout.align = swapStartEnd(layout.align) as typeof layout.align
  }
  if (doc) {
    let schema38 = false
    const placedById = new Map(placements?.slots.map((slot) => [slot.id, slot]))
    for (const childId of node.children) {
      const child = doc.nodes[childId]
      if (!child) continue
      const placed = placedById.get(childId)
      if (placed) {
        const sizing = { ...(child.sizing ?? defaultSizing()) }
        if (axis === 'horizontal') {
          sizing.columnStart = columns - placed.col - placed.colSpan + 1
          sizing.rowStart = placed.row + 1
          if (sizing.justifySelf) sizing.justifySelf = swapStartEnd(sizing.justifySelf) as typeof sizing.justifySelf
        } else {
          sizing.rowStart = rows - placed.row - placed.rowSpan + 1
          sizing.columnStart = placed.col + 1
          if (sizing.alignSelf) sizing.alignSelf = swapStartEnd(sizing.alignSelf) as typeof sizing.alignSelf
        }
        child.sizing = sizing
        schema38 = true
      } else if (!child.sizing?.absolute && child.kind !== 'slice' && !(child.mask && child.maskType !== 'shape') && child.sizing) {
        const sizing = { ...child.sizing }
        let changed = false
        if (axis === 'horizontal') {
          if (sizing.columnStart !== undefined) {
            const safeStart = safeOptionalStart(sizing.columnStart)
            if (safeStart !== undefined) {
              const span = safePositiveInt(sizing.columnSpan, 1, columns)
              const col = Math.max(0, Math.min(columns - span, safeStart - 1))
              sizing.columnStart = columns - col - span + 1
              changed = true
            }
          }
          if (sizing.justifySelf) {
            sizing.justifySelf = swapStartEnd(sizing.justifySelf) as typeof sizing.justifySelf
            changed = true
          }
        } else {
          if (sizing.rowStart !== undefined) {
            const safeStart = safeOptionalStart(sizing.rowStart)
            if (safeStart !== undefined) {
              const span = safePositiveInt(sizing.rowSpan, 1, 256)
              const row = Math.max(0, safeStart - 1)
              sizing.rowStart = Math.max(1, rows - row - span + 1)
              changed = true
            }
          }
          if (sizing.alignSelf) {
            sizing.alignSelf = swapStartEnd(sizing.alignSelf) as typeof sizing.alignSelf
            changed = true
          }
        }
        if (changed) {
          child.sizing = sizing
          schema38 = true
        }
      }
    }
    if (schema38 && doc.schemaVersion < 38) doc.schemaVersion = 38 as typeof doc.schemaVersion
  }
  if (doc && layout.reverseFlow && doc.schemaVersion < 22) doc.schemaVersion = 22
  return true
}

/** Mirror the visual flow of a Figma auto layout container. The container's
 * own matrix stays upright (#5060); flow order, padding, alignment and cross
 * axis child alignment carry the reflection instead of layout-owned child
 * transforms that the next layout pass would overwrite. */
export function mirrorAutoLayoutNode(node: DesignNode, axis: FlipAxis, doc?: DesignDocument): boolean {
  const layout = node.layout
  if (!layout) return false
  if (isFrameFlipBlocked(node, doc) || (doc && node.children.some(childId => Boolean(doc.nodes[childId]?.locked)))) {
    return false
  }
  if (layout.mode === 'grid') return mirrorGridLayout(node, axis, doc)
  if (layout.mode !== 'horizontal' && layout.mode !== 'vertical') return false
  const affectsMain = (layout.mode === 'horizontal') === (axis === 'horizontal')
  const affectsCross = !affectsMain
  if (affectsMain) {
    if (layout.stackingOrder) layout.stackingOrder = layout.stackingOrder === 'first-on-top' ? 'last-on-top' : 'first-on-top'
    else layout.reverseFlow = !layout.reverseFlow
  }
  mirrorLayoutPadding(node, layout, axis)
  if (affectsMain) layout.justify = swapStartEnd(layout.justify) as typeof layout.justify
  if (affectsCross) {
    layout.align = swapStartEnd(layout.align) as typeof layout.align
    if (layout.sketchWrapAlignment === 'start' || layout.sketchWrapAlignment === 'end')
      layout.sketchWrapAlignment = layout.sketchWrapAlignment === 'start' ? 'end' : 'start'
    for (const id of node.children) {
      const child = doc?.nodes[id]
      if (!child?.sizing?.alignSelf || child.sizing.absolute) continue
      child.sizing = { ...child.sizing, alignSelf: swapStartEnd(child.sizing.alignSelf) as typeof child.sizing.alignSelf }
    }
  }
  if (doc && layout.reverseFlow && doc.schemaVersion < 22) doc.schemaVersion = 22
  return true
}

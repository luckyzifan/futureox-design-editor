import { defaultSizing, type DesignDocument, type DesignNode, type Matrix } from './model'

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
  return value === 'start' ? 'end' : value === 'end' ? 'start' : value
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

/** CSS Grid placement matching design-kernel grid_solver.rs, including the
 * explicit row/column anchor passes and auto-flow cursor advancement. */
function gridPlacements(node: DesignNode, doc: DesignDocument): { slots: GridSlot[]; rows: number; columns: number } {
  const layout = node.layout!
  const columns = Math.max(1, Math.min(64, layout.columns))
  const order = node.children
    .map((id) => doc.nodes[id])
    .filter((child): child is DesignNode => !!child && isGridFlowChild(child))
    .map((child) => child.id)
  if (gridReversesFlow(layout)) order.reverse()
  const occupied: boolean[][] = []
  const ensureRows = (end: number) => {
    while (occupied.length < end) occupied.push(new Array<boolean>(columns).fill(false))
  }
  const mark = (row: number, col: number, rowSpan: number, colSpan: number) => {
    ensureRows(row + rowSpan)
    for (let r = row; r < row + rowSpan; r++) {
      for (let c = col; c < Math.min(columns, col + colSpan); c++) occupied[r][c] = true
    }
  }
  const isFree = (row: number, col: number, rowSpan: number, colSpan: number) => {
    if (col + colSpan > columns) return false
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
      colSpan: Math.max(1, Math.min(columns, sizing?.columnSpan ?? 1)),
      rowSpan: Math.max(1, sizing?.rowSpan ?? 1),
      columnStart: sizing?.columnStart,
      rowStart: sizing?.rowStart,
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
  const layout = node.layout!
  const columns = Math.max(1, Math.min(64, layout.columns))
  const placements = doc ? gridPlacements(node, doc) : undefined
  const rows = placements?.rows ?? Math.max(1, layout.gridRows?.length ?? 0)
  mirrorLayoutPadding(node, layout, axis)
  if (axis === 'horizontal') {
    if (layout.gridColumns && layout.gridColumns.length > 1) layout.gridColumns = [...layout.gridColumns].reverse()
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
            const span = Math.max(1, Math.min(columns, sizing.columnSpan ?? 1))
            const col = Math.max(0, Math.min(columns - span, sizing.columnStart - 1))
            sizing.columnStart = columns - col - span + 1
            changed = true
          }
          if (sizing.justifySelf) {
            sizing.justifySelf = swapStartEnd(sizing.justifySelf) as typeof sizing.justifySelf
            changed = true
          }
        } else {
          if (sizing.rowStart !== undefined) {
            const span = Math.max(1, sizing.rowSpan ?? 1)
            const row = Math.max(0, sizing.rowStart - 1)
            sizing.rowStart = Math.max(1, rows - row - span + 1)
            changed = true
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
      if (!child?.sizing?.alignSelf) continue
      child.sizing = { ...child.sizing, alignSelf: swapStartEnd(child.sizing.alignSelf) as typeof child.sizing.alignSelf }
    }
  }
  if (doc && layout.reverseFlow && doc.schemaVersion < 22) doc.schemaVersion = 22
  return true
}

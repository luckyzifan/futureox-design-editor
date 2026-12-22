import type { Bounds, DesignDocument, DesignNode, LayoutGrid, Matrix, Point } from './model'
import { apply, bounds, boxPoints, inverse, worldMatrix } from './geometry'
import { immutableDocument } from './immutable-document'
import { authored_grid_spans_json, layout_grid_tracks_json, layout_grid_projection_json } from './generated/design-kernel/design_kernel'
import { computeGridOccupancy, gridLayoutOverlay, snapPointToGridCell } from './canvas-layout-handles'
export { snapPointToGridCell }
export type GridAxisSpans = {
  axis: { cutoff: number; stride: number; roundedSectionSize: number; unroundedSectionSize: number }
  spans: { start: number; end: number }[]
}
export function gridAxisSpans(tracks: number[]): GridAxisSpans {
  const [axis, spans] = JSON.parse(layout_grid_tracks_json(JSON.stringify(tracks)))
  return { axis, spans }
}
export function layoutGridProjectionJson(sourceJson: string, frameId: string): string {
  return layout_grid_projection_json(sourceJson, frameId)
}
type GridTracks = { cols: GridAxisSpans['spans']; rows: GridAxisSpans['spans']; padding: number[] }
type GridOverlay = GridTracks & { matrix: Matrix }
const gridTracks = new WeakMap<DesignNode, { children: DesignNode[]; tracks: GridTracks }>()

export function gridOverlayPlan(doc: DesignDocument, frameId: string): GridOverlay | undefined {
  const frame = doc.nodes[frameId]
  if (frame?.layout?.mode !== 'grid' || !frame.children.length) return
  const immutable = immutableDocument(doc)
  let cached = immutable ? gridTracks.get(frame) : undefined
  if (!cached || !frame.children.every((id, i) => cached!.children[i] === doc.nodes[id])) {
    const box = (n: DesignNode) => ({
      id: n.id, kind: n.kind, visible: n.visible, width: n.width, height: n.height,
      transform: n.transform, sizing: n.sizing,
      ...(n.layout && { layout: n.layout }),
      ...(n.textStyle && { textStyle: n.textStyle, text: n.textStyle.direction === 'auto' ? n.text.slice(0, 256) : '' }),
    })
    const children = frame.children.map(id => doc.nodes[id])
    const nodes = Object.fromEntries(children.map(n => [n.id, box(n)]))
    const source = { ...nodes, [frameId]: { ...box(frame), layout: frame.layout, children: frame.children } }
    const tracks: GridTracks = JSON.parse(layout_grid_projection_json(JSON.stringify(source), frameId))
    cached = { children, tracks }
    if (immutable) gridTracks.set(frame, cached)
  }
  return { ...cached.tracks, matrix: worldMatrix(doc, frameId) }
}

export function gridOverlayCells(plan: GridOverlay | undefined, viewport?: Bounds) {
  if (!plan) return []
  const { padding, matrix } = plan
  const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
  const local = viewport && Number.isFinite(det) && Math.abs(det) > 1e-9
    ? bounds(boxPoints(viewport).map(p => apply(inverse(matrix), p))) : undefined
  const cols = local ? plan.cols.filter(s => padding[3] + s.end >= local.x && padding[3] + s.start <= local.x + local.width) : plan.cols
  const rows = local ? plan.rows.filter(s => padding[0] + s.end >= local.y && padding[0] + s.start <= local.y + local.height) : plan.rows
  const out = []
  for (const row of rows) for (const col of cols) {
    const x=padding[3]+col.start, y=padding[0]+row.start
    const width=col.end-col.start, height=row.end-row.start
    const points=[{x,y},{x:x+width,y},{x:x+width,y:y+height},{x,y:y+height}].map(p=>apply(matrix,p))
    const left=Math.min(...points.map(p=>p.x)), top=Math.min(...points.map(p=>p.y))
    out.push({x:left,y:top,width:Math.max(...points.map(p=>p.x))-left,height:Math.max(...points.map(p=>p.y))-top,points})
  }
  return out
}
export function gridOverlayRectangles(doc: DesignDocument, frameId: string) {
  return gridOverlayCells(gridOverlayPlan(doc, frameId))
}
export type GridOverlayCellState = {
  col: number
  row: number
  columnStart: number
  rowStart: number
  x: number
  y: number
  width: number
  height: number
  points: Point[]
  occupied: boolean
}
/** World-space CSS Grid cells annotated with occupancy so empty cells can render
 * drop-zone highlights even when a grid frame has no children yet. */
export function gridOverlayCellStates(
  doc: DesignDocument,
  frameId: string,
  options?: { excludeChildId?: string; viewport?: Bounds },
): GridOverlayCellState[] {
  const frame = doc.nodes[frameId]
  if (frame?.layout?.mode !== 'grid') return []
  const plan = gridOverlayPlan(doc, frameId)
  const { occupied } = computeGridOccupancy(doc, frameId, options?.excludeChildId)
  if (plan) {
    const { padding, matrix } = plan
    const det = matrix[0] * matrix[3] - matrix[1] * matrix[2]
    const local = options?.viewport && Number.isFinite(det) && Math.abs(det) > 1e-9
      ? bounds(boxPoints(options.viewport).map(p => apply(inverse(matrix), p))) : undefined
    const out: GridOverlayCellState[] = []
    for (let r = 0; r < plan.rows.length; r++) {
      const row = plan.rows[r]
      if (local && (padding[0] + row.end < local.y || padding[0] + row.start > local.y + local.height)) continue
      for (let c = 0; c < plan.cols.length; c++) {
        const col = plan.cols[c]
        if (local && (padding[3] + col.end < local.x || padding[3] + col.start > local.x + local.width)) continue
        const x = padding[3] + col.start, y = padding[0] + row.start
        const width = col.end - col.start, height = row.end - row.start
        const points = [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }].map(p => apply(matrix, p))
        const left = Math.min(...points.map(p => p.x)), top = Math.min(...points.map(p => p.y))
        out.push({
          col: c,
          row: r,
          columnStart: c + 1,
          rowStart: r + 1,
          x: left,
          y: top,
          width: Math.max(...points.map(p => p.x)) - left,
          height: Math.max(...points.map(p => p.y)) - top,
          points,
          occupied: Boolean(occupied[r]?.[c]),
        })
      }
    }
    return out
  }
  const overlay = gridLayoutOverlay(doc, frameId, { excludeChildId: options?.excludeChildId })
  if (!overlay) return []
  const matrix = worldMatrix(doc, frameId)
  return overlay.cells.map(cell => {
    const points = [
      { x: cell.x, y: cell.y },
      { x: cell.x + cell.width, y: cell.y },
      { x: cell.x + cell.width, y: cell.y + cell.height },
      { x: cell.x, y: cell.y + cell.height },
    ].map(p => apply(matrix, p))
    const left = Math.min(...points.map(p => p.x)), top = Math.min(...points.map(p => p.y))
    return {
      col: cell.col,
      row: cell.row,
      columnStart: cell.col + 1,
      rowStart: cell.row + 1,
      x: left,
      y: top,
      width: Math.max(...points.map(p => p.x)) - left,
      height: Math.max(...points.map(p => p.y)) - top,
      points,
      occupied: cell.occupied,
    }
  })
}
/** Authored layout-grid bands (Sketch grid/layout dicts, Figma layoutGrids):
 * lit track rectangles from the same kernel section predicate, packed on
 * the CPU through the wasm entry. Columns/rows produce axis bands; uniform
 * produces bounded cell geometry when small, and O(cols + rows) boundary
 * line rectangles when a small square grid would otherwise exceed the cell
 * budget (for example 8px/16px grids on a 1440x900 frame). */
const MAX_UNIFORM_GRID_CELLS = 4096
type GridRect = { x: number; y: number; width: number; height: number; points: Point[] }
type GridSpans = GridAxisSpans['spans']
function authoredSpans(grid: LayoutGrid, extent: number): GridSpans {
  return JSON.parse(authored_grid_spans_json(JSON.stringify(grid), extent)) as GridSpans
}
function uniformGridAxes(grid: LayoutGrid, frame: DesignNode): { cols: GridSpans; rows: GridSpans } | undefined {
  // Uniform grids always render equal-sided square cells on both axes.
  const squareAlignment = grid.alignment === 'stretch' ? 'start' : (grid.alignment ?? 'start')
  let squareSize = grid.sectionSize
  if (squareSize === undefined) {
    const first = authoredSpans(grid, Math.min(frame.width, frame.height))[0]
    if (!first) return undefined
    squareSize = first.end - first.start
    if (!(squareSize >= 0.01)) return undefined
  }
  const uniformGrid: LayoutGrid = { ...grid, sectionSize: squareSize, alignment: squareAlignment }
  return { cols: authoredSpans(uniformGrid, frame.width), rows: authoredSpans(uniformGrid, frame.height) }
}
function uniqueBoundaries(spans: GridSpans): number[] {
  const out: number[] = []
  for (const span of spans) {
    if (out[out.length - 1] !== span.start) out.push(span.start)
    if (out[out.length - 1] !== span.end) out.push(span.end)
  }
  return out
}
export function layoutGridRectangles(grid: LayoutGrid, frameId: string, doc: DesignDocument): GridRect[] {
  const frame = doc.nodes[frameId]
  if (!frame || !grid.visible) return []
  const matrix = worldMatrix(doc, frameId)
  const rect = (x: number, y: number, width: number, height: number): GridRect => {
    const points = [
      { x, y },
      { x: x + width, y },
      { x: x + width, y: y + height },
      { x, y: y + height },
    ].map((p) => apply(matrix, p))
    const left = Math.min(...points.map((p) => p.x)),
      top = Math.min(...points.map((p) => p.y))
    return {
      x: left,
      y: top,
      width: Math.max(...points.map((p) => p.x)) - left,
      height: Math.max(...points.map((p) => p.y)) - top,
      points,
    }
  }
  if (grid.axis === 'column')
    return authoredSpans(grid, frame.width).map(s => rect(s.start, 0, s.end - s.start, frame.height))
  if (grid.axis === 'row')
    return authoredSpans(grid, frame.height).map(s => rect(0, s.start, frame.width, s.end - s.start))
  const axes = uniformGridAxes(grid, frame)
  if (!axes) return []
  const { cols, rows } = axes
  if (cols.length * rows.length <= MAX_UNIFORM_GRID_CELLS) {
    const cells: GridRect[] = []
    for (const row of rows) for (const col of cols)
      cells.push(rect(col.start, row.start, col.end - col.start, row.end - row.start))
    return cells
  }
  // A dense square grid is rendered as column/row boundary lines instead of
  // O(cols * rows) filled polygons. The returned collapsed rectangles keep
  // the same translated world geometry as every other layout-grid band.
  const lines: GridRect[] = []
  for (const x of uniqueBoundaries(cols)) lines.push(rect(x, 0, 0, frame.height))
  for (const y of uniqueBoundaries(rows)) lines.push(rect(0, y, frame.width, 0))
  return lines
}
/** Zero-width/height world targets for column/row layout-grid boundaries.
 * They join smart-guide snapping through the same rectangle solver as ruler
 * guides. Rotated frames need rotated guide geometry that the axis-aligned
 * snap solver cannot represent, so only axis-aligned frames contribute. */
export function layoutGridGuideLines(grid: LayoutGrid, frameId: string, doc: DesignDocument): Bounds[] {
  const frame = doc.nodes[frameId]
  if (!frame || !grid.visible) return []
  const matrix = worldMatrix(doc, frameId)
  const [a, b, c, d] = matrix
  if (Math.abs(b) > 1e-9 || Math.abs(c) > 1e-9) return []
  const mapX = (x: number) => a * x + matrix[4]
  const mapY = (y: number) => d * y + matrix[5]
  const bounds: Bounds[] = []
  const vertical = (localX: number) => {
    const x = mapX(localX), y0 = mapY(0), y1 = mapY(frame.height)
    bounds.push({ x, y: Math.min(y0, y1), width: 0, height: Math.abs(y1 - y0) })
  }
  const horizontal = (localY: number) => {
    const y = mapY(localY), x0 = mapX(0), x1 = mapX(frame.width)
    bounds.push({ x: Math.min(x0, x1), y, width: Math.abs(x1 - x0), height: 0 })
  }
  if (grid.axis === 'column' || grid.axis === 'row') {
    const spans = grid.axis === 'column' ? authoredSpans(grid, frame.width) : authoredSpans(grid, frame.height)
    for (const value of uniqueBoundaries(spans)) {
      if (grid.axis === 'column') vertical(value)
      else horizontal(value)
    }
    return bounds
  }
  const axes = uniformGridAxes(grid, frame)
  if (!axes) return []
  for (const value of uniqueBoundaries(axes.cols)) vertical(value)
  for (const value of uniqueBoundaries(axes.rows)) horizontal(value)
  return bounds
}

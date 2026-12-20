import type { DesignDocument, Point } from './model'
import { defaultSizing } from './model'
import { snapPointToGridCell } from './grid-overlay'
import { apply, worldMatrix } from './geometry'
import { kernelLayout } from './kernel/picking'
import { captureOverrides } from './components'

function frameLocalToWorld(doc: DesignDocument, frameId: string, local: Point): Point | undefined {
  if (doc.nodes[frameId]?.layout?.mode !== 'grid') return undefined
  return apply(worldMatrix(doc, frameId), local)
}

export function gridCellAt(doc: DesignDocument, frameId: string, local: Point) {
  const world = frameLocalToWorld(doc, frameId, local)
  if (!world) return undefined
  const snap = snapPointToGridCell(doc, frameId, world)
  return snap ? { columnStart: snap.columnStart, rowStart: snap.rowStart } : undefined
}

/** Preview placing a dragged grid child in the cell under the pointer. */
export function gridDragPreview(
  base: DesignDocument,
  frameId: string,
  id: string,
  local: Point,
): { doc: DesignDocument | null } | undefined {
  const node = base.nodes[id]
  const world = frameLocalToWorld(base, frameId, local)
  if (!node || !world) return undefined
  const snap = snapPointToGridCell(base, frameId, world, {
    excludeChildId: id,
    columnSpan: node.sizing?.columnSpan ?? 1,
    rowSpan: node.sizing?.rowSpan ?? 1,
  })
  if (!snap) return undefined
  const target = { columnStart: snap.columnStart, rowStart: snap.rowStart }
  const current = node.sizing?.columnStart !== undefined && node.sizing.rowStart !== undefined
    ? { columnStart: node.sizing.columnStart, rowStart: node.sizing.rowStart }
    : gridCellAt(base, frameId, {
      x: node.transform[4] + node.width / 2,
      y: node.transform[5] + node.height / 2,
    })
  if (current && current.columnStart === target.columnStart && current.rowStart === target.rowStart) {
    return { doc: null }
  }
  if (!snap.empty) return { doc: null }
  const sizing = { ...defaultSizing(), ...node.sizing, ...target }
  const candidate: DesignDocument = {
    ...base,
    nodes: { ...base.nodes, [id]: { ...node, sizing } },
  }
  if (candidate.schemaVersion < 38) candidate.schemaVersion = 38 as typeof candidate.schemaVersion
  captureOverrides(base, candidate)
  return { doc: kernelLayout(candidate) }
}

import { defaultLayout, defaultSizing, type AutoLayout, type DesignDocument, type DesignNode, type Sizing } from './model'
import { peekChangedNodes } from './document-patch'
import { projectedNode } from './immutable-document'
import { clearNodeBindings } from './node-binding-cleanup'

export function safeAlignment<T extends string>(value: T) {
  return value === 'unsafe-center' ? 'center' : value === 'unsafe-end' ? 'end' : value
}

export function sketchAlignment<T extends string>(value: T) {
  return value === 'center' ? 'unsafe-center' : value === 'end' ? 'unsafe-end' : value
}

/** Figma resets Grid columns when switching from a flow layout so the default
 * three columns do not add an empty column and gap to a hug-width grid.
 * Horizontal flow maps to one column per visible flow child; vertical flow
 * keeps its single-column arrangement. An empty flow retains its columns. */
export function switchToGridLayout(
  layout: AutoLayout,
  previousMode: AutoLayout['mode'] | undefined,
  children: readonly DesignNode[],
) {
  if (previousMode === 'horizontal' || previousMode === 'vertical') {
    const visible = children.filter(child => child.visible && !child.sizing?.absolute &&
      child.kind !== 'slice' && !(child.mask && child.maskType !== 'shape')).length
    if (visible > 0) {
      const columns = previousMode === 'vertical' ? 1 : Math.min(64, visible)
      layout.columns = columns
      const existing = layout.gridColumns
      if (existing?.length) {
        const flex: NonNullable<AutoLayout['gridColumns']>[number] = { mode: 'flex', value: 1 }
        layout.gridColumns = Array.from({ length: columns }, (_, index) => existing[index] ?? flex)
      }
    }
  }
  layout.mode = 'grid'
}

export function setLayoutProperties(node: DesignNode, patch: Partial<AutoLayout>, sketch: boolean) {
  const prevPadding = node.layout?.padding ?? defaultLayout().padding
  const layout = { ...defaultLayout(), ...node.layout }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete (layout as unknown as Record<string, unknown>)[key]
    else (layout as unknown as Record<string, unknown>)[key] = value
  }
  const clearPaths: string[] = []
  if ('gap' in patch && patch.gap !== undefined) clearPaths.push('layout.gap')
  if ('lineGap' in patch && patch.lineGap !== undefined) clearPaths.push('layout.lineGap')
  if ('padding' in patch && Array.isArray(patch.padding)) {
    for (let i = 0; i < 4; i++) {
      if (patch.padding[i] !== prevPadding[i]) clearPaths.push(`layout.padding.${i}`)
    }
  }
  if (clearPaths.length) clearNodeBindings(node, clearPaths)
  if (layout.mode !== 'horizontal' && layout.align === 'baseline') layout.align = 'start'
  if (sketch) {
    // Official Sketch 2026.4.2 uses signed overflow for Center and End (#4616).
    layout.justify = sketchAlignment(layout.justify) as AutoLayout['justify']
    layout.align = sketchAlignment(layout.align) as AutoLayout['align']
    if (layout.mode === 'horizontal' || layout.mode === 'vertical') {
      node.bindings = { ...node.bindings, sketchStack: 'true' }
    }
  }
  node.layout = layout
}

export function setAbsolutePositioning(node: DesignNode, absolute: boolean) {
  const current = { ...defaultSizing(), ...node.sizing }
  const keepAxis = (mode: Sizing['width']): Sizing['width'] =>
    absolute && (mode === 'fill' || mode === 'relative') ? 'fixed' : mode
  const width = keepAxis(current.width)
  const height = keepAxis(current.height)
  const next: Sizing = { ...current, absolute, width, height }
  if (width !== 'relative') delete next.widthRatio
  if (height !== 'relative') delete next.heightRatio
  node.sizing = next
}

/** Clamp explicit grid child placements (`columnStart`, `columnSpan`, and when
 * rows are constrained, `rowStart`, `rowSpan`) so reducing grid tracks never
 * strands children in removed out-of-bounds tracks (#7149). */
export function clampGridChildrenToTrackCount(
  doc: DesignDocument,
  gridId: string,
  options?: { clampCols?: boolean; clampRows?: boolean; colCount?: number; rowCount?: number },
): boolean {
  const grid = doc.nodes[gridId]
  const layout = grid?.layout
  if (!grid || !layout || layout.mode !== 'grid') return false
  const clampCols = options?.clampCols !== false
  const cols = Math.max(1, Math.min(64, Math.round(options?.colCount ?? layout.columns)))
  const explicitRows = options?.rowCount ?? (layout.gridRows?.length ? layout.gridRows.length : undefined)
  const clampRows = options?.clampRows === true && explicitRows !== undefined && explicitRows >= 1
  const rows = clampRows ? Math.max(1, Math.min(64, Math.round(explicitRows))) : undefined
  let changed = false
  for (const childId of grid.children) {
    const child = doc.nodes[childId]
    const s = child?.sizing
    if (!child || !s || s.absolute) continue
    let nextColStart = s.columnStart
    let nextColSpan = s.columnSpan
    if (clampCols) {
      if (nextColStart !== undefined) {
        nextColStart = Math.max(1, Math.min(cols, nextColStart))
        nextColSpan = Math.max(1, Math.min(nextColSpan, cols - nextColStart + 1))
      } else if (nextColSpan > cols) {
        nextColSpan = cols
      }
    }
    let nextRowStart = s.rowStart
    let nextRowSpan = s.rowSpan
    if (rows !== undefined) {
      if (nextRowStart !== undefined) {
        nextRowStart = Math.max(1, Math.min(rows, nextRowStart))
        nextRowSpan = Math.max(1, Math.min(nextRowSpan, rows - nextRowStart + 1))
      } else if (nextRowSpan > rows) {
        nextRowSpan = rows
      }
    }
    if (
      nextColStart !== s.columnStart ||
      nextColSpan !== s.columnSpan ||
      nextRowStart !== s.rowStart ||
      nextRowSpan !== s.rowSpan
    ) {
      child.sizing = {
        ...s,
        ...(nextColStart !== undefined ? { columnStart: nextColStart } : {}),
        columnSpan: nextColSpan,
        ...(nextRowStart !== undefined ? { rowStart: nextRowStart } : {}),
        rowSpan: nextRowSpan,
      }
      changed = true
    }
  }
  return changed
}

/** Clamp grid children whenever an edit shrinks a grid's column or explicit row count (#7149). */
export function reconcileShrunkGridChildren(
  before: DesignDocument,
  authored: DesignDocument,
  draft: DesignDocument,
): void {
  const changed = peekChangedNodes(before, authored)
  for (const id of Object.keys(changed)) {
    const next = changed[id]
    if (!next || next.layout?.mode !== 'grid') continue
    const prev = projectedNode(before, id)
    if (!prev || prev.layout?.mode !== 'grid') continue
    const colsShrank = next.layout.columns < prev.layout.columns
    const nextRows = next.layout.gridRows
    const prevRows = prev.layout.gridRows
    const rowsShrank =
      !!nextRows?.length &&
      nextRows !== prevRows &&
      (!prevRows?.length || nextRows.length < prevRows.length)
    if (colsShrank || rowsShrank) {
      clampGridChildrenToTrackCount(draft, id, { clampCols: colsShrank, clampRows: rowsShrank })
    }
  }
}

import { sketchReservesSpace } from './sketch-container-sizing'
import { displayedLayerChildren, stackOrder } from './layer-order'
import { applyStackingOrderChange } from './sketch-stack-order'
import { lockedSelectionIds } from './canvas-menu-model'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { safeAlignment, setAbsolutePositioning, setLayoutProperties } from './layout-properties'
import { defaultSizing, type AutoLayout, type DesignDocument, type DesignNode, type Sizing, type StackingOrder } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'

const stackEdits = {
  'sketch-stack-horizontal': { mode: 'horizontal' },
  'sketch-stack-vertical': { mode: 'vertical' },
  'sketch-stack-main-start': { justify: 'start' },
  'sketch-stack-main-center': { justify: 'center' },
  'sketch-stack-main-end': { justify: 'end' },
  'sketch-stack-main-between': { justify: 'space-between' },
  'sketch-stack-main-evenly': { justify: 'space-evenly' },
  'sketch-stack-main-around': { justify: 'space-around' },
  'sketch-stack-cross-start': { align: 'start' },
  'sketch-stack-cross-center': { align: 'center' },
  'sketch-stack-cross-end': { align: 'end' },
  'sketch-stack-cross-stretch': { align: 'stretch' },
} as const satisfies Record<string, Partial<AutoLayout>>

const wrapAlignmentEdits = {
  'sketch-stack-wrap-start': 'start',
  'sketch-stack-wrap-center': 'center',
  'sketch-stack-wrap-end': 'end',
  'sketch-stack-wrap-between': 'space-between',
  'sketch-stack-wrap-evenly': 'space-evenly',
  'sketch-stack-wrap-around': 'space-around',
} as const satisfies Record<string, NonNullable<AutoLayout['sketchWrapAlignment']>>

const extraStackCommands = [
  'sketch-stack-wrap',
  'sketch-stack-include-borders',
  'sketch-stack-layering-first',
  'sketch-stack-layering-last',
  'sketch-ignore-stack',
] as const

export type SketchStackCommand =
  | keyof typeof stackEdits
  | keyof typeof wrapAlignmentEdits
  | (typeof extraStackCommands)[number]

export const sketchStackCommandIds = [
  ...Object.keys(stackEdits),
  ...Object.keys(wrapAlignmentEdits),
  ...extraStackCommands,
] as SketchStackCommand[]

export function isSketchStackCommand(command: string): command is SketchStackCommand {
  return (
    Object.hasOwn(stackEdits, command) ||
    Object.hasOwn(wrapAlignmentEdits, command) ||
    (extraStackCommands as readonly string[]).includes(command)
  )
}

function isStack(node: DesignNode | undefined) {
  return node?.layout?.mode === 'horizontal' || node?.layout?.mode === 'vertical'
}

function isArrowLayout(node: DesignNode | undefined) {
  return isStack(node) || node?.layout?.mode === 'grid'
}

export type SketchStackMenuState = {
  active: boolean
  direction?: 'horizontal' | 'vertical'
  justify?: string
  align?: string
  wrap?: boolean
  wrapAlignment?: string
  includeBorders?: boolean
  layering?: StackingOrder
}

function commonValue<T>(values: readonly T[]): T | undefined {
  return values.length > 0 && values.every(value => Object.is(value, values[0])) ? values[0] : undefined
}

/** Snapshot of active Stack selection for syncing native Arrange > Stack menu checkboxes with SketchStackControls. */
export function sketchStackMenuState(editor: Editor): SketchStackMenuState {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return { active: false }
  const { doc } = editor.state
  const ids = editor.topSelection()
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (
    !ids.length ||
    lockedSelectionIds(editor).length ||
    ids.some(id => protectedNodeReason(doc, id, protectedScope) !== null) ||
    !ids.every(id => isStack(doc.nodes[id]) && !doc.nodes[id]?.instance && !doc.nodes[id]?.instanceOrigin)
  ) {
    return { active: false }
  }
  const layouts = ids.map(id => doc.nodes[id].layout!)
  const wrap = commonValue(layouts.map(layout => !!layout.wrap))
  return {
    active: true,
    direction: commonValue(layouts.map(layout => (layout.mode === 'vertical' ? 'vertical' : 'horizontal'))),
    justify: commonValue(layouts.map(layout => safeAlignment(layout.justify))),
    align: commonValue(layouts.map(layout => safeAlignment(layout.align))),
    wrap,
    wrapAlignment: wrap === true
      ? commonValue(layouts.map(layout => layout.alignContent ?? layout.sketchWrapAlignment ?? 'start'))
      : undefined,
    includeBorders: commonValue(layouts.map(layout => !!layout.bordersAffectLayout)),
    layering: commonValue(layouts.map(layout => stackOrder(layout))),
  }
}

const STACK_EDIT_LABELS = {
  zh: {
    ignoreStack: '切换忽略层叠',
    wrap: '切换层叠换行',
    wrapAlignment: '修改换行对齐',
    includeBorders: '切换边框计入布局',
    layering: '修改叠放方式',
    layout: '修改层叠布局',
  },
  en: {
    ignoreStack: 'Toggle Ignore Stack',
    wrap: 'Toggle Stack Wrap',
    wrapAlignment: 'Change Wrap Alignment',
    includeBorders: 'Toggle Include Borders in Layout',
    layering: 'Change Stack Layering',
    layout: 'Edit Stack Layout',
  },
} as const

function stackEditLabels() {
  const locale = interfacePreference.getSnapshot().locale
  return locale.toLowerCase().startsWith('zh') ? STACK_EDIT_LABELS.zh : STACK_EDIT_LABELS.en
}

export function editSketchStack(editor: Editor, command: SketchStackCommand) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  if (!commitPendingEdits(editor)) return
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  const labels = stackEditLabels()
  const { doc } = editor.state
  const ids = editor.topSelection()
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (
    !ids.length ||
    lockedSelectionIds(editor).length ||
    ids.some(id => !doc.nodes[id] || doc.nodes[id].instanceOrigin || protectedNodeReason(doc, id, protectedScope) !== null)
  ) return
  if (command === 'sketch-ignore-stack') {
    if (!ids.every(id => {
      const parentId = parents.get(id)
      return parentId !== undefined && isArrowLayout(doc.nodes[parentId])
    })) return
    const ignore = ids.some(id => !doc.nodes[id]?.sizing?.absolute)
    editor.updateProperties(ids, node => setAbsolutePositioning(node, ignore), labels.ignoreStack)
    return
  }
  if (!ids.every(id => isStack(doc.nodes[id]) && !doc.nodes[id]?.instance)) return

  if (command === 'sketch-stack-wrap') {
    const enable = ids.some(id => !doc.nodes[id].layout?.wrap)
    editor.updateProperties(ids, (node, draft) => {
      const layout = node.layout!
      const block = layout.alignContent ?? layout.sketchWrapAlignment ?? 'start'
      if (enable) {
        setLayoutProperties(node, {
          wrap: true,
          sketchWrapAlignment: block,
          align: layout.align === 'stretch' ? 'start' : layout.align,
        }, true)
        if (draft.schemaVersion < 38) draft.schemaVersion = 38
      } else {
        setLayoutProperties(node, { wrap: false, alignContent: undefined, sketchWrapAlignment: undefined }, true)
      }
    }, labels.wrap)
    return
  }

  if (Object.hasOwn(wrapAlignmentEdits, command)) {
    const alignment = wrapAlignmentEdits[command as keyof typeof wrapAlignmentEdits]
    editor.updateProperties(ids, (node, draft) => {
      const layout = node.layout!
      setLayoutProperties(node, {
        wrap: true,
        alignContent: undefined,
        sketchWrapAlignment: alignment,
        align: layout.align === 'stretch' ? 'start' : layout.align,
      }, true)
      if (draft.schemaVersion < 38) draft.schemaVersion = 38
    }, labels.wrapAlignment)
    return
  }

  if (command === 'sketch-stack-include-borders') {
    const enable = ids.some(id => !doc.nodes[id].layout?.bordersAffectLayout)
    editor.updateProperties(ids, (node, draft) => {
      setLayoutProperties(node, { bordersAffectLayout: enable ? true : undefined }, true)
      if (enable && draft.schemaVersion < 30) draft.schemaVersion = 30
    }, labels.includeBorders)
    return
  }

  if (command === 'sketch-stack-layering-first' || command === 'sketch-stack-layering-last') {
    const order: StackingOrder = command === 'sketch-stack-layering-first' ? 'first-on-top' : 'last-on-top'
    editor.updateProperties(ids, (target, draft) => {
      applyStackingOrderChange(draft, target, order)
    }, labels.layering)
    return
  }

  const patch = stackEdits[command as keyof typeof stackEdits]
  editor.updateProperties(ids, (node, draft) => {
    const layout = node.layout!
    // Stretch is incompatible with wrapping in SketchStackControls; preserve wrap alignment when switching cross-align.
    if (command === 'sketch-stack-cross-stretch' && layout.wrap) {
      setLayoutProperties(node, { ...patch, wrap: false, alignContent: undefined, sketchWrapAlignment: undefined }, true)
    } else {
      const block = layout.alignContent ?? layout.sketchWrapAlignment ?? 'start'
      setLayoutProperties(node, {
        ...patch,
        ...(command.startsWith('sketch-stack-cross-') && layout.wrap && !layout.alignContent ? { sketchWrapAlignment: block } : {}),
      }, true)
      if (node.layout?.sketchWrapAlignment && draft.schemaVersion < 38) draft.schemaVersion = 38
    }
  }, labels.layout)
}

export type GridPlacementPatch = { columnStart?: number; rowStart?: number }
export type SketchStackArrowPlan = Map<string, string[]> & {
  placements?: Map<string, GridPlacementPatch>
}

type GridCell = {
  id: string
  row: number
  col: number
  rowSpan: number
  colSpan: number
}

function safeGridInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(value)))
}

function solveGridCells(
  doc: DesignDocument,
  cols: number,
  order: readonly string[],
  overrides?: ReadonlyMap<string, GridPlacementPatch>,
): GridCell[] {
  const safeCols = safeGridInt(cols, 1, 1, 64)
  const placed: Array<GridCell | undefined> = new Array(order.length)
  const occupied: bigint[] = []
  const ensureRows = (end: number) => {
    while (occupied.length < end) occupied.push(0n)
  }
  const colMask = (col: number, span: number) => {
    const safeCol = safeGridInt(col, 0, 0, safeCols)
    const safeSpan = safeGridInt(span, 1, 1, safeCols)
    return ((1n << BigInt(safeSpan)) - 1n) << BigInt(safeCol)
  }
  const isFree = (row: number, col: number, rows: number, span: number) => {
    if (col < 0 || col + span > safeCols) return false
    const mask = colMask(col, span)
    for (let r = row; r < row + rows; r++) {
      if (((occupied[r] ?? 0n) & mask) !== 0n) return false
    }
    return true
  }
  const mark = (row: number, col: number, rows: number, span: number) => {
    ensureRows(row + rows)
    const mask = colMask(col, span)
    for (let r = row; r < row + rows; r++) occupied[r] |= mask
  }
  const placementOf = (id: string) => {
    const s = doc.nodes[id]?.sizing
    const patch = overrides?.get(id)
    const colSpan = safeGridInt(s?.columnSpan, 1, 1, safeCols)
    const rowSpan = safeGridInt(s?.rowSpan, 1, 1, 64)
    const rawColStart = patch ? patch.columnStart : s?.columnStart
    const rawRowStart = patch ? patch.rowStart : s?.rowStart
    const columnStart = typeof rawColStart === 'number' && Number.isFinite(rawColStart)
      ? Math.max(1, Math.trunc(rawColStart))
      : undefined
    const rowStart = typeof rawRowStart === 'number' && Number.isFinite(rawRowStart)
      ? Math.max(1, Math.trunc(rawRowStart))
      : undefined
    return { colSpan, rowSpan, columnStart, rowStart }
  }

  for (let idx = 0; idx < order.length; idx++) {
    const id = order[idx]
    const { colSpan, rowSpan, columnStart, rowStart } = placementOf(id)
    if (rowStart !== undefined && columnStart !== undefined) {
      const row = Math.max(0, rowStart - 1)
      const col = Math.min(Math.max(0, columnStart - 1), safeCols - colSpan)
      mark(row, col, rowSpan, colSpan)
      placed[idx] = { id, row, col, rowSpan, colSpan }
    }
  }
  for (let idx = 0; idx < order.length; idx++) {
    if (placed[idx]) continue
    const id = order[idx]
    const { colSpan, rowSpan, columnStart, rowStart } = placementOf(id)
    if (rowStart !== undefined && columnStart === undefined) {
      let row = Math.max(0, rowStart - 1)
      let col = 0
      while (row + rowSpan <= 256) {
        if (isFree(row, col, rowSpan, colSpan)) {
          mark(row, col, rowSpan, colSpan)
          placed[idx] = { id, row, col, rowSpan, colSpan }
          break
        }
        col++
        if (col + colSpan > safeCols) {
          col = 0
          row++
        }
      }
    }
  }
  let cursor = 0
  for (let idx = 0; idx < order.length; idx++) {
    if (placed[idx]) continue
    const id = order[idx]
    const { colSpan, rowSpan, columnStart } = placementOf(id)
    if (columnStart !== undefined) {
      const col = Math.min(Math.max(0, columnStart - 1), safeCols - colSpan)
      let row = Math.floor(cursor / safeCols) + (cursor % safeCols > col ? 1 : 0)
      while (row + rowSpan <= 256) {
        if (isFree(row, col, rowSpan, colSpan)) {
          mark(row, col, rowSpan, colSpan)
          placed[idx] = { id, row, col, rowSpan, colSpan }
          cursor = row * safeCols + col + colSpan
          break
        }
        row++
      }
    } else {
      while (Math.floor(cursor / safeCols) + rowSpan <= 256) {
        const row = Math.floor(cursor / safeCols)
        const col = cursor % safeCols
        if (isFree(row, col, rowSpan, colSpan)) {
          mark(row, col, rowSpan, colSpan)
          placed[idx] = { id, row, col, rowSpan, colSpan }
          cursor += colSpan
          break
        }
        cursor++
      }
    }
  }
  return placed.filter((cell): cell is GridCell => cell !== undefined)
}

function cellsOverlap(a: GridCell, b: GridCell): boolean {
  return a.col < b.col + b.colSpan && b.col < a.col + a.colSpan &&
    a.row < b.row + b.rowSpan && b.row < a.row + a.rowSpan
}

function hasAnyCellOverlap(cells: readonly GridCell[]): boolean {
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      if (cellsOverlap(cells[i], cells[j])) return true
    }
  }
  return false
}

function stepGridCells(
  cells: readonly GridCell[],
  selected: ReadonlySet<string>,
  cols: number,
  maxRows: number,
  dx: number,
  dy: number,
): GridCell[] | null {
  const working = cells.map(cell => ({ ...cell }))
  const byId = new Map(working.map(cell => [cell.id, cell]))
  const moving = working
    .filter(cell => selected.has(cell.id))
    .sort((a, b) => {
      if (dx !== 0) return dx > 0 ? b.col - a.col || a.row - b.row : a.col - b.col || a.row - b.row
      return dy > 0 ? b.row - a.row || a.col - b.col : a.row - b.row || a.col - b.col
    })
  if (!moving.length) return null

  for (const item of moving) {
    const nextCol = item.col + dx
    const nextRow = item.row + dy
    if (nextCol < 0 || nextCol + item.colSpan > cols || nextRow < 0 || nextRow + item.rowSpan > maxRows) {
      return null
    }
    const probe: GridCell = { ...item, col: nextCol, row: nextRow }
    const blockers = working.filter(other => other.id !== item.id && cellsOverlap(probe, other))
    if (!blockers.length) {
      item.col = nextCol
      item.row = nextRow
      continue
    }
    if (blockers.some(blocker => selected.has(blocker.id))) return null
    if (dx > 0) {
      if (blockers.some(blocker => blocker.col < item.col + item.colSpan)) return null
      const blockerMaxEnd = Math.max(...blockers.map(blocker => blocker.col + blocker.colSpan))
      const targetCol = item.col + (blockerMaxEnd - (item.col + item.colSpan))
      if (targetCol + item.colSpan > cols || blockers.some(blocker => blocker.col - item.colSpan < 0)) return null
      item.col = targetCol
      for (const blocker of blockers) blocker.col -= item.colSpan
    } else if (dx < 0) {
      if (blockers.some(blocker => blocker.col + blocker.colSpan > item.col)) return null
      const targetCol = Math.min(...blockers.map(blocker => blocker.col))
      if (targetCol < 0 || blockers.some(blocker => blocker.col + item.colSpan + blocker.colSpan > cols)) return null
      item.col = targetCol
      for (const blocker of blockers) blocker.col += item.colSpan
    } else if (dy > 0) {
      if (blockers.some(blocker => blocker.row < item.row + item.rowSpan)) return null
      const blockerMaxEnd = Math.max(...blockers.map(blocker => blocker.row + blocker.rowSpan))
      const targetRow = item.row + (blockerMaxEnd - (item.row + item.rowSpan))
      if (targetRow + item.rowSpan > maxRows || blockers.some(blocker => blocker.row - item.rowSpan < 0)) return null
      item.row = targetRow
      for (const blocker of blockers) blocker.row -= item.rowSpan
    } else {
      if (blockers.some(blocker => blocker.row + blocker.rowSpan > item.row)) return null
      const targetRow = Math.min(...blockers.map(blocker => blocker.row))
      if (targetRow < 0 || blockers.some(blocker => blocker.row + item.rowSpan + blocker.rowSpan > maxRows)) return null
      item.row = targetRow
      for (const blocker of blockers) blocker.row += item.rowSpan
    }
    if (hasAnyCellOverlap(working)) return null
  }
  const changed = cells.some(before => {
    const after = byId.get(before.id)
    return !!after && (after.row !== before.row || after.col !== before.col)
  })
  return changed ? working : null
}

function gridArrowMove(
  doc: DesignDocument,
  parent: DesignNode,
  selected: ReadonlySet<string>,
  key: string,
  edge: boolean,
): { children: string[]; placements?: Map<string, GridPlacementPatch> } | null {
  const layout = parent.layout
  if (!layout || layout.mode !== 'grid') return null
  const items = parent.children.filter(child => {
    const childNode = doc.nodes[child]
    return !!childNode && !childNode.sizing?.absolute && (childNode.visible || sketchReservesSpace(doc, childNode))
  })
  if (!items.some(child => selected.has(child))) return null
  const reverses = layout.stackingOrder === 'first-on-top' ||
    (layout.stackingOrder === undefined && layout.reverseFlow === true)
  const order = reverses ? [...items].reverse() : [...items]
  const cols = safeGridInt(layout.columns, 1, 1, 64)
  const dx = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0
  const dy = key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0
  if (!dx && !dy) return null

  const initial = solveGridCells(doc, cols, order)
  if (!initial.length) return null
  const maxOccupiedRow = Math.max(...initial.map(cell => cell.row + cell.rowSpan))
  const maxRows = Math.min(256, Math.max(layout.gridRows?.length ?? 0, maxOccupiedRow, 1))

  let current = initial
  let moved = false
  const limit = edge ? cols + maxRows : 1
  for (let step = 0; step < limit; step++) {
    const next = stepGridCells(current, selected, cols, maxRows, dx, dy)
    if (!next) break
    current = next
    moved = true
  }
  if (!moved) return null

  const initialById = new Map(initial.map(cell => [cell.id, cell]))
  const finalById = new Map(current.map(cell => [cell.id, cell]))
  const nextOrder = [...current]
    .sort((a, b) => a.row - b.row || a.col - b.col)
    .map(cell => cell.id)

  const placements = new Map<string, GridPlacementPatch>()
  for (const cell of current) {
    const before = initialById.get(cell.id)
    const sizing = doc.nodes[cell.id]?.sizing
    const hadExplicit = sizing?.columnStart !== undefined || sizing?.rowStart !== undefined
    if (hadExplicit && before && (cell.row !== before.row || cell.col !== before.col)) {
      placements.set(cell.id, { columnStart: cell.col + 1, rowStart: cell.row + 1 })
    }
  }
  const matchesTarget = (sim: readonly GridCell[]) => sim.every(cell => {
    const target = finalById.get(cell.id)
    return !!target && cell.row === target.row && cell.col === target.col
  })
  let simulated = solveGridCells(doc, cols, nextOrder, placements)
  if (!matchesTarget(simulated)) {
    for (const cell of current) {
      const before = initialById.get(cell.id)
      if (before && (cell.row !== before.row || cell.col !== before.col)) {
        placements.set(cell.id, { columnStart: cell.col + 1, rowStart: cell.row + 1 })
      }
    }
    simulated = solveGridCells(doc, cols, nextOrder, placements)
    while (!matchesTarget(simulated)) {
      let added = false
      for (const cell of simulated) {
        const target = finalById.get(cell.id)
        if (target && (cell.row !== target.row || cell.col !== target.col)) {
          placements.set(cell.id, { columnStart: target.col + 1, rowStart: target.row + 1 })
          added = true
        }
      }
      if (!added) break
      simulated = solveGridCells(doc, cols, nextOrder, placements)
    }
  }

  const storage = reverses ? [...nextOrder].reverse() : nextOrder
  const slots = new Set(items)
  let cursor = 0
  const children = parent.children.map(child => slots.has(child) ? storage[cursor++] : child)
  return {
    children,
    ...(placements.size ? { placements } : {}),
  }
}

export function applySketchStackArrowPlan(draft: DesignDocument, plan: SketchStackArrowPlan) {
  for (const [id, children] of plan) {
    const parent = draft.nodes[id]
    if (parent) parent.children = children
  }
  if (plan.placements?.size) {
    let needsSchema38 = false
    for (const [id, placement] of plan.placements) {
      const child = draft.nodes[id]
      if (!child) continue
      const nextSizing: Sizing = { ...defaultSizing(), ...child.sizing }
      if (placement.columnStart !== undefined) {
        nextSizing.columnStart = placement.columnStart
        needsSchema38 = true
      } else {
        delete nextSizing.columnStart
      }
      if (placement.rowStart !== undefined) {
        nextSizing.rowStart = placement.rowStart
        needsSchema38 = true
      } else {
        delete nextSizing.rowStart
      }
      child.sizing = nextSizing
    }
    if (needsSchema38 && draft.schemaVersion < 38) draft.schemaVersion = 38
  }
}

type WrapBox = { x: number; y: number; width: number; height: number; cx: number; cy: number }
function wrapBox(node: DesignNode): WrapBox {
  const [a, b, c, d, x, y] = node.transform
  const w = node.width, h = node.height
  const xs = [x, x + a * w, x + c * h, x + a * w + c * h]
  const ys = [y, y + b * w, y + d * h, y + b * w + d * h]
  const minX = Math.min(...xs), maxX = Math.max(...xs)
  const minY = Math.min(...ys), maxY = Math.max(...ys)
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY, cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 }
}

function wrapStackArrowChildren(
  doc: DesignDocument,
  parent: DesignNode,
  visual: string[],
  selected: ReadonlySet<string>,
  key: string,
  edge: boolean,
): string[] | undefined {
  const layout = parent.layout
  if (!layout?.wrap) return undefined
  const horizontal = layout.mode === 'horizontal'
  const crossKey = horizontal ? (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0)
    : (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0)
  if (!crossKey) return undefined
  const boxes = new Map(visual.map(id => [id, wrapBox(doc.nodes[id])]))
  const boxOf = (id: string) => boxes.get(id) ?? wrapBox(doc.nodes[id])
  const crossStart = (id: string) => horizontal ? boxOf(id).y : boxOf(id).x
  const crossEnd = (id: string) => horizontal ? boxOf(id).y + boxOf(id).height : boxOf(id).x + boxOf(id).width
  const mainCenter = (id: string) => horizontal ? boxOf(id).cx : boxOf(id).cy
  const lines: string[][] = []
  const lineCross: number[] = []
  for (const id of visual) {
    const start = crossStart(id)
    let found = lines.findIndex((line, index) => {
      const overlap = Math.min(...line.map(item => crossEnd(item)), crossEnd(id)) -
        Math.max(...line.map(item => crossStart(item)), start)
      return overlap > 1e-6 || Math.abs((lineCross[index] ?? start) - start) <= 1e-6
    })
    if (found < 0) {
      found = lines.length
      lines.push([])
      lineCross.push(start)
    }
    lines[found].push(id)
  }
  const sorted = lines.map((_, index) => index).sort((a, b) => lineCross[a] - lineCross[b]).map(index => lines[index])
  const origin = new Map<string, { line: number; main: number }>()
  sorted.forEach((line, lineIndex) => {
    for (const id of line) origin.set(id, { line: lineIndex, main: mainCenter(id) })
  })
  const moving = [...selected].filter(id => origin.has(id)).sort((a, b) => {
    const A = origin.get(a), B = origin.get(b)
    if (!A || !B) return 0
    return crossKey > 0 ? B.line - A.line || B.main - A.main : A.line - B.line || A.main - B.main
  })
  if (!moving.length) return undefined
  const visualIndex = new Map(visual.map((id, index) => [id, index]))
  const working = sorted.map(line => [...line])
  let changed = false
  for (const id of moving) {
    const from = origin.get(id)
    if (!from) continue
    const target = edge ? (crossKey > 0 ? working.length - 1 : 0) : from.line + crossKey
    if (target < 0 || target >= working.length || target === from.line && edge) continue
    const originIndex = working[from.line].indexOf(id)
    if (originIndex < 0) continue
    if (!edge) {
      // Swap with the unselected item nearest the same main-axis column/row on the adjacent line.
      const destination = working[target]
      let nearest = -1, nearestDistance = Infinity
      destination.forEach((other, index) => {
        if (other === id || selected.has(other)) return
        const distance = Math.abs(mainCenter(other) - from.main)
        if (distance < nearestDistance - 1e-6) { nearest = index; nearestDistance = distance }
      })
      if (nearest >= 0) {
        const other = destination[nearest]
        working[from.line].splice(originIndex, 1, other)
        destination.splice(nearest, 1, id)
        changed = true
        continue
      }
    }
    working[from.line].splice(originIndex, 1)
    const destination = working[target] ?? (working[target] = [])
    const idOrder = visualIndex.get(id) ?? 0
    const at = destination.findIndex(other => {
      const otherMain = mainCenter(other)
      if (otherMain > from.main + 1e-6) return true
      return Math.abs(otherMain - from.main) <= 1e-6 && (visualIndex.get(other) ?? 0) > idOrder
    })
    destination.splice(at < 0 ? destination.length : at, 0, id)
    changed = true
  }
  if (!changed) return undefined
  return working.flat()
}

/** Move through the layout in visual order, keeping independent and hidden
 * children in their storage slots. undefined delegates to ordinary movement.
 * Empty plans (including a cross-axis key) must not unpin a stack item. */
export function sketchStackArrowPlan(editor: Editor, key: string, edge: boolean): SketchStackArrowPlan | undefined {
  if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'ArrowUp' && key !== 'ArrowDown') return undefined
  const { doc } = editor.state
  const parents = editor.parentMap()
  const selected = new Set(editor.topSelection())
  if (selected.size === 0) return undefined
  const stacks = new Set<string>()
  for (const id of selected) {
    const parent = parents.get(id)
    if (!parent || !doc.nodes[id] || !isArrowLayout(doc.nodes[parent]) || doc.nodes[id].sizing?.absolute) return
    stacks.add(parent)
  }
  const plans: SketchStackArrowPlan = new Map<string, string[]>()
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (
    editor.readOnly ||
    editor.state.busy ||
    editor.interactionActive ||
    lockedSelectionIds(editor).length ||
    [...selected].some(id => doc.nodes[id].instanceOrigin || protectedNodeReason(doc, id, protectedScope) !== null)
  ) return plans
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
  const towardEnd = key === 'ArrowRight' || key === 'ArrowDown'
  for (const id of stacks) {
    const parent = doc.nodes[id]
    if (parent.instance || parent.instanceOrigin) continue
    if (!parent.layout) continue
    if (parent.layout.mode === 'grid') {
      const move = gridArrowMove(doc, parent, selected, key, edge)
      if (move) {
        if (!move.children.every((child, at) => child === parent.children[at])) plans.set(id, move.children)
        if (move.placements?.size) {
          const placements = plans.placements ?? (plans.placements = new Map())
          for (const [childId, patch] of move.placements) placements.set(childId, patch)
        }
      }
      continue
    }
    const items = parent.children.filter(child => {
      const childNode = doc.nodes[child]
      return !!childNode && !childNode.sizing?.absolute && (childNode.visible || sketchReservesSpace(doc, childNode))
    })
    const slots = new Set(items)
    const visual = displayedLayerChildren(parent, items, true)
    if (horizontal !== (parent.layout.mode === 'horizontal')) {
      const wrapped = parent.layout.wrap ? wrapStackArrowChildren(doc, parent, visual, selected, key, edge) : undefined
      if (wrapped) {
        const storage = displayedLayerChildren(parent, wrapped, true)
        if (!storage.every((child, i) => child === items[i])) {
          let cursor = 0
          plans.set(id, parent.children.map(child => slots.has(child) ? storage[cursor++] : child))
        }
      }
      continue
    }
    let order = [...visual]
    if (towardEnd) order.reverse()
    if (edge) order = [...order.filter(child => selected.has(child)), ...order.filter(child => !selected.has(child))]
    else for (let i = 1; i < order.length; i++) {
      if (selected.has(order[i]) && !selected.has(order[i - 1])) [order[i - 1], order[i]] = [order[i], order[i - 1]]
    }
    const storage = displayedLayerChildren(parent, towardEnd ? order.reverse() : order, true)
    if (storage.every((child, i) => child === items[i])) continue
    let cursor = 0
    plans.set(id, parent.children.map(child => slots.has(child) ? storage[cursor++] : child))
  }
  return plans
}

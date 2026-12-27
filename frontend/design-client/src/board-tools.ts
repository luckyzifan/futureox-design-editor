import {codeFontResource} from './tool-activation'
import {isProtectedPage} from './fig-document'
import {allParents} from './geometry'
import {isEffectivelyLocked} from './layer-lock'
import {isNodeOnProtectedPage, pruneSliceIncludedLayerIds, subtreeHasLockedNode} from './protected-page-guard'
import {cloneValue} from './draft'
import {
  node,
  paint,
  stroke,
  uid,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  type AutoLayout,
  type DesignNode,
  type DesignDocument,
  type Bounds,
  type GridTrack,
  TABLE_MAX_ROWS,
  TABLE_MAX_COLUMNS,
  TABLE_MAX_CELLS,
} from './model'
import type { Editor } from './engine'
/** Figma's FigJam sticky-note palette (Apply colors in FigJam). */
export const figjamStickyPalette = [
  '#FFFFFF', '#E6E6E6', '#B3EFBD', '#B3F4EF', '#A8DAFF',
  '#D3BDFF', '#FFA8DB', '#FFB8A8', '#FFD3A8', '#FFE299',
] as const
export const figjamStickyDefaultFill = '#FFE299'
export const stickyNoteDefaultSize = { width: 240, height: 240 } as const
export const stickyNoteNextGap = 24
export const boardToolNames = {
  sticky: '便签',
  table: '表格',
  'code-block': '代码块',
  'shape-whiteboard-square': '白板矩形',
  'shape-whiteboard-ellipse': '白板椭圆',
  'shape-whiteboard-rounded-rectangle': '白板圆角矩形',
  'shape-whiteboard-triangle-up': '白板上三角',
  'shape-whiteboard-triangle-down': '白板下三角',
  'shape-whiteboard-diamond': '白板菱形',
  'connector-straight': '直线连接器',
  'connector-elbowed': '折线连接器',
  'sites-responsive-set': '响应式套件',
} as const
export const boardToolNamesEn: Record<BoardTool, string> = {
  sticky: 'Sticky note',
  table: 'Table',
  'code-block': 'Code block',
  'shape-whiteboard-square': 'Square',
  'shape-whiteboard-ellipse': 'Ellipse',
  'shape-whiteboard-rounded-rectangle': 'Rounded rectangle',
  'shape-whiteboard-triangle-up': 'Triangle',
  'shape-whiteboard-triangle-down': 'Inverted triangle',
  'shape-whiteboard-diamond': 'Diamond',
  'connector-straight': 'Straight connector',
  'connector-elbowed': 'Elbow connector',
  'sites-responsive-set': 'Responsive set',
}
export type BoardTool = keyof typeof boardToolNames
export type BoardLocale = 'zh-CN' | 'en' | (string & {})

function isEnglishLocale(locale: string | undefined): boolean {
  return typeof locale === 'string' && locale.toLowerCase().startsWith('en')
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

export function boardToolLabel(tool: BoardTool, locale: BoardLocale = 'zh-CN'): string {
  return isEnglishLocale(locale) ? boardToolNamesEn[tool] : boardToolNames[tool]
}
const TABLE_DEFAULT_COL_WIDTH = 160
const TABLE_DEFAULT_ROW_HEIGHT = 64
const CODE_BLOCK_PADDING = 16
const CODE_BLOCK_MIN_LINES = 4

export function codeBlockHeightForText(
  text: string,
  width = 560,
  fontSize = 16,
  lineHeight = 1.4,
): number {
  const safeWidth = finiteOr(width, 560)
  const rawFontSize = finiteOr(fontSize, 16)
  const safeFontSize = rawFontSize > 0 ? rawFontSize : 16
  const rawLineHeight = finiteOr(lineHeight, 1.4)
  const safeLineHeight = rawLineHeight > 0 ? rawLineHeight : 1.4
  const innerWidth = Math.max(40, safeWidth - CODE_BLOCK_PADDING * 2)
  const charWidth = Math.max(4, safeFontSize * 0.6)
  const charsPerLine = Math.max(1, Math.floor(innerWidth / charWidth))
  const rawLines = text.split('\n')
  let visualLines = 0
  for (const line of rawLines) {
    visualLines += Math.max(1, Math.ceil(Math.max(1, line.length) / charsPerLine))
  }
  const effectiveLines = Math.max(CODE_BLOCK_MIN_LINES, visualLines)
  const linePx = Math.max(18, Math.ceil(safeFontSize * safeLineHeight))
  return Math.max(120, Math.ceil(effectiveLines * linePx + CODE_BLOCK_PADDING * 2))
}

export function syncCodeBlockHeight(doc: DesignDocument, rootId: string): boolean {
  const root = doc.nodes[rootId]
  if (!root || root.board?.kind !== 'code-block') return false
  const textChild = root.children.map(cid => doc.nodes[cid]).find(n => n?.kind === 'text')
  if (!textChild) return false
  const lineHeight = textChild.textStyle?.lineHeight ?? 1.4
  const nextHeight = codeBlockHeightForText(textChild.text, root.width, textChild.fontSize || 16, lineHeight)
  const innerW = Math.max(16, root.width - CODE_BLOCK_PADDING * 2)
  const innerH = Math.max(24, nextHeight - CODE_BLOCK_PADDING * 2)
  let changed = false
  if (root.clip !== false) { root.clip = false; changed = true }
  if (Math.abs(root.height - nextHeight) > 0.5) { root.height = nextHeight; changed = true }
  if (Math.abs(textChild.width - innerW) > 0.5) { textChild.width = innerW; changed = true }
  if (Math.abs(textChild.height - innerH) > 0.5) { textChild.height = innerH; changed = true }
  if (textChild.transform[4] !== CODE_BLOCK_PADDING || textChild.transform[5] !== CODE_BLOCK_PADDING) {
    textChild.transform = [1, 0, 0, 1, CODE_BLOCK_PADDING, CODE_BLOCK_PADDING]
    changed = true
  }
  if (textChild.constraints) {
    if (textChild.constraints.referenceWidth !== root.width || textChild.constraints.referenceHeight !== nextHeight) {
      textChild.constraints = { ...textChild.constraints, referenceWidth: root.width, referenceHeight: nextHeight }
      changed = true
    }
  }
  return changed
}

function tableCellInsets(cellWidth: number, cellHeight: number): [number, number] {
  const safeW = finiteOr(cellWidth, TABLE_DEFAULT_COL_WIDTH)
  const safeH = finiteOr(cellHeight, TABLE_DEFAULT_ROW_HEIGHT)
  const insetX = Math.min(16, Math.max(6, Math.floor(safeW * 0.1)))
  const insetY = Math.min(16, Math.max(6, Math.floor(safeH * 0.15)))
  return [insetX, insetY]
}

function layoutCellText(cellNode: DesignNode, textNode: DesignNode, cellWidth: number, cellHeight: number) {
  const [insetX, insetY] = tableCellInsets(cellWidth, cellHeight)
  textNode.transform = [1, 0, 0, 1, insetX, insetY]
  textNode.width = Math.max(16, cellWidth - insetX * 2)
  textNode.height = Math.max(20, cellHeight - insetY * 2)
  textNode.constraints = {
    horizontal: 'stretch',
    vertical: 'stretch',
    referenceWidth: cellWidth,
    referenceHeight: cellHeight,
  }
  cellNode.width = cellWidth
  cellNode.height = cellHeight
}

function label(text: string, width: number, height: number, size = 20) {
  const [insetX, insetY] = tableCellInsets(width, height)
  const n = node('text', insetX, insetY, Math.max(16, width - insetX * 2), Math.max(20, height - insetY * 2))
  n.text = text
  n.fontSize = size
  n.textStyle = { ...defaultTextStyle(), wrap: true }
  n.fills = [paint('#242424')]
  n.strokes = []
  return n
}
function cell(row: number, column: number, width: number, height: number, locale: BoardLocale = 'zh-CN') {
  const frame = node('frame', 0, 0, width, height),
    text = label('', width, height, 16)
  frame.name = isEnglishLocale(locale) ? `Cell ${row + 1},${column + 1}` : `单元格 ${row + 1},${column + 1}`
  frame.fills = [paint('#ffffff')]
  frame.strokes = [stroke('#d4d4d4', 1)]
  frame.children = [text.id]
  frame.sizing = { ...defaultSizing(), width: 'fill', height: 'fill' }
  layoutCellText(frame, text, width, height)
  return [frame, text]
}
export function tableGridDimensionsForBox(box: Pick<Bounds, 'width' | 'height'>): { rows: number; columns: number } {
  // Preserve the existing compact three-column grid when its 80 px cells
  // still fit. Wider drags add columns at the normal cell width.
  const safeW = Math.max(40, finiteOr(box.width, 480))
  const safeH = Math.max(40, finiteOr(box.height, 192))
  const compactColumns = Math.min(3, Math.floor(safeW / 80))
  const columns = Math.max(1, compactColumns, Math.min(12, Math.round(safeW / TABLE_DEFAULT_COL_WIDTH)))
  const rows = Math.max(1, Math.min(20, Math.round(safeH / TABLE_DEFAULT_ROW_HEIGHT)))
  return { rows, columns }
}
/** Whiteboard tools author ordinary editable shapes/text, rendered by the same Rust kernel. */
export function boardObjects(
  tool: BoardTool,
  box: Bounds,
  locale: BoardLocale = 'zh-CN',
  tableDims?: { rows: number; columns: number },
): { root: string; nodes: DesignNode[];fonts?:DesignDocument['fonts'] } {
  const [defaultW, defaultH] = boardToolDefaultSize(tool)
  const x = finiteOr(box.x, 0),
    y = finiteOr(box.y, 0),
    width = Math.max(40, finiteOr(box.width, defaultW)),
    height = Math.max(40, finiteOr(box.height, defaultH))
  const en = isEnglishLocale(locale)
  const root = node('frame', x, y, width, height),
    nodes = [root]
  root.clip = false
  root.board = { kind: tool }
  root.name = boardToolLabel(tool, locale)
  if (tool === 'table') {
    const dims = tableDims ?? tableGridDimensionsForBox({ width, height })
    if (!Number.isFinite(dims.rows) || !Number.isFinite(dims.columns))
      throw new Error(en ? 'Table rows and columns must be whole numbers.' : '表格行列必须是有效的整数')
    const rows = Math.round(dims.rows), columns = Math.round(dims.columns)
    if (rows < 1 || columns < 1 || rows > TABLE_MAX_ROWS || columns > TABLE_MAX_COLUMNS ||
        rows * columns > TABLE_MAX_CELLS)
      throw new Error(en ? 'Tables support at most 50 rows, 30 columns, and 600 cells.' : '表格最多50行、30列、600个单元格')
    const cellW = Math.max(64, width / columns)
    const cellH = Math.max(40, height / rows)
    root.width = cellW * columns
    root.height = cellH * rows
    root.board = { kind: tool, rows, columns }
    root.fills = []
    root.layout = { ...defaultLayout(), mode: 'grid', columns, gap: 0, lineGap: 0, padding: [0, 0, 0, 0], fillRows: true }
    for (let row = 0; row < rows; row++)
      for (let col = 0; col < columns; col++) {
        const children = cell(row, col, cellW, cellH, locale)
        root.children.push(children[0].id)
        nodes.push(...children)
      }
  } else if (tool === 'sites-responsive-set') {
    root.fills = []
    root.width = 1280 + 768 + 390 + 96
    root.height = 800
    root.layout = { ...defaultLayout(), mode: 'horizontal', gap: 48, padding: [0, 0, 0, 0] }
    for (const [name, w] of (en
      ? [['Desktop', 1280], ['Tablet', 768], ['Phone', 390]]
      : [['桌面', 1280], ['平板', 768], ['手机', 390]]) as ReadonlyArray<readonly [string, number]>) {
      const f = node('frame', 0, 0, w, 800)
      f.name = name
      f.fills = [paint('#ffffff')]
      f.layout = { ...defaultLayout(), mode: 'vertical' }
      nodes.push(f)
      root.children.push(f.id)
    }
  } else if (tool === 'sticky' || tool === 'code-block') {
    root.fills = [paint(tool === 'sticky' ? figjamStickyDefaultFill : '#24292f')]
    root.radii = tool === 'sticky' ? [0, 0, 0, 0] : [8, 8, 8, 8]
    const text = label(
      tool === 'sticky'
        ? (en ? 'Write a note' : '写下想法')
        : (en ? '// Write code here' : '// 在这里编写代码'),
      width,
      height,
      tool === 'sticky' ? 24 : 16,
    )
    if (tool === 'code-block') text.fills = [paint('#e6edf3')]
    text.constraints = {
      horizontal: 'stretch',
      vertical: 'stretch',
      referenceWidth: width,
      referenceHeight: height,
    }
    root.children = [text.id]
    nodes.push(text)
  } else {
    root.kind = 'group'
    root.fills = []
    const kind = tool.endsWith('ellipse')
      ? 'ellipse'
      : tool.includes('triangle') || tool.endsWith('diamond')
        ? 'polygon'
        : 'rectangle'
    const shape = node(kind, 0, 0, width, height)
    shape.fills = [paint('#dce9ff')]
    shape.strokes = [stroke('#426699', 2)]
    if (tool.includes('rounded')) shape.radii = [12, 12, 12, 12]
    if (tool.endsWith('diamond')) {
      shape.points = 4
      shape.transform = [1, 0, 0, 1, 0, 0]
    }
    if (tool.endsWith('triangle-down')) shape.transform = [-1, 0, 0, -1, width, height]
    const text = label('', width, height)
    text.textStyle = { ...defaultTextStyle(), align: 'center', wrap: true }
    root.children = [shape.id, text.id]
    nodes.push(shape, text)
  }
  if(tool==='code-block'){
    const font=codeFontResource();root.board={kind:tool,language:'javascript'};root.clip=false
    const text=nodes.find(n=>n.kind==='text')!;text.textStyle={...defaultTextStyle(),fontId:font.id,fallbacks:['default'],wrap:true}
    const autoHeight = Math.max(height, codeBlockHeightForText(text.text, width, text.fontSize || 16, text.textStyle.lineHeight ?? 1.4))
    root.height = autoHeight
    text.transform = [1, 0, 0, 1, CODE_BLOCK_PADDING, CODE_BLOCK_PADDING]
    text.width = Math.max(16, width - CODE_BLOCK_PADDING * 2)
    text.height = Math.max(24, autoHeight - CODE_BLOCK_PADDING * 2)
    text.constraints = { horizontal: 'stretch', vertical: 'stretch', referenceWidth: width, referenceHeight: autoHeight }
    return {root:root.id,nodes,fonts:{[font.id]:font.resource}}
  }
  return { root: root.id, nodes }
}
/** Click-placement size for board tools; drag placement keeps its drawn box. */
export function boardToolDefaultSize(tool: BoardTool): readonly [number, number] {
  return tool === 'table'
    ? [480, 192]
    : tool === 'code-block'
      ? [560, 240]
      : [stickyNoteDefaultSize.width, stickyNoteDefaultSize.height]
}
/** Composite board tools that open a text field as soon as they are placed.
 * Whiteboard shapes also carry an (empty) label, but Figma leaves those
 * selected without starting text entry. */
const boardTextEntryTools = new Set<BoardTool>(['sticky', 'table', 'code-block'])
export function boardToolStartsTextEdit(tool: BoardTool) {
  return boardTextEntryTools.has(tool)
}
/** The body text of a note/code block, or a table's first cell text. */
export function boardTextEntryTarget(tool: BoardTool, root: string, doc: DesignDocument): DesignNode | undefined {
  if (!boardToolStartsTextEdit(tool)) return undefined
  const queue = [...(doc.nodes[root]?.children ?? [])], seen = new Set<string>()
  while (queue.length) {
    const id = queue.shift()!
    if (seen.has(id)) continue
    seen.add(id)
    const child = doc.nodes[id]
    if (!child) continue
    if (child.kind === 'text' && !child.locked) return child
    queue.push(...child.children)
  }
  return undefined
}
/** The sticky note whose direct text body is `textId`, if any. */
export function stickyNoteRootForText(doc: DesignDocument, textId: string): DesignNode | undefined {
  const text = doc.nodes[textId]
  if (!text || text.kind !== 'text') return undefined
  const parentId = allParents(doc).get(textId)
  const parent = parentId ? doc.nodes[parentId] : undefined
  return parent?.board?.kind === 'sticky' && parent.children.includes(textId) ? parent : undefined
}
/** The next FigJam sticky sits immediately to the right of its sibling,
 * inheriting the previous sticky note's width while starting at default height. */
export function nextStickyNoteBounds(root: DesignNode): Bounds {
  const x = finiteOr(root.transform[4], 0)
  const y = finiteOr(root.transform[5], 0)
  const w = Math.max(40, finiteOr(root.width, stickyNoteDefaultSize.width))
  return {
    x: x + w + stickyNoteNextGap,
    y,
    width: w,
    height: stickyNoteDefaultSize.height,
  }
}
/** Build the sibling sticky note created by Cmd/Ctrl+Enter, inheriting the
 * previous sticky note's custom fill color and width. */
export function nextStickyNoteObjects(root: DesignNode, locale: BoardLocale = 'zh-CN') {
  const created = boardObjects('sticky', nextStickyNoteBounds(root), locale)
  const nextRoot = created.nodes.find(n => n.id === created.root)
  if (nextRoot) {
    if (root.fills.length) {
      nextRoot.fills = root.fills.map(fill => ({ ...cloneValue(fill), id: uid() }))
      const fillBindings = Object.fromEntries(Object.entries(root.bindings || {}).filter(([key]) => key.startsWith('fills.')))
      if (Object.keys(fillBindings).length) nextRoot.bindings = fillBindings
      if (root.styleRefs?.fills) nextRoot.styleRefs = { fills: root.styleRefs.fills }
    }
    if (root.variableModes && Object.keys(root.variableModes).length) {
      nextRoot.variableModes = cloneValue(root.variableModes)
    }
  }
  return created
}
/** FigJam/whiteboard keyboard context in Figma Design: a board tool is
 * armed or the selection is (inside) a board object. Plain design layers and
 * the design tools leave `S` bound to Slice. */
export function boardShortcutContext(tool: string, selection: readonly string[], doc: DesignDocument): boolean {
  if (Object.hasOwn(boardToolNames, tool) || tool === 'washi-tape') return true
  if (!selection.length) return false
  const parents = allParents(doc)
  return selection.every((id) => {
    const seen = new Set<string>()
    for (let at: string | undefined = id; at && !seen.has(at); at = parents.get(at)) {
      seen.add(at)
      const node = doc.nodes[at]
      if (!node) return false
      if (node.board) return true
    }
    return false
  })
}
function resizeGridTracks(existing: GridTrack[] | undefined, count: number): GridTrack[] | undefined {
  if (!existing?.length) return undefined
  const next = existing.slice(0, count).map(track => ({ ...track }))
  while (next.length < count) next.push({ mode: 'flex', value: 1 })
  return next
}

function computeTableSlotMap(doc: DesignDocument, root: DesignNode) {
  const oldRows = Math.max(1, root.board?.rows || 3)
  const oldCols = Math.max(1, root.board?.columns || 3)
  const pad = root.layout?.padding ?? [0, 0, 0, 0]
  const colGap = root.layout?.gap ?? 0
  const rowGap = root.layout?.lineGap ?? 0
  const innerWidth = Math.max(0, root.width - pad[1] - pad[3] - colGap * Math.max(0, oldCols - 1))
  const innerHeight = Math.max(0, root.height - pad[0] - pad[2] - rowGap * Math.max(0, oldRows - 1))
  const colWidth = Math.max(64, innerWidth / oldCols)
  const rowHeight = Math.max(40, innerHeight / oldRows)
  const children = [...root.children]
  const slotMap = new Map<string, string>()
  if (children.length < oldRows * oldCols) {
    const colStep = Math.max(1, colWidth + colGap)
    const rowStep = Math.max(1, rowHeight + rowGap)
    const unplaced: string[] = []
    for (const cid of children) {
      const child = doc.nodes[cid]
      if (!child) continue
      const c = Math.max(0, Math.min(oldCols - 1, Math.round((child.transform[4] - pad[3]) / colStep)))
      const r = Math.max(0, Math.min(oldRows - 1, Math.round((child.transform[5] - pad[0]) / rowStep)))
      const key = `${r}:${c}`
      if (!slotMap.has(key)) slotMap.set(key, cid)
      else unplaced.push(cid)
    }
    let ui = 0
    for (let r = 0; r < oldRows && ui < unplaced.length; r++) {
      for (let c = 0; c < oldCols && ui < unplaced.length; c++) {
        const key = `${r}:${c}`
        if (!slotMap.has(key)) slotMap.set(key, unplaced[ui++])
      }
    }
  } else {
    for (let r = 0; r < oldRows; r++) {
      for (let c = 0; c < oldCols; c++) {
        const cid = children[r * oldCols + c]
        if (cid) slotMap.set(`${r}:${c}`, cid)
      }
    }
  }
  return { oldRows, oldCols, pad, colGap, rowGap, colWidth, rowHeight, children, slotMap }
}

function droppedTableCells(
  children: readonly string[],
  slotMap: ReadonlyMap<string, string>,
  oldRows: number,
  oldCols: number,
  rows: number,
  columns: number,
): string[] {
  const kept = new Set<string>()
  for (let r = 0; r < Math.min(rows, oldRows); r++) {
    for (let c = 0; c < Math.min(columns, oldCols); c++) {
      const cid = slotMap.get(`${r}:${c}`)
      if (cid) kept.add(cid)
    }
  }
  return children.filter(cid => !kept.has(cid))
}

export function resizeTable(editor: Editor, id: string, rows: number, columns: number, locale: BoardLocale = 'zh-CN') {
  const en = isEnglishLocale(locale)
  if (!Number.isInteger(rows) || !Number.isInteger(columns))
    throw new Error(en ? 'Table rows and columns must be whole numbers.' : '表格行列必须是整数')
  if (
    rows < 1 ||
    columns < 1 ||
    rows > TABLE_MAX_ROWS ||
    columns > TABLE_MAX_COLUMNS ||
    rows * columns > TABLE_MAX_CELLS
  )
    throw new Error(en ? 'Tables support at most 50 rows, 30 columns, and 600 cells.' : '表格最多50行、30列、600个单元格')
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  const currentDoc = editor.state.doc
  const currentRoot = currentDoc.nodes[id]
  if (!currentRoot || currentRoot.board?.kind !== 'table') return
  const parents = editor.parentMap()
  if (isProtectedPage(currentDoc, editor.state.page) || isNodeOnProtectedPage(currentDoc, id, parents)) return
  if (isEffectivelyLocked(currentDoc, id, parents)) return
  const prePlan = computeTableSlotMap(currentDoc, currentRoot)
  const preDropped = droppedTableCells(prePlan.children, prePlan.slotMap, prePlan.oldRows, prePlan.oldCols, rows, columns)
  if (preDropped.some(cid => subtreeHasLockedNode(currentDoc, cid))) return
  editor.change(
    en ? 'Resize Table' : '修改表格行列',
    (doc) => {
      const root = doc.nodes[id]
      if (!root || root.board?.kind !== 'table') return
      const { oldRows, oldCols, pad, colGap, rowGap, colWidth, rowHeight, children, slotMap } = computeTableSlotMap(doc, root)
      const dropped = droppedTableCells(children, slotMap, oldRows, oldCols, rows, columns)
      if (dropped.some(cid => subtreeHasLockedNode(doc, cid))) return
      const next: string[] = []
      const prevWidth = root.width
      const prevHeight = root.height
      root.width = colWidth * columns + colGap * Math.max(0, columns - 1) + pad[1] + pad[3]
      root.height = rowHeight * rows + rowGap * Math.max(0, rows - 1) + pad[0] + pad[2]
      if (root.bindings) {
        if (columns !== oldCols || Math.abs(root.width - prevWidth) > 1e-6) delete root.bindings.width
        if (rows !== oldRows || Math.abs(root.height - prevHeight) > 1e-6) delete root.bindings.height
        if (!Object.keys(root.bindings).length) delete root.bindings
      }
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < columns; c++) {
          const existingId = r < oldRows && c < oldCols ? slotMap.get(`${r}:${c}`) : undefined
          if (existingId) {
            next.push(existingId)
          } else {
            const added = cell(r, c, colWidth, rowHeight, locale)
            for (const n of added) doc.nodes[n.id] = n
            next.push(added[0].id)
          }
        }
      if (dropped.length) {
        const removed = new Set<string>()
        const collect = (nodeId: string) => {
          if (removed.has(nodeId)) return
          removed.add(nodeId)
          doc.nodes[nodeId]?.children.forEach(collect)
        }
        dropped.forEach(collect)
        pruneSliceIncludedLayerIds(doc, removed)
        for (const removedId of removed) delete doc.nodes[removedId]
      }
      root.children = next
      root.board = { kind: 'table', rows, columns }
      const nextGridColumns = resizeGridTracks(root.layout?.gridColumns, columns)
      const nextGridRows = resizeGridTracks(root.layout?.gridRows, rows)
      const nextLayout: AutoLayout = { ...defaultLayout(), ...root.layout, mode: 'grid', columns, fillRows: true }
      if (nextGridColumns) nextLayout.gridColumns = nextGridColumns
      else delete nextLayout.gridColumns
      if (nextGridRows) nextLayout.gridRows = nextGridRows
      else delete nextLayout.gridRows
      root.layout = nextLayout
      for (const cid of next) {
        const cellNode = doc.nodes[cid]
        if (!cellNode) continue
        cellNode.width = colWidth
        cellNode.height = rowHeight
        cellNode.sizing = { ...defaultSizing(), ...cellNode.sizing, width: 'fill', height: 'fill' }
        for (const textId of cellNode.children) {
          const textNode = doc.nodes[textId]
          if (textNode?.kind === 'text') layoutCellText(cellNode, textNode, colWidth, rowHeight)
        }
      }
    },
    [id],
  )
}

export function findTableCellContext(
  doc: DesignDocument,
  textNodeId: string,
): { tableId: string; cellId: string; index: number; rows: number; columns: number } | null {
  let cellId: string | null = null
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.children.includes(textNodeId)) {
      cellId = candidate.id
      break
    }
  }
  if (!cellId) return null
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.board?.kind === 'table' && candidate.children.includes(cellId)) {
      const index = candidate.children.indexOf(cellId)
      const rows = Math.max(1, candidate.board.rows || 3)
      const columns = Math.max(1, candidate.board.columns || 3)
      return { tableId: candidate.id, cellId, index, rows, columns }
    }
  }
  return null
}

function editableTableCellTextId(
  doc: DesignDocument,
  cellId: string | undefined,
  parents: ReadonlyMap<string, string>,
): string | null {
  if (!cellId) return null
  const cellNode = doc.nodes[cellId]
  if (!cellNode || cellNode.locked || isEffectivelyLocked(doc, cellId, parents)) return null
  return cellNode.children.find(cid => {
    const child = doc.nodes[cid]
    return child?.kind === 'text' && !child.locked
  }) ?? null
}

/** Step to the adjacent FigJam table cell in row-major order (#3170).
 * Skips locked cells/text and appends a new row on Tab past the last editable cell when within limits. */
export function stepTableCellTextId(
  editor: Editor,
  textNodeId: string,
  delta: 1 | -1,
  locale: BoardLocale = 'zh-CN',
): string | null {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return null
  const doc = editor.state.doc
  const ctx = findTableCellContext(doc, textNodeId)
  if (!ctx) return null
  const table = doc.nodes[ctx.tableId]
  if (!table || table.board?.kind !== 'table') return null
  const parents = editor.parentMap()
  if (isProtectedPage(doc, editor.state.page) || isNodeOnProtectedPage(doc, ctx.tableId, parents)) return null
  for (let nextIndex = ctx.index + delta; nextIndex >= 0 && nextIndex < table.children.length; nextIndex += delta) {
    const found = editableTableCellTextId(doc, table.children[nextIndex], parents)
    if (found) return found
  }
  if (delta === 1 && ctx.rows < TABLE_MAX_ROWS && (ctx.rows + 1) * ctx.columns <= TABLE_MAX_CELLS) {
    if (isEffectivelyLocked(doc, ctx.tableId, parents)) return null
    const appendIndex = table.children.length
    resizeTable(editor, ctx.tableId, ctx.rows + 1, ctx.columns, locale)
    const updated = editor.state.doc.nodes[ctx.tableId]
    if (!updated || updated.children.length <= appendIndex) return null
    return editableTableCellTextId(editor.state.doc, updated.children[appendIndex], editor.parentMap())
  }
  return null
}

export function resizeBoardObjects(source: ReturnType<typeof boardObjects>, box: Bounds, locale: BoardLocale = 'zh-CN') {
  const result = {...source,nodes:structuredClone(source.nodes)},
    root = result.nodes.find((n) => n.id === result.root)!
  const rawKind = root.board?.kind
  const toolKind: BoardTool = rawKind && Object.hasOwn(boardToolNames, rawKind) ? rawKind as BoardTool : 'sticky'
  const [defaultW, defaultH] = boardToolDefaultSize(toolKind)
  const safeBox: Bounds = {
    x: finiteOr(box.x, finiteOr(root.transform[4], 0)),
    y: finiteOr(box.y, finiteOr(root.transform[5], 0)),
    width: Math.max(40, finiteOr(box.width, finiteOr(root.width, defaultW))),
    height: Math.max(40, finiteOr(box.height, finiteOr(root.height, defaultH))),
  }
  const oldWidth = Number.isFinite(root.width) && root.width > 0 ? root.width : 0
  const oldHeight = Number.isFinite(root.height) && root.height > 0 ? root.height : 0
  if (root.board?.kind === 'sites-responsive-set') {
    root.transform = [1, 0, 0, 1, safeBox.x, safeBox.y]
    return result
  }
  if (root.board?.kind === 'table') {
    const dims = tableGridDimensionsForBox(safeBox)
    const rebuilt = boardObjects('table', safeBox, locale, dims)
    const rebuiltRoot = rebuilt.nodes.find(n => n.id === rebuilt.root)!
    rebuiltRoot.id = root.id
    rebuilt.root = root.id
    return rebuilt
  }
  root.transform = [1, 0, 0, 1, safeBox.x, safeBox.y]
  root.width = safeBox.width
  root.height = safeBox.height
  if (root.board?.kind === 'code-block') {
    const textNode = result.nodes.find(n => n.kind === 'text')
    if (textNode) {
      const minH = codeBlockHeightForText(textNode.text, root.width, textNode.fontSize || 16, textNode.textStyle?.lineHeight ?? 1.4)
      root.height = Math.max(root.height, minH)
      root.clip = false
      textNode.transform = [1, 0, 0, 1, CODE_BLOCK_PADDING, CODE_BLOCK_PADDING]
      textNode.width = Math.max(16, root.width - CODE_BLOCK_PADDING * 2)
      textNode.height = Math.max(24, root.height - CODE_BLOCK_PADDING * 2)
      textNode.constraints = { horizontal: 'stretch', vertical: 'stretch', referenceWidth: root.width, referenceHeight: root.height }
    }
    return result
  }
  const [insetX, insetY] = tableCellInsets(root.width, root.height)
  const sx = oldWidth > 0 ? root.width / oldWidth : 1,
    sy = oldHeight > 0 ? root.height / oldHeight : 1
  for (const n of result.nodes) {
    if (n.id === root.id) continue
    if (n.kind === 'text') {
      n.transform = [1, 0, 0, 1, insetX, insetY]
      n.width = Math.max(16, root.width - insetX * 2)
      n.height = Math.max(20, root.height - insetY * 2)
      if (n.constraints) {
        n.constraints = { ...n.constraints, referenceWidth: root.width, referenceHeight: root.height }
      }
      continue
    }
    const tx = finiteOr(n.transform[4], 0)
    const ty = finiteOr(n.transform[5], 0)
    const nw = finiteOr(n.width, root.width)
    const nh = finiteOr(n.height, root.height)
    n.transform[4] = oldWidth > 0 ? tx * sx : 0
    n.transform[5] = oldHeight > 0 ? ty * sy : 0
    n.width = Math.max(1, oldWidth > 0 ? nw * sx : root.width)
    n.height = Math.max(1, oldHeight > 0 ? nh * sy : root.height)
    if (n.constraints) {
      const prevRefW = n.constraints.referenceWidth
      const prevRefH = n.constraints.referenceHeight
      const refW = typeof prevRefW === 'number' && Number.isFinite(prevRefW) && prevRefW > 0 ? prevRefW : (oldWidth > 0 ? oldWidth : root.width)
      const refH = typeof prevRefH === 'number' && Number.isFinite(prevRefH) && prevRefH > 0 ? prevRefH : (oldHeight > 0 ? oldHeight : root.height)
      n.constraints.referenceWidth = oldWidth > 0 ? refW * sx : root.width
      n.constraints.referenceHeight = oldHeight > 0 ? refH * sy : root.height
    }
  }
  return result
}

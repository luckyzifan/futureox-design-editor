import {codeFontResource} from './tool-activation'
import {allParents} from './geometry'
import {
  node,
  paint,
  stroke,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  type DesignNode,
  type DesignDocument,
  type Bounds,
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
export function boardToolLabel(tool: BoardTool, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  return locale === 'en' ? boardToolNamesEn[tool] : boardToolNames[tool]
}
function label(text: string, width: number, height: number, size = 20) {
  const n = node('text', 16, 16, Math.max(1, width - 32), Math.max(1, height - 32))
  n.text = text
  n.fontSize = size
  n.textStyle = { ...defaultTextStyle(), wrap: true }
  n.fills = [paint('#242424')]
  n.strokes = []
  return n
}
function cell(row: number, column: number, width: number, height: number, locale: 'zh-CN' | 'en' = 'zh-CN') {
  const frame = node('frame', 0, 0, width, height),
    text = label('', width, height, 16)
  frame.name = locale === 'en' ? `Cell ${row + 1},${column + 1}` : `单元格 ${row + 1},${column + 1}`
  frame.fills = [paint('#ffffff')]
  frame.strokes = [stroke('#d4d4d4', 1)]
  frame.children = [text.id]
  frame.sizing = { ...defaultSizing(), width: 'fill' }
  text.constraints = {
    horizontal: 'stretch',
    vertical: 'stretch',
    referenceWidth: width,
    referenceHeight: height,
  }
  return [frame, text]
}
/** Whiteboard tools author ordinary editable shapes/text, rendered by the same Rust kernel. */
export function boardObjects(tool: BoardTool, box: Bounds, locale: 'zh-CN' | 'en' = 'zh-CN'): { root: string; nodes: DesignNode[];fonts?:DesignDocument['fonts'] } {
  const { x, y } = box,
    width = Math.max(40, box.width),
    height = Math.max(40, box.height)
  const root = node('frame', x, y, width, height),
    nodes = [root]
  root.clip = false
  root.board = { kind: tool }
  root.name = boardToolLabel(tool, locale)
  if (tool === 'table') {
    root.board = { kind: tool, rows: 3, columns: 3 }
    root.fills = []
    root.layout = { ...defaultLayout(), mode: 'grid', columns: 3, gap: 0, lineGap: 0, padding: [0, 0, 0, 0] }
    for (let row = 0; row < 3; row++)
      for (let col = 0; col < 3; col++) {
        const children = cell(row, col, width / 3, height / 3, locale)
        root.children.push(children[0].id)
        nodes.push(...children)
      }
  } else if (tool === 'sites-responsive-set') {
    root.fills = []
    root.width = 1280 + 768 + 390 + 96
    root.height = 800
    root.layout = { ...defaultLayout(), mode: 'horizontal', gap: 48, padding: [0, 0, 0, 0] }
    for (const [name, w] of (locale === 'en'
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
        ? (locale === 'en' ? 'Write a note' : '写下想法')
        : (locale === 'en' ? '// Write code here' : '// 在这里编写代码'),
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
    const font=codeFontResource();root.board={kind:tool,language:'javascript'};root.clip=true
    const text=nodes.find(n=>n.kind==='text')!;text.textStyle={...defaultTextStyle(),fontId:font.id,fallbacks:['default'],wrap:true}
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
/** The next FigJam sticky sits immediately to the right of its sibling. */
export function nextStickyNoteBounds(root: DesignNode): Bounds {
  return {
    x: root.transform[4] + root.width + stickyNoteNextGap,
    y: root.transform[5],
    width: stickyNoteDefaultSize.width,
    height: stickyNoteDefaultSize.height,
  }
}
/** FigJam/whiteboard keyboard context in Figma Design: a board tool is
 * armed or the selection is (inside) a board object. Plain design layers and
 * the design tools leave `S` bound to Slice. */
export function boardShortcutContext(tool: string, selection: readonly string[], doc: DesignDocument): boolean {
  if (Object.hasOwn(boardToolNames, tool) || tool === 'washi-tape') return true
  if (!selection.length) return false
  const parents = allParents(doc)
  return selection.every((id) => {
    for (let at: string | undefined = id; at; at = parents.get(at)) {
      const node = doc.nodes[at]
      if (!node) return false
      if (node.board) return true
    }
    return false
  })
}
export function resizeTable(editor: Editor, id: string, rows: number, columns: number, locale: 'zh-CN' | 'en' = 'zh-CN') {
  if (
    !Number.isInteger(rows) ||
    !Number.isInteger(columns) ||
    rows < 1 ||
    columns < 1 ||
    rows > 50 ||
    columns > 30 ||
    rows * columns > 600
  )
    throw new Error(locale === 'en' ? 'Tables support at most 50 rows, 30 columns, and 600 cells.' : '表格最多50行、30列、600个单元格')
  editor.change(
    '修改表格行列',
    (doc) => {
      const root = doc.nodes[id],
        oldRows = root.board?.rows || 3,
        oldCols = root.board?.columns || 3,
        children = [...root.children],
        next: string[] = []
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < columns; c++) {
          if (r < oldRows && c < oldCols) next.push(children[r * oldCols + c])
          else {
            const added = cell(r, c, root.width / columns, root.height / rows, locale)
            for (const n of added) doc.nodes[n.id] = n
            next.push(added[0].id)
          }
        }
      const remove = (id: string) => {
        doc.nodes[id]?.children.forEach(remove)
        delete doc.nodes[id]
      }
      children.filter((id) => !next.includes(id)).forEach(remove)
      root.children = next
      root.board = { kind: 'table', rows, columns }
      root.layout = { ...defaultLayout(), ...root.layout, mode: 'grid', columns }
      for (const id of next) {
        doc.nodes[id].width = root.width / columns
        doc.nodes[id].height = root.height / rows
      }
    },
    [id],
  )
}

export function resizeBoardObjects(source: ReturnType<typeof boardObjects>, box: Bounds) {
  const result = {...source,nodes:structuredClone(source.nodes)},
    root = result.nodes.find((n) => n.id === result.root)!,
    oldWidth = root.width,
    oldHeight = root.height
  if (root.board?.kind === 'sites-responsive-set') {
    root.transform = [1, 0, 0, 1, box.x, box.y]
    return result
  }
  root.transform = [1, 0, 0, 1, box.x, box.y]
  root.width = Math.max(40, box.width)
  root.height = Math.max(40, box.height)
  const sx = root.width / oldWidth,
    sy = root.height / oldHeight
  for (const n of result.nodes) {
    if (n.id === root.id) continue
    n.transform[4] *= sx
    n.transform[5] *= sy
    n.width = Math.max(1, n.width * sx)
    n.height = Math.max(1, n.height * sy)
    if (n.constraints) {
      n.constraints.referenceWidth = (n.constraints.referenceWidth || oldWidth) * sx
      n.constraints.referenceHeight = (n.constraints.referenceHeight || oldHeight) * sy
    }
  }
  return result
}

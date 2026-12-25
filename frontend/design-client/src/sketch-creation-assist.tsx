import { canvasDropFrame } from './canvas-drop'
import { rebaseMatrix } from './canvas-rebase'
import type { Drag } from './canvas-types'
import { matrixString, worldMatrix } from './geometry'
import type { UiMode } from './interface-preference'
import type { DesignDocument, DesignNode, Point } from './model'

const SKETCH_CREATION_HOVER_TOOLS = new Set(['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'frame', 'graphic', 'section', 'text', 'slice', 'hotspot'])
export function isSketchCreationHoverTool(tool: string) {
  return SKETCH_CREATION_HOVER_TOOLS.has(tool)
}

function sketchTargetParent(doc: DesignDocument, page: string, tool: string, drag: Drag | null, shapePreview: DesignNode | null, cursor: Point | null, space: boolean, textEdit: boolean) {
  if (space || textEdit) return null
  let point: Point | undefined
  const createDrag = drag?.kind === 'create' ? drag : undefined
  if (shapePreview && createDrag && !createDrag.creationClick) {
    const drawn = ['rectangle', 'ellipse', 'polygon', 'star', 'line', 'arrow', 'slice'].includes(createDrag.creationTool ?? '')
    point = drawn ? createDrag.start : {
      x: shapePreview.transform[4] + shapePreview.width / 2,
      y: shapePreview.transform[5] + shapePreview.height / 2,
    }
  } else if (!createDrag && cursor && isSketchCreationHoverTool(tool)) {
    point = cursor
  }
  if (!point) return null
  const parentId = canvasDropFrame(doc, page, [], point, false, undefined, tool === 'text' ? { allowOversize: true } : undefined)
  const parent = parentId ? doc.nodes[parentId] : undefined
  if (!parentId || !parent) return null
  return { id: parentId, matrix: worldMatrix(doc, parentId), width: parent.width, height: parent.height }
}

/** Sketch creation assist overlays: the highlighted target parent Frame plus
 * the F-tool's dashed preview of the last top-level Frame size. */
export function SketchCreationAssist({
  uiMode, doc, page, tool, drag, shapePreview, cursor, space, textEdit, lastFrame, hidePanChrome, selectionColor, zoom, origin,
}: {
  uiMode: UiMode
  doc: DesignDocument
  page: string
  tool: string
  drag: Drag | null
  shapePreview: DesignNode | null
  cursor: Point | null
  space: boolean
  textEdit: boolean
  lastFrame: { width: number; height: number } | undefined
  hidePanChrome: boolean
  selectionColor: string
  zoom: number
  origin?: Point
}) {
  if (hidePanChrome || uiMode !== 'sketch') return null
  const ox = origin?.x ?? 0, oy = origin?.y ?? 0
  const parent = sketchTargetParent(doc, page, tool, drag, shapePreview, cursor, space, textEdit)
  const lastSize = tool === 'frame' && !drag && !space && !textEdit && cursor && lastFrame ? { ...cursor, ...lastFrame } : null
  if (!parent && !lastSize) return null
  return <>
    {parent && <rect data-testid="sketch-target-parent" data-node-id={parent.id} data-frame-id={parent.id}
      x={0} y={0} width={parent.width} height={parent.height}
      transform={matrixString(rebaseMatrix(parent.matrix, ox, oy))}
      fill={selectionColor} fillOpacity={0.06} stroke={selectionColor} strokeWidth={1}
      strokeDasharray={`${4 / zoom} ${3 / zoom}`} vectorEffect="non-scaling-stroke" pointerEvents="none" />}
    {lastSize && <rect data-testid="sketch-frame-size-preview"
      x={lastSize.x - ox} y={lastSize.y - oy} width={lastSize.width} height={lastSize.height}
      fill="none" stroke={selectionColor} strokeWidth={1}
      strokeDasharray={`${4 / zoom} ${3 / zoom}`} vectorEffect="non-scaling-stroke" pointerEvents="none" />}
  </>
}

import type { DesignDocument, Point } from './model'
import type { MessagePresentation } from './operation-status-messages'
import type { PencilSettings } from './freehand'

export type Tool =
  | import('./board-tools').BoardTool
  | 'text-path' | 'offset-path' | 'multiselect' | 'paint-bucket' | 'comments' | 'annotate'
  | 'measure' | 'vector-lasso' | 'bend' | 'cut' | 'eraser' | 'eyedropper' | 'hotspot' | 'shape-builder'
  | 'slice'
  | 'select'
  | 'marquee'
  | 'scale'
  | 'hand'
  | 'zoom'
  | 'frame'
  | 'graphic'
  | 'section'
  | 'rectangle'
  | 'ellipse'
  | 'polygon'
  | 'star'
  | 'line'
  | 'arrow'
  | 'pen'
  | 'pencil'
  | 'brush' | 'marker' | 'washi-tape'
  | 'vector'
  | 'width'
  | 'text'
  | 'eraser'
  | 'eyedropper'
  | 'bucket'
  | 'measure'
  | 'slice'
  | 'crop'
  | 'comment'
export type View = { x: number; y: number; zoom: number }
export type PickSnapshot = { document: DesignDocument; pageId: string }
export type EditorState = {
  commentSelection?: string
  commentDraft?: { position: Point; nodeId?: string; pageId?: string; kind: 'comment' | 'annotation' }
  doc: DesignDocument
  page: string
  selection: string[]
  alignmentReference?: string
  hover: string | null
  sketchColorHover?: readonly string[]
  sketchPointSnap?: 0 | 1 | 0.5 | 0.25
  sketchFadeEdit?: { id: string; stop: number }
  hoverSource: 'canvas' | 'layers' | null
  tool: Tool
  view: View
  scrollWheelZoom: boolean
  checkerboard: boolean
  grid: boolean
  snap: boolean
  snapPixels: boolean
  pixelGrid: boolean
  rulers?: boolean
  outlines?: boolean
  outlineHiddenLayers?: boolean
  outlineObjectBounds?: boolean
  sketchWire?: boolean
  frameCrop?: string | null
  sketchSmartLayoutPaused?: boolean
  showAuthoredLayout?: boolean
  showOverview?: boolean
  pixelPreview: 0 | 1 | 2
  lastPixelPreview: 1 | 2
  message: string
  /** Monotonic non-document counter so repeated identical notices re-key their toast. */
  messageSerial: number
  messagePresentation?: MessagePresentation
  busy: boolean
  widthStroke: number
  pencil: PencilSettings
  brush: PencilSettings
  /** Active paint bucket color; eyedropper samples here when no layer is selected. */
  bucket: { color: string }
  marker: PencilSettings
  'washi-tape': PencilSettings
  renamingLayer: string | null
  editingVertices?: string[]
  editingVertex: string | null
  editingHandle?: { nodeId: string; edgeId: string; control: 'c1' | 'c2' } | null
  vectorEditLatched?: boolean
  version: number
}

export type CanvasMoveIntent = {
  ids: string[]
  point: Point
  force: boolean
  preserveParent: boolean
  allowOversize?: boolean; startPoint?: Point; ignoreAutoLayout?: boolean
}

/** Internal audit receipt, not replay authorization. The normalized document is
 * borrowed under the editor's immutable-snapshot contract; callers must not mutate it. */
export type CommittedEditReceipt = Readonly<{
  document: DesignDocument; documentId: string; session: number; revision: number; pageId: string
  selection: readonly string[]; canUndo: boolean; canRedo: boolean
}>

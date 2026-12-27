import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { utilityAction, runUtilityAction, ActionSource, CanvasAction, ActionReason, type UtilityAction } from './canvas-utility-action'
import { boardObjects, boardToolDefaultSize, boardToolLabel, resizeBoardObjects, boardToolNames, type BoardTool } from './board-tools'
import { canRemoveSketchScissorsSegment, removeSketchScissorsSegment } from './sketch-path-commands'
import { reviewPoint } from './review-geometry'
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Editor, Tool } from './engine'
import { useFigmaDevMode } from './figma-dev-mode'
import { changeComment, changeMeasure } from './editor-mutation-policy'
import { type Point, type Matrix, type DesignNode, type DesignDocument, type ConnectorEndpoint, paint, node, stroke, uid } from './model'
import { addDevMeasure, readDevMeasures, removeDevMeasure, snapDevMeasurePoint, type DevMeasure } from './dev-measures'
import { apply, authoredContours, inverse, multiply, worldMatrix, allParents, scene } from './geometry'
import { booleanContours, type BooleanOp } from './vector'
import { applyEditableNetwork, editableNetwork, editablePointNetwork, materializeEditableNetwork } from './editable-network'
import { interactivePath } from './selection-hierarchy'
import {
  entryBoundsOutline,
  entryClipConstraints,
  entryOutline,
  outlineIntersectsConstraints,
  polygonConstraint,
  type SelectionConstraint,
} from './selection-region'
import {
  vector_tool_json,
  vector_fill_region_json,
  vector_translate_json,
  VertexDrag,
} from './generated/design-kernel/design_kernel'
import { commitPendingEdits } from './pending-edits'
import { creationToolStaysArmed } from './shape-creation'
import { ERASER_SCREEN_PX, applyEraserEdits, createEraserPlanCache, eraserPreviewPatches, planVectorEraser, type EraserEdit, type EraserPlanCache } from './vector-eraser'
import { PEN_BLUE } from './pen-geometry'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { findScissorsAnchor } from './vector-editing-depth'
import { replaceVectorPaths } from './figma-vector-menu'
import { isSingleContinuousTextPath } from './typography-advanced'
import { offsetBakeCreatesLayerPreferred } from './offset-path-copy-preference'
import { linkTextPathToSource, resolveLinkedTextPath } from './text-path-link'
import { editableOwnsKeyboard, isCompositionKey, modalOwnsKeyboard } from './modal-keyboard'

export const utilityToolNames: Partial<Record<Tool, string>> = {
  multiselect: '多选',
  'text-path': '路径文本',
  'offset-path': '偏移路径',
  'paint-bucket': '油漆桶',
  'shape-builder': '形状构建器',
  comments: '评论',
  annotate: '标注',
  measure: '测量',
  'vector-lasso': '套索',
  bend: '弯折',
  cut: '裁切路径',
  eraser: '橡皮',
  eyedropper: '吸管',
}
export function vectorTool(
  node: DesignNode,
  action: 'nearest' | 'bend' | 'cut',
  point: Point,
  extra: Record<string, unknown> = {},
) {
  return JSON.parse(
    vector_tool_json(JSON.stringify({ network: editablePointNetwork(node, false), action, point, ...extra })),
  ) as { network: NonNullable<DesignNode['network']>; edge: string; parameter: number; distance: number }
}
export {pickSelectionColor as sampleScreenColor} from './canvas-color-picker'
import {pickSelectionColor as sampleScreenColor,hasCanvasColorPicker} from './canvas-color-picker'
type Gesture = {
  action: UtilityAction
  rejectedTargets: number
  selectionBefore: string[]
  verticesBefore: string[]
  pointer: number
  session: number
  page: string
  tool: Tool
  start: Point
  points: Point[]
  node?: DesignNode
  local?: Point
  edge?: string
  parameter?: number
  moved?: boolean
  erased: Set<string>
  eraserSource?: DesignDocument
  eraserPlan?: EraserPlanCache
  eraserEdits?: EraserEdit[]
  scale: number
  origin: Point
  board?: ReturnType<typeof boardObjects>
  preview?: ReturnType<typeof boardObjects>
}
export const CONNECTOR_SNAP_SCREEN_PX = 12
export const CONNECTOR_SIDE_PORTS = [
  { side: 'top', anchor: { x: 0.5, y: 0 } },
  { side: 'right', anchor: { x: 1, y: 0.5 } },
  { side: 'bottom', anchor: { x: 0.5, y: 1 } },
  { side: 'left', anchor: { x: 0, y: 0.5 } },
] as const

export function connectorEndpointForLocalPoint(
  n: Pick<DesignNode, 'id' | 'width' | 'height'>,
  local: Point,
  p: Point,
): ConnectorEndpoint {
  if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) return { point: p }
  const x = n.width > 0 ? Math.max(0, Math.min(1, local.x / n.width)) : 0.5
  const y = n.height > 0 ? Math.max(0, Math.min(1, local.y / n.height)) : 0.5
  if (n.width <= 0 && n.height <= 0) {
    return { point: p, nodeId: n.id, anchor: { x: 0.5, y: 0.5 } }
  }
  if (n.height <= 0) {
    return { point: p, nodeId: n.id, anchor: { x, y: 0.5 } }
  }
  if (n.width <= 0) {
    return { point: p, nodeId: n.id, anchor: { x: 0.5, y } }
  }
  const dxOut = local.x < 0 ? -local.x : local.x > n.width ? local.x - n.width : 0
  const dyOut = local.y < 0 ? -local.y : local.y > n.height ? local.y - n.height : 0
  const edge =
    dxOut > 0 || dyOut > 0
      ? dxOut >= dyOut
        ? (local.x < 0 ? 0 : 1)
        : (local.y < 0 ? 2 : 3)
      : [x, 1 - x, y, 1 - y].indexOf(Math.min(x, 1 - x, y, 1 - y))
  const snapMid = (v: number) => (Math.abs(v - 0.5) <= 0.15 ? 0.5 : v)
  return {
    point: p,
    nodeId: n.id,
    anchor: {
      x: edge === 0 ? 0 : edge === 1 ? 1 : snapMid(x),
      y: edge === 2 ? 0 : edge === 3 ? 1 : snapMid(y),
    },
  }
}

export type BoardPlacement = {
  tool: BoardTool
  created: ReturnType<typeof boardObjects>
}

export function useUtilityTools(
  editor: Editor,
  tool: Tool,
  hit: (p: Point, deep: boolean, eligible?: (node: DesignNode) => boolean) => string | null,
  displayZoom: number,
  cutMatrix?: (id: string) => Matrix | null,
  onBoardPlaced?: (placement: BoardPlacement) => void,
  onTextPlaced?: (id: string) => void,
  origin?: { x?: number; y?: number },
) {
  const ox = origin?.x ?? 0
  const oy = origin?.y ?? 0
  const { tr } = useProfessionalDialogText()
  const { uiMode, locale, sketchComments, sketchResolved, figmaComments, figmaAnnotations, figmaResolved } = useInterfacePreferences()
  const devMode = useFigmaDevMode()
  const drag = useRef<Gesture | null>(null),
    [drawing, setDrawing] = useState<{ tool: Tool; points: Point[] } | null>(null)
  const [selectedMeasure, setSelectedMeasure] = useState<string | null>(null)
  const devMeasures = readDevMeasures(editor.state.doc).filter(measure => measure.pageId === editor.state.page)
  const showMeasures = (uiMode === 'figma' && devMode) || tool === 'measure' || editor.state.tool === 'measure'
  const [preview, setPreview] = useState<ReturnType<typeof boardObjects> | null>(null)
  const [connectorSnap, setConnectorSnap] = useState<{ nodeId: string; anchor?: Point } | null>(null)
  const updateConnectorSnap = (end: ConnectorEndpoint | null) => {
    const next = end?.nodeId ? { nodeId: end.nodeId, anchor: end.anchor } : null
    setConnectorSnap((prev) => {
      if (!next) return prev ? null : prev
      if (
        prev &&
        prev.nodeId === next.nodeId &&
        prev.anchor?.x === next.anchor?.x &&
        prev.anchor?.y === next.anchor?.y
      ) {
        return prev
      }
      return next
    })
  }
  const cancel = (pointer?: number) => {
    if (typeof pointer === 'number' && drag.current?.pointer !== pointer) return
    if (drag.current) {
      editor.cancel()
      drag.current.action.cancel()
      drag.current = null
    }
    setDrawing(null)
    setPreview(null)
    setConnectorSnap(null)
  }
  useLayoutEffect(() => {
    const active=drag.current
    if (!tool.startsWith('connector-')) setConnectorSnap(null)
    if (tool !== 'measure') setSelectedMeasure(null)
    if(active && active.tool===tool && active.session===editor.sessionGeneration && active.page===editor.state.page)return
    cancel()
  }, [tool, editor.sessionGeneration, editor.state.page])
  useEffect(() => {
    if (selectedMeasure && !devMeasures.some(measure => measure.id === selectedMeasure)) setSelectedMeasure(null)
  }, [devMeasures, selectedMeasure])
  useLayoutEffect(() => {
    if (tool !== 'eyedropper' || editor.state.tool !== tool || hasCanvasColorPicker(editor)) return
    const controller = new AbortController()
    void sampleScreenColor(editor, controller.signal)
      .catch((error) => {
        if (!controller.signal.aborted && error?.name !== 'AbortError') editor.notify(String(error))
      })
    return () => controller.abort()
  }, [tool, editor])
  useEffect(() => {
    const blur = () => cancel()
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isCompositionKey(e)) return
      const blocked = editableOwnsKeyboard(e.target) || modalOwnsKeyboard(e.target)
      if (!blocked && selectedMeasure && !drag.current && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault()
        e.stopImmediatePropagation()
        const id = selectedMeasure
        setSelectedMeasure(null)
        changeMeasure(editor, '删除测量线', doc => { removeDevMeasure(doc, id) })
        return
      }
      if (!blocked && e.key === 'Escape' && selectedMeasure && !drag.current) {
        e.preventDefault()
        e.stopImmediatePropagation()
        setSelectedMeasure(null)
        return
      }
      if (!blocked && e.key === 'Escape' && drag.current) {
        e.preventDefault()
        e.stopImmediatePropagation()
        cancel()
      }
    }
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', blur)
      if (drag.current) { editor.cancel(); drag.current.action.cancel(ActionReason.sessionEnd) }
    }
  }, [editor, selectedMeasure])
  function connectorTarget(p: Point): DesignNode | null {
    const doc = editor.state.doc
    const eligible = (n: DesignNode) => !n.connector && n.kind !== 'slice'
    const directId = hit(p, true, eligible)
    const directNode = directId ? doc.nodes[directId] : undefined
    let n: DesignNode | undefined = directNode
    if (!n || n.children.length > 0) {
      const snapTol = CONNECTOR_SNAP_SCREEN_PX / Math.max(1e-6, displayZoom)
      const entries = scene(doc, editor.state.page)
      const directIndex = directNode ? entries.findIndex((entry) => entry.id === directNode.id) : -1
      let bestNode: DesignNode | undefined
      let bestDist = Infinity
      for (let i = entries.length - 1; i >= 0; i--) {
        if (directNode && i <= directIndex) break
        const entry = entries[i]
        const candidate = doc.nodes[entry.id]
        if (!candidate || !eligible(candidate) || entry.locked || candidate.locked) continue
        const b = entry.bounds
        if (
          p.x < b.x - snapTol || p.x > b.x + b.width + snapTol ||
          p.y < b.y - snapTol || p.y > b.y + b.height + snapTol
        ) continue
        const inv = inverse(entry.matrix)
        if (!inv.every(Number.isFinite)) continue
        const local = apply(inv, p)
        if (!Number.isFinite(local.x) || !Number.isFinite(local.y)) continue
        const clamped = {
          x: Math.max(0, Math.min(Math.max(0, candidate.width), local.x)),
          y: Math.max(0, Math.min(Math.max(0, candidate.height), local.y)),
        }
        const nearestWorld = apply(entry.matrix, clamped)
        const dist = Math.hypot(nearestWorld.x - p.x, nearestWorld.y - p.y)
        if (dist <= snapTol && dist + 1e-4 < bestDist) {
          bestDist = dist
          bestNode = candidate
        }
      }
      if (bestNode) n = bestNode
    }
    if (!n) return null
    const parents = allParents(doc)
    for (let at = parents.get(n.id); at && doc.nodes[at]; at = parents.get(at)) {
      const parent = doc.nodes[at]
      if (parent.board) n = parent
    }
    return n
  }
  function connectorEnd(p: Point): ConnectorEndpoint {
    const n = connectorTarget(p)
    if (!n) return { point: p }
    const local = apply(inverse(worldMatrix(editor.state.doc, n.id)), p)
    return connectorEndpointForLocalPoint(n, local, p)
  }
  function start(e: ReactPointerEvent, p: Point, zoom: number): boolean {
    // A menu action updates the editor synchronously; a pointer event can
    // arrive before React commits the new hook closure. Own the live tool.
    const tool=editor.state.tool
    if (
      !(tool in boardToolNames) &&
      ![
        'text-path',
        'offset-path',
        'paint-bucket',
        'comments',
        'annotate',
        'measure',
        'vector-lasso',
        'bend',
        'cut',
        'eraser',
        'eyedropper',
      ].includes(tool)
    )
      return false
    if (tool === 'eyedropper') return true // Async picker owns its lifecycle; no synthetic commit.
    const action = utilityAction(editor, tool === 'eraser' ? CanvasAction.eraser : tool in boardToolNames ? CanvasAction.boardCreate : tool === 'measure' ? CanvasAction.measure : tool === 'vector-lasso' ? CanvasAction.lasso : tool === 'bend' ? CanvasAction.bend : tool === 'offset-path' ? CanvasAction.offsetPath : tool === 'paint-bucket' ? CanvasAction.paintBucket : tool === 'text-path' ? CanvasAction.textPath : tool === 'comments' || tool === 'annotate' ? CanvasAction.review : CanvasAction.utility)
    if (e.button !== 0 || !e.isPrimary || drag.current || !commitPendingEdits(editor)) { action.block(ActionReason.busy); return true }
    const pointerWorld = p
    if (tool === 'measure') {
      p = snapDevMeasurePoint(p, scene(editor.state.doc, editor.state.page), 8 / Math.max(1e-6, zoom), editor.state.doc)
    }
    if (tool === 'comments' || tool === 'annotate') {
      const targetNodeId = hit(p, true) || undefined
      editor.set({
        commentSelection: undefined,
        commentDraft: {
          position: p,
          nodeId: targetNodeId,
          pageId: editor.state.page,
          kind: tool === 'comments' ? 'comment' : 'annotation',
        },
      })
      editor.hoverLayer(targetNodeId ?? null, 'canvas')
      action.finish(true)
      return true
    }
    const g: Gesture = {
      action, rejectedTargets: 0, selectionBefore: [...editor.state.selection], verticesBefore: [...(editor.state.editingVertices || [])],
      pointer: e.pointerId,
      session: editor.sessionGeneration,
      page: editor.state.page,
      tool,
      start: p,
      points: [p],
      erased: new Set(),
      eraserSource: tool === 'eraser' ? editor.state.doc : undefined,
      scale: zoom,
      origin: { x: e.clientX - pointerWorld.x * zoom, y: e.clientY - pointerWorld.y * zoom },
    }
    try {
      if (tool.startsWith('connector-')) {
        const root = node('vector', p.x, p.y, 1, 1)
        const fromEnd = connectorEnd(p)
        updateConnectorSnap(fromEnd)
        root.name = boardToolLabel(tool as BoardTool, locale)
        root.text = ''
        root.strokes = [{ ...stroke('#333333', 2), endMarker: 'arrow' }]
        root.connector = {
          from: fromEnd,
          to: { point: { x: p.x + 0.01, y: p.y } },
          style: tool === 'connector-straight' ? 'straight' : 'elbow',
        }
        g.board = { root: root.id, nodes: [root] }
      }
      if (!g.board && tool in boardToolNames) {
        const size = boardToolDefaultSize(tool as BoardTool)
        g.board = boardObjects(tool as BoardTool, { x: p.x, y: p.y, width: size[0], height: size[1] }, locale)
      }
      if (tool === 'text-path') {
        const selectedId = editor.state.selection.length === 1 ? editor.state.selection[0] : undefined
        const selectedNode = selectedId ? editor.state.doc.nodes[selectedId] : undefined
        const rawClickedId = hit(p, true)
        const resolveBooleanAncestor = (id: string | null): string | null => {
          if (!id) return null
          const pMap = allParents(editor.state.doc)
          let cur: string | undefined = id
          let outerBool: string | undefined
          while (cur) {
            const candidate = editor.state.doc.nodes[cur]
            if (candidate?.booleanOperation) outerBool = cur
            cur = pMap.get(cur)
          }
          return outerBool ?? id
        }
        const clickedId = resolveBooleanAncestor(rawClickedId)
        const clickedNode = clickedId ? editor.state.doc.nodes[clickedId] : undefined
        const resolvePathNetworkForNode = (sourceNode: DesignNode) => {
          if (sourceNode.booleanOperation && sourceNode.children.length > 0) {
            const op = sourceNode.booleanOperation.replace(/^compound-/, '') as BooleanOp
            if (['union', 'subtract', 'intersect', 'exclude'].includes(op)) {
              const pMap = allParents(editor.state.doc)
              const invSource = inverse(worldMatrix(editor.state.doc, sourceNode.id, pMap))
              const childInputs: Point[][][] = []
              for (const childId of sourceNode.children) {
                const child = editor.state.doc.nodes[childId]
                if (!child || !child.visible) continue
                const rel = multiply(invSource, worldMatrix(editor.state.doc, childId, pMap))
                const contours = authoredContours(child).map(loop => loop.map(pt => apply(rel, pt)))
                if (contours.length) childInputs.push(contours)
              }
              if (childInputs.length) {
                try {
                  const merged = booleanContours(childInputs, op)
                  if (merged.length) {
                    const vertices: { id: string; x: number; y: number }[] = []
                    const edges: { id: string; from: string; to: string }[] = []
                    for (const loop of merged) {
                      if (loop.length < 3) continue
                      const vs = loop.map(pt => ({ id: uid(), x: pt.x, y: pt.y }))
                      vertices.push(...vs)
                      for (let i = 0; i < vs.length; i++) {
                        edges.push({ id: uid(), from: vs[i].id, to: vs[(i + 1) % vs.length].id })
                      }
                    }
                    if (edges.length) return { vertices, edges, fillRule: 'nonzero' as const }
                  }
                } catch {
                  // Fall back to editableNetwork below if contour discretization hits limit.
                }
              }
            }
          }
          return editableNetwork(sourceNode)
        }
        const resolveValidTextPathNetwork = (sourceNode: DesignNode) => {
          try {
            const network = resolvePathNetworkForNode(sourceNode)
            return isSingleContinuousTextPath(network) ? network : null
          } catch {
            return null
          }
        }
        const rejectNonContinuousPath = () => {
          action.block(ActionReason.validation)
          editor.notify('路径文本仅支持单条连续路径，不支持分叉或多轮廓路径', { key: 'textPathRequiresContinuousPath' })
          return true
        }
        const isPathCandidate = (candidate: DesignNode | undefined): candidate is DesignNode =>
          !!candidate && !['text', 'frame', 'section', 'group', 'slice'].includes(candidate.kind)
        // #3141: If an existing text layer is selected and the user clicks a vector/shape path,
        // attach that existing text layer onto the path preserving user text instead of rejecting.
        if (selectedNode?.kind === 'text' && !selectedNode.locked && isPathCandidate(clickedNode)) {
          const network = resolveValidTextPathNetwork(clickedNode)
          if (!network) return rejectNonContinuousPath()
          const parents = allParents(editor.state.doc)
          const rawTextParent = parents.get(selectedNode.id)
          const textParent = rawTextParent && editor.state.doc.nodes[rawTextParent] ? rawTextParent : undefined
          const resolved = resolveLinkedTextPath(editor.state.doc, clickedNode, parents, textParent, network)
          if (!resolved) return rejectNonContinuousPath()
          const result = editor.change(
            '附加路径文本',
            (draft) => {
              if (draft.schemaVersion < 10) draft.schemaVersion = 10
              const target = draft.nodes[selectedNode.id]
              if (!target) return
              target.transform = resolved.transform
              target.width = resolved.width
              target.height = resolved.height
              target.textPath = { network: resolved.network, offset: 0, normal: 0, reverse: false }
              linkTextPathToSource(target, clickedNode.id)
            },
            [selectedNode.id],
          )
          if (result?.status === 'committed') {
            editor.set({ tool: 'select' })
            action.finish()
          }
          return true
        }
        const source = isPathCandidate(selectedNode) ? selectedNode : clickedNode
        if (!isPathCandidate(source)) {
          action.block(ActionReason.noTarget)
          editor.notify(locale === 'en' ? 'Select a continuous path first' : '请先选择一条连续路径')
          return true
        }
        const sourceNetwork = resolveValidTextPathNetwork(source)
        if (!sourceNetwork) return rejectNonContinuousPath()
        const parents = allParents(editor.state.doc)
        const sourceParent = parents.get(source.id)
        const parentNode = sourceParent ? editor.state.doc.nodes[sourceParent] : undefined
        const insertIntoParent =
          !!parentNode &&
          !parentNode.locked &&
          !parentNode.instance &&
          !parentNode.instanceOrigin &&
          ['frame', 'group', 'section'].includes(parentNode.kind)
        const resolved = resolveLinkedTextPath(
          editor.state.doc,
          source,
          parents,
          insertIntoParent ? sourceParent : undefined,
          sourceNetwork,
        )
        if (!resolved) return rejectNonContinuousPath()
        const text = node('text', 0, 0, resolved.width, resolved.height)
        text.name = locale === 'en' ? 'Text on Path' : '路径文本'
        text.transform = resolved.transform
        text.text = locale === 'en' ? 'Type on path' : '沿路径输入文字'
        text.fontSize = 20
        // #3144: In Figma mode, new text on path inherits the source vector's fills and effects.
        const figmaMode = interfacePreference.getSnapshot().uiMode === 'figma'
        const inheritedFills = figmaMode && source.fills.some(f => f.visible)
          ? structuredClone(source.fills)
          : [paint('#242424')]
        text.fills = inheritedFills
        if (figmaMode && source.effects.length) {
          text.effects = structuredClone(source.effects)
        }
        text.textPath = { network: resolved.network, offset: 0, normal: 0, reverse: false }
        linkTextPathToSource(text, source.id)
        const result = editor.change(
          '创建路径文本',
          (doc) => {
            if (doc.schemaVersion < 10) doc.schemaVersion = 10
            doc.nodes[text.id] = text
            const list =
              insertIntoParent && sourceParent && doc.nodes[sourceParent]
                ? doc.nodes[sourceParent].children
                : doc.pages.find((pg) => pg.id === editor.state.page)!.children
            const at = list.indexOf(source.id)
            if (at >= 0) list.splice(at + 1, 0, text.id)
            else list.push(text.id)
          },
          [text.id],
        )
        if (result?.status === 'committed') {
          editor.set({ tool: 'select' })
          action.finish()
          // New path text is selected by the commit; open its inline field so the
          // first keystroke types instead of firing a single-key canvas shortcut.
          onTextPlaced?.(text.id)
        }
        return true
      }
      if (tool === 'paint-bucket') {
        const id = editor.state.selection.length === 1 ? editor.state.selection[0] : hit(p, true),
          n = id && editor.state.doc.nodes[id]
        if (!n || n.locked || ['frame', 'section', 'group', 'text', 'slice'].includes(n.kind)) {
          action.block(ActionReason.noTarget)
          editor.notify('请先选择矢量，再点击封闭区域')
          return true
        }
        const local = apply(inverse(worldMatrix(editor.state.doc, n.id)), p)
        const network = JSON.parse(
          vector_fill_region_json(
            JSON.stringify(editableNetwork(n)),
            local.x,
            local.y,
            n.fills.some((p) => p.visible),
          ),
        )
        editor.update(
          [n.id],
          (target) => {
            Object.assign(target, materializeEditableNetwork(n, network), {
              arc: undefined,
              cornerRadius: undefined,
            })
            if (!target.fills.some((p) => p.visible)) target.fills.push(paint(editor.state.pencil.color))
          },
          '切换矢量区域填充',
        )
        action.finish()
        return true
      }
      if (tool === 'bend' || tool === 'cut' || tool === 'offset-path') {
        if (tool === 'cut' && uiMode === 'figma' && cutMatrix) {
          const anchor = findScissorsAnchor(editor, p, zoom, cutMatrix)
          if (anchor) {
            if (replaceVectorPaths(editor, anchor.node, anchor.paths, '裁切路径', anchor.paths.length === 1)) action.finish()
            else action.block(ActionReason.validation)
            return true
          }
        }
        // A selected vector owns bend/cut even when a frame background sits
        // under the pointer; only fall back to a fresh hit for an empty or
        // non-editable selection.
        const chosen = editor.state.selection.length === 1 ? editor.state.doc.nodes[editor.state.selection[0]] : undefined
        const editable = chosen && !['frame', 'group', 'section', 'text', 'slice'].includes(chosen.kind) &&
          (!!chosen.network || !!chosen.vectorGeometry || ['vector', 'line', 'rectangle', 'ellipse', 'polygon', 'star'].includes(chosen.kind))
          ? chosen : undefined
        const id = editable?.id ?? hit(p, true, item => !['frame', 'group', 'section', 'text', 'slice'].includes(item.kind)),
          n = id && editor.state.doc.nodes[id]
        if (!n || n.locked || ['frame', 'group', 'section', 'text', 'slice'].includes(n.kind)) {
          action.block(ActionReason.noTarget)
          editor.notify('请在可编辑矢量线段上操作')
          return true
        }
        const matrix = worldMatrix(editor.state.doc, n.id)
        const local = apply(inverse(matrix), p),
          pick = vectorTool(n, 'nearest', local)
        const localScale = ((Math.hypot(matrix[0], matrix[1]) + Math.hypot(matrix[2], matrix[3])) / 2) || 1
        if (tool !== 'offset-path' && pick.distance * localScale > 8 / displayZoom) {
          action.block(ActionReason.noTarget)
          editor.notify('请靠近路径线段')
          return true
        }
        if (tool === 'cut') {
          if (uiMode === 'sketch') {
            // A scissors click owns the shape it hits: select it first so the
            // single-selection guard can admit the cut instead of silently
            // doing nothing on an unselected hit (#5833).
            if (editor.state.selection.length !== 1 || editor.state.selection[0] !== n.id) editor.select([n.id])
            if (canRemoveSketchScissorsSegment(editor, n) &&
                removeSketchScissorsSegment(editor, n, pick.edge, locale === 'en' ? 'Path' : '路径')) action.finish()
            else action.block(ActionReason.validation)
            return true
          }
          const out = vectorTool(n, 'cut', local, {
            edge: pick.edge,
            parameter: pick.parameter,
            nonce: uid(),
          })
          editor.select([n.id])
          editor.update(
            [n.id],
            target => applyEditableNetwork(target, out.network),
            '裁切路径',
          )
          action.finish()
          return true
        }
        Object.assign(g, { node: structuredClone(n), local, edge: pick.edge, parameter: pick.parameter })
        editor.select([n.id])
      }
      if (tool !== 'measure') editor.begin(utilityToolNames[tool] || '画布操作')
      drag.current = g
      setDrawing({ tool, points: [p] })
      if (tool !== 'bend' && tool !== 'offset-path') move(e, p)
      return true
    } catch (error) {
      action.cancel(ActionReason.validation)
      cancel()
      editor.notify(String(error))
      return true
    }
  }
  function move(e: ReactPointerEvent, p: Point): boolean {
    const g = drag.current
    if (!g) {
      if (editor.state.tool.startsWith('connector-')) {
        updateConnectorSnap(connectorEnd(p))
      }
      return false
    }
    if (g.pointer !== e.pointerId || g.session !== editor.sessionGeneration || g.page !== editor.state.page)
      return true
    g.action.sample()
    p = { x: (e.clientX - g.origin.x) / g.scale, y: (e.clientY - g.origin.y) / g.scale }
    if (g.tool === 'measure') {
      p = snapDevMeasurePoint(p, scene(editor.state.doc, editor.state.page), 8 / Math.max(1e-6, g.scale), editor.state.doc)
    }
    try {
      if (g.points.length >= 10000) throw new Error('手势超过10000个采样点，请分段操作')
      if (g.board?.nodes[0].connector) {
        if (Math.hypot(p.x - g.start.x, p.y - g.start.y) * g.scale >= 3) g.moved = true
        const toEnd = connectorEnd(p)
        g.preview = structuredClone(g.board)
        g.preview.nodes[0].connector!.to = toEnd
        updateConnectorSnap(toEnd)
        setPreview(g.preview)
      } else if (g.board) {
        const moved = Math.hypot(p.x - g.start.x, p.y - g.start.y) * g.scale >= 3
        g.preview = moved
          ? resizeBoardObjects(g.board, {
              x: Math.min(p.x, g.start.x),
              y: Math.min(p.y, g.start.y),
              width: Math.abs(p.x - g.start.x),
              height: Math.abs(p.y - g.start.y),
            }, locale)
          : g.board
        setPreview(g.preview)
      }
      if (g.tool === 'offset-path' && g.node) {
        const dx = p.x - g.start.x
        if (!g.moved && Math.abs(dx) <= 1e-6) return true
        g.moved = true
        if(!editor.preview({ [g.node.id]: { pathOffset: (g.node.pathOffset || 0) + dx } })){
          // A failed final sample must not commit a previous intermediate
          // offset, nor leave later samples outside the undo transaction.
          cancel();return true
        }
      } else if (g.tool === 'bend' && g.node && g.local) {
        const local = apply(inverse(worldMatrix(editor.state.doc, g.node.id)), p)
        const dx = local.x - g.local.x, dy = local.y - g.local.y
        // Wait for non-zero drag displacement before materializing parametric
        // shapes so a motionless Bend click never destroys arc/cornerRadius (#4968).
        if (!g.moved && Math.hypot(dx, dy) <= 1e-6) return true
        g.moved = true
        const out = vectorTool(g.node, 'bend', g.local, {
          edge: g.edge,
          parameter: g.parameter,
          delta: { x: dx, y: dy },
        })
        editor.preview({
          [g.node.id]: {
            ...materializeEditableNetwork(g.node, out.network),
            arc: undefined,
            cornerRadius: undefined,
          },
        })
      } else if (g.tool === 'eraser' && g.eraserSource) {
        const last = g.points.at(-1)
        const samples = !last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-6 ? [...g.points, p] : g.points
        const radius = ERASER_SCREEN_PX / g.scale
        g.eraserPlan ??= createEraserPlanCache(g.eraserSource, g.page, radius)
        const plan = planVectorEraser(g.eraserSource, g.page, samples, radius, g.eraserPlan)
        g.eraserEdits = plan.edits
        g.erased = new Set(plan.edits.map(edit => edit.id))
        g.rejectedTargets = plan.rejected
        if (plan.edits.length && !editor.preview(eraserPreviewPatches(plan.edits))) { cancel(); return true }
      }
      if (g.tool in boardToolNames || g.tool === 'measure' || g.tool === 'bend') g.points = [g.start, p]
      else if (
        !g.points.length ||
        Math.hypot(p.x - g.points.at(-1)!.x, p.y - g.points.at(-1)!.y) > 1 / editor.state.view.zoom
      )
        g.points.push(p)
      setDrawing({ tool: g.tool, points: [...g.points] })
      return true
    } catch (error) {
      cancel()
      editor.notify(String(error))
      return true
    }
  }
  function end(e: ReactPointerEvent, p: Point): boolean {
    const g = drag.current
    if (!g) return false
    if (g.pointer !== e.pointerId) return true
    if (g.session !== editor.sessionGeneration || g.page !== editor.state.page) {
      cancel()
      return true
    }
    move(e, p)
    if (drag.current !== g) return true
    drag.current = null
    let offsetFailed = false
    let measureFailed = false
    let measureCommitted = false
    if (g.tool === 'measure') {
      const to = g.points.at(-1)
      const from = g.start
      if (to && Math.hypot(to.x - from.x, to.y - from.y) > 1e-6) {
        const measure: DevMeasure = { id: uid(), pageId: g.page, from: { ...from }, to: { ...to } }
        const result = changeMeasure(editor, '添加测量线', doc => { addDevMeasure(doc, measure) })
        if (result.status === 'committed') { measureCommitted = true; setSelectedMeasure(measure.id) }
        else if (result.status === 'rejected') {
          measureFailed = true
          g.action.block(ActionReason.validation)
        }
      }
    }
    if (g.tool === 'offset-path' && g.moved && g.node) {
      const id = g.node.id
      const offset = editor.state.doc.nodes[id]?.pathOffset ?? 0
      editor.cancel()
      // The drag bakes exactly like the inspector's default: as a new layer
      // that keeps the original. The bake cannot duplicate masked sources, so
      // those keep the in-place bake (#5833).
      const createCopy = !(g.node.mask || g.node.maskChain) && offsetBakeCreatesLayerPreferred()
      if (!editor.bakePathOffset(id, offset, createCopy)) {
        offsetFailed = true
        g.action.block(ActionReason.validation)
      }
    } else if (g.tool === 'bend' && g.moved) editor.commit()
    else {
      editor.cancel()
      if (g.tool === 'vector-lasso' && g.points.length > 2) {
        const doc = editor.state.doc, page = editor.state.page
        const parents = allParents(doc), clipCache = new Map<string, SelectionConstraint>()
        const lasso = polygonConstraint(g.points)
        const candidates = scene(doc, page).filter(entry =>
          !entry.locked &&
          interactivePath(doc, page, entry.id, false, parents).length > 0 &&
          outlineIntersectsConstraints(
            entryOutline(doc, entry) ?? entryBoundsOutline(entry),
            [lasso, ...entryClipConstraints(doc, entry, parents, clipCache)],
          ))
        // A lasso reaches visible nested layers instead of only page roots;
        // keep the deepest visible layer rather than its selected ancestor.
        const ancestors = new Set(candidates.flatMap(entry => entry.ancestors))
        const ids = candidates.filter(entry => !ancestors.has(entry.id)).map(entry => entry.id)
        editor.select(e.shiftKey ? [...new Set([...editor.state.selection, ...ids])] : ids)
      }
      if (g.board) {
        const result = g.preview || g.board
        const conn = g.tool.startsWith('connector-') ? result.nodes[0]?.connector : undefined
        const distinctConnectorNodes = !!conn?.from.nodeId && !!conn?.to.nodeId && conn.from.nodeId !== conn.to.nodeId
        const screenDrag = Math.hypot(p.x - g.start.x, p.y - g.start.y) * g.scale
        const connectorSpan = conn ? Math.hypot(conn.to.point.x - conn.from.point.x, conn.to.point.y - conn.from.point.y) : Infinity
        const degenerateConnector = !!conn && !distinctConnectorNodes && !g.moved && screenDrag < 3 && connectorSpan < 3
        if (degenerateConnector) {
          setPreview(null)
          updateConnectorSnap(null)
        } else {
          const committed = editor.change(
            `创建${boardToolNames[g.tool as BoardTool]}`,
            (doc) => {
              if(result.fonts){for(const [id,font] of Object.entries(result.fonts)){if(doc.fonts?.[id]&&doc.fonts[id].data!==font.data)throw new Error('等宽字体标识冲突');if(!doc.fonts?.[id])(doc.fonts??={})[id]=font}}
            for (const n of result.nodes) doc.nodes[n.id] = n
              doc.pages.find((p) => p.id === editor.state.page)!.children.push(result.root)
            },
            [result.root],
          )
          if (!creationToolStaysArmed(g.tool, interfacePreference.getSnapshot().uiMode)) editor.set({ tool: 'select' })
          setPreview(null)
          if (committed.status === 'committed' && g.tool in boardToolNames)
            onBoardPlaced?.({ tool: g.tool as BoardTool, created: result })
        }
      }
      if (g.tool === 'eraser' && g.eraserEdits?.length) {
        const keep = g.eraserEdits.flatMap(edit => edit.kind === 'update' ? [edit.id] : [])
        editor.change('橡皮擦除', (doc) => applyEraserEdits(doc, g.eraserEdits!), keep)
      }
    }
    if (offsetFailed || measureFailed) {
      // Action already blocked with the validation reason.
    } else if (g.tool === 'eraser' && !g.erased.size && g.rejectedTargets) g.action.block(ActionReason.validation, { targetCount: 0 })
    else {
      const selectionChanged = g.selectionBefore.join('\n') !== editor.state.selection.join('\n') || g.verticesBefore.join('\n') !== (editor.state.editingVertices || []).join('\n')
      g.action.finish(g.tool === 'measure' ? measureCommitted : selectionChanged, { targetCount: g.erased.size, motionObserved: g.points.length > 1, selectionChanged, selectionBefore: g.selectionBefore.length, selectionAfter: editor.state.selection.length })
    }
    setDrawing(null)
    return true
  }
  const gestureOverlay =
    drawing && drawing.points.length > 1 ? (
      <g pointerEvents="none" data-testid="utility-gesture">
        <polyline
          points={drawing.points.map((p) => `${p.x - ox},${p.y - oy}`).join(' ')}
          fill={drawing.tool === 'vector-lasso' ? '#0d99ff16' : 'none'}
          stroke={drawing.tool === 'measure' ? '#f24822' : drawing.tool === 'eraser' ? 'none' : PEN_BLUE}
          strokeWidth={1 / displayZoom}
        />
        {drawing.tool === 'eraser' && drawing.points.length > 0 && (
          <circle data-testid="eraser-brush" cx={drawing.points.at(-1)!.x - ox} cy={drawing.points.at(-1)!.y - oy} r={ERASER_SCREEN_PX / displayZoom} fill="#0d99ff18" stroke={PEN_BLUE} strokeWidth={1 / displayZoom} />
        )}
        {drawing.tool === 'measure' &&
          (() => {
            const a = drawing.points[0],
              b = drawing.points.at(-1)!
            return (
              <text
                x={b.x - ox + 8 / displayZoom}
                y={b.y - oy - 8 / displayZoom}
                fontSize={12 / displayZoom}
                fill="#d53613"
              >
                {Math.hypot(b.x - a.x, b.y - a.y).toFixed(2)} · ΔX {(b.x - a.x).toFixed(2)} · ΔY{' '}
                {(b.y - a.y).toFixed(2)}
              </text>
            )
          })()}
      </g>
    ) : null
  const connectorPortOverlay = (() => {
    if (!tool.startsWith('connector-') || !connectorSnap) return null
    const target = editor.state.doc.nodes[connectorSnap.nodeId]
    if (!target || !target.visible) return null
    const m = worldMatrix(editor.state.doc, target.id)
    const w = Math.max(0, target.width)
    const h = Math.max(0, target.height)
    return (
      <g pointerEvents="none" data-testid="connector-port-hints" data-node-id={target.id}>
        {CONNECTOR_SIDE_PORTS.map(({ side, anchor }) => {
          const worldPt = apply(m, { x: anchor.x * w, y: anchor.y * h })
          const active =
            !!connectorSnap.anchor &&
            Math.abs(connectorSnap.anchor.x - anchor.x) < 1e-3 &&
            Math.abs(connectorSnap.anchor.y - anchor.y) < 1e-3
          return (
            <circle
              key={side}
              data-testid="connector-port-dot"
              data-port-side={side}
              data-port-active={active ? 'true' : undefined}
              cx={worldPt.x - ox}
              cy={worldPt.y - oy}
              r={(active ? 5 : 4) / displayZoom}
              fill={active ? PEN_BLUE : '#ffffff'}
              stroke={PEN_BLUE}
              strokeWidth={1.5 / displayZoom}
            />
          )
        })}
      </g>
    )
  })()
  const measureOverlay = showMeasures && devMeasures.length ? (
    <g data-testid="dev-measures">
      {devMeasures.map(measure => {
        const a = measure.from, b = measure.to
        const ax = a.x - ox, ay = a.y - oy, bx = b.x - ox, by = b.y - oy
        const dx = b.x - a.x, dy = b.y - a.y
        const selected = selectedMeasure === measure.id
        const distance = Math.hypot(dx, dy)
        const label = `${distance.toFixed(2)} · ΔX ${dx.toFixed(2)} · ΔY ${dy.toFixed(2)}`
        return <g key={measure.id} data-testid="utility-gesture" data-measure-id={measure.id}>
          <g data-testid="dev-measure-line" data-measure-id={measure.id} data-selected={selected || undefined}
            role="button" aria-label={tr('测量线')} style={{ cursor: 'pointer' }}
            onPointerDown={event => {
              if (event.button !== 0) return
              if (!commitPendingEdits(editor)) { event.stopPropagation(); return }
              setSelectedMeasure(measure.id)
              // While measuring, let the press bubble so a drag can begin a new
              // redline even on top of an existing line; a plain click still
              // selects the line for Delete/Backspace.
              if (editor.state.tool !== 'measure') event.stopPropagation()
            }}>
            <polyline points={`${ax},${ay} ${bx},${by}`} fill="none" stroke="transparent"
              strokeWidth={(selected ? 12 : 8) / Math.max(1e-6, displayZoom)} pointerEvents="stroke" />
            <polyline points={`${ax},${ay} ${bx},${by}`} fill="none"
              stroke={selected ? '#d53613' : '#f24822'} strokeWidth={(selected ? 2 : 1) / Math.max(1e-6, displayZoom)}
              pointerEvents="none" />
            <circle cx={ax} cy={ay} r={(selected ? 3 : 2) / Math.max(1e-6, displayZoom)} fill="#f24822" pointerEvents="none" />
            <circle cx={bx} cy={by} r={(selected ? 3 : 2) / Math.max(1e-6, displayZoom)} fill="#f24822" pointerEvents="none" />
            <text x={bx + 8 / displayZoom} y={by - 8 / displayZoom} fontSize={12 / displayZoom}
              fill="#d53613" pointerEvents="none">{label}</text>
          </g>
        </g>
      })}
    </g>
  ) : null
  const overlay = gestureOverlay || measureOverlay || connectorPortOverlay
    ? <>{measureOverlay}{gestureOverlay}{connectorPortOverlay}</> : null
  const [pinDrag, setPinDrag] = useState<{ id: string; dx: number; dy: number } | null>(null)
  const pinDragCleanupRef = useRef<(() => void) | null>(null)
  useEffect(() => () => {
    pinDragCleanupRef.current?.()
    pinDragCleanupRef.current = null
  }, [])
  const pins = (
    <g data-testid="review-pins">
      {(editor.state.doc.reviews || [])
        .filter(r => r.pageId === editor.state.page && (uiMode !== 'sketch' || r.kind === 'comment'))
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => uiMode === 'sketch'
          ? r.kind === 'comment' && sketchComments && (!r.resolved || sketchResolved)
          : (r.kind === 'comment' ? figmaComments : figmaAnnotations) && (!r.resolved || figmaResolved))
        .map(({ r, i }) => {
          const base = reviewPoint(editor, r),
            zoom = displayZoom,
            p = pinDrag?.id === r.id ? { x: base.x + pinDrag.dx, y: base.y + pinDrag.dy } : base
          return (
            <g
              key={r.id}
              data-review-resolved={r.resolved || undefined}
              transform={`translate(${p.x - ox} ${p.y - oy}) scale(${1 / zoom})`}
              role="button"
              aria-label={`${tr(r.kind === 'annotation' ? '标注' : '评论')} ${i + 1}`}
              tabIndex={0}
              style={{ cursor: pinDrag?.id === r.id ? 'grabbing' : 'grab' }}
              onPointerDown={(e) => {
                if (e.button !== 0 || editor.state.tool === 'hand') return
                e.stopPropagation()
                if (!commitPendingEdits(editor)) return
                const startX = e.clientX
                const startY = e.clientY
                const startWorld = reviewPoint(editor, r)
                let moved = false
                if (r.nodeId && editor.state.doc.nodes[r.nodeId]) editor.hoverLayer(r.nodeId, 'canvas')
                const onMove = (ev: PointerEvent) => {
                  const sdx = ev.clientX - startX
                  const sdy = ev.clientY - startY
                  if (!moved && Math.hypot(sdx, sdy) < 4) return
                  moved = true
                  const nextWorld = {
                    x: startWorld.x + sdx / zoom,
                    y: startWorld.y + sdy / zoom,
                  }
                  setPinDrag({ id: r.id, dx: sdx / zoom, dy: sdy / zoom })
                  editor.hoverLayer(hit(nextWorld, true) || null, 'canvas')
                }
                const detach = () => {
                  window.removeEventListener('pointermove', onMove)
                  window.removeEventListener('pointerup', onUp)
                  window.removeEventListener('pointercancel', onCancel)
                  if (pinDragCleanupRef.current === detach) pinDragCleanupRef.current = null
                }
                const finish = (ev: PointerEvent, commit: boolean) => {
                  detach()
                  setPinDrag(null)
                  if (moved && commit) {
                    const nextWorld = {
                      x: startWorld.x + (ev.clientX - startX) / zoom,
                      y: startWorld.y + (ev.clientY - startY) / zoom,
                    }
                    const nextNodeId = hit(nextWorld, true) || undefined
                    changeComment(editor, '移动评论图钉', (doc) => {
                      const target = doc.reviews?.find(item => item.id === r.id)
                      if (!target) return
                      if (nextNodeId && doc.nodes[nextNodeId]) {
                        target.nodeId = nextNodeId
                        target.position = apply(inverse(worldMatrix(doc, nextNodeId)), nextWorld)
                      } else {
                        delete target.nodeId
                        target.position = nextWorld
                      }
                    })
                    editor.hoverLayer(nextNodeId ?? null, 'canvas')
                  } else {
                    editor.hoverLayer(null, 'canvas')
                  }
                  runUtilityAction(editor, CanvasAction.review, ActionSource.pointer, () => editor.set({ tool: r.kind === 'annotation' ? 'annotate' : 'comments', commentSelection: r.id, commentDraft: undefined }), true)
                }
                const onUp = (ev: PointerEvent) => finish(ev, true)
                const onCancel = (ev: PointerEvent) => finish(ev, false)
                pinDragCleanupRef.current?.()
                pinDragCleanupRef.current = detach
                window.addEventListener('pointermove', onMove)
                window.addEventListener('pointerup', onUp)
                window.addEventListener('pointercancel', onCancel)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.stopPropagation()
                  if (!commitPendingEdits(editor)) return
                  runUtilityAction(editor, CanvasAction.review, ActionSource.keyboard, () => editor.set({ tool: r.kind === 'annotation' ? 'annotate' : 'comments', commentSelection: r.id, commentDraft: undefined }), true)
                }
              }}
            >
              <circle
                r={12}
                fill={r.kind === 'annotation' ? (r.resolved ? '#9b8ca8' : '#c46fe6') : uiMode === 'sketch' ? (r.resolved ? '#717179' : '#595bff') : (r.resolved ? '#8e8e93' : '#0d99ff')}
                fillOpacity={r.resolved ? 0.78 : 1}
                stroke="white"
                strokeWidth={2}
              />
              <text textAnchor="middle" y={4} fill="white" fontSize={11}>
                {i + 1}
              </text>
            </g>
          )
        })}
    </g>
  )
  const leave = () => {
    if (!drag.current) setConnectorSnap(null)
  }
  return { start, move, end, cancel, leave, overlay, pins, preview, active: () => !!drag.current }
}

export function translateVertices(
  network: NonNullable<DesignNode['network']>,
  ids: string[],
  delta: Point,
): NonNullable<DesignNode['network']> {
  return JSON.parse(vector_translate_json(JSON.stringify(network), JSON.stringify(ids), delta.x, delta.y))
}

/** One private WASM plan per active pointer gesture. Only touched coordinates
 * cross the boundary after the first sample, always relative to the start. */
export function beginVertexDrag(network: NonNullable<DesignNode['network']>, ids: string[]) {
  const plan = new VertexDrag(JSON.stringify(network), JSON.stringify(ids))
  return {
    free: () => plan.free(),
    sample(delta: Point) {
      const changes = plan.sample(delta.x, delta.y)
      const vertices = network.vertices.slice(), edges = network.edges.slice()
      for (let i = 0; i < changes.length; i += 4) {
        const index = changes[i], channel = changes[i + 1], x = changes[i + 2], y = changes[i + 3]
        if (channel === 0) vertices[index] = { ...vertices[index], x, y }
        else edges[index] = { ...edges[index], [channel === 1 ? 'c1' : 'c2']: { x, y } }
      }
      return { ...network, vertices, edges }
    },
  }
}

import type React from 'react'
import { rectangleCornerTarget, toggleSketchMaxRadius, type CornerIndex } from './canvas-material-handles'
import type { CanvasHandleTap, CanvasHandleTapKind, Drag } from './canvas-types'
import { editablePointNetwork } from './editable-network'
import { dispatchEditorCommand } from './editor-commands'
import type { Editor } from './engine'
import type { UiMode } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { fillFlowAxes } from './layout-sizing'
import type { Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { toggleAnchorSmoothing } from './pen-geometry'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { resizeGestureAxes } from './selection-properties'
import { pointNetworkPatch } from './vector-point-corners'

export function toggleFigmaAnchorSmoothing(editor: Editor, nodeId: string, vertexId: string) {
  if (editor.readOnly) return
  const doc = editor.state.doc
  const target = doc.nodes[nodeId]
  if (!target || target.instanceOrigin || target.instance) return
  const parents = editor.parentMap(doc)
  if (isEffectivelyLocked(doc, nodeId, parents)) return
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, nodeId, protectedScope) !== null) return
  editor.update(
    [nodeId],
    (node) => {
      const network = node.network ?? editablePointNetwork(node)
      toggleAnchorSmoothing(network, vertexId)
      if (!node.network) Object.assign(node, pointNetworkPatch(node, network))
    },
    '切换矢量锚点',
  )
}

export function toggleSketchCornerMaxRadius(
  editor: Editor,
  targets: string[],
  cornerIndex?: CornerIndex,
) {
  if (!targets.length || editor.readOnly) return
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (
    targets.some(
      (id) =>
        !doc.nodes[id] ||
        isEffectivelyLocked(doc, id, parents) ||
        protectedNodeReason(doc, id, protectedScope) !== null,
    )
  ) {
    return
  }
  editor.updateProperties(
    targets,
    (target) => toggleSketchMaxRadius(target, cornerIndex),
    '最大圆角',
  )
}

export function preservesHandleTapOnStart(kind: Drag['kind'] | undefined): boolean {
  return kind === 'resize' || kind === 'vertex' || kind === 'pivot' || kind === 'parameter'
}

export function recordCanvasHandleTap(
  previousTap: CanvasHandleTap | null,
  d: Drag,
  editor: Editor,
  uiMode: UiMode,
  release: Point,
  e: { button: number; shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean },
): CanvasHandleTap | null {
  if (
    e.button !== 0 ||
    e.shiftKey ||
    d.sampledMovement ||
    release.x !== d.screen.x ||
    release.y !== d.screen.y
  ) {
    return null
  }
  const mod = e.metaKey || e.ctrlKey
  const tool = editor.state.tool
  let kind: CanvasHandleTapKind | undefined
  let id: string | undefined
  let handle: number | string | undefined
  if (d.kind === 'resize' && tool === 'select' && d.handle !== undefined) {
    if (!mod && d.ids.length === 1 && d.originSelection.length === 1) {
      kind = 'resize'
      id = d.ids[0]
      handle = d.handle
    }
  } else if (d.kind === 'vertex' && tool === 'vector' && d.vertex !== undefined) {
    const owner = d.node?.id ?? (d.ids.length === 1 ? d.ids[0] : undefined)
    const validSelection = uiMode === 'sketch'
      ? d.ids.length === 1 && d.originSelection.length === 1 && owner === d.ids[0]
      : !!owner && editor.topSelection().includes(owner)
    if (!mod && !e.altKey && owner && validSelection) {
      kind = 'vertex'
      id = owner
      handle = d.vertex
    }
  } else if (d.kind === 'pivot') {
    if (!mod && !e.altKey && d.ids.length > 0 && d.originSelection.length > 0) {
      kind = 'pivot'
      id = d.ids.join('\n')
      handle = 'pivot'
    }
  } else if (
    uiMode === 'sketch' &&
    d.kind === 'parameter' &&
    d.parameter === 'rectangleCorner' &&
    typeof d.handle === 'number'
  ) {
    const owner = d.node?.id ?? (d.ids.length === 1 ? d.ids[0] : undefined)
    if (!e.altKey && owner && d.ids.length > 0) {
      kind = 'rectangleCorner'
      id = owner
      handle = d.handle
    }
  }
  if (!kind || !id || handle === undefined) return null
  const revision = editor.state.version
  // Pointer capture retargets click and dblclick to the canvas, so keep
  // the completed handle and its owner from the pointer gesture.
  const paired =
    previousTap?.kind === kind &&
    previousTap.id === id &&
    previousTap.handle === handle &&
    previousTap.tool === tool &&
    previousTap.alt === e.altKey &&
    !!previousTap.mod === mod &&
    previousTap.session === d.session &&
    previousTap.page === d.page &&
    previousTap.revision === revision
  return {
    kind,
    id,
    handle,
    tool,
    session: d.session,
    page: d.page,
    revision,
    screen: release,
    alt: e.altKey,
    mod: mod || undefined,
    paired,
  }
}

export function handleCanvasHandleDoubleClick({
  tap,
  e,
  point,
  host,
  editor,
  uiMode,
  dragActive,
  pencilActive,
  originVisible,
  setOrigin,
  editSketchAnchors,
}: {
  tap: CanvasHandleTap | null
  e: React.MouseEvent<HTMLDivElement>
  point: Point
  host: HTMLDivElement | null
  editor: Editor
  uiMode: UiMode
  dragActive: boolean
  pencilActive: boolean
  originVisible: boolean
  setOrigin: (point: Point, visible?: boolean) => void
  editSketchAnchors: (vertexIds: string[], mode: undefined, nodeId?: string) => void
}): boolean {
  const mod = e.metaKey || e.ctrlKey
  if (
    !tap?.paired ||
    e.button !== 0 ||
    e.shiftKey ||
    tap.alt !== e.altKey ||
    !!tap.mod !== mod ||
    (tap.kind !== 'rectangleCorner' && mod) ||
    (tap.kind !== 'resize' && e.altKey) ||
    (tap.kind === 'resize' && e.altKey && !(typeof tap.handle === 'number' && tap.handle >= 0 && tap.handle <= 7)) ||
    !host?.contains(e.target as Node)
  ) {
    return false
  }
  // Chromium rounds dblclick coordinates to CSS pixels after the
  // pointer events have reported the fractional handle position.
  if (Math.abs(tap.screen.x - point.x) >= 1 || Math.abs(tap.screen.y - point.y) >= 1) return false

  const baseMatch = () =>
    !dragActive &&
    !editor.interactionActive &&
    !editor.state.busy &&
    editor.sessionGeneration === tap.session &&
    editor.state.page === tap.page &&
    editor.state.version === tap.revision &&
    editor.state.tool === tap.tool
  if (!baseMatch()) return false

  if (tap.kind === 'pivot') {
    if (!originVisible || editor.topSelection(true).join('\n') !== tap.id) return false
    e.preventDefault()
    setOrigin({ x: 0.5, y: 0.5 }, true)
    return true
  }

  const live = editor.state
  if (editor.readOnly || isProtectedPage(live.doc, live.page)) return false
  const parents = editor.parentMap(live.doc)
  const protectedScope = createProtectedNodeScope(live.doc, parents)

  if (tap.kind === 'vertex') {
    if (pencilActive || typeof tap.handle !== 'string' || !editor.topSelection().includes(tap.id)) return false
    const node = live.doc.nodes[tap.id]
    if (
      !node ||
      node.instanceOrigin ||
      node.instance ||
      isEffectivelyLocked(live.doc, tap.id, parents) ||
      protectedNodeReason(live.doc, tap.id, protectedScope) !== null
    ) {
      return false
    }
    if (uiMode === 'sketch') {
      if (editor.state.selection.length !== 1 || editor.topSelection()[0] !== tap.id) return false
      e.preventDefault()
      editSketchAnchors([tap.handle], undefined, tap.id)
      return true
    }
    e.preventDefault()
    toggleFigmaAnchorSmoothing(editor, tap.id, tap.handle)
    return true
  }

  if (tap.kind === 'rectangleCorner') {
    if (uiMode !== 'sketch' || typeof tap.handle !== 'number') return false
    const topIds = editor.topSelection(true)
    if (!topIds.includes(tap.id)) return false
    if (
      editor.selectionSplitsLocked() ||
      topIds.some(
        (id) =>
          isEffectivelyLocked(live.doc, id, parents) ||
          protectedNodeReason(live.doc, id, protectedScope) !== null,
      )
    ) {
      return false
    }
    const eligible = (id: string) => {
      const node = live.doc.nodes[id]
      return !!node && rectangleCornerTarget(node) && !node.autoCorners
    }
    if (!eligible(tap.id)) return false
    const targets = topIds.length > 1 ? topIds.filter(eligible) : [tap.id]
    e.preventDefault()
    toggleSketchCornerMaxRadius(editor, targets, mod ? (tap.handle as CornerIndex) : undefined)
    return true
  }

  if (typeof tap.handle !== 'number') return false
  const matchesResize = () =>
    baseMatch() && editor.state.selection.length === 1 && editor.topSelection()[0] === tap.id
  if (!matchesResize()) return false
  const child = live.doc.nodes[tap.id]
  if (
    !child ||
    isEffectivelyLocked(live.doc, tap.id, parents) ||
    protectedNodeReason(live.doc, tap.id, protectedScope) !== null
  ) {
    return false
  }
  const stack = child.layout?.mode === 'horizontal' || child.layout?.mode === 'vertical'
  if (!(e.altKey || child.kind === 'frame' || child.kind === 'text' || child.kind === 'section')) return false
  e.preventDefault()
  const axes = resizeGestureAxes(tap.handle, false)
  if (!e.altKey) {
    // Figma hugs only auto layout containers and text. A free frame
    // keeps its bounds and never opens the text editor from its edge.
    if (uiMode === 'figma' && !stack && child.kind !== 'text') return true
    void dispatchEditorCommand(editor, 'fit-frame-content', { fitAxes: axes })
    return true
  }
  const parent = live.doc.nodes[editor.parentMap().get(tap.id) ?? '']
  if (!parent?.layout || !['horizontal', 'vertical', 'grid'].includes(parent.layout.mode) ||
      child.sizing?.absolute) return true
  const neededAxes = axes.filter(axis => child.sizing?.[axis] !== 'fill')
  if (!neededAxes.length) return true
  if (commitPendingEdits(editor) && matchesResize()) fillFlowAxes(editor, tap.id, parent.id, neededAxes, uiMode === 'figma')
  return true
}

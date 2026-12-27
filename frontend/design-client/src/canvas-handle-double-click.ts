import type React from 'react'
import { rectangleCornerTarget, toggleSketchMaxRadius, type CornerIndex } from './canvas-material-handles'
import type { CanvasHandleTap, CanvasHandleTapKind, Drag } from './canvas-types'
import { editablePointNetwork } from './editable-network'
import { dispatchEditorCommand } from './editor-commands'
import type { Editor } from './engine'
import { interfacePreference, type UiMode } from './interface-preference'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { fillFlowAxes } from './layout-sizing'
import type { Point } from './model'
import { commitPendingEdits } from './pending-edits'
import { toggleAnchorSmoothing } from './pen-geometry'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { resizeGestureAxes } from './selection-properties'
import { pointNetworkPatch } from './vector-point-corners'

const MAX_TAP_RELEASE_SLOP = 2
const MAX_DOUBLE_CLICK_MS = 500
const MAX_DOUBLE_CLICK_DISTANCE = 6

const handleDoubleClickMessages = {
  'zh-CN': {
    toggleAnchorSmoothing: '切换矢量锚点',
    maxCornerRadius: '最大圆角',
  },
  en: {
    toggleAnchorSmoothing: 'Toggle Vector Anchor',
    maxCornerRadius: 'Max Corner Radius',
  },
} as const

function handleMessages() {
  return handleDoubleClickMessages[interfacePreference.getSnapshot().locale]
}

export function toggleFigmaAnchorSmoothing(editor: Editor, nodeId: string, vertexId: string) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  if (!commitPendingEdits(editor)) return
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return
  const target = doc.nodes[nodeId]
  if (!target || target.instanceOrigin || target.instance) return
  const parents = editor.parentMap(doc)
  if (isEffectivelyLocked(doc, nodeId, parents) || isEffectivelyHidden(doc, nodeId, parents)) return
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (protectedNodeReason(doc, nodeId, protectedScope) !== null) return
  editor.update(
    [nodeId],
    (node) => {
      const network = node.network ?? editablePointNetwork(node)
      toggleAnchorSmoothing(network, vertexId)
      if (!node.network) Object.assign(node, pointNetworkPatch(node, network))
    },
    handleMessages().toggleAnchorSmoothing,
  )
}

export function toggleSketchCornerMaxRadius(
  editor: Editor,
  targets: string[],
  cornerIndex?: CornerIndex,
) {
  if (!targets.length || editor.readOnly || editor.state.busy || editor.interactionActive) return
  if (!commitPendingEdits(editor)) return
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return
  const doc = editor.state.doc
  if (isProtectedPage(doc, editor.state.page)) return
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (
    targets.some(
      (id) =>
        !doc.nodes[id] ||
        isEffectivelyLocked(doc, id, parents) ||
        isEffectivelyHidden(doc, id, parents) ||
        protectedNodeReason(doc, id, protectedScope) !== null,
    )
  ) {
    return
  }
  editor.updateProperties(
    targets,
    (target) => toggleSketchMaxRadius(target, cornerIndex),
    handleMessages().maxCornerRadius,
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
  e: { button: number; shiftKey: boolean; altKey: boolean; metaKey: boolean; ctrlKey: boolean; timeStamp?: number },
): CanvasHandleTap | null {
  if (
    e.button !== 0 ||
    e.shiftKey ||
    d.sampledMovement ||
    !Number.isFinite(release.x) ||
    !Number.isFinite(release.y) ||
    !Number.isFinite(d.screen.x) ||
    !Number.isFinite(d.screen.y) ||
    Math.hypot(release.x - d.screen.x, release.y - d.screen.y) > MAX_TAP_RELEASE_SLOP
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
  const tapTime = typeof e.timeStamp === 'number' && Number.isFinite(e.timeStamp) ? e.timeStamp : Date.now()
  const elapsed = previousTap?.timeStamp !== undefined ? tapTime - previousTap.timeStamp : Number.POSITIVE_INFINITY
  const distance = previousTap
    ? Math.hypot(release.x - previousTap.screen.x, release.y - previousTap.screen.y)
    : Number.POSITIVE_INFINITY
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
    previousTap.revision === revision &&
    elapsed >= 0 &&
    elapsed <= MAX_DOUBLE_CLICK_MS &&
    distance <= MAX_DOUBLE_CLICK_DISTANCE
  return {
    kind,
    id,
    handle,
    tool,
    session: d.session,
    page: d.page,
    revision,
    screen: release,
    timeStamp: tapTime,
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
  if (Math.hypot(tap.screen.x - point.x, tap.screen.y - point.y) > MAX_TAP_RELEASE_SLOP) return false

  const sessionMatch = () =>
    !dragActive &&
    !editor.interactionActive &&
    !editor.state.busy &&
    editor.sessionGeneration === tap.session &&
    editor.state.page === tap.page &&
    editor.state.tool === tap.tool
  const baseMatch = () => sessionMatch() && editor.state.version === tap.revision
  if (!baseMatch()) return false

  if (tap.kind === 'pivot') {
    if (!originVisible || editor.topSelection(true).join('\n') !== tap.id) return false
    e.preventDefault()
    setOrigin({ x: 0.5, y: 0.5 }, true)
    return true
  }

  const readEditableContext = () => {
    const live = editor.state
    if (editor.readOnly || isProtectedPage(live.doc, live.page)) return null
    const parents = editor.parentMap(live.doc)
    const protectedScope = createProtectedNodeScope(live.doc, parents)
    return { live, parents, protectedScope }
  }
  const initialContext = readEditableContext()
  if (!initialContext) return false

  if (tap.kind === 'vertex') {
    const canEditVertex = (ctx: NonNullable<ReturnType<typeof readEditableContext>>) => {
      if (pencilActive || typeof tap.handle !== 'string' || !editor.topSelection().includes(tap.id)) return false
      const node = ctx.live.doc.nodes[tap.id]
      if (
        !node ||
        node.instanceOrigin ||
        node.instance ||
        isEffectivelyLocked(ctx.live.doc, tap.id, ctx.parents) ||
        isEffectivelyHidden(ctx.live.doc, tap.id, ctx.parents) ||
        protectedNodeReason(ctx.live.doc, tap.id, ctx.protectedScope) !== null
      ) {
        return false
      }
      if (uiMode === 'sketch') {
        return editor.state.selection.length === 1 && editor.topSelection()[0] === tap.id
      }
      return true
    }
    if (!canEditVertex(initialContext)) return false
    if (!commitPendingEdits(editor)) return false
    const settled = sessionMatch() ? readEditableContext() : null
    if (!settled || !canEditVertex(settled) || typeof tap.handle !== 'string') return false
    if (uiMode === 'sketch') {
      e.preventDefault()
      editSketchAnchors([tap.handle], undefined, tap.id)
      return true
    }
    e.preventDefault()
    toggleFigmaAnchorSmoothing(editor, tap.id, tap.handle)
    return true
  }

  if (tap.kind === 'rectangleCorner') {
    const resolveCornerTargets = (ctx: NonNullable<ReturnType<typeof readEditableContext>>): string[] | null => {
      if (uiMode !== 'sketch' || typeof tap.handle !== 'number') return null
      const topIds = editor.topSelection(true)
      if (!topIds.includes(tap.id)) return null
      if (
        editor.selectionSplitsLocked() ||
        topIds.some(
          (id) =>
            isEffectivelyLocked(ctx.live.doc, id, ctx.parents) ||
            isEffectivelyHidden(ctx.live.doc, id, ctx.parents) ||
            protectedNodeReason(ctx.live.doc, id, ctx.protectedScope) !== null,
        )
      ) {
        return null
      }
      const eligible = (id: string) => {
        const node = ctx.live.doc.nodes[id]
        return !!node && rectangleCornerTarget(node) && !node.autoCorners
      }
      if (!eligible(tap.id)) return null
      return topIds.length > 1 ? topIds.filter(eligible) : [tap.id]
    }
    if (!resolveCornerTargets(initialContext)) return false
    if (!commitPendingEdits(editor)) return false
    const settled = sessionMatch() ? readEditableContext() : null
    const targets = settled ? resolveCornerTargets(settled) : null
    if (!targets || typeof tap.handle !== 'number') return false
    e.preventDefault()
    toggleSketchCornerMaxRadius(editor, targets, mod ? (tap.handle as CornerIndex) : undefined)
    return true
  }

  if (typeof tap.handle !== 'number') return false
  const matchesResizeSelection = () =>
    sessionMatch() && editor.state.selection.length === 1 && editor.topSelection()[0] === tap.id
  if (!matchesResizeSelection()) return false
  const resolveResizableChild = (ctx: NonNullable<ReturnType<typeof readEditableContext>>) => {
    const child = ctx.live.doc.nodes[tap.id]
    if (
      !child ||
      isEffectivelyLocked(ctx.live.doc, tap.id, ctx.parents) ||
      isEffectivelyHidden(ctx.live.doc, tap.id, ctx.parents) ||
      protectedNodeReason(ctx.live.doc, tap.id, ctx.protectedScope) !== null
    ) {
      return null
    }
    return child
  }
  const initialChild = resolveResizableChild(initialContext)
  if (!initialChild) return false
  if (!(e.altKey || initialChild.kind === 'frame' || initialChild.kind === 'text' || initialChild.kind === 'section')) return false
  const axes = resizeGestureAxes(tap.handle, false)
  if (!e.altKey) {
    const autoLayout =
      initialChild.layout?.mode === 'horizontal' ||
      initialChild.layout?.mode === 'vertical' ||
      initialChild.layout?.mode === 'grid'
    // Figma hugs auto layout containers (including grid) and text. A free frame
    // keeps its bounds and never opens the text editor from its edge.
    if (uiMode === 'figma' && !autoLayout && initialChild.kind !== 'text') {
      e.preventDefault()
      return true
    }
    if (!commitPendingEdits(editor)) return false
    const settled = matchesResizeSelection() ? readEditableContext() : null
    const child = settled ? resolveResizableChild(settled) : null
    if (!child) return false
    e.preventDefault()
    void dispatchEditorCommand(editor, 'fit-frame-content', { fitAxes: axes })
    return true
  }
  if (!commitPendingEdits(editor)) return false
  const settled = matchesResizeSelection() ? readEditableContext() : null
  const child = settled ? resolveResizableChild(settled) : null
  if (!settled || !child) return false
  e.preventDefault()
  const parentId = settled.parents.get(tap.id)
  const parent = parentId ? settled.live.doc.nodes[parentId] : undefined
  if (!parent?.layout || !['horizontal', 'vertical', 'grid'].includes(parent.layout.mode) ||
      child.sizing?.absolute) return true
  const neededAxes = axes.filter(axis => child.sizing?.[axis] !== 'fill')
  if (!neededAxes.length) return true
  fillFlowAxes(editor, tap.id, parent.id, neededAxes, uiMode === 'figma')
  return true
}

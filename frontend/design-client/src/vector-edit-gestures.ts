import type { Drag } from './canvas-types'
import { safeInverseMatrix } from './canvas-sketch-pen-resume'
import type { Editor } from './engine'
import { editablePointNetwork } from './editable-network'
import { apply, worldMatrix } from './geometry'
import { kernelSnapPoint } from './kernel/picking'
import { constrainToAngles, constrainToDirection, dragBezierHandle } from './pen-geometry'
import type { DesignNode, Edge, Matrix, Network, Point } from './model'
import { pixelSnapStep, vectorPointSnaps } from './canvas-view'
import { nearestGeometrySnap } from './snap-to-geometry'
import { interfacePreference } from './interface-preference'
import { isGeometrySnapEnabled } from './figma-preferences'
import { beginVertexDrag, vectorTool } from './utility-tools'
import { pointNetworkPatch } from './vector-point-corners'
import { splitEdge } from './vector'
import { vertexIdsForNode } from './vector-vertex-key'

export type VectorVertexDragOptions = {
  shift: boolean
  sketch: boolean
  step: number
  ctrlKey: boolean
  /** Figma pixel-grid snap step in world units (`pixelSnapStep(zoom)`), or `0`
   * when snapping is off/suspended. Applied to the anchor's world destination
   * so handle-click offsets never reverse or jump the anchor (#6749). */
  figmaSnapStep?: number
}

const VECTOR_GESTURE_MESSAGES = {
  en: {
    cornerPreserveFailed: 'Vector corner radii cannot be preserved at this position',
  },
  'zh-CN': {
    cornerPreserveFailed: '此位置无法保留矢量圆角',
  },
} as const

/** Shift constrains the anchor's world-space travel to 45° increments (0°/45°/90°/…)
 * in both layouts. Sketch applies its point snap step and Figma applies
 * `figmaSnapStep` to the anchor's world destination rather than subtracting
 * unsnapped start from a snapped pointer, preserving locked orthogonal axes. */
export function vectorVertexDragDelta(
  anchor: Point,
  matrix: Matrix,
  startWorld: Point,
  pointerWorld: Point,
  options: VectorVertexDragOptions,
): Point {
  const origin = apply(matrix, anchor)
  let dx = pointerWorld.x - startWorld.x
  let dy = pointerWorld.y - startWorld.y
  let lockX = false
  let lockY = false
  if (options.shift) {
    const ax = Math.abs(dx)
    const ay = Math.abs(dy)
    const tan225 = Math.SQRT2 - 1
    if (ax > 0 || ay > 0) {
      if (ay <= ax * tan225) {
        dy = 0
        lockY = true
      } else if (ax <= ay * tan225) {
        dx = 0
        lockX = true
      } else {
        const diag = (ax + ay) / 2
        dx = Math.sign(dx) * diag
        dy = Math.sign(dy) * diag
      }
    }
  }
  let targetWorld = { x: origin.x + dx, y: origin.y + dy }
  if (options.sketch) {
    if (options.step && options.step > 0 && !options.ctrlKey) {
      const snap = (value: number) => Math.round(value / options.step) * options.step
      targetWorld = {
        x: lockX ? targetWorld.x : snap(targetWorld.x),
        y: lockY ? targetWorld.y : snap(targetWorld.y),
      }
    }
  } else if (options.figmaSnapStep && options.figmaSnapStep > 0) {
    const step = options.figmaSnapStep
    const snapped = step === 1
      ? kernelSnapPoint(targetWorld)
      : { x: Math.floor(targetWorld.x / step + 0.5) * step, y: Math.floor(targetWorld.y / step + 0.5) * step }
    targetWorld = {
      x: lockX ? targetWorld.x : snapped.x,
      y: lockY ? targetWorld.y : snapped.y,
    }
  }
  const inv = safeInverseMatrix(matrix)
  if (!inv) return { x: 0, y: 0 }
  const target = apply(inv, targetWorld)
  return { x: target.x - anchor.x, y: target.y - anchor.y }
}

const vertexPlans = new WeakMap<Drag, ReturnType<typeof beginVertexDrag>>()
const insertFrozenOpposite = new WeakMap<Drag, { edgeId: string; control: 'c1' | 'c2'; point: Point | undefined }>()

/** Release even on pointer cancellation, page changes or unmount. */
export function createDragSlot() {
  let active: Drag | null = null
  return {
    get current() { return active },
    set current(next: Drag | null) {
      if (active && active !== next) {
        vertexPlans.get(active)?.free()
        vertexPlans.delete(active)
        insertFrozenOpposite.delete(active)
      }
      active = next
    },
  }
}

/** Live pointer update for dragging a vector anchor or Bézier control. */
export function previewVectorVertexDrag(
  editor: Editor,
  drag: Drag,
  pointerWorld: Point,
  pointerScreen: Point,
  modifiers: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean },
  uiMode: 'figma' | 'sketch',
): boolean {
  if (drag.kind !== 'vertex' && drag.kind !== 'handle' && drag.kind !== 'insert') return false
  const node = drag.node
  if (!node?.network) return true
  if (drag.kind === 'insert') {
    const split = drag.insertSplit
    const vertexId = drag.insertVertex
    if (!split || !vertexId) return true
    const matrix = worldMatrix(editor.state.doc, node.id, editor.parentMap())
    const localFromWorld = safeInverseMatrix(matrix)
    if (!localFromWorld) return true
    const next = structuredClone(split)
    const anchor = next.vertices.find(vertex => vertex.id === vertexId)
    if (anchor && (pointerScreen.x !== drag.screen.x || pointerScreen.y !== drag.screen.y)) {
      const worldDx = pointerWorld.x - drag.start.x
      const worldDy = pointerWorld.y - drag.start.y
      if (worldDx !== 0 || worldDy !== 0) {
        const anchorWorld = apply(matrix, anchor)
        const rawHandleWorld = { x: anchorWorld.x + worldDx, y: anchorWorld.y + worldDy }
        const targetHandleWorld = modifiers.shiftKey
          ? constrainToAngles(anchorWorld, rawHandleWorld)
          : rawHandleWorld
        const handle = apply(localFromWorld, targetHandleWorld)
        const mirrored = { x: 2 * anchor.x - handle.x, y: 2 * anchor.y - handle.y }

        const incident: Array<{ edge: Edge; control: 'c1' | 'c2' }> = []
        for (const edge of next.edges) {
          if (edge.from === vertexId) incident.push({ edge, control: 'c1' })
          if (edge.to === vertexId) incident.push({ edge, control: 'c2' })
        }
        let primaryIndex = -1
        if (drag.edge) {
          primaryIndex = incident.findIndex(
            item => item.edge.id === drag.edge && (!drag.control || item.control === drag.control),
          )
        }
        if (primaryIndex < 0) {
          const outgoingIndices = incident
            .map((item, idx) => (item.control === 'c1' ? idx : -1))
            .filter(idx => idx >= 0)
          const incomingIndices = incident
            .map((item, idx) => (item.control === 'c2' ? idx : -1))
            .filter(idx => idx >= 0)
          if (outgoingIndices.length === 1 && incomingIndices.length === 1) {
            primaryIndex = outgoingIndices[0]
          } else if (incident.length > 0) {
            primaryIndex = 0
          }
        }

        const primary = primaryIndex >= 0 ? incident[primaryIndex] : undefined
        const opposite = incident.length === 2 ? incident[primaryIndex === 0 ? 1 : 0] : undefined
        const modifierIndependent = uiMode === 'sketch' ? modifiers.metaKey : modifiers.altKey
        if (modifierIndependent && !drag.penAltBreak) {
          drag.penAltBreak = true
          if (opposite) {
            const prevEdge = drag.insertNetwork?.edges.find(item => item.id === opposite.edge.id)
            const prevPoint = prevEdge?.[opposite.control]
            insertFrozenOpposite.set(drag, {
              edgeId: opposite.edge.id,
              control: opposite.control,
              point: prevPoint ? { ...prevPoint } : undefined,
            })
          }
        }
        const independent = modifierIndependent || !!drag.penAltBreak

        if (primary) primary.edge[primary.control] = { ...handle }
        if (opposite) {
          if (independent) {
            const frozen = insertFrozenOpposite.get(drag)
            if (frozen && frozen.edgeId === opposite.edge.id && frozen.control === opposite.control) {
              if (frozen.point) opposite.edge[opposite.control] = { ...frozen.point }
              else delete opposite.edge[opposite.control]
            }
          } else {
            opposite.edge[opposite.control] = { ...mirrored }
          }
        }
        if (primary || opposite) {
          next.curveModes = { ...(next.curveModes ?? {}), [vertexId]: independent ? 'independent' : 'mirrored' }
        }
      }
    }
    drag.insertNetwork = next
    try {
      if (editor.preview({ [node.id]: pointNetworkPatch(node, next) })) drag.vertexZeroOffset = false
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    }
    return true
  }
  const restoreBaselinePreview = () => {
    const originalNetwork = drag.sizes?.[node.id]?.network
    const originalVectorGeometry = node.vectorGeometry
    const live = editor.state.doc.nodes[node.id]
    if (
      live &&
      (live.network !== originalNetwork ||
        live.vectorGeometry !== originalVectorGeometry ||
        (drag.sampledMovement && node.vectorGeometry?.cornerSource))
    )
      editor.preview({ [node.id]: { ...node, network: originalNetwork } })
  }
  if (pointerScreen.x === drag.screen.x && pointerScreen.y === drag.screen.y) {
    restoreBaselinePreview()
    drag.vertexZeroOffset = true
    return true
  }
  let network = node.network
  const geometrySnap = drag.kind === 'vertex' && isGeometrySnapEnabled(editor.state.snap, interfacePreference.getSnapshot()) && !modifiers.shiftKey && !modifiers.metaKey && !modifiers.ctrlKey && drag.vertex
    ? nearestGeometrySnap({
        doc: editor.state.doc, pageId: editor.state.page, parents: editor.parentMap(),
        excludeId: node.id, point: pointerWorld, radius: 6 / Math.max(1e-6, editor.state.view.zoom),
      })
    : null
  const figmaSnapStep = drag.kind === 'vertex' && uiMode === 'figma' &&
    vectorPointSnaps(editor.state.snapPixels, modifiers.ctrlKey, editor.state.view.zoom)
    ? pixelSnapStep(editor.state.view.zoom)
    : 0
  const pointer = geometrySnap?.point ?? pointerWorld
  const matrix = worldMatrix(editor.state.doc, node.id, editor.parentMap())
  const localFromWorld = safeInverseMatrix(matrix)
  if (!localFromWorld) return true
  const local = apply(localFromWorld, pointer)
  if (drag.kind === 'vertex') {
    const anchorId = drag.vertex
    const anchor = anchorId ? network.vertices.find(vertex => vertex.id === anchorId) : undefined
    if (anchorId && !anchor) return true
    const start = apply(localFromWorld, drag.start)
    const delta = { x: local.x - start.x, y: local.y - start.y }
    if (geometrySnap && anchor) {
      delta.x = local.x - anchor.x
      delta.y = local.y - anchor.y
    } else if (anchor) {
      // Snap the anchor's world destination from the raw pointer delta rather
      // than subtracting unsnapped drag.start from a 1px-snapped pointer.
      const moved = vectorVertexDragDelta(anchor, matrix, drag.start, pointerWorld, {
        shift: modifiers.shiftKey, sketch: uiMode === 'sketch', ctrlKey: modifiers.ctrlKey,
        step: editor.state.sketchPointSnap ?? (editor.state.snapPixels ? 1 : 0),
        figmaSnapStep,
      })
      delta.x = moved.x
      delta.y = moved.y
    }
    if (delta.x === 0 && delta.y === 0) {
      restoreBaselinePreview()
      drag.vertexZeroOffset = true
      return true
    }
    const scopedIds = drag.vertices ? vertexIdsForNode(drag.vertices, node.id) : []
    const ids = scopedIds.length ? scopedIds : (anchorId ? [anchorId] : [])
    let plan = vertexPlans.get(drag)
    if (!plan) {
      plan = beginVertexDrag(network, ids)
      vertexPlans.set(drag, plan)
    }
    network = plan.sample(delta)
  } else {
    const sourceEdge = node.network.edges.find(edge => edge.id === drag.edge)
    const anchorId = drag.control === 'c1' ? sourceEdge?.from : sourceEdge?.to
    const anchor = node.network.vertices.find(vertex => vertex.id === anchorId)
    let handle = local
    if (modifiers.shiftKey && anchor) {
      const sourceHandle = drag.control ? sourceEdge?.[drag.control] : undefined
      if (sourceHandle) {
        const anchorWorld = apply(matrix, anchor)
        const handleWorld = apply(matrix, sourceHandle)
        handle = apply(localFromWorld, constrainToDirection(anchorWorld, pointerWorld, {
          x: handleWorld.x - anchorWorld.x, y: handleWorld.y - anchorWorld.y,
        }))
      } else {
        handle = apply(localFromWorld, constrainToAngles(apply(matrix, anchor), pointerWorld))
      }
    }
    const modifierIndependent = uiMode === 'sketch' ? modifiers.metaKey : modifiers.altKey
    // Latch Alt/Cmd handle break for the remainder of the drag, matching the
    // pen tool (`penAltBreak`), so releasing the modifier before pointerup does
    // not snap the opposite handle back to mirrored symmetry (#6498).
    if (modifierIndependent) drag.penAltBreak = true
    const independent = modifierIndependent || !!drag.penAltBreak
    if (!drag.edge || !drag.control) return true
    const edited = dragBezierHandle(node.network, drag.edge, drag.control, handle, independent)
    const previous = node.network.edges.find(edge => edge.id === drag.edge)?.[drag.control]
    const current = edited.edges.find(edge => edge.id === drag.edge)?.[drag.control]
    if (previous && current && previous.x === current.x && previous.y === current.y && !independent && !modifiers.shiftKey) {
      restoreBaselinePreview()
      drag.vertexZeroOffset = true
      return true
    }
    network = edited
  }
  try {
    if (editor.preview({ [node.id]: pointNetworkPatch(node, network) })) drag.vertexZeroOffset = false
  } catch {
    editor.notify(
      VECTOR_GESTURE_MESSAGES[interfacePreference.getSnapshot().locale].cornerPreserveFailed,
      { key: 'vectorCornerCannotPreserve' },
    )
  }
  return true
}

function editableTarget(source: DesignNode, sketch: boolean): DesignNode {
  return { ...source, network: editablePointNetwork(source, sketch) }
}

/** Parameter of the clicked segment for a Cmd/Ctrl-drag quick bend. */
export function vectorEdgeBendParameter(
  source: DesignNode, edgeId: string, local: Point, sketch = false,
): number | null {
  try {
    const pick = vectorTool(editableTarget(source, sketch), 'nearest', local, { edge: edgeId })
    return Number.isFinite(pick.parameter) ? Math.max(0, Math.min(1, pick.parameter)) : null
  } catch {
    return null
  }
}

/** Split a segment at the clicked parameter for an interactive point insert. */
export function beginVectorEdgeInsert(source: DesignNode, edgeId: string, local: Point, sketch = false) {
  const parameter = vectorEdgeBendParameter(source, edgeId, local, sketch)
  if (parameter === null) return null
  const t = Math.min(1 - 1e-4, Math.max(1e-4, parameter))
  let network: Network
  try { network = editablePointNetwork(source, sketch) } catch { return null }
  const vertexId = splitEdge(network, edgeId, t)
  if (!network.edges.some(edge => edge.from === vertexId) || !network.edges.some(edge => edge.to === vertexId)) return null
  return { network, vertexId }
}

/** Bend one segment with the kernel's exact control-point solver. The source
 * node snapshot owns the gesture baseline so every pointer sample bends the
 * same original curve instead of accumulating deltas. */
export function vectorEdgeBendPatch(
  source: DesignNode,
  edgeId: string,
  parameter: number,
  startLocal: Point,
  currentLocal: Point,
  sketch = false,
): Partial<DesignNode> | null {
  if (startLocal.x === currentLocal.x && startLocal.y === currentLocal.y) return null
  try {
    const out = vectorTool(editableTarget(source, sketch), 'bend', startLocal, {
      edge: edgeId,
      parameter,
      delta: { x: currentLocal.x - startLocal.x, y: currentLocal.y - startLocal.y },
    })
    return pointNetworkPatch(source, out.network)
  } catch {
    return null
  }
}

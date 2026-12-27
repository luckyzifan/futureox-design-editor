import { rebaseNodeLocalGeometryAnimations } from './animation-rebase'
import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import type { Editor } from './engine'
import { apply, bounds, boxPoints, inverse, multiply, worldMatrix, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import { relativeBase } from './layout-sizing'
import { defaultSizing, type Bounds, type CurveCommand, type DesignDocument, type DesignNode, type Matrix, type Network, type Point, type VectorCornerSource, type VectorGeometry } from './model'
import { translateProfessional } from './professional-dialog-messages'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { interactivePath } from './selection-hierarchy'
import { resizedNode } from './selection-properties'
import { nearestPixel, stablePixelEdge as stableEdge } from './commands/affine'
import { unbindNodeProperties } from './node-bindings'
import { cornerAnchorNetwork, editVectorCornerRadii } from './vector-point-corners'

function snap(value: number) {
  return Number.isFinite(value) ? nearestPixel(value) : value
}

type PointMapper = (x: number, y: number) => Point

const roundPoint: PointMapper = (x, y) => ({ x: snap(x), y: snap(y) })

/** Round authored vector points to whole pixels. Rounding the layer's scale
 * instead would rescale every point proportionally and leave the fraction in
 * the point coordinates; Sketch rounds the points themselves. */
function snapCurveCommands(
  commands: readonly CurveCommand[],
  mapPoint: PointMapper = roundPoint,
): { commands: CurveCommand[]; changed: boolean } {
  let changed = false
  const snapAt = (values: number[]) => {
    const out = new Array<number>(values.length)
    for (let i = 0; i + 1 < values.length; i += 2) {
      const next = mapPoint(values[i], values[i + 1])
      if (next.x !== values[i] || next.y !== values[i + 1]) changed = true
      out[i] = next.x
      out[i + 1] = next.y
    }
    return out
  }
  const out = commands.map((command): CurveCommand => {
    if (command === 'close') return command
    if ('move' in command) return { move: snapAt(command.move) as [number, number] }
    if ('line' in command) return { line: snapAt(command.line) as [number, number] }
    if ('quad' in command) return { quad: snapAt(command.quad) as [number, number, number, number] }
    return { cubic: snapAt(command.cubic) as [number, number, number, number, number, number] }
  })
  return { commands: out, changed }
}

function scaleNetworkAxes(network: Network, sx: number, sy: number): Network {
  const pt = (value: { x: number; y: number }) => ({ ...value, x: value.x * sx, y: value.y * sy })
  return {
    ...network,
    vertices: network.vertices.map(vertex => pt(vertex) as Network['vertices'][number]),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: pt(edge.c1) } : {}),
      ...(edge.c2 ? { c2: pt(edge.c2) } : {}),
    })),
  }
}

function networkHasSpan(network: Network): boolean {
  if (network.vertices.length < 2) return false
  const [first, ...rest] = network.vertices
  for (const v of rest) {
    if (Math.hypot(v.x - first.x, v.y - first.y) >= 1e-6) return true
  }
  for (const e of network.edges) {
    if (e.c1 && Math.hypot(e.c1.x - first.x, e.c1.y - first.y) >= 1e-6) return true
    if (e.c2 && Math.hypot(e.c2.x - first.x, e.c2.y - first.y) >= 1e-6) return true
  }
  return false
}

function snapNetwork(network: Network, mapPoint: PointMapper = roundPoint): { network: Network; changed: boolean } {
  let changed = false
  const point = (value: { x: number; y: number }) => {
    const mapped = mapPoint(value.x, value.y)
    if (mapped.x !== value.x || mapped.y !== value.y) changed = true
    return { ...value, x: mapped.x, y: mapped.y }
  }
  const next: Network = {
    ...network,
    vertices: network.vertices.map(vertex => point(vertex) as Network['vertices'][number]),
    edges: network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: point(edge.c1) } : {}),
      ...(edge.c2 ? { c2: point(edge.c2) } : {}),
    })),
  }
  return { network: next, changed }
}

function snappedCornerSource(
  source: VectorCornerSource,
  mapPoint: PointMapper = roundPoint,
): { source: VectorCornerSource; changed: boolean } {
  const [sx, sy] = source.scale
  const anchored = cornerAnchorNetwork(source)
  const snapped = snapNetwork(anchored, mapPoint)
  if (!snapped.changed) return { source, changed: false }
  if (sx === 1 && sy === 1) {
    return { source: { ...source, network: snapped.network }, changed: true }
  }
  const unscale = (p: { x: number; y: number }) => ({ ...p, x: p.x / sx, y: p.y / sy })
  const network: Network = {
    ...snapped.network,
    vertices: snapped.network.vertices.map(v => unscale(v) as Network['vertices'][number]),
    edges: snapped.network.edges.map(edge => ({
      ...edge,
      ...(edge.c1 ? { c1: unscale(edge.c1) } : {}),
      ...(edge.c2 ? { c2: unscale(edge.c2) } : {}),
    })),
  }
  return { source: { ...source, network }, changed: true }
}

function snappedVectorGeometry(
  geometry: VectorGeometry,
  mapPoint: PointMapper = roundPoint,
): { geometry: VectorGeometry; changed: boolean } {
  if (geometry.cornerSource) {
    const snappedSource = snappedCornerSource(geometry.cornerSource, mapPoint)
    const stroke = geometry.stroke ? snapCurveCommands(geometry.stroke, mapPoint) : undefined
    if (!snappedSource.changed && !stroke?.changed) return { geometry, changed: false }
    if (snappedSource.changed) {
      try {
        const rebuilt = editVectorCornerRadii(
          { ...geometry, cornerSource: snappedSource.source },
          snappedSource.source.radii,
        )
        return {
          changed: true,
          geometry: {
            ...rebuilt,
            ...(stroke ? { stroke: stroke.commands } : {}),
          },
        }
      } catch (error) {
        void error
      }
    } else if (stroke?.changed) {
      return {
        changed: true,
        geometry: { ...geometry, stroke: stroke.commands },
      }
    }
  }
  const fill = snapCurveCommands(geometry.fill, mapPoint)
  const stroke = geometry.stroke ? snapCurveCommands(geometry.stroke, mapPoint) : undefined
  if (!fill.changed && !stroke?.changed) return { geometry, changed: false }
  const { cornerSource: _droppedCornerSource, ...rest } = geometry
  return {
    changed: true,
    geometry: {
      ...rest,
      fill: fill.commands,
      ...(stroke ? { stroke: stroke.commands } : {}),
    },
  }
}

/** Points snap in the layer's own coordinate space; the layer origin then
 * snaps in the parent's space, matching Sketch's Round to Pixel. */
function snapVectorLayer(layer: DesignNode, mapPoint: PointMapper = roundPoint): Partial<DesignNode> | undefined {
  const geometry = layer.vectorGeometry ? snappedVectorGeometry(layer.vectorGeometry, mapPoint) : undefined
  const network = layer.network ? snapNetwork(layer.network, mapPoint) : undefined
  if (network?.changed && !networkHasSpan(network.network)) return undefined
  if (!geometry?.changed && !network?.changed) return undefined
  return {
    ...(geometry?.changed ? { vectorGeometry: geometry.geometry } : {}),
    ...(network?.changed ? { network: network.network } : {}),
  }
}

type PixelPatch = { transform: Matrix; patch?: Partial<DesignNode> }

function resolvedConnectorPoint(doc: DesignDocument, endpoint: NonNullable<DesignNode['connector']>['from'], parents: ParentMap): Point {
  if (endpoint.nodeId && endpoint.anchor) {
    const target = doc.nodes[endpoint.nodeId]
    if (target) {
      return apply(worldMatrix(doc, endpoint.nodeId, parents), {
        x: target.width * endpoint.anchor.x,
        y: target.height * endpoint.anchor.y,
      })
    }
  }
  return endpoint.point
}

function snapConnector(
  doc: DesignDocument,
  layer: DesignNode,
  parents: ParentMap,
  mode: 'round' | 'fit',
): PixelPatch | undefined {
  const connector = layer.connector
  if (!connector || (connector.from.nodeId && connector.to.nodeId)) return undefined
  const parentId = parents.get(layer.id)
  const parentWorld = parentId && doc.nodes[parentId] ? worldMatrix(doc, parentId, parents) : undefined
  let toParent: Matrix | undefined
  if (parentWorld) {
    const det = parentWorld[0] * parentWorld[3] - parentWorld[1] * parentWorld[2]
    if (Number.isFinite(det) && Math.abs(det) > 1e-12) {
      try {
        const inv = inverse(parentWorld)
        if (inv.every(Number.isFinite)) toParent = inv
      } catch (error) {
        void error
      }
    }
  }
  const mapToSpace = (p: Point) => toParent ? apply(toParent, p) : p
  const mapFromSpace = (p: Point) => parentWorld && toParent ? apply(parentWorld, p) : p
  const fromSpace = mapToSpace(resolvedConnectorPoint(doc, connector.from, parents))
  const toSpace = mapToSpace(resolvedConnectorPoint(doc, connector.to, parents))
  const alignCoord = (value: number, other: number) => {
    if (mode === 'round') return snap(value)
    const stable = stableEdge(value)
    const stableOther = stableEdge(other)
    if (stable > stableOther) return Math.ceil(stable)
    return Math.floor(stable)
  }
  let changed = false
  const alignEndpoint = (
    endpoint: NonNullable<DesignNode['connector']>['from'],
    own: Point,
    other: Point,
  ) => {
    if (endpoint.nodeId) return endpoint
    const nextSpace: Point = {
      x: alignCoord(own.x, other.x),
      y: alignCoord(own.y, other.y),
    }
    if (Math.abs(nextSpace.x - own.x) <= 1e-10 && Math.abs(nextSpace.y - own.y) <= 1e-10) {
      return endpoint
    }
    changed = true
    const nextWorld = mapFromSpace(nextSpace)
    return {
      ...endpoint,
      point: {
        x: Math.abs(nextWorld.x - Math.round(nextWorld.x)) <= 1e-9 ? Math.round(nextWorld.x) : nextWorld.x,
        y: Math.abs(nextWorld.y - Math.round(nextWorld.y)) <= 1e-9 ? Math.round(nextWorld.y) : nextWorld.y,
      },
    }
  }
  const nextFrom = alignEndpoint(connector.from, fromSpace, toSpace)
  const nextTo = alignEndpoint(connector.to, toSpace, fromSpace)
  if (!changed) return undefined
  return {
    transform: layer.transform,
    patch: { connector: { ...connector, from: nextFrom, to: nextTo } },
  }
}

function snapExactInteger(value: number | undefined): number | undefined {
  if (value === undefined || !Number.isFinite(value)) return value
  const rounded = Math.round(value)
  return Math.abs(value - rounded) <= 1e-9 ? rounded : value
}

function textPathParentBounds(layer: DesignNode, matrix: Matrix): Bounds {
  return bounds(boxPoints({ x: 0, y: 0, width: layer.width, height: layer.height }).map(p => apply(matrix, p)))
}

function alignedTextPath(
  textPath: NonNullable<DesignNode['textPath']>,
  sx: number,
  sy: number,
  snapVertices: boolean,
): NonNullable<DesignNode['textPath']> {
  const scaled = (sx !== 1 || sy !== 1) ? scaleNetworkAxes(textPath.network, sx, sy) : textPath.network
  const snapped = snapVertices ? snapNetwork(scaled) : { network: scaled, changed: false }
  const network = snapped.changed && networkHasSpan(snapped.network) ? snapped.network : scaled
  const scaleAvg = (sx + sy) / 2
  const nextOffset = sx !== 1 || sy !== 1 ? textPath.offset * scaleAvg : textPath.offset
  const nextNormal = sx !== 1 || sy !== 1 ? textPath.normal * scaleAvg : textPath.normal
  return {
    ...textPath,
    network,
    offset: Number.isFinite(nextOffset) ? nextOffset : textPath.offset,
    normal: Number.isFinite(nextNormal) ? nextNormal : textPath.normal,
  }
}

function hasLockedDescendant(doc: DesignDocument, rootId: string): boolean {
  const root = doc.nodes[rootId]
  if (!root?.children.length) return false
  const seen = new Set<string>([rootId])
  const stack = [...root.children]
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const child = doc.nodes[id]
    if (!child) continue
    if (!child.instanceOrigin && child.locked) return true
    if (child.children.length) stack.push(...child.children)
  }
  return false
}

function applyPixelTransform(editor: Editor, label: string,
  transformLayer: (doc: DesignDocument, id: string, matrix: Matrix, parents: ParentMap) => Matrix | PixelPatch | undefined) {
  const { doc, page, tool, selection } = editor.state
  if (editor.readOnly || editor.interactionActive || editor.state.busy || !['select', 'scale', 'vector'].includes(tool)) return
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (protectedScope.protectedPages.has(page)) return
  // Validate the complete explicit selection before editing anything: a mixed
  // locked/unlocked or protected selection must reject as one unit rather than partially move.
  for (const id of selection) {
    if (protectedNodeReason(doc, id, protectedScope) !== null) return
    let at: string | undefined = id
    while (at && doc.nodes[at]) {
      if (doc.nodes[at].locked) return
      at = parents.get(at)
    }
    if (hasLockedDescendant(doc, id)) return
  }
  const patches = new Map<string, Partial<DesignNode>>()
  const unbindAxes = new Map<string, ('width' | 'height')[]>()
  let controlledByLayout = false
  for (const id of editor.topSelection()) {
    if (!interactivePath(doc, page, id, false, parents).length) continue
    const layer = doc.nodes[id], parent = parents.get(id)
    const flow = parent && doc.nodes[parent]?.layout
    if (flow && flow.mode !== 'none' && !layer.sizing?.absolute) {
      controlledByLayout = true
      continue
    }
    // Pixel alignment is authored in the parent's coordinate space. Using the
    // world matrix here rounded a child of a half-pixel frame to its world
    // edge and left the local coordinate at .5; it also introduced shear when
    // the layer itself was rotated.
    const matrix = layer.transform
    const result = transformLayer(doc, id, matrix, parents)
    if (!result) continue
    const transform = Array.isArray(result) ? result : result.transform
    const extra = Array.isArray(result) ? undefined : result.patch
    const sx = Math.hypot(transform[0], transform[1]) / Math.hypot(layer.transform[0], layer.transform[1])
    const sy = Math.hypot(transform[2], transform[3]) / Math.hypot(layer.transform[2], layer.transform[3])
    const axes = (['width', 'height'] as const).filter((_, i) => {
      const ratio = i === 0 ? sx : sy
      return Math.abs(ratio - 1) > 1e-10
    })
    const base = axes.length ? resizedNode(layer, transform, axes, true) : { transform }
    if (axes.length) {
      if (base.width !== undefined) base.width = snapExactInteger(base.width)
      if (base.height !== undefined) base.height = snapExactInteger(base.height)
      if (layer.textPath && !extra?.textPath) {
        const rotated = Math.abs(layer.transform[0]) > 1e-9 && Math.abs(layer.transform[1]) > 1e-9
        base.textPath = alignedTextPath(layer.textPath, sx, sy, !rotated)
      }
    }
    const merged: Partial<DesignNode> = extra ? { ...base, ...extra } : base
    const changedDimAxes: ('width' | 'height')[] = [...axes]
    if (merged.width !== undefined && Math.abs(merged.width - layer.width) > 1e-9 && !changedDimAxes.includes('width')) {
      changedDimAxes.push('width')
    }
    if (merged.height !== undefined && Math.abs(merged.height - layer.height) > 1e-9 && !changedDimAxes.includes('height')) {
      changedDimAxes.push('height')
    }
    const parentNode = parent ? doc.nodes[parent] : undefined
    if (changedDimAxes.length && parentNode && layer.sizing) {
      const nextSizing = { ...defaultSizing(), ...(merged.sizing ?? layer.sizing) }
      let restoredRelative = false
      for (const axis of changedDimAxes) {
        if (layer.sizing[axis] !== 'relative') continue
        const capacity = relativeBase(doc, parentNode, layer, axis)
        const dim = (axis === 'width' ? merged.width : merged.height) ?? layer[axis]
        const ratio = capacity > 0 && Number.isFinite(capacity) ? dim / capacity : NaN
        if (Number.isFinite(ratio) && ratio >= 0 && ratio <= 100) {
          nextSizing[axis] = 'relative'
          if (axis === 'width') nextSizing.widthRatio = ratio
          else nextSizing.heightRatio = ratio
          restoredRelative = true
        }
      }
      if (restoredRelative) merged.sizing = nextSizing
    }
    if (layer.repeat && merged.transform) {
      const nextRepeat = repeatAfterLocalTransform(layer.transform, merged.transform, merged.repeat ?? layer.repeat)
      const px = snapExactInteger(nextRepeat.pivot.x)
      const py = snapExactInteger(nextRepeat.pivot.y)
      merged.repeat = {
        ...nextRepeat,
        pivot: { x: px ?? nextRepeat.pivot.x, y: py ?? nextRepeat.pivot.y },
      }
    }
    patches.set(id, merged)
    if (changedDimAxes.length && layer.kind !== 'group') unbindAxes.set(id, changedDimAxes)
  }
  if (patches.size)
    editor.update([...patches.keys()], (layer, draft) => {
      const beforeLayer = doc.nodes[layer.id]
      Object.assign(layer, patches.get(layer.id))
      const axes = unbindAxes.get(layer.id)
      if (axes?.length) unbindNodeProperties(layer, axes)
      if (beforeLayer) {
        rebaseNodeLocalGeometryAnimations(draft, beforeLayer, layer, {
          syncNetwork: !!(layer.network || layer.vectorGeometry),
        })
      }
    }, label)
  else if (controlledByLayout)
    editor.notify(translateProfessional('层叠布局控制所选图层的位置，无法单独对齐到像素', interfacePreference.getSnapshot().locale))
}

export function fitSelectionToPixelBounds(editor: Editor) {
  applyPixelTransform(editor, translateProfessional('贴合像素边界', interfacePreference.getSnapshot().locale), (doc, id, matrix, parents) => {
    const layer = doc.nodes[id]
    if (layer?.connector) return snapConnector(doc, layer, parents, 'fit')
    const rotated = Math.abs(matrix[0]) > 1e-9 && Math.abs(matrix[1]) > 1e-9
    const box = layer?.textPath ? textPathParentBounds(layer, matrix) : selectionParentBounds(doc, id, matrix)
    const left = stableEdge(box.x), top = stableEdge(box.y)
    const right = stableEdge(box.x + box.width), bottom = stableEdge(box.y + box.height)
    const x = Math.floor(left), y = Math.floor(top), r = Math.ceil(right), b = Math.ceil(bottom)
    // Fit authored vector layers by aligning vertices directly to whole pixels
    // rather than applying a fractional matrix scale that re-introduces subpixel
    // interior coordinates (#8052).
    if (layer && (layer.vectorGeometry || layer.network)) {
      const hugWidth = layer.sizing?.width === 'hug'
      const hugHeight = layer.sizing?.height === 'hug'
      const swappedAxes = Math.abs(matrix[0]) <= 1e-9 && Math.abs(matrix[1]) > 1e-9
      const scaleX = Math.hypot(matrix[0], matrix[1])
      const scaleY = Math.hypot(matrix[2], matrix[3])
      const unitAxisAligned = !rotated && Math.abs(scaleX - 1) <= 1e-9 && Math.abs(scaleY - 1) <= 1e-9
      const localBox = selectionLocalBounds(doc, id)
      let mapPoint: PointMapper = roundPoint
      if (unitAxisAligned) {
        const targetLocalW = swappedAxes ? b - y : r - x
        const targetLocalH = swappedAxes ? r - x : b - y
        const lsx = !hugWidth && localBox.width > 1e-9 && targetLocalW > 0 ? targetLocalW / localBox.width : 1
        const lsy = !hugHeight && localBox.height > 1e-9 && targetLocalH > 0 ? targetLocalH / localBox.height : 1
        const originX = snap(localBox.x)
        const originY = snap(localBox.y)
        mapPoint = (px, py) => ({
          x: snap(originX + (px - localBox.x) * lsx),
          y: snap(originY + (py - localBox.y) * lsy),
        })
      } else if (!rotated && scaleX > 1e-9 && scaleY > 1e-9) {
        const targetSpanX = swappedAxes ? b - y : r - x
        const targetSpanY = swappedAxes ? r - x : b - y
        const lsx = !hugWidth && localBox.width > 1e-9 && targetSpanX > 0 ? (targetSpanX / scaleX) / localBox.width : 1
        const lsy = !hugHeight && localBox.height > 1e-9 && targetSpanY > 0 ? (targetSpanY / scaleY) / localBox.height : 1
        mapPoint = (px, py) => {
          const sxCoord = localBox.x + snap((px - localBox.x) * lsx * scaleX) / scaleX
          const syCoord = localBox.y + snap((py - localBox.y) * lsy * scaleY) / scaleY
          return {
            x: Math.abs(sxCoord - px) <= 1e-10 ? px : sxCoord,
            y: Math.abs(syCoord - py) <= 1e-10 ? py : syCoord,
          }
        }
      }
      const geometry = snapVectorLayer(layer, mapPoint)
      const measuredDoc = geometry ? { ...doc, nodes: { ...doc.nodes, [id]: { ...layer, ...geometry } } } : doc
      const afterLocal = selectionLocalBounds(measuredDoc, id)
      const nextWidth = afterLocal.width > 1e-9 ? (snapExactInteger(afterLocal.width) ?? afterLocal.width) : layer.width
      const nextHeight = afterLocal.height > 1e-9 ? (snapExactInteger(afterLocal.height) ?? afterLocal.height) : layer.height
      const widthChanged = Math.abs(nextWidth - layer.width) > 1e-9
      const heightChanged = Math.abs(nextHeight - layer.height) > 1e-9
      const afterBox = selectionParentBounds(measuredDoc, id, matrix)
      const dx = x - afterBox.x, dy = y - afterBox.y
      const moved = Math.abs(dx) > 1e-10 || Math.abs(dy) > 1e-10
      if (!geometry && !moved && !widthChanged && !heightChanged) return
      const transform = moved ? multiply([1, 0, 0, 1, dx, dy], matrix) : matrix
      const patch: Partial<DesignNode> = {
        ...(geometry ?? {}),
        ...(widthChanged ? { width: nextWidth } : {}),
        ...(heightChanged ? { height: nextHeight } : {}),
      }
      return Object.keys(patch).length ? { transform, patch } : { transform }
    }
    if (x === left && y === top && r === right && b === bottom) {
      if (layer?.textPath && !rotated) {
        const snapped = snapNetwork(layer.textPath.network)
        if (snapped.changed && networkHasSpan(snapped.network)) {
          return { transform: matrix, patch: { textPath: { ...layer.textPath, network: snapped.network } } }
        }
      }
      return
    }
    const hugWidth = layer?.sizing?.width === 'hug'
    const hugHeight = layer?.sizing?.height === 'hug'
    // Never write a non-unit scale matrix onto a group container (#4944) or
    // collapse content-driven Hug axes into Fixed (#7096).
    if (layer?.kind === 'group' || (hugWidth && hugHeight)) {
      if (x === left && y === top) return
      return multiply([1, 0, 0, 1, x - box.x, y - box.y], matrix)
    }
    // Non-axis-aligned rotated layers cannot accept unequal parent-axis scale
    // without introducing permanent parallelogram shear (#4944, #4948).
    if (rotated && (hugWidth || hugHeight)) {
      if (x === left && y === top) return
      return multiply([1, 0, 0, 1, x - box.x, y - box.y], matrix)
    }
    const swappedAxes = Math.abs(matrix[0]) <= 1e-9 && Math.abs(matrix[1]) > 1e-9
    const lockParentX = swappedAxes ? hugHeight : hugWidth
    const lockParentY = swappedAxes ? hugWidth : hugHeight
    const sx = !lockParentX && box.width > 0 && right > left ? (r - x) / box.width : 1
    const sy = !lockParentY && box.height > 0 && bottom > top ? (b - y) / box.height : 1
    if (sx === 1 && sy === 1 && x === left && y === top) return
    if (rotated && Math.abs(sx - sy) > 1e-9) {
      // Scale the two local basis vectors independently, keeping their
      // directions. Solve the two projected spans for the new side lengths.
      const [a, bAxis, c, d] = matrix
      const determinant = Math.abs(a * d) - Math.abs(bAxis * c)
      const magnitude = Math.hypot(a, bAxis) * Math.hypot(c, d)
      if (layer.width > 0 && layer.height > 0 && !layer.network && !layer.vectorGeometry && !layer.textPath &&
          !layer.pathOffset && Math.abs(determinant) > 1e-6 * magnitude) {
        const width = ((r - x) * Math.abs(d) - (b - y) * Math.abs(c)) / determinant
        const height = ((b - y) * Math.abs(a) - (r - x) * Math.abs(bAxis)) / determinant
        // Near a diagonal an exact solve can turn a one-pixel correction
        // into a drastic resize. Reject that solution.
        if (width > 0 && height > 0 && Math.abs(width - layer.width) * Math.hypot(a, bAxis) <= 4 &&
            Math.abs(height - layer.height) * Math.hypot(c, d) <= 4) {
          const px = x - Math.min(0, a * width) - Math.min(0, c * height)
          const py = y - Math.min(0, bAxis * width) - Math.min(0, d * height)
          return [a * width / layer.width, bAxis * width / layer.width, c * height / layer.height, d * height / layer.height, px, py]
        }
      }
      // Singular projections cannot fit both spans. Inscribe the result
      // in the rounded box without expanding again on repeated invocation.
      const uniform = Math.min(sx, sy)
      const cx = box.x + box.width / 2, cy = box.y + box.height / 2
      const targetCx = (x + r) / 2, targetCy = (y + b) / 2
      if (stableEdge(uniform) === 1 && Math.abs(cx - targetCx) < 1e-9 && Math.abs(cy - targetCy) < 1e-9) return
      return multiply([uniform, 0, 0, uniform, targetCx - cx * uniform, targetCy - cy * uniform], matrix)
    }
    return multiply([sx, 0, 0, sy, x - box.x * sx, y - box.y * sy], matrix)
  })
}

const geometryMin = (patch: Partial<DesignNode>): Point => {
  const points: Point[] = []
  for (const vertex of patch.network?.vertices ?? []) points.push({ x: vertex.x, y: vertex.y })
  for (const command of patch.vectorGeometry?.fill ?? []) {
    if (command === 'close') continue
    const values = 'move' in command ? command.move
      : 'line' in command ? command.line
        : 'quad' in command ? command.quad : command.cubic
    for (let at = 0; at + 1 < values.length; at += 2) points.push({ x: values[at], y: values[at + 1] })
  }
  for (const command of patch.vectorGeometry?.stroke ?? []) {
    if (command === 'close') continue
    const values = 'move' in command ? command.move
      : 'line' in command ? command.line
        : 'quad' in command ? command.quad : command.cubic
    for (let at = 0; at + 1 < values.length; at += 2) points.push({ x: values[at], y: values[at + 1] })
  }
  return {
    x: points.length ? Math.min(...points.map(point => point.x)) : 0,
    y: points.length ? Math.min(...points.map(point => point.y)) : 0,
  }
}

export function roundSelectionToPixels(editor: Editor) {
  applyPixelTransform(editor, translateProfessional('四舍五入到像素', interfacePreference.getSnapshot().locale), (doc, id, matrix, parents) => {
    const layer = doc.nodes[id]
    if (layer?.connector) return snapConnector(doc, layer, parents, 'round')
    // Authored vector points round in layer space. Scaling the box to round
    // its bounds multiplied the same fractional points and left them
    // fractional after Sketch's ⇧⌘P.
    if (layer && (layer.vectorGeometry || layer.network)) {
      const geometry = snapVectorLayer(layer)
      // Measure the tight parent-space bounds after any local point snapping
      // instead of mapping localMin through the transform (which teleports
      // rotated/flipped vectors by -W/-H and shifts on off-curve handles, #4944/#4948).
      const measuredDoc = geometry ? { ...doc, nodes: { ...doc.nodes, [id]: { ...layer, ...geometry } } } : doc
      const localBox = selectionLocalBounds(measuredDoc, id)
      const nextWidth = localBox.width > 1e-9 ? (snapExactInteger(localBox.width) ?? localBox.width) : layer.width
      const nextHeight = localBox.height > 1e-9 ? (snapExactInteger(localBox.height) ?? localBox.height) : layer.height
      const widthChanged = Math.abs(nextWidth - layer.width) > 1e-9
      const heightChanged = Math.abs(nextHeight - layer.height) > 1e-9
      const box = selectionParentBounds(measuredDoc, id, matrix)
      const targetX = nearestPixel(box.x), targetY = nearestPixel(box.y)
      const dx = targetX - box.x, dy = targetY - box.y
      const moved = Math.abs(dx) > 1e-10 || Math.abs(dy) > 1e-10
      if (!geometry && !moved && !widthChanged && !heightChanged) return
      const transform = moved ? multiply([1, 0, 0, 1, dx, dy], matrix) : matrix
      const patch: Partial<DesignNode> = {
        ...(geometry ?? {}),
        ...(widthChanged ? { width: nextWidth } : {}),
        ...(heightChanged ? { height: nextHeight } : {}),
      }
      return Object.keys(patch).length ? { transform, patch } : { transform }
    }
    // A group must never gain a fractional scale just to round its bounds:
    // that turns integer children into subpixels and makes Sketch export
    // reject the container. Snap its origin and leave descendants. Frames,
    // sections, graphics and instances carry authored width/height and use the
    // exact-pixel path below so their dimensions round without scaling children.
    if (layer?.kind === 'group') {
      const box = selectionParentBounds(doc, id, matrix)
      const targetX = nearestPixel(box.x), targetY = nearestPixel(box.y)
      if (targetX === stableEdge(box.x) && targetY === stableEdge(box.y)) return
      // Translate in the parent's coordinate space; right-multiplying rotates
      // the correction for a rotated container and moves it along the wrong axis.
      return multiply([1, 0, 0, 1, targetX - box.x, targetY - box.y], matrix)
    }
    const local = layer?.textPath
      ? { x: 0, y: 0, width: layer.width, height: layer.height }
      : selectionLocalBounds(doc, id)
    const { x, y } = layer?.textPath ? textPathParentBounds(layer, matrix) : selectionParentBounds(doc, id, matrix)
    const width = stableEdge(local.width * Math.hypot(matrix[0], matrix[1]))
    const height = stableEdge(local.height * Math.hypot(matrix[2], matrix[3]))
    const hugWidth = layer?.sizing?.width === 'hug'
    const hugHeight = layer?.sizing?.height === 'hug'
    const sx = !hugWidth && width > 0 ? Math.max(1, nearestPixel(width)) / width : 1
    const sy = !hugHeight && height > 0 ? Math.max(1, nearestPixel(height)) / height : 1
    const targetX = nearestPixel(x), targetY = nearestPixel(y)
    if (sx === 1 && sy === 1 && targetX === stableEdge(x) && targetY === stableEdge(y)) {
      if (layer?.textPath) {
        const rotated = Math.abs(matrix[0]) > 1e-9 && Math.abs(matrix[1]) > 1e-9
        if (!rotated) {
          const snapped = snapNetwork(layer.textPath.network)
          if (snapped.changed && networkHasSpan(snapped.network)) {
            return { transform: matrix, patch: { textPath: { ...layer.textPath, network: snapped.network } } }
          }
        }
      }
      return
    }
    // Size follows the layer's own axes. Position follows the canvas bounds.
    const resized = multiply(matrix, [sx, 0, 0, sy, 0, 0])
    const next = layer?.textPath ? textPathParentBounds(layer, resized) : selectionParentBounds(doc, id, resized)
    resized[4] += targetX - next.x
    resized[5] += targetY - next.y
    return resized
  })
}

import { selectionLocalBounds, selectionParentBounds } from './canvas-view'
import type { Editor } from './engine'
import { apply, multiply } from './geometry'
import type { CurveCommand, DesignDocument, DesignNode, Matrix, Network, Point, VectorGeometry } from './model'
import { interactivePath } from './selection-hierarchy'
import { resizedNode } from './selection-properties'
import { nearestPixel, stablePixelEdge as stableEdge } from './commands/affine'
import { unbindNodeProperties } from './node-bindings'

function snap(value: number) {
  return Number.isFinite(value) ? nearestPixel(value) : value
}

/** Round authored vector points to whole pixels. Rounding the layer's scale
 * instead would rescale every point proportionally and leave the fraction in
 * the point coordinates; Sketch rounds the points themselves. */
function snapCurveCommands(commands: readonly CurveCommand[]): { commands: CurveCommand[]; changed: boolean } {
  let changed = false
  const snapAt = (values: number[]) => values.map(value => {
    const next = snap(value)
    if (next !== value) changed = true
    return next
  })
  const out = commands.map((command): CurveCommand => {
    if (command === 'close') return command
    if ('move' in command) return { move: snapAt(command.move) as [number, number] }
    if ('line' in command) return { line: snapAt(command.line) as [number, number] }
    if ('quad' in command) return { quad: snapAt(command.quad) as [number, number, number, number] }
    return { cubic: snapAt(command.cubic) as [number, number, number, number, number, number] }
  })
  return { commands: out, changed }
}

function snapNetwork(network: Network): { network: Network; changed: boolean } {
  let changed = false
  const point = (value: { x: number; y: number }) => {
    const x = snap(value.x), y = snap(value.y)
    if (x !== value.x || y !== value.y) changed = true
    return { ...value, x, y }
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

function snappedVectorGeometry(geometry: VectorGeometry): { geometry: VectorGeometry; changed: boolean } {
  const fill = snapCurveCommands(geometry.fill)
  const stroke = geometry.stroke ? snapCurveCommands(geometry.stroke) : undefined
  if (!fill.changed && !stroke?.changed) return { geometry, changed: false }
  return {
    changed: true,
    geometry: {
      ...geometry,
      fill: fill.commands,
      ...(stroke ? { stroke: stroke.commands } : {}),
      // cornerSource is the source corner recipe, not a second render contour;
      // snapping its points would silently detach radii from the rendered curves.
      ...(geometry.cornerSource ? { cornerSource: geometry.cornerSource } : {}),
    },
  }
}

/** Points snap in the layer's own coordinate space; the layer origin then
 * snaps in the parent's space, matching Sketch's Round to Pixel. */
function snapVectorLayer(layer: DesignNode): Partial<DesignNode> | undefined {
  const geometry = layer.vectorGeometry ? snappedVectorGeometry(layer.vectorGeometry) : undefined
  const network = layer.network ? snapNetwork(layer.network) : undefined
  if (!geometry?.changed && !network?.changed) return undefined
  return {
    ...(geometry?.changed ? { vectorGeometry: geometry.geometry } : {}),
    ...(network?.changed ? { network: network.network } : {}),
  }
}

type PixelPatch = { transform: Matrix; patch?: Partial<DesignNode> }

function applyPixelTransform(editor: Editor, label: string,
  transformLayer: (doc: DesignDocument, id: string, matrix: Matrix) => Matrix | PixelPatch | undefined) {
  const { doc, page, tool, selection } = editor.state
  if (editor.interactionActive || editor.state.busy || !['select', 'scale', 'vector'].includes(tool)) return
  const parents = editor.parentMap(doc)
  // Validate the complete explicit selection before editing anything: a mixed
  // locked/unlocked selection must reject as one unit rather than partially move.
  for (const id of selection) {
    let at: string | undefined = id
    while (at && doc.nodes[at]) {
      if (doc.nodes[at].locked) return
      at = parents.get(at)
    }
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
    const result = transformLayer(doc, id, matrix)
    if (!result) continue
    const transform = Array.isArray(result) ? result : result.transform
    const extra = Array.isArray(result) ? undefined : result.patch
    const axes = (['width', 'height'] as const).filter((_, i) => {
      const at = i * 2
      return Math.abs(Math.hypot(transform[at], transform[at + 1]) /
        Math.hypot(layer.transform[at], layer.transform[at + 1]) - 1) > 1e-10
    })
    const base = axes.length ? resizedNode(layer, transform, axes, true) : { transform }
    patches.set(id, extra ? { ...base, ...extra } : base)
    if (axes.length && layer.kind !== 'group') unbindAxes.set(id, [...axes])
  }
  if (patches.size)
    editor.update([...patches.keys()], layer => {
      Object.assign(layer, patches.get(layer.id))
      const axes = unbindAxes.get(layer.id)
      if (axes?.length) unbindNodeProperties(layer, axes)
    }, label)
  else if (controlledByLayout)
    editor.notify('层叠布局控制所选图层的位置，无法单独对齐到像素')
}

export function fitSelectionToPixelBounds(editor: Editor) {
  applyPixelTransform(editor, '贴合像素边界', (doc, id, matrix) => {
    const layer = doc.nodes[id]
    const box = selectionParentBounds(doc, id, matrix)
    const left = stableEdge(box.x), top = stableEdge(box.y)
    const right = stableEdge(box.x + box.width), bottom = stableEdge(box.y + box.height)
    const x = Math.floor(left), y = Math.floor(top), r = Math.ceil(right), b = Math.ceil(bottom)
    if (x === left && y === top && r === right && b === bottom) return
    // Never write a non-unit scale matrix onto a group container (#4944).
    if (layer?.kind === 'group') {
      if (x === left && y === top) return
      return multiply([1, 0, 0, 1, x - box.x, y - box.y], matrix)
    }
    const sx = box.width > 0 && right > left ? (r - x) / box.width : 1
    const sy = box.height > 0 && bottom > top ? (b - y) / box.height : 1
    // Non-axis-aligned rotated layers cannot accept unequal parent-axis scale
    // without introducing permanent parallelogram shear (#4944, #4948).
    const rotated = Math.abs(matrix[0]) > 1e-9 && Math.abs(matrix[1]) > 1e-9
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
  applyPixelTransform(editor, '四舍五入到像素', (doc, id, matrix) => {
    const layer = doc.nodes[id]
    // Authored vector points round in layer space. Scaling the box to round
    // its bounds multiplied the same fractional points and left them
    // fractional after Sketch's ⇧⌘P.
    if (layer && (layer.vectorGeometry || layer.network)) {
      const geometry = snapVectorLayer(layer)
      // Measure the tight parent-space bounds after any local point snapping
      // instead of mapping localMin through the transform (which teleports
      // rotated/flipped vectors by -W/-H and shifts on off-curve handles, #4944/#4948).
      const measuredDoc = geometry ? { ...doc, nodes: { ...doc.nodes, [id]: { ...layer, ...geometry } } } : doc
      const box = selectionParentBounds(measuredDoc, id, matrix)
      const targetX = nearestPixel(box.x), targetY = nearestPixel(box.y)
      const dx = targetX - box.x, dy = targetY - box.y
      const moved = Math.abs(dx) > 1e-10 || Math.abs(dy) > 1e-10
      if (!geometry && !moved) return
      const transform = moved ? multiply([1, 0, 0, 1, dx, dy], matrix) : matrix
      return geometry ? { transform, patch: geometry } : { transform }
    }
    // A group must never gain a fractional scale just to round its bounds:
    // that turns integer children into subpixels and makes Sketch export
    // reject the container. Snap its origin and leave descendants. Frames,
    // sections, graphics and instances carry authored width/height and use the
    // exact-pixel path below so their dimensions round without scaling children.
    if (layer && layer.kind === 'group' && layer.children.length) {
      const box = selectionParentBounds(doc, id, matrix)
      const targetX = nearestPixel(box.x), targetY = nearestPixel(box.y)
      if (targetX === stableEdge(box.x) && targetY === stableEdge(box.y)) return
      // Translate in the parent's coordinate space; right-multiplying rotates
      // the correction for a rotated container and moves it along the wrong axis.
      return multiply([1, 0, 0, 1, targetX - box.x, targetY - box.y], matrix)
    }
    const local = selectionLocalBounds(doc, id)
    const { x, y } = selectionParentBounds(doc, id, matrix)
    const width = stableEdge(local.width * Math.hypot(matrix[0], matrix[1]))
    const height = stableEdge(local.height * Math.hypot(matrix[2], matrix[3]))
    const sx = width > 0 ? Math.max(1, nearestPixel(width)) / width : 1
    const sy = height > 0 ? Math.max(1, nearestPixel(height)) / height : 1
    const targetX = nearestPixel(x), targetY = nearestPixel(y)
    if (sx === 1 && sy === 1 && targetX === stableEdge(x) && targetY === stableEdge(y)) return
    // Size follows the layer's own axes. Position follows the canvas bounds.
    const resized = multiply(matrix, [sx, 0, 0, sy, 0, 0])
    const next = selectionParentBounds(doc, id, resized)
    resized[4] += targetX - next.x
    resized[5] += targetY - next.y
    return resized
  })
}

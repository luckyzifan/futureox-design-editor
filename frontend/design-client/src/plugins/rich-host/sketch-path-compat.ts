import { allParents, bounds, contoursToNetwork } from '../../geometry'
import { kernelModuleReady } from '../../kernel/module'
import { kernelGeometryJson } from '../../kernel/picking'
import { node as createNode, paint, type DesignDocument, type DesignNode, type Point } from '../../model'
import { PluginApiError } from './errors'
import { shortText } from './value-guards'

const PATH_KINDS = new Set(['rectangle', 'ellipse', 'polygon', 'star', 'vector'])
const MAX_CONTOURS = 256
const MAX_POINTS = 8192
const MAX_COORDINATE = 1e7

type SketchPathPayload = {
  contours: Point[][]
  parentId?: string
}

function parsePoint(value: unknown, label: string): Point {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PluginApiError('invalid_value', `${label} must be a point`)
  }
  const rec = value as Record<string, unknown>
  const x = rec.x
  const y = rec.y
  if (typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > MAX_COORDINATE ||
      typeof y !== 'number' || !Number.isFinite(y) || Math.abs(y) > MAX_COORDINATE) {
    throw new PluginApiError('invalid_value', `${label} coordinates must be finite and bounded`)
  }
  return { x, y }
}

function parsePath(value: unknown, label: string): SketchPathPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PluginApiError('invalid_value', `${label} must be a Sketch path`)
  }
  const rec = value as Record<string, unknown>
  if (!Array.isArray(rec.contours)) throw new PluginApiError('invalid_value', `${label} must contain contours`)
  if (rec.contours.length > MAX_CONTOURS) throw new PluginApiError('plugin_limit', `${label} has too many contours`)
  let total = 0
  const contours: Point[][] = []
  for (let i = 0; i < rec.contours.length; i++) {
    const contour = rec.contours[i]
    if (!Array.isArray(contour)) throw new PluginApiError('invalid_value', `${label} contour must be an array`)
    total += contour.length
    if (total > MAX_POINTS) throw new PluginApiError('plugin_limit', `${label} has too many points`)
    const points = contour.map((point, index) => parsePoint(point, `${label} contour ${i} point ${index}`))
    if (points.length >= 3) contours.push(points)
  }
  const rawParent = rec.parentId
  const parentId = typeof rawParent === 'string' && rawParent.length > 0
    ? shortText(rawParent, `${label} parentId`, 80)
    : undefined
  return { contours, ...(parentId ? { parentId } : {}) }
}

function vectorForContours(contours: Point[][]): DesignNode {
  if (!contours.length) throw new PluginApiError('invalid_value', 'Path has no fillable contours')
  const box = bounds(contours.flat())
  if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) {
    throw new PluginApiError('geometry_unavailable', 'Path geometry is not finite')
  }
  const vector = createNode('vector', 0, 0, Math.max(0.01, box.width), Math.max(0.01, box.height))
  vector.transform = [1, 0, 0, 1, 0, 0]
  vector.network = contoursToNetwork(contours)
  vector.fills = [paint('#000000')]
  vector.strokes = []
  vector.effects = []
  return vector
}

function runGeometry(nodes: DesignNode[], operation: 'union' | 'subtract' | 'intersect'): Point[][][] {
  if (!kernelModuleReady()) throw new PluginApiError('kernel_unavailable', 'Local geometry kernel is not ready')
  try {
    return JSON.parse(kernelGeometryJson(JSON.stringify({ operation, nodes }))) as Point[][][]
  } catch (error) {
    throw new PluginApiError('geometry_unavailable', error instanceof Error ? error.message : 'Local geometry failed')
  }
}

function sketchLayerPath(document: DesignDocument, id: string): SketchPathPayload {
  const node = document.nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
  if (!PATH_KINDS.has(node.kind) || node.connector || node.vectorBrush || node.textPath || node.pathOffset ||
      (node.kind === 'vector' && node.booleanOperation)) {
    throw new PluginApiError('unsupported_api', 'pathInFrameWithTransforms supports closed primitive and vector shape layers only')
  }
  const parentId = allParents(document).get(id)
  // Node geometry is parent-local, which is the coordinate space Sketch's
  // legacy path bridge and layerWithPath operate in.
  const operand: DesignNode = { ...node, children: [], mask: false }
  const contours = runGeometry([operand], 'union')[0] ?? []
  return { contours, ...(parentId ? { parentId } : {}) }
}

function booleanPaths(leftRaw: unknown, rightRaw: unknown, operation: 'subtract' | 'intersect'): SketchPathPayload | null {
  if (operation !== 'subtract' && operation !== 'intersect') {
    throw new PluginApiError('unsupported_api', 'Sketch path boolean supports subtract and intersect')
  }
  const left = parsePath(leftRaw, 'left path')
  const right = parsePath(rightRaw, 'right path')
  if (left.parentId && right.parentId && left.parentId !== right.parentId) {
    throw new PluginApiError('unsupported_api', 'Sketch path booleans require shapes in the same parent container')
  }
  const parentId = left.parentId ?? right.parentId
  if (!left.contours.length) return null
  if (!right.contours.length) {
    return operation === 'subtract' ? { contours: left.contours, ...(parentId ? { parentId } : {}) } : null
  }
  const result = runGeometry([vectorForContours(left.contours), vectorForContours(right.contours)], operation)[0] ?? []
  if (!result.length) return null
  return { contours: result, ...(parentId ? { parentId } : {}) }
}

export function handleSketchPathHostOp(
  op: string,
  body: Record<string, unknown>,
  ctx: {
    sketchCompatibility: boolean
    stagedDocument: () => DesignDocument
  },
): { handled: boolean; value?: unknown } {
  if (op !== 'sketchLayerPath' && op !== 'sketchPathBoolean') return { handled: false }
  if (!ctx.sketchCompatibility) {
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  }
  if (op === 'sketchLayerPath') {
    const id = shortText(body.id, 'id', 80)
    return { handled: true, value: sketchLayerPath(ctx.stagedDocument(), id) }
  }
  const operation = body.operation
  if (operation !== 'subtract' && operation !== 'intersect') {
    throw new PluginApiError('unsupported_api', 'Sketch path boolean supports subtract and intersect')
  }
  return {
    handled: true,
    value: booleanPaths(body.left, body.right, operation),
  }
}

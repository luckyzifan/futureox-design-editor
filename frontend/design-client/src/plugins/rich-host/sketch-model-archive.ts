import type { DesignDocument, DesignNode, StrokeMarker } from '../../model'
import { PluginApiError } from './errors'
import { shortText } from './value-guards'

const SUPPORTED_SHAPE_KINDS = new Set(['rectangle', 'ellipse', 'polygon', 'star', 'line', 'vector'])
const MAX_ARCHIVE_POINTS = 4096

/** Legacy Sketch decoration enum used by SelectPlus: 0 line/no marker, 2 arrow. */
const DECORATION_CODES: Record<StrokeMarker, number> = {
  none: 0,
  arrow: 2,
  triangle: 2,
  'reversed-triangle': 2,
  bar: 3,
  circle: 4,
  'open-circle': 4,
  diamond: 5,
  square: 6,
  'open-square': 6,
}

function decorationCode(node: DesignNode): number {
  const stroke = node.strokes.find(candidate => candidate.visible !== false && candidate.paint.visible !== false) ?? node.strokes[0]
  if (!stroke || !stroke.endMarker) return 0
  return DECORATION_CODES[stroke.endMarker] ?? 0
}

function boundedPoints(count: number): Array<Record<string, unknown>> {
  const total = Math.max(0, Math.min(MAX_ARCHIVE_POINTS, Math.trunc(count)))
  if (!total) return []
  return Array.from({ length: total }, (_unused, index) => {
    const angle = (index / total) * Math.PI * 2 - Math.PI / 2
    const x = Math.round((0.5 + 0.5 * Math.cos(angle)) * 1e6) / 1e6
    const y = Math.round((0.5 + 0.5 * Math.sin(angle)) * 1e6) / 1e6
    return {
      _class: 'curvePoint',
      point: `{${x}, ${y}}`,
      curveMode: 1,
      hasCurveFrom: false,
      hasCurveTo: false,
      cornerRadius: 0,
    }
  })
}

function shapePathDescriptor(node: DesignNode): { innerClass: string; points: Array<Record<string, unknown>> } | null {
  if (!SUPPORTED_SHAPE_KINDS.has(node.kind)) return null
  if (node.kind === 'rectangle' && node.bindings?.sketchSourceBitmap === 'true') return null
  if (node.kind === 'rectangle') return { innerClass: 'rectangle', points: boundedPoints(4) }
  if (node.kind === 'ellipse') return { innerClass: 'oval', points: boundedPoints(4) }
  if (node.kind === 'polygon') {
    const points = Math.max(3, Math.min(128, Math.trunc(node.points || 3)))
    return { innerClass: points === 3 ? 'triangle' : 'polygon', points: boundedPoints(points) }
  }
  if (node.kind === 'star') {
    const points = Math.max(3, Math.min(128, Math.trunc(node.points || 5))) * 2
    return { innerClass: 'star', points: boundedPoints(points) }
  }
  if (node.kind === 'line') {
    return { innerClass: 'shapePath', points: boundedPoints(2) }
  }
  const vertices = node.network?.vertices.length ?? 0
  const edges = node.network?.edges.length ?? 0
  if (vertices === 3 && edges === 3) {
    return { innerClass: 'triangle', points: boundedPoints(3) }
  }
  return { innerClass: 'shapePath', points: boundedPoints(vertices) }
}

function styleArchive(node: DesignNode): Record<string, unknown> {
  return {
    _class: 'style',
    endDecorationType: decorationCode(node),
    startDecorationType: 0,
    sharedObjectID: node.styleRefs?.fills ?? node.styleRefs?.strokes ?? null,
  }
}

function layerArchive(node: DesignNode): Record<string, unknown> {
  const path = shapePathDescriptor(node)
  if (!path) {
    throw new PluginApiError(
      'unsupported_api',
      'Sketch immutableModelObject() archive only supports local rectangle, oval, triangle, polygon, star, line and vector shape layers',
    )
  }
  return {
    _class: 'shapeGroup',
    do_objectID: node.id,
    name: node.name,
    isVisible: node.visible !== false,
    isLocked: Boolean(node.locked),
    layers: [
      {
        _class: path.innerClass,
        name: node.name,
        points: path.points,
        isClosed: node.kind !== 'line',
      },
    ],
    style: styleArchive(node),
  }
}

export function handleSketchModelArchiveHostOp(
  op: string,
  body: Record<string, unknown>,
  ctx: { sketchCompatibility: boolean; stagedDocument: () => DesignDocument },
): { handled: boolean; value?: unknown } {
  if (op !== 'sketchModelArchive') return { handled: false }
  if (!ctx.sketchCompatibility) {
    throw new PluginApiError('unsupported_api', 'Available only to the local Sketch plugin adapter')
  }
  const id = shortText(body.id, 'id', 80)
  const target = body.target
  if (target !== 'layer' && target !== 'style') {
    throw new PluginApiError('invalid_value', 'Sketch model archive target must be layer or style')
  }
  const node = ctx.stagedDocument().nodes[id]
  if (!node) throw new PluginApiError('not_found', 'Layer does not exist')
  const archive = target === 'style' ? styleArchive(node) : layerArchive(node)
  return { handled: true, value: { json: JSON.stringify(archive) } }
}

export const SKETCH_MODEL_ARCHIVE_SHIM = String.raw`
  const __sketchLocalModelJson = new WeakMap()
  function __freezeLocalModel(value, depth) {
    if (!value || typeof value !== 'object' || depth > 12) return value
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) __freezeLocalModel(value[i], depth + 1)
    } else {
      const keys = Object.keys(value)
      for (let i = 0; i < keys.length; i++) __freezeLocalModel(value[keys[i]], depth + 1)
    }
    return Object.freeze(value)
  }
  function __makeLocalSketchModelObject(node, target) {
    const payload = host('sketchModelArchive', { id: node.id, target: target })
    const parsed = JSON.parse(payload.json)
    __freezeLocalModel(parsed, 0)
    __sketchLocalModelJson.set(parsed, payload.json)
    return parsed
  }
  globalThis.MSJSONDataArchiver = __makeClassToken('MSJSONDataArchiver', {
    archiveStringWithRootObject_error_: function (root, errorPtr) {
      if (errorPtr !== null && errorPtr !== undefined) {
        throw new Error('unsupported_api: MSJSONDataArchiver error output pointers are not supported in this local host')
      }
      const json = root && typeof root === 'object' ? __sketchLocalModelJson.get(root) : undefined
      if (typeof json !== 'string') {
        throw new Error('unsupported_api: MSJSONDataArchiver only archives bounded local Sketch model objects returned by immutableModelObject()')
      }
      return json
    },
  })
`

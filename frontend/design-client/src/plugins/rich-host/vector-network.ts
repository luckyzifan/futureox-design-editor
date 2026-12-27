import { bounds, unionBounds } from '../../commands/affine'
import { kernelBounds } from '../../kernel/picking'
import { node, type Bounds, type DesignNode, type Network, type Point } from '../../model'
import { PluginApiError } from './errors'
import { PLUGIN_LIMITS } from './limits'
import { utf8ByteLength } from '../../shared/encoding'

type Segment = { start: number; end: number }
export type FittedVectorNetwork = { network: Network; box?: Bounds }

const MAX_VERTICES = 2048
const MAX_SEGMENTS = 2048
const MAX_COORDINATE = 1e7

function validateLoop(loop: number[], segments: readonly Segment[]) {
  if (loop.length < 2 || new Set(loop).size !== loop.length) return false
  for (const index of loop) {
    const seg = segments[index]
    if (!seg || seg.start === seg.end) return false
  }
  const first = segments[loop[0]]
  const closesFrom = (start: number) => {
    let vertex = start
    for (const index of loop) {
      const segment = segments[index]
      if (segment.start === vertex) vertex = segment.end
      else if (segment.end === vertex) vertex = segment.start
      else return false
    }
    return vertex === start
  }
  return closesFrom(first.start) || closesFrom(first.end)
}

function objectFields(value: unknown, label: string, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new PluginApiError('invalid_value', `${label} must be an object`)
  const fields = value as Record<string, unknown>
  for (const key of Object.keys(fields))
    if (!keys.includes(key)) throw new PluginApiError('unsupported_api', `${label}.${key} is not supported`)
  return fields
}

function coordinate(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE)
    throw new PluginApiError('invalid_value', `${label} must be a finite coordinate within ±${MAX_COORDINATE}`)
  return value
}

function point(value: unknown, label: string): Point {
  const { x, y } = objectFields(value, label, ['x', 'y'])
  return { x: coordinate(x, `${label}.x`), y: coordinate(y, `${label}.y`) }
}

const VERTEX_HANDLE_MIRRORING: Record<string, 'straight' | 'mirrored' | 'independent' | 'asymmetric'> = {
  NONE: 'straight', ANGLE: 'asymmetric', ANGLE_AND_LENGTH: 'mirrored',
}
const VERTEX_READ_MIRRORING: Partial<Record<'straight' | 'mirrored' | 'independent' | 'asymmetric', string>> = {
  straight: 'NONE', mirrored: 'ANGLE_AND_LENGTH', asymmetric: 'ANGLE', independent: 'NONE',
}

function vertex(value: unknown, label: string): { point: Point; curveMode?: 'straight' | 'mirrored' | 'independent' | 'asymmetric' } {
  const fields = objectFields(value, label, ['x', 'y', 'handleMirroring'])
  const local = { x: coordinate(fields.x, `${label}.x`), y: coordinate(fields.y, `${label}.y`) }
  let curveMode
  if (fields.handleMirroring !== undefined) {
    if (typeof fields.handleMirroring !== 'string' || !Object.hasOwn(VERTEX_HANDLE_MIRRORING, fields.handleMirroring))
      throw new PluginApiError('unsupported_api', `${label}.handleMirroring is not supported`)
    curveMode = VERTEX_HANDLE_MIRRORING[fields.handleMirroring]
  }
  return { point: local, ...(curveMode ? { curveMode } : {}) }
}

function graphIndex(value: unknown, count: number, label: string) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= count)
    throw new PluginApiError('invalid_value', `${label} must reference an existing entry`)
  return value
}

function handle(value: unknown, vertex: Point, label: string): Point | undefined {
  if (value === undefined) return undefined
  const offset = point(value, label)
  if (offset.x === 0 && offset.y === 0) return undefined
  return {
    x: coordinate(vertex.x + offset.x, `${label} control x`),
    y: coordinate(vertex.y + offset.y, `${label} control y`),
  }
}

function hasCycle(segments: Segment[], vertexCount: number) {
  const parents = Array.from({ length: vertexCount }, (_, index) => index)
  const root = (index: number) => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]]
      index = parents[index]
    }
    return index
  }
  for (const { start, end } of segments) {
    const a = root(start), b = root(end)
    if (a === b) return true
    parents[a] = b
  }
  return false
}

function canonicalLoopKey(loop: readonly number[]): string {
  let minPos = 0
  for (let i = 1; i < loop.length; i++) {
    if (loop[i] < loop[minPos]) minPos = i
  }
  const n = loop.length
  const fwd: number[] = new Array(n)
  const rev: number[] = new Array(n)
  for (let offset = 0; offset < n; offset++) {
    fwd[offset] = loop[(minPos + offset) % n]
    rev[offset] = loop[(minPos - offset + n) % n]
  }
  let chosen = fwd
  for (let i = 0; i < n; i++) {
    if (fwd[i] !== rev[i]) {
      chosen = fwd[i] < rev[i] ? fwd : rev
      break
    }
  }
  return chosen.join(',')
}

function authorFill(value: unknown, segments: Segment[], vertexCount: number): Pick<Network, 'fillRule' | 'filledFaces'> {
  if (value !== undefined && !Array.isArray(value))
    throw new PluginApiError('invalid_value', 'Vector regions must be an array')
  if (!value?.length) {
    // Implicit Figma fills cover every enclosed area. The kernel's unfiltered
    // face walk fills closed rings without requiring an explicit region list.
    void hasCycle(segments, vertexCount)
    return { fillRule: 'nonzero' }
  }
  if (value.length > 64) throw new PluginApiError('plugin_limit', 'Vector network supports at most 64 regions')
  const counts = Array<number>(vertexCount).fill(0)
  for (const { start, end } of segments) { counts[start]++; counts[end]++ }
  let fillRule: 'evenodd' | 'nonzero' | undefined
  const filledFaces: string[][] = []
  const seenLoops = new Set<string>()
  for (const rawRegion of value) {
    const { windingRule, loops } = objectFields(rawRegion, 'Vector region', ['windingRule', 'loops'])
    if (windingRule !== 'EVENODD' && windingRule !== 'NONZERO')
      throw new PluginApiError('invalid_value', 'Vector region windingRule must be EVENODD or NONZERO')
    const mappedRule = windingRule === 'EVENODD' ? 'evenodd' : 'nonzero'
    if (fillRule && fillRule !== mappedRule)
      throw new PluginApiError('unsupported_api', 'All vector regions must use the same winding rule')
    fillRule = mappedRule
    if (mappedRule === 'evenodd' && value.length > 1)
      throw new PluginApiError('unsupported_api', 'Multiple independent EVENODD vector regions are not supported')
    if (!Array.isArray(loops) || !loops.length || loops.some(loop => !Array.isArray(loop) || !loop.length))
      throw new PluginApiError('invalid_value', 'Vector region requires nonempty loops')
    if (loops.length > 256) throw new PluginApiError('plugin_limit', 'Vector region supports at most 256 loops')
    for (const rawLoop of loops) {
      if (rawLoop.length > segments.length)
        throw new PluginApiError('invalid_value', 'Vector region cannot repeat segments')
      const loop: number[] = rawLoop.map((index: unknown) => graphIndex(index, segments.length, 'Vector loop index'))
      if (!validateLoop(loop, segments))
        throw new PluginApiError('invalid_value', 'Vector region needs an ordered, closed segment loop')
      if (loop.some(index => counts[segments[index].start] !== 2 || counts[segments[index].end] !== 2))
        throw new PluginApiError('unsupported_api', 'A filled vector loop must have no branches')
      const key = canonicalLoopKey(loop)
      if (seenLoops.has(key))
        throw new PluginApiError('invalid_value', 'Vector region repeats a loop')
      seenLoops.add(key)
      filledFaces.push(loop.map(index => `e${index}`))
    }
  }
  return { fillRule: fillRule ?? 'nonzero', filledFaces }
}

/** Convert guest indices and relative tangents to a fitted authored network. */
export function fitVectorNetwork(value: unknown): FittedVectorNetwork {
  const { vertices, segments, regions } = objectFields(value, 'Vector network', ['vertices', 'segments', 'regions'])
  if (!Array.isArray(vertices) || !Array.isArray(segments))
    throw new PluginApiError('invalid_value', 'Vector network requires vertices and segments arrays')
  if (vertices.length > MAX_VERTICES || segments.length > MAX_SEGMENTS)
    throw new PluginApiError('plugin_limit', `Vector network supports up to ${MAX_VERTICES} vertices and ${MAX_SEGMENTS} segments`)
  const curveModes: Record<string, 'straight' | 'mirrored' | 'independent' | 'asymmetric'> = {}
  const anchors = vertices.map((raw, index) => {
    const parsed = vertex(raw, 'Vector vertex')
    if (parsed.curveMode) curveModes[`v${index}`] = parsed.curveMode
    return { id: `v${index}`, ...parsed.point }
  })
  const links: Segment[] = []
  const edges = segments.map((value, index) => {
    const segment = objectFields(value, 'Vector segment', ['start', 'end', 'tangentStart', 'tangentEnd'])
    const start = graphIndex(segment.start, anchors.length, 'Segment start')
    const end = graphIndex(segment.end, anchors.length, 'Segment end')
    if (start === end) {
      throw new PluginApiError('invalid_value', 'Vector segment start and end must reference distinct vertices')
    }
    links.push({ start, end })
    const from = anchors[start], to = anchors[end]
    const c1 = handle(segment.tangentStart, from, 'tangentStart')
    const c2 = handle(segment.tangentEnd, to, 'tangentEnd')
    return { id: `e${index}`, from: from.id, to: to.id, ...(c1 ? { c1 } : {}), ...(c2 ? { c2 } : {}) }
  })
  return fitAuthoredNetwork({
    vertices: anchors, edges,
    ...(Object.keys(curveModes).length ? { curveModes } : {}),
    ...authorFill(regions, links, anchors.length),
  })
}

/** Fit authored path and network edits identically using the kernel's curve extrema. */
export function fitAuthoredNetwork(network: Network): FittedVectorNetwork {
  const { vertices: anchors, edges } = network
  for (const p of anchors) { coordinate(p.x, 'Vector x'); coordinate(p.y, 'Vector y') }
  for (const e of edges) for (const c of [e.c1,e.c2]) {
    if (c) { coordinate(c.x, 'Vector control x'); coordinate(c.y, 'Vector control y') }
  }
  if (!anchors.length) return { network }

  let box = bounds(anchors)
  if (edges.some(edge => edge.c1 || edge.c2)) {
    const shape = node('vector')
    shape.network = network
    const curves = kernelBounds(shape)
    if (!curves) throw new PluginApiError('kernel_unavailable', 'Vector kernel bounds are unavailable')
    box = unionBounds([box, curves])
  }
  if (box.width > MAX_COORDINATE || box.height > MAX_COORDINATE)
    throw new PluginApiError('invalid_value', 'Fitted vector exceeds the document size limit')
  const local = (point: Point): Point => ({
    x: coordinate(point.x - box.x, 'Fitted x'),
    y: coordinate(point.y - box.y, 'Fitted y'),
  })
  network.vertices = anchors.map(anchor => ({ id: anchor.id, ...local(anchor) }))
  network.edges = edges.map(edge => ({
    id: edge.id, from: edge.from, to: edge.to,
    ...(edge.c1 ? { c1: local(edge.c1) } : {}), ...(edge.c2 ? { c2: local(edge.c2) } : {}),
  }))
  return { network, box }
}

/** Project the authored cubic graph without sampling or rebuilding paths. */
export function readVectorNetwork(node: DesignNode) {
  const network = node.network
  if (node.kind !== 'vector' || node.booleanOperation || !network)
    throw new PluginApiError('unsupported_api', 'This layer has no directly editable vector network')
  const vertexIndices = new Map(network.vertices.map(({ id }, index) => [id, index]))
  const edgeIndices = new Map(network.edges.map(({ id }, index) => [id, index]))
  const vertices = network.vertices.map(({ id, x, y }) => {
    const curveMode = network.curveModes?.[id]
    const handleMirroring = curveMode ? VERTEX_READ_MIRRORING[curveMode] : undefined
    return { x, y, ...(handleMirroring ? { handleMirroring } : {}) }
  })
  const segments = network.edges.map(edge => {
    const start = vertexIndices.get(edge.from), end = vertexIndices.get(edge.to)
    if (start === undefined || end === undefined) throw new PluginApiError('invalid_node', 'Vector segments must reference existing vertices')
    const tangent = (handle: { x: number; y: number }, vertex: number) => ({
      x: handle.x - vertices[vertex].x, y: handle.y - vertices[vertex].y,
    })
    return {
      start, end,
      ...(edge.c1 ? { tangentStart: tangent(edge.c1, start) } : {}),
      ...(edge.c2 ? { tangentEnd: tangent(edge.c2, end) } : {}),
    }
  })

  const faces = network.filledFaces
  // An omitted Figma region list fills all enclosed space. It cannot
  // describe an explicit selection of no faces or an implicit even-odd rule.
  if (segments.length && !faces?.length && (faces || network.fillRule === 'evenodd'))
    throw new PluginApiError('unsupported_api', 'This fill rule needs explicit vector region loops')
  const loops = faces?.map(face => {
    const loop = face.map(id => {
      const index = edgeIndices.get(id)
      if (index === undefined) throw new PluginApiError('invalid_node', 'Vector faces must reference existing segments')
      return index
    })
    if (!validateLoop(loop, segments))
      throw new PluginApiError('unsupported_api', 'Vector region needs an ordered, closed segment loop')
    return loop
  }) ?? []
  const result = { vertices, segments, regions: loops.length ? [
    { windingRule: network.fillRule === 'evenodd' ? 'EVENODD' : 'NONZERO', loops },
  ] : [] }
  if (utf8ByteLength(JSON.stringify(result)) > PLUGIN_LIMITS.payloadBytes)
    throw new PluginApiError('plugin_limit', 'Vector network exceeds the plugin payload limit')
  return result
}

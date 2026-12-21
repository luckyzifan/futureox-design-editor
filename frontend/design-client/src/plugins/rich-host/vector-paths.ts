import { type DesignNode, type Network } from '../../model'
import { pathNetwork } from '../../path-network'
import { PluginApiError } from './errors'
import { fitAuthoredNetwork, type FittedVectorNetwork } from './vector-network'
import { PLUGIN_LIMITS } from './limits'
import { utf8ByteLength } from '../../shared/encoding'

const byteCount = (value: string) => utf8ByteLength(value)
type Winding = 'EVENODD' | 'NONZERO' | 'NONE'
type Contour = { edgeIds: string[]; closed: boolean; data: string }

function contours(network: Network): Contour[] {
  const vertices = new Map(network.vertices.map(v => [v.id, v]))
  const incident = new Map(network.vertices.map(v => [v.id, [] as number[]]))
  const edges = network.edges
  for (let i = 0; i < edges.length; i++) {
    const from = incident.get(edges[i].from), to = incident.get(edges[i].to)
    if (!from || !to) throw new PluginApiError('invalid_node', 'Vector segment has a missing vertex')
    from.push(i); to.push(i)
  }
  for (const links of incident.values())
    if (links.length > 2) throw new PluginApiError('unsupported_api', 'Branching vector paths are not available')
  const starts: {id: string; index: number}[] = []
  // Match the native stroke walk's endpoint and edge order.
  for (const edge of edges) if (incident.get(edge.from)?.length === 1)
    starts.push({id: edge.from, index: incident.get(edge.from)![0]})
  for (const edge of edges) if (incident.get(edge.to)?.length === 1)
    starts.push({id: edge.to, index: incident.get(edge.to)![0]})
  for (let index = 0; index < edges.length; index++) starts.push({id: edges[index].from, index})
  const seen = new Set<number>(), output: Contour[] = []
  const xy = ({x,y}: {x:number;y:number}) => `${x} ${y}`
  for (const {id,index} of starts) {
    if (seen.has(index)) continue
    const head = vertices.get(id)!
    const words = [`M ${xy(head)}`], edgeIds: string[] = []
    let at = id, segment = index
    while (!seen.has(segment)) {
      seen.add(segment)
      const edge = edges[segment]
      edgeIds.push(edge.id)
      const forward = edge.from === at
      const c1 = forward ? edge.c1 : edge.c2, c2 = forward ? edge.c2 : edge.c1
      const from = vertices.get(at)!
      at = forward ? edge.to : edge.from
      const to = vertices.get(at)!
      if (c1 || c2) words.push(`C ${xy(c1 ?? from)} ${xy(c2 ?? to)} ${xy(to)}`)
      else if (at !== id) words.push(`L ${xy(to)}`)
      const next = incident.get(at)!.find(i => !seen.has(i))
      if (next === undefined) break
      segment = next
    }
    if (at === id) words.push('Z')
    output.push({ edgeIds, closed: at === id, data: words.join(' ') })
  }
  for (const v of network.vertices) if (!incident.get(v.id)?.length)
    output.push({ edgeIds: [], closed: false, data: `M ${xy(v)}` })
  return output
}

export function fitVectorPaths(value: unknown): FittedVectorNetwork {
  if (!Array.isArray(value)) throw new PluginApiError('invalid_value', 'Vector paths must be an array')
  if (value.length > 2048) throw new PluginApiError('plugin_limit', 'Too many vector paths')
  const network: Network = {vertices: [], edges: [], fillRule:'nonzero', filledFaces: []}
  let hasFilledPath = false, payload = 0
  for (const path of value) {
    if (!path || typeof path !== 'object' || Array.isArray(path) ||
        Object.keys(path).some(key=>key !== 'windingRule' && key !== 'data') ||
        typeof path.data !== 'string' ||
        (path.windingRule !== 'NONZERO' && path.windingRule !== 'EVENODD' && path.windingRule !== 'NONE'))
      throw new PluginApiError('invalid_value', 'Vector path requires SVG data and a supported winding rule')
    payload += byteCount(path.data)
    if (payload > PLUGIN_LIMITS.payloadBytes)
      throw new PluginApiError('plugin_limit', 'Vector paths exceed the plugin payload limit')
    let imported: Network
    try { imported = pathNetwork(path.data) } catch { throw new PluginApiError('invalid_value', 'Invalid vector path data') }
    if (network.vertices.length + imported.vertices.length > 2048 || network.edges.length + imported.edges.length > 2048)
      throw new PluginApiError('plugin_limit', 'Vector paths exceed the editable vertex or segment limit')
    const parts = contours(imported)
    if (path.windingRule !== 'NONE' && parts.some(part => part.edgeIds.length && !part.closed))
      throw new PluginApiError('unsupported_api', 'Open contours require NONE winding in this host')
    if (path.windingRule !== 'NONE' && parts.some(part=>part.closed)) {
      if (hasFilledPath) throw new PluginApiError('unsupported_api', 'Multiple independent filled vector paths are not available')
      hasFilledPath = true
      network.fillRule = path.windingRule === 'EVENODD' ? 'evenodd' : 'nonzero'
      for (const part of parts) if (part.closed) network.filledFaces!.push(part.edgeIds)
    }
    network.vertices.push(...imported.vertices)
    network.edges.push(...imported.edges)
  }
  return fitAuthoredNetwork(network)
}

export function readVectorPaths(node: DesignNode): {windingRule: Winding; data: string}[] {
  const network = node.network
  if (node.kind !== 'vector' || node.booleanOperation || node.connector || node.vectorBrush || node.vectorGeometry || !network)
    throw new PluginApiError('unsupported_api', 'This layer has no directly editable vector paths')
  const parts = contours(network)
  const key = (ids: string[]) => JSON.stringify([...ids].sort())
  const selected = network.filledFaces && new Set(network.filledFaces.map(key))
  const filled: string[] = [], unfilled: string[] = []
  for (const part of parts) {
    const filledPart = part.closed && (!selected || selected.delete(key(part.edgeIds)))
    ;(filledPart ? filled : unfilled).push(part.data)
  }
  if (selected?.size) throw new PluginApiError('unsupported_api', 'Vector filled faces cannot be represented as paths')
  const result: {windingRule: Winding; data: string}[] = []
  if (filled.length) result.push({ windingRule: network.fillRule === 'evenodd' ? 'EVENODD' : 'NONZERO', data: filled.join(' ') })
  if (unfilled.length) result.push({ windingRule: 'NONE', data: unfilled.join(' ') })
  if (byteCount(JSON.stringify(result)) > PLUGIN_LIMITS.payloadBytes)
    throw new PluginApiError('plugin_limit', 'Vector paths exceed the plugin payload limit')
  return result
}

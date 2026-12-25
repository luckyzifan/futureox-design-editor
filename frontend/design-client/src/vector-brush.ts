import { apply, multiply } from './commands/affine'
import type { DesignDocument, DesignNode, Matrix, Network } from './model'
import { pathNetwork } from './path-network'

export type BrushDirection = 'forward' | 'backward'

export type VectorBrushLayer = {
  source: Network
  color: string
  opacity: number
}

export type BrushTiltSample = {
  position: number
  tiltX: number
  tiltY: number
}

export type VectorBrush = {
  source: Network
  mode: 'stretch' | 'scatter'
  direction?: BrushDirection
  width: number
  spacing: number
  seed: number
  rotation: number
  rotationVariance: number
  scaleVariance: number
  scatter: number
  followTangent: boolean
  sourceBounds?: [number, number, number, number]
  layers?: VectorBrushLayer[]
  tiltAngle?: number
  tiltScale?: number
  tiltSamples?: BrushTiltSample[]
}

export function defaultVectorBrush(source: Network): VectorBrush {
  return {
    source: structuredClone(source),
    mode: 'scatter',
    width: 16,
    spacing: 24,
    seed: 1,
    rotation: 0,
    rotationVariance: 0,
    scaleVariance: 0,
    scatter: 0,
    followTangent: true,
  }
}

function validateClosedNetwork(network: Network, requireClosed: boolean) {
  if (
    !network ||
    !Array.isArray(network.vertices) ||
    !Array.isArray(network.edges) ||
    network.vertices.length > 4096 ||
    network.edges.length > 4096 ||
    !['nonzero', 'evenodd'].includes(network.fillRule)
  ) {
    throw new Error('矢量笔刷网络超出范围')
  }
  const vertices = new Set<string>()
  const edges = new Set<string>()
  for (const p of network.vertices) {
    if (
      !p ||
      typeof p.id !== 'string' ||
      !p.id ||
      vertices.has(p.id) ||
      ![p.x, p.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e7)
    ) {
      throw new Error('矢量笔刷顶点无效')
    }
    vertices.add(p.id)
  }
  for (const e of network.edges) {
    if (
      !e ||
      typeof e.id !== 'string' ||
      !e.id ||
      edges.has(e.id) ||
      !vertices.has(e.from) ||
      !vertices.has(e.to) ||
      [e.c1, e.c2].some(p => p != null && ![p.x, p.y].every(v => Number.isFinite(v) && Math.abs(v) <= 1e7))
    ) {
      throw new Error('矢量笔刷边无效')
    }
    edges.add(e.id)
  }
  if (
    network.filledFaces !== undefined &&
    (!Array.isArray(network.filledFaces) ||
      network.filledFaces.length > 4096 ||
      network.filledFaces.some(f => !Array.isArray(f) || f.length > 4096 || f.some(e => !edges.has(e))))
  ) {
    throw new Error('矢量笔刷填充区域无效')
  }
  if (requireClosed) {
    if (!network.edges.length) throw new Error('矢量笔刷源图形必须为闭合轮廓')
    const degree = new Map<string, number>()
    for (const e of network.edges) {
      degree.set(e.from, (degree.get(e.from) ?? 0) + 1)
      degree.set(e.to, (degree.get(e.to) ?? 0) + 1)
    }
    if ([...degree.values()].some(d => d < 2 || d % 2 !== 0)) {
      throw new Error('矢量笔刷源图形必须为闭合轮廓')
    }
  }
}

const ALLOWED_BRUSH_KEYS = new Set([
  'source',
  'mode',
  'direction',
  'width',
  'spacing',
  'seed',
  'rotation',
  'rotationVariance',
  'scaleVariance',
  'scatter',
  'followTangent',
  'sourceBounds',
  'layers',
  'tiltAngle',
  'tiltScale',
  'tiltSamples',
])

export function validateVectorBrush(node: DesignNode) {
  const b = node.vectorBrush
  if (!b) throw new Error('矢量笔刷数据无效')
  if (node.kind !== 'vector' || !node.network || node.pathOffset || node.booleanOperation || node.children.length) {
    throw new Error('矢量笔刷需要独立矢量路径，不支持偏移或布尔结果')
  }
  if (
    Object.keys(b).some(k => !ALLOWED_BRUSH_KEYS.has(k)) ||
    !['stretch', 'scatter'].includes(b.mode) ||
    (b.direction !== undefined && b.direction !== 'forward' && b.direction !== 'backward') ||
    typeof b.followTangent !== 'boolean' ||
    !Number.isInteger(b.seed) ||
    b.seed < 0 ||
    b.seed > 4294967295
  ) {
    throw new Error('矢量笔刷模式或随机种子无效')
  }
  if (!['nonzero', 'evenodd'].includes(node.network.fillRule) || !['nonzero', 'evenodd'].includes(b.source?.fillRule ?? '')) {
    throw new Error('矢量笔刷填充规则无效')
  }
  const bounds: [number, number, number][] = [
    [b.width, 0.001, 10000],
    [b.spacing, 0.001, 1e7],
    [b.rotation, -Math.PI * 2, Math.PI * 2],
    [b.rotationVariance, 0, Math.PI * 2],
    [b.scaleVariance, 0, 0.99],
    [b.scatter, 0, 10000],
    [b.tiltAngle ?? 0, -Math.PI * 2, Math.PI * 2],
    [b.tiltScale ?? 0, -0.95, 2],
  ]
  if (bounds.some(([v, min, max]) => !Number.isFinite(v) || v < min || v > max)) {
    throw new Error('矢量笔刷参数超出范围')
  }
  if (b.sourceBounds !== undefined) {
    if (
      !Array.isArray(b.sourceBounds) ||
      b.sourceBounds.length !== 4 ||
      b.sourceBounds.some(v => !Number.isFinite(v) || Math.abs(v) > 1e7) ||
      b.sourceBounds[2] - b.sourceBounds[0] <= 1e-6 ||
      b.sourceBounds[3] - b.sourceBounds[1] <= 1e-6
    ) {
      throw new Error('矢量笔刷源边界无效')
    }
  }
  if (b.tiltSamples !== undefined) {
    if (!Array.isArray(b.tiltSamples) || b.tiltSamples.length > 512) {
      throw new Error('矢量笔刷倾角采样超出范围')
    }
    for (let i = 0; i < b.tiltSamples.length; i++) {
      const s = b.tiltSamples[i]
      if (
        !s ||
        typeof s !== 'object' ||
        Object.keys(s).some(k => !['position', 'tiltX', 'tiltY'].includes(k)) ||
        !Number.isFinite(s.position) ||
        s.position < 0 ||
        s.position > 1 ||
        !Number.isFinite(s.tiltX) ||
        Math.abs(s.tiltX) > 90 ||
        !Number.isFinite(s.tiltY) ||
        Math.abs(s.tiltY) > 90 ||
        (i > 0 && s.position - b.tiltSamples[i - 1].position < 1e-6)
      ) {
        throw new Error('矢量笔刷倾角采样无效')
      }
    }
  }
  if (b.layers !== undefined) {
    if (!Array.isArray(b.layers) || b.layers.length > 16) {
      throw new Error('矢量笔刷复合图层超出上限（最多 16 层）')
    }
    for (const layer of b.layers) {
      if (
        !layer ||
        typeof layer !== 'object' ||
        Object.keys(layer).some(k => !['source', 'color', 'opacity'].includes(k)) ||
        typeof layer.color !== 'string' ||
        !layer.color.trim() ||
        !Number.isFinite(layer.opacity) ||
        layer.opacity < 0 ||
        layer.opacity > 1
      ) {
        throw new Error('矢量笔刷复合图层属性无效')
      }
      validateClosedNetwork(layer.source, true)
    }
  }
  validateClosedNetwork(node.network, false)
  validateClosedNetwork(b.source, true)
}

function transformNetwork(net: Network, m: Matrix, prefix: string): Network {
  return {
    fillRule: net.fillRule,
    vertices: net.vertices.map(v => {
      const p = apply(m, { x: v.x, y: v.y })
      return { id: `${prefix}_${v.id}`, x: p.x, y: p.y }
    }),
    edges: net.edges.map(e => ({
      id: `${prefix}_${e.id}`,
      from: `${prefix}_${e.from}`,
      to: `${prefix}_${e.to}`,
      ...(e.c1 ? { c1: apply(m, e.c1) } : {}),
      ...(e.c2 ? { c2: apply(m, e.c2) } : {}),
    })),
    ...(net.filledFaces
      ? { filledFaces: net.filledFaces.map(f => f.map(eid => `${prefix}_${eid}`)) }
      : {}),
  }
}

function networkBounds(net: Network): [number, number, number, number] {
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  const visit = (x: number, y: number) => {
    if (x < x0) x0 = x
    if (y < y0) y0 = y
    if (x > x1) x1 = x
    if (y > y1) y1 = y
  }
  for (const v of net.vertices) visit(v.x, v.y)
  for (const e of net.edges) {
    if (e.c1) visit(e.c1.x, e.c1.y)
    if (e.c2) visit(e.c2.x, e.c2.y)
  }
  return [x0, y0, x1, y1]
}

export function isClosedBrushNetwork(network: Network | undefined): boolean {
  if (!network) return false
  try {
    validateClosedNetwork(network, true)
    return true
  } catch {
    return false
  }
}

function hasClosedBrushChild(
  doc: DesignDocument,
  container: DesignNode,
  selfId: string,
  depth: number,
  seen: Set<string>,
): boolean {
  if (depth > 16) return false
  for (const cid of container.children) {
    if (cid === selfId || seen.has(cid)) continue
    seen.add(cid)
    const child = doc.nodes[cid]
    if (!child || !child.visible) continue
    if (child.kind === 'group' || child.kind === 'frame') {
      if (hasClosedBrushChild(doc, child, selfId, depth + 1, seen)) return true
      continue
    }
    if (!child.fills.some(f => f.visible !== false && f.opacity > 0)) continue
    if (child.kind === 'vector') {
      if (!child.vectorBrush && isClosedBrushNetwork(child.network)) return true
    } else if (
      child.kind === 'rectangle' ||
      child.kind === 'ellipse' ||
      child.kind === 'polygon' ||
      child.kind === 'star'
    ) {
      return true
    }
  }
  return false
}

export function isCompoundBrushCandidate(doc: DesignDocument, n: DesignNode, selfId: string): boolean {
  if (n.id === selfId || !n.visible) return false
  if (
    n.kind === 'vector' &&
    !n.vectorBrush &&
    n.fills.some(f => f.visible !== false) &&
    isClosedBrushNetwork(n.network)
  ) {
    return true
  }
  if ((n.kind === 'group' || n.kind === 'frame') && n.children.length > 0) {
    return hasClosedBrushChild(doc, n, selfId, 0, new Set([n.id]))
  }
  return false
}

export function extractBrushSourcePayload(
  doc: DesignDocument,
  sourceNodeId: string,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
): { source: Network; sourceBounds?: [number, number, number, number]; layers?: VectorBrushLayer[] } {
  const root = doc.nodes[sourceNodeId]
  if (!root) throw new Error('源图形已不存在')
  if (root.kind === 'vector' && root.network) {
    validateClosedNetwork(root.network, true)
    return { source: structuredClone(root.network) }
  }
  if (root.kind !== 'group' && root.kind !== 'frame') {
    throw new Error('请选择闭合矢量或包含多色子图层的编组/画板作为笔刷源')
  }

  const layers: VectorBrushLayer[] = []
  const collect = (id: string, depth: number, parentRel: Matrix) => {
    if (depth > 16 || layers.length >= 16) return
    const n = doc.nodes[id]
    if (!n || !n.visible) return
    const relMatrix = multiply(parentRel, n.transform)
    if (n.kind === 'group' || n.kind === 'frame') {
      for (const cid of n.children) collect(cid, depth + 1, relMatrix)
      return
    }
    const visibleFill = [...n.fills].reverse().find(f => f.visible !== false && f.opacity > 0)
    if (!visibleFill) return
    let localNet: Network | undefined = n.network ? structuredClone(n.network) : undefined
    if (!localNet && nodeSvgPaths) {
      const paths = nodeSvgPaths(n)
      if (paths?.fill) localNet = pathNetwork(paths.fill)
    }
    if (!localNet && n.kind === 'rectangle') {
      localNet = pathNetwork(`M0 0L${n.width} 0L${n.width} ${n.height}L0 ${n.height}Z`)
    }
    if (!isClosedBrushNetwork(localNet) || !localNet) return
    const mapped = transformNetwork(localNet, relMatrix, `l${layers.length}`)
    layers.push({
      source: mapped,
      color: visibleFill.color || '#000000',
      opacity: Math.max(0, Math.min(1, visibleFill.opacity * n.opacity)),
    })
  }
  const rootIdentity: Matrix = [1, 0, 0, 1, 0, 0]
  for (const cid of root.children) collect(cid, 0, rootIdentity)
  if (!layers.length) {
    throw new Error('编组内未找到闭合填充图形子图层')
  }
  let ux0 = Infinity
  let uy0 = Infinity
  let ux1 = -Infinity
  let uy1 = -Infinity
  for (const layer of layers) {
    const [x0, y0, x1, y1] = networkBounds(layer.source)
    ux0 = Math.min(ux0, x0)
    uy0 = Math.min(uy0, y0)
    ux1 = Math.max(ux1, x1)
    uy1 = Math.max(uy1, y1)
  }
  const sourceBounds: [number, number, number, number] = [ux0, uy0, ux1, uy1]
  return {
    source: structuredClone(layers[0].source),
    sourceBounds,
    layers,
  }
}

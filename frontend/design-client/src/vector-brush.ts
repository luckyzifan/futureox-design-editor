import { apply, multiply } from './commands/affine'
import type { DesignDocument, DesignNode, Matrix, Network, Paint } from './model'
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

const ELLIPSE_BRUSH_KAPPA = (4 / 3) * Math.tan(Math.PI / 8)

function isBrushPrimitiveKind(kind: DesignNode['kind']): kind is 'rectangle' | 'ellipse' | 'polygon' | 'star' {
  return kind === 'rectangle' || kind === 'ellipse' || kind === 'polygon' || kind === 'star'
}

function isTransparentBrushColor(color: string): boolean {
  const c = color.trim().toLowerCase()
  if (!c || c === 'transparent') return true
  if (/^#[0-9a-f]{8}$/.test(c) && c.endsWith('00')) return true
  if (/^#[0-9a-f]{4}$/.test(c) && c.endsWith('0')) return true
  const fnAlpha = /(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/.exec(c)
  if (fnAlpha && Number(fnAlpha[1]) <= 0) return true
  const slashAlpha = /\/\s*([0-9.]+)(%?)\s*\)$/.exec(c)
  if (slashAlpha && Number(slashAlpha[1]) <= 0) return true
  return false
}

/** Extract a representative solid CSS color from any visible fill paint,
 * preserving primary gradient/mesh stop colors instead of falling back to the
 * stale solid `fill.color` field (often `#ffffff`). */
export function extractBrushFillColor(fill: Paint): string {
  if (
    (fill.kind === 'linear' || fill.kind === 'radial' || fill.kind === 'angular' || fill.kind === 'diamond') &&
    Array.isArray(fill.stops) &&
    fill.stops.length > 0
  ) {
    const ordered = fill.stops
      .map((stop, index) => ({ stop, index }))
      .filter(({ stop }) => typeof stop?.color === 'string' && stop.color.trim().length > 0)
      .sort((a, b) => {
        const oa = Number.isFinite(a.stop.offset) ? a.stop.offset : 0
        const ob = Number.isFinite(b.stop.offset) ? b.stop.offset : 0
        return oa !== ob ? oa - ob : a.index - b.index
      })
    const opaque = ordered.find(({ stop }) => !isTransparentBrushColor(stop.color))
    if (opaque) return opaque.stop.color.trim()
    if (ordered[0]) return ordered[0].stop.color.trim()
  }
  if (fill.kind === 'mesh' && Array.isArray(fill.mesh?.points) && fill.mesh.points.length > 0) {
    const valid = fill.mesh.points.filter(pt => typeof pt?.color === 'string' && pt.color.trim().length > 0)
    const opaque = valid.find(pt => !isTransparentBrushColor(pt.color))
    if (opaque) return opaque.color.trim()
    if (valid[0]) return valid[0].color.trim()
  }
  return fill.color?.trim() || '#000000'
}

function closedPolygonNetwork(points: readonly { x: number; y: number }[], prefix: string): Network | undefined {
  if (points.length < 3) return undefined
  const vertices = points.map((pt, i) => ({ id: `${prefix}v${i}`, x: pt.x, y: pt.y }))
  const edges = vertices.map((v, i) => ({
    id: `${prefix}e${i}`,
    from: v.id,
    to: vertices[(i + 1) % vertices.length].id,
  }))
  return { vertices, edges, fillRule: 'nonzero' }
}

function trySvgPathFill(
  n: DesignNode,
  nodeSvgPaths: (n: DesignNode) => { fill: string } | null,
): Network | undefined {
  try {
    const paths = nodeSvgPaths(n)
    if (!paths?.fill) return undefined
    const net = pathNetwork(paths.fill)
    if (n.vectorGeometry?.fillRule === 'evenodd') net.fillRule = 'evenodd'
    return isClosedBrushNetwork(net) ? net : undefined
  } catch {
    return undefined
  }
}

function vectorGeometryBrushNetwork(n: DesignNode): Network | undefined {
  const geom = n.vectorGeometry
  if (!geom || !Array.isArray(geom.fill) || !geom.fill.length) return undefined
  const parts: string[] = []
  for (const cmd of geom.fill) {
    if (cmd === 'close') parts.push('Z')
    else if ('move' in cmd) parts.push(`M${cmd.move[0]} ${cmd.move[1]}`)
    else if ('line' in cmd) parts.push(`L${cmd.line[0]} ${cmd.line[1]}`)
    else if ('quad' in cmd) parts.push(`Q${cmd.quad[0]} ${cmd.quad[1]} ${cmd.quad[2]} ${cmd.quad[3]}`)
    else if ('cubic' in cmd) parts.push(`C${cmd.cubic[0]} ${cmd.cubic[1]} ${cmd.cubic[2]} ${cmd.cubic[3]} ${cmd.cubic[4]} ${cmd.cubic[5]}`)
  }
  if (!parts.length) return undefined
  try {
    const net = pathNetwork(parts.join(' '))
    net.fillRule = geom.fillRule === 'evenodd' ? 'evenodd' : 'nonzero'
    return isClosedBrushNetwork(net) ? net : undefined
  } catch {
    return undefined
  }
}

function frameIncludesBackgroundFill(doc: DesignDocument, n: DesignNode): boolean {
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, unknown> }>
    | undefined
  const raw = n.bindings?.sketchOmitFrameFillInExport ?? metadata?.[n.id]?.bindings?.sketchOmitFrameFillInExport
  if (raw === 'true') return false
  if (raw === 'false') return true
  return !n.graphic
}

function frameBackgroundFill(doc: DesignDocument, n: DesignNode): Paint | undefined {
  if (n.kind !== 'frame' || !n.visible || n.opacity <= 0) return undefined
  if (!Number.isFinite(n.width) || !Number.isFinite(n.height) || n.width <= 0 || n.height <= 0) return undefined
  if (!frameIncludesBackgroundFill(doc, n)) return undefined
  return [...n.fills].reverse().find(f => f.visible !== false && f.opacity > 0)
}

function frameBackgroundBrushNetwork(
  n: DesignNode,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
): Network | undefined {
  const w = n.width
  const h = n.height
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  const hasCorners = !!n.autoCorners || !!n.cornerRadius || (Array.isArray(n.radii) && n.radii.some(r => r > 0))
  if (hasCorners && nodeSvgPaths) {
    const fromSvg = trySvgPathFill(n, nodeSvgPaths)
    if (fromSvg) return fromSvg
  }
  return closedPolygonNetwork(
    [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }],
    'f_',
  )
}

function primitiveBrushNetwork(
  n: DesignNode,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
): Network | undefined {
  if (n.network) return structuredClone(n.network)
  if (nodeSvgPaths) {
    const fromSvg = trySvgPathFill(n, nodeSvgPaths)
    if (fromSvg) return fromSvg
  }
  if (n.vectorGeometry) {
    const fromGeom = vectorGeometryBrushNetwork(n)
    if (fromGeom) return fromGeom
  }
  if (!isBrushPrimitiveKind(n.kind)) return undefined
  const w = n.width, h = n.height
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return undefined
  if (n.kind === 'rectangle') {
    return closedPolygonNetwork(
      [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }],
      'r_',
    )
  }
  if (n.kind === 'ellipse') {
    const rx = w / 2, ry = h / 2
    const kx = rx * ELLIPSE_BRUSH_KAPPA, ky = ry * ELLIPSE_BRUSH_KAPPA
    return {
      fillRule: 'nonzero',
      vertices: [
        { id: 'e_v0', x: w, y: ry },
        { id: 'e_v1', x: rx, y: h },
        { id: 'e_v2', x: 0, y: ry },
        { id: 'e_v3', x: rx, y: 0 },
      ],
      edges: [
        { id: 'e_e0', from: 'e_v0', to: 'e_v1', c1: { x: w, y: ry + ky }, c2: { x: rx + kx, y: h } },
        { id: 'e_e1', from: 'e_v1', to: 'e_v2', c1: { x: rx - kx, y: h }, c2: { x: 0, y: ry + ky } },
        { id: 'e_e2', from: 'e_v2', to: 'e_v3', c1: { x: 0, y: ry - ky }, c2: { x: rx - kx, y: 0 } },
        { id: 'e_e3', from: 'e_v3', to: 'e_v0', c1: { x: rx + kx, y: 0 }, c2: { x: w, y: ry - ky } },
      ],
    }
  }
  const sides = Math.max(3, Math.round(Number.isFinite(n.points) ? n.points : n.kind === 'star' ? 5 : 3))
  const innerRadius = n.kind === 'star'
    ? (Number.isFinite(n.innerRadius) ? Math.max(0.01, Math.min(0.99, n.innerRadius)) : (3 - Math.sqrt(5)) / 2)
    : undefined
  const vertexCount = innerRadius === undefined ? sides : sides * 2
  const pts = Array.from({ length: vertexCount }, (_, index) => {
    const radius = index % 2 ? (innerRadius ?? 1) : 1
    const angle = (index * Math.PI * 2) / vertexCount - Math.PI / 2
    return {
      x: w / 2 + Math.cos(angle) * (w / 2) * radius,
      y: h / 2 + Math.sin(angle) * (h / 2) * radius,
    }
  })
  return closedPolygonNetwork(pts, n.kind === 'star' ? 's_' : 'p_')
}

function hasClosedBrushChild(
  doc: DesignDocument,
  container: DesignNode,
  selfId: string,
  depth: number,
  seen: Set<string>,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
): boolean {
  if (depth > 16) return false
  for (const cid of container.children) {
    if (cid === selfId || seen.has(cid)) continue
    seen.add(cid)
    const child = doc.nodes[cid]
    if (!child || !child.visible) continue
    if (child.kind === 'group' || child.kind === 'frame') {
      if (child.kind === 'frame' && frameBackgroundFill(doc, child)) return true
      if (hasClosedBrushChild(doc, child, selfId, depth + 1, seen, nodeSvgPaths)) return true
      continue
    }
    if (!child.fills.some(f => f.visible !== false && f.opacity > 0)) continue
    if (child.kind === 'vector') {
      if (!child.vectorBrush && isClosedBrushNetwork(primitiveBrushNetwork(child, nodeSvgPaths))) return true
    } else if (isBrushPrimitiveKind(child.kind) && child.width > 0 && child.height > 0) {
      return true
    }
  }
  return false
}

export function isCompoundBrushCandidate(
  doc: DesignDocument,
  n: DesignNode,
  selfId: string,
  nodeSvgPaths?: (n: DesignNode) => { fill: string } | null,
): boolean {
  if (n.id === selfId || !n.visible) return false
  if (
    n.kind === 'vector' &&
    !n.vectorBrush &&
    n.fills.some(f => f.visible !== false) &&
    isClosedBrushNetwork(primitiveBrushNetwork(n, nodeSvgPaths))
  ) {
    return true
  }
  if (
    isBrushPrimitiveKind(n.kind) &&
    n.width > 0 &&
    n.height > 0 &&
    n.fills.some(f => f.visible !== false && f.opacity > 0)
  ) {
    return true
  }
  if (n.kind === 'frame' && frameBackgroundFill(doc, n)) {
    return true
  }
  if ((n.kind === 'group' || n.kind === 'frame') && n.children.length > 0) {
    return hasClosedBrushChild(doc, n, selfId, 0, new Set([n.id]), nodeSvgPaths)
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
  if (root.kind === 'vector') {
    const vectorNet = primitiveBrushNetwork(root, nodeSvgPaths)
    if (!vectorNet) throw new Error('矢量笔刷源图形必须为闭合轮廓')
    validateClosedNetwork(vectorNet, true)
    return { source: vectorNet }
  }
  if (isBrushPrimitiveKind(root.kind)) {
    const primitiveNet = primitiveBrushNetwork(root, nodeSvgPaths)
    if (!primitiveNet) throw new Error('矢量笔刷源图形必须为闭合轮廓')
    validateClosedNetwork(primitiveNet, true)
    return { source: primitiveNet }
  }
  if (root.kind !== 'group' && root.kind !== 'frame') {
    throw new Error('请选择闭合矢量、基础图形或包含多色子图层的编组/画板作为笔刷源')
  }

  const layers: VectorBrushLayer[] = []
  const pushFrameBackground = (frame: DesignNode, relMatrix: Matrix) => {
    if (layers.length >= 16) return
    const bgFill = frameBackgroundFill(doc, frame)
    if (!bgFill) return
    const localNet = frameBackgroundBrushNetwork(frame, nodeSvgPaths)
    if (!isClosedBrushNetwork(localNet) || !localNet) return
    const mapped = transformNetwork(localNet, relMatrix, `l${layers.length}`)
    layers.push({
      source: mapped,
      color: extractBrushFillColor(bgFill),
      opacity: Math.max(0, Math.min(1, bgFill.opacity * frame.opacity)),
    })
  }
  const collect = (id: string, depth: number, parentRel: Matrix) => {
    if (depth > 16 || layers.length >= 16) return
    const n = doc.nodes[id]
    if (!n || !n.visible) return
    const relMatrix = multiply(parentRel, n.transform)
    if (n.kind === 'group' || n.kind === 'frame') {
      if (n.kind === 'frame') pushFrameBackground(n, relMatrix)
      for (const cid of n.children) collect(cid, depth + 1, relMatrix)
      return
    }
    const visibleFill = [...n.fills].reverse().find(f => f.visible !== false && f.opacity > 0)
    if (!visibleFill) return
    const localNet = primitiveBrushNetwork(n, nodeSvgPaths)
    if (!isClosedBrushNetwork(localNet) || !localNet) return
    const mapped = transformNetwork(localNet, relMatrix, `l${layers.length}`)
    layers.push({
      source: mapped,
      color: extractBrushFillColor(visibleFill),
      opacity: Math.max(0, Math.min(1, visibleFill.opacity * n.opacity)),
    })
  }
  const rootIdentity: Matrix = [1, 0, 0, 1, 0, 0]
  if (root.kind === 'frame') pushFrameBackground(root, rootIdentity)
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

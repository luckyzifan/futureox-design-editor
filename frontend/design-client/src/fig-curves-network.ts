import type { DesignNode, Network } from './model'

/** Convert decoded Figma curve commands to a vector network. A closing line
 * that explicitly returns to the start anchor aliases that anchor instead of
 * adding a duplicate degree-one vertex, so closed brush sources validate. */
export function curvesToNetwork(
  curves: NonNullable<DesignNode['vectorGeometry']>['fill'],
  fillRule: 'nonzero' | 'evenodd',
): Network | undefined {
  const vertices: Network['vertices'] = []
  const edges: Network['edges'] = []
  let startIdx: number | undefined
  let prevIdx: number | undefined
  const addV = (x: number, y: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e7 || Math.abs(y) > 1e7) return undefined
    const id = String(vertices.length)
    vertices.push({ id, x, y })
    return vertices.length - 1
  }
  const closeToStart = (x: number, y: number): number | undefined => {
    if (startIdx === undefined || prevIdx === undefined || prevIdx === startIdx) return undefined
    const start = vertices[startIdx]
    if (start.x !== x || start.y !== y) return undefined
    edges.push({ id: String(edges.length), from: vertices[prevIdx].id, to: start.id })
    prevIdx = startIdx
    return startIdx
  }
  for (const c of curves) {
    if (vertices.length > 4096 || edges.length > 4096) return undefined
    if (c === 'close') {
      if (prevIdx !== undefined && startIdx !== undefined && prevIdx !== startIdx) {
        const p = vertices[prevIdx], s = vertices[startIdx]
        if (Math.hypot(p.x - s.x, p.y - s.y) > 1e-6) {
          edges.push({ id: String(edges.length), from: p.id, to: s.id })
        }
      }
      prevIdx = startIdx
    } else if ('move' in c) {
      const idx = addV(c.move[0], c.move[1])
      if (idx === undefined) return undefined
      startIdx = idx; prevIdx = idx
    } else if ('line' in c) {
      if (prevIdx === undefined) return undefined
      if (closeToStart(c.line[0], c.line[1]) !== undefined) continue
      const idx = addV(c.line[0], c.line[1])
      if (idx === undefined) return undefined
      edges.push({ id: String(edges.length), from: vertices[prevIdx].id, to: vertices[idx].id })
      prevIdx = idx
    } else if ('quad' in c) {
      if (prevIdx === undefined) return undefined
      const p0 = vertices[prevIdx]
      const [qx, qy, x, y] = c.quad
      if (closeToStart(x, y) !== undefined) continue
      const idx = addV(x, y)
      if (idx === undefined) return undefined
      edges.push({
        id: String(edges.length), from: p0.id, to: vertices[idx].id,
        c1: { x: p0.x + (2 / 3) * (qx - p0.x), y: p0.y + (2 / 3) * (qy - p0.y) },
        c2: { x: x + (2 / 3) * (qx - x), y: y + (2 / 3) * (qy - y) },
      })
      prevIdx = idx
    } else if ('cubic' in c) {
      if (prevIdx === undefined) return undefined
      const [c1x, c1y, c2x, c2y, x, y] = c.cubic
      if (closeToStart(x, y) !== undefined) continue
      const idx = addV(x, y)
      if (idx === undefined) return undefined
      edges.push({
        id: String(edges.length), from: vertices[prevIdx].id, to: vertices[idx].id,
        c1: { x: c1x, y: c1y }, c2: { x: c2x, y: c2y },
      })
      prevIdx = idx
    }
  }
  return vertices.length >= 2 && edges.length >= 1 ? { vertices, edges, fillRule } : undefined
}

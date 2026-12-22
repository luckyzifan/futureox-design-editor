import { SVGPathData } from 'svg-pathdata'
import { uid, type Network } from './model'

export function parseSvgPathCommands(data: string) {
  const commands = new SVGPathData(data)
    .toAbs()
    .normalizeHVZ(false, true, true)
    .normalizeST()
    .qtToC()
    .aToC().commands
  if (commands.length > 200000) throw new Error('SVG 路径超过 200000 段')
  return commands
}

// Keep synchronous vector editing independent of the full SVG document importer.
export function networkFromCommands(commands: ReturnType<typeof parseSvgPathCommands>): Network {
  const g: Network = { vertices: [], edges: [], fillRule: 'nonzero' }
  let pen = '',
    start = '',
    startIndex = -1
  for (const c of commands) {
    if (c.type === SVGPathData.CLOSE_PATH) {
      if (pen && pen !== start) {
        // A segment that already returns to the subpath start immediately
        // before Z duplicates the start anchor. Merge it so SVG closepath
        // joins the last real segment to the first one (stroke-linejoin)
        // instead of inserting a zero-length closing segment with no corner.
        // Zero-length straight segments between coincident anchors carry no
        // ink and are dropped; curved loops keep their handles on the start.
        const first = g.vertices[startIndex]
        let closing = pen
        let merged = false
        while (closing !== start && first) {
          const last = g.vertices[g.vertices.length - 1]
          if (!last || last.id !== closing || last.x !== first.x || last.y !== first.y) break
          const edge = g.edges[g.edges.length - 1]
          if (!edge || edge.to !== closing) break
          // A line after Z starts at the earlier move vertex. Otherwise
          // the previous endpoint is adjacent, even after popping repeats.
          const previous = edge.from === start ? first : g.vertices[g.vertices.length - 2]
          if (!previous || previous.id !== edge.from) break
          if (edge.c1 === undefined && edge.c2 === undefined &&
              previous.x === first.x && previous.y === first.y) {
            g.edges.pop()
            g.vertices.pop()
            closing = edge.from
            merged = true
            continue
          }
          edge.to = start
          g.vertices.pop()
          closing = start
          merged = true
          break
        }
        if (!merged && closing !== start) g.edges.push({ id: uid(), from: closing, to: start })
      }
      pen = start
      continue
    }
    if (!('x' in c) || !('y' in c)) throw new Error('不支持的 SVG 路径命令')
    const id = uid()
    g.vertices.push({ id, x: c.x, y: c.y })
    if (c.type === SVGPathData.MOVE_TO) {
      start = id
      startIndex = g.vertices.length - 1
      pen = id
      continue
    }
    if (!pen) throw new Error('SVG 路径缺少起点')
    g.edges.push({
      id: uid(),
      from: pen,
      to: id,
      ...(c.type === SVGPathData.CURVE_TO
        ? { c1: { x: c.x1, y: c.y1 }, c2: { x: c.x2, y: c.y2 } }
        : {}),
    })
    pen = id
  }
  return g
}

export function pathNetwork(data: string): Network {
  return networkFromCommands(parseSvgPathCommands(data))
}

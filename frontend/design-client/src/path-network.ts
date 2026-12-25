import { SVGPathData, type SVGCommand } from 'svg-pathdata'
import { uid, type Network } from './model'

const SVG_COMMANDS = 'MmZzLlHhVvCcSsQqTtAa'
const NUMBER_TOKEN = /[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/y
const PATH_NUMBER_ERROR = 'SVG 路径数值超出可编辑范围'

/** SVG 2 §9.5.1: negative arc radii are made positive before parsing.
 * svg-pathdata rejects them in its lexer, so normalize only the radius tokens
 * of arc commands while preserving every other byte and validation error. */
function normalizeArcRadii(data: string): string {
  if (!/[Aa]/.test(data)) return data
  let out = ''
  let last = 0
  let command = ''
  let arcArgs = 0
  let changed = false
  let i = 0
  while (i < data.length) {
    const c = data[i]
    if (SVG_COMMANDS.includes(c)) {
      command = c
      arcArgs = 0
      i++
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',') {
      i++
      continue
    }
    const argIndex = arcArgs % 7
    if ((command === 'A' || command === 'a') && (argIndex === 3 || argIndex === 4) && (c === '0' || c === '1')) {
      // Arc flags are single characters even when followed by another flag or
      // a coordinate without a separator (SVG path grammar).
      arcArgs++
      i++
      continue
    }
    if (c === '+' || c === '-' || c === '.' || (c >= '0' && c <= '9')) {
      NUMBER_TOKEN.lastIndex = i
      const match = NUMBER_TOKEN.exec(data)
      if (match) {
        const end = NUMBER_TOKEN.lastIndex
        if ((command === 'A' || command === 'a') && (argIndex === 0 || argIndex === 1) && match[0].startsWith('-')) {
          // Replace the sign with a separator so adjacent compact tokens such
          // as "A-10-20" remain two distinct positive radii.
          out += data.slice(last, i) + ' ' + match[0].slice(1)
          last = end
          changed = true
        }
        arcArgs++
        i = end
        continue
      }
    }
    i++
  }
  return changed ? out + data.slice(last) : data
}

function assertFiniteCommands(commands: readonly SVGCommand[]): void {
  for (const command of commands) {
    for (const value of Object.values(command)) {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new Error(PATH_NUMBER_ERROR)
    }
  }
}

function lineCubic(x1: number, y1: number, x2: number, y2: number): SVGCommand {
  return {
    type: SVGPathData.CURVE_TO,
    relative: false,
    x1: x1 + (x2 - x1) / 3,
    y1: y1 + (y2 - y1) / 3,
    x2: x1 + (2 * (x2 - x1)) / 3,
    y2: y1 + (2 * (y2 - y1)) / 3,
    x: x2,
    y: y2,
  }
}

type ArcCommand = Extract<SVGCommand, { type: typeof SVGPathData.ARC }>

/** Numerically stable SVG 2 §9.5.1 endpoint-to-center arc conversion.
 * Used when svg-pathdata's center-based formula overflows, loses the angular
 * span, or cancels the endpoints for very large radii. */
function arcToCubics(x1: number, y1: number, arc: ArcCommand): SVGCommand[] {
  const rx0 = Math.abs(arc.rX)
  const ry0 = Math.abs(arc.rY)
  const phi = (arc.xRot * Math.PI) / 180
  const cosPhi = Math.cos(phi)
  const sinPhi = Math.sin(phi)
  const halfX = (x1 - arc.x) / 2
  const halfY = (y1 - arc.y) / 2
  const xp = cosPhi * halfX + sinPhi * halfY
  const yp = -sinPhi * halfX + cosPhi * halfY
  let rx = rx0
  let ry = ry0
  let ux = xp / rx
  let uy = yp / ry
  let h = Math.hypot(ux, uy)
  if (!Number.isFinite(h)) throw new Error(PATH_NUMBER_ERROR)
  if (h > 1) {
    rx *= h
    ry *= h
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) throw new Error(PATH_NUMBER_ERROR)
    ux = xp / rx
    uy = yp / ry
    h = Math.hypot(ux, uy)
  }
  const largeArc = arc.lArcFlag !== 0
  const sweep = arc.sweepFlag !== 0
  if (!(h > 0)) {
    if (!largeArc) return [lineCubic(x1, y1, arc.x, arc.y)]
    throw new Error(PATH_NUMBER_ERROR)
  }
  const minor = 2 * Math.asin(Math.min(1, h))
  const delta = (sweep ? 1 : -1) * (largeArc ? 2 * Math.PI - minor : minor)
  if (delta === 0) return [lineCubic(x1, y1, arc.x, arc.y)]
  const k = (largeArc !== sweep ? 1 : -1) * Math.sqrt(Math.max(0, 1 - h * h))
  const nuX = ux / h
  const nuY = uy / h
  const theta1 = Math.atan2(uy + k * nuX, ux - k * nuY)
  const parts = Math.max(1, Math.min(4, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-12)))
  const segDelta = delta / parts
  const halfDiff = segDelta / 2
  const sinHalf = Math.sin(halfDiff)
  const cosHalf = Math.cos(halfDiff)
  const sinSeg = Math.sin(segDelta)
  const cosSeg = Math.cos(segDelta)
  const f = (4 / 3) * Math.tan(segDelta / 4)
  const result: SVGCommand[] = []
  let curX = x1
  let curY = y1
  let a = theta1
  for (let i = 0; i < parts; i++) {
    const halfSum = a + halfDiff
    const sinA = Math.sin(a)
    const cosA = Math.cos(a)
    const sinB = sinA * cosSeg + cosA * sinSeg
    const cosB = cosA * cosSeg - sinA * sinSeg
    const dcos = -2 * Math.sin(halfSum) * sinHalf
    const dsin = 2 * Math.cos(halfSum) * sinHalf
    const c1x = rx * (-f * sinA)
    const c1y = ry * (f * cosA)
    const c2x = rx * (dcos + f * sinB)
    const c2y = ry * (dsin - f * cosB)
    const ex = i === parts - 1 ? arc.x : curX + cosPhi * (rx * dcos) - sinPhi * (ry * dsin)
    const ey = i === parts - 1 ? arc.y : curY + sinPhi * (rx * dcos) + cosPhi * (ry * dsin)
    result.push({
      type: SVGPathData.CURVE_TO,
      relative: false,
      x1: curX + cosPhi * c1x - sinPhi * c1y,
      y1: curY + sinPhi * c1x + cosPhi * c1y,
      x2: curX + cosPhi * c2x - sinPhi * c2y,
      y2: curY + sinPhi * c2x + cosPhi * c2y,
      x: ex,
      y: ey,
    })
    curX = ex
    curY = ey
    a += segDelta
  }
  return result
}

/** Normalize SVG arcs before svg-pathdata's A_TO_C, keeping that transform's
 * exact output for ordinary arcs while handling coincident endpoints and
 * extreme radii per SVG 2 §9.5.1. */
function normalizeArcs(commands: readonly SVGCommand[]): SVGCommand[] {
  const result: SVGCommand[] = []
  let x = 0
  let y = 0
  let startX = 0
  let startY = 0
  for (const command of commands) {
    if (command.type === SVGPathData.CLOSE_PATH) {
      result.push(command)
      x = startX
      y = startY
      continue
    }
    if (command.type === SVGPathData.ARC) {
      const rx = Math.abs(command.rX)
      const ry = Math.abs(command.rY)
      if (rx === 0 || ry === 0) {
        result.push({ type: SVGPathData.LINE_TO, relative: false, x: command.x, y: command.y })
      } else if (command.x === x && command.y === y) {
        // Identical endpoints omit the arc entirely (SVG 2 §9.5.1).
      } else {
        const chord = Math.hypot(command.x - x, command.y - y)
        const maxRadius = Math.max(rx, ry)
        if (
          !Number.isFinite(chord) ||
          !Number.isFinite(maxRadius) ||
          maxRadius > 1e6 * Math.max(chord, 1) ||
          maxRadius > 1e150
        ) {
          result.push(...arcToCubics(x, y, command))
        } else {
          result.push(command)
        }
      }
      x = command.x
      y = command.y
      continue
    }
    result.push(command)
    if (command.type === SVGPathData.MOVE_TO) {
      x = command.x
      y = command.y
      startX = x
      startY = y
    } else if ('x' in command && 'y' in command) {
      x = command.x
      y = command.y
    }
  }
  return result
}

export function parseSvgPathCommands(data: string) {
  const parsed = new SVGPathData(normalizeArcRadii(data))
  assertFiniteCommands(parsed.commands)
  const absolute = parsed.toAbs().normalizeHVZ(false, true, true).normalizeST().qtToC()
  assertFiniteCommands(absolute.commands)
  const normalized = new SVGPathData(normalizeArcs(absolute.commands))
  const commands = normalized.aToC().commands
  if (commands.length > 200000) throw new Error('SVG 路径超过 200000 段')
  assertFiniteCommands(commands)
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

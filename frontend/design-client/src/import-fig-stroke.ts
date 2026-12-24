import type { Stroke } from './model'

type FigWarnings = { add(message: string): unknown }

/** Kiwi StrokeCap. NONE is the native butt cap. Decorative caps become end markers. */
export function parseFigStrokeCap(cap: unknown): { cap: Stroke['cap']; endMarker?: Stroke['endMarker'] } | undefined {
  switch (cap ?? 'NONE') {
    case 'NONE':
    case 'BUTT':
      return { cap: 'butt' }
    case 'ROUND':
      return { cap: 'round' }
    case 'SQUARE':
      return { cap: 'square' }
    case 'ARROW_LINES':
    case 'LINE_ARROW':
      return { cap: 'butt', endMarker: 'arrow' }
    // Figma's equilateral arrow is the filled triangle, not the open chevron.
    case 'ARROW_EQUILATERAL':
      return { cap: 'butt', endMarker: 'triangle' }
    case 'TRIANGLE_FILLED':
    case 'TRIANGLE_ARROW':
    case 'TRIANGLE_OPEN':
      return { cap: 'butt', endMarker: 'triangle' }
    case 'REVERSED_TRIANGLE':
      return { cap: 'butt', endMarker: 'reversed-triangle' }
    case 'DIAMOND_FILLED':
    case 'DIAMOND_OPEN':
    case 'DIAMOND_EMPTY':
      return { cap: 'butt', endMarker: 'diamond' }
    case 'CIRCLE_FILLED':
      return { cap: 'butt', endMarker: 'circle' }
    case 'CIRCLE_OPEN':
    case 'CIRCLE_EMPTY':
      return { cap: 'butt', endMarker: 'open-circle' }
    case 'SQUARE_FILLED':
      return { cap: 'butt', endMarker: 'square' }
    case 'SQUARE_OPEN':
      return { cap: 'butt', endMarker: 'open-square' }
    case 'BAR':
    case 'LINE_BAR':
      return { cap: 'butt', endMarker: 'bar' }
    default:
      return undefined
  }
}

export function figStrokeCap(cap: unknown, warnings: FigWarnings): { cap: Stroke['cap']; endMarker?: Stroke['endMarker'] } {
  const mapped = parseFigStrokeCap(cap)
  if (mapped) return mapped
  warnings.add(`FIG strokeCap=${String(cap)} 尚不能无损表达，已按平头保留`)
  return { cap: 'butt' }
}

export function parseFigStrokeJoin(join: unknown): Stroke['join'] | undefined {
  switch (join ?? 'MITER') {
    case 'ROUND': return 'round'
    case 'BEVEL': return 'bevel'
    case 'MITER': return 'miter'
    default: return undefined
  }
}

export function figStrokeJoin(join: unknown): Stroke['join'] {
  const mapped = parseFigStrokeJoin(join)
  if (mapped) return mapped
  throw new Error(`FIG 描边连接 ${String(join)} 暂不支持；原文件未修改`)
}

export function parseFigDash(raw: unknown, note?: (message: string) => void, warnings?: FigWarnings): string {
  const dash: unknown = raw ?? []
  if (!Array.isArray(dash) || dash.some((value) => typeof value !== 'number' || !Number.isFinite(value) || value < 0))
    throw new Error('FIG 虚线参数暂不能无损表达；原文件未修改')
  if (dash.length > 0 && dash.every((value) => value === 0)) {
    note?.('zero dashPattern')
    warnings?.add('FIG 全零虚线参数已按实线导入')
  }
  const normalizedDash = dash.map((value: number) =>
    value > 0 && value < 1e-6 ? (value >= 5e-7 ? 1e-6 : 0) : value,
  )
  return normalizedDash.every((value) => value === 0) ? '' : normalizedDash.join(' ')
}

export function parseFigDashOffset(raw: unknown, note?: (message: string) => void): number | undefined {
  if (raw === undefined) return undefined
  if (typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) <= 1e7) {
    return raw === 0 ? undefined : raw
  }
  note?.(`dashOffset=${JSON.stringify(raw)}`)
  return undefined
}

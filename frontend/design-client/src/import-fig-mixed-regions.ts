import { node, type DesignNode, type Paint } from './model'
import { formatNonfiniteFigCoordinateError, isNonfiniteFigCoordinateError } from './import-fig-geometry-error'

function figRegionRule(entry: any): 'evenodd' | 'nonzero' {
  return entry.windingRule === 'ODD' || entry.windingRule === 'EVENODD' ? 'evenodd' : 'nonzero'
}

export function figBakedGeometry(entries: any[], readCommands: (index: number) => string): NonNullable<DesignNode['vectorGeometry']> {
  const fillRule = figRegionRule(entries[0])
  const fill: NonNullable<DesignNode['vectorGeometry']>['fill'] = []
  for (const entry of entries) {
    if (figRegionRule(entry) !== fillRule) throw new Error('FIG 混合区域填充规则需要独立几何工作集')
    const commands: typeof fill = JSON.parse(readCommands(entry.commandsBlob))
    if (fill.length + commands.length > 131072) throw new Error('FIG 矢量路径超出命令预算')
    for (const command of commands) fill.push(command)
  }
  return { fillRule, fill }
}

export type FigMixedRegionsDecoded = {
  vectorGeometry?: DesignNode['vectorGeometry']
  regionStyles: number[]
  regionWindings: string[]
}

type ResolvedRegionStyle =
  | { kind: 'layer-default'; paints: Paint[]; fromOverrideEntry?: boolean }
  | { kind: 'explicit-paints'; paints: Paint[] }
  | { kind: 'missing' }
  | { kind: 'duplicate' }
  | { kind: 'unresolved-shared-link' }
  | { kind: 'invalid-paints' }
  | { kind: 'unrepresentable-paints' }

function canonicalValue(value: unknown, omitId = false): unknown {
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : value
  if (Array.isArray(value)) return value.map(item => canonicalValue(item, false))
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      if (omitId && key === 'id') continue
      const item = (value as Record<string, unknown>)[key]
      if (item !== undefined) out[key] = canonicalValue(item, false)
    }
    return out
  }
  return value
}

function paintsEquivalent(left: Paint[], right: Paint[]): boolean {
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (JSON.stringify(canonicalValue(left[i], true)) !== JSON.stringify(canonicalValue(right[i], true))) {
      return false
    }
  }
  return true
}

function resolveRegionStyle(
  styleId: number,
  table: any[],
  layerFills: Paint[],
  toPaint: (source: any, note?: (message: string) => void) => Paint | undefined,
): ResolvedRegionStyle {
  if (styleId === 0) return { kind: 'layer-default', paints: layerFills.slice() }
  const matching = table.filter((candidate: any) => candidate?.styleID === styleId)
  if (matching.length === 0) return { kind: 'missing' }
  if (matching.length > 1) return { kind: 'duplicate' }
  const definition = matching[0]
  const link = definition?.inheritFillStyleID
  if (link && (link.sessionID !== 0xffffffff || link.localID !== 0xffffffff)) {
    return { kind: 'unresolved-shared-link' }
  }
  if (definition?.fillPaints === undefined) {
    return { kind: 'layer-default', paints: layerFills.slice(), fromOverrideEntry: true }
  }
  if (!Array.isArray(definition.fillPaints)) {
    return { kind: 'invalid-paints' }
  }
  const mapped = definition.fillPaints.flatMap((p: any) => {
    const item = toPaint(p)
    return item ? [item] : []
  })
  if (!mapped.length && definition.fillPaints.length) {
    return { kind: 'unrepresentable-paints' }
  }
  return { kind: 'explicit-paints', paints: mapped }
}

function isConcreteStyle(resolved: ResolvedRegionStyle): resolved is Extract<ResolvedRegionStyle, { paints: Paint[] }> {
  return resolved.kind === 'layer-default' || resolved.kind === 'explicit-paints'
}

function describeStyleFallback(resolved: ResolvedRegionStyle, index: number): string {
  switch (resolved.kind) {
    case 'missing':
    case 'duplicate':
      return `混合填充区域 ${index + 1} 的 inheritFillStyleID 缺少唯一填充样式定义，已按图层填充降级`
    case 'unresolved-shared-link':
      return `混合填充区域 ${index + 1} 引用的共享填充样式 inheritFillStyleID 无法解析，已按图层填充降级`
    case 'invalid-paints':
      return `混合填充区域 ${index + 1} 的 inheritFillStyleID/fillPaints 定义无效，已按图层填充降级`
    case 'unrepresentable-paints':
      return `混合填充区域 ${index + 1} 的填充无法表达，已按图层填充降级`
    default:
      return `混合填充区域 ${index + 1} 的样式无法无损解析，已按图层填充降级`
  }
}

export function figMixedVectorRegions(
  record: any, layer: DesignNode, getBlob: (index: number) => Uint8Array, readCommands: (index: number) => string,
  toPaint: (source: any, note?: (message: string) => void) => Paint | undefined,
  decodeNetwork: (blob: Uint8Array, scaleX: number, scaleY: number) => FigMixedRegionsDecoded,
  degrade?: (message: string) => void,
): DesignNode[] | undefined {
  const entries = record.fillGeometry
  if (record.type !== 'VECTOR' || !Array.isArray(entries) || entries.length < 2) return
  const hasMixedWindings = entries.some(entry => figRegionRule(entry) === 'evenodd') &&
    entries.some(entry => figRegionRule(entry) === 'nonzero')
  const styleIds = entries.map(entry => entry.styleID ?? 0)
  const table = Array.isArray(record.vectorData?.styleOverrideTable) ? record.vectorData.styleOverrideTable : []
  const hasMultiRegionStyles = new Set(styleIds).size > 1 && styleIds.some((sid: number) =>
    sid !== 0 && table.some((def: any) => def?.styleID === sid && Array.isArray(def.fillPaints)))
  if (!hasMixedWindings && !hasMultiRegionStyles) return
  if (layer.mask || record.strokeBrushGuid) {
    if (hasMixedWindings) throw new Error('FIG 混合填充区域需要普通矢量图层')
    return
  }
  const source = record.vectorData
  if (!Number.isInteger(source?.vectorNetworkBlob)) {
    if (hasMixedWindings) throw new Error('FIG 混合填充区域缺少矢量原始网络')
    return
  }
  const scale = (size: number, normalized: number) => {
    const ratio = size / normalized
    return Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  }
  let decoded: FigMixedRegionsDecoded
  try {
    decoded = decodeNetwork(
      getBlob(source.vectorNetworkBlob),
      scale(layer.width, source.normalizedSize?.x),
      scale(layer.height, source.normalizedSize?.y),
    )
  } catch (error) {
    if (isNonfiniteFigCoordinateError(error)) {
      throw formatNonfiniteFigCoordinateError(record.type, 'vectorData.vectorNetworkBlob', error)
    }
    throw error
  }
  if (!decoded.vectorGeometry || decoded.regionStyles.length !== entries.length || decoded.regionWindings.length !== entries.length) {
    if (hasMixedWindings) throw new Error('FIG 混合填充未覆盖所有原始区域')
    return
  }
  let commands = 0
  const children = entries.map((entry, index) => {
    const bakedStyle = entry.styleID ?? 0
    const networkStyle = decoded.regionStyles[index]
    let geometry: NonNullable<DesignNode['vectorGeometry']>
    try {
      geometry = figBakedGeometry([entry], readCommands)
    } catch (error) {
      if (isNonfiniteFigCoordinateError(error)) {
        throw formatNonfiniteFigCoordinateError(record.type, 'fillGeometry.commandsBlob', error)
      }
      throw error
    }
    if (decoded.regionWindings[index] !== geometry.fillRule) {
      throw new Error('FIG 混合填充与源区域不符')
    }
    commands += geometry.fill.length
    if (commands > 131072) throw new Error('FIG 矢量路径超出命令预算')
    const child = node('vector', 0, 0, layer.width, layer.height)
    child.name = `Fill region ${index + 1}`
    child.vectorGeometry = geometry
    child.strokes = []
    const fallback = (message: string, fills: Paint[] = layer.fills.slice()) => {
      degrade?.(message)
      child.fills = fills
    }
    if (bakedStyle === networkStyle) {
      const resolved = resolveRegionStyle(bakedStyle, table, layer.fills, toPaint)
      if (isConcreteStyle(resolved)) {
        child.fills = resolved.paints
      } else {
        fallback(describeStyleFallback(resolved, index))
      }
    } else {
      const bakedResolved = resolveRegionStyle(bakedStyle, table, layer.fills, toPaint)
      const networkResolved = resolveRegionStyle(networkStyle, table, layer.fills, toPaint)
      const equivalentConcrete = isConcreteStyle(bakedResolved) && isConcreteStyle(networkResolved) &&
        paintsEquivalent(bakedResolved.paints, networkResolved.paints)
      const unoverriddenDefault = bakedStyle === 0 && networkResolved.kind === 'missing'
      if (equivalentConcrete) {
        child.fills = bakedResolved.paints
      } else if (unoverriddenDefault) {
        child.fills = layer.fills.slice()
      } else if (bakedStyle !== 0 && networkStyle !== 0) {
        throw new Error('FIG 混合填充与源区域不符')
      } else {
        const displayFills = isConcreteStyle(bakedResolved) && (bakedResolved.paints.length > 0 || !isConcreteStyle(networkResolved) || !networkResolved.paints.length)
          ? bakedResolved.paints
          : isConcreteStyle(networkResolved) && networkResolved.paints.length > 0
            ? networkResolved.paints
            : layer.fills.slice()
        fallback(
          `混合填充区域 ${index + 1} 的烘焙样式(${bakedStyle})与网络区域样式(${networkStyle})存在歧义，已按烘焙显示路径降级并保留独立几何`,
          displayFills,
        )
      }
    }
    return child
  })
  if (layer.strokes.length) {
    const stroke = node('vector', 0, 0, layer.width, layer.height)
    stroke.name = 'Source stroke'
    stroke.vectorGeometry = decoded.vectorGeometry
    stroke.fills = []
    stroke.strokes = layer.strokes
    children.push(stroke)
  }
  layer.kind = 'group'
  layer.fills = []
  layer.strokes = []
  layer.children = children.map(child => child.id)
  return children
}

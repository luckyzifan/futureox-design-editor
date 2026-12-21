import { node, type DesignNode, type Paint } from './model'

function figRegionRule(entry: any) {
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

export function figMixedVectorRegions(
  record: any, layer: DesignNode, getBlob: (index: number) => Uint8Array, readCommands: (index: number) => string,
  toPaint: (source: any, note?: (message: string) => void) => Paint | undefined,
  decodeNetwork: (blob: Uint8Array, scaleX: number, scaleY: number) => FigMixedRegionsDecoded,
  degrade?: (message: string) => void,
): DesignNode[] | undefined {
  const entries = record.fillGeometry
  if (record.type !== 'VECTOR' || !Array.isArray(entries) || entries.length < 2) return
  const hasMixedWindings = entries.some(entry => figRegionRule(entry) === 'evenodd') &&
    entries.some(entry => entry.windingRule === 'NONZERO')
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
  const decoded = decodeNetwork(
    getBlob(source.vectorNetworkBlob),
    scale(layer.width, source.normalizedSize?.x),
    scale(layer.height, source.normalizedSize?.y),
  )
  if (!decoded.vectorGeometry || decoded.regionStyles.length !== entries.length) {
    if (hasMixedWindings) throw new Error('FIG 混合填充未覆盖所有原始区域')
    return
  }
  let commands = 0
  const children = entries.map((entry, index) => {
    const style = entry.styleID ?? 0
    const geometry = figBakedGeometry([entry], readCommands)
    if (decoded.regionStyles[index] !== style || decoded.regionWindings[index] !== geometry.fillRule) {
      throw new Error('FIG 混合填充与源区域不符')
    }
    commands += geometry.fill.length
    if (commands > 131072) throw new Error('FIG 矢量路径超出命令预算')
    const child = node('vector', 0, 0, layer.width, layer.height)
    child.name = `Fill region ${index + 1}`
    child.vectorGeometry = geometry
    child.strokes = []
    const fallback = (message: string) => {
      degrade?.(message)
      child.fills = layer.fills.slice()
    }
    if (style === 0) child.fills = layer.fills.slice()
    else {
      const matching = (source.styleOverrideTable || []).filter((candidate: any) => candidate.styleID === style)
      const definition = matching[0]
      const link = definition?.inheritFillStyleID
      if (matching.length !== 1) {
        fallback(`混合填充区域 ${index + 1} 的 inheritFillStyleID 缺少唯一填充样式定义，已按图层填充降级`)
      } else if (link && (link.sessionID !== 0xffffffff || link.localID !== 0xffffffff)) {
        fallback(`混合填充区域 ${index + 1} 引用的共享填充样式 inheritFillStyleID 无法解析，已按图层填充降级`)
      } else if (definition?.fillPaints === undefined) {
        child.fills = layer.fills.slice()
      } else if (!Array.isArray(definition.fillPaints)) {
        fallback(`混合填充区域 ${index + 1} 的 inheritFillStyleID/fillPaints 定义无效，已按图层填充降级`)
      } else {
        const mapped = definition.fillPaints.flatMap((p: any) => {
          const item = toPaint(p)
          return item ? [item] : []
        })
        if (!mapped.length && definition.fillPaints.length) {
          fallback(`混合填充区域 ${index + 1} 的填充无法表达，已按图层填充降级`)
        } else {
          child.fills = mapped
        }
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

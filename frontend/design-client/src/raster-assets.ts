import type { DesignDocument, DesignNode, Paint } from './model'
import type { DesignSystem } from './design-system'

// Internal to one document. Never a URL to fetch or a host resource grant.
export const RASTER_REF = 'fd-raster:'
const validRef = /^fd-raster:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

export function isRasterReference(value: string): boolean {
  return validRef.test(value)
}

export function rasterUri(doc: Pick<DesignDocument, 'designSystem'>, value: string): string {
  if (!value.startsWith(RASTER_REF)) return value
  const table = doc.designSystem?.rasterAssets
  if (!table || !validRef.test(value) || !Object.hasOwn(table, value)) throw Error('缺少文档内嵌图片')
  return table[value]
}

export function validateRasterAssets(table: DesignSystem['rasterAssets'], valid: (uri: string) => boolean) {
  if (table === undefined) return
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw Error('无效的内嵌图片表')
  for (const [id, uri] of Object.entries(table)) {
    if (!validRef.test(id) || typeof uri !== 'string' || !valid(uri)) throw Error('无效的内嵌图片')
  }
}

/** Only used while the importer still owns the graph. Keep all paints,
 * transforms, adjustments, source bytes and per-instance overrides distinct.
 * The same URI can occur in both materialized layers and authored overrides. */
export function shareImportedRasters(doc: DesignDocument, createSystem: () => DesignSystem) {
  const byUri = new Map<string, Set<Paint>>()
  function visit(paints: unknown) {
    if (!Array.isArray(paints)) return
    for (const p of paints) {
      if (p?.kind !== 'image' || p.video || typeof p.image !== 'string' ||
          p.image.length < 4096 || !p.image.startsWith('data:image/')) continue
      let refs = byUri.get(p.image)
      if (!refs) byUri.set(p.image, refs = new Set())
      refs.add(p)
    }
  }
  for (const n of Object.values(doc.nodes)) {
    visit(n.fills)
    for (const props of Object.values(n.instance?.overrides ?? {})) visit(props.fills)
  }
  let repeated = 0
  for (const [uri, refs] of byUri) repeated += uri.length * (refs.size - 1)
  // Small documents retain their original representation.
  if (repeated < 8 * 1024 * 1024) return
  const system = doc.designSystem ??= createSystem()
  const table = system.rasterAssets ??= {}
  for (const [uri, refs] of byUri) {
    const key = RASTER_REF + crypto.randomUUID()
    table[key] = uri
    for (const p of refs) p.image = key
  }
}

/** Copy every `fd-raster:` entry referenced by `nodes` (and their linked paint
 * styles or instance overrides) from `source` into `target`. */
export function copyReferencedRasterAssets(
  target: DesignDocument,
  source: DesignDocument,
  nodes: Iterable<DesignNode>,
): void {
  const sourceTable = source.designSystem?.rasterAssets
  if (!sourceTable) return
  const refs = new Set<string>()
  const scanPaints = (paints: unknown) => {
    if (!Array.isArray(paints)) return
    for (const p of paints) {
      if (p && typeof p === 'object' && typeof (p as Paint).image === 'string' && (p as Paint).image!.startsWith(RASTER_REF)) {
        refs.add((p as Paint).image!)
      }
    }
  }
  const scanStrokes = (strokes: unknown) => {
    if (!Array.isArray(strokes)) return
    for (const s of strokes) {
      if (s && typeof s === 'object' && 'paint' in s) scanPaints([(s as { paint?: Paint }).paint])
    }
  }
  for (const n of nodes) {
    scanPaints(n.fills)
    scanStrokes(n.strokes)
    for (const props of Object.values(n.instance?.overrides ?? {})) {
      scanPaints(props.fills)
      scanStrokes(props.strokes)
    }
    for (const styleId of Object.values(n.styleRefs ?? {})) {
      const style = styleId ? source.designSystem?.styles[styleId] : undefined
      if (style?.kind === 'paint') {
        scanPaints(style.value)
        scanStrokes(style.strokes)
      }
    }
  }
  if (!refs.size) return
  const system = target.designSystem ??= {
    collections: {},
    variables: {},
    activeModes: {},
    styles: {},
    libraries: {},
  }
  const table = system.rasterAssets ??= {}
  for (const ref of refs) {
    if (Object.hasOwn(sourceTable, ref)) table[ref] = sourceTable[ref]
  }
}

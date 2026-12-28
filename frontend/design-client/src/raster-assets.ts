import type { DesignDocument, DesignNode, Paint } from './model'
import type { AnimationClip } from './animation'
import type { DesignSystem } from './design-system'
import { isEmbeddedRasterUri } from './embedded-raster'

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

/** Resolve a paint image URI (inline data URL or document-local `fd-raster:`
 * reference) to the embedded data URL. Returns undefined for remote/missing
 * values so callers fail closed without throwing from UI eligibility checks. */
export function embeddedRasterUri(
  doc: Pick<DesignDocument, 'designSystem'>,
  value: string | undefined,
): string | undefined {
  if (!value) return undefined
  if (isEmbeddedRasterUri(value)) return value
  if (!value.startsWith(RASTER_REF) || !validRef.test(value)) return undefined
  const table = doc.designSystem?.rasterAssets
  if (!table || !Object.hasOwn(table, value)) return undefined
  return isEmbeddedRasterUri(table[value]) ? table[value] : undefined
}

/** Resolve every paint image reference in a disposable document copy for
 * read-only consumers (SVG export, thumbnails) that cannot emit fd-raster. */
export function materializeRasterReferences(doc: DesignDocument): DesignDocument {
  const table = doc.designSystem?.rasterAssets
  if (!table || !Object.keys(table).length) return doc
  const resolvePaint = <T extends Paint>(paint: T): T => {
    if (paint?.kind !== 'image' || typeof paint.image !== 'string' || !paint.image.startsWith(RASTER_REF)) return paint
    return { ...paint, image: rasterUri(doc, paint.image) }
  }
  const resolvePaints = (paints: unknown): unknown => {
    if (!Array.isArray(paints)) return paints
    let changed = false
    const next = paints.map(item => {
      if (!item || typeof item !== 'object') return item
      const paint = item as Paint
      if (paint.kind === 'image' && typeof paint.image === 'string' && paint.image.startsWith(RASTER_REF)) {
        changed = true
        return resolvePaint(paint)
      }
      return item
    })
    return changed ? next : paints
  }
  const resolveStrokes = (strokes: unknown): unknown => {
    if (!Array.isArray(strokes)) return strokes
    let changed = false
    const next = strokes.map(stroke => {
      if (!stroke || typeof stroke !== 'object' || !('paint' in stroke)) return stroke
      const s = stroke as { paint?: Paint }
      if (!s.paint || s.paint.kind !== 'image' || typeof s.paint.image !== 'string' || !s.paint.image.startsWith(RASTER_REF)) return stroke
      changed = true
      return { ...stroke, paint: resolvePaint(s.paint) }
    })
    return changed ? next : strokes
  }
  let nodesChanged = false
  const nodes: Record<string, DesignNode> = {}
  for (const [id, node] of Object.entries(doc.nodes)) {
    let next = node
    const fills = resolvePaints(node.fills)
    const strokes = resolveStrokes(node.strokes)
    if (fills !== node.fills || strokes !== node.strokes) {
      next = { ...next, fills: fills as Paint[], strokes: strokes as DesignNode['strokes'] }
    }
    if (node.instance?.overrides) {
      let overridesChanged = false
      const overrides: typeof node.instance.overrides = {}
      for (const [key, fields] of Object.entries(node.instance.overrides)) {
        if (!fields || typeof fields !== 'object') {
          overrides[key] = fields
          continue
        }
        const overrideFills = resolvePaints((fields as { fills?: unknown }).fills)
        const overrideStrokes = resolveStrokes((fields as { strokes?: unknown }).strokes)
        if (overrideFills !== (fields as { fills?: unknown }).fills || overrideStrokes !== (fields as { strokes?: unknown }).strokes) {
          overridesChanged = true
          overrides[key] = {
            ...fields,
            ...(overrideFills !== (fields as { fills?: unknown }).fills ? { fills: overrideFills } : {}),
            ...(overrideStrokes !== (fields as { strokes?: unknown }).strokes ? { strokes: overrideStrokes } : {}),
          }
        } else {
          overrides[key] = fields
        }
      }
      if (overridesChanged) next = { ...next, instance: { ...node.instance, overrides } }
    }
    if (next !== node) {
      nodesChanged = true
      nodes[id] = next
    } else {
      nodes[id] = node
    }
  }
  let system = doc.designSystem
  if (system?.styles) {
    let stylesChanged = false
    const styles = { ...system.styles }
    for (const [id, style] of Object.entries(styles)) {
      if (style.kind === 'paint') {
        const value = resolvePaints(style.value)
        const strokes = resolveStrokes(style.strokes)
        if (value !== style.value || strokes !== style.strokes) {
          stylesChanged = true
          styles[id] = {
            ...style,
            value: value as Paint[],
            strokes: strokes as typeof style.strokes,
          }
        }
      }
    }
    if (stylesChanged) system = { ...system, styles }
  }
  if (!nodesChanged && system === doc.designSystem) return doc
  return {
    ...doc,
    ...(nodesChanged ? { nodes } : {}),
    ...(system === doc.designSystem ? {} : { designSystem: system }),
  }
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
  function visitImages(visit: (paint: Paint, uri: string) => void) {
    function image(paint?: Paint) {
      if (paint?.kind === 'image' && !paint.video && typeof paint.image === 'string' &&
          paint.image.length >= 4096 && paint.image.startsWith('data:image/')) visit(paint, paint.image)
    }
    function paints(fills: unknown, strokes: unknown) {
      if (Array.isArray(fills)) for (const paint of fills) image(paint)
      if (Array.isArray(strokes)) for (const stroke of strokes) image(stroke?.paint)
    }
    for (const n of Object.values(doc.nodes)) {
      paints(n.fills, n.strokes)
      for (const props of Object.values(n.instance?.overrides ?? {})) paints(props.fills, props.strokes)
    }
    for (const style of Object.values(doc.designSystem?.styles ?? {})) {
      if (style.kind === 'paint') paints(style.value, style.strokes)
    }
  }

  // JSON writes one copy per occurrence, even for aliased paint objects.
  // Track each distinct URI once to bound temporary storage.
  const byUri = new Map<string, string>()
  let repeated = 0
  visitImages((_, uri) => {
    if (byUri.has(uri)) repeated += uri.length
    else byUri.set(uri, '')
  })
  if (repeated < 8 * 1024 * 1024) return
  const system = doc.designSystem ??= createSystem()
  const table = system.rasterAssets ??= {}
  for (const uri of byUri.keys()) {
    const key = RASTER_REF + crypto.randomUUID()
    table[key] = uri
    byUri.set(uri, key)
  }
  visitImages((paint, uri) => {
    const key = byUri.get(uri)
    if (key) paint.image = key
  })
}

/** Copy every `fd-raster:` entry referenced by `nodes` (and their linked paint
 * styles or instance overrides) from `source` into `target`. Extra style ids
 * cover resources installed wholesale rather than linked from one node. */
export function copyReferencedRasterAssets(
  target: DesignDocument,
  source: DesignDocument,
  nodes: Iterable<DesignNode>,
  extraStyleIds: Iterable<string> = [],
  animations?: Iterable<AnimationClip>,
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
  const scanStyleRefs = (styleRefs: Record<string, string> | undefined) => {
    for (const styleId of Object.values(styleRefs ?? {})) {
      const style = styleId ? source.designSystem?.styles[styleId] : undefined
      if (style?.kind === 'paint') {
        scanPaints(style.value)
        scanStrokes(style.strokes)
      }
    }
  }
  const scannedStyles = new Set<string>()
  const scanStyle = (styleId: string | undefined) => {
    if (!styleId || scannedStyles.has(styleId)) return
    scannedStyles.add(styleId)
    const style = source.designSystem?.styles[styleId]
    if (style?.kind === 'paint') {
      scanPaints(style.value)
      scanStrokes(style.strokes)
    }
  }
  for (const n of nodes) {
    scanPaints(n.fills)
    scanStrokes(n.strokes)
    scanStyleRefs(n.styleRefs)
    for (const props of Object.values(n.instance?.overrides ?? {})) {
      scanPaints(props.fills)
      scanStrokes(props.strokes)
      scanStyleRefs((props as { styleRefs?: Record<string, string> }).styleRefs)
    }
  }
  for (const styleId of extraStyleIds) scanStyle(styleId)
  const scanKeyframe = (keyframe: unknown) => {
    if (!keyframe || typeof keyframe !== 'object') return
    const value = (keyframe as { value?: unknown }).value
    if (!value || typeof value !== 'object') return
    const pose = value as { fills?: unknown; strokes?: unknown }
    scanPaints(pose.fills)
    scanStrokes(pose.strokes)
  }
  for (const clip of animations ?? source.animations ?? []) {
    for (const track of clip.tracks) {
      for (const keyframe of track.keyframes) scanKeyframe(keyframe)
      for (const keyframe of track.authoredKeyframes ?? []) scanKeyframe(keyframe)
      if (track.properties) {
        for (const [channel, entries] of Object.entries(track.properties)) {
          if ((channel !== 'fills' && channel !== 'strokes') || !Array.isArray(entries)) continue
          for (const entry of entries) {
            if (!entry || typeof entry !== 'object' || !('value' in entry)) continue
            if (channel === 'fills') scanPaints((entry as { value?: unknown }).value)
            else scanStrokes((entry as { value?: unknown }).value)
          }
        }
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

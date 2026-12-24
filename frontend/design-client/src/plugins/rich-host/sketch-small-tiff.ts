import { blank, type DesignDocument, type DesignNode } from '../../model'
import { kernelSmallLocalRasterPng, kernelTranscodeExportPng } from '../../kernel/picking'
import { PluginApiError } from './errors'

const SIMPLE_SHAPE_KINDS = new Set(['rectangle', 'ellipse', 'vector', 'polygon', 'star', 'group'])
const SIMPLE_ARTBOARD_KINDS = new Set([...SIMPLE_SHAPE_KINDS, 'frame'])

/** Synchronous compatibility for small, resource-free Sketch layer bitmaps.
 * Keep transforms, parent context and unavailable resources out of this path.
 * The normal export worker remains the appropriate route for complex artwork. */
function localSketchRasterPng(
  document: DesignDocument,
  id: string,
  value: unknown,
  options: { label: string; kinds: ReadonlySet<string>; maxSide: number; maxPixels: number },
) {
  const root = document.nodes[id]
  if (!root) throw new PluginApiError('not_found', 'Layer does not exist')
  const scale = typeof value === 'number' ? value : NaN
  const width = Math.round(root.width * scale), height = Math.round(root.height * scale)
  if (!Number.isFinite(scale) || !Number.isInteger(width) || !Number.isInteger(height) || scale < 0.001 || scale > 128 || width < 1 || height < 1 || width > options.maxSide || height > options.maxSide || width * height > options.maxPixels)
    throw new PluginApiError('plugin_limit', `Synchronous Sketch ${options.label} supports at most ${options.maxSide} × ${options.maxSide} pixels`)
  if (document.colorManagement) throw new PluginApiError('unsupported_api', `Synchronous ${options.label} does not support managed-color documents`)
  const nodes: Record<string, DesignNode> = Object.create(null)
  function add(key: string) {
    if (nodes[key] || Object.keys(nodes).length >= 64) throw new PluginApiError('plugin_limit', `Synchronous ${options.label} selection exceeds 64 local nodes`)
    const n = document.nodes[key]
    if (!n || !options.kinds.has(n.kind) || n.effects.length || n.strokes.length || n.mask || n.booleanOperation || n.instance || n.component || n.spatial || n.graphic || n.sketchTemplate || (n.layout && n.layout.mode !== 'none')
      || n.maskType || n.maskChain || Object.keys(n.bindings ?? {}).length || Object.keys(n.styleRefs ?? {}).length
      || n.blend !== 'normal' || n.fills.some(p => p.kind !== 'solid' && p.kind !== undefined)) throw new PluginApiError('unsupported_api', `Synchronous ${options.label} requires simple resource-free local shapes`)
    nodes[key] = structuredClone(n)
    for (const child of n.children) add(child)
  }
  if (root.transform.slice(0,4).some((v,i)=>Math.abs(v-[1,0,0,1][i])>1e-6))
    throw new PluginApiError('unsupported_api', `Synchronous ${options.label} needs an unscaled layer frame`)
  add(id)
  nodes[id].transform = [1,0,0,1,0,0]
  const doc = blank(`Local ${options.label}`); doc.schemaVersion = document.schemaVersion; doc.nodes = nodes; doc.pages[0].children = [id]
  if (JSON.stringify(doc).length > 128 * 1024) throw new PluginApiError('plugin_limit', `Synchronous ${options.label} shape data exceeds the local limit`)
  return { png: kernelSmallLocalRasterPng(doc, width, height, scale, options.maxSide), scale }
}

export function localSketchSmallTiff(document: DesignDocument, id: string, value: unknown): Uint8Array {
  const { png, scale } = localSketchRasterPng(document, id, value, {
    label: 'TIFF', kinds: SIMPLE_SHAPE_KINDS, maxSide: 256, maxPixels: 256 * 256,
  })
  return kernelTranscodeExportPng(png, 'tiff', scale)
}

/** Bounded synchronous PNG export for simple local layers, used by legacy
 * Sketch plugins such as color-blindless that read sketch.export() as a
 * synchronous Buffer (#6077). Complex artwork still uses the deferred worker. */
export function localSketchSmallPng(document: DesignDocument, id: string, value: unknown): Uint8Array {
  const { png } = localSketchRasterPng(document, id, value, {
    label: 'PNG', kinds: SIMPLE_ARTBOARD_KINDS, maxSide: 2048, maxPixels: 2_097_152,
  })
  return png
}

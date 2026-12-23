import { blank, type DesignDocument, type DesignNode } from '../../model'
import { kernelSmallLocalRasterPng, kernelTranscodeExportPng } from '../../kernel/picking'
import { PluginApiError } from './errors'

/** Synchronous compatibility for small, resource-free Sketch layer bitmaps.
 * Keep transforms, parent context and unavailable resources out of this path.
 * The normal export worker remains the appropriate route for complex artwork. */
export function localSketchSmallTiff(document: DesignDocument, id: string, value: unknown): Uint8Array {
  const root = document.nodes[id]
  if (!root) throw new PluginApiError('not_found', 'Layer does not exist')
  const scale = typeof value === 'number' ? value : NaN
  const width = Math.round(root.width * scale), height = Math.round(root.height * scale)
  if (!Number.isFinite(scale) || !Number.isInteger(width) || !Number.isInteger(height) || scale < 0.001 || scale > 128 || width < 1 || height < 1 || width > 256 || height > 256)
    throw new PluginApiError('plugin_limit', 'Synchronous Sketch TIFF supports at most 256 × 256 pixels')
  if (document.colorManagement) throw new PluginApiError('unsupported_api', 'Synchronous TIFF does not support managed-color documents')
  const eligible = new Set(['rectangle', 'ellipse', 'vector', 'polygon', 'star', 'group'])
  const nodes: Record<string, DesignNode> = Object.create(null)
  function add(key: string) {
    if (nodes[key] || Object.keys(nodes).length >= 64) throw new PluginApiError('plugin_limit', 'Synchronous TIFF selection exceeds 64 local nodes')
    const n = document.nodes[key]
    if (!n || !eligible.has(n.kind) || n.effects.length || n.strokes.length || n.mask || n.booleanOperation || n.instance || n.component || n.spatial || (n.layout && n.layout.mode !== 'none')
      || n.maskType || n.maskChain || Object.keys(n.bindings ?? {}).length || Object.keys(n.styleRefs ?? {}).length
      || n.blend !== 'normal' || n.fills.some(p => p.kind !== 'solid')) throw new PluginApiError('unsupported_api', 'Synchronous TIFF requires simple resource-free local shapes')
    nodes[key] = structuredClone(n)
    for (const child of n.children) add(child)
  }
  if (root.transform.slice(0,4).some((v,i)=>Math.abs(v-[1,0,0,1][i])>1e-6))
    throw new PluginApiError('unsupported_api', 'Synchronous TIFF needs an unscaled layer frame')
  add(id)
  nodes[id].transform = [1,0,0,1,0,0]
  const doc = blank('Local TIFF'); doc.schemaVersion = document.schemaVersion; doc.nodes = nodes; doc.pages[0].children = [id]
  if (JSON.stringify(doc).length > 128 * 1024) throw new PluginApiError('plugin_limit', 'Synchronous TIFF shape data exceeds the local limit')
  const png = kernelSmallLocalRasterPng(doc, width, height, scale)
  return kernelTranscodeExportPng(png, 'tiff', scale)
}

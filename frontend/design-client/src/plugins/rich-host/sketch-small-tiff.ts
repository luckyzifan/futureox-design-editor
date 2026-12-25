import { blank, type DesignDocument, type DesignNode, type Paint } from '../../model'
import { kernelLocalSketchPng, kernelSmallLocalRasterPng, kernelTranscodeExportPng } from '../../kernel/picking'
import { PluginApiError } from './errors'

const SIMPLE_SHAPE_KINDS = new Set(['rectangle', 'ellipse', 'vector', 'polygon', 'star', 'group'])
const SIMPLE_ARTBOARD_KINDS = new Set([...SIMPLE_SHAPE_KINDS, 'frame'])
const COMPOSITE_KINDS = new Set(['frame', 'group', 'section'])
const LOCAL_PNG_MAX_SIDE = 2048
const LOCAL_PNG_MAX_PIXELS = 2_097_152
const LOCAL_COMPOSITE_MAX_NODES = 4096
const LOCAL_COMPOSITE_MAX_BYTES = 16 * 1024 * 1024

function localSketchRasterSize(
  document: DesignDocument,
  root: DesignNode,
  value: unknown,
  label: string,
  maxSide: number,
  maxPixels: number,
) {
  const scale = typeof value === 'number' ? value : NaN
  const width = Math.round(root.width * scale), height = Math.round(root.height * scale)
  if (!Number.isFinite(scale) || !Number.isInteger(width) || !Number.isInteger(height) || scale < 0.001 || scale > 128 || width < 1 || height < 1 || width > maxSide || height > maxSide || width * height > maxPixels)
    throw new PluginApiError('plugin_limit', `Synchronous Sketch ${label} supports at most ${maxSide} × ${maxSide} pixels`)
  if (document.colorManagement) throw new PluginApiError('unsupported_api', `Synchronous ${label} does not support managed-color documents`)
  return { scale, width, height }
}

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
  const { scale, width, height } = localSketchRasterSize(document, root, value, options.label, options.maxSide, options.maxPixels)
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

function paintedNodeDependencies(node: DesignNode) {
  const out: string[] = []
  const add = (paint: Paint | undefined) => { if (paint?.sourceNodeId) out.push(paint.sourceNodeId) }
  if (node.instance?.componentId) out.push(node.instance.componentId)
  for (const fill of node.fills) add(fill)
  for (const stroke of node.strokes) add(stroke.paint)
  return out
}

/** Snapshot one bounded composed selection as an isolated page for the local
 * CPU raster path. Full subtree content (text, images, effects, strokes,
 * gradients and nested masks) stays intact; dependencies such as symbol
 * masters and pattern sources are included without becoming page roots. */
function localSketchCompositePng(document: DesignDocument, id: string, value: unknown) {
  const root = document.nodes[id]
  if (!root) throw new PluginApiError('not_found', 'Layer does not exist')
  const { scale, width, height } = localSketchRasterSize(document, root, value, 'PNG', LOCAL_PNG_MAX_SIDE, LOCAL_PNG_MAX_PIXELS)
  if (root.transform.slice(0, 4).some((v, i) => Math.abs(v - [1, 0, 0, 1][i]) > 1e-6))
    throw new PluginApiError('unsupported_api', 'Synchronous Sketch PNG needs an unscaled layer frame')
  const nodes: Record<string, DesignNode> = Object.create(null)
  const queued = new Set<string>([id])
  const queue = [id]
  for (let index = 0; index < queue.length; index++) {
    const key = queue[index]
    const source = document.nodes[key]
    if (!source) continue
    if (Object.keys(nodes).length >= LOCAL_COMPOSITE_MAX_NODES)
      throw new PluginApiError('plugin_limit', `Synchronous Sketch PNG selection exceeds ${LOCAL_COMPOSITE_MAX_NODES} local nodes`)
    nodes[key] = structuredClone(source)
    for (const dependency of [...source.children, ...paintedNodeDependencies(source)]) {
      if (!dependency || queued.has(dependency)) continue
      queued.add(dependency)
      queue.push(dependency)
    }
  }
  nodes[id].transform = [1, 0, 0, 1, 0, 0]
  const doc = blank('Local PNG')
  doc.id = document.id
  doc.name = document.name
  doc.schemaVersion = document.schemaVersion
  doc.nodes = nodes
  doc.pages[0].children = [id]
  if (document.fonts) doc.fonts = document.fonts
  if (document.designSystem) doc.designSystem = document.designSystem
  if (JSON.stringify(doc).length > LOCAL_COMPOSITE_MAX_BYTES)
    throw new PluginApiError('plugin_limit', 'Synchronous Sketch PNG shape data exceeds the local limit')
  return { doc, scale, width, height }
}

export function localSketchSmallTiff(document: DesignDocument, id: string, value: unknown): Uint8Array {
  const { png, scale } = localSketchRasterPng(document, id, value, {
    label: 'TIFF', kinds: SIMPLE_SHAPE_KINDS, maxSide: 256, maxPixels: 256 * 256,
  })
  return kernelTranscodeExportPng(png, 'tiff', scale)
}

/** Bounded synchronous PNG export for local layers, used by legacy Sketch
 * plugins such as color-blindless that read sketch.export() as a synchronous
 * Buffer (#6077). Simple shapes take the resource-free path; composed
 * artboards/groups render their bounded local subtree through the shared CPU
 * engine. Truly asynchronous or oversized artwork still uses the deferred
 * worker so #5365's fail-closed synchronous read guard remains intact. */
export function localSketchSmallPng(document: DesignDocument, id: string, value: unknown): Uint8Array {
  const root = document.nodes[id]
  if (!root) throw new PluginApiError('not_found', 'Layer does not exist')
  try {
    return localSketchRasterPng(document, id, value, {
      label: 'PNG', kinds: SIMPLE_ARTBOARD_KINDS, maxSide: LOCAL_PNG_MAX_SIDE, maxPixels: LOCAL_PNG_MAX_PIXELS,
    }).png
  } catch (error) {
    if (!COMPOSITE_KINDS.has(root.kind) || !(error instanceof PluginApiError)) throw error
  }
  const { doc, scale, width, height } = localSketchCompositePng(document, id, value)
  return kernelLocalSketchPng(doc, doc.pages[0].id, width, height, scale, LOCAL_PNG_MAX_SIDE, LOCAL_PNG_MAX_PIXELS)
}

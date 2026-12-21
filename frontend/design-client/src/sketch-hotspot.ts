import { presentChrome } from './english-chrome'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { defaultSizing, type DesignDocument, type DesignNode } from './model'

type LayerMetadata = Record<string, { bindings?: Record<string, string> }>

export function isSketchHotspot(doc: DesignDocument, node: DesignNode | undefined) {
  if (!node) return false
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as LayerMetadata | undefined
  return !!(node.bindings?.sketchSourceHotspot || metadata?.[node.id]?.bindings?.sketchSourceHotspot)
}

/** Use the same paintless layer and metadata the Sketch importer produces.
 * The generated layer name follows the host interface locale. */
export function authorSketchHotspot(doc: DesignDocument, node: DesignNode) {
  node.name = presentChrome('热区', interfacePreference.getSnapshot().locale)
  node.fills = []
  node.strokes = []
  node.sizing = { ...defaultSizing(), absolute: true }
  const system = doc.designSystem ??= emptySystem()
  const containers = system.sketchContainers ??= {}
  if (!containers.nodeMetadata || typeof containers.nodeMetadata !== 'object' || Array.isArray(containers.nodeMetadata))
    containers.nodeMetadata = {}
  const metadata = containers.nodeMetadata as LayerMetadata
  metadata[node.id] = { bindings: { sketchSourceHotspot: 'true' } }
  const prototype = doc.prototype ??= { interactions: {} }
  prototype.interactions[node.id] = [{ trigger: 'click', actions: [] }]
}

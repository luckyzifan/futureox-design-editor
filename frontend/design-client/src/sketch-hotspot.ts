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

function dropDescendants(doc: DesignDocument, ids: readonly string[]) {
  for (const id of ids) {
    const child = doc.nodes[id]
    if (!child) continue
    dropDescendants(doc, child.children)
    delete doc.nodes[id]
  }
}

/** Use the same paintless rectangle and metadata the Sketch importer produces.
 * The generated layer name follows the host interface locale. Existing links
 * survive so converting a linked layer never erases its navigation. */
export function authorSketchHotspot(doc: DesignDocument, node: DesignNode) {
  dropDescendants(doc, node.children)
  node.name = presentChrome('热区', interfacePreference.getSnapshot().locale)
  node.kind = 'rectangle'
  node.text = ''
  node.fills = []
  node.strokes = []
  node.effects = []
  node.radii = [0, 0, 0, 0]
  node.children = []
  node.sizing = { ...defaultSizing(), absolute: true }
  delete node.textStyle
  delete node.textRuns
  delete node.textPath
  delete node.pathOffset
  delete node.dynamicStroke
  delete node.vectorGeometry
  delete node.vectorBrush
  delete node.network
  delete node.booleanOperation
  delete node.cornerRadius
  delete node.autoCorners
  delete node.cornerStyle
  delete node.cornerStyles
  delete node.arc
  delete node.connector
  delete node.graphic
  delete node.layout
  delete node.layoutGrid
  delete node.layoutGrids
  delete node.constraints
  delete node.component
  delete node.componentSet
  delete node.componentSetProperties
  delete node.componentKey
  delete node.instance
  delete node.instanceOrigin
  delete node.repeat
  delete node.board
  delete node.maskType
  delete node.maskChain
  delete node.sketchFade
  const system = doc.designSystem ??= emptySystem()
  const containers = system.sketchContainers ??= {}
  if (!containers.nodeMetadata || typeof containers.nodeMetadata !== 'object' || Array.isArray(containers.nodeMetadata))
    containers.nodeMetadata = {}
  const metadata = containers.nodeMetadata as LayerMetadata
  metadata[node.id] = { ...metadata[node.id], bindings: { ...(metadata[node.id]?.bindings ?? {}), sketchSourceHotspot: 'true' } }
  const prototype = doc.prototype ??= { interactions: {} }
  const interactions = (prototype.interactions ??= {})[node.id] ??= []
  if (!interactions.length) interactions.push({ trigger: 'click', actions: [] })
}

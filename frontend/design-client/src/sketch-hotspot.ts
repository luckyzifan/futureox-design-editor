import { pruneAnimations } from './animation'
import { presentChrome } from './english-chrome'
import { interfacePreference } from './interface-preference'
import { defaultSizing, type DesignDocument, type DesignNode } from './model'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from './pattern-source-cleanup'
import { prunePrototypeReferences } from './prototype'
import { deleteSketchNodeBinding, readSketchNodeBinding, setSketchNodeBinding, sketchOrdinaryGroupBinding } from './sketch-node-bindings'
import { TEXT_PATH_SOURCE_BINDING } from './text-path-link'

const HOTSPOT_STRIPPED_BINDING_KEYS = new Set([
  'text',
  'fontSize',
  'cornerRadius',
  'sketchOverlay',
  'sketchSourceBitmap',
  'sketchModernLayout',
])

const HOTSPOT_STRIPPED_BINDING_PREFIXES = [
  'fills.',
  'strokes.',
  'strokeWeights.',
  'effects.',
  'textStyle.',
  'textRuns.',
  'radii.',
  'layout.',
  'layoutGrids.',
  'componentOverrides.',
  'componentVariants.',
  'componentVariant.',
] as const

function isInvalidHotspotBinding(key: string): boolean {
  return key === TEXT_PATH_SOURCE_BINDING ||
    key === sketchOrdinaryGroupBinding ||
    HOTSPOT_STRIPPED_BINDING_KEYS.has(key) ||
    HOTSPOT_STRIPPED_BINDING_PREFIXES.some(prefix => key.startsWith(prefix))
}

export function isSketchHotspot(doc: DesignDocument, node: DesignNode | undefined) {
  if (!node) return false
  return readSketchNodeBinding(doc, node, 'sketchSourceHotspot') === 'true'
}

/** Converting to a hotspot deletes every descendant. A layer whose subtree
 * contains a referenced component master or set must never convert: instances
 * elsewhere keep pointing at the deleted source (#5835). */
export function subtreeHasComponentSource(doc: DesignDocument, node: DesignNode): boolean {
  const queue = [...node.children]
  while (queue.length) {
    const id = queue.pop()
    if (id === undefined) continue
    const child = doc.nodes[id]
    if (!child) continue
    if (child.component || child.componentSet) return true
    queue.push(...child.children)
  }
  return false
}

/** Use the same paintless rectangle layer and metadata the Sketch importer produces.
 * Preserves existing prototype flows when converting an existing layer to a hotspot (#5152). */
export function authorSketchHotspot(doc: DesignDocument, node: DesignNode) {
  const beforeSnapshot: DesignDocument = {
    ...doc,
    nodes: { ...doc.nodes },
    ...(doc.animations ? { animations: [...doc.animations] } : {}),
  }
  const removed = new Set<string>()
  if (node.children.length) {
    const removeQueue = [...node.children]
    while (removeQueue.length) {
      const childId = removeQueue.pop()
      if (!childId || removed.has(childId)) continue
      removed.add(childId)
      const child = doc.nodes[childId]
      if (child?.children.length) removeQueue.push(...child.children)
      delete doc.nodes[childId]
      if (doc.prototype?.interactions) delete doc.prototype.interactions[childId]
    }
    node.children = []
  }
  node.kind = 'rectangle'
  node.name = presentChrome('热区', interfacePreference.getSnapshot().locale)
  node.fills = []
  node.strokes = []
  node.effects = []
  node.radii = [0, 0, 0, 0]
  node.smoothing = 0
  node.clip = false
  node.mask = false
  node.text = ''
  node.fontSize = 16
  delete node.cornerRadius
  delete node.textStyle
  delete node.textRuns
  delete node.textPath
  delete node.network
  delete node.vectorGeometry
  delete node.vectorBrush
  delete node.booleanOperation
  delete node.maskType
  delete node.styleRefs
  delete node.layout
  delete node.layoutGrids
  delete node.dynamicStroke
  delete node.pathOffset
  delete node.strokeWeights
  delete node.arc
  delete node.prototypeOverflow
  delete node.instance
  delete node.component
  delete node.componentSet
  if (node.bindings) {
    for (const key of Object.keys(node.bindings)) {
      if (isInvalidHotspotBinding(key)) delete node.bindings[key]
    }
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
  deleteSketchNodeBinding(doc, node, 'sketchOverlay')
  deleteSketchNodeBinding(doc, node, 'sketchSourceBitmap')
  deleteSketchNodeBinding(doc, node, 'sketchModernLayout')
  deleteSketchNodeBinding(doc, node, sketchOrdinaryGroupBinding)
  node.sizing = { ...defaultSizing(), absolute: true }
  setSketchNodeBinding(doc, node, 'sketchSourceHotspot', 'true')
  pruneAnimations(doc)
  if (removed.size) {
    cleanupDeletedPatternSources(doc, removed)
    cleanupDeletedNodeMetadata(doc, removed)
  }
  prunePrototypeReferences(beforeSnapshot, doc)
  const prototype = doc.prototype ??= { interactions: {} }
  const existing = prototype.interactions[node.id]
  if (!existing?.length) {
    prototype.interactions[node.id] = [{ trigger: 'click', actions: [] }]
  }
}

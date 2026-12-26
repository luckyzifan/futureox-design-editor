import { pruneAnimations } from './animation'
import { tryInverse } from './commands/affine'
import { presentChrome } from './english-chrome'
import { apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { defaultSizing, type DesignDocument, type DesignNode } from './model'
import { cleanupDeletedNodeMetadata, cleanupDeletedPatternSources } from './pattern-source-cleanup'
import { pruneSliceIncludedLayerIds } from './protected-page-guard'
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
  'layoutGrid.',
  'layoutGrids.',
  'sizing.',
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

/** Converting to a hotspot deletes every descendant; refuse containers that
 * still hold any locked child so locked layers are never silently deleted. */
export function subtreeHasLockedChild(doc: DesignDocument, node: DesignNode): boolean {
  const queue = [...node.children]
  while (queue.length) {
    const id = queue.pop()
    if (id === undefined) continue
    const child = doc.nodes[id]
    if (!child) continue
    if (child.locked) return true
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
    const collectQueue = [...node.children]
    while (collectQueue.length) {
      const childId = collectQueue.pop()
      if (!childId || removed.has(childId)) continue
      removed.add(childId)
      const child = doc.nodes[childId]
      if (child?.children.length) collectQueue.push(...child.children)
    }
    if (removed.size) {
      if (doc.reviews?.length) {
        const invNodeWorld = tryInverse(worldMatrix(doc, node.id))
        for (const review of doc.reviews) {
          if (!review.nodeId || !removed.has(review.nodeId)) continue
          if (invNodeWorld && doc.nodes[review.nodeId]) {
            const worldPos = apply(worldMatrix(doc, review.nodeId), review.position)
            const localPos = apply(invNodeWorld, worldPos)
            if (Number.isFinite(localPos.x) && Number.isFinite(localPos.y)) review.position = localPos
          }
          review.nodeId = node.id
        }
      }
      pruneSliceIncludedLayerIds(doc, removed)
      for (const childId of removed) {
        delete doc.nodes[childId]
        if (doc.prototype?.interactions) delete doc.prototype.interactions[childId]
      }
    }
    node.children = []
  }
  node.kind = 'rectangle'
  node.width = Number.isFinite(node.width) ? Math.max(0.01, node.width) : 0.01
  node.height = Number.isFinite(node.height) ? Math.max(0.01, node.height) : 0.01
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
  delete node.autoCorners
  delete node.cornerStyle
  delete node.cornerStyles
  delete node.textStyle
  delete node.textRuns
  delete node.textPath
  delete node.network
  delete node.vectorGeometry
  delete node.vectorBrush
  delete node.booleanOperation
  delete node.maskType
  delete node.maskChain
  delete node.styleRefs
  delete node.sketchLayerStyleOverridden
  delete node.sketchTextStyleOverridden
  delete node.layout
  delete node.layoutGrid
  delete node.layoutGrids
  delete node.guides
  delete node.dynamicStroke
  delete node.pathOffset
  delete node.strokeWeights
  delete node.arc
  delete node.repeat
  delete node.spatial
  delete node.connector
  delete node.board
  delete node.codeLayer
  delete node.exportSettings
  delete node.variableModes
  delete node.sketchFade
  delete node.sketchData
  delete node.devStatus
  delete node.prototypeOverflow
  delete node.instance
  delete node.component
  delete node.componentSet
  delete (node as Record<string, unknown>).slot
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
  const parent = Object.values(doc.nodes).find(candidate => candidate.children.includes(node.id))
  if (parent?.layout && parent.layout.mode !== 'none') {
    node.sizing = { ...defaultSizing(), absolute: true }
  } else {
    delete node.sizing
  }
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

import { presentChrome } from './english-chrome'
import { interfacePreference } from './interface-preference'
import { defaultSizing, type DesignDocument, type DesignNode } from './model'
import { readSketchNodeBinding, setSketchNodeBinding } from './sketch-node-bindings'

export function isSketchHotspot(doc: DesignDocument, node: DesignNode | undefined) {
  if (!node) return false
  return readSketchNodeBinding(doc, node, 'sketchSourceHotspot') === 'true'
}

/** Use the same paintless rectangle layer and metadata the Sketch importer produces.
 * Preserves existing prototype flows when converting an existing layer to a hotspot (#5152). */
export function authorSketchHotspot(doc: DesignDocument, node: DesignNode) {
  if (node.children.length) {
    const removeQueue = [...node.children]
    const removed = new Set<string>()
    while (removeQueue.length) {
      const childId = removeQueue.pop()!
      if (removed.has(childId)) continue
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
  delete node.instance
  delete node.component
  delete node.componentSet
  node.sizing = { ...defaultSizing(), absolute: true }
  setSketchNodeBinding(doc, node, 'sketchSourceHotspot', 'true')
  const prototype = doc.prototype ??= { interactions: {} }
  const existing = prototype.interactions[node.id]
  if (!existing?.length) {
    prototype.interactions[node.id] = [{ trigger: 'click', actions: [] }]
  }
}

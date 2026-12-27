import { layerFlowOrder } from './layer-order'
import { immutableDocument, projectedNode } from './immutable-document'
import type { DesignDocument, DesignNode } from './model'

// A constant-size, weakly owned certificate of an already computed document
// diff. No document chain, node index, or descendant arrays are retained here.
const transitions = new WeakMap<DesignDocument, {
  before: WeakRef<DesignDocument>; topology: boolean; names: boolean; flow: boolean
}>()
export function sameLayerChildren(a: readonly string[], b: readonly string[]) {
  return a === b || (a.length === b.length && a.every((id, i) => id === b[i]))
}
export function certifyLayerTransition(before: DesignDocument, after: DesignDocument, changed: Record<string, DesignNode | null>) {
  let topology = false, names = false, flow = false
  const ownNode = (doc: DesignDocument, id: string): DesignNode | undefined => {
    const candidate = projectedNode(doc, id)
    return candidate && typeof candidate === 'object' && Array.isArray(candidate.children) ? candidate : undefined
  }
  for (const id of Object.keys(changed)) {
    const a = ownNode(before, id), b = ownNode(after, id)
    if (!a || !b) { topology = true; names = true; flow = true; continue }
    topology ||= !sameLayerChildren(a.children, b.children)
    names ||= a.name !== b.name
    flow ||= layerFlowOrder(a) !== layerFlowOrder(b) || layerFlowOrder(a, true) !== layerFlowOrder(b, true)
  }
  transitions.set(after, { before: new WeakRef(before), topology, names, flow })
}
export function layerTransition(before: DesignDocument, after: DesignDocument) {
  const value = transitions.get(after)
  if (value?.before.deref() === before) return value
  if (import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0' &&
      immutableDocument(before) && immutableDocument(after)) {
    const reverse = transitions.get(before)
    if (reverse?.before.deref() === after) return reverse
    const common = reverse?.before.deref()
    if (reverse && value && common && common === value.before.deref()) {
      return {
        before: value.before,
        topology: reverse.topology || value.topology,
        names: reverse.names || value.names,
        flow: reverse.flow || value.flow,
      }
    }
  }
  return undefined
}

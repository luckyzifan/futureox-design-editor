import type { DesignDocument,Matrix } from '../model'
import { captureImmutableTransforms, immutableDocument, hasProjectedNode, projectedNode } from '../immutable-document'
import { scenePoseSource } from '../pose-document'
import { MAX_LIVE_SELECTION } from './interaction-limit'

type PoseSource = Readonly<{ document: DesignDocument; transforms: Readonly<Record<string, Matrix>> }>
const sources=new WeakMap<DesignDocument,PoseSource & {readonly immutableBase: boolean}>()
/** Private producer witness. Only a transforms-only snapshot constructed here
 * may request derivation from an acknowledged authored document. */
export function interactionPatchedDocument(document:DesignDocument,patches:Record<string,{transform?:Matrix}>):DesignDocument {
  const immutableBase = immutableDocument(document)
  const entries=Object.entries(patches),eligible=entries.length>0&&entries.length<=MAX_LIVE_SELECTION&&entries.every(([id,p])=>
    hasProjectedNode(document,id)&&Object.keys(p).every(key=>key==='transform')&&p.transform?.length===6&&p.transform.every(Number.isFinite))
  const transforms:Record<string,Matrix>={}
  if (eligible && immutableBase && import.meta.env.VITE_DESIGN_EARLY_AUTHORITATIVE_SYNC !== '0') {
    const captured = captureImmutableTransforms(document, entries.map(([id, patch]) => [id, patch.transform!] as [string, Matrix]))
    if (captured) {
      for (const [id] of entries) Object.defineProperty(transforms, id, { value: projectedNode(captured,id).transform, enumerable: true })
      sources.set(captured, Object.freeze({ document, transforms: Object.freeze(transforms), immutableBase }))
      return captured
    }
  }
  const nodes={...document.nodes}
  for(const [id,patch] of entries){
    const transform=eligible?Object.freeze([...patch.transform!]) as unknown as Matrix:patch.transform
    const value=eligible ? {...document.nodes[id],transform:transform!} : {...document.nodes[id],...patch,...(transform?{transform}:{})}
    Object.defineProperty(nodes,id,{value:eligible?Object.freeze(value):value,writable:true,enumerable:true,configurable:true})
    if(eligible)Object.defineProperty(transforms,id,{value:transform,enumerable:true})
  }
  const candidate={...document,nodes}
  if (eligible) {
    Object.freeze(nodes)
    Object.freeze(candidate)
    sources.set(candidate, Object.freeze({ document, transforms: Object.freeze(transforms), immutableBase }))
  }
  return candidate
}
export function interactionDocumentSource(document:DesignDocument){return sources.get(document)}

/** Both a worker presentation and an Editor pose can be derived independently
 * from the same immutable document. Their producers own every changed node;
 * accepting their union avoids scanning unrelated layers during a handoff. */
export function poseOrigin(document: DesignDocument): PoseSource | undefined {
  const view = sources.get(document)
  // Freezing an originally mutable source later cannot certify an older copy.
  if (view?.immutableBase) return view
  return scenePoseSource(document)
}

export function relatedPoseNodeIds(before: DesignDocument, after: DesignDocument): ReadonlySet<string> | undefined {
  const to = poseOrigin(after)
  if (to?.document === before) return new Set(Object.keys(to.transforms))
  const from = poseOrigin(before)
  if (from?.document === after) return new Set(Object.keys(from.transforms))
  if (from && to && from.document === to.document)
    return new Set([...Object.keys(from.transforms), ...Object.keys(to.transforms)])
}

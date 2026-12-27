import { movePreviewPoseLimit } from './kernel/render-flag-policy'
import type { DesignDocument, DesignNode, Matrix } from './model'
import { equalValue, produceNodeTransformsDraft } from './document-patch'
import { freezeOwnedDocument, immutableDocument, hasProjectedNode, projectedNode } from './immutable-document'

type PoseSource = { before:WeakRef<DesignDocument>; transforms:Readonly<Record<string,Matrix>> }
type CommittedPose = { before: WeakRef<DesignDocument>; ids: string[] }
const sources = new WeakMap<DesignDocument, PoseSource | CommittedPose>()

function activePose(document: DesignDocument) {
  const source = sources.get(document)
  return source && 'transforms' in source ? source : undefined
}

function copyTransform(patch: Partial<DesignNode>): Matrix | undefined {
  const descriptor = Object.getOwnPropertyDescriptor(patch, 'transform')
  if (!descriptor || !('value' in descriptor) || Object.keys(patch).length !== 1) return
  const matrix = descriptor.value
  if (!Array.isArray(matrix) || matrix.length !== 6 || Object.getPrototypeOf(matrix) !== Array.prototype) return
  const values: number[] = []
  for (let i=0; i<6; i++) {
    const item=Object.getOwnPropertyDescriptor(matrix,String(i))
    if (!item || !('value' in item) || typeof item.value!=='number' || !Number.isFinite(item.value) || Math.abs(item.value)>1e7) return
    values.push(item.value)
  }
  if (Math.abs(values[0]*values[3]-values[1]*values[2])<1e-9) return
  return Object.freeze(values) as unknown as Matrix
}

/** The producer makes the entire transition. A list of changed IDs from a
 * caller cannot certify an unchanged subtree or authorize graph operations. */
export function producePoseDocument(before: DesignDocument, patches: Readonly<Record<string,Partial<DesignNode>>>, reuseOwnedPose = false, currentPreview?: DesignDocument): DesignDocument | undefined {
  const ids = Object.keys(patches)
  if (!ids.length || ids.length>4096) return
  const transforms: Record<string,Matrix> = Object.create(null)
  for (const id of ids) {
    if (!hasProjectedNode(before,id)) return
    const transform=copyTransform(patches[id])
    if (!transform) return
    transforms[id]=transform
  }
  if (ids.every(id=>transforms[id].every((v,i)=>Object.is(v,projectedNode(before,id).transform[i])))) return before
  const previous = activePose(before), root = previous?.before.deref()
  const combined = root ? {...previous!.transforms,...transforms} : transforms
  if (Object.keys(combined).length>4096) return
  const base = root ?? before
  // Reuse only this editor's live preview with an exact, still-active receipt.
  // Retiring on commit invalidates this path even for identical matrices.
  if (reuseOwnedPose && currentPreview) {
    const source = activePose(currentPreview)
    if (source && source.before.deref() === base) {
      const previousIds = Object.keys(source.transforms)
      const currentIds = Object.keys(combined)
      if (currentIds.length === previousIds.length && currentIds.every((id, i) =>
        id === previousIds[i] && combined[id].every((v, j) => Object.is(v, source.transforms[id][j]))))
        return currentPreview
    }
  }
  const owned = immutableDocument(base) && Object.keys(combined).length <= movePreviewPoseLimit(import.meta.env?.VITE_DESIGN_WIDE_MOVE_PREVIEW)
    ? produceNodeTransformsDraft(base, combined)
    : undefined
  const doc = owned ?? produceNodeTransformsDraft(base, combined)
  if (doc !== base && immutableDocument(base) && (immutableDocument(doc) || freezeOwnedDocument(doc))) {
    sources.set(doc,{before:new WeakRef(base),transforms:Object.freeze(combined)})
  }
  return doc
}

/** History must still admit these operations in the native graph. */
export function poseDocumentSource(before: DesignDocument, after: DesignDocument) {
  const receipt=activePose(after)
  if (receipt?.before.deref()===before && immutableDocument(before) && immutableDocument(after)) return receipt.transforms
}
/** Release can commit before React reads the last pose. Keep just its
 * bounded ID list for scene derivation. A new gesture starts at the
 * committed root, and history cannot consume this record as an edit. */
export function retirePoseDocument(document: DesignDocument) {
  const source = activePose(document)
  if (!source) return
  const ids = Object.keys(source.transforms)
  if (ids.length <= movePreviewPoseLimit(import.meta.env?.VITE_DESIGN_WIDE_MOVE_PREVIEW)) sources.set(document, { before: source.before, ids })
  else sources.delete(document)
}

export function scenePoseSource(document: DesignDocument) {
  const source = sources.get(document)
  const before = source?.before.deref()
  if (!source || !before || !immutableDocument(before) || !immutableDocument(document)) return
  const transforms = 'transforms' in source ? source.transforms
    : Object.fromEntries(source.ids.map(id => [id, projectedNode(document,id).transform]))
  return { document: before, transforms }
}

/** Auto-sized text still needs the full layout solve. Only publish the
 * transform witness if it exactly reproduces that solve, including siblings,
 * metrics, resources and constraints. Never reuse this decision on another input. */
export function resolvedTextPose(before: DesignDocument, resolved: DesignDocument,
  patches: Readonly<Record<string, Partial<DesignNode>>>) {
  if (import.meta.env.VITE_DESIGN_POSE_PATCHES === '0' || !immutableDocument(before)) return resolved
  const ids = Object.keys(patches)
  if (ids.length !== 1) return resolved
  const node = projectedNode(before, ids[0])
  if (node?.kind !== 'text' || node.sizing?.width !== 'hug' || node.mask || node.textPath ||
      node.instanceOrigin || node.children.length || node.spatial || node.repeat) return resolved
  const pose = producePoseDocument(before, patches)
  return pose && equalValue(pose, resolved) ? pose : resolved
}

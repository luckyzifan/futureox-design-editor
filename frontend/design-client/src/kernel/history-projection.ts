import { MAX_TRANSITION_IDS, rememberDocumentTransition, type DocumentPatch } from '../document-patch'
import { captureImmutableTransforms, projectionRoot, immutableDocument, restoreHistoryRows, sameHistoryTableOrder, projectedNode, hasProjectedNode, hasSharedRoster } from '../immutable-document'
import type { DesignDocument, DesignNode, Matrix } from '../model'

/** Rust owns the atomic op timeline. The authored projection must retain
 * extension fields and absent vs null values that typed graph ops normalize.
 * A weak identity shortcut never pins the previous large node table. */
export type HistoryProjection = { full: DesignDocument } | {
  exact: WeakRef<DesignDocument>
  root: Omit<DesignDocument, 'nodes'> & { nodes: undefined }
  rows: ReadonlyMap<string, DesignNode>
  transforms?: readonly string[]
}

function hasOwnEnumerableKey(value: object) {
  for (const key in value) if (Object.hasOwn(value, key)) return true
  return false
}

function ownsEnumerableKeyCount(value: object) {
  let count = 0
  for (const key in value) if (Object.hasOwn(value, key)) count++
  return count
}

function finiteTransformValues(transform: readonly number[]) {
  const length = transform.length
  for (let i = 0; i < length; i++) {
    if (!(i in transform)) continue
    const value = transform[i]
    if (!Number.isFinite(value) || Object.is(value, -0)) return false
  }
  return true
}

function sameOwnNodeFields(source: DesignNode, next: DesignNode) {
  for (const field in source) {
    if (!Object.hasOwn(source, field)) continue
    const key = field as keyof DesignNode
    if (!Object.hasOwn(next, field) || (key !== 'transform' && !Object.is(source[key], next[key]))) return false
  }
  return true
}

export function historyProjection(target: DesignDocument, base: DesignDocument, patch: DocumentPatch, native = false): HistoryProjection {
  const ids = Object.keys(patch.nodes)
  if (!ids.length || ids.length > MAX_TRANSITION_IDS || hasOwnEnumerableKey(patch.fields) ||
      !immutableDocument(target) || !immutableDocument(base) || (!hasSharedRoster(target,base) && !sameHistoryTableOrder(target.nodes, base.nodes)))
    return { full: target }
  const rows = new Map<string, DesignNode>()
  let poses = native && ids.length <= 4096
  let bytes = 2
  for (const id of ids) {
    if (!hasProjectedNode(target,id) || !hasProjectedNode(base,id)) return { full: target }
    const source = projectedNode(target,id)
    if (source.id !== id) return { full: target }
    const next = projectedNode(base,id)
    rows.set(id, source)
    if (poses) {
      bytes += 6 * id.length + 3
      poses = !!id.length && id.length <= 256 && bytes <= 512 * 1024 && next.id === id &&
        source.transform !== next.transform && source.transform.length === 6 && next.transform.length === 6 &&
        finiteTransformValues(source.transform) && finiteTransformValues(next.transform) &&
        ownsEnumerableKeyCount(source) === ownsEnumerableKeyCount(next) &&
        sameOwnNodeFields(source, next)
    }
  }
  // IDs plus root metadata suffice for a native transform edit. The graph
  // snapshot is the sole strong owner of the historic transform values.
  if (poses) rows.clear()
  const root = projectionRoot(target)
  return { exact: new WeakRef(target), root, rows, transforms: poses ? ids : undefined }
}

export function materializeHistory(entry: HistoryProjection, base: DesignDocument,
  graph?: { historyTransforms?(ids: readonly string[], redo: boolean): Float64Array }, redo = false) {
  if ('full' in entry) return entry.full
  const retained = entry.exact.deref()
  if (entry.transforms) {
    const ids = entry.transforms
    const values = graph?.historyTransforms?.(ids, redo)
    if (!values || values.length !== ids.length * 6) throw Error('Invalid graph history projection')
    if (retained) {
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i], at = i * 6
        let transform: Matrix | undefined
        for (let j = 0; j < 6; j++) {
          const value = values[at+j]
          if (!Number.isFinite(value) || !Object.is((transform ??= projectedNode(retained,id).transform)[j], value))
            throw Error('Graph history projection mismatch')
        }
      }
      return retained
    }
    const poses: [string, Matrix][] = []
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i], at = i * 6
      for (let j = 0; j < 6; j++) {
        if (!Number.isFinite(values[at+j])) throw Error('Graph history projection mismatch')
      }
      poses.push([id, Array.from(values.subarray(at, at + 6)) as Matrix])
    }
    const result = captureImmutableTransforms(base, poses)
    if (!result) throw Error('Cannot restore graph transforms')
    rememberDocumentTransition(base, result, [...ids])
    return result
  }
  if (retained) return retained
  const restored = restoreHistoryRows(base, entry.rows, entry.root)
  rememberDocumentTransition(base, restored, [...entry.rows.keys()])
  return restored
}

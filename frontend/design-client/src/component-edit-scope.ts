import { documentPatch, documentTransitionNodeIds, produceDocumentDraft } from './document-patch'
import { immutableDocument, projectedChanges, projectedIds, projectedNode, projectedNodeCount } from './immutable-document'
import { closedRemoval } from './kernel/subtree-commit'
import type { DesignDocument, DesignNode } from './model'
import { pageShapeEdit } from './page-shape-edit'
import { cleanupDeletedDocumentReferences } from './pattern-source-cleanup'
import { editIndex, hasSketchSmartLayout } from './scene-dependencies'

type FlatProof = { before: WeakRef<DesignDocument>; charge: number; committed: boolean }
const flat = new WeakMap<DesignDocument, FlatProof>()

/** A producer proof is provisional until GraphApi accepts the same pair. */
export function confirmFlatEdit(before: DesignDocument, after: DesignDocument) {
  const entry = flat.get(after)
  if (entry && entry.before.deref() === before) entry.committed = true
}
export function committedFlatEdit(after: DesignDocument) {
  const entry = flat.get(after)
  const before = entry?.committed && entry.before.deref()
  return before ? { before, charge: entry.charge } : undefined
}

// Compare actual immutable records, never a caller's selection or dirty flag.
function unchanged(a: object, b: object, except: readonly string[]) {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) &&
    (except.includes(k) || Object.is(Reflect.get(a, k), Reflect.get(b, k))))
}

function fixedContainer(d: DesignDocument, n: DesignNode) {
  return (n.kind === 'frame' || n.kind === 'group') && !n.component && !n.componentSet &&
    !n.instance && !n.instanceOrigin && !n.componentKey && !n.board && !n.graphic && !n.booleanOperation &&
    !n.bindings && !n.variableModes && !n.styleRefs && !n.mask && !n.spatial &&
    (!n.layout || n.layout.mode === 'none') && (!n.sizing || n.sizing.width === 'fixed' && n.sizing.height === 'fixed') &&
    !hasSketchSmartLayout(d, n)
}

/** Cut a complete ordinary group or standalone instance. Deleting an instance
 * descendant alone must still author visibility overrides. Dynamic parents,
 * deleted definitions, slots and any surviving dependency keep the full path.
 * The complete result is validated before publication in either case. */
export function structuralEdit(before: DesignDocument, after: DesignDocument) {
  const shape = pageShapeEdit(before, after)
  if (shape) return { ...shape, validateAll: false }
  if (before === after || before.pages !== after.pages || before.schemaVersion < 21 ||
      !before.rasterProfile || before.animations?.length || before.reviews?.length ||
      before.prototype || before.fdCompatibility || !immutableDocument(before) || !immutableDocument(after) ||
      projectedNodeCount(before) < 512 || projectedNodeCount(before) <= projectedNodeCount(after) ||
      !unchanged(before, after, ['nodes', 'designSystem'])) return
  const cut = closedRemoval(before, after, documentPatch(before, after))
  if (!cut || cut.checked.length < 2) return
  const removed = new Set(cut.checked), index = editIndex(before)
  if (index.translationReferences || index.hasPoseDisqualifiers ||
      projectedNodeCount(before) !== projectedNodeCount(after) + removed.size) return
  let owner: string | undefined = cut.parent.id
  while (owner && projectedNode(before, owner)) {
    if (!fixedContainer(before, projectedNode(before, owner))) return
    owner = index.parents.get(owner)
  }
  if (!owner || !before.pages.some(p => p.id === owner)) return
  const kept = projectedIds(after)
  let rank = 0
  for (const id of projectedIds(before)) {
    const n = projectedNode(before, id)
    if (n.spatial || n.componentSet || n.instance?.slotContents) return
    if (removed.has(id)) {
      if (n.component || n.instanceOrigin && !removed.has(n.instanceOrigin.owner)) return
    } else {
      if (kept[rank++] !== id || id !== cut.parent.id && n !== projectedNode(after, id) ||
          n.instanceOrigin && removed.has(n.instanceOrigin.owner) ||
          n.instance && removed.has(n.instance.componentId)) return
    }
  }
  // Keep the regular metadata and pattern cleanup authoritative. A changed
  // consumer, even outside this page, requires the ordinary edit pipeline.
  if (produceDocumentDraft(after, draft => cleanupDeletedDocumentReferences(before, after, draft)) !== after) return
  // Only removals, including metadata and child-list entries. Never credit
  // reclaimed bytes to later edits, even when the wire is much smaller.
  flat.set(after, { before: new WeakRef(before), charge: 0, committed: false })
  return { document: after, ids: [cut.parent.id], pageId: owner, layout: false, translation: false, validateAll: true }
}

// Component override editing owns a private deep copy. Compare the small
// instance records exactly (including signed zero) rather than by identity.
function sameRecord(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || depth >= 64 ||
      Array.isArray(a) !== Array.isArray(b) || Array.isArray(a) && a.length !== Reflect.get(b, 'length')) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) &&
    sameRecord(Reflect.get(a, k), Reflect.get(b, k), depth + 1))
}

/** After captureOverrides, an already-materialized instance may differ only
 * in root opacity and its matching stored override. No ancestor may publish
 * this instance as part of another master or derive its paint from bindings. */
export function instanceOpacityOnly(before: DesignDocument, after: DesignDocument) {
  if (before === after || before.animations?.length || !immutableDocument(before) ||
      !immutableDocument(after) || !unchanged(before, after, ['nodes'])) return false
  const ids = documentTransitionNodeIds(before, after)
  if (ids?.size !== 1) return false
  const [id] = ids
  const a = projectedNode(before, id), b = projectedNode(after, id)
  if (!a?.instance || !b?.instance || a.instanceOrigin || a.component || a.componentSet ||
      a.instance.slotContents || a.bindings || a.variableModes || a.styleRefs || a.spatial ||
      !unchanged(a, b, ['opacity', 'instance']) || a.opacity === b.opacity ||
      !Number.isFinite(b.opacity) || b.opacity < 0 || b.opacity > 1 || projectedChanges(before, after)?.length !== 1) return false
  const prev = a.instance.overrides, next = b.instance.overrides
  if (!prev || !next || !next.$root || !Object.is(next.$root.opacity, b.opacity)) return false
  for (const [left, right, key] of [[a.instance, b.instance, 'overrides'], [prev, next, '$root'], [prev.$root ?? {}, next.$root, 'opacity']] as const) {
    for (const field of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (field !== key && (Object.hasOwn(left, field) !== Object.hasOwn(right, field) ||
          !sameRecord(Reflect.get(left, field), Reflect.get(right, field)))) return false
    }
  }
  const index = editIndex(before)
  if (index.translationReferences || index.hasPoseDisqualifiers) return false
  let at = index.parents.get(id)
  for (; at && projectedNode(before, at); at = index.parents.get(at)) {
    if (!fixedContainer(before, projectedNode(before, at))) return false
  }
  if (!at || !before.pages.some(p => p.id === at)) return false
  flat.set(after, { before: new WeakRef(before), charge: 3 * JSON.stringify(b).length + 256, committed: false })
  return { pageId: at, ids: [id] }
}

import { stackOrder } from './layer-order'
import type { DesignDocument, DesignNode, StackingOrder } from './model'

function isActiveSiblingMask(node: DesignNode | undefined): boolean {
  return !!node?.mask && (node.visible || node.maskType === 'shape' || !!node.sketchFade)
}

type StackOrderSegment =
  | { kind: 'unmasked'; ids: string[] }
  | { kind: 'mask'; maskId: string; contentIds: string[] }

function partitionMaskSegments(
  doc: DesignDocument,
  children: readonly string[],
  isMask: (node: DesignNode | undefined) => boolean,
): StackOrderSegment[] {
  const segments: StackOrderSegment[] = []
  let unmasked: string[] = []
  const flushUnmasked = () => {
    if (!unmasked.length) return
    segments.push({ kind: 'unmasked', ids: unmasked })
    unmasked = []
  }
  let i = 0
  while (i < children.length) {
    const id = children[i]
    if (!isMask(doc.nodes[id])) {
      unmasked.push(id)
      i++
      continue
    }
    flushUnmasked()
    const contentIds: string[] = []
    i++
    while (i < children.length) {
      const nextId = children[i]
      const next = doc.nodes[nextId]
      if (isMask(next) || next?.maskChain === 'break') break
      contentIds.push(nextId)
      i++
    }
    segments.push({ kind: 'mask', maskId: id, contentIds })
  }
  flushUnmasked()
  return segments
}

function flattenSegments(segments: readonly StackOrderSegment[]): string[] {
  const result: string[] = []
  for (const segment of segments) {
    if (segment.kind === 'unmasked') result.push(...segment.ids)
    else result.push(segment.maskId, ...segment.contentIds)
  }
  return result
}

/** Reorder a Stack / Auto Layout container's children when toggling stacking
 * order (`first-on-top` <-> `last-on-top`). Plain stacks mirror every painter
 * slot so Ignore Stack children stay aligned with the flow's visual sequence.
 * Containers with sibling masks keep every mask below its masked siblings and
 * never sweep unmasked layers into a mask chain. */
export function reorderStackChildrenForOrderChange(
  doc: DesignDocument,
  children: readonly string[],
): string[] {
  if (children.length < 2) return [...children]
  const hasActiveMask = children.some(id => isActiveSiblingMask(doc.nodes[id]))
  const hasAnyMask = hasActiveMask || children.some(id => !!doc.nodes[id]?.mask)
  if (!hasAnyMask) return [...children].reverse()

  const isMask = hasActiveMask
    ? isActiveSiblingMask
    : (node: DesignNode | undefined) => !!node?.mask
  const segments = partitionMaskSegments(doc, children, isMask)

  // Mirror segment order and each segment's interior while keeping every mask
  // anchored below its masked siblings. Safe iff every unmasked run that lands
  // after a mask begins with a `maskChain === 'break'` sentinel.
  const mirrored: StackOrderSegment[] = [...segments].reverse().map(segment =>
    segment.kind === 'mask'
      ? { kind: 'mask', maskId: segment.maskId, contentIds: [...segment.contentIds].reverse() }
      : { kind: 'unmasked', ids: [...segment.ids].reverse() },
  )
  const preservesMaskBoundaries = mirrored.every((segment, index) => {
    if (index === 0 || segment.kind !== 'unmasked') return true
    return doc.nodes[segment.ids[0]]?.maskChain === 'break'
  })
  if (preservesMaskBoundaries) return flattenSegments(mirrored)

  // When a leading unmasked run without a break sentinel cannot cross past a
  // mask, keep segment boundaries intact and mirror only safe interiors plus
  // contiguous runs of adjacent mask scopes.
  const preserved: StackOrderSegment[] = []
  let at = 0
  while (at < segments.length) {
    const current = segments[at]
    if (current.kind === 'unmasked') {
      if (at === 0) {
        preserved.push({ kind: 'unmasked', ids: [...current.ids].reverse() })
      } else {
        const [sentinel, ...tail] = current.ids
        preserved.push({ kind: 'unmasked', ids: [sentinel, ...tail.reverse()] })
      }
      at++
      continue
    }
    const run: Extract<StackOrderSegment, { kind: 'mask' }>[] = []
    while (at < segments.length && segments[at].kind === 'mask') {
      const seg = segments[at] as Extract<StackOrderSegment, { kind: 'mask' }>
      run.push({ kind: 'mask', maskId: seg.maskId, contentIds: [...seg.contentIds].reverse() })
      at++
    }
    preserved.push(...run.reverse())
  }
  return flattenSegments(preserved)
}

export function applyStackingOrderChange(
  draft: DesignDocument,
  target: DesignNode,
  order: StackingOrder,
): void {
  const current = target.layout
  if (!current || (current.mode !== 'horizontal' && current.mode !== 'vertical')) return
  if (stackOrder(current) !== order) {
    target.children = reorderStackChildrenForOrderChange(draft, target.children)
  }
  current.stackingOrder = order
  delete current.reverseFlow
  if (draft.schemaVersion < 31) draft.schemaVersion = 31
}

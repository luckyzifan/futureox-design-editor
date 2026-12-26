import type { Editor } from './engine'
import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import type { DesignDocument, DesignNode, Network } from './model'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'

export type VectorFillRule = 'evenodd' | 'nonzero'

function hasClosedNetworkLoop(network: Network): boolean {
  if (!network.edges.length) return false
  const parent = new Map<string, string>()
  const find = (id: string): string => {
    let cur = id
    while (parent.has(cur) && parent.get(cur) !== cur) {
      cur = parent.get(cur)!
    }
    let walk = id
    while (walk !== cur) {
      const next = parent.get(walk)!
      parent.set(walk, cur)
      walk = next
    }
    return cur
  }
  for (const v of network.vertices) parent.set(v.id, v.id)
  for (const edge of network.edges) {
    if (edge.from === edge.to) return true
    if (!parent.has(edge.from)) parent.set(edge.from, edge.from)
    if (!parent.has(edge.to)) parent.set(edge.to, edge.to)
    const rootA = find(edge.from)
    const rootB = find(edge.to)
    if (rootA === rootB) return true
    parent.set(rootA, rootB)
  }
  return false
}

export function hasClosedVectorPath(node: DesignNode | undefined): boolean {
  if (!node || node.kind !== 'vector') return false
  if (node.vectorGeometry && node.vectorGeometry.fill.length > 0) return true
  if (node.network && hasClosedNetworkLoop(node.network)) return true
  return false
}

export function readVectorFillRule(node: DesignNode | undefined): VectorFillRule | undefined {
  if (!hasClosedVectorPath(node) || !node) return undefined
  return node.vectorGeometry?.fillRule ?? node.network?.fillRule ?? 'nonzero'
}

export type SelectionFillRuleState = {
  eligibleIds: string[]
  unlockedIds: string[]
  value: VectorFillRule | 'mixed' | null
}

export function selectionFillRuleState(
  doc: DesignDocument,
  selection: readonly string[],
  parents?: ReadonlyMap<string, string>,
): SelectionFillRuleState {
  const map = parents ?? allParents(doc)
  const protectedScope = createProtectedNodeScope(doc, map)
  const eligibleIds: string[] = []
  let unlockedIds: string[] = []
  let value: VectorFillRule | 'mixed' | null = null
  let blocked = false
  for (const id of selection) {
    const n = doc.nodes[id]
    if (!n) continue
    const lockedOrProtected = isEffectivelyLocked(doc, id, map) || protectedNodeReason(doc, id, protectedScope) !== null
    if (lockedOrProtected) blocked = true
    if (n.instanceOrigin || !hasClosedVectorPath(n)) continue
    eligibleIds.push(id)
    if (!lockedOrProtected) unlockedIds.push(id)
    const rule = readVectorFillRule(n)!
    if (value === null) value = rule
    else if (value !== rule) value = 'mixed'
  }
  if (blocked) unlockedIds = []
  return { eligibleIds, unlockedIds, value }
}

export function canSetSelectionFillRule(editor: Editor): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const state = selectionFillRuleState(editor.state.doc, editor.state.selection, editor.parentMap())
  return state.unlockedIds.length > 0
}

export function setSelectionFillRule(editor: Editor, rule: VectorFillRule): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) return false
  const { unlockedIds } = selectionFillRuleState(editor.state.doc, editor.state.selection, editor.parentMap())
  if (!unlockedIds.length) return false
  const label = rule === 'evenodd' ? '填充规则：奇偶' : '填充规则：非零'
  const result = editor.change(label, draft => {
    for (const id of unlockedIds) {
      const target = draft.nodes[id]
      if (!target || !hasClosedVectorPath(target)) continue
      if (target.network) target.network.fillRule = rule
      if (target.vectorGeometry) {
        target.vectorGeometry.fillRule = rule
        if (target.vectorGeometry.cornerSource?.network) {
          target.vectorGeometry.cornerSource.network.fillRule = rule
        }
      }
    }
  })
  return result.status === 'committed' || result.status === 'unchanged'
}

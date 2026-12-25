import type { Editor } from './engine'
import type { InterfaceLocale } from './interface-preference'
import { isMultiFrameSelection } from './multi-edit'
import type { DesignDocument } from './model'
import { querySelection } from './selection-queries'
import { variantMembers, variantOwner } from './sketch-variants'

export type MultiEditVariantsKind = 'variants' | 'frames'
export type MultiEditVariantsStatus = {
  kind?: MultiEditVariantsKind
  available: boolean
  active: boolean
  disabled: boolean
  setIds: readonly string[]
  targets: readonly string[]
  origin: readonly string[]
}
type Session = {
  session: number
  pageId: string
  documentId: string
  kind: MultiEditVariantsKind
  setIds: readonly string[]
  targets: readonly string[]
  origin: readonly string[]
}
type VariantPathStep = readonly [kind: string, name: string, twin: number]

const sessions = new WeakMap<Editor, Session>()
const labels: Record<InterfaceLocale, string> = {
  en: 'Multi-edit variants',
  'zh-CN': '同步编辑变体',
}
export function multiEditVariantsLabel(locale: InterfaceLocale) {
  return labels[locale]
}

const unavailable = (disabled: boolean): MultiEditVariantsStatus => ({
  available: false, active: false, disabled, setIds: [], targets: [], origin: [],
})

function sameIds(a: readonly string[], b: readonly string[]) {
  if (a.length !== b.length) return false
  const set = new Set(a)
  return b.every(id => set.has(id))
}

function enclosingVariant(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  let current: string | undefined = id
  while (current && doc.nodes[current]) {
    const node = doc.nodes[current]
    if (node.componentSet) return undefined
    if (node.component && !node.instanceOrigin) return current
    current = parents.get(current)
  }
  return undefined
}

function variantComponents(doc: DesignDocument, set: DesignDocument['nodes'][string]) {
  return variantMembers(doc, set).filter(id => {
    const node = doc.nodes[id]
    return !!node?.component && !node.instanceOrigin && !node.componentSet
  })
}

function relativeVariantPath(doc: DesignDocument, variantId: string, nodeId: string, parents: ReadonlyMap<string, string>) {
  const steps: VariantPathStep[] = []
  let current = nodeId
  while (current !== variantId) {
    const parent = parents.get(current)
    if (!parent || !doc.nodes[parent]) return undefined
    const node = doc.nodes[current]
    if (!node) return undefined
    let twin = 0
    for (const siblingId of doc.nodes[parent].children) {
      if (siblingId === current) break
      const sibling = doc.nodes[siblingId]
      if (sibling && sibling.kind === node.kind && sibling.name === node.name) twin++
    }
    steps.unshift([node.kind, node.name, twin])
    current = parent
  }
  return steps
}

function resolveVariantPath(doc: DesignDocument, variantId: string, steps: readonly VariantPathStep[]) {
  let current = variantId
  for (const [kind, name, twin] of steps) {
    const parent = doc.nodes[current]
    if (!parent) return undefined
    let seen = 0
    let found: string | undefined
    for (const childId of parent.children) {
      const child = doc.nodes[childId]
      if (!child || child.kind !== kind || child.name !== name) continue
      if (seen++ === twin) { found = childId; break }
    }
    if (!found) return undefined
    current = found
  }
  return current
}

function variantPlan(doc: DesignDocument, selection: readonly string[], parents: ReadonlyMap<string, string>) {
  if (selection.length !== 1) return undefined
  const id = selection[0], node = doc.nodes[id]
  if (!node) return undefined
  if (node.componentSet) {
    const targets = variantComponents(doc, node)
    return targets.length >= 2 ? { setIds: [node.id], targets } : undefined
  }
  const variantId = enclosingVariant(doc, id, parents)
  if (!variantId) return undefined
  const set = variantOwner(doc, variantId, parents)
  if (!set?.componentSet) return undefined
  const members = variantComponents(doc, set)
  if (members.length < 2) return undefined
  if (id === variantId) return { setIds: [set.id], targets: members }
  const path = relativeVariantPath(doc, variantId, id, parents)
  if (!path?.length) return undefined
  const targets = members.map(memberId => resolveVariantPath(doc, memberId, path))
    .filter((target): target is string => !!target)
  if (!targets.includes(id)) targets.unshift(id)
  return targets.length >= 2 ? { setIds: [set.id], targets } : undefined
}

function insideComponentSet(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  let current: string | undefined = id
  while (current && doc.nodes[current]) {
    if (doc.nodes[current].componentSet) return true
    current = parents.get(current)
  }
  return false
}

function framePlan(doc: DesignDocument, pageId: string, selection: readonly string[], parents: ReadonlyMap<string, string>) {
  if (selection.length !== 1) return undefined
  const anchor = selection[0]
  if (!doc.nodes[anchor] || insideComponentSet(doc, anchor, parents)) return undefined
  const targets = querySelection(doc, pageId, [anchor], 'matching', 'figma')
  if (targets.length < 2 || !isMultiFrameSelection(doc, targets, parents)) return undefined
  return { targets }
}

/** Selection targets and toggle state for Figma Multi-edit variants. Component
 * sets/variants/nested layers expand across the set; matching layers nested in
 * different frames use the shared hierarchy key. */
export function multiEditVariantsStatus(editor: Editor): MultiEditVariantsStatus {
  const { doc, selection, page } = editor.state
  const disabled = editor.state.busy || editor.interactionActive
  const stored = sessions.get(editor)
  if (stored) {
    const current = stored.session === editor.sessionGeneration && stored.pageId === page &&
      stored.documentId === doc.id && stored.targets.every(id => !!doc.nodes[id]) && sameIds(selection, stored.targets)
    if (current) return {
      kind: stored.kind, available: true, active: true, disabled,
      setIds: stored.setIds, targets: stored.targets, origin: stored.origin,
    }
    sessions.delete(editor)
  }
  const parents = editor.parentMap(doc)
  if (selection.length > 1 && isMultiFrameSelection(doc, selection, parents)) return {
    kind: 'frames', available: true, active: true, disabled,
    setIds: [], targets: [...selection], origin: [...selection],
  }
  const variants = variantPlan(doc, selection, parents)
  if (variants) return {
    kind: 'variants', available: true, active: false, disabled,
    setIds: variants.setIds, targets: variants.targets, origin: [...selection],
  }
  const frames = framePlan(doc, page, selection, parents)
  if (frames) return {
    kind: 'frames', available: true, active: false, disabled,
    setIds: [], targets: frames.targets, origin: [...selection],
  }
  return unavailable(disabled)
}

/** Toggle the contextual multi-edit mode without writing document history. */
export function toggleMultiEditVariants(editor: Editor): boolean {
  const status = multiEditVariantsStatus(editor)
  if (!status.available || status.disabled) return false
  const stored = sessions.get(editor)
  if (status.active) {
    sessions.delete(editor)
    const anchor = status.origin.find(id => !!editor.state.doc.nodes[id])
      ?? status.targets.find(id => !!editor.state.doc.nodes[id])
    editor.select(anchor ? [anchor] : [])
    return true
  }
  if (!status.kind) return false
  sessions.set(editor, {
    session: editor.sessionGeneration,
    pageId: editor.state.page,
    documentId: editor.state.doc.id,
    kind: status.kind,
    setIds: [...status.setIds],
    targets: [...status.targets],
    origin: [...status.origin],
  })
  editor.select([...status.targets])
  return true
}

export function isMultiEditVariantsActive(editor: Editor) {
  const status = multiEditVariantsStatus(editor)
  return status.available && status.active
}

export function clearMultiEditVariants(editor: Editor) {
  sessions.delete(editor)
}

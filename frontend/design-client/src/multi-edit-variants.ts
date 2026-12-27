import type { Editor } from './engine'
import { figmaDevMode } from './figma-dev-mode'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { isMultiFrameSelection } from './multi-edit'
import type { DesignDocument } from './model'
import { createProtectedNodeScope, protectedNodeReason } from './protected-node'
import { matchingLayerKey, querySelection } from './selection-queries'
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

type FramePlanCache = {
  doc: DesignDocument
  version: number
  pageId: string
  anchor: string
  result: { targets: string[] } | undefined
}
const sessions = new WeakMap<Editor, Session>()
const framePlanCache = new WeakMap<Editor, FramePlanCache>()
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

function isSelectableVariantTarget(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  const node = doc.nodes[id]
  return !!node && node.visible && !node.locked &&
    !isEffectivelyHidden(doc, id, parents) && !isEffectivelyLocked(doc, id, parents)
}

function variantComponents(doc: DesignDocument, set: DesignDocument['nodes'][string], parents: ReadonlyMap<string, string>) {
  return variantMembers(doc, set).filter(id => {
    const node = doc.nodes[id]
    return !!node?.component && !node.instanceOrigin && !node.componentSet &&
      isSelectableVariantTarget(doc, id, parents)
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
  const root = doc.nodes[current]
  if (!root || !root.visible || root.locked) return undefined
  for (const [kind, name, twin] of steps) {
    const parent = doc.nodes[current]
    if (!parent || !parent.visible || parent.locked) return undefined
    let seen = 0
    let found: string | undefined
    for (const childId of parent.children) {
      const child = doc.nodes[childId]
      if (!child || child.kind !== kind || child.name !== name) continue
      if (seen++ === twin) { found = childId; break }
    }
    if (!found) return undefined
    const resolved = doc.nodes[found]
    if (!resolved || !resolved.visible || resolved.locked) return undefined
    current = found
  }
  return current
}

function variantPlan(doc: DesignDocument, selection: readonly string[], parents: ReadonlyMap<string, string>) {
  if (!selection.length) return undefined
  if (selection.length === 1) {
    const id = selection[0], node = doc.nodes[id]
    if (!node || !isSelectableVariantTarget(doc, id, parents)) return undefined
    if (node.componentSet) {
      const targets = variantComponents(doc, node, parents)
      return targets.length >= 2 ? { setIds: [node.id], targets } : undefined
    }
    const variantId = enclosingVariant(doc, id, parents)
    if (!variantId) return undefined
    const set = variantOwner(doc, variantId, parents)
    if (!set?.componentSet || !isSelectableVariantTarget(doc, set.id, parents)) return undefined
    const members = variantComponents(doc, set, parents)
    if (members.length < 2) return undefined
    if (id === variantId) return { setIds: [set.id], targets: members }
    const path = relativeVariantPath(doc, variantId, id, parents)
    if (!path?.length) return undefined
    const targets = members.map(memberId => resolveVariantPath(doc, memberId, path))
      .filter((target): target is string => !!target && isSelectableVariantTarget(doc, target, parents))
    if (!targets.includes(id)) targets.unshift(id)
    return targets.length >= 2 ? { setIds: [set.id], targets } : undefined
  }
  if (!selection.every(id => isSelectableVariantTarget(doc, id, parents))) return undefined
  let sharedSetId: string | undefined
  let allVariants = true
  let allNested = true
  let sharedPathKey: string | undefined
  let sharedPath: VariantPathStep[] | undefined
  for (const id of selection) {
    const variantId = enclosingVariant(doc, id, parents)
    if (!variantId) return undefined
    const set = variantOwner(doc, variantId, parents)
    if (!set?.componentSet || !isSelectableVariantTarget(doc, set.id, parents)) return undefined
    if (sharedSetId === undefined) sharedSetId = set.id
    else if (sharedSetId !== set.id) return undefined
    if (id === variantId) {
      allNested = false
    } else {
      allVariants = false
      const path = relativeVariantPath(doc, variantId, id, parents)
      if (!path?.length) return undefined
      const key = JSON.stringify(path)
      if (sharedPathKey === undefined) { sharedPathKey = key; sharedPath = path }
      else if (sharedPathKey !== key) return undefined
    }
  }
  if (!sharedSetId) return undefined
  const set = doc.nodes[sharedSetId]
  if (!set?.componentSet) return undefined
  const members = variantComponents(doc, set, parents)
  if (members.length < 2) return undefined
  if (allVariants) return { setIds: [set.id], targets: members }
  if (allNested && sharedPath) {
    const targets = members.map(memberId => resolveVariantPath(doc, memberId, sharedPath))
      .filter((target): target is string => !!target && isSelectableVariantTarget(doc, target, parents))
    if (!selection.every(id => targets.includes(id))) return undefined
    return targets.length >= 2 ? { setIds: [set.id], targets } : undefined
  }
  return undefined
}

function insideComponentSet(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  let current: string | undefined = id
  while (current && doc.nodes[current]) {
    if (doc.nodes[current].componentSet) return true
    current = parents.get(current)
  }
  return false
}

type FrameSemanticScope = 'component-set' | 'instance' | 'component' | 'frame'

function frameSemanticScope(
  doc: DesignDocument,
  id: string,
  parents: ReadonlyMap<string, string>,
): FrameSemanticScope {
  const node = doc.nodes[id]
  if (!node) return 'frame'
  if (insideComponentSet(doc, id, parents)) return 'component-set'
  if (node.instanceOrigin) return 'instance'
  if (node.component) return 'component'
  let cur = parents.get(id)
  while (cur && doc.nodes[cur]) {
    const ancestor = doc.nodes[cur]
    if (ancestor.instance || ancestor.instanceOrigin) return 'instance'
    if (ancestor.component) return 'component'
    cur = parents.get(cur)
  }
  return 'frame'
}

function isOnPage(
  doc: DesignDocument,
  pageId: string,
  id: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  let cur: string | undefined = id
  const seen = new Set<string>()
  while (cur && !seen.has(cur)) {
    seen.add(cur)
    const parent = parents.get(cur)
    if (!parent) return false
    if (parent === pageId) return true
    if (!doc.nodes[parent]) return false
    cur = parent
  }
  return false
}

function isRestorableOrigin(
  doc: DesignDocument,
  pageId: string,
  id: string,
  parents: ReadonlyMap<string, string>,
  protectedScope: ReturnType<typeof createProtectedNodeScope>,
): boolean {
  return isSelectableVariantTarget(doc, id, parents) &&
    isOnPage(doc, pageId, id, parents) &&
    protectedNodeReason(doc, id, protectedScope) === null
}

function framePlanForAnchor(
  doc: DesignDocument,
  pageId: string,
  anchor: string,
  parents: ReadonlyMap<string, string>,
  protectedScope: ReturnType<typeof createProtectedNodeScope>,
) {
  if (!doc.nodes[anchor]) return undefined
  const scope = frameSemanticScope(doc, anchor, parents)
  if (scope === 'component-set') return undefined
  if (!isSelectableVariantTarget(doc, anchor, parents)) return undefined
  if (matchingLayerKey(doc, anchor, parents) === undefined) return undefined
  const targets = querySelection(doc, pageId, [anchor], 'matching', 'figma', parents)
    .filter(target =>
      isSelectableVariantTarget(doc, target, parents) &&
      protectedNodeReason(doc, target, protectedScope) === null &&
      frameSemanticScope(doc, target, parents) === scope,
    )
  if (targets.length < 2 || !isMultiFrameSelection(doc, targets, parents)) return undefined
  return { targets }
}

/** Selection targets and toggle state for Figma Multi-edit variants. Component
 * sets/variants/nested layers expand across the set; matching layers nested in
 * different frames use the shared hierarchy key. */
export function multiEditVariantsStatus(editor: Editor): MultiEditVariantsStatus {
  const { doc, selection, page } = editor.state
  const disabled = editor.state.busy || editor.interactionActive
  if (editor.readOnly || interfacePreference.getSnapshot().uiMode !== 'figma' || figmaDevMode()) {
    sessions.delete(editor)
    framePlanCache.delete(editor)
    return unavailable(disabled)
  }
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (
    protectedScope.protectedPages.has(page) ||
    selection.some(id => protectedNodeReason(doc, id, protectedScope) !== null)
  ) {
    sessions.delete(editor)
    framePlanCache.delete(editor)
    return unavailable(disabled)
  }
  const stored = sessions.get(editor)
  if (stored) {
    const current = stored.session === editor.sessionGeneration && stored.pageId === page &&
      stored.documentId === doc.id &&
      stored.targets.every(id => isSelectableVariantTarget(doc, id, parents) && protectedNodeReason(doc, id, protectedScope) === null) &&
      sameIds(selection, stored.targets)
    if (current) return {
      kind: stored.kind, available: true, active: true, disabled,
      setIds: stored.setIds, targets: stored.targets, origin: stored.origin,
    }
    sessions.delete(editor)
  }
  // Evaluate component-set variant expansion before generic multi-frame mode so
  // selecting a subset (e.g. 2 of 3 variants or nested children) expands via Q
  // instead of being misclassified as active multi-frame and collapsing to 1 (#7085).
  const variants = variantPlan(doc, selection, parents)
  if (variants) return {
    kind: 'variants', available: true, active: sameIds(selection, variants.targets), disabled,
    setIds: variants.setIds, targets: variants.targets, origin: [...selection],
  }
  const resolveCachedFramePlan = (anchor: string) => {
    const cached = framePlanCache.get(editor)
    if (cached && cached.doc === doc && cached.version === editor.state.version && cached.pageId === page && cached.anchor === anchor) {
      return cached.result
    }
    const result = framePlanForAnchor(doc, page, anchor, parents, protectedScope)
    framePlanCache.set(editor, { doc, version: editor.state.version, pageId: page, anchor, result })
    return result
  }
  if (selection.length > 1 && selection.every(id => isSelectableVariantTarget(doc, id, parents))) {
    const anchor = selection[0]
    const anchorKey = matchingLayerKey(doc, anchor, parents)
    const anchorScope = frameSemanticScope(doc, anchor, parents)
    if (
      anchorKey !== undefined &&
      anchorScope !== 'component-set' &&
      selection.every(id =>
        matchingLayerKey(doc, id, parents) === anchorKey &&
        frameSemanticScope(doc, id, parents) === anchorScope,
      )
    ) {
      const fullFrames = resolveCachedFramePlan(anchor)
      if (fullFrames && selection.every(id => fullFrames.targets.includes(id))) {
        return {
          kind: 'frames', available: true, active: sameIds(selection, fullFrames.targets), disabled,
          setIds: [], targets: fullFrames.targets, origin: [...selection],
        }
      }
    }
    if (isMultiFrameSelection(doc, selection, parents)) return {
      kind: 'frames', available: true, active: true, disabled,
      setIds: [], targets: [...selection], origin: [...selection],
    }
  }
  let frames: { targets: string[] } | undefined
  if (selection.length === 1) {
    frames = resolveCachedFramePlan(selection[0])
  }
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
    const { doc, page } = editor.state
    const parents = editor.parentMap(doc)
    const protectedScope = createProtectedNodeScope(doc, parents)
    if (stored) {
      const restored = stored.origin.filter(id => isRestorableOrigin(doc, page, id, parents, protectedScope))
      if (restored.length) { editor.select(restored); return true }
    }
    const anchor = status.origin.find(id => isRestorableOrigin(doc, page, id, parents, protectedScope))
      ?? status.targets.find(id => isRestorableOrigin(doc, page, id, parents, protectedScope))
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

export function clearMultiEditVariants(editor: Editor, restoreOrigin = false) {
  const stored = sessions.get(editor)
  sessions.delete(editor)
  framePlanCache.delete(editor)
  if (!restoreOrigin || !stored || editor.interactionActive || editor.state.busy) return
  if (stored.session !== editor.sessionGeneration || stored.documentId !== editor.state.doc.id || stored.pageId !== editor.state.page) return
  const { doc, page } = editor.state
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  if (protectedScope.protectedPages.has(page)) return
  const restored = stored.origin.filter(id => isRestorableOrigin(doc, page, id, parents, protectedScope))
  if (restored.length) editor.select(restored)
}

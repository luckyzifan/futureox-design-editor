import { documentNodeValues, immutableDocument, projectedNode } from './immutable-document'
import { documentTransition, documentTransitionNodeIds } from './document-patch'
import type { ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'

export type EditIndex = {
  translationReferences: boolean
  repeats: boolean
  parents: ParentMap
  externalRefs: Set<string>
  connectorTargets: Set<string>
  connectorAncestors?: ReadonlySet<string>
  endpoints: ReadonlySet<string>
  nodeCount: number
  pageChildren: readonly string[][]
  hasPoseDisqualifiers: boolean
  autoCorners: boolean
}
const indexes = new WeakMap<DesignDocument, EditIndex>()

function pageChildrenMatch(doc: DesignDocument, index: EditIndex) {
  return doc.pages.length === index.pageChildren.length && doc.pages.every((page, i) => page.children === index.pageChildren[i])
}

function nodeHasPoseDisqualifier(n: DesignNode): boolean {
  return !!n.repeat || !!n.textPath || (!!n.instance?.slotContents && Object.keys(n.instance.slotContents).length > 0)
}

function buildIndex(doc: DesignDocument, knownParents?: ParentMap): EditIndex {
  const parents = new Map<string, string>()
  const externalRefs = new Set<string>()
  const connectorTargets = new Set<string>(), endpoints = new Set<string>()
  let nodeCount = 0, translationReferences = false, repeats = false
  let hasPoseDisqualifiers = false, autoCorners = false
  if (!knownParents) for (const page of doc.pages) for (const id of page.children) parents.set(id, page.id)
  for (const n of documentNodeValues(doc)) {
    nodeCount++
    translationReferences ||= !!(n.connector || n.textPath || (n.board?.kind === 'code-block' && n.board.language))
    repeats ||= !!n.repeat
    autoCorners ||= !!n.autoCorners
    if (!knownParents) for (const child of n.children) parents.set(child, n.id)
    if (!hasPoseDisqualifiers && nodeHasPoseDisqualifier(n)) hasPoseDisqualifiers = true
    if (n.connector) {
      connectorTargets.add(n.id)
      for (const endpoint of [n.connector.from.nodeId, n.connector.to.nodeId]) if (endpoint) {
        externalRefs.add(endpoint)
        connectorTargets.add(endpoint)
        endpoints.add(endpoint)
      }
    }
    if (n.instance) {
      externalRefs.add(n.instance.componentId)
      for (const list of Object.values(n.instance.slotContents || {})) for (const id of list) externalRefs.add(id)
    }
    if (n.instanceOrigin) externalRefs.add(n.instanceOrigin.owner)
  }
  return {
    parents: knownParents ?? parents,
    externalRefs,
    connectorTargets, endpoints, nodeCount, translationReferences, repeats,
    pageChildren: doc.pages.map(page => page.children),
    hasPoseDisqualifiers: hasPoseDisqualifiers || autoCorners, autoCorners,
  }
}

/** Immutable snapshots share one parent/reference index. Drafts are not cached. */
export function editIndex(doc: DesignDocument, knownParents?: ParentMap) {
  if (!immutableDocument(doc)) return buildIndex(doc, knownParents)
  const cached = indexes.get(doc)
  if (cached && pageChildrenMatch(doc, cached)) return cached
  let cursor = doc
  for (let hop = 0; hop < 32; hop++) {
    const link = documentTransition(cursor)
    if (!link || link.structural || link.references || !immutableDocument(link.before)) break
    const inherited = indexes.get(link.before)
    if (inherited && pageChildrenMatch(doc, inherited)) {
      indexes.set(doc, inherited)
      return inherited
    }
    cursor = link.before
  }
  const built = buildIndex(doc, knownParents)
  indexes.set(doc, built)
  return built
}

/** The op compiler, layout eligibility and damage checks share the
 * dependency index only for published documents. A draft can change
 * endpoints without changing the identity of its node table. */
export function sceneDependencies(doc: DesignDocument): { endpoints: ReadonlySet<string>; nodeCount: number } {
  return editIndex(doc)
}

/** Imported Sketch Smart Layout groups reflow in the Rust kernel even though
 * `node.layout` stays null; the derived receipt lives in Sketch metadata,
 * or on the symbol master / template origin for symbol instances. */
export function hasSketchSmartLayout(doc: DesignDocument, n: DesignNode): boolean {
  const key = 'sketchSmartLayout'
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string, { bindings?: Record<string, unknown> }> | undefined
  const direct = (id: string | undefined) => {
    if (!id) return false
    const target = projectedNode(doc, id)
    return typeof target?.bindings?.[key] === 'string' || typeof metadata?.[id]?.bindings?.[key] === 'string'
  }
  return direct(n.id) || direct(n.instance?.componentId) || direct(n.instanceOrigin?.source)
}


// Visual dependencies share a node's lifetime, separately from topology.
// A paint or effect change can keep the parent graph but replace these facts.
const visual = new WeakMap<DesignNode, number>()
const MASK = 1, BACKDROP = 2
function flags(node: DesignNode) {
  const cached = visual.get(node)
  if (cached !== undefined) return cached
  const mask = node.mask || node.maskChain != null || node.sketchFade != null
  const backdrop = node.effects?.some(e => e.visible && (e.kind === 'background-blur' || e.kind === 'glass'))
  const value = (mask ? MASK : 0) | (backdrop ? BACKDROP : 0)
  if (immutableDocument(node)) visual.set(node, value)
  return value
}
export const hasMaskSemantic = (n: DesignNode) => !!(flags(n) & MASK)
export const hasVisibleBackdropEffect = (n: DesignNode) => !!(flags(n) & BACKDROP)

const componentEffects = new WeakMap<DesignDocument, Map<string, boolean>>()
/** Masters are shared by instances on different pages. A changed backdrop,
 * mask, reference or hierarchy revokes reuse even for an unchanged instance. */
export function componentEffectIndex(doc: DesignDocument) {
  if (!immutableDocument(doc)) return new Map<string, boolean>()
  const hit = componentEffects.get(doc)
  if (hit) return hit
  const link = documentTransition(doc)
  if (link && !link.references && !link.structural && immutableDocument(link.before)) {
    const old = componentEffects.get(link.before)
    const changed = old && documentTransitionNodeIds(link.before, doc)
    if (old && changed && visualTopologyMatches(link.before, doc, changed)) {
      componentEffects.set(doc, old)
      return old
    }
  }
  const index = new Map<string, boolean>()
  componentEffects.set(doc, index)
  return index
}

function hasPatternInput(node: DesignNode) {
  return node.fills.some(fill => !!fill.sourceNodeId) || node.strokes.some(stroke => !!stroke.paint?.sourceNodeId)
}

export function visualTopologyMatches(before: DesignDocument, after: DesignDocument, ids: ReadonlySet<string>) {
  if (before.designSystem?.styles !== after.designSystem?.styles) return false
  for (const id of ids) {
    const a = projectedNode(before, id), b = projectedNode(after, id)
    if (!a || !b || flags(a) !== flags(b) || a.styleRefs !== b.styleRefs) return false
    // A pattern may keep its kind but switch to a different source.
    if ((a.fills !== b.fills || a.strokes !== b.strokes) && (hasPatternInput(a) || hasPatternInput(b))) return false
  }
  return true
}

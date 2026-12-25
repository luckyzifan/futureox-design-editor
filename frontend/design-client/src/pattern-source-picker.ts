import type { Editor } from './engine'
import type { DesignDocument, DesignNode } from './model'

export type PatternSourcePickSession = {
  readonly editor: Editor
  readonly ownerNodeId?: string
  readonly paintId: string
  readonly onPick: (sourceNodeId: string) => void
}

let active: PatternSourcePickSession | null = null
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function subscribePatternSourcePick(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function patternSourcePickSession(): PatternSourcePickSession | null {
  return active
}

export function requestPatternSourcePick(session: PatternSourcePickSession) {
  active = session
  emit()
}

function patternReferences(node: DesignNode): string[] {
  const sources: string[] = []
  for (const paint of [...node.fills, ...node.strokes.map(stroke => stroke.paint)]) {
    if (paint.kind === 'pattern' && paint.sourceNodeId) sources.push(paint.sourceNodeId)
  }
  return sources
}

function descendants(doc: DesignDocument, rootId: string): Set<string> {
  const result = new Set<string>()
  const stack = [...(doc.nodes[rootId]?.children ?? [])]
  while (stack.length) {
    const id = stack.pop()
    if (id === undefined || result.has(id)) continue
    result.add(id)
    stack.push(...(doc.nodes[id]?.children ?? []))
  }
  return result
}

function ancestors(doc: DesignDocument, id: string): Set<string> {
  const parents = new Map<string, string>()
  for (const node of Object.values(doc.nodes)) {
    for (const child of node.children ?? []) parents.set(child, node.id)
  }
  for (const page of doc.pages) {
    for (const child of page.children) if (!parents.has(child)) parents.set(child, page.id)
  }
  const result = new Set<string>()
  let at = parents.get(id)
  while (at && doc.nodes[at]) {
    result.add(at)
    at = parents.get(at)
  }
  return result
}

/** True when rendering `startId` (including its full descendant subtree and any
 * transitive pattern source references) reaches `ownerNodeId` or any of its
 * ancestors, which would create a direct or indirect pattern cycle. */
function patternCreatesCycle(
  doc: DesignDocument,
  startId: string,
  ownerNodeId: string,
  ownerAncestors: ReadonlySet<string>,
): boolean {
  const seen = new Set<string>()
  const stack = [startId]
  while (stack.length) {
    const id = stack.pop()
    if (id === undefined || seen.has(id)) continue
    seen.add(id)
    const node = doc.nodes[id]
    if (!node) continue
    for (const source of patternReferences(node)) {
      if (source === ownerNodeId || ownerAncestors.has(source)) return true
      if (!seen.has(source)) stack.push(source)
    }
    for (const childId of node.children ?? []) {
      if (childId === ownerNodeId || ownerAncestors.has(childId)) return true
      if (!seen.has(childId)) stack.push(childId)
    }
  }
  return false
}

function pageForNode(doc: DesignDocument, nodeId: string | undefined, fallbackPageId?: string): string | undefined {
  const contains = (rootIds: readonly string[], target: string) => {
    const stack = [...rootIds]
    const seen = new Set<string>()
    while (stack.length) {
      const id = stack.pop()
      if (id === undefined) break
      if (id === target) return true
      if (seen.has(id)) continue
      seen.add(id)
      stack.push(...(doc.nodes[id]?.children ?? []))
    }
    return false
  }
  if (nodeId) {
    for (const page of doc.pages) if (contains(page.children, nodeId)) return page.id
  }
  return fallbackPageId && doc.pages.some(page => page.id === fallbackPageId) ? fallbackPageId : doc.pages[0]?.id
}

export type PatternSourceCandidate = { node: DesignNode; visible: boolean }

/** Pattern fill sources offered by the inspector. The target itself, its
 * descendants/ancestors, direct and indirect (subtree/ancestor) pattern cycles,
 * zero-size nodes, instance descendants and cross-page layers are excluded.
 * Visible layers on the owner's page stay first in tree order. */
export function patternSourceCandidates(editor: Editor, ownerNodeId: string | undefined): PatternSourceCandidate[] {
  const { doc, page: statePage } = editor.state
  const pageId = pageForNode(doc, ownerNodeId, statePage)
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  const ownerAncestors = ownerNodeId ? ancestors(doc, ownerNodeId) : new Set<string>()
  const excluded = new Set<string>()
  if (ownerNodeId) {
    for (const id of descendants(doc, ownerNodeId)) excluded.add(id)
    for (const id of ownerAncestors) excluded.add(id)
  }
  const visible: PatternSourceCandidate[] = []
  const hidden: PatternSourceCandidate[] = []
  const visited = new Set<string>()
  const walk = (ids: readonly string[], inheritedVisible: boolean) => {
    for (const id of ids) {
      if (visited.has(id)) continue
      visited.add(id)
      const node = doc.nodes[id]
      if (!node) continue
      const isVisible = inheritedVisible && node.visible !== false
      if (id !== ownerNodeId && !excluded.has(id) && !node.instanceOrigin &&
          node.width > 0 && node.height > 0 &&
          !(ownerNodeId && patternCreatesCycle(doc, id, ownerNodeId, ownerAncestors))) {
        (isVisible ? visible : hidden).push({ node, visible: isVisible })
      }
      walk(node.children ?? [], isVisible)
    }
  }
  walk(page.children, true)
  return [...visible, ...hidden]
}

export function isValidPatternSourceInDoc(doc: DesignDocument, ownerNodeId: string | undefined, sourceNodeId: string): boolean {
  const source = doc.nodes[sourceNodeId]
  if (!source || source.instanceOrigin || !(source.width > 0) || !(source.height > 0)) return false
  if (!ownerNodeId) return true
  if (sourceNodeId === ownerNodeId) return false
  const ownerPage = pageForNode(doc, ownerNodeId)
  const sourcePage = pageForNode(doc, sourceNodeId)
  if (ownerPage && sourcePage && ownerPage !== sourcePage) return false
  const ownerAncestors = ancestors(doc, ownerNodeId)
  if (ownerAncestors.has(sourceNodeId)) return false
  if (descendants(doc, ownerNodeId).has(sourceNodeId)) return false
  return !patternCreatesCycle(doc, sourceNodeId, ownerNodeId, ownerAncestors)
}

export function isValidPatternSource(editor: Editor, ownerNodeId: string | undefined, sourceNodeId: string): boolean {
  if (!ownerNodeId) {
    const node = editor.state.doc.nodes[sourceNodeId]
    return !!node && !node.instanceOrigin && node.width > 0 && node.height > 0
  }
  return patternSourceCandidates(editor, ownerNodeId).some(candidate => candidate.node.id === sourceNodeId)
}

export function completePatternSourcePick(sourceNodeId: string): boolean {
  const current = active
  if (!current) return false
  if (current.ownerNodeId && sourceNodeId === current.ownerNodeId) return false
  if (!isValidPatternSource(current.editor, current.ownerNodeId, sourceNodeId)) return false
  active = null
  emit()
  current.onPick(sourceNodeId)
  return true
}

export function cancelPatternSourcePick() {
  if (!active) return
  active = null
  emit()
}

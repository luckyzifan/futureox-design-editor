import { allParents } from './geometry'
import { canReparentRoots } from './layer-drop'
import { canNestSketchRoots } from './sketch-sections'
import type { DesignDocument, DesignNode } from './model'

export type PasteStructureContent = {
  nodes: Record<string, DesignNode>
  roots: string[]
  document: DesignDocument
}

/** Build a detached structural probe of the clipboard roots so paste targets
 * reuse `canReparentRoots` without mutating authored documents. A single main
 * component root is inserted as an instance (matching paste's component
 * branch), reusing the existing same-document component id so cyclic
 * component dependencies are rejected before mutation. */
export function buildPasteStructureProbe(
  before: DesignDocument,
  content: PasteStructureContent,
  promoteSingleComponent = true,
) {
  const firstRoot = content.roots.length === 1 ? content.nodes[content.roots[0]] : undefined
  const promoteComponent = promoteSingleComponent && !!firstRoot?.component && !firstRoot.componentSet
  const sameDocument = before.id === content.document.id
  const used = new Set<string>()
  let next = 0
  const fresh = (tag: string) => {
    let id = ''
    do { id = `__paste_probe_${tag}_${++next}` } while (Object.hasOwn(before.nodes, id) || used.has(id))
    used.add(id)
    return id
  }
  const nodes: Record<string, DesignNode> = { ...before.nodes }
  const build = (sourceId: string): string => {
    const source = content.nodes[sourceId] ?? content.document.nodes[sourceId]
    if (!source) return sourceId
    const id = fresh('n')
    const children = source.children.map(child =>
      content.nodes[child] || content.document.nodes[child] ? build(child) : child)
    nodes[id] = { ...source, id, children }
    return id
  }
  const roots: string[] = []
  for (const root of content.roots) {
    if (promoteComponent && root === content.roots[0]) {
      const reused = sameDocument && before.nodes[root]?.component ? root : undefined
      const definitionId = reused ?? build(root)
      const definition = nodes[definitionId]
      const instanceId = fresh('inst')
      nodes[instanceId] = {
        ...definition,
        id: instanceId,
        component: undefined,
        componentSet: undefined,
        componentKey: undefined,
        children: [],
        instance: { componentId: definitionId, overrides: {}, propertyValues: {} },
      }
      roots.push(instanceId)
    } else {
      roots.push(build(root))
    }
  }
  const doc = { ...before, nodes } as DesignDocument
  return { doc, roots, parents: allParents(doc) }
}

/** Validate whether clipboard roots may be nested directly inside `target`. */
export function canPasteIntoContainer(
  before: DesignDocument,
  target: string,
  content: PasteStructureContent,
  promoteSingleComponent: boolean,
  sketch: boolean,
): boolean {
  const targetNode = before.nodes[target]
  if (!targetNode) return false
  if (sketch && !canNestSketchRoots(targetNode, content.roots.map(id => content.nodes[id]).filter(Boolean))) {
    return false
  }
  const probe = buildPasteStructureProbe(before, content, promoteSingleComponent)
  return canReparentRoots(probe.doc, target, probe.roots, probe.parents)
}

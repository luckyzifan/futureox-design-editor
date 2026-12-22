import type { AutomationExtension } from '../../automation'
import { duplicationIntent, prepareDuplication } from '../../commands/duplication-command'
import { indexSelection } from '../../commands/selection-command'
import { remapReferences } from '../../components'
import { cloneValue } from '../../draft'
import { duplicateGraph } from '../../duplicate-graph'
import { allParents, apply, worldMatrix } from '../../geometry'
import { uid, type DesignDocument, type DesignNode } from '../../model'
import { readSketchNodeBinding, setSketchNodeBinding, sketchInheritedCopyBindings } from '../../sketch-node-bindings'
import { PluginApiError } from './errors'

function isInstanceDescendant(doc: DesignDocument, id: string, parents: ReturnType<typeof allParents>): boolean {
  if (doc.nodes[id]?.instanceOrigin) return true
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    const ancestor = doc.nodes[at]
    if (ancestor.instance || ancestor.instanceOrigin) return true
  }
  return false
}

/**
 * Create a narrowly scoped independent copy of a resolved instance descendant
 * under the current page without mutating or detaching the source instance or
 * weakening structural edit guards on instance internals (#5085).
 */
function cloneInstanceDescendant(
  doc: DesignDocument,
  id: string,
  parents: ReturnType<typeof allParents>,
  context: { pageId: string; createdIds: string[] },
): { id: string } {
  const index = indexSelection(doc, [id], false, parents)
  const targetPage = doc.pages.find(page => page.id === context.pageId)
    ?? doc.pages.find(page => page.id === index.pageId)
  if (!targetPage) throw new PluginApiError('not_found', 'Target page does not exist')

  const subtreeIds: string[] = []
  const seen = new Set<string>()
  const stack = [id]
  while (stack.length) {
    const cur = stack.pop()!
    if (seen.has(cur) || !doc.nodes[cur]) continue
    seen.add(cur)
    subtreeIds.push(cur)
    for (const child of doc.nodes[cur].children) stack.push(child)
  }

  const ids = new Map(subtreeIds.map(origId => [origId, uid()]))
  const cloned = new Map<string, DesignNode>()
  for (const origId of subtreeIds) {
    const orig = doc.nodes[origId]
    const copy = cloneValue(orig)
    remapReferences(copy, ids, doc)
    if (copy.connector) {
      for (const endpoint of [copy.connector.from, copy.connector.to]) {
        if (!endpoint.nodeId) continue
        const n = doc.nodes[endpoint.nodeId]
        if (n && endpoint.anchor) {
          endpoint.point = apply(worldMatrix(doc, n.id, parents), {
            x: n.width * endpoint.anchor.x,
            y: n.height * endpoint.anchor.y,
          })
        }
        if (ids.has(endpoint.nodeId)) endpoint.nodeId = ids.get(endpoint.nodeId)!
        else { delete endpoint.nodeId; delete endpoint.anchor }
      }
    }
    copy.id = ids.get(origId)!
    copy.children = copy.children.map(childId => ids.get(childId)!)
    copy.transform = cloneValue(orig.transform)
    for (const key of sketchInheritedCopyBindings) {
      const binding = readSketchNodeBinding(doc, orig, key)
      if (binding !== undefined) setSketchNodeBinding(doc, copy, key, binding)
    }
    cloned.set(origId, copy)
  }

  const promoteNestedInstance = (
    origInstId: string,
    copyInst: DesignNode,
    outerOwnerId: string | undefined,
    outerOriginKey: string | undefined,
  ) => {
    const next = cloneValue(copyInst.instance!)
    next.overrides ??= {}
    next.propertyValues ??= {}
    const outerOverrides = outerOwnerId ? doc.nodes[outerOwnerId]?.instance?.overrides : undefined
    if (outerOverrides && outerOriginKey) {
      const rootFields = outerOverrides[outerOriginKey]
      if (rootFields) {
        const { swapComponent: _swap, propertyValues: values, ...fields } = rootFields
        if (values && typeof values === 'object') {
          Object.assign(next.propertyValues, cloneValue(values) as Record<string, string | boolean>)
        }
        if (Object.keys(fields).length) {
          next.overrides.$root = { ...next.overrides.$root, ...cloneValue(fields) }
        }
      }
      const prefix = `${outerOriginKey}/`
      for (const [path, fields] of Object.entries(outerOverrides)) {
        if (!path.startsWith(prefix)) continue
        const relative = path.slice(prefix.length)
        next.overrides[relative] = { ...next.overrides[relative], ...cloneValue(fields) }
      }
    }
    copyInst.instance = next
    delete copyInst.instanceOrigin
    delete copyInst.componentKey
    const prefix = outerOriginKey ? `${outerOriginKey}/` : ''
    const walkInner = (origDescId: string) => {
      const origDesc = doc.nodes[origDescId]
      const copyDesc = cloned.get(origDescId)
      if (!origDesc || !copyDesc) return
      if (copyDesc.instanceOrigin) {
        if (origDesc.instanceOrigin?.owner === origInstId) {
          copyDesc.instanceOrigin = { ...copyDesc.instanceOrigin, owner: copyInst.id }
        } else if (
          outerOwnerId &&
          origDesc.instanceOrigin?.owner === outerOwnerId &&
          prefix &&
          origDesc.instanceOrigin.key.startsWith(prefix)
        ) {
          copyDesc.instanceOrigin = {
            ...copyDesc.instanceOrigin,
            owner: copyInst.id,
            key: origDesc.instanceOrigin.key.slice(prefix.length),
          }
        } else {
          delete copyDesc.instanceOrigin
        }
      }
      for (const childId of origDesc.children) walkInner(childId)
    }
    for (const childId of doc.nodes[origInstId].children) walkInner(childId)
  }

  const detachSubtree = (origId: string) => {
    const orig = doc.nodes[origId]
    const copy = cloned.get(origId)
    if (!orig || !copy) return
    if (copy.instance && doc.nodes[copy.instance.componentId]?.component) {
      promoteNestedInstance(origId, copy, orig.instanceOrigin?.owner, orig.instanceOrigin?.key)
      return
    }
    delete copy.instanceOrigin
    delete copy.componentKey
    if (copy.instance) delete copy.instance
    for (const childId of orig.children) detachSubtree(childId)
  }
  detachSubtree(id)

  const rootCopy = cloned.get(id)!
  if (rootCopy.constraints) {
    rootCopy.constraints = { ...rootCopy.constraints, referenceWidth: null, referenceHeight: null }
  }
  for (const copy of cloned.values()) {
    doc.nodes[copy.id] = copy
    context.createdIds.push(copy.id)
  }
  targetPage.children.push(rootCopy.id)
  return { id: rootCopy.id }
}

/**
 * Figma node.clone(): copy the node graph at the source coordinates and name.
 * A ComponentNode clone stays an independent COMPONENT instead of becoming the
 * interactive duplicate's linked instance. Cloning a resolved instance child
 * produces an independent copy under the current page without mutating the
 * source instance. The selection is untouched.
 */
export const figmaPluginCloneExtension: AutomationExtension = {
  name: 'plugin.figma.clone',
  description: 'Clone one node graph in place with Figma node.clone() semantics, preserving component definitions.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: { id: { type: 'string', minLength: 1, maxLength: 80 } },
    required: ['id'],
    additionalProperties: false,
  },
  execute(doc: DesignDocument, params: Record<string, unknown>, context) {
    const id = String(params.id)
    if (!doc.nodes[id]) throw new PluginApiError('not_found', 'Node does not exist')
    const parents = allParents(doc)
    if (isInstanceDescendant(doc, id, parents)) {
      return cloneInstanceDescendant(doc, id, parents, context)
    }
    const plan = prepareDuplication(doc, [id], duplicationIntent(0, 0), {
      fresh: true,
      singleStep: true,
      mutable: true,
      canvas: 'figma',
      renameCopies: false,
    })
    const created = duplicateGraph(doc, plan.content, { preserveComponents: true })
    for (const copyId of created.ids.values()) context.createdIds.push(copyId)
    return { id: created.roots[0] }
  },
}

type CloneBatch = (operations: { method: string; params?: Record<string, unknown> }[]) => unknown

/** Plugin host clone dispatch: Figma clones in place; the Sketch adapter keeps
 * the editor duplicate behavior for Layer.duplicate(). Both go through the
 * session batch boundary so inspect/codegen permissions remain fail-closed. */
export function runPluginCloneOp(
  id: string,
  sketchCompatibility: boolean,
  batch: CloneBatch,
  resultId: (result: unknown) => string,
): { id: string } {
  if (!sketchCompatibility) return { id: resultId(batch([{ method: 'plugin.figma.clone', params: { id } }])) }
  const duplicated = batch([{ method: 'node.duplicate', params: { ids: [id] } }]) as { operations?: { result?: { ids?: string[] } }[] }
  const copyId = duplicated.operations?.[0]?.result?.ids?.[0]
  if (!copyId) throw new PluginApiError('plugin_failed', 'Clone did not return a node')
  return { id: copyId }
}

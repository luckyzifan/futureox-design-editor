import type { AutomationContext, AutomationExtension } from '../../automation'
import { AutomationError } from '../../automation/types'
import { duplicationIntent, prepareDuplication } from '../../commands/duplication-command'
import { remapReferences } from '../../components'
import { cloneValue } from '../../draft'
import { duplicateGraph } from '../../duplicate-graph'
import { allParents, apply, worldMatrix, type ParentMap } from '../../geometry'
import { uid, type DesignDocument, type DesignNode } from '../../model'
import { allActions } from '../../prototype-logic'
import { readSketchNodeBinding, setSketchNodeBinding, sketchInheritedCopyBindings } from '../../sketch-node-bindings'
import { PluginApiError } from './errors'

type PromotedOwner = {
  oldOwnerId: string
  newInstanceId: string
  keyPrefix: string
}

function isInsideInstance(doc: DesignDocument, id: string, parents: ParentMap): boolean {
  if (doc.nodes[id]?.instanceOrigin) return true
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    const ancestor = doc.nodes[at]
    if (ancestor.instance || ancestor.instanceOrigin) return true
  }
  return false
}

function foldOuterNestedOverrides(
  doc: DesignDocument,
  orig: DesignNode,
  copy: DesignNode,
  ids: Map<string, string>,
): void {
  const origin = orig.instanceOrigin
  if (!origin || !copy.instance) return
  const overrides = doc.nodes[origin.owner]?.instance?.overrides
  const next = cloneValue(copy.instance)
  next.overrides ??= {}
  next.propertyValues ??= {}
  if (overrides) {
    const originKey = origin.key
    const rootFields = overrides[originKey]
    if (rootFields) {
      const { swapComponent: _swap, propertyValues: values, ...fields } = rootFields
      if (values && typeof values === 'object') {
        Object.assign(next.propertyValues, cloneValue(values) as Record<string, string | boolean>)
      }
      if (Object.keys(fields).length) {
        next.overrides.$root = { ...next.overrides.$root, ...cloneValue(fields) }
      }
    }
    const prefix = `${originKey}/`
    for (const [path, fields] of Object.entries(overrides)) {
      if (!path.startsWith(prefix)) continue
      const relative = path.slice(prefix.length)
      next.overrides[relative] = { ...next.overrides[relative], ...cloneValue(fields) }
    }
  }
  if (next.slotContents) {
    const remappedSlots: Record<string, string[]> = {}
    for (const [slotId, roots] of Object.entries(next.slotContents)) {
      const kept = roots.map(r => ids.get(r)).filter((r): r is string => typeof r === 'string')
      if (kept.length) remappedSlots[slotId] = kept
    }
    if (Object.keys(remappedSlots).length) next.slotContents = remappedSlots
    else delete next.slotContents
  }
  copy.instance = next
}

/**
 * Clone a descendant inside a linked instance into an independent copy under
 * the current page (Figma node.clone() contract) without mutating or detaching
 * the source instance or weakening structural edit guards on the instance.
 */
function cloneInstanceDescendant(
  doc: DesignDocument,
  id: string,
  parents: ParentMap,
  context: AutomationContext,
): { id: string } {
  for (let at: string | undefined = id; at && doc.nodes[at]; at = parents.get(at)) {
    if (doc.nodes[at].locked && !context.allowLockedIds?.has(at)) {
      throw new AutomationError('locked_node', 'Selection or an affected ancestor/child is locked')
    }
  }
  let pageWalk: string | undefined = parents.get(id)
  while (pageWalk && doc.nodes[pageWalk]) pageWalk = parents.get(pageWalk)
  const sourcePage = pageWalk ? doc.pages.find(p => p.id === pageWalk) : undefined
  if (!sourcePage) throw new AutomationError('invalid_structure', 'Selection has no page owner')
  const targetPage = doc.pages.find(p => p.id === context.pageId) ?? sourcePage

  const ids = new Map<string, string>()
  const collect = (nodeId: string) => {
    if (ids.has(nodeId)) return
    const current = doc.nodes[nodeId]
    if (!current) return
    ids.set(nodeId, uid())
    for (const childId of current.children) collect(childId)
  }
  collect(id)

  const cloneNodeTree = (origId: string, promoted: PromotedOwner | undefined) => {
    const orig = doc.nodes[origId]
    const newId = ids.get(origId)
    if (!orig || !newId) return
    const copy = cloneValue(orig)
    remapReferences(copy, ids, doc)
    if (copy.connector) {
      for (const endpoint of [copy.connector.from, copy.connector.to]) {
        if (!endpoint.nodeId) continue
        const target = doc.nodes[endpoint.nodeId]
        if (target && endpoint.anchor) {
          endpoint.point = apply(worldMatrix(doc, target.id, parents), {
            x: target.width * endpoint.anchor.x,
            y: target.height * endpoint.anchor.y,
          })
        }
        const mappedTarget = ids.get(endpoint.nodeId)
        if (mappedTarget) endpoint.nodeId = mappedTarget
        else {
          delete endpoint.nodeId
          delete endpoint.anchor
        }
      }
    }
    copy.id = newId
    copy.children = orig.children
      .map(childId => ids.get(childId))
      .filter((childId): childId is string => typeof childId === 'string')

    let childPromoted: PromotedOwner | undefined = promoted
    if (!orig.instanceOrigin) {
      if (orig.instance) childPromoted = undefined
    } else {
      const remappedOwner = ids.get(orig.instanceOrigin.owner)
      if (remappedOwner) {
        copy.instanceOrigin = { ...orig.instanceOrigin, owner: remappedOwner }
      } else if (
        promoted &&
        orig.instanceOrigin.owner === promoted.oldOwnerId &&
        orig.instanceOrigin.key.startsWith(promoted.keyPrefix)
      ) {
        copy.instanceOrigin = {
          owner: promoted.newInstanceId,
          key: orig.instanceOrigin.key.slice(promoted.keyPrefix.length),
          source: orig.instanceOrigin.source,
        }
        delete copy.componentKey
      } else if (orig.instance && doc.nodes[orig.instance.componentId]?.component) {
        delete copy.instanceOrigin
        delete copy.componentKey
        foldOuterNestedOverrides(doc, orig, copy, ids)
        childPromoted = {
          oldOwnerId: orig.instanceOrigin.owner,
          newInstanceId: newId,
          keyPrefix: `${orig.instanceOrigin.key}/`,
        }
      } else {
        delete copy.instanceOrigin
        delete copy.componentKey
        if (copy.instance) delete copy.instance
        childPromoted = undefined
      }
    }

    for (const key of sketchInheritedCopyBindings) {
      const binding = readSketchNodeBinding(doc, orig, key)
      if (binding !== undefined) setSketchNodeBinding(doc, copy, key, binding)
    }

    doc.nodes[newId] = copy
    context.createdIds.push(newId)
    for (const childId of orig.children) cloneNodeTree(childId, childPromoted)
  }

  cloneNodeTree(id, undefined)
  const rootId = ids.get(id)
  if (!rootId) throw new AutomationError('plugin_failed', 'Clone did not return a node')
  targetPage.children.push(rootId)

  if (doc.prototype) {
    for (const [origId, copiedId] of ids) {
      const events = doc.prototype.interactions[origId]
      if (!events) continue
      doc.prototype.interactions[copiedId] = cloneValue(events).map(event => {
        for (const action of [...allActions(event.actions), ...allActions(event.endActions || [])]) {
          if (
            action.target &&
            ['navigate', 'swap-with', 'overlay', 'swap-overlay', 'change-to', 'scroll-to', 'set-visibility', 'media'].includes(action.kind)
          ) {
            action.target = ids.get(action.target) || action.target
          }
        }
        return event
      })
    }
  }
  return { id: rootId }
}

/**
 * Figma node.clone(): copy the node graph at the source coordinates and name.
 * A ComponentNode clone stays an independent COMPONENT instead of becoming the
 * interactive duplicate's linked instance. An instance descendant produces an
 * independent copy under the current page without mutating or detaching the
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
    if (!doc.nodes[id]) throw new AutomationError('not_found', 'Node does not exist')
    const parents = allParents(doc)
    if (isInsideInstance(doc, id, parents)) {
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

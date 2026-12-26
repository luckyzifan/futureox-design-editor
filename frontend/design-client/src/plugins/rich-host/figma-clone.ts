import type { AutomationExtension } from '../../automation'
import { AutomationError } from '../../automation/types'
import { copyForDuplication, duplicationIntent, prepareDuplication } from '../../commands/duplication-command'
import { duplicateGraph, liftGeneratedCopyRoots } from '../../duplicate-graph'
import type { DesignDocument } from '../../model'
import { indexSelection } from '../../commands/selection-command'
import { inverse, worldMatrix } from '../../geometry'
import { createProtectedNodeScope, protectedNodeReason } from '../../protected-node'
import { PluginApiError } from './errors'

/**
 * Figma node.clone(): copy the node graph at the source coordinates and name.
 * A ComponentNode clone stays an independent COMPONENT instead of becoming the
 * interactive duplicate's linked instance. The selection is untouched.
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
    const protectedScope = createProtectedNodeScope(doc)
    const protectedReason = protectedNodeReason(doc, id, protectedScope)
    if (protectedReason === 'library') {
      throw new AutomationError('protected_page', 'Cannot clone nodes belonging to a read-only external library')
    }
    if (protectedReason === 'page') {
      throw new AutomationError('protected_page', 'Cannot clone nodes inside a protected or read-only page')
    }
    if (protectedReason === 'cycle') {
      throw new PluginApiError('invalid_structure', 'Cyclic layer ancestry')
    }
    // A generated child cannot be inserted into its source instance. Lift a
    // copy to the current page with its original local coordinates so the guest
    // can append it to a new frame without changing the source structure.
    if (doc.nodes[id].instanceOrigin) {
      if (protectedScope.protectedPages.has(context.pageId)) {
        throw new AutomationError('protected_page', 'Cannot clone nodes into a protected or read-only page')
      }
      const index = indexSelection(doc, [id], false)
      const parentId = index.parents.get(id)
      if (!parentId) throw new PluginApiError('invalid_structure', 'Generated node has no parent')
      const content = copyForDuplication(doc, [id], true, index.parents)
      liftGeneratedCopyRoots(content.nodes, content.roots, content.document)
      const transform = inverse(worldMatrix(content.document, parentId, index.parents))
      const created = duplicateGraph(doc, content, { page: context.pageId, transforms: new Map([[id, transform]]), preserveComponents: true })
      for (const copyId of created.ids.values()) context.createdIds.push(copyId)
      return { id: created.roots[0] }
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

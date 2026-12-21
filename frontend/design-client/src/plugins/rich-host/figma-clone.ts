import type { AutomationExtension } from '../../automation'
import { duplicationIntent, prepareDuplication } from '../../commands/duplication-command'
import { duplicateGraph } from '../../duplicate-graph'
import type { DesignDocument } from '../../model'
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

import type { AutomationExtension } from '../../automation'
import { prepareDuplication } from '../../commands/duplication-command'
import { duplicateGraph } from '../../duplicate-graph'
import { PluginApiError } from './errors'

/** Figma plugin cloning is separate from native edit Duplicate, which can turn
 * a main component into a linked instance and apply naming or position rules. */
export const figmaClonePageRootExtension: AutomationExtension = {
  name: 'plugin.figma.clonePageRoot',
  description: 'Clone a supported local Figma page root without editor duplication placement.',
  mutates: true,
  inputSchema: {
    type: 'object',
    properties: {
      id: { type: 'string', minLength: 1, maxLength: 80 },
      pageId: { type: 'string', minLength: 1, maxLength: 80 },
    },
    required: ['id', 'pageId'],
    additionalProperties: false,
  },
  execute(doc, params, ctx) {
    const id = String(params.id)
    const source = doc.nodes[id]
    if (!source || (!source.component && source.kind !== 'rectangle') || source.instanceOrigin ||
      !doc.pages.find(page => page.id === params.pageId)?.children.includes(id)) {
      throw new PluginApiError('invalid_value', 'Expected a component or rectangle on the current page')
    }
    const plan = prepareDuplication(doc, [id], { kind: 'world-offset', x: 0, y: 0 },
      { fresh: ctx.selectionGeometryFresh === true, singleStep: true, mutable: true })
    const result = duplicateGraph(doc, plan.content, { keepComponentDefinition: true })
    for (const created of result.ids.values()) ctx.createdIds.push(created)
    return { id: result.roots[0] }
  },
}

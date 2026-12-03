import { applyChildListPlan } from './commands/apply-plan'
import { CORE_SELECTION_PROFILE } from './commands/profiles'
import { planChildReparent } from './commands/structure-plan'
import type { Editor } from './engine'
import { multiply } from './geometry'
import { pageMoveRoots } from './layer-drop'

export function promoteSketchLayers(editor: Editor, toPage: boolean) {
  const { doc, page, selection } = editor.state
  const parents = editor.parentMap()
  const ids = pageMoveRoots(doc, page, selection, parents, true)
  if (!ids?.length) return
  if (toPage) {
    const nested = ids.filter(id => parents.get(id) !== page)
    if (!nested.length) return
    editor.reparentMany(nested, page)
    return
  }

  // Move each selected sibling block immediately above its old parent.
  // The source ordering comes from the document, independent of click order.
  const byParent = new Map<string, string[]>()
  for (const id of ids) {
    const parent = parents.get(id)!
    if (parent === page) continue
    const siblings = byParent.get(parent) ?? []
    siblings.push(id)
    byParent.set(parent, siblings)
  }
  if (!byParent.size) return
  editor.change('在层级结构中上移', draft => {
    for (const [parent, children] of byParent) {
      const destination = parents.get(parent)!
      const source = draft.nodes[parent]
      const list = draft.nodes[destination]?.children ?? draft.pages.find(p => p.id === destination)!.children
      const plan = planChildReparent(CORE_SELECTION_PROFILE, children.map(id => ({ id, parent })), [
        { parent, children: source.children }, { parent: destination, children: list },
      ], destination, list.indexOf(parent) + 1)
      applyChildListPlan(draft, plan)
      for (const id of children) {
        const layer = draft.nodes[id]
        layer.transform = multiply(doc.nodes[parent].transform, doc.nodes[id].transform)
        if (layer.constraints) layer.constraints = { ...layer.constraints, referenceWidth: null, referenceHeight: null }
      }
    }
  }, ids)
}

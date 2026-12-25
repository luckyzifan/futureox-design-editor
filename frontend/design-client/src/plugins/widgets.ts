import type { Editor } from '../engine'
import type { DesignDocument } from '../model'

type NodeMetadata = Record<string, { bindings?: Record<string, unknown> } | undefined>

function figSourceType(doc: DesignDocument, id: string): string | undefined {
  const direct = doc.nodes[id]?.bindings?.figSourceType
  if (typeof direct === 'string') return direct
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as NodeMetadata | undefined
  const value = metadata?.[id]?.bindings?.figSourceType
  return typeof value === 'string' ? value : undefined
}

/** Widget layers currently materialized on a page (imported `.fig` WIDGET roots). */
export function widgetNodeIds(doc: DesignDocument, pageId: string): string[] {
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  const found: string[] = []
  const visit = (ids: readonly string[]) => {
    for (const id of ids) {
      const node = doc.nodes[id]
      if (!node) continue
      if (figSourceType(doc, id) === 'WIDGET') found.push(id)
      if (node.children.length) visit(node.children)
    }
  }
  visit(page.children)
  return found
}

/** Figma's Widgets > Select all widgets selects every widget on the active page. */
export function selectAllWidgets(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  const ids = widgetNodeIds(editor.state.doc, editor.state.page)
  editor.select(ids)
  return ids.length > 0
}

import type { Editor } from './engine'
import { interactivePath } from './selection-hierarchy'

export type SketchReplacementTarget = {
  id: string
  kind: 'symbol' | 'text' | 'paint'
  source: string
  page: string
  generation: number
}

export function sketchReplacementTarget(editor: Editor): SketchReplacementTarget | undefined {
  const { doc, page, selection } = editor.state
  if (selection.length !== 1) return
  const id = selection[0], node = doc.nodes[id]
  if (!node || !interactivePath(doc, page, id, false, editor.parentMap()).length) return
  const selectionOwner = { id, page, generation: editor.sessionGeneration }
  if (node.instance) return { ...selectionOwner, kind: 'symbol', source: node.instance.componentId }
  if (node.instanceOrigin || node.kind === 'frame') return
  const text = node.styleRefs?.textStyle
  if (node.kind === 'text' && text && doc.designSystem?.styles[text]?.kind === 'text')
    return { ...selectionOwner, kind: 'text', source: text }
  const paint = node.styleRefs?.fills
  if (paint && doc.designSystem?.styles[paint]?.kind === 'paint')
    return { ...selectionOwner, kind: 'paint', source: paint }
}

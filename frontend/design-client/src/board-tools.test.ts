import { afterEach, expect, test } from 'vitest'
import { boardObjects, boardTextEntryTarget, boardToolStartsTextEdit } from './board-tools'
import { blank, type DesignDocument } from './model'
import { replaceCodeToolFontCache } from './tool-activation'

afterEach(() => replaceCodeToolFontCache())

function placed(tool: Parameters<typeof boardObjects>[0]): { doc: DesignDocument; root: string } {
  const doc = blank(), created = boardObjects(tool, { x: 0, y: 0, width: 480, height: 192 })
  for (const n of created.nodes) doc.nodes[n.id] = n
  doc.pages[0].children = [created.root]
  return { doc, root: created.root }
}

test('#3114 table and code block hand the placed text field to their first editable text', () => {
  replaceCodeToolFontCache({ id: 'code-tool-test', family: 'Menlo', data: 'QQ==' })
  const table = placed('table'), tableRoot = table.doc.nodes[table.root]
  const target = boardTextEntryTarget('table', table.root, table.doc)
  // First cell, not the table root itself and not any later cell.
  expect(target?.kind).toBe('text')
  expect(target?.text).toBe('')
  expect(table.doc.nodes[tableRoot.children[0]].children).toContain(target!.id)

  const code = placed('code-block'), codeRoot = code.doc.nodes[code.root]
  const codeTarget = boardTextEntryTarget('code-block', code.root, code.doc)
  expect(codeTarget?.id).toBe(codeRoot.children[0])
  expect(codeTarget?.text).toBe('// 在这里编写代码')

  const sticky = placed('sticky')
  expect(boardTextEntryTarget('sticky', sticky.root, sticky.doc)?.text).toBe('写下想法')
})

test('#3114 negative control: repeatable whiteboard shapes keep their empty label out of text entry', () => {
  const square = placed('shape-whiteboard-square')
  expect(boardToolStartsTextEdit('shape-whiteboard-square')).toBe(false)
  expect(boardTextEntryTarget('shape-whiteboard-square', square.root, square.doc)).toBeUndefined()
  const responsive = placed('sites-responsive-set')
  expect(boardToolStartsTextEdit('sites-responsive-set')).toBe(false)
  expect(boardTextEntryTarget('sites-responsive-set', responsive.root, responsive.doc)).toBeUndefined()
})

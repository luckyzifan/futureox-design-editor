import { afterEach, expect, test } from 'vitest'
import { boardObjects, boardTextEntryTarget, boardToolStartsTextEdit, resizeTable } from './board-tools'
import { Editor } from './engine'
import { blank, validateDocument, type DesignDocument } from './model'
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

test('#6231 table validation matches the kernel row/column/cell budget and boardObjects rejects invalid dims', () => {
  const make = (rows: number, columns: number) => {
    const doc = blank('Table')
    doc.schemaVersion = 10
    const created = boardObjects('table', { x: 0, y: 0, width: 480, height: 192 }, 'en', { rows, columns })
    for (const n of created.nodes) doc.nodes[n.id] = n
    doc.pages[0].children = [created.root]
    return { doc, root: created.root, created }
  }
  const valid = make(2, 3)
  expect(() => validateDocument(valid.doc)).not.toThrow()
  const max = make(20, 30)
  expect(max.created.nodes.filter(n => n.name.startsWith('Cell '))).toHaveLength(600)
  expect(() => validateDocument(max.doc)).not.toThrow()
  for (const dims of [
    { rows: 0, columns: 0 },
    { rows: 50, columns: 30 },
    { rows: 51, columns: 1 },
    { rows: 1, columns: 31 },
    { rows: 2.5, columns: 3 },
    { rows: undefined, columns: 3 },
  ]) {
    const bad = structuredClone(valid.doc)
    bad.nodes[valid.root].board = { kind: 'table', ...dims }
    expect(() => validateDocument(bad)).toThrow()
  }
  const box = { x: 0, y: 0, width: 480, height: 192 }
  expect(() => boardObjects('table', box, 'en', { rows: 50, columns: 30 })).toThrow(/600/)
  expect(() => boardObjects('table', box, 'en', { rows: NaN, columns: 3 })).toThrow()
  expect(() => boardObjects('table', box, 'en', { rows: 0, columns: 0 })).toThrow()
})

test('#6231 resizeTable reports whole-number input separately from the cell budget', () => {
  const { doc, root } = (() => {
    const d = blank('Table')
    d.schemaVersion = 10
    const table = boardObjects('table', { x: 0, y: 0, width: 480, height: 192 }, 'en', { rows: 2, columns: 2 })
    for (const n of table.nodes) d.nodes[n.id] = n
    d.pages[0].children = [table.root]
    return { doc: d, root: table.root }
  })()
  const editor = new Editor(doc)
  try {
    let fractional = ''
    try { resizeTable(editor, root, 2.5, 2, 'en') } catch (error) { fractional = String(error) }
    expect(fractional).toMatch(/whole numbers/i)
    expect(fractional).not.toMatch(/at most 50/)
    expect(() => resizeTable(editor, root, 50, 30, 'en')).toThrow(/at most 50/)
    expect(editor.state.doc.nodes[root].board).toEqual({ kind: 'table', rows: 2, columns: 2 })
  } finally {
    editor.dispose()
  }
})

import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, validateDocument, paint } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { applySketchGrid, bindMakeGridDialog, requestMakeGrid, type MakeGridTarget } from './sketch-make-grid'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'

const operations = [
  { kind: 'grid', rows: 2, columns: 3, dx: 160, dy: 80 },
  { kind: 'grid', rows: 1, columns: 3, dx: 160, dy: 0 },
  { kind: 'grid', rows: 3, columns: 1, dx: 0, dy: 160 },
  { kind: 'duplicate', rows: 0, columns: 0, dx: 110, dy: 0 },
  { kind: 'paste', rows: 0, columns: 0, dx: 110, dy: 0 },
] as const
for (const operation of operations) for (const bound of [true,false]) for (const nested of [true,false]) {
  test(`#6871 ${operation.kind} ${operation.rows}x${operation.columns} bound=${bound} nested=${nested}`, () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Section growth'); doc.schemaVersion = 38
    const section = node('section', 20, 20, 140, 140), outer = node('section', 0, 0, 200, 200)
    const cell = node('rectangle', 20, 20, 60, 60); cell.fills = [paint('#0055ee')]
    section.children = [cell.id]; outer.children = [section.id]
    doc.nodes = { [section.id]: section, [cell.id]: cell, ...(nested ? { [outer.id]: outer } : {}) }
    doc.pages[0].children = [nested ? outer.id : section.id]
    const ds = doc.designSystem = emptySystem(); ds.collections.c = { name: 'Dimensions', modes: ['base','large'], defaultMode: 'base' }
    for (const [id,v] of Object.entries({ w:140,h:140,ow:200,oh:200 })) ds.variables[id] = { name:id, kind:'number', collection:'c', values:{ base:v,large:v+20 } }
    if (bound) { section.bindings = { width:'w',height:'h' }; if (nested) outer.bindings = { width:'ow',height:'oh' } }
    const editor = new Editor(validateDocument(doc)); editor.select([cell.id]); const before = encodeDocumentBinary(editor.authoredDocument)
    try {
      if (operation.kind === 'grid') {
        let target: MakeGridTarget | undefined
        const unbind = bindMakeGridDialog(editor, t => { target = t })
        requestMakeGrid(editor); unbind()
        expect(target).toBeDefined()
        expect(applySketchGrid(editor, target!, { rows:operation.rows, columns:operation.columns, gapX:20,gapY:20 })?.status).toBe('committed')
      } else if (operation.kind === 'duplicate') editor.duplicate()
      else { editor.copy();editor.select([section.id]);editor.pasteToSelection() }
      const n = editor.state.doc.nodes[section.id]
      expect(n.children.length).toBe(operation.kind === 'grid' ? operation.rows*operation.columns : 2)
      expect([n.width,n.height]).toEqual([140+operation.dx,140+operation.dy])
      const changed = { ...(operation.dx===0 && bound ? {width:'w'} : {}), ...(operation.dy===0 && bound ? {height:'h'} : {}) }
      expect(n.bindings ?? {}).toEqual(changed)
      if (nested) {
        const parent=editor.state.doc.nodes[outer.id]
        expect([parent.width,parent.height]).toEqual([200+operation.dx,200+operation.dy])
        expect(parent.bindings ?? {}).toEqual({ ...(operation.dx===0&&bound?{width:'ow'}:{}), ...(operation.dy===0&&bound?{height:'oh'}:{}) })
      }
      expect(editor.state.doc.nodes[cell.id].transform.slice(4)).toEqual([20,20])
      for (const id of n.children) { const c=editor.state.doc.nodes[id];expect(c.transform[4]+c.width).toBeLessThanOrEqual(n.width);expect(c.transform[5]+c.height).toBeLessThanOrEqual(n.height) }
      const after=encodeDocumentBinary(editor.authoredDocument)
      expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after)
      editor.undo();expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(before)
      editor.redo();expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(after)
    } finally { editor.dispose();interfacePreference.reset() }
  })
}

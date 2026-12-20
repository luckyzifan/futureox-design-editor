import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, validateDocument } from '../../model'
import { decodeDocumentBinary, encodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'
import { gridStyleCreate, nodeGridStyleSet, pluginDataExtension } from './plugin-data'

const guest = async (editor: Editor, main: string) => {
  const run = await openPlugin(editor, {
    manifest: parsePluginManifest({name:'Grid migration contract',id:'qa.local.legacy-grid',api:'1.0.0',main:'code.js',editorType:['figma']}),
    main, ui:null,
  })
  try { return JSON.parse(run.closeMessage!) } finally { run.close() }
}
const close = (expr: string) => `figma.closePlugin(JSON.stringify(${expr}))`
const view = "{id:f.gridStyleId, size:f.layoutGrids[0]?.sectionSize ?? null}"
it.each(['replace-delete','explicit-clear','no-history','untouched-history'] as const)('grid migration: %s', async mode => {
  const author = new Editor(blank('Legacy grid'))
  let editor: Editor | undefined
  let reopened: Editor | undefined
  try {
    const { id, otherId } = await guest(author, `const f = figma.createFrame(); f.resize(170,120); const other=figma.createFrame(); ${close('{id:f.id,otherId:other.id}')}`)
    const doc = structuredClone(author.authoredDocument)
    const oldId = 'plugin-grid:old-layout'
    if (mode !== 'no-history') {
      const store = {}
      gridStyleCreate(store, oldId, { name:'Legacy 7px',layoutGrids:[{pattern:'GRID',sectionSize:7}] })
      nodeGridStyleSet(store, id, oldId)
      nodeGridStyleSet(store, otherId, oldId)
      pluginDataExtension.execute(doc, { json: JSON.stringify(store) }, { pageId: doc.pages[0].id, selection: [], createdIds: [] })
    }
    editor = new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(doc))))
    const ref = `const f = figma.getNodeById(${JSON.stringify(id)}); `
    expect(await guest(editor, ref + close(view))).toEqual(mode === 'no-history' ? {id:'',size:null} : {id:oldId,size:7})
    let expected: { id: string; size: number | null } = {id:oldId,size:7}
    if (mode === 'explicit-clear') {
      expect(await guest(editor, ref + "f.gridStyleId=''; " + close(view))).toMatchObject({id:''})
      expected = {id:'',size:null}
    } else if (mode !== 'untouched-history') {
      const replacement = await guest(editor, ref + "const s = figma.createGridStyle(); s.name='New 23px'; s.layoutGrids=[{pattern:'GRID',sectionSize:23}]; f.gridStyleId=s.id; " + close(view))
      expect(replacement.id).not.toBe(oldId)
      expect(replacement.size).toBe(23)
      const removed = await guest(editor, ref + `figma.getStyleById(${JSON.stringify(replacement.id)}).remove(); ` + close(view))
      expect.soft(removed.id).toBe('')
      expect.soft(removed.size).not.toBe(7)
      expected = {id:'',size:removed.size}
      expect(editor.undo()).toMatchObject({status:'committed'})
      expect(await guest(editor, ref + close(view))).toEqual(replacement)
      expect(editor.undo()).toMatchObject({status:'committed'})
      expect(await guest(editor, ref + close(view))).toEqual(mode === 'no-history' ? {id:'',size:null} : {id:oldId,size:7})
      expect(editor.redo()).toMatchObject({status:'committed'})
      expect(editor.redo()).toMatchObject({status:'committed'})
    }
    reopened = new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.authoredDocument))))
    expect(await guest(reopened, ref + close(view))).toEqual(expected)
    const peer = `const f = figma.getNodeById(${JSON.stringify(otherId)}); `
    expect(await guest(reopened, peer + close(view))).toEqual(mode === 'no-history' ? {id:'',size:null} : {id:oldId,size:7})
  } finally { reopened?.dispose();editor?.dispose();author.dispose() }
})

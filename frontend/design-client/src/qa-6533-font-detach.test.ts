import { parseDocumentJson } from './document-compact-json'
import { readFileSync, appendFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node, type DesignDocument } from './model'
import { applySelectionFont, fontTargets, removeEmbeddedFont, replaceFontReferences, searchFontChoices } from './font-management'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { registerPendingEdit } from './pending-edits'
import { emptySystem } from './design-system'
import { componentFixture, originNode } from './component-fixtures'
import { VectorEngine, export_sketch_json, font_faces_json, import_sketch_json } from './generated/design-kernel/design_kernel'
import { sourceFonts } from './font-matching'
import { fontTestBytes } from './font-test-fixtures'

const bytes = fontTestBytes
const latin = { family: 'Noto Sans SC Latin subset', data: bytes('noto-latin').toString('base64'), index: 0 }
const cjk = { family: 'Noto Sans SC CJK subset', data: bytes('noto-cjk').toString('base64'), index: 0 }
const editors: Editor[] = []
const editor = (doc: DesignDocument) => { const e = new Editor(doc); editors.push(e); return e }
afterEach(() => { editors.splice(0).forEach(e => e.dispose()); vi.restoreAllMocks() })
function fixture(count = 3) {
  const doc = blank('Font edits'), ids: string[] = []
  doc.fonts = { latin, cjk }
  for (let i = 0; i < count; i++) {
    const n = node('text', i * 20, 0, 240, 30); n.text = 'ABC中文'; n.fontSize = 17.125
    n.textStyle = { ...defaultTextStyle(), fontId: 'latin', fallbacks: ['cjk', 'default'], weight: 537, letterSpacing: .125 }
    n.textRuns = [{ start: 0, end: 1, fontId: 'cjk', fontSize: 11.75, weight: 625, color: '#112233' }, { start: 1, end: 3, fontId: 'latin', underline: true }, { start: 3, end: 5 }]
    doc.nodes[n.id] = n; doc.pages[0].children.push(n.id); ids.push(n.id)
  }
  doc.schemaVersion = 4
  return { doc, ids }
}


test.each([false,true])('#6533 document detach=%s preserves only explicitly detached shared style and locks', detach => {
 const {doc,ids}=fixture(4)
 const group=node('group');group.locked=true;group.children=[ids[0]]
 doc.nodes[group.id]=group;doc.pages[0].children=[group.id,...ids.slice(1)]
 doc.designSystem=emptySystem()
 for(const name of ['body','independent'])doc.designSystem.styles[name]={name,kind:'text',value:{...defaultTextStyle(),fontId:'latin',fallbacks:['latin','default']}}
 for(const id of ids.slice(1,3))doc.nodes[id].styleRefs={textStyle:'body'}
 doc.nodes[ids[2]].visible=false
 const e=editor(doc),before=e.state.doc
 const result=replaceFontReferences(e,{kind:'document'},'latin','cjk',{detachSharedStyle:detach,includeFallbacks:true})
 const after=e.state.doc
 expect(result.status).toBe('committed')
 expect(after.nodes[ids[0]]).toEqual(before.nodes[ids[0]])
 for(const id of ids.slice(1,3)){
  expect(after.nodes[id].textStyle?.fontId).toBe('cjk')
  expect(after.nodes[id].styleRefs?.textStyle).toBe(detach?undefined:'body')
 }
 expect(after.designSystem!.styles.body.value).toEqual(detach?before.designSystem!.styles.body.value:{...before.designSystem!.styles.body.value as object,fontId:'cjk',fallbacks:['cjk','default']})
 expect(after.designSystem!.styles.independent.value).toEqual({...before.designSystem!.styles.independent.value as object,fontId:'cjk',fallbacks:['cjk','default']})
 expect(after.nodes[ids[2]].visible).toBe(false)
 expect(after.fonts).toEqual(before.fonts)
 const bytes=encodeDocumentBinary(after)
 expect(encodeDocumentBinary(decodeDocumentBinary(bytes) as DesignDocument)).toEqual(bytes)
 e.undo();expect(e.state.doc).toEqual(before)
 e.redo();expect(e.state.doc).toEqual(after)
})

test('#6533 detached shared style preserves imported Sketch font identity and declaration metadata', () => {
 const {doc,ids}=fixture(2)
 doc.schemaVersion=40;doc.designSystem=emptySystem()
 const original={...defaultTextStyle(),fontId:'latin',fallbacks:['latin']}
 doc.designSystem.styles.body={name:'Body',kind:'text',value:original}
 doc.nodes[ids[0]].styleRefs={textStyle:'body'}
 doc.nodes[ids[1]].styleRefs={textStyle:'body'};doc.nodes[ids[1]].locked=true
 doc.designSystem.sketchContainers={
  sharedStyleFidelity:{body:{model:{value:{...original,fontId:'Noto Sans SC Latin subset'}}}},
  nonEmbeddedFontReferences:[{_class:'fontReference',fontFamilyName:'Noto Sans SC Latin subset',postscriptNames:['Noto Sans SC Latin subset']},{_class:'fontReference',fontFamilyName:'Other',postscriptNames:['Other-Regular']}],
 }
 doc.designSystem.fontSources={body:{style:'Noto Sans SC Latin subset'}}
 const e=editor(doc),before=e.state.doc
 expect(replaceFontReferences(e,{kind:'document'},'latin','cjk',{detachSharedStyle:true,includeFallbacks:true}).status).toBe('committed')
 const after=e.state.doc
 expect(after.nodes[ids[0]].styleRefs?.textStyle).toBeUndefined()
 expect(after.nodes[ids[0]].textStyle?.fontId).toBe('cjk')
 expect(after.nodes[ids[1]]).toEqual(before.nodes[ids[1]])
 expect(after.designSystem).toEqual(before.designSystem)
 const fd=encodeDocumentBinary(after)
 expect(encodeDocumentBinary(decodeDocumentBinary(fd) as DesignDocument)).toEqual(fd)
 e.undo();expect(e.state.doc).toEqual(before)
 e.redo();expect(e.state.doc).toEqual(after)
})

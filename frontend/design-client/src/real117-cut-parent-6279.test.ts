import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { expect,test,vi } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { allParents,worldMatrix,apply } from './geometry'
import { interfacePreference } from './interface-preference'
import { parseDocumentJson } from './document-compact-json'
import { validateDocument } from './model'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { encodeDocumentBinary } from './kernel/binfmt'
import { installTestGlobals } from './test-dom'
const id='0D8C0734-DFAC-4C2B-AC1A-D719D21C6CA5'
const parent='2C1B4AB4-2395-451A-9113-CBED71BA6CFA'
const fixture=new URL('../../../testing/fixtures/user-regression-20261109/117.sketch',import.meta.url)
const lfsPointer=readFileSync(fixture).subarray(0,8).toString()==='version '
for (const mode of ['figma','sketch'] as const) test.skipIf(lfsPointer)('#6279 same-document 117 vector2 cut/paste parent in '+mode,async()=>{
 interfacePreference.reset();interfacePreference.set({uiMode:mode})
 const raw=readFileSync(fixture)
 expect(createHash('sha256').update(raw).digest('hex')).toBe('d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70')
 const e=new Editor(validateDocument(parseDocumentJson(import_sketch_json(raw)).document))
 let clipboard:Record<string,unknown>={},writes=0
 installTestGlobals({window:{coreDesktop:{version:1,clipboard:{write:async(v:Record<string,unknown>)=>{writes++;clipboard=v;return {status:'ok'}},read:async()=>({status:'ok',...clipboard})}}}})
 try{
   expect(allParents(e.authoredDocument).get(id)).toBe(parent)
   const before=encodeDocumentBinary(e.authoredDocument), n=e.authoredDocument.nodes[id], m=worldMatrix(e.authoredDocument,id),mid=apply(m,{x:n.width/2,y:n.height/2})
   e.set({view:{zoom:2,x:400-mid.x*2,y:300-mid.y*2}})
   e.select([id])
   await dispatchEditorCommand(e,'copy');await dispatchEditorCommand(e,'paste')
   const copy=e.state.selection[0];expect(allParents(e.authoredDocument).get(copy)).toBe(parent)
   e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
   e.select([id]);await dispatchEditorCommand(e,'cut')
   const afterCut=!!e.authoredDocument.nodes[id],cutFD=encodeDocumentBinary(e.authoredDocument)
   expect(afterCut).toBe(false)
   await dispatchEditorCommand(e,'paste')
   const pasted=e.state.selection[0],p=e.authoredDocument.nodes[pasted],actual=allParents(e.authoredDocument).get(pasted),world=worldMatrix(e.authoredDocument,pasted)
   e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(cutFD);e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
   expect(writes).toBe(2)
   expect(world.slice(0,4)).toEqual(m.slice(0,4))
   expect([p.width,p.height]).toEqual([n.width,n.height])
   expect(actual).toBe(parent)
 }finally{e.dispose();interfacePreference.reset();vi.unstubAllGlobals()}
},120000)

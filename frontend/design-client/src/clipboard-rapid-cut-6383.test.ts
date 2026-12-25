import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {afterEach,expect,test,vi} from 'vitest'
import {Editor} from './engine'
import {blank,node,validateDocument} from './model'
import {dispatchEditorCommand} from './editor-commands'
import {interfacePreference} from './interface-preference'
import {allParents,apply,worldMatrix} from './geometry'
import {encodeDocumentBinary} from './kernel/binfmt'
import {parseDocumentJson} from './document-compact-json'
import {import_sketch_json} from './generated/design-kernel/design_kernel'
import {installTestGlobals} from './test-dom'
const editors:Editor[]=[]
afterEach(()=>{editors.splice(0).forEach(e=>e.dispose());interfacePreference.reset();vi.unstubAllGlobals()})
function setup(mode:'figma'|'sketch'){
 interfacePreference.set({uiMode:mode})
 const d=blank(),parent=node('group',10,10,200,200),source=node('rectangle',10,10,20,20),sibling=node('rectangle',60,60,20,20)
 source.name='Cut source';parent.children=[source.id,sibling.id];d.pages[0].children=[parent.id];for(const n of [parent,source,sibling])d.nodes[n.id]=n
 const e=new Editor(d);editors.push(e);e.select([source.id])
 let release!:(ok:boolean)=>void,entered=false,clipboard:Record<string,unknown>={}
 installTestGlobals({window:{coreDesktop:{version:1,clipboard:{write:async(v:Record<string,unknown>)=>{entered=true;const ok=await new Promise<boolean>(resolve=>release=resolve);if(!ok)return {status:'error',message:'failed'};clipboard=v;return {status:'ok'}},read:async()=>({status:'ok',...clipboard})}}}})
 return {e,source,sibling,parent,release:(ok:boolean)=>release(ok),entered:()=>entered,before:encodeDocumentBinary(e.authoredDocument)}
}
for(const mode of ['figma','sketch'] as const){
 test('rapid cut/paste waits for the same write; no duplicate '+mode,async()=>{
  const f=setup(mode);const cut=dispatchEditorCommand(f.e,'cut');await vi.waitFor(()=>expect(f.entered()).toBe(true),{timeout:10000})
  const paste=dispatchEditorCommand(f.e,'paste');await new Promise(r=>setTimeout(r,30))
  expect(encodeDocumentBinary(f.e.authoredDocument)).toEqual(f.before)
  f.release(true);await Promise.all([cut,paste])
  expect(f.e.authoredDocument.nodes[f.source.id]).toBeUndefined()
  const copies=Object.values(f.e.authoredDocument.nodes).filter(n=>n.name.startsWith('Cut source'))
  expect(copies).toHaveLength(1)
  expect(allParents(f.e.authoredDocument).get(copies[0].id)).toBe(f.parent.id)
  f.e.undo();f.e.undo();expect(encodeDocumentBinary(f.e.authoredDocument)).toEqual(f.before)
 })
 test('failed native write cancels queued paste without deleting or duplicating '+mode,async()=>{
  const f=setup(mode);const cut=dispatchEditorCommand(f.e,'cut');await vi.waitFor(()=>expect(f.entered()).toBe(true),{timeout:10000})
  const paste=dispatchEditorCommand(f.e,'paste');f.release(false);await Promise.all([cut,paste])
  expect(encodeDocumentBinary(f.e.authoredDocument)).toEqual(f.before);expect(f.e.canUndo).toBe(false)
 })
 test('user changes selection during pending cut; queued paste respects cancellation '+mode,async()=>{
  const f=setup(mode);const cut=dispatchEditorCommand(f.e,'cut');await vi.waitFor(()=>expect(f.entered()).toBe(true),{timeout:10000})
  const paste=dispatchEditorCommand(f.e,'paste');f.e.select([f.sibling.id]);f.release(true);await Promise.all([cut,paste])
  expect(encodeDocumentBinary(f.e.authoredDocument)).toEqual(f.before);expect(f.e.state.selection).toEqual([f.sibling.id]);expect(f.e.canUndo).toBe(false)
 })
}

const originalFixture=new URL('../../../testing/fixtures/user-regression-20261109/117.sketch',import.meta.url)
const lfsPointer=readFileSync(originalFixture).subarray(0,8).toString()==='version '
for(const mode of ['figma','sketch'] as const) test.skipIf(lfsPointer)('real 117 rapid cut and paste stays under original group '+mode,async()=>{
 interfacePreference.set({uiMode:mode})
 const raw=readFileSync(originalFixture)
 expect(createHash('sha256').update(raw).digest('hex')).toBe('d494693eadf269e7fa29e4cc56e893f5890c02f4d96f4561065c851818a85d70')
 const e=new Editor(validateDocument(parseDocumentJson(import_sketch_json(raw)).document));editors.push(e)
 const id='0D8C0734-DFAC-4C2B-AC1A-D719D21C6CA5',parent='2C1B4AB4-2395-451A-9113-CBED71BA6CFA'
 const before=encodeDocumentBinary(e.authoredDocument),n=e.authoredDocument.nodes[id],m=worldMatrix(e.authoredDocument,id),mid=apply(m,{x:n.width/2,y:n.height/2})
 e.set({view:{zoom:2,x:400-mid.x*2,y:300-mid.y*2}});e.select([id]);expect(allParents(e.authoredDocument).get(id)).toBe(parent)
 let resolve!:(value:boolean)=>void,entered=false,clipboard:Record<string,unknown>={}
 installTestGlobals({window:{coreDesktop:{version:1,clipboard:{write:async(v:Record<string,unknown>)=>{entered=true;const ok=await new Promise<boolean>(r=>resolve=r);if(!ok)return {status:'error',message:'failed'};clipboard=v;return {status:'ok'}},read:async()=>({status:'ok',...clipboard})}}}})
 const cut=dispatchEditorCommand(e,'cut');await vi.waitFor(()=>expect(entered).toBe(true),{timeout:30000})
 const paste=dispatchEditorCommand(e,'paste');await new Promise(r=>setTimeout(r,30))
 expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 resolve(true);await Promise.all([cut,paste])
 expect(e.authoredDocument.nodes[id]).toBeUndefined()
 const pasted=e.state.selection[0]
 expect(allParents(e.authoredDocument).get(pasted)).toBe(parent)
 expect([e.authoredDocument.nodes[pasted].width,e.authoredDocument.nodes[pasted].height]).toEqual([10,10])
 expect(worldMatrix(e.authoredDocument,pasted).slice(0,4)).toEqual(m.slice(0,4))
 e.undo();e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
},120000)

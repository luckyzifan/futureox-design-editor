import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { allParents } from './geometry'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { installTestGlobals } from './test-dom'
const editors:Editor[]=[]
afterEach(()=>{editors.splice(0).forEach(e=>e.dispose());interfacePreference.reset();vi.unstubAllGlobals()})
function fixture(){
 interfacePreference.set({uiMode:'figma'})
 const d=blank('cut source'), parent=node('group',20,20,200,200), target=node('frame',300,0,200,200), child=node('rectangle',10,10,20,20), sibling=node('rectangle',60,60,30,30)
 parent.children=[child.id,sibling.id];d.pages[0].children=[parent.id,target.id]
 for(const n of [parent,target,child,sibling])d.nodes[n.id]=n
 const second=blank('second').pages[0];d.pages.push(second)
 const e=new Editor(d);editors.push(e);e.select([child.id])
 let value:Record<string,unknown>={},fail=false
 installTestGlobals({window:{coreDesktop:{version:1,clipboard:{write:async(v:Record<string,unknown>)=>{if(fail)return {status:'error',message:'failed'};value=v;return {status:'ok'}},read:async()=>({status:'ok',...value})}}}})
 return {e,parent,target,child,sibling,second,setFailure:()=>{fail=true},getPacket:()=>String(value.forma)}
}
async function cut(f:ReturnType<typeof fixture>){await dispatchEditorCommand(f.e,'cut');expect(f.e.authoredDocument.nodes[f.child.id]).toBeUndefined()}
async function pasteParent(e:Editor){await dispatchEditorCommand(e,'paste');return allParents(e.authoredDocument).get(e.state.selection[0])}
test('cut source is local and repeated paste stays a sibling',async()=>{
 const f=fixture();await cut(f);expect(await pasteParent(f.e)).toBe(f.parent.id);expect(await pasteParent(f.e)).toBe(f.parent.id)
})
test('explicit selected destination wins over remembered cut source',async()=>{
 const f=fixture();await cut(f);f.e.select([f.target.id]);expect(await pasteParent(f.e)).toBe(f.target.id)
})
test('explicit current container wins over remembered cut source',async()=>{
 const f=fixture();await cut(f);f.e.setPasteRootContainer(f.target.id);expect(await pasteParent(f.e)).toBe(f.target.id)
})
test('cross-page paste stays on the currently active page',async()=>{
 const f=fixture();await cut(f);f.e.switchPage(f.second.id);expect(await pasteParent(f.e)).toBe(f.second.id)
})
test('removed source parent does not reappear',async()=>{
 const f=fixture();await cut(f);f.e.select([f.parent.id]);f.e.remove();expect(await pasteParent(f.e)).toBe(f.e.state.page);expect(f.e.authoredDocument.nodes[f.parent.id]).toBeUndefined()
})
test('locked source parent does not receive pasted nodes',async()=>{
 const f=fixture();await cut(f);f.e.updateProperties([f.parent.id],{locked:true});expect(await pasteParent(f.e)).toBe(f.e.state.page)
})
test('native write rejection leaves original and does not create a cut placement',async()=>{
 const f=fixture();f.setFailure();await dispatchEditorCommand(f.e,'cut');expect(f.e.authoredDocument.nodes[f.child.id]).toBeDefined();expect(f.e.canUndo).toBe(false)
})
test('serialized foreign clipboard never receives a same-session cut parent',async()=>{
 const f=fixture();await cut(f);const packet=f.getPacket();const dest=new Editor(blank('foreign'));editors.push(dest);dest.importClipboard(packet);dest.pasteToSelection();expect(allParents(dest.authoredDocument).get(dest.state.selection[0])).toBe(dest.state.page)
})

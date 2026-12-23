import { afterEach, expect, it } from 'vitest'
import { Editor } from '../engine'
import { blank, node } from '../model'
import { immutableDocument } from '../immutable-document'
import { createEditorDesignAutomation } from './index'
const editors: Editor[]=[]
afterEach(()=>editors.splice(0).forEach(e=>e.dispose()))
function make(name:string) {
  const doc=blank(name),parent=node('frame',10,20,100,80),child=node('rectangle',4,5,10,10),other=node('ellipse',5,6,9,10)
  doc.nodes={[parent.id]:parent,[child.id]:child,[other.id]:other};parent.children=[child.id];doc.pages[0].children=[parent.id,other.id]
  return {doc,parent,child,other}
}
function editorFor(doc:ReturnType<typeof make>['doc'],prepared:boolean) {
  const e=new Editor(prepared?blank():doc);editors.push(e)
  if(prepared){expect(e.load(doc)).toBe(true);expect(immutableDocument(e.authoredDocument)).toBe(true)}
  const api=createEditorDesignAutomation(e)
  const read=(method:string,params:Record<string,unknown>={})=>api.execute({method,params})
  const write=(method:string,params:Record<string,unknown>={})=>api.execute({method,params,documentId:e.state.doc.id,session:e.sessionGeneration,expectedRevision:e.state.version})
  const result=(response:ReturnType<typeof read>)=>{expect(response.ok,JSON.stringify(response)).toBe(true);if(!response.ok)throw Error(response.error.message);return response.result as any}
  const find=(params:Record<string,unknown>={})=>result(read('node.find',{allPages:true,...params}))
  return {e,read,write,result,find}
}
it.each([false,true])('unfiltered pages match independent per-node geometry on prepared=%s, including mutation and undo',prepared=>{
  const {doc,parent,child,other}=make('first'),f=editorFor(doc,prepared)
  const before=f.find(),first=f.find({limit:1}),second=f.find({limit:2,cursor:first.nextCursor})
  expect([...first.nodes,...second.nodes]).toEqual(before.nodes)
  expect(before.total).toBe(3)
  for(const row of before.nodes){const full=f.result(f.read('node.get',{id:row.id}));expect(row.worldBounds).toEqual(full.worldBounds);expect(row.parentId).toBe(full.parentId)}
  expect(f.find({kind:'rectangle'}).nodes.map((n:any)=>n.id)).toEqual([child.id])
  const childBefore=before.nodes.find((n:any)=>n.id===child.id)
  f.result(f.write('node.update',{ids:[parent.id],patch:{transform:[1,0,0,1,40,55]}}))
  const stale=f.read('node.find',{allPages:true,limit:1,cursor:first.nextCursor});expect(stale.ok).toBe(false)
  const moved=f.find().nodes.find((n:any)=>n.id===child.id)
  expect(moved.worldBounds.x).toBe(childBefore.worldBounds.x+30);expect(moved.worldBounds.y).toBe(childBefore.worldBounds.y+35)
  f.result(f.write('history.undo'))
  expect(f.find().nodes).toEqual(before.nodes)
  f.result(f.write('node.delete',{ids:[other.id]}))
  expect(f.find().total).toBe(2)
  expect(f.find().nodes.some((n:any)=>n.id===other.id)).toBe(false)
  f.result(f.write('history.undo'))
  expect(f.find().nodes).toEqual(before.nodes)
})
it('switching same-named documents and alternating sessions never reuses another document index',()=>{
  const a=make('same'),b=make('same'),left=editorFor(a.doc,true),right=editorFor(b.doc,true)
  const leftIds=left.find().nodes.map((n:any)=>n.id),rightIds=right.find().nodes.map((n:any)=>n.id)
  expect(leftIds.every((id:string)=>!rightIds.includes(id))).toBe(true)
  expect(left.find().nodes.map((n:any)=>n.id)).toEqual(leftIds)
  expect(right.find().nodes.map((n:any)=>n.id)).toEqual(rightIds)
  expect(left.e.load(b.doc)).toBe(true)
  expect(left.find().nodes.map((n:any)=>n.id)).toEqual(rightIds)
})

import {expect,it,afterEach} from 'vitest'
import {insertInstance,stampKeys} from './components'
import {Editor} from './engine'
import {blank,node,validateDocument} from './model'
import {interfacePreference} from './interface-preference'
import {effectivePrototypeInteractions,type Interaction} from './prototype'
import {setSketchNodeBinding,readSketchNodeBinding} from './sketch-node-bindings'
import {isSketchHotspot} from './sketch-hotspot'
import {setSketchFlowOverlay} from './sketch-overlay'
import {encodeDocumentBinary,decodeDocumentBinary} from './kernel/binfmt'
import {export_fig_json,export_fig_relaxed_report_json} from './generated/design-kernel/design_kernel'
afterEach(()=>interfacePreference.set({uiMode:'figma'}))
const cases=(['figma','sketch'] as const).flatMap(layout=>['inherited','override','empty'].map(storage=>({layout,storage})))
it.each(cases)('#6663 $layout $storage detach preserves root/child effective prototype',({layout,storage})=>{
 interfacePreference.set({uiMode:layout})
 const doc=blank('Detach prototype');doc.schemaVersion=39
 const master=node('frame',0,0,90,58),child=node('rectangle',3,3,35,31),target=node('frame',420,0,110,80),alternate=node('frame',580,0,100,80)
 master.component={variants:{},properties:{}};master.children=[child.id]
 child.fills=[];child.strokes=[]
 for(const n of [master,child,target,alternate])doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,target.id,alternate.id]
 setSketchNodeBinding(doc,child,'sketchSourceHotspot','true')
 setSketchFlowOverlay(doc,child,{toggle:true,interaction:1,closeExisting:true})
 stampKeys(doc,master.id)
 const inherited:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:target.id}]}]
 const local:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:alternate.id}]}]
 doc.prototype={interactions:{[master.id]:inherited,[child.id]:inherited}}
 const owner=insertInstance(doc,master.id,doc.pages[0].id,{x:140,y:0})
 if(storage==='override'){doc.nodes[owner].instance!.overrides.$root={prototypeInteractions:local};doc.nodes[owner].instance!.overrides[child.id]={prototypeInteractions:local}}
 if(storage==='empty'){doc.nodes[owner].instance!.overrides.$root={prototypeInteractions:[]};doc.nodes[owner].instance!.overrides[child.id]={prototypeInteractions:[]}}
 const ed=new Editor(doc)
 try{
  const before=encodeDocumentBinary(ed.authoredDocument)
  const generated=Object.values(ed.authoredDocument.nodes).find(n=>n.instanceOrigin?.owner===owner&&n.instanceOrigin.source===child.id)!
  expect(generated).toBeDefined()
  const rootExpected=effectivePrototypeInteractions(ed.authoredDocument,owner)
  const childExpected=effectivePrototypeInteractions(ed.authoredDocument,generated.id)
  expect(rootExpected).toEqual(storage==='inherited'?inherited:storage==='override'?local:[])
  expect(childExpected).toEqual(storage==='inherited'?inherited:storage==='override'?local:[])
  ed.detachInstance(owner)
  const after=ed.authoredDocument,root=after.nodes[owner],detached=after.nodes[generated.id]
  expect(root.instance, ed.state.message).toBeUndefined();expect(detached.instanceOrigin).toBeUndefined()
  expect.soft(effectivePrototypeInteractions(after,owner)).toEqual(rootExpected)
  expect.soft(effectivePrototypeInteractions(after,generated.id)).toEqual(childExpected)
  expect.soft(isSketchHotspot(after,detached)).toBe(true)
  expect.soft(readSketchNodeBinding(after,detached,'sketchFlowOverlay')).toBe(readSketchNodeBinding(doc,child,'sketchFlowOverlay'))
  expect(after.prototype!.interactions[master.id]).toEqual(inherited)
  expect(after.prototype!.interactions[child.id]).toEqual(inherited)
  expect(()=>validateDocument(after)).not.toThrow()
  expect(()=>export_fig_json(JSON.stringify(after))).not.toThrow()
  expect(()=>export_fig_relaxed_report_json(JSON.stringify(after))).not.toThrow()
  const cold=new Editor(decodeDocumentBinary(encodeDocumentBinary(after)) as ConstructorParameters<typeof Editor>[0])
  try{expect.soft(effectivePrototypeInteractions(cold.authoredDocument,generated.id)).toEqual(childExpected);expect.soft(isSketchHotspot(cold.authoredDocument,cold.authoredDocument.nodes[generated.id])).toBe(true)}finally{cold.dispose()}
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})

it('Sketch detach re-anchors an inherited automatic link without baking the frame order',()=>{
 interfacePreference.set({uiMode:'sketch',sketchFrameOrder:'ltr'})
 const doc=blank('Automatic link');doc.schemaVersion=39
 const master=node('frame',0,0,90,60),child=node('rectangle',3,3,35,30),target=node('frame',420,0,100,80)
 master.component={variants:{},properties:{}};master.children=[child.id]
 for(const n of [master,child,target])doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,target.id]
 stampKeys(doc,master.id)
 doc.prototype={interactions:{[child.id]:[{trigger:'click',actions:[{kind:'navigate',target:child.id,value:'sketch-auto-link-right'}]}]}}
 const owner=insertInstance(doc,master.id,doc.pages[0].id,{x:140,y:0})
 const ed=new Editor(doc)
 try{
  const generated=Object.values(ed.authoredDocument.nodes).find(n=>n.instanceOrigin?.owner===owner&&n.instanceOrigin.source===child.id)!
  const expected=effectivePrototypeInteractions(ed.authoredDocument,generated.id)
  expect(expected[0].actions[0].target).toBe(target.id)
  const before=encodeDocumentBinary(ed.authoredDocument)
  ed.detachInstance(owner)
  const after=ed.authoredDocument
  expect(after.nodes[owner].instance,ed.state.message).toBeUndefined()
  expect(after.prototype!.interactions[generated.id][0].actions[0]).toMatchObject({kind:'navigate',target:generated.id,value:'sketch-auto-link-right'})
  expect(effectivePrototypeInteractions(after,generated.id)).toEqual(expected)
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})
it('detach with only instance override reactions creates document-owned prototype without a root table',()=>{
 const doc=blank('Only owned');doc.schemaVersion=39
 const master=node('frame',0,0,90,60),target=node('frame',420,0,100,80)
 master.component={variants:{},properties:{}}
 doc.nodes[master.id]=master;doc.nodes[target.id]=target;doc.pages[0].children=[master.id,target.id]
 const instance=insertInstance(doc,master.id,doc.pages[0].id,{x:140,y:0})
 const events:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:target.id}]}]
 doc.nodes[instance].instance!.overrides.$root={prototypeInteractions:events}
 const ed=new Editor(doc)
 try{
  expect(ed.authoredDocument.prototype).toBeUndefined()
  ed.detachInstance(instance)
  expect(ed.authoredDocument.nodes[instance].instance,ed.state.message).toBeUndefined()
  expect(ed.authoredDocument.prototype!.interactions[instance]).toEqual(events)
  expect(()=>export_fig_json(JSON.stringify(ed.authoredDocument))).not.toThrow()
 }finally{ed.dispose()}
})
it('detaching an outer owner retains independently live nested override reactions',()=>{
 const doc=blank('Nested');doc.schemaVersion=39
 const inner=node('frame',0,0,70,40),shape=node('rectangle',3,3,30,20),outer=node('frame',0,100,200,120),target=node('frame',450,0,100,80),alt=node('frame',600,0,100,80)
 inner.component={variants:{},properties:{}};inner.children=[shape.id];outer.component={variants:{},properties:{}}
 for(const n of [inner,shape,outer,target,alt])doc.nodes[n.id]=n
 doc.pages[0].children=[inner.id,outer.id,target.id,alt.id]
 stampKeys(doc,inner.id)
 const placement=insertInstance(doc,inner.id,doc.pages[0].id,{x:20,y:130},outer.id)
 stampKeys(doc,outer.id)
 const owner=insertInstance(doc,outer.id,doc.pages[0].id,{x:220,y:100})
 const key=doc.nodes[placement].componentKey||placement
 const shapeKey=doc.nodes[shape.id].componentKey||shape.id
 const local:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:alt.id}]}]
 const inherited:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:target.id}]}]
 doc.prototype={interactions:{[inner.id]:inherited,[shape.id]:inherited}}
 doc.nodes[owner].instance!.overrides[key]={prototypeInteractions:local}
 doc.nodes[owner].instance!.overrides[key+'/'+shapeKey]={prototypeInteractions:local}
 const ed=new Editor(doc)
 try{
  const old=ed.authoredDocument
  const nested=Object.values(old.nodes).find(n=>n.instanceOrigin?.owner===owner&&n.instanceOrigin.source===placement)!
  const child=Object.values(old.nodes).find(n=>n.instanceOrigin?.owner===owner&&n.instanceOrigin.key===key+'/'+shapeKey)!
  expect(effectivePrototypeInteractions(old,nested.id)).toEqual(local)
  expect(effectivePrototypeInteractions(old,child.id)).toEqual(local)
  ed.detachInstance(owner)
  const after=ed.authoredDocument
  const kept=Object.values(after.nodes).find(n=>n.instance?.componentId===inner.id&&!n.instanceOrigin&&ed.parentMap().get(n.id)===owner)!
  expect(kept,ed.state.message).toBeDefined()
  expect(effectivePrototypeInteractions(after,kept.id)).toEqual(local)
  const keptChild=Object.values(after.nodes).find(n=>n.instanceOrigin?.owner===kept.id&&n.instanceOrigin.key===shapeKey)!
  expect(effectivePrototypeInteractions(after,keptChild.id)).toEqual(local)
  expect(after.prototype!.interactions[kept.id]).toBeUndefined()
  expect(after.prototype!.interactions[keptChild.id]).toBeUndefined()
 }finally{ed.dispose()}
})

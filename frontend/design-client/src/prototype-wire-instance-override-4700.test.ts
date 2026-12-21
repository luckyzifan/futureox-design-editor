import {expect,it} from 'vitest'
import {insertInstance,stampKeys} from './components'
import {Editor} from './engine'
import {blank,node,type DesignDocument} from './model'
import {decodeDocumentBinary,encodeDocumentBinary} from './kernel/binfmt'
import {editablePrototypeWireInteractions,effectivePrototypeInteractions,removePrototypeCanvasAction,type Interaction} from './prototype'

const cases=['root','child'].flatMap(scope=>['stored','empty','none'].map(storage=>({scope,storage})))
it.each(cases)('wire edit and history keep the intended $scope $storage interaction',({scope,storage})=>{
 const doc=blank('Prototype wire stores')
 const master=node('frame',0,0,90,58), child=node('rectangle',3,3,35,31), a=node('frame',420,0,110,80), b=node('frame',580,0,100,80)
 master.component={variants:{},properties:{}}
 master.children=[child.id]
 for(const n of [master,child,a,b]) doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,a.id,b.id]
 stampKeys(doc,master.id)
 const instance=insertInstance(doc,master.id,doc.pages[0].id,{x:140,y:0})
 const sibling=insertInstance(doc,master.id,doc.pages[0].id,{x:260,y:0})
 const key=scope==='root'?'$root':child.id
 const stored:Interaction[]=[
  {trigger:'click',actions:[{kind:'navigate',target:a.id,transitionStyle:'dissolve',durationMs:210}]},
  {trigger:'hover',actions:[{kind:'overlay',target:a.id,durationMs:180}]},
 ]
 if(storage!=='none')doc.nodes[instance].instance!.overrides[key]={
   opacity:0.8,prototypeInteractions:storage==='stored'?structuredClone(stored):[],
 }
 doc.nodes[sibling].instance!.overrides[key]={ prototypeInteractions:structuredClone(stored) }
 const ed=new Editor(doc)
 let cold:Editor|undefined
 try{
  function layer(owner:string){
   return scope==='root'?owner:Object.values(ed.authoredDocument.nodes).find(n=>n.instanceOrigin?.owner===owner&&n.instanceOrigin.key===child.id)!.id
  }
  const id=layer(instance), siblingId=layer(sibling)
  const initial=effectivePrototypeInteractions(ed.authoredDocument,id)
  if(storage==='stored')expect(initial).toEqual(stored)
  else expect(initial).toEqual([])
  const primary=scope==='root'?master.id:child.id
  ed.change('Connect prototype frame',draft=>{
   const events=editablePrototypeWireInteractions(draft,id)
   const navigate=events.find(event=>event.trigger==='click'&&!event.condition)?.actions.find(a=>a.kind==='navigate')
   if(navigate)navigate.target=b.id
   else events.push({trigger:'click',actions:[{kind:'navigate',target:b.id,transitionStyle:'none'}]})
  })
  const assertNew=(e:Editor)=>{
   const actual=effectivePrototypeInteractions(e.authoredDocument,id)
   expect(actual).toEqual(storage==='stored'?[
    {trigger:'click',actions:[{kind:'navigate',target:b.id,transitionStyle:'dissolve',durationMs:210}]},
    stored[1],
   ]:[{trigger:'click',actions:[{kind:'navigate',target:b.id,transitionStyle:'none'}]}])
   expect(effectivePrototypeInteractions(e.authoredDocument,siblingId)).toEqual(stored)
   expect(effectivePrototypeInteractions(e.authoredDocument,primary)).toEqual([])
   if(storage!=='none')expect(e.authoredDocument.nodes[instance].instance?.overrides[key].opacity).toBe(0.8)
   const hasDirect=storage==='none'||storage==='empty'&&scope==='root'
   expect(Boolean(e.authoredDocument.prototype?.interactions[id])).toBe(hasDirect)
  }
  assertNew(ed)
  cold=new Editor(decodeDocumentBinary(encodeDocumentBinary(ed.authoredDocument)) as DesignDocument)
  assertNew(cold)
  ed.undo();expect(effectivePrototypeInteractions(ed.authoredDocument,id)).toEqual(initial)
  ed.redo();assertNew(ed)
 }finally{cold?.dispose();ed.dispose()}
})


it.each([false,true])('removing an imported root wire with a shadow local edit=%s',shadow=>{
 const doc=blank('Imported root wire removal'), master=node('frame',0,0,80,40),
   target=node('frame',200,0,100,70), alternate=node('frame',350,0,100,70)
 doc.schemaVersion=4
 master.component={variants:{},properties:{}}
 for(const n of [master,target,alternate])doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,target.id,alternate.id]
 const id=insertInstance(doc,master.id,doc.pages[0].id,{x:100,y:0})
 doc.nodes[id].instance!.overrides.$root={prototypeInteractions:[
  {trigger:'click',actions:[{kind:'navigate',target:target.id,transitionStyle:'none'}]},
 ]}
 if(shadow)doc.prototype={interactions:{[id]:[{trigger:'click',actions:[{kind:'navigate',target:alternate.id}]}]}}
 const ed=new Editor(doc)
 try {
  ed.change('Remove prototype wire',draft=>removePrototypeCanvasAction(draft,id,0,0,true))
  const after=effectivePrototypeInteractions(ed.authoredDocument,id)
  if(shadow) {
   expect(after[0]?.actions[0]?.target).toBe(target.id)
   expect(ed.authoredDocument.prototype?.interactions[id]?.[0].actions[0].target).toBe(alternate.id)
   expect(ed.state.message).toContain('此前被覆盖')
  } else {
   expect(after).toEqual([])
   ed.undo();expect(effectivePrototypeInteractions(ed.authoredDocument,id)[0].actions[0].target).toBe(target.id)
   ed.redo();expect(effectivePrototypeInteractions(ed.authoredDocument,id)).toEqual([])
  }
 }finally{ed.dispose()}
})

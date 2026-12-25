import {expect,it,afterEach} from 'vitest'
import {Editor} from './engine'
import {blank,node,validateDocument} from './model'
import {insertInstance,stampKeys} from './components'
import {invalidatedFlowStarts} from './prototype-flows'
import {type Interaction} from './prototype'
import {decodeDocumentBinary} from './kernel/binfmt'
import {interfacePreference} from './interface-preference'
import {changeSketchContainerType} from './sketch-container-commands'
import {encodeDocumentBinary} from './kernel/binfmt'
import {setSketchOverlay} from './sketch-overlay'
import {readSketchNodeBinding,setSketchNodeBinding} from './sketch-node-bindings'
afterEach(()=>interfacePreference.set({uiMode:'figma'}))
it.each(['group','nested','variant'] as const)('#6663 legacy start invalidation %s',operation=>{
 interfacePreference.set({uiMode:'sketch'})
 const doc=blank('Legacy start');doc.schemaVersion=39
 const first=node('frame',0,0,90,60),target=node('frame',200,0,100,100),set=node('section',420,0,150,130)
 set.componentSet=true
 if(operation==='variant')target.component={variants:{State:'A'},properties:{}}
 for(const n of [first,target,set])doc.nodes[n.id]=n
 doc.pages[0].children=[first.id,target.id,set.id]
 doc.prototype={startNode:target.id,interactions:{[first.id]:[{trigger:'click',actions:[{kind:'overlay',target:target.id},{kind:'set-visibility',target:target.id,value:false}]}]}}
 if(operation==='group'){
  setSketchOverlay(doc,target.id,1)
  setSketchNodeBinding(doc,target,'sketchPrototypeViewport',JSON.stringify({name:'Custom',width:80,height:80}))
 }
 const ed=new Editor(doc)
 try{
  const before=encodeDocumentBinary(ed.authoredDocument)
  if(operation==='group'){ed.select([target.id]);changeSketchContainerType(ed,'group');expect(ed.authoredDocument.nodes[target.id].kind,ed.state.message).toBe('group')}
  else {ed.reparent(target.id,operation==='nested'?first.id:set.id);expect(ed.authoredDocument.nodes[operation==='nested'?first.id:set.id].children).toContain(target.id)}
  const after=ed.authoredDocument
  expect.soft(after.prototype?.startNode).toBeUndefined()
  if(operation==='group'){
   expect.soft(readSketchNodeBinding(after,after.nodes[target.id],'sketchOverlay')).toBeUndefined()
   expect.soft(readSketchNodeBinding(after,after.nodes[target.id],'sketchPrototypeViewport')).toBeUndefined()
   expect.soft(after.prototype!.interactions[first.id][0].actions).toEqual([{kind:'set-visibility',target:target.id,value:false}])
  }
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})

it('previously non-frame legacy marker is not erased by an unrelated edit',()=>{
 const before=blank('Legacy old marker');before.schemaVersion=4
 const rect=node('rectangle',0,0,60,60),frame=node('frame',100,0,100,100)
 before.nodes[rect.id]=rect;before.nodes[frame.id]=frame;before.pages[0].children=[rect.id,frame.id]
 before.prototype={startNode:rect.id,interactions:{}}
 const after=structuredClone(before);after.nodes[frame.id].name='Renamed'
 expect(invalidatedFlowStarts(before,after)).toEqual([])
})
it('valid top-level start remains when another frame is nested',()=>{
 const doc=blank('Valid legacy marker');doc.schemaVersion=39
 const home=node('frame',0,0,100,100),a=node('frame',150,0,100,100),b=node('frame',300,0,100,100)
 for(const n of [home,a,b])doc.nodes[n.id]=n
 doc.pages[0].children=[home.id,a.id,b.id]
 doc.prototype={startNode:home.id,flows:[{id:'home',name:'Home flow',startNode:home.id}],interactions:{}}
 const ed=new Editor(doc)
 try{ed.reparent(a.id,b.id);expect(ed.authoredDocument.prototype?.startNode).toBe(home.id);expect(ed.authoredDocument.prototype?.flows?.[0].startNode).toBe(home.id)}
 finally{ed.dispose()}
})
it('group conversion prunes only frame-required targets including instance overrides and nested branches',()=>{
 interfacePreference.set({uiMode:'sketch'})
 const doc=blank('Demote selective');doc.schemaVersion=39
 const master=node('frame',0,0,90,60),child=node('rectangle',4,4,30,25),target=node('frame',260,0,100,100),other=node('frame',400,0,100,100)
 master.component={variants:{},properties:{}};master.children=[child.id]
 for(const n of [master,child,target,other])doc.nodes[n.id]=n
 doc.pages[0].children=[master.id,target.id,other.id]
 stampKeys(doc,master.id)
 const instance=insertInstance(doc,master.id,doc.pages[0].id,{x:120,y:0})
 const full:Interaction[]=[{trigger:'while-hovering',actions:[{kind:'if',expression:{kind:'literal',value:true},thenActions:[{kind:'overlay',target:target.id},{kind:'set-visibility',target:target.id,value:false}],elseActions:[{kind:'navigate',target:other.id}]}],endActions:[{kind:'swap-overlay',target:target.id},{kind:'back'}]}]
 const retained:Interaction[]=[{trigger:'while-hovering',actions:[{kind:'if',expression:{kind:'literal',value:true},thenActions:[{kind:'set-visibility',target:target.id,value:false}],elseActions:[{kind:'navigate',target:other.id}]}],endActions:[{kind:'back'}]}]
 const own:Interaction[]=[{trigger:'click',actions:[{kind:'navigate',target:other.id}]}]
 doc.prototype={startNode:target.id,interactions:{[master.id]:full,[target.id]:own}}
 doc.nodes[instance].instance!.overrides[child.id]={opacity:.8,prototypeInteractions:full}
 setSketchOverlay(doc,target.id,1)
 setSketchNodeBinding(doc,target,'prototypeDevicePreset','iphone-16-pro')
 setSketchNodeBinding(doc,target,'figOverlayFrameSettings',JSON.stringify({overlayPositionType:'CENTER'}))
 const ed=new Editor(doc)
 try {
  const before=encodeDocumentBinary(ed.authoredDocument)
  ed.select([target.id]);changeSketchContainerType(ed,'group')
  const after=ed.authoredDocument
  expect(after.nodes[target.id].kind,ed.state.message).toBe('group')
  expect(after.prototype?.startNode).toBeUndefined()
  expect(after.prototype!.interactions[master.id]).toEqual(retained)
  expect(after.prototype!.interactions[target.id]).toEqual(own)
  expect(after.nodes[instance].instance!.overrides[child.id]).toEqual({opacity:.8,prototypeInteractions:retained})
  for(const key of ['sketchOverlay','prototypeDevicePreset','figOverlayFrameSettings'])expect(readSketchNodeBinding(after,after.nodes[target.id],key)).toBeUndefined()
  expect(()=>validateDocument(after)).not.toThrow()
  const cold=new Editor(decodeDocumentBinary(encodeDocumentBinary(after)) as ConstructorParameters<typeof Editor>[0])
  try{expect(cold.authoredDocument.nodes[instance].instance!.overrides[child.id].prototypeInteractions).toEqual(retained)}finally{cold.dispose()}
  ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})

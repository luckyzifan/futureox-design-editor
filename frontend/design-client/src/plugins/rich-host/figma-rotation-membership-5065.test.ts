import {expect,it} from 'vitest'
import {Editor} from '../../engine'
import {blank,node,validateDocument,type Kind} from '../../model'
import {decodeDocumentBinary,encodeDocumentBinary} from '../../kernel/binfmt'
import {openPlugin,parsePluginManifest} from './index'

function bundle(main:string){
 return {manifest:parsePluginManifest({name:'Rotation membership 5065',id:'qa.rotation-membership',api:'1.0.0',main:'code.js',editorType:['figma'],networkAccess:{allowedDomains:['none']}}),main,ui:null}
}

it('reports rotation only on supported scene nodes and leaves the document unchanged',async()=>{
 const d=blank('Rotation mixin'),kinds:Kind[]=['rectangle','ellipse','frame','polygon','star','line','vector','text','slice','section']
 d.schemaVersion=38
 const layers=kinds.map((kind,i)=>{const n=node(kind,i*100,0,50,50);if(kind==='slice'){n.fills=[];n.strokes=[];n.effects=[]}return n})
 const group=node('group',1050,0,50,50);group.blend='pass-through';group.fills=[]
 const kid=node('rectangle',0,0,10,10);group.children=[kid.id]
 const master=node('frame',1100,0,40,40);master.component={variants:{},properties:{}}
 const instance=node('frame',1200,0,40,40);instance.instance={componentId:master.id,overrides:{},propertyValues:{}}
 for(const n of [...layers,group,kid,master,instance])d.nodes[n.id]=n
 d.pages[0].children=[...layers.map(n=>n.id),group.id,master.id,instance.id]
 const e=new Editor(d);const before=encodeDocumentBinary(e.authoredDocument);const messages:any[]=[]
 try{
  const h=await openPlugin(e,bundle(`
   const scene=figma.currentPage.children.map(n=>({type:n.type,available:'rotation' in n,value:n.rotation}))
   figma.ui.postMessage({scene,page:'rotation' in figma.currentPage,root:'rotation' in figma.root})
   figma.closePlugin()
  `),{onPostMessage:m=>messages.push(m)})
  try{
   expect(messages).toHaveLength(1)
   const actual=messages[0]
   expect(actual.page).toBe(false);expect(actual.root).toBe(false)
   expect(actual.scene.map((n:any)=>n.available)).toEqual(actual.scene.map((n:any)=>n.type!=='SECTION'))
   expect(actual.scene.filter((n:any)=>n.available).every((n:any)=>n.value===0)).toBe(true)
   expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  }finally{h.close()}
 }finally{e.dispose()}
})

it('uses the zero-rotation branch without temporary groups and preserves sibling identity/undo/reopen',async()=>{
 const d=blank('Rotation sort'),a=node('rectangle',10,20,15,15),b=node('rectangle',100,20,15,15),c=node('rectangle',200,20,15,15)
 a.name='A';b.name='B';c.name='C';for(const n of [a,b,c])d.nodes[n.id]=n;d.pages[0].children=[a.id,c.id,b.id]
 const e=new Editor(d);const before=encodeDocumentBinary(e.authoredDocument);const messages:any[]=[]
 try{
  const h=await openPlugin(e,bundle(`
   const nodes=figma.currentPage.children.slice()
   const same=nodes.every(n=>n.parent.id===figma.currentPage.id)
   if(!nodes.every(n=>'rotation' in n&&n.rotation===0))throw Error('zero-rotation LayoutMixin omitted')
   if(!same)throw Error('siblings not on page')
   const ordered=nodes.slice().sort((a,b)=>b.x-a.x)
   ordered.forEach(n=>figma.currentPage.insertChild(figma.currentPage.children.length,n))
   figma.ui.postMessage({parents:ordered.map(n=>n.parent.id),page:figma.currentPage.id})
   figma.closePlugin()
  `),{onPostMessage:m=>messages.push(m)})
  h.close()
  expect(messages[0].parents.every((id:string)=>id===messages[0].page)).toBe(true)
  const after=encodeDocumentBinary(e.authoredDocument)
  const reopened=validateDocument(decodeDocumentBinary(after))
  expect(reopened.pages[0].children).toEqual([c.id,b.id,a.id])
  for(const n of [a,b,c])expect(reopened.nodes[n.id].transform).toEqual(n.transform)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{e.dispose()}
})

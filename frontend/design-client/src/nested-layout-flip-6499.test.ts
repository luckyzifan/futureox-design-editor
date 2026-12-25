import { expect,test } from 'vitest'
import { Editor } from './engine'
import { blank,node,defaultLayout,paint,validateDocument } from './model'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { multiFrameLocalTransform } from './multi-edit'
import { encodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'
const render=(d:ReturnType<typeof blank>,width=320,height=220)=>{
 const kernel=new VectorEngine()
 try{kernel.load_document(JSON.stringify(d));return kernel.render_rgba(JSON.stringify({pageId:d.pages[0].id,width,height,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})).slice()}finally{kernel.free()}
}
test.each([['horizontal',200],['grid',200],['grid',172]] as const)('#6499 nested %s layout width %i keeps local visual reflection after top-level flip',async (mode,width)=>{
 interfacePreference.set({uiMode:'figma'})
 const d=blank('Nested flip');d.schemaVersion=38
 const outer=node('frame',0,0,320,220),inner=node('frame',40,25,width,150)
 inner.layout={...defaultLayout(),mode,columns:2,padding:[9,16,7,24],align:'start',justify:'start',...(mode==='grid'?{gridColumns:[{mode:'fixed' as const,value:60},{mode:'fixed' as const,value:60}],gridRows:[{mode:'fixed' as const,value:70}]}:{})}
 const a=node('rectangle',0,0,40,30),b=node('rectangle',0,0,50,40);a.fills=[paint('#ff0000')];b.fills=[paint('#0000ff')]
 inner.children=[a.id,b.id];outer.children=[inner.id];d.nodes=Object.fromEntries([outer,inner,a,b].map(n=>[n.id,n]));d.pages[0].children=[outer.id]
 const e=new Editor(validateDocument(d));e.select([outer.id]);const old=encodeDocumentBinary(e.authoredDocument)
 try{
  const before=render(e.authoredDocument)
  await dispatchEditorCommand(e,'flip-horizontal')
  const l=e.authoredDocument.nodes[inner.id].layout!
  const after=render(e.authoredDocument);let diff=0
  for(let y=0;y<220;y++)for(let x=0;x<320;x++){const i=(y*320+x)*4,j=(y*320+319-x)*4;if([0,1,2,3].some(k=>after[i+k]!==before[j+k]))diff++}
  console.log('nested flip pixel differences',mode,width,diff,'padding',l.padding)
  expect(l.padding).toEqual([9,24,7,16])
  if(mode==='horizontal'){expect(l.reverseFlow).toBe(true);expect(l.justify).toBe('end');expect(diff).toBe(0)}
  else {expect(l.justify).toBe('end');expect(e.authoredDocument.nodes[a.id].sizing?.columnStart).toBe(2);expect(e.authoredDocument.nodes[b.id].sizing?.columnStart).toBe(1);if(width===172)expect(diff).toBe(0)}
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(old)
 }finally{e.dispose();interfacePreference.reset()}
})
test('#6499 local multi-frame flip also mirrors both nested layouts',()=>{
 interfacePreference.set({uiMode:'figma'})
 const d=blank('Nested multi flip');d.schemaVersion=38
 const roots=[node('frame',0,0,320,220),node('frame',400,0,320,220)]
 const inners=roots.map(()=>{const n=node('frame',40,25,200,150);n.layout={...defaultLayout(),mode:'horizontal',padding:[9,16,7,24]};return n})
 const children=roots.flatMap(()=>[node('rectangle',0,0,40,30),node('rectangle',0,0,50,40)])
 roots.forEach((r,i)=>{r.children=[inners[i].id];inners[i].children=children.slice(i*2,i*2+2).map(x=>x.id)})
 d.nodes=Object.fromEntries([...roots,...inners,...children].map(n=>[n.id,n]));d.pages[0].children=roots.map(n=>n.id)
 const e=new Editor(validateDocument(d));e.select(roots.map(n=>n.id));const old=encodeDocumentBinary(e.authoredDocument)
 try{expect(multiFrameLocalTransform(e,roots.map(n=>n.id),'flip-horizontal')).toBe(true)
  for(const n of inners){const l=e.authoredDocument.nodes[n.id].layout!;expect(l.padding).toEqual([9,24,7,16]);expect(l.reverseFlow).toBe(true)}
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(old)
 }finally{e.dispose();interfacePreference.reset()}
})

test('#6499 a selected group also mirrors a nested upright auto-layout frame',async()=>{
 interfacePreference.set({uiMode:'figma'})
 const d=blank('Group nested flip');d.schemaVersion=38
 const outer=node('group',40,40,240,180),inner=node('frame',10,10,200,150)
 inner.layout={...defaultLayout(),mode:'horizontal',padding:[9,16,7,24]}
 const a=node('rectangle',0,0,40,30),b=node('rectangle',0,0,50,40)
 outer.children=[inner.id];inner.children=[a.id,b.id];d.nodes=Object.fromEntries([outer,inner,a,b].map(n=>[n.id,n]));d.pages[0].children=[outer.id]
 const e=new Editor(validateDocument(d));e.select([outer.id]);const old=encodeDocumentBinary(e.authoredDocument)
 try{
  await dispatchEditorCommand(e,'flip-horizontal')
  const n=e.authoredDocument.nodes[inner.id]
  expect(n.layout?.reverseFlow).toBe(true);expect(n.layout?.padding).toEqual([9,24,7,16])
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(old)
 }finally{e.dispose();interfacePreference.reset()}
})

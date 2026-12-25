import { expect,test } from 'vitest'
import { Editor } from './engine'
import { blank,node,defaultLayout,paint,validateDocument,type AutoLayout } from './model'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { encodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine } from './generated/design-kernel/design_kernel'
const render=(d:ReturnType<typeof blank>)=>{
 const kernel=new VectorEngine()
 try{kernel.load_document(JSON.stringify(d));return kernel.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:220,height:180,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})).slice()}finally{kernel.free()}
}
test.each([
 ['horizontal','start','end'],['horizontal','end','start'],['vertical','start','end'],['vertical','end','start'],['horizontal','center','center'],['horizontal','space-between','space-between']
] as const)('#6499 %s wrap cross flip %s → %s',async(mode,align,expected)=>{
 interfacePreference.set({uiMode:'figma'})
 const d=blank('Wrap alignment mirror');d.schemaVersion=38
 const frame=node('frame',0,0,220,180)
 frame.layout={...defaultLayout(),mode,wrap:true,sketchWrapAlignment:align as AutoLayout['sketchWrapAlignment']}
 const child=node('rectangle',0,0,45,36);child.fills=[paint('#ff0000')]
 frame.children=[child.id];d.nodes[frame.id]=frame;d.nodes[child.id]=child;d.pages[0].children=[frame.id]
 const e=new Editor(validateDocument(d));e.select([frame.id]);const before=encodeDocumentBinary(e.authoredDocument)
 try{
  const first=render(e.authoredDocument)
  await dispatchEditorCommand(e,mode==='horizontal'?'flip-vertical':'flip-horizontal')
  expect(e.authoredDocument.nodes[frame.id].layout?.sketchWrapAlignment).toBe(expected)
  const second=render(e.authoredDocument), width=220,height=180
  let diff=0
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const a=(y*width+x)*4,b=mode==='horizontal'?((height-1-y)*width+x)*4:(y*width+width-1-x)*4
   if([0,1,2,3].some(i=>second[a+i]!==first[b+i]))diff++
  }
  console.log('wrap pixel diff',mode,align,diff)
  // Single line, cross reflection only. Space-between single-line behavior
  // is a distribution control and may retain its implicit baseline.
  if(align==='start'||align==='end'||align==='center')expect(diff).toBe(0)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose();interfacePreference.reset()}
})

import { expect,test } from 'vitest'
import { Editor } from './engine'
import { blank,node,defaultLayout,defaultSizing, type GridTrack } from './model'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { encodeDocumentBinary,decodeDocumentBinary } from './kernel/binfmt'
import { validateDocument } from './model'
test.each([ {n:1,fill:false}, {n:2,fill:false}, {n:1,fill:true}, {n:3,fill:false} ])('#6499 $n explicit rows, fillRows=$fill mirror to correct end',async({n,fill})=>{
 interfacePreference.set({uiMode:'figma'})
 const d=blank('Grid row flip');d.schemaVersion=38
 const grid=node('frame',0,0,160,340)
 const authored=[{mode:'fixed',value:120},{mode:'fixed',value:60},{mode:'fixed',value:35}] as GridTrack[]
 grid.layout={...defaultLayout(),mode:'grid',columns:1,fillRows:fill,gridRows:authored.slice(0,n)}
 const children=Array.from({length:3},(_,i)=>{const x=node('rectangle',0,0,60,30+i*5);x.sizing={...defaultSizing(),rowStart:i+1,columnStart:1};return x})
 grid.children=children.map(x=>x.id);d.nodes=Object.fromEntries([grid,...children].map(x=>[x.id,x]));d.pages[0].children=[grid.id]
 const e=new Editor(validateDocument(d));e.select([grid.id])
 const fd=encodeDocumentBinary(e.authoredDocument)
 try{
  await dispatchEditorCommand(e,'flip-vertical')
  const rows=e.authoredDocument.nodes[grid.id].layout?.gridRows
  const expected=Array.from({length:3},(_,i)=>i<n?authored[i]:fill?{mode:'flex' as const,value:1}:{mode:'hug' as const}).reverse()
  expect(rows).toEqual(expected)
  expect(children.map(x=>e.authoredDocument.nodes[x.id].sizing?.rowStart)).toEqual([3,2,1])
  const after=encodeDocumentBinary(e.authoredDocument)
  expect(encodeDocumentBinary(validateDocument(decodeDocumentBinary(after)))).toEqual(after)
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(fd)
  e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{e.dispose();interfacePreference.reset()}
})

import { paint } from './model'
import { VectorEngine } from './generated/design-kernel/design_kernel'
function pixels(d:ReturnType<typeof blank>,height:number){
 const kernel=new VectorEngine()
 try {kernel.load_document(JSON.stringify(d));return kernel.render_rgba(JSON.stringify({pageId:d.pages[0].id,width:160,height,view:{x:0,y:0,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})).slice()}finally{kernel.free()}
}
test('#6499 partial explicit vertical flip matches CPU reflection in tight track envelope',async()=>{
 interfacePreference.set({uiMode:'figma'})
 const d=blank('Grid pixel mirror');d.schemaVersion=38
 const height=120+35+40+2*12+32 // three tracks, gaps and default padding
 const grid=node('frame',0,0,160,height)
 grid.layout={...defaultLayout(),mode:'grid',columns:1,fillRows:false,gridRows:[{mode:'fixed',value:120}]}
 const children=['#ff0000','#0000ff','#00ff00'].map((color,i)=>{const x=node('rectangle',0,0,60,30+i*5);x.fills=[paint(color)];x.sizing={...defaultSizing(),rowStart:i+1,columnStart:1};return x})
 grid.children=children.map(x=>x.id);d.nodes=Object.fromEntries([grid,...children].map(x=>[x.id,x]));d.pages[0].children=[grid.id]
 const e=new Editor(validateDocument(d));e.select([grid.id])
 try{
  const before=pixels(e.authoredDocument,height);console.log('pre rows', e.authoredDocument.nodes[grid.id].layout,children.map(x=>e.state.doc.nodes[x.id].transform))
  await dispatchEditorCommand(e,'flip-vertical')
  const after=pixels(e.authoredDocument,height);console.log('post rows',e.authoredDocument.nodes[grid.id].layout,children.map(x=>e.state.doc.nodes[x.id].transform))
  const bounds=(buf:Uint8Array)=>[[255,0,0],[0,0,255],[0,255,0]].map(color=>{
    let min=height,max=-1,count=0
    for(let y=0;y<height;y++)for(let x=0;x<160;x++){const i=(y*160+x)*4;if(color.every((v,j)=>buf[i+j]===v)&&buf[i+3]===255){min=Math.min(min,y);max=Math.max(max,y);count++}}
    return {min,max,count}
  })
  console.log('CPU colored bands before/after',JSON.stringify(bounds(before)),JSON.stringify(bounds(after)))
  let changed=0
  for(let y=0;y<height;y++)for(let x=0;x<160;x++){const a=(y*160+x)*4,b=((height-1-y)*160+x)*4;if([0,1,2,3].some(i=>after[a+i]!==before[b+i]))changed++}
  console.log('vertical mirrored pixel differences',changed)
  expect(changed).toBe(0)
 }finally{e.dispose();interfacePreference.reset()}
})

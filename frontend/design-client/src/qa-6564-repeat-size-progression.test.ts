import {expect,it,afterEach} from 'vitest'
import {Editor} from './engine'
import {createDesignAutomation} from './automation/core'
import {blank,node} from './model'
import {interfacePreference} from './interface-preference'
import {worldMatrix} from './geometry'
import {encodeDocumentBinary} from './kernel/binfmt'
afterEach(()=>interfacePreference.set({uiMode:'figma'}))
it.each([{sx:2,sy:1},{sx:.5,sy:1.5}])('#6564 repeated duplicate retains size progression $sx × $sy',({sx,sy})=>{
 interfacePreference.set({uiMode:'figma'})
 const doc=blank('Size progression'),frame=node('frame',0,0,500,500),r=node('rectangle',10,20,100,80)
 frame.children=[r.id];doc.nodes[frame.id]=frame;doc.nodes[r.id]=r;doc.pages[0].children=[frame.id]
 const ed=new Editor(doc)
 try{
  ed.select([r.id]);ed.duplicate()
  let id=ed.state.selection[0]
  ed.update([id],{width:100*sx,height:80*sy})
  const before=encodeDocumentBinary(ed.authoredDocument)
  let width=100*sx,height=80*sy,current=worldMatrix(ed.authoredDocument,id)
  for(let i=0;i<3;i++){
   ed.duplicate()
   id=ed.state.selection[0];const copy=ed.authoredDocument.nodes[id]
   width*=sx;height*=sy
   expect(copy.width).toBeCloseTo(width,8);expect(copy.height).toBeCloseTo(height,8)
   const world=worldMatrix(ed.authoredDocument,id)
   expect(world[4]-current[4]).toBeCloseTo(10,8);expect(world[5]-current[5]).toBeCloseTo(10,8)
   current=world
  }
  ed.undo();ed.undo();ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})

it.each(['ui-to-mcp','mcp-to-ui','mcp-only'] as const)('#6564 $s shares source size ratios across Editor and MCP',route=>{
 interfacePreference.set({uiMode:'figma'})
 const doc=blank('MCP size repeat'),frame=node('frame',0,0,500,500),a=node('rectangle',10,20,100,80),b=node('ellipse',130,20,40,60)
 frame.children=[a.id,b.id];for(const n of [frame,a,b])doc.nodes[n.id]=n;doc.pages[0].children=[frame.id]
 const ed=new Editor(doc),api=createDesignAutomation(ed,[],[])
 const duplicateMcp=(ids:string[])=>{
  const res=api.execute({method:'node.duplicate',params:{ids},expectedRevision:ed.state.version,documentId:ed.state.doc.id,session:ed.sessionGeneration})
  expect(res.ok,JSON.stringify(res)).toBe(true)
 }
 try {
  ed.select([a.id,b.id])
  if(route==='ui-to-mcp')ed.duplicate()
  else duplicateMcp([a.id,b.id])
  let ids=ed.state.selection
  expect(ids).toHaveLength(2)
  ed.update([ids[0]],{width:200,height:80});ed.update([ids[1]],{width:20,height:90})
  const before=encodeDocumentBinary(ed.authoredDocument)
  let sizes=[[200,80],[20,90]]
  for(let i=0;i<3;i++){
   if(route==='mcp-only'||(route==='ui-to-mcp'?i%2===0:i%2===1))duplicateMcp(ids)
   else ed.duplicate()
   ids=ed.state.selection
   sizes=[[sizes[0][0]*2,sizes[0][1]],[sizes[1][0]*.5,sizes[1][1]*1.5]]
   expect(ids.map(id=>[ed.authoredDocument.nodes[id].width,ed.authoredDocument.nodes[id].height])).toEqual(sizes)
  }
  ed.undo();ed.undo();ed.undo();expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before)
 }finally{ed.dispose()}
})

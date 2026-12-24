import { expect, test } from 'vitest'
import { blank, node, paint, validateDocument, type DesignDocument } from './model'
import { worldMatrix } from './geometry'
import { selectedFigDocument } from './sketch-selection-export'
import { export_fig_report_json, VectorEngine } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
function pixels(doc:DesignDocument,x:number,y:number){
  const w=new VectorEngine()
  try { w.load_document(JSON.stringify(doc));return w.render_rgba(JSON.stringify({pageId:doc.pages[0].id,width:100,height:100,view:{x:-x,y:-y,zoom:1},transparent:true,grid:false,rasterProfile:'analytic'})) }
  finally { w.free() }
}
test.each(['simple','transitive','nested-direct','nested-transitive'])('#6107 native FIG selection preserves dynamic pattern and dependency graph, case=%s',variant=>{
  const nested=variant==='nested-transitive'||variant==='nested-direct',transitive=variant==='nested-transitive'||variant==='transitive'
  const d=blank('Pattern selection');d.schemaVersion=42
  const a=node('rectangle',20,20,64,64),middle=node('rectangle',95,20,64,64),b=node('rectangle',180,20,100,100),unrelated=node('rectangle',400,20,64,64)
  a.name='Source';middle.name='Intermediate';b.name='Selected pattern';unrelated.name='Unrelated'
  a.fills=[paint('#ff0000')];middle.fills=transitive?[{...paint('#ffffff','pattern'),sourceNodeId:a.id}]:[paint('#ffffff')]
  b.fills=[{...paint('#ffffff','pattern'),sourceNodeId:transitive?middle.id:a.id}]
  d.nodes={[a.id]:a,[middle.id]:middle,[b.id]:b,[unrelated.id]:unrelated}
  d.pages[0].children=[a.id,middle.id,b.id,unrelated.id]
  if(nested){
    const group=node('group',12,6,80,80);group.name='Parent not selected';group.children=[a.id]
    d.nodes[group.id]=group;d.pages[0].children=[group.id,middle.id,b.id,unrelated.id]
  }
  d.reviews=[{id:'source-review',pageId:d.pages[0].id,nodeId:a.id,position:{x:20,y:20},kind:'annotation',resolved:false,messages:[{id:'source-msg',author:'QA',text:'Not selected',createdAt:1}]}]
  // #6114 is an independent main-branch CPU renderer defect for two-level
  // source chains. Validate their archive graph here, not nonexistent pixels.
  validateDocument(d);const sourceJson=JSON.stringify(d),original=transitive?undefined:pixels(d,180,20)
  if(original)expect(original.some((v,i)=>i%4===3&&v>0)).toBe(true)
  const projected=selectedFigDocument(d,[b.id],'Selection')
  validateDocument(projected);expect(projected.pages[0].children).toEqual([b.id]);expect(projected.pages).toHaveLength(2)
  expect(projected.pages[1].children.slice().sort()).toEqual((transitive?[a.id,middle.id]:[a.id]).sort())
  expect(projected.nodes[unrelated.id]).toBeUndefined();expect(projected.reviews).toBeUndefined()
  expect(projected.nodes[a.id].transform).toEqual(worldMatrix(d,a.id))
  if(original)expect(pixels(projected,180,20)).toEqual(original)
  const [bytes,,notes]=export_fig_report_json(JSON.stringify(projected))
  expect(notes).toEqual([])
  const reopen=validateDocument(importFig(bytes).document)
  expect(reopen.pages).toHaveLength(2);expect(reopen.pages[0].children).toHaveLength(1)
  const byName=(name:string)=>Object.values(reopen.nodes).find(n=>n.name===name)!
  expect(byName('Selected pattern').fills[0].sourceNodeId).toBe(byName(transitive?'Intermediate':'Source').id)
  if(transitive)expect(byName('Intermediate').fills[0].sourceNodeId).toBe(byName('Source').id)
  if(original)expect(pixels(reopen,180,20)).toEqual(original);expect(JSON.stringify(d)).toBe(sourceJson)
})
test('#6107 pattern source already selected does not add an auxiliary page',()=>{
  const d=blank();d.schemaVersion=42
  const a=node('rectangle'),b=node('rectangle',200,20,100,100)
  b.fills=[{...paint('#ffffff','pattern'),sourceNodeId:a.id}];d.nodes={[a.id]:a,[b.id]:b};d.pages[0].children=[a.id,b.id]
  const selected=selectedFigDocument(d,[a.id,b.id],'Both')
  expect(selected.pages).toHaveLength(1);expect(selected.pages[0].children).toEqual([a.id,b.id]);expect(export_fig_report_json(JSON.stringify(selected))[0].length).toBeGreaterThan(0)
})
test('#6107 an ancestor pattern dependency explicitly refuses to expand the user selection',()=>{
  const d=blank();d.schemaVersion=42
  const a=node('group'),b=node('rectangle',200,20,100,100)
  b.fills=[{...paint('#ffffff','pattern'),sourceNodeId:a.id}];a.children=[b.id];d.nodes={[a.id]:a,[b.id]:b};d.pages[0].children=[a.id]
  validateDocument(d);expect(()=>selectedFigDocument(d,[b.id],'Invalid source')).toThrow(/无法独立导出的包含关系/)
})

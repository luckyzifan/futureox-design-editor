import {expect,test} from 'vitest'
import {node,type CurveCommand} from './model'
import {resizedNode} from './selection-properties'
import {sourceNodeEdit} from './source-scene-patch'
test('large unchanged paths stay out of placement updates; proven scale is sent as an operation',()=>{
  const shape=node('vector',0,0,20000,100)
  const fill:CurveCommand[]=[{move:[0,0]},...Array.from({length:12000},(_,i)=>({line:[i+0.123456789012345,20] as [number,number]})),{line:[0,0]},'close']
  shape.vectorGeometry={fillRule:'nonzero',fill}
  const moved={...shape,transform:[1,0,0,1,15,18] as typeof shape.transform}
  expect(sourceNodeEdit(shape,moved)).toEqual({patch:{transform:moved.transform}})
  const resized={...shape,...resizedNode(shape,[2,0,0,1,0,0])}
  const update=sourceNodeEdit(shape,resized)!
  expect(update).toEqual({patch:{width:40000},geometryScale:[2,1]})
  expect(JSON.stringify(update).length).toBeLessThan(100)
  const changed=structuredClone(shape);(changed.vectorGeometry!.fill[1] as {line:number[]}).line[0]+=0.25
  expect(sourceNodeEdit(shape,changed)?.geometryScale).toBeUndefined()
  expect(sourceNodeEdit(shape,changed)?.patch.vectorGeometry).toEqual(changed.vectorGeometry)
})
test('source saves keep Boolean operands authoritative across derived geometry changes',()=>{
 const shape=node('vector',0,0,40,40);shape.booleanOperation='union';shape.children=['a','b']
 const first={fillRule:'evenodd' as const,fill:[{move:[0,0] as [number,number]},{line:[40,0] as [number,number]},{line:[0,40] as [number,number]},'close' as const]}
 shape.vectorGeometry=first
 const changed={...shape,vectorGeometry:{...first,fill:[{move:[0,0] as [number,number]},{line:[50,0] as [number,number]},{line:[0,40] as [number,number]},'close' as const]}}
 expect(sourceNodeEdit(shape,changed)).toBeNull()
 expect(sourceNodeEdit(shape,{...changed,opacity:.5})).toEqual({patch:{opacity:.5}})
 const detached={...changed,booleanOperation:undefined,children:[]}
 expect(sourceNodeEdit(shape,detached)?.patch.vectorGeometry).toBeDefined()
})

test('only the active source page swatch and node edits can share a metadata transaction',async()=>{
  const {sourceSceneEdits}=await import('./source-scene-patch')
  const {setSketchPageColor}=await import('./sketch-page-color')
  const {blank}=await import('./model')
  const before=blank('Source'), rect=node('rectangle')
  before.nodes[rect.id]=rect
  before.pages[0].children.push(rect.id)
  const after=structuredClone(before), pageId=before.pages[0].id
  after.nodes[rect.id].name='Changed'
  setSketchPageColor(after,pageId,{enabled:true,color:'#123456'})
  expect(sourceSceneEdits(before,after)).toEqual({
    pageColor:{pageId,background:'#123456',value:{enabled:true,color:'#123456'}},
    nodes:{[rect.id]:{patch:{name:'Changed'}}},
  })
  setSketchPageColor(after,pageId,{enabled:false,color:'#123456'})
  expect(sourceSceneEdits(before,after)).toMatchObject({pageColor:{value:{enabled:false,color:'#123456'}}})
  expect(sourceSceneEdits(after,before)).toMatchObject({pageColor:{value:null}})
  after.pages[0].name='unauthorized'
  expect(()=>sourceSceneEdits(before,after)).toThrow()
})

test('a source swap sends the actual symbol link without inserting or deleting generated children',async()=>{
  const {matchingVariantFixture,variantId:id}=await import('../scripts/ghent-variant-fixture')
  const {import_sketch_json}=await import('./generated/design-kernel/design_kernel')
  const {sourceSceneEdits}=await import('./source-scene-patch')
  const {Editor}=await import('./engine')
  const doc=JSON.parse(import_sketch_json(matchingVariantFixture())).document
  doc.rasterProfile='analytic'
  const editor=new Editor(doc)
  try{
    const old=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).toBe('committed')
    const next=editor.authoredDocument, view=next.nodes[id(8)]
    expect(view.children).toHaveLength(1)
    expect(view.children[0]).not.toBe(old.nodes[id(8)].children[0])
    expect(sourceSceneEdits(old,next)).toEqual({[id(8)]:{patch:{instance:view.instance}}})
    expect(sourceSceneEdits(next,old)).toEqual({[id(8)]:{patch:{instance:old.nodes[id(8)].instance}}})
    const broken=structuredClone(next)
    delete broken.nodes[view.children[0]].instanceOrigin
    expect(()=>sourceSceneEdits(old,broken)).toThrow()
    const added=structuredClone(next), real=node('rectangle')
    added.nodes[real.id]=real
    added.pages[0].children.push(real.id)
    expect(()=>sourceSceneEdits(old,added)).toThrow()
    const customized=structuredClone(next)
    customized.nodes[id(8)].instance!.overrides.$root={name:'Other'}
    expect(()=>sourceSceneEdits(old,customized)).toThrow()
  }finally{editor.dispose()}
})

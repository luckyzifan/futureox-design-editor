import {expect,test} from 'vitest'
import {blank,node,type CurveCommand} from './model'
import {resizedNode} from './selection-properties'
import {sourceNodeEdit} from './source-scene-patch'
import { sourceSubtreeEdits } from './source-scene-patch'
import { duplicateGraph } from './duplicate-graph'
import { setSketchNodeBinding } from './sketch-node-bindings'

test('a copied layer carries only its native export bindings in the source edit', () => {
  const before = blank('Source')
  const root = node('group'), bitmap = node('rectangle')
  bitmap.exportSettings = [{ id: 'preset', format: 'png', scale: 0, suffix: '-wide' }]
  const fields = JSON.stringify([{ index: 0, fields: { visibleScaleType: 1, absoluteSize: 96 } }])
  setSketchNodeBinding(before, bitmap, 'sketchExportFormatFields', fields)
  setSketchNodeBinding(before, bitmap, 'sketchTrimTransparentPixels', 'true')
  setSketchNodeBinding(before, bitmap, 'sketchUserDescription', 'Source-only note')
  before.nodes[root.id] = root
  before.nodes[bitmap.id] = bitmap
  root.children = [bitmap.id]
  before.pages[0].children = [root.id]
  const after = structuredClone(before)
  const [copy] = duplicateGraph(after, {
    nodes: { [bitmap.id]: bitmap }, roots: [bitmap.id], document: before,
  }).roots
  expect(sourceSubtreeEdits(before, after, root.id)).toMatchObject({
    subtree: { [copy]: { exportSettings: bitmap.exportSettings } },
    copiedExportMetadata: { [copy]: {
      sketchExportFormatFields: fields,
      sketchTrimTransparentPixels: 'true',
    } },
  })
  setSketchNodeBinding(after, after.nodes[copy], 'sketchUserDescription', 'Unrelated metadata')
  expect(() => sourceSubtreeEdits(before, after, root.id)).toThrow()
})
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

test('source family replacement remaps only a complete, unique set of equal-valued overrides',async()=>{
  const {matchingOverrideFixture,variantId:id}=await import('../scripts/ghent-variant-fixture')
  const {import_sketch_json}=await import('./generated/design-kernel/design_kernel')
  const {sourceSceneEdits}=await import('./source-scene-patch')
  const {Editor}=await import('./engine')
  const {interfacePreference}=await import('./interface-preference')
  const doc=JSON.parse(import_sketch_json(matchingOverrideFixture())).document
  doc.rasterProfile='analytic'
  interfacePreference.set({uiMode:'sketch'})
  const editor=new Editor(doc)
  try{
    const before=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).toBe('committed')
    const next=editor.authoredDocument
    expect(next.nodes[id(8)].instance!.overrides).toEqual({[id(65)]:{text:'Ada'},[id(72)]:{visible:false}})
    const [host]=next.nodes[id(8)].children
    const [label,marker]=next.nodes[host].children
    expect(next.nodes[label].text).toBe('Ada')
    expect(next.nodes[marker].visible).toBe(false)
    expect(sourceSceneEdits(before,next)).toEqual({[id(8)]:{patch:{instance:next.nodes[id(8)].instance}}})
    expect(sourceSceneEdits(next,before)).toEqual({[id(8)]:{patch:{instance:before.nodes[id(8)].instance}}})
    const forged=structuredClone(next)
    forged.nodes[id(8)].instance!.overrides[id(65)].text='altered'
    expect(()=>sourceSceneEdits(before,forged)).toThrow()
    editor.undo()
    editor.change('Duplicate label',doc=>{
      doc.nodes[id(83)]={...doc.nodes[id(65)],id:id(83),componentKey:id(83)}
      doc.nodes[id(64)].children.push(id(83))
    })
    const ambiguous=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).not.toBe('committed')
    expect(editor.authoredDocument).toBe(ambiguous)
    editor.undo()
    editor.change('Different path',doc=>{doc.nodes[id(64)].name='Another group'})
    expect(editor.swapInstance(id(8),id(92)).status).not.toBe('committed')
  }finally{editor.dispose();interfacePreference.reset()}
})

test('a local nested symbol replacement carries its own label across two sets and back',async()=>{
  const {matchingOverrideFixture,variantId:id}=await import('../scripts/ghent-variant-fixture')
  const {import_sketch_json}=await import('./generated/design-kernel/design_kernel')
  const {sourceSceneEdits}=await import('./source-scene-patch')
  const {Editor}=await import('./engine')
  const {interfacePreference}=await import('./interface-preference')
  const document=JSON.parse(import_sketch_json(matchingOverrideFixture(true))).document
  document.rasterProfile='analytic'
  const editor=new Editor(document)
  interfacePreference.set({uiMode:'sketch'})
  try {
    const before=editor.authoredDocument
    expect(editor.swapInstance(id(8),id(92)).status).toBe('committed')
    const after=editor.authoredDocument
    const overrides=after.nodes[id(8)].instance!.overrides
    expect(overrides[id(77)]).toEqual({swapComponent:id(170)})
    expect(overrides[id(77)+'/'+id(172)]).toEqual({text:'Tag'})
    expect(Object.values(after.nodes).find(n=>n.instanceOrigin?.owner===id(8)&&n.instanceOrigin.source===id(172))?.text).toBe('Tag')
    expect(sourceSceneEdits(before,after)).toEqual({[id(8)]:{patch:{instance:after.nodes[id(8)].instance}}})
    editor.undo()
    expect(editor.authoredDocument).toEqual(before)
    expect(sourceSceneEdits(after,before)).toEqual({[id(8)]:{patch:{instance:before.nodes[id(8)].instance}}})
  }finally{editor.dispose();interfacePreference.reset()}
})

test('a complete source root emits insert and delete deltas without page metadata', () => {
  const root = node('group', 0, 0)
  const old = node('rectangle', 0, 0)
  const added = node('rectangle', 10, 10)
  root.children = [old.id]
  const before = blank('artboard')
  before.pages[0].children = [root.id]
  before.nodes[root.id] = root
  before.nodes[old.id] = old
  const nextRoot = { ...root, children: [added.id] }
  const after = { ...before, nodes: { [root.id]: nextRoot, [added.id]: added } }
  expect(sourceSubtreeEdits(before, after, root.id)).toEqual({
    subtree: { [old.id]: null, [added.id]: added },
    nodePatches: { [root.id]: { set: { children: [added.id] } } },
  })
  expect(sourceSubtreeEdits(before, after, old.id)).toBeUndefined()
})

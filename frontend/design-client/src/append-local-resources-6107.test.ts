import {expect,test} from 'vitest'
import {blank,node,validateDocument} from './model'
import {Editor} from './engine'
import {emptySystem} from './design-system'
import {appendDocument} from './append-document'
import {parseDocumentJson} from './document-compact-json'
import {forma_encode_json,forma_decode_json} from './generated/design-kernel/design_kernel'
function source(bound:boolean){
 const doc=blank('Custom local tools');doc.schemaVersion=40
 const text=node('text',10,10,80,20);text.text='One'
 doc.nodes[text.id]=text;doc.pages[0].children=[text.id]
 doc.designSystem={...emptySystem(),sketchDatasets:{names:{id:'names',name:'Names',kind:'text',items:['One','Two','Three']}},annotationCategories:[{id:'custom',label:'Custom',color:'#ff0000'}],motionTextStyles:{bounce:{name:'Bounce',effects:[{property:'y',unit:'character',amount:12,durationMs:200,staggerMs:10,reverse:false,exit:false,easing:{kind:'linear'}}]}}}
 if(bound)text.sketchData={datasetId:'names',cursor:0,order:'sequential'}
 doc.reviews=[{id:'review-source',pageId:doc.pages[0].id,nodeId:text.id,position:{x:12,y:15},kind:'annotation',resolved:false,category:{id:'custom',label:'Custom',color:'#ff0000'},messages:[{id:'m1',author:'QA',text:'Annotation',createdAt:1}]}]
 validateDocument(doc)
 const fd=forma_encode_json(JSON.stringify(doc));const re=validateDocument(parseDocumentJson(forma_decode_json(fd)))
 expect(re.designSystem?.sketchDatasets?.names).toEqual(doc.designSystem.sketchDatasets!.names)
 expect(re.designSystem?.annotationCategories).toEqual(doc.designSystem.annotationCategories)
 expect(re.designSystem?.motionTextStyles).toEqual(doc.designSystem.motionTextStyles)
 return re
}
test.each([false,true])('#6107 actual FD append retains local resources bound=%s',bound=>{
 const src=source(bound),target=blank('Target')
 const groups=appendDocument(target,src,target.pages[0].id)
 validateDocument(target);expect(target.schemaVersion).toBe(40);expect(groups).toHaveLength(1);expect(target.designSystem?.annotationCategories).toEqual(src.designSystem?.annotationCategories);expect(target.designSystem?.motionTextStyles).toEqual(src.designSystem?.motionTextStyles)
 if(bound)expect(Object.values(target.designSystem?.sketchDatasets??{})).toContainEqual(src.designSystem?.sketchDatasets?.names)
})

test('#6107 append isolates conflicting catalogs, remaps reviews, keeps newer schema and does not duplicate reusable styles',()=>{
  const src=source(true),target=blank('Target');target.schemaVersion=43
  const anchor=node('rectangle',0,0,20,20);target.nodes[anchor.id]=anchor;target.pages[0].children=[anchor.id]
  target.designSystem={...emptySystem(),sketchDatasets:{names:{id:'names',name:'Other names',kind:'text',items:['Existing']}},annotationCategories:[{id:'custom',label:'Other',color:'#0000ff'}],motionTextStyles:{bounce:{name:'Other motion',effects:[{property:'opacity',unit:'character',amount:0,durationMs:100,staggerMs:0,reverse:false,exit:false,easing:{kind:'linear'}}]}}}
  validateDocument(target)
  const editor=new Editor(target),sourceBefore=JSON.stringify(src)
  try {
    const before=editor.authoredDocument,groups=editor.appendDocument(src),after=editor.authoredDocument
    expect(after.schemaVersion).toBe(43);validateDocument(after)
    const layer=after.nodes[after.nodes[groups[0]].children[0]],newDataset=layer.sketchData!.datasetId
    expect(newDataset).not.toBe('names');expect(after.designSystem?.sketchDatasets?.names?.items).toEqual(['Existing'])
    expect(after.designSystem?.sketchDatasets?.[newDataset]?.items).toEqual(['One','Two','Three'])
    const cat=after.designSystem!.annotationCategories!.find(c=>c.label==='Custom')!;expect(cat.id).not.toBe('custom')
    expect(after.reviews?.[0]).toMatchObject({nodeId:layer.id,category:cat});expect(after.designSystem?.annotationCategories).toHaveLength(2)
    expect(Object.values(after.designSystem!.motionTextStyles!)).toContainEqual(src.designSystem?.motionTextStyles?.bounce)
    expect(Object.values(after.designSystem!.motionTextStyles!)).toHaveLength(2)
    editor.undo();expect(editor.authoredDocument).toEqual(before)
    editor.redo();expect(editor.authoredDocument).toEqual(after)
    editor.appendDocument(src);expect(editor.authoredDocument.designSystem?.annotationCategories).toHaveLength(2)
    expect(Object.values(editor.authoredDocument.designSystem!.motionTextStyles!)).toHaveLength(2)
    expect(editor.authoredDocument.reviews?.every(r=>typeof r.category==='object'&&r.category.id===cat.id)).toBe(true)
    expect(JSON.stringify(src)).toBe(sourceBefore)
    const re=validateDocument(parseDocumentJson(forma_decode_json(forma_encode_json(JSON.stringify(editor.authoredDocument)))))
    expect(re.designSystem?.annotationCategories).toEqual(editor.authoredDocument.designSystem?.annotationCategories)
    expect(re.designSystem?.motionTextStyles).toEqual(editor.authoredDocument.designSystem?.motionTextStyles)
  }finally{editor.dispose()}
})
test('#6107 catalog capacity preflight leaves target unchanged',()=>{
  const src=source(false),target=blank('Capacity');target.schemaVersion=40
  target.designSystem={...emptySystem(),annotationCategories:Array.from({length:200},(_,i)=>({id:'c'+i,label:'Label '+i,color:'#000000'}))}
  const before=JSON.stringify(target)
  expect(()=>appendDocument(target,src,target.pages[0].id)).toThrow(/标注分类数量超限/)
  expect(JSON.stringify(target)).toBe(before)
})
test('#6107 motion style capacity is checked before any document mutation',()=>{
  const src=source(false),target=blank('Motion capacity');target.schemaVersion=40
  target.designSystem={...emptySystem(),motionTextStyles:Object.fromEntries(Array.from({length:64},(_,i)=>['s'+i,{...src.designSystem!.motionTextStyles!.bounce,name:'Style '+i}]))}
  validateDocument(target);const before=JSON.stringify(target)
  expect(()=>appendDocument(target,src,target.pages[0].id)).toThrow(/文字动画样式数量超限/)
  expect(JSON.stringify(target)).toBe(before)
})

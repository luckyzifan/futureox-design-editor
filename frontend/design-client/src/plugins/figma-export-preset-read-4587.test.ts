import {strToU8,zipSync} from 'fflate'
import {expect,it} from 'vitest'
import {Editor} from '../engine'
import {blank,node,validateDocument} from '../model'
import {readLayerExportOptions,setLayerExportOptions} from '../export-metadata'
import {decodeDocumentBinary,encodeDocumentBinary} from '../kernel/binfmt'
import {openPlugin,pluginBundleFromZip} from './rich-host'
const bundle=pluginBundleFromZip(zipSync({
 'manifest.json':strToU8(JSON.stringify({name:'Export Read Probe',id:'qa.export.read.independent',api:'1.0.0',main:'code.js',editorType:['figma']})),
 'code.js': strToU8('figma.closePlugin(JSON.stringify(figma.currentPage.children.map(n => n.exportSettings)))'),
}))
async function read(e:Editor){
 const p=await openPlugin(e,bundle)
 try{return JSON.parse(p.closeMessage)}finally{p.close()}
}
const pairs=[false,true].flatMap(contentsOnly=>[false,true].map(useAbsoluteBounds=>[contentsOnly,useAbsoluteBounds] as const))
it.each(pairs)('ExportRead contentsOnly=%s useAbsoluteBounds=%s',async(contentsOnly,useAbsoluteBounds)=>{
 const d=blank('Export geometry independent options'), n=node('text',10,12,130,48), neighbor=node('rectangle',46,14,20,20)
 d.nodes[n.id]=n;d.nodes[neighbor.id]=neighbor;d.pages[0].children=[n.id,neighbor.id]
 const e=new Editor(d), initial=encodeDocumentBinary(e.authoredDocument)
 try {
  e.updateProperties([n.id],(target,doc)=>{
   target.exportSettings=[{id:'export-png',format:'png',suffix:'@1x',scale:1,...(useAbsoluteBounds?{includeBoundingBox:true}:{})}]
   setLayerExportOptions(doc,target,0,{contentsOnly,useAbsoluteBounds})
  },'Layer export options (product editor transaction)')
  const bytes=encodeDocumentBinary(e.authoredDocument)
  const cold=new Editor(validateDocument(decodeDocumentBinary(bytes)))
  try{
   for(const cur of [e,cold]){
    expect(readLayerExportOptions(cur.authoredDocument,cur.authoredDocument.nodes[n.id],0)).toMatchObject({contentsOnly,useAbsoluteBounds})
    const [guest,unmarked]=await read(cur);expect(unmarked).toEqual([])
    expect(guest).toHaveLength(1)
    expect(guest[0]).toMatchObject({format:'PNG',suffix:'@1x',constraint:{type:'SCALE',value:1}})
    expect(guest[0].contentsOnly).toBe(contentsOnly)
    expect(guest[0].useAbsoluteBounds).toBe(useAbsoluteBounds)
    expect(encodeDocumentBinary(cur.authoredDocument)).toEqual(bytes)
   }
  }finally{cold.dispose()}
  e.undo()
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(initial)
  expect(await read(e)).toEqual([[],[]])
 }finally{e.dispose()}
},20000)

it('preserves original indexes when omitting local-only formats and keeps legacy bounding boxes separate', async()=>{
 const d=blank('Older export rows'), n=node('rectangle', 0,0,16,32)
 d.schemaVersion=10
 n.exportSettings=[
  {id:'skip',format:'webp',scale:1,suffix:'-local'},
  {id:'old',format:'png',scale:0.75,suffix:'-old',includeBoundingBox:true},
  {id:'new',format:'jpeg',scale:1.5,suffix:'-new'},
 ]
 d.nodes[n.id]=n;d.pages[0].children=[n.id]
 setLayerExportOptions(d,n,0,{contentsOnly:false,useAbsoluteBounds:true})
 setLayerExportOptions(d,n,2,{contentsOnly:false})
 const e=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(d))))
 try {
  expect(await read(e)).toEqual([[
   {format:'PNG',suffix:'-old',colorProfile:'DOCUMENT',constraint:{type:'SCALE',value:0.75},contentsOnly:true,useAbsoluteBounds:true},
   {format:'JPG',suffix:'-new',colorProfile:'DOCUMENT',constraint:{type:'SCALE',value:1.5},contentsOnly:false,useAbsoluteBounds:false},
  ]])
  expect(e.canUndo).toBe(false)
 }finally{e.dispose()}
})

import { expect,it } from 'vitest'
import { Editor } from '../../engine'
import { blank, validateDocument } from '../../model'
import { encodeDocumentBinary,decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const guest=(main:string)=>({manifest:parsePluginManifest({name:'Auto grid contract',id:'qa.local.auto-grid',api:'1.0.0',main:'code.js',editorType:['figma']}),main,ui:null})
const scenarios=['COLUMNS','ROWS'] as const
it.each(scenarios)('documented Auto %s survives binding, resize, and cold FD',async pattern=>{
 const current=new Editor(blank('grid contract'))
 let revived:Editor|undefined
 try{
  const run=await openPlugin(current,guest(`
   const style=figma.createGridStyle()
   style.layoutGrids=[{pattern:${JSON.stringify(pattern)},alignment:'MIN',gutterSize:16,sectionSize:24,count:Infinity,offset:8}]
   const frame=figma.createFrame();frame.resize(120,100);frame.gridStyleId=style.id;frame.resize(240,200)
   figma.closePlugin(JSON.stringify({style:style.id,frame:frame.id,styleAuto: style.layoutGrids[0].count===Infinity,frameAuto: frame.layoutGrids[0].count===Infinity}))
  `))
  const live=JSON.parse(run.closeMessage!);run.close()
  expect(live).toMatchObject({styleAuto:true,frameAuto:true})
  expect(current.authoredDocument.nodes[live.frame].styleRefs?.layoutGrids).toBe(live.style)
  expect(current.authoredDocument.designSystem?.styles[live.style].value).toEqual([expect.objectContaining({count:0})])
  revived=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(current.authoredDocument))))
  const reader=await openPlugin(revived,guest(`
   const f=figma.getNodeById(${JSON.stringify(live.frame)})
   const s=figma.getStyleById(${JSON.stringify(live.style)})
   figma.closePlugin(JSON.stringify({styleAuto:s.layoutGrids[0].count===Infinity,frameAuto:f.layoutGrids[0].count===Infinity}))
  `))
  expect(JSON.parse(reader.closeMessage!)).toEqual({styleAuto:true,frameAuto:true});reader.close()
 }finally{revived?.dispose();current.dispose()}
})
it.each(scenarios)('finite %s and invalid null/negative/oversize are stable',async pattern=>{
 const current=new Editor(blank('grid control'))
 try{
  const run=await openPlugin(current,guest(`
   const style=figma.createGridStyle()
   const grid={pattern:${JSON.stringify(pattern)},alignment:'MIN',gutterSize:16,sectionSize:24,count:8,offset:8}
   style.layoutGrids=[grid]
   const rejected=[]
   for(const count of [null,-1,65,-Infinity,NaN]){
    try{style.layoutGrids=[{...grid,count}];rejected.push(false)}catch{rejected.push(true)}
   }
   const f=figma.createFrame();f.gridStyleId=style.id
   const uniform=figma.createGridStyle();uniform.layoutGrids=[{pattern:'GRID',sectionSize:10}]
   let uniformAutoRejected=false
   try{uniform.layoutGrids=[{pattern:'GRID',sectionSize:30,count:Infinity}]}catch{uniformAutoRejected=true}
   figma.closePlugin(JSON.stringify({rejected,style:style.layoutGrids[0].count,frame:f.layoutGrids[0].count,uniform:uniform.layoutGrids[0].sectionSize,uniformAutoRejected}))
  `))
  expect(JSON.parse(run.closeMessage!)).toEqual({rejected:[true,true,true,true,true],style:8,frame:8,uniform:10,uniformAutoRejected:true})
  run.close()
 }finally{current.dispose()}
})

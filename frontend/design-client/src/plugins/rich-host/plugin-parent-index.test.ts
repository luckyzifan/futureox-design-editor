import { expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node, validateDocument } from '../../model'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const manifest=parsePluginManifest({name:'Parent reparent regression',id:'qa.parent.reparent',api:'1.0.0',main:'code.js',editorType:['figma']})
const snapshot=`
  function snapshot(phase){
    const n=figma.getNodeById('ab41f1b6-b2ee-4fa8-8011-000000000003')
    const b=n.absoluteBoundingBox
    figma.ui.postMessage({phase,parent:n.parent.id,box:[b.x,b.y,b.width,b.height]})
  }
`
it('reports reparenting in a staged turn, cold reads it, and restores old topology after Undo', async()=>{
 const d=blank('Parent round trip')
 const a=Object.assign(node('frame',5,12,180,100),{id:'ab41f1b6-b2ee-4fa8-8011-000000000001'})
 const b=Object.assign(node('frame',90,122,120,80),{id:'ab41f1b6-b2ee-4fa8-8011-000000000002'})
 const c=Object.assign(node('rectangle',7,8,14,11),{id:'ab41f1b6-b2ee-4fa8-8011-000000000003'})
 a.children=[c.id];d.pages[0].children=[a.id,b.id]
 for(const v of [a,b,c])d.nodes[v.id]=v
 const e=new Editor(d),before=encodeDocumentBinary(e.authoredDocument),results:unknown[]=[]
 async function run(ed:Editor,main:string){
  const r=await openPlugin(ed,{manifest,ui:null,main:snapshot+main},{onPostMessage:m=>results.push(m)})
  r.close()
 }
 try{
  await run(e,`
    snapshot('before')
    figma.getNodeById('ab41f1b6-b2ee-4fa8-8011-000000000002').appendChild(figma.getNodeById('ab41f1b6-b2ee-4fa8-8011-000000000003'))
    snapshot('staged')
    figma.closePlugin()
  `)
  expect(e.authoredDocument.nodes['ab41f1b6-b2ee-4fa8-8011-000000000002'].children).toEqual(['ab41f1b6-b2ee-4fa8-8011-000000000003'])
  expect(e.canUndo).toBe(true)
  const cold=new Editor(validateDocument(decodeDocumentBinary(encodeDocumentBinary(e.authoredDocument))))
  try{await run(cold,"snapshot('cold');figma.closePlugin()")}finally{cold.dispose()}
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  await run(e,"snapshot('undone');figma.closePlugin()")
  expect(results).toEqual([
    {phase:'before',parent:'ab41f1b6-b2ee-4fa8-8011-000000000001',box:[12,20,14,11]},
    {phase:'staged',parent:'ab41f1b6-b2ee-4fa8-8011-000000000002',box:[97,130,14,11]},
    {phase:'cold',parent:'ab41f1b6-b2ee-4fa8-8011-000000000002',box:[97,130,14,11]},
    {phase:'undone',parent:'ab41f1b6-b2ee-4fa8-8011-000000000001',box:[12,20,14,11]},
  ])
 }finally{e.dispose()}
},17000)

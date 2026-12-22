import { expect,it } from 'vitest'
import { Editor } from '../../engine'
import { blank, validateDocument } from '../../model'
import { encodeDocumentBinary, decodeDocumentBinary } from '../../kernel/binfmt'
import { openPlugin, parsePluginManifest } from './index'

const guest=(main:string,dev=false)=>({manifest:parsePluginManifest({name:'Generated child clone',id:'qa.local.generated-child-clone',api:'1.0.0',main:'code.js',editorType:dev?['dev']:['figma'],...(dev?{capabilities:['inspect']}: {})}),main,ui:null})
const run=async(e:Editor,code:string,dev=false)=>{const r=await openPlugin(e,guest(code,dev),dev?{mode:'inspect'}:{});try{return JSON.parse(r.closeMessage!)}finally{r.close()}}
const close=(value:string)=>`figma.closePlugin(JSON.stringify(${value}))`
const prep=async(e:Editor, kind:'rectangle'|'frame'|'instance')=>run(e,`
 const master=figma.createComponent();master.name='Master';master.resize(120,100)
 let child
 if ('${kind}'==='instance'){
   const nested=figma.createComponent();nested.name='Nested';nested.resize(30,20)
   const label=figma.createRectangle();label.name='Inner';label.resize(12,8);nested.appendChild(label);label.x=1;label.y=2
   child=nested.createInstance();child.name='Nested instance'
 }else if ('${kind}'==='frame'){
   child=figma.createFrame();child.resize(50,40);child.name='Child frame'
   const label=figma.createRectangle();label.name='Inner';label.resize(12,8);child.appendChild(label);label.x=1;label.y=2
 }else{child=figma.createRectangle();child.name='Child rectangle';child.resize(30,20)}
 master.appendChild(child);child.x=7;child.y=9
 const inst=master.createInstance();inst.x=210;inst.y=130;inst.rotation=20
 figma.currentPage.selection=[inst]
 ${close('{master:master.id,child:child.id,inst:inst.id,page:figma.currentPage.id}')}
`)
const snapshot=(id:string)=>`const n=figma.getNodeById(${JSON.stringify(id)}); `
it.each(['rectangle','frame','instance'] as const)('clones a generated %s without changing its source instance and survives FD reopen',async kind=>{
 const e=new Editor(blank('generated child clone'));let reopened:Editor|undefined
 try{
  const ids=await prep(e,kind)
  const before=await run(e,snapshot(ids.inst)+`const child=n.children[0];const target=child.type==='RECTANGLE'?child:child.children[0];target.fills=[{type:'SOLID',color:{r:0.1,g:0.7,b:0.3}}];${close('{id:child.id,local:[child.x,child.y],nested:target.id}')}`)
  const authoredBefore=encodeDocumentBinary(e.authoredDocument),masterBefore=structuredClone(e.authoredDocument.nodes[ids.master]),ownerBefore=structuredClone(e.authoredDocument.nodes[ids.inst])
  const out=await run(e,snapshot(ids.inst)+`const child=n.children[0],copy=child.clone();const target=copy.type==='RECTANGLE'?copy:copy.children[0];${close('{id:copy.id,type:copy.type,name:copy.name,parent:copy.parent.id,local:[copy.x,copy.y],source:child.id,sourceChildren:n.children.map(c=>c.id),targetColor:target.fills[0].color,selection:figma.currentPage.selection.map(c=>c.id),main:copy.type==="INSTANCE"?copy.mainComponent.id:null}')}`)
  expect(out.id).not.toBe(before.id);expect(out.parent).toBe(ids.page);expect(out.local).toEqual(before.local);expect(out.source).toBe(before.id)
  expect(out.selection).toEqual([ids.inst]);expect(out.sourceChildren).toEqual([before.id]);expect(out.targetColor).toMatchObject({r:expect.closeTo(0.1,1),g:expect.closeTo(0.7,1),b:expect.closeTo(0.3,1)})
  expect(e.authoredDocument.nodes[ids.master]).toEqual(masterBefore);expect(e.authoredDocument.nodes[ids.inst]).toEqual(ownerBefore)
  expect(e.authoredDocument.nodes[out.id].instanceOrigin).toBeUndefined()
  if(kind==='instance')expect(e.authoredDocument.nodes[out.id].instance?.componentId).toBe(out.main)
  else expect(e.authoredDocument.nodes[out.id].instance).toBeUndefined()
  const after=encodeDocumentBinary(e.authoredDocument)
  reopened=new Editor(validateDocument(decodeDocumentBinary(after)))
  const cold=await run(reopened,snapshot(out.id)+`const target=n.type==='RECTANGLE'?n:n.children[0];${close('{parent:n.parent.id,type:n.type,local:[n.x,n.y],targetColor:target.fills[0].color}')}`)
  expect(cold).toEqual({parent:ids.page,type:out.type,local:out.local,targetColor:out.targetColor})
  e.undo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(authoredBefore);e.redo();expect(encodeDocumentBinary(e.authoredDocument)).toEqual(after)
 }finally{reopened?.dispose();e.dispose()}
})
it('instance structural edits and Dev clone remain blocked; failed turn is unchanged',async()=>{
 const e=new Editor(blank('generated child restrictions'))
 try{
  const ids=await prep(e,'rectangle'),before=encodeDocumentBinary(e.authoredDocument)
  const dev=await run(e,snapshot(ids.inst)+`let result='allowed';try{n.children[0].clone()}catch(e){result=String(e)}${close('result')}`,true)
  expect(dev).toContain('permission_denied');expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
  await expect(run(e,snapshot(ids.inst)+`n.appendChild(figma.createRectangle());figma.closePlugin()`)).rejects.toThrow()
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{e.dispose()}
})
it('a lifted ordinary copy remains independently editable after switching pages',async()=>{
 const e=new Editor(blank('copy isolation'))
 try{
  const ids=await prep(e,'rectangle')
  const original=await run(e,snapshot(ids.inst)+`const c=n.children[0];c.fills=[{type:'SOLID',color:{r:0.1,g:0.7,b:0.3}}];${close('{id:c.id,color:c.fills[0].color}')}`)
  const result=await run(e,`const other=figma.createPage();figma.currentPage=other;const source=figma.getNodeById(${JSON.stringify(original.id)}),copy=source.clone();copy.fills=[{type:'SOLID',color:{r:0.9,g:0.1,b:0.2}}];${close('{id:copy.id,page:other.id,parent:copy.parent.id,copy:copy.fills[0].color,source:source.fills[0].color,local:[copy.x,copy.y]}')}`)
  expect(result.parent).toBe(result.page);expect(result.source).toEqual(original.color)
  expect(result.copy).toMatchObject({r:expect.closeTo(0.9,1),g:expect.closeTo(0.1,1),b:expect.closeTo(0.2,1)})
  expect(result.local).toEqual([7,9])
  expect(e.authoredDocument.pages.find(p=>p.id===ids.page)?.children).toContain(ids.inst)
  expect(e.authoredDocument.pages.find(p=>p.id===result.page)?.children).toEqual([result.id])
  expect(e.authoredDocument.nodes[result.id].instanceOrigin).toBeUndefined()
 }finally{e.dispose()}
})

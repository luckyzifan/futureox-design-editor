import { expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Editor } from './engine'
import { blank, node, defaultLayout, defaultSizing, defaultTextStyle } from './model'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { AppStatusFooter } from './app-status-chrome'
import { installDom } from './test-dom'
import { encodeDocumentBinary } from './kernel/binfmt'

const zh='仅文本或自动布局图层支持适应尺寸'
const en='Fit sizing requires text or auto layout.'
for (const axis of ['width','height'] as const) for(const mixed of [false,true]) test('rejects unsupported Fit atomically and shows localized actual footer '+axis+' mixed='+mixed,async()=>{
 const dom=installDom(['window','document','navigator','HTMLElement','Element','Node','localStorage'],'<!doctype html><html><body><div id="root"></div></body></html>')
 vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
 const previous=interfacePreference.getSnapshot()
 interfacePreference.set({uiMode:'sketch',locale:'zh-CN'})
 const doc=blank('Sketch Fit notice'),r=node('rectangle',793,773,17,11),t=node('text',50,50,80,20)
 t.text='Text';t.textStyle={...defaultTextStyle(),wrap:true}
 doc.nodes={[r.id]:r,[t.id]:t};doc.pages[0].children=[r.id,t.id]
 const e=new Editor(doc),root=createRoot(document.getElementById('root')!)
 e.select(mixed?[r.id,t.id]:[r.id])
 const before=encodeDocumentBinary(e.authoredDocument),version=e.state.version,selected=e.state.selection
 try{
  await act(async()=>{root.render(<AppStatusFooter editor={e} uiMode="sketch" locale="zh-CN" figmaScreenReader={false}/>);await dispatchEditorCommand(e,`sketch-${axis}-fit`)})
  console.log('FIT_NOTICE',JSON.stringify({axis,mixed,message:e.state.message,version:e.state.version}))
  expect(document.querySelector('[role=status]')?.textContent).toContain(zh)
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before);expect(e.state.version).toBe(version);expect(e.state.selection).toEqual(selected);expect(e.canUndo).toBe(false)
  await act(async()=>{interfacePreference.set({locale:'en'});root.render(<AppStatusFooter editor={e} uiMode="sketch" locale="en" figmaScreenReader={false}/>)})
  expect(document.querySelector('[role=status]')?.textContent).toContain(en)
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(before)
 }finally{await act(async()=>root.unmount());e.dispose();interfacePreference.set(previous);dom.window.close();vi.unstubAllGlobals()}
})
test('Fit text remains supported in Sketch and Figma stays unchanged',async()=>{
 const previous=interfacePreference.getSnapshot();interfacePreference.set({uiMode:'sketch',locale:'zh-CN'})
 const doc=blank('Fit local'),t=node('text',0,0,80,20)
 t.text='Text';t.textStyle={...defaultTextStyle(),wrap:true};t.sizing={...defaultSizing()}
 doc.nodes[t.id]=t;doc.pages[0].children=[t.id]
 const e=new Editor(doc);e.select([t.id])
 try{
  await dispatchEditorCommand(e,'sketch-width-fit')
  expect(e.authoredDocument.nodes[t.id].sizing?.width).toBe('hug');expect(e.authoredDocument.nodes[t.id].textStyle?.wrap).toBe(false);expect(e.canUndo).toBe(true)
  const changed=encodeDocumentBinary(e.authoredDocument);interfacePreference.set({uiMode:'figma'});await dispatchEditorCommand(e,'sketch-height-fit')
  expect(encodeDocumentBinary(e.authoredDocument)).toEqual(changed)
 }finally{e.dispose();interfacePreference.set(previous)}
})
test('Fit remains supported on active auto-layout frames for both axes',async()=>{
 const previous=interfacePreference.getSnapshot();interfacePreference.set({uiMode:'sketch',locale:'zh-CN'})
 const doc=blank('Fit stack'),frame=node('frame',5,5,200,180),r=node('rectangle',10,10,40,30)
 frame.layout={...defaultLayout(),mode:'horizontal',padding:[4,4,4,4]}
 frame.sizing={...defaultSizing()};frame.children=[r.id];doc.nodes={[frame.id]:frame,[r.id]:r};doc.pages[0].children=[frame.id]
 const e=new Editor(doc);e.select([frame.id])
 try{
  await dispatchEditorCommand(e,'sketch-width-fit')
  await dispatchEditorCommand(e,'sketch-height-fit')
  expect(e.authoredDocument.nodes[frame.id].sizing).toMatchObject({width:'hug',height:'hug'})
  expect(e.state.messagePresentation?.status.key).not.toBe('sketchFitRequiresLayout');expect(e.canUndo).toBe(true)
  e.undo();expect(e.authoredDocument.nodes[frame.id].sizing?.height).toBe('fixed')
  e.redo();expect(e.authoredDocument.nodes[frame.id].sizing?.height).toBe('hug')
 }finally{e.dispose();interfacePreference.set(previous)}
})

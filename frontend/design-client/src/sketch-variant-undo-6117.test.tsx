// @vitest-environment jsdom
import { act,useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { expect,test,vi } from 'vitest'
import { Editor } from './engine'
import { blank,node,paint,validateDocument } from './model'
import { insertInstance,setOverride } from './components'
import { ComponentPanel } from './ComponentPanel'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { installTestGlobals } from './test-dom'
function fixture(){
 const doc=blank('Sketch variant history');doc.schemaVersion=39
 const set=node('section',0,0,400,120);set.componentSet=true;set.name='Button variants';set.fills=[]
 const focus=node('frame',0,0,100,40),loading=node('frame',140,0,100,40),idle=node('frame',280,0,60,40)
 const members=[focus,loading,idle]
 const labels=members.map((n,i)=>{n.component={variants:{State:['Focus','Loading','Idle'][i],Size:i===2?'Compact':'Wide'},properties:{}};n.fills=[paint(i===1?'#0000ff':'#ff8800')];const child=node('text',10,8,70,24);child.name='Label';child.text='Default';doc.nodes[child.id]=child;n.children=[child.id];doc.nodes[n.id]=n;set.children.push(n.id);return child})
 doc.nodes[set.id]=set;doc.pages[0].children=[set.id]
 const id=insertInstance(doc,focus.id,doc.pages[0].id,{x:0,y:140})
 validateDocument(doc)
 return {doc,id,focus,loading,focusChild:labels[0]}
}
test.each(['keyboard','meta-keyboard','native-command'] as const)('#6117 closed variant combobox preserves history and text override via %s',async route=>{
 const {doc,id,focus,loading,focusChild}=fixture();const editor=new Editor(doc);editor.select([id]);editor.change('Override label',draft=>setOverride(draft,id,focusChild.id,{text:'Ada'}))
 interfacePreference.set({uiMode:'sketch',locale:'en'})
 installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true})
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 function Panel(){const state=useSyncExternalStore(editor.subscribe,editor.snapshot);return <ComponentPanel editor={editor} node={state.doc.nodes[id]} ids={[id]} />}
 const text=()=>Object.values(editor.state.doc.nodes).find(n=>n.instanceOrigin?.owner===id&&n.kind==='text')?.text
 try{
  await act(async()=>root.render(<Panel/>))
  const button=host.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="Variant State"]')!
  expect(button).toBeTruthy()
  await act(async()=>{button.focus();button.click()})
  const option=[...document.querySelectorAll<HTMLElement>('[role="option"]')].find(n=>n.textContent?.trim()==='Loading')!
  expect(option).toBeTruthy();await act(async()=>option.click())
  expect(document.activeElement).toBe(button);expect(button.getAttribute('aria-expanded')).toBe('false')
  expect(editor.state.doc.nodes[id].instance?.componentId).toBe(loading.id);expect(text()).toBe('Ada');expect(editor.canUndo).toBe(true)
  async function history(redo:boolean){
    if(route==='native-command')await act(async()=>dispatchEditorCommand(editor,redo?'redo':'undo'))
    else await act(async()=>button.dispatchEvent(new KeyboardEvent('keydown',{key:'z',code:'KeyZ',ctrlKey:route==='keyboard',metaKey:route==='meta-keyboard',shiftKey:redo,bubbles:true,cancelable:true})))
  }
  if(route!=='native-command'){
    await act(async()=>button.click())
    expect(button.getAttribute('aria-expanded')).toBe('true')
    await history(false)
    expect(editor.state.doc.nodes[id].instance?.componentId).toBe(loading.id)
    await act(async()=>button.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
    expect(button.getAttribute('aria-expanded')).toBe('false')
  }
  await history(false);expect(editor.state.doc.nodes[id].instance?.componentId).toBe(focus.id);expect(text()).toBe('Ada')
  await history(true);expect(editor.state.doc.nodes[id].instance?.componentId).toBe(loading.id);expect(text()).toBe('Ada')
 }finally{await act(async()=>root.unmount());editor.dispose();host.remove();interfacePreference.reset();vi.unstubAllGlobals()}
})

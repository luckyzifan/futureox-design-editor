// @vitest-environment jsdom
// Regression contracts for #4736 (Figma Navigate to defaults) and #4740
// (Sketch empty-selection inspector and long auto-link target label).
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { dispatchEditorShortcut, shortcutTargetOwnsKeyboard } from './editor-shortcuts'
import { DesignTools } from './DesignTools'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, uid } from './model'
import { setSketchNavigation } from './sketch-prototype-actions'
import { SketchInteractionPanel } from './SketchInteractionPanel'
import { PropertiesWorkspace } from './WorkspaceLayoutHosts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
let editor: Editor | undefined

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  host.remove()
  interfacePreference.reset()
  document.body.replaceChildren()
})


async function mountRecorder(mode:'figma'|'sketch') {
 interfacePreference.set({uiMode:mode,locale:'zh-CN'})
 const doc=blank('Key recorder');doc.schemaVersion=39
 const home=node('frame',0,0,320,480),detail=node('frame',360,0,320,480),button=node('rectangle',20,20,80,40)
 home.children=[button.id];doc.nodes={[home.id]:home,[detail.id]:detail,[button.id]:button};doc.pages[0].children=[home.id,detail.id]
 doc.prototype={startNode:home.id,interactions:{[button.id]:[{trigger:'key',key:'Enter',actions:[{kind:'navigate',target:detail.id}]}]}}
 editor=new Editor(doc);editor.select([button.id])
 const ed=editor
 function Panel(){const s=useSyncExternalStore(ed.subscribe,ed.snapshot);return mode==='figma'?<DesignTools editor={ed} embedded initialTab="prototype" onClose={()=>{}}/>:<SketchInteractionPanel editor={ed} doc={s.doc} selection={s.selection} armed={false} floating/>}
 await act(async()=>root.render(<Panel/>))
 const input=host.querySelector<HTMLInputElement>('input[aria-label="按键"]')!
 expect(input).not.toBeNull()
 return {input,button}
}
test.each(['figma','sketch'] as const)('#6539 %s recorder Tab, ShiftTab and Escape are navigation, not recorded keys',async mode=>{
 const {input,button}=await mountRecorder(mode)
 const ed=editor!,before=ed.authoredDocument
 const read=()=>ed.authoredDocument.prototype!.interactions[button.id][0].key
 for(const shiftKey of [false,true]){
  await act(async()=>input.focus())
  const e=new KeyboardEvent('keydown',{key:'Tab',code:'Tab',shiftKey,bubbles:true,cancelable:true})
  await act(async()=>input.dispatchEvent(e))
  expect(e.defaultPrevented).toBe(false);expect(read()).toBe('Enter');expect(ed.authoredDocument).toBe(before)
 }
 await act(async()=>input.focus())
 const escape=new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true})
 await act(async()=>input.dispatchEvent(escape))
 expect(document.activeElement).not.toBe(input);expect(read()).toBe('Enter');expect(ed.authoredDocument).toBe(before);expect(ed.canUndo).toBe(false)
})
test.each([['figma','mac'],['sketch','mac'],['figma','windows'],['sketch','windows']] as const)('#6539 %s %s recorder forwards actual document undo instead of recording Z',async(mode,platform)=>{
 const {input,button}=await mountRecorder(mode);const ed=editor!,before=ed.authoredDocument
 await act(async()=>ed.update([button.id],{name:'Prior edit'}))
 expect(ed.canUndo).toBe(true);await act(async()=>input.focus())
 let reached=false,result:Promise<boolean>|undefined
 const handler=(e:KeyboardEvent)=>{reached=true;result=dispatchEditorShortcut(ed,e,{profile:mode==='figma'?'figma-like':'sketch-like',platform,uiMode:mode})}
 window.addEventListener('keydown',handler)
 try{
  const e=new KeyboardEvent('keydown',{key:'z',code:'KeyZ',metaKey:platform==='mac',ctrlKey:platform==='windows',bubbles:true,cancelable:true})
  await act(async()=>{input.dispatchEvent(e);await result})
  expect(reached).toBe(true);expect(await result).toBe(true);expect(ed.authoredDocument).toEqual(before);expect(ed.canUndo).toBe(false);expect(ed.canRedo).toBe(true)
  reached=false;result=undefined
  const redo=new KeyboardEvent('keydown',{key:'Z',code:'KeyZ',metaKey:platform==='mac',ctrlKey:platform==='windows',shiftKey:true,bubbles:true,cancelable:true})
  await act(async()=>{input.dispatchEvent(redo);await result})
  expect(reached).toBe(true);expect(await result).toBe(true);expect(ed.authoredDocument.nodes[button.id].name).toBe('Prior edit');expect(ed.authoredDocument.prototype!.interactions[button.id][0].key).toBe('Enter')
 }finally{window.removeEventListener('keydown',handler)}
})
test.each(['figma','sketch'] as const)('#6539 %s recorder still captures ordinary letter and keeps own focus',async mode=>{
 const {input,button}=await mountRecorder(mode),ed=editor!
 await act(async()=>input.focus())
 const event=new KeyboardEvent('keydown',{key:'a',code:'KeyA',bubbles:true,cancelable:true})
 await act(async()=>input.dispatchEvent(event))
 expect(event.defaultPrevented).toBe(true);expect(ed.authoredDocument.prototype!.interactions[button.id][0].key).toBe('A');expect(document.activeElement).toBe(input);expect(ed.canUndo).toBe(true)
})

test.each(['figma','sketch'] as const)('#6539 %s non-recording modifiers and save/window chords do not overwrite the key',async mode=>{
 const {input,button}=await mountRecorder(mode),ed=editor!
 const before=ed.authoredDocument;const seen:string[]=[]
 const listener=(event:KeyboardEvent)=>seen.push(event.key)
 window.addEventListener('keydown',listener)
 try{
  await act(async()=>input.focus())
  for(const init of [{key:'s',metaKey:true},{key:'w',ctrlKey:true},{key:'p',altKey:true},{key:'Meta',metaKey:true},{key:'q',isComposing:true}]){
   const event=new KeyboardEvent('keydown',{...init,bubbles:true,cancelable:true})
   await act(async()=>input.dispatchEvent(event))
   expect(event.defaultPrevented).toBe(false)
  }
  expect(seen).toEqual(['s','w','p','Meta','q'])
  expect(ed.authoredDocument).toBe(before);expect(ed.authoredDocument.prototype!.interactions[button.id][0].key).toBe('Enter')
  expect(ed.canUndo).toBe(false)
 }finally{window.removeEventListener('keydown',listener)}
})

// @vitest-environment jsdom
// Regression contracts for #4736 (Figma Navigate to defaults) and #4740
// (Sketch empty-selection inspector and long auto-link target label).
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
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


async function mountTiming(field:'duration'|'delay'|'media'){
 const doc=blank('Timing');doc.schemaVersion=39
 const home=node('frame',0,0,300,440),target=node('frame',350,0,300,440),button=node('rectangle',10,10,80,30)
 home.children=[button.id];doc.nodes={[home.id]:home,[target.id]:target,[button.id]:button};doc.pages[0].children=[home.id,target.id]
 doc.prototype={startNode:home.id,interactions:{[button.id]:[{trigger:field==='delay'?'after-delay':field==='media'?'on-media-hit':'click',...(field==='delay'?{delayMs:75}:field==='media'?{mediaHitTimeMs:75}:{}),actions:[{kind:'navigate',target:target.id,durationMs:75,transitionStyle:'dissolve'}]}]}}
 editor=new Editor(doc);editor.select([button.id]);await act(async()=>root.render(<DesignTools editor={editor!} embedded initialTab="prototype" onClose={()=>{}}/>))
 const label=field==='duration'?'过渡毫秒':field==='delay'?'延迟毫秒':'媒体触发时间(ms)'
 const input=host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
 expect(input).toBeTruthy()
 const read=()=>{const e=editor!.authoredDocument.prototype!.interactions[button.id][0];return field==='duration'?e.actions[0].durationMs:field==='delay'?e.delayMs:e.mediaHitTimeMs}
 return {input,read}
}
async function typeValue(input:HTMLInputElement,v:string){
 await act(async()=>{input.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,v);input.dispatchEvent(new Event('input',{bubbles:true}))})
}
async function key(input:HTMLInputElement,key:string){
 await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})))
}
test.each(['duration','delay','media'] as const)('#6527 %s draft commits 450 in one history entry',async field=>{
 const {input,read}=await mountTiming(field),ed=editor!,before=ed.authoredDocument
 for(const v of ['', '4','45','450']){await typeValue(input,v);expect(read()).toBe(75);expect(ed.canUndo).toBe(false)}
 await key(input,'Enter');expect(read()).toBe(450);expect(ed.canUndo).toBe(true)
 await act(async()=>ed.undo());expect(ed.authoredDocument).toEqual(before);expect(ed.canUndo).toBe(false)
 await act(async()=>ed.redo());expect(read()).toBe(450)
})
test.each(['duration','delay','media'] as const)('#6527 %s Escape preserves history, invalid value reverts, blur commits and clear is defined',async field=>{
 const {input,read}=await mountTiming(field),ed=editor!,before=ed.authoredDocument
 await typeValue(input,'450');await key(input,'Escape');expect(read()).toBe(75);expect(input.value).toBe('75')
 await typeValue(input,'-5');await key(input,'Enter');expect(read()).toBe(75);expect(ed.canUndo).toBe(false)
 await typeValue(input,'123');await act(async()=>input.blur());expect(read()).toBe(123)
 await typeValue(input,'');await key(input,'Enter');expect(read()).toBe(field==='duration'?undefined:0)
 await act(async()=>ed.undo());expect(read()).toBe(123);await act(async()=>ed.undo());expect(ed.authoredDocument).toEqual(before)
})

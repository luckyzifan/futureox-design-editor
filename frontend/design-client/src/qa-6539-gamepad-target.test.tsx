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


async function fixture(trigger:'key'|'while-hovering'|'while-pressing',withDetail=true){
 const doc=blank('Prototype edit');doc.schemaVersion=39
 const home=node('frame',0,0,320,480),detail=node('frame',360,0,320,480),button=node('rectangle',20,20,80,40),nested=node('frame',100,100,120,90)
 home.children=[button.id,nested.id];home.name='Home';detail.name='Detail';nested.name='Nested';button.name='Button'
 doc.nodes={[home.id]:home,[button.id]:button,[nested.id]:nested,...(withDetail?{[detail.id]:detail}:{})}
 doc.pages[0].children=withDetail?[home.id,detail.id]:[home.id]
 doc.prototype={startNode:home.id,interactions:{[button.id]:[trigger==='key'?{trigger,key:'Gamepad:2',actions:[{kind:'back'}]}:{trigger,actions:[{kind:'back'}],endActions:[{kind:'back'}]}]}}
 editor=new Editor(doc);editor.select([button.id])
 await act(async()=>root.render(<DesignTools editor={editor!} embedded initialTab="prototype" onClose={()=>{}}/>))
 return {button,home,detail,nested}
}
async function inputValue(input:HTMLInputElement,value:string){
 const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!
 await act(async()=>{input.focus();setter.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}))})
}
async function key(input:HTMLElement,key:string){await act(async()=>input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})))}
test('#6539 gamepad field drafts two digits and commits one document history entry',async()=>{
 const {button}=await fixture('key'),ed=editor!,before=ed.authoredDocument
 const read=()=>ed.authoredDocument.prototype!.interactions[button.id][0].key
 const input=host.querySelector<HTMLInputElement>('input[aria-label="手柄按钮"]')!
 expect(input.value).toBe('2')
 await inputValue(input,'1');expect(read()).toBe('Gamepad:2');expect(ed.canUndo).toBe(false)
 await inputValue(input,'12');expect(read()).toBe('Gamepad:2');expect(ed.canUndo).toBe(false)
 await key(input,'Enter');expect(read()).toBe('Gamepad:12');expect(ed.canUndo).toBe(true)
 await act(async()=>ed.undo());expect(ed.authoredDocument).toEqual(before);expect(ed.canUndo).toBe(false)
 await act(async()=>ed.redo());expect(read()).toBe('Gamepad:12')
})
test('#6539 gamepad field cancel, invalid bounds, clear and blur behavior',async()=>{
 const {button}=await fixture('key'),ed=editor!,before=ed.authoredDocument
 const read=()=>ed.authoredDocument.prototype!.interactions[button.id][0].key
 const input=host.querySelector<HTMLInputElement>('input[aria-label="手柄按钮"]')!
 await inputValue(input,'15');await key(input,'Escape');expect(read()).toBe('Gamepad:2');expect(input.value).toBe('2')
 for(const invalid of ['17','-1','1.5']){
  await inputValue(input,invalid);await key(input,'Enter');expect(read()).toBe('Gamepad:2');expect(input.value).toBe('2')
 }
 expect(ed.authoredDocument).toEqual(before);expect(ed.canUndo).toBe(false)
 await inputValue(input,'16');await act(async()=>input.blur());expect(read()).toBe('Gamepad:16')
 await inputValue(input,'');await key(input,'Enter');expect(read()).toBe('Enter')
 await act(async()=>ed.undo());expect(read()).toBe('Gamepad:16')
 await act(async()=>ed.undo());expect(ed.authoredDocument).toEqual(before)
})
test.each([['while-hovering',true],['while-pressing',true],['while-hovering',false],['while-pressing',false]] as const)('#6539 %s end navigate selects legal other frame (with target=%s)',async(trigger,withDetail)=>{
 const {button,home,detail,nested}=await fixture(trigger,withDetail),ed=editor!,before=ed.authoredDocument
 const field=host.querySelector<HTMLButtonElement>(`button[aria-label="${trigger==='while-hovering'?'移出时':'松开时'}"]`)!
 expect(field).not.toBeNull();await act(async()=>field.click())
 const option=[...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(o=>o.dataset.value==='navigate')!
 expect(option).not.toBeNull();await act(async()=>option.click())
 const action=ed.authoredDocument.prototype!.interactions[button.id][0].endActions![0]
 expect(action.kind).toBe('navigate');expect(action.target).toBe(withDetail?detail.id:undefined)
 const row=[...host.querySelectorAll<HTMLElement>('.feature-row')].find(el=>el.textContent?.includes('添加结束动作'))!
 const target=row.querySelector<HTMLButtonElement>('button[aria-label="动作目标"]')!
 expect(target).not.toBeNull();await act(async()=>target.click())
 const values=[...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].map(o=>o.dataset.value)
 expect(values).not.toContain(button.id);expect(values).not.toContain(nested.id)
 if(withDetail)expect(values).toContain(detail.id);else expect(values).toContain('')
 await act(async()=>target.click())
 await act(async()=>ed.undo());expect(ed.authoredDocument).toEqual(before)
})

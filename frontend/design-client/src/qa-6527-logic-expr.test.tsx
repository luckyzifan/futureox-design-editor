// @vitest-environment jsdom
import { act } from 'react'
import {createRoot} from 'react-dom/client'
import {test,expect} from 'vitest'
import {PrototypeLogicBuilder} from './PrototypeLogicBuilder'
import {blank,node,validateDocument,type DesignDocument} from './model'
import {emptySystem} from './design-system'
import type {Interaction,PrototypeAction} from './prototype'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
function mountBuilder(doc:DesignDocument,event:Interaction,pageId?:string){
 const mount=document.createElement('div');document.body.appendChild(mount)
 const changes:PrototypeAction[][]=[],root=createRoot(mount)
 act(()=>root.render(<PrototypeLogicBuilder doc={doc} event={event} pageId={pageId} onChange={a=>changes.push(a)}/>))
 return {mount,changes,cleanup:()=>{act(()=>root.unmount());mount.remove()}}
}
function logicFixture(){
 const d=blank(),n=node('frame');d.nodes[n.id]=n;d.pages[0].children=[n.id];d.schemaVersion=15
 d.designSystem=emptySystem();d.designSystem.collections.c={name:'C',modes:['m'],defaultMode:'m'}
 d.designSystem.variables={
  count:{name:'count',collection:'c',kind:'number',values:{m:0}},
  ok:{name:'ok',collection:'c',kind:'boolean',values:{m:false}},
  text:{name:'text',collection:'c',kind:'string',values:{m:'hello'}},
  accent:{name:'accent',collection:'c',kind:'color',values:{m:'#ff0000'}},
 }
 return {d,n}
}
function appSelect(scope:ParentNode,label:string){
 const trigger=scope.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
 if(!trigger)throw new Error(`Missing combobox ${label}`)
 return trigger
}
function appValue(scope:ParentNode,label:string){
 return appSelect(scope,label).dataset.value
}
function appOptions(trigger:HTMLButtonElement){
 act(()=>trigger.click())
 const options=[...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].map(option=>({value:option.dataset.value,label:option.textContent}))
 act(()=>trigger.click())
 return options
}
function selectOption(trigger:HTMLButtonElement,value:string){
 act(()=>trigger.click())
 const option=[...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')].find(item=>item.dataset.value===value)
 if(!option)throw new Error(`Missing option ${value}`)
 act(()=>option.click())
}
function editText(input:HTMLInputElement,value:string){
 act(()=>{
  input.focus()
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value)
  input.dispatchEvent(new Event('input',{bubbles:true}))
 })
}
function clickButton(mount:HTMLElement,text:string,index=0){
 const button=[...mount.querySelectorAll('button')].filter(b=>b.textContent===text)[index]
 if(!button)throw new Error(`Missing button: ${text}`)
 act(()=>button.click())
}
function expectValidApplied(d:DesignDocument,nodeId:string,event:Interaction,actions:PrototypeAction[]){
 const saved=JSON.parse(JSON.stringify({...d,prototype:{interactions:{[nodeId]:[{...event,actions}]}}}))
 expect(()=>validateDocument(saved)).not.toThrow()
}


test.each([['lt','ok',0,0], ['add','count',0,0], ['divide','count',0,1], ['concat','text','','']] as const)('#6527 %s switches boolean placeholder operands to valid defaults', (op, target, left, right) => {
 const {d,n}=logicFixture()
 const event:Interaction={trigger:'click',actions:[{kind:'set-variable',target,expression:{kind:'binary',op:'eq',left:{kind:'literal',value:true},right:{kind:'literal',value:true}}}]}
 d.prototype={interactions:{[n.id]:[event]}}
 const v=mountBuilder(d,event)
 try {
  selectOption(appSelect(v.mount,'二元运算符'),op)
  clickButton(v.mount,'应用逻辑')
  expect(v.mount.querySelector('[role="alert"]')).toBeNull()
  expect(v.changes[0][0]).toMatchObject({expression:{kind:'binary',op,left:{kind:'literal',value:left},right:{kind:'literal',value:right}}})
  expectValidApplied(d,n.id,event,v.changes[0])
 } finally {v.cleanup()}
})
test('#6527 no variables: action and expression options disabled, draft valid',()=>{
 const d=blank(),n=node('frame');d.nodes[n.id]=n;d.pages[0].children=[n.id];d.schemaVersion=15
 const event:Interaction={trigger:'click',actions:[{kind:'if',expression:{kind:'literal',value:true},thenActions:[],elseActions:[]}]}
 d.prototype={interactions:{[n.id]:[event]}}
 const v=mountBuilder(d,event)
 try {
  for(const [label,value] of [['逻辑动作类型','set-variable'],['表达式类型','variable']]){
   const trigger=appSelect(v.mount,label);act(()=>trigger.click())
   const option=[...document.querySelectorAll('[role="listbox"] [role="option"]')].find(i=>(i as HTMLElement).dataset.value===value)
   expect(option?.getAttribute('aria-disabled')).toBe('true')
   act(()=>trigger.click())
  }
  clickButton(v.mount,'应用逻辑');expect(v.changes).toEqual([event.actions])
 }finally{v.cleanup()}
})
test('#6527 condition with numeric output reports localized validation without changing authored actions',()=>{
 const {d,n}=logicFixture()
 const event:Interaction={trigger:'click',actions:[{kind:'if',expression:{kind:'binary',op:'eq',left:{kind:'literal',value:true},right:{kind:'literal',value:true}},thenActions:[],elseActions:[]}]}
 d.prototype={interactions:{[n.id]:[event]}}
 const v=mountBuilder(d,event)
 try{
  selectOption(appSelect(v.mount,'二元运算符'),'add');clickButton(v.mount,'应用逻辑')
  expect(v.changes).toEqual([]);expect(v.mount.querySelector('[role="alert"]')?.textContent).toBe('条件分支需要布尔表达式及有效的分支')
  clickButton(v.mount,'放弃逻辑编辑');clickButton(v.mount,'应用逻辑');expect(v.changes).toEqual([event.actions])
 }finally{v.cleanup()}
})

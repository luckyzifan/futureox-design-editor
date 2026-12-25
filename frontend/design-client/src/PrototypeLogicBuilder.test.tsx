// @vitest-environment jsdom
import { act } from 'react'
import {createRoot} from 'react-dom/client'
import {test,expect} from 'vitest'
import {PrototypeLogicBuilder,literalDraft} from './PrototypeLogicBuilder'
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

test('mounted logic builder keeps drafts local and applies nested branch controls',()=>{
 const d=blank(),n=node('frame');d.nodes[n.id]=n;d.pages[0].children=[n.id];const event:Interaction={trigger:'click',actions:[]};d.prototype={interactions:{[n.id]:[event]}}
 const {mount,changes,cleanup}=mountBuilder(d,event)
 try{
  const buttons=(text:string)=>[...mount.querySelectorAll('button')].filter(b=>b.textContent===text)
  act(()=>buttons('添加条件分支')[0].click());expect(changes).toHaveLength(0);expect(event.actions).toEqual([])
  act(()=>buttons('添加顺序动作')[0].click());expect(changes).toHaveLength(0)
  act(()=>buttons('应用逻辑')[0].click());expect(changes).toHaveLength(1)
  expect(changes[0][0]).toMatchObject({kind:'if',expression:{kind:'literal',value:true},thenActions:[{kind:'back'}],elseActions:[]})
  act(()=>buttons('放弃逻辑编辑')[0].click());expect(event.actions).toEqual([])
 }finally{cleanup()}
})
test('numeric literal drafts never commit NaN while an invalid prefix is typed',()=>{
 const value={kind:'literal' as const,value:2}
 expect(literalDraft(value,'-')).toMatchObject({kind:'literal',value:2})
 expect(literalDraft(value,'')).toMatchObject({kind:'literal',value:2})
 expect(literalDraft(value,'.')).toMatchObject({kind:'literal',value:2})
 expect(literalDraft(value,'-1.')).toMatchObject({kind:'literal',value:-1})
 expect(literalDraft({kind:'literal',value:false},'false')).toMatchObject({kind:'literal',value:'false'})
})
test('mounted logic builder round-trips ternary and stringify expressions and applies edits',()=>{
 const {d,n}=logicFixture()
 const event:Interaction={trigger:'click',actions:[{
  kind:'set-variable',target:'text',expression:{
   kind:'ternary',
   cond:{kind:'unary',op:'not',arg:{kind:'literal',value:false}},
   thenExpr:{kind:'unary',op:'stringify',arg:{kind:'literal',value:3}},
   elseExpr:{kind:'literal',value:'fallback'},
  },
 }]}
 d.prototype={interactions:{[n.id]:[event]}}
 const view=mountBuilder(d,event)
 try{
  const {mount}=view
  const kinds=()=>[...mount.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="表达式类型"]')]
  expect(kinds().map(s=>s.dataset.value)).toEqual(['ternary','unary','literal','unary','literal','literal'])
  const group=(label:string)=>mount.querySelector<HTMLElement>(`div[role="group"][aria-label="${label}"]`)!
  const cond=group('条件'),thenGroup=group('成立时'),elseGroup=group('否则')
  expect(appValue(cond,'表达式类型')).toBe('unary')
  expect(appValue(cond,'一元运算符')).toBe('not')
  const thenOp=appSelect(thenGroup,'一元运算符')
  expect(thenOp.dataset.value).toBe('stringify')
  expect(appOptions(thenOp).map(o=>o.value)).toEqual(['not','negate','stringify'])
  expect(appValue(elseGroup,'表达式类型')).toBe('literal')
  expect(appValue(elseGroup,'常量类型')).toBe('string')
  const bool=appSelect(cond,'常量值')
  expect(bool.dataset.value).toBe('false')
  selectOption(bool,'true')
  const elseInput=elseGroup.querySelector<HTMLInputElement>('input[aria-label="常量值"]')!
  expect(elseInput.value).toBe('fallback')
  editText(elseInput,'edited')
  clickButton(mount,'应用逻辑')
  expect(mount.querySelector('[role="alert"]')).toBeNull()
  expect(view.changes).toHaveLength(1)
  expect(view.changes[0][0]).toMatchObject({
   kind:'set-variable',target:'text',expression:{
    kind:'ternary',
    cond:{kind:'unary',op:'not',arg:{kind:'literal',value:true}},
    thenExpr:{kind:'unary',op:'stringify',arg:{kind:'literal',value:3}},
    elseExpr:{kind:'literal',value:'edited'},
   },
  })
  expectValidApplied(d,n.id,event,view.changes[0])
 }finally{view.cleanup()}
})
test('mounted logic builder keeps color literals as strings and applies them to color variables',()=>{
 const {d,n}=logicFixture()
 const event:Interaction={trigger:'click',actions:[{kind:'set-variable',target:'accent',expression:{kind:'literal',value:'#ff0000'}}]}
 d.prototype={interactions:{[n.id]:[event]}}
 const view=mountBuilder(d,event)
 try{
  const {mount}=view
  const type=()=>appSelect(mount,'常量类型')
  expect(appOptions(type()).map(o=>o.value)).toEqual(['boolean','number','string','color'])
  expect(type().dataset.value).toBe('color')
  expect(mount.querySelector<HTMLInputElement>('input[aria-label="常量值"]')!.value).toBe('#ff0000')
  selectOption(type(),'string')
  expect(type().dataset.value).toBe('string')
  selectOption(type(),'color')
  expect(type().dataset.value).toBe('color')
  const input=mount.querySelector<HTMLInputElement>('input[aria-label="常量值"]')!
  expect(input.value).toBe('#000000')
  editText(input,'#123456')
  clickButton(mount,'应用逻辑')
  expect(mount.querySelector('[role="alert"]')).toBeNull()
  expect(view.changes).toHaveLength(1)
  expect(view.changes[0][0]).toMatchObject({kind:'set-variable',target:'accent',expression:{kind:'literal',value:'#123456'}})
  expect(typeof (view.changes[0][0].expression as {kind:'literal';value:unknown}).value).toBe('string')
  expectValidApplied(d,n.id,event,view.changes[0])
 }finally{view.cleanup()}
})
test('mounted logic builder authors valid ternary defaults and stringify operators',()=>{
 const {d,n}=logicFixture()
 const branchEvent:Interaction={trigger:'click',actions:[{kind:'if',expression:{kind:'literal',value:true},thenActions:[],elseActions:[]}]}
 d.prototype={interactions:{[n.id]:[branchEvent]}}
 const branch=mountBuilder(d,branchEvent)
 try{
  selectOption(appSelect(branch.mount,'表达式类型'),'ternary')
  expect([...branch.mount.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="表达式类型"]')].map(s=>s.dataset.value)).toEqual(['ternary','literal','literal','literal'])
  expect([...branch.mount.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="常量类型"]')].map(s=>s.dataset.value)).toEqual(['boolean','boolean','boolean'])
  clickButton(branch.mount,'应用逻辑')
  expect(branch.mount.querySelector('[role="alert"]')).toBeNull()
  expect(branch.changes).toHaveLength(1)
  expect(branch.changes[0][0]).toMatchObject({
   kind:'if',
   expression:{kind:'ternary',cond:{kind:'literal',value:true},thenExpr:{kind:'literal',value:true},elseExpr:{kind:'literal',value:true}},
  })
  expectValidApplied(d,n.id,branchEvent,branch.changes[0])
 }finally{branch.cleanup()}
 const stringEvent:Interaction={trigger:'click',actions:[{kind:'set-variable',target:'text',expression:{kind:'literal',value:'hello'}}]}
 d.prototype={interactions:{[n.id]:[stringEvent]}}
 const stringify=mountBuilder(d,stringEvent)
 try{
  selectOption(appSelect(stringify.mount,'表达式类型'),'unary')
  const op=appSelect(stringify.mount,'一元运算符')
  expect(appOptions(op).map(o=>o.value)).toEqual(['not','negate','stringify'])
  selectOption(op,'stringify')
  clickButton(stringify.mount,'应用逻辑')
  expect(stringify.mount.querySelector('[role="alert"]')).toBeNull()
  expect(stringify.changes).toHaveLength(1)
  expect(stringify.changes[0][0]).toMatchObject({
   kind:'set-variable',target:'text',
   expression:{kind:'unary',op:'stringify',arg:{kind:'literal',value:true}},
  })
  expectValidApplied(d,n.id,stringEvent,stringify.changes[0])
 }finally{stringify.cleanup()}
})
test('mounted logic builder edits nested branch expressions and applies them',()=>{
 const {d,n}=logicFixture()
 const event:Interaction={trigger:'click',actions:[{
  kind:'if',
  expression:{kind:'ternary',cond:{kind:'literal',value:true},thenExpr:{kind:'literal',value:true},elseExpr:{kind:'literal',value:false}},
  thenActions:[],elseActions:[],
 }]}
 d.prototype={interactions:{[n.id]:[event]}}
 const view=mountBuilder(d,event)
 try{
  const {mount}=view
  clickButton(mount,'添加条件分支',0)
  const kinds=()=>[...mount.querySelectorAll<HTMLButtonElement>('button[role="combobox"][aria-label="表达式类型"]')]
  expect(kinds().map(s=>s.dataset.value)).toEqual(['ternary','literal','literal','literal','literal'])
  selectOption(kinds()[4],'unary')
  const group=(label:string)=>mount.querySelector<HTMLElement>(`div[role="group"][aria-label="${label}"]`)!
  selectOption(appSelect(group('条件'),'常量值'),'false')
  selectOption(appSelect(group('否则'),'常量值'),'true')
  clickButton(mount,'应用逻辑')
  expect(mount.querySelector('[role="alert"]')).toBeNull()
  expect(view.changes).toHaveLength(1)
  expect(view.changes[0][0]).toMatchObject({
   kind:'if',
   expression:{kind:'ternary',cond:{kind:'literal',value:false},thenExpr:{kind:'literal',value:true},elseExpr:{kind:'literal',value:true}},
   thenActions:[{kind:'if',expression:{kind:'unary',op:'not',arg:{kind:'literal',value:true}},thenActions:[],elseActions:[]}],
   elseActions:[],
  })
  expectValidApplied(d,n.id,event,view.changes[0])
 }finally{view.cleanup()}
})
test('mounted logic builder resolves interaction owners on later pages',()=>{
 const d=blank(),first=node('frame'),second=node('frame'),destination=node('frame')
 d.nodes[first.id]=first;d.nodes[second.id]=second;d.nodes[destination.id]=destination;d.schemaVersion=15
 d.pages[0].children=[first.id]
 d.pages.push({id:'page-2',name:'Page 2',children:[second.id,destination.id],background:'#ffffff'})
 const event:Interaction={trigger:'click',actions:[{kind:'back'}]}
 d.prototype={interactions:{[second.id]:[event]}}
 const view=mountBuilder(d,event)
 try{
  selectOption(appSelect(view.mount,'逻辑动作类型'),'navigate')
  const targets=appOptions(appSelect(view.mount,'逻辑目标')).map(o=>o.label)
  expect(targets).toEqual([destination.name])
 }finally{view.cleanup()}
})

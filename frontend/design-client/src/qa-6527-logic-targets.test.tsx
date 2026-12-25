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


test.each(['navigate','overlay','swap-overlay'] as const)('#6527 %s excludes owner, nested frame and component variants',kind=>{
 const d=blank(),home=node('frame'),nested=node('frame'),detail=node('frame'),set=node('section'),variant=node('frame'),otherPage=node('frame')
 home.name='Home';nested.name='Nested';detail.name='Detail';variant.name='Variant';otherPage.name='Other page';set.componentSet=true
 home.children=[nested.id];set.children=[variant.id];variant.component={variants:{State:'A'},properties:{}}
 d.nodes=Object.fromEntries([home,nested,detail,set,variant,otherPage].map(n=>[n.id,n]))
 d.pages[0].children=[home.id,detail.id,set.id];d.pages.push({id:'other-page',name:'Other',children:[otherPage.id],background:'#ffffff'});d.schemaVersion=15
 const event:Interaction={trigger:'click',actions:[{kind:'back'}]};d.prototype={interactions:{[home.id]:[event]}}
 const v=mountBuilder(d,event)
 try{
  selectOption(appSelect(v.mount,'逻辑动作类型'),kind)
  const targets=appOptions(appSelect(v.mount,'逻辑目标')).map(o=>o.value)
  expect(targets).toEqual([detail.id]);expect(appValue(v.mount,'逻辑目标')).toBe(detail.id)
  clickButton(v.mount,'应用逻辑');expect(v.changes[0]).toEqual([{kind,target:detail.id}])
 }finally{v.cleanup()}
})
test('#6527 change-to only offers other members of same component set',()=>{
 const d=blank(),a=node('frame'),b=node('frame'),c=node('frame'),set=node('section'),other=node('section'),child=node('rectangle')
 a.component={variants:{State:'A'},properties:{}};b.component={variants:{State:'B'},properties:{}};c.component={variants:{State:'C'},properties:{}}
 a.children=[child.id];set.componentSet=true;other.componentSet=true;set.children=[a.id,b.id];other.children=[c.id]
 d.nodes=Object.fromEntries([a,b,c,set,other,child].map(n=>[n.id,n]));d.pages[0].children=[set.id,other.id];d.schemaVersion=15
 const event:Interaction={trigger:'click',actions:[{kind:'back'}]};d.prototype={interactions:{[child.id]:[event]}}
 const v=mountBuilder(d,event)
 try{
  selectOption(appSelect(v.mount,'逻辑动作类型'),'change-to')
  expect(appOptions(appSelect(v.mount,'逻辑目标')).map(o=>o.value)).toEqual([b.id]);expect(appValue(v.mount,'逻辑目标')).toBe(b.id)
  clickButton(v.mount,'应用逻辑');expect(v.changes[0]).toEqual([{kind:'change-to',target:b.id}])
 }finally{v.cleanup()}
})
test('#6527 no destination does not invent self target; legacy action stays readable',()=>{
 const d=blank(),a=node('frame');d.nodes[a.id]=a;d.pages[0].children=[a.id];d.schemaVersion=15
 const event:Interaction={trigger:'click',actions:[{kind:'back'}]};d.prototype={interactions:{[a.id]:[event]}}
 const v=mountBuilder(d,event)
 try{
  selectOption(appSelect(v.mount,'逻辑动作类型'),'navigate')
  expect(appValue(v.mount,'逻辑目标')).toBe('');clickButton(v.mount,'应用逻辑');expect(v.changes[0]).toEqual([{kind:'navigate'}])
 }finally{v.cleanup()}
 const prior:Interaction={trigger:'click',actions:[{kind:'navigate',target:a.id}]};d.prototype={interactions:{[a.id]:[prior]}}
 const w=mountBuilder(d,prior)
 try{
  expect(appValue(w.mount,'逻辑目标')).toBe(a.id);clickButton(w.mount,'应用逻辑');expect(w.changes[0]).toEqual(prior.actions)
 }finally{w.cleanup()}
})

test('#6527 swap-with new action gets a real target and can edit legacy target',()=>{
 const d=blank(),a=node('frame'),b=node('frame'),c=node('frame');a.name='Home';b.name='Detail';c.name='Third'
 d.nodes=Object.fromEntries([a,b,c].map(n=>[n.id,n]));d.pages[0].children=[a.id,b.id,c.id];d.schemaVersion=15
 const event:Interaction={trigger:'click',actions:[{kind:'back'}]};d.prototype={interactions:{[a.id]:[event]}}
 const v=mountBuilder(d,event)
 try{
  selectOption(appSelect(v.mount,'逻辑动作类型'),'swap-with')
  expect(appValue(v.mount,'逻辑目标')).toBe(b.id);selectOption(appSelect(v.mount,'逻辑目标'),c.id)
  clickButton(v.mount,'应用逻辑');expect(v.changes[0]).toEqual([{kind:'swap-with',target:c.id}])
 }finally{v.cleanup()}
})
test('#6527 set-visibility target and mode are authorable',()=>{
 const d=blank(),a=node('frame'),b=node('rectangle');a.children=[b.id];d.nodes[a.id]=a;d.nodes[b.id]=b;d.pages[0].children=[a.id];d.schemaVersion=15
 const event:Interaction={trigger:'click',actions:[{kind:'back'}]};d.prototype={interactions:{[a.id]:[event]}}
 const v=mountBuilder(d,event)
 try{
  selectOption(appSelect(v.mount,'逻辑动作类型'),'set-visibility')
  selectOption(appSelect(v.mount,'逻辑目标'),b.id);selectOption(appSelect(v.mount,'显隐模式'),'hide')
  clickButton(v.mount,'应用逻辑');expect(v.changes[0]).toEqual([{kind:'set-visibility',target:b.id,value:'hide'}])
 }finally{v.cleanup()}
})
test.each(['media','play-animation','pause-animation','stop-animation'] as const)('#6527 existing %s action remains visible and exactly preserved',kind=>{
 const d=blank(),a=node('frame');a.name='Video layer';d.nodes[a.id]=a;d.pages[0].children=[a.id];d.schemaVersion=15
 d.animations=[{id:'test-clip',name:'Clip A',pageId:d.pages[0].id,durationMs:200,delayMs:0,repeat:'once',tracks:[]}]
 const action:PrototypeAction=kind==='media'?{kind,target:a.id,mediaAction:'seek',mediaSkipToTime:2}:{kind,clipId:'test-clip'}
 const event:Interaction={trigger:'click',actions:[action]};d.prototype={interactions:{[a.id]:[event]}}
 const v=mountBuilder(d,event)
 try{
  expect(appSelect(v.mount,'逻辑动作类型').textContent).toContain('只读')
  const details=v.mount.querySelector('[aria-label="只读动作详情"]')
  expect(details?.textContent).toContain(kind==='media'?'Video layer':'Clip A')
  if(kind==='media') expect(details?.textContent).toContain('2')
  clickButton(v.mount,'应用逻辑');expect(v.changes[0]).toEqual(event.actions)
 }finally{v.cleanup()}
})

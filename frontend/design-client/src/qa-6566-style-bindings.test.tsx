// @vitest-environment jsdom
import React,{act,useSyncExternalStore} from 'react'
import {createRoot,type Root} from 'react-dom/client'
import {beforeEach,afterEach,test,expect,vi} from 'vitest'
import { installTestGlobals } from './test-dom'
import {Editor} from './engine'
import {blank,node,effect,paint} from './model'
import {emptySystem} from './design-system'
import {SketchStyleSections} from './SketchStyleSections'
import {MultiStylePanel} from './MultiStylePanel'
import {interfacePreference} from './interface-preference'
import {pruneInvalidIndexedBindings} from './paint-row-clipboard'
let root:Root,host:HTMLDivElement,editor:Editor
beforeEach(()=>{installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true});interfacePreference.set({uiMode:'sketch',locale:'zh-CN'});host=document.createElement('div');document.body.append(host);root=createRoot(host)})
afterEach(async()=>{await act(async()=>root.unmount());editor?.dispose();host.remove();interfacePreference.reset();vi.restoreAllMocks();vi.unstubAllGlobals()})
function fixture(type:'reorder'|'new'|'existing'|'multi'|'tint'){
 const d=blank('Style bindings');d.schemaVersion=43;const sys=emptySystem();d.designSystem=sys
 sys.collections.c={name:'Colors',modes:['m'],defaultMode:'m'};sys.variables.red={name:'Red',kind:'color',collection:'c',values:{m:'#ff0000'}};sys.variables.radius={name:'Radius',kind:'number',collection:'c',values:{m:25}}
 const a=node(type==='tint'?'frame':'rectangle'),b=node('rectangle',200,0,100,80)
 for(const n of (type==='multi'?[a,b]:[a])){
  if(type==='tint'){n.fills=[{...paint('#007aff'),id:'sketch-instance-tint'},paint('#ff0000')];n.bindings={'fills.1.color':'red'}}
  else{
   const red={...effect('shadow'),id:'red-shadow',color:'#ff0000',radius:4},blur={...effect('gaussian-blur'),id:'blur',radius:25}
   n.effects=[red,blur]
   n.bindings={'effects.0.color':'red','effects.1.radius':'radius'}
   if(type==='reorder')n.effects.push({...effect('shadow'),id:'blue-shadow',color:'#0000ff',radius:7})
   if(type==='existing')n.effects.push({...effect('color-controls'),visible:false})
  }
  d.nodes[n.id]=n;d.pages[0].children.push(n.id)
 }
 editor=new Editor(d);editor.select(type==='multi'?[a.id,b.id]:[a.id]);return {a:a.id,b:b.id}
}
function Panel({id,removeStacks=false}:{id:string,removeStacks?:boolean}){
 const d=useSyncExternalStore(editor.subscribe,()=>editor.state.doc)
 return <SketchStyleSections editor={editor} node={d.nodes[id]} doc={d} update={(fn,label)=>editor.change(label??'edit',draft=>{fn(draft.nodes[id],draft);pruneInvalidIndexedBindings(draft.nodes[id])})} removeStacks={removeStacks} units={{parentX:1,parentY:1,width:1,height:1,x:1,y:1,style:1}} backdropFillNotice={()=>null} glassToOpen={null} setGlassToOpen={()=>{}} blurToOpen={null} setBlurToOpen={()=>{}}/>
}
async function click(selector:string){const item=host.querySelector<HTMLElement>(selector)!;expect(item).toBeTruthy();await act(async()=>item.click())}
test('#6566 reordering nonadjacent shadows preserves intervening blur and all indexed aliases',async()=>{
 const {a}=fixture('reorder'),before=editor.authoredDocument
 await act(async()=>root.render(<Panel id={a}/>))
 await click('[data-property-section="shadows"] button[title="下移"]:not(:disabled)')
 const n=editor.authoredDocument.nodes[a];expect(n.effects.map(e=>e.id)).toEqual(['blue-shadow','blur','red-shadow']);expect(n.bindings).toMatchObject({'effects.2.color':'red','effects.1.radius':'radius'});expect(n.bindings?.['effects.0.color']).toBeUndefined()
 expect(editor.state.doc.nodes[a].effects[0].color).toBe('#0000ff');await act(async()=>editor.undo());expect(editor.authoredDocument).toEqual(before)
})
test.each(['new','existing'] as const)('#6566 enabling color-adjust %s preserves prior effect aliases',async type=>{
 const {a}=fixture(type),before=editor.authoredDocument
 await act(async()=>root.render(<Panel id={a}/>));await click('input[aria-label="启用色彩调整"]')
 const n=editor.authoredDocument.nodes[a];expect(n.effects[0].kind).toBe('color-controls');expect(n.bindings).toMatchObject({'effects.1.color':'red','effects.2.radius':'radius'});expect(n.bindings?.['effects.0.color']).toBeUndefined()
 expect(editor.state.doc.nodes[a].effects[1].radius).toBe(4);expect(editor.state.doc.nodes[a].effects[2].radius).toBe(25)
 await act(async()=>editor.undo());expect(editor.authoredDocument).toEqual(before)
})
test('#6566 multi selection color-adjust preserves each effect alias',async()=>{
 const {a,b}=fixture('multi'),before=editor.authoredDocument
 await act(async()=>root.render(<MultiStylePanel editor={editor} nodes={[editor.state.doc.nodes[a],editor.state.doc.nodes[b]]} field="effects"/>))
 await click('[data-testid="multi-effect-add"]');const opt=document.querySelector<HTMLButtonElement>('[data-testid="multi-effect-add-menu"] [data-value="color-controls"]')!
 expect(opt).toBeTruthy();await act(async()=>opt.click())
 for(const id of [a,b]){const n=editor.authoredDocument.nodes[id];expect(n.effects[0].kind).toBe('color-controls');expect(n.bindings).toMatchObject({'effects.1.color':'red','effects.2.radius':'radius'});expect(editor.state.doc.nodes[id].effects[1].radius).toBe(4)}
 await act(async()=>editor.undo());expect(editor.authoredDocument).toEqual(before)
})
test('#6566 all-tints removal keeps following fill alias',async()=>{
 const {a}=fixture('tint'),before=editor.authoredDocument
 await act(async()=>root.render(<Panel id={a} removeStacks/>));await click('button[aria-label="移除全部色调"]')
 const n=editor.authoredDocument.nodes[a];expect(n.fills).toHaveLength(1);expect(n.bindings?.['fills.0.color']).toBe('red');expect(n.bindings?.['fills.1.color']).toBeUndefined()
 await act(async()=>editor.undo());expect(editor.authoredDocument).toEqual(before)
})

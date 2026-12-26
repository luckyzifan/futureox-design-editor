// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { installTestGlobals } from './test-dom'
import { Editor } from './engine'
import { allParents, scene } from './geometry'
import { blank, node, defaultSizing, defaultLayout } from './model'
import { LiveDimensionField } from './inspector-live-controls'
import { isPrototypeShortcutBlockedTarget, resolvePrototypeStep } from './prototype-player-helpers'
import { PrototypeTextLinkHotspots } from './prototype-frame-layers'

let root:Root, host:HTMLDivElement
beforeEach(() => {
  installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true})
  host = document.createElement('div')
  document.body.append(host)
  root=createRoot(host)
})
afterEach(() => {
  act(()=>root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

test.each(['50%','50%r'])('#7874 absolute Stack child width uses the parent for %s', text => {
  const doc=blank(), frame=node('frame',0,0,400,300), child=node('rectangle',50,20,100,60)
  frame.children=[child.id]
  frame.layout=defaultLayout()
  child.sizing={...defaultSizing(),absolute:true}
  doc.nodes={[frame.id]:frame,[child.id]:child}
  doc.pages[0].children=[frame.id]
  const editor=new Editor(doc)
  try {
    const edited=structuredClone(child)
    act(()=>root.render(<LiveDimensionField editor={editor} node={child} doc={doc} page={doc.pages[0].id}
      parents={allParents(doc)} field="width" uiMode="sketch" constraintParent={frame} constraintFlow updateBounds={f=>f(edited)}/>))
    const input=host.querySelector('input')!
    act(()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,text)
      input.dispatchEvent(new Event('input',{bubbles:true}))
    })
    act(()=>{ input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})) })
    expect(edited.width).toBe(200)
    if (text.endsWith('r')) expect(edited.transform[4]+edited.width).toBe(150)
  } finally { editor.dispose() }
})
test('#7874 relative grid dimensions are calculated only in flow', () => {
  const doc=blank(), frame=node('frame'), child=node('rectangle')
  frame.children=[child.id]
  frame.layout={...defaultLayout(),mode:'grid'}
  child.sizing={...defaultSizing(),width:'relative'}
  doc.nodes={[frame.id]:frame,[child.id]:child}
  doc.pages[0].children=[frame.id]
  const editor=new Editor(blank())
  try {
    const render = () => act(()=>root.render(<LiveDimensionField editor={editor} node={child} doc={doc} page={doc.pages[0].id}
      parents={allParents(doc)} field="width" uiMode="figma" constraintParent={frame} constraintFlow updateBounds={vi.fn()}/>))
    render()
    expect(host.querySelector('input')!.disabled).toBe(true)
    child.sizing.absolute=true
    render()
    expect(host.querySelector('input')!.disabled).toBe(false)
  } finally { editor.dispose() }
})
test.each([true,false])('#7876 back and forward prefer the visited branch, sketch=%s', sketch => {
  const doc=blank(), frames=[node('frame'),node('frame'),node('frame')]
  for(const frame of frames) doc.nodes[frame.id]=frame
  const [a,b,c]=frames
  const state={current:c.id,history:[a.id,'missing'],overlays:[],values:{},transitionMs:0}
  const back=resolvePrototypeStep(doc,state,frames,2,-1,sketch)!
  expect(back).toMatchObject({targetId:a.id,history:[],forwardHistory:[c.id]})
  expect(resolvePrototypeStep(doc,{...state,...back,current:a.id},frames,0,1,sketch)?.targetId).toBe(c.id)
  expect(resolvePrototypeStep(doc,{...state,history:[]},frames,2,-1,sketch)?.targetId).toBe(b.id)
})
test('#7876 editable ancestors keep keyboard ownership', () => {
  const target=document.createElement('span')
  host.append(target)
  for (const value of ['', 'plaintext-only', 'true', 'false']) {
    host.setAttribute('contenteditable',value)
    expect(isPrototypeShortcutBlockedTarget(target)).toBe(value!=='false')
  }
})
test('#7876 hover keeps an inline link clickable and click interactions take precedence', () => {
  const doc=blank(), text=node('text',10,10,150,50)
  text.text='link'
  text.textRuns=[{start:0,end:4,link:'https://example.com/docs'}]
  doc.nodes[text.id]=text
  doc.pages[0].children=[text.id]
  doc.prototype={interactions:{[text.id]:[{trigger:'while-hovering',actions:[]}]}}
  const entries=scene(doc,doc.pages[0].id), open=vi.fn()
  const render=()=>act(()=>root.render(<PrototypeTextLinkHotspots doc={doc} entries={entries}
    entryTable={new Map(entries.map(e=>[e.id,e]))} descendants={new Set([text.id])} frame={{x:0,y:0,width:200,height:200}}
    zoom={1} disabled={false} fallbackLabel="Link" keyPrefix="test" onOpenLink={open}/>))
  render()
  expect(host.querySelector('button')).toBeTruthy()
  act(()=>host.querySelector('button')!.click())
  expect(open).toHaveBeenCalledWith('https://example.com/docs')
  doc.prototype.interactions[text.id][0].trigger='click'
  render()
  expect(host.querySelector('button')).toBeNull()
})

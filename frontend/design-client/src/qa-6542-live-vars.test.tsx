// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blank, node, paint, type DesignDocument } from './model'
import { emptySystem } from './design-system'
import { interfacePreference } from './interface-preference'
import { PrototypePlayer } from './PrototypePlayer'
import { stepPrototypeFrameState, type PrototypeState } from './prototype'

const renderedDocs = vi.hoisted(() => [] as DesignDocument[])
vi.mock('./kernel/Surface', () => ({
  KernelSurface: (props: { document: DesignDocument }) => {
    renderedDocs.push(props.document)
    return React.createElement('div', { 'data-testid': 'mock-kernel-surface' })
  },
}))
vi.mock('./TransparentOverlay', () => ({
  TransparentOverlay: ({ id }: { id: string }) => React.createElement('div', { 'data-testid': `mock-transparent-overlay-${id}` }),
}))

let root: Root | undefined
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  interfacePreference.set({ locale: 'en', uiMode: 'figma', sketchAppearance: 'light', sketchFrameOrder: 'ltr' })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', {
    configurable: true,
    value: function (this: HTMLElement, options?: ScrollToOptions) {
      this.scrollLeft = options?.left ?? 0
      this.scrollTop = options?.top ?? 0
    },
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  host.remove()
  renderedDocs.length = 0
  interfacePreference.reset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function mount(doc: DesignDocument, startNode: string, onClose: () => void = () => {}) {
  await act(async () => {
    root?.render(React.createElement(PrototypePlayer, { document: doc, startNode, onClose }))
  })
}

function frame(name: string, x: number, y: number, width: number, height: number) {
  const item = node('frame', x, y, width, height)
  item.name = name
  return item
}

function rect(name: string, x: number, y: number, width: number, height: number) {
  const item = node('rectangle', x, y, width, height)
  item.name = name
  return item
}


test.each(['variable','mode','collection'] as const)('#6542 live preview removes stale %s without losing unrelated runtime writes',async removal=>{
 const doc=blank('Live Variables');doc.schemaVersion=39;doc.designSystem=emptySystem()
 const sys=doc.designSystem;sys.collections.theme={name:'Theme',modes:['Light','Dark'],defaultMode:'Light'};sys.collections.other={name:'Other',modes:['Default'],defaultMode:'Default'}
 sys.activeModes={theme:'Light',other:'Default'}
 sys.variables.v={name:'V',kind:'number',collection:'theme',values:{Light:1,Dark:2}}
 sys.variables.keep={name:'Keep',kind:'number',collection:'other',values:{Default:0}}
 const home=frame('Home',0,0,320,240), action=rect('Runtime Write',10,10,100,40);home.children=[action.id];doc.nodes={[home.id]:home,[action.id]:action};doc.pages[0].children=[home.id]
 doc.prototype={startNode:home.id,interactions:{[action.id]:[{trigger:'click',actions:[{kind:'set-variable',targetVariableSetId:'theme',targetVariableModeId:'Dark'},{kind:'set-variable',target:'v',value:7},{kind:'set-variable',target:'v',targetVariableModeId:'Light',value:8},{kind:'set-variable',target:'keep',value:9}]}]}}
 const onClose=vi.fn()
 await act(async()=>root?.render(<PrototypePlayer document={doc} startNode={home.id} onClose={onClose} inline/>))
 await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="Runtime Write"]')!.click())
 expect(renderedDocs.at(-1)?.designSystem?.variables.v.values.Dark).toBe(7);expect(renderedDocs.at(-1)?.designSystem?.variables.keep.values.Default).toBe(9)
 const next=structuredClone(doc);next.prototype!.interactions={}
 if(removal==='variable')delete next.designSystem!.variables.v
 if(removal==='mode'){
  next.designSystem!.collections.theme.modes=['Light'];next.designSystem!.activeModes.theme='Light';delete next.designSystem!.variables.v.values.Dark
 }
 if(removal==='collection'){
  delete next.designSystem!.variables.v;delete next.designSystem!.collections.theme;delete next.designSystem!.activeModes.theme
 }
 await act(async()=>root?.render(<PrototypePlayer document={next} startNode={home.id} onClose={onClose} inline/>))
 expect(onClose).not.toHaveBeenCalled();expect(renderedDocs.at(-1)?.designSystem?.variables.keep.values.Default).toBe(9)
 if(removal==='mode'){
  expect(renderedDocs.at(-1)?.designSystem?.activeModes.theme).toBe('Light');expect(renderedDocs.at(-1)?.designSystem?.variables.v.values).toEqual({Light:8})
 }else expect(renderedDocs.at(-1)?.designSystem?.variables.v).toBeUndefined()
 const restored=structuredClone(doc);restored.prototype!.interactions={}
 await act(async()=>root?.render(<PrototypePlayer document={restored} startNode={home.id} onClose={onClose} inline/>))
 expect(renderedDocs.at(-1)?.designSystem?.variables.keep.values.Default).toBe(9)
 // Deleted runtime state never resurrects when the same authored IDs return.
 expect(renderedDocs.at(-1)?.designSystem?.variables.v.values.Dark).toBe(2)
})


test('#6542 live deletion during an actual drag preview prunes both preview and committed variable values', async () => {
 const doc=blank('Live drag variables');doc.schemaVersion=39;doc.designSystem=emptySystem();const sys=doc.designSystem
 sys.collections.theme={name:'Theme',modes:['Default'],defaultMode:'Default'};sys.variables.v={name:'V',kind:'number',collection:'theme',values:{Default:1}}
 const home=frame('Home',0,0,400,300),target=frame('Target',500,0,400,300),writer=rect('Write',10,10,100,40),drag=rect('Drag',20,80,120,60);home.children=[writer.id,drag.id];doc.nodes=Object.fromEntries([home,target,writer,drag].map(n=>[n.id,n]));doc.pages[0].children=[home.id,target.id]
 doc.prototype={startNode:home.id,interactions:{[writer.id]:[{trigger:'click',actions:[{kind:'set-variable',target:'v',value:7}]}],[drag.id]:[{trigger:'drag',actions:[{kind:'navigate',target:target.id,transitionStyle:'slide-left',durationMs:300}]}]}}
 const onClose=vi.fn(),render=async(d:DesignDocument)=>{await act(async()=>root?.render(<PrototypePlayer document={d} startNode={home.id} onClose={onClose}/>))}
 await render(doc);await act(async()=>host.querySelector<HTMLButtonElement>('button[aria-label="Write"]')!.click());expect(renderedDocs.at(-1)?.designSystem?.variables.v.values.Default).toBe(7)
 const hotspot=host.querySelector<HTMLButtonElement>(`button[data-prototype-owner="${drag.id}"]`)!;const player=()=>host.querySelector<HTMLElement>('.prototype-player')!;
 const pointer=(el:EventTarget,type:string,x:number,y:number)=>{const event=new MouseEvent(type,{bubbles:true,cancelable:true,clientX:x,clientY:y,buttons:type==='pointerup'?0:1});Object.defineProperties(event,{pointerId:{value:7},isPrimary:{value:true},pointerType:{value:'mouse'}});el.dispatchEvent(event)}
 let now=1000;vi.spyOn(performance,'now').mockImplementation(()=>now);await act(async()=>pointer(hotspot,'pointerdown',40,100));now+=300;await act(async()=>pointer(hotspot,'pointermove',220,100));expect(player().getAttribute('data-drag-scrubbing')).toBe('true')
 const updated=structuredClone(doc);delete updated.designSystem!.variables.v;delete updated.prototype!.interactions[writer.id];await render(updated);expect(onClose).not.toHaveBeenCalled();expect(renderedDocs.at(-1)?.designSystem?.variables.v).toBeUndefined()
 const restored=structuredClone(doc);delete restored.prototype!.interactions[writer.id];await render(restored);expect(renderedDocs.at(-1)?.designSystem?.variables.v?.values.Default).toBe(1);await act(async()=>window.dispatchEvent(new MouseEvent('pointercancel',{bubbles:true,clientX:220,clientY:100})));expect(onClose).not.toHaveBeenCalled()
})

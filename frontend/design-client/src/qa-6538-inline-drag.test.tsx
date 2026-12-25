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


async function mountInline(onClose:()=>void){
 const doc=blank('Inline drag');doc.schemaVersion=39;const home=frame('Home',0,0,320,390);doc.nodes[home.id]=home;doc.pages[0].children=[home.id]
 doc.prototype={startNode:home.id,interactions:{}}
 await act(async()=>root?.render(<PrototypePlayer document={doc} inline startNode={home.id} onClose={onClose}/>))
}
function pointer(target:HTMLElement,type:string,x:number,y:number,pointerId=9){
 const ev=new MouseEvent(type,{clientX:x,clientY:y,bubbles:true,cancelable:true,button:0,buttons:type==='pointerup'?0:1})
 Object.defineProperty(ev,'pointerId',{value:pointerId})
 target.dispatchEvent(ev)
}
function position(){
 const wrapper=host.querySelector<HTMLElement>('.prototype-inline')!,card=host.querySelector<HTMLElement>('.prototype-inline-card')!
 return [wrapper.style.left,wrapper.style.top,card.style.width,card.style.height]
}
test.each(['move','resize'] as const)('#6538 inline %s Esc rolls back the drag without closing the player',async kind=>{
 const onClose=vi.fn();await mountInline(onClose)
 const target=host.querySelector<HTMLElement>(kind==='move'?'.prototype-inline-header':'[data-testid="prototype-inline-resize"]')!
 const before=position()
 await act(async()=>pointer(target,'pointerdown',400,300))
 await act(async()=>pointer(target,'pointermove',350,260))
 expect(position()).not.toEqual(before)
 await act(async()=>target.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true})))
 expect(onClose).not.toHaveBeenCalled();expect(position()).toEqual(before)
 await act(async()=>pointer(target,'pointermove',300,250))
 expect(position()).toEqual(before)
 await act(async()=>target.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true})))
 expect(onClose).toHaveBeenCalledTimes(1)
})
test.each([['move','lostpointercapture'],['resize','lostpointercapture'],['move','blur'],['resize','blur'],['move','pointercancel'],['resize','pointercancel']] as const)('#6538 inline %s %s rolls back and clears the active pointer',async(kind,reason)=>{
 const onClose=vi.fn();await mountInline(onClose)
 const target=host.querySelector<HTMLElement>(kind==='move'?'.prototype-inline-header':'[data-testid="prototype-inline-resize"]')!
 const before=position()
 await act(async()=>pointer(target,'pointerdown',400,300))
 await act(async()=>pointer(target,'pointermove',350,260))
 expect(position()).not.toEqual(before)
 if(reason==='blur')await act(async()=>window.dispatchEvent(new Event('blur')))
 else await act(async()=>pointer(target,reason,350,260))
 expect(position()).toEqual(before);expect(onClose).not.toHaveBeenCalled()
 await act(async()=>pointer(target,'pointermove',320,240))
 expect(position()).toEqual(before)
 await act(async()=>pointer(target,'pointerdown',400,300,10))
 await act(async()=>pointer(target,'pointermove',350,260,10))
 await act(async()=>pointer(target,'pointerup',350,260,10))
 const committed=position();expect(committed).not.toEqual(before)
 await act(async()=>pointer(target,'lostpointercapture',350,260,10))
 expect(position()).toEqual(committed)
})

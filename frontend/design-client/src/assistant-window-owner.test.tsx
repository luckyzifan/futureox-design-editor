// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import type { AssistantWindowEvent, AssistantWindowSnapshot } from './assistant-window-contract'
import DesignAgentPanel from './design-ai/DesignAgentPanel'

test.each([false, true])('a detached undo cannot cross a document load, including a same-ID reopen (%s)', async sameId => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']})
  vi.stubGlobal('ResizeObserver',class { observe(){} disconnect(){} })
  Element.prototype.scrollTo=()=>{}
  const host=document.createElement('div')
  document.body.append(host)
  const root=createRoot(host)
  const callbacks=new Set<(event:AssistantWindowEvent)=>void>()
  const snapshots:AssistantWindowSnapshot[]=[]
  const closed=vi.fn()
  let previous:AssistantWindowSnapshot|undefined
  const desktop=Object.getOwnPropertyDescriptor(window,'coreDesktop')
  Object.defineProperty(window,'coreDesktop',{configurable:true,value:{version:1,assistantWindow:{
    open:async (snapshot:AssistantWindowSnapshot)=>{previous=snapshot;return {status:'ok'}},
    update:async (snapshot:AssistantWindowSnapshot)=>{snapshots.push(snapshot);return {status:'ok'}},
    close:async()=>{closed();return {status:'ok'}},
    subscribe:(callback:(event:AssistantWindowEvent)=>void)=>{callbacks.add(callback);return ()=>callbacks.delete(callback)}
  }}})
  const first=blank('Owner A')
  const a=node('rectangle',0,0,24,24)
  first.nodes[a.id]=a
  first.pages[0].children=[a.id]
  const editor=new Editor(first)
  const second=blank('Owner B')
  const b=node('rectangle',0,0,32,32)
  if (sameId) second.id = first.id
  second.nodes[b.id]=b
  second.pages[0].children=[b.id]
  try {
    editor.update([a.id],{name:'A edit'},'A edit')
    await act(async()=>root.render(<DesignAgentPanel editor={editor} onClose={()=>{}} />))
    await act(async()=>host.querySelector<HTMLButtonElement>('[data-testid="assistant-popout"]')!.click())
    expect(previous?.context).toContain('Owner A')
    expect(previous?.canUndo).toBe(true)
    await act(async()=>{
      expect(editor.load(second)).toBe(true)
      editor.update([b.id],{name:'B edit'},'B edit')
    })
    expect(editor.state.doc.nodes[b.id].name).toBe('B edit')
    expect(snapshots).toHaveLength(0)
    expect(closed).not.toHaveBeenCalled()
    expect(callbacks.size).toBeGreaterThan(0)
    await act(async()=>{for(const receive of callbacks)receive({kind:'undo',undoToken:previous!.undoToken!})})
    expect(editor.state.doc.nodes[b.id].name).toBe('B edit')
    await act(async()=>{await vi.advanceTimersByTimeAsync(180)})
    const fresh=snapshots.at(-1)
    expect(fresh?.undoToken).toBeTruthy()
    expect(fresh?.undoToken).not.toBe(previous?.undoToken)
    await act(async()=>{for (const receive of callbacks) {
      receive({kind:'undo',undoToken:previous!.undoToken!})
      expect(editor.state.doc.nodes[b.id].name).toBe('B edit')
      receive({kind:'undo',undoToken:fresh!.undoToken!})
    }})
    expect(editor.state.doc.nodes[b.id].name).toBe(b.name)
    await act(async()=>{editor.update([b.id], {name:'New edit'}, 'New edit')})
    await act(async()=>{for (const receive of callbacks) receive({kind:'undo',undoToken:fresh!.undoToken!})})
    expect(editor.state.doc.nodes[b.id].name).toBe('New edit')
  } finally {
    await act(async()=>root.unmount())
    editor.dispose()
    host.remove()
    if(desktop) Object.defineProperty(window,'coreDesktop',desktop)
    else Reflect.deleteProperty(window,'coreDesktop')
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { LayerFindPanel } from './LayerFindPanel'
import { closeLayerFind, requestLayerFind } from './layer-find-session'
import { interfacePreference } from './interface-preference'
import { presentPrototypeChord, inlinePrototypePreviewChord } from './prototype-playback-shortcut'
import { matchesAllAssetsShortcut } from './all-assets-shortcut'
import { eyedropperChord } from './eyedropper-target'
const bare = { metaKey:false,ctrlKey:false,altKey:false,shiftKey:false }
const altGraph = (name:string) => name === 'AltGraph'
const withAltGraph = <T,>(event:T) => ({...event,getModifierState:altGraph})
test.each(['linux','windows'] as const)('present ignores AltGraph on %s', platform => {
  const event = { ...bare,key:'Enter',code:'Enter',ctrlKey:true,altKey:true }
  expect(presentPrototypeChord(event,platform)).toBe(true)
  expect(presentPrototypeChord(withAltGraph(event),platform)).toBe(false)
})
test('inline preview ignores modifier-only AltGraph', () => {
  const event = {...bare,key:' ',code:'Space',shiftKey:true}
  expect(inlinePrototypePreviewChord(event)).toBe(true)
  expect(inlinePrototypePreviewChord(withAltGraph(event))).toBe(false)
})
test.each(['linux','windows'] as const)('assets ignores AltGraph on %s', platform => {
  const event = {...bare,key:'e',ctrlKey:true,shiftKey:true}
  expect(matchesAllAssetsShortcut(event,platform,{})).toBe(true)
  expect(matchesAllAssetsShortcut(withAltGraph({...event,altKey:true}),platform,{})).toBe(false)
  expect(matchesAllAssetsShortcut(withAltGraph(event),platform,{})).toBe(false)
})
test('eyedropper ignores modifier-only AltGraph and ordinary Ctrl+Alt', () => {
  const event = {...bare,key:'i'}
  expect(eyedropperChord(event,'other')).toBe(true)
  expect(eyedropperChord(withAltGraph({...event,ctrlKey:true,altKey:true}),'other')).toBe(false)
  expect(eyedropperChord(withAltGraph(event),'other')).toBe(false)
})
test('mounted find retains input on AltGraph and supports ordinary Ctrl+Alt+F', async () => {
  ;(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true
  interfacePreference.set({locale:'en',uiMode:'figma'})
  const editor=new Editor(blank('Find'))
  const host=document.createElement('div');document.body.append(host)
  const root=createRoot(host)
  try {
    requestLayerFind(null,'find')
    await act(async()=>root.render(<LayerFindPanel editor={editor} generation={1} refocus={0}/>))
    const input=host.querySelector<HTMLInputElement>('.layer-find input')!
    const event=new KeyboardEvent('keydown',{key:'f',code:'KeyF',ctrlKey:true,altKey:true,bubbles:true,cancelable:true})
    Object.defineProperty(event,'getModifierState',{value:altGraph})
    await act(async()=>{input.dispatchEvent(event)})
    expect(event.defaultPrevented).toBe(false)
    const normal=new KeyboardEvent('keydown',{key:'f',code:'KeyF',ctrlKey:true,altKey:true,bubbles:true,cancelable:true})
    await act(async()=>{input.dispatchEvent(normal)})
    expect(normal.defaultPrevented).toBe(true)
  }finally{await act(async()=>root.unmount());editor.dispose();host.remove();closeLayerFind();interfacePreference.reset()}
})

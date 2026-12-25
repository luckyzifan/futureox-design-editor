// Mounted DOM/state tests only. jsdom does not validate rendered pixel geometry.
import { installDom, installTestGlobals } from './test-dom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { InterfaceSettings, PanelResizeHandle, useAdaptivePanels } from './AdaptivePanels'
import { createInterfacePreference, DEFAULT_INTERFACE_PREFERENCES, FIGMA_INSPECTOR_WIDTH, FIGMA_LAYERS_WIDTH, interfacePreference, INTERFACE_PREFERENCE_KEY, interfaceText, LEGACY_SHARED_INSPECTOR_WIDTH, OFFICIAL_INSPECTOR_WIDTHS, panelWidth, SKETCH_INSPECTOR_WIDTH, SKETCH_LAYERS_WIDTH } from './interface-preference'
import { readFileSync } from 'node:fs'
import { hasPendingEdits, registerPendingEdit } from './pending-edits'
let dom: any, root: Root, mount: HTMLElement
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'localStorage'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.reset(); mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => { await act(async () => root.unmount()); interfacePreference.reset(); dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals() })
const render = async (element: React.ReactNode) => { await act(async () => root.render(element)) }
const key = async (target: HTMLElement, key: string) => { await act(async () => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))) }
async function pointer(target: HTMLElement, type: string, x: number) { await act(async () => { const event = new Event(type, { bubbles: true, cancelable: true }); Object.assign(event, { pointerId: 1, clientX: x, button: 0 }); target.dispatchEvent(event) }) }
function Shell() { const panels = useAdaptivePanels(); return <div className="editor-shell" style={panels.style}><button onClick={() => panels.setLeftOpen(value => !value)} aria-expanded={panels.leftOpen}>Layers</button><PanelResizeHandle side="left" /><InterfaceSettings /></div> }

test.each([['figma','left'],['figma','right'],['sketch','left'],['sketch','right']] as const)('#6526 %s %s Esc restores live width, aria and preference without committing old pointer',async(mode,side)=>{
 await act(async()=>interfacePreference.set({uiMode:mode}))
 function Both(){
  const panels=useAdaptivePanels()
  return <div className="editor-shell" style={panels.style}><div className="adaptive-layers-shell"><PanelResizeHandle side="left"/></div><div className="properties-workspace"><PanelResizeHandle side="right"/></div></div>
 }
 await render(<Both/>)
 const shell=document.querySelector<HTMLElement>('.editor-shell')!,handle=document.querySelector<HTMLElement>('.panel-resize-'+side)!
 const property=side==='left'?'--workspace-layers-width':'--workspace-inspector-width'
 const initial=shell.style.getPropertyValue(property),aria=handle.getAttribute('aria-valuenow'),prefs=JSON.stringify(interfacePreference.getSnapshot()),storage=localStorage.getItem(INTERFACE_PREFERENCE_KEY)
 const x=300,end=x+(side==='left'?70:-70)
 await pointer(handle,'pointerdown',x);await pointer(handle,'pointermove',end)
 expect(shell.style.getPropertyValue(property)).not.toBe(initial)
 const event=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})
 await act(async()=>window.dispatchEvent(event));expect(event.defaultPrevented).toBe(true)
 expect(shell.style.getPropertyValue(property)).toBe(initial);expect(handle.getAttribute('aria-valuenow')).toBe(aria)
 await pointer(handle,'pointermove',end+10);await pointer(handle,'pointerup',end+10)
 expect(shell.style.getPropertyValue(property)).toBe(initial);expect(JSON.stringify(interfacePreference.getSnapshot())).toBe(prefs);expect(localStorage.getItem(INTERFACE_PREFERENCE_KEY)).toBe(storage)
 await pointer(handle,'pointerdown',x);await pointer(handle,'pointermove',end);await pointer(handle,'pointerup',end)
 expect(shell.style.getPropertyValue(property)).not.toBe(initial);expect(JSON.stringify(interfacePreference.getSnapshot())).not.toBe(prefs)
 const unrelated=new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true});await act(async()=>window.dispatchEvent(unrelated));expect(unrelated.defaultPrevented).toBe(false)
})

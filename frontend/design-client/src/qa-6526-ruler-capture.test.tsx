// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { scene } from './geometry'
import { blank, node } from './model'
import { CanvasGuides } from './CanvasGuides'
import { rulerTicks } from './canvas-ruler'
import { PrintDialog } from './PrintDialog'
import {
  buildPrintableHtmlDocument,
  collectPrintableSheets,
  loadPageSetup,
  pageDimensionsMm,
  PRINT_PAGE_SETUP_KEY,
  savePageSetup,
  toDesktopPrintRequest,
} from './print-setup'
import {
  getRulerOrigin,
  GUIDES_LOCKED_KEY,
  guidesLockedPreference,
  resetRulerOrigin,
  setRulerOrigin,
} from './guides-preferences'
import { interfacePreference } from './interface-preference'
import { dispatchEditorCommand } from './editor-commands'
import { commandSearchEntries } from './command-search'
import type { DesktopPrintRequest } from './desktop'
import { bindPrintDialogRequest } from './print-request'

let dom: JSDOM
let root: Root
let host: HTMLDivElement
const editors: Editor[] = []
const view = { x: 0, y: 0, zoom: 1 }
const size = { width: 800, height: 600 }

function makeEditor(withFrames = true) {
  const doc = blank('Print & Guides Test')
  if (withFrames) {
    const f1 = node('frame', 20, 20, 300, 400)
    f1.name = 'Home Screen'
    const f2 = node('frame', 360, 20, 300, 400)
    f2.name = 'Checkout'
    doc.nodes[f1.id] = f1
    doc.nodes[f2.id] = f2
    doc.pages[0].children.push(f1.id, f2.id)
  }
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function firePointer(el: Element, type: string, x: number, y: number, extra: MouseEventInit = {}) {
  const ev = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, ...extra })
  Object.defineProperty(ev, 'pointerId', { value: 1 })
  el.dispatchEvent(ev)
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Element', 'Event',
    'KeyboardEvent', 'MouseEvent', 'StorageEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  dom.window.Element.prototype.setPointerCapture = () => {}
  dom.window.Element.prototype.hasPointerCapture = () => false
  dom.window.Element.prototype.releasePointerCapture = () => {}
  for (const name of ['attachEvent', 'detachEvent'] as const) {
    Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true, value: () => {} })
  }
  localStorage.clear()
  interfacePreference.reset()
  guidesLockedPreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(ed => ed.dispose())
  guidesLockedPreference.reset()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})


test.each(['figma','sketch'] as const)('#6526 %s origin self-captures, drag commits, click retarget reset',async mode=>{
 const editor=makeEditor(false);editor.set({rulers:true});interfacePreference.set({uiMode:mode})
 await act(async()=>setRulerOrigin(editor,{x:40,y:30}))
 await act(async()=>root.render(<CanvasGuides editor={editor} view={view} size={size} intercept={()=>false}/>))
 const layer=host.querySelector<HTMLElement>('.canvas-guide-layer')!,corner=host.querySelector<HTMLElement>('[data-testid="ruler-origin"]')!
 vi.spyOn(layer,'getBoundingClientRect').mockReturnValue({left:0,top:0,right:800,bottom:600,width:800,height:600,x:0,y:0,toJSON(){}})
 let captured:Element|undefined
 vi.spyOn(dom.window.Element.prototype,'setPointerCapture').mockImplementation(function(this:Element){captured=this})
 // Model the browser retargeting contract explicitly; jsdom itself does not
 // implement native pointer capture or synthesize click/dblclick.
 await act(async()=>{firePointer(corner,'pointerdown',10,10);firePointer(captured??corner,'pointermove',120,80);firePointer(captured??corner,'pointerup',120,80)})
 expect(getRulerOrigin(editor)).toEqual({x:120,y:80})
 expect(captured).toBe(corner)
 const before=editor.authoredDocument
 await act(async()=>{for(let i=0;i<2;i++){firePointer(corner,'pointerdown',10,10);firePointer(captured??corner,'pointerup',10,10)};(captured??corner).dispatchEvent(new dom.window.MouseEvent('dblclick',{bubbles:true,cancelable:true}))})
 expect(getRulerOrigin(editor)).toEqual({x:0,y:0});await act(async()=>editor.undo());expect(editor.authoredDocument).toEqual(before)
})

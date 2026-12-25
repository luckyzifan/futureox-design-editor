// Mounted text editor plus real Editor/WASM. jsdom keyboard events, not macOS key delivery.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasTextEditor } from './TextEditor'
import { Editor } from './engine'
import { blank, defaultTextStyle, node } from './model'
import { closeCanvasActions } from './canvas-action-diagnostics'
import { interfacePreference } from './interface-preference'

let dom: JSDOM, mount: HTMLDivElement, root: Root, editor: Editor
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'PointerEvent', 'FocusEvent']) {
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  dom.window.HTMLElement.prototype.attachEvent = () => {}
  dom.window.HTMLElement.prototype.detachEvent = () => {}
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  closeCanvasActions(editor)
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})
function open(text = 'Hello', sibling = false) {
  const doc = blank('Edit'), layer = node('text', 0, 0, 160, 40)
  layer.text = text
  layer.fontSize = 16
  layer.textStyle = defaultTextStyle()
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  if (sibling) {
    const shape = node('rectangle', 200, 0, 20, 20)
    doc.nodes[shape.id] = shape
    doc.pages[0].children.push(shape.id)
  }
  editor = new Editor(doc)
  editor.select([layer.id])
  return layer
}
async function render() {
  const layer = editor.state.doc.nodes[editor.state.selection[0]]
  await act(async () => root.render(<CanvasTextEditor node={layer} document={editor.state.doc} editor={editor} matrix={[1, 0, 0, 1, 0, 0]} onClose={vi.fn()} onPreview={vi.fn()} />))
  const input = mount.querySelector('textarea')!
  expect(document.activeElement).toBe(input)
  return input
}
async function press(input: HTMLTextAreaElement, value: string, code: string, modifiers: KeyboardEventInit = {}) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: value, code, bubbles: true, cancelable: true, ...modifiers }))
  })
}


test.each(['pointercancel','lostpointercapture','window-blur','other-pointer','context-menu'] as const)('#6497 SVG drag stops for %s without changing text or history', async reason => {
  const layer = open('ABCDEFGHIJKLMNO')
  const input = await render()
  const svg = mount.querySelector('.rich-text-editor svg') as SVGSVGElement
  expect(svg).not.toBeNull()
  Object.defineProperty(svg,'getScreenCTM',{value:()=>null})
  Object.defineProperty(svg,'setPointerCapture',{value:vi.fn()})
  const pointer = async(type:string,x:number,id=7,buttons=1)=>{
    await act(async()=>{
      const ev=new dom.window.MouseEvent(type,{clientX:x,clientY:8,button:0,buttons,bubbles:true,cancelable:true})
      Object.defineProperty(ev,'pointerId',{value:id})
      svg.dispatchEvent(ev)
    })
  }
  const range=()=>[input.selectionStart,input.selectionEnd]
  const before=editor.authoredDocument
  await pointer('pointerdown',5)
  await pointer('pointermove',55)
  const selected=range()
  expect(selected[1]-selected[0]).toBeGreaterThan(0)
  if(reason==='window-blur') await act(async()=>dom.window.dispatchEvent(new dom.window.Event('blur')))
  else if(reason==='other-pointer') await pointer('pointermove',115,8)
  else if(reason==='context-menu') await act(async()=>svg.dispatchEvent(new dom.window.MouseEvent('contextmenu',{clientX:55,clientY:8,button:2,bubbles:true,cancelable:true})))
  else await pointer(reason,55,7,0)
  if(reason!=='other-pointer')await pointer('pointermove',115,7,0)
  console.log('SVG_DRAG_6497',JSON.stringify({reason,selected,after:range()}))
  expect(range()).toEqual(selected)
  if(reason==='other-pointer') {
    await pointer('pointercancel',115,8,0)
    await pointer('lostpointercapture',115,8,0)
    await pointer('pointerup',115,8,0)
    await pointer('pointermove',95,7)
    expect(range()).not.toEqual(selected)
  }
  await pointer('pointerup',95,7,0)
  const last=range()
  await pointer('pointermove',120,7,0)
  expect(range()).toEqual(last)
  if(reason!=='context-menu') {
    await pointer('pointerdown',35,9)
    await pointer('pointermove',105,9)
    expect(range()[1]-range()[0]).toBeGreaterThan(0)
    await pointer('pointerup',105,9,0)
  }
  expect(editor.authoredDocument).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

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

const bootstrapDom = await vi.hoisted(async () => {
 const { JSDOM } = await import('jsdom')
 const initial = new JSDOM('<!doctype html><html><body></body></html>')
 for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
 return initial
})
bootstrapDom.window.close()
let dom: JSDOM, mount: HTMLDivElement, root: Root, editor: Editor
const closed=vi.fn()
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
  interfacePreference.set({locale:'zh-CN',uiMode:'figma'})
  closed.mockClear()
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
  await act(async () => root.render(<CanvasTextEditor node={layer} document={editor.state.doc} editor={editor} matrix={[1, 0, 0, 1, 0, 0]} onClose={closed} onPreview={vi.fn()} />))
  const input = mount.querySelector('textarea')!
  expect(document.activeElement).toBe(input)
  return input
}
async function press(input: HTMLTextAreaElement, value: string, code: string, modifiers: KeyboardEventInit = {}) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: value, code, bubbles: true, cancelable: true, ...modifiers }))
  })
}



async function selectRange(input:HTMLTextAreaElement) {
 await act(async()=>{
  input.focus();input.setSelectionRange(0,input.value.length)
  input.dispatchEvent(new Event('select',{bubbles:true}));document.dispatchEvent(new Event('selectionchange',{bubbles:true}))
 })
 expect(mount.querySelector('[data-testid="canvas-text-toolbar"]')).not.toBeNull()
}
test.each(['选中文字字号','选中文字字重'] as const)('#6497 Escape from %s retains canvas edit session',async label=>{
 const layer=open('ABCDEFGHI'),input=await render()
 await selectRange(input)
 const field=mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
 expect(field).not.toBeNull()
 const before=editor.authoredDocument
 await act(async()=>field.focus())
 await act(async()=>{Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value')!.set!.call(field,label==='选中文字字号'?'32':'700');field.dispatchEvent(new Event('input',{bubbles:true}))})
 expect(field.value).toBe(label==='选中文字字号'?'32':'700')
 if(label==='选中文字字重')expect(mount.querySelector('button[aria-label="粗体"]')?.getAttribute('aria-pressed')).toBe('true')
 await act(async()=>field.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 console.log('TEXT_FIELD_ESCAPE_6497',JSON.stringify({label,closed:closed.mock.calls.length,focused:document.activeElement===input,authoredChanged:editor.authoredDocument!==before}))
 expect(closed).not.toHaveBeenCalled()
 expect(document.activeElement).toBe(input)
 expect(editor.authoredDocument).toBe(before)
 expect(input.selectionStart).toBe(0)
 expect(input.selectionEnd).toBe(layer.text.length)
 expect(field.value).toBe(label==='选中文字字号'?'16':'400')
})

test.each([['选中文字字号','32','Enter'],['选中文字字号','28','blur'],['选中文字字重','700','Enter'],['选中文字字重','650','blur']] as const)('#6497 numeric %s commits %s on %s without closing the session',async(label,value,exit)=>{
 const layer=open('ABCDEFGHI'),input=await render();await selectRange(input)
 const field=mount.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
 const before=editor.authoredDocument
 await act(async()=>field.focus())
 await act(async()=>{Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value')!.set!.call(field,value);field.dispatchEvent(new Event('input',{bubbles:true}))})
 if(exit==='Enter')await act(async()=>field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})))
 else await act(async()=>input.focus())
 expect(closed).not.toHaveBeenCalled();expect(editor.authoredDocument).toBe(before)
 await act(async()=>{const done=[...mount.querySelectorAll<HTMLButtonElement>('[data-testid="canvas-text-toolbar"] button')].find(b=>b.textContent?.trim()==='完成')!;expect(done).toBeTruthy();done.click()})
 expect(closed).toHaveBeenCalledTimes(1)
 const after=editor.authoredDocument.nodes[layer.id]
 if(label==='选中文字字号'){expect(after.textRuns?.length).toBeGreaterThan(0);expect(after.textRuns?.every(run=>run.fontSize===Number(value))).toBe(true);expect(after.textRuns?.[0].start).toBe(0);expect(after.textRuns?.at(-1)?.end).toBe(layer.text.length)}
 else expect(after.textStyle?.weight).toBe(Number(value))
 expect(after.text).toBe(layer.text)
 await act(async()=>editor.undo());expect(editor.authoredDocument).toEqual(before)
})
test('#6497 weight Escape reverts only the field preview and keeps an earlier italic edit',async()=>{
 const layer=open('ABCDEFGHI'),input=await render();await selectRange(input)
 await act(async()=>mount.querySelector<HTMLButtonElement>('button[aria-label="斜体"]')!.click())
 const field=mount.querySelector<HTMLInputElement>('input[aria-label="选中文字字重"]')!
 expect(mount.querySelector('button[aria-label="斜体"]')?.getAttribute('aria-pressed')).toBe('true')
 await act(async()=>field.focus())
 await act(async()=>{Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value')!.set!.call(field,'700');field.dispatchEvent(new Event('input',{bubbles:true}))})
 expect(mount.querySelector('button[aria-label="粗体"]')?.getAttribute('aria-pressed')).toBe('true')
 await act(async()=>field.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 expect(mount.querySelector('button[aria-label="斜体"]')?.getAttribute('aria-pressed')).toBe('true')
 expect(mount.querySelector('button[aria-label="粗体"]')?.getAttribute('aria-pressed')).toBe('false')
 expect(closed).not.toHaveBeenCalled()
 await act(async()=>[...mount.querySelectorAll<HTMLButtonElement>('[data-testid="canvas-text-toolbar"] button')].find(b=>b.textContent?.trim()==='完成')!.click())
 expect(editor.authoredDocument.nodes[layer.id].textStyle?.italic).toBe(true)
 expect(editor.authoredDocument.nodes[layer.id].textStyle?.weight).toBe(400)
})

test('#6497 Sketch collapsed-caret weight Escape preserves previous typing style and next text',async()=>{
 interfacePreference.set({locale:'zh-CN',uiMode:'sketch'})
 const layer=open('ABCDEFGHI'),input=await render()
 await act(async()=>{input.focus();input.setSelectionRange(2,2);input.dispatchEvent(new Event('select',{bubbles:true}));document.dispatchEvent(new Event('selectionchange',{bubbles:true}))})
 await act(async()=>mount.querySelector<HTMLButtonElement>('button[aria-label="斜体"]')!.click())
 const field=mount.querySelector<HTMLInputElement>('input[aria-label="选中文字字重"]')!
 await act(async()=>field.focus())
 await act(async()=>{Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype,'value')!.set!.call(field,'700');field.dispatchEvent(new Event('input',{bubbles:true}))})
 expect(mount.querySelector('button[aria-label="粗体"]')?.getAttribute('aria-pressed')).toBe('true')
 await act(async()=>field.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})))
 expect(closed).not.toHaveBeenCalled()
 expect(input.selectionStart).toBe(2);expect(input.selectionEnd).toBe(2)
 expect(mount.querySelector('button[aria-label="斜体"]')?.getAttribute('aria-pressed')).toBe('true')
 expect(mount.querySelector('button[aria-label="粗体"]')?.getAttribute('aria-pressed')).toBe('false')
 await act(async()=>{Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype,'value')!.set!.call(input,'ABXCDEFGHI');input.setSelectionRange(3,3);input.dispatchEvent(new Event('input',{bubbles:true}))})
 await act(async()=>[...mount.querySelectorAll<HTMLButtonElement>('[data-testid="canvas-text-toolbar"] button')].find(b=>b.textContent?.trim()==='完成')!.click())
 const after=editor.authoredDocument.nodes[layer.id]
 const run=after.textRuns?.find(r=>r.start<=2&&r.end>2)
 expect(after.text).toBe('ABXCDEFGHI');expect(run?.italic).toBe(true);expect(run?.weight??after.textStyle?.weight).toBe(400)
})

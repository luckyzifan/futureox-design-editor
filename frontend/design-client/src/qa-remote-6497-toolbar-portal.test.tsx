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
test.each(['app-select-menu','figma-font-style-menu'] as const)('#6497 actual %s portal keeps editing active when its option gains focus',async cls=>{
 const layer=open('ABCDEFGHI'),input=await render()
 await selectRange(input)
 const selector=cls==='app-select-menu'?'button[aria-label="选中文字字体"]':'button[data-testid="rich-text-font-style-select"]'
 const trigger=mount.querySelector<HTMLButtonElement>(selector)!
 expect(trigger).not.toBeNull()
 const before=editor.authoredDocument
 await act(async()=>trigger.click())
 const menu=document.querySelector<HTMLElement>('.'+cls)!
 expect(menu).not.toBeNull()
 const option=menu.querySelector<HTMLButtonElement>('button[role="option"]')!
 expect(option).not.toBeNull()
 await act(async()=>option.focus())
 console.log('TEXT_POPUP_6497',JSON.stringify({cls,closed:closed.mock.calls.length,focus:document.activeElement===option,docChanged:editor.authoredDocument!==before}))
 expect(closed).not.toHaveBeenCalled()
 expect(editor.authoredDocument).toBe(before)
 expect(input.selectionEnd).toBe(layer.text.length)
 await act(async()=>option.click())
 expect(closed).not.toHaveBeenCalled()
 expect(document.querySelector('.'+cls)).toBeNull()
 await act(async()=>input.focus())
 expect(document.activeElement).toBe(input)
})

test('unrelated font menu outside the active toolbar still commits on focus',async()=>{
 const layer=open('ABCDEFGHI'),input=await render()
 await selectRange(input)
 const unrelated=document.createElement('div');unrelated.className='app-select-menu'
 const item=document.createElement('button');unrelated.append(item);document.body.append(unrelated)
 await act(async()=>item.focus())
 expect(closed).toHaveBeenCalledTimes(1)
 unrelated.remove()
})

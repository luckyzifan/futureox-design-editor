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

test('Windows Figma aligns the edited text without closing it or touching adjacent layers', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Win32' })
  const layer = open('Hello', true)
  const input = await render()
  const before = editor.state.doc
  const sibling = before.pages[0].children[1]
  input.setSelectionRange(0, layer.text.length)
  await press(input, 't', 'KeyT', { ctrlKey: true, altKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.align).toBe('center')
  expect(editor.state.doc.nodes[sibling]).toEqual(before.nodes[sibling])
  expect(document.activeElement).toBe(input)
  await press(input, 'z', 'KeyZ', { ctrlKey: true })
  expect(editor.state.doc.nodes[layer.id]).toEqual(before.nodes[layer.id])
  expect(editor.canUndo).toBe(false)

  interfacePreference.set({ figmaIgnoreTextShortcuts: true })
  await press(input, 'r', 'KeyR', { ctrlKey: true, altKey: true })
  expect(editor.state.doc.nodes[layer.id]).toEqual(before.nodes[layer.id])
})

test('editing text applies the Figma chords and Cmd+Z restores that step', async () => {
  const layer = open()
  const input = await render()
  input.setSelectionRange(0, layer.text.length)
  await press(input, '<', 'Comma', { metaKey: true, shiftKey: true })
  expect(editor.state.doc.nodes[layer.id].fontSize).toBe(15)
  await press(input, 'z', 'KeyZ', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].fontSize).toBe(16)
  expect(editor.canUndo).toBe(false)

  input.setSelectionRange(0, layer.text.length)
  await press(input, 'u', 'KeyU', { altKey: true })
  expect(editor.state.doc.nodes[layer.id].textRuns).toEqual([{ start: 0, end: 5, underline: true }])
  await press(input, 'z', 'KeyZ', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].textRuns).toBeUndefined()

  input.setSelectionRange(0, layer.text.length)
  await press(input, '*', 'Digit8', { metaKey: true, shiftKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBe('bullet')
  expect(editor.state.doc.nodes[layer.id].text).toBe('Hello')
  await press(input, 'z', 'KeyZ', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBeUndefined()
  expect(editor.state.doc.nodes[layer.id].text).toBe('Hello')
  await press(input, '*', 'Digit8', { metaKey: true, shiftKey: true })
  await press(input, ']', 'BracketRight', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.listLevel).toBe(1)
  expect(editor.state.doc.pages[0].children).toEqual([layer.id])
  await press(input, '[', 'BracketLeft', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.listLevel).toBeUndefined()
  expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBe('bullet')
})

test.each([
  { name: 'font size', key: 'Dead', code: 'Equal', modifiers: { metaKey: true, shiftKey: true }, read: (layer: ReturnType<typeof node>) => layer.fontSize, expected: 17 },
  { name: 'font weight', key: 'ß', code: 'Minus', modifiers: { metaKey: true, altKey: true }, read: (layer: ReturnType<typeof node>) => layer.textStyle?.weight, expected: 300 },
  { name: 'letter spacing', key: 'Dead', code: 'Equal', modifiers: { altKey: true }, read: (layer: ReturnType<typeof node>) => layer.textStyle?.letterSpacing, expected: .16 },
  { name: 'line height', key: '?', code: 'Minus', modifiers: { altKey: true, shiftKey: true }, read: (layer: ReturnType<typeof node>) => layer.textStyle?.lineHeight, expected: 1.2875 },
  { name: 'underline', key: 'Dead', code: 'KeyU', modifiers: { altKey: true }, read: (layer: ReturnType<typeof node>) => layer.textRuns?.[0].underline, expected: true },
])('German Figma keyboard applies $name and undoes it in one step', async ({ key, code, modifiers, read, expected }) => {
  interfacePreference.set({ uiMode: 'figma', figmaKeyboardLayout: 'de-qwertz' })
  const layer = open()
  const input = await render()
  input.setSelectionRange(0, layer.text.length)
  const before = editor.state.doc
  await press(input, key, code, modifiers)
  expect(read(editor.state.doc.nodes[layer.id])).toBe(expected)
  expect(editor.state.doc.nodes[layer.id].text).toBe('Hello')
  await press(input, 'z', 'KeyZ', { metaKey: true })
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('German Figma keyboard indents a list and still reorders plain text', async () => {
  interfacePreference.set({ uiMode: 'figma', figmaKeyboardLayout: 'de-qwertz' })
  const layer = open('List', true)
  const input = await render()
  const order = [...editor.state.doc.pages[0].children]
  await press(input, 'ä', 'Quote', { metaKey: true })
  expect(editor.state.doc.pages[0].children).toEqual([...order].reverse())
  await press(input, 'z', 'KeyZ', { metaKey: true })
  await act(async () => editor.update([layer.id], n => { n.textStyle = { ...defaultTextStyle(), list: 'bullet' } }, 'Bullet list'))
  input.setSelectionRange(0, layer.text.length)
  await press(input, 'ä', 'Quote', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.listLevel).toBe(1)
  expect(editor.state.doc.pages[0].children).toEqual(order)
  await press(input, 'ö', 'Semicolon', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.listLevel).toBeUndefined()
  await press(input, 'z', 'KeyZ', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.listLevel).toBe(1)
})

test.each([
  { digit: '8', printable: '(', list: 'bullet' },
  { digit: '7', printable: '/', list: 'ordered' },
] as const)('German Figma keyboard applies the $list list and one undo clears it', async ({ digit, printable, list }) => {
  interfacePreference.set({ uiMode: 'figma', figmaKeyboardLayout: 'de-qwertz' })
  const layer = open('One\nTwo')
  const input = await render()
  input.setSelectionRange(0, layer.text.length)
  await press(input, printable, `Digit${digit}`, { metaKey: true, shiftKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBe(list)
  expect(editor.state.doc.nodes[layer.id].text).toBe('One\nTwo')
  await press(input, 'z', 'KeyZ', { metaKey: true })
  expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBeUndefined()
  expect(editor.canUndo).toBe(false)
})

test('bracket chords reorder a layer that is not a list', async () => {
  const layer = open('Hello', true)
  const before = [...editor.state.doc.pages[0].children]
  const input = await render()
  await press(input, ']', 'BracketRight', { metaKey: true })
  expect(editor.state.doc.pages[0].children).toEqual([before[1], before[0]])
  expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBeUndefined()
  expect(editor.state.doc.nodes[layer.id].fontSize).toBe(16)
})

test('Cmd and Option arrow chords move the caret on the authored lines', async () => {
  const layer = open('First line\nSecond line')
  const input = await render()
  input.setSelectionRange(3, 3)
  await press(input, 'ArrowLeft', 'ArrowLeft', { metaKey: true })
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0])
  await press(input, 'ArrowRight', 'ArrowRight', { metaKey: true })
  expect([input.selectionStart, input.selectionEnd]).toEqual([10, 10])
  await press(input, 'ArrowDown', 'ArrowDown', { metaKey: true })
  expect([input.selectionStart, input.selectionEnd]).toEqual([layer.text.length, layer.text.length])
  await press(input, 'ArrowUp', 'ArrowUp', { metaKey: true })
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 0])
  input.setSelectionRange(2, 2)
  await press(input, 'ArrowRight', 'ArrowRight', { altKey: true })
  expect(input.selectionStart).toBe(5)
  await press(input, 'ArrowLeft', 'ArrowLeft', { altKey: true })
  expect(input.selectionStart).toBe(0)
  input.setSelectionRange(13, 13)
  await press(input, 'ArrowUp', 'ArrowUp', { altKey: true })
  expect(input.selectionStart).toBe(11)
  await press(input, 'ArrowDown', 'ArrowDown', { altKey: true })
  expect(input.selectionStart).toBe(layer.text.length)
})

test('#6155 arrows traverse mixed BiDi boundaries visually instead of oscillating at LTR/RTL edges', async () => {
  const layer = open('abc שלום')
  editor.update([layer.id], n => { n.textStyle = { ...defaultTextStyle(), direction: 'ltr' } }, 'mixed BiDi fixture')
  const input = await render()
  const setCaret = async (offset: number) => {
    await act(async () => {
      input.setSelectionRange(offset, offset)
      input.dispatchEvent(new Event('select', { bubbles: true }))
    })
  }
  await setCaret(0)
  const right: number[] = []
  for (let i = 0; i < 8; i++) {
    await press(input, 'ArrowRight', 'ArrowRight')
    right.push(input.selectionStart)
  }
  expect(right).toEqual([1, 2, 3, 8, 7, 6, 5, 4])
  await press(input, 'ArrowRight', 'ArrowRight')
  expect(input.selectionStart).toBe(4)
  const left: number[] = []
  for (let i = 0; i < 8; i++) {
    await press(input, 'ArrowLeft', 'ArrowLeft')
    left.push(input.selectionStart)
  }
  expect(left).toEqual([5, 6, 7, 8, 3, 2, 1, 0])

  await setCaret(7)
  await press(input, 'ArrowLeft', 'ArrowLeft')
  expect(input.selectionStart).toBe(8)
  await press(input, 'ArrowLeft', 'ArrowLeft')
  expect(input.selectionStart).toBe(3)

  await setCaret(0)
  const wordRight: number[] = []
  for (let i = 0; i < 3; i++) {
    await press(input, 'ArrowRight', 'ArrowRight', { altKey: true })
    wordRight.push(input.selectionStart)
  }
  expect(wordRight).toEqual([3, 8, 4])
  await press(input, 'ArrowRight', 'ArrowRight', { altKey: true })
  expect(input.selectionStart).toBe(4)
})

test('Cmd+K focuses the hyperlink field and keeps the selected range for the link', async () => {
  const layer = open('Visit Figma Docs Now')
  const input = await render()
  input.setSelectionRange(6, 16)
  const chord = new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true })
  await act(async () => { input.dispatchEvent(chord) })
  expect(chord.defaultPrevented).toBe(true)
  const link = mount.querySelector<HTMLInputElement>('input[type="url"]')!
  expect(link).not.toBeNull()
  expect(document.activeElement).toBe(link)
  await act(async () => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(link, 'https://figma.com/docs')
    link.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(mount.querySelector('textarea')).toBe(input)
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  })
  const committed = editor.state.doc.nodes[layer.id]
  expect(committed.text).toBe('Visit Figma Docs Now')
  expect(committed.textRuns).toEqual([expect.objectContaining({ start: 6, end: 16, link: 'https://figma.com/docs' })])
})

test('Tab in plain canvas text inserts a tab at the caret and syncs the caret', async () => {
  const layer = open('Hello')
  const input = await render()
  input.setSelectionRange(2, 2)
  const tab = new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true })
  await act(async () => { input.dispatchEvent(tab) })
  expect(tab.defaultPrevented).toBe(true)
  expect(input.value).toBe('He\tllo')
  expect([input.selectionStart, input.selectionEnd]).toEqual([3, 3])
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(editor.state.doc.nodes[layer.id].text).toBe('He\tllo')
})

import { kernelTextLayout } from './kernel/picking'
test('#6497 right/left cross hard line boundary instead of trapping at mixed visual edges',async()=>{
 const layer=open('abc שלום\nabc שלום')
 editor.update([layer.id],n=>{n.width=160;n.height=120;n.textStyle={...defaultTextStyle(),direction:'ltr',wrap:false}},'multiline mixed')
 const area=await render()
 await act(async()=>{area.setSelectionRange(0,0);area.dispatchEvent(new Event('select',{bubbles:true}))})
 for(let i=0;i<8;i++)await press(area,'ArrowRight','ArrowRight')
 expect(area.selectionStart).toBe(4)
 await press(area,'ArrowRight','ArrowRight');expect(area.selectionStart).toBe(9)
 await press(area,'ArrowLeft','ArrowLeft');expect(area.selectionStart).toBe(4)
 await act(async()=>{area.setSelectionRange(0,0);area.dispatchEvent(new Event('select',{bubbles:true}))})
 for(let i=0;i<3;i++)await press(area,'ArrowRight','ArrowRight',{altKey:true})
 expect(area.selectionStart).toBe(4)
 await press(area,'ArrowRight','ArrowRight',{altKey:true});expect(area.selectionStart).toBe(9)
})
test('#6497 reaching a mixed soft line end keeps first-line affinity until actual cross-line movement',async()=>{
 const layer=open('abc שלום abc שלום')
 const candidates=[95,100,105,110,115,120,125,130,140,150,160]
 let layout:ReturnType<typeof kernelTextLayout>|undefined
 for(const width of candidates){
  editor.update([layer.id],n=>{n.width=width;n.height=120;n.textStyle={...defaultTextStyle(),direction:'ltr',wrap:true}},'soft mixed fixture')
  const actual=kernelTextLayout(editor.state.doc.nodes[layer.id],true)
  console.log('soft candidate',width,actual.lines.map(l=>[l.start,l.end]),actual.glyphs.map(g=>[g.cluster,!!g.rtl]))
  const first=actual.lines[0],second=actual.lines[1]
  if(second&&first.end===second.start&&actual.glyphs.some(g=>g.cluster>=first.start&&g.cluster<first.end&&g.rtl)&&actual.glyphs.some(g=>g.cluster>=first.start&&g.cluster<first.end&&!g.rtl)){layout=actual;break}
 }
 expect(layout).toBeDefined()
 const first=layout!.lines[0],second=layout!.lines[1]
 const area=await render()
 const y=()=>Number(mount.querySelector('svg rect[fill="#7755dd"]')!.getAttribute('y'))
 await act(async()=>{area.setSelectionRange(0,0);area.dispatchEvent(new Event('select',{bubbles:true}))})
 let sawBoundary=false,crossed=false
 for(let i=0;i<first.end+3;i++){
  await press(area,'ArrowRight','ArrowRight')
  if(area.selectionStart===first.end&&!sawBoundary){sawBoundary=true;expect(y()).toBeCloseTo(first.y,2)}
  else if(y()>first.y+1){crossed=true;expect(y()).toBeCloseTo(second.y,2);break}
 }
 expect(sawBoundary).toBe(true);expect(crossed).toBe(true)
})

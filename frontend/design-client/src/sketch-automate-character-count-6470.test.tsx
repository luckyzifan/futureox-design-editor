// Mounted text editor plus real Editor/WASM. jsdom keyboard events, not macOS key delivery.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { buildSketchPluginBundle } from './plugins/rich-host/sketch-plugin'
import { openPlugin } from './plugins/rich-host/index'
import { adaptAutomateCharacterCount } from './plugins/rich-host/sketch-automate-character-count'
import { activeTextEditSession, registerActiveTextEdit } from './active-text-edit'
import { encodeDocumentBinary } from './kernel/binfmt'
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


const original = "var onRun = function(context) {\n\n    var ga = require(\"../modules/Google_Analytics\");\n    ga(\"Type\");\n\n    var document = context.document;\n    var selection = context.selection;\n    var text = selection.firstObject();\n\n    if (selection.count() != 1 || !text || text.class() != \"MSTextLayer\") {\n        document.showMessage(\"Please select a text layer.\");\n        return;\n    }\n\n    if (text.isEditingText()) {\n        var count = text.editingDelegate().textView().selectedRange().length;\n        document.showMessage(`Selected Character Count: ${count}.`);\n    }\n    else {\n        var count = text.stringValue().length();\n        document.showMessage(`Character Count: ${count}.`);\n    }\n\n};\n"

const manifest = {name:'Automate Sketch',identifier:'com.ashung.hung.automate_sketch',version:'96.3.20230530',commands:[{identifier:'character_count',name:'Character Count',script:'Text/Character_Count.js',handler:'onRun'}]}
const bundle = () => buildSketchPluginBundle(manifest,new Map([['Text/Character_Count.js',original],['modules/Google_Analytics.js','module.exports=function(){}']]))
async function count(expected: string) {
  const notices: string[] = [], fd=encodeDocumentBinary(editor.authoredDocument)
  const run=await openPlugin(editor,bundle(),{command:'character_count',onNotify:n=>notices.push(n),onClose:n=>notices.push(n)})
  run.close();expect(notices).toContain(expected)
  expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(fd);expect(editor.canUndo).toBe(false)
}
test('exact released source uses JS length only for pinned author command',()=>{
  open()
  expect(adaptAutomateCharacterCount(manifest.identifier,manifest.version,'Text/Character_Count.js',original)).toBe(original.replace('text.stringValue().length()','text.stringValue().length'))
  for(const [id,version,path,source] of [
    ['another',manifest.version,'Text/Character_Count.js',original],
    [manifest.identifier,'other','Text/Character_Count.js',original],
    [manifest.identifier,manifest.version,'another.js',original],
    [manifest.identifier,manifest.version,'Text/Character_Count.js',original+' '],
  ]) expect(adaptAutomateCharacterCount(id,version,path,source)).toBe(source)
})
test('original command counts full UTF-16 text, mounted range, caret and text edit teardown',async()=>{
  const layer=open('Hi😀中文')
  await count('Character Count: 6.')
  const input=await render()
  await act(async()=>{input.setSelectionRange(2,6);input.dispatchEvent(new Event('select',{bubbles:true}));input.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowRight',bubbles:true}))})
  expect(activeTextEditSession(editor,layer.id)?.selection()).toEqual([2,6])
  await count('Selected Character Count: 4.')
  await act(async()=>{input.setSelectionRange(2,2);input.dispatchEvent(new Event('select',{bubbles:true}));input.dispatchEvent(new KeyboardEvent('keyup',{key:'ArrowRight',bubbles:true}))})
  expect(activeTextEditSession(editor,layer.id)?.selection()).toEqual([2,2])
  await count('Selected Character Count: 0.')
  await act(async()=>root.render(null))
  expect(activeTextEditSession(editor,layer.id)).toBeNull()
  await count('Character Count: 6.')
})

test('stale text edit generation does not expose range or change the primitive string API',async()=>{
  const layer=open('Hi😀中文')
  const stop=registerActiveTextEdit(editor,{nodeId:layer.id,editorSession:editor.sessionGeneration-1,isActive:()=>true,selection:()=>[0,2],applyStyle:()=>false})
  try{
    await count('Character Count: 6.')
    const check=buildSketchPluginBundle({name:'Primitive string probe',identifier:'qa.sketch.primitive',commands:[{identifier:'run',name:'Run',script:'code.js',handler:'onRun'}]},new Map([['code.js',`function onRun(context){var t=context.selection[0];if(typeof t.stringValue()!=='string'||t.stringValue().length!==6||t.isEditingText())throw Error('legacy contract changed')}`]]))
    const r=await openPlugin(editor,check);r.close()
  }finally{stop()}
})
test('invalid active range fails closed without changing the document',async()=>{
  const layer=open('Hi😀中文'),fd=encodeDocumentBinary(editor.authoredDocument)
  const stop=registerActiveTextEdit(editor,{nodeId:layer.id,editorSession:editor.sessionGeneration,isActive:()=>true,selection:()=>[5,2],applyStyle:()=>false})
  try{
    await expect(openPlugin(editor,bundle(),{command:'character_count'})).rejects.toMatchObject({code:'invalid_value'})
    expect(encodeDocumentBinary(editor.authoredDocument)).toEqual(fd);expect(editor.canUndo).toBe(false)
  }finally{stop()}
})

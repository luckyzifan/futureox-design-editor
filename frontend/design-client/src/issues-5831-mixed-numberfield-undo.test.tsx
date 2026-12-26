import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { MixedNumberField } from './MixedNumberField'
import { interfacePreference } from './interface-preference'
import { nudgePreference } from './nudge-preference'
import { propertyExpression } from './numeric-expression'
import { blank, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'
import { commitPendingEdits, commitPendingEditsAtPointer, hasPendingEdits } from './pending-edits'
import { setNodePosition } from './selection-properties'
import { installDom, installTestGlobals } from './test-dom'

const DOM_GLOBALS = [
  'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node',
  'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement',
] as const
// React selects its input-event plugin when first imported; install a DOM
// before the static imports above evaluate, then swap in a fresh one per test.
const bootstrap = await vi.hoisted(async () => {
  const { installDom } = await import('./test-dom')
  return installDom([
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node',
    'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'SVGElement',
  ])
})
bootstrap.window.close()

let dom: ReturnType<typeof installDom>
let root: Root
let mount: HTMLDivElement
let editor: Editor
let leftId: string
let rightId: string
let errors: unknown[][]

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  nudgePreference.reset()
  dom = installDom([...DOM_GLOBALS])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const doc: DesignDocument = blank('117')
  // Two rectangles at different X: the inspector renders the mixed branch.
  const left = node('rectangle', 100, 0, 40, 40)
  left.name = '左侧矩形'
  const right = node('rectangle', 220, 0, 40, 40)
  right.name = '右侧矩形'
  doc.nodes = { [left.id]: left, [right.id]: right }
  doc.pages[0].children = [left.id, right.id]
  leftId = left.id
  rightId = right.id
  editor = new Editor(doc)
  editor.select([leftId, rightId])
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  errors = []
  const original = console.error.bind(console)
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args); original(...args) })
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  expect(errors).toEqual([])
})

function selectionX() {
  return [editor.state.doc.nodes[leftId].transform[4], editor.state.doc.nodes[rightId].transform[4]]
}

function Harness() {
  const state = useSyncExternalStore(editor.subscribe, editor.snapshot)
  const ids = state.selection.filter(id => state.doc.nodes[id]?.kind === 'rectangle')
  return <PendingEditContext.Provider value={editor}>
    <MixedNumberField label="X" unit="length" diagnosticFamily={2} value={undefined}
      min={-1e6} max={1e6} bases={ids.map(id => state.doc.nodes[id].transform[4])}
      onExpression={expression => editor.updateProperties(ids, node => {
        setNodePosition(node, 'x', propertyExpression(expression, node.transform[4], 'length'), editor.state.doc)
      }, '修改 X')}
      onChange={() => {}} />
  </PendingEditContext.Provider>
}

async function focusMixedField() {
  await act(async () => root.render(<Harness />))
  const input = mount.querySelector<HTMLInputElement>('label.number-field.mixed-field input')!
  await act(async () => input.focus())
  expect(document.activeElement).toBe(input)
  return input
}

function key(input: HTMLInputElement, descriptor: { key: string; code?: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }) {
  return new dom.window.KeyboardEvent('keydown', {
    key: descriptor.key, code: descriptor.code ?? descriptor.key, bubbles: true, cancelable: true,
    metaKey: !!descriptor.metaKey, ctrlKey: !!descriptor.ctrlKey, shiftKey: !!descriptor.shiftKey,
  })
}

test('#5831 arrow nudges in a focused mixed field then Cmd+Z undoes the document transforms', async () => {
  const input = await focusMixedField()
  expect(input.value).toBe('')
  expect(input.getAttribute('placeholder')).toBe('Mixed')
  for (let index = 0; index < 3; index++) {
    const event = key(input, { key: 'ArrowUp', code: 'ArrowUp' })
    await act(async () => { input.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
  }
  expect(selectionX()).toEqual([103, 223])
  const nudges = editor.state.version
  for (let index = 0; index < 3; index++) {
    const event = key(input, { key: 'z', code: 'KeyZ', metaKey: true })
    await act(async () => { input.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
  }
  expect(editor.state.version).toBe(nudges + 3)
  expect(selectionX()).toEqual([100, 220])
  expect(document.activeElement).toBe(input)
})

test('#5831 Cmd+Shift+Z redoes the nudges undone from a focused mixed field', async () => {
  const input = await focusMixedField()
  for (let index = 0; index < 3; index++) {
    await act(async () => { input.dispatchEvent(key(input, { key: 'ArrowUp', code: 'ArrowUp' })) })
  }
  for (let index = 0; index < 3; index++) {
    await act(async () => { input.dispatchEvent(key(input, { key: 'z', code: 'KeyZ', metaKey: true })) })
  }
  expect(selectionX()).toEqual([100, 220])
  const base = editor.state.version
  for (let index = 0; index < 3; index++) {
    const event = key(input, { key: 'z', code: 'KeyZ', metaKey: true, shiftKey: true })
    await act(async () => { input.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
  }
  expect(editor.state.version).toBe(base + 3)
  expect(selectionX()).toEqual([103, 223])
})

test('#5831 clean focused mixed field routes the Edit-menu undo command to document history', async () => {
  const input = await focusMixedField()
  for (let index = 0; index < 3; index++) {
    await act(async () => { input.dispatchEvent(key(input, { key: 'ArrowUp', code: 'ArrowUp' })) })
  }
  expect(selectionX()).toEqual([103, 223])
  expect(editor.state.version).toBe(3)
  await act(async () => {
    await dispatchEditorCommand(editor, 'undo')
  })
  expect(selectionX()).toEqual([102, 222])
  expect(editor.state.message).toBe('撤销：修改 X')
  expect(document.activeElement).toBe(input)
})

test('#5831 a typed mixed draft keeps undo ownership: Cmd+Z neither undoes the document nor steals the key', async () => {
  const input = await focusMixedField()
  for (let index = 0; index < 2; index++) {
    await act(async () => { input.dispatchEvent(key(input, { key: 'ArrowUp', code: 'ArrowUp' })) })
  }
  expect(selectionX()).toEqual([102, 222])
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '2')
    input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  })
  const version = editor.state.version
  const event = key(input, { key: 'z', code: 'KeyZ', metaKey: true })
  await act(async () => { input.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(false)
  expect(editor.state.version).toBe(version)
  expect(input.value).toBe('2')
})

function scrubPointer(type:string,x:number,pointerId=1,extra:Record<string,unknown>={}){
 const event=new dom.window.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x})
 Object.assign(event,{pointerId,isPrimary:true,...extra})
 return event
}
async function scrubSteps(points:number[],finish:'pointerup'|'pointercancel'|'lostpointercapture'|'escape'='pointerup'){
 await focusMixedField()
 const handle=mount.querySelector<HTMLElement>('.mixed-field > .number-scrub')!
 await act(async()=>{handle.dispatchEvent(scrubPointer('pointerdown',100))})
 for(const point of points)await act(async()=>{handle.dispatchEvent(scrubPointer('pointermove',point))})
 if(finish==='escape')await act(async()=>{document.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))})
 else await act(async()=>{handle.dispatchEvent(scrubPointer(finish,points.at(-1)??100))})
}
test('#6501 ten one-pixel scrub steps equal a single +10 move and one undo',async()=>{
 await scrubSteps(Array.from({length:10},(_,i)=>101+i))
 expect(selectionX()).toEqual([110,230]);expect(editor.interactionActive).toBe(false)
 await act(async()=>editor.undo());expect(selectionX()).toEqual([100,220])
 expect(editor.canUndo).toBe(false)
 await act(async()=>editor.redo());expect(selectionX()).toEqual([110,230])
})
test('#6501 a single +10 move remains correct',async()=>{
 await scrubSteps([110]);expect(selectionX()).toEqual([110,230])
 await act(async()=>editor.undo());expect(selectionX()).toEqual([100,220])
})
test('#6501 reverse to origin produces no transform change or undo',async()=>{
 await scrubSteps([102,105,110,107,103,100])
 expect(selectionX()).toEqual([100,220]);expect(editor.canUndo).toBe(false);expect(editor.interactionActive).toBe(false)
})
test.each(['escape','pointercancel','lostpointercapture'] as const)('#6501 %s rolls back mixed scrub and releases transaction',async finish=>{
 await scrubSteps([101,105,110],finish)
 expect(selectionX()).toEqual([100,220]);expect(editor.canUndo).toBe(false);expect(editor.interactionActive).toBe(false)
})

test('#6501 other pointer cancel is ignored; owning pointer release commits exactly once',async()=>{
 await focusMixedField()
 const h=mount.querySelector<HTMLElement>('.mixed-field > .number-scrub')!
 await act(async()=>h.dispatchEvent(scrubPointer('pointerdown',100)))
 await act(async()=>h.dispatchEvent(scrubPointer('pointermove',105)))
 await act(async()=>h.dispatchEvent(scrubPointer('pointercancel',105,2)))
 await act(async()=>h.dispatchEvent(scrubPointer('pointermove',110)))
 await act(async()=>h.dispatchEvent(scrubPointer('pointerup',110)))
 expect(selectionX()).toEqual([110,230]);expect(editor.interactionActive).toBe(false)
 await act(async()=>editor.undo());expect(selectionX()).toEqual([100,220]);expect(editor.canUndo).toBe(false)
})
test('#6501 window blur cancels and a new gesture can start',async()=>{
 await focusMixedField()
 const h=mount.querySelector<HTMLElement>('.mixed-field > .number-scrub')!
 await act(async()=>h.dispatchEvent(scrubPointer('pointerdown',100)))
 await act(async()=>h.dispatchEvent(scrubPointer('pointermove',105)))
 await act(async()=>window.dispatchEvent(new dom.window.Event('blur')))
 expect(selectionX()).toEqual([100,220]);expect(editor.interactionActive).toBe(false)
 await act(async()=>h.dispatchEvent(scrubPointer('pointerdown',100)))
 await act(async()=>h.dispatchEvent(scrubPointer('pointermove',103)))
 await act(async()=>h.dispatchEvent(scrubPointer('pointerup',103)))
 expect(selectionX()).toEqual([103,223]);expect(editor.interactionActive).toBe(false)
})

async function typeMixed(input:HTMLInputElement,text:string){
  await act(async()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,text)
    input.dispatchEvent(new dom.window.Event('input',{bubbles:true}))
  })
}
function canvasTarget(){
  const canvas=document.createElement('div')
  canvas.dataset.testid='canvas';canvas.tabIndex=0;mount.append(canvas)
  return canvas
}
test.each([['abc','pointer'],['abc','blur'],['10+','pointer'],['10+','blur']] as const)('#6605 invalid mixed input %s settles via %s without document edits',async (text,via)=>{
    const input=await focusMixedField(),before=editor.state.doc
    await typeMixed(input,text)
    expect(hasPendingEdits(editor)).toBe(true)
    const canvas=canvasTarget()
    if(via==='pointer'){
      let settled=false
      await act(async()=>{settled=commitPendingEditsAtPointer(editor,canvas,input)})
      expect(settled).toBe(true)
    }else await act(async()=>canvas.focus())
    expect(hasPendingEdits(editor)).toBe(false)
    expect(input.value).toBe('')
    expect(editor.state.doc).toEqual(before)
    expect(commitPendingEdits(editor)).toBe(true)
    canvas.remove()
  await act(async()=>{await dispatchEditorCommand(editor,'group')})
  expect(editor.state.doc.nodes[editor.state.selection[0]].kind).toBe('group')
})
test('#6605 explicit invalid Enter retains the editable draft until Escape; valid pointer commits both targets once',async()=>{
  const input=await focusMixedField(),before=editor.state.doc
  await typeMixed(input,'abc')
  await act(async()=>input.dispatchEvent(key(input,{key:'Enter'})))
  expect(hasPendingEdits(editor)).toBe(true)
  expect(input.value).toBe('abc')
  expect(editor.state.doc).toEqual(before)
  await act(async()=>input.dispatchEvent(key(input,{key:'Escape'})))
  expect(hasPendingEdits(editor)).toBe(false)
  await act(async()=>input.focus())
  await typeMixed(input,'+=5')
  const canvas=canvasTarget()
  let settled=false
  await act(async()=>{settled=commitPendingEditsAtPointer(editor,canvas,input)})
  expect(settled).toBe(true)
  expect(selectionX()).toEqual([105,225])
  expect(hasPendingEdits(editor)).toBe(false)
  await act(async()=>editor.undo())
  expect(editor.state.doc).toEqual(before)
})

test('#6605 active composition vetoes canvas boundary until the IME ends',async()=>{
  const input=await focusMixedField(),before=editor.state.doc
  await act(async()=>input.dispatchEvent(new dom.window.CompositionEvent('compositionstart',{bubbles:true})))
  await typeMixed(input,'未')
  expect(hasPendingEdits(editor)).toBe(true)
  const target=canvasTarget()
  let settled=true
  await act(async()=>{settled=commitPendingEditsAtPointer(editor,target,input)})
  expect(settled).toBe(false)
  expect(hasPendingEdits(editor)).toBe(true)
  expect(editor.state.doc).toEqual(before)
  await act(async()=>input.dispatchEvent(new dom.window.CompositionEvent('compositionend',{bubbles:true,data:'未'})))
  await act(async()=>input.dispatchEvent(key(input,{key:'Escape'})))
  expect(hasPendingEdits(editor)).toBe(false)
  expect(editor.state.doc).toEqual(before)
})

test('#7880 stepping a typed addition keeps the explicit relative operation for expression consumers', async () => {
  const onExpression = vi.fn()
  await act(async () => root.render(<MixedNumberField label="X" value={undefined} bases={[100,220]}
    onExpression={onExpression} onChange={vi.fn()} />))
  const input = mount.querySelector<HTMLInputElement>('input')!
  await typeMixed(input,'+=10')
  await act(async () => { input.dispatchEvent(key(input, { key:'ArrowUp' })) })
  expect(onExpression).toHaveBeenCalledWith('+=(10)+1')
  expect([100,220].map(x => propertyExpression(onExpression.mock.calls[0][0], x))).toEqual([111,231])
})

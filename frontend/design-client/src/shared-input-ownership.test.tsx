// @vitest-environment jsdom
import { installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, test, expect, vi } from 'vitest'
import { AppSelect } from './AppSelect'
import { MenuSelect } from './MenuSelect'
import { AngleDial } from './AngleDial'
import { DraftInput } from './DraftInput'
import { Editor } from './engine'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { ScaleInspector } from './ScaleInspector'
import { registerPendingEdit } from './pending-edits'
import { EditableContextMenuHost, deferBlurForEditableContextMenu } from './EditableContextMenuHost'

let root: Root
let host: HTMLDivElement
let editor: Editor
beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  editor = new Editor(blank())
})
afterEach(() => {
  act(() => root.unmount())
  editor.dispose()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
function key(target: EventTarget, key: string, init?: KeyboardEventInit) {
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init })) })
}
const options = [{value: 'a', label: 'A'}, {value: 'b', label: 'B'}]
test.each(['Enter', ' '])('#7773 AppSelect owns %s, leaves IME alone and closes on window blur', accept => {
  const change = vi.fn(), outer = vi.fn()
  act(() => root.render(<form onKeyDown={outer}>
    <AppSelect value="a" options={options} onChange={change} menuHeader={<input />} />
  </form>))
  const trigger = host.querySelector('button')!
  key(trigger, 'Enter', { keyCode: 229 })
  expect(document.querySelector('[role=listbox]')).toBeNull()
  act(() => trigger.click())
  key(document.querySelector('input')!, 'Escape', {keyCode: 229})
  key(trigger, 'Escape', {isComposing: true})
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  key(trigger, 'ArrowDown')
  outer.mockClear()
  key(trigger, accept)
  expect(change).toHaveBeenCalledWith('b')
  expect(outer).not.toHaveBeenCalled()
  act(() => trigger.click())
  act(() => { window.dispatchEvent(new Event('blur')) })
  expect(document.querySelector('[role=listbox]')).toBeNull()
})
test.each(['input','textarea'])('#7773 read-only %s has only copy and select all, blur settles once', tag => {
  act(() => root.render(<EditableContextMenuHost />))
  const field = document.createElement(tag) as HTMLInputElement | HTMLTextAreaElement
  field.readOnly = true
  field.value = 'test'
  host.append(field)
  field.focus()
  field.select()
  const context = new MouseEvent('contextmenu', {bubbles:true,cancelable:true})
  act(() => { field.dispatchEvent(context) })
  expect(context.defaultPrevented).toBe(true)
  expect([...document.querySelectorAll<HTMLButtonElement>('[data-menu-command]:enabled')].map(item => item.dataset.menuCommand)).toEqual(['copy','selectAll'])
  const abandon = vi.fn()
  deferBlurForEditableContextMenu(field, abandon)
  act(() => { window.dispatchEvent(new Event('blur')) })
  expect(abandon).toHaveBeenCalledTimes(1)
  document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles:true }))
  expect(abandon).toHaveBeenCalledTimes(1)
})
test('#7788 MenuSelect only focuses its own list and yields to IME, blur and disabled changes', () => {
  const change = vi.fn(), open = vi.fn()
  const render = (disabled = false) => act(() => root.render(<>
    <div className="menu-select-menu"><button data-option-index="0" /></div>
    <MenuSelect label="demo" value="a" options={options} disabled={disabled} onChange={change} onOpenChange={open} />
  </>))
  render()
  const trigger = host.querySelector<HTMLButtonElement>('.menu-select-trigger')!
  act(() => trigger.click())
  const first = document.querySelector('[role=option]')!
  expect(document.activeElement).toBe(first)
  key(first, 'ArrowDown', {keyCode: 229})
  key(first, 'Escape', {isComposing:true})
  expect(document.activeElement).toBe(first)
  render(true)
  expect(open).toHaveBeenLastCalledWith(false)
  expect(document.querySelector('[role=listbox]')).toBeNull()
  render()
  act(() => trigger.click())
  act(() => { window.dispatchEvent(new Event('blur')) })
  expect(document.querySelector('[role=listbox]')).toBeNull()
  expect(change).not.toHaveBeenCalled()
  key(trigger,'Enter')
  key(document.activeElement!, 'ArrowDown')
  key(document.activeElement!, 'Enter')
  expect(change).toHaveBeenCalledWith('b')
})
test('#7788 invalid drafts stay editable without native UI, composition cannot submit or revert them', () => {
  const commit = vi.fn(), report = vi.spyOn(HTMLInputElement.prototype,'reportValidity')
  act(() => root.render(<DraftInput value="100" onCommit={commit} validate={v => /^\d+$/.test(v)} />))
  const input = host.querySelector('input')!
  const set = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', {bubbles:true}))
  })
  set('bad')
  key(input,'Enter')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(report).not.toHaveBeenCalled()
  set('20')
  key(input,'Escape',{keyCode:229})
  key(input,'Enter',{keyCode:229})
  expect(input.value).toBe('20')
  expect(commit).not.toHaveBeenCalled()
  key(input,'Enter')
  expect(commit).toHaveBeenCalledWith('20')
})
test('#7788 dials respect live permissions, pending edits and other gestures, and own keyboard history', () => {
  const change = vi.fn(() => { expect(editor.interactionActive).toBe(true) })
  act(() => root.render(<AngleDial label="angle" value={30} onChange={change} editor={editor}/>))
  const dial = host.querySelector('svg')!
  act(() => editor.setMutationRestriction('locked'))
  expect(dial.getAttribute('tabindex')).toBe('-1')
  expect(dial.getAttribute('aria-disabled')).toBe('true')
  key(dial,'ArrowRight')
  act(() => editor.setMutationRestriction())
  key(dial,'ArrowRight',{keyCode:229})
  editor.begin('other')
  key(dial,'ArrowRight')
  expect(editor.interactionActive).toBe(true)
  act(() => { editor.cancel() })
  const remove = registerPendingEdit(editor,{dirty:()=>true,commit:()=>false})
  key(dial,'ArrowRight')
  remove()
  expect(change).not.toHaveBeenCalled()
  key(dial,'ArrowRight')
  expect(change).toHaveBeenCalledWith(31)
  expect(editor.interactionActive).toBe(false)
})

test('#7773 dismissing with Escape returns to the field without committing', async () => {
  act(() => root.render(<><input /><EditableContextMenuHost /></>))
  const field = host.querySelector('input')!
  field.focus()
  act(() => { field.dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,cancelable:true})) })
  const abandon = vi.fn()
  deferBlurForEditableContextMenu(field, abandon)
  key(document.activeElement!, 'Escape', {keyCode:229})
  expect(document.querySelector('.editable-context-menu')).toBeTruthy()
  key(document.activeElement!, 'Escape')
  await Promise.resolve()
  expect(document.activeElement).toBe(field)
  expect(abandon).not.toHaveBeenCalled()
})


test('#7919 committing the scale field flushes other drafts without re-entering itself', () => {
  const doc = blank()
  const path = node('vector', 0, 0, 50, 20)
  path.network = {
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 50, y: 20 }],
    edges: [{ id: 'e', from: 'a', to: 'b' }], fillRule: 'nonzero',
  }
  doc.nodes[path.id] = path
  doc.pages[0].children = [path.id]
  editor.load(doc)
  editor.select([path.id])
  editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a', 'b'] })
  editor.set({ tool: 'scale' })
  act(() => root.render(<PendingEditContext.Provider value={editor}><ScaleInspector editor={editor} /></PendingEditContext.Provider>))
  const input = host.querySelector('input')
  if (!input) throw Error('Missing width field')
  const commit = vi.fn(() => true)
  const unregister = registerPendingEdit(editor, { dirty: () => true, commit })
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '100')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  key(input, 'Enter')
  unregister()
  expect(commit).toHaveBeenCalledOnce()
  expect(editor.state.doc.nodes[path.id].width).toBe(100)
  editor.undo()
  expect(editor.state.doc.nodes[path.id].width).toBe(50)
})

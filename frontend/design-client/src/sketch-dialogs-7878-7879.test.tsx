// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SketchSessionBridge } from './desktop'
import * as picker from './canvas-color-picker'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, stroke } from './model'
import { PendingEditContext } from './pending-edit-context'
import { SketchBorderControls } from './SketchBorderControls'
import { SketchEditDialog } from './SketchEditDialog'
import { SketchFindColor } from './SketchFindColor'
import { SketchSymbolDialog } from './SketchSymbolDialog'
import { SketchVariableColorInput } from './SketchVariableColorInput'
import { installTestGlobals } from './test-dom'

let editor: Editor, root: Root, boxId: string
beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  interfacePreference.set({ locale:'en', uiMode:'sketch' })
  const doc = blank(), box = node('rectangle')
  doc.schemaVersion = 43
  boxId = box.id
  box.name = 'Box'
  doc.nodes[box.id] = box
  doc.pages[0].children = [box.id]
  editor = new Editor(doc)
  editor.select([box.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  editor.dispose()
  document.body.replaceChildren()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function input(selector: string, text: string) {
  const field = document.querySelector<HTMLInputElement>(selector)!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(field,text)
    field.dispatchEvent(new Event('input',{ bubbles:true }))
  })
}
function rightClick(selector: string) {
  act(() => {
    document.querySelector(selector)!.dispatchEvent(new MouseEvent('pointerdown',{ bubbles:true,button:2 }))
  })
}

test('missing target and read-only component creation are disabled, group boundaries are normalized', async () => {
  const onClose = vi.fn()
  const target = { documentId:editor.state.doc.id, page:editor.state.page, generation:editor.sessionGeneration }
  const render = (id:string) => act(() => root.render(<SketchSymbolDialog key={id} editor={editor} target={{ ...target,ids:[id] }} onClose={onClose}/>))
  const submit = () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!
  render('removed')
  expect(submit().disabled).toBe(true)
  render(boxId)
  rightClick('.frame-preset-backdrop')
  expect(onClose).not.toHaveBeenCalled()
  act(() => editor.setMutationRestriction('Read only'))
  expect(submit().disabled).toBe(true)
  act(() => editor.setMutationRestriction())
  input('input[aria-label="Group"]','/Buttons/')
  await act(async () => submit().click())
  const created = editor.state.doc.nodes[editor.state.selection[0]]
  const source = created.instance ? editor.state.doc.nodes[created.instance.componentId] : created
  expect(source.name).toBe('Buttons/Box')
})

test('color replacement only validates active opacity drafts and reacts to read-only changes', () => {
  act(() => root.render(<SketchFindColor editor={editor} doc={editor.state.doc} close={vi.fn()}/>))
  act(() => document.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-color-trigger"]')!.click())
  input('input[aria-label="Replace with color"]','#123456')
  const submit = document.querySelector<HTMLButtonElement>('.sketch-find-color button.primary')!
  const triggers = ['sketch-find-color-trigger', 'sketch-replace-color-trigger'] as const
  for (const [i, name] of ['Find','Replace with'].entries()) {
    const trigger = document.querySelector<HTMLButtonElement>(`[data-testid="${triggers[i]}"]`)!
    if (trigger.getAttribute('aria-expanded') !== 'true') act(() => trigger.click())
    input('input[aria-label="'+name+' opacity"]','abc')
    expect(document.querySelector('.sketch-find-percent-error')).toBeTruthy()
    const toggles = document.querySelectorAll<HTMLInputElement>('.sketch-find-color input[type="checkbox"][role="switch"]')
    act(() => toggles[i].click())
    expect(document.querySelector('.sketch-find-percent-error')).toBeNull()
    expect(submit.disabled).toBe(false)
  }
  const replaceTrigger = document.querySelector<HTMLButtonElement>('[data-testid="sketch-replace-color-trigger"]')!
  if (replaceTrigger.getAttribute('aria-expanded') !== 'true') act(() => replaceTrigger.click())
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Replace with color"]')!
  for (const modifier of ['altKey','metaKey','ctrlKey','shiftKey']) {
    act(() => { field.dispatchEvent(new KeyboardEvent('keydown',{ key:'Enter', bubbles:true, cancelable:true, [modifier]:true })) })
    expect(editor.canUndo).toBe(false)
  }
  act(() => editor.setMutationRestriction('Read only'))
  expect(submit.disabled).toBe(true)
})

test('native session takes modal ownership and ignores secondary presses', async () => {
  const onClose = vi.fn()
  const sibling = document.createElement('button')
  document.body.append(sibling)
  const bridge = {close: vi.fn()} as unknown as SketchSessionBridge
  await act(async () => root.render(<SketchEditDialog bridge={bridge} onClose={onClose}/>))
  expect(sibling.hasAttribute('inert')).toBe(true)
  rightClick('.modal-backdrop')
  await act(async () => {})
  expect(onClose).not.toHaveBeenCalled()
  act(() => root.render(null))
  expect(sibling.hasAttribute('inert')).toBe(false)
})

test('heterogeneous borders only inspect available rows and honor read-only state', () => {
  const a = node('rectangle'), b = node('rectangle')
  a.strokes = [stroke(), {...stroke(), sideWeights:[1,2,3,4]}]
  b.strokes = [stroke()]
  act(() => root.render(<PendingEditContext.Provider value={editor}>
    <SketchBorderControls nodes={[a,b]} index={1} update={vi.fn()} scale={()=>1} widthField={null} positionField={null}/>
  </PendingEditContext.Provider>))
  expect(document.querySelectorAll('.sketch-border-weights input')).toHaveLength(4)
  act(() => editor.setMutationRestriction('Read only'))
  expect(document.querySelector('fieldset')?.disabled).toBe(true)
})

test('#7928 screen picker shows only a translated retry message', async () => {
  vi.spyOn(picker, 'supportsScreenEyeDropper').mockReturnValue(true)
  vi.spyOn(picker, 'requestScreenColor').mockRejectedValue(Error('PRIVATE_SCREEN_DETAIL'))
  act(() => root.render(<SketchVariableColorInput editor={editor} nodeId={boxId} value="#112233" label="Tint" onChange={vi.fn()}/>))
  act(() => document.querySelector<HTMLButtonElement>('.color-swatch-trigger')!.click())
  await act(async () => { document.querySelector<HTMLButtonElement>('.property-color-screen-dropper')!.click() })
  expect(document.body.textContent).not.toContain('PRIVATE_SCREEN_DETAIL')
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('Screen sampling failed. Try again.')
})

test('IME and handled Escape leave the color well open, read-only dismisses it', () => {
  act(() => root.render(<SketchVariableColorInput editor={editor} nodeId={boxId} value="#112233" label="Tint" onChange={vi.fn()}/>))
  const trigger = document.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
  act(() => trigger.click())
  for (const target of [window, document.querySelector('[role="dialog"]')!]) {
    act(() => { target.dispatchEvent(new KeyboardEvent('keydown',{ key:'Escape', metaKey:true, cancelable:true, bubbles:true })) })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  }
  for (const composing of [true, false]) {
    const event = new KeyboardEvent('keydown',{ key:'Escape', isComposing:composing, cancelable:true, bubbles:true })
    if (!composing) event.preventDefault()
    act(() => { window.dispatchEvent(event) })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  }
  act(() => editor.setMutationRestriction('Read only'))
  expect(trigger.disabled).toBe(true)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

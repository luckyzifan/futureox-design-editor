// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, uid } from './model'
import { installTestGlobals } from './test-dom'
import { ExportRefusalChoiceDialog } from './ExportRefusalChoiceDialog'
import { usePageNameDialog } from './PageNameDialog'
import { ImageAssistantDialog } from './design-ai/ImageAssistantDialog'
import { SketchFramePicker } from './PrototypeSketchFramePicker'
import { sketchPreviewFrames } from './sketch-prototype-actions'

let root: Root
let opener: HTMLButtonElement
let editor: Editor | undefined

beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  document.body.innerHTML = '<div id="host"></div><button id="opener">Open</button><button data-testid="canvas">Canvas</button>'
  root = createRoot(document.querySelector('#host')!)
  opener = document.querySelector<HTMLButtonElement>('#opener')!
  opener.focus()
})

afterEach(() => {
  act(() => root.unmount())
  editor?.dispose()
  editor = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function key(target: EventTarget, key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...options })
  act(() => { target.dispatchEvent(event) })
  return event
}

function press(target: HTMLElement, button = 0) {
  const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button })
  const leaked = vi.fn()
  document.body.addEventListener('pointerdown', leaked)
  try {
    act(() => { target.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
    expect(leaked).not.toHaveBeenCalled()
  } finally {
    document.body.removeEventListener('pointerdown', leaked)
  }
}

test.each(['export', 'image'])('%s isolates backdrop presses, ignores secondary clicks and restores focus', kind => {
  const close = vi.fn()
  const prompt = { kind: 'sketch' as const, document: blank(), label: 'copy', reason: 'test', session: 1, version: 1 }
  editor = new Editor(prompt.document)
  act(() => root.render(kind === 'image'
    ? <ImageAssistantDialog editor={editor!} locale="en" onClose={close} />
    : <ExportRefusalChoiceDialog busy={false} prompt={prompt} onCancel={close} onConfirm={vi.fn()} />))
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
  if (kind === 'export') expect([...dialog.querySelectorAll('button')].map(b => b.type)).toEqual(['button', 'button'])
  press(dialog.parentElement!, 2)
  expect(close).not.toHaveBeenCalled()
  press(dialog.parentElement!)
  expect(close).toHaveBeenCalledTimes(1)
  key(window, 'Escape')
  expect(close).toHaveBeenCalledTimes(2)
  act(() => root.render(null))
  expect(document.activeElement).toBe(opener)
})

test('busy export consumes backdrop without cancellation', () => {
  const close = vi.fn()
  act(() => root.render(<ExportRefusalChoiceDialog busy prompt={{ kind: 'fig', document: blank(), label: 'copy', reason: 'test', session: 1, version: 1 }}
    onCancel={close} onConfirm={vi.fn()} />))
  press(document.querySelector<HTMLElement>('.frame-preset-backdrop')!)
  key(window, 'Escape')
  expect(close).not.toHaveBeenCalled()
})

test('rename rejects IME Enter and native submit until composition ends, restores the page trigger', async () => {
  let ask!: ReturnType<typeof usePageNameDialog>[0]
  function Host() {
    const [open, dialog] = usePageNameDialog()
    ask = open
    return dialog
  }
  act(() => root.render(<Host />))
  let response!: Promise<string | null>
  act(() => { response = ask('Page 1') })
  const form = document.querySelector<HTMLFormElement>('form')!
  const input = form.querySelector('input')!
  expect(form.getAttribute('tabindex')).toBe('-1')
  expect(key(input, 'Enter', { keyCode: 229 }).defaultPrevented).toBe(true)
  act(() => { input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })) })
  expect(key(input, 'Enter', { isComposing: true }).defaultPrevented).toBe(true)
  act(() => { form.requestSubmit() })
  expect(form.isConnected).toBe(true)
  act(() => {
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    input.value = '  第二页  '
    form.requestSubmit()
  })
  await expect(response).resolves.toBe('第二页')
  expect(document.activeElement).toBe(opener)
  act(() => { response = ask('Page 2') })
  press(document.querySelector<HTMLElement>('.modal-backdrop')!)
  await expect(response).resolves.toBeNull()
  act(() => { response = ask('Page 3') })
  key(window, 'Escape')
  expect(document.querySelector('form')).toBeNull()
  await expect(response).resolves.toBeNull()
})

function picker() {
  const doc = blank()
  const first = node('frame'), second = node('frame'), other = node('frame')
  for (const frame of [first, second, other]) doc.nodes[frame.id] = frame
  doc.pages[0].children.push(first.id, second.id)
  doc.pages.push({ id: uid(), name: 'Other', background: '#ffffff', children: [other.id] })
  const onSelect = vi.fn()
  act(() => root.render(<SketchFramePicker picker={sketchPreviewFrames(doc, doc.pages[0].id)}
    current={first.id} locale="en" onSelect={onSelect} />))
  const details = document.querySelector<HTMLDetailsElement>('.prototype-frame-picker')!
  const trigger = details.querySelector('summary')!
  const pages = details.querySelector<HTMLDetailsElement>('.prototype-frame-picker-pages')!
  const page = details.querySelector<HTMLDetailsElement>('.prototype-frame-picker-page')!
  const rows = [...details.querySelectorAll('button')]
  details.open = true
  return { details, trigger, pages, page, rows, onSelect }
}

test('frame picker arrows skip hidden rows and Escape restores focus without selecting', () => {
  const { details, trigger, pages, page, rows, onSelect } = picker()
  key(trigger, 'ArrowDown')
  expect(document.activeElement).toBe(rows[0])
  key(rows[0], 'ArrowDown')
  expect(document.activeElement).toBe(rows[1])
  key(rows[1], 'ArrowUp')
  expect(document.activeElement).toBe(rows[0])
  key(rows[0], 'End')
  expect(document.activeElement).toBe(pages.querySelector('summary'))
  key(document.activeElement!, 'ArrowRight')
  expect(document.activeElement).toBe(page.querySelector('summary'))
  key(document.activeElement!, 'ArrowRight')
  expect(document.activeElement).toBe(rows[2])
  key(rows[2], 'ArrowLeft')
  expect(page.open).toBe(false)
  expect(document.activeElement).toBe(page.querySelector('summary'))
  key(document.activeElement!, 'Escape', { isComposing: true })
  expect(details.open).toBe(true)
  expect(key(document.activeElement!, 'Escape').defaultPrevented).toBe(true)
  expect(details.open || pages.open).toBe(false)
  expect(document.activeElement).toBe(trigger)
  expect(onSelect).not.toHaveBeenCalled()
})

test('hover submenus collapse on leave, outside presses and window blur reset the picker', () => {
  const { details, pages, page, trigger } = picker()
  act(() => { page.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })) })
  expect(page.open && pages.open).toBe(true)
  act(() => { page.dispatchEvent(new MouseEvent('pointerout', { bubbles: true, relatedTarget: trigger })) })
  expect(page.open || pages.open).toBe(false)
  trigger.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
  expect(details.open).toBe(true)
  document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
  expect(details.open).toBe(false)
  details.open = pages.open = page.open = true
  window.dispatchEvent(new Event('blur'))
  expect(details.open || pages.open || page.open).toBe(false)
  details.open = true
  key(window, 'Escape')
  expect(details.open).toBe(false)
})

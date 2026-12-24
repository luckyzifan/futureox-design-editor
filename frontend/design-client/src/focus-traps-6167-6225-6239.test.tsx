// @vitest-environment jsdom
// Focus trap regressions for #6239 (checkbox/closed combobox keyboard
// ownership), #6225 (AppSelect/MenuSelect/ToolPopover post-close focus traps),
// and #6167 (paint-row keyboard ownership). jsdom DOM contracts only.
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AppSelect } from './AppSelect'
import { MenuSelect } from './MenuSelect'
import { ToolPopover } from './EditorChrome'
import { SolidFillColorInput } from './ColorPickerPopover'
import { FigmaFontPicker, LinuxFontStyleMenu } from './FigmaFontPicker'
import { PendingEditContext } from './pending-edit-context'
import { Editor } from './engine'
import { blank, node } from './model'
import { editableOwnsKeyboard, nativeFormControlOwnsKeyboard, observeFocusModality } from './modal-keyboard'
import { paintRowOwnsKeyboard } from './paint-row-keyboard'
import { dispatchEditorCommand } from './editor-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { interfacePreference } from './interface-preference'
import { getShortcutProfile, isShortcutProfileExplicit } from './shortcut-preference'

let root: Root | undefined
let host: HTMLDivElement
let canvas: HTMLDivElement
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  localStorage.clear()
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
  host = document.createElement('div')
  canvas = document.createElement('div')
  canvas.dataset.testid = 'canvas'
  canvas.tabIndex = 0
  document.body.append(host, canvas)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host.remove()
  canvas.remove()
  document.body.replaceChildren()
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
})

function key(target: EventTarget, value: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: value, code: value === ' ' ? 'Space' : value, bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

function mountEditor() {
  const doc = blank('focus traps')
  const shape = node('rectangle', 10, 20, 30, 40)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const current = editor = new Editor(doc)
  current.select([shape.id])
  return current
}

test('#6239 editableOwnsKeyboard excludes non-text inputs and closed comboboxes', () => {
  const text = document.createElement('input')
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  const range = document.createElement('input')
  range.type = 'range'
  const closed = document.createElement('button')
  closed.setAttribute('role', 'combobox')
  closed.setAttribute('aria-expanded', 'false')
  const open = document.createElement('button')
  open.setAttribute('role', 'combobox')
  open.setAttribute('aria-expanded', 'true')
  document.body.append(text, checkbox, range, closed, open)
  expect(editableOwnsKeyboard(text)).toBe(true)
  expect(editableOwnsKeyboard(checkbox)).toBe(false)
  expect(editableOwnsKeyboard(range)).toBe(false)
  expect(editableOwnsKeyboard(closed)).toBe(false)
  expect(editableOwnsKeyboard(open)).toBe(true)
  checkbox.remove(); range.remove(); closed.remove(); open.remove(); text.remove()
})

test('#6239 checkbox focus no longer blocks undo or tool shortcuts', async () => {
  const current = mountEditor()
  const before = current.authoredDocument
  current.change('edit', doc => { doc.nodes[current.state.selection[0]].transform[4] = 50 })
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  document.body.append(checkbox)
  checkbox.focus()
  const shortcut = new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', bubbles: true, cancelable: true })
  await act(async () => {
    await dispatchEditorShortcut(current, shortcut, {
      profile: getShortcutProfile(),
      platform: 'windows',
      uiMode: 'figma',
      profileExplicit: isShortcutProfileExplicit(),
    })
  })
  expect(current.state.tool).toBe('pen')
  await act(async () => { await dispatchEditorCommand(current, 'undo') })
  expect(current.authoredDocument).toEqual(before)
  checkbox.remove()
})

test('#6239 pointer-focused checkbox yields Space while Tab-focused checkbox keeps native Space', () => {
  observeFocusModality(document)
  const checkbox = document.createElement('input')
  checkbox.type = 'checkbox'
  document.body.append(checkbox)
  checkbox.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }))
  checkbox.focus()
  expect(nativeFormControlOwnsKeyboard(checkbox, { key: ' ' })).toBe(false)
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
  checkbox.blur()
  checkbox.focus()
  expect(nativeFormControlOwnsKeyboard(checkbox, { key: ' ' })).toBe(true)
  checkbox.remove()
})

test('#6239 closed AppSelect allows document undo via dispatchEditorCommand', async () => {
  const current = mountEditor()
  const nodeId = current.state.selection[0]
  const before = current.authoredDocument
  await act(async () => root!.render(<AppSelect ariaLabel="mode" value="a" options={[
    { value: 'a', label: 'A' }, { value: 'b', label: 'B' },
  ]} onChange={() => current.change('opacity', doc => { doc.nodes[nodeId].opacity = 0.5 })} />))
  const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]')!
  await act(async () => trigger.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[role="option"][data-value="b"]')!.click())
  expect(document.activeElement).toBe(trigger)
  expect(current.state.doc.nodes[nodeId].opacity).toBe(0.5)
  await act(async () => { await dispatchEditorCommand(current, 'undo') })
  expect(current.authoredDocument).toEqual(before)
})

test('#6225 AppSelect releases arrows/Space and second Escape after choose or Escape', async () => {
  let value = 'a'
  function Harness() {
    const [selected, setSelected] = useState(value)
    return <AppSelect ariaLabel="mode" value={selected} options={[
      { value: 'a', label: 'A' }, { value: 'b', label: 'B' },
    ]} onChange={next => { value = next; setSelected(next) }} />
  }
  await act(async () => root!.render(<Harness />))
  const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]')!
  await act(async () => trigger.click())
  await act(async () => document.querySelector<HTMLButtonElement>('[role="option"][data-value="b"]')!.click())
  expect(value).toBe('b')
  expect(document.activeElement).toBe(trigger)
  const arrow = key(trigger, 'ArrowDown')
  expect(arrow.defaultPrevented).toBe(false)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  const space = key(trigger, ' ')
  expect(space.defaultPrevented).toBe(false)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  await act(async () => { key(trigger, 'Escape') })
  expect(document.activeElement).toBe(canvas)
  // Tab/focus back into a closed trigger restores keyboard activation.
  await act(async () => {
    trigger.focus()
    key(trigger, ' ')
  })
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await act(async () => { key(trigger, 'Escape') })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger)
  await act(async () => { key(trigger, 'Escape') })
  expect(document.activeElement).toBe(canvas)
})

test('#6225 MenuSelect releases post-close arrows', async () => {
  let value = 'a'
  function Harness() {
    const [selected, setSelected] = useState(value)
    return <MenuSelect label="mode" value={selected} options={[
      { value: 'a', label: 'A' }, { value: 'b', label: 'B' },
    ]} onChange={next => { value = next; setSelected(next) }} />
  }
  await act(async () => root!.render(<Harness />))
  const trigger = host.querySelector<HTMLButtonElement>('.menu-select-trigger')!
  await act(async () => trigger.click())
  await act(async () => document.querySelector<HTMLButtonElement>('.menu-select-menu [role="option"][data-value="b"]')!.click())
  expect(value).toBe('b')
  expect(document.activeElement).toBe(trigger)
  const arrow = key(trigger, 'ArrowDown')
  expect(arrow.defaultPrevented).toBe(false)
  expect(document.querySelector('.menu-select-menu')).toBeNull()
  await act(async () => { key(trigger, 'Escape') })
  expect(document.activeElement).toBe(canvas)
})

test('#6225 ToolPopover Escape returns focus to canvas and Space does not reopen', async () => {
  function Harness() {
    const [open, setOpen] = useState(false)
    return <ToolPopover label="tools" icon={<span>+</span>} open={open} onOpenChange={setOpen}>
      <button type="button" role="menuitem" onClick={() => setOpen(false)}>Tool A</button>
    </ToolPopover>
  }
  await act(async () => root!.render(<Harness />))
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
  await act(async () => trigger.click())
  const item = document.querySelector<HTMLButtonElement>('.tool-popover-content [role="menuitem"]')!
  await act(async () => {
    item.focus()
    key(item, 'Escape')
  })
  expect(document.querySelector('.tool-popover-content')).toBeNull()
  expect(document.activeElement).toBe(canvas)
  // Even a synthetic keydown on the trigger after dismissal stays released.
  await act(async () => { key(trigger, ' ') })
  expect(document.querySelector('.tool-popover-content')).toBeNull()
})

test('#6225 FigmaFontPicker and font-style select release focus after Escape/choice', async () => {
  const current = mountEditor()
  await act(async () => root!.render(
    <PendingEditContext.Provider value={current}>
      <FigmaFontPicker editor={current} activeFontId="default" activeWeight={400}
        onSelectResolved={() => {}} onImportFiles={async () => {}} />
    </PendingEditContext.Provider>,
  ))
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid="figma-font-picker-trigger"]')!
  await act(async () => trigger.click())
  expect(document.querySelector('[data-testid="figma-font-popover"]')).not.toBeNull()
  await act(async () => { key(document.activeElement!, 'Escape') })
  expect(document.querySelector('[data-testid="figma-font-popover"]')).toBeNull()
  expect(document.activeElement).toBe(canvas)

  const onChoose = vi.fn()
  await act(async () => root!.render(
    <LinuxFontStyleMenu label="字重" styles={[{ key: 'regular', label: 'Regular' }, { key: 'bold', label: 'Bold' }]}
      selectedKey="regular" onChoose={onChoose} />,
  ))
  const styleTrigger = host.querySelector<HTMLButtonElement>('.figma-font-style-trigger')!
  await act(async () => styleTrigger.click())
  await act(async () => document.querySelector<HTMLButtonElement>('.figma-font-style-menu [data-style-key="bold"]')!.click())
  expect(onChoose).toHaveBeenCalledWith('bold')
  expect(document.activeElement).toBe(styleTrigger)
  const arrow = key(styleTrigger, 'ArrowDown')
  expect(arrow.defaultPrevented).toBe(false)
  expect(document.querySelector('.figma-font-style-menu')).toBeNull()
  await act(async () => { key(styleTrigger, 'Escape') })
  expect(document.activeElement).toBe(canvas)
})

test('#6167 ColorPicker Escape returns focus to canvas instead of the paint-row swatch', async () => {
  const current = mountEditor()
  const id = current.state.selection[0]
  const fill = current.state.doc.nodes[id].fills[0]
  await act(async () => root!.render(
    <PendingEditContext.Provider value={current}>
      <SolidFillColorInput label="颜色" value={fill.color}
        target={{ kind: 'solid-fill', nodeId: id, fillId: fill.id, fillIndex: 0 }} />
    </PendingEditContext.Provider>,
  ))
  const swatch = host.querySelector<HTMLButtonElement>('.color-swatch-trigger')!
  await act(async () => swatch.click())
  expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  const input = document.querySelector<HTMLInputElement>('input[aria-label="填充颜色值"]')!
  await act(async () => { input.focus() })
  await act(async () => { key(input, 'Escape') })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(canvas)
})

test('#6167 paint row only owns row shortcuts, not canvas tool/Space/arrow shortcuts', () => {
  const row = { closest: (selector: string) => selector === '[data-paint-row]' ? row : selector === 'input,textarea,select,[contenteditable]:not([contenteditable="false"])' ? null : null }
  const event = (init: Partial<KeyboardEvent>) => ({ key: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init })
  const primary = /Mac|iPhone|iPad/.test(navigator.platform || '') ? { metaKey: true } : { ctrlKey: true }
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, event({ ...primary, key: 'c' }))).toBe(true)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, event({ key: 't' }))).toBe(false)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, event({ key: ' ' }))).toBe(false)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, event({ key: 'ArrowUp' }))).toBe(false)
  expect(paintRowOwnsKeyboard(row as unknown as EventTarget, event({ ...primary, key: 'k' }))).toBe(false)
})

// @vitest-environment jsdom
import { installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { workspaceLayoutHosts, SketchPropertiesWorkspace } from './WorkspaceLayoutHosts'
import { AppMenuBar } from './AppMenuBar'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference, shortcutReferenceOpen } from './shortcut-reference-session'
import { ShapeBuilderDialog } from './ShapeBuilderDialog'
import { MemoryUsageDialog } from './MemoryUsageDialog'
import { Editor } from './engine'
import { blank, node } from './model'

let host: HTMLDivElement, root: Root, editor: Editor
beforeEach(() => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const doc = blank()
  const a = node('rectangle',0,0,100,100), b = node('rectangle',50,0,100,100)
  doc.nodes = {[a.id]:a, [b.id]:b}
  doc.pages[0].children = [a.id,b.id]
  editor = new Editor(doc)
  editor.select([a.id,b.id])
})
afterEach(() => {
  act(() => root.unmount())
  closeShortcutReference(false)
  editor.dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})
const modified = [{keyCode:229},{isComposing:true},{metaKey:true},{altKey:true},{ctrlKey:true},{shiftKey:true}]
function key(target: EventTarget, key: string, init?: KeyboardEventInit) {
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key,...init})) })
}
function press(target: Element, button = 0, isPrimary = true) {
  const e = new MouseEvent('pointerdown',{button,bubbles:true,cancelable:true})
  Object.defineProperty(e,'isPrimary',{value:isPrimary})
  act(() => { target.dispatchEvent(e) })
  return e
}

test('#7854 layered inspector advertises the selected panel and only takes plain navigation', () => {
  const tab = vi.fn()
  act(() => root.render(<SketchPropertiesWorkspace panelRef={null} label="test" resize={null} agent={null}
    titles={{design:'Design',prototype:'Prototype'}} documentView={false} onTab={tab}>Content</SketchPropertiesWorkspace>))
  const first = host.querySelector('[role=tab]')!
  for (const init of modified) key(first,'ArrowRight',init)
  expect(tab).not.toHaveBeenCalled()
  expect(host.querySelector('[role=tabpanel]')?.getAttribute('aria-labelledby')).toBe(first.id)
  key(first,'ArrowRight')
  expect(tab).toHaveBeenCalledWith('prototype')
})
test.each(['figma','sketch'] as const)('#7854 %s file menu allows key release and composition, consumes backdrop presses', mode => {
  const close = vi.fn(), release = vi.fn(), outside = vi.fn()
  const Menu = workspaceLayoutHosts[mode].FileMenu
  act(() => root.render(<Menu anchor={null} close={close}><button>File</button></Menu>))
  window.addEventListener('keyup', release)
  document.addEventListener('pointerdown',outside)
  try {
    key(document.activeElement!, 'Escape', {keyCode:229})
    window.dispatchEvent(new KeyboardEvent('keyup',{key:'Shift'}))
    expect(close).not.toHaveBeenCalled()
    expect(release).toHaveBeenCalledOnce()
    expect(press(document.querySelector('.menu-scrim')!,2).defaultPrevented).toBe(true)
    expect(outside).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    expect(press(document.querySelector('.menu-scrim')!,0).defaultPrevented).toBe(true)
    expect(outside).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledOnce()
    key(document.activeElement!,'Escape')
    expect(close).toHaveBeenCalledTimes(2)
  } finally {
    window.removeEventListener('keyup', release)
    document.removeEventListener('pointerdown',outside)
  }
})
test('#7858 shortcut tabs ignore modified navigation, an open listbox owns Escape', () => {
  requestShortcutReference(null)
  act(() => root.render(<ShortcutReference />))
  const first = host.querySelector('[role=tab]')!
  for (const init of modified) {
    key(first,'ArrowRight',init)
    expect(first.getAttribute('aria-selected')).toBe('true')
  }
  act(() => host.querySelector<HTMLButtonElement>('[role=combobox]')!.click())
  key(first,'Escape')
  expect(shortcutReferenceOpen()).toBe(true)
  key(host.querySelector('[role=combobox]')!, 'Escape')
  key(first,'Escape')
  expect(shortcutReferenceOpen()).toBe(false)
})
test.each([false,true])('#7858 compact=%s menu launcher does not consume modified shortcuts', compact => {
  act(() => root.render(<AppMenuBar uiMode="figma" locale="en" compact={compact} onCommand={vi.fn()} />))
  const trigger = host.querySelector('button')!
  for (const init of modified) key(trigger,'ArrowDown',init)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  key(trigger,'ArrowDown')
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
})
test.each([['shape', ShapeBuilderDialog], ['memory', MemoryUsageDialog]] as const)(
  '#7858 only a primary press dismisses %s', (_, Dialog) => {
  const close = vi.fn()
  act(() => root.render(<Dialog editor={editor} onClose={close} />))
  const backdrop = document.querySelector('[role=dialog]')!.parentElement!
  press(backdrop,2)
  press(backdrop,0,false)
  expect(close).not.toHaveBeenCalled()
  expect(press(backdrop).defaultPrevented).toBe(true)
  expect(close).toHaveBeenCalledOnce()
})
test('#7858 shape region input ignores IME, secondary pointers and singular transforms; live lock disables controls', () => {
  act(() => root.render(<ShapeBuilderDialog editor={editor} onClose={vi.fn()}/>))
  const region = document.querySelector('[data-region-id]')!
  for (const init of modified) {
    key(region, 'Enter', init)
    expect(region.getAttribute('aria-pressed')).toBe('false')
  }
  const svg = region.closest('svg')!
  const inverse = vi.fn(() => { throw new Error('singular') })
  Object.defineProperty(svg,'getScreenCTM',{value:()=>({inverse})})
  press(region,0,false)
  expect(inverse).not.toHaveBeenCalled()
  press(region)
  expect(inverse).toHaveBeenCalledOnce()
  expect(region.getAttribute('aria-pressed')).toBe('false')
  key(region,'Enter')
  expect(region.getAttribute('aria-pressed')).toBe('true')
  act(() => editor.setMutationRestriction('locked'))
  expect(document.querySelector<HTMLButtonElement>('[role=combobox]')?.disabled).toBe(true)
})

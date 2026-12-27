// @vitest-environment jsdom
// Issue #2984: the Figma "add effect" popup was a native select. At 940 px its
// scroll box could stop halfway through the last row (Perspective), because Chromium
// draws and sizes that popup outside the DOM. The app now owns the menu and
// bounds its scroll to the last whole row, reusing the #2969 helper.
// jsdom has no layout engine, so the menu gets a fixed row pitch.
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { AnchoredMenu } from './anchored-menu'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROW = 28, PAD = 5, BORDER = 1
let root: Root | undefined
let editor: Editor | undefined
let restoreLayout: (() => void) | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})

afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  restoreLayout?.()
  restoreLayout = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function mount() {
  const doc = blank('Effects menu')
  const rect = node('rectangle', 10, 20, 228, 201)
  rect.fills = [paint('#ff8a00')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  editor = new Editor(doc)
  editor.select([rect.id])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<Inspector editor={editor!} />) })
  return editor
}

function box(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON() {} }
}

/** Fixed menu geometry for the 1440x940 Linux window. */
function layout(triggerTop = 600, viewHeight = 940) {
  const descriptors: [object, string, PropertyDescriptor | undefined][] = []
  const define = (target: object, name: string, descriptor: PropertyDescriptor) => {
    descriptors.push([target, name, Object.getOwnPropertyDescriptor(target, name)])
    Object.defineProperty(target, name, { configurable: true, ...descriptor })
  }
  define(window, 'innerHeight', { get: () => viewHeight, set: () => {} })
  define(HTMLElement.prototype, 'getBoundingClientRect', {
    value: function (this: HTMLElement) {
      if (this.classList.contains('figma-effects-add-trigger')) return box(1300, triggerTop, 26, 26)
      if (this.classList.contains('figma-effects-menu')) return box(1120, triggerTop + 26, 196, 2 * (PAD + BORDER) + ROW * this.children.length)
      return box(0, 0, 0, 0)
    },
  })
  define(HTMLElement.prototype, 'offsetTop', {
    get(this: HTMLElement) {
      const parent = this.parentElement
      if (!parent?.classList.contains('figma-effects-menu')) return 0
      // Browsers measure offsetTop from the padding edge (the top border is
      // excluded), which is why the bound adds both borders back.
      return PAD + ROW * Array.prototype.indexOf.call(parent.children, this)
    },
  })
  define(HTMLElement.prototype, 'offsetHeight', {
    get(this: HTMLElement) { return this.parentElement?.classList.contains('figma-effects-menu') ? ROW : 0 },
  })
  define(Element.prototype, 'scrollHeight', {
    get(this: Element) {
      return this.classList.contains('figma-effects-menu') ? 2 * (PAD + BORDER) + ROW * this.children.length : 0
    },
  })
  const computed = vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({
    paddingBottom: '0px', borderTopWidth: `${BORDER}px`, borderBottomWidth: `${BORDER}px`,
  }) as unknown as CSSStyleDeclaration)
  restoreLayout = () => {
    computed.mockRestore()
    for (const [target, name, descriptor] of descriptors.reverse()) {
      if (descriptor) Object.defineProperty(target, name, descriptor)
      else delete (target as Record<string, unknown>)[name]
    }
  }
}

test('#2984 the effect menu lists 透视 last and still applies an effect', async () => {
  const live = await mount()
  const trigger = document.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')!
  expect(trigger).not.toBeNull()
  expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
  await act(async () => { trigger.click() })
  const menu = document.querySelector<HTMLElement>('.figma-effects-menu[role="menu"]')!
  expect(menu).not.toBeNull()
  const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
  expect(items.map(item => item.textContent)).toEqual([
    '投影', '内阴影', '图层模糊', '背景模糊', '玻璃', '噪声', '纹理', '着色器', '3D 变换', '透视',
  ])
  expect(items.at(-1)?.dataset.effectKind).toBe('perspective')
  await act(async () => { items[2].click() })
  expect(live.state.doc.nodes[editor!.state.selection[0]].effects[0].kind).toBe('blur')
  expect(document.querySelector('.figma-effects-menu')).toBeNull()
})

test('#4860 the effect menu focuses its first item and navigates with arrows, Home, End and Escape', async () => {
  await mount()
  const trigger = document.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')!
  await act(async () => { trigger.click() })
  const menu = document.querySelector<HTMLElement>('.figma-effects-menu[role="menu"]')!
  expect(menu.getAttribute('aria-orientation')).toBe('vertical')
  expect(menu.id).toBeTruthy()
  expect(trigger.getAttribute('aria-controls')).toBe(menu.id)
  const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')]
  expect(document.activeElement).toBe(items[0])
  const press = async (key: string) => act(async () => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
  await press('ArrowDown'); expect(document.activeElement).toBe(items[1])
  await press('ArrowUp'); expect(document.activeElement).toBe(items[0])
  await press('ArrowUp'); expect(document.activeElement).toBe(items.at(-1))
  await press('Home'); expect(document.activeElement).toBe(items[0])
  await press('End'); expect(document.activeElement).toBe(items.at(-1))
  await press('Escape')
  expect(document.querySelector('.figma-effects-menu')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('#2984 a genuinely short window still ends the menu scroll on the bottom edge of a whole row', async () => {
  await mount()
  // #8190: normal desktop viewports flip above and show all 10 effects without
  // a 5-row scrollbar; shrink the viewport so neither side fits all rows to
  // exercise the whole-row scroll bound.
  layout(40, 320)
  const trigger = document.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')!
  await act(async () => { trigger.click() })
  const menu = document.querySelector<HTMLElement>('.figma-effects-menu')!
  expect(menu).not.toBeNull()
  // Trigger at y=40 ends at 66; menu opens 8px below (y=74) with 238px room in
  // the 320px window. The box ends after the 8th whole row (5 + 8*28 + 2 = 231px).
  const maxHeight = Number.parseFloat(menu.style.maxHeight)
  expect(menu.style.top).toBe('74px')
  expect(maxHeight).toBe(231)
  expect(maxHeight).toBeLessThan(320 - 74 - 8)
  const contentBottom = maxHeight - BORDER
  const rows = [...menu.children].map(row => ({
    top: (row as HTMLElement).offsetTop + BORDER,
    end: (row as HTMLElement).offsetTop + BORDER + (row as HTMLElement).offsetHeight,
  }))
  expect(rows.some(row => row.top < contentBottom && row.end > contentBottom)).toBe(false)
  expect(rows.at(7)!.end).toBe(contentBottom)
  expect(rows.at(8)!.top).toBe(contentBottom)
  expect(menu.scrollHeight).toBeGreaterThan(maxHeight)
})

test('#3286 a very short viewport still ends the effects menu on the last whole row while normal viewports expand full height', async () => {
  await mount()
  // Normal 940px viewport with low trigger at y=760 flips above at full height (#8190).
  layout(760, 940)
  const trigger = document.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')!
  await act(async () => { trigger.click() })
  const fullMenu = document.querySelector<HTMLElement>('.figma-effects-menu')!
  expect(fullMenu).not.toBeNull()
  expect(Number.parseFloat(fullMenu.style.maxHeight)).toBeGreaterThanOrEqual(fullMenu.scrollHeight)
  expect(Number.parseFloat(fullMenu.style.top) + Number.parseFloat(fullMenu.style.maxHeight)).toBeLessThanOrEqual(760 - 8)
  await act(async () => { trigger.click() })
  restoreLayout?.()

  // Ultra-short 240px viewport with 150px below (and 32px above) bounds to 5 whole rows (147px).
  layout(48, 240)
  await act(async () => { trigger.click() })
  const menu = document.querySelector<HTMLElement>('.figma-effects-menu')!
  expect(menu).not.toBeNull()
  expect(menu.style.maxHeight).toBe('147px')
  const maxHeight = Number.parseFloat(menu.style.maxHeight)
  const contentBottom = maxHeight - BORDER
  const rows = [...menu.children].map(row => ({
    top: (row as HTMLElement).offsetTop + BORDER,
    end: (row as HTMLElement).offsetTop + BORDER + (row as HTMLElement).offsetHeight,
  }))
  expect(rows.some(row => row.top < contentBottom && row.end > contentBottom)).toBe(false)
  expect(rows.at(4)!.end).toBe(contentBottom)
  expect(rows.at(5)!.top).toBe(contentBottom)
  expect(menu.scrollHeight).toBeGreaterThan(maxHeight)
})

test('#7801 add effects respects IME, Tab, window blur and changes to host permissions', async () => {
  const live = await mount()
  const trigger = document.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')!
  const menu = () => document.querySelector('.figma-effects-menu')
  const key = (key: string, keyCode = 0) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', {key, keyCode, bubbles:true, cancelable:true}))
  })
  act(() => trigger.click())
  key('Escape',229)
  expect(menu()).toBeTruthy()
  key('Tab')
  expect(menu()).toBeNull()
  act(() => trigger.click())
  act(() => { window.dispatchEvent(new Event('blur')) })
  expect(menu()).toBeNull()
  act(() => trigger.click())
  act(() => live.setMutationRestriction('locked'))
  expect(trigger.disabled).toBe(true)
  expect(menu()).toBeNull()
  expect(document.querySelector<HTMLButtonElement>('.corner-independence')!.disabled).toBe(true)
  act(() => live.setMutationRestriction())
  expect(trigger.disabled).toBe(false)
})

test('#7880 a whole-row menu flipped above its trigger stays above the trigger', () => {
  layout(260,400)
  const anchor = document.createElement('button')
  anchor.className = 'figma-effects-add-trigger'
  const host = document.createElement('div')
  document.body.append(anchor,host)
  root = createRoot(host)
  act(() => root!.render(<AnchoredMenu className="figma-effects-menu" anchor={anchor} wholeRows avoidTrigger>
    {Array.from({ length:14 }, (_,i) => <button key={i}>{i}</button>)}
  </AnchoredMenu>))
  const style = host.querySelector<HTMLElement>('.figma-effects-menu')!.style
  expect(parseFloat(style.maxHeight)).toBeLessThanOrEqual(244)
  expect(parseFloat(style.top)+parseFloat(style.maxHeight)).toBeLessThanOrEqual(252)
})

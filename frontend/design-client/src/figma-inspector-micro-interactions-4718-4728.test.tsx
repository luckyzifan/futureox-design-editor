// @vitest-environment jsdom
// Issues #4718 + #4728: Figma-mode right inspector micro-interactions.
// #4728/#4718-1: label scrub must swallow requestPointerLock()'s rejected
// Promise instead of leaking a global pageerror.
// #4718-2: the independent-corner 2x2 grid must read visually, so its bottom
// row is bottom-left, bottom-right.
// #4718-5: the effects menu stays clamped inside a 900px viewport on whole
// rows (guard for the existing clamp contract) with left-aligned items.
// The remaining fixes are CSS layout contracts asserted from the stylesheets.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { NumberField } from './fields'
import { SharedTooltipHost } from './shared-tooltip'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument } from './model'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const srcDir = path.dirname(fileURLToPath(import.meta.url))

let root: Root | undefined
let editor: Editor | undefined
let restoreLayout: (() => void) | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})

afterEach(async () => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  restoreLayout?.()
  restoreLayout = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function mountInspector(doc: DesignDocument) {
  editor = new Editor(doc)
  editor.select([Object.keys(doc.nodes)[0]])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<Inspector editor={editor!} />) })
  return editor
}

function box(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height, x: left, y: top, toJSON() {} }
}

test('#4728 label scrub keeps updating through pointer capture when pointer lock rejects', async () => {
  let rejections = 0
  const onRejection = () => { rejections++ }
  process.on('unhandledRejection', onRejection)
  const host = document.createElement('div')
  document.body.append(host)
  const fieldRoot = createRoot(host)
  function Field() {
    const [value, setValue] = useState(10)
    return <>
      <NumberField label="X" value={value} onChange={setValue} />
      <output data-testid="value">{value}</output>
    </>
  }
  try {
    await act(async () => { fieldRoot.render(<Field />) })
    const span = host.querySelector<HTMLElement>('.number-scrub')!
    // Chromium/Electron refuse pointer lock with a rejected Promise, not a throw.
    ;(span as unknown as { requestPointerLock: () => Promise<never> }).requestPointerLock =
      () => Promise.reject(new DOMException('The root document of this element is not valid for pointer lock.', 'WrongDocumentError'))
    const pointer = (kind: string, x: number, target: EventTarget) => act(async () => {
      const event = new MouseEvent(kind, { bubbles: true, cancelable: true, button: 0, clientX: x })
      Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true } })
      target.dispatchEvent(event)
    })
    await pointer('pointerdown', 100, span)
    await pointer('pointermove', 140, document)
    await pointer('pointerup', 140, document)
    // Let the rejection microtask land before counting.
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
    // The value itself must keep updating through the capture fallback.
    expect(host.querySelector('[data-testid="value"]')?.textContent).toBe('50')
    expect(rejections).toBe(0)
  } finally {
    process.off('unhandledRejection', onRejection)
    await act(async () => fieldRoot.unmount())
    host.remove()
  }
})

test('#4718 the independent-corner grid places the bottom row on its canvas quadrants', async () => {
  const doc = blank('Corners')
  const rect = node('rectangle', 10, 20, 228, 201)
  rect.fills = [paint('#ff8a00')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const live = await mountInspector(doc)
  const toggle = document.querySelector<HTMLButtonElement>('button.corner-independence')!
  expect(toggle).not.toBeNull()
  await act(async () => { toggle.click() })
  const captions = [...document.querySelectorAll<HTMLElement>('.figma-independent-corners .number-scrub')]
    .map(el => el.textContent)
  // Visual order: top-left, top-right, bottom-left, bottom-right.
  expect(captions).toEqual(['⌜', '⌝', '⌞', '⌟'])
  const inputs = [...document.querySelectorAll<HTMLInputElement>('.figma-independent-corners input')]
  expect(inputs.length).toBe(4)
  const bottomLeft = inputs[2]!
  await act(async () => {
    bottomLeft.focus()
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    set.call(bottomLeft, '45')
    bottomLeft.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    bottomLeft.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  // The visually bottom-left box rounds the rectangle's bottom-LEFT corner.
  expect(live.state.doc.nodes[rect.id].radii[3]).toBe(45)
  expect(live.state.doc.nodes[rect.id].radii[2]).toBe(0)
})

test('#4718 the shared value bubble dismisses when its field is edited', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const host = document.createElement('div')
  document.body.append(host)
  const tooltipRoot = createRoot(host)
  try {
    await act(async () => { tooltipRoot.render(<>
      <SharedTooltipHost />
      <input type="text" title="0" aria-label="Corner radius" />
    </>) })
    const input = host.querySelector('input')!
    await act(async () => input.dispatchEvent(new MouseEvent('pointerover', { bubbles: true, relatedTarget: document.body })))
    await act(async () => { await vi.advanceTimersByTimeAsync(420) })
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull()
    // The first keystroke must take the stale "0" bubble with it.
    await act(async () => input.dispatchEvent(new Event('input', { bubbles: true })))
    expect(document.querySelector('[role="tooltip"]')).toBeNull()
    expect(input.getAttribute('title')).toBe('0')
  } finally {
    vi.useRealTimers()
    await act(async () => tooltipRoot.unmount())
    host.remove()
  }
})

test('#4718 a low trigger keeps the effects menu inside a 900px viewport on whole rows', async () => {
  const doc = blank('Effects menu')
  const rect = node('rectangle', 10, 20, 228, 201)
  rect.fills = [paint('#ff8a00')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  await mountInspector(doc)
  // Fixed geometry for a 1440x900 window with the ＋ trigger near the bottom.
  const ROW = 28, PAD = 5, BORDER = 1
  const descriptors: [object, string, PropertyDescriptor | undefined][] = []
  const define = (target: object, name: string, descriptor: PropertyDescriptor) => {
    descriptors.push([target, name, Object.getOwnPropertyDescriptor(target, name)])
    Object.defineProperty(target, name, { configurable: true, ...descriptor })
  }
  define(window, 'innerHeight', { get: () => 900, set: () => {} })
  define(HTMLElement.prototype, 'getBoundingClientRect', {
    value: function (this: HTMLElement) {
      if (this.classList.contains('figma-effects-add-trigger')) return box(1300, 838, 26, 26)
      if (this.classList.contains('figma-effects-menu')) return box(1120, 864, 196, 2 * (PAD + BORDER) + ROW * this.children.length)
      return box(0, 0, 0, 0)
    },
  })
  define(HTMLElement.prototype, 'offsetTop', {
    get(this: HTMLElement) {
      const parent = this.parentElement
      if (!parent?.classList.contains('figma-effects-menu')) return 0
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
  const trigger = document.querySelector<HTMLButtonElement>('button.figma-effects-add-trigger')!
  await act(async () => { trigger.click() })
  const menu = document.querySelector<HTMLElement>('.figma-effects-menu')!
  expect(menu).not.toBeNull()
  const top = Number.parseFloat(menu.style.top)
  const maxHeight = Number.parseFloat(menu.style.maxHeight)
  // The scroll box never runs past the viewport's bottom margin.
  expect(top + maxHeight).toBeLessThanOrEqual(900 - 8)
  // No row is cut halfway by the box's bottom edge.
  const contentBottom = maxHeight - BORDER
  const rows = [...menu.children].map(row => ({
    top: (row as HTMLElement).offsetTop + BORDER,
    end: (row as HTMLElement).offsetTop + BORDER + (row as HTMLElement).offsetHeight,
  }))
  expect(rows.some(row => row.top < contentBottom && row.end > contentBottom)).toBe(false)
  // The rest of the 14 effects stays reachable through the bounded scroll.
  expect(menu.scrollHeight).toBeGreaterThan(maxHeight)
})

test('#4718 the advanced stroke selects carry visible Cap and Join captions', async () => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  const doc = blank('Stroke')
  const rect = node('rectangle', 10, 20, 228, 201)
  rect.fills = [paint('#ff8a00')]
  rect.strokes = [stroke('#303344')]
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  await mountInspector(doc)
  const captions = [...document.querySelectorAll<HTMLLabelElement>('.stroke-advanced-fields > label')]
  expect(captions.length).toBe(2)
  expect(captions[0]!.textContent).toContain('Cap')
  expect(captions[1]!.textContent).toContain('Join')
  // Both app-owned listboxes stay inside their caption labels.
  expect(captions[0]!.querySelector('.app-select-trigger')).not.toBeNull()
  expect(captions[1]!.querySelector('.app-select-trigger')).not.toBeNull()
})

test('#4718 the inspector stylesheets keep the arc sweep, blur card, stroke and export captions intact', () => {
  const styles = readFileSync(path.join(srcDir, 'styles.css'), 'utf8')
  const figmaCss = readFileSync(path.join(srcDir, 'figma-editor-workspace.css'), 'utf8')
  // #4718-3: the three-column arc grid reclaims enough of its cell for a full
  // signed sweep value (-360.00 ~ 360.00) instead of clipping to "-30".
  expect(styles).toContain('.properties-content .ellipse-arc-fields .number-field { gap: 3px; padding-left: 3px; }')
  expect(styles).toContain('.properties-content .ellipse-arc-fields .number-field input { font-size: 11px; padding-inline: 1px; }')
  expect(styles).toContain('.properties-content .ellipse-arc-fields .number-field > .number-unit { margin-right: 2px; }')
  // #4718-4: the fill-notice button grows to its caption inside the card.
  expect(styles).toContain('.effect-fill-notice .paint-opacity-trigger { text-align: left; min-width: max-content; max-width: 100%; }')
  // #4718-5: effects menu items stay start-aligned on the flex main axis.
  expect(figmaCss).toMatch(/\.figma-effects-menu > button \{[^}]*justify-content: flex-start/)
  // #4718-6 / #4730-B: long English paragraph labels wrap instead of painting
  // over the input. The rule is not gated on a layout: Sketch shares the panel.
  expect(figmaCss).toMatch(/\.editor-shell \.figma-type-advanced \.number-field > \.number-scrub \{[^}]*white-space: normal/)
  // #4718-6: the dashes and dash-offset inputs keep a visible edge.
  expect(figmaCss).toMatch(/\.figma-stroke-advanced-body > input,[^}]*border: 1px solid var\(--workspace-border\)/)
  // #4718-4: the blur card trigger caption wraps instead of ellipsising.
  expect(figmaCss).toMatch(/\.editor-shell\[data-ui-mode="figma"\] \.inspector \.blur-settings-trigger span \{[^}]*white-space: normal/)
  // #4718-6: in the Figma inspector the export presets trigger keeps room for its own caption;
  // the shared rule stays shrinkable so the Sketch export header keeps fitting (#3483).
  expect(styles).toMatch(/\.node-export-title-actions \.menu-select-trigger \{ flex: 1 1 0; min-width: 0; max-width: 100%; \}/)
  expect(styles).toMatch(/\.editor-shell\[data-ui-mode="figma"\] \.node-export-title-actions \.menu-select-trigger \{ min-width: 80px; overflow: hidden; \}/)
})

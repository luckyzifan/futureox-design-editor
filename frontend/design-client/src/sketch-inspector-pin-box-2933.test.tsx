// @vitest-environment jsdom
// Issue #2933: in the Sketch inspector a faint, overlapping group of W, H and a
// rounded A sat right under the rotation row. It was the pin box, rendered for
// layers that have nothing to pin to and merely disabled, with its two
// fixed-size toggles flowing over the top pin.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import postcss from 'postcss'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { PendingEditContext } from './pending-edit-context'
import { blank, defaultSizing, node, paint } from './model'
import { interfacePreference } from './interface-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  if (typeof globalThis.ResizeObserver !== 'function') {
    globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as typeof ResizeObserver
  }
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
})

async function mount(uiMode: 'sketch' | 'figma', select: 'top-level' | 'in-frame') {
  interfacePreference.set({ locale: 'zh-CN', uiMode })
  const doc = blank('Pins')
  const loose = node('rectangle', 100, 100, 228, 201)
  loose.fills = [paint('#b8b8b8')]
  const artboard = node('frame', 0, 0, 800, 600)
  const inside = node('rectangle', 40, 50, 120, 80)
  artboard.children = [inside.id]
  doc.nodes = { [loose.id]: loose, [artboard.id]: artboard, [inside.id]: inside }
  doc.pages[0].children = [loose.id, artboard.id]
  editor = new Editor(doc)
  editor.select([select === 'top-level' ? loose.id : inside.id])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  return editor
}

const pinBox = () => document.querySelector<HTMLElement>('.constraint-box')
const toggles = () => [...document.querySelectorAll<HTMLButtonElement>('.constraint-box .pin-sizing-toggle')]

test('#2933 a Sketch layer with nothing to pin to has no pin box under the rotation row', async () => {
  await mount('sketch', 'top-level')
  // The faint W / H / A group was this disabled box. It is not rendered at all now.
  expect(pinBox()).toBeNull()
  for (const label of ['自动固定选区', '固定宽度', '固定高度', '顶部', '左侧', '右侧', '底部'])
    expect(document.querySelector(`.inspector button[aria-label="${label}"]`), label).toBeNull()
  // Sizes still come from the Layout section only.
  expect(document.querySelector<HTMLInputElement>('input[aria-label="W"]')?.value).toBe('228')
  expect(document.querySelector<HTMLInputElement>('input[aria-label="H"]')?.value).toBe('201')
  expect(document.querySelector('[data-property-section="layout"] input[aria-label="W"]')).not.toBeNull()
})

test('#2933 a Sketch layer inside an artboard keeps an enabled pin box with clear fixed-size toggles', async () => {
  const instance = await mount('sketch', 'in-frame')
  const box = pinBox()!
  expect(box).toBeTruthy()
  expect(box.classList.contains('sketch-constraint-box')).toBe(true)
  expect(box.querySelector<HTMLButtonElement>('.edge-center')!.disabled).toBe(false)
  expect([...box.querySelectorAll<HTMLButtonElement>('.constraint-edge')].every(button => !button.disabled)).toBe(true)
  // Width and height toggles are marked for the corner placement.
  expect(toggles().map(button => button.className)).toEqual(['pin-sizing-toggle pin-sizing-width', 'pin-sizing-toggle pin-sizing-height'])
  expect(toggles().map(button => button.getAttribute('aria-label'))).toEqual(['固定宽度', '固定高度'])
  // The box reflects the kernel's default top-left pin and clicking right adds
  // the right pin ('stretch') without mutating the untouched vertical axis (#7086).
  expect(box.querySelector<HTMLButtonElement>('.edge-left')!.getAttribute('aria-pressed')).toBe('true')
  expect(box.querySelector<HTMLButtonElement>('.edge-top')!.getAttribute('aria-pressed')).toBe('true')
  await act(async () => { box.querySelector<HTMLButtonElement>('.edge-right')!.click() })
  const id = instance.state.selection[0]
  expect(instance.state.doc.nodes[id].constraints?.horizontal).toBe('stretch')
  expect(instance.state.doc.nodes[id].constraints?.vertical).toBe('start')
  await act(async () => { box.querySelector<HTMLButtonElement>('.edge-left')!.click() })
  expect(instance.state.doc.nodes[id].constraints?.horizontal).toBe('end')
  expect(instance.state.doc.nodes[id].constraints?.vertical).toBe('start')
})

test('#2933 the fixed-size toggle still writes the sizing mode', async () => {
  const instance = await mount('sketch', 'in-frame')
  const id = instance.state.selection[0]
  await act(async () => {
    instance.update([id], target => { target.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.15 } }, '相对宽度')
  })
  expect(toggles()[0].getAttribute('aria-pressed')).toBe('false')
  await act(async () => { toggles()[0].click() })
  expect(instance.state.doc.nodes[id].sizing?.width).toBe('fixed')
  expect(toggles()[0].getAttribute('aria-pressed')).toBe('true')
})

async function unmount() {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
}

test('#2933 the Figma inspector is unchanged: constraints only for a child of a frame', async () => {
  await mount('figma', 'top-level')
  expect(pinBox()).toBeNull()
  await unmount()
  await mount('figma', 'in-frame')
  expect(pinBox()).not.toBeNull()
  expect(pinBox()!.classList.contains('sketch-constraint-box')).toBe(false)
  expect(toggles()).toHaveLength(0)
})

test('#2933 the fixed-size toggles are placed in the free corners of the pin box', () => {
  const sketch = postcss.parse(readFileSync(new FileURL('./sketch-workspace.css', import.meta.url), 'utf8'))
  const shared = postcss.parse(readFileSync(new FileURL('./styles.css', import.meta.url), 'utf8'))
  // sketch-workspace.css nests its rules, so walk every rule, not only the top level.
  const matches = (sheet: postcss.Root, pattern: RegExp) => {
    const found: postcss.Rule[] = []
    sheet.walkRules(rule => { if (pattern.test(rule.selector.replace(/\s+/g, ' '))) found.push(rule) })
    return found
  }
  const body = (sheet: postcss.Root, pattern: RegExp) => {
    const found = matches(sheet, pattern)
    expect(found, String(pattern)).toHaveLength(1)
    return Object.fromEntries(found[0].nodes.filter(node => node.type === 'decl').map(decl => [decl.prop, decl.value]))
  }
  // The pin box is the positioning context, so an unpositioned child flows over the top pin.
  expect(body(shared, /^\.constraint-box$/)).toMatchObject({ position: 'relative' })
  expect(body(sketch, /^\.sketch-constraint-box > \.pin-sizing-toggle$/)).toMatchObject({ position: 'absolute', top: '4px' })
  // One toggle per free corner: left and right of the top pin (x 18–52).
  expect(body(sketch, /^\.sketch-constraint-box > \.pin-sizing-width$/)).toMatchObject({ left: '4px' })
  expect(body(sketch, /^\.sketch-constraint-box > \.pin-sizing-height$/)).toMatchObject({ right: '4px' })
  // The edge pins keep the shared geometry the corner placement was measured against.
  expect(body(shared, /^\.sketch-constraint-box \.edge-top$/)).toMatchObject({ top: '0' })
  expect(body(shared, /^\.constraint-box \.edge-top, \.constraint-box \.edge-bottom$/)).toMatchObject({ left: '18px', right: '18px' })
})

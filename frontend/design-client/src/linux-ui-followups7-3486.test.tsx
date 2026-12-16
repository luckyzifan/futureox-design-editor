// @vitest-environment jsdom
// Regression contract for #3486: the Figma inspector's width/height sizing
// mode dropdowns open as the app listbox, not the OS-drawn native select
// popup. These assertions pin rendered DOM structure and the production CSS
// cascade only; jsdom has no layout engine and no real Linux Electron window
// was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import postcss from 'postcss'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Inspector } from './Inspector'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, defaultLayout, defaultSizing, node, type DesignDocument } from './model'
import { PendingEditContext } from './pending-edit-context'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')
const sheet = (file: string) => postcss.parse(source(file))
const normalize = (selector: string) => selector.replace(/\s+/g, ' ').trim()
function declarations(root: postcss.Root, selector: string) {
  const matches: postcss.Rule[] = []
  root.walkRules(rule => {
    if (normalize(rule.selector) === selector) matches.push(rule)
  })
  expect(matches.length, selector).toBeGreaterThan(0)
  return Object.fromEntries(matches.flatMap(match => match.nodes
    .filter((item): item is postcss.Declaration => item.type === 'decl')
    .map(item => [item.prop, item.value])))
}

let root: Root | undefined
let editor: Editor | undefined

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function renderInspector(doc: DesignDocument, selection: string) {
  editor = new Editor(doc)
  editor.select([selection])
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<PendingEditContext.Provider value={editor!}><Inspector editor={editor!} /></PendingEditContext.Provider>)
  })
  return host
}

function click(element: Element) {
  act(() => { (element as HTMLElement).click() })
}

function trigger(label: '宽度模式' | '高度模式') {
  return document.querySelector<HTMLButtonElement>(`.layout-panel button[aria-label="${label}"]`)!
}

function choose(label: '宽度模式' | '高度模式', value: string) {
  const control = trigger(label)
  expect(control).not.toBeNull()
  click(control)
  const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)!
  expect(option, `${label}=${value}`).not.toBeNull()
  expect(option.disabled, `${label}=${value}`).toBe(false)
  click(option)
  expect(document.querySelector(`[role="listbox"][aria-label="${label}"]`)).toBeNull()
}

test('#3486 Figma artboard sizing dropdowns render as app listboxes instead of native selects', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3486 artboard')
  const frame = node('frame', 0, 0, 1440, 900)
  frame.name = '01_Dashboard'
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  const host = await renderInspector(doc, frame.id)
  expect(host.querySelectorAll('select[aria-label="宽度模式"], select[aria-label="高度模式"]')).toHaveLength(0)
  const width = trigger('宽度模式'), height = trigger('高度模式')
  expect(width).not.toBeNull()
  expect(height).not.toBeNull()
  for (const [control, axis, prefix] of [[width, 'width', 'W'], [height, 'height', 'H']] as const) {
    expect(control.classList.contains('menu-select-trigger')).toBe(true)
    expect(control.getAttribute('aria-haspopup')).toBe('listbox')
    expect(control.getAttribute('aria-expanded')).toBe('false')
    expect(control.dataset.value).toBe('fixed')
    expect(control.textContent).toContain('固定')
    const field = control.closest('label')!
    expect(field.classList.contains('labeled-select')).toBe(true)
    expect(field.classList.contains('figma-sizing-mode-field')).toBe(true)
    expect(field.dataset.axis).toBe(axis)
    expect(field.querySelector(':scope > span')?.textContent).toBe(prefix)
  }
  click(width)
  expect(width.getAttribute('aria-expanded')).toBe('true')
  const menu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="宽度模式"]')!
  expect(menu).not.toBeNull()
  expect(menu.classList.contains('menu-select-menu')).toBe(true)
  expect(menu.style.position).toBe('fixed')
  expect(menu.querySelector('select')).toBeNull()
  const options = [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(options.map(option => [option.dataset.value, option.textContent, option.disabled])).toEqual([
    ['fixed', '固定', false],
    ['hug', '内容自适应', true],
    ['fill', '填满容器', true],
  ])
  expect(options.every(option => option.tagName === 'BUTTON')).toBe(true)
  expect(options[0].getAttribute('aria-selected')).toBe('true')
  // Escape closes the listbox and returns focus to its trigger.
  act(() => { menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('[role="listbox"][aria-label="宽度模式"]')).toBeNull()
  expect(document.activeElement).toBe(width)
  click(height)
  const heightMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="高度模式"]')!
  expect(heightMenu).not.toBeNull()
  expect([...heightMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.dataset.value))
    .toEqual(['fixed', 'hug', 'fill'])
  click(heightMenu.querySelector('[data-value="fixed"]')!)
  expect(document.querySelector('[role="listbox"][aria-label="高度模式"]')).toBeNull()
})

test('#3486 Figma sizing listbox updates width, height, relative and fill states', async () => {
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  const doc = blank('3486 sizing flow')
  const parent = node('frame', 0, 0, 1000, 600)
  parent.layout = { ...defaultLayout(), mode: 'horizontal' }
  const frame = node('frame', 0, 0, 320, 180)
  frame.name = '01_Dashboard'
  frame.layout = { ...defaultLayout(), mode: 'vertical' }
  parent.children = [frame.id]
  doc.nodes[parent.id] = parent
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [parent.id]
  const host = await renderInspector(doc, frame.id)
  expect(host.querySelectorAll('select[aria-label="宽度模式"], select[aria-label="高度模式"]')).toHaveLength(0)

  click(trigger('宽度模式'))
  const widthMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="宽度模式"]')!
  const widthOptions = [...widthMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
  expect(widthOptions.map(option => [option.dataset.value, option.disabled])).toEqual([
    ['fixed', false], ['hug', false], ['fill', false],
  ])
  click(widthOptions.find(option => option.dataset.value === 'hug')!)
  expect(editor!.authoredDocument.nodes[frame.id].sizing?.width).toBe('hug')
  expect(trigger('宽度模式').textContent).toContain('内容自适应')

  click(trigger('高度模式'))
  const heightMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="高度模式"]')!
  click(heightMenu.querySelector('[role="option"][data-value="fill"]')!)
  expect(editor!.authoredDocument.nodes[frame.id].sizing?.height).toBe('fill')
  expect(trigger('高度模式').textContent).toContain('填满容器')

  // A relative axis exposes the relative option and the percentage field.
  await act(async () => {
    editor!.updateProperties([frame.id], target => {
      target.sizing = { ...defaultSizing(), ...target.sizing, width: 'relative', widthRatio: 0.5 }
    }, '修改响应式尺寸')
  })
  expect(trigger('宽度模式').dataset.value).toBe('relative')
  expect(trigger('宽度模式').textContent).toContain('相对尺寸 (%)')
  expect(host.querySelector('input[aria-label="相对宽度 %"]')).not.toBeNull()
  click(trigger('宽度模式'))
  const relativeMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="宽度模式"]')!
  expect(relativeMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="relative"]')?.disabled).toBe(false)
  click(relativeMenu.querySelector('[role="option"][data-value="fixed"]')!)
  expect(editor!.authoredDocument.nodes[frame.id].sizing).toMatchObject({ width: 'fixed' })
  expect(editor!.authoredDocument.nodes[frame.id].sizing?.widthRatio).toBeUndefined()
  expect(trigger('宽度模式').dataset.value).toBe('fixed')
  expect(host.querySelector('input[aria-label="相对宽度 %"]')).toBeNull()

  // Absolute items cannot fill the flow.
  await act(async () => {
    editor!.updateProperties([frame.id], target => {
      target.sizing = { ...defaultSizing(), ...target.sizing, absolute: true }
    }, '修改响应式尺寸')
  })
  click(trigger('宽度模式'))
  const absoluteMenu = document.querySelector<HTMLElement>('[role="listbox"][aria-label="宽度模式"]')!
  expect(absoluteMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="fill"]')?.disabled).toBe(true)
  act(() => { absoluteMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('[role="listbox"][aria-label="宽度模式"]')).toBeNull()
})

test('#3486 sizing mode CSS keeps the W/H field row and styles the app listbox trigger', () => {
  const styles = sheet('./styles.css')
  expect(declarations(styles, '.field-grid.figma-sizing-modes > .labeled-select')).toMatchObject({ 'grid-column': 'auto' })
  expect(declarations(styles, '.field-grid.figma-sizing-modes')).toMatchObject({ 'grid-template-columns': 'repeat(2, minmax(0, 1fr))' })
  expect(declarations(styles, '.menu-select-trigger')).toMatchObject({ 'border-radius': '6px', height: '28px' })
  expect(declarations(styles, '.menu-select-menu')).toMatchObject({ 'border-radius': '8px' })
  const figma = sheet('./figma-editor-workspace.css')
  expect(declarations(figma, '.figma-sizing-mode-field')).toMatchObject({
    display: 'grid', 'grid-template-columns': '16px minmax(0, 1fr)', 'min-height': '28px',
  })
  expect(declarations(figma, '.figma-sizing-mode-field > .menu-select-trigger')).toMatchObject({
    width: '100%', height: '26px', 'padding-inline': '2px', border: '0', 'border-radius': '0', background: 'transparent',
  })
  expect(source('./figma-editor-workspace.css')).not.toMatch(/\.figma-sizing-mode-field\s*>\s*select/)
  const sketch = sheet('./sketch-workspace.css')
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .properties-content .inspector .labeled-select .menu-select-trigger'))
    .toMatchObject({ height: 'var(--sketch-row, 25px)', 'border-radius': '8px' })
  expect(declarations(sketch, '.editor-shell[data-ui-mode="sketch"] .properties-content .inspector .sketch-sizing-modes label.labeled-select .menu-select-trigger'))
    .toMatchObject({ 'min-width': '0', padding: '0 3px', 'font-size': '10.5px' })
})

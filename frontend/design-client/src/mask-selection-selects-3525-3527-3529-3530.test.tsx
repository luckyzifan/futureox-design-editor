// Focused jsdom regression contracts for the Linux in-app listboxes in the
// inspector: #3525/#3527 selection-color sort, #3529/#3530 mask type, in both
// Sketch and Figma layouts. Synthetic DOM checks only; no Linux Electron
// visual acceptance is claimed here.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { SelectionColorsPanel } from './SelectionColorsPanel'

let dom: JSDOM
let root: Root
let mount: HTMLDivElement
let editor: Editor | undefined

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'HTMLSelectElement',
    'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'FocusEvent', 'localStorage',
  ]) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  localStorage.clear()
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

async function renderColors(uiMode: 'sketch' | 'figma', locale: 'zh-CN' | 'en' = 'zh-CN') {
  const doc = blank('Selection color sort controls')
  const frame = node('frame', 0, 0, 200, 120)
  frame.name = 'Frame'
  frame.fills = []
  const blueA = node('rectangle', 0, 0, 40, 20); blueA.fills = [paint('#2b74ff')]
  const blueB = node('rectangle', 40, 0, 40, 20); blueB.fills = [paint('#2b74ff')]
  const red = node('rectangle', 80, 0, 40, 20); red.fills = [paint('#ff0000')]
  frame.children = [blueA.id, blueB.id, red.id]
  doc.nodes = { [frame.id]: frame, [blueA.id]: blueA, [blueB.id]: blueB, [red.id]: red }
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  editor.select([frame.id])
  interfacePreference.set({ uiMode, locale })
  await act(async () => root.render(
    <PendingEditContext.Provider value={editor!}>
      <SelectionColorsPanel editor={editor!} />
    </PendingEditContext.Provider>,
  ))
  return { frame, blueA, blueB, red }
}

function sortTrigger(label = '颜色排序') {
  return mount.querySelector<HTMLButtonElement>(`.sketch-selection-sort button[aria-label="${label}"]`)
}
function sortMenu(label = '颜色排序') {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}
function rowColors() {
  return [...mount.querySelectorAll<HTMLElement>('.selection-color-row')].map(row => row.dataset.selectionColor)
}

function maskFixture(maskType: 'alpha' | 'outline' | 'shape' | 'luminance') {
  const doc = blank('Mask type controls')
  const mask = node('rectangle', 0, 0, 40, 40)
  mask.mask = true
  mask.maskType = maskType
  doc.nodes[mask.id] = mask
  doc.pages[0].children = [mask.id]
  editor = new Editor(doc)
  editor.select([mask.id])
  return { doc, mask }
}

async function renderMask(uiMode: 'sketch' | 'figma', locale: 'zh-CN' | 'en' = 'zh-CN', maskType: 'alpha' | 'outline' | 'shape' | 'luminance' = 'outline') {
  const fixture = maskFixture(maskType)
  interfacePreference.set({ uiMode, locale })
  await act(async () => root.render(
    <PendingEditContext.Provider value={editor!}>
      <Inspector editor={editor!} />
    </PendingEditContext.Provider>,
  ))
  return fixture
}

function maskTrigger(label = '蒙版类型') {
  return mount.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}
function maskMenu(label = '蒙版类型') {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}
function optionsOf(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    .map(option => [option.dataset.value, option.textContent, option.getAttribute('aria-selected')])
}

for (const uiMode of ['sketch', 'figma'] as const) {
  test(`#3525/#3527 ${uiMode}: selection color sort is an app listbox, never a native select, and updates order`, async () => {
    await renderColors(uiMode)
    expect(mount.querySelector('.sketch-selection-sort select')).toBeNull()
    expect(mount.querySelectorAll('select')).toHaveLength(0)
    const trigger = sortTrigger()!
    expect(trigger).not.toBeNull()
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('使用频率')

    await act(async () => trigger.click())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const menu = sortMenu()!
    expect(menu).not.toBeNull()
    expect(menu.className).toContain('app-select-menu')
    expect(optionsOf(menu)).toEqual([
      ['frequency', '使用频率', 'true'],
      ['hue', '色相', 'false'],
      ['path', '变量路径', 'false'],
    ])
    expect(rowColors()[0]).toBe('#2b74ff')

    await act(async () => menu.querySelector<HTMLButtonElement>('[role="option"][data-value="hue"]')!.click())
    expect(sortMenu()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('色相')
    expect(rowColors()[0]).toBe('#ff0000')
  })

  test(`#3525/#3527 ${uiMode}: selection color sort keeps English copy and dismisses without changing the value`, async () => {
    await renderColors(uiMode, 'en')
    expect(mount.querySelector('.sketch-selection-sort select')).toBeNull()
    const trigger = sortTrigger('Sort colors')!
    expect(trigger).not.toBeNull()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Frequency')
    const beforeRows = rowColors()

    await act(async () => trigger.click())
    const menu = sortMenu('Sort colors')!
    expect(menu).not.toBeNull()
    expect(optionsOf(menu)).toEqual([
      ['frequency', 'Frequency', 'true'],
      ['hue', 'Hue', 'false'],
      ['path', 'Variable path', 'false'],
    ])

    // Escape closes the listbox and keeps the current sort.
    trigger.focus()
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(sortMenu('Sort colors')).toBeNull()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Frequency')
    expect(rowColors()).toEqual(beforeRows)

    // A repeated trigger click dismisses the listbox without changing the sort.
    await act(async () => trigger.click())
    expect(sortMenu('Sort colors')).not.toBeNull()
    await act(async () => trigger.click())
    expect(sortMenu('Sort colors')).toBeNull()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Frequency')
    expect(rowColors()).toEqual(beforeRows)
  })

  test(`#3529/#3530 ${uiMode}: mask type is an app listbox with preserved options, labels and selection updates`, async () => {
    const { mask } = await renderMask(uiMode)
    expect(mount.querySelector('select[aria-label="蒙版类型"]')).toBeNull()
    const trigger = maskTrigger()!
    expect(trigger).not.toBeNull()
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger.getAttribute('role')).toBe('combobox')
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('轮廓')

    await act(async () => trigger.click())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const menu = maskMenu()!
    expect(menu).not.toBeNull()
    expect(menu.className).toContain('app-select-menu')
    expect(optionsOf(menu)).toEqual(uiMode === 'sketch'
      ? [['alpha', '透明度', 'false'], ['outline', '轮廓', 'true']]
      : [['alpha', '透明度', 'false'], ['outline', '轮廓', 'true'], ['luminance', '亮度', 'false']])

    await act(async () => menu.querySelector<HTMLButtonElement>('[role="option"][data-value="alpha"]')!.click())
    expect(maskMenu()).toBeNull()
    expect(editor!.state.doc.nodes[mask.id].maskType).toBe('alpha')
    expect(editor!.state.doc.nodes[mask.id].maskChain).toBe(uiMode === 'sketch' ? 'start' : undefined)
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('透明度')

    // The 轮廓 option follows the original value mapping per layout.
    await act(async () => trigger.click())
    const reopened = maskMenu()!
    const outlineValue = uiMode === 'sketch' ? 'shape' : 'outline'
    expect(optionsOf(reopened).find(([value]) => value === outlineValue)).toEqual([outlineValue, '轮廓', 'false'])
    await act(async () => reopened.querySelector<HTMLButtonElement>(`[role="option"][data-value="${outlineValue}"]`)!.click())
    expect(editor!.state.doc.nodes[mask.id].maskType).toBe(uiMode === 'sketch' ? 'shape' : 'outline')
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('轮廓')
  })

  test(`#3529/#3530 ${uiMode}: mask type keeps English copy and Escape/repeat-trigger dismissal without changing the mask`, async () => {
    const { mask } = await renderMask(uiMode, 'en')
    expect(mount.querySelector('select[aria-label="Mask type"]')).toBeNull()
    const trigger = maskTrigger('Mask type')!
    expect(trigger).not.toBeNull()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Outline')

    await act(async () => trigger.click())
    const menu = maskMenu('Mask type')!
    expect(menu).not.toBeNull()
    expect(optionsOf(menu)).toEqual(uiMode === 'sketch'
      ? [['alpha', 'Alpha', 'false'], ['outline', 'Outline', 'true']]
      : [['alpha', 'Alpha', 'false'], ['outline', 'Outline', 'true'], ['luminance', 'Luminance', 'false']])

    trigger.focus()
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(maskMenu('Mask type')).toBeNull()
    expect(editor!.state.doc.nodes[mask.id]).toMatchObject({ mask: true, maskType: 'outline' })
    expect(editor!.state.doc.nodes[mask.id].maskChain).toBeUndefined()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Outline')

    await act(async () => trigger.click())
    expect(maskMenu('Mask type')).not.toBeNull()
    await act(async () => trigger.click())
    expect(maskMenu('Mask type')).toBeNull()
    expect(editor!.state.doc.nodes[mask.id]).toMatchObject({ mask: true, maskType: 'outline' })
    expect(editor!.state.doc.nodes[mask.id].maskChain).toBeUndefined()
    expect(trigger.querySelector('.app-select-label')?.textContent).toBe('Outline')
  })
}

test('#3529 Figma mask type lists 亮度, preserves the luminance current value and switches mode', async () => {
  const { mask } = await renderMask('figma', 'zh-CN', 'luminance')
  const trigger = maskTrigger()!
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('亮度')
  await act(async () => trigger.click())
  const menu = maskMenu()!
  expect(optionsOf(menu)).toEqual([
    ['alpha', '透明度', 'false'],
    ['outline', '轮廓', 'false'],
    ['luminance', '亮度', 'true'],
  ])
  await act(async () => menu.querySelector<HTMLButtonElement>('[role="option"][data-value="luminance"]')!.click())
  expect(editor!.state.doc.nodes[mask.id].maskType).toBe('luminance')
})

test('#3530 Sketch mask type lists 亮度 only for a current luminance mask', async () => {
  const { mask } = await renderMask('sketch', 'zh-CN', 'luminance')
  const trigger = maskTrigger()!
  expect(trigger.querySelector('.app-select-label')?.textContent).toBe('亮度')
  await act(async () => trigger.click())
  const menu = maskMenu()!
  expect(optionsOf(menu)).toEqual([
    ['alpha', '透明度', 'false'],
    ['shape', '轮廓', 'false'],
    ['luminance', '亮度', 'true'],
  ])
  await act(async () => menu.querySelector<HTMLButtonElement>('[role="option"][data-value="alpha"]')!.click())
  expect(editor!.state.doc.nodes[mask.id]).toMatchObject({ maskType: 'alpha', maskChain: 'start' })
})

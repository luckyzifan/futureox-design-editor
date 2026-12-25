// @vitest-environment jsdom
// Regression contract for #3581 #3582 #3583 #3584: the Version History dialog's
// Baseline A / Target B revision pickers are in-app AppSelect listboxes in both
// Sketch and Figma layouts, never native <select> popups that Linux Electron
// draws as OS lists. jsdom DOM contracts only: no real Linux Electron window
// or pixel/visual acceptance was run.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { interfacePreference } from './interface-preference'
import { blank, type DesignDocument } from './model'

const historyMock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/Surface', () => ({
  KernelSurface: () => <div data-testid="mock-kernel-surface" />,
}))

import { DocumentHistoryDialog } from './DocumentHistoryDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

type EntryFixture = { revision: number; createdAt: number; milestoneTitle?: string; summary?: string }

function historyFixture(entries: EntryFixture[] = [
  { revision: 4, createdAt: 4000, milestoneTitle: '评审版' },
  { revision: 3, createdAt: 3000 },
  { revision: 2, createdAt: 2000 },
  { revision: 1, createdAt: 1000 },
]) {
  const doc = blank('历史版本')
  const load = vi.fn(async (_id: string, revision: number) => ({
    document: { ...doc, name: `Snap r${revision}` } as DesignDocument,
    revision,
  }))
  const api = {
    route: 'desktop',
    list: vi.fn(async () => ({ entries: entries.map(entry => ({ ...entry })), hasMore: false })),
    load,
    restore: vi.fn(async () => null),
  }
  historyMock.api = api
  return { doc, api, load }
}

async function renderDialog(uiMode: 'figma' | 'sketch', locale: 'zh-CN' | 'en' = 'zh-CN') {
  interfacePreference.set({ locale, uiMode })
  const onClose = vi.fn()
  await act(async () => {
    root!.render(
      <DocumentHistoryDialog
        documentId="doc-3581"
        documentName="历史版本"
        unsaved={false}
        onLocalAdopt={() => true}
        onClose={onClose}
      />,
    )
  })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  const baseLabel = locale === 'en' ? 'Compare base revision A' : '比较基线版本 A'
  await vi.waitFor(() => expect(host!.querySelector(`button[aria-label="${baseLabel}"]`)).not.toBeNull())
  return { onClose }
}

function trigger(label: string) {
  return host!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}

function menu(label: string) {
  return document.body.querySelector<HTMLElement>(`[role="listbox"][aria-label="${label}"]`)
}

function triggerLabel(element: HTMLButtonElement) {
  return element.querySelector('.app-select-label')!.textContent
}

test('#3581 #3582 #3583 #3584 history dialog source has no native select for the A/B revision pickers', () => {
  const source = readFileSync(new FileURL('./DocumentHistoryDialog.tsx', import.meta.url), 'utf8')
  expect(source).toContain('<AppSelect')
  expect(source).not.toContain('<select')
})

for (const uiMode of ['figma', 'sketch'] as const) {
  test(`#3581 #3582 #3583 #3584 ${uiMode} history baseline/target are app listboxes and drive the diff`, async () => {
    const { api } = historyFixture()
    await renderDialog(uiMode)
    const dialog = host!.querySelector<HTMLElement>(`section[role="dialog"][data-ui-mode="${uiMode}"]`)!
    expect(dialog).not.toBeNull()
    expect(dialog.querySelectorAll('select')).toHaveLength(0)

    const base = trigger('比较基线版本 A')!
    const target = trigger('比较目标版本 B')!
    expect(base).not.toBeNull()
    expect(target).not.toBeNull()
    expect(base.getAttribute('role')).toBe('combobox')
    expect(base.getAttribute('aria-haspopup')).toBe('listbox')
    expect(base.getAttribute('aria-expanded')).toBe('false')
    expect(target.getAttribute('role')).toBe('combobox')
    expect(target.getAttribute('aria-haspopup')).toBe('listbox')
    expect(triggerLabel(base)).toBe('r3')
    expect(triggerLabel(target)).toBe('r4 · 评审版')

    await act(async () => { base.click() })
    expect(base.getAttribute('aria-expanded')).toBe('true')
    const baseMenu = menu('比较基线版本 A')!
    expect(baseMenu).not.toBeNull()
    expect(baseMenu.className).toContain('app-select-menu')
    expect(baseMenu.closest('[role="dialog"]')).toBe(dialog)
    const baseOptions = [...baseMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(baseOptions.map(option => [option.dataset.value, option.textContent, option.getAttribute('aria-selected')])).toEqual([
      ['4', 'r4 · 评审版', 'false'],
      ['3', 'r3', 'true'],
      ['2', 'r2', 'false'],
      ['1', 'r1', 'false'],
    ])
    await act(async () => { baseOptions[3].click() })
    expect(menu('比较基线版本 A')).toBeNull()
    expect(triggerLabel(base)).toBe('r1')
    expect(base.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(base)

    await act(async () => { target.click() })
    const targetMenu = menu('比较目标版本 B')!
    expect(targetMenu).not.toBeNull()
    expect(targetMenu.closest('[role="dialog"]')).toBe(dialog)
    const targetOptions = [...targetMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    expect(targetOptions.map(option => [option.dataset.value, option.textContent, option.getAttribute('aria-selected')])).toEqual([
      ['4', 'r4 · 评审版', 'true'],
      ['3', 'r3', 'false'],
      ['2', 'r2', 'false'],
      ['1', 'r1', 'false'],
    ])
    await act(async () => { targetOptions[2].click() })
    expect(menu('比较目标版本 B')).toBeNull()
    expect(triggerLabel(target)).toBe('r2')

    const compareButton = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === '对比所选版本')!
    expect(compareButton.disabled).toBe(false)
    await act(async () => { compareButton.click() })
    await vi.waitFor(() => expect(dialog.textContent).toContain('版本 1 → 2'))
    expect(api.load).toHaveBeenCalledWith('doc-3581', 1)
    expect(api.load).toHaveBeenCalledWith('doc-3581', 2)
  })

  test(`#3581 #3582 #3583 #3584 ${uiMode} Escape and repeated trigger click dismiss without changing A/B`, async () => {
    const { api } = historyFixture()
    const { onClose } = await renderDialog(uiMode)
    const base = trigger('比较基线版本 A')!
    const target = trigger('比较目标版本 B')!

    await act(async () => { base.click() })
    expect(menu('比较基线版本 A')).not.toBeNull()
    await act(async () => {
      base.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(menu('比较基线版本 A')).toBeNull()
    expect(triggerLabel(base)).toBe('r3')
    expect(base.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(base)
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => { target.click() })
    expect(menu('比较目标版本 B')).not.toBeNull()
    await act(async () => { target.click() })
    expect(menu('比较目标版本 B')).toBeNull()
    expect(triggerLabel(target)).toBe('r4 · 评审版')
    expect(target.getAttribute('aria-expanded')).toBe('false')
    expect(onClose).not.toHaveBeenCalled()

    await act(async () => { target.click() })
    await act(async () => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(menu('比较目标版本 B')).toBeNull()
    expect(triggerLabel(target)).toBe('r4 · 评审版')
    await act(async () => { base.click() })
    await act(async () => { base.click() })
    expect(menu('比较基线版本 A')).toBeNull()
    expect(triggerLabel(base)).toBe('r3')
    expect(onClose).not.toHaveBeenCalled()
    expect(api.load).not.toHaveBeenCalled()
  })
}

test('#3581 #3582 #3583 #3584 English copy keeps app listbox labels, option order and busy disabled state', async () => {
  const { api, doc } = historyFixture()
  const pending: Array<() => void> = []
  api.load.mockImplementation((_id: string, revision: number) => new Promise(resolve => {
    pending.push(() => resolve({ document: { ...doc, name: `Snap r${revision}` }, revision }))
  }))
  await renderDialog('figma', 'en')
  const dialog = host!.querySelector<HTMLElement>('section[role="dialog"]')!
  expect(dialog.textContent).toContain('Base A')
  expect(dialog.textContent).toContain('Target B')
  expect(dialog.querySelectorAll('select')).toHaveLength(0)
  const base = trigger('Compare base revision A')!
  const target = trigger('Compare target revision B')!
  expect(triggerLabel(base)).toBe('r3')
  expect(triggerLabel(target)).toBe('r4 · 评审版')
  await act(async () => { base.click() })
  const baseMenu = menu('Compare base revision A')!
  expect(baseMenu).not.toBeNull()
  expect([...baseMenu.querySelectorAll<HTMLButtonElement>('[role="option"]')].map(option => option.textContent)).toEqual([
    'r4 · 评审版', 'r3', 'r2', 'r1',
  ])
  await act(async () => {
    baseMenu.querySelector<HTMLButtonElement>('[role="option"][data-value="1"]')!.click()
  })
  expect(triggerLabel(base)).toBe('r1')

  const compareButton = [...dialog.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent === 'Compare A vs B')!
  await act(async () => { compareButton.click() })
  expect(api.load).toHaveBeenCalledWith('doc-3581', 1)
  expect(api.load).not.toHaveBeenCalledWith('doc-3581', 4)
  expect(base.disabled).toBe(true)
  expect(target.disabled).toBe(true)
  await act(async () => { base.click() })
  expect(menu('Compare base revision A')).toBeNull()
  await act(async () => { pending.shift()?.(); await Promise.resolve(); await Promise.resolve() })
  await vi.waitFor(() => expect(api.load).toHaveBeenCalledWith('doc-3581', 4))

  await act(async () => {
    for (const release of pending) release()
    await Promise.resolve()
  })
  await vi.waitFor(() => expect(dialog.textContent).toContain('Version 1 → 4'))
  await vi.waitFor(() => expect(base.disabled).toBe(false))
  expect(target.disabled).toBe(false)
})

// Home renders one primary New Design entry. The empty-state CTA must not share
// its accessible name, so Playwright role queries (exact name) stay strict and
// screen readers announce two distinct actions (#5817).
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { LocalHome } from './LocalHome'
import type { HomeSource } from './local-home-source'
import { interfacePreference } from './interface-preference'
import { installDom, installTestGlobals } from './test-dom'

let dom: ReturnType<typeof installDom>, root: Root, mount: HTMLElement, editor: Editor
let onNew: () => Promise<boolean>, onOpenFile: () => Promise<boolean>

beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'StorageEvent', 'localStorage'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  editor = new Editor(blank())
  onNew = vi.fn(async () => true)
  onOpenFile = vi.fn(async () => true)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  dom.window.close()
  vi.unstubAllGlobals()
  interfacePreference.reset()
})

// A fresh install: no saved designs, so the files list shows its empty state.
const emptySource = (): HomeSource => ({
  kind: 'web-local', list: vi.fn(async () => []), open: vi.fn(async () => true),
})

function renderHome() {
  return act(async () => {
    root.render(<LocalHome source={emptySource()} ready currentName={editor.state.doc.name}
      onResume={() => {}} onNew={onNew} onOpenFile={onOpenFile} onSettings={() => {}} />)
    await Promise.resolve()
  })
}

// Mirrors Playwright's `getByRole('button', { name, exact: true })` for these
// text-only buttons: the accessible name is the visible text.
function namedButtons(name: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent?.trim() === name)
}
function requireButton(selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector)
  if (!button) throw new Error(`missing button ${selector}`)
  return button
}

test('Home keeps exactly one 新建设计 entry and gives the empty-state CTA its own contract', async () => {
  await renderHome()
  const primary = requireButton('[data-testid="home-new-design"]')
  expect(primary.textContent?.trim()).toBe('新建设计')
  // Strict-mode role query: a second same-named button used to break
  // test:figma-view-tools with a strict mode violation (#5817).
  expect(namedButtons('新建设计')).toEqual([primary])
  const emptyCta = requireButton('[data-testid="home-new-design-empty"]')
  expect(emptyCta.textContent?.trim()).toBe('新建空白设计')
  expect(namedButtons('新建空白设计')).toEqual([emptyCta])
  await act(async () => emptyCta.click())
  expect(onNew).toHaveBeenCalledOnce()
})

test('the empty-state contract also holds in English', async () => {
  interfacePreference.set({ locale: 'en' })
  await renderHome()
  const primary = requireButton('[data-testid="home-new-design"]')
  expect(primary.textContent?.trim()).toBe('New design')
  expect(namedButtons('New design')).toEqual([primary])
  const emptyCta = requireButton('[data-testid="home-new-design-empty"]')
  expect(emptyCta.textContent?.trim()).toBe('New blank design')
  expect(namedButtons('New blank design')).toEqual([emptyCta])
})

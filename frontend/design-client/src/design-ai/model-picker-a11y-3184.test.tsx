// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ModelPickerPopover, type PickerProvider } from './ModelPickerPopover'

let root: Root | undefined
let mount: HTMLDivElement | undefined

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const sampleProviders: PickerProvider[] = [
  {
    id: 'alpha',
    name: 'Alpha Cloud',
    kind: 'api',
    model: 'alpha-1',
    active: true,
    models: ['alpha-1', 'alpha-2'],
  },
  {
    id: 'beta',
    name: 'Beta Plan',
    kind: 'token_plan',
    model: 'beta-pro',
    active: false,
    coding_plan: true,
    models: ['beta-pro', 'beta-fast'],
  },
]

test('issue #3184: ModelPickerPopover includes active model in trigger aria-label, exposes menuitemradio + aria-checked, and supports ArrowDown/ArrowUp/Home/End + Enter selection', async () => {
  const selected: Array<{ providerId: string; model: string }> = []
  await act(async () => {
    root!.render(
      <ModelPickerPopover
        providers={sampleProviders}
        activeProvider={sampleProviders[0]}
        selectedModel="alpha-1"
        onSelect={(providerId, model) => selected.push({ providerId, model })}
        onOpenSettings={() => {}}
      />,
    )
  })

  // 1. Trigger accessible name includes visible active model name (WCAG 2.5.3 Label in Name).
  const trigger = document.querySelector<HTMLButtonElement>('.nomi-model-trigger')!
  expect(trigger).toBeTruthy()
  const triggerAriaLabel = trigger.getAttribute('aria-label') || ''
  expect(triggerAriaLabel).toContain('alpha-1')
  expect(triggerAriaLabel).toContain('切换模型与套餐')

  // 2. Open popover: menu container + menuitemradio + aria-checked reflect current selection.
  await act(async () => { trigger.click() })
  const menu = document.body.querySelector<HTMLElement>('.nomi-model-popover-list[role="menu"]')
  expect(menu).toBeTruthy()
  const options = [...menu!.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
  expect(options.map(btn => btn.querySelector('.nomi-model-option-name')?.textContent)).toEqual([
    'alpha-1',
    'alpha-2',
    'beta-pro',
    'beta-fast',
  ])
  expect(options.map(btn => btn.getAttribute('aria-checked'))).toEqual([
    'true',
    'false',
    'false',
    'false',
  ])

  // 3. Keyboard navigation from the search box: ArrowDown moves highlight, Enter selects without tabbing.
  const search = document.body.querySelector<HTMLInputElement>('.nomi-model-popover-search input')!
  expect(search).toBeTruthy()
  expect(search.getAttribute('aria-controls')).toBe(menu!.id)
  expect(search.getAttribute('aria-activedescendant')).toBe(options[0].id)

  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  expect(search.getAttribute('aria-activedescendant')).toBe(options[1].id)
  expect(options[1].classList.contains('is-highlighted')).toBe(true)

  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
  })
  expect(search.getAttribute('aria-activedescendant')).toBe(options[3].id)

  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
  })
  expect(search.getAttribute('aria-activedescendant')).toBe(options[2].id)

  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
  })
  expect(search.getAttribute('aria-activedescendant')).toBe(options[0].id)

  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

  expect(selected).toEqual([{ providerId: 'alpha', model: 'alpha-2' }])
  expect(document.body.querySelector('.nomi-model-popover')).toBeNull()
})

test('issue #3184: filtering in search input resets highlight to the first match so Enter selects it directly', async () => {
  const selected: Array<{ providerId: string; model: string }> = []
  await act(async () => {
    root!.render(
      <ModelPickerPopover
        providers={sampleProviders}
        activeProvider={sampleProviders[0]}
        selectedModel="alpha-1"
        onSelect={(providerId, model) => selected.push({ providerId, model })}
        onOpenSettings={() => {}}
      />,
    )
  })

  await act(async () => {
    document.querySelector<HTMLButtonElement>('.nomi-model-trigger')!.click()
  })
  const search = document.body.querySelector<HTMLInputElement>('.nomi-model-popover-search input')!
  const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    valueSetter.call(search, 'beta-fast')
    search.dispatchEvent(new Event('input', { bubbles: true }))
    search.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const matches = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
  expect(matches).toHaveLength(1)
  expect(search.getAttribute('aria-activedescendant')).toBe(matches[0].id)

  await act(async () => {
    search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(selected).toEqual([{ providerId: 'beta', model: 'beta-fast' }])
})

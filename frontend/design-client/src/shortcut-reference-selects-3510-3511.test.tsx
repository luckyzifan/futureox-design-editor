// @vitest-environment jsdom
// Focused regression contracts for #3510 and #3511 (Linux Electron zh-CN):
// the keyboard shortcuts panel's scheme and keyboard layout
// dropdowns were native <select> elements whose popups Linux Electron draws as
// OS-native lists. Both are now app-owned AppSelect listboxes with the original
// option values, order, labels and localized copy. jsdom DOM contracts only:
// no Linux Electron window or visual acceptance was run.
import { afterEach, beforeEach, expect, test } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { ShortcutReference } from './ShortcutReference'
import { closeShortcutReference, requestShortcutReference } from './shortcut-reference-session'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  interfacePreference.reset()
  shortcutPreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
})

afterEach(async () => {
  await closePanel()
  Reflect.deleteProperty(navigator, 'platform')
  interfacePreference.reset()
  shortcutPreference.reset()
})

async function closePanel() {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  closeShortcutReference(false)
  document.body.replaceChildren()
}

async function openPanel({ uiMode = 'figma', locale = 'zh-CN' }: { uiMode?: 'figma' | 'sketch'; locale?: 'zh-CN' | 'en' } = {}) {
  interfacePreference.set({ locale, uiMode })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root!.render(<ShortcutReference />) })
  await act(async () => { requestShortcutReference(document.body) })
  const panel = document.querySelector<HTMLElement>('.shortcut-reference')!
  expect(panel).not.toBeNull()
  return panel
}

const tab = (panel: HTMLElement, title: string) =>
  [...panel.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(button => button.textContent === title)!

function trigger(panel: HTMLElement, container: string, testId: string) {
  const button = panel.querySelector<HTMLButtonElement>(`${container} [data-testid="${testId}"]`)!
  expect(button).not.toBeNull()
  expect(button.tagName).toBe('BUTTON')
  expect(button.getAttribute('role')).toBe('combobox')
  expect(button.getAttribute('aria-haspopup')).toBe('listbox')
  expect(button.getAttribute('aria-expanded')).toBe('false')
  return button
}

const menu = (testId: string) =>
  document.body.querySelector<HTMLElement>(`[role="listbox"][data-testid="${testId}"]`)

const options = (listbox: HTMLElement) =>
  [...listbox.querySelectorAll<HTMLButtonElement>('[role="option"]')]

const triggerLabel = (button: HTMLButtonElement) =>
  button.querySelector<HTMLElement>('.app-select-label')!.textContent

test('#3510/#3511 the shortcuts panel has no native select for scheme or keyboard layout', async () => {
  const panel = await openPanel()
  expect(panel.querySelector('select')).toBeNull()
  expect(trigger(panel, '.shortcut-reference-profile', 'shortcut-reference-profile')).toBeTruthy()
  await act(async () => { tab(panel, '布局')!.click() })
  expect(panel.querySelector('select')).toBeNull()
  expect(trigger(panel, '.shortcut-reference-content', 'shortcut-reference-keyboard-layout')).toBeTruthy()
})

test('#3510 方案 renders an app listbox with the original options and remaps shortcuts live', async () => {
  const panel = await openPanel()
  await act(async () => { tab(panel, '选择')!.click() })
  expect(panel.querySelector('[data-shortcut-command="keyboard-box-select"]')).not.toBeNull()

  const scheme = trigger(panel, '.shortcut-reference-profile', 'shortcut-reference-profile')
  expect(scheme.getAttribute('aria-label')).toBe('快捷键方案')
  expect(triggerLabel(scheme)).toBe('跟随布局 (Figma)')

  await act(async () => { scheme.click() })
  expect(scheme.getAttribute('aria-expanded')).toBe('true')
  const listbox = menu('shortcut-reference-profile-menu')!
  expect(listbox).not.toBeNull()
  expect(listbox.className).toContain('app-select-menu')
  expect(listbox.getAttribute('aria-label')).toBe('快捷键方案')
  expect(options(listbox).map(option => [option.dataset.value, option.textContent, option.tagName])).toEqual([
    ['follow-layout', '跟随布局 (Figma)', 'BUTTON'],
    ['figma-like', 'Figma 风格', 'BUTTON'],
    ['sketch-like', 'Sketch 风格', 'BUTTON'],
  ])
  expect(options(listbox).map(option => option.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false'])

  await act(async () => {
    listbox.querySelector<HTMLButtonElement>('[role="option"][data-value="sketch-like"]')!.click()
  })
  expect(menu('shortcut-reference-profile-menu')).toBeNull()
  expect(shortcutPreference.getMode()).toBe('sketch-like')
  expect(panel.dataset.shortcutProfile).toBe('sketch-like')
  expect(triggerLabel(scheme)).toBe('Sketch 风格')
  // The explicit Sketch profile changes the shortcut list shown in Figma layout.
  expect(panel.querySelector('[data-shortcut-command="keyboard-box-select"]')).toBeNull()

  await act(async () => { scheme.click() })
  const reopened = menu('shortcut-reference-profile-menu')!
  expect(options(reopened).map(option => option.getAttribute('aria-selected'))).toEqual(['false', 'false', 'true'])
  await act(async () => {
    reopened.querySelector<HTMLButtonElement>('[role="option"][data-value="follow-layout"]')!.click()
  })
  expect(shortcutPreference.getMode()).toBe('follow-layout')
  expect(panel.dataset.shortcutProfile).toBe('figma-like')
  expect(triggerLabel(scheme)).toBe('跟随布局 (Figma)')
  await act(async () => { tab(panel, '选择')!.click() })
  expect(panel.querySelector('[data-shortcut-command="keyboard-box-select"]')).not.toBeNull()
})

test('#3511 键盘布局 renders an app listbox with all 15 layouts and remaps chords live', async () => {
  const panel = await openPanel()
  await act(async () => { tab(panel, '布局')!.click() })
  const layout = trigger(panel, '.shortcut-reference-content', 'shortcut-reference-keyboard-layout')
  expect(layout.getAttribute('aria-label')).toBe('键盘布局')
  expect(triggerLabel(layout)).toBe('US QWERTY / Generic')

  await act(async () => { layout.click() })
  expect(layout.getAttribute('aria-expanded')).toBe('true')
  const listbox = menu('shortcut-reference-keyboard-layout-menu')!
  expect(listbox).not.toBeNull()
  expect(listbox.className).toContain('app-select-menu')
  expect(listbox.getAttribute('aria-label')).toBe('键盘布局')
  const entries = options(listbox)
  expect(entries.map(option => [option.dataset.value, option.textContent, option.disabled])).toEqual([
    ['zh-pinyin', 'Chinese (Pinyin)', false],
    ['da-danish', 'Danish', false],
    ['fi-finnish', 'Finnish', false],
    ['fr-azerty', 'French AZERTY', false],
    ['de-qwertz', 'Deutsch (QWERTZ)', false],
    ['it-italian', 'Italian', false],
    ['ja-kana', 'Japanese (Kana)', false],
    ['ko-korean', 'Korean', false],
    ['nb-norwegian', 'Norwegian', false],
    ['pt-portuguese', 'Portuguese', false],
    ['es-spanish', 'Spanish', false],
    ['es-latam', 'Spanish (Latin America)', false],
    ['sv-swedish', 'Swedish', false],
    ['uk-qwerty', 'U.K. (Mac / PC)', false],
    ['us-qwerty', 'US QWERTY / Generic', false],
  ])
  expect(entries.map(option => option.getAttribute('aria-selected'))).toEqual([
    'false', 'false', 'false', 'false', 'false', 'false', 'false', 'false',
    'false', 'false', 'false', 'false', 'false', 'false', 'true',
  ])
  expect(entries.some(option => option.disabled || option.getAttribute('aria-disabled') === 'true')).toBe(false)

  // Every documented layout is selectable and persists immediately.
  await act(async () => {
    listbox.querySelector<HTMLButtonElement>('[role="option"][data-value="fr-azerty"]')!.click()
  })
  expect(menu('shortcut-reference-keyboard-layout-menu')).toBeNull()
  expect(interfacePreference.getSnapshot().figmaKeyboardLayout).toBe('fr-azerty')
  expect(triggerLabel(layout)).toBe('French AZERTY')

  await act(async () => { layout.click() })
  await act(async () => {
    menu('shortcut-reference-keyboard-layout-menu')!.querySelector<HTMLButtonElement>('[role="option"][data-value="de-qwertz"]')!.click()
  })
  expect(menu('shortcut-reference-keyboard-layout-menu')).toBeNull()
  expect(interfacePreference.getSnapshot().figmaKeyboardLayout).toBe('de-qwertz')
  expect(triggerLabel(layout)).toBe('Deutsch (QWERTZ)')

  await act(async () => { tab(panel, '选择')!.click() })
  expect(panel.querySelector('[data-shortcut-command="select-parent"] kbd')!.textContent).toBe('#')
})

test('#3510/#3511 Escape and a repeated trigger click dismiss each listbox without changing the value', async () => {
  const panel = await openPanel()
  const scheme = trigger(panel, '.shortcut-reference-profile', 'shortcut-reference-profile')
  const schemeMenu = 'shortcut-reference-profile-menu'

  // A second trigger click dismisses the scheme listbox without changing the value.
  await act(async () => { scheme.click() })
  expect(menu(schemeMenu)).not.toBeNull()
  await act(async () => { scheme.click() })
  expect(menu(schemeMenu)).toBeNull()
  expect(triggerLabel(scheme)).toBe('跟随布局 (Figma)')
  expect(shortcutPreference.getMode()).toBe('follow-layout')

  // Escape closes only the scheme listbox; the panel stays open and the value is unchanged.
  await act(async () => { scheme.click() })
  expect(menu(schemeMenu)).not.toBeNull()
  await act(async () => {
    scheme.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(menu(schemeMenu)).toBeNull()
  expect(document.querySelector('.shortcut-reference')).not.toBeNull()
  expect(triggerLabel(scheme)).toBe('跟随布局 (Figma)')
  expect(shortcutPreference.getMode()).toBe('follow-layout')
  expect(scheme.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(scheme)

  await act(async () => { tab(panel, '布局')!.click() })
  const layout = trigger(panel, '.shortcut-reference-content', 'shortcut-reference-keyboard-layout')
  const layoutMenu = 'shortcut-reference-keyboard-layout-menu'

  // A second trigger click dismisses the keyboard-layout listbox without changing the value.
  await act(async () => { layout.click() })
  expect(menu(layoutMenu)).not.toBeNull()
  await act(async () => { layout.click() })
  expect(menu(layoutMenu)).toBeNull()
  expect(triggerLabel(layout)).toBe('US QWERTY / Generic')
  expect(interfacePreference.getSnapshot().figmaKeyboardLayout).toBe('us-qwerty')

  // Escape closes only the keyboard-layout listbox; the panel stays open and the value is unchanged.
  await act(async () => { layout.click() })
  expect(menu(layoutMenu)).not.toBeNull()
  await act(async () => {
    layout.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  expect(menu(layoutMenu)).toBeNull()
  expect(document.querySelector('.shortcut-reference')).not.toBeNull()
  expect(triggerLabel(layout)).toBe('US QWERTY / Generic')
  expect(interfacePreference.getSnapshot().figmaKeyboardLayout).toBe('us-qwerty')
  expect(layout.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(layout)
})

test('#3510/#3511 scheme and keyboard layout keep English copy in the en locale', async () => {
  const panel = await openPanel({ locale: 'en' })
  const scheme = trigger(panel, '.shortcut-reference-profile', 'shortcut-reference-profile')
  expect(scheme.getAttribute('aria-label')).toBe('Shortcut profile')
  expect(triggerLabel(scheme)).toBe('Follow Layout (Figma)')
  await act(async () => { scheme.click() })
  expect(menu('shortcut-reference-profile-menu')!.getAttribute('aria-label')).toBe('Shortcut profile')
  expect(options(menu('shortcut-reference-profile-menu')!).map(option => [option.dataset.value, option.textContent])).toEqual([
    ['follow-layout', 'Follow Layout (Figma)'],
    ['figma-like', 'Figma-like'],
    ['sketch-like', 'Sketch-like'],
  ])
  await act(async () => { scheme.click() })

  await act(async () => { tab(panel, 'Layout')!.click() })
  const layout = trigger(panel, '.shortcut-reference-content', 'shortcut-reference-keyboard-layout')
  expect(layout.getAttribute('aria-label')).toBe('Keyboard layout')
  expect(triggerLabel(layout)).toBe('US QWERTY / Generic')
  await act(async () => { layout.click() })
  const listbox = menu('shortcut-reference-keyboard-layout-menu')!
  expect(listbox.getAttribute('aria-label')).toBe('Keyboard layout')
  const entries = options(listbox)
  expect(entries).toHaveLength(15)
  expect(entries.find(option => option.dataset.value === 'zh-pinyin')?.textContent).toBe('Chinese (Pinyin)')
  expect(entries.find(option => option.dataset.value === 'es-latam')?.textContent).toBe('Spanish (Latin America)')
  expect(entries.find(option => option.dataset.value === 'de-qwertz')?.textContent).toBe('Deutsch (QWERTZ)')
  expect(entries.filter(option => !option.disabled).map(option => option.dataset.value))
    .toEqual(['zh-pinyin', 'da-danish', 'fi-finnish', 'fr-azerty', 'de-qwertz', 'it-italian', 'ja-kana', 'ko-korean', 'nb-norwegian', 'pt-portuguese', 'es-spanish', 'es-latam', 'sv-swedish', 'uk-qwerty', 'us-qwerty'])
})

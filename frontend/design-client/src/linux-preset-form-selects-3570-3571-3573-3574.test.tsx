// @vitest-environment jsdom
// Regression coverage for Linux preset edit form listboxes
// (#3570 #3571 #3573 #3574): row format and affix-mode controls use the
// in-app AppSelect listbox instead of OS-native <select> popups in both Figma
// and Sketch layouts and both locales, keep option values/order/labels, update
// the draft state, and still create/edit presets.
//
// jsdom/DOM contracts only: no Linux Electron visual run.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ExportPresetsManager } from './ExportPresetsManager'
import { exportPresetsPreference } from './export-presets'
import { interfacePreference } from './interface-preference'

let mount: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  exportPresetsPreference.reset()
  localStorage.clear()
  if (typeof Element.prototype.scrollTo !== 'function') Element.prototype.scrollTo = () => {}
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  exportPresetsPreference.reset()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

const copy = {
  zh: {
    edit: '编辑',
    cancel: '取消',
    save: '保存预设',
    create: '＋ 新建预设',
    name: '导出预设名称',
    suffix: '后缀',
    prefix: '前缀',
    affixLabel: (index: number) => `规则前后缀模式 ${index}`,
    formatLabel: (index: number) => `规则格式 ${index}`,
  },
  en: {
    edit: 'Edit',
    cancel: 'Cancel',
    save: 'Save preset',
    create: '+ New preset',
    name: 'Export preset name',
    suffix: 'Suffix',
    prefix: 'Prefix',
    affixLabel: (index: number) => `Item affix mode ${index}`,
    formatLabel: (index: number) => `Item format ${index}`,
  },
} as const

const dialog = () => mount.querySelector<HTMLElement>('[role="dialog"]')!

function trigger(label: string) {
  const button = dialog().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(button, `${label} trigger`).not.toBeNull()
  expect(button!.getAttribute('role')).toBe('combobox')
  expect(dialog().querySelector(`select[aria-label="${label}"]`), `${label} native select`).toBeNull()
  return button!
}

function labelOf(controlLabel: string) {
  return trigger(controlLabel).querySelector('.app-select-label')?.textContent ?? ''
}

function options(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLButtonElement>('[role="option"]')]
}

async function openMenu(controlLabel: string) {
  await act(async () => { trigger(controlLabel).click() })
  const menu = dialog().querySelector<HTMLElement>(`[role="listbox"][aria-label="${controlLabel}"]`)
  expect(menu, `${controlLabel} listbox`).not.toBeNull()
  expect(menu!.className).toContain('app-select-menu')
  expect(menu!.closest('[role="dialog"]')).toBe(dialog())
  return menu!
}

async function choose(controlLabel: string, value: string) {
  const menu = await openMenu(controlLabel)
  const option = menu.querySelector<HTMLButtonElement>(`[role="option"][data-value="${value}"]`)
  expect(option, `${controlLabel}=${value} option`).not.toBeNull()
  await act(async () => { option!.click() })
  expect(dialog().querySelector(`[role="listbox"][aria-label="${controlLabel}"]`)).toBeNull()
}

async function pressEscape(controlLabel: string) {
  const button = trigger(controlLabel)
  await act(async () => {
    button.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
}

function setInputValue(input: HTMLInputElement, value: string) {
  input.focus()
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}

const FORMAT_VALUES = ['png', 'jpeg', 'webp', 'svg', 'eps', 'pdf', 'pdf-vector', 'tiff', 'heic']
const FORMAT_LABELS = ['PNG', 'JPG', 'WEBP', 'SVG', 'EPS', 'PDF', 'PDF (Vector)', 'TIFF', 'HEIC']

test('#3570 #3571 #3573 #3574 preset edit form uses app listboxes in both layouts and locales', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    for (const locale of ['zh-CN', 'en'] as const) {
      await act(async () => {
        interfacePreference.set({ locale, uiMode })
        exportPresetsPreference.reset()
      })
      const text = locale === 'en' ? copy.en : copy.zh

      await act(async () => {
        root.render(
          <div role="dialog">
            <ExportPresetsManager key={`${uiMode}-${locale}`} onApply={() => {}} />
          </div>,
        )
      })

      // Open the iOS preset for editing, as in the reported flow.
      const iosRow = dialog().querySelector<HTMLElement>('[data-preset-id="ios"]')!
      const editButton = [...iosRow.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent === text.edit)!
      expect(editButton).toBeTruthy()
      await act(async () => { editButton.click() })

      const editor = dialog().querySelector<HTMLElement>('[data-testid="export-preset-editor"]')!
      expect(editor).not.toBeNull()
      expect(editor.querySelectorAll('select')).toHaveLength(0)

      expect(labelOf(text.affixLabel(1))).toBe(text.suffix)
      expect(labelOf(text.formatLabel(1))).toBe('PNG')
      expect(labelOf(text.formatLabel(2))).toBe('PNG')

      // Affix mode: suffix then prefix, current suffix highlighted.
      let affixMenu = await openMenu(text.affixLabel(1))
      expect(options(affixMenu).map(option => option.dataset.value)).toEqual(['suffix', 'prefix'])
      expect(options(affixMenu).map(option => option.textContent)).toEqual([text.suffix, text.prefix])
      expect(options(affixMenu)[0].getAttribute('aria-selected')).toBe('true')
      expect(options(affixMenu)[1].getAttribute('aria-selected')).toBe('false')

      // Escape dismisses without changing the value.
      await pressEscape(text.affixLabel(1))
      expect(dialog().querySelector(`[role="listbox"][aria-label="${text.affixLabel(1)}"]`)).toBeNull()
      expect(labelOf(text.affixLabel(1))).toBe(text.suffix)
      affixMenu = await openMenu(text.affixLabel(1))
      expect(options(affixMenu)[0].getAttribute('aria-selected')).toBe('true')

      // Clicking the trigger again dismisses without changing the value.
      await act(async () => { trigger(text.affixLabel(1)).click() })
      expect(dialog().querySelector(`[role="listbox"][aria-label="${text.affixLabel(1)}"]`)).toBeNull()
      expect(labelOf(text.affixLabel(1))).toBe(text.suffix)

      // Choosing the app-owned option updates the row draft.
      await choose(text.affixLabel(1), 'prefix')
      expect(labelOf(text.affixLabel(1))).toBe(text.prefix)
      await act(async () => { trigger(text.affixLabel(1)).click() })
      expect(dialog().querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${text.affixLabel(1)}"] [role="option"][data-value="prefix"]`)?.getAttribute('aria-selected')).toBe('true')
      await act(async () => { trigger(text.affixLabel(1)).click() })

      // Format: full option list in the original order and labels.
      let formatMenu = await openMenu(text.formatLabel(1))
      expect(options(formatMenu).map(option => option.dataset.value)).toEqual(FORMAT_VALUES)
      expect(options(formatMenu).map(option => option.textContent)).toEqual(FORMAT_LABELS)
      expect(options(formatMenu)[0].getAttribute('aria-selected')).toBe('true')

      // Escape and repeat-trigger dismissal leave PNG selected.
      await pressEscape(text.formatLabel(1))
      expect(dialog().querySelector(`[role="listbox"][aria-label="${text.formatLabel(1)}"]`)).toBeNull()
      expect(labelOf(text.formatLabel(1))).toBe('PNG')
      formatMenu = await openMenu(text.formatLabel(1))
      expect(options(formatMenu)[0].getAttribute('aria-selected')).toBe('true')
      await act(async () => { trigger(text.formatLabel(1)).click() })
      expect(dialog().querySelector(`[role="listbox"][aria-label="${text.formatLabel(1)}"]`)).toBeNull()
      expect(labelOf(text.formatLabel(1))).toBe('PNG')

      await choose(text.formatLabel(1), 'jpeg')
      expect(labelOf(text.formatLabel(1))).toBe('JPG')
      await choose(text.formatLabel(2), 'pdf-vector')
      expect(labelOf(text.formatLabel(2))).toBe('PDF (Vector)')

      // Cancel discards the draft, so nothing is persisted from the picker.
      const cancelButton = [...editor.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent === text.cancel)!
      await act(async () => { cancelButton.click() })
      expect(dialog().querySelector('[data-testid="export-preset-editor"]')).toBeNull()
      expect(exportPresetsPreference.getSnapshot().find(preset => preset.id === 'ios')?.items[0])
        .toMatchObject({ format: 'png', mode: 'suffix' })
    }
  }
})

test('#3570 #3571 #3573 #3574 preset create and edit persist app-listbox format and affix choices', async () => {
  for (const uiMode of ['figma', 'sketch'] as const) {
    await act(async () => {
      interfacePreference.set({ locale: 'zh-CN', uiMode })
      exportPresetsPreference.reset()
    })

    await act(async () => {
      root.render(
        <div role="dialog">
          <ExportPresetsManager key={uiMode} />
        </div>,
      )
    })

    await act(async () => {
      dialog().querySelector<HTMLButtonElement>('[data-testid="create-export-preset"]')!.click()
    })
    let editor = dialog().querySelector<HTMLElement>('[data-testid="export-preset-editor"]')!
    expect(editor.querySelectorAll('select')).toHaveLength(0)
    expect(labelOf(copy.zh.formatLabel(1))).toBe('PNG')
    expect(labelOf(copy.zh.affixLabel(1))).toBe(copy.zh.suffix)

    const nameInput = editor.querySelector<HTMLInputElement>('input[aria-label="导出预设名称"]')!
    await act(async () => { setInputValue(nameInput, 'Icon Bundle') })
    await choose(copy.zh.affixLabel(1), 'prefix')
    await choose(copy.zh.formatLabel(1), 'webp')
    await choose(copy.zh.formatLabel(2), 'svg')

    await act(async () => {
      dialog().querySelector<HTMLButtonElement>('[data-testid="save-export-preset"]')!.click()
    })
    expect(dialog().querySelector('[data-testid="export-preset-editor"]')).toBeNull()

    const created = exportPresetsPreference.getSnapshot().find(preset => preset.name === 'Icon Bundle')!
    expect(created).toBeTruthy()
    expect(created.items).toEqual([
      { scale: 1, suffix: '', format: 'webp', mode: 'prefix' },
      { scale: 2, suffix: '@2x', format: 'svg', mode: 'suffix' },
    ])

    // Editing the saved preset opens with the chosen values and saves again.
    const createdRow = dialog().querySelector<HTMLElement>(`[data-preset-id="${created.id}"]`)!
    await act(async () => {
      [...createdRow.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => button.textContent === copy.zh.edit)!.click()
    })
    editor = dialog().querySelector<HTMLElement>('[data-testid="export-preset-editor"]')!
    expect(editor.querySelectorAll('select')).toHaveLength(0)
    expect(labelOf(copy.zh.affixLabel(1))).toBe(copy.zh.prefix)
    expect(labelOf(copy.zh.formatLabel(1))).toBe('WEBP')
    expect(labelOf(copy.zh.formatLabel(2))).toBe('SVG')

    await choose(copy.zh.formatLabel(1), 'heic')
    await act(async () => {
      dialog().querySelector<HTMLButtonElement>('[data-testid="save-export-preset"]')!.click()
    })
    expect(exportPresetsPreference.getSnapshot().find(preset => preset.id === created.id)?.items[0])
      .toMatchObject({ format: 'heic', mode: 'prefix' })
  }
})

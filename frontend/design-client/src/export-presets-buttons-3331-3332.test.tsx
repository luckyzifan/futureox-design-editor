// @vitest-environment jsdom
// #3331 #3332: narrow export preset cards in the Figma and Sketch inspectors
// squeezed the Apply/Edit/Delete buttons until each two-character Chinese label
// broke into two lines, and preset names broke mid-name as well. Pin the
// single-line button and unbroken name contracts in both locales.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ExportPresetsManager } from './ExportPresetsManager'
import * as exportApi from './export'
import { exportPresetsPreference } from './export-presets'
import { interfacePreference } from './interface-preference'

let mount: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  exportPresetsPreference.reset()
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
})

test('#3331 #3332 export preset card buttons stay on one line and preset names stay whole', async () => {
  await act(async () => root.render(<ExportPresetsManager onApply={() => {}} />))
  const rows = [...mount.querySelectorAll<HTMLElement>('[data-testid="export-preset-row"]')]
  expect(rows.length).toBeGreaterThanOrEqual(3)
  expect(rows.map(row => row.querySelector('strong')?.textContent)).toEqual(expect.arrayContaining([
    'iOS (@1x/@2x/@3x)', 'Android (mdpi–xxxhdpi)', 'Web (1x/2x WebP+PNG)',
  ]))
  for (const row of rows) {
    const header = row.firstElementChild as HTMLElement
    expect(header.style.flexWrap).toBe('wrap')
    const name = row.querySelector('strong')!
    expect(name.style.whiteSpace).toBe('nowrap')
    expect(name.style.overflow).toBe('hidden')
    expect(name.style.textOverflow).toBe('ellipsis')
    expect(name.style.minWidth).toBe('0')
    expect(name.getAttribute('title')).toBe(name.textContent)
    const actions = header.lastElementChild as HTMLElement
    expect(actions.style.flexShrink).toBe('0')
    expect(actions.style.flexWrap).toBe('nowrap')
    const buttons = [...actions.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.map(button => button.textContent)).toEqual(['应用', '复制', '编辑', '删除'])
    for (const button of buttons) {
      expect(button.style.whiteSpace).toBe('nowrap')
      expect(button.style.flexShrink).toBe('0')
    }
  }
  await act(async () => {
    interfacePreference.set({ locale: 'en' })
    root.render(<ExportPresetsManager onApply={() => {}} />)
  })
  const firstRow = mount.querySelector<HTMLElement>('[data-testid="export-preset-row"]')!
  expect([...firstRow.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Apply', 'Duplicate', 'Edit', 'Delete'])
  expect(firstRow.querySelector('strong')?.style.whiteSpace).toBe('nowrap')
})

test('#5942 export presets hide AVIF without runtime encoding, mark existing AVIF presets, and block saving them', async () => {
  const supportsAvif = vi.spyOn(exportApi, 'supportsAvifEncode').mockReturnValue(false)
  await act(async () => root.render(<ExportPresetsManager />))
  await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="create-export-preset"]')!.click() })
  const openFormat = async () => {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="规则格式 1"]')!
    await act(async () => trigger.click())
    return document.querySelector<HTMLElement>('[role="listbox"][aria-label="规则格式 1"]')!
  }
  let menu = await openFormat()
  expect(menu.querySelector('[role="option"][data-value="avif"]')).toBeNull()
  await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="规则格式 1"]')!.click() })

  let presetId = ''
  await act(async () => {
    presetId = exportPresetsPreference.createPreset('QA-AVIF-Test', [
      { scale: 1, suffix: '', format: 'avif', mode: 'suffix' },
    ]).id
  })
  const row = document.querySelector<HTMLElement>(`[data-preset-id="${presetId}"]`)!
  expect(row.textContent).toContain('AVIF（当前环境不可用）')
  const edit = [...row.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === '编辑')!
  await act(async () => edit.click())
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-testid="save-export-preset"]')!.click() })
  expect(document.querySelector('[role="status"]')?.textContent).toContain('当前环境不支持 AVIF 编码')
  expect(exportPresetsPreference.getSnapshot().find(preset => preset.id === presetId)?.items[0].format).toBe('avif')

  supportsAvif.mockReturnValue(true)
  await act(async () => root.render(<ExportPresetsManager key="avif-supported" />))
  await act(async () => { mount.querySelector<HTMLButtonElement>('[data-testid="create-export-preset"]')!.click() })
  menu = await openFormat()
  expect(menu.querySelector<HTMLElement>('[role="option"][data-value="avif"]')).not.toBeNull()
})

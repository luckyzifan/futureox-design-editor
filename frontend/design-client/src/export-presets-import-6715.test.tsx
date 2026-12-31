// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as exportApi from './export'
import { ExportPresetsManager } from './ExportPresetsManager'
import {
  exportPresetsPreference as store, EXPORT_PRESETS_STORAGE_KEY,
  MAX_EXPORT_PRESETS, MAX_EXPORT_PRESETS_BYTES, MAX_ITEMS_PER_PRESET,
} from './export-presets'
import { interfacePreference } from './interface-preference'
import { installTestGlobals } from './test-dom'

const item = { scale: 2, format: 'jpg', mode: 'prefix', suffix: '2x/' }
const preset = { id: 'ios', name: 'Retina', items: [item] }
const json = JSON.stringify([preset])

beforeEach(() => { store.reset() })
afterEach(() => { store.reset() })

test.each([
  [null, 'invalid-item'],
  [[], 'invalid-item'],
  [{ name: 'Missing' }, 'max-items'],
  [{ ...preset, items: [] }, 'max-items'],
  [{ ...preset, items: Array(MAX_ITEMS_PER_PRESET + 1).fill(item) }, 'max-items'],
  [{ ...preset, items: [{ ...item, scale: 0 }] }, 'invalid-scale'],
] as const)('rejects a bad entry after a valid preset without publishing a partial import (%#)', (bad, code) => {
  const original = store.createPreset('Existing', [{ scale: 1, format: 'png', suffix: '' }])
  store.setDefaultPreset(original.id)
  const before = store.getSnapshot()
  const stored = localStorage.getItem(EXPORT_PRESETS_STORAGE_KEY)
  const notify = vi.fn()
  const unsubscribe = store.subscribe(notify)
  try {
    expect(() => store.importJson(JSON.stringify([preset, bad]))).toThrow(expect.objectContaining({ code }))
    expect(store.getSnapshot()).toBe(before)
    expect(store.getDefaultPresetId()).toBe(original.id)
    expect(localStorage.getItem(EXPORT_PRESETS_STORAGE_KEY)).toBe(stored)
    expect(notify).not.toHaveBeenCalled()
  } finally {
    unsubscribe()
  }
})

test('rejects overflow as a batch and still accepts an exact fit with duplicate IDs', () => {
  const before = store.getSnapshot()
  const remaining = MAX_EXPORT_PRESETS - before.length
  const batch = Array(remaining).fill(preset)
  expect(() => store.importJson(JSON.stringify([...batch, preset]))).toThrow(expect.objectContaining({ code: 'max-presets' }))
  expect(store.getSnapshot()).toBe(before)
  expect(store.importJson(JSON.stringify(batch))).toEqual({ imported: remaining, total: MAX_EXPORT_PRESETS })
  expect(new Set(store.getSnapshot().map(p => p.id)).size).toBe(MAX_EXPORT_PRESETS)
  expect(store.getSnapshot().at(-1)?.items).toEqual([{ ...item, format: 'jpeg' }])
})

describe('export preset file imports', () => {
  let mount: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const toggle = () => act(() => mount.querySelector<HTMLButtonElement>('[data-testid="import-export-presets"]')!.click())
  const choose = (text: () => Promise<string>, size = json.length) => {
    const input = mount.querySelector<HTMLInputElement>('input[type=file]')!
    Object.defineProperty(input, 'files', { configurable: true, value: [{ text, size }] })
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  }

  beforeEach(() => {
    installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
    vi.spyOn(exportApi, 'supportsAvifEncode').mockReturnValue(false)
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    mount = document.createElement('div')
    document.body.append(mount)
    root = createRoot(mount)
    act(() => root.render(<ExportPresetsManager />))
    toggle()
  })

  afterEach(() => {
    act(() => root.unmount())
    mount.remove()
    interfacePreference.reset()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  test('rejects oversized files before reading their contents', async () => {
    const text = vi.fn(async () => json)
    await act(async () => choose(text, MAX_EXPORT_PRESETS_BYTES + 1))
    expect(text).not.toHaveBeenCalled()
    expect(mount.querySelector('[role=status]')?.textContent).toContain('size limit')
  })

  test.each(['cancel', 'escape', 'unmount'])('ignores a read that finishes after %s', async action => {
    const before = store.getSnapshot()
    let finish!: (value: string) => void
    choose(() => new Promise(resolve => { finish = resolve }))
    act(() => {
      if (action === 'unmount') root.render(null)
      else if (action === 'cancel') mount.querySelector<HTMLButtonElement>('[data-testid="export-presets-import-panel"] button:not([data-testid])')!.click()
      else mount.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    if (action !== 'unmount') toggle()
    await act(async () => finish(json))
    expect(store.getSnapshot()).toBe(before)
    if (action !== 'unmount') expect(mount.querySelector('textarea')?.value).toBe('')
  })

  test.each(['picker', 'read'])('typing a newer draft supersedes an unfinished %s', async stage => {
    const before = store.getSnapshot()
    let finish!: () => void
    const pending = new Promise<void>(resolve => { finish = resolve })
    if (stage === 'picker') {
      const pickFiles = vi.fn(async () => {
        await pending
        return { status: 'ok', files: [{ displayName: 'presets.json', bytes: new TextEncoder().encode(json) }] }
      })
      installTestGlobals({
        File: class extends File { async text() { return json } },
        coreDesktop: { version: 1, pickFiles },
      })
      await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="import-export-presets-file"]')!.click())
      expect(pickFiles).toHaveBeenCalledOnce()
    } else {
      choose(() => pending.then(() => json))
    }
    const textarea = mount.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'draft')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => finish())
    expect(store.getSnapshot()).toBe(before)
    expect(mount.querySelector('textarea')?.value).toBe('draft')
  })

  test('reports current read errors without exposing the browser error', async () => {
    await act(async () => choose(async () => { throw new Error('private file location') }))
    expect(mount.querySelector('[role=status]')?.textContent).toBe('Could not read the export presets file.')
  })

  test('only the latest file can import and report status', async () => {
    const before = store.getSnapshot()
    let fail!: (error: Error) => void
    choose(() => new Promise((_, reject) => { fail = reject }))
    await act(async () => choose(async () => json))
    await act(async () => fail(new Error('late read error')))
    expect(store.getSnapshot()).toHaveLength(before.length + 1)
    expect(store.getSnapshot().at(-1)?.name).toBe('Retina')
    expect(mount.querySelector('[role=status]')?.textContent).toContain('Imported 1')
  })
})

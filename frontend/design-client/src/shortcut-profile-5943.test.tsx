// Issue #5943: scheme-scoped shortcut overrides, reserved native/system chords,
// reset-all, self-recording the default, and accurate unsupported-key errors.
// Real DOM/React/WASM are not required for these settings and resolver checks.
import { installDom } from './test-dom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { createInterfacePreference, interfacePreference, INTERFACE_PREFERENCE_KEY } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { applyShortcutOverride, reservedShortcutLabel, resetAllShortcutOverrides, shortcutConflictCommand } from './shortcut-customization'
import { resolveShortcut, shortcutBindings, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let dom: ReturnType<typeof installDom>
let root: Root
let host: HTMLDivElement

const figmaMac: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
const sketchMac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }

function key(value: string, code: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return { key: value, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false, ...overrides }
}

function overridesByScheme() {
  return interfacePreference.getSnapshot().shortcutOverrides as unknown as {
    figma: Record<string, string>
    sketch: Record<string, string>
  }
}

beforeEach(() => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'localStorage'])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  resetAllShortcutOverrides()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  resetAllShortcutOverrides()
  dom.window.close()
})

async function renderSettings(locale: 'zh-CN' | 'en' = 'zh-CN') {
  interfacePreference.set({ uiMode: 'figma', locale })
  shortcutPreference.set('figma-like')
  await act(async () => { root.render(<KeyboardProfileSettings />) })
}

test('#5943 Figma and Sketch override slots are isolated across layouts', () => {
  interfacePreference.set({ uiMode: 'figma' })
  shortcutPreference.reset()
  expect(applyShortcutOverride('duplicate', 'Mod+Shift+P', figmaMac)).toEqual({ ok: true })
  expect(shortcutBindings(figmaMac).find(binding => binding.command === 'duplicate')?.combo).toBe('Mod+Shift+P')

  // Switching to Sketch uses the Sketch slot: duplicate returns to Mod+D and
  // round-to-pixel keeps Mod+Shift+P without a second owner.
  interfacePreference.set({ uiMode: 'sketch' })
  expect(shortcutBindings(sketchMac).find(binding => binding.command === 'duplicate')?.combo).toBe('Mod+D')
  expect(shortcutBindings(sketchMac).find(binding => binding.command === 'round-to-pixel')?.combo).toBe('Mod+Shift+P')
  expect(resolveShortcut(key('p', 'KeyP', { metaKey: true, shiftKey: true }), sketchMac)?.command).toBe('round-to-pixel')
  expect(shortcutConflictCommand('Mod+Shift+P', 'duplicate', sketchMac)).toBe('round-to-pixel')
  expect(overridesByScheme().figma.duplicate).toBe('Mod+Shift+P')
  expect(overridesByScheme().sketch.duplicate).toBeUndefined()

  interfacePreference.set({ uiMode: 'figma' })
  expect(shortcutBindings(figmaMac).find(binding => binding.command === 'duplicate')?.combo).toBe('Mod+Shift+P')
})

test('#5943 legacy flat overrides migrate to the active layout scheme only', () => {
  const figmaStore = createInterfacePreference(() => ({
    getItem: name => name === INTERFACE_PREFERENCE_KEY
      ? JSON.stringify({ uiMode: 'figma', shortcutOverrides: { duplicate: 'Mod+Alt+Shift+9' } }) : null,
    setItem() {},
  }))
  const figma = figmaStore.getSnapshot().shortcutOverrides as unknown as { figma: Record<string, string>; sketch: Record<string, string> }
  expect(figma.figma.duplicate).toBe('Mod+Alt+Shift+9')
  expect(figma.sketch.duplicate).toBeUndefined()

  const sketchStore = createInterfacePreference(() => ({
    getItem: name => name === INTERFACE_PREFERENCE_KEY
      ? JSON.stringify({ uiMode: 'sketch', shortcutOverrides: { duplicate: 'Mod+Alt+Shift+8' } }) : null,
    setItem() {},
  }))
  const sketch = sketchStore.getSnapshot().shortcutOverrides as unknown as { figma: Record<string, string>; sketch: Record<string, string> }
  expect(sketch.sketch.duplicate).toBe('Mod+Alt+Shift+8')
  expect(sketch.figma.duplicate).toBeUndefined()
})

test('#5943 native system and app window/tab shortcuts are reserved with localized sources', async () => {
  expect(shortcutConflictCommand('Mod+Shift+W', 'duplicate', figmaMac)).toBe('close-window')
  expect(shortcutConflictCommand('Mod+Shift+W', 'duplicate', { ...figmaMac, platform: 'windows' })).toBe('close-window')
  expect(shortcutConflictCommand('Mod+Shift+T', 'duplicate', figmaMac)).toBe('reopen-closed-tab')
  expect(shortcutConflictCommand('Alt+F4', 'duplicate', { ...figmaMac, platform: 'windows' })).toBe('close-window')
  expect(shortcutConflictCommand('Ctrl+1', 'duplicate', sketchMac)).toBe('sketch-show-canvas')
  expect(shortcutConflictCommand('Ctrl+2', 'duplicate', sketchMac)).toBe('sketch-show-assets')
  expect(shortcutConflictCommand('Ctrl+1', 'duplicate', figmaMac)).toBeDefined()
  expect(applyShortcutOverride('duplicate', 'Mod+Shift+W', figmaMac)).toEqual({ ok: false, reason: 'conflict', command: 'close-window' })
  expect(reservedShortcutLabel('close-window', 'zh-CN')).toBe('关闭窗口')
  expect(reservedShortcutLabel('reopen-closed-tab', 'zh-CN')).toContain('重新打开')
  expect(reservedShortcutLabel('reopen-closed-tab', 'en')).toBe('Reopen closed tab')
  expect(reservedShortcutLabel('sketch-show-canvas', 'en')).toBe('Canvas (resource view)')
  expect(reservedShortcutLabel('sketch-show-assets', 'zh-CN')).toBe('资源视图')
  // Existing Figma/Sketch defaults are not overblocked.
  expect(shortcutConflictCommand('Mod+Shift+P', 'duplicate', figmaMac)).toBeUndefined()
  expect(shortcutConflictCommand('Mod+1', 'zoom-fit', { profile: 'figma-like', platform: 'windows', desktop: true, uiMode: 'figma' })).toBeUndefined()

  await renderSettings('zh-CN')
  const edit = host.querySelector<HTMLButtonElement>('[data-testid="shortcut-edit-duplicate"]')
  await act(async () => edit?.click())
  await act(async () => {
    edit?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'w', code: 'KeyW', metaKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  })
  const alert = host.querySelector<HTMLElement>('[data-shortcut-command="duplicate"] [role="alert"]')
  expect(alert?.textContent).toContain('关闭窗口')
  expect(overridesByScheme().figma.duplicate).toBeUndefined()
})

test('#5943 reset-all button clears overrides in both schemes', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  expect(applyShortcutOverride('duplicate', 'Mod+Alt+Shift+9', figmaMac).ok).toBe(true)
  expect(applyShortcutOverride('duplicate', 'Mod+Alt+Shift+8', sketchMac).ok).toBe(true)
  await renderSettings()
  const resetAll = host.querySelector<HTMLButtonElement>('[data-testid="shortcut-reset-all"]')
  expect(resetAll).not.toBeNull()
  expect(resetAll?.textContent).toContain('重置全部快捷键')
  expect(host.querySelectorAll('[data-customized="true"]').length).toBeGreaterThan(0)
  await act(async () => resetAll?.click())
  expect(overridesByScheme().figma).toEqual({})
  expect(overridesByScheme().sketch).toEqual({})
  expect(host.querySelectorAll('[data-customized="true"]').length).toBe(0)
})

test('#5943 re-recording a command default clears the override and customized marker', async () => {
  expect(applyShortcutOverride('duplicate', 'Mod+Alt+Shift+9', figmaMac)).toEqual({ ok: true })
  await renderSettings()
  const row = () => host.querySelector<HTMLElement>('[data-shortcut-command="duplicate"]')
  expect(row()?.getAttribute('data-customized')).toBe('true')
  const edit = row()?.querySelector<HTMLButtonElement>('[data-testid="shortcut-edit-duplicate"]')
  await act(async () => edit?.click())
  await act(async () => {
    edit?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'd', code: 'KeyD', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(overridesByScheme().figma.duplicate).toBeUndefined()
  expect(row()?.getAttribute('data-customized')).toBeNull()
  expect(row()?.querySelector('[data-testid="shortcut-reset-duplicate"]')).toBeNull()
  expect(shortcutBindings(figmaMac).find(binding => binding.command === 'duplicate')?.combo).toBe('Mod+D')
  // Calling the direct API with the default is also a no-op.
  expect(applyShortcutOverride('duplicate', 'Mod+D', figmaMac)).toEqual({ ok: true })
  expect(overridesByScheme().figma.duplicate).toBeUndefined()
})

test('#5943 Command+Enter reports an unsupported primary key instead of a missing modifier', async () => {
  await renderSettings('zh-CN')
  const edit = host.querySelector<HTMLButtonElement>('[data-testid="shortcut-edit-duplicate"]')
  await act(async () => edit?.click())
  await act(async () => {
    edit?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
  })
  const alert = () => host.querySelector<HTMLElement>('[data-shortcut-command="duplicate"] [role="alert"]')
  expect(alert()?.textContent).toContain('Enter')
  expect(alert()?.textContent).toContain('不可作为')
  expect(alert()?.textContent).not.toContain('Command / Ctrl / Option')
  expect(overridesByScheme().figma.duplicate).toBeUndefined()

  // Bare Enter still reports the missing modifier copy.
  await act(async () => {
    edit?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }))
  })
  expect(alert()?.textContent).toContain('Command / Ctrl / Option')

  // English locale uses the matching unsupported-key copy too.
  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  await act(async () => {
    edit?.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(alert()?.textContent).toContain('Enter')
  expect(alert()?.textContent).toContain('main key')
  expect(alert()?.textContent).not.toContain('Command / Ctrl / Option')
})

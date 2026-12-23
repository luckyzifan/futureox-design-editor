import { expect, test } from 'vitest'
import { createInterfacePreference, FIGMA_KEYBOARD_LAYOUTS, INTERFACE_PREFERENCE_KEY, isFigmaKeyboardLayout, type FigmaKeyboardLayout } from './interface-preference'
import { resolveShortcut, shortcutBindings, shortcutLabel, shortcutLabels, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'

function key(value: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key: value,
    code: value.length === 1 && /[a-z]/i.test(value) ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
  }
}
function memoryStorage(initial?: Record<string, unknown>) {
  const bag = new Map<string, string>()
  if (initial) bag.set(INTERFACE_PREFERENCE_KEY, JSON.stringify(initial))
  return { getItem: (name: string) => bag.get(name) ?? null, setItem: (name: string, value: string) => { bag.set(name, value) } }
}
const ukMac: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', keyboardLayout: 'uk-qwerty' }
const ukWindows: ShortcutContext = { profile: 'figma-like', platform: 'windows', uiMode: 'figma', keyboardLayout: 'uk-qwerty' }
const german: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', keyboardLayout: 'de-qwertz' }

test('#3054 lists all fifteen documented layouts and marks every one selectable', () => {
  expect(FIGMA_KEYBOARD_LAYOUTS).toHaveLength(15)
  const ids = [
    'zh-pinyin', 'da-danish', 'fi-finnish', 'fr-azerty', 'de-qwertz', 'it-italian', 'ja-kana',
    'ko-korean', 'nb-norwegian', 'pt-portuguese', 'es-spanish', 'es-latam', 'sv-swedish',
    'uk-qwerty', 'us-qwerty',
  ] as const
  expect(FIGMA_KEYBOARD_LAYOUTS.map(layout => layout.id)).toEqual([...ids])
  expect(FIGMA_KEYBOARD_LAYOUTS.filter(layout => layout.mapped).map(layout => layout.id)).toEqual([...ids])
  expect(FIGMA_KEYBOARD_LAYOUTS.find(layout => layout.id === 'fr-azerty'))
    .toMatchObject({ label: 'French AZERTY', mapped: true })
  expect(FIGMA_KEYBOARD_LAYOUTS.find(layout => layout.id === 'uk-qwerty'))
    .toMatchObject({ label: 'U.K. (Mac / PC)', mapped: true })
  for (const id of ids) expect(isFigmaKeyboardLayout(id)).toBe(true)
  for (const id of ['uk', '', undefined, null]) expect(isFigmaKeyboardLayout(id)).toBe(false)
})

test('#3054 documented layouts persist and unknown values fall back to US QWERTY', () => {
  const memory = createInterfacePreference(() => memoryStorage({ figmaKeyboardLayout: 'fr-azerty' }))
  expect(memory.getSnapshot().figmaKeyboardLayout).toBe('fr-azerty')
  expect(memory.set({ figmaKeyboardLayout: 'uk-qwerty' })).toBe(true)
  expect(memory.getSnapshot().figmaKeyboardLayout).toBe('uk-qwerty')
  expect(memory.set({ figmaKeyboardLayout: 'es-spanish' })).toBe(true)
  expect(memory.getSnapshot().figmaKeyboardLayout).toBe('es-spanish')
  // The sanitizer also rejects unknown values injected into the live store.
  memory.set({ figmaKeyboardLayout: 'uk' as never })
  expect(memory.getSnapshot().figmaKeyboardLayout).toBe('us-qwerty')
  const invalid = createInterfacePreference(() => memoryStorage({ figmaKeyboardLayout: 'uk' }))
  expect(invalid.getSnapshot().figmaKeyboardLayout).toBe('us-qwerty')
})

test('#3054 U.K. Windows uses the documented hash, slash and backtick chords', () => {
  const resolve = (value: string, overrides: Partial<ShortcutKey>) => resolveShortcut(key(value, overrides), ukWindows)?.command
  // Quick actions stays on Ctrl+/ so Ctrl+, keeps opening Settings.
  expect(resolve('/', { code: 'Slash', ctrlKey: true })).toBe('open-command-search')
  expect(resolve(',', { code: 'Comma', ctrlKey: true })).toBeUndefined()
  expect(shortcutLabels('open-command-search', ukWindows)).toBe('Ctrl+K / Ctrl+/')
  // The U.K. PC # key occupies the ISO Backslash position.
  expect(resolve('#', { code: 'Backslash' })).toBe('select-parent')
  // Remove fill and stroke move to the slash key on both U.K. platforms.
  expect(resolve('/', { code: 'Slash', altKey: true })).toBe('remove-fill')
  expect(resolve('?', { code: 'Slash', shiftKey: true })).toBe('remove-stroke')
  // Layer order and the pixel-grid pair keep their US keys.
  expect(resolve(']', { code: 'BracketRight', ctrlKey: true })).toBe('bring-forward')
  expect(resolve('[', { code: 'BracketLeft', ctrlKey: true })).toBe('send-backward')
  expect(resolve("'", { code: 'Quote', shiftKey: true })).toBe('toggle-pixel-grid')
  expect(resolve("'", { code: 'Quote', ctrlKey: true, shiftKey: true })).toBe('toggle-pixel-snapping')
  // Text stepping uses the U.K. comma/period key pair.
  expect(resolve('<', { code: 'Comma', ctrlKey: true, shiftKey: true })).toBe('decrease-font-size')
  expect(resolve(',', { code: 'Comma', altKey: true })).toBe('decrease-letter-spacing')
})

test('#3054 U.K. macOS toggles chrome with the section sign and no longer reads US backslash', () => {
  expect(resolveShortcut(key('§', { code: 'Backquote' }), ukMac)?.command).toBe('toggle-ui')
  expect(resolveShortcut(key('\\', { code: 'Backslash', metaKey: true }), ukMac)).toBeNull()
  // U.K. macOS keeps the US select-parent key.
  expect(resolveShortcut(key('\\', { code: 'Backslash' }), ukMac)?.command).toBe('select-parent')
})

test('#3054 German QWERTZ keeps its existing chords and now names the period UI toggle', () => {
  expect(resolveShortcut(key('.', { code: 'Period', metaKey: true }), german)?.command).toBe('toggle-ui')
  expect(resolveShortcut(key(',', { code: 'Comma', metaKey: true }), german)?.command).toBe('open-command-search')
  expect(resolveShortcut(key('/', { code: 'Slash', metaKey: true }), german)).toBeNull()
  expect(resolveShortcut(key('#', { code: 'Backslash' }), german)?.command).toBe('select-parent')
  expect(resolveShortcut(key('#', { code: 'Backslash', metaKey: true }), german)?.command).toBe('toggle-pixel-grid')
  expect(resolveShortcut(key('#', { code: 'Backslash', shiftKey: true }), german)?.command).toBe('toggle-pixel-snapping')
  expect(resolveShortcut(key(',', { code: 'Comma', altKey: true }), german)?.command).toBe('remove-fill')
  expect(resolveShortcut(key(',', { code: 'Comma', shiftKey: true }), german)?.command).toBe('remove-stroke')
  expect(shortcutLabels('bring-forward', german)).toBe('⌘Ä')
  expect(shortcutLabels('send-backward', german)).toBe('⌘Ö')
})

test('#3054 every mapped layout keeps unique chords on every platform', () => {
  const normalize = (combo: string) => {
    const parts = combo.split('+')
    const key = parts.pop()
    return [...new Set(parts)].sort().concat(key ?? '').join('+')
  }
  for (const layout of FIGMA_KEYBOARD_LAYOUTS)
    for (const platform of ['mac', 'windows', 'linux'] as const) {
      const bindings = shortcutBindings({ profile: 'figma-like', platform, uiMode: 'figma', keyboardLayout: layout.id, desktop: true })
      expect(new Set(bindings.map(binding => normalize(binding.combo))).size, `${layout.id} ${platform}`).toBe(bindings.length)
    }
})

test('#3054 layout remapping preserves Sketch-specific shortcuts when Sketch explicitly uses the Figma profile on macOS', () => {
  const layouts: readonly (FigmaKeyboardLayout | undefined)[] = [
    undefined,
    ...FIGMA_KEYBOARD_LAYOUTS.map(layout => layout.id as FigmaKeyboardLayout),
  ]
  for (const keyboardLayout of layouts) {
    const context: ShortcutContext = {
      uiMode: 'sketch',
      profile: 'figma-like',
      profileExplicit: true,
      platform: 'mac',
      desktop: true,
      ...(keyboardLayout ? { keyboardLayout } : {}),
    }
    const bindings = shortcutBindings(context)
    const snappingCombos = bindings.filter(binding => binding.command === 'toggle-pixel-snapping').map(binding => binding.combo)
    expect(snappingCombos, `keyboardLayout=${String(keyboardLayout)}`).toContain('Ctrl+Mod+X')
    expect(new Set(snappingCombos).size, `keyboardLayout=${String(keyboardLayout)}`).toBe(snappingCombos.length)
    expect(resolveShortcut(key('x', { ctrlKey: true, metaKey: true }), context)?.command, `keyboardLayout=${String(keyboardLayout)}`)
      .toBe('toggle-pixel-snapping')
    expect(shortcutLabel('toggle-pixel-snapping', context), `keyboardLayout=${String(keyboardLayout)}`).toBe('⌃⌘X')
    // Other Sketch-specific macOS and boolean chords stay intact alongside Figma layout bindings.
    // The explicit Figma profile keeps Mod+Y for outlines, so create-component stays on its
    // non-conflicting common chord (#4030).
    expect(bindings).not.toContainEqual({ command: 'create-component', combo: 'Mod+Y' })
    expect(bindings).toContainEqual({ command: 'create-component', combo: 'Mod+Alt+K', physicalCode: 'KeyK' })
    expect(bindings.filter(binding => binding.combo === 'Mod+Y').map(binding => binding.command)).toEqual(['toggle-outlines'])
    expect(bindings).toContainEqual({ command: 'section-selection', combo: 'Ctrl+S' })
    expect(bindings).toContainEqual({ command: 'round-to-pixel', combo: 'Mod+Shift+P' })
    expect(bindings).toContainEqual({ command: 'boolean-add', combo: 'Mod+Alt+A', physicalCode: 'KeyA' })
    expect(bindings).toContainEqual({ command: 'boolean-union', combo: 'Mod+Alt+U', physicalCode: 'KeyU' })
    expect(bindings).toContainEqual({ command: 'boolean-subtract', combo: 'Mod+Alt+S', physicalCode: 'KeyS' })
    expect(bindings).toContainEqual({ command: 'boolean-intersect', combo: 'Mod+Alt+I', physicalCode: 'KeyI' })
    expect(bindings).toContainEqual({ command: 'boolean-exclude', combo: 'Mod+Alt+X', physicalCode: 'KeyX' })
    // Figma's own layout-remapped pixel-snapping chord remains available too.
    const expectedFigmaSnapping: Record<string, string> = {
      'us-qwerty': "Mod+Shift+'", 'zh-pinyin': "Mod+Shift+'", 'de-qwertz': 'Shift+#',
      'uk-qwerty': "Mod+Shift+'", 'da-danish': 'Mod+Shift+′', 'sv-swedish': 'Mod+Shift+′',
      'fi-finnish': 'Mod+Shift+′', 'fr-azerty': 'Shift+Mod+£', 'it-italian': 'Mod+Shift+Ù',
      'ja-kana': 'Mod+Shift+￥', 'ko-korean': "Mod+Shift+'", 'nb-norwegian': 'Mod+Shift+@',
      'pt-portuguese': 'Mod+Shift+\\', 'es-spanish': 'Mod+Shift+`', 'es-latam': 'Mod+Shift+´',
    }
    expect(snappingCombos, `keyboardLayout=${String(keyboardLayout)}`)
      .toContain(expectedFigmaSnapping[keyboardLayout ?? 'us-qwerty'])
  }
})

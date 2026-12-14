// Regression test for #2911: Linux and Windows print both ⌃ and ⌘ as Ctrl, so
// Figma's text-align-center chord met Tidy up selection on Ctrl+Alt+T in the
// keyboard-shortcuts panel. macOS keeps its distinct ⌃ and ⌘ chords.
import { expect, test } from 'vitest'
import { formatShortcutCombo, resolveShortcut, shortcutBindings, shortcutLabel, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'

function key(key: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key, code: `Key${key.toUpperCase()}`, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
  }
}

function commandsUnder(chord: string, context: ShortcutContext) {
  return shortcutBindings(context)
    .filter(binding => formatShortcutCombo(binding.combo, context.platform) === chord)
    .map(binding => binding.command)
}

test('#2911: Tidy up selection and text-align center show different chords on Linux and Windows', () => {
  for (const platform of ['linux', 'windows'] as const) {
    const context: ShortcutContext = { profile: 'figma-like', platform, desktop: true, uiMode: 'figma' }
    // Tidy up keeps Figma's documented chord; the text chord adds Shift, as
    // the non-Mac letter-spacing chords already do.
    expect(shortcutLabel('tidy-selection', context)).toBe('Ctrl+Alt+T')
    expect(shortcutLabel('text-align-center', context)).toBe('Ctrl+Shift+Alt+T')
    expect(commandsUnder('Ctrl+Alt+T', context)).toEqual(['tidy-selection'])
    expect(commandsUnder('Ctrl+Shift+Alt+T', context)).toEqual(['text-align-center'])
    expect(resolveShortcut(key('t', { ctrlKey: true, altKey: true }), context)?.command).toBe('tidy-selection')
    expect(resolveShortcut(key('t', { ctrlKey: true, altKey: true, shiftKey: true }), context)?.command).toBe('text-align-center')
    // The rest of the alignment family keeps the chords the report lists.
    expect(shortcutLabel('text-align-left', context)).toBe('Ctrl+Alt+L')
    expect(shortcutLabel('text-align-right', context)).toBe('Ctrl+Alt+R')
  }
  // macOS keeps ⌃⌥T for Tidy up and ⌥⌘T for the text chord.
  const mac: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  expect(shortcutLabel('tidy-selection', mac)).toBe('⌃⌥T')
  expect(shortcutLabel('text-align-center', mac)).toBe('⌥⌘T')
  expect(resolveShortcut(key('t', { metaKey: true, altKey: true }), mac)?.command).toBe('text-align-center')
})

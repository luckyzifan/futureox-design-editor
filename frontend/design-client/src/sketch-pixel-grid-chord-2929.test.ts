// Regression test for #2929: the Sketch pixel grid was reachable only through
// View > Toggle Pixel Grid on Linux and Windows, whose Control+X label read as
// Cut. The renderer binds Alt+X there, matching the native menu label.
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { blank } from './model'
import { formatShortcutCombo, resolveShortcut, shortcutBindings, shortcutLabel, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); vi.unstubAllGlobals() })

function key(key: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey & { target: EventTarget | null; preventDefault(): void } {
  return {
    key, code: `Key${key.toUpperCase()}`, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault: vi.fn(), ...overrides,
  }
}

test('#2929: Sketch shows the pixel grid on Alt+X on Linux and Windows while Ctrl+X stays Cut', async () => {
  for (const platform of ['linux', 'windows'] as const) {
    const context: ShortcutContext = { profile: 'sketch-like', platform, desktop: true, uiMode: 'sketch' }
    expect(shortcutLabel('toggle-pixel-grid', context), `${platform} pixel grid chord`).toBe('Alt+X')
    const ctrlX = shortcutBindings(context)
      .filter(binding => formatShortcutCombo(binding.combo, platform) === 'Ctrl+X')
      .map(binding => binding.command)
    expect(ctrlX, `${platform} Ctrl+X`).toEqual(['cut'])
    expect(resolveShortcut(key('x', { ctrlKey: true }), context)?.command).toBe('cut')

    const editor = new Editor(blank(`Pixel grid ${platform}`))
    editors.push(editor)
    const before = editor.state.pixelGrid
    expect(await dispatchEditorShortcut(editor, key('x', { altKey: true }), context)).toBe(true)
    expect(editor.state.pixelGrid).toBe(!before)
    // An IME composition never toggles the grid.
    expect(resolveShortcut(key('x', { altKey: true, isComposing: true }), context)).toBeNull()
  }
  // macOS keeps ⌃X; the Figma layout keeps Shift+' on every platform.
  expect(shortcutLabel('toggle-pixel-grid', { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' })).toBe('⌃X')
  expect(shortcutLabel('toggle-pixel-grid', { profile: 'figma-like', platform: 'linux', desktop: true, uiMode: 'figma' })).toBe("Shift+'")
})

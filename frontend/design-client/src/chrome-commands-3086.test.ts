// #3086: the Figma panel and interface-scale chords resolve through the same
// shortcut dispatcher used by the mounted canvas and reach the mounted shell's
// chrome bridge. This is a jsdom-free contract, not native Electron input.
import { afterEach, expect, test } from 'vitest'
import { registerChromeCommands, type ChromeCommand } from './chrome-commands'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { blank } from './model'
import type { ShortcutContext, ShortcutKey } from './shortcut-profiles'

const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
const key = (value: string, code: string, modifiers: Partial<ShortcutKey> = {}): ShortcutKey => ({
  key: value, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  repeat: false, isComposing: false, defaultPrevented: false, ...modifiers,
})
const commands: readonly ChromeCommand[] = [
  'toggle-ui', 'minimize-ui',
  'show-layers-panel', 'show-assets-panel', 'show-libraries-panel',
  'show-design-panel', 'show-prototype-panel', 'show-inspect-panel',
  'interface-scale-in', 'interface-scale-out', 'interface-scale-reset',
]
afterEach(() => registerChromeCommands(undefined))

test('every Figma panel and interface-scale chord reaches the mounted chrome bridge', async () => {
  const calls: ChromeCommand[] = []
  registerChromeCommands(Object.fromEntries(commands.map(command =>
    [command, () => { calls.push(command); return true }])) as Record<ChromeCommand, () => boolean>)
  const editor = new Editor(blank('Chrome shortcuts'))
  try {
    const chords: readonly [string, string, Partial<ShortcutKey>, ChromeCommand][] = [
      ['¡', 'Digit1', { altKey: true }, 'show-layers-panel'],
      ['™', 'Digit2', { altKey: true }, 'show-assets-panel'],
      ['£', 'Digit3', { altKey: true }, 'show-libraries-panel'],
      ['•', 'Digit8', { altKey: true }, 'show-design-panel'],
      ['ª', 'Digit9', { altKey: true }, 'show-prototype-panel'],
      ['º', 'Digit0', { altKey: true }, 'show-inspect-panel'],
      ['±', 'Equal', { altKey: true, metaKey: true, shiftKey: true }, 'interface-scale-in'],
      ['—', 'Minus', { altKey: true, metaKey: true, shiftKey: true }, 'interface-scale-out'],
      ['º', 'Digit0', { altKey: true, metaKey: true, shiftKey: true }, 'interface-scale-reset'],
    ]
    for (const [value, code, modifiers, command] of chords) {
      const event = { ...key(value, code, modifiers), target: null, preventDefault() {} }
      expect(await dispatchEditorShortcut(editor, event, figma), command).toBe(true)
      expect(calls.at(-1), command).toBe(command)
    }
    expect(calls).toHaveLength(chords.length)
  } finally { editor.dispose() }
})

test('the same chords stay unbound in the Sketch profile', async () => {
  const calls: ChromeCommand[] = []
  registerChromeCommands(Object.fromEntries(commands.map(command =>
    [command, () => { calls.push(command); return true }])) as Record<ChromeCommand, () => boolean>)
  const editor = new Editor(blank('Sketch chrome shortcuts'))
  try {
    const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
    for (const [value, code, modifiers] of [
      ['£', 'Digit3', { altKey: true }],
      ['•', 'Digit8', { altKey: true }],
      ['±', 'Equal', { altKey: true, metaKey: true, shiftKey: true }],
    ] as const) {
      const event = { ...key(value, code, modifiers), target: null, preventDefault() {} }
      expect(await dispatchEditorShortcut(editor, event, context)).toBe(false)
    }
    expect(calls).toEqual([])
  } finally { editor.dispose() }
})

// Regression test for #4030: on macOS, Sketch layout with the shortcut profile
// explicitly set to Figma bound Mod+Y to both toggle-outlines and
// create-component. The Figma profile keeps Mod+Y for outline view, so Sketch's
// native Mod+Y create-component chord applies only to the Sketch profile.
import { afterEach, describe, expect, test, vi } from 'vitest'
import { canvasMenuItems } from './canvas-menu-model'
import { commandSearchEntries } from './command-search'
import { Editor } from './engine'
import { blank, node } from './model'
import { resolveShortcut, shortcutBindingForCommand, shortcutBindings, shortcutLabel, shortcutLabels, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); vi.unstubAllGlobals() })

function key(value: string, overrides: Partial<ShortcutKey> = {}): ShortcutKey {
  return {
    key: value,
    code: value.length === 1 && /[a-z]/i.test(value) ? `Key${value.toUpperCase()}` : value,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
  }
}
function fixture() {
  const doc = blank('Mod+Y shortcut profile')
  const rect = node('rectangle', 10, 20, 30, 40)
  doc.nodes[rect.id] = rect
  doc.pages[0].children = [rect.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([rect.id])
  return editor
}
function duplicateChords(context: ShortcutContext) {
  const owners = new Map<string, string[]>()
  for (const binding of shortcutBindings(context)) {
    const commands = owners.get(binding.combo) ?? []
    commands.push(binding.command)
    owners.set(binding.combo, commands)
  }
  return [...owners].filter(([, commands]) => commands.length > 1)
}

describe('#4030 macOS Sketch layout with an explicit Figma shortcut profile', () => {
  const context: ShortcutContext = { platform: 'mac', uiMode: 'sketch', profile: 'figma-like', desktop: true, profileExplicit: true }

  test('Mod+Y triggers outline view only and create-component keeps Mod+Alt+K', () => {
    const bindings = shortcutBindings(context)
    expect(bindings.filter(binding => binding.combo === 'Mod+Y').map(binding => binding.command)).toEqual(['toggle-outlines'])
    expect(bindings.filter(binding => binding.command === 'create-component').map(binding => binding.combo)).toEqual(['Mod+Alt+K'])
    expect(resolveShortcut(key('y', { metaKey: true }), context)?.command).toBe('toggle-outlines')
    expect(resolveShortcut(key('k', { metaKey: true, altKey: true }), context)?.command).toBe('create-component')
    expect(shortcutBindingForCommand(bindings, 'create-component')?.combo).toBe('Mod+Alt+K')
    expect(shortcutLabel('toggle-outlines', context)).toBe('⌘Y')
    expect(shortcutLabels('toggle-outlines', context)).toBe('⌘Y / ⇧O')
    expect(shortcutLabel('outline-stroke', context)).toBe('⇧⌘O')
    expect(shortcutLabel('create-component', context)).toBe('⌥⌘K')
    expect(shortcutLabels('create-component', context)).toBe('⌥⌘K')
  })

  test('the full binding table has no duplicate chord', () => {
    expect(duplicateChords(context)).toEqual([])
  })

  test('canvas menu and command search advertise the same chords', () => {
    const editor = fixture()
    const menu = new Map(canvasMenuItems(editor, context).map(item => [item.command, item]))
    expect(menu.get('create-component')?.shortcut).toBe('⌥⌘K')
    const entries = commandSearchEntries(editor, context, 'en')
    expect(entries.find(entry => entry.id === 'create-component')?.shortcut).toBe('⌥⌘K')
    expect(entries.find(entry => entry.id === 'toggle-outlines')?.shortcut).toBe('⌘Y')
  })
})

describe('#4030 controls keep their platform, layout and profile semantics', () => {
  test.each(['linux', 'windows'] as const)('%s Sketch layout with an explicit Figma profile keeps only outline view on Mod+Y', platform => {
    const context: ShortcutContext = { platform, uiMode: 'sketch', profile: 'figma-like', desktop: true, profileExplicit: true }
    const bindings = shortcutBindings(context)
    expect(bindings.filter(binding => binding.combo === 'Mod+Y').map(binding => binding.command)).toEqual(['toggle-outlines'])
    expect(bindings.filter(binding => binding.command === 'create-component').map(binding => binding.combo)).toEqual(['Mod+Alt+K'])
    expect(resolveShortcut(key('y', { ctrlKey: true }), context)?.command).toBe('toggle-outlines')
    expect(shortcutLabels('toggle-outlines', context)).toBe('Ctrl+Y / Shift+O')
    expect(shortcutLabel('create-component', context)).toBe('Ctrl+Alt+K')
    expect(duplicateChords(context)).toEqual([])
  })

  test('macOS Sketch layout with the Sketch profile keeps create-component on Mod+Y and binds outline view to Shift+O', () => {
    const context: ShortcutContext = { platform: 'mac', uiMode: 'sketch', profile: 'sketch-like', desktop: true, profileExplicit: true }
    const bindings = shortcutBindings(context)
    expect(bindings.filter(binding => binding.combo === 'Mod+Y').map(binding => binding.command)).toEqual(['create-component'])
    expect(bindings.filter(binding => binding.command === 'toggle-outlines').map(binding => binding.combo)).toEqual(['Shift+O'])
    expect(resolveShortcut(key('y', { metaKey: true }), context)?.command).toBe('create-component')
    expect(resolveShortcut(key('O', { code: 'KeyO', shiftKey: true }), context)?.command).toBe('toggle-outlines')
    expect(shortcutLabel('create-component', context)).toBe('⌘Y')
    expect(shortcutLabel('toggle-outlines', context)).toBe('⇧O')
    expect(duplicateChords(context)).toEqual([])
  })

  test('following the Sketch layout still derives the Sketch profile on macOS', () => {
    const context: ShortcutContext = { platform: 'mac', uiMode: 'sketch', profile: 'figma-like', desktop: true, profileExplicit: false }
    const bindings = shortcutBindings(context)
    expect(bindings.filter(binding => binding.combo === 'Mod+Y').map(binding => binding.command)).toEqual(['create-component'])
    expect(bindings.filter(binding => binding.command === 'toggle-outlines').map(binding => binding.combo)).toEqual(['Shift+O'])
    expect(resolveShortcut(key('y', { metaKey: true }), context)?.command).toBe('create-component')
    expect(resolveShortcut(key('O', { code: 'KeyO', shiftKey: true }), context)?.command).toBe('toggle-outlines')
    expect(duplicateChords(context)).toEqual([])
  })

  test('Figma layout with the Figma profile keeps its Mod+Y outline view', () => {
    const context: ShortcutContext = { platform: 'mac', uiMode: 'figma', profile: 'figma-like', desktop: true, profileExplicit: true }
    const bindings = shortcutBindings(context)
    expect(bindings.filter(binding => binding.combo === 'Mod+Y').map(binding => binding.command)).toEqual(['toggle-outlines'])
    expect(bindings.filter(binding => binding.command === 'create-component').map(binding => binding.combo)).toEqual(['Mod+Alt+K'])
    expect(resolveShortcut(key('y', { metaKey: true }), context)?.command).toBe('toggle-outlines')
    expect(duplicateChords(context)).toEqual([])
  })

  test('every affected platform, desktop and keyboard-layout combination has unique chords', () => {
    for (const platform of ['mac', 'windows', 'linux'] as const)
      for (const desktop of [true, false])
        for (const keyboardLayout of ['us-qwerty', 'de-qwertz', 'uk-qwerty'] as const) {
          const label = `${platform} desktop=${desktop} ${keyboardLayout}`
          const explicitFigma: ShortcutContext = { platform, uiMode: 'sketch', profile: 'figma-like', desktop, profileExplicit: true, keyboardLayout }
          expect(duplicateChords(explicitFigma), label).toEqual([])
          const explicitSketch: ShortcutContext = { platform, uiMode: 'sketch', profile: 'sketch-like', desktop, profileExplicit: true, keyboardLayout }
          expect(duplicateChords(explicitSketch), label).toEqual([])
          const followLayout: ShortcutContext = { platform, uiMode: 'sketch', profile: 'figma-like', desktop, profileExplicit: false, keyboardLayout }
          expect(duplicateChords(followLayout), label).toEqual([])
        }
  })
})

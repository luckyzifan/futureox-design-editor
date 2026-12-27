import { afterEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { screenToWorld } from './canvas-camera'
import { blank, node, paint, stroke } from './model'
import { editorCommands } from './editor-commands'
import { closeCommandSearch, commandSearchSnapshot } from './command-search-session'
import { closeLayerFind } from './layer-find-session'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { interfacePreference, isReservedSketchCommandBarCombo, sketchCommandBarCombo } from './interface-preference'
import { canvasMenuItems } from './canvas-menu-model'
import { createShortcutPreference, SHORTCUT_PROFILE_KEY } from './shortcut-preference'
import { formatShortcutCombo, recordSketchCommandBar, resolveShortcut, shortcutBindings, shortcutLabel, shortcutLabels, shortcutPlatform, toolShortcutLabel, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { replaceCodeToolFontCache } from './tool-activation'
const editors: Editor[] = []
afterEach(() => { replaceCodeToolFontCache(); closeCommandSearch(); closeLayerFind(); editors.splice(0).forEach(editor => editor.dispose()); vi.unstubAllGlobals() })
function fixture() {
  const doc = blank('Shortcuts'), a = node('rectangle', 10, 20, 30, 40), b = node('rectangle', 100, 90, 50, 60)
  doc.nodes[a.id] = a; doc.nodes[b.id] = b; doc.pages[0].children = [a.id, b.id]
  const editor = new Editor(doc); editor.select([a.id]); editors.push(editor)
  return { editor, a, b }
}
function key(key: string, overrides: Partial<ShortcutKey> & { target?: EventTarget | null } = {}) {
  return { key, code: key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault: vi.fn(), ...overrides }
}
function mod(context: ShortcutContext) { return context.platform === 'mac' ? { metaKey: true } : { ctrlKey: true } }
const contexts: ShortcutContext[] = ['figma-like', 'sketch-like'].flatMap(profile => ['mac', 'windows', 'linux'].flatMap(platform => [false, true].map(desktop => ({ profile, platform, desktop } as ShortcutContext))))

test('Windows editing shortcuts work with non-Latin layouts without shadowing logical keys or IME', () => {
  for (const profile of ['figma-like', 'sketch-like'] as const) {
    const context = { profile, desktop: true, platform: 'windows' } as const
    for (const [letter, code, command] of [
      ['с', 'KeyC', 'copy'], ['ч', 'KeyX', 'cut'], ['м', 'KeyV', 'paste'],
      ['я', 'KeyZ', 'undo'], ['ф', 'KeyA', 'select-all'], ['в', 'KeyD', 'duplicate'], ['п', 'KeyG', 'group'],
    ]) {
      const event = key(letter, { code, ctrlKey: true })
      expect(resolveShortcut(event, context)?.command).toBe(command)
      expect(resolveShortcut({ ...event, isComposing: true }, context)).toBeNull()
      expect(resolveShortcut({ ...event, getModifierState: () => true }, context)).toBeNull()
      expect(resolveShortcut(event, { ...context, desktop: false })?.command).not.toBe(command)
    }
    expect(resolveShortcut(key('Я', { code: 'KeyZ', ctrlKey: true, shiftKey: true }), context)?.command).toBe('redo')
    expect(resolveShortcut(key('v', { code: 'KeyC', ctrlKey: true }), context)?.command).toBe('paste')
    expect(resolveShortcut(key('Dead', { code: 'KeyC', ctrlKey: true }), context)).toBeNull()
  }
})

test('desktop Windows Insert clipboard aliases respect layout, focus, IME and primary labels', async () => {
  for (const context of contexts) {
    const active = context.desktop && context.platform === 'windows'
    const copy = key('Insert', { ctrlKey: true })
    const paste = key('Insert', { shiftKey: true })
    expect(resolveShortcut(copy, context)?.command).toBe(active ? 'copy' : undefined)
    expect(resolveShortcut(paste, context)?.command).toBe(active ? 'paste' : undefined)
    if (!active) continue
    expect(shortcutLabel('copy', context)).toBe('Ctrl+C')
    expect(shortcutLabel('paste', context)).toBe('Ctrl+V')
    for (const ignore of [{ isComposing: true }, { keyCode: 229 }, { getModifierState: () => true }, { defaultPrevented: true }]) {
      expect(resolveShortcut({ ...copy, ...ignore }, context)).toBeNull()
      expect(resolveShortcut({ ...paste, ...ignore }, context)).toBeNull()
    }
    const { editor } = fixture()
    const target = { closest: (query: string) => query.includes('input') ? {} : null } as unknown as EventTarget
    const input = key('Insert', { shiftKey: true, target })
    expect(await dispatchEditorShortcut(editor, input, context)).toBe(false)
    expect(input.preventDefault).not.toHaveBeenCalled()
  }
})

test('Figma macOS Command+Y and Shift+O toggle outlines without editing a selected stroked layer', async () => {
  const previous = interfacePreference.getSnapshot()
  interfacePreference.set({ uiMode: 'figma' })
  try {
    const doc = blank('Outline shortcuts')
    const shape = node('rectangle', 0, 0, 92, 68)
    shape.strokes = [stroke('#234567', 3)]
    doc.nodes[shape.id] = shape
    doc.pages[0].children = [shape.id]
    const editor = new Editor(doc)
    editors.push(editor)
    const before = editor.state.doc, revision = editor.state.version
    const context: ShortcutContext = { platform: 'mac', profile: 'figma-like', desktop: true, uiMode: 'figma' }
    const outlines = () => key('y', { code: 'KeyY', metaKey: true })
    await dispatchEditorShortcut(editor, outlines(), context)
    expect(editor.state.outlines).toBe(true)
    editor.select([shape.id])
    await dispatchEditorShortcut(editor, key('O', { code: 'KeyO', shiftKey: true }), context)
    expect(editor.state.outlines).toBe(false)
    expect(editor.state.selection).toEqual([shape.id])
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(revision)
    expect(editor.canUndo).toBe(false)
  } finally {
    interfacePreference.set(previous)
  }
})

test('Join Selection uses the Figma primary modifier and Sketch keeps its existing chord', async () => {
  const { editor } = fixture()
  for (const platform of ['mac', 'windows', 'linux'] as const) {
    const figma: ShortcutContext = { profile: 'figma-like', platform, uiMode: 'figma' }
    const chord = key('j', mod(figma))
    expect(resolveShortcut(chord, figma)?.command).toBe('join-paths')
    expect(resolveShortcut(chord, { ...figma, uiMode: 'sketch' })?.command).toBe('sketch-start-agent-session')
    expect(await dispatchEditorShortcut(editor, chord, figma)).toBe(false)
    expect(chord.preventDefault).not.toHaveBeenCalled()
  }
})

test('Windows and Linux Ctrl+Y follows the active editor layout', () => {
  for (const platform of ['windows', 'linux'] as const) {
    const context: ShortcutContext = { profile: 'figma-like', platform, desktop: true, uiMode: 'figma' }
    const ctrlY = key('y', { ctrlKey: true })
    expect(resolveShortcut(ctrlY, context)?.command).toBe('toggle-outlines')
    expect(resolveShortcut(ctrlY, { ...context, uiMode: 'sketch' })?.command).toBe('redo')
  }
})

test('Windows Sketch keeps the Mac-only Sketch commands reachable', () => {
  const context: ShortcutContext = { profile: 'sketch-like', platform: 'windows', desktop: true, uiMode: 'sketch' }
  const resolve = (value: string, overrides: Partial<ShortcutKey> = {}) => resolveShortcut(key(value, overrides), context)?.command
  expect(resolve('d', { ctrlKey: true, shiftKey: true })).toBe('duplicate-behind')
  expect(resolve('d', { ctrlKey: true, altKey: true, shiftKey: true })).toBe('sketch-refresh-data')
  expect(resolve('p', { ctrlKey: true, shiftKey: true })).toBe('round-to-pixel')
  expect(resolve('4', { ctrlKey: true })).toBe('zoom-top-level-frame')
  expect(resolve('Home')).toBe('zoom-previous-frame')
  expect(resolve('End')).toBe('zoom-next-frame')
  expect(resolve('a', { altKey: true })).toBe('align-left')
  expect(resolve('d', { altKey: true })).toBe('align-right')
  expect(resolve('w', { altKey: true })).toBe('align-top')
  expect(resolve('s', { altKey: true })).toBe('align-bottom')
  expect(resolve('h', { altKey: true })).toBe('align-horizontal-center')
  expect(resolve('v', { altKey: true })).toBe('align-vertical-center')
  const mac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  expect(resolveShortcut(key('a', { altKey: true }), mac)?.command).not.toBe('align-left')
})

test('German Windows type shortcuts use their own modifiers and reject AltGraph', () => {
  const context: ShortcutContext = { profile: 'figma-like', platform: 'windows', uiMode: 'figma', keyboardLayout: 'de-qwertz' }
  const resolve = (value: string, modifiers: Partial<ShortcutKey>) => resolveShortcut(key(value, modifiers), context)?.command
  expect(resolve('ß', { code: 'Minus', ctrlKey: true })).toBe('decrease-font-size')
  expect(resolve('Dead', { code: 'Equal', ctrlKey: true, altKey: true })).toBe('increase-font-weight')
  expect(resolve('Dead', { code: 'Equal', altKey: true })).toBe('increase-letter-spacing')
  expect(resolve('?', { code: 'Minus', altKey: true, shiftKey: true })).toBe('decrease-line-height')
  expect(resolve('u', { code: 'KeyU', ctrlKey: true })).toBe('toggle-text-underline')
  expect(resolve('Dead', { code: 'Equal', ctrlKey: true, altKey: true, getModifierState: name => name === 'AltGraph' })).toBeUndefined()
  expect(resolve(',', { code: 'Comma', ctrlKey: true })).toBe('open-command-search')
})

describe('bounded keyboard presets', () => {
  test.each(contexts)('$profile $platform desktop=$desktop has unique chords and existing commands only', context => {
    const bindings = shortcutBindings(context)
    expect(new Set(bindings.map(binding => binding.combo)).size).toBe(bindings.length)
    for (const binding of bindings) expect([...editorCommands, 'opacity-digit', 'toggle-lock', 'toggle-visibility', 'open-command-search', 'open-quick-insert', 'open-sketch-components', 'open-layer-find', 'open-layer-find-replace', 'toggle-layout-guides', 'toggle-pixel-grid', 'toggle-pixel-snapping', 'select-parent', 'open-shortcut-reference', 'toggle-ui', 'minimize-ui', 'keyboard-box-select', 'decrease-font-size', 'increase-font-size', 'decrease-font-weight', 'increase-font-weight', 'decrease-letter-spacing', 'increase-letter-spacing', 'decrease-line-height', 'increase-line-height', 'toggle-text-underline', 'text-bullet-list', 'text-numbered-list', 'sketch-show-comments', 'sketch-include-resolved', 'sketch-focus-layers', 'sketch-collapse-layers', 'open-agent-entry', 'show-layers-panel', 'show-assets-panel', 'show-libraries-panel', 'show-design-panel', 'show-prototype-panel', 'show-inspect-panel', 'interface-scale-in', 'interface-scale-out', 'interface-scale-reset', 'preview-actual-size', 'figma-run-last-plugin', 'toggle-dev-mode', 'toggle-figma-draw']).toContain(binding.command)
    const layoutGuides = bindings.filter(binding => binding.command === 'toggle-layout-guides').map(binding => binding.combo)
    expect(layoutGuides).toEqual(context.profile === 'figma-like' ? ['Shift+G'] : context.platform === 'mac' ? ['Ctrl+L'] : ['Alt+L'])
    const search = bindings.filter(binding => binding.command === 'open-command-search').map(binding => binding.combo).sort()
    expect(search).toEqual(context.profile === 'sketch-like' ? ['Mod+K'] : ['Mod+/', 'Mod+K'])
    expect(bindings.filter(binding => binding.command === 'open-quick-insert').map(binding => binding.combo))
      .toEqual(context.profile === 'figma-like' ? ['Shift+I'] : [])
    const find = bindings.filter(binding => binding.command === 'open-layer-find').map(binding => binding.combo)
    expect(find).toEqual(context.profile === 'figma-like' && context.desktop ? ['Mod+F'] : [])
    const expectedSlice = context.profile === 'figma-like'
      ? (context.platform === 'mac' ? 'Ctrl+Shift+S' : 'Mod+Alt+Shift+S')
      : 'E'
    expect(bindings.some(binding => binding.command === 'set-tool-slice' && binding.combo === expectedSlice)).toBe(true)
  })
  test.each(contexts)('$profile $platform desktop=$desktop dispatches real tool, duplicate, undo, group and visibility state', async context => {
    const { editor, a, b } = fixture(), before = editor.state.doc
    await dispatchEditorShortcut(editor, key(context.profile === 'figma-like' ? 'p' : 'v'), context)
    expect(editor.state.tool).toBe('pen'); expect(editor.state.doc).toBe(before)
    await dispatchEditorShortcut(editor, key('d', mod(context)), context)
    expect(Object.keys(editor.state.doc.nodes)).toHaveLength(3)
    await dispatchEditorShortcut(editor, key('z', mod(context)), context)
    expect(editor.state.doc).toEqual(before)
    editor.select([a.id, b.id]); await dispatchEditorShortcut(editor, key('g', mod(context)), context)
    expect(editor.state.doc.nodes[editor.state.selection[0]].kind).toBe('group')
    await dispatchEditorShortcut(editor, key('g', { ...mod(context), shiftKey: true }), context)
    expect(editor.state.doc.pages[0].children).toEqual([a.id, b.id])
    editor.select([a.id]); await dispatchEditorShortcut(editor, key('h', { ...mod(context), shiftKey: true }), context)
    expect(editor.state.doc.nodes[a.id].visible).toBe(false)
    await dispatchEditorShortcut(editor, key('h', { ...mod(context), shiftKey: true }), context)
    expect(editor.state.doc.nodes[a.id].visible).toBe(true)
  })
  test('profile switches alter V/P/E/N without changing the document', async () => {
    const { editor } = fixture(), before = editor.state.doc
    const context: ShortcutContext = { profile: 'figma-like', platform: 'windows' }
    for (const [letter, expected] of [['v', 'select'], ['p', 'pen']]) {
      await dispatchEditorShortcut(editor, key(letter), context); expect(editor.state.tool).toBe(expected)
    }
    // Standard Figma Design no longer leaks bare E to the Sketch/utility eraser.
    await dispatchEditorShortcut(editor, key('e'), context); expect(editor.state.tool).toBe('pen')
    await dispatchEditorShortcut(editor, key('c'), context); expect(editor.state.tool).toBe('comments')
    context.profile = 'sketch-like'
    for (const [letter, expected] of [['v', 'pen'], ['p', 'pencil'], ['e', 'slice'], ['n', 'comments']]) {
      await dispatchEditorShortcut(editor, key(letter), context); expect(editor.state.tool).toBe(expected)
    }
    expect(await dispatchEditorShortcut(editor, key('x'), context)).toBe(false)
    expect(editor.state.doc).toBe(before)
    expect(shortcutLabel('set-tool-pencil', { ...context, profile: 'figma-like' })).toBe('Shift+P')
    expect(resolveShortcut(key('i', { code: 'KeyI' }), { profile: 'figma-like', platform: 'mac' })?.command).toBe('set-tool-eyedropper')
    expect(resolveShortcut(key('c', { code: 'KeyC', ctrlKey: true }), { profile: 'figma-like', platform: 'mac' })?.command).toBe('set-tool-eyedropper')
    expect(resolveShortcut(key('c', { code: 'KeyC', ctrlKey: true }), { profile: 'figma-like', platform: 'linux' })?.command).toBe('copy')
    expect(resolveShortcut(key('E', { code: 'KeyE', shiftKey: true }), { profile: 'figma-like', platform: 'mac', desktop: true })?.command).toBe('eraser-or-prototype')
    expect(shortcutLabel('set-tool-eraser', { profile: 'figma-like', platform: 'mac', desktop: true })).toBeUndefined()
    expect(shortcutLabel('bring-to-front', { ...context, profile: 'figma-like' })).toBe(']')
  })
  test('Figma Design uses B for the code tool and Draw keeps the brush', async () => {
    const design: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }
    const draw: ShortcutContext = { ...design, figmaDraw: true }
    const windows: ShortcutContext = { ...design, platform: 'windows' }
    const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', figmaDraw: true }
    for (const context of [design, windows]) {
      expect(resolveShortcut(key('b'), context)?.command).toBe('set-tool-code-block')
      expect(resolveShortcut(key('B', { code: 'KeyB', shiftKey: true }), context)).toBeNull()
      expect(shortcutLabel('set-tool-code-block', context)).toBe('B')
      expect(toolShortcutLabel('code-block', context)).toBe('B')
      expect(shortcutLabel('set-tool-brush', context)).toBeUndefined()
      expect(toolShortcutLabel('brush', context)).toBe('')
    }
    expect(resolveShortcut(key('b'), draw)?.command).toBe('set-tool-brush')
    expect(shortcutLabel('set-tool-brush', draw)).toBe('B')
    expect(toolShortcutLabel('brush', draw)).toBe('B')
    expect(shortcutLabel('set-tool-code-block', draw)).toBeUndefined()
    expect(toolShortcutLabel('code-block', draw)).toBe('')
    expect(resolveShortcut(key('b'), sketch)).toBeNull()
    expect(resolveShortcut(key('B', { code: 'KeyB', shiftKey: true }), sketch)?.command).toBe('toggle-sketch-borders')

    const { editor } = fixture(), before = editor.state.doc
    expect(editor.state.tool).toBe('select')
    const owned = { closest: () => owned } as unknown as EventTarget
    const typing = key('b', { target: owned })
    expect(await dispatchEditorShortcut(editor, typing, design)).toBe(false)
    expect(typing.preventDefault).not.toHaveBeenCalled()
    expect(editor.state.tool).toBe('select')
    expect(editor.state.doc).toBe(before)

    replaceCodeToolFontCache({ id: 'code-tool-test', family: 'Menlo', data: 'QQ==' })
    const canvasKey = key('b')
    expect(await dispatchEditorShortcut(editor, canvasKey, design)).toBe(true)
    expect(canvasKey.preventDefault).toHaveBeenCalled()
    expect(editor.state.tool).toBe('code-block')
    expect(editor.state.busy).toBe(false)
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)

    const drawTyping = key('b', { target: owned })
    expect(await dispatchEditorShortcut(editor, drawTyping, draw)).toBe(false)
    expect(drawTyping.preventDefault).not.toHaveBeenCalled()
    expect(editor.state.tool).toBe('code-block')
    expect(await dispatchEditorShortcut(editor, key('b'), draw)).toBe(true)
    expect(editor.state.tool).toBe('brush')
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)

    const { commandSearchEntries } = await import('./command-search')
    const designEntries = commandSearchEntries(editor, design, 'en')
    expect(designEntries.find(item => item.id === 'set-tool-code-block')?.shortcut).toBe('B')
    expect(designEntries.find(item => item.id === 'set-tool-brush')?.shortcut).toBeUndefined()
    const drawEntries = commandSearchEntries(editor, draw, 'en')
    expect(drawEntries.find(item => item.id === 'set-tool-brush')?.shortcut).toBe('B')
    expect(drawEntries.find(item => item.id === 'set-tool-code-block')?.shortcut).toBeUndefined()
  })
  test('#4732 Figma vector edit keeps the latched shortcut context through Pen so B selects Paint bucket', async () => {
    const design: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }
    const { editor } = fixture()
    const before = editor.state.doc
    editor.set({ tool: 'vector' })
    expect(editor.state.vectorEditLatched).toBe(true)
    expect(await dispatchEditorShortcut(editor, key('p'), design)).toBe(true)
    expect(editor.state.tool).toBe('pen')
    expect(editor.state.vectorEditLatched).toBe(true)
    expect(await dispatchEditorShortcut(editor, key('b'), design)).toBe(true)
    expect(editor.state.tool).toBe('paint-bucket')
    expect(editor.state.vectorEditLatched).toBe(true)
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
    // Outside a latched vector session Pen stays a normal drawing tool.
    editor.set({ tool: 'select' })
    expect(editor.state.vectorEditLatched).toBe(false)
    editor.set({ tool: 'pen' })
    expect(editor.state.vectorEditLatched).toBe(false)
    expect(resolveShortcut(key('b'), design)?.command).toBe('set-tool-code-block')
  })
  test('#4491 Figma vector edit maps B to the paint bucket', async () => {
    const design: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma' }
    const vector: ShortcutContext = { ...design, vectorEdit: true }
    expect(resolveShortcut(key('b'), vector)?.command).toBe('set-tool-paint-bucket')
    expect(resolveShortcut(key('b'), design)?.command).toBe('set-tool-code-block')
    expect(shortcutLabel('set-tool-paint-bucket', vector)).toBe('B')
    expect(shortcutLabel('set-tool-code-block', vector)).toBeUndefined()
    const { editor } = fixture(), before = editor.state.doc
    editor.set({ tool: 'vector' })
    expect(await dispatchEditorShortcut(editor, key('b'), design)).toBe(true)
    expect(editor.state.tool).toBe('paint-bucket')
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
  })
  test.each(contexts)('menu hints match the actual dispatcher: $profile $platform desktop=$desktop', context => {
    const { editor, a, b } = fixture(); editor.select([a.id, b.id]);
    for (const item of canvasMenuItems(editor, context)) expect(item.shortcut).toBe(shortcutLabel(item.command, context))
    expect(canvasMenuItems(editor, context).find(item => item.command === 'group')?.shortcut).toBe(context.platform === 'mac' ? '⌘G' : 'Ctrl+G')
    const pasteReplace = context.platform === 'mac' ? '⇧⌘R' : 'Ctrl+Shift+R'
    expect(canvasMenuItems(editor, context).find(item => item.command === 'paste-to-replace')?.shortcut).toBe(context.desktop ? pasteReplace : undefined)
  })
  test('preserves browser refresh/find/tabs, while native Sketch zoom changes actual view', async () => {
    const { editor } = fixture(), context: ShortcutContext = { profile: 'sketch-like', platform: 'windows' }
    for (const letter of ['r', 'f', '1', '2', '0', 't', 'w', 'l']) expect(resolveShortcut(key(letter, { ctrlKey: true }), context)).toBeNull()
    expect(resolveShortcut(key('r', { ctrlKey: true, shiftKey: true }), context)).toBeNull()
    vi.stubGlobal('document', { activeElement: null, querySelector: () => null })
    editor.set({ view: { x: 0, y: 0, zoom: 0.25 } })
    await dispatchEditorShortcut(editor, key(')', { code: 'Digit0', shiftKey: true }), context)
    expect(editor.state.view.zoom).toBe(1)
    context.desktop = true
    await dispatchEditorShortcut(editor, key('2', { ctrlKey: true }), context)
    expect(editor.state.view.zoom).toBeGreaterThan(1)
    await dispatchEditorShortcut(editor, key('0', { ctrlKey: true }), context)
    expect(editor.state.view.zoom).toBe(1)
  })
  test('keyboard zoom preserves the existing pointer anchor and accepts Shift-minus', async () => {
    const { editor } = fixture(), context: ShortcutContext = { profile: 'figma-like', platform: 'windows' }
    vi.stubGlobal('document', { activeElement: null, querySelector: () => null })
    editor.set({ view: { x: 50, y: 60, zoom: 1 } }); editor.pointerScreen = { x: 100, y: 120 }
    const before = screenToWorld(editor.state.view, editor.pointerScreen)
    await dispatchEditorShortcut(editor, key('+', { code: 'Equal', shiftKey: true }), context)
    expect(screenToWorld(editor.state.view, editor.pointerScreen)).toEqual(before)
    const zoomed = editor.state.view.zoom
    expect(zoomed).toBe(1.25)
    await dispatchEditorShortcut(editor, key('_', { code: 'Minus', shiftKey: true }), context)
    expect(editor.state.view.zoom).toBe(1)
    expect(screenToWorld(editor.state.view, editor.pointerScreen)).toEqual(before)
  })
  test('Mac Option symbols resolve US/Generic chords without forcing unmodified letters to physical positions', () => {
    const context: ShortcutContext = { profile: 'figma-like', platform: 'mac' }
    expect(resolveShortcut(key('©', { code: 'KeyG', metaKey: true, altKey: true }), context)?.command).toBe('frame-selection')
    expect(resolveShortcut(key('Å', { code: 'KeyA', altKey: true, shiftKey: true }), context)?.command).toBe('remove-auto-layout')
    expect(resolveShortcut(key('π', { code: 'KeyP', altKey: true }), context)?.command).toBe('set-tool-pencil')
    expect(resolveShortcut(key('“', { code: 'BracketLeft', metaKey: true, altKey: true }), context)?.command).toBe('send-to-back')
    expect(resolveShortcut(key('‘', { code: 'BracketRight', metaKey: true, altKey: true }), context)?.command).toBe('bring-to-front')
    expect(resolveShortcut(key('q', { code: 'KeyA' }), context)).toBeNull()
    expect(resolveShortcut(key('q', { code: 'KeyQ' }), { ...context, uiMode: 'figma', figmaDraw: true })?.command).toBe('set-tool-vector-lasso')
    expect(resolveShortcut(key('q', { code: 'KeyG', metaKey: true, altKey: true }), context)).toBeNull()
    expect(resolveShortcut(key('©', { code: 'KeyA', metaKey: true, altKey: true }), context)).toBeNull()
    expect(resolveShortcut(key('Ω', { code: 'KeyG', metaKey: true, altKey: true }), context)).toBeNull()
    expect(resolveShortcut(key('p', { code: 'KeyQ' }), context)?.command).toBe('set-tool-pen')
    for (const extra of [{ ctrlKey: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }, { getModifierState: (value: string) => value === 'AltGraph' }]) {
      expect(resolveShortcut(key('©', { code: 'KeyG', metaKey: true, altKey: true, ...extra }), context)).toBeNull()
    }
    expect(resolveShortcut(key('Dead', { code: 'KeyG', metaKey: true, altKey: true }), context)).toBeNull()
    expect(resolveShortcut(key('©', { code: 'KeyG', ctrlKey: true, altKey: true }), { ...context, platform: 'windows' })).toBeNull()
  })
  test('ignores extra modifiers, wrong platform modifiers, IME, AltGraph and prevented events', async () => {
    const { editor } = fixture(), before = editor.state.doc, context: ShortcutContext = { profile: 'figma-like', platform: 'mac' }
    for (const event of [key('d', { ctrlKey: true }), key('d', { metaKey: true, ctrlKey: true }), key('d', { metaKey: true, altKey: true }), key('d', { metaKey: true, shiftKey: true }), key('d', { metaKey: true, isComposing: true }), key('d', { metaKey: true, keyCode: 229 }), key('d', { metaKey: true, defaultPrevented: true }), key('d', { metaKey: true, getModifierState: value => value === 'AltGraph' })]) {
      expect(await dispatchEditorShortcut(editor, event, context)).toBe(false); expect(event.preventDefault).not.toHaveBeenCalled()
    }
    expect(editor.state.doc).toBe(before)
  })
  test('text ownership and modal dialogs block shortcuts; repeated duplicate is consumed once', async () => {
    const { editor } = fixture(), context: ShortcutContext = { profile: 'figma-like', platform: 'linux' }, before = editor.state.doc
    for (const selector of ['input', 'textarea', 'select', 'contenteditable', 'textbox', 'dialog', 'menu']) {
      const target = { closest: (query: string) => query.includes(selector) ? {} : null } as unknown as EventTarget
      expect(await dispatchEditorShortcut(editor, key('d', { ctrlKey: true, target }), context)).toBe(false)
    }
    vi.stubGlobal('document', { activeElement: null, querySelector: () => ({}), querySelectorAll: () => [{ closest: () => null, parentElement: null }] })
    expect(await dispatchEditorShortcut(editor, key('d', { ctrlKey: true }), context)).toBe(false)
    vi.unstubAllGlobals(); expect(editor.state.doc).toBe(before)
    await dispatchEditorShortcut(editor, key('d', { ctrlKey: true }), context)
    const after = editor.state.doc, held = key('d', { ctrlKey: true, repeat: true })
    expect(await dispatchEditorShortcut(editor, held, context)).toBe(true)
    expect(held.preventDefault).toHaveBeenCalledOnce(); expect(editor.state.doc).toBe(after)
    editor.undo(); expect(editor.state.doc).toEqual(before)
  })
  test('busy state cannot dispatch commands and disables every context action', async () => {
    const { editor } = fixture(), before = editor.state.doc
    editor.set({ busy: true })
    await dispatchEditorShortcut(editor, key('d', { ctrlKey: true }), { profile: 'figma-like', platform: 'linux' })
    expect(editor.state.doc).toBe(before); expect(canvasMenuItems(editor).every(item => item.disabled)).toBe(true)
  })
  test('profile preference survives recreation and rejects corrupt storage; denied writes stay session-only', () => {
    const values = new Map<string, string>(), storage = { getItem: (key: string) => values.get(key) || null, setItem: (key: string, value: string) => { values.set(key, value) } }
    const store = createShortcutPreference(() => storage), listener = vi.fn(), unsubscribe = store.subscribe(listener)
    expect(store.getSnapshot()).toBe('figma-like'); expect(store.set('sketch-like')).toBe(true)
    expect(listener).toHaveBeenCalledOnce(); expect(createShortcutPreference(() => storage).getSnapshot()).toBe('sketch-like')
    values.set(SHORTCUT_PROFILE_KEY, 'unknown'); expect(store.getSnapshot()).toBe('figma-like'); unsubscribe()
    const denied = createShortcutPreference(() => ({ getItem: () => { throw Error('denied') }, setItem: () => { throw Error('denied') } }))
    expect(denied.getSnapshot()).toBe('figma-like'); expect(denied.set('sketch-like')).toBe(false); expect(denied.getSnapshot()).toBe('sketch-like')
  })
  test.each(contexts)('new-page is Sketch desktop only, keeps document identity and undoes: $profile $platform desktop=$desktop', async context => {
    const { editor } = fixture(), before = editor.state.doc
    const event = key('N', { ...mod(context), shiftKey: true })
    const enabled = context.profile === 'sketch-like' && context.desktop === true
    expect(await dispatchEditorShortcut(editor, event, context)).toBe(enabled)
    if (enabled) {
      expect(editor.state.doc.id).toBe(before.id)
      expect(editor.state.doc.pages).toHaveLength(before.pages.length + 1)
      expect(editor.state.page).toBe(editor.state.doc.pages.at(-1)?.id)
      const added = editor.state.doc
      await dispatchEditorShortcut(editor, key('N', { ...mod(context), shiftKey: true, repeat: true }), context)
      expect(editor.state.doc).toBe(added)
      editor.undo(); expect(editor.state.doc).toEqual(before)
      editor.redo(); expect(editor.state.doc).toEqual(added)
    } else { expect(editor.state.doc).toBe(before); expect(event.preventDefault).not.toHaveBeenCalled() }
  })
  test('new-page respects focused text, modal, composition and busy admission', async () => {
    const { editor } = fixture(), before = editor.state.doc
    const context: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true }
    for (const selector of ['input', 'textarea', 'contenteditable', 'dialog', 'menu']) {
      const target = { closest: (query: string) => query.includes(selector) ? {} : null } as unknown as EventTarget
      expect(await dispatchEditorShortcut(editor, key('N', { metaKey: true, shiftKey: true, target }), context)).toBe(false)
    }
    for (const extra of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { altKey: true }]) {
      expect(await dispatchEditorShortcut(editor, key('N', { metaKey: true, shiftKey: true, ...extra }), context)).toBe(false)
    }
    editor.set({ busy: true }); await dispatchEditorShortcut(editor, key('N', { metaKey: true, shiftKey: true }), context)
    expect(editor.state.doc).toBe(before)
  })
  test('remaining explicit Option pairs resolve; Process and unrecognized variants do not', () => {
    const context: ShortcutContext = { profile: 'figma-like', platform: 'mac' }
    for (const [value, code, command] of [['å', 'KeyA', 'select-matching'], ['ç', 'KeyC', 'copy-properties'], ['√', 'KeyV', 'paste-properties']]) {
      expect(resolveShortcut(key(value, { code, metaKey: true, altKey: true }), context)?.command).toBe(command)
    }
    expect(resolveShortcut(key('c', { code: 'KeyG', metaKey: true, altKey: true }), context)?.command).toBe('copy-properties')
    expect(resolveShortcut(key('Process', { code: 'KeyG', metaKey: true, altKey: true }), context)).toBeNull()
    expect(resolveShortcut(key('©', { code: 'KeyG', metaKey: true, altKey: true }), { ...context, platform: 'linux' })).toBeNull()
  })
  test('Option-symbol commands change real frame/layout state and undo; interaction blocks new-page', async () => {
    const { editor, a, b } = fixture(), context: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true }
    editor.select([a.id, b.id]); const before = editor.state.doc
    await dispatchEditorShortcut(editor, key('©', { code: 'KeyG', metaKey: true, altKey: true }), context)
    const frameId = editor.state.selection[0]
    expect(editor.state.doc.nodes[frameId].kind).toBe('frame')
    editor.autoLayout(); expect(editor.state.doc.nodes[frameId].layout?.mode).not.toBe('none')
    const layout = editor.state.doc
    await dispatchEditorShortcut(editor, key('Å', { code: 'KeyA', shiftKey: true, altKey: true }), context)
    expect(editor.state.doc.nodes[frameId].layout).toBeUndefined()
    editor.undo(); expect(editor.state.doc).toEqual(layout)
    editor.undo(); editor.undo(); expect(editor.state.doc).toEqual(before)
    editor.begin('test pointer gesture')
    await dispatchEditorShortcut(editor, key('N', { code: 'KeyN', metaKey: true, shiftKey: true }), { ...context, profile: 'sketch-like' })
    expect(editor.state.doc).toEqual(before); editor.cancel()
  })
  test('figma-like Mac chords zoom frames, switch pages, and use Shift+E for the eraser or Prototype', async () => {
    const { editor } = fixture(), context: ShortcutContext = { profile: 'figma-like', platform: 'mac' }
    expect(resolveShortcut(key('n'), context)?.command).toBe('zoom-next-frame')
    expect(resolveShortcut(key('N', { code: 'KeyN', shiftKey: true }), context)?.command).toBe('zoom-previous-frame')
    expect(resolveShortcut(key('PageDown', { code: 'PageDown' }), context)?.command).toBe('next-page')
    expect(resolveShortcut(key('PageUp', { code: 'PageUp' }), context)?.command).toBe('previous-page')
    expect(resolveShortcut(key('e', { shiftKey: true }), context)?.command).toBe('eraser-or-prototype')
    expect(resolveShortcut(key('O', { code: 'KeyO', shiftKey: true }), context)?.command).toBe('toggle-outlines')
    expect(resolveShortcut(key('y', { code: 'KeyY', metaKey: true }), context)?.command).toBe('toggle-outlines')
    expect(resolveShortcut(key('O', { code: 'KeyO', metaKey: true, shiftKey: true }), context)?.command).toBe('outline-stroke')
    expect(resolveShortcut(key('O', { code: 'KeyO', ctrlKey: true, shiftKey: true }), { ...context, platform: 'windows' })?.command).toBe('toggle-outlines')
    expect(resolveShortcut(key('ø', { code: 'KeyO', metaKey: true, altKey: true }), context)).toBeNull()
    expect(resolveShortcut(key('O', { code: 'KeyO', ctrlKey: true, altKey: true }), { ...context, platform: 'windows' })?.command).toBe('outline-stroke')
    expect(shortcutLabel('toggle-outlines', context)).toBe('⌘Y')
    expect(shortcutLabel('outline-stroke', context)).toBe('⇧⌘O')
    expect(resolveShortcut(key('G', { code: 'KeyG', shiftKey: true }), context)?.command).toBe('toggle-layout-guides')
    expect(resolveShortcut(key('g', { code: 'KeyG', ctrlKey: true }), context)).toBeNull()
    expect(resolveShortcut(key('g', { code: 'KeyG', ctrlKey: true }), { ...context, profile: 'sketch-like' })?.command).toBe('toggle-grid')
    expect(resolveShortcut(key('G', { code: 'KeyG', shiftKey: true, metaKey: true }), context)?.command).toBe('ungroup')
    expect(resolveShortcut(key('G', { code: 'KeyG', shiftKey: true, ctrlKey: true }), { ...context, platform: 'windows' })?.command).toBe('ungroup')
    expect(resolveShortcut(key('G', { code: 'KeyG', shiftKey: true }), { ...context, profile: 'sketch-like' })).toBeNull()
    expect(shortcutLabel('toggle-layout-guides', context)).toBe('⇧G')
    expect(shortcutLabel('toggle-layout-guides', { ...context, platform: 'windows' })).toBe('Shift+G')
    expect(shortcutLabel('toggle-layout-guides', { ...context, profile: 'sketch-like' })).toBe(context.platform === 'mac' ? '⌃L' : undefined)
    expect(resolveShortcut(key('e', { shiftKey: true }), context)?.command).not.toBe('outline-stroke')
    expect(resolveShortcut(key('n'), { ...context, profile: 'sketch-like' })?.command).toBe('set-tool-comments')
    editor.set({ tool: 'pen' })
    await dispatchEditorShortcut(editor, key('E', { code: 'KeyE', shiftKey: true }), context)
    expect(editor.state.tool).toBe('eraser')
    await dispatchEditorShortcut(editor, key('E', { code: 'KeyE', shiftKey: true }), context)
    expect(editor.state.tool).toBe('vector')
    editor.set({ tool: 'select' })
    const { getPrototypeTab, setPrototypeTab } = await import('./prototype-chrome')
    setPrototypeTab('design')
    await dispatchEditorShortcut(editor, key('E', { code: 'KeyE', shiftKey: true }), context)
    expect(getPrototypeTab()).toBe('prototype')
    await dispatchEditorShortcut(editor, key('E', { code: 'KeyE', shiftKey: true }), context)
    expect(getPrototypeTab()).toBe('design')
    const first = editor.state.page
    editor.addPage()
    await dispatchEditorShortcut(editor, key('PageUp', { code: 'PageUp' }), context)
    expect(editor.state.page).toBe(first)
  })
  test('Shift+G hides layout guides in view state and leaves the undo stack on the document edit', async () => {
    const { editor, a } = fixture(), context: ShortcutContext = { profile: 'figma-like', platform: 'linux' }
    const original = editor.state.doc
    editor.change('rename', draft => { draft.nodes[a.id].name = 'Renamed' })
    const renamed = editor.state.doc
    expect(renamed).not.toBe(original)
    const version = editor.state.version
    await dispatchEditorShortcut(editor, key('G', { code: 'KeyG', shiftKey: true }), context)
    expect(editor.state.showAuthoredLayout).toBe(false)
    expect(editor.state.doc).toBe(renamed)
    expect(editor.state.version).toBe(version)
    await dispatchEditorShortcut(editor, key('G', { code: 'KeyG', shiftKey: true, repeat: true }), context)
    expect(editor.state.showAuthoredLayout).toBe(false)
    await dispatchEditorShortcut(editor, key('g', { code: 'KeyG', ctrlKey: true }), { ...context, platform: 'mac' })
    expect(editor.state.showAuthoredLayout).toBe(false)
    expect(editor.state.doc).toBe(renamed)
    editor.undo()
    expect(editor.state.doc.nodes[a.id].name).not.toBe('Renamed')
    expect(editor.state.showAuthoredLayout).toBe(false)
    await dispatchEditorShortcut(editor, key('G', { code: 'KeyG', shiftKey: true }), context)
    expect(editor.state.showAuthoredLayout).toBe(true)
    expect(editor.canUndo).toBe(false)
  })
  test('Command+K opens search in both layouts and Figma S remains slice', async () => {
    const { editor } = fixture(), before = editor.state.doc
    const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true }
    const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true }
    expect(resolveShortcut(key('s'), sketch)?.command).toBe('set-tool-section')
    expect(resolveShortcut(key('k', { metaKey: true }), sketch)?.command).toBe('open-command-search')
    expect(resolveShortcut(key('s', { shiftKey: true }), sketch)?.command).toBe('auto-layout')
    expect(resolveShortcut(key('s', { metaKey: true }), sketch)).toBeNull()
    expect(resolveShortcut(key('s'), figma)?.command).toBe('set-tool-sticky')
    expect(resolveShortcut(key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' }), figma)?.command).toBe('set-tool-slice')
    expect(shortcutLabel('set-tool-slice', figma)).toBe('⌃⇧S')
    expect(resolveShortcut(key('k', { metaKey: true }), figma)?.command).toBe('open-command-search')
    expect(formatShortcutCombo('Mod++', 'mac')).toBe('⌘+')
    expect(formatShortcutCombo('Mod+Alt++', 'mac')).toBe('⌥⌘+')
    expect(formatShortcutCombo('+', 'windows')).toBe('+')
    expect(formatShortcutCombo('Ctrl+Shift+/', 'mac')).toBe('⌃⇧/')
    expect(formatShortcutCombo('Mod+/', 'mac')).toBe('⌘/')
    expect(formatShortcutCombo('Mod+Shift+L', 'mac')).toBe('⇧⌘L')
    expect(formatShortcutCombo('Mod+Ctrl+M', 'mac')).toBe('⌃⌘M')
    expect(formatShortcutCombo('Mod+Alt+Shift+Y', 'mac')).toBe('⌥⇧⌘Y')
    expect(formatShortcutCombo('Alt+Mod+ArrowUp', 'mac')).toBe('⌥⌘↑')
    expect(formatShortcutCombo('Mod+Shift+L', 'linux')).toBe('Ctrl+Shift+L')
    expect(formatShortcutCombo('Alt+Mod+ArrowUp', 'linux')).toBe('Alt+Ctrl+ArrowUp')
    expect(shortcutLabels('open-command-search', figma)).toBe('⌘K / ⌘/')
    expect(shortcutLabels('open-command-search', sketch)).toBe('⌘K')
    // ⌘P is owned by desktop print / preview prototype, never command search.
    expect(resolveShortcut(key('p', { metaKey: true, code: 'KeyP' }), figma)).toBeNull()
    expect(resolveShortcut(key('p', { metaKey: true, code: 'KeyP' }), sketch)).toBeNull()
    await dispatchEditorShortcut(editor, key('k', { metaKey: true }), sketch)
    expect(editor.state.doc).toBe(before)
    expect(editor.state.tool).toBe('select')
    expect(commandSearchSnapshot()).toBeGreaterThan(0)
    const held = key('k', { metaKey: true, repeat: true })
    expect(await dispatchEditorShortcut(editor, held, sketch)).toBe(true)
    expect(held.preventDefault).toHaveBeenCalledOnce()
    expect(editor.state.doc).toBe(before)
    closeCommandSearch()
    expect(commandSearchSnapshot()).toBe(0)
    for (const event of [key('s', { isComposing: true }), key('s', { keyCode: 229 })]) {
      expect(await dispatchEditorShortcut(editor, event, sketch)).toBe(false)
      expect(editor.state.doc).toBe(before)
    }
    editor.set({ busy: true })
    await dispatchEditorShortcut(editor, key('k', { metaKey: true }), sketch)
    expect(editor.state.doc).toBe(before)
    expect(commandSearchSnapshot()).toBeGreaterThan(0)
    closeCommandSearch()
    editor.set({ busy: false })
    editor.begin('pointer gesture')
    await dispatchEditorShortcut(editor, key('s'), sketch)
    expect(commandSearchSnapshot()).toBe(0)
    expect(editor.state.doc).toBe(before)
    editor.cancel()
    await dispatchEditorShortcut(editor, key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' }), figma)
    expect(editor.state.tool).toBe('slice')
    await dispatchEditorShortcut(editor, key('s'), figma)
    expect(editor.state.tool).toBe('sticky')
    expect(editor.state.doc).toBe(before)
    expect(commandSearchSnapshot()).toBe(0)
  })
  test('Figma keyboard-layout quick actions open search and do not enter history', async () => {
    const { editor } = fixture()
    const before = editor.state.doc
    const version = editor.state.version
    const mac: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', keyboardLayout: 'us-qwerty' }
    const slash = key('/', { code: 'Slash', metaKey: true })
    expect(resolveShortcut(slash, mac)?.command).toBe('open-command-search')
    expect(resolveShortcut(key('+', { code: 'Equal', metaKey: true, shiftKey: true }), mac)?.command).toBe('zoom-in')
    expect(resolveShortcut(key('/', { code: 'Slash', metaKey: true, shiftKey: true }), mac)).toBeNull()
    expect(resolveShortcut(key('/', { code: 'Slash', ctrlKey: true }), mac)).toBeNull()
    expect(resolveShortcut(key('?', { code: 'Slash', ctrlKey: true, shiftKey: true }), mac)?.command).toBe('open-shortcut-reference')
    expect(await dispatchEditorShortcut(editor, slash, mac)).toBe(true)
    expect(commandSearchSnapshot()).toBeGreaterThan(0)
    expect(editor.state.doc).toBe(before)
    expect(editor.state.version).toBe(version)
    expect(editor.canUndo).toBe(false)
    editor.undo()
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
    expect(commandSearchSnapshot()).toBeGreaterThan(0)
    const generation = commandSearchSnapshot()
    const repeat = key('/', { code: 'Slash', metaKey: true, repeat: true })
    expect(await dispatchEditorShortcut(editor, repeat, mac)).toBe(true)
    expect(repeat.preventDefault).toHaveBeenCalledOnce()
    expect(commandSearchSnapshot()).toBe(generation)
    closeCommandSearch()
    const typing = key('/', { code: 'Slash', metaKey: true, target: { closest: (query: string) => query.includes('textarea') ? {} : null } as unknown as EventTarget })
    expect(await dispatchEditorShortcut(editor, typing, mac)).toBe(false)
    expect(commandSearchSnapshot()).toBe(0)
    expect(editor.state.doc).toBe(before)
    for (const platform of ['windows', 'linux'] as const) {
      const context: ShortcutContext = { ...mac, platform }
      const chord = key('/', { code: 'Slash', ctrlKey: true })
      expect(resolveShortcut(chord, context)?.command).toBe('open-command-search')
      expect(shortcutLabels('open-command-search', context)).toBe('Ctrl+K / Ctrl+/')
      await dispatchEditorShortcut(editor, chord, context)
      expect(commandSearchSnapshot()).toBeGreaterThan(0)
      expect(editor.state.doc).toBe(before)
      expect(editor.state.version).toBe(version)
      expect(editor.canUndo).toBe(false)
      editor.undo()
      closeCommandSearch()
    }
    const german: ShortcutContext = { ...mac, keyboardLayout: 'de-qwertz' }
    expect(resolveShortcut(key('/', { code: 'Slash', metaKey: true }), german)).toBeNull()
    expect(resolveShortcut(key('k', { code: 'KeyK', metaKey: true }), german)?.command).toBe('open-command-search')
    const comma = key(',', { code: 'Comma', metaKey: true })
    expect(resolveShortcut(comma, german)?.command).toBe('open-command-search')
    expect(shortcutLabels('open-command-search', german)).toBe('⌘K / ⌘,')
    expect(resolveShortcut(key(',', { code: 'Comma', metaKey: true, shiftKey: true }), german)).toBeNull()
    expect(resolveShortcut(key(',', { code: 'Comma', altKey: true }), german)?.command).toBe('remove-fill')
    await dispatchEditorShortcut(editor, comma, german)
    expect(commandSearchSnapshot()).toBeGreaterThan(0)
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
    editor.undo()
    expect(editor.state.doc).toBe(before)
    closeCommandSearch()
    const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' }
    expect(resolveShortcut(key('/', { code: 'Slash', metaKey: true }), sketch)).toBeNull()
    expect(resolveShortcut(key(',', { code: 'Comma', metaKey: true }), sketch)).toBeNull()
  })
  test('Figma Option+/ removes fills in one undo while Shift+/ removes strokes', async () => {
    const doc = blank('Remove fill')
    doc.schemaVersion = 4
    const shape = node('rectangle', 10, 20, 40, 30)
    const hiddenFill = paint('#ff8800')
    hiddenFill.visible = false
    shape.fills = [paint('#112233'), hiddenFill]
    shape.strokes = [stroke('#101010', 3)]
    const empty = node('rectangle', 80, 20, 20, 20)
    empty.fills = []
    empty.strokes = [stroke()]
    const text = node('text', 120, 20, 80, 40)
    text.text = 'Ab'
    text.fills = [paint('#00aa00')]
    text.textRuns = [{ start: 0, end: 2, color: '#abcdef', weight: 700 }]
    const runOnly = node('text', 120, 80, 40, 20)
    runOnly.text = 'Z'
    runOnly.fills = []
    runOnly.textRuns = [{ start: 0, end: 1, color: '#111111' }]
    const frame = node('frame', 220, 20, 80, 80)
    const child = node('rectangle', 8, 8, 16, 16)
    frame.children = [child.id]
    const locked = node('rectangle', 320, 20, 24, 24)
    locked.locked = true
    const hidden = node('rectangle', 360, 20, 24, 24)
    hidden.visible = false
    for (const item of [shape, empty, text, runOnly, frame, child, locked, hidden]) doc.nodes[item.id] = item
    doc.pages[0].children = [shape.id, empty.id, text.id, runOnly.id, frame.id, locked.id, hidden.id]
    const editor = new Editor(doc)
    editors.push(editor)
    const mac: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true }
    const optionSlash = () => key('÷', { code: 'Slash', altKey: true })
    expect(resolveShortcut(optionSlash(), mac)?.command).toBe('remove-fill')
    expect(resolveShortcut(key('/', { code: 'Slash', altKey: true }), mac)?.command).toBe('remove-fill')
    expect(resolveShortcut(key('/', { code: 'Slash', altKey: true }), { ...mac, platform: 'windows' })?.command).toBe('remove-fill')
    expect(resolveShortcut(key('/', { code: 'Slash', altKey: true }), { ...mac, platform: 'linux' })).toBeNull()
    expect(resolveShortcut(key(',', { code: 'Comma', altKey: true }), { ...mac, platform: 'windows' })?.command).toBe('decrease-letter-spacing')
    expect(resolveShortcut(key(',', { code: 'Comma', altKey: true }), { ...mac, platform: 'linux' })?.command).toBe('remove-fill')
    expect(resolveShortcut(key('≤', { code: 'Comma', altKey: true }), mac)?.command).toBe('decrease-letter-spacing')
    expect(shortcutLabel('remove-fill', mac)).toBe('⌥/')
    expect(shortcutLabel('remove-fill', { ...mac, platform: 'windows' })).toBe('Alt+/')
    expect(shortcutLabel('remove-fill', { ...mac, platform: 'linux' })).toBe('Alt+,')
    expect(resolveShortcut(key('/', { code: 'Slash' }), mac)).toBeNull()
    expect(resolveShortcut(key('/', { code: 'Slash', altKey: true, shiftKey: true }), mac)).toBeNull()
    expect(resolveShortcut(key('?', { code: 'Slash', shiftKey: true }), mac)?.command).toBe('remove-stroke')
    expect(resolveShortcut(key('÷', { code: 'KeyQ', altKey: true }), mac)).toBeNull()
    expect(resolveShortcut(key('÷', { code: 'Slash', altKey: true, shiftKey: true }), mac)).toBeNull()
    expect(resolveShortcut(optionSlash(), { ...mac, profile: 'sketch-like' })).toBeNull()
    expect(shortcutLabel('remove-fill', { ...mac, profile: 'sketch-like' })).toBeUndefined()

    editor.select([shape.id, empty.id, text.id, frame.id, locked.id, hidden.id])
    const before = editor.state.doc
    const version = editor.state.version
    await dispatchEditorShortcut(editor, optionSlash(), mac)
    const cleared = editor.state.doc
    expect(editor.state.version).toBe(version + 1)
    expect(editor.canUndo).toBe(true)
    expect(editor.state.message).toBe('去掉填充')
    expect(editor.state.selection).toEqual([shape.id, empty.id, text.id, frame.id, locked.id, hidden.id])
    for (const id of [shape.id, text.id, frame.id, hidden.id]) expect(cleared.nodes[id].fills).toEqual([])
    expect(cleared.nodes[locked.id]).toEqual(before.nodes[locked.id])
    expect(cleared.nodes[shape.id].strokes).toEqual(before.nodes[shape.id].strokes)
    expect(cleared.nodes[empty.id]).toEqual(before.nodes[empty.id])
    expect(cleared.nodes[text.id].textRuns).toEqual([{ start: 0, end: 2, weight: 700 }])
    expect(cleared.nodes[child.id]).toEqual(before.nodes[child.id])
    expect(cleared.nodes[runOnly.id]).toEqual(before.nodes[runOnly.id])
    const held = key('÷', { code: 'Slash', altKey: true, repeat: true })
    expect(await dispatchEditorShortcut(editor, held, mac)).toBe(true)
    expect(editor.state.doc).toBe(cleared)
    expect(editor.state.version).toBe(version + 1)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)
    editor.redo()
    expect(editor.state.doc).toEqual(cleared)
    editor.undo()

    editor.select([shape.id])
    const windowsComma = key(',', { code: 'Comma', altKey: true })
    expect(await dispatchEditorShortcut(editor, windowsComma, { profile: 'figma-like', platform: 'windows' })).toBe(false)
    expect(windowsComma.preventDefault).not.toHaveBeenCalled()
    expect(editor.state.doc).toEqual(before)
    await dispatchEditorShortcut(editor, key('/', { code: 'Slash', altKey: true }), { profile: 'figma-like', platform: 'windows' })
    expect(editor.state.doc.nodes[shape.id].fills).toEqual([])
    expect(editor.state.doc.nodes[text.id].fills).toEqual(before.nodes[text.id].fills)
    expect(editor.state.doc.nodes[shape.id].strokes).toEqual(before.nodes[shape.id].strokes)
    editor.undo()
    expect(editor.state.doc).toEqual(before)

    editor.select([empty.id])
    const emptyBefore = editor.state.doc
    await dispatchEditorShortcut(editor, optionSlash(), mac)
    expect(editor.state.doc).toBe(emptyBefore)
    expect(editor.canUndo).toBe(false)
    // #6846: rich-text run colors participate in fill removal so Option+/ clears
    // run-only text color in one undoable step instead of leaving colored glyphs behind.
    editor.select([runOnly.id])
    await dispatchEditorShortcut(editor, key(',', { code: 'Comma', altKey: true }), { profile: 'figma-like', platform: 'linux' })
    expect(editor.state.doc.nodes[runOnly.id].textRuns?.[0].color).toBeUndefined()
    editor.undo()
    expect(editor.state.doc.nodes[runOnly.id].textRuns?.[0].color).toBe('#111111')
    const afterRunUndo = editor.state.doc

    editor.select([shape.id])
    const typing = key('/', { code: 'Slash', target: { closest: (query: string) => query.includes('textarea') ? {} : null } as unknown as EventTarget })
    expect(await dispatchEditorShortcut(editor, typing, mac)).toBe(false)
    expect(typing.preventDefault).not.toHaveBeenCalled()
    const optionTyping = key('÷', { code: 'Slash', altKey: true, target: { closest: (query: string) => query.includes('textarea') ? {} : null } as unknown as EventTarget })
    expect(await dispatchEditorShortcut(editor, optionTyping, mac)).toBe(false)
    expect(optionTyping.preventDefault).not.toHaveBeenCalled()
    expect(editor.state.doc).toBe(afterRunUndo)

    const sketchEvent = key('/', { code: 'Slash', altKey: true })
    expect(await dispatchEditorShortcut(editor, sketchEvent, { profile: 'sketch-like', platform: 'mac', desktop: true })).toBe(false)
    expect(sketchEvent.preventDefault).not.toHaveBeenCalled()
    const shiftSlash = key('?', { code: 'Slash', shiftKey: true })
    expect(await dispatchEditorShortcut(editor, shiftSlash, mac)).toBe(true)
    expect(editor.state.doc.nodes[shape.id].strokes).toEqual([])
    expect(editor.state.doc.nodes[shape.id].fills).toEqual(before.nodes[shape.id].fills)
    editor.undo()
    expect(editor.state.doc).toEqual(emptyBefore)
  })
  test('platform identification uses the OS, not a Mac-only assumption', () => {
    expect(shortcutPlatform('MacIntel')).toBe('mac'); expect(shortcutPlatform('Win32')).toBe('windows'); expect(shortcutPlatform('Linux x86_64')).toBe('linux')
  })
})

test('Sketch alignment accelerators route only in the macOS desktop layout', () => {
  const context = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true } as const
  for (const [name, command] of Object.entries({
    ArrowLeft: 'align-left', ArrowRight: 'align-right', ArrowUp: 'align-top', ArrowDown: 'align-bottom',
    h: 'align-horizontal-center', v: 'align-vertical-center',
  })) {
    const event = key(name, { ctrlKey: true, metaKey: true })
    expect(resolveShortcut(event, context)?.command).toBe(command)
    expect(resolveShortcut(event, { ...context, desktop: false })).toBeNull()
    expect(resolveShortcut(event, { ...context, uiMode: 'figma' })).toBeNull()
  }
})

test('Sketch preset maps ⌃⌘A/⇧⌘A select-all variants and keeps Figma inverse selection', () => {
  const mac = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' } as const
  expect(resolveShortcut(key('a', { code: 'KeyA', ctrlKey: true, metaKey: true }), mac)?.command).toBe('select-all-force')
  expect(resolveShortcut(key('A', { code: 'KeyA', metaKey: true, shiftKey: true }), mac)?.command).toBe('select-all-top-level')
  expect(resolveShortcut(key('a', { code: 'KeyA', metaKey: true }), mac)?.command).toBe('select-all')
  expect(resolveShortcut(key('A', { code: 'KeyA', metaKey: true, shiftKey: true }), { profile: 'figma-like', platform: 'mac' })?.command).toBe('select-inverse')
  expect(resolveShortcut(key('a', { code: 'KeyA', ctrlKey: true, metaKey: true }), { profile: 'figma-like', platform: 'mac' })).toBeNull()
  expect(resolveShortcut(key('a', { code: 'KeyA', ctrlKey: true }), { ...mac, platform: 'windows' })?.command).toBe('select-all')
  expect(resolveShortcut(key('A', { code: 'KeyA', ctrlKey: true, shiftKey: true }), { ...mac, platform: 'windows' })?.command).toBe('select-all-top-level')
  expect(resolveShortcut(key('A', { code: 'KeyA', ctrlKey: true, shiftKey: true }), { ...mac, platform: 'linux' })?.command).toBe('select-all-top-level')
})

test('Sketch residual chords reach pages, matching, pixel grid, outlines and component source without changing Figma', () => {
  const mac = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true } as const
  expect(resolveShortcut(key('PageDown', { code: 'PageDown' }), mac)?.command).toBe('next-page')
  expect(resolveShortcut(key('PageUp', { code: 'PageUp' }), mac)?.command).toBe('previous-page')
  expect(resolveShortcut(key('m', { code: 'KeyM', metaKey: true, shiftKey: true }), mac)?.command).toBe('select-matching')
  expect(resolveShortcut(key('x', { code: 'KeyX', ctrlKey: true }), mac)?.command).toBe('toggle-pixel-grid')
  expect(resolveShortcut(key('p', { code: 'KeyP', ctrlKey: true }), mac)?.command).toBe('toggle-pixel-preview')
  expect(resolveShortcut(key('\u0010', { code: 'KeyP', ctrlKey: true }), mac)?.command).toBe('toggle-pixel-preview')
  expect(resolveShortcut(key('p', { code: 'KeyP', metaKey: true }), mac)?.command).not.toBe('toggle-pixel-preview')
  expect(resolveShortcut(key('c', { code: 'KeyC', ctrlKey: true, metaKey: true }), mac)?.command).toBe('sketch-collapse-layers')
  // Sketch 2026.4: Convert to Outlines owns Alt+Cmd+O; Close Path has no chord.
  expect(resolveShortcut(key('o', { code: 'KeyO', metaKey: true, altKey: true }), mac)?.command).toBe('outline-stroke')
  expect(resolveShortcut(key('O', { code: 'KeyO', metaKey: true, shiftKey: true }), mac)?.command).toBeUndefined()
  expect(resolveShortcut(key('Enter', { code: 'Enter', metaKey: true }), mac)?.command).toBe('edit-selection')
  const figma = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true } as const
  expect(resolveShortcut(key('PageDown', { code: 'PageDown' }), figma)?.command).toBe('next-page')
  expect(resolveShortcut(key('m', { code: 'KeyM', metaKey: true, shiftKey: true }), figma)).toBeNull()
  expect(resolveShortcut(key('x', { code: 'KeyX', ctrlKey: true }), figma)).toBeNull()
  expect(resolveShortcut(key('p', { code: 'KeyP', ctrlKey: true }), figma)?.command).toBe('toggle-pixel-preview')
  expect(resolveShortcut(key('Enter', { code: 'Enter', metaKey: true }), figma)?.command).toBe('open-agent-entry')
  expect(resolveShortcut(key('a', { code: 'KeyA', metaKey: true, altKey: true }), figma)?.command).toBe('select-matching')
  const optionA = key('æ', { code: 'KeyA', metaKey: true, altKey: true })
  expect(resolveShortcut(optionA, figma)?.command).toBe('select-matching')
  expect(resolveShortcut(optionA, { ...figma, desktop: false })).toBeNull()
  expect(resolveShortcut(optionA, mac)?.command).toBe('boolean-add')
  expect(resolveShortcut({ ...optionA, key: 'Dead' }, figma)).toBeNull()
  expect(resolveShortcut(key("'", { code: 'Quote', shiftKey: true }), figma)?.command).toBe('toggle-pixel-grid')
})

test('Show Pixels on Zoom uses Control+P on macOS and Alt+Shift+P on Windows/Linux without stealing Ctrl+P', async () => {
  const { editor } = fixture()
  const sketchMac = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true } as const
  const sketchWin = { profile: 'sketch-like', platform: 'linux', uiMode: 'sketch', desktop: true } as const
  const figmaWin = { profile: 'figma-like', platform: 'windows', uiMode: 'figma', desktop: true } as const
  expect(editor.state.pixelPreview).toBe(0)
  editor.set({ pixelGrid: false })
  const before = editor.state.doc
  await dispatchEditorShortcut(editor, key('p', { code: 'KeyP', ctrlKey: true }), sketchMac)
  expect(editor.state.pixelPreview).toBe(1)
  expect(editor.state.pixelGrid).toBe(false)
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
  await dispatchEditorShortcut(editor, key('x', { code: 'KeyX', ctrlKey: true }), sketchMac)
  expect(editor.state.pixelGrid).toBe(true)
  await dispatchEditorShortcut(editor, key('p', { code: 'KeyP', ctrlKey: true }), sketchMac)
  expect(editor.state.pixelPreview).toBe(0)
  await dispatchEditorShortcut(editor, key('x', { code: 'KeyX', ctrlKey: true }), sketchMac)
  expect(editor.state.pixelGrid).toBe(false)

  for (const context of [sketchWin, figmaWin] as const) {
    const chord = key('p', { code: 'KeyP', ctrlKey: true })
    expect(resolveShortcut(chord, context), context.profile).toBeNull()
    await dispatchEditorShortcut(editor, chord, context)
    expect(editor.state.pixelPreview, context.profile).toBe(0)
    await dispatchEditorShortcut(editor, key('p', { code: 'KeyP', altKey: true, shiftKey: true }), context)
    expect(editor.state.pixelPreview, context.profile).toBe(1)
    await dispatchEditorShortcut(editor, key('p', { code: 'KeyP', altKey: true, shiftKey: true }), context)
    expect(editor.state.pixelPreview, context.profile).toBe(0)
  }
  await dispatchEditorShortcut(editor, key('x', { code: 'KeyX', altKey: true }), sketchWin)
  expect(editor.state.pixelGrid).toBe(true)
  await dispatchEditorShortcut(editor, key('x', { code: 'KeyX', altKey: true }), sketchWin)
  expect(editor.state.pixelGrid).toBe(false)
})

test('Figma and Sketch rulers and text alignment chords execute cleanly without cross-profile collisions', async () => {
  const doc = blank('Alignment & Rulers')
  const t = node('text', 0, 0, 120, 32)
  t.text = 'Hello Parity'
  doc.nodes[t.id] = t
  doc.pages[0].children = [t.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([t.id])

  const figmaMac: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true }
  const figmaWin: ShortcutContext = { profile: 'figma-like', platform: 'windows', uiMode: 'figma', desktop: false }
  const sketchMac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  const sketchWin: ShortcutContext = { profile: 'sketch-like', platform: 'windows', uiMode: 'sketch', desktop: false }

  // Rulers: Figma Shift+R on every OS; Sketch Ctrl+R on macOS only (preserves browser Ctrl+R on Win/Linux)
  expect(resolveShortcut(key('R', { code: 'KeyR', shiftKey: true }), figmaMac)?.command).toBe('toggle-rulers')
  expect(resolveShortcut(key('R', { code: 'KeyR', shiftKey: true }), figmaWin)?.command).toBe('toggle-rulers')
  expect(resolveShortcut(key('r', { code: 'KeyR', ctrlKey: true }), sketchMac)?.command).toBe('toggle-rulers')
  expect(resolveShortcut(key('r', { code: 'KeyR', ctrlKey: true }), sketchWin)).toBeNull()
  expect(resolveShortcut(key('R', { code: 'KeyR', shiftKey: true }), sketchMac)).toBeNull()

  const beforeRulers = editor.state.doc
  expect(editor.state.rulers).toBeFalsy()
  await dispatchEditorShortcut(editor, key('R', { code: 'KeyR', shiftKey: true }), figmaMac)
  expect(editor.state.rulers).toBe(true)
  expect(editor.state.doc).toBe(beforeRulers)
  expect(editor.canUndo).toBe(false)
  await dispatchEditorShortcut(editor, key('r', { code: 'KeyR', ctrlKey: true }), sketchMac)
  expect(editor.state.rulers).toBe(false)

  // Figma text alignment: Mod+Alt+L / T / R / J (including macOS Option symbols ¬ † ® ∆)
  expect(resolveShortcut(key('¬', { code: 'KeyL', metaKey: true, altKey: true }), figmaMac)?.command).toBe('text-align-left')
  expect(resolveShortcut(key('†', { code: 'KeyT', metaKey: true, altKey: true }), figmaMac)?.command).toBe('text-align-center')
  expect(resolveShortcut(key('®', { code: 'KeyR', metaKey: true, altKey: true }), figmaMac)?.command).toBe('text-align-right')
  expect(resolveShortcut(key('∆', { code: 'KeyJ', metaKey: true, altKey: true }), figmaMac)?.command).toBe('text-align-justify')
  // Sketch preserves Mod+Alt+L for remove-auto-layout and binds macOS Mod+Shift+{ / | / }
  expect(resolveShortcut(key('l', { code: 'KeyL', metaKey: true, altKey: true }), sketchMac)?.command).toBe('remove-auto-layout')
  expect(resolveShortcut(key('{', { code: 'BracketLeft', metaKey: true, shiftKey: true }), sketchMac)?.command).toBe('text-align-left')
  expect(resolveShortcut(key('|', { code: 'Backslash', metaKey: true, shiftKey: true }), sketchMac)?.command).toBe('text-align-center')
  expect(resolveShortcut(key('}', { code: 'BracketRight', metaKey: true, shiftKey: true }), sketchMac)?.command).toBe('text-align-right')

  await dispatchEditorShortcut(editor, key('∆', { code: 'KeyJ', metaKey: true, altKey: true }), figmaMac)
  expect(editor.state.doc.nodes[t.id].textStyle?.align).toBe('justify')
  await dispatchEditorShortcut(editor, key('†', { code: 'KeyT', metaKey: true, altKey: true }), figmaMac)
  expect(editor.state.doc.nodes[t.id].textStyle?.align).toBe('center')
  await dispatchEditorShortcut(editor, key('}', { code: 'BracketRight', metaKey: true, shiftKey: true }), sketchMac)
  expect(editor.state.doc.nodes[t.id].textStyle?.align).toBe('end')
  await dispatchEditorShortcut(editor, key('{', { code: 'BracketLeft', metaKey: true, shiftKey: true }), sketchMac)
  expect(editor.state.doc.nodes[t.id].textStyle?.align).toBe('start')
})

test('Figma ⌘J maps to Join Selection without changing Sketch agent shortcuts', () => {
  const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true }
  const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  const chord = key('j', { code: 'KeyJ', metaKey: true })
  expect(resolveShortcut(chord, figma)?.command).toBe('join-paths')
  expect(shortcutLabel('join-paths', figma)).toBe('⌘J')
  expect(resolveShortcut(chord, sketch)?.command).toBe('sketch-start-agent-session')
})

test('#4825 Sketch command bar recorder accepts extra-modifier chords and punctuation and records physicalCode', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN', sketchCommandBar: 'Mod+K', shortcutOverrides: { figma: {}, sketch: {} } })
  try {
    expect(isReservedSketchCommandBarCombo('Mod+Ctrl+W')).toBe(false)
    expect(isReservedSketchCommandBarCombo('Mod+Alt+S')).toBe(false)
    expect(isReservedSketchCommandBarCombo('Mod+/')).toBe(false)
    expect(recordSketchCommandBar(key('w', { code: 'KeyW', metaKey: true, ctrlKey: true }))).toBe('Mod+Ctrl+W')
    expect(recordSketchCommandBar(key('s', { code: 'KeyS', metaKey: true, altKey: true }))).toBe('Mod+Alt+S')
    expect(recordSketchCommandBar(key('/', { code: 'Slash', metaKey: true }))).toBe('Mod+/')
    // Presentation mode owns Mod+. and cannot be assigned to the command bar.
    expect(recordSketchCommandBar(key('.', { code: 'Period', metaKey: true }))).toBeUndefined()
    expect(recordSketchCommandBar(key(' ', { code: 'Space', metaKey: true }))).toBe('Mod+Space')
    // Existing registered commands and native accelerators stay protected.
    expect(recordSketchCommandBar(key('r', { code: 'KeyR', metaKey: true, altKey: true }))).toBeUndefined()
    expect(recordSketchCommandBar(key('s', { code: 'KeyS', metaKey: true, shiftKey: true }))).toBeUndefined()
    expect(sketchCommandBarCombo('Mod+Alt+S')).toBe('Mod+Alt+S')
    expect(sketchCommandBarCombo('Mod+Ctrl+W')).toBe('Mod+Ctrl+W')
    expect(sketchCommandBarCombo('Mod+/')).toBe('Mod+/')
    expect(sketchCommandBarCombo('Mod+.')).toBe('Mod+K')
    expect(sketchCommandBarCombo('Mod+Alt+P')).toBe('Mod+K')
    interfacePreference.set({ sketchCommandBar: 'Mod+Alt+S' })
    const mac: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
    const commandBar = shortcutBindings(mac).find(binding => binding.command === 'open-command-search')
    expect(commandBar).toMatchObject({ combo: 'Mod+Alt+S', physicalCode: 'KeyS' })
    expect(resolveShortcut(key('Dead', { code: 'KeyS', metaKey: true, altKey: true }), mac)?.command).toBe('open-command-search')
    expect(shortcutBindings(mac).filter(binding => binding.combo === 'Mod+Alt+S')).toHaveLength(1)
  } finally {
    interfacePreference.set({ sketchCommandBar: 'Mod+K' })
    interfacePreference.reset()
  }
})

test('#4752 Sketch drops Figma-only common chords and command-bar recording accepts them', () => {
  const mac = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true } as const
  const bindings = shortcutBindings(mac)
  expect(bindings.some(binding => binding.combo === 'Mod+Alt+G' || binding.combo === 'Mod+Alt+K')).toBe(false)
  expect(bindings.find(binding => binding.command === 'create-component')?.combo).toBe('Mod+Y')
  expect(bindings.find(binding => binding.command === 'frame-selection')?.combo).toBe('Mod+F')
  expect(bindings.find(binding => binding.command === 'sketch-replace-with-component')?.combo).toBe('Alt+Mod+R')
  expect(recordSketchCommandBar(key('k', { code: 'KeyK', metaKey: true, altKey: true }))).toBe('Mod+Alt+K')
  expect(recordSketchCommandBar(key('g', { code: 'KeyG', metaKey: true, altKey: true }))).toBe('Mod+Alt+G')
  expect(recordSketchCommandBar(key('r', { code: 'KeyR', metaKey: true, altKey: true }))).toBeUndefined()
})

test('#3052 #6762 Figma Design maps S to Sticky note and Ctrl+Shift+S to Slice while Sketch keeps S=Section and E=Slice', async () => {
  const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', uiMode: 'figma', desktop: true }
  const figjam: ShortcutContext = { ...figma, figjam: true }
  expect(resolveShortcut(key('s'), figma)?.command).toBe('set-tool-sticky')
  expect(resolveShortcut(key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' }), figma)?.command).toBe('set-tool-slice')
  expect(shortcutLabel('set-tool-slice', figma)).toBe('⌃⇧S')
  expect(toolShortcutLabel('slice', figma)).toBe('⌃⇧S')
  expect(resolveShortcut(key('s'), figjam)?.command).toBe('set-tool-sticky')
  expect(shortcutLabel('set-tool-sticky', figjam)).toBe('S')
  expect(shortcutLabel('set-tool-slice', figjam)).toBeUndefined()
  expect(toolShortcutLabel('sticky', figjam)).toBe('S')
  const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch', desktop: true }
  expect(resolveShortcut(key('s'), sketch)?.command).toBe('set-tool-section')
  expect(resolveShortcut(key('e'), sketch)?.command).toBe('set-tool-slice')
  expect(resolveShortcut(key('s'), { ...sketch, figjam: true })?.command).toBe('set-tool-section')

  // Editor-backed contexts: Ctrl+Shift+S arms Slice in Figma Design; plain S
  // arms Sticky note in both Design and FigJam without hijacking Slice.
  const { editor } = fixture()
  await dispatchEditorShortcut(editor, key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' }), figma)
  expect(editor.state.tool).toBe('slice')
  await dispatchEditorShortcut(editor, key('v'), figma)
  expect(editor.state.tool).toBe('select')
  await dispatchEditorShortcut(editor, key('s'), figma)
  expect(editor.state.tool).toBe('sticky')
})

test('#6040 Sketch Command+E requests quick export while Figma keeps Mod+E for flatten', () => {
  const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  const figma: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma' }
  expect(resolveShortcut(key('e', { metaKey: true }), sketch)?.command).toBe('export-selected')
  expect(resolveShortcut(key('e', { metaKey: true }), figma)?.command).toBe('flatten')
  expect(shortcutLabel('export-selected', sketch)).toBe('⌘E')
  const win: ShortcutContext = { profile: 'sketch-like', platform: 'windows', desktop: true, uiMode: 'sketch' }
  expect(resolveShortcut(key('e', { ctrlKey: true }), win)?.command).toBe('export-selected')
})

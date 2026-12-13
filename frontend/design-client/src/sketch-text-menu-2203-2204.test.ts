import { afterEach, describe, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node } from './model'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { dispatchEditorCommand } from './editor-commands'
import { resolveShortcut, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { interfacePreference } from './interface-preference'
import { commandSearchEntries } from './command-search'
import { canvasGridSettings, DEFAULT_CANVAS_GRID_SETTINGS, updateCanvasGridSettings } from './canvas-grid-preference'
import { bindSketchGridDialog, type SketchGridDialog } from './sketch-canvas-grids'

const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', uiMode: 'sketch' }
const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.set({ uiMode: 'figma' })
  updateCanvasGridSettings(DEFAULT_CANVAS_GRID_SETTINGS)
})
function key(value: string, code: string, overrides: Partial<ShortcutKey> & { target?: EventTarget | null } = {}): ShortcutKey & { target: EventTarget | null; preventDefault(): void } {
  return { key: value, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {}, ...overrides }
}
function textFixture() {
  const doc = blank('Sketch typography'), layer = node('text', 10, 20, 160, 80)
  layer.text = 'Sketch Text'
  layer.textStyle = defaultTextStyle()
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  const editor = new Editor(doc)
  editor.select([layer.id])
  editors.push(editor)
  return { editor, layer }
}
async function press(editor: Editor, value: string, code: string, overrides: Partial<ShortcutKey>) {
  return dispatchEditorShortcut(editor, key(value, code, overrides), sketch)
}

describe('Sketch 2026 typography chords', () => {
  test('Option+Command+=/- step the font size and Control+Option+T/L tighten or loosen tracking', async () => {
    const { editor, layer } = textFixture()
    expect(resolveShortcut(key('=', 'Equal', { metaKey: true, altKey: true }), sketch)?.command).toBe('increase-font-size')
    expect(resolveShortcut(key('≠', 'Equal', { metaKey: true, altKey: true }), sketch)?.command).toBe('increase-font-size')
    expect(resolveShortcut(key('-', 'Minus', { metaKey: true, altKey: true }), sketch)?.command).toBe('decrease-font-size')
    expect(resolveShortcut(key('t', 'KeyT', { ctrlKey: true, altKey: true }), sketch)?.command).toBe('decrease-letter-spacing')
    expect(resolveShortcut(key('l', 'KeyL', { ctrlKey: true, altKey: true }), sketch)?.command).toBe('increase-letter-spacing')

    expect(await press(editor, '=', 'Equal', { metaKey: true, altKey: true })).toBe(true)
    expect(editor.state.doc.nodes[layer.id].fontSize).toBe(29)
    expect(await press(editor, '-', 'Minus', { metaKey: true, altKey: true })).toBe(true)
    expect(editor.state.doc.nodes[layer.id].fontSize).toBe(28)
    expect(await press(editor, 't', 'KeyT', { ctrlKey: true, altKey: true })).toBe(true)
    expect(editor.state.doc.nodes[layer.id].textStyle?.letterSpacing).toBeCloseTo(-0.28)
    expect(await press(editor, 'l', 'KeyL', { ctrlKey: true, altKey: true })).toBe(true)
    expect(editor.state.doc.nodes[layer.id].textStyle?.letterSpacing).toBeCloseTo(0)
    editor.undo(); editor.undo(); editor.undo(); editor.undo()
    expect(editor.state.doc.nodes[layer.id].fontSize).toBe(28)
  })

  test('Command {, | and } align text like Sketch while the labels omit Shift', async () => {
    const { editor, layer } = textFixture()
    expect(resolveShortcut(key('{', 'BracketLeft', { metaKey: true, shiftKey: true }), sketch)?.command).toBe('text-align-left')
    expect(resolveShortcut(key('|', 'Backslash', { metaKey: true, shiftKey: true }), sketch)?.command).toBe('text-align-center')
    expect(resolveShortcut(key('}', 'BracketRight', { metaKey: true, shiftKey: true }), sketch)?.command).toBe('text-align-right')
    expect(resolveShortcut(key('[', 'BracketLeft', { metaKey: true }), sketch)?.command).toBe('send-backward')
    expect(await press(editor, '{', 'BracketLeft', { metaKey: true, shiftKey: true })).toBe(true)
    expect(editor.state.doc.nodes[layer.id].textStyle?.align).toBe('start')
    expect(await press(editor, '|', 'Backslash', { metaKey: true, shiftKey: true })).toBe(true)
    expect(editor.state.doc.nodes[layer.id].textStyle?.align).toBe('center')
    expect(await press(editor, '}', 'BracketRight', { metaKey: true, shiftKey: true })).toBe(true)
    expect(editor.state.doc.nodes[layer.id].textStyle?.align).toBe('end')
  })

  test('native Text menu commands change case, vertical alignment, tracking, direction and lists atomically', async () => {
    const { editor, layer } = textFixture()
    await dispatchEditorCommand(editor, 'text-case-upper')
    expect(editor.state.doc.nodes[layer.id].textStyle?.textCase).toBe('upper')
    expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(15)
    await dispatchEditorCommand(editor, 'text-case-none')
    expect(editor.state.doc.nodes[layer.id].textStyle?.textCase).toBe('original')
    await dispatchEditorCommand(editor, 'text-align-middle')
    expect(editor.state.doc.nodes[layer.id].textStyle?.verticalAlign).toBe('center')
    await dispatchEditorCommand(editor, 'text-align-bottom')
    expect(editor.state.doc.nodes[layer.id].textStyle?.verticalAlign).toBe('bottom')
    await dispatchEditorCommand(editor, 'text-kern-default')
    await dispatchEditorCommand(editor, 'text-bullet-list')
    expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBe('bullet')
    await dispatchEditorCommand(editor, 'text-list-none')
    expect(editor.state.doc.nodes[layer.id].textStyle?.list).toBeUndefined()
    await dispatchEditorCommand(editor, 'toggle-text-direction')
    expect(editor.state.doc.nodes[layer.id].textStyle?.direction).toBe('rtl')
    await dispatchEditorCommand(editor, 'increase-font-size')
    expect(editor.state.doc.nodes[layer.id].fontSize).toBe(29)
  })
})

describe('Sketch view chords and grid sheet (#2204)', () => {
  test('Control R/G/L/M and Control+Command G/L resolve to view commands and the grid sheet opens fail-closed', async () => {
    interfacePreference.set({ uiMode: 'sketch' })
    expect(resolveShortcut(key('r', 'KeyR', { ctrlKey: true }), sketch)?.command).toBe('toggle-rulers')
    expect(resolveShortcut(key('g', 'KeyG', { ctrlKey: true }), sketch)?.command).toBe('toggle-grid')
    expect(resolveShortcut(key('l', 'KeyL', { ctrlKey: true }), sketch)?.command).toBe('toggle-layout-guides')
    expect(resolveShortcut(key('m', 'KeyM', { ctrlKey: true }), sketch)?.command).toBe('toggle-overview')
    expect(resolveShortcut(key('g', 'KeyG', { ctrlKey: true, metaKey: true }), sketch)?.command).toBe('sketch-grid-settings')
    expect(resolveShortcut(key('l', 'KeyL', { ctrlKey: true, metaKey: true }), sketch)?.command).toBe('sketch-layout-settings')
    const doc = blank('View chords'), editor = new Editor(doc)
    editors.push(editor)
    const opened: SketchGridDialog[] = []
    const unbind = bindSketchGridDialog(editor, request => { opened.push(request) })
    await dispatchEditorCommand(editor, 'sketch-grid-settings')
    expect(opened).toHaveLength(1)
    expect(opened[0]?.kind).toBe('square')
    expect(opened[0]?.target.id).toBe(doc.pages[0].id)
    opened.length = 0
    unbind()
    await dispatchEditorCommand(editor, 'sketch-grid-settings')
    expect(opened).toHaveLength(0)
    await dispatchEditorCommand(editor, 'toggle-overview')
    expect(editor.state.showOverview).toBe(true)
    await dispatchEditorCommand(editor, 'toggle-rulers')
    expect(editor.state.rulers).toBe(true)
    await dispatchEditorCommand(editor, 'toggle-grid')
    expect(editor.state.grid).toBe(true)
  })

  test('grid sheet parameters are bounded, persisted in memory and restored to Sketch defaults', () => {
    expect(canvasGridSettings()).toEqual(DEFAULT_CANVAS_GRID_SETTINGS)
    updateCanvasGridSettings({ blockSize: 24, thickEvery: 4, light: '#112233', dark: '#445566' })
    expect(canvasGridSettings()).toEqual({ blockSize: 24, thickEvery: 4, light: '#112233', dark: '#445566' })
    updateCanvasGridSettings({ blockSize: -5, thickEvery: 0, light: 'not-a-color' })
    expect(canvasGridSettings()).toEqual({ blockSize: 24, thickEvery: 4, light: '#112233', dark: '#445566' })
    updateCanvasGridSettings(DEFAULT_CANVAS_GRID_SETTINGS)
    expect(canvasGridSettings()).toEqual(DEFAULT_CANVAS_GRID_SETTINGS)
  })
})

describe('Sketch command bar rows (#2203, #2204, #2207)', () => {
  test('typography, canvas and rename commands list Sketch chord badges and fail closed', () => {
    const { editor, layer } = textFixture()
    editor.select([layer.id])
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const entries = commandSearchEntries(editor, sketch, 'zh-CN')
    const row = (command: string) => entries.find(entry => entry.id === command)
    expect(row('increase-font-size')?.shortcut).toBe('⌥⌘=')
    expect(row('decrease-font-size')?.shortcut).toBe('⌥⌘-')
    expect(row('decrease-letter-spacing')?.shortcut).toBe('⌃⌥T')
    expect(row('increase-letter-spacing')?.shortcut).toBe('⌃⌥L')
    expect(row('text-align-left')?.shortcut).toBe('⌘{')
    expect(row('text-bold')?.shortcut).toBe('⌘B')
    expect(row('text-case-upper')?.label).toBe('全部大写')
    expect(row('text-case-upper')?.disabled).toBe(false)
    expect(row('sketch-grid-settings')?.shortcut).toBe('⌃⌘G')
    expect(row('sketch-layout-settings')?.shortcut).toBe('⌃⌘L')
    expect(row('toggle-overview')?.shortcut).toBe('⌃M')
    expect(row('rename-all')?.label).toBe('全部重命名…')
    expect(row('rename-with-last-format')?.disabled).toBe(true)
  })
})

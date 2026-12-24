import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank } from './model'
import { installDom } from './test-dom'
import { interfacePreference } from './interface-preference'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { resolveShortcut, shortcutBindings, type ShortcutContext } from './shortcut-profiles'
import { endSketchActualSizePreview, sketchActualSizePreviewActive } from './sketch-actual-size-preview'

afterEach(() => {
  interfacePreference.reset()
  vi.unstubAllGlobals()
})

const key = (key: string, code: string) => ({
  key, code, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, repeat: false,
  defaultPrevented: false, isComposing: false, target: null, preventDefault: vi.fn(),
})

test.each(['windows', 'linux', 'mac'] as const)('Sketch UK keyboard keeps a single owner for physical Backquote on %s', platform => {
  const context: ShortcutContext = { platform, profile: 'figma-like', profileExplicit: true,
    keyboardLayout: 'uk-qwerty', uiMode: 'sketch', desktop: true }
  const event = key(platform === 'mac' ? '§' : '`', 'Backquote')
  expect(shortcutBindings(context).filter(b => b.physicalCode === 'Backquote').map(b => b.command)).toEqual(['preview-actual-size'])
  expect(resolveShortcut(event, context)?.command).toBe('preview-actual-size')
  expect(resolveShortcut(event, { ...context, uiMode: 'figma' })?.command).toBe('toggle-ui')
})

test('releasing the remapped preview key restores the previous camera, even after another key is released', async () => {
  const dom = installDom(['window', 'document', 'HTMLElement', 'Element', 'Node', 'KeyboardEvent'])
  const editor = new Editor(blank('Hold to preview'))
  const context: ShortcutContext = { platform: 'mac', profile: 'sketch-like', uiMode: 'sketch' }
  try {
    interfacePreference.set({ shortcutOverrides: { figma: {}, sketch: { 'preview-actual-size': 'Mod+Shift+J' } } })
    const view = { x: 30, y: 40, zoom: 2 }
    editor.setViewFromCommand(view)
    const press = { ...key('J', 'KeyJ'), metaKey: true, shiftKey: true }
    expect(await dispatchEditorShortcut(editor, press, context)).toBe(true)
    expect(editor.state.view.zoom).toBe(1)
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift', code: 'ShiftLeft' }))
    expect(sketchActualSizePreviewActive(editor)).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keyup', { key: 'j', code: 'KeyJ' }))
    expect(sketchActualSizePreviewActive(editor)).toBe(false)
    expect(editor.state.view).toEqual(view)
  } finally {
    endSketchActualSizePreview(editor)
    editor.dispose()
    dom.window.close()
  }
})

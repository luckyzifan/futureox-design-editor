import { expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { effectiveShortcutOverrides, resolveShortcut, shortcutBindings, type ShortcutAction, type ShortcutKey } from './shortcut-profiles'

const windows = { uiMode: 'figma', profile: 'figma-like', platform: 'windows', desktop: true, keyboardLayout: 'us-qwerty' } as const

// Physical events from the Windows Generic layout. These expectations are
// independent of the application's binding table and shortcut formatter.
const punctuation: Record<string, [string, string]> = {
  '/': ['Slash', '?'], ',': ['Comma', '<'], '.': ['Period', '>'], "'": ['Quote', '"'],
  '\\': ['Backslash', '|'], '[': ['BracketLeft', '{'], ']': ['BracketRight', '}'],
  '=': ['Equal', '+'], '-': ['Minus', '_'],
}
function press(chord: string) {
  const parts = chord.split('+')
  const base = parts.pop()!
  const shiftKey = parts.includes('Shift')
  const digit = /^\d$/.test(base)
  const letter = /^[A-Z]$/.test(base)
  const code = punctuation[base]?.[0] ?? (letter ? 'Key' + base : digit ? 'Digit' + base : base)
  const key = shiftKey ? (punctuation[base]?.[1] ?? (digit ? ')!@#$%^&*('[Number(base)] : base)) : letter ? base.toLowerCase() : base
  return { key, code, shiftKey, ctrlKey: parts.includes('Ctrl'), altKey: parts.includes('Alt'), metaKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, target: null, preventDefault() {} } satisfies ShortcutKey & { target: null; preventDefault(): void }
}

const shortcuts: Record<string, ShortcutAction> = {
  'Ctrl+Shift+/': 'open-shortcut-reference', 'Ctrl+K': 'open-command-search', 'Ctrl+\\': 'toggle-ui',
  V: 'set-tool-default', F: 'set-tool-frame', P: 'set-tool-pen', S: 'set-tool-sticky', 'Shift+P': 'set-tool-pencil',
  T: 'set-tool-text', R: 'set-tool-rectangle', O: 'set-tool-ellipse', L: 'set-tool-line', 'Shift+L': 'set-tool-arrow',
  C: 'set-tool-comments', Y: 'set-tool-annotate', I: 'set-tool-eyedropper', 'Ctrl+Alt+Shift+S': 'set-tool-slice',
  'Shift+R': 'toggle-rulers', 'Ctrl+Shift+O': 'toggle-outlines', 'Ctrl+Shift+P': 'toggle-pixel-preview',
  'Shift+G': 'toggle-layout-guides', "Shift+'": 'toggle-pixel-grid',
  'Alt+1': 'show-layers-panel', 'Alt+2': 'show-assets-panel', 'Alt+3': 'show-libraries-panel',
  'Alt+8': 'show-design-panel', 'Alt+9': 'show-prototype-panel',
  'Ctrl+=': 'zoom-in', 'Ctrl+-': 'zoom-out', 'Ctrl+0': 'zoom-100', 'Shift+1': 'zoom-fit', 'Shift+2': 'zoom-selection',
  N: 'zoom-next-frame', 'Shift+N': 'zoom-previous-frame', PageUp: 'previous-page', PageDown: 'next-page',
  Home: 'zoom-previous-frame', End: 'zoom-next-frame',
  'Ctrl+B': 'toggle-text-bold', 'Ctrl+I': 'toggle-text-italic', 'Ctrl+U': 'toggle-text-underline',
  'Ctrl+Shift+U': 'text-create-link', 'Ctrl+Shift+X': 'toggle-text-strikethrough',
  'Ctrl+Shift+7': 'text-numbered-list', 'Ctrl+Shift+8': 'text-bullet-list',
  'Ctrl+Alt+L': 'text-align-left', 'Ctrl+Alt+T': 'text-align-center', 'Ctrl+Alt+R': 'text-align-right', 'Ctrl+Alt+J': 'text-align-justify',
  'Ctrl+Shift+,': 'decrease-font-size', 'Ctrl+Shift+.': 'increase-font-size',
  'Ctrl+Alt+,': 'decrease-font-weight', 'Ctrl+Alt+.': 'increase-font-weight',
  'Alt+,': 'decrease-letter-spacing', 'Alt+.': 'increase-letter-spacing',
  'Alt+Shift+,': 'decrease-line-height', 'Alt+Shift+.': 'increase-line-height',
  'Alt+/': 'remove-fill', 'Shift+/': 'remove-stroke', 'Shift+X': 'swap-fills-and-strokes',
  'Ctrl+Alt+O': 'outline-stroke', 'Alt+Shift+F': 'flatten',
  'Ctrl+A': 'select-all', 'Ctrl+Shift+A': 'select-inverse', '\\': 'select-parent', 'Ctrl+Alt+A': 'select-matching',
  'Ctrl+G': 'group', 'Ctrl+Backspace': 'ungroup', 'Ctrl+Alt+G': 'frame-selection',
  'Ctrl+Shift+H': 'toggle-visibility', 'Ctrl+Shift+L': 'toggle-lock',
  'Ctrl+C': 'copy', 'Ctrl+X': 'cut', 'Ctrl+V': 'paste', 'Ctrl+Shift+R': 'paste-to-replace',
  'Ctrl+Shift+V': 'paste-over-selection', 'Ctrl+D': 'duplicate', 'Ctrl+R': 'rename', 'Ctrl+F': 'open-layer-find',
  'Ctrl+L': 'copy-link', 'Ctrl+Shift+C': 'copy-as-png', 'Ctrl+Alt+C': 'copy-properties', 'Ctrl+Alt+V': 'paste-properties',
  'Shift+H': 'flip-horizontal', 'Shift+V': 'flip-vertical', 'Ctrl+Alt+M': 'mask-selection', 'Ctrl+Shift+K': 'place-image',
  'Ctrl+]': 'bring-forward', 'Ctrl+[': 'send-backward', ']': 'bring-to-front', '[': 'send-to-back',
  'Alt+A': 'align-left', 'Alt+D': 'align-right', 'Alt+W': 'align-top', 'Alt+S': 'align-bottom',
  'Alt+H': 'align-horizontal-center', 'Alt+V': 'align-vertical-center',
  'Alt+Shift+H': 'distribute-horizontal', 'Alt+Shift+V': 'distribute-vertical', 'Ctrl+Alt+Shift+T': 'tidy-selection',
  'Shift+A': 'auto-layout', 'Alt+Shift+A': 'remove-auto-layout', 'Ctrl+Alt+Shift+A': 'suggest-auto-layout',
  'Ctrl+Alt+Shift+R': 'fit-frame-content',
  'Ctrl+Alt+K': 'create-component', 'Ctrl+Alt+B': 'detach-instance', 'Ctrl+Shift+S': 'convert-to-slot',
  'Ctrl+Z': 'undo', 'Ctrl+Shift+Z': 'redo', Delete: 'delete',
}

test.each(Object.entries(shortcuts))('Windows Design %s routes to %s', (chord, command) => {
  const event = press(chord)
  expect(resolveShortcut(event, windows)?.command).toBe(command)
  expect(resolveShortcut({ ...event, isComposing: true }, windows)).toBeNull()
  expect(resolveShortcut({ ...event, getModifierState: key => key === 'AltGraph' }, windows)).toBeNull()
})

test('overrides replace every alias, and Print keeps Ctrl+P', () => {
  const overrides = shortcutBindings(windows, effectiveShortcutOverrides(windows, {
    'toggle-pixel-preview': 'Alt+Shift+Q', flatten: 'Alt+Shift+Z',
  }))
  expect(overrides.filter(b => b.command === 'toggle-pixel-preview').map(b => b.combo)).toEqual(['Alt+Shift+Q'])
  expect(overrides.filter(b => b.command === 'flatten').map(b => b.combo)).toEqual(['Alt+Shift+Z'])
  expect(effectiveShortcutOverrides(windows, { flatten: 'Mod+Shift+P' })).not.toHaveProperty('flatten')
  expect(resolveShortcut(press('Ctrl+P'), windows)).toBeNull()
})

test('outline view, pixel preview and annotations never rewrite the selected shape or create undo history', async () => {
  const doc = blank()
  const shape = node('rectangle', 0, 0, 60, 40)
  shape.fills = [paint('#123456')]
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  try {
    editor.select([shape.id])
    const before = editor.state.doc
    await dispatchEditorShortcut(editor, press('Ctrl+Shift+O'), windows)
    expect(editor.state.outlines).toBe(true)
    await dispatchEditorShortcut(editor, press('Ctrl+Shift+P'), windows)
    expect(editor.state.pixelPreview).toBe(1)
    await dispatchEditorShortcut(editor, press('Y'), windows)
    expect(editor.state.tool).toBe('annotate')
    expect(editor.state.doc).toBe(before)
    expect(editor.canUndo).toBe(false)
  } finally { editor.dispose() }
})

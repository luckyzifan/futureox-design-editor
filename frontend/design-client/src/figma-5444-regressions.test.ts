import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { blank, defaultLayout, defaultSizing, node, paint, type DesignNode } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { around, multiply, rotate, worldMatrix } from './geometry'
import { panelRotationDegrees, rememberNodeFlipAxis } from './rotation-field'
import { localClockwiseAfter, snapLocalClockwise } from './canvas-view'
import { resolveShortcut, type ShortcutContext, type ShortcutKey } from './shortcut-profiles'
import { interfacePreference } from './interface-preference'
import { applyInterfaceLayoutShortcut } from './layout-shortcut'
import { resetUiModeRuntime } from './ui-mode-switch-cleanup'
import { multiFrameLocalTransform } from './multi-edit'
import { repeatAfterLocalTransform } from './repeat-transforms'
import { canvasDropFrame } from './canvas-drop'
import { fitEditorCamera } from './editor-commands'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})
function editorFor(doc = blank('Figma 5444')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}
function key(key: string, overrides: Partial<ShortcutKey> = {}) {
  return {
    key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key,
    ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
    repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
  }
}

test('flipped single layer keeps its remembered flip axis past ±90° in live and panel readouts', () => {
  const id = 'flipped-layer'
  const matrix = multiply(around({ x: 0, y: 0 }, rotate(120)), [-1, 0, 0, 1, 0, 0])
  rememberNodeFlipAxis(id, 'h')
  const withoutAxis = panelRotationDegrees(matrix, 'figma')
  const withAxis = panelRotationDegrees(matrix, 'figma', id)
  expect(withoutAxis).toBeCloseTo(-60, 8)
  expect(withAxis).toBeCloseTo(-120, 8)
  expect(panelRotationDegrees(matrix, 'sketch', id)).toBeCloseTo(120, 8)
  expect(localClockwiseAfter([1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0], matrix)).toBeCloseTo(-60, 8)
  expect(localClockwiseAfter([1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0], matrix, id)).toBeCloseTo(120, 8)
  const snapped = snapLocalClockwise([1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0], matrix, { x: 0, y: 0 }, id)
  expect(localClockwiseAfter([1, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0], snapped, id)).toBeCloseTo(120, 8)
  rememberNodeFlipAxis(id, null)
})

test('Shift+H mirrors a Figma horizontal auto layout frame through layout properties and commits one undo step', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Auto layout flip')
  const frame = node('frame', 40, 30, 320, 80)
  frame.layout = { ...defaultLayout(), mode: 'horizontal', padding: [8, 24, 8, 4], justify: 'start', align: 'center' }
  frame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  const first = node('text', 0, 0, 100, 24); first.text = 'First'
  const second = node('rectangle', 0, 0, 80, 40)
  frame.children = [first.id, second.id]
  doc.nodes = { [frame.id]: frame, [first.id]: first, [second.id]: second }
  doc.pages[0].children = [frame.id]
  const editor = editorFor(doc)
  editor.select([frame.id])
  const before = editor.state.doc
  const beforeFirst = worldMatrix(before, first.id)
  await dispatchEditorCommand(editor, 'flip-horizontal')
  const after = editor.state.doc
  expect(after).not.toBe(before)
  expect(editor.canUndo).toBe(true)
  expect(after.nodes[frame.id].layout?.reverseFlow).toBe(true)
  expect(after.nodes[frame.id].layout?.padding).toEqual([8, 4, 8, 24])
  expect(after.nodes[frame.id].layout?.justify).toBe('end')
  expect(after.nodes[frame.id].transform).toEqual([1, 0, 0, 1, 40, 30])
  expect(worldMatrix(after, first.id)[4]).not.toBeCloseTo(beforeFirst[4], 3)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
  expect(editor.canUndo).toBe(false)
})

test('multi-frame local flip updates repeat pivots with the transformed node', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Multi edit repeat')
  const frameA = node('frame', 0, 0, 200, 120)
  const frameB = node('frame', 300, 0, 200, 120)
  const rect = node('rectangle', 20, 20, 60, 40)
  rect.repeat = { count: 3, translation: { x: 30, y: 0 }, rotation: 0, scale: { x: 1, y: 1 }, pivot: { x: 0.25, y: 0.5 } }
  const other = node('rectangle', 20, 20, 60, 40)
  frameA.children = [rect.id]
  frameB.children = [other.id]
  doc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB, [rect.id]: rect, [other.id]: other }
  doc.pages[0].children = [frameA.id, frameB.id]
  const editor = editorFor(doc)
  editor.select([rect.id, other.id])
  expect(multiFrameLocalTransform(editor, [rect.id, other.id], 'flip-horizontal')).toBe(true)
  const after = editor.state.doc.nodes[rect.id]
  const expected = repeatAfterLocalTransform(rect.transform, after.transform, rect.repeat!)
  expect(after.repeat).toEqual(expected)
  editor.undo()
})

test('layout switch cancels an active editor gesture atomically and resets runtime state', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Layout cancel')
  const shape = node('rectangle', 20, 20, 80, 60)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = editorFor(doc)
  editor.select([shape.id])
  editor.begin('drag')
  editor.preview({ [shape.id]: { transform: [1, 0, 0, 1, 45, 55] } })
  expect(editor.interactionActive).toBe(true)
  const event = { altKey: true, metaKey: true, ctrlKey: false, shiftKey: true, key: 's', code: 'KeyS', repeat: false, preventDefault() {} } as unknown as KeyboardEvent
  // interfaceLayoutFromShortcut accepts Meta or Ctrl + Alt; use Ctrl to stay cross-platform.
  Object.assign(event, { metaKey: false, ctrlKey: true })
  expect(applyInterfaceLayoutShortcut(event, editor)).toBe(false)
  expect(editor.interactionActive).toBe(true)
  Object.assign(event, { key: 'l', code: 'KeyL' })
  expect(applyInterfaceLayoutShortcut(event, editor)).toBe(true)
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toEqual(doc)
  interfacePreference.set({ uiMode: 'figma' })
  editor.begin('drag2')
  editor.preview({ [shape.id]: { transform: [1, 0, 0, 1, 10, 10] } })
  resetUiModeRuntime(editor)
  expect(editor.interactionActive).toBe(false)
  expect(editor.state.doc).toEqual(doc)
})

test('shortcut table routes modifiers, removes Figma Design E/Y leaks, adds Multi-edit variants Q, Dev/Draw switching and non-Mac Figma dimension nudges', () => {
  const design: ShortcutContext = { profile: 'figma-like', platform: 'mac', desktop: true, uiMode: 'figma', figmaDraw: false, figmaDev: false }
  const draw: ShortcutContext = { ...design, figmaDraw: true }
  const dev: ShortcutContext = { ...design, figmaDev: true }
  expect(resolveShortcut(key('q'), design)?.command).toBe('toggle-multi-edit-variants')
  expect(resolveShortcut(key('e'), design)).toBeNull()
  expect(resolveShortcut(key('y'), design)).toBeNull()
  expect(resolveShortcut(key('q'), draw)?.command).toBe('set-tool-vector-lasso')
  expect(resolveShortcut(key('e'), draw)?.command).toBe('set-tool-eraser')
  expect(resolveShortcut(key('b'), draw)?.command).toBe('set-tool-brush')
  expect(resolveShortcut(key('y'), dev)?.command).toBe('set-tool-annotate')
  for (const letter of ['r', 'f', 'o', 'l', 'p', 't', 'k', 'i', 'b', 'q', 'e']) {
    expect(resolveShortcut(key(letter), dev), letter).toBeNull()
  }
  expect(resolveShortcut(key('D', { code: 'KeyD', shiftKey: true }), design)?.command).toBe('toggle-dev-mode')
  expect(resolveShortcut(key('D', { code: 'KeyD', shiftKey: true }), dev)?.command).toBe('toggle-dev-mode')
  expect(resolveShortcut(key('D', { code: 'KeyD', altKey: true, shiftKey: true }), design)?.command).toBe('toggle-figma-draw')
  for (const platform of ['windows', 'linux'] as const) {
    const context: ShortcutContext = { profile: 'figma-like', platform, desktop: true, uiMode: 'figma' }
    expect(resolveShortcut(key('ArrowRight', { code: 'ArrowRight', ctrlKey: true }), context)?.command).toBe('resize-width-increase')
    expect(resolveShortcut(key('ArrowUp', { code: 'ArrowUp', ctrlKey: true, shiftKey: true }), context)?.command).toBe('resize-height-decrease-large')
  }
  // Sketch keeps its modifiers and does not acquire Figma Dev/Draw switching.
  const sketch: ShortcutContext = { profile: 'sketch-like', platform: 'mac', desktop: true, uiMode: 'sketch' }
  expect(resolveShortcut(key('D', { code: 'KeyD', shiftKey: true }), sketch)).toBeNull()
})

test('hidden selected layers still frame with zoom selection while page fit ignores unrelated selection', () => {
  const doc = blank('Hidden fit')
  const visible = node('frame', 0, 0, 900, 700)
  const hidden = node('rectangle', 1400, 900, 200, 100)
  hidden.visible = false
  doc.nodes = { [visible.id]: visible, [hidden.id]: hidden }
  doc.pages[0].children = [visible.id, hidden.id]
  const editor = editorFor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 } })
  editor.select([hidden.id])
  fitEditorCamera(editor, { width: 1000, height: 800 }, true, 'figma')
  const fitted = editor.state.view
  expect(fitted.zoom).not.toBe(1)
  expect(fitted.x + 1500 * fitted.zoom).toBeCloseTo(500, 0)
  expect(fitted.y + 950 * fitted.zoom).toBeCloseTo(400, 0)
  editor.select([visible.id])
  const before = editor.state.view
  fitEditorCamera(editor, { width: 1000, height: 800 }, false, 'figma')
  expect(editor.state.view).not.toEqual(before)
})

test('oversized container drops stay on the page while oversized leaf drops remain allowed in Figma', () => {
  interfacePreference.set({ uiMode: 'figma' })
  const doc = blank('Oversize drop')
  const frame = node('frame', 500, 0, 200, 200)
  frame.clip = true
  frame.fills = [paint('#ffffff')]
  const card = node('frame', 540, 40, 120, 80)
  card.clip = true
  frame.children = [card.id]
  const background = node('group', 20, 20, 400, 320)
  const child = node('rectangle', 0, 0, 400, 320)
  background.children = [child.id]
  const leaf = node('rectangle', 600, 280, 300, 240)
  doc.nodes = { [frame.id]: frame, [card.id]: card, [background.id]: background, [child.id]: child, [leaf.id]: leaf }
  doc.pages[0].children = [frame.id, background.id, leaf.id]
  expect(canvasDropFrame(doc, doc.pages[0].id, [background.id], { x: 600, y: 80 }, false, undefined, { allowOversize: true })).toBeUndefined()
  expect(canvasDropFrame(doc, doc.pages[0].id, [leaf.id], { x: 600, y: 80 }, false, undefined, { allowOversize: true })).toBe(frame.id)
})

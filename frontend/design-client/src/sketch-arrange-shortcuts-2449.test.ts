import { afterEach, describe, expect, test } from 'vitest'
import { canvasContextItems, sketchSelectionCommands } from './canvas-menu-model'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { resolveShortcut, type ShortcutKey } from './shortcut-profiles'

const editors: Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })

type KeyOptions = Partial<Omit<ShortcutKey, 'key' | 'code'>>
const key = (value: string, code: string, overrides: KeyOptions = {}): ShortcutKey => ({
  key: value, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false,
  repeat: false, isComposing: false, defaultPrevented: false, ...overrides,
})
const sketchMac = { profile: 'sketch-like' as const, platform: 'mac' as const, desktop: true, uiMode: 'sketch' as const }
const sketchLinux = { profile: 'sketch-like' as const, platform: 'linux' as const, desktop: true, uiMode: 'sketch' as const }

function fixture() {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const art = node('frame', 0, 0, 320, 260)
  const back = node('rectangle', 16, 16, 208, 190)
  const middle = node('rectangle', 40, 36, 180, 160)
  const front = node('rectangle', 72, 56, 120, 100)
  art.children = [back.id, middle.id, front.id]
  const doc = blank('Arrange shortcuts')
  doc.nodes = { [art.id]: art, [back.id]: back, [middle.id]: middle, [front.id]: front }
  doc.pages[0].children = [art.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, art, back, middle, front }
}

function dispatch(editor: Editor, value: string, code: string, overrides: KeyOptions = {}, context = sketchMac) {
  return dispatchEditorShortcut(editor, {
    ...key(value, code, overrides), target: null, preventDefault() {},
  }, context)
}

describe('Sketch 2026.4.2 layer order chords (#2449)', () => {
  test('Command and Option+Command brackets own layer order; arrows remain dimension chords', () => {
    expect(resolveShortcut(key(']', 'BracketRight', { metaKey: true }), sketchMac)?.command).toBe('bring-forward')
    expect(resolveShortcut(key('[', 'BracketLeft', { metaKey: true }), sketchMac)?.command).toBe('send-backward')
    expect(resolveShortcut(key(']', 'BracketRight', { metaKey: true, altKey: true }), sketchMac)?.command).toBe('bring-to-front')
    expect(resolveShortcut(key('[', 'BracketLeft', { metaKey: true, altKey: true }), sketchMac)?.command).toBe('send-to-back')
    expect(resolveShortcut(key('ArrowUp', 'ArrowUp', { metaKey: true, altKey: true }), sketchMac)).toMatchObject({
      command: 'resize-height-decrease', preserveFrameContents: true,
    })
    expect(resolveShortcut(key('ArrowDown', 'ArrowDown', { metaKey: true, altKey: true }), sketchMac)).toMatchObject({
      command: 'resize-height-increase', preserveFrameContents: true,
    })
    expect(resolveShortcut(key('ArrowLeft', 'ArrowLeft', { metaKey: true, altKey: true }), sketchMac)).toMatchObject({
      command: 'resize-width-decrease', preserveFrameContents: true,
    })
    expect(resolveShortcut(key('ArrowRight', 'ArrowRight', { metaKey: true, altKey: true }), sketchMac)).toMatchObject({
      command: 'resize-width-increase', preserveFrameContents: true,
    })
    // Non-Mac Sketch keeps the bracket chords the native Arrange menu shows,
    // leaving Ctrl+Alt+Shift+Up for Move to Parent.
    expect(resolveShortcut(key(']', 'BracketRight', { ctrlKey: true }), sketchLinux)?.command).toBe('bring-forward')
    expect(resolveShortcut(key(']', 'BracketRight', { ctrlKey: true, altKey: true }), sketchLinux)?.command).toBe('bring-to-front')
    expect(resolveShortcut(key('ArrowUp', 'ArrowUp', { ctrlKey: true, altKey: true }), sketchLinux)).toBeNull()
    expect(resolveShortcut(key('ArrowUp', 'ArrowUp', { ctrlKey: true, altKey: true, shiftKey: true }), sketchLinux)?.command).toBe('sketch-move-up')
  })

  test('one step and absolute moves leave geometry unchanged and undo once', async () => {
    const { editor, art, back, middle, front } = fixture()
    editor.select([middle.id])
    const before = editor.state.doc
    await dispatch(editor, ']', 'BracketRight', { metaKey: true })
    expect(editor.state.doc.nodes[art.id].children).toEqual([back.id, front.id, middle.id])
    expect(new Map(editor.state.doc.nodes[art.id].children.map(id => [id, editor.state.doc.nodes[id].transform])))
      .toEqual(new Map([back, middle, front].map(item => [item.id, item.transform])))
    editor.undo()
    expect(editor.state.doc).toEqual(before)
    expect(editor.canUndo).toBe(false)

    editor.select([middle.id])
    await dispatch(editor, '[', 'BracketLeft', { metaKey: true })
    expect(editor.state.doc.nodes[art.id].children).toEqual([middle.id, back.id, front.id])
    editor.undo()
    expect(editor.state.doc).toEqual(before)

    editor.select([middle.id])
    await dispatch(editor, ']', 'BracketRight', { metaKey: true, altKey: true })
    expect(editor.state.doc.nodes[art.id].children).toEqual([back.id, front.id, middle.id])
    expect(editor.state.selection).toEqual([middle.id])
    editor.undo()
    expect(editor.state.doc.nodes[art.id].children).toEqual([back.id, middle.id, front.id])

    editor.select([middle.id])
    await dispatch(editor, '[', 'BracketLeft', { metaKey: true, altKey: true })
    expect(editor.state.doc.nodes[art.id].children).toEqual([middle.id, back.id, front.id])
    editor.undo()
    expect(editor.state.doc.nodes[art.id].children).toEqual([back.id, middle.id, front.id])
    expect(editor.state.doc.nodes[art.id]).toEqual(before.nodes[art.id])
  })

  test('top and bottom rows disable at the relative ends in the Sketch context menu', () => {
    const { editor, back, middle, front } = fixture()
    editor.select([back.id])
    expect(sketchSelectionCommands(editor)).toMatchObject({ canBringForward: true, canSendBackward: false })
    let rows = canvasContextItems(editor, sketchMac, 'sketch')
    expect(rows.find(row => row.command === 'send-backward')?.disabled).toBe(true)
    expect(rows.find(row => row.command === 'send-to-back')?.disabled).toBe(true)
    expect(rows.find(row => row.command === 'bring-forward')?.shortcut).toBe('⌘]')
    expect(rows.find(row => row.command === 'bring-to-front')?.shortcut).toBe('⌥⌘]')

    editor.select([front.id])
    expect(sketchSelectionCommands(editor)).toMatchObject({ canBringForward: false, canSendBackward: true })
    rows = canvasContextItems(editor, sketchMac, 'sketch')
    expect(rows.find(row => row.command === 'bring-forward')?.disabled).toBe(true)
    expect(rows.find(row => row.command === 'bring-to-front')?.disabled).toBe(true)

    editor.select([middle.id])
    expect(sketchSelectionCommands(editor)).toMatchObject({ canBringForward: true, canSendBackward: true })
  })

  test('Option+Command arrows resize against the pinned edge instead of reordering', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
    const art = node('frame', 0, 0, 280, 260)
    const panel = node('rectangle', 72, 70, 208, 190)
    panel.constraints = { horizontal: 'end', vertical: 'end', referenceWidth: 280, referenceHeight: 260 }
    art.children = [panel.id]
    const doc = blank('Fixed edge')
    doc.nodes = { [art.id]: art, [panel.id]: panel }
    doc.pages[0].children = [art.id]
    const editor = new Editor(doc)
    editors.push(editor)
    editor.select([panel.id])
    const before = editor.state.doc
    const order = [...before.nodes[art.id].children]

    await dispatch(editor, 'ArrowUp', 'ArrowUp', { metaKey: true, altKey: true })
    expect(editor.state.doc.nodes[panel.id]).toMatchObject({ transform: [1, 0, 0, 1, 72, 71], width: 208, height: 189 })
    expect(editor.state.doc.nodes[art.id].children).toEqual(order)
    expect(editor.state.selection).toEqual([panel.id])
    editor.undo()
    expect(editor.state.doc).toEqual(before)

    await dispatch(editor, 'ArrowDown', 'ArrowDown', { metaKey: true, altKey: true })
    expect(editor.state.doc.nodes[panel.id]).toMatchObject({ transform: [1, 0, 0, 1, 72, 69], width: 208, height: 191 })
    expect(editor.state.doc.nodes[art.id].children).toEqual(order)
    editor.undo()

    await dispatch(editor, 'ArrowLeft', 'ArrowLeft', { metaKey: true, altKey: true })
    expect(editor.state.doc.nodes[panel.id]).toMatchObject({ transform: [1, 0, 0, 1, 73, 70], width: 207, height: 190 })
    expect(editor.state.doc.nodes[art.id].children).toEqual(order)
    editor.undo()
    expect(editor.state.doc).toEqual(before)
  })

  test('a parent container keeps its own sibling order while a child moves inside', async () => {
    const { editor, art, back, middle, front } = fixture()
    const canvasSibling = node('frame', 400, 0, 120, 90)
    editor.change('Add canvas sibling', doc => {
      doc.nodes[canvasSibling.id] = canvasSibling
      doc.pages[0].children.push(canvasSibling.id)
    })
    editor.select([middle.id])
    const pageBefore = [...editor.state.doc.pages[0].children]
    await dispatch(editor, ']', 'BracketRight', { metaKey: true })
    expect(editor.state.doc.pages[0].children).toEqual(pageBefore)
    expect(editor.state.doc.nodes[art.id].children).toEqual([back.id, front.id, middle.id])
    editor.undo()
    expect(editor.state.doc.pages[0].children).toEqual(pageBefore)
  })
})
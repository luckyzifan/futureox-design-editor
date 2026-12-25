import { afterEach, expect, test, vi } from 'vitest'
import * as clipboardExport from './clipboard-export'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
})

test('#4039 pasting a copied top-level Sketch rectangle inserts only its copy', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const frame = node('frame', 400, 40, 500, 400); frame.name = '117'
  const boardChild = node('rectangle', 20, 20, 40, 40); frame.children = [boardChild.id]
  const rect = node('rectangle', 100, 100, 80, 60); rect.name = '矩形'
  const backup = node('rectangle', 200, 100, 80, 60); backup.name = '矩形备份'
  const group = node('group', 10, 10, 60, 60); group.name = '编组'
  const groupChild = node('rectangle', 0, 0, 20, 20); group.children = [groupChild.id]
  const doc = blank('117')
  doc.nodes = Object.fromEntries([frame, boardChild, rect, backup, group, groupChild].map(n => [n.id, n]))
  doc.pages[0].children = [rect.id, backup.id, group.id, frame.id]
  const editor = new Editor(doc); editors.push(editor)
  editor.select([backup.id])
  editor.copy()
  editor.pasteToSelection(false)
  const page = editor.state.doc.pages[0]
  expect(editor.state.message).toBe('粘贴图层')
  expect(page.children).toHaveLength(5)
  expect(page.children.filter(id => editor.state.doc.nodes[id].kind === 'group')).toEqual([group.id])
  const pastedId = editor.state.selection[0]
  expect(pastedId).not.toBe(backup.id)
  const pasted = editor.state.doc.nodes[pastedId]
  expect(pasted).toMatchObject({ kind: 'rectangle', name: '矩形备份', locked: false })
  expect(editor.state.doc.nodes[backup.id]).toMatchObject({ transform: backup.transform, locked: false })
  expect(editor.state.doc.nodes[frame.id].children).toEqual(frame.children)
  expect(editor.state.doc.nodes[group.id].children).toEqual(group.children)
})

test('#4039 a locked unrelated group never wraps the page during paste', () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const frame = node('frame', 400, 40, 500, 400); frame.name = '117'
  const group = node('group', 10, 10, 60, 60); group.locked = true
  const child = node('rectangle', 0, 0, 20, 20); group.children = [child.id]
  const backup = node('rectangle', 200, 100, 80, 60); backup.name = '矩形备份'
  const doc = blank('117')
  doc.nodes = { [frame.id]: frame, [group.id]: group, [child.id]: child, [backup.id]: backup }
  doc.pages[0].children = [backup.id, group.id, frame.id]
  const editor = new Editor(doc); editors.push(editor)
  editor.select([backup.id])
  editor.copy()
  editor.pasteToSelection(false)
  expect(editor.state.doc.pages[0].children).toHaveLength(4)
  expect(editor.state.doc.pages[0].children.filter(id => editor.state.doc.nodes[id].kind === 'group')).toEqual([group.id])
  expect(editor.state.doc.nodes[group.id].locked).toBe(true)
  expect(editor.state.doc.nodes[group.id].children).toEqual([child.id])
  expect(editor.state.doc.nodes[backup.id].locked).toBe(false)
})

test('#4039 Sketch copy still updates OS clipboard when selection changes during async render, while cut commits immediately', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const frame = node('frame', 400, 40, 500, 400); frame.name = '117'
  const backup = node('rectangle', 200, 100, 80, 60); backup.name = '矩形备份'
  const other = node('rectangle', 20, 20, 40, 40); other.name = '矩形'
  const doc = blank('117')
  doc.nodes = { [frame.id]: frame, [backup.id]: backup, [other.id]: other }
  doc.pages[0].children = [other.id, backup.id, frame.id]
  const editor = new Editor(doc); editors.push(editor)

  let stored: { forma?: string; text?: string; svg?: string; image?: string } = {
    text: 'stale-previous-clipboard',
  }
  const prevWindow = (globalThis as Record<string, unknown>).window
  const fakeWindow = {
    coreDesktop: {
      version: 1,
      clipboard: {
        write: async (payload: typeof stored) => { stored = { ...payload }; return { status: 'ok' as const } },
        read: async () => ({ status: 'ok' as const, ...stored }),
      },
    },
  }
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true })

  let releaseRender!: () => void
  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations').mockImplementation(
    (_doc, _page, selection) => new Promise(resolve => {
      // Must receive the snapshotted selection taken before await.
      expect(selection).toEqual([backup.id])
      releaseRender = () => resolve({ svg: '<svg/>' })
    }),
  )
  try {
    editor.select([backup.id])
    const copyPromise = dispatchEditorCommand(editor, 'copy', {})
    // Yield until renderSketchClipboardRepresentations has been invoked, then change selection mid-copy.
    await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1))
    editor.select([other.id])
    releaseRender()
    // Copy must NOT notify selection-changed-during-copy and MUST write backup's forma packet.
    await copyPromise
    expect(editor.state.message).not.toContain('复制期间选择已变化')
    expect(stored.forma).toBeTruthy()
    expect(stored.text).toBe('矩形备份')

    // Subsequent paste inserts a copy of the duplicated rectangle, never stale OS clipboard contents.
    await dispatchEditorCommand(editor, 'paste', {})
    const copies = editor.state.doc.pages[0].children
      .map(id => editor.state.doc.nodes[id])
      .filter(n => n.name === '矩形备份')
    expect(copies).toHaveLength(2)

    // Cut removes the original immediately instead of waiting for optional
    // cross-app SVG/PNG rendering; a later render completion cannot revive it.
    editor.select([backup.id])
    const cutVersion = editor.state.version
    await dispatchEditorCommand(editor, 'cut', {})
    expect(editor.state.version).toBe(cutVersion + 1)
    expect(editor.state.doc.nodes[backup.id]).toBeUndefined()
    expect(editor.state.message).toBe('删除图层')
    expect(stored.forma).toBeTruthy()
    await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(2))
    editor.select([other.id])
    releaseRender()
    await Promise.resolve()
    expect(editor.state.doc.nodes[backup.id]).toBeUndefined()
    expect(editor.state.doc.nodes[other.id]).toBeTruthy()
  } finally {
    renderSpy.mockRestore()
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window
    else Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true, writable: true })
  }
})

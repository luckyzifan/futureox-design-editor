import { afterEach, expect, test, vi } from 'vitest'
import * as clipboardExport from './clipboard-export'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { allParents } from './geometry'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { installTestGlobals } from './test-dom'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  interfacePreference.reset()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function fakeClipboard() {
  const writes: Array<Record<string, unknown>> = []
  let stored: Record<string, unknown> = {}
  const clipboard = {
    write: async (payload: Record<string, unknown>) => {
      stored = { ...payload }
      writes.push(stored)
      return { status: 'ok' as const }
    },
    read: async () => ({ status: 'ok' as const, ...stored }),
  }
  installTestGlobals({ window: { coreDesktop: { version: 1, clipboard } } })
  return {
    writes,
    clipboard,
    get stored() { return stored },
    set stored(next: Record<string, unknown>) { stored = next },
  }
}

test('#5491 copy renders only the copied subgraph for cross-app SVG/PNG without dropping representations', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const clip = fakeClipboard()
  const doc = blank('Large Sketch document')
  const selected = node('frame', 40, 50, 120, 90)
  selected.name = 'Print icon'
  const child = node('rectangle', 8, 8, 16, 16)
  selected.children = [child.id]
  doc.nodes = { [selected.id]: selected, [child.id]: child }
  doc.pages[0].children = [selected.id]
  // Simulate a huge source document; only the copied subgraph may be rendered.
  for (let i = 0; i < 1200; i++) {
    const extra = node('rectangle', 500 + i, 500, 10, 10)
    doc.nodes[extra.id] = extra
    doc.pages[0].children.push(extra.id)
  }
  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations')
    .mockResolvedValue({ svg: '<svg/>', image: 'data:image/png;base64,AA==' })
  const editor = editorFor(doc)
  editor.select([selected.id])

  await dispatchEditorCommand(editor, 'copy')
  expect(renderSpy).toHaveBeenCalledTimes(1)
  const [representationDoc, , representationSelection] = renderSpy.mock.calls[0]
  expect(Object.keys(representationDoc.nodes).sort()).toEqual([selected.id, child.id].sort())
  expect(representationDoc.name).toBe('Large Sketch document')
  expect([...representationSelection].sort()).toEqual([selected.id].sort())
  expect(clip.writes).toHaveLength(1)
  expect(typeof clip.writes[0].forma).toBe('string')
  expect(clip.writes[0]).toMatchObject({
    text: 'Print icon',
    svg: '<svg/>',
    image: 'data:image/png;base64,AA==',
  })

  await dispatchEditorCommand(editor, 'paste')
  const pastedId = editor.state.selection[0]
  expect(pastedId).not.toBe(selected.id)
  expect(editor.state.doc.nodes[pastedId].name).toBe('Print icon')
  expect(allParents(editor.state.doc).get(pastedId)).toBe(doc.pages[0].id)
  editor.undo()
  expect(editor.state.doc.nodes[pastedId]).toBeUndefined()
  expect(editor.state.version).toBe(2)
})

test('#5503 a throwing early subscriber cannot leave layers/canvas subscribers on the pre-paste snapshot', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  fakeClipboard()
  const doc = blank('117')
  const frame = node('frame', 0, 0, 1920, 1080)
  frame.name = '117'
  const text = node('text', 771, 714, 147, 21)
  text.name = 'Turnover:144,400.00'
  text.text = 'Turnover:144,400.00'
  frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  const reported: unknown[] = []
  installTestGlobals({ reportError: (error: unknown) => { reported.push(error) } })
  const editor = editorFor(doc)
  editor.select([text.id])
  editor.copy()
  const failure = new Error('pre-existing subscriber failure')
  const committedVersion = editor.state.version
  editor.subscribe(() => {
    if (editor.state.version !== committedVersion) throw failure
  })
  const observed: Array<{ version: number; nodes: number; selection: string[] }> = []
  editor.subscribe(() => {
    observed.push({
      version: editor.state.version,
      nodes: Object.keys(editor.state.doc.nodes).length,
      selection: [...editor.state.selection],
    })
  })

  editor.pasteToSelection()
  expect(reported).toEqual([])
  expect(observed.at(-1)).toMatchObject({ version: 1, nodes: 3 })
  expect(observed.at(-1)!.selection).toHaveLength(1)
  expect(observed.at(-1)!.selection[0]).not.toBe(text.id)
  const pastedId = observed.at(-1)!.selection[0]
  expect(editor.panelSnapshot().doc.nodes[pastedId]?.name).toBe('Turnover:144,400.00')
  expect(editor.panelSnapshot().doc).toBe(editor.state.doc)
  await Promise.resolve()
  expect(reported).toEqual([failure])
})

test('#5499 drag, undo drag, copy, paste, undo removes the pasted rectangle from document and panels', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  fakeClipboard()
  const doc = blank('117')
  const frame = node('frame', 0, 0, 1920, 1080)
  frame.name = '117'
  const rect = node('rectangle', 0, 0, 561, 80)
  rect.name = '矩形 21'
  frame.children = [rect.id]
  doc.nodes = { [frame.id]: frame, [rect.id]: rect }
  doc.pages[0].children = [frame.id]
  vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations')
    .mockResolvedValue({ svg: '<svg/>' })
  const editor = editorFor(doc)
  const before = editor.state.doc
  editor.select([rect.id])
  editor.begin('移动图层')
  editor.preview({ [rect.id]: { transform: [1, 0, 0, 1, 58.5, 44] } })
  expect(editor.commit()?.status).toBe('committed')
  expect(editor.state.version).toBe(1)
  await dispatchEditorCommand(editor, 'undo')
  expect(editor.state.version).toBe(2)
  expect(editor.state.doc.nodes[rect.id].transform.slice(4)).toEqual([0, 0])

  await dispatchEditorCommand(editor, 'copy')
  await dispatchEditorCommand(editor, 'paste')
  expect(Object.values(editor.state.doc.nodes).filter(n => n.name === '矩形 21')).toHaveLength(2)
  expect(editor.state.version).toBe(3)
  expect(editor.undoLabel).toBe('粘贴到选中容器')

  await dispatchEditorCommand(editor, 'undo')
  expect(editor.state.version).toBe(4)
  expect(Object.values(editor.state.doc.nodes).filter(n => n.name === '矩形 21')).toHaveLength(1)
  expect(editor.state.doc.nodes[rect.id].transform.slice(4)).toEqual([0, 0])
  expect(editor.state.selection).toEqual([rect.id])
  expect(editor.panelSnapshot().doc).toBe(editor.state.doc)
  expect(editor.panelSnapshot().selection).toEqual([rect.id])
  expect(editor.state.message).toBe('撤销：粘贴到选中容器')
  expect(editor.canUndo).toBe(false)
  expect(editor.state.doc).toEqual(before)
  expect(allParents(editor.state.doc).get(rect.id)).toBe(frame.id)
})

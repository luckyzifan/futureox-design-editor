import { afterEach, expect, test, vi } from 'vitest'
import * as clipboardExport from './clipboard-export'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { allParents } from './geometry'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
  delete (globalThis as { window?: unknown }).window
})
function setWindow(value: unknown) {
  Object.defineProperty(globalThis, 'window', { value, configurable: true, writable: true })
}

function printIconDocument() {
  const doc = blank('01有料素材')
  const frame = node('frame', 0, 0, 400, 300)
  frame.name = 'Products'
  const print = node('group', 40, 50, 40, 40)
  print.name = 'Print'
  const icon = node('group', 12, 12, 16, 16)
  icon.name = 'Print icon'
  const pathA = node('vector', 0, 0, 6, 6), pathB = node('vector', 5, 5, 6, 6), body = node('rectangle', 2, 8, 12, 8)
  pathA.name = 'Path'; pathB.name = 'Path'; body.name = 'Rectangle'
  icon.children = [pathA.id, pathB.id, body.id]
  print.children = [icon.id]
  frame.children = [print.id]
  doc.nodes = Object.fromEntries([frame, print, icon, pathA, pathB, body].map(item => [item.id, item]))
  doc.pages[0].children = [frame.id]
  return { doc, frame, print, icon }
}

test('#5487/#5475/#5505 paste uses the completed internal packet while cross-app SVG/PNG rendering and the OS write are still pending', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc, print, icon } = printIconDocument()
  const editor = new Editor(doc); editors.push(editor)
  let writeCalls = 0, stored: Record<string, unknown> = {}
  let resolveWrite: (() => void) | undefined
  setWindow({ coreDesktop: { version: 1, clipboard: {
    write: async (value: Record<string, unknown>) => {
      writeCalls++; stored = value
      await new Promise<void>(resolve => { resolveWrite = resolve })
      return { status: 'ok' as const }
    },
    read: async () => ({ status: 'ok' as const, ...stored }),
  } } })
  let releaseRender: (() => void) | undefined
  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations').mockImplementation(
    () => new Promise(resolve => { releaseRender = () => resolve({ svg: '<svg/>' }) }),
  )
  editor.select([icon.id])
  const copying = dispatchEditorCommand(editor, 'copy')
  await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1))
  expect(writeCalls).toBe(0)

  const versionBefore = editor.state.version
  await dispatchEditorCommand(editor, 'paste')
  expect(editor.state.version).toBe(versionBefore + 1)
  const firstCopy = editor.state.selection[0]
  expect(firstCopy).not.toBe(icon.id)
  expect(allParents(editor.state.doc).get(firstCopy)).toBe(print.id)
  expect(editor.state.doc.nodes[firstCopy].children.map(id => editor.state.doc.nodes[id].name))
    .toEqual(['Path', 'Path', 'Rectangle'])

  // A second paste while the first copy's cross-app representations are still
  // pending keeps a sibling under Print instead of nesting another icon (#5475).
  await dispatchEditorCommand(editor, 'paste')
  const secondCopy = editor.state.selection[0]
  expect(secondCopy).not.toBe(firstCopy)
  expect(allParents(editor.state.doc).get(secondCopy)).toBe(print.id)
  expect(editor.state.doc.nodes[print.id].children).toEqual([icon.id, firstCopy, secondCopy])
  for (const id of [firstCopy, secondCopy]) {
    const children = editor.state.doc.nodes[id].children.map(child => editor.state.doc.nodes[child].name)
    expect(children).toEqual(['Path', 'Path', 'Rectangle'])
  }

  releaseRender?.()
  await vi.waitFor(() => expect(writeCalls).toBe(1))
  expect(stored.forma).toBeTruthy()
  expect(stored.svg).toBe('<svg/>')
  resolveWrite?.()
  await copying
})

test('a paste during a slow copy ignores older OS clipboard text', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const { doc, print, icon } = printIconDocument()
  const second = node('rectangle', 80, 90, 20, 20); second.name = 'Second'
  doc.nodes[second.id] = second; doc.nodes[print.id].children.push(second.id)
  const editor = new Editor(doc); editors.push(editor)
  let stored: Record<string, unknown> = { text: 'old clipboard' }
  setWindow({ coreDesktop: { version: 1, clipboard: {
    write: async (value: Record<string, unknown>) => { stored = value; return { status: 'ok' as const } },
    read: async () => ({ status: 'ok' as const, ...stored }),
  } } })
  let releaseRender: (() => void) | undefined
  vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations').mockImplementation(
    () => new Promise(resolve => { releaseRender = () => resolve({}) }),
  )
  editor.select([icon.id])
  const copying = dispatchEditorCommand(editor, 'copy')
  await vi.waitFor(() => expect(releaseRender).toBeTypeOf('function'))
  editor.select([second.id])
  await dispatchEditorCommand(editor, 'paste')
  const pasted = editor.state.doc.nodes[editor.state.selection[0]]
  expect(pasted.name).toBe('Print icon')
  expect(allParents(editor.state.doc).get(pasted.id)).toBe(print.id)
  expect(editor.state.doc.nodes[pasted.id].children.map(id => editor.state.doc.nodes[id].name))
    .toEqual(['Path', 'Path', 'Rectangle'])
  releaseRender?.()
  await copying
})

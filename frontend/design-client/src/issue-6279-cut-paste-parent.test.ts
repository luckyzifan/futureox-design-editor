// #6279: Figma layout cut must remove immediately, keep the OS clipboard write
// atomic, and paste back into the cut layer's original parent.
import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import * as clipboardExport from './clipboard-export'
import { parseDocumentJson } from './document-compact-json'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { allParents } from './geometry'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, node, validateDocument } from './model'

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
function fixture() {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('117')
  const group = node('group', 1120, 152, 238, 118)
  group.name = '组合 51'
  const vector = node('vector', 0, 118, 10, 10)
  vector.name = '矢量 2'
  const angle = -1.18 * Math.PI / 180
  vector.transform = [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 118]
  const sibling = node('vector', 100, 0, 10, 10)
  sibling.name = '矢量 3'
  group.children = [vector.id, sibling.id]
  doc.nodes[vector.id] = vector
  doc.nodes[sibling.id] = sibling
  doc.nodes[group.id] = group
  doc.pages[0].children = [group.id]
  return { doc, group, vector, sibling }
}
function clipboardWindow(pendingWrite = false) {
  let stored: Record<string, unknown> = {}
  let resolveWrite: (() => void) | undefined
  setWindow({ coreDesktop: { version: 1, clipboard: {
    write: async (value: Record<string, unknown>) => {
      stored = value
      if (pendingWrite) await new Promise<void>(resolve => { resolveWrite = resolve })
      return { status: 'ok' as const }
    },
    read: async () => ({ status: 'ok' as const, ...stored }),
  } } })
  return {
    get stored() { return stored },
    get resolveWrite() { return resolveWrite },
  }
}

test('#6279 real 117 cut immediately removes 矢量 2 and paste restores 组合 51 with copy-paste placement', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const raw = readFileSync(new URL('../../../testing/fixtures/user-regression-20261109/117.sketch', import.meta.url))
  const doc = validateDocument(parseDocumentJson(import_sketch_json(raw)).document)
  const layers = Object.values(doc.nodes)
  const group = layers.find(layer => layer.name === '组合 51')
  expect(group).toBeTruthy()
  const vector = layers.find(layer => layer.name === '矢量 2' && allParents(doc).get(layer.id) === group?.id)
  expect(vector?.id).toBe('0D8C0734-DFAC-4C2B-AC1A-D719D21C6CA5')
  if (!group || !vector) throw new Error('117 fixture layers missing')
  clipboardWindow()
  let releaseRender: (() => void) | undefined
  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations').mockImplementation(
    () => new Promise(resolve => { releaseRender = () => resolve({ svg: '<svg/>' }) }),
  )
  const editor = new Editor(doc); editors.push(editor)

  // Reference placement from the normal same-document copy/paste path.
  editor.select([vector.id])
  editor.copy()
  editor.pasteToSelection()
  const reference = editor.state.selection[0]
  const expectedTransform = [...editor.state.doc.nodes[reference].transform]
  editor.undo()
  expect(editor.state.doc.nodes[vector.id]).toBeTruthy()

  editor.select([vector.id])
  const version = editor.state.version
  await dispatchEditorCommand(editor, 'cut')
  expect(editor.state.doc.nodes[vector.id]).toBeUndefined()
  expect(editor.state.doc.nodes[group.id]).toBeTruthy()
  expect(editor.state.version).toBe(version + 1)
  expect(editor.state.message).toBe('删除图层')
  expect(renderSpy).not.toHaveBeenCalled()

  await dispatchEditorCommand(editor, 'paste')
  const pasted = editor.state.selection[0]
  expect(pasted).not.toBe(vector.id)
  expect(allParents(editor.state.doc).get(pasted)).toBe(group.id)
  const pastedNode = editor.state.doc.nodes[pasted]
  expect(pastedNode.width).toBe(vector.width)
  expect(pastedNode.height).toBe(vector.height)
  expect(pastedNode.transform.slice(0, 4)).toEqual(expectedTransform.slice(0, 4))
  for (let i = 4; i < 6; i++) expect(pastedNode.transform[i]).toBeCloseTo(expectedTransform[i], 6)
  expect(editor.state.message).toBe('粘贴到选中容器')
  await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1))
  releaseRender?.()
})

test('#6279 cut of the only group child removes immediately and paste returns to that group', async () => {
  const { doc, group, vector, sibling } = fixture()
  group.children = [vector.id]
  delete doc.nodes[sibling.id]
  clipboardWindow()
  let releaseRender: (() => void) | undefined
  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations').mockImplementation(
    () => new Promise(resolve => { releaseRender = () => resolve({ svg: '<svg/>' }) }),
  )
  const editor = new Editor(doc); editors.push(editor)
  editor.select([vector.id])
  editor.copy()
  editor.pasteToSelection()
  const expected = [...editor.state.doc.nodes[editor.state.selection[0]].transform]
  editor.undo()
  editor.select([vector.id])
  await dispatchEditorCommand(editor, 'cut')
  expect(editor.state.message).toBe('删除图层')
  expect(editor.state.doc.nodes[vector.id]).toBeUndefined()
  expect(editor.state.doc.nodes[group.id]).toBeTruthy()
  expect(renderSpy).not.toHaveBeenCalled()
  await dispatchEditorCommand(editor, 'paste')
  const pasted = editor.state.selection[0]
  expect(allParents(editor.state.doc).get(pasted)).toBe(group.id)
  expect(editor.state.doc.nodes[group.id].children).toContain(pasted)
  expect(editor.state.doc.nodes[pasted].transform[0]).toBeCloseTo(expected[0], 6)
  expect(editor.state.doc.nodes[pasted].transform[1]).toBeCloseTo(expected[1], 6)
  expect(editor.state.doc.nodes[pasted].transform[4]).toBeCloseTo(expected[4], 6)
  expect(editor.state.doc.nodes[pasted].transform[5]).toBeCloseTo(expected[5], 6)
  await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1))
  releaseRender?.()
})

test('#6279 cut waits for OS clipboard success and keeps the original when selection changes mid-write', async () => {
  const { doc, group, vector, sibling } = fixture()
  const clip = clipboardWindow(true)
  const editor = new Editor(doc); editors.push(editor)
  const before = editor.state.doc
  editor.select([vector.id])
  const cutting = dispatchEditorCommand(editor, 'cut')
  await vi.waitFor(() => expect(clip.resolveWrite).toBeTypeOf('function'))
  editor.select([sibling.id])
  clip.resolveWrite?.()
  await cutting
  expect(editor.state.doc).toBe(before)
  expect(editor.state.doc.nodes[vector.id]).toBeTruthy()
  expect(editor.state.doc.nodes[group.id].children).toContain(vector.id)
  expect(editor.state.message).toContain('复制期间选择已变化，原图层已保留')
  expect(editor.canUndo).toBe(false)
})

test('#6279 cut of layers under different parents pastes each back into its own parent', async () => {
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const doc = blank('117')
  const frameA = node('frame', 0, 0, 200, 200), frameB = node('frame', 300, 0, 200, 200)
  const a = node('rectangle', 20, 20, 20, 20), b = node('rectangle', 40, 40, 20, 20)
  a.name = 'A'; b.name = 'B'
  frameA.children = [a.id]; frameB.children = [b.id]
  doc.nodes = { [frameA.id]: frameA, [frameB.id]: frameB, [a.id]: a, [b.id]: b }
  doc.pages[0].children = [frameA.id, frameB.id]
  clipboardWindow()
  const editor = new Editor(doc); editors.push(editor)
  editor.select([a.id, b.id])
  await dispatchEditorCommand(editor, 'cut')
  expect(editor.state.doc.nodes[a.id]).toBeUndefined()
  expect(editor.state.doc.nodes[b.id]).toBeUndefined()
  await dispatchEditorCommand(editor, 'paste')
  const pasted = editor.state.selection
  expect(pasted).toHaveLength(2)
  const parents = allParents(editor.state.doc)
  const parentA = pasted.find(id => parents.get(id) === frameA.id)
  const parentB = pasted.find(id => parents.get(id) === frameB.id)
  expect(parentA).toBeTruthy()
  expect(parentB).toBeTruthy()
  if (!parentA || !parentB) throw new Error('pasted layers missing')
  expect(editor.state.doc.nodes[parentA].name).toBe('A')
  expect(editor.state.doc.nodes[parentB].name).toBe('B')
  expect(editor.state.doc.nodes[parentA].transform[4]).toBeCloseTo(30, 6)
  expect(editor.state.doc.nodes[parentA].transform[5]).toBeCloseTo(30, 6)
  expect(editor.state.doc.nodes[parentB].transform[4]).toBeCloseTo(50, 6)
  expect(editor.state.doc.nodes[parentB].transform[5]).toBeCloseTo(50, 6)
})

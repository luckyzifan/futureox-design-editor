import { afterEach, expect, test, vi } from 'vitest'
import * as clipboardExport from './clipboard-export'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import * as exports from './export'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { installTestGlobals } from './test-dom'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  interfacePreference.reset()
})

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
  return { writes, get stored() { return stored } }
}

function twoRectangleEditor(title: string) {
  const doc = blank(title)
  const first = node('rectangle', 0, 0, 20, 20)
  first.name = 'First'
  const second = node('rectangle', 40, 0, 20, 20)
  second.name = 'Second'
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  const editor = new Editor(doc)
  editors.push(editor)
  return { editor, first, second }
}

test('rapid copy->copy aborts the stale render and only the newest write wins', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const clip = fakeClipboard()
  const { editor, first, second } = twoRectangleEditor('Rapid copy')
  const signals: Array<AbortSignal | undefined> = []
  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations')
    .mockImplementation(async (_doc, _page, _selection, signal) => {
      signals.push(signal)
      if (signals.length === 1) {
        await new Promise<void>(resolve => {
          if (signal?.aborted) resolve()
          else signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return { svg: '<svg-stale/>', image: 'data:image/png;base64,U1RBTEU=' }
      }
      return { svg: '<svg-fresh/>' }
    })
  editor.select([first.id])
  const staleCopy = dispatchEditorCommand(editor, 'copy', {})
  await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1))
  expect(signals[0]?.aborted).toBe(false)
  editor.select([second.id])
  await dispatchEditorCommand(editor, 'copy', {})
  await staleCopy
  expect(signals[0]?.aborted).toBe(true)
  expect(signals[1]?.aborted).toBe(false)
  expect(clip.writes).toHaveLength(1)
  expect(clip.stored).toMatchObject({ text: 'Second', svg: '<svg-fresh/>' })
  expect(clip.stored.image).toBeUndefined()
})

test('fast copy->paste waits for the superseding write instead of the aborted one', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const clip = fakeClipboard()
  const { editor, first, second } = twoRectangleEditor('Fast paste')
  const signals: Array<AbortSignal | undefined> = []
  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations')
    .mockImplementation(async (_doc, _page, selection, signal) => {
      signals.push(signal)
      if (selection[0] === first.id) {
        await new Promise<void>(resolve => {
          if (signal?.aborted) resolve()
          else signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return { svg: '<svg-stale/>' }
      }
      return { svg: '<svg-fresh/>' }
    })
  editor.select([first.id])
  const staleCopy = dispatchEditorCommand(editor, 'copy', {})
  await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1))
  editor.select([second.id])
  const freshCopy = dispatchEditorCommand(editor, 'copy', {})
  const paste = dispatchEditorCommand(editor, 'paste', {})
  await Promise.all([staleCopy, freshCopy, paste])
  expect(signals[0]?.aborted).toBe(true)
  const pastedId = editor.state.selection[0]
  expect(pastedId).not.toBe(second.id)
  expect(editor.state.doc.nodes[pastedId]?.name).toBe('Second')
  expect(clip.writes).toHaveLength(1)
})

test('a superseded copy-as export cannot overwrite a newer clipboard write', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const clip = fakeClipboard()
  const { editor, first, second } = twoRectangleEditor('Copy as race')
  editor.select([first.id])
  let exportSignal: AbortSignal | undefined
  let releaseExport: ((value: unknown) => void) | undefined
  const exportSpy = vi.spyOn(exports, 'exportImage')
  exportSpy.mockImplementation(((doc: unknown, page: string, format: string, _scale: number, _color: unknown, signal?: AbortSignal) => {
    if (format !== 'svg') throw new Error('unexpected export format')
    exportSignal = signal
    return new Promise(resolve => { releaseExport = resolve })
  }) as unknown as typeof exports.exportImage)
  vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations').mockResolvedValue({ svg: '<svg-fresh/>' })

  const staleCopyAs = dispatchEditorCommand(editor, 'copy-as-svg', {})
  await vi.waitFor(() => expect(exportSpy).toHaveBeenCalledTimes(1))
  expect(exportSignal?.aborted).toBe(false)
  editor.select([second.id])
  await dispatchEditorCommand(editor, 'copy', {})
  expect(exportSignal?.aborted).toBe(true)
  expect(clip.writes).toHaveLength(1)
  expect(clip.stored).toMatchObject({ text: 'Second', svg: '<svg-fresh/>' })

  releaseExport?.({ blob: new Blob(['<svg-stale/>'], { type: 'image/svg+xml' }), name: 'stale.svg' })
  await staleCopyAs
  expect(clip.writes).toHaveLength(1)
  expect(clip.stored).toMatchObject({ text: 'Second', svg: '<svg-fresh/>' })
})

test('a slow copy aborted by copy-as-css never overwrites the newer clipboard', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const clip = fakeClipboard()
  const { editor, first } = twoRectangleEditor('Copy vs copy as')
  editor.select([first.id])
  const signals: Array<AbortSignal | undefined> = []
  const renderSpy = vi.spyOn(clipboardExport, 'renderSketchClipboardRepresentations')
    .mockImplementation(async (_doc, _page, _selection, signal) => {
      signals.push(signal)
      await new Promise<void>(resolve => {
        if (signal?.aborted) resolve()
        else signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      return { svg: '<svg-stale/>' }
    })
  const staleCopy = dispatchEditorCommand(editor, 'copy', {})
  await vi.waitFor(() => expect(renderSpy).toHaveBeenCalledTimes(1))
  await dispatchEditorCommand(editor, 'copy-as-css', {})
  await staleCopy
  expect(signals[0]?.aborted).toBe(true)
  expect(clip.writes).toHaveLength(1)
  expect(String(clip.stored.text)).toContain('#')
  expect(clip.stored.text).not.toBe('First')
  expect(clip.stored.svg).toBeUndefined()
})

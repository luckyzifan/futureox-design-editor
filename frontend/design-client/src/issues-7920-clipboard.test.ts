import { afterEach, expect, test, vi } from 'vitest'
import { recordPathTrim, setTextAnimation } from './motion-tracks'
import { createClip } from './animation'
import { cancelClipboardAsset, copySelectionAsset } from './clipboard-export'
import { Editor } from './engine'
import * as assets from './export'
import { interfacePreference } from './interface-preference'
import { blank, node, type DesignDocument } from './model'
import { installTestGlobals } from './test-dom'

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(editor => editor.dispose())
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function fixture(prepare?: (doc: DesignDocument, a: string, b: string) => void) {
  const doc = blank()
  delete doc.colorManagement
  const a = node('rectangle', 0, 0, 100, 60)
  const b = node('rectangle', 30, 40, 20, 25)
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [a.id, b.id]
  prepare?.(doc, a.id, b.id)
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([a.id])
  interfacePreference.set({ locale: 'en' })
  const write = vi.fn(async () => ({ status: 'ok' }))
  installTestGlobals({ window: { coreDesktop: { version: 1, clipboard: { write } } } })
  return { editor, write, notify: vi.spyOn(editor, 'notify') }
}

test('a static selection never copies a different layer’s animation', async () => {
  const { editor, write, notify } = fixture((doc, _a, b) => { doc.animations = [createClip(doc, doc.pages[0].id, [b])] })
  await copySelectionAsset(editor, 'animated-svg')
  expect(write).not.toHaveBeenCalled()
  expect(notify).toHaveBeenCalledWith(expect.stringMatching(/select/i), { key: 'animatedSvgUnavailable' })
})

test.each(['pathTrims', 'textAnimations'])('report a selected %s track that the SMIL encoder would omit', async key => {
  const { editor, write, notify } = fixture((doc, a, b) => {
    const clip = createClip(doc, doc.pages[0].id, [b])
    if (key === 'pathTrims') {
      doc.nodes[a] = { ...node('line', 0, 0, 40, 1), id: a }
      recordPathTrim(doc, clip, a, 'end', 0.5, 500, { kind: 'linear' })
    } else {
      doc.nodes[a] = { ...node('text', 0, 0, 40, 20), id: a, text: 'Text' }
      setTextAnimation(doc, clip, a, [{ property: 'opacity', unit: 'character', amount: 1, durationMs: 200,
        staggerMs: 50, reverse: false, exit: false, easing: { kind: 'linear' } }])
    }
    doc.animations = [createClip(doc, doc.pages[0].id, [b]), clip]
  })
  await copySelectionAsset(editor, 'animated-svg')
  expect(notify.mock.calls.at(-1)?.[0]).toMatch(/SMIL.*(trim|text)/i)
  expect(write).not.toHaveBeenCalled()
})

test('CSS for all layers does not revive a hidden selection', async () => {
  const { editor, write, notify } = fixture((doc, a) => { doc.nodes[a].visible = false })
  await copySelectionAsset(editor, 'css-all')
  expect(write).not.toHaveBeenCalled()
  expect(notify.mock.calls.at(-1)?.[0]).toMatch(/visible/i)
})

test.each(['png', 'svg'] as const)('English %s copy notices and empty selection errors', async format => {
  const { editor, write, notify } = fixture()
  vi.spyOn(assets, 'exportImage').mockResolvedValue({ name: format, blob: new Blob(['asset']) })
  await copySelectionAsset(editor, format)
  expect(write).toHaveBeenCalledOnce()
  expect(notify.mock.calls.at(-1)?.[0]).toMatch(/^Copied /)
  editor.select([])
  await expect(copySelectionAsset(editor, format)).rejects.toThrow(/select/i)
})

test('cancelling the owner interrupts an in-flight PNG byte read even without an external signal', async () => {
  const { editor, write } = fixture()
  const blob = new Blob(['asset'])
  let finish: (data: ArrayBuffer) => void = () => {}
  const reading = vi.spyOn(blob, 'arrayBuffer').mockReturnValue(new Promise<ArrayBuffer>(resolve => { finish = resolve }))
  vi.spyOn(assets, 'exportImage').mockResolvedValue({ name: 'copy.png', blob })
  const outcome = copySelectionAsset(editor, 'png').then(() => 'resolved', error => String(error))
  try {
    await vi.waitFor(() => expect(reading).toHaveBeenCalledOnce())
    cancelClipboardAsset(editor)
    expect(await Promise.race([outcome, new Promise(resolve => setTimeout(() => resolve('timeout'), 150))])).toMatch(/cancel/i)
    expect(write).not.toHaveBeenCalled()
  } finally { finish(new ArrayBuffer(0)) }
})

// Issue #3020: a text layer created with the Sketch text tool stores the
// empty-text hug measurement (0.01) until the canvas edit commits. Scrubbing
// the Sketch inspector font size keeps the canvas session focused, so it used
// to replace the node object underneath the draft; Escape then rejected the
// whole draft, left W 0.01, and the glyphs vanished. The commit must apply the
// fields the draft authored, keep unrelated inspector edits, and let the hug
// layout write the measured advance width.
// Mounted React + real Editor/WASM in jsdom: this proves the document and text
// layout contract only, not Electron pixels or Linux GUI behaviour.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasTextEditor } from './TextEditor'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { kernelTextLayout } from './kernel/picking'
import { blank, defaultSizing, node, type DesignNode, type Matrix } from './model'
import { createShapeSeed, resolveShapeCreation } from './shape-creation'
import { applyWholeTextStyle, setWholeTextFontSize } from './text'

const bootstrapDom = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrapDom.window.close()
let dom: any, mount: HTMLDivElement, root: Root, editor: Editor
const close = vi.fn(), preview = vi.fn()
const matrix: Matrix = [1, 0, 0, 1, 0, 0]

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLTextAreaElement', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'CompositionEvent'])
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  ;(window as any).coreDesktop = { renderDiagnostics: true, renderDiagnosticsDetail: true }
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank('issue 3020'))
  close.mockClear(); preview.mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals()
  interfacePreference.reset()
})
const input = () => mount.querySelector<HTMLTextAreaElement>('textarea')!

/** Commit a text tool click exactly like the Sketch canvas creation path. */
function createPointText() {
  const resolved = resolveShapeCreation(createShapeSeed('text'), {
    anchor: { x: 0, y: 0 }, pointer: { x: 0, y: 0 }, screenDistance: 0,
  })
  expect(resolved.click).toBe(true)
  const created = resolved.node
  // The canvas opens an empty editing surface and discards an untouched layer.
  created.text = ''
  const result = editor.change('创建文字', document => {
    created.sizing = { ...defaultSizing(), ...created.sizing, width: 'hug', height: 'hug' }
    applyWholeTextStyle(created, { wrap: false })
    document.nodes[created.id] = created
    document.pages[0].children.push(created.id)
  }, [created.id])
  expect(result.status).toBe('committed')
  return editor.state.doc.nodes[created.id]
}

async function mountEditor(target: DesignNode) {
  await act(async () => root.render(<CanvasTextEditor
    node={editor.state.doc.nodes[target.id]} document={editor.state.doc} editor={editor}
    matrix={matrix} viewport={{ width: 1000, height: 700 }} onClose={close} onPreview={preview}
    discardIfEmpty newLayer />))
  return input()
}

async function type(area: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, value)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function escape(area: HTMLTextAreaElement) {
  await act(async () => area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
}

function measured(target: DesignNode) {
  const layout = kernelTextLayout(target)
  return { width: layout.width, glyphs: layout.glyphs.length, ink: layout.bounds }
}

test('a new Sketch point text keeps its typed glyphs and measured width when the inspector scrubbed the font size (#3020)', async () => {
  const created = createPointText()
  // The empty layer starts on the text minimum: the hug layout has no advance
  // to measure yet. It must not stay on this sentinel after the first commit.
  expect(created.sizing).toMatchObject({ width: 'hug', height: 'hug' })
  expect(created.text).toBe('')
  expect(created.width).toBe(0.01)
  expect(kernelTextLayout(created).glyphs).toHaveLength(0)

  const area = await mountEditor(created)
  await type(area, 'SKETCH')
  // The draft preview is what the canvas paints while editing, so the glyphs
  // are already visible even though the document still holds the empty layer.
  expect(preview.mock.calls.at(-1)![0].text).toBe('SKETCH')
  expect(kernelTextLayout(preview.mock.calls.at(-1)![0]).glyphs).toHaveLength(6)

  // Sketch's inspector number field scrubs on pointerdown with preventDefault,
  // so the canvas textarea keeps focus and the node changes under the draft.
  await act(async () => editor.updateProperties([created.id], n => setWholeTextFontSize(n, 36), '修改字号'))
  expect(editor.state.doc.nodes[created.id]).not.toBe(created)
  expect(editor.state.doc.nodes[created.id].fontSize).toBe(36)

  await escape(area)
  expect(close).toHaveBeenCalledTimes(1)
  expect(mount.querySelector('[role="alert"]')).toBeNull()

  const committed = editor.state.doc.nodes[created.id]
  expect(committed.text).toBe('SKETCH')
  // The inspector's font size survives the commit.
  expect(committed.fontSize).toBe(36)
  // The hug width is the text advance measured at that size, not 0.01.
  const ink = measured(committed)
  expect(committed.width).toBeGreaterThan(0.01)
  expect(committed.width).toBeCloseTo(ink.width, 10)
  expect(ink.glyphs).toBe(6)
  expect(ink.ink).not.toBeNull()
  expect(ink.ink!.width).toBeGreaterThan(0)
  expect(ink.ink!.height).toBeGreaterThan(0)
  // A fixed copy of the same committed layer renders identically.
  const fixed = { ...committed, width: committed.width, sizing: undefined }
  expect(kernelTextLayout(fixed)).toEqual(kernelTextLayout(committed))
})

test('a new Sketch point text measures its advance on edit end without an external edit (#3020)', async () => {
  const created = createPointText()
  const area = await mountEditor(created)
  await type(area, 'SKETCH')
  await escape(area)
  const committed = editor.state.doc.nodes[created.id]
  const ink = measured(committed)
  expect(committed.text).toBe('SKETCH')
  expect(committed.width).toBeCloseTo(ink.width, 10)
  expect(committed.width).toBeGreaterThan(0.01)
  expect(ink.glyphs).toBe(6)
  expect(ink.ink!.width).toBeGreaterThan(0)
})

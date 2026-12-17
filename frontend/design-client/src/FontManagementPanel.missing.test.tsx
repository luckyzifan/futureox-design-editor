// Real React DOM + Editor/WASM with bundled DejaVuSans.ttf; CPU only.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node } from './model'
import { emptySystem } from './design-system'
import { FontManagementPanel } from './FontManagementPanel'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator']) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  return dom
})
bootstrap.window.close()

const fontBytes = new Uint8Array(readFileSync(new URL('../public/fonts/dejavu/DejaVuSans.ttf', import.meta.url)))
const dejavu = { family: 'DejaVu Sans', data: Buffer.from(fontBytes).toString('base64'), index: 0 }

let dom: any, root: Root, mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://font-test.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Event', 'KeyboardEvent', 'CompositionEvent', 'localStorage']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(e => e.dispose())
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

test('missing font rows render a per-font replacement selector that overrides the default suggestion (#2657)', async () => {
  const doc = blank('Missing font replacement')
  doc.schemaVersion = 4
  doc.fonts = { dejavu }
  const text = node('text', 0, 0, 200, 30)
  text.text = 'Brand Heading'
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  doc.designSystem = emptySystem()
  doc.designSystem.fontSources = { [text.id]: { style: 'MissingBrand-Regular' } }
  const editor = new Editor(doc)
  editor.select([text.id])
  editors.push(editor)

  await act(async () => root.render(<FontManagementPanel editor={editor} />))

  const selector = [...mount.querySelectorAll<HTMLSelectElement>('select')]
    .find(el => el.getAttribute('aria-label') === '替换 MissingBrand-Regular 的字体')
  expect(selector).toBeTruthy()
  act(() => {
    selector!.value = 'dejavu'
    selector!.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  })
  expect(selector!.value).toBe('dejavu')

  const replaceOne = [...mount.querySelectorAll<HTMLButtonElement>('button')]
    .find(b => b.textContent?.trim() === '替换这一项')!
  expect(replaceOne).toBeTruthy()
  await act(async () => { replaceOne.click() })
  await vi.waitFor(() => expect(editor.state.doc.nodes[text.id].textStyle?.fontId).toBe('dejavu'))
})

test('fallback warns about text metrics and counts editable source references without replacing them (#1263)', async () => {
  const doc = blank('Missing metrics')
  doc.schemaVersion = 4
  doc.designSystem = emptySystem()
  doc.designSystem.fontSources = {}
  for (let i = 0; i < 3; i++) {
    const layer = node('text', 0, i * 36, 200, 30)
    layer.text = 'Heading'
    layer.textStyle = { ...defaultTextStyle(), fontId: 'default' }
    layer.locked = i === 2
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
    doc.designSystem.fontSources[layer.id] = { style: 'MissingBrand-Regular' }
  }
  const editor = new Editor(doc)
  editors.push(editor)
  const before = editor.state.doc
  await act(async () => root.render(<FontManagementPanel editor={editor} />))
  expect(mount.textContent).toContain('2 处可编辑引用')
  expect(mount.textContent).toContain('换行和文字边界')
  expect(editor.state.doc).toBe(before)
  expect(editor.canUndo).toBe(false)
})

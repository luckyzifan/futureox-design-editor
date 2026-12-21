// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, defaultTextStyle, node } from './model'
import { SystemFontPicker } from './SystemFontPicker'
import { resourceLimits } from './resource-budget'

let dom: any
let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://system-font-picker.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Node', 'Event', 'localStorage']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editors.splice(0).forEach(editor => editor.dispose())
  dom.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function makeEditor() {
  const doc = blank('Font picker')
  const text = node('text', 0, 0, 160, 40)
  text.text = '繁體中文'
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  const editor = new Editor(doc)
  editor.select([text.id])
  editors.push(editor)
  return { editor, ids: [text.id] }
}

async function settle(check: () => boolean) {
  for (let i = 0; i < 60 && !check(); i += 1) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
  }
  expect(check()).toBe(true)
}

test('SystemFontPicker displays skippedTooLarge alongside truncated and skippedCollections', async () => {
  const list = vi.fn(async () => ({
    status: 'ok' as const,
    fonts: [
      { id: 'f1', family: 'Microsoft YaHei UI', style: 'Regular', postscript: 'MicrosoftYaHeiUI', index: 0 },
    ],
    truncated: true,
    skippedCollections: 2,
    skippedTooLarge: 3,
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, fonts: { list, read: vi.fn() } },
  })
  const { editor, ids } = makeEditor()
  await act(async () => {
    root.render(<SystemFontPicker editor={editor} ids={ids} />)
  })
  const trigger = [...mount.querySelectorAll('button')].find(b => b.textContent?.includes('选择本机字体'))
  expect(trigger).toBeTruthy()
  act(() => { trigger!.click() })

  const limitMiB = Math.round(resourceLimits().maxDocumentFontBytes / 1024 / 1024)
  await settle(() => (mount.querySelector('[role="status"]')?.textContent ?? '').includes(`超过 ${limitMiB} MiB`))
  const status = mount.querySelector('[role="status"]')?.textContent ?? ''
  expect(status).toContain('1 个字体')
  expect(status).toContain('已达到本机返回上限')
  expect(status).toContain('跳过 2 个不可读取的字体集合')
  expect(status).toContain(`跳过 3 个超过 ${limitMiB} MiB 上限的字体`)
  expect(status).not.toContain('；；')
})

test('SystemFontPicker displays skippedTooLarge cleanly even when truncated and skippedCollections are zero', async () => {
  const list = vi.fn(async () => ({
    status: 'ok' as const,
    fonts: [
      { id: 'f1', family: 'Segoe UI', style: 'Regular', postscript: 'SegoeUI', index: 0 },
      { id: 'f2', family: 'Malgun Gothic', style: 'Regular', postscript: 'MalgunGothic', index: 0 },
    ],
    truncated: false,
    skippedCollections: 0,
    skippedTooLarge: 1,
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, fonts: { list, read: vi.fn() } },
  })
  const { editor, ids } = makeEditor()
  await act(async () => {
    root.render(<SystemFontPicker editor={editor} ids={ids} />)
  })
  const trigger = [...mount.querySelectorAll('button')].find(b => b.textContent?.includes('选择本机字体'))
  act(() => { trigger!.click() })

  await settle(() => (mount.querySelector('[role="status"]')?.textContent ?? '').includes('2 个字体'))
  const status = mount.querySelector('[role="status"]')?.textContent ?? ''
  expect(status).toBe(`2 个字体；跳过 1 个超过 ${Math.round(resourceLimits().maxDocumentFontBytes / 1024 / 1024)} MiB 上限的字体`)
})

// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node, paint, type Paint } from './model'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
import { encodePngDataUri } from './png-rgba'
import { SketchImageDialogs } from './SketchImageDialogs'
import { installTestGlobals } from './test-dom'

let mounted: { host: HTMLDivElement; root: Root } | null = null

function mount(element: ReactElement) {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(element))
  mounted = { host, root }
  return { host, root }
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!predicate() && Date.now() < deadline) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
  }
  return predicate()
}

function makePng(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      rgba.set([(x * 37 + y * 13) & 255, (x * 19 + y * 53) & 255, (x * 71 + y * 29) & 255, 255], (y * width + x) * 4)
    }
  }
  return encodePngDataUri(width, height, rgba)
}

function imageDocument() {
  const doc = blank('Image dialog')
  const image = node('rectangle', 0, 0, 20, 20)
  const fill: Paint = { ...paint('#ffffff'), kind: 'image', image: makePng(160, 160), fit: 'cover' }
  image.fills = [fill]
  doc.nodes[image.id] = image
  doc.pages[0].children = [image.id]
  return { doc, image }
}

afterEach(() => {
  if (mounted) {
    act(() => mounted!.root.unmount())
    mounted.host.remove()
    mounted = null
  }
  document.body.innerHTML = ''
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#5936 read-only documents never open the reduction dialog or offer an active shrink button', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc } = imageDocument()
  const editor = new Editor(doc)
  try {
    editor.setMutationRestriction('此文件为只读或已锁定，不能修改。', 'file-readonly')
    const notify = vi.spyOn(editor, 'notify')
    const { host } = mount(<SketchImageDialogs editor={editor} />)
    await act(async () => { await dispatchEditorCommand(editor, 'sketch-reduce-file-size') })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
    expect(host.querySelector('[data-testid="sketch-reduce-size-dialog"]')).toBeNull()
    expect(host.querySelector('[data-testid="sketch-reduce-size-confirm"]')).toBeNull()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('只读文档无法修改'), { key: 'imageReduceReadOnly' })
    expect(notify.mock.calls.some(call => String(call[0]).includes('文档已变化'))).toBe(false)
  } finally {
    editor.dispose()
  }
})

test('#5936 empty documents give a visible notification instead of a silent dead click', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const editor = new Editor(blank('Empty'))
  try {
    const notify = vi.spyOn(editor, 'notify')
    const { host } = mount(<SketchImageDialogs editor={editor} />)
    await act(async () => { await dispatchEditorCommand(editor, 'sketch-reduce-file-size') })
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)) })
    expect(host.querySelector('[data-testid="sketch-reduce-size-dialog"]')).toBeNull()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('没有可优化的嵌入图像'), { key: 'imageReduceNoImages' })
  } finally {
    editor.dispose()
  }
})

test('#5936 Reduce File Size uses one consistent title across menu, command search and dialog', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc } = imageDocument()
  const editor = new Editor(doc)
  try {
    const { host } = mount(<SketchImageDialogs editor={editor} />)
    await act(async () => { await dispatchEditorCommand(editor, 'sketch-reduce-file-size') })
    expect(await waitUntil(() => !!host.querySelector('[data-testid="sketch-reduce-size-confirm"]'))).toBe(true)
    const dialog = host.querySelector<HTMLElement>('[data-testid="sketch-reduce-size-dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('减小文件大小')
    expect(dialog.querySelector('h3')?.textContent).toBe('减小文件大小')
  } finally {
    editor.dispose()
  }
})

test('#5936 the read-only guard also blocks a stale open dialog confirm instead of reporting a changed document', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const { doc } = imageDocument()
  const editor = new Editor(doc)
  try {
    const notify = vi.spyOn(editor, 'notify')
    const { host } = mount(<SketchImageDialogs editor={editor} />)
    await act(async () => { await dispatchEditorCommand(editor, 'sketch-reduce-file-size') })
    expect(await waitUntil(() => !!host.querySelector('[data-testid="sketch-reduce-size-confirm"]'))).toBe(true)
    editor.setMutationRestriction('This document is read-only', 'file-readonly')
    act(() => { host.querySelector<HTMLButtonElement>('[data-testid="sketch-reduce-size-confirm"]')!.click() })
    expect(host.querySelector('[data-testid="sketch-reduce-size-dialog"]')).toBeNull()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('Read-only'), { key: 'imageReduceReadOnly' })
    expect(notify.mock.calls.some(call => String(call[0]).includes('Document changed'))).toBe(false)
  } finally {
    editor.dispose()
  }
})

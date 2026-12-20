// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from '../engine'
import { blank, node, paint } from '../model'
import type { DesktopBridge } from '../desktop'
import { DesignImageAssistant } from './DesignImageAssistant'
import { ImageAiQuickActions, runDesignImageAi } from './image-ai-actions'
import type { DesignAiBridge, DesignAiRequest } from './types'

let root: Root | undefined
const editors: Editor[] = []

function makePngDataUrl(width: number, height: number): string {
  const bytes = new Uint8Array(33)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0)
  bytes[11] = 13
  bytes.set([73, 72, 68, 82], 12) // IHDR
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  bytes[24] = 8
  bytes[25] = 6
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i])
  return `data:image/png;base64,${btoa(binary)}`
}

function makeSelectedImageEditor() {
  const doc = blank('Offline Vision BG Removal')
  const img = node('rectangle', 20, 30, 128, 96)
  img.name = 'Photo'
  img.fills = [{ ...paint('#ffffff'), kind: 'image', image: makePngDataUrl(128, 96) }]
  doc.nodes[img.id] = img
  doc.pages[0].children = [img.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([img.id])
  return { editor, imgId: img.id }
}

async function flush() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0))
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Element.prototype.scrollTo = () => {}
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, 'coreDesktop')
  editors.splice(0).forEach(editor => editor.dispose())
  vi.unstubAllGlobals()
})

test('runDesignImageAi runs remove-background offline via macOS Vision when API key is unset and imports undoable cutout layer', async () => {
  const { editor } = makeSelectedImageEditor()
  const runCalls: DesignAiRequest[] = []
  const outPng = makePngDataUrl(128, 96)
  const channel: DesignAiBridge = {
    async status() {
      return {
        status: 'ok',
        configured: false,
        busy: false,
        localRemoveBackground: true,
        localRemoveBackgroundEngine: 'macos-vision',
      }
    },
    async configure() {
      return { status: 'ok', configured: false, busy: false, localRemoveBackground: true }
    },
    async run(req) {
      runCalls.push(req)
      return {
        status: 'ok',
        result: {
          width: 128,
          height: 96,
          layers: [{
            name: '前景主体',
            zIndex: 0,
            x: 0,
            y: 0,
            width: 128,
            height: 96,
            imageWidth: 128,
            imageHeight: 96,
            uri: outPng,
          }],
        },
      }
    },
    async cancel() {
      return { status: 'ok' }
    },
  }

  const imported = await runDesignImageAi(editor, 'remove-background', channel)
  expect(imported.count).toBe(1)
  expect(runCalls).toHaveLength(1)
  expect(runCalls[0].mode).toBe('remove-background')
  expect(runCalls[0].provider).toBe('local')

  // Single-step undo removes the added cutout frame cleanly.
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
  editor.undo()
  expect(editor.state.doc.pages[0].children).toHaveLength(1)

  // Boost resolution still requires remote API key even when local Vision is available.
  const boostError = await runDesignImageAi(editor, 'boost-resolution', channel).catch(err => err)
  expect(String(boostError)).toContain('尚未连接')
  expect(runCalls).toHaveLength(1)
})

test('ImageAiQuickActions enables offline Remove Background on macOS Vision while keeping Boost Resolution disabled without API key', async () => {
  const { editor } = makeSelectedImageEditor()
  const runCalls: DesignAiRequest[] = []
  const outPng = makePngDataUrl(128, 96)
  const bridge: DesignAiBridge = {
    async status() {
      return { status: 'ok', configured: false, busy: false, localRemoveBackground: true, localRemoveBackgroundEngine: 'macos-vision' }
    },
    async configure() {
      return { status: 'ok', configured: false, busy: false, localRemoveBackground: true }
    },
    async run(req) {
      runCalls.push(req)
      return {
        status: 'ok',
        result: {
          width: 128,
          height: 96,
          layers: [{
            name: '前景主体',
            zIndex: 0,
            x: 0,
            y: 0,
            width: 128,
            height: 96,
            imageWidth: 128,
            imageHeight: 96,
            uri: outPng,
          }],
        },
      }
    },
    async cancel() {
      return { status: 'ok' }
    },
  }
  Object.defineProperty(window, 'coreDesktop', {
    value: { version: 1, designAi: bridge } as unknown as DesktopBridge,
    configurable: true,
    writable: true,
  })

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<ImageAiQuickActions editor={editor} />)
  })
  await flush()

  const container = host.querySelector<HTMLElement>('[data-design-ai="image-actions"]')!
  expect(container.dataset.localVision).toBe('ready')

  const removeBtn = host.querySelector<HTMLButtonElement>('button[data-image-ai="remove-background"]')!
  const boostBtn = host.querySelector<HTMLButtonElement>('button[data-image-ai="boost-resolution"]')!
  expect(removeBtn.disabled).toBe(false)
  expect(boostBtn.disabled).toBe(true)

  await act(async () => { removeBtn.click() })
  await flush()

  expect(runCalls).toHaveLength(1)
  expect(runCalls[0].mode).toBe('remove-background')
  expect(runCalls[0].provider).toBe('local')
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
})

test('DesignImageAssistant exposes offline macOS Vision remove-background mode without API key', async () => {
  const { editor } = makeSelectedImageEditor()
  const runCalls: DesignAiRequest[] = []
  const outPng = makePngDataUrl(128, 96)
  const bridge: DesignAiBridge = {
    async status() {
      return { status: 'ok', configured: false, busy: false, localRemoveBackground: true, localRemoveBackgroundEngine: 'macos-vision' }
    },
    async configure() {
      return { status: 'ok', configured: false, busy: false, localRemoveBackground: true }
    },
    async run(req) {
      runCalls.push(req)
      return {
        status: 'ok',
        result: {
          width: 128,
          height: 96,
          layers: [{
            name: '前景主体',
            zIndex: 0,
            x: 0,
            y: 0,
            width: 128,
            height: 96,
            imageWidth: 128,
            imageHeight: 96,
            uri: outPng,
          }],
        },
      }
    },
    async cancel() {
      return { status: 'ok' }
    },
  }

  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(<DesignImageAssistant editor={editor} bridge={bridge} />)
  })
  await flush()

  const trigger = document.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="操作"]')!
  await act(async () => { trigger.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === 'remove-background')!
  expect(option).toBeTruthy()
  await act(async () => { option.click() })

  const runBtn = document.querySelector<HTMLButtonElement>('button[data-local-action="remove-background"]')!
  expect(runBtn.disabled).toBe(false)
  await act(async () => { runBtn.click() })
  await flush()

  expect(runCalls).toHaveLength(1)
  expect(runCalls[0].mode).toBe('remove-background')
  expect(runCalls[0].provider).toBe('local')
  expect(editor.state.doc.pages[0].children).toHaveLength(2)
})

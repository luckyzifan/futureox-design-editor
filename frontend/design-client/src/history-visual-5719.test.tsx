// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { serializeDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { interfacePreference } from './interface-preference'
import { blank, defaultTextStyle, node, paint, type DesignDocument } from './model'
import { prepareDocumentJson, takePreparedDocument } from './prepared-document'
import { installTestGlobals } from './test-dom'

const historyMock = vi.hoisted(() => ({ api: null as any }))
vi.mock('./document-history', () => ({ createDocumentHistory: () => historyMock.api }))
vi.mock('./kernel/client', async (original) => {
  const actual = await original<typeof import('./kernel/client')>()
  return {
    ...actual,
    backendPreference: () => 'cpu' as const,
    renderExecutionPolicy: Object.freeze({ ...actual.renderExecutionPolicy, cpuOnly: true }),
  }
})

import { DocumentHistoryDialog } from './DocumentHistoryDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const fontBytes = new Uint8Array(readFileSync(new FileURL('../public/fonts/NotoSansSC.ttf', import.meta.url)))
type CapturedFrame = { width: number; height: number; data: Uint8ClampedArray }
let capturedFrames = new WeakMap<HTMLCanvasElement, CapturedFrame>()
const originalGetContext = HTMLCanvasElement.prototype.getContext

/** Minimal Worker transport over the real WASM software CPU renderer. Each
 * surface owns its worker/engine realm; only worker RPC plumbing is stubbed. */
class WasmRenderWorker {
  onmessage?: (event: { data: unknown }) => void
  onerror?: (event: { message?: string }) => void
  onmessageerror?: () => void
  private documentJson = ''
  private terminated = false
  postMessage(message: { id?: number | string; protocol?: number; document?: string; documentJson?: string; requestJson?: string; options?: Record<string, unknown> }) {
    if (message?.protocol === 1 && typeof message.id === 'string' && typeof message.documentJson === 'string' && typeof message.requestJson === 'string') {
      try {
        const engine = new VectorEngine()
        let bytes: Uint8Array
        try {
          engine.load_font(fontBytes)
          engine.load_document(message.documentJson)
          const rendered = engine.render_region_png(message.requestJson)
          bytes = rendered instanceof Uint8Array ? rendered.slice() : new Uint8Array(rendered)
        } finally {
          engine.free()
        }
        const reply = { protocol: 1, id: message.id, bytes: bytes.buffer }
        queueMicrotask(() => { if (!this.terminated) this.onmessage?.({ data: reply }) })
      } catch (error) {
        const failure = { protocol: 1, id: message.id, error: error instanceof Error ? error.message : String(error) }
        queueMicrotask(() => { if (!this.terminated) this.onmessage?.({ data: failure }) })
      }
      return
    }
    if (typeof message?.id !== 'number') return
    try {
      if (typeof message.document === 'string') this.documentJson = message.document
      if (!this.documentJson) throw new Error('Missing preview document')
      const options = message.options ?? {}
      const engine = new VectorEngine()
      let bytes: Uint8Array
      try {
        engine.load_font(fontBytes)
        engine.load_document(this.documentJson)
        bytes = new Uint8Array(engine.render_rgba(JSON.stringify({
          pageId: options.pageId,
          width: options.width,
          height: options.height,
          view: options.view,
          transparent: !!options.transparent,
          grid: !!options.grid,
          checkerboard: !!options.checkerboard,
          pixelPreview: options.pixelPreview,
          rasterProfile: options.rasterProfile ?? 'analytic',
        }))).slice()
      } finally {
        engine.free()
      }
      const reply = {
        id: message.id,
        backend: 'cpu',
        buffer: bytes.buffer,
        milliseconds: 1,
        stats: { nodes: 0 },
        drawCalls: 0,
        triangles: 0,
        compileMs: 0,
        renderMs: 1,
        reason: '',
        description: '',
      }
      queueMicrotask(() => { if (!this.terminated) this.onmessage?.({ data: reply }) })
    } catch (error) {
      const failure = { id: message.id, error: error instanceof Error ? error.message : String(error) }
      queueMicrotask(() => { if (!this.terminated) this.onmessage?.({ data: failure }) })
    }
  }
  terminate() { this.terminated = true }
}

function frameDocument(name: string) {
  const doc = blank(name)
  doc.schemaVersion = 39
  const frame = node('frame', -80, 24, 260, 150)
  frame.name = '117'
  frame.clip = true
  frame.fills = [paint('#0f172a')]
  const card = node('rectangle', 18, 18, 110, 54)
  card.name = 'Card'
  card.fills = [paint('#e11d48')]
  const label = node('text', 22, 88, 200, 36)
  label.name = 'Heading'
  label.text = 'Dashboard 117'
  label.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  label.fills = [paint('#ffffff')]
  frame.children = [card.id, label.id]
  doc.nodes = { [frame.id]: frame, [card.id]: card, [label.id]: label }
  doc.pages[0].children = [frame.id]
  return doc
}

function historicalPair() {
  const editor = new Editor(frameDocument('117'))
  let before: DesignDocument, after: DesignDocument
  try {
    before = editor.state.doc
    const changed = editor.change('prototype and card paint', draft => {
      draft.prototype = { interactions: {} }
      const card = Object.values(draft.nodes).find(item => item.name === 'Card')!
      card.fills = [paint('#2563eb')]
    })
    expect(changed.status).toBe('committed')
    after = editor.state.doc
  } finally {
    editor.dispose()
  }
  const snapshot = (document: DesignDocument) =>
    takePreparedDocument(prepareDocumentJson(serializeDocumentJson(document)))!
  return { before: snapshot(before), after: snapshot(after) }
}

function buttonByText(scope: ParentNode, label: string) {
  return [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === label)
}

function buttonByLabel(scope: ParentNode, label: string) {
  return scope.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
}

function visibleFrames(scope: ParentNode) {
  return [...scope.querySelectorAll<HTMLCanvasElement>('canvas.kernel-surface[data-frame-visible="true"]')]
}

function pixelCounts(frame: CapturedFrame) {
  let opaque = 0, dark = 0, saturated = 0
  for (let index = 0; index < frame.data.length; index += 4) {
    const r = frame.data[index], g = frame.data[index + 1], b = frame.data[index + 2], a = frame.data[index + 3]
    if (a === 255) opaque++
    if (a === 255 && r < 60 && g < 70 && b < 100) dark++
    if (a === 255 && Math.max(r, g, b) - Math.min(r, g, b) > 80) saturated++
  }
  return { opaque, dark, saturated, total: frame.width * frame.height }
}

function expectNonblank(canvas: HTMLCanvasElement) {
  const frame = capturedFrames.get(canvas)
  expect(frame).toBeDefined()
  const counts = pixelCounts(frame!)
  expect(counts.opaque).toBe(counts.total)
  expect(counts.dark).toBeGreaterThan(counts.total * 0.25)
  expect(counts.saturated).toBeGreaterThan(50)
}

let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  capturedFrames = new WeakMap()
  installTestGlobals({
    Worker: WasmRenderWorker,
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    ImageData: class {
      constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
    },
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(performance.now()), 0),
    cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
  })
  Object.defineProperty(window.navigator, 'gpu', { configurable: true, value: undefined })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  })
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
    const canvas = this
    return {
      putImageData(image: { data: Uint8ClampedArray; width: number; height: number }) {
        capturedFrames.set(canvas, {
          width: image.width,
          height: image.height,
          data: new Uint8ClampedArray(image.data),
        })
      },
      drawImage() {},
      clearRect() {},
    } as unknown as CanvasRenderingContext2D
  } as unknown as typeof HTMLCanvasElement.prototype.getContext
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  HTMLCanvasElement.prototype.getContext = originalGetContext
  Object.defineProperty(window.navigator, 'gpu', { configurable: true, value: undefined })
  interfacePreference.reset()
  localStorage.clear()
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('#5719 history preview, side-by-side, overlay and pixel diff all render the historical document', async () => {
  const { before, after } = historicalPair()
  const load = vi.fn(async (_id: string, revision: number) => ({
    document: revision === 374 ? after : before,
    revision,
    createdAt: revision * 10,
  }))
  historyMock.api = {
    route: 'local',
    list: vi.fn(async () => ({
      entries: [{ revision: 374, createdAt: 3740 }, { revision: 370, createdAt: 3700 }],
      hasMore: false,
    })),
    load,
    restore: vi.fn(async () => null),
  }
  await act(async () => {
    root!.render(
      <DocumentHistoryDialog
        documentId="doc-5719"
        documentName="117"
        currentDocument={after}
        unsaved={false}
        onLocalAdopt={() => true}
        onClose={() => {}}
      />,
    )
  })
  await vi.waitFor(() => expect(buttonByLabel(host!, '比较版本 374')).not.toBeNull())
  await act(async () => {
    buttonByLabel(host!, '比较版本 374')!.click()
    await Promise.resolve()
    await Promise.resolve()
  })
  await vi.waitFor(() => expect(host!.textContent).toContain('版本 370 → 374'))
  expect(host!.textContent).toContain('2 项变化')
  expect(host!.textContent).toContain('prototype')
  expect(load).toHaveBeenCalledWith('doc-5719', 370)
  expect(load).toHaveBeenCalledWith('doc-5719', 374)

  await act(async () => { buttonByText(host!, '并排对比')!.click() })
  await vi.waitFor(() => {
    const frames = visibleFrames(host!)
    expect(frames).toHaveLength(2)
    for (const canvas of frames) expectNonblank(canvas)
  }, { timeout: 15_000 })

  await act(async () => { buttonByText(host!, '叠层对比')!.click() })
  await vi.waitFor(() => {
    expect(host!.querySelector('[aria-label="视觉叠层对比滑块"]')).not.toBeNull()
    const frames = visibleFrames(host!)
    expect(frames).toHaveLength(2)
    for (const canvas of frames) expectNonblank(canvas)
  }, { timeout: 15_000 })

  await act(async () => { buttonByText(host!, '像素差异')!.click() })
  await vi.waitFor(() => {
    const image = host!.querySelector<HTMLImageElement>('[data-testid="history-pixel-diff-image"]')
    expect(image).not.toBeNull()
    expect(image!.src.startsWith('data:image/png;base64,')).toBe(true)
    expect(image!.src.length).toBeGreaterThan(100)
    expect(host!.textContent).not.toContain('此页面无法生成像素差异')
  }, { timeout: 15_000 })
  const stats = host!.textContent?.match(/共有 (\d+) \/ (\d+) 个像素不同/)
  expect(stats).not.toBeNull()
  expect(Number(stats![2])).toBeGreaterThan(0)
  expect(Number(stats![1])).toBeGreaterThan(0)

  await act(async () => { buttonByText(host!, '关闭差异')!.click() })
  await act(async () => {
    buttonByLabel(host!, '预览版本 374')!.click()
    await Promise.resolve()
    await Promise.resolve()
  })
  await vi.waitFor(() => expect(host!.querySelector('[data-history-preview]')).not.toBeNull())
  const preview = host!.querySelector('[data-history-preview]')!
  expect(preview.textContent).toContain('只读预览 · 版本 374 · 117')
  await vi.waitFor(() => {
    const frames = visibleFrames(preview)
    expect(frames).toHaveLength(1)
    expectNonblank(frames[0])
  }, { timeout: 15_000 })
}, 60_000)

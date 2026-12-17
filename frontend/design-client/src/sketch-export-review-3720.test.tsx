// Regression for #3720: Sketch exports that flatten a branched vector network
// into one ring must be explicitly confirmed before any archive is written.
// jsdom + mocked codec worker boundary; no Electron/real-GPU claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { ExportPanel } from './ExportPanel'
import { blank, node } from './model'
import { download } from './persistence'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import {
  sketchExportFlattensNetworkTopology,
  sketchExportReviewMessages,
  sketchTopologyFlattenedReviewMessage,
  useSketchExportReview,
} from './SketchExportReview'
import { sketchExportNoticeText } from './sketch-export-failure-text'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

vi.mock('./persistence', async importOriginal => ({
  ...await importOriginal<typeof import('./persistence')>(),
  download: vi.fn(),
}))

const exportState = vi.hoisted(() => ({
  notices: [] as string[],
  calls: 0,
}))
vi.mock('./import-file-worker', async importOriginal => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    exportSketchReportInWorker: vi.fn(async () => {
      exportState.calls += 1
      return { bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), notices: [...exportState.notices] }
    }),
  }
})

type ReviewApi = ReturnType<typeof useSketchExportReview>

function ReviewHarness({ locale, apiRef }: { locale: string; apiRef: { current?: ReviewApi } }) {
  const api = useSketchExportReview(locale)
  apiRef.current = api
  return <>{api.dialog}</>
}

let dom: JSDOM
let root: Root
let mount: HTMLDivElement
let errors: unknown[][]
let editor: Editor | undefined

beforeEach(() => {
  exportState.notices = []
  exportState.calls = 0
  vi.mocked(download).mockClear()
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'HTMLSelectElement', 'HTMLAnchorElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage', 'getComputedStyle',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'] ?? dom.window.Event)
  for (const name of ['attachEvent', 'detachEvent'] as const)
    (dom.window.HTMLElement.prototype as unknown as Record<string, () => void>)[name] = () => {}
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  shortcutPreference.set('figma-like')
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(value => value.textContent?.includes(text))!

test('topology flattening review copy explains affected geometry in zh-CN and English', () => {
  expect(sketchExportFlattensNetworkTopology(['Sketch: network-topology-flattened-to-ring'])).toBe(true)
  expect(sketchExportFlattensNetworkTopology(['Sketch: network-topology-flattened-to-ring:layer=Quad'])).toBe(true)
  expect(sketchExportFlattensNetworkTopology(['Sketch: fill-diamond->radial'])).toBe(false)
  expect(sketchExportFlattensNetworkTopology(['Sketch: network-topology-flattened-to-ring-extra'])).toBe(false)

  const zh = sketchExportReviewMessages(['Sketch: network-topology-flattened-to-ring'], false)
  expect(zh).toHaveLength(1)
  for (const fragment of ['分支', '单环', '轮廓', '填充', '外观', '.fd', '有损'])
    expect(zh[0]).toContain(fragment)

  const en = sketchExportReviewMessages(['Sketch: network-topology-flattened-to-ring'], true)
  expect(en).toHaveLength(1)
  for (const fragment of ['branched vector network', 'single ring', 'outlines', 'fills', 'appearance', '.fd', 'lossy Sketch copy'])
    expect(en[0]).toContain(fragment)

  expect(sketchExportReviewMessages(['Sketch: fill-diamond->radial'], false)).toEqual([])
  expect(sketchExportReviewMessages([], true)).toEqual([])
  expect(sketchTopologyFlattenedReviewMessage(false)).toBe(zh[0])
  expect(sketchExportNoticeText('Sketch: network-topology-flattened-to-ring', 'zh-CN')).toMatch(/单环/)
  expect(sketchExportNoticeText('Sketch: network-topology-flattened-to-ring', 'zh-CN')).toMatch(/轮廓/)
  expect(sketchExportNoticeText('Sketch: network-topology-flattened-to-ring', 'en')).toContain('single ring')
})

test('review hook requires approval, localizes zh/en, and closes without approval on cancel or abort', async () => {
  const apiRef: { current?: ReviewApi } = {}
  await act(async () => root.render(<ReviewHarness locale="zh-CN" apiRef={apiRef} />))
  const zhDialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="检查 Sketch 导出差异"]')

  const cancelSignal = new AbortController()
  let decision!: Promise<boolean>
  await act(async () => { decision = apiRef.current!.approve(['Sketch: network-topology-flattened-to-ring'], cancelSignal.signal) })
  expect(zhDialog()).not.toBeNull()
  expect(zhDialog()!.textContent).toContain('单环')
  expect(zhDialog()!.textContent).toContain('轮廓')
  expect(zhDialog()!.textContent).toContain('填充')
  expect(zhDialog()!.textContent).toContain('.fd')
  expect(apiRef.current!.approve(['Sketch: network-topology-flattened-to-ring'], new AbortController().signal)).toBe(false)
  await act(async () => { zhDialog()!.querySelector<HTMLButtonElement>('.dialog-btn:not(.primary)')!.click() })
  expect(await decision).toBe(false)
  expect(zhDialog()).toBeNull()

  let immediate = false
  await act(async () => { immediate = await apiRef.current!.approve(['Sketch: fill-diamond->radial'], new AbortController().signal) })
  expect(immediate).toBe(true)
  expect(zhDialog()).toBeNull()

  const confirmSignal = new AbortController()
  await act(async () => { decision = apiRef.current!.approve(['Sketch: network-topology-flattened-to-ring'], confirmSignal.signal) })
  expect(zhDialog()).not.toBeNull()
  await act(async () => { zhDialog()!.querySelector<HTMLButtonElement>('.dialog-btn.primary')!.click() })
  expect(await decision).toBe(true)
  expect(zhDialog()).toBeNull()

  const abortController = new AbortController()
  await act(async () => { decision = apiRef.current!.approve(['Sketch: network-topology-flattened-to-ring'], abortController.signal) })
  expect(zhDialog()).not.toBeNull()
  await act(async () => { abortController.abort() })
  expect(await decision).toBe(false)
  expect(zhDialog()).toBeNull()

  await act(async () => root.render(<ReviewHarness locale="en" apiRef={apiRef} />))
  const enDialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="Review Sketch export changes"]')
  await act(async () => { decision = apiRef.current!.approve(['Sketch: network-topology-flattened-to-ring'], new AbortController().signal) })
  expect(enDialog()).not.toBeNull()
  for (const fragment of ['branched vector network', 'single ring', 'outlines', 'fills', 'appearance', '.fd', 'lossy Sketch copy'])
    expect(enDialog()!.textContent).toContain(fragment)
  await act(async () => { enDialog()!.querySelector<HTMLButtonElement>('.dialog-btn:not(.primary)')!.click() })
  expect(await decision).toBe(false)
  expect(enDialog()).toBeNull()
})

async function renderApp() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  const resume = button('继续编辑')
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
}

async function exportSketchFromMenu() {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="文件菜单"]')!
  expect(trigger).not.toBeNull()
  await act(async () => trigger.click())
  const item = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')]
    .find(value => value.textContent?.includes('导出 Sketch（兼容格式）'))!
  expect(item).toBeTruthy()
  await act(async () => item.click())
  await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
}

test('File menu Sketch export requires confirmation, cancel writes nothing, and approval keeps notices', async () => {
  exportState.notices = ['Sketch: network-topology-flattened-to-ring']
  await renderApp()
  const before = JSON.stringify(editor!.state.doc)
  await exportSketchFromMenu()
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="检查 Sketch 导出差异"]')
  await vi.waitFor(() => expect(dialog()).not.toBeNull())
  expect(dialog()!.textContent).toContain('单环')
  expect(dialog()!.textContent).toContain('轮廓')
  expect(dialog()!.textContent).toContain('填充')
  expect(dialog()!.textContent).toContain('.fd')
  expect(download).not.toHaveBeenCalled()

  await act(async () => { dialog()!.querySelector<HTMLButtonElement>('.dialog-btn:not(.primary)')!.click() })
  expect(dialog()).toBeNull()
  await vi.waitFor(() => expect(editor!.state.messagePresentation?.status?.key).toBe('exportCancelled'))
  expect(download).not.toHaveBeenCalled()
  expect(JSON.stringify(editor!.state.doc)).toBe(before)

  await exportSketchFromMenu()
  await vi.waitFor(() => expect(dialog()).not.toBeNull())
  await act(async () => { dialog()!.querySelector<HTMLButtonElement>('.dialog-btn.primary')!.click() })
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  expect(vi.mocked(download).mock.calls[0][0]).toMatch(/\.sketch$/)
  await vi.waitFor(() => expect(editor!.state.message).toContain('展平为单环'))
  expect(editor!.state.message).toContain('轮廓')
  expect(JSON.stringify(editor!.state.doc)).toBe(before)
})

test('non-lossy Sketch export downloads directly without review', async () => {
  exportState.notices = ['Sketch: fill-diamond->radial']
  await renderApp()
  await exportSketchFromMenu()
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  expect(vi.mocked(download).mock.calls[0][0]).toMatch(/\.sketch$/)
  expect(document.querySelector('[role="dialog"][aria-label="检查 Sketch 导出差异"]')).toBeNull()
  await vi.waitFor(() => expect(editor!.state.message).toContain('菱形渐变'))
})

test('aborting a Sketch export while topology confirmation is open closes it without writing', async () => {
  exportState.notices = ['Sketch: network-topology-flattened-to-ring']
  await renderApp()
  await exportSketchFromMenu()
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="检查 Sketch 导出差异"]')
  await vi.waitFor(() => expect(dialog()).not.toBeNull())
  await act(async () => { editor!.set({ version: editor!.state.version + 1 }) })
  await vi.waitFor(() => expect(dialog()).toBeNull())
  await vi.waitFor(() => expect(editor!.state.messagePresentation?.status?.key).toBe('exportCancelled'))
  expect(download).not.toHaveBeenCalled()
})

test('ExportPanel Sketch export requires confirmation before saving and preserves the source', async () => {
  exportState.notices = ['Sketch: network-topology-flattened-to-ring']
  const doc = blank('Sketch review')
  const shape = node('rectangle', 0, 0, 48, 40)
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const panelEditor = new Editor(doc)
  panelEditor.select([shape.id])
  try {
    await act(async () => root.render(<ExportPanel editor={panelEditor} onClose={() => {}} />))
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="导出图像格式"]')!.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[role="listbox"][aria-label="导出图像格式"] [role="option"][data-value="sketch"]')!.click()
    })
    const exportButton = () => [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find(value => value.textContent === '导出选区为 Sketch…')!
    expect(exportButton().disabled).toBe(false)
    const before = JSON.stringify(panelEditor.state.doc)
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="检查 Sketch 导出差异"]')
    const status = () => document.querySelector('.export-panel [role="status"]')?.textContent ?? ''
    const flushUntil = async (action: () => void, check: () => boolean) => {
      await act(async () => {
        action()
        for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5))
      })
      expect(check()).toBe(true)
    }

    await flushUntil(() => exportButton().click(), () => dialog() !== null)
    expect(dialog()!.textContent).toContain('单环')
    expect(dialog()!.textContent).toContain('轮廓')
    expect(download).not.toHaveBeenCalled()

    await flushUntil(
      () => dialog()!.querySelector<HTMLButtonElement>('.dialog-btn:not(.primary)')!.click(),
      () => dialog() === null && status().includes('已取消导出'),
    )
    expect(download).not.toHaveBeenCalled()
    expect(JSON.stringify(panelEditor.state.doc)).toBe(before)

    await flushUntil(() => exportButton().click(), () => dialog() !== null)
    await flushUntil(
      () => dialog()!.querySelector<HTMLButtonElement>('.dialog-btn.primary')!.click(),
      () => vi.mocked(download).mock.calls.length === 1 && status().includes('展平为单环'),
    )
    expect(vi.mocked(download).mock.calls[0][0]).toMatch(/\.sketch$/)
    expect(status()).toContain('轮廓')
    expect(JSON.stringify(panelEditor.state.doc)).toBe(before)
  } finally { panelEditor.dispose() }
})

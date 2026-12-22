// Regression for #3409 and #5142: Sketch compatibility export refuses a document
// whose embedded fonts share one Sketch PostScript name, localizes the conflict,
// and offers an explicit compatibility-copy continuation that omits the duplicate
// font without mutating the source. jsdom + mocked codec worker boundary; no Linux
// Electron GUI result.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import { sketchExportFailureText, sketchExportFallbackKind, sketchExportNoticeText, sketchFontConflict } from './sketch-export-failure-text'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

const sketchWorker = vi.hoisted(() => ({ exportSketchReportInWorker: vi.fn() }))
vi.mock('./import-file-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    exportSketchReportInWorker: sketchWorker.exportSketchReportInWorker,
  }
})

const ZH = '无法导出 Sketch：文档内嵌的两个字体共用 PostScript 名称「Poppins-Regular」。可以省略重复字体并继续导出兼容副本；源文档保持不变。'
const EN = 'Cannot export Sketch losslessly: two embedded fonts share the PostScript name “Poppins-Regular”. You can omit the duplicate font and continue exporting a compatibility copy; the source document stays unchanged.'

test('the kernel font-conflict refusal localizes with the font name and never leaks the raw phrase', () => {
  const raw = [
    "Error: unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name 'Poppins-Regular'",
    'Error: unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular`',
    'unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name "Poppins-Regular"',
    'unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name Poppins-Regular',
    new Error('unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular`'),
  ]
  for (const error of raw) {
    expect(sketchFontConflict(error)).toBe('Poppins-Regular')
    expect(sketchExportFallbackKind(error)).toBe('dedupe-fonts')
    const zh = sketchExportFailureText(error, 'zh-CN')!
    expect(zh).toBe(ZH)
    expect(zh).toContain('Poppins-Regular')
    expect(zh).toContain('PostScript')
    expect(zh).not.toMatch(/Error:|unsupported lossless conversion|Conflicting embedded fonts/)
    const en = sketchExportFailureText(error, 'en')!
    expect(en).toBe(EN)
    expect(en).toContain('Poppins-Regular')
    expect(en).not.toMatch(/Error:|unsupported lossless conversion|Conflicting embedded fonts/)
  }
  const notice = 'Sketch: duplicate-embedded-font-dropped:Poppins-Regular'
  expect(sketchExportNoticeText(notice, 'zh-CN')).toContain('Poppins-Regular')
  expect(sketchExportNoticeText(notice, 'en')).toContain('Poppins-Regular')
  expect(sketchExportNoticeText(notice, 'zh-CN')).not.toContain('duplicate-embedded-font-dropped')
})

test('unrelated Sketch export failures keep their existing handling', () => {
  for (const error of [
    'Error: Large document operation is busy',
    '操作失败，当前画布已保留：Error: 原生文件响应缺少设计内容',
  ]) {
    expect(sketchFontConflict(error)).toBeUndefined()
    expect(sketchExportFailureText(error, 'zh-CN')).toBeUndefined()
    expect(sketchExportFailureText(error, 'en')).toBeUndefined()
  }
  // #4823: refusal classes that were previously passed through raw now localize.
  for (const error of [
    'Error: Sketch export cannot preserve assigned component slots on instance `n1`; save the native FD document',
    'unsupported lossless conversion: Sketch export cannot preserve editable 3D effects',
    'unsupported lossless conversion: Sketch cannot preserve non-destructive repeated transforms on layer `Frame A`',
  ]) {
    expect(sketchFontConflict(error)).toBeUndefined()
    expect(sketchExportFailureText(error, 'zh-CN')).toContain('无法导出 Sketch')
    expect(sketchExportFailureText(error, 'en')).toMatch(/^Cannot export Sketch/)
  }
})

let dom: JSDOM, root: Root, editor: Editor | undefined, errors: unknown[][]

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage', 'getComputedStyle'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = () => {}
  Object.defineProperties(dom.window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 } })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => { errors.push(args) })
  sketchWorker.exportSketchReportInWorker.mockReset()
  sketchWorker.exportSketchReportInWorker.mockImplementation(async (_document: unknown, _signal?: AbortSignal, options?: { resolveFontConflicts?: boolean }) => {
    if (options?.resolveFontConflicts) return { bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), notices: ['Sketch: duplicate-embedded-font-dropped:Poppins-Regular'] }
    throw new Error("unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name 'Poppins-Regular' [sketch-refusal:font-conflict]")
  })
  vi.spyOn(dom.window.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:sketch-export')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
  shortcutPreference.set('figma-like')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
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

async function render() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  expect(document.querySelector('[aria-label="本机设计首页"]')).not.toBeNull()
  const resume = button('继续编辑')
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
}

async function exportSketchFromMenu(label: string, entry: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(trigger).not.toBeNull()
  await act(async () => trigger!.click())
  const item = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')].find(value => value.textContent?.includes(entry))
  expect(item).toBeTruthy()
  expect(item!.disabled).toBe(false)
  await act(async () => item!.click())
}

const footerText = () => document.querySelector('footer [role="status"]')?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
const refusalDialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const buttonIn = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === text)!

test('File menu Sketch export offers duplicate-font continuation and preserves the document', async () => {
  await render()
  const before = JSON.stringify(editor!.authoredDocument)
  await exportSketchFromMenu('文件菜单', '导出 Sketch（兼容格式）')
  await vi.waitFor(() => expect(refusalDialog()).not.toBeNull())
  expect(refusalDialog()!.textContent).toContain(ZH)
  expect(refusalDialog()!.textContent).toContain('省略重复字体并继续导出')
  expect(refusalDialog()!.textContent).not.toMatch(/Error:|unsupported lossless conversion|Conflicting embedded fonts/)
  expect(sketchWorker.exportSketchReportInWorker).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(editor!.authoredDocument)).toBe(before)

  await act(async () => { buttonIn(refusalDialog()!, '取消').click() })
  expect(refusalDialog()).toBeNull()
  expect(sketchWorker.exportSketchReportInWorker).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(editor!.authoredDocument)).toBe(before)

  await act(async () => { interfacePreference.set({ locale: 'en' }) })
  await exportSketchFromMenu('File menu', 'Export Sketch (compatibility)')
  await vi.waitFor(() => expect(refusalDialog()).not.toBeNull())
  expect(refusalDialog()!.textContent).toContain(EN)
  expect(refusalDialog()!.textContent).toContain('Omit duplicate font and continue')
  await act(async () => { buttonIn(refusalDialog()!, 'Omit duplicate font and continue').click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-export-review"]')).not.toBeNull())
  expect(sketchWorker.exportSketchReportInWorker).toHaveBeenLastCalledWith(
    expect.anything(), expect.anything(), { meshRasterSize: 512, resolveFontConflicts: true },
  )
  const review = document.querySelector<HTMLElement>('[data-testid="sketch-export-review"]')!
  expect(review.textContent).toContain('Poppins-Regular')
  expect(review.textContent).not.toContain('duplicate-embedded-font-dropped')
  await act(async () => { buttonIn(review, 'Export anyway').click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-export-review"]')).toBeNull())
  await vi.waitFor(() => expect(footerText()).toContain('Sketch compatibility file ready'))
  expect(footerText()).toContain('Poppins-Regular')
  expect(JSON.stringify(editor!.authoredDocument)).toBe(before)
})

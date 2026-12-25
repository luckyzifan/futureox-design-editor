// jsdom confirmation flow with a mocked worker boundary; real codec pixels are covered separately.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { download } from './persistence'
import { exportSketchImageAppearanceInWorker, exportSketchReportInWorker } from './import-file-worker'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { isSketchImageAppearanceRefusal } from './SketchImageAppearanceDialog'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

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

vi.mock('./import-file-worker', async importOriginal => ({
  ...await importOriginal<typeof import('./import-file-worker')>(),
  exportSketchReportInWorker: vi.fn(async () => {
    throw new Error('unsupported lossless conversion: Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image')
  }),
  exportSketchImageAppearanceInWorker: vi.fn(async () => ({
    bytes: new Uint8Array([1, 2, 3]),
    affectedLayers: [{ layerId: 'n', layerName: 'Core filter exposure', paintId: 'fill', size: [64, 52] }],
  })),
}))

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
  const resume = button('继续编辑')
  expect(resume.disabled).toBe(false)
  await act(async () => resume.click())
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
}

async function exportSketchFromMenu() {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="文件菜单"]')!
  await act(async () => trigger.click())
  const item = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')]
    .find(value => value.textContent?.includes('导出 Sketch（兼容格式）'))!
  await act(async () => item.click())
}

test('only the specific image-adjust refusal offers the appearance path', () => {
  expect(isSketchImageAppearanceRefusal(new Error('unsupported lossless conversion: Sketch cannot preserve image transform/adjust'))).toBe(true)
  expect(isSketchImageAppearanceRefusal(new Error('unsupported lossless conversion: Conflicting embedded fonts'))).toBe(false)
})

test('default refusal requires confirmation and reports affected layers without mutating the source', async () => {
  await render()
  const before = JSON.stringify(editor!.state.doc)
  await exportSketchFromMenu()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('默认导出已拒绝'))
  expect(exportSketchReportInWorker).toHaveBeenCalledTimes(1)
  expect(exportSketchImageAppearanceInWorker).not.toHaveBeenCalled()
  expect(download).not.toHaveBeenCalled()

  await act(async () => button('取消').click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await exportSketchFromMenu()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
  await act(async () => button('保留外观并导出').click())
  await vi.waitFor(() => expect(exportSketchImageAppearanceInWorker).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  expect(document.querySelector('[aria-label="已烘焙外观的图层"]')?.textContent).toContain('Core filter exposure')
  expect(document.querySelector('[aria-label="已烘焙外观的图层"]')?.textContent).toContain('64 × 52')
  expect(JSON.stringify(editor!.state.doc)).toBe(before)
  await act(async () => button('完成').click())
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

test('terminal preserve-appearance limitation closes the dialog instead of looping', async () => {
  await render()
  vi.mocked(exportSketchReportInWorker).mockRejectedValue(new Error(
    'unsupported lossless conversion: Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image',
  ))
  vi.mocked(exportSketchImageAppearanceInWorker).mockClear()
  vi.mocked(download).mockClear()
  vi.mocked(exportSketchImageAppearanceInWorker).mockRejectedValueOnce(new Error(
    'unsupported lossless conversion: Preserve Appearance cannot bake the image (image adjustments on mask layers are not baked) [sketch-refusal:preserve-appearance-limit]',
  ))
  const before = JSON.stringify(editor!.state.doc)
  await exportSketchFromMenu()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('默认导出已拒绝'))
  await act(async () => button('保留外观并导出').click())
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  expect(exportSketchImageAppearanceInWorker).toHaveBeenCalledTimes(1)
  expect(download).not.toHaveBeenCalled()
  expect(editor!.state.message).toContain('保留外观副本')
  expect(JSON.stringify(editor!.state.doc)).toBe(before)
})


test.each([false, true])('#5527 reviews font deduplication explicitly before saving (%s)', async approve => {
  await render()
  vi.mocked(exportSketchReportInWorker).mockRejectedValue(new Error('unsupported lossless conversion: Sketch cannot preserve image transform/adjust'))
  vi.mocked(exportSketchImageAppearanceInWorker).mockClear()
  vi.mocked(download).mockClear()
  vi.mocked(exportSketchImageAppearanceInWorker)
    .mockRejectedValueOnce(new Error('unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular` [sketch-refusal:font-conflict]'))
    .mockResolvedValueOnce({
      bytes: new Uint8Array([1,2,3]),
      affectedLayers: [{ layerId: 'n', layerName: 'Baked image', paintId: 'fill', size: [64,52] }],
      notices: ['Sketch: duplicate-embedded-font-dropped:Poppins-Regular'],
    })
  const before = JSON.stringify(editor!.state.doc)
  await exportSketchFromMenu()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('默认导出已拒绝'))
  await act(async () => button('保留外观并导出').click())
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Poppins-Regular'))
  expect(download).not.toHaveBeenCalled()
  await act(async () => { button('保留外观并审核字体去重').click(); for(let i=0;i<10;i++)await Promise.resolve() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-export-review"]')?.textContent).toContain('Poppins-Regular'))
  expect(exportSketchImageAppearanceInWorker).toHaveBeenCalledTimes(2)
  expect(vi.mocked(exportSketchImageAppearanceInWorker).mock.calls[1][2]).toBe(true)
  expect(download).not.toHaveBeenCalled()
  const review = document.querySelector('[data-testid="sketch-export-review"]')!
  const pick = [...review.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent?.includes(approve?'继续导出':'取消'))!
  await act(async()=>pick.click())
  if(approve){
    await vi.waitFor(()=>expect(download).toHaveBeenCalledTimes(1))
    expect(document.querySelector('[aria-label="已烘焙外观的图层"]')?.textContent).toContain('Baked image')
  } else {
    expect(download).not.toHaveBeenCalled()
    expect(document.querySelector('[data-testid="sketch-export-review"]')).toBeNull()
  }
  expect(JSON.stringify(editor!.state.doc)).toBe(before)
})

test('#5527 applies the reviewed mesh resolution to the combined copy', async () => {
  await render()
  vi.mocked(exportSketchReportInWorker).mockRejectedValue(new Error('unsupported lossless conversion: Sketch cannot preserve image transform/adjust'))
  vi.mocked(exportSketchImageAppearanceInWorker).mockClear()
  vi.mocked(download).mockClear()
  const affectedLayers = [{ layerId: 'n', layerName: 'Baked image', paintId: 'fill', size: [64,52] as [number,number] }]
  vi.mocked(exportSketchImageAppearanceInWorker)
    .mockRejectedValueOnce(new Error('Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular` [sketch-refusal:font-conflict]'))
    .mockResolvedValueOnce({ bytes: new Uint8Array([1]), affectedLayers, notices: ['Sketch: duplicate-embedded-font-dropped:Poppins-Regular', 'Sketch: fill-mesh-rasterized:512x512'] })
    .mockResolvedValueOnce({ bytes: new Uint8Array([2]), affectedLayers, notices: ['Sketch: duplicate-embedded-font-dropped:Poppins-Regular', 'Sketch: fill-mesh-rasterized:1024x1024'] })
  const before = JSON.stringify(editor!.state.doc)
  await exportSketchFromMenu()
  await act(async()=>button('保留外观并导出').click())
  await vi.waitFor(()=>expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Poppins-Regular'))
  await act(async()=>button('保留外观并审核字体去重').click())
  await vi.waitFor(()=>expect(document.querySelector('[data-testid="sketch-export-review"]')).not.toBeNull())
  const review = document.querySelector('[data-testid="sketch-export-review"]')!
  expect(review.querySelector('select')).toBeNull()
  const resolution = review.querySelector<HTMLButtonElement>('[role="combobox"]')!
  await act(async()=>{ resolution.click() })
  await act(async()=>{
    document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="1024"]')!.click()
  })
  expect(resolution.dataset.value).toBe('1024')
  expect(download).not.toHaveBeenCalled()
  await act(async()=>[...review.querySelectorAll<HTMLButtonElement>('button')].find(b=>b.textContent?.includes('继续导出'))!.click())
  await vi.waitFor(()=>expect(download).toHaveBeenCalledTimes(1))
  expect(exportSketchImageAppearanceInWorker).toHaveBeenCalledTimes(3)
  expect(vi.mocked(exportSketchImageAppearanceInWorker).mock.calls[2].slice(2)).toEqual([true,1024])
  expect(JSON.stringify(editor!.state.doc)).toBe(before)
})

test('#5527 a changed document invalidates the combined continuation', async () => {
  await render()
  vi.mocked(exportSketchReportInWorker).mockRejectedValue(new Error('unsupported lossless conversion: Sketch cannot preserve image transform/adjust'))
  vi.mocked(exportSketchImageAppearanceInWorker).mockClear()
  vi.mocked(download).mockClear()
  vi.mocked(exportSketchImageAppearanceInWorker).mockRejectedValueOnce(new Error('Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular` [sketch-refusal:font-conflict]'))
  await exportSketchFromMenu()
  await act(async()=>button('保留外观并导出').click())
  await vi.waitFor(()=>expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Poppins-Regular'))
  await act(async()=>editor!.change('QA document changed',draft=>{draft.name='New document name'}))
  await act(async()=>button('保留外观并审核字体去重').click())
  await vi.waitFor(()=>expect(document.querySelector('[role="dialog"]')).toBeNull())
  expect(exportSketchImageAppearanceInWorker).toHaveBeenCalledTimes(1)
  expect(download).not.toHaveBeenCalled()
  expect(editor!.state.doc.name).toBe('New document name')
})

test('#5842 preserve-appearance surfaces lossy notices and mesh resolution without a font conflict', async () => {
  await render()
  const affectedLayers = [{ layerId: 'n', layerName: 'Baked image', paintId: 'fill', size: [64, 52] as [number, number] }]
  vi.mocked(exportSketchReportInWorker).mockRejectedValue(new Error('unsupported lossless conversion: Sketch cannot preserve image transform/adjust'))
  vi.mocked(exportSketchImageAppearanceInWorker).mockReset()
  vi.mocked(download).mockClear()
  vi.mocked(exportSketchImageAppearanceInWorker)
    .mockResolvedValueOnce({
      bytes: new Uint8Array([1]),
      affectedLayers,
      notices: ['Sketch: effect-noise-omitted', 'Sketch: fill-mesh-rasterized:512x512'],
    })
    .mockResolvedValueOnce({
      bytes: new Uint8Array([2]),
      affectedLayers,
      notices: ['Sketch: effect-noise-omitted', 'Sketch: fill-mesh-rasterized:1024x1024'],
    })
  await exportSketchFromMenu()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('默认导出已拒绝'))
  await act(async () => button('保留外观并导出').click())
  await vi.waitFor(() => expect(document.querySelector('[data-testid="sketch-export-review"]')).not.toBeNull())
  const review = document.querySelector('[data-testid="sketch-export-review"]')!
  expect(review.textContent).toContain('过程噪声')
  const resolution = review.querySelector<HTMLButtonElement>('[role="combobox"]')!
  await act(async () => { resolution.click() })
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="1024"]')!.click()
  })
  expect(download).not.toHaveBeenCalled()
  await act(async () => [...review.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('继续导出'))!.click())
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  expect(exportSketchImageAppearanceInWorker).toHaveBeenCalledTimes(2)
  expect(vi.mocked(exportSketchImageAppearanceInWorker).mock.calls[1].slice(2)).toEqual([false, 1024])
  expect(editor!.state.message).toContain('过程噪声')
})

test('#5842 secondary non-font refusal closes preserve-appearance dialog instead of looping', async () => {
  await render()
  vi.mocked(exportSketchReportInWorker).mockRejectedValue(new Error('unsupported lossless conversion: Sketch cannot preserve image transform/adjust'))
  vi.mocked(exportSketchImageAppearanceInWorker).mockReset()
  vi.mocked(download).mockClear()
  vi.mocked(exportSketchImageAppearanceInWorker).mockRejectedValueOnce(new Error(
    'unsupported lossless conversion: Sketch parametric arc export requires an explicit vector conversion [sketch-refusal:parametric-arc]',
  ))
  await exportSketchFromMenu()
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('默认导出已拒绝'))
  await act(async () => button('保留外观并导出').click())
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  expect(exportSketchImageAppearanceInWorker).toHaveBeenCalledTimes(1)
  expect(download).not.toHaveBeenCalled()
  expect(editor!.state.message).toContain('参数圆弧')
})

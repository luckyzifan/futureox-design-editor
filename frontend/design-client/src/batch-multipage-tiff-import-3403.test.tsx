// #3403 — mounted production App owns the real batch import path: DOM drop /
// place-image events -> App pending TIFF queue -> TiffPagePickerDialog ->
// WASM page extraction -> Editor commit. Graphics-device and persistence
// boundaries are replaced; the kernel is the real test WASM initialized by
// test-setup. jsdom only; no Electron/GPU claim.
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

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

/** Build a valid classic uncompressed little-endian multi-page RGB8 TIFF in pure JS. */
function buildMultiPageRgbTiff(pages: Array<{ width: number; height: number; rgb: [number, number, number] }>): Uint8Array<ArrayBuffer> {
  const parts: Uint8Array<ArrayBuffer>[] = []
  const u16 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff])
  const u32 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff])
  const entry = (tag: number, type: number, count: number, val: number) => {
    const out = new Uint8Array(12)
    out.set(u16(tag), 0)
    out.set(u16(type), 2)
    out.set(u32(count), 4)
    out.set(type === 3 && count === 1 ? u16(val) : u32(val), 8)
    return out
  }
  parts.push(new Uint8Array([0x49, 0x49, 42, 0, 8, 0, 0, 0]))
  let offset = 8
  for (let i = 0; i < pages.length; i++) {
    const { width, height, rgb } = pages[i]
    const numEntries = 10
    const ifdSize = 2 + numEntries * 12 + 4
    const bpsOffset = offset + ifdSize
    const bpsSize = 6
    const pixelOffset = bpsOffset + bpsSize
    const pixelBytes = width * height * 3
    const nextIfdOffset = i + 1 < pages.length ? pixelOffset + pixelBytes : 0

    const ifd = new Uint8Array(ifdSize)
    ifd.set(u16(numEntries), 0)
    const tags = [
      entry(256, 4, 1, width),
      entry(257, 4, 1, height),
      entry(258, 3, 3, bpsOffset),
      entry(259, 3, 1, 1),
      entry(262, 3, 1, 2),
      entry(273, 4, 1, pixelOffset),
      entry(274, 3, 1, 1),
      entry(277, 3, 1, 3),
      entry(278, 4, 1, height),
      entry(279, 4, 1, pixelBytes),
    ]
    tags.forEach((t, idx) => ifd.set(t, 2 + idx * 12))
    ifd.set(u32(nextIfdOffset), 2 + numEntries * 12)

    const bps = new Uint8Array([8, 0, 8, 0, 8, 0])
    const pixels = new Uint8Array(pixelBytes)
    for (let p = 0; p < width * height; p++) {
      pixels[p * 3] = rgb[0]
      pixels[p * 3 + 1] = rgb[1]
      pixels[p * 3 + 2] = rgb[2]
    }
    parts.push(ifd, bps, pixels)
    offset = pixelOffset + pixelBytes
  }
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(total)
  let cursor = 0
  for (const part of parts) {
    out.set(part, cursor)
    cursor += part.length
  }
  return out
}

type PageSpec = { width: number; height: number; rgb: [number, number, number] }
const A_PAGES: PageSpec[] = [
  { width: 11, height: 13, rgb: [229, 33, 57] },
  { width: 12, height: 14, rgb: [94, 143, 53] },
]
const B_PAGES: PageSpec[] = [
  { width: 11, height: 13, rgb: [34, 68, 204] },
  { width: 12, height: 14, rgb: [202, 164, 19] },
  { width: 13, height: 15, rgb: [151, 88, 176] },
]
const A_LAYERS = A_PAGES.map((page, index) => ({ name: `A - Page ${index + 1}`, width: page.width, height: page.height }))
const B_LAYERS = B_PAGES.map((page, index) => ({ name: `B - Page ${index + 1}`, width: page.width, height: page.height }))

function tiffFile(name: string, pages: PageSpec[]): File {
  return new File([buildMultiPageRgbTiff(pages)], name, { type: 'image/tiff' })
}

let dom: any, root: Root, editor: Editor | undefined, errors: unknown[][], mount: HTMLDivElement

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent',
    'KeyboardEvent', 'localStorage', 'File', 'Blob', 'FileReader', 'DOMException',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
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
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) {
    editor ??= this
    return set.call(this, patch)
  })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  mount = document.createElement('div')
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

const shell = () => document.querySelector<HTMLElement>('.app-shell')!
const dialog = () => document.querySelector<HTMLElement>('[data-testid="tiff-page-picker-dialog"]')

async function settle(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i++) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  }
  expect(check()).toBe(true)
}

async function enterEditor() {
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('继续编辑'))!
  expect(resume.disabled).toBe(false)
  await act(async () => {
    resume.click()
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await settle(() => shell()?.getAttribute('data-editor-ready') === 'true')
}

async function dropFiles(files: File[]) {
  await act(async () => {
    const event = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'dataTransfer', { value: { files, types: ['Files'] } })
    Object.defineProperty(event, 'clientX', { value: 200 })
    Object.defineProperty(event, 'clientY', { value: 160 })
    shell().dispatchEvent(event)
  })
}

async function choosePlaceFiles(files: File[]) {
  const input = document.querySelector<HTMLInputElement>('[data-testid="place-image-input"]')!
  expect(input).not.toBeNull()
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
}

async function expectPicker(fileName: string, pageCount: number) {
  await settle(() => dialog() !== null && (dialog()?.textContent ?? '').includes(fileName))
  const current = dialog()!
  expect(current.textContent).toContain(fileName)
  expect(current.querySelectorAll('[data-testid^="tiff-page-option-"]')).toHaveLength(pageCount)
}

async function confirmPicker() {
  const current = dialog()!
  const confirm = current.querySelector<HTMLButtonElement>('[data-testid="tiff-page-picker-confirm"]')!
  expect(confirm.disabled).toBe(false)
  await act(async () => {
    confirm.click()
    await new Promise(resolve => setTimeout(resolve, 10))
  })
}

async function cancelPicker() {
  const current = dialog()!
  const cancel = [...current.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.trim() === '取消')!
  expect(cancel).toBeDefined()
  await act(async () => {
    cancel.click()
    await new Promise(resolve => setTimeout(resolve, 10))
  })
}

function importedLayers() {
  return Object.values(editor!.state.doc.nodes)
    .filter(node => /\s-\sPage \d+$/.test(node.name))
    .map(node => ({
      name: node.name,
      width: node.width,
      height: node.height,
      y: node.transform?.[5] ?? 0,
      image: node.fills[0]?.kind === 'image' ? node.fills[0].image ?? '' : '',
    }))
}

function expectImportedLayers(expected: Array<{ name: string; width: number; height: number }>) {
  const layers = importedLayers()
  expect(layers.map(({ name, width, height }) => ({ name, width, height }))).toEqual(expected)
  const images = layers.map(layer => layer.image)
  expect(images.every(uri => uri.startsWith('data:image/png;base64,'))).toBe(true)
  expect(new Set(images).size).toBe(images.length)
  return layers
}

test('#3403 drop batch [A, B] shows a page picker for each multi-page TIFF in order and imports every page', async () => {
  await enterEditor()
  await dropFiles([tiffFile('A.tiff', A_PAGES), tiffFile('B.tiff', B_PAGES)])

  await expectPicker('A.tiff', 2)
  expect(dialog()!.textContent).toContain('2 页')
  await confirmPicker()

  await expectPicker('B.tiff', 3)
  expect(dialog()!.textContent).toContain('3 页')
  await confirmPicker()

  await settle(() => dialog() === null)
  const layers = expectImportedLayers([...A_LAYERS, ...B_LAYERS])
  // The second file's row is cascaded below the first instead of overlapping it.
  expect(layers[2].y).toBeGreaterThan(layers[0].y)
})

test('#3403 reversed batch [B, A] keeps file order and imports all pages from both TIFFs', async () => {
  await enterEditor()
  await dropFiles([tiffFile('B.tiff', B_PAGES), tiffFile('A.tiff', A_PAGES)])

  await expectPicker('B.tiff', 3)
  await confirmPicker()

  await expectPicker('A.tiff', 2)
  await confirmPicker()

  await settle(() => dialog() === null)
  expectImportedLayers([...B_LAYERS, ...A_LAYERS])
})

test('#3403 cancelling one queued TIFF skips only that file and still opens the next picker', async () => {
  await enterEditor()
  await dropFiles([tiffFile('A.tiff', A_PAGES), tiffFile('B.tiff', B_PAGES)])

  await expectPicker('A.tiff', 2)
  await cancelPicker()

  await expectPicker('B.tiff', 3)
  await confirmPicker()

  await settle(() => dialog() === null)
  expectImportedLayers(B_LAYERS)
})

test('#3403 place-image picker with two multi-page TIFFs queues both pickers and imports all pages', async () => {
  await enterEditor()
  await choosePlaceFiles([tiffFile('A.tiff', A_PAGES), tiffFile('B.tiff', B_PAGES)])

  await expectPicker('A.tiff', 2)
  await confirmPicker()

  await expectPicker('B.tiff', 3)
  await confirmPicker()

  await settle(() => dialog() === null)
  expectImportedLayers([...A_LAYERS, ...B_LAYERS])
})

test('reloading a document retires the old multi-page TIFF queue even if its ids are reused', async () => {
  await enterEditor()
  await dropFiles([tiffFile('A.tiff', A_PAGES), tiffFile('B.tiff', B_PAGES)])
  await expectPicker('A.tiff', 2)
  const session = editor!.sessionGeneration
  await act(async () => { editor!.load(JSON.parse(JSON.stringify(editor!.state.doc))) })
  expect(editor!.sessionGeneration).not.toBe(session)
  expect(dialog()).toBeNull()
})

for (const route of ['drop', 'place', 'sketch-insert'] as const) {
  for (const reversed of [false, true]) for (const subset of [false, true]) {
    test(`#5983 unequal TIFF rows route=${route} reversed=${reversed} subset=${subset} do not overlap`, async () => {
      if (route === 'sketch-insert') interfacePreference.set({ uiMode: 'sketch' })
      await enterEditor()
      const shortPages: PageSpec[] = [
        { width: 25, height: 20, rgb: [224, 11, 22] },
        { width: 30, height: 15, rgb: [19, 111, 44] },
      ]
      const tallPages: PageSpec[] = [
        { width: 25, height: 160, rgb: [25, 120, 202] },
        { width: 30, height: 140, rgb: [141, 55, 80] },
      ]
      const sources = reversed
        ? [['Tall.tiff', tallPages], ['Short.tiff', shortPages]] as const
        : [['Short.tiff', shortPages], ['Tall.tiff', tallPages]] as const
      const files = sources.map(([name, pages]) => tiffFile(name, pages))
      if (route === 'drop') await dropFiles(files)
      else if (route === 'place') await choosePlaceFiles(files)
      else {
        const selector = '.sketch-window-tools input[type="file"][multiple]'
        await settle(() => !!document.querySelector(selector))
        const input = document.querySelector<HTMLInputElement>(selector)!
        Object.defineProperty(input, 'files', { configurable: true, value: files })
        await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
      }
      for (const [name] of sources) {
        await expectPicker(name, 2)
        if (subset) {
          const checkbox = dialog()!.querySelector<HTMLInputElement>('[data-testid="tiff-page-option-0"] input')!
          await act(async () => { checkbox.click() })
        }
        await confirmPicker()
      }
      await settle(() => dialog() === null)
      const layers = importedLayers()
      const perRow = subset ? 1 : 2
      expect(layers).toHaveLength(perRow * 2)
      expect(layers.every(layer => layer.image.startsWith('data:image/png;base64,'))).toBe(true)
      const firstBottom = Math.max(...layers.slice(0, perRow).map(layer => layer.y + layer.height))
      const secondTop = Math.min(...layers.slice(perRow).map(layer => layer.y))
      // Choosing a smaller page can leave additional spacing but never overlap.
      if (subset) expect(secondTop - firstBottom).toBeGreaterThanOrEqual(24 - 1e-6)
      else expect(secondTop - firstBottom).toBeCloseTo(24, 6)
    })
  }
}

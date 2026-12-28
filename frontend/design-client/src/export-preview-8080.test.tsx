// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer'
import { act, useSyncExternalStore } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ExportAssetPreviewModal } from './app-status-chrome'
import { ExportOwner } from './export-ownership'
import { freezeOwnedDocument } from './immutable-document'
import { blank } from './model'
import { resourceLimits } from './resource-budget'
import { crc32 } from './shared/checksums'
import { installTestGlobals } from './test-dom'

// Header-only fixtures exercise the decode decision without allocating a full raster.
function header(width: number, height: number, depth = 8) {
  const bytes = new Uint8Array(33)
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width)
  view.setUint32(20, height)
  bytes.set([depth, 6, 0, 0, 0], 24)
  view.setUint32(29, crc32(bytes.subarray(12, 29)))
  return bytes
}

const state = { doc: blank(), page: 'page', selection: [], version: 0 }
const editor = { state, sessionGeneration: 1, subscribe: () => () => {} }
const urls = { createObjectURL: vi.fn((_blob: Blob) => 'blob:original'), revokeObjectURL: vi.fn() }
let root: Root
let owner: ExportOwner

function Preview({ locale }: { locale: 'zh-CN' | 'en' }) {
  const asset = useSyncExternalStore(owner.subscribe, owner.getSnapshot)
  return asset && <ExportAssetPreviewModal asset={asset} locale={locale} onClose={() => owner.close()} />
}

beforeEach(async () => {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true, Blob: NodeBlob })
  freezeOwnedDocument(state.doc)
  owner = new ExportOwner(urls)
  owner.activate(editor)
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Preview locale="en" />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  owner.dispose()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

async function publish(blob: Blob, name = 'page.png') {
  await act(async () => {
    const request = owner.begin(editor, 'menu:' + name)
    if (!request) throw Error('missing request')
    // A plan for an earlier crop must never override the actual encoded dimensions.
    const result = { blob, name, width: 1, height: 1, maxPreviewPixels: Number.MAX_SAFE_INTEGER }
    expect(owner.publish(request, result)).toBe(true)
  })
}

test('#8080 oversized PNG never mounts an image and keeps the exact download until close', async () => {
  const bytes = header(8192, Math.floor(resourceLimits().maxPreviewPixels / 8192) + 1)
  const blob = new Blob([bytes], { type: 'image/png' })
  const slice = vi.spyOn(blob, 'slice')
  const readAll = vi.spyOn(blob, 'arrayBuffer')
  await publish(blob)
  expect(document.querySelector('img')).toBeNull()
  expect(slice).toHaveBeenCalledExactlyOnceWith(0, 33)
  expect(readAll).not.toHaveBeenCalled()
  expect(document.querySelector('[role=status]')?.textContent).toContain('preview limit')
  expect(urls.createObjectURL.mock.calls[0][0]).toBe(blob)
  expect(document.querySelector('a')?.getAttribute('href')).toBe('blob:original')
  expect(document.querySelector('a')?.download).toBe('page.png')
  await act(async () => root.render(<Preview locale="zh-CN" />))
  expect(document.querySelector('[role=status]')?.textContent).toContain('预览上限')
  await act(async () => document.querySelector('button')?.click())
  expect(urls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:original')
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

test.each([8, 16])('#8080 %i-bit PNG at the host limit reuses the download URL', async depth => {
  const blob = new Blob([header(8192, Math.floor(resourceLimits().maxPreviewPixels / 8192), depth)], { type: 'image/png' })
  await publish(blob)
  expect(document.querySelector('img')?.getAttribute('src')).toBe('blob:original')
  expect(urls.createObjectURL).toHaveBeenCalledTimes(1)
})

test('#8080 a late header cannot expose the previous image or overwrite a replacement', async () => {
  const blob = new Blob([header(4, 4)], { type: 'image/png' })
  let complete!: (bytes: ArrayBuffer) => void
  const pending = new Promise<ArrayBuffer>(resolve => { complete = resolve })
  vi.spyOn(blob, 'slice').mockReturnValue(Object.assign(new Blob(), { arrayBuffer: () => pending }))
  await publish(blob)
  expect(document.querySelector('img')).toBeNull()
  await publish(new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'second.svg')
  const current = owner.getSnapshot()
  await act(async () => complete(header(8192, 8192).buffer))
  expect(owner.getSnapshot()).toBe(current)
  expect(document.querySelector('a')?.download).toBe('second.svg')
  expect(document.querySelector('img')?.getAttribute('src')).toBe('blob:original')
  expect(urls.revokeObjectURL).toHaveBeenCalledTimes(1)
})

test('#8080 truncated, corrupt and unreadable headers never enter image decode', async () => {
  const bad = header(128, 128)
  bad[19] ^= 1
  const failed = new Blob()
  vi.spyOn(failed, 'slice').mockImplementation(() => { throw Error('unavailable') })
  for (const blob of [new Blob([bad]), new Blob([header(0, 1)]), new Blob([bad.slice(0, 24)]), failed]) {
    await publish(blob)
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('[role=status]')?.textContent).toContain('PNG dimensions')
  }
})

test('#8080 a large page releases its idle export worker and the next page can preview normally', async () => {
  const dispose = vi.fn()
  const factory = vi.fn(() => ({ dispose }))
  for (const width of [8192, 32, 32]) {
    await act(async () => {
      const request = owner.begin(editor, 'menu:png')
      if (!request) throw Error('missing request')
      const result = await owner.runWithSession(request, factory, async () => ({
        blob: new Blob([header(width, width)], { type: 'image/png' }), name: 'page.png',
      }))
      expect(owner.publish(request, result)).toBe(true)
    })
    expect(dispose).toHaveBeenCalledTimes(1)
    expect(!!document.querySelector('img')).toBe(width === 32)
  }
  expect(factory).toHaveBeenCalledTimes(2)
})

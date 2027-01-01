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
const editor = { state, sessionGeneration: 1, propertyPreviewActive: false, subscribe: () => () => {} }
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

async function pendingPageHeader(factory: () => { dispose(): void }, side = 8192) {
  const bytes = header(side, side)
  const blob = new Blob([bytes], { type: 'image/png' })
  let complete!: (bytes: ArrayBuffer) => void
  const pending = new Promise<ArrayBuffer>(resolve => { complete = resolve })
  const read = vi.fn(() => pending)
  vi.spyOn(blob, 'slice').mockReturnValue(Object.assign(new Blob(), { arrayBuffer: read }))
  await act(async () => {
    const request = owner.begin(editor, 'menu:png')
    if (!request) throw Error('missing request')
    const result = await owner.runWithSession(request, factory, async () => ({ blob, name: 'first.png' }))
    expect(owner.publish(request, result)).toBe(true)
  })
  expect(read).toHaveBeenCalledTimes(1)
  expect(owner.getSnapshot()?.pngPreview).toBe('checking')
  return async () => {
    complete(bytes.buffer)
    await pending
    await Promise.resolve() // let the status handler run before the next export settles
  }
}

test.each([8192, 32])('#8080 closing before the %i px header arrives retires only oversized idle work', async side => {
  const dispose = vi.fn()
  const finish = await pendingPageHeader(() => ({ dispose }), side)
  await act(async () => document.querySelector('button')?.click())
  expect(owner.getSnapshot()).toBeNull()
  expect(dispose).not.toHaveBeenCalled()
  const update = vi.fn()
  const unsubscribe = owner.subscribe(update)
  try {
    await act(finish)
    expect(dispose).toHaveBeenCalledTimes(side === 8192 ? 1 : 0)
    expect(owner.getSnapshot()).toBeNull()
    expect(update).not.toHaveBeenCalled()
    expect(urls.revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:original')
  } finally { unsubscribe() }
})

test('#8080 changing page before the header arrives releases the original idle worker', async () => {
  const dispose = vi.fn()
  const finish = await pendingPageHeader(() => ({ dispose }))
  await act(async () => owner.activate({ ...editor, state: { ...state, page: 'next' } }))
  expect(owner.getSnapshot()).toBeNull()
  expect(dispose).not.toHaveBeenCalled()
  await act(finish)
  expect(dispose).toHaveBeenCalledTimes(1)
  expect(owner.getSnapshot()).toBeNull()
})

test.each(['active', 'idle', 'replacement'])('#8080 a late oversized header cannot retire the next %s export', async phase => {
  const dispose = vi.fn()
  const factory = vi.fn(() => ({ dispose }))
  const finish = await pendingPageHeader(factory)
  if (phase === 'replacement') {
    await act(async () => { owner.dispose(); owner.activate(editor) })
    expect(dispose).toHaveBeenCalledTimes(1)
    dispose.mockClear()
  }
  await act(async () => {
    const request = owner.begin(editor, 'menu:png')
    if (!request) throw Error('missing request')
    const result = await owner.runWithSession(request, factory, async () => {
      if (phase === 'active') {
        await finish()
        expect(dispose).not.toHaveBeenCalled()
      }
      return { name: 'second.png', blob: new Blob([header(32, 32)], { type: 'image/png' }) }
    })
    expect(owner.publish(request, result)).toBe(true)
  })
  const second = owner.getSnapshot()
  if (phase !== 'active') await act(finish)
  expect(factory).toHaveBeenCalledTimes(phase === 'replacement' ? 2 : 1)
  expect(dispose).not.toHaveBeenCalled()
  expect(owner.getSnapshot()).toBe(second)
  expect(document.querySelector('a')?.download).toBe('second.png')
  expect(document.querySelector('img')).not.toBeNull()
})

test.each(['menu:fig', 'menu:sketch', 'color:8-bit', 'clipboard:png', 'layer-export'])(
  '#8080 %s retires the previous idle PNG session before the next export starts', async key => {
    const dispose = vi.fn()
    const finishHeader = await pendingPageHeader(() => ({ dispose }), 32)
    const separate = key === 'clipboard:png' || key === 'layer-export'
    const target = separate ? new ExportOwner(urls) : owner
    if (separate) target.activate(editor)
    try {
      await act(async () => {
        const next = target.begin(editor, key)
        if (!next) throw Error('missing request')
        expect(dispose).toHaveBeenCalledOnce()
        expect(next.isCurrent()).toBe(true)
        target.finish(next)
      })
      await act(finishHeader)
      // Reclaiming a worker must not destroy another owner's finished download.
      expect(owner.getSnapshot()?.url).toBe(separate ? 'blob:original' : undefined)
      expect(urls.revokeObjectURL).toHaveBeenCalledTimes(separate ? 0 : 1)
      expect(dispose).toHaveBeenCalledOnce()
    } finally { if (separate) target.dispose() }
  },
)

test('#8080 other editors and refused requests leave an idle PNG session reusable', async () => {
  const dispose = vi.fn()
  const factory = vi.fn(() => ({ dispose }))
  const finishHeader = await pendingPageHeader(factory)
  const other = new ExportOwner(urls)
  const foreign = { ...editor }
  other.activate(foreign)
  try {
    const isolated = other.begin(foreign, 'menu:fig')
    if (!isolated) throw Error('missing request')
    other.finish(isolated)
    editor.propertyPreviewActive = true
    try { expect(owner.begin(editor, 'menu:fig')).toBeNull() }
    finally { editor.propertyPreviewActive = false }
    expect(dispose).not.toHaveBeenCalled()
    await act(async () => {
      const again = owner.begin(editor, 'menu:png')
      if (!again) throw Error('missing request')
      await owner.runWithSession(again, factory, async () => 'ok')
      owner.finish(again)
    })
    await act(finishHeader)
    expect(factory).toHaveBeenCalledOnce()
    expect(dispose).not.toHaveBeenCalled()
  } finally { other.dispose() }
})

test('#8080 a different owner cannot retire an in-flight PNG on the same editor', async () => {
  const other = new ExportOwner(urls)
  other.activate(editor)
  const dispose = vi.fn()
  try {
    await act(async () => {
      const png = owner.begin(editor, 'menu:png')!
      await owner.runWithSession(png, () => ({ dispose }), async () => {
        const selection = other.begin(editor, 'layer-export')!
        expect(selection.isCurrent()).toBe(true)
        expect(png.isCurrent()).toBe(true)
        expect(dispose).not.toHaveBeenCalled()
        other.finish(selection)
      })
      owner.finish(png)
      expect(dispose).not.toHaveBeenCalled()
      const next = other.begin(editor, 'layer-export')!
      expect(dispose).toHaveBeenCalledOnce()
      other.finish(next)
    })
  } finally { other.dispose() }
})

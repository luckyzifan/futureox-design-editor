// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { openAppImportDialog, type AppImportDialogContext } from './app-import-dialog'
import type { DesktopBridge, DesktopOpenDialogResult, DesktopResult } from './desktop'
import { bytesForFile, pickedFilesToFiles } from './host-picked-files'

async function readFileBytes(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === 'function') return new Uint8Array(await file.arrayBuffer())
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer))
    reader.onerror = () => reject(reader.error ?? new Error('File read failed'))
    reader.readAsArrayBuffer(file)
  })
}

function desktopWithOpenDialog(
  openFileDialog: () => Promise<DesktopResult<DesktopOpenDialogResult>>,
): DesktopBridge {
  return { version: 1, platform: 'linux', openFileDialog } as unknown as DesktopBridge
}

function importContext(overrides: Partial<AppImportDialogContext> = {}): AppImportDialogContext {
  return {
    desktop: undefined,
    desktopSession: undefined,
    locale: 'en',
    showHome: false,
    canStart: () => true,
    invalidateImports: () => {},
    openLocalDesign: async () => false,
    handleDelegatedNativeOpen: async () => false,
    importDesignFile: async () => true,
    importImageFiles: async () => {},
    closeOrphanLargeResult: () => {},
    openHiddenFileInput: () => {},
    notifyCanvasRequired: () => {},
    ...overrides,
  }
}

test('pickedFilesToFiles snapshots Uint8Array bytes, name, MIME and size without copying or mutating input', async () => {
  const input = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const expected = Uint8Array.from(input)
  expect(bytesForFile(input)).toBe(input)

  const [file] = pickedFilesToFiles([{ displayName: 'photo.png', bytes: input }], () => 'image/png')
  expect(file.name).toBe('photo.png')
  expect(file.type).toBe('image/png')
  expect(file.size).toBe(expected.byteLength)
  expect(await readFileBytes(file)).toEqual(expected)
  expect(input).toEqual(expected)
  expect(input.buffer.byteLength).toBe(expected.byteLength)

  // File owns the bytes it snapshotted; mutating the caller buffer cannot alter it.
  input[0] = 0
  expect(await readFileBytes(file)).toEqual(expected)
})

test('pickedFilesToFiles preserves the exact offset/length slice of a subarray view', async () => {
  const pool = Uint8Array.from([0xee, 0x10, 0x20, 0x30, 0xff])
  const view = pool.subarray(1, 4)
  const expected = Uint8Array.from([0x10, 0x20, 0x30])
  expect(bytesForFile(view)).toBe(view)

  const [file] = pickedFilesToFiles([{ displayName: 'slice.bin', bytes: view }])
  expect(file.name).toBe('slice.bin')
  expect(file.type).toBe('')
  expect(file.size).toBe(expected.byteLength)
  expect(await readFileBytes(file)).toEqual(expected)
  expect(view).toEqual(expected)
  expect(pool).toEqual(Uint8Array.from([0xee, 0x10, 0x20, 0x30, 0xff]))

  view[0] = 0x99
  expect(await readFileBytes(file)).toEqual(expected)
})

test('SharedArrayBuffer-backed views take the copy fallback and keep an independent File snapshot', async () => {
  if (typeof SharedArrayBuffer !== 'function') return
  const pool = new Uint8Array(new SharedArrayBuffer(6))
  pool.set([0xaa, 0x01, 0x02, 0x03, 0x04, 0xbb])
  const view = pool.subarray(1, 5)
  const expected = Uint8Array.from([0x01, 0x02, 0x03, 0x04])

  const normalized = bytesForFile(view)
  expect(normalized).not.toBe(view)
  expect(normalized.buffer).toBeInstanceOf(ArrayBuffer)
  expect(normalized).toEqual(expected)
  expect(view).toEqual(expected)

  const [file] = pickedFilesToFiles([{ displayName: 'shared.bin', bytes: view }], () => 'application/octet-stream')
  expect(file.name).toBe('shared.bin')
  expect(file.type).toBe('application/octet-stream')
  expect(file.size).toBe(expected.byteLength)
  expect(await readFileBytes(file)).toEqual(expected)
  expect(pool).toEqual(Uint8Array.from([0xaa, 0x01, 0x02, 0x03, 0x04, 0xbb]))

  view[0] = 0x77
  expect(await readFileBytes(file)).toEqual(expected)
  expect(view).toEqual(Uint8Array.from([0x77, 0x02, 0x03, 0x04]))
})

test('non-Uint8Array array-like inputs are normalized to exact bytes', async () => {
  const input = [0x41, 0x42, 0x43] as unknown as Uint8Array
  const [file] = pickedFilesToFiles([{ displayName: 'list.bin', bytes: input }], () => 'application/octet-stream')
  expect(file.name).toBe('list.bin')
  expect(file.type).toBe('application/octet-stream')
  expect(file.size).toBe(3)
  expect(await readFileBytes(file)).toEqual(Uint8Array.from([0x41, 0x42, 0x43]))
  expect(input).toEqual([0x41, 0x42, 0x43])
})

test('detached input buffers fail closed instead of producing an empty File', () => {
  const buffer = new ArrayBuffer(4)
  const input = new Uint8Array(buffer)
  input.set([1, 2, 3, 4])
  const detachable = buffer as ArrayBuffer & { transfer?: () => ArrayBuffer }
  if (typeof detachable.transfer === 'function') detachable.transfer()
  else structuredClone(buffer, { transfer: [buffer] })
  expect(input.byteLength).toBe(0)
  expect(() => pickedFilesToFiles([{ displayName: 'detached.bin', bytes: input }])).toThrow(TypeError)
})

test('openAppImportDialog snapshots import and image dialog bytes with exact name, MIME and size', async () => {
  const importPool = Uint8Array.from([0xee, 0x7b, 0x7d, 0xff])
  const importView = importPool.subarray(1, 3)
  const importDesignFile = vi.fn(async (_file: File, _mode: 'open' | 'append') => true)
  expect(await openAppImportDialog('open', importContext({
    desktop: desktopWithOpenDialog(async () => ({
      status: 'ok', kind: 'import', displayName: 'part.bin', bytes: importView,
    })),
    importDesignFile,
  }))).toBe(true)
  expect(importDesignFile).toHaveBeenCalledOnce()
  const [importedFile, importedMode] = importDesignFile.mock.calls[0]
  expect(importedMode).toBe('open')
  expect(importedFile.name).toBe('part.bin')
  expect(importedFile.type).toBe('')
  expect(importedFile.size).toBe(2)
  expect(await readFileBytes(importedFile)).toEqual(Uint8Array.from([0x7b, 0x7d]))
  expect(importView).toEqual(Uint8Array.from([0x7b, 0x7d]))
  expect(importPool).toEqual(Uint8Array.from([0xee, 0x7b, 0x7d, 0xff]))

  const imagePool = Uint8Array.from([0xaa, 0x89, 0x50, 0xbb])
  const imageView = imagePool.subarray(1, 3)
  const importImageFiles = vi.fn(async (_files: File[]) => {})
  expect(await openAppImportDialog('open', importContext({
    desktop: desktopWithOpenDialog(async () => ({
      status: 'ok', kind: 'image', displayName: 'icon.png', bytes: imageView,
    })),
    importImageFiles,
  }))).toBe(true)
  expect(importImageFiles).toHaveBeenCalledOnce()
  const imageFile = importImageFiles.mock.calls[0][0][0]
  expect(imageFile.name).toBe('icon.png')
  expect(imageFile.type).toBe('image/png')
  expect(imageFile.size).toBe(2)
  expect(await readFileBytes(imageFile)).toEqual(Uint8Array.from([0x89, 0x50]))
  expect(imageView).toEqual(Uint8Array.from([0x89, 0x50]))
  expect(imagePool).toEqual(Uint8Array.from([0xaa, 0x89, 0x50, 0xbb]))
})

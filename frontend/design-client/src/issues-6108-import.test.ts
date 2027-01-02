// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test, vi } from 'vitest'
import { openAppImportDialog, type AppImportDialogContext } from './app-import-dialog'
import type { DesktopBridge, DesktopOpenDialogResult, DesktopResult } from './desktop'
import { openDelegatedDialogFiles } from './dialog-import'
import { openDroppedBatch } from './drop-batch'
import { importPickedFiles } from './picked-file-import'
import { openDroppedHomeFiles } from './local-home-meta'

const bytes = (value: number) => new Uint8Array([value])

function context(overrides: Partial<AppImportDialogContext> = {}): AppImportDialogContext {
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

function desktopWithOpenDialog(
  openFileDialog: () => Promise<DesktopResult<DesktopOpenDialogResult>>,
): DesktopBridge {
  return { version: 1, platform: 'linux', openFileDialog } as unknown as DesktopBridge
}

test('#6108 multi-select native dialog imports every selected design into independent tabs', async () => {
  const importDesignFile = vi.fn(async (_file: File, _mode: 'open' | 'append', _options?: { openInNewTab?: boolean }) => true)
  const opened = await openAppImportDialog('open', context({
    desktop: desktopWithOpenDialog(async () => ({
      status: 'ok',
      kind: 'files',
      files: [
        { kind: 'import', displayName: 'a.sketch', bytes: bytes(1) },
        { kind: 'import', displayName: 'b.fig', bytes: bytes(2) },
      ],
    })),
    importDesignFile,
  }))
  expect(opened).toBe(true)
  expect(importDesignFile).toHaveBeenCalledTimes(2)
  expect(importDesignFile.mock.calls.map(call => [call[0].name, call[1], call[2]])).toEqual([
    ['a.sketch', 'open', { openInNewTab: true }],
    ['b.fig', 'open', { openInNewTab: true }],
  ])

  // One bad file must not swallow the remaining selections or their error summary.
  const partial = vi.fn(async (file: File) => {
    if (file.name === 'bad.fig') throw new Error('corrupt archive')
    return true
  })
  await expect(openAppImportDialog('open', context({
    desktop: desktopWithOpenDialog(async () => ({
      status: 'ok',
      kind: 'files',
      files: [
        { kind: 'import', displayName: 'good.sketch', bytes: bytes(3) },
        { kind: 'import', displayName: 'bad.fig', bytes: bytes(4) },
        { kind: 'import', displayName: 'also-good.fd', bytes: bytes(5) },
      ],
    })),
    importDesignFile: partial,
  }))).rejects.toThrow(/bad\.fig: corrupt archive/)
  expect(partial.mock.calls.map(call => call[0].name)).toEqual(['good.sketch', 'bad.fig', 'also-good.fd'])
})

test('#6108 multiple .fd and delegated files open as new tabs and release dialog grants', async () => {
  const releaseDocument = vi.fn(async () => ({ status: 'ok' as const }))
  const importDesignFile = vi.fn(async (_file: File, _mode: 'open' | 'append', _options?: { openInNewTab?: boolean }) => true)
  const handleDelegatedNativeOpen = vi.fn(async () => true)
  const opened = await openDelegatedDialogFiles([
    { kind: 'fd', handle: 'grant-a', displayName: 'a.fd', documentJson: '{"id":"a"}' },
    { kind: 'import', displayName: 'b.svg', bytes: bytes(7) },
  ], {
    locale: 'en',
    desktop: { releaseDocument } as unknown as DesktopBridge,
    importDesignFile,
    handleDelegatedNativeOpen,
  })
  expect(opened).toBe(true)
  expect(releaseDocument).toHaveBeenCalledWith({ handle: 'grant-a', forget: true })
  expect(importDesignFile).toHaveBeenCalledWith(expect.objectContaining({ name: 'a.json' }), 'open', { openInNewTab: true })
  expect(handleDelegatedNativeOpen).toHaveBeenCalledWith(
    expect.objectContaining({ kind: 'import', displayName: 'b.svg' }),
    { throwOnError: true, openInNewTab: true },
  )
})

test('a missing FD payload releases its dialog grant and the next file still opens', async () => {
  const releaseDocument = vi.fn(async () => ({ status: 'ok' as const }))
  const importDesignFile = vi.fn(async () => true)
  await expect(openDelegatedDialogFiles([
    { kind: 'fd', handle: 'incomplete', displayName: 'bad.fd' },
    { kind: 'fd', handle: 'complete', displayName: 'good.fd', documentJson: '{}' },
  ], {
    locale: 'en', desktop: { releaseDocument } as unknown as DesktopBridge,
    importDesignFile, handleDelegatedNativeOpen: vi.fn(),
  })).rejects.toThrow(/bad\.fd/)
  expect(releaseDocument.mock.calls).toEqual([
    [{ handle: 'incomplete', forget: true }], [{ handle: 'complete', forget: true }],
  ])
  expect(importDesignFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'good.json' }), 'open', { openInNewTab: true })
})

test('#6108 picked file batches open every design in new tabs and report failures instead of stopping', async () => {
  const importDesignFile = vi.fn(async (file: File, _mode: 'open' | 'append', _options?: { openInNewTab?: boolean }) => file.name !== 'broken.sketch')
  const importImageFiles = vi.fn(async () => {})
  const notify = vi.fn()
  let home = false
  await importPickedFiles([
    new File([bytes(1)], 'one.sketch'),
    new File([bytes(2)], 'broken.sketch'),
    new File([bytes(3)], 'two.fig'),
  ], 'open', {
    hasOpenPickedFile: false,
    openPicked: async () => false,
    sessionError: () => undefined,
    importDesignFile,
    importImageFiles,
    showHome: () => home,
    setHomeError: () => {},
    notify,
    onFdOpened: () => {},
  })
  expect(importDesignFile.mock.calls.map(call => [call[0].name, call[2]])).toEqual([
    ['one.sketch', { openInNewTab: true }],
    ['broken.sketch', { openInNewTab: true }],
    ['two.fig', { openInNewTab: true }],
  ])
  expect(importImageFiles).not.toHaveBeenCalled()
  expect(notify).not.toHaveBeenCalled()

  // Append mode keeps appending to the active canvas; images on Home get the canvas prompt.
  home = true
  await importPickedFiles([new File([bytes(4)], 'photo.png')], 'open', {
    hasOpenPickedFile: false,
    openPicked: async () => false,
    sessionError: () => undefined,
    importDesignFile,
    importImageFiles,
    showHome: () => home,
    setHomeError: () => {},
    notify,
    onFdOpened: () => {},
  })
  expect(notify).toHaveBeenCalledWith('请先打开画布，再导入图片', { key: 'openCanvasBeforeImageImport' })
})

test('#6108 home batch drop continues after failures and routes notices to the active editor after Home unmounts', async () => {
  const opened: string[] = []
  const notices: string[] = []
  const homeErrors: string[] = []
  let home = true
  const skipped = [new File([bytes(1)], 'notes.txt')]
  const files = [new File([bytes(2)], 'one.fig'), new File([bytes(3)], 'bad.fig'), new File([bytes(4)], 'three.sketch')]
  const result = await openDroppedBatch(files, skipped, {
    locale: 'en',
    openOne: async file => {
      opened.push(file.name)
      if (file.name === 'one.fig') home = false
      return file.name !== 'bad.fig'
    },
    shouldStop: () => false,
    isHome: () => home,
    homeError: message => homeErrors.push(message),
    notify: message => notices.push(message),
  })
  expect(result).toBe('pending')
  expect(opened).toEqual(['one.fig', 'bad.fig', 'three.sketch'])
  expect(notices).toHaveLength(2)
  expect(notices[0]).toContain('notes.txt')
  expect(notices[1]).toContain('bad.fig')
  expect(homeErrors).toEqual([notices[0]])

  const failed: string[] = []
  expect(await openDroppedHomeFiles(
    files.slice(0, 2),
    async file => {
      if (file.name === 'bad.fig') throw new Error('decode failed')
      return true
    },
    undefined,
    file => failed.push(file.name),
  )).toBe('pending')
  expect(failed).toEqual(['bad.fig'])
})

test('#6108 hidden design file input accepts multiple selections', () => {
  const source = readFileSync(resolve(process.cwd(), 'src/App.tsx'), 'utf8')
  const input = source.slice(source.indexOf('ref={file}') - 30, source.indexOf('ref={file}') + 500)
  expect(input).toContain('multiple')
  expect(input).toContain('importPickedFiles')
})

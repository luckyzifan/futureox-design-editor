// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from './desktop'
import { filtersForAccept, HostFileInput } from './HostFileInput'

let mount: HTMLDivElement
let root: Root
const globalEnv = globalThis as unknown as Record<string, unknown>

beforeEach(() => {
  globalEnv.IS_REACT_ACT_ENVIRONMENT = true
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  vi.restoreAllMocks()
})

test('filtersForAccept translates extensions and MIME types into bounded host filters', () => {
  expect(filtersForAccept('image/png,image/jpeg')).toEqual([{ name: 'Files', extensions: ['png', 'jpg', 'jpeg'] }])
  expect(filtersForAccept('.fd,.sketch,.tokens.json')).toEqual([{ name: 'Files', extensions: ['fd', 'sketch', 'tokens.json'] }])
  expect(filtersForAccept('image/*')).toEqual([{ name: 'Files', extensions: ['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'svg', 'tif', 'tiff', 'heic', 'heif'] }])
  expect(filtersForAccept('')).toEqual([])
  expect(filtersForAccept('*/*')).toEqual([])
})

test('HostFileInput routes desktop clicks through pickFiles and converts bounded bytes to Files', async () => {
  const pickFiles = vi.fn(async () => ({
    status: 'ok' as const,
    files: [
      { displayName: 'photo.png', bytes: Uint8Array.from([1, 2, 3]), relativePath: 'folder/photo.png' },
    ],
  }))
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, renderPolicy: { cpuOnly: true }, pickFiles } as unknown as DesktopBridge,
  })
  const received: File[][] = []
  await act(async () => {
    root.render(<HostFileInput accept="image/png" multiple hidden data-testid="probe" onFiles={files => { received.push(files) }} />)
  })
  const input = mount.querySelector<HTMLInputElement>('input[data-testid="probe"]')!
  await act(async () => { input.click(); await Promise.resolve(); await Promise.resolve() })
  expect(pickFiles).toHaveBeenCalledTimes(1)
  expect(pickFiles).toHaveBeenCalledWith({ filters: [{ name: 'Files', extensions: ['png'] }], multiple: true })
  expect(received).toHaveLength(1)
  expect(received[0][0].name).toBe('photo.png')
  expect(received[0][0].type).toBe('image/png')
  expect(received[0][0].size).toBe(3)
  expect((received[0][0] as File & { webkitRelativePath?: string }).webkitRelativePath).toBe('folder/photo.png')
})

test('HostFileInput falls back to the native input when no desktop picker exists and preserves empty file changes', async () => {
  const received: File[][] = []
  await act(async () => {
    root.render(<HostFileInput accept=".json" hidden data-testid="probe" onFiles={files => { received.push(files) }} />)
  })
  const input = mount.querySelector<HTMLInputElement>('input[data-testid="probe"]')!
  const file = new File(['{}'], 'data.json', { type: 'application/json' })
  Object.defineProperty(input, 'files', { configurable: true, value: [file] })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(received.at(-1)?.[0].name).toBe('data.json')
  Object.defineProperty(input, 'files', { configurable: true, value: [] })
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(received.at(-1)).toEqual([])
})

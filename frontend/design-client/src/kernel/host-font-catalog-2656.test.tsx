// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge, DesktopFont, DesktopFontListing, DesktopResult } from '../desktop'
import { Editor } from '../engine'
import { blank, defaultTextStyle, node } from '../model'
import { SystemFontPicker } from '../SystemFontPicker'
import { FigmaFontPicker, resolveFontStyleResource, useUnifiedFontCatalog } from '../FigmaFontPicker'
import {
  createDesktopHostFontSource,
  invalidateDesktopHostFontCache,
  listAllDesktopFonts,
} from './host-font-resolver'

let root: Root
let mount: HTMLDivElement
const editors: Editor[] = []

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  mount.remove()
  editors.splice(0).forEach(editor => editor.dispose())
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  vi.restoreAllMocks()
})

function makeSketchDoc(fontName: string) {
  const doc = blank('Host font pagination')
  const text = node('text', 0, 0, 200, 40)
  text.id = 't1'
  text.text = 'Hello'
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  text.bindings = { sketchSourceFonts: JSON.stringify({ style: fontName }) }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  return doc
}

async function settle(check: () => boolean) {
  for (let i = 0; i < 60 && !check(); i += 1) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
    })
  }
  expect(check()).toBe(true)
}

test('listAllDesktopFonts paginates across complete:false pages for both cumulative and delta backends (#2656)', async () => {
  const f1: DesktopFont = { id: 'f1', family: 'Alpha', style: 'Regular', postscript: 'Alpha-Regular', index: 0 }
  const f2: DesktopFont = { id: 'f2', family: 'Beta', style: 'Regular', postscript: 'Beta-Regular', index: 0 }
  const f3: DesktopFont = { id: 'f3', family: 'Gamma', style: 'Regular', postscript: 'Gamma-Regular', index: 0 }

  // Cumulative pages (matching real Rust backend)
  let page = 0
  const cumulativeBridge: NonNullable<DesktopBridge['fonts']> = {
    list: vi.fn(async (): Promise<DesktopResult<DesktopFontListing>> => {
      page += 1
      if (page === 1) return { status: 'ok', fonts: [f1], truncated: false, skippedCollections: 0, complete: false }
      if (page === 2) return { status: 'ok', fonts: [f1, f2], truncated: false, skippedCollections: 0, complete: false }
      return { status: 'ok', fonts: [f1, f2, f3], truncated: false, skippedCollections: 0, complete: true }
    }),
    read: vi.fn(),
  }
  const progressCounts: number[] = []
  const res1 = await listAllDesktopFonts(cumulativeBridge, {
    onProgress: found => progressCounts.push(found.length),
  })
  expect(res1.status).toBe('ok')
  if (res1.status === 'ok') {
    expect(res1.complete).toBe(true)
    expect(res1.fonts.map(f => f.id)).toEqual(['f1', 'f2', 'f3'])
  }
  expect(progressCounts).toEqual([1, 2])
  expect(cumulativeBridge.list).toHaveBeenCalledTimes(3)

  // Delta pages (non-overlapping fonts returned per page)
  let deltaPage = 0
  const deltaBridge: NonNullable<DesktopBridge['fonts']> = {
    list: vi.fn(async (): Promise<DesktopResult<DesktopFontListing>> => {
      deltaPage += 1
      if (deltaPage === 1) return { status: 'ok', fonts: [f1], truncated: false, skippedCollections: 0, complete: false }
      return { status: 'ok', fonts: [f2, f3], truncated: false, skippedCollections: 0, complete: true }
    }),
    read: vi.fn(),
  }
  const res2 = await listAllDesktopFonts(deltaBridge)
  expect(res2.status).toBe('ok')
  if (res2.status === 'ok') {
    expect(res2.fonts.map(f => f.id)).toEqual(['f1', 'f2', 'f3'])
  }
})

test('createDesktopHostFontSource paginates all pages, never pins failed/incomplete scans, and retries once on FONT_CHANGED (#2656)', async () => {
  const doc = makeSketchDoc('Gamma-Regular')
  const f1: DesktopFont = { id: 'f1', family: 'Alpha', style: 'Regular', postscript: 'Alpha-Regular', index: 0 }
  const f2Old: DesktopFont = { id: 'f2-old', family: 'Gamma', style: 'Regular', postscript: 'Gamma-Regular', index: 0 }
  const f2New: DesktopFont = { id: 'f2-new', family: 'Gamma', style: 'Regular', postscript: 'Gamma-Regular', index: 0 }

  let listCall = 0
  const list = vi.fn(async (): Promise<DesktopResult<DesktopFontListing>> => {
    listCall += 1
    // First attempt fails transiently — must NOT be pinned in cache
    if (listCall === 1) {
      return { status: 'error', code: 'BACKEND_TIMEOUT', message: 'slow scan' }
    }
    // Second attempt paginates across 2 pages and returns f2Old
    if (listCall === 2) {
      return { status: 'ok', fonts: [f1], truncated: false, skippedCollections: 0, complete: false }
    }
    return { status: 'ok', fonts: [f1, f2Old], truncated: false, skippedCollections: 0, complete: true }
  })
  const refresh = vi.fn(async (): Promise<DesktopResult<DesktopFontListing>> => ({
    status: 'ok',
    fonts: [f1, f2New],
    truncated: false,
    skippedCollections: 0,
    complete: true,
  }))

  const read = vi.fn(async ({ id }: { id: string }) => {
    if (id === 'f2-old') {
      return { status: 'error' as const, code: 'FONT_CHANGED', message: 'changed on disk' }
    }
    return {
      status: 'ok' as const,
      font: f2New,
      data: 'QUJDRA==',
      index: 0,
      sourceIndex: 0,
      extracted: false,
    }
  })

  const bridge: NonNullable<DesktopBridge['fonts']> = { list, refresh, read }
  const source = createDesktopHostFontSource(bridge)

  // First call fails transiently; returns empty '[]' without poisoning cache
  expect(await source(JSON.stringify(doc), doc)).toBe('[]')
  expect(list).toHaveBeenCalledTimes(1)

  // Second call paginates page 1 -> page 2 (finding f2Old), hits FONT_CHANGED,
  // invalidates cache, refreshes via bridge.refresh(), and resolves f2New!
  const payload = await source(JSON.stringify(doc), doc)
  expect(typeof payload).toBe('string')
  const parsed = JSON.parse(payload as string) as Array<{ postscript: string }>
  expect(parsed.map(item => item.postscript)).toEqual(['Gamma-Regular'])
  expect(list).toHaveBeenCalledTimes(3)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(read.mock.calls.map(([arg]) => arg.id)).toEqual(['f2-old', 'f2-new'])
})

test('SystemFontPicker paginates through complete:false pages instead of stopping at page 1 (#2656)', async () => {
  const f1: DesktopFont = { id: 'f1', family: 'First Page Font', style: 'Regular', postscript: 'FirstPage', index: 0 }
  const f2: DesktopFont = { id: 'f2', family: 'Second Page Font', style: 'Regular', postscript: 'SecondPage', index: 0 }
  let call = 0
  const list = vi.fn(async (): Promise<DesktopResult<DesktopFontListing>> => {
    call += 1
    if (call === 1) {
      return { status: 'ok', fonts: [f1], truncated: false, skippedCollections: 0, complete: false }
    }
    return { status: 'ok', fonts: [f1, f2], truncated: false, skippedCollections: 0, complete: true }
  })
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, fonts: { list, read: vi.fn() } },
  })

  const doc = blank('System picker pagination')
  const text = node('text', 0, 0, 160, 40)
  text.text = 'Hello'
  text.textStyle = { ...defaultTextStyle(), fontId: 'default' }
  doc.nodes[text.id] = text
  doc.pages[0].children.push(text.id)
  const editor = new Editor(doc)
  editor.select([text.id])
  editors.push(editor)

  await act(async () => {
    root.render(<SystemFontPicker editor={editor} ids={[text.id]} />)
  })
  const trigger = [...mount.querySelectorAll('button')].find(b => b.textContent?.includes('选择本机字体'))
  expect(trigger).toBeTruthy()
  act(() => { trigger!.click() })

  await settle(() => (mount.querySelector('[role="status"]')?.textContent ?? '').includes('2 个字体'))
  expect(list).toHaveBeenCalledTimes(2)
  expect(mount.textContent).toContain('Second Page Font')
})

test('FigmaFontPicker invalidates nativeCatalogCache on FONT_NOT_FOUND and external invalidation (#2656)', async () => {
  const fontV1: DesktopFont = { id: 'stale-id', family: 'CachedFace', style: 'Regular', postscript: 'CachedFace-Regular', index: 0 }
  const fontV2: DesktopFont = { id: 'fresh-id', family: 'FreshFace', style: 'Regular', postscript: 'FreshFace-Regular', index: 0 }
  let version = 1
  const list = vi.fn(async (): Promise<DesktopResult<DesktopFontListing>> => ({
    status: 'ok',
    fonts: [version === 1 ? fontV1 : fontV2],
    truncated: false,
    skippedCollections: 0,
    complete: true,
  }))
  const read = vi.fn(async () => ({
    status: 'error' as const,
    code: 'FONT_NOT_FOUND',
    message: 'Font removed from disk',
  }))
  const fontsBridge: NonNullable<DesktopBridge['fonts']> = { list, read }
  Object.defineProperty(window, 'coreDesktop', {
    configurable: true,
    value: { version: 1, fonts: fontsBridge },
  })

  const doc = makeSketchDoc('CachedFace-Regular')
  const editor = new Editor(doc)
  editors.push(editor)

  let latestCatalog: ReturnType<typeof useUnifiedFontCatalog> | undefined
  function Harness() {
    latestCatalog = useUnifiedFontCatalog({ activeFontId: 'default', activeWeight: 400 })
    return (
      <div>
        <FigmaFontPicker
          editor={editor}
          activeFontId="default"
          activeWeight={400}
          inlinePopover
          onSelectResolved={() => {}}
          onImportFiles={() => {}}
        />
        <span data-testid="local-families">{latestCatalog.localFonts.map(f => f.family).join(',')}</span>
      </div>
    )
  }

  await act(async () => { root.render(<Harness />) })
  // Open FigmaFontPicker popover to trigger loadLocalCatalog()
  const triggerBtn = mount.querySelector<HTMLButtonElement>('button.figma-font-trigger, button')!
  await act(async () => { triggerBtn.click() })
  await settle(() => (latestCatalog?.localFonts.map(f => f.family).join(',') ?? '') === 'CachedFace')
  expect(list).toHaveBeenCalledTimes(1)

  // Trigger stale font read via resolveFontStyleResource -> must invalidate BOTH caches!
  version = 2
  await expect(resolveFontStyleResource({
    key: 'local:stale-id',
    label: 'Regular',
    weight: 400,
    italic: false,
    source: 'local',
    localFont: { ...fontV1, index: 0 },
  }, undefined)).rejects.toThrow('Font removed from disk')

  // FigmaFontPicker nativeCatalogCache was cleared immediately via onDesktopFontCatalogInvalidated
  await act(async () => {})
  expect(latestCatalog!.localFonts).toEqual([])

  // Explicit external invalidation clears nativeCatalogCache immediately too after repopulation
  await act(async () => { triggerBtn.click() }) // close
  await act(async () => { triggerBtn.click() }) // reopen -> fetches v2
  await settle(() => (latestCatalog?.localFonts.map(f => f.family).join(',') ?? '') === 'FreshFace')

  await act(async () => { invalidateDesktopHostFontCache(fontsBridge) })
  expect(latestCatalog!.localFonts).toEqual([])
})

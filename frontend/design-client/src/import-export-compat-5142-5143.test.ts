// Real import-worker + real WASM regression tests for #5142 (duplicate embedded
// Poppins-Regular Sketch compatibility export) and #5143 (.fig thumbnail.png page
// preview above the old 1024-node cutoff). Runs real JS worker logic and real WASM
// codecs in Node; no Electron GUI claim.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { unzipSync, strFromU8 } from 'fflate'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest'
import { defaultColorSettings } from './color'
import { parseDocumentJson } from './document-compact-json'
import { import_sketch_json } from './generated/design-kernel/design_kernel'
import { blank, defaultTextStyle, effect, node, paint, type DesignDocument } from './model'
import {
  sketchExportFailureText,
  sketchExportFallbackKind,
  sketchExportNoticeText,
  sketchFontConflict,
} from './sketch-export-failure-text'

const poppinsRegularPath = fileURLToPath(new URL('../public/fonts/poppins/Poppins-Regular.ttf', import.meta.url))
const poppinsMediumPath = fileURLToPath(new URL('../public/fonts/poppins/Poppins-Medium.ttf', import.meta.url))
const notoSansScPath = fileURLToPath(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))
const appIconPath = fileURLToPath(new URL('../../design-desktop/assets/branding/futureox-desgin-32.png', import.meta.url))

const worker = {
  postMessage: vi.fn(),
  onmessage: undefined as undefined | ((event: MessageEvent) => Promise<void>),
}
const globalRecord = globalThis as unknown as Record<string, unknown>
const originalSelfDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'self')
const originalFetch = globalThis.fetch

beforeAll(async () => {
  Object.defineProperty(globalThis, 'self', { configurable: true, writable: true, value: worker })
  await import('./import-worker')
})

afterEach(() => {
  globalRecord.fetch = originalFetch
})

afterAll(() => {
  if (originalSelfDescriptor) Object.defineProperty(globalThis, 'self', originalSelfDescriptor)
  else delete globalRecord.self
  globalRecord.fetch = originalFetch
})

async function sendWorker(format: string, document: DesignDocument) {
  worker.postMessage.mockClear()
  if (!worker.onmessage) throw new Error('import-worker handler was not installed')
  await worker.onmessage({ data: { format, document } } as MessageEvent)
  expect(worker.postMessage).toHaveBeenCalledOnce()
  return worker.postMessage.mock.calls[0][0]
}

function pngDimensions(bytes: Uint8Array): { width: number; height: number } {
  expect(bytes.byteLength).toBeGreaterThan(24)
  // PNG magic signature
  expect([...bytes.slice(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return { width: view.getUint32(16, false), height: view.getUint32(20, false) }
}

function documentWithManyNodes(count: number, options: { withText?: boolean; motionBlur?: boolean } = {}): DesignDocument {
  const doc = blank('Large Fig Thumbnail')
  doc.schemaVersion = 38
  const frame = node('frame', 0, 0, 800, 600)
  frame.name = 'Canvas Board'
  frame.fills = [paint('#eef2ff')]
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]

  const childCount = count - 1
  for (let i = 0; i < childCount; i++) {
    const col = i % 40
    const row = Math.floor(i / 40)
    const isText = options.withText && i === 0
    const item = node(isText ? 'text' : 'rectangle', 8 + col * 18, 8 + row * 18, isText ? 240 : 12, isText ? 32 : 12)
    item.name = `Item ${i}`
    if (isText) {
      item.text = 'Preview Heading'
      item.fontSize = 18
      item.textStyle = { ...defaultTextStyle() }
      item.fills = [paint('#111827')]
    } else {
      item.fills = [paint(i % 2 === 0 ? '#2563eb' : '#10b981')]
    }
    if (options.motionBlur && i === 1) {
      item.effects = [effect('motion-blur')]
    }
    doc.nodes[item.id] = item
    frame.children.push(item.id)
  }
  return doc
}

test('#5142 strict Sketch export still refuses duplicate Poppins-Regular while compatibility export deduplicates and round-trips', async () => {
  const regularBytes = readFileSync(poppinsRegularPath).toString('base64')
  const mediumBytes = readFileSync(poppinsMediumPath).toString('base64')
  const doc = blank('01有料素材')
  doc.schemaVersion = 38
  doc.fonts = {
    'poppins-copy-a': { family: 'Poppins', postscript: 'Poppins-Regular', data: regularBytes },
    'poppins-copy-b': { family: 'Poppins', postscript: 'Poppins-Regular', data: mediumBytes },
  }
  const title = node('text', 20, 20, 200, 40)
  title.text = 'Hello Poppins'
  title.textStyle = { ...defaultTextStyle(), fontId: 'poppins-copy-a' }
  doc.nodes[title.id] = title
  doc.pages[0].children = [title.id]

  const before = JSON.stringify(doc)

  // Strict compatibility report remains fail-closed on duplicate PostScript font names.
  const strict = await sendWorker('sketch-export-report', doc)
  expect(strict.bytes).toBeUndefined()
  expect(typeof strict.error).toBe('string')
  expect(sketchFontConflict(strict.error)).toBe('Poppins-Regular')
  expect(sketchExportFallbackKind(strict.error)).toBe('dedupe-fonts')
  expect(sketchExportFailureText(strict.error, 'zh-CN')).toContain('Poppins-Regular')
  expect(sketchExportFailureText(strict.error, 'en')).toContain('Poppins-Regular')

  // Explicit compatibility continuation deduplicates conflicting fonts without mutating the source document.
  const compat = await sendWorker('sketch-export-baked', doc)
  expect(compat.error).toBeUndefined()
  expect(compat.bytes).toBeInstanceOf(ArrayBuffer)
  expect(compat.baked).toBe(0)
  const notices: string[] = compat.notices
  const dedupeNotice = notices.find(note => note.includes('duplicate-embedded-font-dropped:Poppins-Regular'))
  expect(dedupeNotice).toBeTruthy()
  const zhNotice = sketchExportNoticeText(dedupeNotice ?? '', 'zh-CN')
  const enNotice = sketchExportNoticeText(dedupeNotice ?? '', 'en')
  expect(zhNotice).toContain('Poppins-Regular')
  expect(zhNotice).toContain('去重')
  expect(zhNotice).not.toContain('duplicate-embedded-font-dropped')
  expect(enNotice).toContain('Poppins-Regular')
  expect(enNotice).toContain('deduplicated')
  expect(enNotice).not.toContain('duplicate-embedded-font-dropped')

  const reopened = parseDocumentJson<{ document: DesignDocument }>(import_sketch_json(new Uint8Array(compat.bytes))).document
  expect(reopened.pages).toHaveLength(1)
  expect(Object.values(reopened.nodes).some(n => n.kind === 'text' && n.text === 'Hello Poppins')).toBe(true)
  expect(JSON.stringify(doc)).toBe(before)
})

test('#5143 fig-export generates a first-page thumbnail.png for documents with > 1024 nodes (1100 nodes)', async () => {
  const doc = documentWithManyNodes(1100)
  expect(Object.keys(doc.nodes).length).toBe(1100)

  const exported = await sendWorker('fig-export', doc)
  expect(exported.error).toBeUndefined()
  expect(exported.bytes).toBeInstanceOf(ArrayBuffer)

  const archive = unzipSync(new Uint8Array(exported.bytes))
  const meta = JSON.parse(strFromU8(archive['meta.json'])) as { thumbnail_source?: string }
  const thumbnail = archive['thumbnail.png']
  const appIcon = new Uint8Array(readFileSync(appIconPath))

  expect(meta.thumbnail_source).toBe('first-page')
  expect(thumbnail).toBeDefined()
  expect(Buffer.from(thumbnail).equals(Buffer.from(appIcon))).toBe(false)
  const size = pngDimensions(thumbnail)
  expect(Math.max(size.width, size.height)).toBeGreaterThan(32)
})

test('#5143 fig-export-relaxed also generates a first-page thumbnail.png for > 1024 nodes', async () => {
  const doc = documentWithManyNodes(1100, { motionBlur: true })
  expect(Object.keys(doc.nodes).length).toBe(1100)

  const exported = await sendWorker('fig-export-relaxed', doc)
  expect(exported.error).toBeUndefined()
  expect(exported.bytes).toBeInstanceOf(ArrayBuffer)
  expect(exported.discardedFeatures).toEqual(['discarded-motion-blur-effect'])

  const archive = unzipSync(new Uint8Array(exported.bytes))
  const meta = JSON.parse(strFromU8(archive['meta.json'])) as { thumbnail_source?: string }
  const thumbnail = archive['thumbnail.png']
  const appIcon = new Uint8Array(readFileSync(appIconPath))

  expect(meta.thumbnail_source).toBe('first-page')
  expect(Buffer.from(thumbnail).equals(Buffer.from(appIcon))).toBe(false)
  const size = pngDimensions(thumbnail)
  expect(Math.max(size.width, size.height)).toBeGreaterThan(32)
})

test('#5143 fig-export loads preview font and renders first-page thumbnail.png for > 1024 nodes with text', async () => {
  const notoBytes = new Uint8Array(readFileSync(notoSansScPath))
  const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(notoBytes, {
    status: 200,
    headers: { 'Content-Length': String(notoBytes.byteLength) },
  }))
  globalRecord.fetch = fetchMock

  const doc = documentWithManyNodes(1100, { withText: true })
  expect(Object.keys(doc.nodes).length).toBe(1100)

  const exported = await sendWorker('fig-export', doc)
  expect(exported.error).toBeUndefined()
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(String(fetchMock.mock.calls[0][0])).toContain('/fonts/NotoSansSC.ttf')

  const archive = unzipSync(new Uint8Array(exported.bytes))
  const meta = JSON.parse(strFromU8(archive['meta.json'])) as { thumbnail_source?: string }
  const thumbnail = archive['thumbnail.png']
  const appIcon = new Uint8Array(readFileSync(appIconPath))

  expect(meta.thumbnail_source).toBe('first-page')
  expect(Buffer.from(thumbnail).equals(Buffer.from(appIcon))).toBe(false)
  const size = pngDimensions(thumbnail)
  expect(Math.max(size.width, size.height)).toBeGreaterThan(32)
})

test('#5143 non-sRGB document keeps preview font omitted as negative control', async () => {
  const fetchMock = vi.fn()
  globalRecord.fetch = fetchMock
  const doc = documentWithManyNodes(12, { withText: true })
  doc.rasterProfile = 'figma'
  doc.colorManagement = { ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' }

  const exported = await sendWorker('fig-export-relaxed', doc)
  expect(exported.error).toBeUndefined()
  expect(fetchMock).not.toHaveBeenCalled()

  const archive = unzipSync(new Uint8Array(exported.bytes))
  const meta = JSON.parse(strFromU8(archive['meta.json'])) as { thumbnail_source?: string }
  expect(meta.thumbnail_source).toBe('application-icon')
})

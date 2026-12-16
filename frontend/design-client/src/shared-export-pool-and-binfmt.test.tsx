// @ts-expect-error jsdom is a test-only dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { afterEach, expect, test, vi } from 'vitest'
import { planAllAssets } from './all-assets-plan'
import { encodeAllAssetTask, runAllAssets, sha256Hex } from './all-assets-run'
import { defaultColorSettings } from './color'
import { Editor } from './engine'
import { ExportPanel } from './ExportPanel'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { activeKernelClients, type KernelOptions } from './kernel/client'
import { initializePicking, kernelSpatialDocument } from './kernel/picking'
import { VectorEngine, transcode_export_png } from './generated/design-kernel/design_kernel'
import { blank, node, paint, uid, type DesignDocument } from './model'

const bundledFontBytes = new Uint8Array(
  readFileSync(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
)
const bundledWasmBytes = new Uint8Array(
  readFileSync(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
)

type WorkerRequest = {
  id: number
  document?: string
  documentPatch?: string
  options?: KernelOptions
  png?: boolean
  command?: string
}

class InstrumentedExportWorker {
  static instances: InstrumentedExportWorker[] = []
  static loadDocumentCalls = 0
  static renderCalls = 0

  static reset() {
    InstrumentedExportWorker.instances = []
    InstrumentedExportWorker.loadDocumentCalls = 0
    InstrumentedExportWorker.renderCalls = 0
  }

  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  loadCount = 0

  constructor() {
    // Mirrors production worker cold-start cost: WASM engine + 17.77 MB CJK font load.
    this.engine.load_font(bundledFontBytes)
    InstrumentedExportWorker.instances.push(this)
  }

  postMessage(request: WorkerRequest) {
    queueMicrotask(() => {
      if (this.terminated || request.command || !request.options) return
      try {
        if (request.document) {
          this.engine.load_document(request.document)
          this.loadCount += 1
          InstrumentedExportWorker.loadDocumentCalls += 1
        }
        const region = request.options.exportRegion
        if (!region) throw new Error('export test worker only serves export regions')
        InstrumentedExportWorker.renderCalls += 1
        let bytes = this.engine.render_region_png(
          JSON.stringify({
            pageId: request.options.pageId,
            ...region,
            rasterProfile: request.options.rasterProfile,
            colorOutput: request.options.colorOutput,
          }),
        )
        if (request.options.exportFormat) {
          bytes = transcode_export_png(bytes, request.options.exportFormat, region.scale)
        }
        const copy = bytes.slice()
        this.onmessage?.({
          data: {
            id: request.id,
            buffer: copy.buffer,
            stats: JSON.parse(this.engine.stats()),
            backend: 'cpu',
          },
        })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }

  terminate() {
    if (!this.terminated) {
      this.terminated = true
      this.engine.free()
    }
  }
}

function buildIconsDocument(
  layerCount: number,
  rasterProfile: DesignDocument['rasterProfile'] = 'figmaSoftware',
): DesignDocument {
  const doc = blank(`Icons-${layerCount}`)
  doc.schemaVersion = 10
  doc.rasterProfile = rasterProfile
  const ids: string[] = []
  for (let i = 0; i < layerCount; i += 1) {
    const col = i % 10
    const row = Math.floor(i / 10)
    const icon = node('rectangle', col * 40 + 0.25, row * 40 + 0.5, 24, 24)
    icon.name = `icon-${String(i).padStart(3, '0')}`
    icon.radii = [6, 6, 6, 6]
    const hex = `#${((i * 53 + 0x20) & 0xff).toString(16).padStart(2, '0')}${((i * 97 + 0x40) & 0xff).toString(16).padStart(2, '0')}${((i * 131 + 0x80) & 0xff).toString(16).padStart(2, '0')}`
    icon.fills = [paint(hex)]
    icon.exportSettings = [
      { id: `${icon.id}-1x`, format: 'png', scale: 1, suffix: '' },
      { id: `${icon.id}-2x`, format: 'png', scale: 2, suffix: '@2x' },
      { id: `${icon.id}-3x`, format: 'png', scale: 3, suffix: '@3x' },
    ]
    doc.nodes[icon.id] = icon
    ids.push(icon.id)
  }
  doc.pages[0].children = ids
  return doc
}

afterEach(() => {
  InstrumentedExportWorker.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// Give each raster profile an independent worker lifecycle, including
// cleanup, so a slow cold run cannot contaminate a later profile's counters.
test.each(['analytic', 'figma', 'figmaSoftware'] as const)('30-preset batch reuses 1 worker and 1 load_document with identical bytes for %s', async profile => {
  await initializePicking({ wasm: bundledWasmBytes, font: bundledFontBytes })
  vi.stubGlobal('Worker', InstrumentedExportWorker)

  const editor = new Editor(blank())
  expect(editor.load(buildIconsDocument(10, profile))).toBe(true)
  try {
    const doc = editor.state.doc
    const pageId = editor.state.page
    const plan = planAllAssets(doc, { scope: 'page', pageId, revision: 1 })
    expect(plan.tasks).toHaveLength(30)
    const selectedIds = new Set(plan.tasks.map((task) => task.id))

    // Oracle: standalone per-task export (spawns 1 cold worker + 1 load_document per task).
    InstrumentedExportWorker.reset()
    const coldStart = performance.now()
    const oracleDigests = new Map<string, string>()
    const signal = new AbortController().signal
    for (const task of plan.tasks) {
      const single = await encodeAllAssetTask(task, doc, signal, '')
      oracleDigests.set(task.id, await sha256Hex(single.bytes))
    }
    const coldMs = performance.now() - coldStart
    expect(InstrumentedExportWorker.instances).toHaveLength(30)
    expect(InstrumentedExportWorker.loadDocumentCalls).toBe(30)
    expect(InstrumentedExportWorker.instances.every((w) => w.terminated)).toBe(true)

    // Shared session batch: 1 worker, 1 load_document, 30 region renders, 0 leaked clients.
    InstrumentedExportWorker.reset()
    const sharedStart = performance.now()
    const run = await runAllAssets({ document: doc, plan, selectedIds, encoding: '' })
    const sharedMs = performance.now() - sharedStart

    expect(run.complete).toBe(true)
    expect(run.counts.delivered).toBe(30)
    expect(InstrumentedExportWorker.instances).toHaveLength(1)
    expect(InstrumentedExportWorker.loadDocumentCalls).toBe(1)
    expect(InstrumentedExportWorker.renderCalls).toBe(30)
    expect(InstrumentedExportWorker.instances[0].terminated).toBe(true)
    expect(activeKernelClients()).toHaveLength(0)

    for (const item of run.items) {
      expect(item.status).toBe('delivered')
      expect(item.sha256, `profile=${profile} task=${item.task.path}`).toBe(oracleDigests.get(item.task.id))
    }

    if (profile === 'figmaSoftware') {
      console.info(
        `[bench:30-presets:${profile}] cold=${coldMs.toFixed(1)}ms (workers=30, loads=30) -> shared=${sharedMs.toFixed(1)}ms (workers=1, loads=1, speedup=${(coldMs / Math.max(sharedMs, 0.1)).toFixed(2)}x)`,
      )
    }
  } finally {
    editor.dispose()
  }
}, 60_000)

test('G5 100 icons x 1x/2x/3x (300 presets) exports on 1 worker, supports abort cleanup, and re-exports after edit', async () => {
  await initializePicking({ wasm: bundledWasmBytes, font: bundledFontBytes })
  vi.stubGlobal('Worker', InstrumentedExportWorker)

  const editor = new Editor(blank())
  expect(editor.load(buildIconsDocument(100, 'figma'))).toBe(true)
  try {
    const initialDoc = editor.state.doc
    const pageId = editor.state.page
    const plan = planAllAssets(initialDoc, { scope: 'page', pageId, revision: editor.state.version })
    expect(plan.tasks).toHaveLength(300)
    const allIds = new Set(plan.tasks.map((t) => t.id))

    InstrumentedExportWorker.reset()
    const t0 = performance.now()
    const firstRun = await runAllAssets({ document: initialDoc, plan, selectedIds: allIds, encoding: '' })
    const batch300Ms = performance.now() - t0
    expect(firstRun.complete).toBe(true)
    expect(firstRun.counts.delivered).toBe(300)
    expect(InstrumentedExportWorker.instances).toHaveLength(1)
    expect(InstrumentedExportWorker.loadDocumentCalls).toBe(1)
    expect(InstrumentedExportWorker.renderCalls).toBe(300)
    expect(InstrumentedExportWorker.instances[0].terminated).toBe(true)
    expect(activeKernelClients()).toHaveLength(0)
    console.info(
      `[bench:300-presets:100-icons-1x2x3x] shared=${batch300Ms.toFixed(1)}ms (workers=1, loads=1, renders=300)`,
    )

    // Mid-batch cancellation immediately disposes the worker and leaves 0 active clients.
    InstrumentedExportWorker.reset()
    const controller = new AbortController()
    let deliveredBeforeAbort = 0
    const abortedRun = await runAllAssets({
      document: initialDoc,
      plan,
      selectedIds: allIds,
      encoding: '',
      signal: controller.signal,
      onItem: (item) => {
        if (item.status === 'delivered') {
          deliveredBeforeAbort += 1
          if (deliveredBeforeAbort === 5) controller.abort()
        }
      },
    })
    expect(abortedRun.complete).toBe(false)
    expect(abortedRun.counts.delivered).toBe(5)
    expect(abortedRun.counts.cancelled).toBe(295)
    expect(InstrumentedExportWorker.instances).toHaveLength(1)
    expect(InstrumentedExportWorker.instances[0].terminated).toBe(true)
    expect(activeKernelClients()).toHaveLength(0)

    // Modify first icon color and repeat export: updated icon hash must change, untouched icon hash must match.
    const firstIconId = initialDoc.pages[0].children[0]
    const secondIconId = initialDoc.pages[0].children[1]
    const beforeFirstSha = firstRun.items.find((i) => i.task.nodeId === firstIconId && i.task.scale === 1)!.sha256
    const beforeSecondSha = firstRun.items.find((i) => i.task.nodeId === secondIconId && i.task.scale === 1)!.sha256

    editor.change('Recolor first icon', (draft) => {
      draft.nodes[firstIconId].fills = [paint('#ffaa00')]
    })
    const editedDoc = editor.state.doc
    const editedPlan = planAllAssets(editedDoc, { scope: 'page', pageId, revision: editor.state.version })
    InstrumentedExportWorker.reset()
    const secondRun = await runAllAssets({
      document: editedDoc,
      plan: editedPlan,
      selectedIds: new Set(editedPlan.tasks.map((t) => t.id)),
      encoding: '',
    })
    expect(secondRun.complete).toBe(true)
    expect(secondRun.counts.delivered).toBe(300)
    expect(InstrumentedExportWorker.instances).toHaveLength(1)
    expect(InstrumentedExportWorker.loadDocumentCalls).toBe(1)
    expect(secondRun.items.find((i) => i.task.nodeId === firstIconId && i.task.scale === 1)!.sha256).not.toBe(beforeFirstSha)
    expect(secondRun.items.find((i) => i.task.nodeId === secondIconId && i.task.scale === 1)!.sha256).toBe(beforeSecondSha)
  } finally {
    editor.dispose()
  }
}, 60_000)

test('ExportPanel and AllAssetsExport skip structuredClone on immutable Editor snapshots and keep state.doc intact', async () => {
  await initializePicking({ wasm: bundledWasmBytes, font: bundledFontBytes })
  const dom = new JSDOM('<html><body><div id="root"></div></body></html>', { url: 'https://design.invalid' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'Document']) {
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('Worker', InstrumentedExportWorker)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export-asset')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

  const rawDoc = blank('ZeroCloneCheck')
  rawDoc.schemaVersion = 24
  rawDoc.colorManagement = defaultColorSettings()
  rawDoc.rasterProfile = 'figma'
  const card = node('rectangle', 10, 12, 48, 32)
  card.name = 'Card'
  card.fills = [paint('#16a34a')]
  card.exportSettings = [
    { id: uid(), format: 'png', scale: 1, suffix: '' },
    { id: uid(), format: 'png', scale: 2, suffix: '@2x' },
  ]
  rawDoc.nodes = { [card.id]: card }
  rawDoc.pages[0].children = [card.id]

  const editor = new Editor(blank())
  expect(editor.load(rawDoc)).toBe(true)
  editor.select([card.id])
  const beforeDoc = editor.state.doc
  const beforeVersion = editor.state.version
  const beforeNodeRef = beforeDoc.nodes[card.id]
  const beforeSpatialView = kernelSpatialDocument(beforeDoc)
  const beforeJson = JSON.stringify(beforeDoc)

  const cloneSpy = vi.spyOn(globalThis, 'structuredClone')
  // The assets panel is the React.lazy `./AllAssetsExport` chunk behind a
  // Suspense fallback. Resolve the same module up front so a cold transform
  // cannot race the panel poll; production routing and assertions stay as-is.
  await import('./AllAssetsExport')
  const root = createRoot(document.getElementById('root')!)
  try {
    // 1) Top-level ExportPanel raster batch (1x, 2x, 3x)
    await act(async () => {
      root.render(<ExportPanel editor={editor} onClose={() => {}} />)
    })
    await act(async () => {
      ;[...document.querySelectorAll('button')].find((b) => b.textContent === '生成 PNG')!.click()
    })
    // The live preview has its own role="status" while the batch finishes; only
    // the footer status and the three download links mark final export completion.
    await vi.waitFor(() => {
      expect(document.querySelector('.dialog-footer [role="status"]')?.textContent).toContain('已生成')
      expect(document.querySelectorAll('.export-assets a[download$=".png"]')).toHaveLength(3)
    }, { timeout: 15_000 })
    expect(cloneSpy).not.toHaveBeenCalled()

    // 2) Switch to All Assets and export all layer presets
    const allAssetsRadio = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')].find(
      (input) => input.parentElement?.textContent?.includes('全部图层预设'),
    )!
    await act(async () => {
      allAssetsRadio.click()
    })
    await vi.waitFor(() => expect(document.querySelector('[aria-label="全部资产"]')).toBeTruthy())
    await act(async () => {
      ;[...document.querySelectorAll('button')].find((b) => b.textContent === '导出所选预设')!.click()
    })
    await vi.waitFor(() =>
      expect(document.querySelector('.all-assets-export [role="status"]')?.textContent).toContain('已导出 2 个文件'),
      { timeout: 15_000 },
    )

    expect(cloneSpy).not.toHaveBeenCalled()
    expect(editor.state.doc).toBe(beforeDoc)
    expect(editor.state.doc.nodes[card.id]).toBe(beforeNodeRef)
    expect(kernelSpatialDocument(editor.state.doc)).toBe(beforeSpatialView)
    expect(JSON.stringify(editor.state.doc)).toBe(beforeJson)
    expect(editor.state.version).toBe(beforeVersion)
    expect(editor.canUndo).toBe(false)
  } finally {
    await act(async () => root.unmount())
    editor.dispose()
    dom.window.close()
  }
}, 60_000)

test('WASM .fd binary codec round-trips multi-MiB Base64 assets losslessly with deduplicated string table', async () => {
  await initializePicking({ wasm: bundledWasmBytes, font: bundledFontBytes })
  const doc = blank('LargeBase64Fd')
  doc.schemaVersion = 10
  // Two 2 MiB spec-valid Base64 PNG data URLs, with the first shared across two nodes.
  const makeLargePngDataUrl = (fillChar: string) => {
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0)
      const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data])
      const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(typeAndData) >>> 0, 0)
      return Buffer.concat([len, typeAndData, crc])
    }
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 6
    const textPayload = Buffer.concat([Buffer.from('comment\0', 'ascii'), Buffer.alloc(1_572_864, fillChar.charCodeAt(0))])
    const idat = deflateSync(Buffer.from([0, 255, 0, 0, 255]))
    const png = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('tEXt', textPayload),
      chunk('IDAT', idat),
      chunk('IEND', Buffer.alloc(0)),
    ])
    return `data:image/png;base64,${png.toString('base64')}`
  }
  const sharedBase64 = makeLargePngDataUrl('A')
  const uniqueBase64 = makeLargePngDataUrl('B')

  const first = node('rectangle', 0, 0, 100, 100)
  first.fills = [{ ...paint('#ffffff', 'image'), image: sharedBase64 }]
  const second = node('rectangle', 120, 0, 100, 100)
  second.fills = [{ ...paint('#ffffff', 'image'), image: sharedBase64 }]
  const third = node('rectangle', 240, 0, 100, 100)
  third.fills = [{ ...paint('#ffffff', 'image'), image: uniqueBase64 }]
  doc.nodes = { [first.id]: first, [second.id]: second, [third.id]: third }
  doc.pages[0].children = [first.id, second.id, third.id]
  doc.fdCompatibility = {
    contractVersion: 1,
    requiredCapabilities: [],
    extensions: { 'org.example/export-bench': { preserved: true, items: [null, 1, '资产'] } },
  }

  const rawJsonLength = JSON.stringify(doc).length
  const tEncode = performance.now()
  const fdBytes = encodeDocumentBinary(doc)
  const encodeMs = performance.now() - tEncode

  // Shared 2 MiB Base64 string is stored once in .fd string table instead of twice in JSON!
  expect(fdBytes.byteLength).toBeLessThan(rawJsonLength - 1_500_000)

  const tDecode = performance.now()
  const decoded = decodeDocumentBinary(fdBytes) as DesignDocument
  const decodeMs = performance.now() - tDecode

  expect(decoded).toEqual(doc)
  console.info(
    `[bench:wasm-binfmt:6MiB-json] json=${(rawJsonLength / 1048576).toFixed(2)}MiB -> fd=${(fdBytes.byteLength / 1048576).toFixed(2)}MiB, encode=${encodeMs.toFixed(1)}ms, decode=${decodeMs.toFixed(1)}ms`,
  )
})

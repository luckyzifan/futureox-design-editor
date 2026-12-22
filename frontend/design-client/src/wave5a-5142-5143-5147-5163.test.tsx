// @vitest-environment jsdom
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { unzipSync } from 'fflate'
import initKernel, {
  export_fig_report_json,
  export_sketch_report_options_json,
} from './generated/design-kernel/design_kernel'
import { blank, node, type DesignDocument } from './model'
import { serializeDocumentJson } from './document-compact-json'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { sketchLayerPreference } from './sketch-layer-preference'
import { shortcutPreference } from './shortcut-preference'
import { prepareDuplication, applyDuplication } from './commands/duplication-command'
import { sketchExportFallbackKind, sketchExportNoticeText } from './sketch-export-failure-text'
import { ExportRefusalChoiceDialog, type ExportRefusalChoicePrompt } from './ExportRefusalChoiceDialog'
import { createExportActions } from './app-export-actions'
import { ExportOwner } from './export-ownership'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import type { DesktopBridge } from './desktop'

const workerSpies = vi.hoisted(() => ({
  exportSketchReportInWorker: vi.fn(),
  saveSingleExportBytes: vi.fn(),
}))

vi.mock('./import-file-worker', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    exportSketchReportInWorker: (...args: unknown[]) => workerSpies.exportSketchReportInWorker(...args),
  }
})

vi.mock('./export-delivery', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./export-delivery')>()
  return {
    ...actual,
    saveSingleExportBytes: (...args: unknown[]) => workerSpies.saveSingleExportBytes(...args),
  }
})

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return {
    KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
      useLayoutEffect(() => {
        props.onPresentation?.({
          ...props,
          epoch: props.presentationEpoch!,
          pixelRatio: 1,
          managed: false,
        })
      }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
      return <div data-testid="surface-boundary" />
    },
  }
})

let wasmReady = false
async function ensureWasm() {
  if (wasmReady) return
  const wasm = await readFile(resolve(process.cwd(), 'public/kernel/design_kernel_bg.wasm'))
  await initKernel({ module_or_path: wasm })
  wasmReady = true
}

const roots: Root[] = []
const editors: Editor[] = []
let savedPlatform: PropertyDescriptor | undefined

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  savedPlatform = Object.getOwnPropertyDescriptor(navigator, 'platform')
  interfacePreference.reset()
  sketchLayerPreference.reset()
  shortcutPreference.set('figma-like')
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
})

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await act(async () => { root.unmount() })
  }
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.innerHTML = ''
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  if (savedPlatform) Object.defineProperty(navigator, 'platform', savedPlatform)
  interfacePreference.reset()
  sketchLayerPreference.reset()
  shortcutPreference.set('figma-like')
  vi.restoreAllMocks()
})

// ---------------------------------------------------------------------------
// #5142: Duplicate embedded Poppins-Regular font conflict offers explicit
//        continuation option and deduplicates cleanly in real WASM codec
// ---------------------------------------------------------------------------
test('#5142: real WASM Sketch export refuses duplicate Poppins-Regular by default and succeeds with resolveFontConflicts=true', async () => {
  await ensureWasm()
  const poppins = await readFile(resolve(process.cwd(), 'public/fonts/poppins/Poppins-Regular.ttf'))
  const poppinsAlt = new Uint8Array(poppins.length + 1)
  poppinsAlt.set(poppins)
  poppinsAlt[poppins.length] = 0

  const doc = blank('01有料素材')
  const rect = node('rectangle', 20, 20, 120, 60)
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(rect.id)
  doc.fonts = {
    'font-a': { family: 'Poppins', style: 'Regular', postscript: 'Poppins-Regular', data: Buffer.from(poppins).toString('base64'), index: 0 },
    'font-b': { family: 'Poppins', style: 'Regular', postscript: 'Poppins-Regular', data: Buffer.from(poppinsAlt).toString('base64'), index: 0 },
  }
  const json = serializeDocumentJson(doc)

  // Default strict export refuses duplicate embedded fonts sharing PostScript name
  let refused: unknown
  try {
    export_sketch_report_options_json(json, '{}')
  } catch (error) {
    refused = error
  }
  expect(String(refused)).toContain('Poppins-Regular')
  expect(sketchExportFallbackKind(refused)).toBe('resolve-fonts')

  // Explicit opt-in font conflict resolution succeeds and emits a localized notice
  const [bytes, notices] = export_sketch_report_options_json(json, JSON.stringify({ meshRasterSize: 512, resolveFontConflicts: true }))
  expect(bytes.byteLength).toBeGreaterThan(64)
  expect(notices.some(note => note.includes('duplicate-embedded-font-dropped:Poppins-Regular'))).toBe(true)
  expect(sketchExportNoticeText(notices[0], 'zh-CN')).toContain('Poppins-Regular')
  expect(sketchExportNoticeText(notices[0], 'en')).toContain('Poppins-Regular')
})

test('#5142: Sketch export font conflict shows refusal choice dialog and continues cleanly on confirm without mutating document', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('01有料素材')
  const editor = new Editor(doc)
  editors.push(editor)
  const initialVersion = editor.state.version

  workerSpies.exportSketchReportInWorker.mockReset()
  workerSpies.exportSketchReportInWorker
    .mockRejectedValueOnce(new Error("unsupported lossless conversion: Conflicting embedded fonts share Sketch PostScript name `Poppins-Regular` [sketch-refusal:font-conflict]"))
    .mockResolvedValueOnce({ bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]), notices: ['Sketch: duplicate-embedded-font-dropped:Poppins-Regular'] })
  workerSpies.saveSingleExportBytes.mockReset()
  workerSpies.saveSingleExportBytes.mockResolvedValue({ status: 'ok', displayName: '01有料素材.sketch' })

  let activePrompt: ExportRefusalChoicePrompt | null = null
  const exportOwner = new ExportOwner()
  exportOwner.activate(editor)
  try {
  const actions = createExportActions({
    editor,
    locale: 'zh-CN',
    exports: exportOwner,
    setMenu: () => {},
    currentLibrary: () => null,
    setSketchImageAppearance: () => {},
    setExportRefusalChoice: (prompt) => { activePrompt = prompt },
    exportRefusalChoiceBusy: false,
    setExportRefusalChoiceBusy: () => {},
    figReview: { approve: async () => true, dialog: null } as unknown as ReturnType<typeof import('./FigExportReview').useFigExportReview>,
    sketchReview: { approve: async () => ({ approved: true, meshRasterSize: 512 }), dialog: null } as unknown as ReturnType<typeof import('./SketchExportReview').useSketchExportReview>,
    sketchImageAppearanceBusy: false,
    setSketchImageAppearanceBusy: () => {},
  })

  await actions.generateSketchExport()
  expect(activePrompt).not.toBeNull()
  expect(activePrompt!.fallback).toBe('resolve-fonts')
  expect(editor.state.message).toContain('Poppins-Regular')

  // Render dialog and verify button copy + confirmation flow
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  const confirm = vi.fn(() => void actions.generateRefusalChoiceExport(activePrompt!))
  await act(async () => {
    root.render(<ExportRefusalChoiceDialog prompt={activePrompt!} busy={false} onCancel={() => {}} onConfirm={confirm} />)
  })
  const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('合并重复字体并继续导出'))
  expect(confirmBtn).toBeTruthy()
  await act(async () => { confirmBtn!.click() })
  await vi.waitFor(() => expect(workerSpies.saveSingleExportBytes).toHaveBeenCalledTimes(1))

  expect(workerSpies.exportSketchReportInWorker).toHaveBeenNthCalledWith(1, expect.anything(), expect.anything(), { meshRasterSize: 512 })
  expect(workerSpies.exportSketchReportInWorker).toHaveBeenNthCalledWith(2, expect.anything(), expect.anything(), { meshRasterSize: 512, resolveFontConflicts: true })
  expect(activePrompt).toBeNull()
  expect(editor.state.version).toBe(initialVersion)
  expect(editor.state.message).toContain('Poppins-Regular')
  } finally {
    exportOwner.dispose()
  }
})

// ---------------------------------------------------------------------------
// #5143: FIG export emits first-page document thumbnail for >1024 nodes
// ---------------------------------------------------------------------------
test('#5143: import-worker uses 100,000-node preview ceiling and WASM emits first-page thumbnail for >1024 nodes', async () => {
  const workerSource = await readFile(resolve(process.cwd(), 'src/import-worker.ts'), 'utf8')
  expect(workerSource).toContain('const FIG_PREVIEW_MAX_NODES = 100_000')
  expect(workerSource).not.toContain('Object.keys(doc.nodes).length <= 1024')

  await ensureWasm()
  const doc = blank('LargeSketchDoc')
  const frame = node('frame', 0, 0, 800, 600)
  doc.nodes[frame.id] = frame
  doc.pages[0].children.push(frame.id)
  for (let i = 0; i < 1100; i++) {
    const r = node('rectangle', (i % 40) * 18, Math.floor(i / 40) * 18, 12, 12)
    doc.nodes[r.id] = r
    frame.children.push(r.id)
  }
  expect(Object.keys(doc.nodes).length).toBe(1101)

  const [archive] = export_fig_report_json(serializeDocumentJson(doc), undefined, new Uint8Array())
  const files = unzipSync(archive)
  const meta = JSON.parse(new TextDecoder().decode(files['meta.json'])) as { thumbnail_source: string }
  expect(meta.thumbnail_source).toBe('first-page')
  expect(files['thumbnail.png'].byteLength).toBeGreaterThan(716)
})

// ---------------------------------------------------------------------------
// #5147: Linux Sketch layout "导入 Sketch / FIG / SVG / PDF" routes through
//        desktop.openFileDialog (app-owned dialog), never <input type="file">
// ---------------------------------------------------------------------------
test('#5147: Linux Sketch menu Import and Append route through desktop.openFileDialog instead of native file input', async () => {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    })
  }
  if (typeof ResizeObserver === 'undefined') {
    ;(globalThis as Record<string, unknown>).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  }
  HTMLElement.prototype.scrollTo = () => {}
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)

  const openFileDialog = vi.fn(async () => ({ status: 'cancelled' as const }))
  const host: DesktopBridge = {
    version: 1,
    platform: 'linux',
    renderPolicy: { cpuOnly: true },
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
    openFileDialog,
  } as DesktopBridge
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })

  const inputClickSpy = vi.spyOn(HTMLInputElement.prototype, 'click')
  const { default: App } = await import('./App')
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  roots.push(root)

  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })

  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => { resume!.click() })

  const openMenu = async () => {
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="文件菜单"]')
    expect(trigger).not.toBeNull()
    await act(async () => { trigger!.click() })
  }

  await openMenu()
  const importBtn = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')].find(b => b.textContent?.includes('导入 Sketch / FIG / SVG / PDF'))
  expect(importBtn).toBeTruthy()
  await act(async () => { importBtn!.click() })
  await vi.waitFor(() => expect(openFileDialog).toHaveBeenCalledTimes(1))
  expect(inputClickSpy).not.toHaveBeenCalled()

  await openMenu()
  const appendBtn = [...document.querySelectorAll<HTMLButtonElement>('.file-menu button')].find(b => b.textContent?.includes('追加到当前画布'))
  expect(appendBtn).toBeTruthy()
  await act(async () => { appendBtn!.click() })
  await vi.waitFor(() => expect(openFileDialog).toHaveBeenCalledTimes(2))
  expect(inputClickSpy).not.toHaveBeenCalled()
})

// ---------------------------------------------------------------------------
// #5163: Sketch 2026.4.2 top-level single Graphic continuous ⌘D offset (+50)
//        and auto-naming (图形 3 → 图形 4 → 图形 5)
// ---------------------------------------------------------------------------
function graphicFixture(): { doc: DesignDocument; graphicId: string; childId: string } {
  const doc = blank('Graphic Duplicate 5163')
  doc.schemaVersion = Math.max(doc.schemaVersion, 23)
  const graphic = node('frame', 743, 285, 160, 90)
  graphic.name = '图形 3'
  graphic.graphic = true
  graphic.opacity = 0.5
  const rect = node('rectangle', 0, 0, 160, 90)
  rect.name = '矩形'
  graphic.children = [rect.id]
  doc.nodes[graphic.id] = graphic
  doc.nodes[rect.id] = rect
  doc.pages[0].children.push(graphic.id)
  return { doc, graphicId: graphic.id, childId: rect.id }
}

test('#5163: Sketch top-level single Graphic duplicates +50px right on same Y and increments sequence number across consecutive ⌘D', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { doc, graphicId } = graphicFixture()
  const editor = new Editor(doc)
  editors.push(editor)

  editor.select([graphicId])
  const firstResult = editor.duplicate()
  expect(firstResult?.status).toBe('committed')
  const copy1Id = editor.state.selection[0]
  const copy1 = editor.state.doc.nodes[copy1Id]
  expect(copy1.name).toBe('图形 4')
  expect(copy1.graphic).toBe(true)
  expect(copy1.opacity).toBe(0.5)
  expect([copy1.transform[4], copy1.transform[5]]).toEqual([953, 285])
  expect(copy1.children).toHaveLength(1)
  expect(editor.state.doc.nodes[copy1.children[0]].width).toBe(160)

  const secondResult = editor.duplicate()
  expect(secondResult?.status).toBe('committed')
  const copy2Id = editor.state.selection[0]
  const copy2 = editor.state.doc.nodes[copy2Id]
  expect(copy2.name).toBe('图形 5')
  expect(copy2.graphic).toBe(true)
  expect(copy2.opacity).toBe(0.5)
  expect([copy2.transform[4], copy2.transform[5]]).toEqual([1163, 285])
  expect(copy2.children).toHaveLength(1)

  // Undo & redo restore exact states and selection
  editor.undo()
  expect(editor.state.selection).toEqual([copy1Id])
  expect(editor.state.doc.nodes[copy2Id]).toBeUndefined()
  editor.undo()
  expect(editor.state.selection).toEqual([graphicId])
  expect(editor.state.doc.nodes[copy1Id]).toBeUndefined()
  editor.redo()
  expect(editor.state.selection).toEqual([copy1Id])
  expect(editor.state.doc.nodes[copy1Id].name).toBe('图形 4')
  expect([editor.state.doc.nodes[copy1Id].transform[4], editor.state.doc.nodes[copy1Id].transform[5]]).toEqual([953, 285])
})

test('#5163: preserves explicit world offset, nested graphics, ordinary objects, and Figma paths', () => {
  // Explicit world-offset preserves caller offset without triggering +50 right placement
  const { doc, graphicId } = graphicFixture()
  const plan = prepareDuplication(doc, [graphicId], { kind: 'world-offset', x: 12, y: 34 }, {
    fresh: true, singleStep: true, mutable: true, canvas: 'ordinary', copySuffix: '备份', renameCopies: true,
  })
  const cloned = structuredClone(doc)
  const created = applyDuplication(cloned, plan)
  const explicitCopy = cloned.nodes[created.roots[0]]
  expect([explicitCopy.transform[4], explicitCopy.transform[5]]).toEqual([755, 319])

  // Nested graphic inside a frame keeps standard +10/+10 & Sketch suffix
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const nestedDoc = blank('Nested Graphic')
  nestedDoc.schemaVersion = Math.max(nestedDoc.schemaVersion, 23)
  const outer = node('frame', 0, 0, 500, 400)
  const nestedGraphic = node('frame', 40, 50, 160, 90)
  nestedGraphic.name = '图形 3'
  nestedGraphic.graphic = true
  outer.children = [nestedGraphic.id]
  nestedDoc.nodes[outer.id] = outer
  nestedDoc.nodes[nestedGraphic.id] = nestedGraphic
  nestedDoc.pages[0].children.push(outer.id)
  const nestedEditor = new Editor(nestedDoc)
  editors.push(nestedEditor)
  nestedEditor.select([nestedGraphic.id])
  nestedEditor.duplicate()
  const nestedCopy = nestedEditor.state.doc.nodes[nestedEditor.state.selection[0]]
  expect(nestedCopy.name).toBe('图形 3备份')
  expect([nestedCopy.transform[4], nestedCopy.transform[5]]).toEqual([50, 60])

  // Figma layout keeps Figma 40px top-level frame gap
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  const figmaEditor = new Editor(graphicFixture().doc)
  editors.push(figmaEditor)
  const figmaGraphicId = figmaEditor.state.doc.pages[0].children[0]
  figmaEditor.select([figmaGraphicId])
  figmaEditor.duplicate()
  const figmaCopy = figmaEditor.state.doc.nodes[figmaEditor.state.selection[0]]
  expect([figmaCopy.transform[4], figmaCopy.transform[5]]).toEqual([743 + 160 + 40, 285])
})

// @vitest-environment jsdom
// Regression suite for #6601:
// 1. Figma batch export (All Assets / Selection presets) maps PDF to pdf-vector,
//    forwards pdfQuality as pdfRasterScale, and skips raster pixel-budget blocking.
// 2. FigExportReview "Locate affected layer" navigates page/selection without
//    triggering ExportOwner cancellation or closing the review dialog.
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ALL_ASSETS_BUDGET_REASON, ALL_ASSETS_PIXEL_BUDGET, planAllAssets } from './all-assets-plan'
import { encodeAllAssetTask, runAllAssets } from './all-assets-run'
import { AllAssetsExport } from './AllAssetsExport'
import { createExportActions } from './app-export-actions'
import { Editor } from './engine'
import type { ExportSession } from './export'
import { setLayerExportOptions } from './export-metadata'
import { ExportOwner } from './export-ownership'
import { useFigExportReview } from './FigExportReview'
import type { FigExportAffectedLayer } from './fig-export-attribution'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, uid, type DesignDocument } from './model'

const importWorkerMocks = vi.hoisted(() => ({
  exportSketchReportInWorker: vi.fn(),
  exportSketchBakedInWorker: vi.fn(),
  exportFigInWorker: vi.fn(),
  exportFigRelaxedInWorker: vi.fn(),
}))

vi.mock('./import-file-worker', async importOriginal => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    ...importWorkerMocks,
  }
})

const roots: Root[] = []
const editors: Editor[] = []
const owners: ExportOwner[] = []

function makeEditor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mount(element: ReactElement) {
  const root = createRoot(document.getElementById('root')!)
  roots.push(root)
  await act(async () => { root.render(element) })
  return root
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  importWorkerMocks.exportSketchReportInWorker.mockReset()
  importWorkerMocks.exportSketchBakedInWorker.mockReset()
  importWorkerMocks.exportFigInWorker.mockReset()
  importWorkerMocks.exportFigRelaxedInWorker.mockReset()
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const owner of owners.splice(0)) owner.dispose()
  for (const editor of editors.splice(0)) editor.dispose()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#6601 defect 1: Figma All Assets PDF uses pdf-vector, preserves pdfQuality, and skips raster pixel budget', () => {
  test('planAllAssets and runAllAssets export 3x 10000x10000 pt vector frames as vector PDFs in Figma mode without pixel-budget blocking', async () => {
    const doc = blank('Huge Vector Frames')
    doc.schemaVersion = 10
    const frameIds: string[] = []
    for (let i = 0; i < 3; i += 1) {
      const frame = node('frame', i * 10500, 0, 10000, 10000)
      frame.name = `Poster ${i + 1}`
      frame.fills = [paint('#ffffff')]
      frame.exportSettings = [{ id: `pdf-${i}`, format: 'pdf', scale: 1, suffix: '' }]
      const rect = node('rectangle', 100, 100, 400, 200)
      rect.fills = [paint('#2563eb')]
      frame.children = [rect.id]
      doc.nodes[frame.id] = frame
      doc.nodes[rect.id] = rect
      doc.pages[0].children.push(frame.id)
      frameIds.push(frame.id)
    }

    const figmaPlan = planAllAssets(doc, { scope: 'page', pageId: doc.pages[0].id, revision: 1, figmaMode: true })
    expect(figmaPlan.tasks).toHaveLength(3)
    expect(figmaPlan.tasks.every(task => task.executable && task.pixelCount === 0)).toBe(true)

    const figmaRun = await runAllAssets({
      document: doc,
      plan: figmaPlan,
      selectedIds: new Set(figmaPlan.tasks.map(task => task.id)),
      encoding: 'srgb',
    })
    expect(figmaRun.complete).toBe(true)
    expect(figmaRun.counts).toMatchObject({ selected: 3, delivered: 3, blocked: 0, failed: 0 })
    for (const item of figmaRun.items) {
      expect(item.bytes).toBeDefined()
      expect(new TextDecoder().decode(item.bytes!.subarray(0, 5))).toBe('%PDF-')
      expect(item.bytes!.byteLength).toBeLessThan(100_000)
    }

    // Negative control: Sketch mode keeps bitmap PDF pixel-budget accounting.
    const sketchDoc = blank('Sketch Bitmap Budget')
    sketchDoc.schemaVersion = 10
    const count = Math.ceil(ALL_ASSETS_PIXEL_BUDGET / (6000 * 6000)) + 1
    for (let i = 0; i < count; i += 1) {
      const frame = node('frame', i * 6200, 0, 6000, 6000)
      frame.name = `Bitmap ${i + 1}`
      frame.fills = [paint('#ffffff')]
      frame.exportSettings = [{ id: `spdf-${i}`, format: 'pdf', scale: 1, suffix: '' }]
      sketchDoc.nodes[frame.id] = frame
      sketchDoc.pages[0].children.push(frame.id)
    }
    const sketchPlan = planAllAssets(sketchDoc, { scope: 'page', pageId: sketchDoc.pages[0].id, revision: 1, figmaMode: false })
    expect(sketchPlan.tasks.reduce((sum, task) => sum + task.pixelCount, 0)).toBeGreaterThan(ALL_ASSETS_PIXEL_BUDGET)
    const sketchRun = await runAllAssets({
      document: sketchDoc,
      plan: sketchPlan,
      selectedIds: new Set(sketchPlan.tasks.map(task => task.id)),
      encoding: 'srgb',
    })
    expect(sketchRun.complete).toBe(false)
    expect(sketchRun.items.every(item => item.status === 'blocked' && item.message === ALL_ASSETS_BUDGET_REASON)).toBe(true)
    expect(frameIds).toHaveLength(3)
  })

  test('encodeAllAssetTask sends pdf-vector and pdfRasterScale from pdfQuality in Figma mode, and bitmap pdf in Sketch mode', async () => {
    const doc = blank('PDF Quality')
    doc.schemaVersion = 10
    const frame = node('frame', 0, 0, 200, 100)
    frame.name = 'Card'
    frame.fills = [paint('#ffffff')]
    frame.exportSettings = [
      { id: 'pdf-high', format: 'pdf', scale: 1, suffix: '-high' },
      { id: 'pdf-med', format: 'pdf', scale: 1, suffix: '-med' },
    ]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    setLayerExportOptions(doc, frame, 0, { pdfQuality: 'high' })
    setLayerExportOptions(doc, frame, 1, { pdfQuality: 'medium' })

    const calls: { format: string; pdfRasterScale: number | undefined }[] = []
    const session: ExportSession = {
      exportImage: vi.fn(async (_pageId, format, _scale, _colorOutput, _target, runOptions) => {
        const opts = typeof runOptions === 'object' ? runOptions : undefined
        calls.push({ format, pdfRasterScale: opts?.pdfRasterScale })
        return { name: 'card.pdf', blob: new Blob(['%PDF-1.4\n'], { type: 'application/pdf' }), width: 200, height: 100, scale: 1 }
      }),
      exportPdfVector: vi.fn() as unknown as ExportSession['exportPdfVector'],
      exportRasterBatch: vi.fn() as unknown as ExportSession['exportRasterBatch'],
      dispose: vi.fn(),
    }

    const figmaPlan = planAllAssets(doc, { scope: 'selection', pageId: doc.pages[0].id, revision: 1, nodeIds: [frame.id], figmaMode: true })
    await encodeAllAssetTask(figmaPlan.tasks[0], doc, new AbortController().signal, 'srgb', session)
    await encodeAllAssetTask(figmaPlan.tasks[1], doc, new AbortController().signal, 'srgb', session)
    expect(calls).toEqual([
      { format: 'pdf-vector', pdfRasterScale: 2 },
      { format: 'pdf-vector', pdfRasterScale: 1.5 },
    ])

    calls.length = 0
    const sketchPlan = planAllAssets(doc, { scope: 'selection', pageId: doc.pages[0].id, revision: 1, nodeIds: [frame.id], figmaMode: false })
    await encodeAllAssetTask(sketchPlan.tasks[0], doc, new AbortController().signal, 'srgb', session)
    expect(calls).toEqual([{ format: 'pdf', pdfRasterScale: undefined }])

    // UI row in Figma mode labels PDF presets as vector PDF, not bitmap PDF.
    const editor = makeEditor(doc)
    await mount(<AllAssetsExport editor={editor} />)
    expect(document.body.textContent).toContain('PDF · 矢量')
    expect(document.body.textContent).not.toContain('PDF · 位图')
  })
})

describe('#6601 defect 2: FigExportReview locate button preserves ExportOwner and review dialog', () => {
  function multiPageFigDoc() {
    const doc = blank('Fig Review Locate')
    doc.schemaVersion = 43
    const first = node('rectangle', 0, 0, 60, 60)
    first.name = 'Cover'
    const affected = node('rectangle', 20, 20, 80, 80)
    affected.name = 'Affected Card'
    const page2Id = uid()
    doc.nodes = { [first.id]: first, [affected.id]: affected }
    doc.pages[0].name = 'Page 1'
    doc.pages[0].children = [first.id]
    doc.pages.push({ id: page2Id, name: 'Page 2', children: [affected.id], background: '#ffffff' })
    const entry: FigExportAffectedLayer = {
      pageId: page2Id,
      pageName: 'Page 2',
      nodeId: affected.id,
      nodeName: affected.name,
      property: 'fills',
      noteCode: 'discarded-mesh-gradient',
    }
    return { doc, first, affected, page2Id, entry }
  }

  function mountFigReviewHost(editor: Editor, owner: ExportOwner) {
    const setExportRefusalChoice = vi.fn()
    let actionsRef: ReturnType<typeof createExportActions> | null = null
    function Harness() {
      const figReview = useFigExportReview('zh-CN', editor)
      actionsRef = createExportActions({
        editor,
        uiMode: 'figma',
        locale: 'zh-CN',
        exports: owner,
        setMenu: () => {},
        currentLibrary: () => undefined,
        setSketchImageAppearance: () => {},
        setExportRefusalChoice,
        exportRefusalChoiceBusy: false,
        setExportRefusalChoiceBusy: () => {},
        figReview,
        sketchReview: { approve: async () => ({ approved: true, meshRasterSize: 1024 }), dialog: null } as never,
        sketchImageAppearanceBusy: false,
        setSketchImageAppearanceBusy: () => {},
      })
      return <>{figReview.dialog}</>
    }
    return { Harness, setExportRefusalChoice, getActions: () => actionsRef! }
  }

  test.each(['discard', 'bake'] as const)('a refused Sketch %s retry consumes the original choice and reports the remaining layer', async fallback => {
    const { doc, first } = multiPageFigDoc()
    const editor = makeEditor(doc)
    const owner = new ExportOwner({ createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} })
    owners.push(owner)
    owner.activate(editor)
    const notify = vi.spyOn(editor, 'notify')
    const { Harness, getActions, setExportRefusalChoice } = mountFigReviewHost(editor, owner)
    await mount(<Harness />)
    const worker = fallback === 'discard' ? importWorkerMocks.exportSketchReportInWorker : importWorkerMocks.exportSketchBakedInWorker
    const reason = fallback === 'discard' ? 'Sketch export cannot preserve the clipping component set' : 'Sketch export cannot represent scaled or sheared affine placement'
    worker.mockRejectedValueOnce(new Error(reason + ' on layer `' + first.id + '`'))
    const initial = editor.authoredDocument
    await act(async () => {
      await getActions().generateRefusalChoiceExport({
        kind: 'sketch', fallback, document: editor.state.doc, label: 'test', reason: 'primary',
        session: editor.sessionGeneration, version: editor.state.version,
      })
    })
    expect(worker).toHaveBeenCalledTimes(1)
    expect(setExportRefusalChoice).toHaveBeenLastCalledWith(null)
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining('兼容副本'), {
      key: 'sketchExportFailed', error: expect.stringContaining(first.name),
    })
    expect(notify.mock.calls.at(-1)?.[0]).not.toContain('也可以选择')
    expect(notify.mock.calls.at(-1)?.[1]).toEqual(expect.objectContaining({ error: expect.not.stringContaining('you can also choose') }))
    expect(editor.authoredDocument).toBe(initial)
  })

  test('clicking Locate affected layer in generateFigExport switches page/selection without aborting export or closing dialog, then Export anyway saves', async () => {
    const { doc, affected, page2Id, entry } = multiPageFigDoc()
    const editor = makeEditor(doc)
    const owner = new ExportOwner({ createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} })
    owners.push(owner)
    owner.activate(editor)

    const saveExportFile = vi.fn(async () => ({ status: 'ok', displayName: 'Fig Review Locate.fig' }))
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile }
    importWorkerMocks.exportFigInWorker.mockResolvedValue({
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      omittedPresetFormats: [],
      fidelityNotes: ['discarded-mesh-gradient'],
      affectedLayers: [entry],
    })

    const { Harness, getActions } = mountFigReviewHost(editor, owner)
    await mount(<Harness />)

    let exportDone = false
    let pending: Promise<void>
    await act(async () => {
      pending = getActions().generateFigExport().then(() => { exportDone = true })
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeTruthy())
    const locateBtn = document.querySelector<HTMLButtonElement>('.fig-export-affected-locate')
    expect(locateBtn).toBeTruthy()

    await act(async () => { locateBtn!.click() })

    expect(editor.state.page).toBe(page2Id)
    expect(editor.state.selection).toEqual([affected.id])
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    expect(exportDone).toBe(false)

    const confirmBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === '继续导出')
    expect(confirmBtn).toBeTruthy()
    await act(async () => { confirmBtn!.click() })
    await pending!

    expect(saveExportFile).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  test('clicking Locate affected layer in generateRefusalChoiceExport (fig) keeps review open, while a real document edit still aborts and closes it', async () => {
    const { doc, affected, page2Id, entry } = multiPageFigDoc()
    const editor = makeEditor(doc)
    const owner = new ExportOwner({ createObjectURL: () => 'blob:unused', revokeObjectURL: () => {} })
    owners.push(owner)
    owner.activate(editor)

    const saveExportFile = vi.fn(async () => ({ status: 'ok', displayName: 'Compat.fig' }))
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile }
    importWorkerMocks.exportFigRelaxedInWorker.mockResolvedValue({
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
      discardedFeatures: ['discarded-mesh-gradient'],
      fidelityNotes: [],
      omittedPresetFormats: [],
      affectedLayers: [entry],
    })

    const { Harness, getActions } = mountFigReviewHost(editor, owner)
    await mount(<Harness />)

    let pending: Promise<void>
    await act(async () => {
      pending = getActions().generateRefusalChoiceExport({
        kind: 'fig',
        document: structuredClone(editor.state.doc),
        label: 'Compat',
        session: editor.sessionGeneration,
        version: editor.state.version,
        reason: 'Mesh gradient unsupported',
      })
      await Promise.resolve()
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(document.querySelector('.fig-export-affected-locate')).toBeTruthy())

    await act(async () => { document.querySelector<HTMLButtonElement>('.fig-export-affected-locate')!.click() })
    expect(editor.state.page).toBe(page2Id)
    expect(editor.state.selection).toEqual([affected.id])
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()

    // A genuine document edit MUST still fail closed and abort the stale review.
    await act(async () => {
      editor.updateProperties([affected.id], target => { target.name = 'Edited After Review' }, '重命名')
    })
    await pending!
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(saveExportFile).not.toHaveBeenCalled()
  })
})

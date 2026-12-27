// @vitest-environment jsdom
// Regression suite for #7939, #7684, and #7091:
// - #7939: FIG compatibility refusal retry closes the refusal dialog, never loops
//   with "Discard and continue exporting", and preserves the remaining blocker path.
// - #7684: PNG @2x compositing work budget failure localizes cleanly in zh-CN/en
//   with actionable alternatives and persists in the status footer past 4.2s.
// - #7091: Hollow stroked leaf overlapping an earlier stroked sibling behind it
//   bypasses CPU rectangular bitmap lift/smear (while keeping solid-backed lift).
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createExportActions } from './app-export-actions'
import { AppStatusFooter } from './app-status-chrome'
import { Editor } from './engine'
import { presentExportError } from './export-error-text'
import { ExportOwner } from './export-ownership'
import type { ExportRefusalChoicePrompt } from './ExportRefusalChoiceDialog'
import { figCompatibilityFailure, figExportDiscardableRefusal, figExportFailureText } from './fig-export-failure-text'
import { scene } from './geometry'
import { cpuLeafTranslationPlan } from './gesture-follow'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, type DesignDocument } from './model'

const mocks = vi.hoisted(() => ({
  exportFigInWorker: vi.fn(),
  exportFigRelaxedInWorker: vi.fn(),
  exportImage: vi.fn(),
}))

vi.mock('./import-file-worker', async importOriginal => {
  const actual = await importOriginal<typeof import('./import-file-worker')>()
  return {
    ...actual,
    exportFigInWorker: mocks.exportFigInWorker,
    exportFigRelaxedInWorker: mocks.exportFigRelaxedInWorker,
  }
})

vi.mock('./export', async importOriginal => {
  const actual = await importOriginal<typeof import('./export')>()
  return {
    ...actual,
    createExportSession: undefined,
    exportImage: mocks.exportImage,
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
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  mocks.exportFigInWorker.mockReset()
  mocks.exportFigRelaxedInWorker.mockReset()
  mocks.exportImage.mockReset()
})

afterEach(async () => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const owner of owners.splice(0)) owner.dispose()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#7939 FIG compatibility refusal failure does not loop', () => {
  test('figCompatibilityFailure removes discard-and-continue advice and preserves missing override path', () => {
    const raw = new Error('Error: unsupported: FIG cannot locate component override 0:3929')
    expect(figExportDiscardableRefusal(raw)).toBe(true)
    expect(figExportFailureText(raw, 'zh-CN')).toContain('丢弃后继续导出')

    const zh = figCompatibilityFailure(raw, 'zh-CN')
    expect(zh).toContain('兼容副本导出失败，源文档未修改。')
    expect(zh).toContain('0:3929')
    expect(zh).not.toContain('丢弃后继续导出')

    const en = figCompatibilityFailure(raw, 'en')
    expect(en).toContain('The compatibility copy failed. Your document is unchanged.')
    expect(en).toContain('0:3929')
    expect(en).not.toContain('Discard and continue exporting')
  })

  test('generateRefusalChoiceExport closes the dialog and reports figCompatibilityFailure instead of looping', async () => {
    const editor = makeEditor(blank('FIG refusal'))
    const owner = new ExportOwner()
    owners.push(owner)
    owner.activate(editor)
    let prompt: ExportRefusalChoicePrompt | null = {
      kind: 'fig',
      document: editor.state.doc,
      label: 'FIG refusal',
      session: editor.sessionGeneration,
      version: editor.state.version,
      reason: figExportFailureText('FIG cannot locate component override 0:3929', 'zh-CN')!,
    }
    const setPrompt = vi.fn((next: ExportRefusalChoicePrompt | null) => { prompt = next })
    const setBusy = vi.fn()
    mocks.exportFigRelaxedInWorker.mockRejectedValueOnce(new Error('FIG cannot locate component override 0:3929'))

    const actions = createExportActions({
      editor,
      uiMode: 'figma',
      locale: 'zh-CN',
      exports: owner,
      setMenu: vi.fn(),
      currentLibrary: () => undefined,
      setSketchImageAppearance: vi.fn(),
      setExportRefusalChoice: setPrompt,
      exportRefusalChoiceBusy: false,
      setExportRefusalChoiceBusy: setBusy,
      figReview: { approve: vi.fn().mockResolvedValue(true), chooseFonts: vi.fn(async (doc) => doc), dialog: undefined },
      sketchReview: { approve: vi.fn().mockResolvedValue({ approved: true, meshRasterSize: 1024 }), dialog: undefined },
      sketchImageAppearanceBusy: false,
      setSketchImageAppearanceBusy: vi.fn(),
    })

    await actions.generateRefusalChoiceExport(prompt)

    expect(prompt).toBeNull()
    expect(setPrompt).toHaveBeenCalledWith(null)
    expect(editor.state.message).toContain('兼容副本导出失败，源文档未修改。')
    expect(editor.state.message).toContain('0:3929')
    expect(editor.state.message).not.toContain('丢弃后继续导出')
    expect(editor.state.messagePresentation?.status.key).toBe('figExportFailed')
    expect(editor.state.messagePresentation?.status).toEqual({
      key: 'figExportFailed',
      error: figCompatibilityFailure('FIG cannot locate component override 0:3929', 'en'),
    })
  })

  test('superseded FIG refusal choice retry still clears the stale refusal dialog', async () => {
    const editor = makeEditor(blank('Superseded FIG refusal'))
    const owner = new ExportOwner()
    owners.push(owner)
    owner.activate(editor)
    let prompt: ExportRefusalChoicePrompt | null = {
      kind: 'fig',
      document: editor.state.doc,
      label: 'Superseded FIG refusal',
      session: editor.sessionGeneration,
      version: editor.state.version,
      reason: 'refused',
    }
    const setPrompt = vi.fn((next: ExportRefusalChoicePrompt | null) => { prompt = next })
    let resolveWorker!: (value: { bytes: Uint8Array; omittedPresetFormats: string[]; discardedFeatures: string[] }) => void
    mocks.exportFigRelaxedInWorker.mockImplementationOnce(() => new Promise(resolve => { resolveWorker = resolve }))

    const actions = createExportActions({
      editor,
      uiMode: 'figma',
      locale: 'zh-CN',
      exports: owner,
      setMenu: vi.fn(),
      currentLibrary: () => undefined,
      setSketchImageAppearance: vi.fn(),
      setExportRefusalChoice: setPrompt,
      exportRefusalChoiceBusy: false,
      setExportRefusalChoiceBusy: vi.fn(),
      figReview: { approve: vi.fn().mockResolvedValue(true), chooseFonts: vi.fn(async (doc) => doc), dialog: undefined },
      sketchReview: { approve: vi.fn().mockResolvedValue({ approved: true, meshRasterSize: 1024 }), dialog: undefined },
      sketchImageAppearanceBusy: false,
      setSketchImageAppearanceBusy: vi.fn(),
    })

    const pending = actions.generateRefusalChoiceExport(prompt)
    // Supersede the document snapshot while the worker is still running.
    editor.update([], () => {}, 'noop')
    resolveWorker({ bytes: new Uint8Array([1]), omittedPresetFormats: [], discardedFeatures: ['discarded-unresolved-component-override'] })
    await pending

    expect(prompt).toBeNull()
    expect(setPrompt).toHaveBeenCalledWith(null)
  })
})

describe('#7684 PNG @2x compositing work budget failure is localized and persistent', () => {
  test('presentExportError localizes PNG compositing and rasterization budgets in zh-CN and en', () => {
    const zh = (text: string) => text
    const en = (_zh: string, text: string) => text
    for (const raw of [
      'PNG export compositing work budget exceeded',
      'Error: PNG export compositing work budget exceeded',
    ]) {
      const zhShown = presentExportError(raw, zh)
      expect(zhShown).toContain('PNG 导出超出合成工作预算')
      expect(zhShown).toContain('1x')
      expect(zhShown).not.toContain('PNG export compositing work budget exceeded')
      const enShown = presentExportError(raw, en)
      expect(enShown).toContain('compositing work budget')
      expect(enShown).toContain('1x')
    }
    expect(presentExportError('Compositing memory budget exceeded', zh)).toContain('导出超出合成或栅格化预算')
    expect(presentExportError('Frame compositing work budget exceeded', zh)).toContain('导出超出合成或栅格化预算')
    expect(presentExportError('Scanline work budget exceeded', zh)).toContain('导出超出合成或栅格化预算')
    expect(presentExportError('Decoded image budget exceeded', zh)).toContain('图片解码超出像素预算')
  })

  test('generateExport png failure stays visible in zh-CN status footer beyond 4.2s instead of reverting to Ready', async () => {
    vi.useFakeTimers()
    const editor = makeEditor(blank('Large 219-layer FIG'))
    const owner = new ExportOwner()
    owners.push(owner)
    owner.activate(editor)
    mocks.exportImage.mockRejectedValueOnce(new Error('PNG export compositing work budget exceeded'))

    await mount(<AppStatusFooter editor={editor} uiMode="figma" locale="zh-CN" figmaScreenReader={false} />)
    const actions = createExportActions({
      editor,
      uiMode: 'figma',
      locale: 'zh-CN',
      exports: owner,
      setMenu: vi.fn(),
      currentLibrary: () => undefined,
      setSketchImageAppearance: vi.fn(),
      setExportRefusalChoice: vi.fn(),
      exportRefusalChoiceBusy: false,
      setExportRefusalChoiceBusy: vi.fn(),
      figReview: { approve: vi.fn().mockResolvedValue(true), chooseFonts: vi.fn(async (doc) => doc), dialog: undefined },
      sketchReview: { approve: vi.fn().mockResolvedValue({ approved: true, meshRasterSize: 1024 }), dialog: undefined },
      sketchImageAppearanceBusy: false,
      setSketchImageAppearanceBusy: vi.fn(),
    })

    await act(async () => {
      await actions.generateExport('png')
    })

    expect(editor.state.messagePresentation?.status.key).toBe('rasterExportFailed')
    expect(editor.state.message).toContain('PNG 导出超出合成工作预算')
    expect(editor.state.message).not.toContain('PNG export compositing work budget exceeded')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(editor.state.messagePresentation?.status.key).toBe('rasterExportFailed')
    expect(editor.state.message).not.toBe('就绪')
    expect(document.body.textContent).toContain('PNG 导出超出合成工作预算')
    expect(document.body.textContent).not.toContain('PNG export compositing work budget exceeded')
  })
})

describe('#7091 hollow stroked leaf over earlier stroked sibling skips CPU bitmap lift', () => {
  test('cpuLeafTranslationPlan returns null when an earlier stroked sibling overlaps a hollow stroked leaf, while keeping uniform solid-backed lift', () => {
    const doc = blank('Stacked L strokes')
    const group = node('group', 0, 0, 120, 120)
    const solidBackdrop = node('rectangle', 0, 0, 120, 120)
    solidBackdrop.fills = [paint('#0b1633', 'solid')]
    const underStroke = node('vector', 20, 20, 30, 20)
    underStroke.fills = []
    underStroke.strokes = [stroke('#1d4ed8', 2)]
    const topStroke = node('vector', 20, 20, 30, 20)
    topStroke.fills = []
    topStroke.strokes = [stroke('#38bdf8', 2)]

    group.children = [solidBackdrop.id, topStroke.id]
    doc.nodes = {
      [group.id]: group,
      [solidBackdrop.id]: solidBackdrop,
      [underStroke.id]: underStroke,
      [topStroke.id]: topStroke,
    }
    doc.pages[0].children = [group.id]

    // Over only a full uniform solid fill: CPU leaf translation stays enabled.
    const cleanEntries = scene(doc, doc.pages[0].id)
    expect(cpuLeafTranslationPlan(doc, doc.pages[0].id, topStroke.id, cleanEntries)).not.toBeNull()

    // With an overlapping earlier stroked sibling behind the hollow stroke:
    // lifting a rectangular screen crop would lift/smear the underlying stroke.
    group.children = [solidBackdrop.id, underStroke.id, topStroke.id]
    const stackedEntries = scene(doc, doc.pages[0].id)
    expect(cpuLeafTranslationPlan(doc, doc.pages[0].id, topStroke.id, stackedEntries)).toBeNull()
  })
})

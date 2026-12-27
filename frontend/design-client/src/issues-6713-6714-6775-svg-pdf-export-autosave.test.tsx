// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { exportImage, layerExportTarget, svgExportIssues, svgSource } from './export'
import {
  collectExportablePdfFrames,
  exportFramesToPdfBook,
  FRAME_PDF_TITLE_BAND,
} from './export-frames-pdf'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import {
  clearSketchExportFormats,
  figmaSliceIncludesPageBackground,
  nextLayerExportSetting,
  pageShowsBackgroundInExports,
  pdfVectorIssues,
  setPageShowsBackgroundInExports,
  setSketchExportAffixMode,
  setSketchExportTrim,
} from './export-metadata'
import {
  exportPresetsPreference,
  normalizePresetList,
} from './export-presets'
import { ExportPresetsManager } from './ExportPresetsManager'
import { ExportRefusalChoiceDialog } from './ExportRefusalChoiceDialog'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { LargeDocumentWorkspace, type SourceWorkspace } from './LargeDocumentWorkspace'
import type { LargeDocumentBridge } from './desktop'
import { ensureKernelLayoutEngine, initializePicking } from './kernel/picking'
import { blank, defaultLayerExportSetting, effect, node, paint, stroke, uid } from './model'
import { NodeExportPanel } from './NodeExportPanel'
import { defaultShaderDefinition, makeShaderDefinition } from './shader-model'
import { readBlobBytes } from './shared/encoding'
import { sourceSceneEdits } from './source-scene-patch'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement | undefined
let root: Root | undefined
let activeEditor: Editor | undefined

beforeAll(async () => {
  await initializePicking()
  await ensureKernelLayoutEngine()
})

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  exportPresetsPreference.reset()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  activeEditor?.dispose()
  activeEditor = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  exportPresetsPreference.reset()
  localStorage.clear()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  await act(async () => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

describe('#6713 SVG connector labels and WGSL shader export guards', () => {
  test('elbow connector with text label exports cleanly for both page and selection SVG under real WASM', () => {
    const doc = blank('Connector SVG')
    doc.schemaVersion = 10
    const boxA = node('rectangle', 0, 0, 80, 60)
    boxA.fills = [paint('#e2e8f0')]
    const boxB = node('rectangle', 240, 120, 80, 60)
    boxB.fills = [paint('#e2e8f0')]
    const conn = node('vector', 80, 30, 160, 120)
    conn.name = 'Flow Connector'
    conn.text = 'Step 1'
    conn.fontSize = 14
    conn.fills = []
    conn.strokes = [stroke('#2563eb', 2)]
    conn.connector = {
      from: { point: { x: 80, y: 30 }, nodeId: boxA.id, anchor: { x: 1, y: 0.5 } },
      to: { point: { x: 240, y: 150 }, nodeId: boxB.id, anchor: { x: 0, y: 0.5 } },
      style: 'elbow',
      labelPosition: 0.5,
      labelBackground: true,
    }
    doc.nodes[boxA.id] = boxA
    doc.nodes[boxB.id] = boxB
    doc.nodes[conn.id] = conn
    doc.pages[0].children = [boxA.id, boxB.id, conn.id]

    const pageId = doc.pages[0].id
    const pageSvg = svgSource(doc, pageId, { kind: 'page' }, 1, undefined, 'editable')
    expect(pageSvg.source).toContain('Step 1')
    expect(pageSvg.source).toContain(`connector-label-svg:${conn.id}:bg`)
    expect(pageSvg.source).toContain(`connector-label-svg:${conn.id}:text`)
    // Connector stroke must not be split over top of the label pill.
    expect(pageSvg.source).not.toContain(`surface-strokes-${conn.id}`)

    const selectionSvg = svgSource(doc, pageId, { kind: 'selection', nodeIds: [conn.id] }, 1, undefined, 'editable')
    expect(selectionSvg.source).toContain('Step 1')
    expect(selectionSvg.source).toContain(`connector-label-svg:${conn.id}:bg`)
    expect(selectionSvg.source).not.toContain(`surface-strokes-${conn.id}`)
  })

  test('WGSL shader fills and effects are reported by svgExportIssues/pdfVectorIssues, block strict SVG export, and never emit empty <filter>', async () => {
    const switchShader = makeShaderDefinition({
      id: 'switch-shader',
      name: 'Switch Shader',
      source: `@fragment fn main(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
        let idx = i32(floor(uv.x * 2.0));
        switch (idx) {
          case 0: { return vec4<f32>(1.0, 0.2, 0.2, 1.0); }
          default: { return vec4<f32>(0.2, 0.4, 1.0, 1.0); }
        }
      }`,
    })
    const simpleShader = defaultShaderDefinition('simple-shader', 'Simple Shader')

    // 1. Complex switch shader effect only -> reported in svgExportIssues, never emits empty <filter>
    const fxDoc = blank('Shader Effect')
    fxDoc.schemaVersion = 44
    const fxRect = node('rectangle', 0, 0, 120, 80)
    fxRect.fills = [paint('#3b82f6')]
    const shFx = effect('shader')
    shFx.shader = switchShader
    fxRect.effects = [shFx]
    fxDoc.nodes[fxRect.id] = fxRect
    fxDoc.pages[0].children = [fxRect.id]

    expect(svgExportIssues(fxDoc, fxDoc.pages[0].id)).toContain('滤镜效果')
    const fxRaw = svgSource(fxDoc, fxDoc.pages[0].id)
    expect(fxRaw.issues).toContain('滤镜效果')
    expect(fxRaw.source).not.toMatch(/<filter\b[^>]*>\s*<\/filter>/)
    expect(fxRaw.source).not.toContain(`filter="url(#effects-${fxRect.id})"`)
    await expect(exportImage(fxDoc, fxDoc.pages[0].id, 'svg')).rejects.toThrow(/SVG 暂不能无损保留/)

    // 2. Complex switch shader effect + drop shadow -> drop shadow still renders cleanly without broken input
    const mixedFxDoc = structuredClone(fxDoc)
    mixedFxDoc.nodes[fxRect.id].effects.push(effect('shadow'))
    const mixedRaw = svgSource(mixedFxDoc, mixedFxDoc.pages[0].id)
    expect(mixedRaw.source).toContain(`id="effects-${fxRect.id}"`)
    expect(mixedRaw.source).toContain('feGaussianBlur')
    expect(mixedRaw.source).not.toMatch(/<filter\b[^>]*>\s*<\/filter>/)

    // 3. Simple shader effect is ALSO flagged in svgExportIssues (not lossless vector SVG)
    const simpleFxDoc = blank('Simple Shader Effect')
    simpleFxDoc.schemaVersion = 44
    const simpleRect = node('rectangle', 0, 0, 100, 60)
    simpleRect.fills = [paint('#10b981')]
    const simpleFx = effect('shader')
    simpleFx.shader = simpleShader
    simpleRect.effects = [simpleFx]
    simpleFxDoc.nodes[simpleRect.id] = simpleRect
    simpleFxDoc.pages[0].children = [simpleRect.id]
    expect(svgExportIssues(simpleFxDoc, simpleFxDoc.pages[0].id)).toContain('滤镜效果')
    await expect(exportImage(simpleFxDoc, simpleFxDoc.pages[0].id, 'svg')).rejects.toThrow(/SVG 暂不能无损保留/)

    // 4. Shader fill (both complex switch and simple) -> flagged by svgExportIssues & pdfVectorIssues
    for (const shader of [switchShader, simpleShader]) {
      const fillDoc = blank('Shader Fill')
      fillDoc.schemaVersion = 44
      const fillRect = node('rectangle', 0, 0, 100, 60)
      const shFill = paint('#000000', 'shader')
      shFill.shader = shader
      fillRect.fills = [shFill]
      fillDoc.nodes[fillRect.id] = fillRect
      fillDoc.pages[0].children = [fillRect.id]

      expect(svgExportIssues(fillDoc, fillDoc.pages[0].id)).toContain('扩展渐变或图片裁切')
      expect(pdfVectorIssues(fillDoc, fillDoc.pages[0].id)).toContain('着色器填充')
      await expect(exportImage(fillDoc, fillDoc.pages[0].id, 'svg')).rejects.toThrow(/SVG 暂不能无损保留/)
    }
  })
})

describe('#6714 PDF frame export, ExportPresetsManager, ExportRefusalChoiceDialog, and Figma page Show in exports', () => {
  test('rotated frame comment inclusion uses rotated frame geometry instead of mismatched AABB+local size', async () => {
    const doc = blank('Rotated Comments PDF')
    doc.schemaVersion = 10
    const frame = node('frame', 0, 0, 400, 100)
    frame.name = 'Rotated 90'
    frame.fills = [paint('#ffffff')]
    // 90° rotation about origin + translation to (200, 200) -> world box [100..200] x [200..600]
    frame.transform = [0, 1, -1, 0, 200, 200]
    doc.nodes[frame.id] = frame
    doc.pages[0].children = [frame.id]
    doc.reviews = [
      {
        id: 'c-inside',
        kind: 'comment',
        pageId: doc.pages[0].id,
        position: { x: 150, y: 500 },
        resolved: false,
        messages: [{ id: 'm1', author: 'Alice', text: 'INSIDE_ROTATED_FRAME', createdAt: 1700000000000 }],
      },
      {
        id: 'c-outside',
        kind: 'comment',
        pageId: doc.pages[0].id,
        position: { x: 450, y: 250 },
        resolved: false,
        messages: [{ id: 'm2', author: 'Bob', text: 'OUTSIDE_ROTATED_FRAME', createdAt: 1700000000001 }],
      },
    ]

    const book = await exportFramesToPdfBook(doc, {
      frameIds: [frame.id],
      pageId: doc.pages[0].id,
      includeComments: true,
    })
    const bytes = await readBlobBytes(book.blob)
    const latin1 = new TextDecoder('latin1').decode(bytes)
    expect(latin1).toContain('INSIDE_ROTATED_FRAME')
    expect(latin1).not.toContain('OUTSIDE_ROTATED_FRAME')
  })

  test('tall vector frame (14372..14400pt] is blocked by preflight when Include frame titles is checked', async () => {
    const doc = blank('Tall Frame PDF')
    const tall = node('frame', 0, 0, 400, 14390)
    tall.name = 'Very Tall Frame'
    tall.fills = [paint('#ffffff')]
    doc.nodes[tall.id] = tall
    doc.pages[0].children = [tall.id]

    const withoutTitle = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id, includeFrameTitles: false })
    expect(withoutTitle[0].blocked).toBeUndefined()

    const withTitle = collectExportablePdfFrames(doc, { pageId: doc.pages[0].id, includeFrameTitles: true })
    expect(withTitle[0].blocked).toBe('title-bounds')
    expect(FRAME_PDF_TITLE_BAND).toBe(28)

    await expect(exportFramesToPdfBook(doc, {
      frameIds: [tall.id],
      pageId: doc.pages[0].id,
      includeFrameTitles: true,
    })).rejects.toThrow(/14400 pt/)

    activeEditor = new Editor(doc)
    await act(async () => {
      root!.render(<ExportFramesPdfDialog editor={activeEditor!} onClose={() => {}} />)
    })
    const submit = () => document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')!
    const titleToggle = () => document.querySelector<HTMLInputElement>('[data-testid="export-frames-pdf-titles"]')!
    expect(submit().disabled).toBe(false)

    await act(async () => { titleToggle().click() })
    expect(titleToggle().checked).toBe(true)
    expect(submit().disabled).toBe(true)
    expect(document.querySelector('.pdf-frame-block')?.textContent).toContain('14400 pt')
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Very Tall Frame"]')?.disabled).toBe(true)
  })

  test('NodeExportPanel disables Manage on locked layers and ExportPresetsManager never fakes apply success', async () => {
    const doc = blank('Locked Export')
    const rect = node('rectangle', 0, 0, 80, 60)
    rect.locked = true
    doc.nodes[rect.id] = rect
    doc.pages[0].children = [rect.id]
    activeEditor = new Editor(doc)
    activeEditor.select([rect.id])

    await act(async () => {
      root!.render(<NodeExportPanel editor={activeEditor!} node={rect} figmaMode />)
    })
    const manageBtn = document.querySelector<HTMLButtonElement>('[data-testid="toggle-export-presets-manager"]')!
    expect(manageBtn.disabled).toBe(true)

    // Even if ExportPresetsManager is rendered with onApply returning false (or applyDisabled),
    // it must never display a fake "Applied preset" confirmation.
    const onApplyFalse = vi.fn(() => false)
    await act(async () => {
      root!.render(<ExportPresetsManager onApply={onApplyFalse} />)
    })
    const applyBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === '应用')!
    await act(async () => { applyBtn.click() })
    expect(onApplyFalse).toHaveBeenCalledTimes(1)
    expect(document.querySelector('[role="status"]')?.textContent ?? '').not.toContain('已应用预设')
  })

  test('normalizePresetList deduplicates trimmed IDs and ExportPresetsManager preserves invalid scale errors across blur', async () => {
    const normalized = normalizePresetList([
      { id: 'dup', name: 'First', items: [{ scale: 1, suffix: '', format: 'png' }] },
      { id: ' dup ', name: 'Second', items: [{ scale: 2, suffix: '@2x', format: 'png' }] },
    ])
    expect(normalized).toHaveLength(2)
    expect(normalized[0].id).toBe('dup')
    expect(normalized[1].id).not.toBe('dup')
    expect(new Set(normalized.map(p => p.id)).size).toBe(2)

    await act(async () => { root!.render(<ExportPresetsManager />) })
    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-testid="create-export-preset"]')!.click()
    })
    const nameInput = document.querySelector<HTMLInputElement>('input[aria-label="导出预设名称"]')!
    const scaleInput = document.querySelector<HTMLInputElement>('input[aria-label="规则倍率 1"]')!
    const saveBtn = document.querySelector<HTMLButtonElement>('[data-testid="save-export-preset"]')!
    const statusText = () => document.querySelector<HTMLElement>('[role="status"]')?.textContent ?? ''

    await setInputValue(nameInput, 'Bad Scale Preset')
    const countBefore = exportPresetsPreference.getSnapshot().length

    for (const badScale of ['0', '999', '']) {
      await setInputValue(scaleInput, badScale)
      await act(async () => {
        scaleInput.focus()
        scaleInput.blur()
      })
      // Must NOT silently revert back to "1" on blur!
      expect(scaleInput.value).toBe(badScale)
      expect(statusText()).toContain('倍率')
      await act(async () => { saveBtn.click() })
      expect(exportPresetsPreference.getSnapshot()).toHaveLength(countBefore)
      expect(document.querySelector('[data-testid="export-preset-editor"]')).not.toBeNull()
    }
  })

  test('ExportRefusalChoiceDialog renders duplicate blocked layer names without React duplicate-key warnings', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const doc = blank('Dup Layers')
    await act(async () => {
      root!.render(
        <ExportRefusalChoiceDialog
          prompt={{
            kind: 'sketch',
            fallback: 'bake',
            document: doc,
            label: 'Sketch',
            session: 1,
            version: 1,
            reason: 'Contains rotated paths',
            blockedLayers: ['Rectangle', 'Rectangle', 'Rectangle'],
          }}
          busy={false}
          onCancel={() => {}}
          onConfirm={() => {}}
        />,
      )
    })
    const items = [...document.querySelectorAll('.sketch-refusal-layers li')].map(el => el.textContent)
    expect(items).toEqual(['Rectangle', 'Rectangle', 'Rectangle'])
    const keyWarnings = errSpy.mock.calls.filter(args => args.some(arg => String(arg).includes('same key')))
    expect(keyWarnings).toHaveLength(0)
  })

  test('Figma page Show in exports checkbox persists per page, follows page switches, and gates exports', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    const doc = blank('Page Export Toggle')
    doc.schemaVersion = 10
    doc.pages[0].background = '#ddeeff'
    const frame1 = node('frame', 0, 0, 120, 80)
    frame1.name = 'Export Card'
    frame1.fills = []
    const slice1 = node('slice', 0, 0, 100, 100)
    slice1.exportSettings = [defaultLayerExportSetting()]
    doc.nodes[frame1.id] = frame1
    doc.nodes[slice1.id] = slice1
    doc.pages[0].children = [frame1.id, slice1.id]
    const page2Id = uid()
    doc.pages.push({ id: page2Id, name: 'Page 2', children: [], background: '#ffeedd' })

    activeEditor = new Editor(doc)
    const renderInspector = async () => {
      await act(async () => { root!.render(<Inspector editor={activeEditor!} />) })
    }
    await renderInspector()

    // #8101: Show in exports is collapsed behind the Page background options icon toggle by default.
    expect(document.querySelector('[data-testid="page-show-in-exports"]')).toBeNull()
    const optionsToggle = document.querySelector<HTMLButtonElement>('[data-testid="page-bg-options-toggle"]')!
    expect(optionsToggle).not.toBeNull()
    await act(async () => { optionsToggle.click() })

    const checkbox = () => document.querySelector<HTMLInputElement>('[data-testid="page-show-in-exports"] input[type="checkbox"]')!
    expect(checkbox().checked).toBe(true)
    expect(pageShowsBackgroundInExports(activeEditor.state.doc, doc.pages[0].id)).toBe(true)
    expect(figmaSliceIncludesPageBackground(activeEditor.state.doc, activeEditor.state.doc.nodes[slice1.id], true)).toBe(true)
    expect(layerExportTarget(activeEditor.state.doc, doc.pages[0].id, activeEditor.state.doc.nodes[slice1.id], 0, true)).toMatchObject({
      kind: 'slice',
      includePageBackground: true,
    })

    // With Show in exports enabled, vector PDF with includePageBackground paints the page fill (#ddeeff).
    const pdfOn = await exportFramesToPdfBook(activeEditor.state.doc, {
      frameIds: [frame1.id],
      renderAsBitmaps: false,
      includePageBackground: true,
      includeFrameTitles: false,
    })
    const pdfOnText = new TextDecoder('latin1').decode(await readBlobBytes(pdfOn.blob))
    expect(pdfOnText).toContain('0.8667 0.9333 1 rg')

    // Uncheck on Page 1 -> persists false in document model and disables slice & PDF page background.
    await act(async () => { checkbox().click() })
    expect(activeEditor.lastChangeOutcome).toBe('committed')
    expect(checkbox().checked).toBe(false)
    expect(pageShowsBackgroundInExports(activeEditor.state.doc, doc.pages[0].id)).toBe(false)
    expect(figmaSliceIncludesPageBackground(activeEditor.state.doc, activeEditor.state.doc.nodes[slice1.id], true)).toBe(false)
    expect(layerExportTarget(activeEditor.state.doc, doc.pages[0].id, activeEditor.state.doc.nodes[slice1.id], 0, true)).not.toMatchObject({
      includePageBackground: true,
    })
    const pdfOff = await exportFramesToPdfBook(activeEditor.state.doc, {
      frameIds: [frame1.id],
      renderAsBitmaps: false,
      includePageBackground: true,
      includeFrameTitles: false,
    })
    const pdfOffText = new TextDecoder('latin1').decode(await readBlobBytes(pdfOff.blob))
    expect(pdfOffText).not.toContain('0.8667 0.9333 1 rg')

    // Switch to Page 2 -> checkbox follows Page 2's own state (still true).
    await act(async () => { activeEditor!.switchPage(page2Id) })
    expect(checkbox().checked).toBe(true)
    expect(pageShowsBackgroundInExports(activeEditor.state.doc, page2Id)).toBe(true)

    // Switch back to Page 1 -> checkbox remains false; undo restores true.
    await act(async () => { activeEditor!.switchPage(doc.pages[0].id) })
    expect(checkbox().checked).toBe(false)
    await act(async () => { activeEditor!.undo() })
    expect(checkbox().checked).toBe(true)
    expect(pageShowsBackgroundInExports(activeEditor.state.doc, doc.pages[0].id)).toBe(true)

    // Direct helper round-trip: re-enabling cleans up the page metadata cleanly.
    const cleanDoc = blank('Clean')
    setPageShowsBackgroundInExports(cleanDoc, cleanDoc.pages[0].id, false)
    expect(pageShowsBackgroundInExports(cleanDoc, cleanDoc.pages[0].id)).toBe(false)
    setPageShowsBackgroundInExports(cleanDoc, cleanDoc.pages[0].id, true)
    expect(pageShowsBackgroundInExports(cleanDoc, cleanDoc.pages[0].id)).toBe(true)
    expect(cleanDoc.designSystem?.sketchContainers?.sketchPageMetadata).toBeUndefined()
  })
})

describe('#6775 Sketch source scene patch for layer exportSettings and exportBindings', () => {
  test('sourceSceneEdits encodes adding default 1x PNG, affix/trim bindings, and clearing imported format fields', () => {
    const before = blank('Large Sketch Artboard')
    before.schemaVersion = 10
    const text = node('text', 20, 30, 120, 28)
    text.name = '室外安装'
    text.text = '室外安装'
    before.nodes[text.id] = text
    before.pages[0].children = [text.id]

    // 1. Add default 1x PNG export setting on an existing text layer
    const withPng = structuredClone(before)
    withPng.nodes[text.id].exportSettings = [nextLayerExportSetting(withPng, withPng.nodes[text.id])]
    const pngPatch = sourceSceneEdits(before, withPng) as Record<string, { patch: Record<string, unknown> }>
    expect(pngPatch[text.id].patch.exportSettings).toEqual([
      expect.objectContaining({ format: 'png', scale: 1, suffix: '' }),
    ])

    // 2. Toggle prefix mode and trim transparent pixels -> emits allowlisted exportBindings
    const withBindings = structuredClone(withPng)
    setSketchExportAffixMode(withBindings, withBindings.nodes[text.id], 0, 'prefix')
    setSketchExportTrim(withBindings, withBindings.nodes[text.id], true)
    const bindingPatch = sourceSceneEdits(withPng, withBindings) as Record<
      string,
      { patch: Record<string, unknown>; exportBindings?: Record<string, string | null> }
    >
    expect(bindingPatch[text.id].exportBindings).toEqual({
      sketchExportFormatFields: JSON.stringify([{ index: 0, fields: { namingScheme: 1 } }]),
      sketchTrimTransparentPixels: 'true',
    })

    // 3. Clearing export formats removes sketchExportFormatFields via null exportBinding
    const cleared = structuredClone(withBindings)
    clearSketchExportFormats(cleared, cleared.nodes[text.id])
    const clearPatch = sourceSceneEdits(withBindings, cleared) as Record<
      string,
      { patch: Record<string, unknown>; exportBindings?: Record<string, string | null> }
    >
    expect(clearPatch[text.id].patch.exportSettings).toEqual([])
    expect(clearPatch[text.id].exportBindings).toEqual({ sketchExportFormatFields: null })

    // 4. Unknown nodeMetadata binding mutations still fail closed
    const forged = structuredClone(withBindings)
    const meta = forged.designSystem!.sketchContainers!.nodeMetadata as Record<string, { bindings?: Record<string, string> }>
    meta[text.id].bindings!.sketchSourceBitmap = 'true'
    expect(() => sourceSceneEdits(withBindings, forged)).toThrow(/此页面会话支持已有图层的属性编辑/)
  })

  test('adding default 1x PNG export preset on a text layer in a large Sketch workspace commits via sceneCommit and allows Cmd+W close', async () => {
    const doc = blank('Large Sketch Board')
    doc.schemaVersion = 10
    const board = node('frame', 0, 0, 320, 240)
    const text = node('text', 20, 30, 120, 28)
    text.name = '室外安装'
    text.text = '室外安装'
    board.children = [text.id]
    doc.nodes[board.id] = board
    doc.nodes[text.id] = text
    doc.pages[0].children = [board.id]

    const live = {
      owner: { documentId: 'sketch-6775', sessionEpoch: 1 },
      revision: 0,
      name: 'large.sketch',
      format: 'sketch' as const,
      expandedBytes: 1_082_130_432,
      maxExpandedBytes: 4_294_967_296,
      indexedObjects: 4000,
      dirty: false,
      undoCount: 0,
      redoCount: 0,
    }
    const item = { key: '1:0', id: board.id, name: 'Board', kind: 'artboard', bytes: 34000, part: 'page.json', hasChildren: true }
    const sceneCommit = vi.fn(async (req: { json: string; key: string; expectedRevision: number }) => {
      live.revision += 1
      live.dirty = true
      return { status: 'ok' as const, ...live, key: '1:1', _received: req }
    })
    const closeBridge = vi.fn(async () => ({ status: 'ok' as const }))
    const bridge = {
      open: async () => ({ status: 'ok' as const, ...live }),
      children: async () => ({ status: 'ok' as const, items: [item], total: 1, hasMore: false }),
      scene: async () => ({ status: 'ok' as const, json: JSON.stringify(doc), warnings: [], nodes: 2, bytes: 4000 }),
      sceneCommit,
      close: closeBridge,
    } as unknown as LargeDocumentBridge

    let onCloseReq: ((request: { requestId: string }) => Promise<void>) | undefined
    const respondToClose = vi.fn(async () => ({ accepted: true }))
    const prevDesktop = (window as unknown as { coreDesktop?: unknown }).coreDesktop
    Object.defineProperty(window, 'coreDesktop', {
      configurable: true,
      value: {
        version: 1,
        onCommand: () => () => {},
        onCloseRequested: (fn: (request: { requestId: string }) => Promise<void>) => {
          onCloseReq = fn
          return () => {}
        },
        respondToClose,
      },
    })

    const parent = new Editor(blank('Parent'))
    let sourceRef: SourceWorkspace | null = null
    const onExit = vi.fn()
    const onWindowClose = vi.fn(async () => {})
    try {
      await act(async () => {
        root!.render(
          <LargeDocumentWorkspace
            renderWorkbench={source => {
              sourceRef = source
              return <div>{source.navigation}{source.error ? <p role="alert">{source.error}</p> : null}</div>
            }}
            bridge={bridge}
            parentEditor={parent}
            onExit={onExit}
            onWindowClose={onWindowClose}
          />,
        )
      })
      expect(sourceRef).not.toBeNull()
      // Add default 1x PNG export preset on the existing text layer
      await act(async () => {
        sourceRef!.editor.change('添加导出格式', draft => {
          const target = draft.nodes[text.id]
          target.exportSettings = [...(target.exportSettings ?? []), nextLayerExportSetting(draft, target)]
        })
      })
      // Trigger Cmd+W close -> must auto-save the exportSettings edit cleanly and hand off close
      expect(onCloseReq).toBeDefined()
      await act(async () => {
        await onCloseReq!({ requestId: 'cmd-w-6775' })
      })
      expect(sceneCommit).toHaveBeenCalledTimes(1)
      const payload = JSON.parse(sceneCommit.mock.calls[0][0].json) as Record<string, { patch: { exportSettings?: unknown[] } }>
      expect(payload[text.id].patch.exportSettings).toEqual([
        expect.objectContaining({ format: 'png', scale: 1, suffix: '' }),
      ])
      expect(document.querySelector('[role="alert"]')).toBeNull()
      expect(closeBridge).toHaveBeenCalledTimes(1)
      expect(onExit).toHaveBeenCalledTimes(1)
      expect(onWindowClose).toHaveBeenCalledWith('cmd-w-6775')
    } finally {
      parent.dispose()
      if (prevDesktop === undefined) delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
      else Object.defineProperty(window, 'coreDesktop', { configurable: true, value: prevDesktop })
    }
  })
})

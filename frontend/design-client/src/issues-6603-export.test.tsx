// @vitest-environment jsdom
// Regression suite for #6603:
// 1. ExportFramesPdfDialog & export-frames-pdf enforce Raster badge and 8192px/8,388,608px ceiling when renderAsBitmaps is checked.
// 2. MultiSelectionExportPanel includes 'eps' in EXECUTABLE_FORMATS.
// 3. slice-from-layer uses selectionLocalBounds on page root and inside auto-layout frames.
// 4.1 Sketch WebP quality slider commits one undo entry per drag and cancels cleanly on Escape.
// 4.2 AllAssetsExport sets proper MIME type on SVG preview Blobs and inflates .svgz previews without feeding gzip bytes to <img>.
// 4.3 ExportPanel clears selectedSliceId (and stale transform/groupOnly/sliceUseBg) on manual X/Y/W/H edits.
// 4.4 export-eps.ts draws upright text under Y-flipped CTM, outlines non-ASCII/CJK text, preserves multi-shape clipPaths, and skips zero-alpha fills.
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { gzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AllAssetsExport } from './AllAssetsExport'
import { Editor } from './engine'
import * as exportApi from './export'
import { epsFromSvg } from './export-eps'
import { collectExportablePdfFrames, exportFramesToPdfBook } from './export-frames-pdf'
import { ExportFramesPdfDialog } from './ExportFramesPdfDialog'
import {
  readLayerExportOptions,
  setLayerExportOptions,
  setSketchExportTrim,
  setSliceBackgroundColor,
  setSliceExportGroupContentsOnly,
} from './export-metadata'
import { ExportPanel } from './ExportPanel'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type DesignDocument } from './model'
import { buildMultiSelectionExportFiles } from './multi-selection-export'
import { MultiSelectionExportPanel } from './MultiSelectionExportPanel'
import { NodeExportPanel } from './NodeExportPanel'
import { readBlobBytes } from './shared/encoding'
import { createSliceFromLayer } from './slice-from-layer'

const roots: Root[] = []
const editors: Editor[] = []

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

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function pointerEvent(type: string, init: { pointerId?: number; button?: number; isPrimary?: boolean } = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId ?? 1 },
    button: { value: init.button ?? 0 },
    isPrimary: { value: init.isPrimary ?? true },
  })
  return event
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const editor of editors.splice(0)) editor.dispose()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#6603 defect 1: ExportFramesPdfDialog & export-frames-pdf renderAsBitmaps badge and pixel ceiling', () => {
  test('renderAsBitmaps switches vector badge to Raster and blocks 5000x5000 pt @ 2x before exportRasterBatch', async () => {
    const doc = blank('Huge Frame PDF')
    doc.schemaVersion = 10
    const huge = node('frame', 0, 0, 5000, 5000)
    huge.name = 'Huge Poster'
    huge.fills = [paint('#ffffff')]
    const small = node('frame', 5200, 0, 400, 300)
    small.name = 'Small Card'
    small.fills = [paint('#eef2ff')]
    doc.nodes = { [huge.id]: huge, [small.id]: small }
    doc.pages[0].children = [huge.id, small.id]

    const vectorFrames = collectExportablePdfFrames(doc, { rasterScale: 2, renderAsBitmaps: false })
    expect(vectorFrames.every(frame => !frame.blocked && !frame.rasterFallback)).toBe(true)

    const bitmapFrames = collectExportablePdfFrames(doc, { rasterScale: 2, renderAsBitmaps: true })
    const hugeMeta = bitmapFrames.find(frame => frame.id === huge.id)!
    const smallMeta = bitmapFrames.find(frame => frame.id === small.id)!
    expect(hugeMeta.blocked).toBe('raster-scale')
    expect(hugeMeta.rasterFallback).toBe(true)
    expect(hugeMeta.maxRasterScale).toBeLessThan(1)
    expect(smallMeta.blocked).toBeUndefined()
    expect(smallMeta.rasterFallback).toBe(true)

    const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch')
    await expect(
      exportFramesToPdfBook(doc, { frameIds: [huge.id], renderAsBitmaps: true, rasterScale: 2 }),
    ).rejects.toThrow(/8192 px|8388608/)
    expect(rasterSpy).not.toHaveBeenCalled()

    // Dialog updates badges, disables oversized frame, and disables submit when only huge frame exists.
    const hugeOnly = blank('Huge Only')
    const solo = node('frame', 0, 0, 5000, 5000)
    solo.name = 'Solo Huge'
    solo.fills = [paint('#ffffff')]
    hugeOnly.nodes = { [solo.id]: solo }
    hugeOnly.pages[0].children = [solo.id]

    const editor = makeEditor(doc)
    const root = await mount(<ExportFramesPdfDialog editor={editor} onClose={() => {}} />)
    const rowBadge = (id: string) =>
      document.querySelector(`[data-pdf-frame-id="${id}"] .dialog-badge`)?.textContent
    const rowCheckbox = (id: string) =>
      document.querySelector<HTMLInputElement>(`[data-pdf-frame-id="${id}"] input[type="checkbox"]`)!

    expect(rowBadge(huge.id)).toBe('Vector')
    expect(rowBadge(small.id)).toBe('Vector')
    expect(rowCheckbox(huge.id).disabled).toBe(false)

    const bitmapToggle = document.querySelector<HTMLInputElement>('[data-testid="export-frames-pdf-bitmaps"]')!
    await act(async () => { bitmapToggle.click() })

    expect(rowBadge(small.id)).toBe('Raster')
    expect(rowBadge(huge.id)).toBe('Unavailable')
    expect(rowCheckbox(huge.id).disabled).toBe(true)
    expect(rowCheckbox(huge.id).checked).toBe(false)

    await act(async () => { root.unmount() })
    roots.length = 0

    const soloEditor = makeEditor(hugeOnly)
    await mount(<ExportFramesPdfDialog editor={soloEditor} onClose={() => {}} />)
    const soloToggle = document.querySelector<HTMLInputElement>('[data-testid="export-frames-pdf-bitmaps"]')!
    const submit = document.querySelector<HTMLButtonElement>('[data-testid="export-frames-pdf-submit"]')!
    expect(submit.disabled).toBe(false)
    await act(async () => { soloToggle.click() })
    expect(submit.disabled).toBe(true)
  })
})

describe('#6603 defect 2: MultiSelectionExportPanel supports EPS presets', () => {
  test('selecting EPS presets in Sketch multi-selection keeps export enabled and produces EPS bytes', async () => {
    const doc = blank('Multi EPS')
    doc.schemaVersion = 10
    const a = node('rectangle', 0, 0, 40, 30)
    a.name = 'Card A'
    a.fills = [paint('#e11d48')]
    a.exportSettings = [{ id: 'eps-a', format: 'eps', scale: 1, suffix: '' }]
    const b = node('ellipse', 60, 0, 32, 32)
    b.name = 'Badge B'
    b.fills = [paint('#2563eb')]
    b.exportSettings = [{ id: 'eps-b', format: 'eps', scale: 1, suffix: '' }]
    doc.nodes = { [a.id]: a, [b.id]: b }
    doc.pages[0].children = [a.id, b.id]
    const editor = makeEditor(doc)
    editor.select([a.id, b.id])

    await mount(
      <MultiSelectionExportPanel editor={editor} nodes={[a, b]} sketch removeStacks={false} />,
    )

    const runBtn = document.querySelector<HTMLButtonElement>('[data-testid="multi-export-run"]')!
    expect(runBtn.disabled).toBe(false)
    expect(document.body.textContent).not.toContain('cannot be exported')
    expect(document.body.textContent).not.toContain('无法执行的导出预设')

    const files = await buildMultiSelectionExportFiles(doc, doc.pages[0].id, [a.id, b.id], {
      figmaMode: false,
      encoding: '',
    })
    expect(files.map(file => file.name)).toEqual(['Card A.eps', 'Badge B.eps'])
    for (const file of files) {
      expect(new TextDecoder().decode(await readBlobBytes(file.blob))).toContain('%!PS-Adobe-3.0 EPSF-3.0')
    }
  })
})

describe('#6603 defect 3: slice-from-layer honors selectionLocalBounds on page root and inside auto-layout', () => {
  function vectorWithOverflow(x: number, y: number) {
    const vec = node('vector', x, y, 40, 40)
    vec.name = 'Wide Vector'
    vec.network = {
      fillRule: 'nonzero',
      vertices: [
        { id: 'v0', x: -20, y: 0 },
        { id: 'v1', x: 80, y: 0 },
        { id: 'v2', x: 80, y: 60 },
        { id: 'v3', x: -20, y: 60 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
    }
    return vec
  }

  test('root-level and auto-layout loose groups and overflowing vectors produce full-bounds slices', () => {
    const doc = blank('Slice Bounds')
    doc.schemaVersion = 10

    // Root loose group: nominal 20x20 at (100,100), child at local (50,0) 80x40
    const rootGroup = node('group', 100, 100, 20, 20)
    rootGroup.name = 'Root Group'
    const rootChild = node('rectangle', 50, 0, 80, 40)
    rootGroup.children = [rootChild.id]

    // Root overflowing vector: nominal 40x40 at (200,200), vertices x=-20..80, y=0..60
    const rootVec = vectorWithOverflow(200, 200)

    // Auto-layout frame containing a loose group and overflowing vector
    const stack = node('frame', 300, 40, 260, 200)
    stack.name = 'Auto Stack'
    stack.layout = { mode: 'horizontal', align: 'start', justify: 'start', gap: 0, lineGap: 0, wrap: false, columns: 1, fillRows: false, padding: [0, 0, 0, 0] }
    const stackGroup = node('group', 0, 0, 20, 20)
    stackGroup.name = 'Stack Group'
    const stackChild = node('rectangle', 50, 0, 80, 40)
    stackGroup.children = [stackChild.id]
    const stackVec = vectorWithOverflow(100, 0)
    stack.children = [stackGroup.id, stackVec.id]

    doc.nodes = {
      [rootGroup.id]: rootGroup,
      [rootChild.id]: rootChild,
      [rootVec.id]: rootVec,
      [stack.id]: stack,
      [stackGroup.id]: stackGroup,
      [stackChild.id]: stackChild,
      [stackVec.id]: stackVec,
    }
    doc.pages[0].children = [rootGroup.id, rootVec.id, stack.id]
    const editor = makeEditor(doc)

    const rootGroupSliceId = createSliceFromLayer(editor, rootGroup.id)!
    const rootGroupSlice = editor.state.doc.nodes[rootGroupSliceId]
    expect({ x: rootGroupSlice.transform[4], y: rootGroupSlice.transform[5], width: rootGroupSlice.width, height: rootGroupSlice.height })
      .toEqual({ x: 150, y: 100, width: 80, height: 40 })

    const rootVecSliceId = createSliceFromLayer(editor, rootVec.id)!
    const rootVecSlice = editor.state.doc.nodes[rootVecSliceId]
    expect({ x: rootVecSlice.transform[4], y: rootVecSlice.transform[5], width: rootVecSlice.width, height: rootVecSlice.height })
      .toEqual({ x: 180, y: 200, width: 100, height: 60 })

    const stackGroupSliceId = createSliceFromLayer(editor, stackGroup.id)!
    const stackGroupSlice = editor.state.doc.nodes[stackGroupSliceId]
    expect({ width: stackGroupSlice.width, height: stackGroupSlice.height }).toEqual({ width: 80, height: 40 })

    const stackVecSliceId = createSliceFromLayer(editor, stackVec.id)!
    const stackVecSlice = editor.state.doc.nodes[stackVecSliceId]
    expect({ width: stackVecSlice.width, height: stackVecSlice.height }).toEqual({ width: 100, height: 60 })
  })
})

describe('#6603 defect 4.1: Sketch WebP quality slider commits single undo entry per drag', () => {
  test('8-step pointer drag produces 1 undo record and Escape cancels back to base value', async () => {
    const doc = blank('WebP Slider Undo')
    doc.schemaVersion = 10
    const layer = node('rectangle', 0, 0, 80, 60)
    layer.exportSettings = [{ id: 'webp-1', format: 'webp', scale: 1, suffix: '' }]
    doc.nodes = { [layer.id]: layer }
    doc.pages[0].children = [layer.id]
    setLayerExportOptions(doc, layer, 0, { webpLossless: false, webpQuality: 85 })

    const editor = makeEditor(doc)
    const root = createRoot(document.getElementById('root')!)
    roots.push(root)
    const renderPanel = () => act(async () => {
      root.render(<NodeExportPanel editor={editor} node={editor.state.doc.nodes[layer.id]} figmaMode={false} />)
    })
    await renderPanel()

    const slider = document.querySelector<HTMLInputElement>('input[aria-label="Layer WebP quality"]')!
    expect(slider).toBeTruthy()

    await act(async () => {
      slider.dispatchEvent(pointerEvent('pointerdown', { pointerId: 7 }))
      for (const value of [80, 75, 70, 65, 60, 58, 54, 50]) {
        setInputValue(slider, String(value))
      }
      slider.dispatchEvent(pointerEvent('pointerup', { pointerId: 7 }))
    })
    expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[layer.id], 0).webpQuality).toBe(50)

    await act(async () => { editor.undo() })
    expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[layer.id], 0).webpQuality).toBe(85)
    expect(editor.canUndo).toBe(false)

    // Drag + Escape cancels without adding an undo entry
    await renderPanel()
    const slider2 = document.querySelector<HTMLInputElement>('input[aria-label="Layer WebP quality"]')!
    await act(async () => {
      slider2.dispatchEvent(pointerEvent('pointerdown', { pointerId: 8 }))
      setInputValue(slider2, '40')
      slider2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(readLayerExportOptions(editor.state.doc, editor.state.doc.nodes[layer.id], 0).webpQuality).toBe(85)
    expect(editor.canUndo).toBe(false)
  })
})

describe('#6603 defect 4.2: AllAssetsExport sets image/svg+xml MIME type and inflates .svgz previews', () => {
  test('plain SVG preview has image/svg+xml Blob type and .svgz inflates preview while keeping gzip download bytes', async () => {
    const doc = blank('SVG Preview MIME')
    doc.schemaVersion = 10
    const rect = node('rectangle', 0, 0, 40, 30)
    rect.name = 'Icon'
    rect.fills = [paint('#e11d48')]
    rect.exportSettings = [
      { id: 'plain-svg', format: 'svg', scale: 1, suffix: '' },
      { id: 'gzip-svg', format: 'svg', scale: 1, suffix: '-gz' },
    ]
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]
    setLayerExportOptions(doc, rect, 1, { svgCompression: 'gzip' })

    const blobsByUrl = new Map<string, Blob>()
    let seq = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(value => {
      const url = `blob:test-mime-${seq++}`
      blobsByUrl.set(url, value as Blob)
      return url
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#e11d48"/></svg>'
    const svgzPayload = gzipSync(new TextEncoder().encode(svgPayload))
    const editor = makeEditor(doc)

    await mount(
      <AllAssetsExport
        editor={editor}
        encode={async task => ({
          bytes: task.path.endsWith('.svgz') ? svgzPayload : new TextEncoder().encode(svgPayload),
          width: 40,
          height: 30,
        })}
      />,
    )

    const exportBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === 'Export selected presets')!
    await act(async () => { exportBtn.click() })
    await vi.waitFor(() => expect(document.querySelectorAll('.all-assets-thumb img').length).toBe(2))

    const imgs = [...document.querySelectorAll<HTMLImageElement>('.all-assets-thumb img')]
    const plainImgBlob = blobsByUrl.get(imgs[0].getAttribute('src')!)!
    const svgzImgBlob = blobsByUrl.get(imgs[1].getAttribute('src')!)!
    expect(plainImgBlob.type).toBe('image/svg+xml')
    expect(svgzImgBlob.type).toBe('image/svg+xml')
    expect(new TextDecoder().decode(await readBlobBytes(svgzImgBlob))).toContain('<svg')

    const svgzDownloadLink = [...document.querySelectorAll<HTMLAnchorElement>('a[download]')].find(a => a.getAttribute('download')?.endsWith('.svgz'))!
    const svgzDownloadBlob = blobsByUrl.get(svgzDownloadLink.getAttribute('href')!)!
    const svgzDownloadBytes = await readBlobBytes(svgzDownloadBlob)
    expect([svgzDownloadBytes[0], svgzDownloadBytes[1]]).toEqual([0x1f, 0x8b])
  })
})

describe('#6603 defect 4.3: ExportPanel manual X/Y/W/H edits detach selectedSliceId', () => {
  test('editing Slice x clears selectedSliceId and drops stale rotated slice transform, groupOnly, and sliceUseBg', async () => {
    const doc = blank('Slice Edit Clear')
    doc.schemaVersion = 10
    const group = node('group', 0, 0, 120, 120)
    group.name = 'Card Group'
    const rect = node('rectangle', 10, 10, 80, 60)
    rect.fills = [paint('#3b82f6')]
    const slice = node('slice', 10, 10, 80, 60)
    slice.name = 'Rotated Slice'
    // 30 deg rotation so selectedSliceTransform is non-undefined
    const rad = Math.PI / 6
    slice.transform = [Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 10, 10]
    group.children = [rect.id, slice.id]
    doc.nodes = { [group.id]: group, [rect.id]: rect, [slice.id]: slice }
    doc.pages[0].children = [group.id]
    setSliceExportGroupContentsOnly(doc, slice, true)
    setSliceBackgroundColor(doc, slice, '#123456')
    setSketchExportTrim(doc, slice, true)

    const rasterSpy = vi.spyOn(exportApi, 'exportRasterBatch').mockResolvedValue([{
      name: 'slice.png',
      blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }),
      backend: 'cpu',
      width: 80,
      height: 60,
      scale: 1,
    }])
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:slice-preview')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const editor = makeEditor(doc)
    await mount(<ExportPanel editor={editor} onClose={() => {}} />)

    const sliceRadio = [...document.querySelectorAll<HTMLInputElement>('input[name="export-target"]')].find(
      input => input.parentElement?.textContent?.includes('Custom region'),
    )!
    await act(async () => { sliceRadio.click() })

    // Select the rotated canvas slice
    const sliceSelect = document.querySelector<HTMLButtonElement>('[aria-label="Select canvas slice"]')!
    await act(async () => { sliceSelect.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${slice.id}"]`)!.click()
    })
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Export group contents only"]')?.checked).toBe(true)
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Use slice background color"]')?.checked).toBe(true)

    // Manually edit Slice x -> must detach selectedSliceId & clear stale flags
    const xInput = document.querySelector<HTMLInputElement>('input[aria-label="Slice x"]')!
    await act(async () => { setInputValue(xInput, '25') })

    expect(document.querySelector<HTMLInputElement>('input[aria-label="Export group contents only"]')).toBeNull()
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Use slice background color"]')?.checked).toBe(false)

    // Generate export and verify the slice target has NO stale transform, groupOnly, backgroundColor, or trim
    const genBtn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === 'Export PNG')!
    expect(genBtn).toBeTruthy()
    await act(async () => { genBtn.click() })
    await vi.waitFor(() => expect(rasterSpy).toHaveBeenCalledTimes(1))
    const target = rasterSpy.mock.calls[0][3]
    expect(target).toMatchObject({ kind: 'slice', bounds: { x: 25, y: 0, width: 80, height: 60 } })
    expect(target && 'transform' in target ? target.transform : undefined).toBeUndefined()
    expect(target && 'exportGroupContentsOnly' in target ? target.exportGroupContentsOnly : undefined).toBeUndefined()
    expect(target && 'backgroundColor' in target ? target.backgroundColor : undefined).toBeUndefined()
    expect(target && 'trimTransparentPixels' in target ? target.trimTransparentPixels : undefined).toBeUndefined()
  })
})

describe('#6603 defect 4.4: export-eps.ts orientation, CJK text, multi-shape clipPath, and zero-alpha fills', () => {
  test('ASCII text uses upright negative-Y makefont, CJK text is outlined without ?, multi-shape clipPath keeps all shapes, and zero-alpha fills are omitted', async () => {
    const svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120">',
      '  <defs>',
      '    <clipPath id="multi">',
      '      <rect x="0" y="0" width="40" height="40" />',
      '      <circle cx="80" cy="20" r="20" />',
      '    </clipPath>',
      '  </defs>',
      '  <rect x="0" y="0" width="50" height="50" fill="rgba(0,0,0,0)" />',
      '  <rect x="10" y="10" width="50" height="50" fill="#ff000000" />',
      '  <rect x="20" y="20" width="50" height="50" fill="#0f00" />',
      '  <rect x="30" y="30" width="50" height="50" fill="color(srgb 1 0 0 / 0)" />',
      '  <g clip-path="url(#multi)">',
      '    <rect x="0" y="0" width="120" height="60" fill="#112233" />',
      '  </g>',
      '  <text x="10" y="90" font-size="16" fill="#000000">Hello</text>',
      '  <text x="10" y="112" font-size="16" fill="#112233">中文标题</text>',
      '</svg>',
    ].join('\n')

    const eps = new TextDecoder().decode(epsFromSvg(svg, 'Test EPS'))
    expect(eps).toContain('%!PS-Adobe-3.0 EPSF-3.0')

    // 1. Upright ASCII font matrix under Y-flipped root CTM (no scalefont flip bug)
    expect(eps).toContain('/Helvetica findfont [16 0 0 -16 0 0] makefont setfont')
    expect(eps).not.toContain('16 scalefont setfont')
    expect(eps).toContain('10 90 moveto (Hello) show')

    // 2. CJK text outlined into paths, never silently mangled to '?'
    expect(eps).not.toContain('(????)')
    expect(eps).not.toContain('(?)')

    // 3. Multi-shape clipPath emits only one newpath before all clip shapes (none between rect and circle)
    const clipStart = eps.indexOf('0 0 moveto\n40 0 lineto')
    const clipEnd = eps.indexOf('clip\nnewpath', clipStart)
    expect(clipStart).toBeGreaterThan(-1)
    expect(clipEnd).toBeGreaterThan(clipStart)
    const clipBlock = eps.slice(clipStart, clipEnd)
    expect(clipBlock).toContain('100 20 moveto')
    expect(clipBlock).not.toContain('newpath')

    // 4. Zero-alpha fills produce zero paint commands (only #112233 rect and text emit colors)
    expect(eps).not.toContain('1 0 0 setrgbcolor')
    expect(eps).not.toContain('0 1 0 setrgbcolor')
    // No 50x50 rect from rgba(0,0,0,0)
    expect(eps).not.toContain('50 0 lineto')

    // 5. Document EPS export always outlines text even if svgOutlineText: false is passed
    const doc = blank('EPS CJK Doc')
    doc.schemaVersion = 10
    const txt = node('text', 10, 10, 120, 30)
    txt.text = '中文测试'
    txt.fontSize = 18
    txt.fills = [paint('#112233')]
    doc.nodes = { [txt.id]: txt }
    doc.pages[0].children = [txt.id]
    const asset = await exportApi.exportImage(doc, doc.pages[0].id, 'eps', 1, undefined, undefined, { kind: 'page' }, { svgOutlineText: false })
    const docEps = new TextDecoder().decode(await readBlobBytes(asset.blob))
    expect(docEps).toContain('%!PS-Adobe-3.0 EPSF-3.0')
    expect(docEps).not.toContain('(?)')
    expect(docEps).not.toContain('(????)')
    expect(docEps).toContain('curveto')
  })
})

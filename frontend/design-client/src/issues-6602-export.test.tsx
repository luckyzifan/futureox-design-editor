// @vitest-environment jsdom
// Regression suite for #6602:
// 1. Figma slice includePageBackground: true applies to SVG and vector PDF exports.
// 2. DevInspector.exportAutoAsset sanitizes layer names so Electron's host
//    sanitizeDefaultExportName accepts design-system names (:, .., CON, >180B).
// 3. ExportRegionPicker clears active drags on window.blur and lostpointercapture.
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { unzlibSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
// @ts-expect-error desktop host module has no TypeScript declarations
import { sanitizeDefaultExportName } from '../../design-desktop/src/export-save.mjs'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import * as exportApi from './export'
import { setLayerExportOptions } from './export-metadata'
import { ExportRegionPicker } from './ExportRegionPicker'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, type Bounds, type DesignDocument } from './model'
import { readBlobBytes } from './shared/encoding'

const TINY_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='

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

/** Extract both uncompressed text and FlateDecode stream bodies from PDF bytes. */
function decodePdfStreams(bytes: Uint8Array): string {
  const latin1 = new TextDecoder('latin1').decode(bytes)
  const parts = [latin1]
  const streamToken = 'stream'
  const endToken = 'endstream'
  let offset = 0
  while (offset < bytes.length) {
    const start = latin1.indexOf(streamToken, offset)
    if (start < 0) break
    let bodyStart = start + streamToken.length
    if (bytes[bodyStart] === 0x0d && bytes[bodyStart + 1] === 0x0a) bodyStart += 2
    else if (bytes[bodyStart] === 0x0a) bodyStart += 1
    const end = latin1.indexOf(endToken, bodyStart)
    if (end < 0) break
    let bodyEnd = end
    while (bodyEnd > bodyStart && (bytes[bodyEnd - 1] === 0x0a || bytes[bodyEnd - 1] === 0x0d)) bodyEnd -= 1
    try {
      const inflated = unzlibSync(bytes.subarray(bodyStart, bodyEnd))
      parts.push(new TextDecoder('latin1').decode(inflated))
    } catch {
      parts.push(latin1.slice(bodyStart, bodyEnd))
    }
    offset = end + endToken.length
  }
  return parts.join('\n')
}

beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>'
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
})

afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => { root.unmount() })
  for (const editor of editors.splice(0)) editor.dispose()
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  interfacePreference.reset()
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('#6602 defect 1: Figma slice includePageBackground works in SVG and vector PDF', () => {
  function sliceFixture(pageBg = '#ff00aa') {
    const doc = blank('Figma Slice Background')
    doc.schemaVersion = 10
    doc.pages[0].background = pageBg
    const blue = node('rectangle', 20, 20, 40, 40)
    blue.name = 'Blue'
    blue.fills = [paint('#0055ff')]
    const slice = node('slice', 0, 0, 100, 100)
    slice.name = 'Export Slice'
    slice.exportSettings = [
      { id: 'svg-row', format: 'svg', scale: 1, suffix: '' },
      { id: 'pdf-row', format: 'pdf', scale: 1, suffix: '' },
    ]
    doc.nodes = { [blue.id]: blue, [slice.id]: slice }
    doc.pages[0].children = [blue.id, slice.id]
    return { doc, pageId: doc.pages[0].id, blue, slice }
  }

  test('default includePageBackground: true paints page background in both SVG and vector PDF', async () => {
    const { doc, pageId, slice } = sliceFixture('#ff00aa')
    const svgTarget = exportApi.layerExportTarget(doc, pageId, slice, 0, true)
    const pdfTarget = exportApi.layerExportTarget(doc, pageId, slice, 1, true)
    expect(svgTarget).toMatchObject({ kind: 'slice', includePageBackground: true })
    expect(pdfTarget).toMatchObject({ kind: 'slice', includePageBackground: true })

    const svgAsset = await exportApi.exportImage(doc, pageId, 'svg', 1, undefined, undefined, svgTarget)
    const svgText = new TextDecoder().decode(await readBlobBytes(svgAsset.blob))
    expect(svgText.toLowerCase()).toContain('#ff00aa')
    expect(svgText.toLowerCase()).toContain('#0055ff')

    const pdfAsset = await exportApi.exportImage(doc, pageId, 'pdf-vector', 1, undefined, undefined, pdfTarget)
    const pdfBytes = await readBlobBytes(pdfAsset.blob)
    expect(new TextDecoder().decode(pdfBytes.subarray(0, 5))).toBe('%PDF-')
    const pdfText = decodePdfStreams(pdfBytes)
    // #ff00aa -> R=1, G=0, B=170/255 ≈ 0.6667; #0055ff -> R=0, G=85/255 ≈ 0.3333, B=1
    expect(pdfText).toMatch(/1 0 0\.666[67] rg\s+0 0 100 100 re f/)
    expect(pdfText).toMatch(/0 0\.333[34] 1 rg/)
  })

  test('unchecking includePageBackground or hiding page background (alpha 0) keeps SVG and vector PDF transparent', async () => {
    const { doc, pageId, slice } = sliceFixture('#ff00aa')
    setLayerExportOptions(doc, slice, 0, { includePageBackground: false })
    setLayerExportOptions(doc, slice, 1, { includePageBackground: false })
    const svgTarget = exportApi.layerExportTarget(doc, pageId, slice, 0, true)
    const pdfTarget = exportApi.layerExportTarget(doc, pageId, slice, 1, true)

    const svgText = new TextDecoder().decode(await readBlobBytes((await exportApi.exportImage(doc, pageId, 'svg', 1, undefined, undefined, svgTarget)).blob))
    expect(svgText.toLowerCase()).not.toContain('#ff00aa')
    expect(svgText.toLowerCase()).toContain('#0055ff')

    const pdfText = decodePdfStreams(await readBlobBytes((await exportApi.exportImage(doc, pageId, 'pdf-vector', 1, undefined, undefined, pdfTarget)).blob))
    expect(pdfText).not.toMatch(/1 0 0\.666[67] rg/)
    expect(pdfText).toMatch(/0 0\.333[34] 1 rg/)

    // Hidden Figma page background (alpha 0) with includePageBackground: true stays transparent.
    const hidden = sliceFixture('color(srgb 1 0 0.6667 / 0)')
    const hiddenSvgTarget = exportApi.layerExportTarget(hidden.doc, hidden.pageId, hidden.slice, 0, true)
    const hiddenPdfTarget = exportApi.layerExportTarget(hidden.doc, hidden.pageId, hidden.slice, 1, true)
    const hiddenSvgText = new TextDecoder().decode(await readBlobBytes((await exportApi.exportImage(hidden.doc, hidden.pageId, 'svg', 1, undefined, undefined, hiddenSvgTarget)).blob))
    expect(hiddenSvgText).not.toContain('__export_backdrop__')
    expect(hiddenSvgText).not.toMatch(/rgba?\(100%,0%,66\.67%/)
    const hiddenPdfText = decodePdfStreams(await readBlobBytes((await exportApi.exportImage(hidden.doc, hidden.pageId, 'pdf-vector', 1, undefined, undefined, hiddenPdfTarget)).blob))
    expect(hiddenPdfText).not.toMatch(/1 0 0\.666[67] rg/)
  })
})

describe('#6602 defect 2: DevInspector.exportAutoAsset sanitizes filenames for Electron host validation', () => {
  test('common design-system layer names pass real export-save.mjs sanitizeDefaultExportName without rejection', async () => {
    const doc = blank('Dev Auto Assets')
    doc.schemaVersion = 10
    const container = node('frame', 0, 0, 400, 300)
    container.name = 'Container'

    const iconNames = ['icon:search', 'loading...', 'CON', 'a'.repeat(185)]
    const childIds: string[] = []
    for (const [idx, name] of iconNames.entries()) {
      const vec = node('vector', idx * 30, 0, 24, 24)
      vec.name = name
      vec.fills = [paint('#111827')]
      doc.nodes[vec.id] = vec
      childIds.push(vec.id)
    }
    const hero = node('rectangle', 0, 60, 160, 90)
    hero.name = 'hero 16:9'
    hero.fills = [{ ...paint('#ffffff', 'image'), image: TINY_PNG_DATA_URL }]
    doc.nodes[hero.id] = hero
    childIds.push(hero.id)

    container.children = childIds
    doc.nodes[container.id] = container
    doc.pages[0].children = [container.id]
    const editor = makeEditor(doc)

    vi.spyOn(exportApi, 'exportImage').mockImplementation(async (_d, _p, format) => ({
      name: `asset.${format}`,
      blob: new Blob([format === 'svg' ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : new Uint8Array([137, 80, 78, 71])], {
        type: format === 'svg' ? 'image/svg+xml' : 'image/png',
      }),
      width: 24,
      height: 24,
      scale: 1,
    }))

    const validatedNames: string[] = []
    const saveExportFile = vi.fn(async (req: { defaultName: string }) => {
      const checked = sanitizeDefaultExportName(req.defaultName)
      validatedNames.push(checked.name)
      return { status: 'ok', displayName: checked.name }
    })
    ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, saveExportFile }

    await mount(
      <DevInspector
        editor={editor}
        document={editor.state.doc}
        page={editor.state.page}
        selection={[container.id]}
        locale="en"
      />,
    )

    for (const id of childIds) {
      const button = document.querySelector<HTMLButtonElement>(`[data-testid="dev-auto-asset-export-${id}"]`)
      expect(button).toBeTruthy()
      const expectedCalls = saveExportFile.mock.calls.length + 1
      await act(async () => {
        button!.click()
        await vi.waitFor(() => expect(saveExportFile).toHaveBeenCalledTimes(expectedCalls))
        await Promise.resolve()
        await Promise.resolve()
      })
      expect(button!.disabled).toBe(false)
    }

    expect(saveExportFile).toHaveBeenCalledTimes(childIds.length)
    expect(validatedNames).toHaveLength(childIds.length)
    expect(validatedNames[0]).toBe('icon_search.svg')
    expect(validatedNames[1]).toBe('loading.svg')
    expect(validatedNames[2]).toBe('CON_.svg')
    expect(validatedNames[3].endsWith('.svg')).toBe(true)
    expect(new TextEncoder().encode(validatedNames[3]).byteLength).toBeLessThanOrEqual(180)
    expect(validatedNames[4]).toBe('hero 16_9.png')
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })
})

describe('#6602 defect 3: ExportRegionPicker clears active drag on window.blur and lostpointercapture', () => {
  function pointerEvent(type: string, init: { pointerId?: number; clientX?: number; clientY?: number; button?: number; isPrimary?: boolean } = {}) {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperties(event, {
      pointerId: { value: init.pointerId ?? 1 },
      clientX: { value: init.clientX ?? 0 },
      clientY: { value: init.clientY ?? 0 },
      button: { value: init.button ?? 0 },
      isPrimary: { value: init.isPrimary ?? true },
    })
    return event
  }

  test('blur and lostpointercapture reset drag state without cancelling picker so subsequent drag picks region', async () => {
    const doc = blank('Region Picker')
    const editor = makeEditor(doc)
    const canvas = document.createElement('div')
    document.body.appendChild(canvas)

    const picked: Bounds[] = []
    let cancelled = 0
    await mount(
      <ExportRegionPicker
        editor={editor}
        canvas={canvas}
        english
        onPick={box => picked.push(box)}
        onCancel={() => { cancelled += 1 }}
      />,
    )

    const overlay = canvas.querySelector<HTMLDivElement>('.export-region-picker')!
    expect(overlay).toBeTruthy()
    vi.spyOn(overlay, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
    })
    const captured = new Set<number>()
    overlay.setPointerCapture = (id: number) => { captured.add(id) }
    overlay.hasPointerCapture = (id: number) => captured.has(id)
    overlay.releasePointerCapture = (id: number) => { captured.delete(id) }

    // Drag 1 interrupted by window.blur
    await act(async () => {
      overlay.dispatchEvent(pointerEvent('pointerdown', { pointerId: 1, clientX: 10, clientY: 20 }))
      overlay.dispatchEvent(pointerEvent('pointermove', { pointerId: 1, clientX: 90, clientY: 120 }))
    })
    expect(canvas.querySelector('.export-region-outline')).toBeTruthy()

    await act(async () => { window.dispatchEvent(new Event('blur')) })
    expect(canvas.querySelector('.export-region-outline')).toBeNull()
    expect(captured.size).toBe(0)
    expect(cancelled).toBe(0)

    // Drag 2 interrupted by lostpointercapture (while foreign pointerId is ignored)
    await act(async () => {
      overlay.dispatchEvent(pointerEvent('pointerdown', { pointerId: 2, clientX: 20, clientY: 30 }))
      overlay.dispatchEvent(pointerEvent('pointermove', { pointerId: 2, clientX: 120, clientY: 130 }))
    })
    expect(canvas.querySelector('.export-region-outline')).toBeTruthy()
    await act(async () => { overlay.dispatchEvent(pointerEvent('lostpointercapture', { pointerId: 99 })) })
    expect(canvas.querySelector('.export-region-outline')).toBeTruthy()

    await act(async () => { overlay.dispatchEvent(pointerEvent('lostpointercapture', { pointerId: 2 })) })
    expect(canvas.querySelector('.export-region-outline')).toBeNull()
    expect(cancelled).toBe(0)

    // Drag 3 succeeds normally after recovery
    await act(async () => {
      overlay.dispatchEvent(pointerEvent('pointerdown', { pointerId: 3, clientX: 40, clientY: 50 }))
      overlay.dispatchEvent(pointerEvent('pointermove', { pointerId: 3, clientX: 140, clientY: 170 }))
      overlay.dispatchEvent(pointerEvent('pointerup', { pointerId: 3, clientX: 140, clientY: 170 }))
    })
    expect(picked).toHaveLength(1)
    expect(picked[0].width).toBeGreaterThan(0)
    expect(picked[0].height).toBeGreaterThan(0)
    expect(cancelled).toBe(0)
  })
})

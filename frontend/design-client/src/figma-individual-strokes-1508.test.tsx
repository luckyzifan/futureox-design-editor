import { readFileSync } from 'node:fs'
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import { parseDocumentJson } from './document-compact-json'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { compileSchema, decodeBinarySchema } from 'kiwi-schema'
import { deflateSync, inflateSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { figArchive, importFig } from './import-fig'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { Scene } from './Renderer'
import { Editor } from './engine'
import { createEditorDesignAutomation } from './automation/index'
import { blank, node, paint, stroke, validateDocument, type DesignDocument } from './model'
import { prepareDocumentForEditing } from './kernel/picking'
import { forma_decode_json, forma_encode_json, VectorEngine } from './generated/design-kernel/design_kernel'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM } = await import('jsdom')
  const d = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? d.window : d.window[key])
  return d
})
bootstrap.window.close()

const nativeFig = new Uint8Array(readFileSync(new URL(
  '../../../testing/fixtures/design/figma-materials-native-2026-10-08.fig', import.meta.url,
)))
const canvasFig = figArchive(nativeFig)['canvas.fig']
const schemaLen = new DataView(canvasFig.buffer, canvasFig.byteOffset, canvasFig.byteLength).getUint32(12, true)
const schemaBytes = canvasFig.slice(16, 16 + schemaLen)
const kiwiSchema = decodeBinarySchema(inflateSync(schemaBytes))
const kiwiEncoder = compileSchema(kiwiSchema)

const guid = (localID: number, sessionID = 1) => ({ sessionID, localID })

function encodeFigArchive(nodeChanges: Record<string, unknown>[]) {
  const message = kiwiEncoder.encodeMessage({ blobs: [], nodeChanges })
  const parts = [schemaBytes, deflateSync(message)]
  const bytes = new Uint8Array(12 + parts.reduce((sum, part) => sum + 4 + part.length, 0))
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('fig-kiwi'))
  view.setUint32(8, 15, true)
  let offset = 12
  for (const part of parts) {
    view.setUint32(offset, part.length, true)
    bytes.set(part, offset + 4)
    offset += part.length + 4
  }
  return bytes
}

function renderRgbaAndPng(doc: DesignDocument, pageId: string, width: number, height: number) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(doc))
    const options = JSON.stringify({ pageId, width, height, view: { x: 0, y: 0, zoom: 1 } })
    const rgba = engine.render_rgba(options)
    const png = engine.render_png(options)
    const pdf = engine.export_pdf_vector(options)
    return { rgba, png, pdf }
  } finally {
    engine.free()
  }
}

function px(rgba: Uint8Array, width: number, x: number, y: number) {
  const i = (y * width + x) * 4
  return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

let dom: JSDOM, root: Root, mount: HTMLDivElement, editor: Editor | undefined

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'Node', 'Element', 'Event', 'MouseEvent', 'localStorage']) {
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  interfacePreference.reset()
})

describe('Issue #1508 — Figma Individual Strokes end-to-end fidelity', () => {
  test('imports bottom-only 1px .fig divider without turning into a 4-sided box, round-trips .fd, and exports PNG/SVG/PDF', () => {
    const archive = encodeFigArchive([
      { guid: guid(1), type: 'DOCUMENT', name: 'Document', documentColorProfile: 'SRGB' },
      {
        guid: guid(2),
        type: 'CANVAS',
        name: 'Page',
        backgroundColor: { r: 1, g: 1, b: 1, a: 1 },
        parentIndex: { guid: guid(1), position: 'a' },
      },
      {
        guid: guid(3),
        type: 'FRAME',
        name: 'Divider Row',
        parentIndex: { guid: guid(2), position: 'a' },
        size: { x: 40, y: 24 },
        transform: { m00: 1, m01: 0, m02: 4, m10: 0, m11: 1, m12: 4 },
        fillPaints: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }],
        strokePaints: [{ type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1, visible: true }],
        strokeAlign: 'INSIDE',
        strokeWeight: 1,
        borderStrokeWeightsIndependent: true,
        borderTopWeight: 0,
        borderRightWeight: 0,
        borderBottomWeight: 1,
        borderLeftWeight: 0,
      },
    ])

    const imported = importFig(archive)
    validateDocument(imported.document)
    expect(imported.document.schemaVersion).toBe(38)
    expect(imported.warnings.some((w) => w.includes('borderStrokeWeightsIndependent') || w.includes('非均匀'))).toBe(false)

    const prepared = prepareDocumentForEditing(imported.document)
    const row = Object.values(prepared.nodes).find((n) => n.name === 'Divider Row')!
    expect(row.strokeWeights).toEqual([0, 0, 1, 0])

    const pageId = prepared.pages[0].id
    const { rgba, png, pdf } = renderRgbaAndPng(prepared, pageId, 48, 32)
    // PNG magic signature
    expect(Array.from(png.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10])
    // PDF 1.7 header
    expect(new TextDecoder().decode(pdf.slice(0, 8))).toBe('%PDF-1.7')
    // Crisp 1px bottom line at y=27 across x=4..43, while top/left/right stay pure white
    for (let x = 4; x < 44; x++) {
      expect(px(rgba, 48, x, 27)).toEqual([0, 0, 0, 255])
      expect(px(rgba, 48, x, 26)).toEqual([255, 255, 255, 255])
      expect(px(rgba, 48, x, 4)).toEqual([255, 255, 255, 255])
    }
    for (let y = 4; y < 27; y++) {
      expect(px(rgba, 48, 4, y)).toEqual([255, 255, 255, 255])
      expect(px(rgba, 48, 43, y)).toEqual([255, 255, 255, 255])
    }

    // SVG Scene rendering uses pre-aligned kernelStrokePaths without secondary clipPath/mask on the stroke path
    const svg = renderToStaticMarkup(<svg><Scene doc={prepared} pageId={pageId} exporting /></svg>)
    expect(svg).toContain('<path d="M40,24L0,24L0,23L40,23Z" fill="#000000" fill-opacity="1" fill-rule="nonzero"')

    // .fd binary round-trip
    const fdBytes = forma_encode_json(JSON.stringify(prepared))
    const reopened = validateDocument(parseDocumentJson(forma_decode_json(fdBytes)))
    expect(reopened.schemaVersion).toBe(38)
    const reopenedRow = Object.values(reopened.nodes).find((n) => n.name === 'Divider Row')!
    expect(reopenedRow.strokeWeights).toEqual([0, 0, 1, 0])
    const reopenedRender = renderRgbaAndPng(reopened, reopened.pages[0].id, 48, 32)
    expect(Array.from(reopenedRender.rgba)).toEqual(Array.from(rgba))
  })

  test('renders custom 4-side weights with rounded corners across inside, center, and outside alignments', () => {
    for (const [align, topY, bottomY] of [
      ['inside', 11, 47],
      ['center', 10, 50],
      ['outside', 9, 53],
    ] as const) {
      const card = node('rectangle', 10, 10, 60, 40)
      card.fills = []
      card.radii = [8, 10, 12, 6]
      card.smoothing = 0.6
      card.strokes = [{ ...stroke('#0055ff', 2), align, cap: 'butt', join: 'round' }]
      card.strokeWeights = [2, 4, 6, 8]
      const doc = blank(`align-${align}`)
      doc.schemaVersion = 38
      doc.pages[0].background = '#ffffff'
      doc.nodes[card.id] = card
      doc.pages[0].children = [card.id]
      validateDocument(doc)

      const { rgba, pdf } = renderRgbaAndPng(doc, doc.pages[0].id, 84, 64)
      expect(px(rgba, 84, 40, topY)).toEqual([0, 85, 255, 255])
      expect(px(rgba, 84, 40, bottomY)).toEqual([0, 85, 255, 255])
      expect(px(rgba, 84, 40, 30)).toEqual([255, 255, 255, 255])
      expect(new TextDecoder().decode(pdf.slice(0, 8))).toBe('%PDF-1.7')

      const svg = renderToStaticMarkup(<svg><Scene doc={doc} pageId={doc.pages[0].id} exporting /></svg>)
      expect(svg).toContain('fill="#0055ff"')
      expect(svg).not.toContain(`mask="url(#outside-${card.id})"`)
    }
  })

  test('supports Inspector preset/custom editing, multi-selection editing, single-step undo/redo, STROKE_FLOAT bindings, and MCP node.update', async () => {
    const first = node('rectangle', 0, 0, 80, 40)
    first.fills = [paint('#ffffff')]
    first.strokes = [{ ...stroke('#112233', 2), align: 'inside' }]
    const second = node('frame', 100, 0, 80, 40)
    second.strokes = [{ ...stroke('#112233', 2), align: 'inside' }]

    const doc = blank('individual strokes inspector')
    doc.nodes = { [first.id]: first, [second.id]: second }
    doc.pages[0].children = [first.id, second.id]
    editor = new Editor(doc)
    editor.select([first.id])

    await act(async () => {
      root.render(
        <PendingEditContext.Provider value={editor!}>
          <Inspector editor={editor!} />
        </PendingEditContext.Provider>,
      )
    })

    const individualToggle = mount.querySelector<HTMLButtonElement>('[data-testid="figma-individual-strokes-toggle"]')
    expect(individualToggle).not.toBeNull()
    await act(async () => { individualToggle!.click() })

    const sideSelect = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="四边描边"]')
    expect(sideSelect).not.toBeNull()
    expect(sideSelect!.dataset.value).toBe('all')
    const chooseSide = async (label: string, value: string) => {
      const trigger = mount.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)
      expect(trigger).not.toBeNull()
      await act(async () => { trigger!.click() })
      const option = document.querySelector<HTMLButtonElement>(`[role="listbox"][aria-label="${label}"] [role="option"][data-value="${value}"]`)
      expect(option).not.toBeNull()
      await act(async () => { option!.click() })
    }

    // Switch to Bottom preset -> single undo step promotes schemaVersion to 38 and sets [0, 0, 2, 0]
    const beforeDoc = editor.state.doc
    const beforeVersion = editor.state.version
    await chooseSide('四边描边', 'bottom')
    expect(editor.state.version).toBe(beforeVersion + 1)
    expect(editor.state.doc.schemaVersion).toBe(38)
    expect(editor.state.doc.nodes[first.id].strokeWeights).toEqual([0, 0, 2, 0])

    // Single-step undo & redo
    await act(async () => editor!.undo())
    expect(editor.state.doc).toEqual(beforeDoc)
    expect(editor.state.doc.nodes[first.id].strokeWeights).toBeUndefined()
    await act(async () => editor!.redo())
    expect(editor.state.doc.nodes[first.id].strokeWeights).toEqual([0, 0, 2, 0])

    // Switch to Custom and edit Top side weight
    await chooseSide('四边描边', 'custom')
    const topInput = mount.querySelector<HTMLInputElement>('input[aria-label="上边粗细"]')
    expect(topInput).not.toBeNull()
    await act(async () => {
      topInput!.focus()
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(topInput, '5')
      topInput!.dispatchEvent(new Event('input', { bubbles: true }))
      topInput!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(editor.state.doc.nodes[first.id].strokeWeights).toEqual([5, 0, 2, 0])

    // English locale check
    await act(async () => { interfacePreference.set({ locale: 'en' }) })
    expect(mount.querySelector('button[role="combobox"][aria-label="Individual strokes"]')).not.toBeNull()
    expect(mount.querySelector('input[aria-label="Top stroke weight"]')).not.toBeNull()
    await act(async () => { interfacePreference.set({ locale: 'zh-CN' }) })

    // Multi-selection editing via MultiStylePanel
    await act(async () => { editor!.select([first.id, second.id]) })
    const multiSelect = mount.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="描边 1 四边"]')
    expect(multiSelect).not.toBeNull()
    await chooseSide('描边 1 四边', 'top')
    expect(editor.state.doc.nodes[first.id].strokeWeights).toEqual([5, 0, 0, 0])
    expect(editor.state.doc.nodes[second.id].strokeWeights).toEqual([2, 0, 0, 0])

    // MCP automation: variable.bind on strokeWeights.2 + mode switch + node.update
    const api = createEditorDesignAutomation(editor)
    try {
      const state0 = await api.execute({ method: 'document.get', params: {} })
      expect(state0.ok).toBe(true)
      let rev = state0.revision!
      const exec = async (method: string, params: Record<string, unknown>) => {
        let res!: Awaited<ReturnType<typeof api.execute>>
        await act(async () => {
          res = await api.execute({
            method,
            params,
            documentId: editor!.state.doc.id,
            session: editor!.sessionGeneration,
            expectedRevision: rev,
          })
        })
        expect(res.ok, JSON.stringify(res)).toBe(true)
        rev = res.revision!
        return res
      }
      await exec('collection.create', { id: 'col-stroke', name: 'Borders', modes: ['Light', 'Heavy'], defaultMode: 'Light' })
      await exec('variable.create', { id: 'var-b', name: 'border/bottom', collectionId: 'col-stroke', kind: 'number', values: { Light: 1, Heavy: 6 } })
      await exec('node.update', { ids: [second.id], patch: { strokeWeights: [0, 0, 1, 0] } })
      await exec('variable.bind', { nodeId: second.id, path: 'strokeWeights.2', variableId: 'var-b' })
      expect(editor.state.doc.nodes[second.id].strokeWeights).toEqual([0, 0, 1, 0])

      await exec('collection.setActiveMode', { collectionId: 'col-stroke', mode: 'Heavy' })
      expect(editor.state.doc.nodes[second.id].strokeWeights).toEqual([0, 0, 6, 0])

      await exec('variable.unbind', { nodeId: second.id, path: 'strokeWeights.2' })
      const beforeClear = editor.authoredDocument
      const rejected = await api.execute({
        method: 'node.update',
        params: { ids: [second.id], patch: { strokeWeights: null } },
        documentId: editor.state.doc.id,
        session: editor.sessionGeneration,
        expectedRevision: rev,
      })
      expect(rejected.ok).toBe(false)
      expect(editor.authoredDocument).toEqual(beforeClear)
      const strokes = editor.authoredDocument.nodes[second.id].strokes.map(stroke => {
        const { strokeSide: _side, ...rest } = stroke
        return rest
      })
      await exec('node.update', { ids: [second.id], patch: { strokeWeights: null, strokes } })
      expect(editor.state.doc.nodes[second.id].strokeWeights).toBeUndefined()
    } finally {
      api.dispose()
    }
  })
})

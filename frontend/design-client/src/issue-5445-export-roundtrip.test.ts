import { installTestGlobals } from './test-dom'
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { decodePngRgba } from './animation-export'
import { serializeDocumentJson, parseDocumentJson } from './document-compact-json'
import { emptySystem } from './design-system'
import { updateImageAdjustField } from './image-editing'
import { importFig } from './import-fig'
import { selectedFigDocument } from './sketch-selection-export'
import {
  defaultImageAdjust,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  blank,
  effect,
  isIdentityImageAdjust,
  node,
  paint,
  validateDocument,
  type DesignDocument,
} from './model'
import {
  VectorEngine,
  export_fig_relaxed_report_json,
  export_fig_report_json,
  export_sketch_image_appearance_json,
  export_sketch_report_json,
  forma_decode_json as wasmFormaDecode,
  forma_encode_json as wasmFormaEncode,
  transcode_export_png,
} from './generated/design-kernel/design_kernel'
import { planAllAssets } from './all-assets-plan'
import { encodeAllAssetTask } from './all-assets-run'
import type { KernelOptions } from './kernel/client'
import { vi } from 'vitest'

test('#5445 isIdentityImageAdjust covers all authored adjustment fields', () => {
  expect(isIdentityImageAdjust(defaultImageAdjust())).toBe(true)
  const extended = {
    ...defaultImageAdjust(),
    detail: 0.3,
    vignette: 0.5,
    brightness: 0.2,
    highlightShadowThreshold: 0.4,
  }
  expect(isIdentityImageAdjust(extended)).toBe(false)
  expect(isIdentityImageAdjust({ ...defaultImageAdjust(), highlightShadowThreshold: 0.4 })).toBe(false)
  expect(updateImageAdjustField(extended, 'exposure', 0)).toMatchObject({
    exposure: 0, detail: 0.3, vignette: 0.5, brightness: 0.2, highlightShadowThreshold: 0.4,
  })
  expect(isIdentityImageAdjust({ ...defaultImageAdjust(), detail: 0.1 })).toBe(false)
  expect(isIdentityImageAdjust({ ...defaultImageAdjust(), vignette: 0.1 })).toBe(false)
  expect(isIdentityImageAdjust({ ...defaultImageAdjust(), brightness: 0.1 })).toBe(false)
})

test('#5445 compact JSON preserves explicit format:fig in mixed documents and optional zero/false/null fields', () => {
  const doc = blank('Mixed format')
  doc.schemaVersion = 43
  const figNode = node('frame', 0, 0, 100, 80)
  figNode.layout = { ...defaultLayout(), reverseFlow: false, bordersAffectLayout: false }
  figNode.sizing = { ...defaultSizing(), justifySelf: null }
  const sketchNode = node('rectangle', 120, 0, 20, 20)
  const text = node('text', 0, 100, 100, 20)
  text.text = 'hello'
  text.textStyle = { ...defaultTextStyle(), paragraphSpacing: 0, paragraphIndent: 0 }
  doc.nodes = { [figNode.id]: figNode, [sketchNode.id]: sketchNode, [text.id]: text }
  doc.pages[0].children = [figNode.id, sketchNode.id, text.id]
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: {
      figDocument: { source: 'figma' },
      nodeMetadata: {
        [figNode.id]: { format: 'fig', bindings: { figSourceBrush: 'true' } },
        [sketchNode.id]: { bindings: { sketchSourceGroup: 'true' } },
      },
      textSourceLayouts: {
        [text.id]: { format: 'fig', width: 100, height: 20, transform: [1, 0, 0, 1, 0, 100], signature: { text: 'hello', fontSize: 28, textRuns: [], textStyle: { ...defaultTextStyle() }, sizing: { ...defaultSizing() } } },
      },
    },
  }
  validateDocument(doc)
  const compact = serializeDocumentJson(doc)
  expect(compact).toContain('"format":"fig"')
  expect(compact).toContain('"reverseFlow":false')
  expect(compact).toContain('"bordersAffectLayout":false')
  // justifySelf: null is a canonical sizing default again (#5813): the compact
  // wire strips it while hydration restores the explicit null below.
  expect(compact).not.toContain('justifySelf')
  expect(compact).toContain('"paragraphSpacing":0')
  expect(compact).toContain('"paragraphIndent":0')
  const reopened = parseDocumentJson<DesignDocument>(compact)
  expect(reopened.designSystem?.sketchContainers?.nodeMetadata).toEqual({
    [figNode.id]: { format: 'fig', bindings: { figSourceBrush: 'true' } },
    [sketchNode.id]: { bindings: { sketchSourceGroup: 'true' } },
  })
  expect((reopened.designSystem?.sketchContainers?.textSourceLayouts as any)?.[text.id].format).toBe('fig')
  expect(reopened.nodes[figNode.id].layout).toMatchObject({ reverseFlow: false, bordersAffectLayout: false })
  expect(Object.hasOwn(reopened.nodes[figNode.id].sizing!, 'justifySelf')).toBe(true)
  expect(reopened.nodes[figNode.id].sizing!.justifySelf).toBeNull()
  expect(reopened.nodes[text.id].textStyle).toMatchObject({ paragraphSpacing: 0, paragraphIndent: 0 })
})

test('#5445 selected Fig document keeps page guides/modes, reviews, fig receipts and prototype flows', () => {
  const doc = blank('Selection')
  doc.schemaVersion = 43
  const frame = node('frame', 0, 0, 120, 80)
  const child = node('text', 8, 8, 80, 20)
  child.text = 'Label'
  frame.children = [child.id]
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  doc.pages[0].children = [frame.id]
  doc.pages[0].guides = [{ id: 'g', axis: 'x', position: 12 }]
  doc.pages[0].variableModes = { theme: 'Dark' }
  doc.designSystem = {
    ...emptySystem(),
    collections: { theme: { name: 'Theme', modes: ['Light', 'Dark'], defaultMode: 'Light' } },
    activeModes: { theme: 'Light' },
    annotationCategories: [{ id: 'spec', label: 'Spec', color: '#ff0000' }],
    sketchContainers: {
      figDocument: { source: 'figma' },
      nodeMetadata: {
        [frame.id]: { format: 'fig', bindings: { prototypeFlow: '[]', figUntranslated: '[]' } },
      },
      textSourceLayouts: {
        [child.id]: { format: 'fig', width: 80, height: 20, transform: [1, 0, 0, 1, 8, 8], signature: { text: 'Label', fontSize: 16, textRuns: [], textStyle: { ...defaultTextStyle() }, sizing: { ...defaultSizing() } } },
      },
    },
  }
  doc.prototype = {
    startNode: frame.id,
    flows: [{ id: 'flow-1', name: 'Flow', startNode: frame.id }],
    interactions: { [frame.id]: [{ trigger: 'click', actions: [{ kind: 'back' }] }] },
  }
  doc.reviews = [
    { id: 'a', pageId: doc.pages[0].id, nodeId: child.id, position: { x: 0, y: 0 }, kind: 'annotation', resolved: false, messages: [{ id: 'm', author: 'A', text: 'Note', createdAt: 0 }] },
    { id: 'c', pageId: doc.pages[0].id, position: { x: 0, y: 0 }, kind: 'comment', resolved: false, messages: [{ id: 'm2', author: 'A', text: 'Comment', createdAt: 0 }] },
  ]
  validateDocument(doc)
  const selected = selectedFigDocument(doc, [frame.id], 'Frame', doc.pages[0].id)
  expect(selected.pages[0].guides).toEqual(doc.pages[0].guides)
  expect(selected.pages[0].variableModes).toEqual({ theme: 'Dark' })
  expect(selected.prototype?.flows?.map(flow => flow.startNode)).toEqual([frame.id])
  expect(selected.prototype?.interactions[frame.id]).toHaveLength(1)
  expect((selected.designSystem?.sketchContainers?.figDocument as any)?.source).toBe('figma')
  expect((selected.designSystem?.sketchContainers?.nodeMetadata as any)?.[frame.id]).toEqual({
    format: 'fig', bindings: { prototypeFlow: '[]', figUntranslated: '[]' },
  })
  expect((selected.designSystem?.sketchContainers?.textSourceLayouts as any)?.[child.id]?.format).toBe('fig')
  expect(selected.reviews?.map(review => review.kind).sort()).toEqual(['annotation', 'comment'])
  expect(selected.reviews?.every(review => review.pageId === selected.pages[0].id)).toBe(true)
  const [bytes] = export_fig_report_json(JSON.stringify(selected), undefined, undefined) as [Uint8Array, string[], string[]]
  const reopened = importFig(bytes).document
  expect(reopened.pages[0].guides?.[0]).toMatchObject({ axis: 'x', position: 12 })
  expect(Object.values(reopened.pages[0].variableModes ?? {})).toEqual(['Dark'])
  expect(reopened.prototype?.flows).toHaveLength(1)
  expect(reopened.nodes[reopened.prototype!.flows![0].startNode]).toBeDefined()
  expect(reopened.reviews?.some(review => review.kind === 'annotation' && review.messages[0]?.text === 'Note')).toBe(true)
})

const FIG_INTEROP = new Uint8Array(readFileSync(new URL('../../../testing/fixtures/design/fig-interop-v106.fig', import.meta.url)))
const STRUCTURE_FIG = new Uint8Array(readFileSync(new URL('../../../testing/fixtures/fig-tools-public-20261106/fig2sketch/tests/data/structure.fig', import.meta.url)))

test('#5445 fig-interop-v106 roundtrip keeps component property text bound and adds no fake Inter warning', () => {
  const first = importFig(FIG_INTEROP)
  expect(Object.values(first.document.nodes).every(node => !node.maskType || node.mask)).toBe(true)
  const [bytes, , notes] = export_fig_report_json(JSON.stringify(first.document), undefined, undefined) as [Uint8Array, string[], string[]]
  expect(notes.filter(note => note !== 'text-fixed-width-without-wrap-not-expressible-in-fig')).toEqual([])
  const second = importFig(bytes)
  expect(second.warnings.filter(warning => /Inter|fontName/.test(warning))).toEqual([])
  expect(second.warnings).toEqual(first.warnings)
  const instance = Object.values(second.document.nodes).find(node => node.instance && !node.instanceOrigin)!
  expect(instance.instance!.propertyValues).toMatchObject({ '7:2': 'Edited' })
  expect(instance.instance!.overrides).toEqual({})
})

test('#5445 structure.fig roundtrip retains source font digest', () => {
  const first = importFig(STRUCTURE_FIG, 'structure.fig').document
  const firstText = Object.values(first.nodes).find(node => node.kind === 'text' && node.text === 'ABC')!
  const digest = first.designSystem?.fontSources?.[firstText.id]?.digest
  expect(digest).toBeTruthy()
  const [bytes] = export_fig_report_json(JSON.stringify(first), undefined, undefined) as [Uint8Array, string[], string[]]
  const second = importFig(bytes, 'structure.fig').document
  const secondText = Object.values(second.nodes).find(node => node.kind === 'text' && node.text === 'ABC')!
  expect(second.designSystem?.fontSources?.[secondText.id]?.digest).toBe(digest)
  expect(second.designSystem?.fontSources?.[secondText.id]?.style).toBe(first.designSystem?.fontSources?.[firstText.id]?.style)
})

test('#5445 relaxed FIG export drops conflicting overlay positions and removes discarded board/connector layers', () => {
  const doc = blank('Relaxed')
  doc.schemaVersion = 43
  const a = node('frame', 0, 0, 80, 40)
  const b = node('frame', 100, 0, 80, 40)
  const dest = node('frame', 300, 0, 120, 80)
  const sticky = node('frame', 0, 100, 80, 60)
  sticky.board = { kind: 'sticky' }
  const stickyText = node('text', 0, 100, 80, 60)
  stickyText.text = 'Note'
  sticky.children = [stickyText.id]
  const connector = node('vector', 0, 200, 40, 20)
  connector.connector = { from: { point: { x: 0, y: 0 } }, to: { point: { x: 40, y: 20 } }, style: 'straight' }
  doc.nodes = { [a.id]: a, [b.id]: b, [dest.id]: dest, [sticky.id]: sticky, [stickyText.id]: stickyText, [connector.id]: connector }
  doc.pages[0].children = [a.id, b.id, dest.id, sticky.id, connector.id]
  doc.prototype = {
    interactions: {
      [a.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: dest.id, overlayPosition: { origin: 'center', padding: 0, background: true, closeOnOutsideClick: true } }] }],
      [b.id]: [{ trigger: 'click', actions: [{ kind: 'overlay', target: dest.id, overlayPosition: { origin: 'top-left', padding: 0, background: true, closeOnOutsideClick: true } }] }],
    },
  }
  validateDocument(doc)
  expect(() => export_fig_report_json(JSON.stringify(doc), undefined, undefined)).toThrow()
  const [bytes, , , discarded] = export_fig_relaxed_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[], string[]]
  expect(discarded).toEqual(expect.arrayContaining(['discarded-overlay-position', 'discarded-whiteboard', 'discarded-connector']))
  const reopened = importFig(bytes).document
  expect(Object.values(reopened.nodes).some(node => node.kind === 'frame' && node.board)).toBe(false)
  expect(Object.values(reopened.nodes).some(node => node.connector)).toBe(false)
  expect(Object.values(reopened.nodes).some(node => node.name === 'Note')).toBe(false)
  validateDocument(reopened)
})

test('#5445 zeroed ImageAdjust exports to Sketch without refusal or loop, and gradient blur uses a translated notice', () => {
  const doc = blank('Sketch adjust')
  doc.schemaVersion = 13
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.name = 'Zero adjust'
  rect.fills = [{ ...paint('#000000', 'image'), image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover', adjust: defaultImageAdjust() }]
  const blurred = node('rectangle', 30, 0, 20, 20)
  blurred.name = 'Gradient blur'
  blurred.effects = [{ ...effect('blur'), radius: 4, gradientBlur: { start: [0, 0], end: [20, 0], startCount: 0, endCount: 3, smooth: true } }]
  doc.nodes = { [rect.id]: rect, [blurred.id]: blurred }
  doc.pages[0].children = [rect.id, blurred.id]
  validateDocument(doc)
  const zero = structuredClone(doc)
  delete zero.nodes[blurred.id]
  zero.pages[0].children = [rect.id]
  const [bytes] = export_sketch_report_json(JSON.stringify(zero)) as [Uint8Array, string[]]
  expect(bytes.byteLength).toBeGreaterThan(0)
  const [, appearance] = export_sketch_image_appearance_json(JSON.stringify(zero)) as [Uint8Array, string]
  expect(JSON.parse(appearance)).toEqual([])
  const [, notes] = export_sketch_report_json(JSON.stringify(doc)) as [Uint8Array, string[]]
  expect(notes).toContain('Sketch: effect-gradient-blur-omitted')
  expect(notes).not.toContain('Sketch: effect-omitted')
})

test('#5445 FIG notes report dropped image threshold, comments and unsupported export preset options', () => {
  const doc = blank('Notes')
  doc.schemaVersion = 43
  const rect = node('rectangle', 0, 0, 20, 20)
  rect.fills = [{ ...paint('#000000', 'image'), image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', fit: 'cover', adjust: { ...defaultImageAdjust(), exposure: 0.2, highlightShadowThreshold: 0.4 } }]
  rect.exportSettings = [{ id: 'e', format: 'png', scale: 1, suffix: '' }]
  doc.nodes = { [rect.id]: rect }
  doc.pages[0].children = [rect.id]
  doc.reviews = [{ id: 'c', pageId: doc.pages[0].id, position: { x: 0, y: 0 }, kind: 'comment', resolved: false, messages: [{ id: 'm', author: 'A', text: 'Comment', createdAt: 0 }] }]
  doc.designSystem = {
    ...emptySystem(),
    sketchContainers: {
      nodeMetadata: {
        [rect.id]: { format: 'fig', bindings: { sketchExportFormatFields: JSON.stringify([{ index: 0, fields: { colorProfile: 'SRGB' } }]) } },
      },
    },
  }
  validateDocument(doc)
  const [, , notes] = export_fig_report_json(JSON.stringify(doc), undefined, undefined) as [Uint8Array, string[], string[]]
  expect(notes).toEqual(expect.arrayContaining([
    'image-adjust-highlight-shadow-threshold-not-expressible-in-fig',
    'document-comments-not-expressible-in-fig',
    'export-preset-options-not-expressible-in-fig',
  ]))
})

class ExportCpuWorker {
  onmessage?: (event: { data: Record<string, unknown> }) => void
  onerror?: (event: { message: string }) => void
  private engine = new VectorEngine()
  terminated = false
  postMessage(request: { id: number; document?: string; options?: KernelOptions; png?: boolean; command?: string }) {
    queueMicrotask(() => {
      if (this.terminated || request.command || !request.options) return
      try {
        if (request.document) this.engine.load_document(request.document)
        const region = request.options.exportRegion
        if (!region) throw new Error('Expected exportRegion')
        let bytes = this.engine.render_region_png(JSON.stringify({
          pageId: request.options.pageId,
          ...region,
          rasterProfile: request.options.rasterProfile,
          colorOutput: request.options.colorOutput,
        }))
        if (request.options.exportFormat) bytes = transcode_export_png(bytes, request.options.exportFormat, region.scale)
        const copy = bytes.slice()
        this.onmessage?.({ data: { id: request.id, buffer: copy.buffer, stats: JSON.parse(this.engine.stats()), backend: 'cpu' } })
      } catch (error) {
        this.onmessage?.({ data: { id: request.id, error: String(error) } })
      }
    })
  }
  terminate() {
    if (!this.terminated) { this.terminated = true; this.engine.free() }
  }
}

test('#5445 all-assets batch exports Slice presets with their sampled page content, not a blank slice', async () => {
  installTestGlobals({ Worker: ExportCpuWorker })
  try {
    const doc = blank('Slice batch')
    doc.schemaVersion = 10
    const bg = node('frame', 0, 0, 40, 40)
    bg.fills = [paint('#e11d48')]
    const slice = node('slice', 0, 0, 20, 20)
    slice.exportSettings = [{ id: 'slice-png', format: 'png', scale: 1, suffix: '' }]
    doc.nodes = { [bg.id]: bg, [slice.id]: slice }
    doc.pages[0].children = [bg.id, slice.id]
    const plan = planAllAssets(doc, { scope: 'page', pageId: doc.pages[0].id, revision: 1, figmaMode: true })
    const task = plan.tasks.find(task => task.nodeId === slice.id)!
    expect(task.executable).toBe(true)
    const encoded = await encodeAllAssetTask(task, doc, new AbortController().signal, '')
    const image = decodePngRgba(Buffer.from(encoded.bytes))
    expect(image.width).toBe(20)
    expect(image.height).toBe(20)
    expect([...image.rgba.subarray(0, 4)]).toEqual([225, 29, 72, 255])
  } finally {
    vi.unstubAllGlobals()
  }
})

test('#5445 .fd binary codec retains FontResource style names', () => {
  const doc = blank('Font style')
  doc.schemaVersion = 43
  const text = node('text', 0, 0, 80, 20)
  text.text = 'Styled'
  text.textStyle = { ...defaultTextStyle(), fontId: 'styled-font' }
  doc.nodes = { [text.id]: text }
  doc.pages[0].children = [text.id]
  doc.fonts = { 'styled-font': { family: 'Example', style: 'Semi Bold Italic', postscript: 'Example-SemiBoldItalic', data: 'AA==', index: 0 } }
  validateDocument(doc)
  const encoded = wasmFormaEncode(JSON.stringify(doc))
  const reopened = JSON.parse(wasmFormaDecode(encoded))
  expect(reopened.fonts['styled-font']).toMatchObject({ family: 'Example', style: 'Semi Bold Italic', postscript: 'Example-SemiBoldItalic' })
})

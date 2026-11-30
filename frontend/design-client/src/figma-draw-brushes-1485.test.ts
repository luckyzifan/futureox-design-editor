import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, test } from 'vitest'
import {
  applyDrawBrushStyle,
  brushPreviewSettings,
  DRAW_BRUSH_SCATTER_PRESETS,
  DRAW_BRUSH_STRETCH_PRESETS,
  drawBrushPreset,
  drawBrushPresetId,
} from './draw-brush-style'
import { Editor } from './engine'
import { defaultBrush, freehandNode } from './freehand'
import { VectorEngine, hit_test_fill_device_json, validate_document_json } from './generated/design-kernel/design_kernel'
import { kernelSvgPaths } from './kernel/picking'
import { blank, node, paint, stroke, uid, validateDocument, type DesignDocument } from './model'
import { pathNetwork } from './path-network'

const editors: Editor[] = []
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

const packDir = resolve(fileURLToPath(new URL('../public/fidelity/figma-draw-brushes-2026-11-30', import.meta.url)))
const fontBytes = readFileSync(resolve(fileURLToPath(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))))

function decodePngRgba(png: Buffer): Buffer {
  const py = `
import io, sys
from PIL import Image
raw = sys.stdin.buffer.read()
with Image.open(io.BytesIO(raw)) as img:
    sys.stdout.buffer.write(img.convert('RGBA').tobytes())
`
  return execFileSync('python3', ['-c', py], { input: png, maxBuffer: 16 * 1024 * 1024 })
}

test('Part 1 & 3: all 8 measured Figma Draw Stretch/Scatter presets support forward/backward direction, live drag preview, and widthProfile modulation', () => {
  expect(DRAW_BRUSH_STRETCH_PRESETS.map(p => p.id)).toEqual(['heist', 'noir', 'slasher', 'blockbuster'])
  expect(DRAW_BRUSH_SCATTER_PRESETS.map(p => p.id)).toEqual(['bubblegum', 'shoegaze', 'honky-tonk', 'screamo'])

  const samples = [
    { x: 16, y: 48, pressure: 0.2 },
    { x: 76, y: 24, pressure: 0.95 },
    { x: 136, y: 52, pressure: 0.35 },
  ]
  for (const preset of [...DRAW_BRUSH_STRETCH_PRESETS, ...DRAW_BRUSH_SCATTER_PRESETS]) {
    const live = { ...defaultBrush(), width: 16, color: '#2b59c3', style: preset.id, direction: 'backward' as const }
    const preview = brushPreviewSettings(live)
    expect(preview).toEqual(live)

    const previewDraft = freehandNode(uid(), samples, preview, 1, 'brush', 'figma')
    const committedDraft = freehandNode(uid(), samples, live, 1, 'brush', 'figma')
    expect(previewDraft.vectorBrush).toBeDefined()
    expect(previewDraft.vectorBrush?.direction).toBe('backward')
    expect(drawBrushPresetId(previewDraft.vectorBrush)).toBe(preset.id)
    expect(previewDraft.strokes[0].widthProfile?.length).toBeGreaterThan(0)
    expect(committedDraft.vectorBrush).toEqual(previewDraft.vectorBrush)

    const fwdDraft = freehandNode(uid(), samples, { ...live, direction: 'forward' }, 1, 'brush', 'figma')
    const bwdPaths = kernelSvgPaths(committedDraft)!
    const fwdPaths = kernelSvgPaths(fwdDraft)!
    expect(bwdPaths.fill.length).toBeGreaterThan(0)
    expect(bwdPaths.fill).not.toBe(fwdPaths.fill)
  }

  // Sketch UI mode keeps brush tool strokes as plain non-vectorBrush paths
  const sketchDraft = freehandNode(uid(), samples, { ...defaultBrush(), style: 'heist' }, 1, 'brush', 'sketch')
  expect(sketchDraft.vectorBrush).toBeUndefined()
})

test('Part 3 & 4: multi-contour evenodd hole brush sources, multi-subpath guides, widthProfile modulation, and DynamicStroke evaluate deterministically', () => {
  const doc = blank()
  doc.schemaVersion = 15

  // Even-odd hole-bearing source (same clockwise winding on outer and inner rings)
  const holeSource = pathNetwork('M-10 -8L10 -8L10 8L-10 8ZM-4 -3L4 -3L4 3L-4 3Z')
  holeSource.fillRule = 'evenodd'

  const brushLayer = node('vector', 0, 0, 120, 80)
  brushLayer.id = uid()
  brushLayer.fills = [paint('#1f4ed8')]
  brushLayer.strokes = [{
    ...stroke('#1f4ed8', 16),
    visible: false,
    widthProfile: [
      { position: 0, left: 0.4, right: 0.4 },
      { position: 0.5, left: 1.5, right: 1.5 },
      { position: 1, left: 0.4, right: 0.4 },
    ],
  }]
  // Multi-subpath guide: two separate horizontal strokes at y=20 and y=60
  brushLayer.network = pathNetwork('M10 20L110 20M10 60L110 60')
  brushLayer.network.fillRule = 'nonzero'
  brushLayer.vectorBrush = {
    source: holeSource,
    mode: 'stretch',
    direction: 'forward',
    width: 16,
    spacing: 24,
    seed: 1,
    rotation: 0,
    rotationVariance: 0,
    scaleVariance: 0,
    scatter: 0,
    followTangent: true,
  }

  // DynamicStroke layer
  const dynLayer = node('vector', 0, 100, 120, 40)
  dynLayer.id = uid()
  dynLayer.fills = []
  dynLayer.strokes = [stroke('#111111', 4)]
  dynLayer.network = pathNetwork('M10 20L110 20')
  dynLayer.dynamicStroke = { frequency: 1.8, wiggle: 1.2, smoothen: 0.65, seed: 99 }

  const plainLayer = structuredClone(dynLayer)
  plainLayer.id = uid()
  delete plainLayer.dynamicStroke

  doc.nodes[brushLayer.id] = brushLayer
  doc.nodes[dynLayer.id] = dynLayer
  doc.nodes[plainLayer.id] = plainLayer
  doc.pages[0].children.push(brushLayer.id, dynLayer.id, plainLayer.id)

  validateDocument(doc)
  expect(() => validate_document_json(JSON.stringify(doc))).not.toThrow()

  // Center of stretched hole at (60, 20) and (60, 60) must be transparent, while outer band hits
  const hit = (x: number, y: number) =>
    hit_test_fill_device_json(JSON.stringify(brushLayer), JSON.stringify([1, 0, 0, 1, 0, 0]), x, y)
  expect(hit(60, 20)).toBe(false)
  expect(hit(60, 60)).toBe(false)
  expect(hit(60, 13)).toBe(true)
  expect(hit(60, 53)).toBe(true)

  // Dynamic stroke perturbs guide deterministically relative to plain stroke
  const dynSvg = kernelSvgPaths(dynLayer)!.stroke
  const plainSvg = kernelSvgPaths(plainLayer)!.stroke
  expect(dynSvg.length).toBeGreaterThan(0)
  expect(dynSvg).not.toBe(plainSvg)
  expect(kernelSvgPaths(dynLayer)!.stroke).toBe(dynSvg)

  const editor = new Editor(blank())
  editors.push(editor)
  expect(editor.load(structuredClone(doc))).toBe(true)
  expect(editor.state.doc.nodes[dynLayer.id].dynamicStroke).toEqual(dynLayer.dynamicStroke)
})

test('Part 5: Figma Draw Playground reference pack matches exact affine Stretch cases and achieves verified ink IoU on curved/variable-width/dynamic cases', () => {
  const cases = JSON.parse(readFileSync(resolve(packDir, 'cases.json'), 'utf8')) as Array<{
    id: string
    reference: string
    referenceSha256: string
    strictComparable: boolean
    mappingNote?: string
    options: { pageId: string; width: number; height: number; view: { x: number; y: number; zoom: number }; transparent: boolean }
    document: DesignDocument
  }>
  const provenance = JSON.parse(readFileSync(resolve(packDir, 'provenance.json'), 'utf8')) as {
    sourceArchiveSha256: string
    cases: Array<{ id: string; sourceGuid: string }>
  }
  expect(provenance.sourceArchiveSha256).toBe('cae93e80a516c494dc866a1f092c29bdbef3427ec92044651cdeb0be8e48da90')
  expect(cases.length).toBeGreaterThanOrEqual(6)

  const minIouByCase: Record<string, number> = {
    'heist-stretch-forward-271-3535': 1.0,
    'heist-stretch-backward-271-3535': 1.0,
    'heist-curved-411-3598': 0.9,
    'center-dots-scatter-524-3573': 0.88,
    'variable-width-ellipse-479-3588': 0.84,
    'dynamic-stroke-20-9569': 0.65,
  }

  for (const entry of cases) {
    expect(() => validate_document_json(JSON.stringify(entry.document))).not.toThrow()
    const pngBytes = readFileSync(resolve(packDir, entry.reference))
    const hash = createHash('sha256').update(pngBytes).digest('hex')
    expect(hash, entry.id).toBe(entry.referenceSha256)

    const expected = decodePngRgba(pngBytes)
    const engine = new VectorEngine()
    let actual: Uint8Array
    try {
      engine.load_font(fontBytes)
      engine.load_document(JSON.stringify(entry.document))
      actual = engine.render_rgba(JSON.stringify({ ...entry.options, rasterProfile: 'figma' }))
    } finally {
      engine.free()
    }

    let diff = 0
    let inter = 0
    let union = 0
    for (let i = 0; i < expected.length; i += 4) {
      const delta = Math.max(
        Math.abs(actual[i] - expected[i]),
        Math.abs(actual[i + 1] - expected[i + 1]),
        Math.abs(actual[i + 2] - expected[i + 2]),
        Math.abs(actual[i + 3] - expected[i + 3]),
      )
      if (delta > 0) diff++
      const aInk = actual[i] < 245 || actual[i + 1] < 245 || actual[i + 2] < 245
      const eInk = expected[i] < 245 || expected[i + 1] < 245 || expected[i + 2] < 245
      if (aInk && eInk) inter++
      if (aInk || eInk) union++
    }
    const iou = union > 0 ? inter / union : 1
    if (entry.strictComparable) {
      expect(diff, `${entry.id} strict pixel parity`).toBe(0)
    } else {
      expect(entry.mappingNote?.length ?? 0, `${entry.id} honest mappingNote`).toBeGreaterThan(20)
    }
    expect(iou, `${entry.id} ink IoU`).toBeGreaterThanOrEqual(minIouByCase[entry.id] ?? 0.8)
  }

  // Also verify applyDrawBrushStyle + drawBrushPreset round-trip through validateDocument and validate_document_json
  const checkDoc = blank()
  const v = node('vector', 10, 10, 100, 20)
  v.id = uid()
  v.network = pathNetwork('M0 10L100 10')
  v.strokes = [stroke('#334455', 12)]
  applyDrawBrushStyle(v, { style: 'slasher', direction: 'backward', width: 12, color: '#334455' })
  expect(v.vectorBrush).toEqual(drawBrushPreset('slasher', 12, 'backward'))
  checkDoc.schemaVersion = 15
  checkDoc.nodes[v.id] = v
  checkDoc.pages[0].children.push(v.id)
  validateDocument(checkDoc)
  expect(() => validate_document_json(JSON.stringify(checkDoc))).not.toThrow()
})

import { expect, test, afterEach } from 'vitest'
import { Editor } from './engine'
import { blank, uid, validateDocument, type DesignDocument } from './model'
import { freehandNode, defaultBrush, defaultPencil, type PencilSettings } from './freehand'
import {
  brushPreviewSettings,
  drawBrushPreset,
  DRAW_BRUSH_SCATTER_PRESETS,
  DRAW_BRUSH_STRETCH_PRESETS,
  type DrawBrushStyle,
  type BrushDirection,
} from './draw-brush-style'
import { kernelSvgPaths } from './kernel/picking'
import { encodeDocumentBinary, decodeDocumentBinary } from './kernel/binfmt'
import { VectorEngine, validate_document_json } from './generated/design-kernel/design_kernel'

const editors: Editor[] = []

test('editable preset geometry never aliases the next preview or committed stroke', () => {
  for (const { id } of [...DRAW_BRUSH_STRETCH_PRESETS, ...DRAW_BRUSH_SCATTER_PRESETS]) {
    const a = drawBrushPreset(id, 8)
    const expected = structuredClone(a)
    const b = drawBrushPreset(id, 8)
    a.source.vertices[0].x += 100
    for (const edge of a.source.edges) {
      edge.to = 'changed'
      if (edge.c1) edge.c1.x += 1
      if (edge.c2) edge.c2.y += 1
    }
    expect(b).toEqual(expected)
    expect(drawBrushPreset(id, 8)).toEqual(expected)
  }
})
afterEach(() => editors.splice(0).forEach(editor => editor.dispose()))

const straight = [
  { x: 8, y: 40, pressure: 0.5 },
  { x: 48, y: 40, pressure: 0.5 },
  { x: 96, y: 40, pressure: 0.5 },
  { x: 148, y: 40, pressure: 0.5 },
]
const curved = [
  { x: 8, y: 90, pressure: 0.4 },
  { x: 46, y: 24, pressure: 0.8 },
  { x: 92, y: 28, pressure: 0.45 },
  { x: 140, y: 96, pressure: 0.7 },
]

function settings(style?: DrawBrushStyle, width = 16, direction?: BrushDirection): PencilSettings {
  return { ...defaultBrush(), width, color: '#7451ca', ...(style ? { style } : {}), ...(direction ? { direction } : {}) }
}

function commit(samples: typeof straight, style: DrawBrushStyle, width = 16, direction?: BrushDirection) {
  const editor = new Editor(blank())
  editors.push(editor)
  const draft = freehandNode(uid(), samples, settings(style, width, direction), 1, 'brush')
  editor.addFreehand(draft)
  const node = editor.state.doc.nodes[draft.id]
  expect(node, style).toBeDefined()
  const paths = kernelSvgPaths(node)
  expect(paths, style).not.toBeNull()
  return { editor, id: draft.id, node, fill: paths!.fill }
}

test('a basic brush stroke stays a pressure stroke and a pencil ignores a brush style', () => {
  const plain = freehandNode(uid(), straight, defaultBrush(), 1, 'brush')
  expect(plain.vectorBrush).toBeUndefined()
  expect(plain.strokes[0].widthProfile?.length).toBeGreaterThan(0)
  expect(plain.strokes[0].visible).toBe(true)
  const pencil = freehandNode(uid(), straight, { ...defaultPencil(), width: 4, color: '#010203', style: 'heist' }, 1, 'pencil')
  expect(pencil.vectorBrush).toBeUndefined()
  expect(pencil.strokes[0].cap).toBe('round')
  expect(pencil.strokes[0].paint.color).toBe('#010203')
  const sample = [{ x: 5, y: 6, pressure: 0.5 }]
  const sketchDot = freehandNode(uid(), sample, settings('bubblegum'), 1, 'brush', 'sketch')
  expect(sketchDot.kind).toBe('ellipse')
  expect(sketchDot.vectorBrush).toBeUndefined()
  const plainDot = freehandNode(uid(), sample, defaultBrush(), 1, 'brush', 'figma')
  expect(plainDot.kind).toBe('ellipse')
  expect(plainDot.vectorBrush).toBeUndefined()
})

test('an ordinary tight freehand curve with Stretch Heist commits a layer', () => {
  const samples = Array.from({ length: 80 }, (_, i) => {
    const t = i / 79
    return { x: t * 200, y: 140 * Math.sin(t * Math.PI * 2), pressure: 0.5 }
  })
  const editor = new Editor(blank())
  editors.push(editor)
  const plain = freehandNode(uid(), samples, { ...defaultBrush(), width: 12 }, 1, 'brush')
  editor.addFreehand(plain)
  expect(editor.state.doc.nodes[plain.id].vectorBrush).toBeUndefined()
  expect(editor.state.doc.nodes[plain.id].strokes[0].widthProfile?.length).toBeGreaterThan(0)
  const draft = freehandNode(uid(), samples, settings('heist', 12), 1, 'brush')
  editor.addFreehand(draft)
  const node = editor.state.doc.nodes[draft.id]
  expect(node, editor.state.message).toBeDefined()
  expect(node.vectorBrush?.mode, editor.state.message).toBe('stretch')
  expect(node.network!.edges.length).toBeGreaterThan(0)
  expect(kernelSvgPaths(node)!.fill.length, editor.state.message).toBeGreaterThan(0)
  editor.undo()
  expect(editor.state.doc.nodes[draft.id]).toBeUndefined()
  expect(editor.state.doc.nodes[plain.id].strokes[0].width).toBe(12)
})

test('gesture preview renders the live Draw brush style, direction, and pressure widthProfile', () => {
  const live = settings('bubblegum', 16, 'backward')
  const preview = brushPreviewSettings(live)
  expect(preview.style).toBe('bubblegum')
  expect(preview.direction).toBe('backward')
  const previewNode = freehandNode(uid(), curved, preview, 1, 'brush')
  expect(previewNode.vectorBrush?.mode).toBe('scatter')
  expect(previewNode.vectorBrush?.direction).toBe('backward')
  expect(previewNode.strokes[0].visible).toBe(false)
  expect(previewNode.strokes[0].widthProfile?.length).toBeGreaterThan(0)
  const committed = freehandNode(uid(), curved, live, 1, 'brush')
  expect(committed.vectorBrush).toEqual(previewNode.vectorBrush)
  expect(committed.strokes[0].widthProfile).toEqual(previewNode.strokes[0].widthProfile)
  expect(committed.network).toEqual(previewNode.network)
})

test('measured Stretch and Scatter presets commit cleanly with direction and pressure modulation', () => {
  const heistStraight = commit(straight, 'heist')
  const heistBackward = commit(straight, 'heist', 16, 'backward')
  const gumStraight = commit(straight, 'bubblegum')
  const heistCurved = commit(curved, 'heist')
  const gumCurved = commit(curved, 'bubblegum')
  expect(heistStraight.node.network).toEqual(gumStraight.node.network)
  expect(heistCurved.node.network).toEqual(gumCurved.node.network)
  expect(heistStraight.node.vectorBrush).toMatchObject({ mode: 'stretch', width: 16 })
  expect(heistBackward.node.vectorBrush).toMatchObject({ mode: 'stretch', direction: 'backward', width: 16 })
  expect(heistStraight.fill).not.toBe(heistBackward.fill)
  expect(gumStraight.node.vectorBrush).toMatchObject({ mode: 'scatter', width: 16 })
  expect(heistCurved.node.vectorBrush!.mode).toBe('stretch')
  expect(gumCurved.node.vectorBrush!.mode).toBe('scatter')
  expect(heistStraight.node.vectorBrush!.source.vertices[0].id.startsWith('draw-heist-')).toBe(true)
  expect(gumStraight.node.vectorBrush!.source.vertices[0].id.startsWith('draw-bubblegum-')).toBe(true)
  expect(heistStraight.fill).not.toBe(gumStraight.fill)
  expect(heistCurved.fill).not.toBe(gumCurved.fill)
  expect((heistStraight.fill.match(/M/g) ?? []).length).toBeGreaterThanOrEqual(8)
  expect((gumStraight.fill.match(/M/g) ?? []).length).toBeGreaterThan(20)
  expect(heistStraight.node.fills[0].color).toBe('#7451ca')
  expect(heistStraight.node.strokes[0].width).toBe(16)
  expect(heistStraight.node.strokes[0].visible).toBe(false)
  expect(heistCurved.node.strokes[0].widthProfile?.length).toBeGreaterThan(0)
  expect(heistStraight.node.name).toBe('Heist')
  expect(gumStraight.node.name).toBe('Bubblegum')
  for (const preset of [...DRAW_BRUSH_STRETCH_PRESETS, ...DRAW_BRUSH_SCATTER_PRESETS]) {
    const res = commit(curved, preset.id, 14)
    expect(res.node.name).toBe(preset.label)
    expect(res.fill.length).toBeGreaterThan(0)
  }
  const plain = kernelSvgPaths(freehandNode(uid(), straight, defaultBrush(), 1, 'brush'))!
  expect(heistStraight.fill).not.toBe(plain.fill)
  expect(heistStraight.fill).not.toBe(plain.stroke)
})

test('one undo keeps an earlier styled stroke, width and path edits undo once, and reopen keeps the style', () => {
  const editor = new Editor(blank())
  editors.push(editor)
  const heist = freehandNode(uid(), straight, settings('heist'), 1, 'brush')
  const gum = freehandNode(uid(), curved, settings('bubblegum', 18), 1, 'brush')
  editor.addFreehand(heist)
  editor.addFreehand(gum)
  expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(15)
  const heistFill = kernelSvgPaths(editor.state.doc.nodes[heist.id])!.fill
  const gumFill = kernelSvgPaths(editor.state.doc.nodes[gum.id])!.fill
  const heistGuide = structuredClone(editor.state.doc.nodes[heist.id].network)
  const gumBrush = structuredClone(editor.state.doc.nodes[gum.id].vectorBrush)
  editor.undo()
  expect(editor.state.doc.nodes[gum.id]).toBeUndefined()
  expect(editor.state.doc.nodes[heist.id].vectorBrush).toMatchObject({ mode: 'stretch', width: 16 })
  expect(kernelSvgPaths(editor.state.doc.nodes[heist.id])!.fill).toBe(heistFill)
  editor.redo()
  expect(editor.state.doc.nodes[gum.id].vectorBrush).toEqual(gumBrush)
  expect(kernelSvgPaths(editor.state.doc.nodes[gum.id])!.fill).toBe(gumFill)

  const spacing = editor.state.doc.nodes[gum.id].vectorBrush!.spacing
  const gumGuide = structuredClone(editor.state.doc.nodes[gum.id].network)
  editor.updateProperties([gum.id], node => { node.strokes[0].width = 36 }, '笔宽')
  const widened = editor.state.doc.nodes[gum.id]
  expect(widened.vectorBrush).toMatchObject({ mode: 'scatter', width: 36 })
  expect(widened.strokes[0].width).toBe(36)
  expect(widened.vectorBrush!.spacing).toBeCloseTo(spacing * 2, 5)
  expect(kernelSvgPaths(widened)!.fill).not.toBe(gumFill)
  expect(widened.network).toEqual(gumGuide)
  editor.undo()
  expect(editor.state.doc.nodes[gum.id].vectorBrush).toEqual(gumBrush)
  expect(kernelSvgPaths(editor.state.doc.nodes[gum.id])!.fill).toBe(gumFill)
  expect(editor.state.doc.nodes[heist.id].vectorBrush!.mode).toBe('stretch')

  const moved = structuredClone(heistGuide)!
  moved.vertices[moved.vertices.length - 1].x += 36
  editor.updateProperties([heist.id], node => { node.network = moved }, '编辑路径')
  const edited = editor.state.doc.nodes[heist.id]
  expect(edited.vectorBrush!.mode).toBe('stretch')
  expect(edited.network!.vertices.at(-1)!.x).toBe(heistGuide!.vertices.at(-1)!.x + 36)
  expect(kernelSvgPaths(edited)!.fill).not.toBe(heistFill)
  editor.undo()
  expect(editor.state.doc.nodes[heist.id].network).toEqual(heistGuide)
  expect(editor.state.doc.nodes[heist.id].vectorBrush!.mode).toBe('stretch')
  expect(kernelSvgPaths(editor.state.doc.nodes[heist.id])!.fill).toBe(heistFill)

  editor.updateProperties([heist.id], node => { node.strokes[0].paint = { ...node.strokes[0].paint, color: '#123456' } }, '颜色')
  expect(editor.state.doc.nodes[heist.id].fills[0].color).toBe('#123456')
  expect(editor.state.doc.nodes[heist.id].vectorBrush!.mode).toBe('stretch')
  editor.undo()
  expect(editor.state.doc.nodes[heist.id].fills[0].color).toBe('#7451ca')

  const rejected = editor.state.doc
  editor.updateProperties([heist.id], node => { node.strokes[0].width = 0 }, '零宽度')
  expect(editor.state.doc).toBe(rejected)
  expect(editor.state.message).toContain('Invalid vector brush parameters')
  expect(editor.state.doc.nodes[heist.id].vectorBrush!.mode).toBe('stretch')

  const saved = JSON.parse(JSON.stringify(editor.state.doc))
  const reopened = new Editor(blank())
  editors.push(reopened)
  expect(reopened.load(saved)).toBe(true)
  expect(reopened.state.doc.nodes[heist.id].vectorBrush).toEqual(editor.state.doc.nodes[heist.id].vectorBrush)
  expect(reopened.state.doc.nodes[gum.id].vectorBrush).toEqual(gumBrush)
  expect(reopened.state.doc.nodes[heist.id].network).toEqual(heistGuide)
  expect(kernelSvgPaths(reopened.state.doc.nodes[heist.id])!.fill).toBe(heistFill)
  expect(kernelSvgPaths(reopened.state.doc.nodes[gum.id])!.fill).toBe(gumFill)
  const binary = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)))
  expect(binary.nodes[heist.id].vectorBrush).toEqual(editor.state.doc.nodes[heist.id].vectorBrush)
  expect(binary.nodes[gum.id].vectorBrush).toEqual(gumBrush)
  expect(() => validate_document_json(JSON.stringify(editor.state.doc))).not.toThrow()
})

test('a tilt-aware brush commits into a brand-new document by upgrading schema 38', () => {
  const editor = new Editor(blank())
  editors.push(editor)
  expect(editor.state.doc.schemaVersion).toBeLessThan(38)
  const tilted = straight.map(sample => ({ ...sample, tiltX: 30, tiltY: 12 }))
  const draft = freehandNode(uid(), tilted, settings('heist'), 1, 'brush')
  expect(draft.vectorBrush?.tiltSamples?.length).toBeGreaterThan(1)
  editor.addFreehand(draft)
  expect(editor.state.doc.nodes[draft.id]).toBeDefined()
  expect(editor.state.doc.schemaVersion).toBeGreaterThanOrEqual(38)
})

function dotPixels(doc: DesignDocument) {
  const kernel = new VectorEngine()
  try {
    kernel.load_document(JSON.stringify(doc))
    return kernel.render_rgba(JSON.stringify({ pageId: doc.pages[0].id, width: 96, height: 96,
      view: { x: 0, y: 0, zoom: 1 }, rasterProfile: 'figma', grid: false, transparent: true }))
  } finally { kernel.free() }
}

test.each([['bubblegum', 'scatter'], ['heist', 'stretch']] as const)('a single-point Figma %s brush retains its editable %s preset and CPU pixels', (style, mode) => {
  const editor = new Editor(blank())
  editors.push(editor)
  const before = dotPixels(editor.authoredDocument)
  const draft = freehandNode(uid(), [{ x: 48, y: 48, pressure: 0.5 }], settings(style), 1, 'brush', 'figma')
  expect(draft.kind).toBe('vector')
  expect(draft.vectorBrush).toMatchObject({ mode, width: 16 })
  editor.addFreehand(draft)
  const authored = editor.authoredDocument
  const committed = authored.nodes[draft.id]
  expect(committed.vectorBrush).toEqual(draft.vectorBrush)
  expect(kernelSvgPaths(committed)?.fill.length).toBeGreaterThan(0)
  const pixels = dotPixels(authored)
  expect(pixels).not.toEqual(before)
  const reopened = decodeDocumentBinary(encodeDocumentBinary(authored)) as DesignDocument
  expect(reopened.nodes[draft.id].vectorBrush).toEqual(committed.vectorBrush)
  expect(dotPixels(reopened)).toEqual(pixels)
  editor.undo()
  expect(dotPixels(editor.authoredDocument)).toEqual(before)
  editor.redo()
  expect(dotPixels(editor.authoredDocument)).toEqual(pixels)
})

// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from 'vitest'
import { appendDroppedFiles } from './append-drop-files'
import { importDroppedImages } from './canvas-drop-images'
import { copySelectionAsset } from './clipboard-export'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { exportImage, svgSource } from './export'
import { color_encode_png, encode_png_rgba, VectorEngine } from './generated/design-kernel/design_kernel'
import { importSvg } from './import-svg'
import { interfacePreference } from './interface-preference'
import { ensureKernelLayoutEngine } from './kernel/picking'
import {
  blank,
  defaultTextStyle,
  effect,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { readBlobBytes } from './shared/encoding'
import { sketchLayerPreference } from './sketch-layer-preference'
import { installTestGlobals } from './test-dom'

async function blobText(blob: Blob): Promise<string> {
  return new TextDecoder().decode(await readBlobBytes(blob))
}

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach(e => e.dispose())
  vi.unstubAllGlobals()
  interfacePreference.reset()
  sketchLayerPreference.reset()
})

function wrapSvg(body: string, width = 100, height = 100): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`
}

function renderRgba(doc: DesignDocument, width = 100, height = 100): Uint8Array {
  const validated = validateDocument(doc)
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(validated))
    const raw = engine.render_rgba(
      JSON.stringify({
        pageId: validated.pages[0].id,
        width,
        height,
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        grid: false,
        rasterProfile: 'analytic',
      }),
    )
    return raw instanceof Uint8Array ? raw.slice() : Uint8Array.from(raw as ArrayLike<number>)
  } finally {
    engine.free()
  }
}

function px(rgba: Uint8Array, width: number, x: number, y: number): [number, number, number, number] {
  const i = (y * width + x) * 4
  return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
}

function maxChannelDiff(a: Uint8Array, b: Uint8Array): number {
  expect(a.length).toBe(b.length)
  let max = 0
  for (let i = 0; i < a.length; i++) {
    const diff = Math.abs(a[i] - b[i])
    if (diff > max) max = diff
  }
  return max
}

function findNode(doc: DesignDocument, predicate: (n: DesignNode) => boolean): DesignNode {
  const found = Object.values(doc.nodes).find(predicate)
  if (!found) throw new Error('Expected matching node in document')
  return found
}

function subtreeDepth(doc: DesignDocument, id: string): number {
  const n = doc.nodes[id]
  if (!n || !n.children.length) return 0
  return 1 + Math.max(...n.children.map(cid => subtreeDepth(doc, cid)))
}

function subtreeCount(doc: DesignDocument, id: string): number {
  const n = doc.nodes[id]
  if (!n) return 0
  return 1 + n.children.reduce((acc, cid) => acc + subtreeCount(doc, cid), 0)
}

function makeSolidPngBytes(width: number, height: number, rgba: [number, number, number, number]): Uint8Array<ArrayBuffer> {
  const raw = new Uint8Array(width * height * 4)
  for (let i = 0; i < raw.length; i += 4) {
    raw[i] = rgba[0]
    raw[i + 1] = rgba[1]
    raw[i + 2] = rgba[2]
    raw[i + 3] = rgba[3]
  }
  const encoded = encode_png_rgba(width, height, raw)
  return new Uint8Array(encoded instanceof Uint8Array ? encoded : Array.from(encoded as ArrayLike<number>))
}

describe('#6624 SVG import alignment defects', () => {
  test('non-isolated <g>, <a>, <use>, and clip-path wrappers use pass-through blend and preserve child mix-blend-mode + self-export roundtrip', () => {
    const gDoc = importSvg(
      wrapSvg(
        '<rect width="100" height="100" fill="#00ff00"/><g id="Layer1"><rect width="100" height="100" fill="#ff0000" style="mix-blend-mode:multiply"/></g>',
      ),
    ).document
    const layer1 = findNode(gDoc, n => n.name === 'Layer1')
    expect(layer1.blend).toBe('pass-through')
    expect(px(renderRgba(gDoc), 100, 50, 50)).toEqual([0, 0, 0, 255])

    // Explicit isolation:isolate continues to isolate children.
    const isoDoc = importSvg(
      wrapSvg(
        '<rect width="100" height="100" fill="#00ff00"/><g id="Iso" style="isolation:isolate"><rect width="100" height="100" fill="#ff0000" style="mix-blend-mode:multiply"/></g>',
      ),
    ).document
    expect(findNode(isoDoc, n => n.name === 'Iso').blend).toBe('normal')
    expect(px(renderRgba(isoDoc), 100, 50, 50)).toEqual([255, 0, 0, 255])

    // <a> and <use> non-isolated containers pass child mix-blend-mode through.
    const anchorDoc = importSvg(
      wrapSvg(
        '<rect width="100" height="100" fill="#00ff00"/><a id="LinkWrap" href="https://example.com"><rect width="100" height="100" fill="#ff0000" style="mix-blend-mode:multiply"/></a>',
      ),
    ).document
    expect(findNode(anchorDoc, n => n.name === 'LinkWrap').blend).toBe('pass-through')
    expect(px(renderRgba(anchorDoc), 100, 50, 50)).toEqual([0, 0, 0, 255])

    const useDoc = importSvg(
      wrapSvg(
        '<defs><rect id="r" width="100" height="100" fill="#ff0000" style="mix-blend-mode:multiply"/></defs><rect width="100" height="100" fill="#00ff00"/><use id="UseWrap" href="#r"/>',
      ),
    ).document
    expect(findNode(useDoc, n => n.name === 'UseWrap').blend).toBe('pass-through')
    expect(px(renderRgba(useDoc), 100, 50, 50)).toEqual([0, 0, 0, 255])

    // Element with clip-path + mix-blend-mode:multiply blends against backdrop inside clip.
    const clipDoc = importSvg(
      wrapSvg(
        '<defs><clipPath id="c"><rect x="10" y="10" width="50" height="50"/></clipPath></defs><rect width="100" height="100" fill="#00ff00"/><rect width="100" height="100" fill="#ff0000" clip-path="url(#c)" style="mix-blend-mode:multiply"/>',
      ),
    ).document
    const clipRgba = renderRgba(clipDoc)
    expect(px(clipRgba, 100, 30, 30)).toEqual([0, 0, 0, 255])
    expect(px(clipRgba, 100, 80, 80)).toEqual([0, 255, 0, 255])

    // Self-exported svgSource -> importSvg roundtrip for opacity:0.5 + blend:'multiply'.
    const authored = blank('BlendRoundtrip')
    const bg = node('rectangle', 0, 0, 100, 100)
    bg.fills = [paint('#00ff00')]
    const top = node('rectangle', 0, 0, 100, 100)
    top.fills = [paint('#ff0000')]
    top.opacity = 0.5
    top.blend = 'multiply'
    authored.nodes = { [bg.id]: bg, [top.id]: top }
    authored.pages[0].children = [bg.id, top.id]
    const expectedRgba = renderRgba(authored)
    const exported = svgSource(authored, authored.pages[0].id, { kind: 'selection', nodeIds: [bg.id, top.id] }).source
    const roundtripped = importSvg(exported).document
    const actualRgba = renderRgba(roundtripped)
    expect(px(actualRgba, 100, 50, 50)).toEqual(px(expectedRgba, 100, 50, 50))
    expect(maxChannelDiff(actualRgba, expectedRgba)).toBe(0)
  })

  test('rotated and flipped feDropShadow / feOffset shadows preserve local offset orientation and self-export roundtrip', () => {
    const rotatedSvg = wrapSvg(
      '<defs><filter id="ds"><feDropShadow dx="15" dy="0" stdDeviation="0" flood-color="#ff0000" flood-opacity="1"/></filter></defs><rect x="25" y="25" width="50" height="50" fill="#00ff00" transform="rotate(90 50 50)" filter="url(#ds)"/>',
    )
    const rotRgba = renderRgba(importSvg(rotatedSvg).document)
    expect(px(rotRgba, 100, 50, 82)).toEqual([255, 0, 0, 255])
    expect(px(rotRgba, 100, 82, 50)).toEqual([0, 0, 0, 0])

    const flippedSvg = wrapSvg(
      '<defs><filter id="ds"><feDropShadow dx="15" dy="0" stdDeviation="0" flood-color="#ff0000" flood-opacity="1"/></filter></defs><rect x="25" y="25" width="50" height="50" fill="#00ff00" transform="translate(100 0) scale(-1 1)" filter="url(#ds)"/>',
    )
    const flipRgba = renderRgba(importSvg(flippedSvg).document)
    expect(px(flipRgba, 100, 18, 50)).toEqual([255, 0, 0, 255])
    expect(px(flipRgba, 100, 82, 50)).toEqual([0, 0, 0, 0])

    // Self-exported 90° CW rotated rect + Figma shadow (x=15, y=0) roundtrips with exact shadow side.
    const authored = blank('RotShadow')
    const r = node('rectangle', 0, 0, 40, 40)
    r.transform = [0, 1, -1, 0, 70, 30]
    r.fills = [paint('#00ff00')]
    r.effects = [{ ...effect('shadow'), x: 15, y: 0, radius: 0, spread: 0, color: '#ff0000', opacity: 1 }]
    authored.nodes = { [r.id]: r }
    authored.pages[0].children = [r.id]
    const expected = renderRgba(authored)
    const { source: exported, box: exportedBox } = svgSource(authored, authored.pages[0].id, { kind: 'page', padding: 0 })
    const rtDoc = importSvg(exported).document
    const rtFrame = rtDoc.nodes[rtDoc.pages[0].children[0]]
    rtFrame.transform = [1, 0, 0, 1, exportedBox.x, exportedBox.y]
    const actual = renderRgba(rtDoc, 100, 100)
    expect(px(expected, 100, 78, 50)).toEqual([255, 0, 0, 255])
    expect(px(actual, 100, 78, 50)).toEqual([255, 0, 0, 255])
    expect(px(actual, 100, 50, 22)).toEqual([0, 0, 0, 0])
    expect(maxChannelDiff(actual, expected)).toBe(0)
  })

  test('<clipPath><use> preserves clip-rule="evenodd" and skips hidden layers; <symbol> preserves clip-path and SVG 2 x/y', () => {
    const donutDoc = importSvg(
      wrapSvg(
        '<defs><path id="p" clip-rule="evenodd" d="M10 10H90V90H10ZM30 30H70V70H30Z"/><clipPath id="c"><use href="#p"/></clipPath></defs><rect width="100" height="100" fill="#ff0000" clip-path="url(#c)"/>',
      ),
    ).document
    const clipVector = findNode(donutDoc, n => n.kind === 'vector')
    expect(clipVector.network?.fillRule).toBe('evenodd')
    const donutRgba = renderRgba(donutDoc)
    expect(px(donutRgba, 100, 20, 50)).toEqual([255, 0, 0, 255])
    expect(px(donutRgba, 100, 50, 50)).toEqual([0, 0, 0, 0])

    // Hidden elements inside <clipPath> (direct or via <use>) are never resurrected.
    const hiddenClipDoc = importSvg(
      wrapSvg(
        '<defs><rect id="h" x="40" y="0" width="60" height="100" visibility="hidden"/><clipPath id="c"><rect x="0" y="0" width="30" height="100"/><rect x="30" y="0" width="70" height="100" visibility="hidden"/><rect x="30" y="0" width="70" height="100" style="display:none"/><use href="#h"/></clipPath></defs><rect width="100" height="100" fill="#ff0000" clip-path="url(#c)"/>',
      ),
    ).document
    const hiddenRgba = renderRgba(hiddenClipDoc)
    expect(px(hiddenRgba, 100, 15, 50)).toEqual([255, 0, 0, 255])
    expect(px(hiddenRgba, 100, 60, 50)).toEqual([0, 0, 0, 0])

    // <symbol clip-path> clips referenced content.
    const symClipDoc = importSvg(
      wrapSvg(
        '<defs><clipPath id="c"><rect x="0" y="0" width="30" height="100"/></clipPath><symbol id="s" clip-path="url(#c)"><rect width="100" height="100" fill="#ff0000"/></symbol></defs><use href="#s"/>',
      ),
    ).document
    const symClipRgba = renderRgba(symClipDoc)
    expect(px(symClipRgba, 100, 15, 50)).toEqual([255, 0, 0, 255])
    expect(px(symClipRgba, 100, 40, 50)).toEqual([0, 0, 0, 0])

    // SVG 2 <symbol x y> offsets referenced content.
    const symOffsetDoc = importSvg(
      wrapSvg(
        '<defs><symbol id="s" x="10" y="10"><rect width="50" height="50" fill="#ff0000"/></symbol></defs><use href="#s"/>',
      ),
    ).document
    const symOffsetRgba = renderRgba(symOffsetDoc)
    expect(px(symOffsetRgba, 100, 5, 5)).toEqual([0, 0, 0, 0])
    expect(px(symOffsetRgba, 100, 15, 15)).toEqual([255, 0, 0, 255])
  })

  test('<text> applies root dx/dy, collapses default XML whitespace, and preserves <tspan opacity>', () => {
    const dxDoc = importSvg(wrapSvg('<text x="10" y="50" dx="25" dy="15" font-size="20">Hello</text>')).document
    const dxText = findNode(dxDoc, n => n.kind === 'text')
    expect(dxText.transform[4]).toBeCloseTo(35, 6)
    expect(dxText.transform[5]).toBeCloseTo(45, 6)

    const wsDoc = importSvg(wrapSvg('<text x="0" y="20">\n    Hello\n    World\n  </text>')).document
    expect(findNode(wsDoc, n => n.kind === 'text').text).toBe('Hello World')

    const preserveDoc = importSvg(wrapSvg('<text x="0" y="20" xml:space="preserve">  Hello\n  World  </text>')).document
    expect(findNode(preserveDoc, n => n.kind === 'text').text).toBe('  Hello\n  World  ')

    const tspanOpDoc = importSvg(
      wrapSvg('<text x="0" y="20" fill="#000000">A<tspan opacity="0.3" fill="#ff0000">B</tspan></text>'),
    ).document
    const tspanOpText = findNode(tspanOpDoc, n => n.kind === 'text')
    expect(tspanOpText.text).toBe('AB')
    const runB = tspanOpText.textRuns?.find(r => r.start === 1 && r.end === 2)
    expect(runB?.color).toBe('color(srgb 1 0 0 / 0.3)')

    const singleSpanOpDoc = importSvg(
      wrapSvg('<text x="0" y="20"><tspan opacity="0.3" fill="#ff0000">B</tspan></text>'),
    ).document
    const singleSpanText = findNode(singleSpanOpDoc, n => n.kind === 'text')
    expect(singleSpanText.fills[0].opacity).toBeCloseTo(0.3, 6)
  })
})

describe('#6625 SVG export stroke gradients and editable text roundtrip', () => {
  test('horizontal/vertical gradient lines and expanded outside gradient strokes export userSpaceOnUse without invisibility or Δ82 color shift', async () => {
    await ensureKernelLayoutEngine()

    // 1. Horizontal vector line M0 0 L100 0 with linear gradient stroke.
    const lineDoc = blank('GradLine')
    const line = node('line', 0, 10, 100, 0.01)
    line.fills = []
    const gradStroke = stroke('#ff0000', 8)
    gradStroke.paint = {
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    }
    line.strokes = [gradStroke]
    lineDoc.nodes = { [line.id]: line }
    lineDoc.pages[0].children = [line.id]

    const lineSvg = await blobText((await exportImage(lineDoc, lineDoc.pages[0].id, 'svg', 1, undefined, undefined, { kind: 'selection', nodeIds: [line.id] })).blob)
    expect(lineSvg).toContain('gradientUnits="userSpaceOnUse"')
    const rtLineDoc = importSvg(lineSvg).document
    const rtLineRgba = renderRgba(rtLineDoc, 100, 12)
    const leftPx = px(rtLineRgba, 100, 4, 4)
    const rightPx = px(rtLineRgba, 100, 95, 4)
    expect(leftPx[3]).toBeGreaterThan(200)
    expect(leftPx[0]).toBeGreaterThan(220)
    expect(leftPx[2]).toBeLessThan(35)
    expect(rightPx[3]).toBeGreaterThan(200)
    expect(rightPx[2]).toBeGreaterThan(220)
    expect(rightPx[0]).toBeLessThan(35)

    // 2. Vertical line with radial gradient stroke exports explicit cx/cy/r + userSpaceOnUse.
    const vDoc = blank('VRadial')
    const vLine = node('line', 10, 0, 0.01, 100)
    vLine.fills = []
    const rStroke = stroke('#ff0000', 8)
    rStroke.paint = {
      ...paint('#ff0000', 'radial'),
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    }
    vLine.strokes = [rStroke]
    vDoc.nodes = { [vLine.id]: vLine }
    vDoc.pages[0].children = [vLine.id]
    const vSvg = await blobText((await exportImage(vDoc, vDoc.pages[0].id, 'svg', 1, undefined, undefined, { kind: 'selection', nodeIds: [vLine.id] })).blob)
    expect(vSvg).toMatch(/<radialGradient[^>]*gradientUnits="userSpaceOnUse"[^>]*cx="0\.5"[^>]*cy="0\.5"[^>]*r="0\.5"/)

    // 3. 40x40 rect at (40,40) with 40px outside gradient stroke exported with simplifyStroke:false matches CPU canvas at (38,60).
    const rectDoc = blank('ExpandedStroke')
    const rect = node('rectangle', 40, 40, 40, 40)
    rect.fills = []
    const outerStroke = stroke('#ff0000', 40)
    outerStroke.align = 'outside'
    outerStroke.paint = {
      ...paint('#ff0000', 'linear'),
      angle: 0,
      stops: [
        { offset: 0, color: '#ff0000' },
        { offset: 1, color: '#0000ff' },
      ],
    }
    rect.strokes = [outerStroke]
    rectDoc.nodes = { [rect.id]: rect }
    rectDoc.pages[0].children = [rect.id]
    const cpuRgba = renderRgba(rectDoc, 120, 120)
    const expandedSvg = await blobText(
      (
        await exportImage(
          rectDoc,
          rectDoc.pages[0].id,
          'svg',
          1,
          undefined,
          undefined,
          { kind: 'selection', nodeIds: [rect.id] },
          { svgSimplifyStroke: false },
        )
      ).blob,
    )
    expect(expandedSvg).toContain('gradientUnits="userSpaceOnUse"')
    const rtExpanded = importSvg(expandedSvg).document
    const rtRgba = renderRgba(rtExpanded, 120, 120)
    expect(px(cpuRgba, 120, 38, 60)).toEqual([255, 0, 0, 255])
    expect(px(rtRgba, 120, 38, 60)).toEqual([255, 0, 0, 255])
  })

  test('editable SVG export preserves list markers, truncation ellipsis, and fill blend mode across re-import while failing closed on tampering', async () => {
    await ensureKernelLayoutEngine()

    for (const list of ['bullet', 'ordered'] as const) {
      const doc = blank(`List-${list}`)
      doc.schemaVersion = 39
      const t = node('text', 0, 0, 200, 80)
      t.text = 'Alpha\nBeta'
      t.fontSize = 18
      t.textStyle = { ...defaultTextStyle(), list }
      doc.nodes = { [t.id]: t }
      doc.pages[0].children = [t.id]
      const { source } = svgSource(doc, doc.pages[0].id, { kind: 'page' }, 1, undefined, 'editable')
      expect(source).toContain('data-list-marker="1"')
      const imported = validateDocument(importSvg(source).document)
      const rt = findNode(imported, n => n.kind === 'text')
      expect(rt.text).toBe('Alpha\nBeta')
      expect(rt.textStyle?.list).toBe(list)
    }

    // Truncated text emits visible ellipsis '…' and re-imports cleanly with full original text.
    const truncDoc = blank('TruncText')
    truncDoc.schemaVersion = 39
    const tt = node('text', 0, 0, 48, 28)
    tt.text = 'Very long text that overflows this narrow box'
    tt.fontSize = 18
    tt.textStyle = { ...defaultTextStyle(), truncation: 'ending', maxLines: 1, wrap: true }
    truncDoc.nodes = { [tt.id]: tt }
    truncDoc.pages[0].children = [tt.id]
    const truncSvg = svgSource(truncDoc, truncDoc.pages[0].id, { kind: 'page' }, 1, undefined, 'editable').source
    expect(truncSvg).toContain('data-truncation-ellipsis="1"')
    expect(truncSvg).toContain('>…</tspan>')
    const rtTruncDoc = validateDocument(importSvg(truncSvg).document)
    const rtTrunc = findNode(rtTruncDoc, n => n.kind === 'text')
    expect(rtTrunc.text).toBe('Very long text that overflows this narrow box')
    expect(rtTrunc.textStyle?.truncation).toBe('ending')

    // Blended fill text re-imports without 'Unsupported editable SVG text style'.
    const blendDoc = blank('BlendText')
    const bt = node('text', 0, 0, 120, 30)
    bt.text = 'Multiply'
    bt.fontSize = 18
    bt.fills = [{ ...paint('#ff0000'), blend: 'multiply' }]
    blendDoc.nodes = { [bt.id]: bt }
    blendDoc.pages[0].children = [bt.id]
    const blendSvg = svgSource(blendDoc, blendDoc.pages[0].id, { kind: 'page' }, 1, undefined, 'editable').source
    expect(blendSvg).toContain('mix-blend-mode:multiply')
    const rtBlendDoc = validateDocument(importSvg(blendSvg).document)
    const rtBlend = findNode(rtBlendDoc, n => n.kind === 'text')
    expect(rtBlend.text).toBe('Multiply')
    expect(rtBlend.blend).toBe('multiply')

    // Fail-closed negative controls: forged marker on non-list model and forged ellipsis prefix must throw.
    const forgedMarker = blendSvg.replace('<tspan x=', '<tspan data-list-marker="1" x="0" y="0">•</tspan><tspan x=')
    expect(() => importSvg(forgedMarker)).toThrow(/Editable SVG text content/)
    const forgedEllipsis = truncSvg.replace(/>[^<]*<\/tspan><tspan data-truncation-ellipsis="1"/, '>Tampered</tspan><tspan data-truncation-ellipsis="1"')
    expect(() => importSvg(forgedEllipsis)).toThrow(/Editable SVG text content/)
  })
})

describe('#6626 drag-drop colorManagement and fallback drop path parity', () => {
  test('appendDroppedFiles forwards document.colorManagement so 16-bit Display P3 PNG commits cleanly', async () => {
    const p3Settings = {
      documentSpace: 'display-p3' as const,
      compositingSpace: 'display-p3' as const,
      referenceWhiteNits: 203,
      peakLuminanceNits: 1000,
    }
    const pixels = new Float32Array(4 * 4 * 4)
    for (let i = 0; i < pixels.length; i += 4) {
      pixels[i] = 1
      pixels[i + 1] = 0.2
      pixels[i + 2] = 0.1
      pixels[i + 3] = 1
    }
    const png16 = color_encode_png(
      4,
      4,
      pixels,
      JSON.stringify(p3Settings),
      JSON.stringify({ space: 'display-p3', toneMap: 'none' }),
    )
    const pngBytes = new Uint8Array(png16 instanceof Uint8Array ? png16 : Array.from(png16 as ArrayLike<number>))
    const file = new File([pngBytes], 'p3-16bit.png', { type: 'image/png' })

    const doc = blank('P3Drop')
    doc.schemaVersion = 12
    doc.colorManagement = p3Settings
    delete doc.rasterProfile
    const editor = new Editor(doc)
    editors.push(editor)

    const result = await appendDroppedFiles(editor, [file], { x: 24, y: 36 })
    expect(result).toEqual({ count: 1, status: 'committed' })
    const created = editor.state.doc.nodes[editor.state.doc.pages[0].children[0]]
    expect(created.name).toBe('p3-16bit')
    expect(created.width).toBe(4)
    expect(created.height).toBe(4)
  })

  test('importDroppedImages targets frame under drop point, preserves natural >600px size, and batches multi-file undo atomically', async () => {
    const doc = blank('CanvasDrop')
    const frame = node('frame', 100, 100, 1000, 1000)
    frame.fills = [paint('#ffffff')]
    doc.nodes = { [frame.id]: frame }
    doc.pages[0].children = [frame.id]
    const editor = new Editor(doc)
    editors.push(editor)
    const before = editor.state.doc

    const largePng = new File([makeSolidPngBytes(800, 400, [255, 0, 0, 255])], 'hero-800x400.png', { type: 'image/png' })
    await importDroppedImages(editor, [largePng], { x: 150, y: 180 }, 16_777_216, () => true)

    expect(editor.state.doc.pages[0].children).toEqual([frame.id])
    const frameChildren = editor.state.doc.nodes[frame.id].children
    expect(frameChildren).toHaveLength(1)
    const placed = editor.state.doc.nodes[frameChildren[0]]
    expect(placed.width).toBe(800)
    expect(placed.height).toBe(400)
    expect(placed.transform[4]).toBeCloseTo(50, 6)
    expect(placed.transform[5]).toBeCloseTo(80, 6)
    editor.undo()
    expect(editor.state.doc).toEqual(before)

    // Multi-file drop commits in a single undoable transaction.
    const a = new File([makeSolidPngBytes(40, 30, [0, 255, 0, 255])], 'a.png', { type: 'image/png' })
    const b = new File([makeSolidPngBytes(40, 30, [0, 0, 255, 255])], 'b.png', { type: 'image/png' })
    await importDroppedImages(editor, [a, b], { x: 200, y: 200 }, 16_777_216, () => true)
    expect(editor.state.doc.nodes[frame.id].children).toHaveLength(2)
    editor.undo()
    expect(editor.state.doc.nodes[frame.id].children).toHaveLength(0)
  })
})

describe('#6578 SVG stylesheet selectors, rendering hints, and Copy-as-SVG paste roundtrip', () => {
  test('accepts Illustrator enable-background box syntax and descendant/child <style> selectors while failing closed on unsupported selectors', () => {
    const svg = wrapSvg(
      `<style>
        .st0 { fill: #3b82f6; enable-background: new 0 0 100 100; shape-rendering: geometricPrecision; }
        svg path { stroke: #111111; stroke-width: 2; }
        .icon path { fill: #ef4444; }
        .icon > rect { fill: #10b981; }
      </style>
      <path id="p1" class="st0" d="M10 10H40V40H10Z"/>
      <g class="icon">
        <path id="p2" d="M50 10H90V40H50Z"/>
        <rect id="r1" x="10" y="50" width="30" height="30"/>
      </g>`,
    )
    const imported = importSvg(svg)
    const doc = validateDocument(imported.document)
    expect(imported.warnings.some(w => w.includes('enable-background'))).toBe(true)
    expect(imported.warnings.some(w => w.includes('shape-rendering'))).toBe(true)
    const p1 = findNode(doc, n => n.name === 'p1')
    const p2 = findNode(doc, n => n.name === 'p2')
    const r1 = findNode(doc, n => n.name === 'r1')
    expect(p1.fills[0].color).toBe('#3b82f6')
    expect(p1.strokes[0].paint.color).toBe('#111111')
    expect(p2.fills[0].color).toBe('#ef4444')
    expect(p2.strokes[0].paint.color).toBe('#111111')
    expect(r1.fills[0].color).toBe('#10b981')

    // Unsupported universal / sibling / pseudo selectors still fail closed.
    for (const bad of ['* { fill: red; }', 'g + path { fill: red; }', 'path:hover { fill: red; }', 'g > > path { fill: red; }']) {
      expect(() => importSvg(wrapSvg(`<style>${bad}</style><path d="M0 0H10V10Z"/>`))).toThrow(/SVG style/)
    }
  })

  test('Copy as SVG -> Paste uses selected layer name for <title>, omits internal UUID names, and prevents layer explosion', async () => {
    await ensureKernelLayoutEngine()
    const doc = blank('SvgAudit')

    const styledRect = node('rectangle', 20, 20, 120, 80)
    styledRect.name = 'StyledRect'
    styledRect.radii = [12, 12, 12, 12]
    styledRect.fills = [paint('#3b82f6')]
    const innerStroke = stroke('#1e3a8a', 4)
    innerStroke.align = 'inside'
    styledRect.strokes = [innerStroke]
    styledRect.effects = [{ ...effect('shadow'), x: 0, y: 6, radius: 12, spread: 0, color: '#000000', opacity: 0.3 }]

    const gradBlurRect = node('rectangle', 200, 20, 100, 60)
    gradBlurRect.name = 'GradBlurRect'
    gradBlurRect.fills = [
      {
        ...paint('#ef4444', 'linear'),
        angle: 0,
        stops: [
          { offset: 0, color: '#ef4444' },
          { offset: 1, color: '#3b82f6' },
        ],
      },
    ]
    gradBlurRect.effects = [{ ...effect('blur'), radius: 6 }]

    const clipFrame = node('frame', 400, 20, 140, 100)
    clipFrame.name = 'RotatedClipFrame'
    clipFrame.clip = true
    clipFrame.transform = [0, 1, -1, 0, 500, 20]
    clipFrame.fills = [paint('#f8fafc')]
    const childA = node('rectangle', 10, 10, 40, 40)
    childA.name = 'ChildA'
    childA.fills = [paint('#ef4444')]
    const childB = node('ellipse', 60, 20, 50, 50)
    childB.name = 'ChildB'
    childB.fills = [paint('#22c55e')]
    clipFrame.children = [childA.id, childB.id]

    doc.nodes = {
      [styledRect.id]: styledRect,
      [gradBlurRect.id]: gradBlurRect,
      [clipFrame.id]: clipFrame,
      [childA.id]: childA,
      [childB.id]: childB,
    }
    doc.pages[0].children = [styledRect.id, gradBlurRect.id, clipFrame.id]

    const editor = new Editor(doc)
    editors.push(editor)

    let clipboardSvg = ''
    installTestGlobals({
      window: {
        ...window,
        coreDesktop: {
          version: 1,
          clipboard: {
            write: async (payload: { svg?: string; text?: string }) => {
              clipboardSvg = payload.svg || payload.text || ''
              return { status: 'ok' }
            },
            read: async () => ({ status: 'ok', svg: clipboardSvg }),
          },
        },
      },
    })

    const roundtripCase = async (targetNode: DesignNode, maxNodes: number, maxDepth: number) => {
      editor.select([targetNode.id])
      await copySelectionAsset(editor, 'svg')
      expect(clipboardSvg).toContain(`<title>${targetNode.name}</title>`)
      expect(clipboardSvg).not.toContain('<title>SvgAudit</title>')

      const beforeNodes = new Set(Object.keys(editor.state.doc.nodes))
      editor.select([])
      await dispatchEditorCommand(editor, 'paste')
      const addedRootId = editor.state.selection.find(id => !beforeNodes.has(id))
      if (!addedRootId) throw new Error(`Expected pasted root for ${targetNode.name}`)
      const outDoc = editor.state.doc
      const pastedRoot = outDoc.nodes[addedRootId]
      expect(pastedRoot.name).toBe(targetNode.name)
      expect(pastedRoot.name).not.toBe('SvgAudit')
      expect(subtreeCount(outDoc, addedRootId)).toBeLessThanOrEqual(maxNodes)
      expect(subtreeDepth(outDoc, addedRootId)).toBeLessThanOrEqual(maxDepth)

      const collectNames = (id: string): string[] => {
        const cur = outDoc.nodes[id]
        if (!cur) return []
        return [cur.name, ...cur.children.flatMap(collectNames)]
      }
      const names = collectNames(addedRootId)
      expect(names.some(name => /^(?:visual|surface|surface-strokes)-[0-9a-f-]{8,}/i.test(name))).toBe(false)
      editor.undo()
      return names
    }

    await roundtripCase(styledRect, 7, 4)
    await roundtripCase(gradBlurRect, 2, 1)
    const clipNames = await roundtripCase(clipFrame, 10, 4)
    expect(clipNames).toEqual(expect.arrayContaining(['ChildA', 'ChildB']))
  })
})

import { parseDocumentJson } from './document-compact-json'
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, test } from 'vitest'
import {
  export_fig_report_json,
  export_sketch_json,
  import_sketch_json,
} from './generated/design-kernel/design_kernel'
import { decodeFig, importFig } from './import-fig'
import { initializePicking } from './kernel/picking'
import {
  blank,
  defaultTextStyle,
  node,
  paint,
  stroke,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'

beforeAll(async () => {
  await initializePicking({
    wasm: new Uint8Array(
      await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url)),
    ),
    font: new Uint8Array(
      await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url)),
    ),
  })
})

function docWith(layers: DesignNode[], schemaVersion: DesignDocument['schemaVersion'] = 38): DesignDocument {
  const doc = blank('Archive Fidelity 3129-3149')
  doc.schemaVersion = schemaVersion
  for (const layer of layers) {
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  return validateDocument(doc)
}

function roundtripFig(doc: DesignDocument) {
  const [rawBytes, omittedFormats] = export_fig_report_json(
    JSON.stringify(doc),
    undefined,
    undefined,
  ) as [Uint8Array, string[]]
  const bytes = new Uint8Array(rawBytes)
  const imported = importFig(bytes, doc.name)
  validateDocument(imported.document)
  return { bytes, omittedFormats, imported }
}

function roundtripSketch(doc: DesignDocument) {
  const bytes = new Uint8Array(export_sketch_json(JSON.stringify(doc)))
  const report = parseDocumentJson(import_sketch_json(bytes)) as {
    document: DesignDocument
    warnings?: string[]
  }
  validateDocument(report.document)
  return { bytes, report }
}

function findByName(doc: DesignDocument, name: string): DesignNode {
  const match = Object.values(doc.nodes).find((n) => n.name === name)
  expect(match, `expected layer named ${name}`).toBeDefined()
  return match!
}

describe('FIG & Sketch archive fidelity (#3129-#3134, #3148, #3149)', () => {
  test('#3129: rectangle and frame constrainProportions survive FIG round-trip', () => {
    const rect = node('rectangle', 10, 20, 112, 67)
    rect.name = 'LockedRect'
    rect.constrainProportions = true

    const frame = node('frame', 150, 20, 112, 67)
    frame.name = 'LockedFrame'
    frame.constrainProportions = true

    const unlocked = node('rectangle', 300, 20, 112, 67)
    unlocked.name = 'UnlockedRect'

    const { imported } = roundtripFig(docWith([rect, frame, unlocked], 7))
    expect(imported.document.schemaVersion).toBeGreaterThanOrEqual(7)
    expect(findByName(imported.document, 'LockedRect').constrainProportions).toBe(true)
    expect(findByName(imported.document, 'LockedFrame').constrainProportions).toBe(true)
    expect(findByName(imported.document, 'UnlockedRect').constrainProportions).toBeUndefined()
  })

  test('#3130: text leadingTrim cap-height survives FIG round-trip', () => {
    const trimmed = node('text', 10, 10, 180, 60)
    trimmed.name = 'CapHeightText'
    trimmed.text = 'Line one\nLine two'
    trimmed.textStyle = { ...defaultTextStyle(), leadingTrim: 'cap-height' }

    const standard = node('text', 10, 90, 180, 60)
    standard.name = 'StandardText'
    standard.text = 'Line one\nLine two'
    standard.textStyle = { ...defaultTextStyle(), leadingTrim: 'standard' }

    const { imported } = roundtripFig(docWith([trimmed, standard], 20))
    const reTrimmed = findByName(imported.document, 'CapHeightText')
    const reStandard = findByName(imported.document, 'StandardText')
    expect(reTrimmed.text).toBe('Line one\nLine two')
    expect(reTrimmed.textStyle?.leadingTrim).toBe('cap-height')
    expect(reStandard.textStyle?.leadingTrim ?? 'standard').toBe('standard')
  })

  test('#3131: hangingPunctuation and hangingList survive FIG round-trip', () => {
    const punct = node('text', 10, 10, 200, 48)
    punct.name = 'HangingPunct'
    punct.text = '“Quoted opening”'
    punct.textStyle = { ...defaultTextStyle(), hangingPunctuation: true }

    const list = node('text', 10, 80, 200, 64)
    list.name = 'HangingBullet'
    list.text = 'First item\nSecond item'
    list.textStyle = { ...defaultTextStyle(), list: 'bullet', hangingList: true }

    const { imported } = roundtripFig(docWith([punct, list], 33))
    const rePunct = findByName(imported.document, 'HangingPunct')
    const reList = findByName(imported.document, 'HangingBullet')
    expect(rePunct.text).toBe('“Quoted opening”')
    expect(rePunct.textStyle?.hangingPunctuation).toBe(true)
    expect(reList.text).toBe('First item\nSecond item')
    expect(reList.textStyle?.list).toBe('bullet')
    expect(reList.textStyle?.hangingList).toBe(true)
  })

  test('#3132: vertical writingMode and explicit RTL/LTR direction survive FIG round-trip', () => {
    const vertical = node('text', 10, 10, 80, 160)
    vertical.name = 'VerticalText'
    vertical.text = '竖排第一行\n竖排第二行'
    vertical.textStyle = { ...defaultTextStyle(), writingMode: 'vertical' }

    const rtl = node('text', 120, 10, 200, 48)
    rtl.name = 'RtlText'
    rtl.text = 'لغة عربية 123'
    rtl.textStyle = { ...defaultTextStyle(), direction: 'rtl' }

    const ltr = node('text', 120, 80, 200, 48)
    ltr.name = 'LtrText'
    ltr.text = 'Explicit LTR 123'
    ltr.textStyle = { ...defaultTextStyle(), direction: 'ltr' }

    const { imported } = roundtripFig(docWith([vertical, rtl, ltr], 20))
    expect(findByName(imported.document, 'VerticalText').textStyle?.writingMode).toBe('vertical')
    expect(findByName(imported.document, 'VerticalText').text).toBe('竖排第一行\n竖排第二行')
    expect(findByName(imported.document, 'RtlText').textStyle?.direction).toBe('rtl')
    expect(findByName(imported.document, 'RtlText').text).toBe('لغة عربية 123')
    expect(findByName(imported.document, 'LtrText').textStyle?.direction).toBe('ltr')
  })

  test('#3133: stroke dashOffset survives both FIG and Sketch round-trips', () => {
    const rect = node('rectangle', 10, 20, 112, 67)
    rect.name = 'DashedRect'
    rect.strokes = [
      {
        ...stroke('#112233', 4),
        align: 'center',
        dash: '9 3',
        dashOffset: 4,
      },
    ]

    const doc = docWith([rect], 38)
    const { imported: figImported } = roundtripFig(doc)
    const figRect = findByName(figImported.document, 'DashedRect')
    expect(figRect.strokes).toHaveLength(1)
    expect(figRect.strokes[0].dash).toBe('9 3')
    expect(figRect.strokes[0].dashOffset).toBe(4)

    const { report: sketchReport } = roundtripSketch(doc)
    const sketchRect = findByName(sketchReport.document, 'DashedRect')
    expect(sketchRect.strokes).toHaveLength(1)
    expect(sketchRect.strokes[0].dashOffset).toBe(4)
    expect(sketchReport.warnings ?? []).not.toContain('border-dash-offset-omitted')
    const sketchLossy = sketchRect.bindings?.sketchExportLossy ?? ''
    expect(sketchLossy).not.toContain('border-dash-offset-omitted')
  })

  test('#3134: OKLab and OKLCH gradients export and round-trip in FIG; straight RGB fails closed', () => {
    const oklabRect = node('rectangle', 10, 10, 112, 67)
    oklabRect.name = 'OklabGrad'
    oklabRect.fills = [
      {
        ...paint('#ff0000'),
        kind: 'linear',
        colorInterpolation: 'oklab',
        stops: [
          { offset: 0, color: '#ff0000' },
          { offset: 1, color: '#0000ff' },
        ],
      },
    ]

    const oklchRect = node('rectangle', 140, 10, 112, 67)
    oklchRect.name = 'OklchGrad'
    oklchRect.fills = [
      {
        ...paint('#00ff00'),
        kind: 'linear',
        colorInterpolation: 'oklch',
        stops: [
          { offset: 0, color: '#00ff00' },
          { offset: 1, color: '#ff00ff' },
        ],
      },
    ]

    const { imported } = roundtripFig(docWith([oklabRect, oklchRect], 38))
    expect(imported.document.schemaVersion).toBeGreaterThanOrEqual(38)
    expect(findByName(imported.document, 'OklabGrad').fills[0].colorInterpolation).toBe('oklab')
    expect(findByName(imported.document, 'OklchGrad').fills[0].colorInterpolation).toBe('oklch')

    const rgbRect = node('rectangle', 10, 100, 112, 67)
    rgbRect.name = 'StraightRgbGrad'
    rgbRect.fills = [
      {
        ...paint('#ff0000'),
        kind: 'linear',
        colorInterpolation: 'rgb',
        stops: [
          { offset: 0, color: 'color(srgb 1 0 0 / 1)' },
          { offset: 1, color: 'color(srgb 0 0 1 / 0)' },
        ],
      },
    ]
    expect(() => export_fig_report_json(JSON.stringify(docWith([rgbRect], 38)), undefined, undefined)).toThrow(
      /gradient interpolation/i,
    )
  })

  test('#3148: per-corner cut styles export as exact editable FIG vector and round-trip as editable cut-corner rectangles', () => {
    const sampleA = node('rectangle', 10, 10, 112, 67)
    sampleA.name = 'CutSampleA'
    sampleA.radii = [0, 14, 0, 0]
    sampleA.cornerStyles = [null, 'inside-square', null, null]

    const sampleB = node('rectangle', 150, 10, 112, 67)
    sampleB.name = 'CutSampleB'
    sampleB.radii = [8, 9, 10, 11]
    sampleB.cornerStyles = ['angled', 'inside-square', 'inside-arc', null]

    const { bytes, imported } = roundtripFig(docWith([sampleA, sampleB], 38))
    const decoded = decodeFig(bytes)
    const rawA = decoded.data.nodeChanges.find((c: any) => c.name === 'CutSampleA')
    const rawB = decoded.data.nodeChanges.find((c: any) => c.name === 'CutSampleB')
    // External Figma sees exact VECTOR geometry, never silently flattened rounded corners.
    expect(rawA.type).toBe('VECTOR')
    expect(rawA.vectorData?.vectorNetworkBlob).toBeTypeOf('number')
    expect(rawA.fillGeometry?.length).toBeGreaterThan(0)
    expect(rawB.type).toBe('VECTOR')
    expect(rawB.vectorData?.vectorNetworkBlob).toBeTypeOf('number')
    expect(rawB.fillGeometry?.length).toBeGreaterThan(0)

    const reA = findByName(imported.document, 'CutSampleA')
    const reB = findByName(imported.document, 'CutSampleB')
    expect(reA.kind).toBe('rectangle')
    expect(reA.radii).toEqual([0, 14, 0, 0])
    expect(reA.cornerStyles).toEqual([null, 'inside-square', null, null])
    expect(reB.kind).toBe('rectangle')
    expect(reB.radii).toEqual([8, 9, 10, 11])
    expect(reB.cornerStyles).toEqual(['angled', 'inside-square', 'inside-arc', null])
  })

  test('#3149: multi-stroke mixed align/width and mixed join/miterLimit round-trip in FIG and Sketch', () => {
    const sampleA = node('rectangle', 10, 10, 112, 67)
    sampleA.name = 'MixedAlignWidth'
    sampleA.strokes = [
      { ...stroke('#ff0000', 3), align: 'inside' },
      { ...stroke('#0000ff', 8), align: 'outside' },
    ]

    const sampleB = node('rectangle', 150, 10, 112, 67)
    sampleB.name = 'MixedJoinMiter'
    sampleB.strokes = [
      { ...stroke('#ff0000', 4), align: 'center', join: 'miter', miterLimit: 12 },
      { ...stroke('#0000ff', 4), align: 'center', join: 'bevel' },
    ]

    const doc = docWith([sampleA, sampleB], 38)

    const { imported: figImported } = roundtripFig(doc)
    const figA = findByName(figImported.document, 'MixedAlignWidth')
    expect(figA.strokes).toHaveLength(2)
    expect(figA.strokes[0]).toMatchObject({ width: 3, align: 'inside' })
    expect(figA.strokes[1]).toMatchObject({ width: 8, align: 'outside' })

    const figB = findByName(figImported.document, 'MixedJoinMiter')
    expect(figB.strokes).toHaveLength(2)
    expect(figB.strokes[0]).toMatchObject({ width: 4, join: 'miter', miterLimit: 12 })
    expect(figB.strokes[1]).toMatchObject({ width: 4, join: 'bevel' })

    const { report: sketchReport } = roundtripSketch(doc)
    const sketchA = findByName(sketchReport.document, 'MixedAlignWidth')
    expect(sketchA.strokes).toHaveLength(2)
    expect(sketchA.strokes[0]).toMatchObject({ width: 3, align: 'inside' })
    expect(sketchA.strokes[1]).toMatchObject({ width: 8, align: 'outside' })

    const sketchB = findByName(sketchReport.document, 'MixedJoinMiter')
    expect(sketchB.strokes).toHaveLength(2)
    expect(sketchB.strokes[0]).toMatchObject({ width: 4, join: 'miter', miterLimit: 12 })
    expect(sketchB.strokes[1]).toMatchObject({ width: 4, join: 'bevel' })
    const sketchBLossy = sketchB.bindings?.sketchExportLossy ?? ''
    expect(sketchBLossy).not.toContain('border-options-mixed-per-stroke')
    expect(sketchBLossy).not.toContain('border-miter-limit-mixed-per-stroke')
  })
})

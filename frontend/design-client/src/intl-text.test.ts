import { expect, test } from 'vitest'
import {
  getDateTimeFormat,
  getGraphemeSegmenter,
  getNumberFormat,
  getWordSegmenter,
  graphemeBoundaries,
  graphemeBoundaryChecker,
  graphemeBoundarySet,
  graphemeBoundarySnapDown,
  graphemeEndAt,
  isGraphemeBoundaryAt,
  isPrintableAscii,
} from './intl-text'
import { formatReviewTimestamp } from './review-export'
import { Editor } from './engine'
import { importSvg } from './import-svg'
import { blank, node, validateDocument } from './model'
import { populateSketchData, registerSketchDataset } from './sketch-data'

function referenceBoundaries(text: string): number[] {
  const boundaries = new Set([0, text.length])
  for (const part of new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)) boundaries.add(part.index)
  return [...boundaries].sort((a, b) => a - b)
}

function referenceGraphemeEnd(text: string, index: number): number | undefined {
  if (index < 0 || index >= text.length) return undefined
  for (const part of new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)) {
    if (part.index === index) return part.index + part.segment.length
    if (part.index > index) return undefined
  }
  return undefined
}

function referenceOnGrapheme(text: string, index: number): boolean {
  if (index === 0 || index === text.length) return true
  for (const part of new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(text)) {
    if (part.index === index) return true
  }
  return false
}

const samples = [
  { name: 'empty', text: '', ascii: true },
  { name: 'plain ASCII', text: 'Hello, world! 0123456789', ascii: true },
  { name: 'ASCII spaces', text: 'a b  c', ascii: true },
  { name: 'spaces and tabs', text: 'a b\tc  d', ascii: false },
  { name: 'CRLF', text: 'a\r\nb', ascii: false },
  { name: 'LF and control', text: 'a\nb\u0000c', ascii: false },
  { name: 'combining marks', text: 'e\u0301x', ascii: false },
  { name: 'emoji ZWJ family', text: '👨‍👩‍👧‍👦', ascii: false },
  { name: 'regional indicator flags', text: '🇨🇳🇺🇸', ascii: false },
  { name: 'surrogate pairs', text: 'a😀𝄞b', ascii: false },
  { name: 'CJK', text: '你好，世界', ascii: false },
] as const

test('printable ASCII fast-path helpers preserve exact grapheme boundaries', () => {
  for (const { name, text, ascii } of samples) {
    expect(isPrintableAscii(text), name).toBe(ascii)
    const expected = referenceBoundaries(text)
    expect(graphemeBoundaries(text), name).toEqual(expected)
    expect([...graphemeBoundarySet(text)].sort((a, b) => a - b), name).toEqual(expected)
  }
  expect(graphemeBoundaries('a\r\nb')).toEqual([0, 1, 3, 4])
  expect(graphemeBoundaries('e\u0301x')).toEqual([0, 2, 3])
  expect(graphemeBoundaries('👨‍👩‍👧‍👦')).toEqual([0, 11])
  expect(graphemeBoundaries('🇨🇳🇺🇸')).toEqual([0, 4, 8])
  expect(graphemeBoundaries('a😀𝄞b')).toEqual([0, 1, 3, 5, 6])
  expect(graphemeBoundaries('你好，世界')).toEqual([0, 1, 2, 3, 4, 5])
})

test('grapheme point helpers match Intl.Segmenter on all offsets', () => {
  for (const { name, text } of samples) {
    const onBoundary = graphemeBoundaryChecker(text)
    const snapDown = graphemeBoundarySnapDown(text)
    const boundaries = referenceBoundaries(text)
    const offsets = [-1, -Infinity, 0.5, 1.5, NaN, Infinity, text.length - 0.5, text.length, text.length + 1]
    for (let i = 0; i <= text.length; i++) offsets.push(i)
    for (const index of offsets) {
      const clamped = Math.min(index, text.length)
      const expectedSnap = clamped !== clamped ? 0 : [...boundaries].reverse().find(boundary => boundary <= clamped) ?? 0
      expect(graphemeEndAt(text, index), `${name} end ${index}`).toEqual(referenceGraphemeEnd(text, index))
      expect(isGraphemeBoundaryAt(text, index), `${name} boundary ${index}`).toEqual(referenceOnGrapheme(text, index))
      expect(onBoundary(index), `${name} checker ${index}`).toBe(referenceOnGrapheme(text, index))
      expect(snapDown(index), `${name} snap ${index}`).toBe(expectedSnap)
    }
    for (const value of ['0', null, undefined, false, {}, []]) {
      expect(onBoundary(value), `${name} checker non-number ${String(value)}`).toBe(false)
    }
  }
})

test('grapheme helpers retain oversized-document and no-Segmenter fallbacks', () => {
  const longText = `e\u0301x${'a'.repeat(99998)}`
  expect(longText.length).toBe(100001)
  const onBoundary = graphemeBoundaryChecker(longText)
  for (const offset of [0, 2, 3, 100000, 100001]) expect(onBoundary(offset)).toBe(true)
  for (const offset of [1, 2.5, 100000.5, 100002]) expect(onBoundary(offset)).toBe(false)

  const descriptor = Object.getOwnPropertyDescriptor(Intl, 'Segmenter')
  expect(descriptor).toBeDefined()
  expect(Reflect.deleteProperty(Intl, 'Segmenter')).toBe(true)
  try {
    const snapDown = graphemeBoundarySnapDown('e\u0301x')
    expect([snapDown(-1), snapDown(1), snapDown(1.9), snapDown(2), snapDown(Infinity), snapDown(NaN)])
      .toEqual([0, 1, 1, 2, 3, 0])
  } finally {
    Object.defineProperty(Intl, 'Segmenter', descriptor!)
  }
})

test('Intl segmenters and NumberFormat are cached per module and options', () => {
  expect(getGraphemeSegmenter()).toBe(getGraphemeSegmenter())
  expect(getWordSegmenter()).toBe(getWordSegmenter())
  expect([...getWordSegmenter().segment('hello 世界')].filter(part => part.isWordLike).map(part => part.segment))
    .toEqual(['hello', '世界'])
  const en = getNumberFormat('en', { maximumFractionDigits: 2 })
  expect(en).toBe(getNumberFormat('en', { maximumFractionDigits: 2 }))
  expect(getNumberFormat('en', { maximumFractionDigits: 2, minimumFractionDigits: 1 }))
    .toBe(getNumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 2 }))
  const zh = getNumberFormat('zh-CN', { maximumFractionDigits: 2 })
  expect(zh).not.toBe(en)
  expect(getNumberFormat('en', { maximumFractionDigits: 3 })).not.toBe(en)
  expect(en.format(12.345)).toBe(new Intl.NumberFormat('en', { maximumFractionDigits: 2 }).format(12.345))
  const dateOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' } as const
  const dateEn = getDateTimeFormat('en-US', dateOptions)
  expect(dateEn).toBe(getDateTimeFormat('en-US', { minute: '2-digit', hour: '2-digit', day: '2-digit', month: '2-digit', year: 'numeric' }))
  expect(getDateTimeFormat('zh-CN', dateOptions)).not.toBe(dateEn)
  expect(dateEn.format(new Date(1700000000000))).toBe(new Date(1700000000000).toLocaleString('en-US', dateOptions))
  expect(formatReviewTimestamp(1700000000000, 'en')).toBe(new Date(1700000000000).toLocaleString('en-US', dateOptions))
  expect(formatReviewTimestamp(1700000000000, 'zh-CN')).toBe(new Date(1700000000000).toLocaleString('zh-CN', dateOptions))
  expect(formatReviewTimestamp(0)).toBe('')
  const numericOptions = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' } as const
  for (const locale of ['en-US', 'zh-CN'] as const) {
    expect(getDateTimeFormat(locale, numericOptions).format(new Date(1700000000000)))
      .toBe(new Date(1700000000000).toLocaleString(locale))
  }
})

function textDocument(text: string, textRuns?: unknown) {
  const doc = blank('Intl text validation')
  const layer = node('text')
  layer.text = text
  if (textRuns !== undefined) (layer as { textRuns?: unknown }).textRuns = textRuns
  doc.nodes[layer.id] = layer
  doc.pages[0].children = [layer.id]
  return doc
}

test('validateDocument accepts textRuns on grapheme boundaries and rejects non-boundary offsets', () => {
  for (const { name, text } of samples) {
    const boundaries = referenceBoundaries(text)
    const boundarySet = new Set(boundaries)
    for (let i = 0; i + 1 < boundaries.length; i++) {
      const run = { start: boundaries[i], end: boundaries[i + 1], fontSize: 16 }
      expect(() => validateDocument(textDocument(text, [run])), `${name} valid [${run.start},${run.end}]`).not.toThrow()
    }
    const invalidOffsets: number[] = [-1, 0.5, text.length + 1, text.length + 100]
    for (let offset = 1; offset < text.length; offset++) {
      if (!boundarySet.has(offset)) invalidOffsets.push(offset)
    }
    for (const offset of invalidOffsets) {
      expect(() => validateDocument(textDocument(text, [{ start: 0, end: offset, fontSize: 16 }])),
        `${name} reject end ${offset}`).toThrow(/文字样式区间必须位于完整字素边界/)
      expect(() => validateDocument(textDocument(text, [{ start: offset, end: text.length, fontSize: 16 }])),
        `${name} reject start ${offset}`).toThrow(/文字样式区间必须位于完整字素边界/)
    }
  }
  expect(() => validateDocument(textDocument('abc', [{ start: 0, end: 3, fontSize: 16 }]))).not.toThrow()
  expect(() => validateDocument(textDocument('abc', [{ start: 0, end: 4, fontSize: 16 }]))).toThrow(/完整字素边界/)
  expect(() => validateDocument(textDocument('abc', [{ start: 1, end: 2, fontSize: 16 }]))).not.toThrow()
  expect(() => validateDocument(textDocument('abc', [{ start: 2, end: 1, fontSize: 16 }]))).toThrow(/完整字素边界/)
  expect(() => validateDocument(textDocument('a\r\nb', [{ start: 1, end: 2, fontSize: 16 }]))).toThrow(/完整字素边界/)
  expect(() => validateDocument(textDocument('a\r\nb', [{ start: 0, end: 1, fontSize: 16 }, { start: 1, end: 3, fontSize: 16 }]))).not.toThrow()
  expect(() => validateDocument(textDocument('e\u0301x', [{ start: 0, end: 1, fontSize: 16 }]))).toThrow(/完整字素边界/)
  expect(() => validateDocument(textDocument('e\u0301x', [{ start: 0, end: 2, fontSize: 16 }]))).not.toThrow()
  expect(() => validateDocument(textDocument('', [{ start: 0, end: 1, fontSize: 16 }]))).toThrow(/完整字素边界/)
  expect(() => validateDocument(textDocument('', []))).not.toThrow()
})

test('validateDocument keeps text-case error priority over grapheme run validation', () => {
  const invalidCase = textDocument('e\u0301x', [{ start: 0, end: 1, textCase: 'invalid' }])
  invalidCase.schemaVersion = 42
  expect(() => validateDocument(invalidCase)).toThrow('文字大小写属性无效')
  const legacyCase = textDocument('e\u0301x', [{ start: 0, end: 1, textCase: 'upper' }])
  legacyCase.schemaVersion = 14
  expect(() => validateDocument(legacyCase)).toThrow('此设计功能需要设计文件版本 15')
})

test('SVG text import checks text-run offsets against shared grapheme boundaries', () => {
  const emoji = importSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><text x="4" y="24" font-size="16">a<tspan font-style="italic">😀</tspan>b</text></svg>',
  ).document
  const emojiText = Object.values(emoji.nodes).find(layer => layer.kind === 'text')!
  expect(emojiText.text).toBe('a😀b')
  expect(emojiText.textRuns).toEqual([
    { start: 0, end: 1 },
    { start: 1, end: 3, italic: true },
    { start: 3, end: 4 },
  ])
  const split = importSvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><text x="4" y="24" font-size="16"><tspan font-style="italic">e</tspan><tspan>\u0301x</tspan></text></svg>',
  ).document
  const splitText = Object.values(split.nodes).find(layer => layer.kind === 'text')!
  expect(splitText.text).toBe('e\u0301x')
  expect(splitText.textRuns).toBeUndefined()
})

test('sketch data run clamping snaps to cached grapheme boundaries including CRLF and combining marks', () => {
  const cases = [
    {
      initialText: 'abcdef',
      initialRuns: [{ start: 0, end: 2 }, { start: 2, end: 4 }, { start: 4, end: 6 }],
      nextText: 'a\r\nb',
      expected: [[0, 1], [1, 4]],
    },
    {
      initialText: 'abcdef',
      initialRuns: [{ start: 0, end: 1 }, { start: 1, end: 3 }, { start: 3, end: 6 }],
      nextText: 'e\u0301x',
      expected: [[0, 3]],
    },
    {
      initialText: 'e\u0301xyz',
      initialRuns: [{ start: 0, end: 3 }],
      nextText: 'ab',
      expected: [[0, 2]],
    },
  ]
  for (const item of cases) {
    const doc = blank('Intl clamp validation')
    const layer = node('text')
    layer.text = item.initialText
    layer.textRuns = item.initialRuns.map(run => ({ ...run, fontSize: 16 }))
    doc.nodes[layer.id] = layer
    doc.pages[0].children = [layer.id]
    const editor = new Editor(doc)
    try {
      const dataset = registerSketchDataset(editor, {
        id: 'intl-clamp-dataset',
        name: 'Intl clamp dataset',
        kind: 'text',
        items: [item.nextText],
      })
      populateSketchData(editor, { datasetId: dataset.id, targetIds: [layer.id], order: 'sequential', seed: 1 })
      const target = editor.state.doc.nodes[layer.id]
      expect(target.text).toBe(item.nextText)
      expect(target.textRuns?.map(run => [run.start, run.end])).toEqual(item.expected)
      expect(() => validateDocument(editor.state.doc)).not.toThrow()
    } finally {
      editor.dispose()
    }
  }
})

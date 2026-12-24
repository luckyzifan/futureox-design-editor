import { expect, test } from 'vitest'
import { adjacentGraphemeBoundary, adjacentWordBoundary, applyWholeTextStyle, clearWholeTextRunColor, graphemeBoundaries, inlineTextPreviewSchema, paragraphRangeAt, replaceText, replaceTextRange, replaceTextRanges, setWholeTextFontSize, styleTextRange, wordRangeAt } from './text'
import { MAX_TEXT_CODE_UNITS, node, validateDocument, blank, copyName, defaultTextStyle } from './model'
test('inline text previews raise required extended and italic schema without lowering authored versions', () => {
  const n = node('text')
  n.textRuns = [{ start: 0, end: 5, weight: 400 }]
  expect(inlineTextPreviewSchema(38, n)).toBe(38)
  expect(inlineTextPreviewSchema(10, n)).toBe(10)
  expect(inlineTextPreviewSchema(2, n)).toBe(2)
  for (const decoration of [{ color: '#113355' }, { link: 'https://example.com' }, { underline: true }, { strikethrough: true }]) {
    n.textRuns = [{ start: 0, end: 5, ...decoration }]
    expect(inlineTextPreviewSchema(2, n)).toBe(4)
    expect(inlineTextPreviewSchema(43, n)).toBe(43)
  }
  n.textRuns = []; n.textStyle = { ...defaultTextStyle(), align: 'justify' }
  expect(inlineTextPreviewSchema(2, n)).toBe(4)
  n.textRuns = [{ start: 0, end: 5, italic: true }]
  expect(inlineTextPreviewSchema(38, n)).toBe(38)
  expect(inlineTextPreviewSchema(10, n)).toBe(27)
  expect(inlineTextPreviewSchema(27, n)).toBe(27)
})
test('whole-layer line height and tracking edits clear per-run overrides', () => {
  const n = node('text')
  n.text = 'Hello'
  n.textStyle = defaultTextStyle()
  n.textRuns = [{ start: 0, end: 2, letterSpacing: 3, lineHeight: 2.5 }, { start: 2, end: 5, weight: 700 }]
  applyWholeTextStyle(n, { letterSpacing: 1 })
  expect(n.textRuns?.every(run => run.letterSpacing === undefined)).toBe(true)
  expect(n.textRuns?.[0].lineHeight).toBe(2.5)
  applyWholeTextStyle(n, { lineHeight: 1.8 })
  expect(n.textRuns?.every(run => run.lineHeight === undefined)).toBe(true)
  expect(n.textRuns?.[1].weight).toBe(700)
})
test('an explicit line height disables imported automatic metrics while other edits preserve them', () => {
  const n = node('text')
  n.textStyle = { ...defaultTextStyle(), lineHeightAuto: true }
  applyWholeTextStyle(n, { weight: 700 })
  expect(n.textStyle.lineHeightAuto).toBe(true)
  applyWholeTextStyle(n, { lineHeight: 1.35 })
  expect(n.textStyle.lineHeightAuto).toBe(false)
  applyWholeTextStyle(n, { lineHeight: 2 })
  applyWholeTextStyle(n, { lineHeight: 1.35 })
  expect(n.textStyle.lineHeightAuto).toBe(false)
  applyWholeTextStyle(n, { lineHeight: 1.35, lineHeightAuto: true })
  expect(n.textStyle.lineHeightAuto).toBe(true)
})
test('text replacement preserves surrounding runs and inherits inserted text style', () => {
  const n = node('text')
  n.text = 'abcdef'
  n.textRuns = [{ start: 1, end: 5, weight: 700 }]
  replaceText(n, 'abXYZef')
  // Adjacent pieces with identical style normalize into one run.
  expect(n.textRuns).toEqual([{ start: 1, end: 6, weight: 700 }])
  const d = blank()
  d.nodes[n.id] = n
  d.pages[0].children = [n.id]
  expect(validateDocument(d)).toBe(d)
})
test('combining input never leaves a style boundary inside a grapheme', () => {
  const n = node('text')
  n.text = 'ex'
  n.textRuns = [{ start: 0, end: 1, weight: 700 }]
  replaceText(n, 'e\u0301x')
  expect(n.textRuns).toEqual([{ start: 0, end: 2, weight: 700 }])
})
test('explicit replacement does not relocate deletion within repeated substrings', () => {
  const n = node('text'); n.text = 'aaaa'
  n.textRuns = [100, 200, 300, 400].map((weight, start) => ({ start, end: start + 1, weight }))
  replaceTextRange(n, 0, 1, '')
  expect(n.text).toBe('aaa')
  expect(n.textRuns).toEqual([200, 300, 400].map((weight, start) => ({ start, end: start + 1, weight })))
})
test('explicit insertion uses the right-hand style, layer defaults in gaps, and the preceding style only at EOF', () => {
  for (const [position, weight] of [[0, 100], [1, 200], [2, undefined], [3, 400], [4, 400]] as const) {
    const n = node('text'); n.text = 'abcd'
    n.textRuns = [{ start: 0, end: 1, weight: 100 }, { start: 1, end: 2, weight: 200 }, { start: 3, end: 4, weight: 400 }]
    replaceTextRange(n, position, position, 'XY')
    const effectiveWeight = (offset: number) => n.textRuns?.find(run => run.start <= offset && offset < run.end)?.weight
    expect(n.text).toBe('abcd'.slice(0, position) + 'XY' + 'abcd'.slice(position))
    expect(effectiveWeight(position)).toBe(weight)
    expect(effectiveWeight(position + 1)).toBe(weight)
    const d = blank(); d.nodes[n.id] = n; d.pages[0].children = [n.id]
    expect(validateDocument(d)).toBe(d)
  }
  const empty = node('text'); empty.text = ''; replaceTextRange(empty, 0, 0, '👩‍💻')
  expect(empty.text).toBe('👩‍💻'); expect(empty.textRuns).toBeUndefined()
})
test('explicit replacement preserves mixed outside attributes and is a true no-op for identical text', () => {
  const n = node('text'); n.text = 'abcdef'
  n.textRuns = [{ start: 0, end: 2, weight: 700, underline: true }, { start: 2, end: 4, weight: 300 }, { start: 4, end: 6, link: 'https://example.com' }]
  const before = structuredClone(n)
  replaceTextRange(n, 1, 5, 'bcde'); expect(n).toEqual(before)
  replaceTextRange(n, 1, 5, 'XY')
  expect(n.text).toBe('aXYf')
  expect(n.textRuns).toEqual([{ start: 0, end: 3, weight: 700, underline: true }, { start: 3, end: 4, link: 'https://example.com' }])
})
test('explicit replacement rejects grapheme splits, cross-edge joins and malformed or oversized text before mutating', () => {
  const cases: [string, number, number, string][] = [
    ['👩‍💻', 0, 2, 'x'], ['é', 0, 1, 'x'], ['😀', 1, 2, 'x'],
    ['ex', 1, 1, '\u0301'], ['👩💻', 2, 2, '\u200d'], ['🇦x🇧', 2, 3, ''],
    ['abc', 2, 1, 'x'], ['abc', 0, 4, 'x'], ['abc', .5, 1, 'x'],
    ['abc', 0, 0, '\ud800'], ['abc', 0, 0, '\udfff'], ['a'.repeat(MAX_TEXT_CODE_UNITS), 0, 0, 'a'],
  ]
  for (const [text, start, end, inserted] of cases) {
    const n = node('text'); n.text = text; const before = structuredClone(n)
    expect(() => replaceTextRange(n, start, end, inserted)).toThrow(); expect(n).toEqual(before)
  }
  const n = node('text'); n.text = 'é'; replaceTextRange(n, 0, 2, 'ó')
  expect(n.text).toBe('ó')
})
test('range edits use the dynamic text budget and shrinking over-limit text stays editable', () => {
  const oversized = node('text'); oversized.text = 'a'.repeat(MAX_TEXT_CODE_UNITS + 2)
  replaceTextRange(oversized, 0, 1, '')
  expect(oversized.text).toHaveLength(MAX_TEXT_CODE_UNITS + 1)
  const before = structuredClone(oversized)
  expect(() => replaceTextRange(oversized, 0, 0, 'a'))
    .toThrow(`文字不能超过 ${MAX_TEXT_CODE_UNITS} 个 UTF-16 单元`)
  expect(oversized).toEqual(before)
  const batched = node('text'); batched.text = 'abcdef'; batched.textRuns = [{ start: 0, end: 2, weight: 700 }, { start: 2, end: 6, weight: 400 }]
  replaceTextRanges(batched, [[0, 2], [4, 6]], 'XY')
  expect(batched.text).toBe('XYcdXY')
  expect(batched.textRuns).toEqual([{ start: 0, end: 2, weight: 700 }, { start: 2, end: 6, weight: 400 }])
  const richer = node('text'); richer.text = 'one two one'
  richer.textRuns = [{ start: 0, end: 3, weight: 700 }, { start: 4, end: 7, weight: 400 }, { start: 8, end: 11, weight: 700 }]
  replaceTextRanges(richer, [[0, 3], [8, 11]], 'X')
  expect(richer.text).toBe('X two X')
  expect(richer.textRuns).toEqual([{ start: 0, end: 1, weight: 700 }, { start: 2, end: 5, weight: 400 }, { start: 6, end: 7, weight: 700 }])
  const mixed = node('text'); mixed.text = 'abcdef'
  mixed.textRuns = [{ start: 0, end: 2, weight: 700 }, { start: 2, end: 6, weight: 400 }]
  const beforeMixed = structuredClone(mixed)
  replaceTextRanges(mixed, [[1, 5]], 'bcde')
  expect(mixed).toEqual(beforeMixed)
})
test('copy names retain complete Unicode scalars and invalid UTF-16 cannot be saved', () => {
  const title = copyName('😀'.repeat(100), ' 副本')
  expect(title.length).toBeLessThanOrEqual(200)
  expect(validateDocument(blank(title)).name).toBe(title)
  expect(() => validateDocument({ ...blank(), name: '\ud800' })).toThrow()
})

test('whole-layer font and size changes retain unrelated range formatting', () => {
  const n = node('text')
  n.text = 'abcdef'
  n.textStyle = { ...defaultTextStyle(), fontId: 'old-font', weight: 400 }
  n.textRuns = [
    { start: 0, end: 3, fontId: 'default', fontSize: 40, weight: 700, color: '#ff0000', underline: true },
    { start: 3, end: 6, fontId: 'old-font', fontSize: 32, weight: 500, link: 'https://example.com', strikethrough: true },
  ]
  const originalRuns = structuredClone(n.textRuns)
  applyWholeTextStyle(n, { align: 'center' })
  expect(n.textRuns).toEqual(originalRuns)
  applyWholeTextStyle(n, { fontId: 'new-font' })
  expect(n.textStyle.fontId).toBe('new-font')
  expect(n.textRuns).toEqual(originalRuns.map(({ fontId: _fontId, ...run }) => run))
  setWholeTextFontSize(n, 64)
  expect(n.fontSize).toBe(64)
  expect(n.textRuns).toEqual(originalRuns.map(({ fontId: _fontId, fontSize: _fontSize, ...run }) => run))
  applyWholeTextStyle(n, { weight: 600 })
  expect(n.textRuns).toEqual([
    { start: 0, end: 3, color: '#ff0000', underline: true },
    { start: 3, end: 6, link: 'https://example.com', strikethrough: true },
  ])
  styleTextRange(n, 1, 2, { fontSize: 20, fontId: 'range-font' })
  expect(n.textRuns?.find(run => run.start === 1 && run.end === 2)).toMatchObject({ fontSize: 20, fontId: 'range-font', color: '#ff0000', underline: true })
  expect(n.fontSize).toBe(64)
  expect(n.textStyle.fontId).toBe('new-font')
})

test('whole-text formatting leaves non-text layers unchanged', () => {
  const n = node('rectangle'), before = structuredClone(n)
  applyWholeTextStyle(n, { fontId: 'font', weight: 700 })
  setWholeTextFontSize(n, 80)
  clearWholeTextRunColor(n)
  expect(n).toEqual(before)
})

test('whole-layer fill editing removes only ranged color overrides', () => {
  const n = node('text')
  n.text = 'abc'
  n.textRuns = [{ start: 0, end: 3, fontId: 'default', fontSize: 40, weight: 700, color: '#ffffff', underline: true, link: 'https://example.com' }]
  clearWholeTextRunColor(n)
  expect(n.textRuns).toEqual([{ start: 0, end: 3, fontId: 'default', fontSize: 40, weight: 700, underline: true, link: 'https://example.com' }])
})

test('adjacent grapheme steps match the neighbouring boundaries for surrogate pairs and combining marks', () => {
  const samples = ['', 'abc', 'a😀b', 'e\u0301x', '🇨🇳🇺🇸', '\r\n中']
  for (const text of samples) {
    const boundaries = graphemeBoundaries(text)
    for (const [i, at] of boundaries.entries()) {
      expect(boundaries).toContain(at)
      expect(adjacentGraphemeBoundary(text, at, -1)).toBe(boundaries[Math.max(0, i - 1)])
      expect(adjacentGraphemeBoundary(text, at, 1)).toBe(boundaries[Math.min(boundaries.length - 1, i + 1)])
    }
  }
})
test('printable ASCII grapheme steps clamp malformed offsets exactly like the segmenter', () => {
  const text = 'abc'
  expect(adjacentGraphemeBoundary('', 0, 1)).toBe(0)
  expect(adjacentGraphemeBoundary('', 0, -1)).toBe(0)
  expect(adjacentGraphemeBoundary(text, 0, 1)).toBe(1)
  expect(adjacentGraphemeBoundary(text, 0, -1)).toBe(0)
  expect(adjacentGraphemeBoundary(text, 3, 1)).toBe(3)
  expect(adjacentGraphemeBoundary(text, 3, -1)).toBe(2)
  for (const index of [-1, 0.5, 1.5, 4, NaN, Infinity]) {
    expect(adjacentGraphemeBoundary(text, index, 1), `forward ${index}`).toBe(0)
    expect(adjacentGraphemeBoundary(text, index, -1), `backward ${index}`).toBe(0)
  }
})
test('double-click words follow the platform word segmenter and stay inside graphemes', () => {
  expect(wordRangeAt('Hello text', 1)).toEqual([0, 5])
  expect(wordRangeAt('Hello text', 5)).toEqual([5, 6])
  expect(wordRangeAt('Hello text', 6)).toEqual([6, 10])
  expect(wordRangeAt('Hello text', 10)).toEqual([6, 10])
  expect(wordRangeAt('a😀b', 1)).toEqual([1, 3])
  expect(wordRangeAt('a😀b', 2)).toEqual([1, 3])
  expect(wordRangeAt('one, two', 3)).toEqual([3, 4])
  expect(wordRangeAt('', 0)).toBeNull()
  expect(wordRangeAt('   ', 1)).toEqual([1, 2])
  // Every returned range is a grapheme boundary pair.
  for (const text of ['Hello text', 'a😀b', '中文 文字', 'one\ttwo']) {
    for (const at of graphemeBoundaries(text)) {
      const range = wordRangeAt(text, at)
      if (!range) continue
      expect(graphemeBoundaries(text)).toContain(range[0])
      expect(graphemeBoundaries(text)).toContain(range[1])
    }
  }
})

test('triple-click paragraphs split on newlines and exclude the break', () => {
  const text = 'One line\nTwo wrapped\nlines\nThree'
  expect(paragraphRangeAt(text, 2)).toEqual([0, 8])
  expect(paragraphRangeAt(text, 8)).toEqual([0, 8])
  expect(paragraphRangeAt(text, 10)).toEqual([9, 20])
  expect(paragraphRangeAt(text, 20)).toEqual([9, 20])
  expect(paragraphRangeAt(text, 26)).toEqual([21, 26])
  expect(paragraphRangeAt(text, 27)).toEqual([27, 32])
  expect(paragraphRangeAt(text, text.length)).toEqual([27, 32])
  expect(paragraphRangeAt('', 0)).toEqual([0, 0])
  expect(paragraphRangeAt('a\r\nb', 1)).toEqual([0, 1])
  expect(paragraphRangeAt('a\r\nb', 3)).toEqual([3, 4])
})

test('Option word navigation skips punctuation and stops on word edges', () => {
  const text = 'First line\nSecond line'
  expect(adjacentWordBoundary(text, 0, 1)).toBe(5)
  expect(adjacentWordBoundary(text, 2, 1)).toBe(5)
  expect(adjacentWordBoundary(text, 5, 1)).toBe(10)
  expect(adjacentWordBoundary(text, 5, -1)).toBe(0)
  expect(adjacentWordBoundary(text, 7, -1)).toBe(6)
  expect(adjacentWordBoundary(text, 10, 1)).toBe(17)
  expect(adjacentWordBoundary(text, text.length, 1)).toBe(text.length)
  expect(adjacentWordBoundary(text, 0, -1)).toBe(0)
  expect(adjacentWordBoundary('one,  two', 5, 1)).toBe(9)
  expect(adjacentWordBoundary('one,  two', 5, -1)).toBe(0)
})

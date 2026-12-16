// Reproducible local benchmark for shared Intl text helpers and text-run validation.
// Run with: bun scripts/benchmark-intl-text.ts
import { performance } from 'node:perf_hooks'
import { getGraphemeSegmenter, graphemeBoundaries, graphemeBoundarySet, isPrintableAscii } from '../src/intl-text'
import { blank, node, validateDocument } from '../src/model'

type Run = { start: number; end: number; fontSize: number }
const runCount = 4
const nodeCount = 1000
const textLength = 512
const asciiBase = 'The quick brown fox jumps over the lazy dog. 0123456789!'
const asciiText = asciiBase.repeat(Math.ceil(textLength / asciiBase.length)).slice(0, textLength)
const mixedText = ('a\r\nb e\u0301 中文 👩‍💻 🇨🇳 ').repeat(32).slice(0, textLength)

function makeDoc() {
  const doc = blank('intl-text benchmark')
  doc.pages[0].children = []
  for (let i = 0; i < nodeCount; i++) {
    const layer = node('text', i % 100, Math.floor(i / 100) * 20, 800, 40)
    layer.name = `text-${i}`
    layer.text = asciiText
    const chunk = Math.floor(textLength / runCount)
    layer.textRuns = Array.from({ length: runCount }, (_, index) => ({
      start: index * chunk,
      end: index === runCount - 1 ? textLength : (index + 1) * chunk,
      fontSize: 16 + index,
    }))
    doc.nodes[layer.id] = layer
    doc.pages[0].children.push(layer.id)
  }
  return doc
}

const doc = makeDoc()
const texts = Object.values(doc.nodes).map(layer => layer.text)
const runsList = Object.values(doc.nodes).map(layer => layer.textRuns as Run[])

function oldSegmentBoundarySet(text: string): Set<number> {
  const boundaries = new Set<number>([0, text.length])
  const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' })
  for (const part of segmenter.segment(text)) boundaries.add(part.index)
  return boundaries
}

function oldValidateTextBatch(batchTexts: string[], batchRuns: Run[][]): number {
  let segmenter: Intl.Segmenter | undefined
  let accepted = 0
  for (let n = 0; n < batchTexts.length; n++) {
    const text = batchTexts[n]
    const runs = batchRuns[n]
    const boundaries = new Set<number>([0, text.length])
    if (runs.length) {
      segmenter ??= new Intl.Segmenter('und', { granularity: 'grapheme' })
      for (const part of segmenter.segment(text)) boundaries.add(part.index)
    }
    let end = 0
    for (const run of runs) {
      if (!boundaries.has(run.start) || !boundaries.has(run.end) || run.start < end || run.start >= run.end)
        throw new Error('invalid text run')
      end = run.end
    }
    accepted++
  }
  return accepted
}

function newValidateTextBatch(batchTexts: string[], batchRuns: Run[][]): number {
  let accepted = 0
  for (let n = 0; n < batchTexts.length; n++) {
    const text = batchTexts[n]
    const runs = batchRuns[n]
    const textLen = text.length
    const asciiBoundaries = runs.length > 0 && isPrintableAscii(text)
    const boundaries = runs.length > 0 && !asciiBoundaries ? graphemeBoundarySet(text) : undefined
    const onBoundary = (offset: number) => asciiBoundaries
      ? Number.isInteger(offset) && offset >= 0 && offset <= textLen
      : boundaries !== undefined && boundaries.has(offset)
    let end = 0
    for (const run of runs) {
      if (!onBoundary(run.start) || !onBoundary(run.end) || run.start < end || run.start >= run.end)
        throw new Error('invalid text run')
      end = run.end
    }
    accepted++
  }
  return accepted
}

function oldIntlSegment1000(text: string): number {
  let acc = 0
  for (let i = 0; i < 1000; i++) {
    const segmenter = new Intl.Segmenter('und', { granularity: 'grapheme' })
    for (const part of segmenter.segment(text)) acc += part.index
  }
  return acc
}

function cachedIntlSegment1000(text: string): number {
  let acc = 0
  const segmenter = getGraphemeSegmenter()
  for (let i = 0; i < 1000; i++) {
    for (const part of segmenter.segment(text)) acc += part.index
  }
  return acc
}

function oldBoundarySet1000(text: string): number {
  let acc = 0
  for (let i = 0; i < 1000; i++) acc += oldSegmentBoundarySet(text).size
  return acc
}

function newBoundarySet1000(text: string): number {
  let acc = 0
  for (let i = 0; i < 1000; i++) acc += graphemeBoundarySet(text).size
  return acc
}

function newBoundaryArray1000(text: string): number {
  let acc = 0
  for (let i = 0; i < 1000; i++) acc += graphemeBoundaries(text).length
  return acc
}

const gc = (globalThis as { Bun?: { gc(force?: boolean): void } }).Bun?.gc
let sink = 0
function measure(fn: () => number, samples = 7) {
  for (let i = 0; i < 2; i++) sink += fn()
  const times: number[] = []
  for (let i = 0; i < samples; i++) {
    gc?.(true)
    const start = performance.now()
    sink += fn()
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  const pick = (value: number) => +value.toFixed(3)
  return { medianMs: pick(times[Math.floor(times.length / 2)]), minMs: pick(times[0]), maxMs: pick(times[times.length - 1]) }
}

const results = {
  fixture: { nodeCount, textLength: asciiText.length, runCount, calls: 1000 },
  validateDocument: measure(() => (validateDocument(doc), 1)),
  oldValidateTextBatch: measure(() => oldValidateTextBatch(texts, runsList)),
  newValidateTextBatch: measure(() => newValidateTextBatch(texts, runsList)),
  intl1000Calls: {
    asciiNewSegmenterPerCall: measure(() => oldIntlSegment1000(asciiText)),
    asciiCachedSegmenter: measure(() => cachedIntlSegment1000(asciiText)),
    asciiOldBoundarySet: measure(() => oldBoundarySet1000(asciiText)),
    asciiNewBoundarySet: measure(() => newBoundarySet1000(asciiText)),
    asciiNewBoundaryArray: measure(() => newBoundaryArray1000(asciiText)),
    mixedNewSegmenterPerCall: measure(() => oldIntlSegment1000(mixedText)),
    mixedCachedSegmenter: measure(() => cachedIntlSegment1000(mixedText)),
    mixedOldBoundarySet: measure(() => oldBoundarySet1000(mixedText)),
    mixedNewBoundarySet: measure(() => newBoundarySet1000(mixedText)),
  },
}
if (sink === -1) console.error('unreachable')
console.log(JSON.stringify(results, null, 2))

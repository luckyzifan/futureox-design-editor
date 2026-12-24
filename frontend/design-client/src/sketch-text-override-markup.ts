import type { TextRun } from './model'

/** Result of Sketch's Markdown-like text-override syntax. */
export type ParsedSketchTextOverrideMarkup = {
  /** Plain displayed text with markup markers removed. */
  text: string
  /** Local bold/italic/underline runs using UTF-16 offsets. */
  runs: TextRun[]
}

type MarkupStyle = { bold: boolean; italic: boolean; underline: boolean }
type MarkupSegment = { text: string; style: MarkupStyle }

const markupChars = new Set(['*', '_', '[', ']', '\\'])
const whitespace = /\s/u
const alphanumeric = /[\p{L}\p{N}]/u

function isMarkupChar(char: string | undefined): boolean {
  return char !== undefined && markupChars.has(char)
}

function isSpace(char: string | undefined): boolean {
  return char !== undefined && whitespace.test(char)
}

function isAlnum(char: string | undefined): boolean {
  return char !== undefined && alphanumeric.test(char)
}

/** Parse Sketch's `*bold*` / `**bold**`, `_italic_` / `__italic__` and
 * `[underline]` markers from a component text override. Unmatched markers and
 * ordinary punctuation stay literal; a backslash escapes a marker character.
 * Results use UTF-16 offsets to match DesignDocument/TextRun storage. */
export function parseSketchTextOverrideMarkup(input: string): ParsedSketchTextOverrideMarkup {
  if (!input) return { text: '', runs: [] }
  const length = input.length
  // Mark characters escaped by an unconsumed backslash. Scanning in pairs keeps
  // `\\*` as a literal backslash followed by an active `*` marker.
  const escaped = new Uint8Array(length)
  for (let i = 0; i < length;) {
    if (input[i] === '\\' && i + 1 < length && isMarkupChar(input[i + 1])) {
      escaped[i + 1] = 1
      i += 2
    } else i++
  }
  const nextStar = new Int32Array(length + 1).fill(length)
  const nextUnder = new Int32Array(length + 1).fill(length)
  const nextOpen = new Int32Array(length + 1).fill(length)
  const nextClose = new Int32Array(length + 1).fill(length)
  const nextDoubleStar = new Int32Array(length + 1).fill(length)
  const nextDoubleUnder = new Int32Array(length + 1).fill(length)
  for (let i = length - 1; i >= 0; i--) {
    nextStar[i] = !escaped[i] && input[i] === '*' ? i : nextStar[i + 1]
    nextUnder[i] = !escaped[i] && input[i] === '_' ? i : nextUnder[i + 1]
    nextOpen[i] = !escaped[i] && input[i] === '[' ? i : nextOpen[i + 1]
    nextClose[i] = !escaped[i] && input[i] === ']' ? i : nextClose[i + 1]
    nextDoubleStar[i] = !escaped[i] && input[i] === '*' && !escaped[i + 1] && input[i + 1] === '*'
      ? i : nextDoubleStar[i + 1]
    nextDoubleUnder[i] = !escaped[i] && input[i] === '_' && !escaped[i + 1] && input[i + 1] === '_'
      ? i : nextDoubleUnder[i + 1]
  }

  const segments: MarkupSegment[] = []
  const emit = (value: string, style: MarkupStyle) => {
    if (!value) return
    const previous = segments[segments.length - 1]
    if (previous && previous.style.bold === style.bold && previous.style.italic === style.italic &&
        previous.style.underline === style.underline) {
      previous.text += value
    } else {
      segments.push({ text: value, style: { ...style } })
    }
  }
  const canOpen = (marker: number, tokenLength: number, end: number): boolean => {
    const contentStart = marker + tokenLength
    if (contentStart >= end || isSpace(input[contentStart])) return false
    const before = marker > 0 ? input[marker - 1] : undefined
    return !(isAlnum(before) && isAlnum(input[contentStart]))
  }
  const canClose = (contentStart: number, marker: number, tokenLength: number, end: number): boolean => {
    if (marker <= contentStart) return false
    const before = input[marker - 1]
    if (isSpace(before)) return false
    const after = marker + tokenLength < end ? input[marker + tokenLength] : undefined
    return !(isAlnum(before) && isAlnum(after))
  }
  const findClose = (
    char: '*' | '_',
    tokenLength: 1 | 2,
    contentStart: number,
    end: number,
  ): number => {
    const table = tokenLength === 2
      ? (char === '*' ? nextDoubleStar : nextDoubleUnder)
      : (char === '*' ? nextStar : nextUnder)
    for (let marker = table[contentStart]; marker < end; marker = table[marker + 1]) {
      if (canClose(contentStart, marker, tokenLength, end)) return marker
    }
    return -1
  }

  const parseRange = (start: number, end: number, style: MarkupStyle, depth: number): void => {
    for (let i = start; i < end;) {
      const char = input[i]
      if (char === '\\' && i + 1 < end && isMarkupChar(input[i + 1]) && escaped[i + 1]) {
        emit(input[i + 1], style)
        i += 2
        continue
      }
      if ((char === '*' || char === '_') && !escaped[i] && depth < 32) {
        const double = i + 1 < end && input[i + 1] === char && !escaped[i + 1]
        let matched = false
        for (const tokenLength of double ? [2, 1] as const : [1] as const) {
          if (!canOpen(i, tokenLength, end)) continue
          const contentStart = i + tokenLength
          const close = findClose(char, tokenLength, contentStart, end)
          if (close < 0) continue
          const nextStyle = { ...style }
          if (char === '*') nextStyle.bold = true
          else nextStyle.italic = true
          parseRange(contentStart, close, nextStyle, depth + 1)
          i = close + tokenLength
          matched = true
          break
        }
        if (matched) continue
        emit(char, style)
        i++
        continue
      }
      if (char === '[' && !escaped[i] && depth < 32 && canOpen(i, 1, end)) {
        const contentStart = i + 1
        let close = nextClose[contentStart]
        while (close < end && !canClose(contentStart, close, 1, end)) close = nextClose[close + 1]
        if (close < end) {
          parseRange(contentStart, close, { ...style, underline: true }, depth + 1)
          i = close + 1
          continue
        }
      }
      emit(char, style)
      i++
    }
  }
  parseRange(0, length, { bold: false, italic: false, underline: false }, 0)

  let text = ''
  const runs: TextRun[] = []
  let offset = 0
  for (const segment of segments) {
    const start = offset
    text += segment.text
    offset += segment.text.length
    if (!segment.style.bold && !segment.style.italic && !segment.style.underline) continue
    const previous = runs[runs.length - 1]
    if (previous && previous.end === start && previous.weight === (segment.style.bold ? 700 : undefined) &&
        previous.italic === (segment.style.italic ? true : undefined) &&
        previous.underline === (segment.style.underline ? true : undefined)) {
      previous.end = offset
      continue
    }
    const run: TextRun = { start, end: offset }
    if (segment.style.bold) run.weight = 700
    if (segment.style.italic) run.italic = true
    if (segment.style.underline) run.underline = true
    runs.push(run)
  }
  return { text, runs }
}

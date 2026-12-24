import type { DesignNode, TextCase, TextRun } from './model'

/** Keep generated snippets bounded the same way HTML/CSS export bounds text runs. */
export const MAX_CODEGEN_TEXT_RUNS = 128

export type CodegenTextSegment = {
  index: number
  start: number
  end: number
  text: string
  run: Partial<TextRun>
}

/** Split a text node into runs using the same interval merging semantics as
 * the HTML/CSS exporter: later runs override earlier overlapping runs. */
export function resolveCodegenTextRuns(node: DesignNode): CodegenTextSegment[] | undefined {
  const runs = node.textRuns
  if (!runs?.length || runs.length > MAX_CODEGEN_TEXT_RUNS) return undefined
  const text = node.text
  const valid = runs
    .filter(run => !!run && run.end > run.start && run.start >= 0 && run.end <= text.length)
    .sort((left, right) => left.start - right.start)
  if (!valid.length) return undefined
  const cuts = [...new Set([0, text.length, ...valid.flatMap(run => [run.start, run.end])])].sort((a, b) => a - b)
  const segments: CodegenTextSegment[] = []
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const start = cuts[index]
    const end = cuts[index + 1]
    if (end <= start) continue
    const run = Object.assign({}, ...valid.filter(item => item.start <= start && item.end >= end)) as Partial<TextRun>
    segments.push({ index, start, end, text: text.slice(start, end), run })
  }
  return segments.length ? segments : undefined
}

/** Strict, class-safe color check before interpolating a run color into an
 * arbitrary value or inline style. Unrecognized colors are omitted instead of
 * leaking whitespace or bracket characters into generated code. */
export function isSafeCodegenColor(value: string): boolean {
  const trimmed = value.trim()
  return /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed) ||
    /^(?:rgb|rgba|hsl|hsla)\(\s*[-+\d.eE%,/\s]+\)$/i.test(trimmed) ||
    /^color\(\s*(?:srgb|display-p3)\s+[-+\d.eE%./\s]+\)$/i.test(trimmed) ||
    /^var\(--[A-Za-z_0-9-]+\)$/.test(trimmed) ||
    /^[a-zA-Z]+$/.test(trimmed)
}

export function applyTextCaseLiteral(text: string, textCase: TextCase | undefined): string {
  if (textCase === 'upper') return text.toUpperCase()
  if (textCase === 'lower') return text.toLowerCase()
  if (textCase === 'title') return text.replace(/\b([a-z])/g, letter => letter.toUpperCase())
  return text
}

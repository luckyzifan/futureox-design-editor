import { MAX_TEXT_CODE_UNITS, defaultTextStyle, type DesignDocument, type DesignNode, type TextCase, type TextRun, type TextStyle } from './model'
import { remapSourceFontRuns, type FontSourceRecord } from './font-matching'
import {
  getGraphemeSegmenter,
  getWordSegmenter,
  graphemeBoundaries,
  graphemeBoundarySet,
  isPrintableAscii,
} from './intl-text'

export { graphemeBoundaries }

/** Match the kernel's extended text authoring admission in a temporary draft.
 * Never lower the authored document schema, including when editing newer fields. */
export function inlineTextPreviewSchema(
  version: DesignDocument['schemaVersion'],
  node: DesignNode,
): DesignDocument['schemaVersion'] {
  const extended = node.textRuns?.some(run => run.color !== undefined || run.link !== undefined || run.underline || run.strikethrough) ||
    node.textStyle?.paragraphSpacing || node.textStyle?.paragraphIndent || node.textStyle?.align === 'justify'
  return Math.max(version, extended ? 4 : version, node.textRuns?.some(run => run.italic) ? 27 : version) as DesignDocument['schemaVersion']
}

/** The layer tree title follows an auto-named text layer's first non-empty line. */
export function textLayerTitle(text: string) {
  return text.split(/\r?\n/, 1)[0].trim()
}

export function updateTextLayerTitle(node: DesignNode, value: string, previous = node.text) {
  if (previous === value) return
  const placeholder = (node.name === '文字' || node.name === 'Text') && (!previous || previous === '双击编辑文字')
  if (placeholder || node.name === textLayerTitle(previous)) {
    const title = textLayerTitle(value)
    node.name = title || (node.name === 'Text' ? 'Text' : '文字')
  }
}

/** Run fields that also own a baseline style value. A whole-text range edit
 * normalizes them exactly like an inspector edit (#4729); the run-only fields
 * (color, underline, strikethrough, link, fontSize) and the run-carried font
 * choice stay in the runs. */
const baselineRunPatchKeys = ['weight', 'italic', 'letterSpacing', 'lineHeight', 'textCase', 'features', 'variations'] as const
export function baselineTextStylePatch(patch: Partial<TextRun>): Partial<TextStyle> {
  const style: Partial<TextStyle> = {}
  for (const key of baselineRunPatchKeys) {
    if (patch[key] !== undefined) (style as Record<string, unknown>)[key] = patch[key]
  }
  return style
}

/** Inspector formatting applies to the entire layer; range formatting stays in styleTextRange. */
export function applyWholeTextStyle(node: DesignNode, patch: Partial<TextStyle>) {
  if (node.kind !== 'text') return
  // Keep the existing Immer draft object. A new object made by spreading it
  // can contain nested draft arrays, which structuredClone in component
  // override capture cannot clone. Fill only absent defaults, then mutate.
  node.textStyle ??= defaultTextStyle()
  const missing = Object.fromEntries(Object.entries(defaultTextStyle()).filter(([key]) => !Object.hasOwn(node.textStyle!, key)))
  Object.assign(node.textStyle, missing, patch)
  if ('wrapStyle' in patch && patch.wrapStyle === undefined) delete node.textStyle.wrapStyle
  if ('truncation' in patch && patch.truncation === undefined) delete node.textStyle.truncation
  if ('maxLines' in patch && patch.maxLines === undefined) delete node.textStyle.maxLines
  for (const key of ['list', 'listLevel', 'listStartOffset', 'isFirstLineOfList', 'checklistChecked', 'listStart', 'listPrefix', 'listSuffix', 'listBullet', 'listNumberStyle'] as const) {
    if (Object.hasOwn(patch, key) && patch[key] === undefined) delete node.textStyle[key]
  }
  if (Object.hasOwn(patch, 'list')) {
    const nextList = patch.list
    if (nextList === undefined) {
      delete node.textStyle.list
      delete node.textStyle.listLevel
      delete node.textStyle.isFirstLineOfList
    }
    if (nextList !== 'ordered') {
      delete node.textStyle.listStart
      delete node.textStyle.listNumberStyle
      delete node.textStyle.listStartOffset
    }
    if (nextList !== 'bullet') {
      delete node.textStyle.listBullet
    }
    if (nextList !== 'bullet' && nextList !== 'ordered') {
      delete node.textStyle.listPrefix
      delete node.textStyle.listSuffix
    }
    if (nextList !== 'checklist') {
      delete node.textStyle.checklistChecked
    }
  }
  if (patch.lineHeight !== undefined && patch.lineHeightAuto === undefined) node.textStyle.lineHeightAuto = false
  if (patch.lineHeightAuto || (patch.lineHeight !== undefined && !Object.hasOwn(patch, 'lineHeightPixels'))) {
    delete node.textStyle.lineHeightPixels
  }
  const editsList = Object.hasOwn(patch, 'list')
  for (const run of node.textRuns || []) {
    if (Object.hasOwn(patch, 'features')) delete run.features
    if (patch.fontId !== undefined || patch.variations !== undefined) delete run.variations
    if (patch.fontId !== undefined) delete run.fontId
    if (patch.weight !== undefined) delete run.weight
    if (patch.italic !== undefined) delete run.italic
    if (patch.textCase !== undefined) delete run.textCase
    if (patch.letterSpacing !== undefined) delete run.letterSpacing
    if (patch.lineHeightAuto !== undefined || patch.lineHeight !== undefined || patch.lineHeightPixels !== undefined) delete run.lineHeight
    if (run.paragraph) {
      if (patch.align !== undefined) run.paragraph.align = patch.align
      if (patch.paragraphSpacing !== undefined) run.paragraph.spacing = patch.paragraphSpacing
      if (patch.paragraphIndent !== undefined) run.paragraph.indent = patch.paragraphIndent
      if (editsList) {
        delete run.paragraph.list
        delete run.paragraph.listLevel
        delete run.paragraph.listStartOffset
        delete run.paragraph.isFirstLineOfList
        delete run.paragraph.checklistChecked
      }
      if (Object.hasOwn(patch, 'listStartOffset')) delete run.paragraph.listStartOffset
      if (Object.hasOwn(patch, 'isFirstLineOfList')) delete run.paragraph.isFirstLineOfList
      if (Object.hasOwn(patch, 'checklistChecked')) delete run.paragraph.checklistChecked
      if (patch.lineHeightAuto) run.paragraph.minimumLineHeight = run.paragraph.maximumLineHeight = 0
      else if (patch.lineHeight !== undefined) {
        run.paragraph.minimumLineHeight = run.paragraph.maximumLineHeight =
          patch.lineHeightPixels ?? patch.lineHeight * (run.fontSize ?? node.fontSize)
      }
    }
  }
}

export function wholeTextCase(node: DesignNode): TextCase | 'mixed' {
  const base = node.textStyle?.textCase ?? 'original'
  const cases = new Set<TextCase>()
  let end = 0
  for (const run of node.textRuns ?? []) {
    if (run.start > end) cases.add(base)
    cases.add(run.textCase ?? base)
    end = run.end
  }
  if (end < node.text.length || !cases.size) cases.add(base)
  return cases.size === 1 ? cases.values().next().value! : 'mixed'
}

/** Distinct effective values across the whole text: each character's run
 * override, and the layer value in the gaps and the trailing remainder,
 * exactly like wholeTextCase (#4729). */
export function wholeTextRunValues<T>(node: DesignNode, pick: (run: TextRun | undefined) => T): T[] {
  const values = new Set<T>()
  const runs = node.textRuns ?? []
  let covered = 0
  for (const run of runs) {
    if (run.start > covered) values.add(pick(undefined))
    values.add(pick(run))
    covered = run.end
  }
  if (!runs.length || covered < node.text.length) values.add(pick(undefined))
  return [...values]
}

export function setWholeTextFontSize(node: DesignNode, size: number) {
  if (node.kind !== 'text') return
  const previousSize = node.fontSize
  const scaleParagraph = node.textStyle?.lineHeightPixels === undefined && previousSize > 0 && Number.isFinite(size) && size > 0
  node.fontSize = size
  for (const run of node.textRuns || []) {
    const runPrevSize = run.fontSize ?? previousSize
    if (scaleParagraph && run.paragraph && runPrevSize > 0) {
      const ratio = size / runPrevSize
      if (run.paragraph.minimumLineHeight > 0) {
        run.paragraph.minimumLineHeight = Math.min(10000, Math.max(0, Number((run.paragraph.minimumLineHeight * ratio).toFixed(2))))
      }
      if (run.paragraph.maximumLineHeight > 0) {
        run.paragraph.maximumLineHeight = Math.min(10000, Math.max(run.paragraph.minimumLineHeight, Number((run.paragraph.maximumLineHeight * ratio).toFixed(2))))
      }
    }
    delete run.fontSize
  }
}

/** Layer fill edits replace range colors while preserving every other run attribute. */
export function clearWholeTextRunColor(node: DesignNode) {
  if (node.kind !== 'text') return
  for (const run of node.textRuns || []) delete run.color
  if (node.bindings) {
    for (const key of Object.keys(node.bindings)) {
      if (/^textRuns\.\d+\.color$/.test(key)) delete node.bindings[key]
    }
    if (!Object.keys(node.bindings).length) delete node.bindings
  }
}

/** Apply a typography edit to a live rich-text subrange while preserving every
 * run attribute outside the selection. A full-range edit keeps the whole-layer
 * normalization contract used by Inspector controls. */
export function applyTextStyleToRange(
  node: DesignNode,
  start: number,
  end: number,
  patch: Partial<TextStyle> & Partial<Pick<TextRun, 'color' | 'fontSize' | 'underline' | 'strikethrough' | 'baselineOffset'>>,
  source?: FontSourceRecord,
) {
  if (node.kind !== 'text') return undefined
  if (node.text.length === 0 || (start <= 0 && end >= node.text.length)) {
    const runOnly = ['color', 'fontSize', 'underline', 'strikethrough', 'baselineOffset'] as const
    const stylePatch: Record<string, unknown> = { ...(patch as Record<string, unknown>) }
    for (const key of runOnly) delete stylePatch[key]
    if (Object.keys(stylePatch).length) applyWholeTextStyle(node, stylePatch as Partial<TextStyle>)
    if (Object.hasOwn(patch, 'fontSize') && typeof patch.fontSize === 'number' && Number.isFinite(patch.fontSize)) {
      setWholeTextFontSize(node, patch.fontSize)
    }
    let fonts: FontSourceRecord | undefined
    if (node.text.length > 0) {
      const hasColor = Object.hasOwn(patch, 'color')
      const hasUnderline = Object.hasOwn(patch, 'underline')
      const hasStrikethrough = Object.hasOwn(patch, 'strikethrough')
      if (hasColor && patch.color === undefined) clearWholeTextRunColor(node)
      const runPatch: Partial<Omit<TextRun, 'start' | 'end'>> = {}
      if (hasColor && patch.color !== undefined) runPatch.color = patch.color
      if (hasUnderline && patch.underline !== undefined) runPatch.underline = patch.underline
      if (hasStrikethrough && patch.strikethrough !== undefined) runPatch.strikethrough = patch.strikethrough
      if (Object.keys(runPatch).length) {
        fonts = styleTextRange(node, 0, node.text.length, runPatch, source)
      }
      if ((hasUnderline && patch.underline === undefined) || (hasStrikethrough && patch.strikethrough === undefined)) {
        for (const run of node.textRuns || []) {
          if (hasUnderline && patch.underline === undefined) delete run.underline
          if (hasStrikethrough && patch.strikethrough === undefined) delete run.strikethrough
        }
      }
      if (Object.hasOwn(patch, 'baselineOffset')) {
        fonts = applyTextBaselineOffsetToRange(node, 0, node.text.length, patch.baselineOffset, fonts ?? source) ?? fonts
      }
    }
    return fonts
  }
  const from = Math.max(0, Math.min(node.text.length, start))
  const to = Math.max(0, Math.min(node.text.length, end))
  if (from >= to) return undefined
  const directKeys = [
    'fontId', 'weight', 'italic', 'textCase', 'letterSpacing', 'features', 'variations',
    'color', 'fontSize', 'underline', 'strikethrough', 'baselineOffset',
  ] as const
  const runPatch: Partial<TextRun> = {}
  for (const key of directKeys) {
    if (!Object.hasOwn(patch, key)) continue
    const value = (patch as Record<string, unknown>)[key]
    if (value !== undefined) (runPatch as Record<string, unknown>)[key] = value
  }
  const fonts = styleTextRange(node, from, to, runPatch, source)
  const paragraphKeys = ['align', 'paragraphSpacing', 'paragraphIndent', 'lineHeight', 'lineHeightPixels', 'lineHeightAuto', 'list', 'listLevel'] as const
  const touchesParagraph = paragraphKeys.some(key => Object.hasOwn(patch, key))
  const clearingColor = Object.hasOwn(patch, 'color') && patch.color === undefined
  const runsAfter = node.textRuns || []
  for (let runIndex = 0; runIndex < runsAfter.length; runIndex++) {
    const run = runsAfter[runIndex]
    if (run.start < from || run.end > to) continue
    for (const key of directKeys) {
      if (Object.hasOwn(patch, key) && (patch as Record<string, unknown>)[key] === undefined) {
        delete (run as Record<string, unknown>)[key]
      }
    }
    if (clearingColor && node.bindings && Object.hasOwn(node.bindings, `textRuns.${runIndex}.color`)) {
      const nextBindings = { ...node.bindings }
      delete nextBindings[`textRuns.${runIndex}.color`]
      if (Object.keys(nextBindings).length) node.bindings = nextBindings
      else delete node.bindings
    }
    if (patch.fontId !== undefined && !Object.hasOwn(patch, 'variations')) delete run.variations
    if (!touchesParagraph) continue
    const paragraph = () => {
      run.paragraph ??= {
        align: node.textStyle?.align ?? 'start',
        minimumLineHeight: 0,
        maximumLineHeight: 0,
        spacing: node.textStyle?.paragraphSpacing ?? 0,
        indent: node.textStyle?.paragraphIndent ?? 0,
      }
      return run.paragraph
    }
    if (patch.align !== undefined) paragraph().align = patch.align
    if (patch.paragraphSpacing !== undefined) paragraph().spacing = patch.paragraphSpacing
    if (patch.paragraphIndent !== undefined) paragraph().indent = patch.paragraphIndent
    if (Object.hasOwn(patch, 'list')) {
      if (patch.list) { paragraph().list = patch.list; if (patch.listLevel !== undefined) paragraph().listLevel = patch.listLevel }
      else { delete paragraph().list; delete paragraph().listLevel }
    } else if (Object.hasOwn(patch, 'listLevel')) {
      if (patch.listLevel !== undefined) paragraph().listLevel = patch.listLevel
      else delete paragraph().listLevel
    }
    if (patch.lineHeightAuto === true) {
      delete run.lineHeight
      if (run.paragraph) run.paragraph.minimumLineHeight = run.paragraph.maximumLineHeight = 0
    } else if (patch.lineHeightPixels !== undefined) {
      const fontSize = run.fontSize ?? node.fontSize
      run.lineHeight = Math.max(0.1, Math.min(10, patch.lineHeightPixels / Math.max(0.01, fontSize)))
      if (run.paragraph) run.paragraph.minimumLineHeight = run.paragraph.maximumLineHeight = patch.lineHeightPixels
    } else if (patch.lineHeight !== undefined) {
      run.lineHeight = patch.lineHeight
      if (run.paragraph) {
        const pixels = patch.lineHeightPixels ?? patch.lineHeight * (run.fontSize ?? node.fontSize)
        run.paragraph.minimumLineHeight = run.paragraph.maximumLineHeight = Math.min(10000, Math.max(0, pixels))
      }
    }
  }
  return fonts
}


/** Apply a run-only NSBaselineOffset to a live rich-text range. Zero clears the
 * authored offset; unrelated run properties and font sources are preserved. */
export function applyTextBaselineOffsetToRange(
  node: DesignNode,
  start: number,
  end: number,
  offset: number | undefined,
  source?: FontSourceRecord,
) {
  if (node.kind !== 'text' || !node.text.length) return undefined
  const from = Math.max(0, Math.min(node.text.length, start))
  const to = Math.max(0, Math.min(node.text.length, end))
  if (from >= to) return undefined
  const value = typeof offset === 'number' && Number.isFinite(offset) && offset !== 0
    ? Math.max(-4096, Math.min(4096, Math.round(offset * 1000) / 1000))
    : undefined
  if (from === 0 && to === node.text.length && value === undefined) {
    for (const run of node.textRuns || []) if (Object.hasOwn(run, 'baselineOffset')) delete run.baselineOffset
    return undefined
  }
  const fonts = styleTextRange(node, from, to, { baselineOffset: value }, source)
  if (value === undefined) {
    for (const run of node.textRuns || []) {
      if (run.start >= from && run.end <= to && Object.hasOwn(run, 'baselineOffset') && run.baselineOffset === undefined) {
        delete run.baselineOffset
      }
    }
  }
  return fonts
}

export function applyTextFontSizeToRange(node: DesignNode, start: number, end: number, size: number) {
  if (node.kind !== 'text') return
  if (node.text.length === 0 || (start <= 0 && end >= node.text.length)) {
    setWholeTextFontSize(node, size)
    return
  }
  const from = Math.max(0, Math.min(node.text.length, start))
  const to = Math.max(0, Math.min(node.text.length, end))
  if (from >= to) return
  styleTextRange(node, from, to, { fontSize: size })
}

export function applyTextRunColorToRange(node: DesignNode, start: number, end: number, color?: string) {
  if (node.kind !== 'text') return
  if (node.text.length === 0 || (start <= 0 && end >= node.text.length)) {
    clearWholeTextRunColor(node)
    return
  }
  const from = Math.max(0, Math.min(node.text.length, start))
  const to = Math.max(0, Math.min(node.text.length, end))
  if (from >= to) return
  styleTextRange(node, from, to, color === undefined ? { color: undefined } : { color })
  if (color === undefined) {
    for (const run of node.textRuns || []) {
      if (run.start >= from && run.end <= to) delete run.color
    }
  }
}

export function importFonts(target: DesignDocument, source: DesignDocument, nodes: DesignNode[]) {
  const ids = new Set(
    nodes
      .flatMap((n) => [
        n.textStyle?.fontId,
        ...(n.textStyle?.fallbacks || []),
        ...(n.textRuns || []).map((r) => r.fontId),
      ])
      .filter((id): id is string => !!id && id !== 'default'),
  )
  for (const id of ids) {
    const resource = source.fonts?.[id]
    if (!resource) throw new Error('剪贴板缺少字体资源')
    if (target.fonts?.[id] && target.fonts[id].data !== resource.data)
      throw new Error('字体标识冲突，原文件已保留')
    target.fonts = { ...target.fonts, [id]: resource }
  }
}
/** Double-click range. The platform word segmenter supplies the boundary
 * (scripts, CJK runs and punctuation all follow the host rules). A
 * non-word-like segment resolves to the single grapheme under the caret so a
 * double click on a long space run cannot select unrelated copy. */
export function wordRangeAt(text: string, offset: number): [number, number] | null {
  if (!text.length) return null
  const at = Math.max(0, Math.min(text.length, offset))
  for (const part of getWordSegmenter().segment(text)) {
    if (part.index > at) break
    const end = part.index + part.segment.length
    if (at >= end) continue
    if (part.isWordLike) return [part.index, end]
    // A non-word segment (spaces, punctuation) resolves to the single
    // grapheme under the caret instead of the whole run.
    for (const grapheme of getGraphemeSegmenter().segment(part.segment)) {
      const start = part.index + grapheme.index
      const graphemeEnd = start + grapheme.segment.length
      if (at < graphemeEnd) return [start, graphemeEnd]
    }
    return [part.index, end]
  }
  // A caret at the end of a word run selects the last word instead of the
  // empty position after it.
  if (at === text.length) {
    let last: [number, number] | null = null
    for (const part of getWordSegmenter().segment(text)) {
      if (part.isWordLike) last = [part.index, part.index + part.segment.length]
    }
    if (last) return last
  }
  return null
}

/** Option/Alt word navigation. Skips runs that are not word-like so a caret
 * beside punctuation lands on the neighbouring word, not on the space. */
export function adjacentWordBoundary(text: string, offset: number, direction: -1 | 1): number {
  const at = Math.max(0, Math.min(text.length, offset))
  if (direction > 0) {
    for (const part of getWordSegmenter().segment(text)) {
      if (!part.isWordLike) continue
      const end = part.index + part.segment.length
      if (end > at) return end
    }
    return text.length
  }
  let previous = 0
  for (const part of getWordSegmenter().segment(text)) {
    if (!part.isWordLike) continue
    const start = part.index
    const end = start + part.segment.length
    if (at > start && at <= end) return start
    if (end < at) previous = start
  }
  return previous
}

/** Triple-click paragraph range: the newline-delimited paragraph under the
 * caret, excluding the break itself. Wrapped lines stay inside one paragraph. */
export function paragraphRangeAt(text: string, offset: number): [number, number] {
  const at = Math.max(0, Math.min(text.length, offset))
  const start = text.lastIndexOf('\n', Math.max(0, at - 1)) + 1
  let end = text.indexOf('\n', at)
  if (end < 0) end = text.length
  if (end > start && text[end - 1] === '\r') end -= 1
  return [start, Math.max(start, end)]
}
const boundaries = (text: string) => graphemeBoundarySet(text)
/** Step to the neighbouring grapheme boundary without materializing them all.
 * `index` must be a boundary; anything else clamps to the start like the
 * previous full scan did. */
export function adjacentGraphemeBoundary(text: string, index: number, direction: -1 | 1): number {
  if (isPrintableAscii(text)) {
    if (!Number.isInteger(index)) return 0
    if (index === text.length && text.length) return direction < 0 ? text.length - 1 : text.length
    if (index === 0 && direction > 0 && text.length) return 1
    if (index > 0 && index < text.length) return index + direction
    return 0
  }
  let previous = 0
  const segments = getGraphemeSegmenter().segment(text)[Symbol.iterator]()
  for (let step = segments.next(); !step.done; step = segments.next()) {
    if (step.value.index === index) {
      if (direction < 0) return previous
      const next = segments.next()
      return next.done ? text.length : next.value.index
    }
    previous = step.value.index
  }
  return index === text.length && text.length ? (direction < 0 ? previous : text.length) : 0
}
const MAX_TEXT_RUN_BINDING_INDEX = 64
const TEXT_RUN_BINDING_RE = /^textRuns\.(\d+)\.(.+)$/

function isBindingRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textRunBindingMap(bindings: Record<string, string> | undefined): Map<number, Map<string, string>> | undefined {
  if (!bindings) return undefined
  let byRun: Map<number, Map<string, string>> | undefined
  for (const [path, varId] of Object.entries(bindings)) {
    const match = TEXT_RUN_BINDING_RE.exec(path)
    if (!match) continue
    const index = Number(match[1])
    if (!Number.isInteger(index) || index < 0) continue
    if (!byRun) byRun = new Map()
    let props = byRun.get(index)
    if (!props) {
      props = new Map()
      byRun.set(index, props)
    }
    props.set(match[2], varId)
  }
  return byRun
}

function sameRunBindings(
  byRun: ReadonlyMap<number, ReadonlyMap<string, string>> | undefined,
  originA: number,
  originB: number,
): boolean {
  if (!byRun || originA === originB) return true
  const a = byRun.get(originA)
  const b = byRun.get(originB)
  if (!a && !b) return true
  if (!a || !b || a.size !== b.size) return false
  for (const [prop, varId] of a) {
    if (b.get(prop) !== varId) return false
  }
  return true
}

function remapTextRunBindingsRecord(
  bindings: Record<string, string> | undefined,
  origins: readonly number[],
  clearedPropsByRun?: readonly (ReadonlySet<string> | undefined)[],
): Record<string, string> | undefined {
  if (!bindings) return undefined
  let hasRunBinding = false
  const next: Record<string, string> = {}
  const byRun = new Map<number, Map<string, string>>()
  for (const [path, varId] of Object.entries(bindings)) {
    const match = TEXT_RUN_BINDING_RE.exec(path)
    if (!match) {
      if (path.startsWith('textRuns.')) hasRunBinding = true
      else next[path] = varId
      continue
    }
    hasRunBinding = true
    const index = Number(match[1])
    if (!Number.isInteger(index) || index < 0) continue
    let props = byRun.get(index)
    if (!props) {
      props = new Map()
      byRun.set(index, props)
    }
    props.set(match[2], varId)
  }
  if (!hasRunBinding) return Object.keys(next).length ? bindings : undefined
  const limit = Math.min(origins.length, MAX_TEXT_RUN_BINDING_INDEX)
  for (let newIndex = 0; newIndex < limit; newIndex++) {
    const oldIndex = origins[newIndex]
    if (oldIndex < 0) continue
    const props = byRun.get(oldIndex)
    if (!props) continue
    const cleared = clearedPropsByRun?.[newIndex]
    for (const [prop, varId] of props) {
      if (cleared?.has(prop)) continue
      next[`textRuns.${newIndex}.${prop}`] = varId
    }
  }
  return Object.keys(next).length ? next : undefined
}

/** Remap `node.bindings` entries of the form `textRuns.<index>.<prop>` to match
 * the rebuilt `node.textRuns` array, pruning any removed or out-of-range runs. */
export function remapTextRunBindings(
  node: DesignNode,
  origins: readonly number[],
  clearedPropsByRun?: readonly (ReadonlySet<string> | undefined)[],
) {
  if (!node.bindings) return
  const next = remapTextRunBindingsRecord(node.bindings, origins, clearedPropsByRun)
  if (next === node.bindings) return
  if (next) node.bindings = next
  else delete node.bindings
}

/** Drop text runs with no remaining attributes (nor bindings) while remapping
 * `textRuns.<index>.*` bindings for surviving runs. */
export function compactEmptyTextRuns(node: DesignNode) {
  if (!node.textRuns) return
  const byRun = textRunBindingMap(node.bindings)
  const kept: TextRun[] = []
  const origins: number[] = []
  for (let i = 0; i < node.textRuns.length; i++) {
    const run = node.textRuns[i]
    const hasAttrs = Object.keys(run).some(
      key => key !== 'start' && key !== 'end' && run[key as keyof typeof run] !== undefined,
    )
    if (hasAttrs || byRun?.has(i)) {
      kept.push(run)
      origins.push(i)
    }
  }
  if (kept.length) node.textRuns = kept
  else delete node.textRuns
  remapTextRunBindings(node, origins)
}

function sameBindingsRecord(a: Record<string, string> | undefined, b: Record<string, string> | undefined): boolean {
  const keysA = a ? Object.keys(a) : []
  const keysB = b ? Object.keys(b) : []
  if (keysA.length !== keysB.length) return false
  for (const key of keysA) {
    if (!b || !Object.hasOwn(b, key) || a?.[key] !== b[key]) return false
  }
  return true
}

function snapGraphemeBoundaryFloor(sortedBounds: readonly number[], position: number, maxLength: number): number {
  const clamped = Math.max(0, Math.min(maxLength, Math.floor(position)))
  let lo = 0
  let hi = sortedBounds.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (sortedBounds[mid] <= clamped) lo = mid
    else hi = mid - 1
  }
  return sortedBounds[lo] ?? 0
}

/** Reconcile pushed `text`, `textRuns`, and `textRuns.<N>.*` bindings against a
 * main-component target node before `applyNodePatch`. */
export function reconcilePushedTextPatch(
  targetNode: DesignNode,
  patch: Record<string, unknown>,
  nestedBindingsSource?: Record<string, string>,
) {
  const hasText = typeof patch.text === 'string'
  const hasTextRuns = Object.hasOwn(patch, 'textRuns')
  const hasBindings = Object.hasOwn(patch, 'bindings')
  if (!hasText && !hasTextRuns) {
    if (hasBindings) {
      const base = isBindingRecord(patch.bindings) ? patch.bindings : undefined
      const runCount = targetNode.textRuns?.length ?? 0
      const identityOrigins = Array.from({ length: runCount }, (_, i) => i)
      patch.bindings = remapTextRunBindingsRecord(base, identityOrigins)
    }
    return
  }
  if (hasTextRuns) {
    const nextText = hasText ? (patch.text as string) : targetNode.text
    const rawRuns = Array.isArray(patch.textRuns) ? (patch.textRuns as TextRun[]) : []
    const validBounds = graphemeBoundaries(nextText)
    const kept: { run: TextRun; origin: number }[] = []
    let prevEnd = 0
    for (let i = 0; i < rawRuns.length; i++) {
      const run = rawRuns[i]
      if (!run || !Number.isFinite(run.start) || !Number.isFinite(run.end)) continue
      const s = Math.max(prevEnd, snapGraphemeBoundaryFloor(validBounds, run.start, nextText.length))
      const e = snapGraphemeBoundaryFloor(validBounds, run.end, nextText.length)
      if (s < e) {
        kept.push({ run: { ...run, start: s, end: e }, origin: i })
        prevEnd = e
      }
    }
    patch.textRuns = kept.length ? kept.map(item => item.run) : undefined
    const origins = kept.map(item => item.origin)
    if (hasBindings) {
      const base = isBindingRecord(patch.bindings) ? patch.bindings : undefined
      patch.bindings = remapTextRunBindingsRecord(base, origins)
    } else if (nestedBindingsSource !== undefined) {
      const combined: Record<string, string> = {}
      if (targetNode.bindings) {
        for (const [path, varId] of Object.entries(targetNode.bindings)) {
          if (!path.startsWith('textRuns.')) combined[path] = varId
        }
      }
      for (const [path, varId] of Object.entries(nestedBindingsSource)) {
        if (path.startsWith('textRuns.')) combined[path] = varId
      }
      const remapped = remapTextRunBindingsRecord(Object.keys(combined).length ? combined : undefined, origins)
      if (!sameBindingsRecord(targetNode.bindings, remapped)) {
        patch.bindings = remapped
      }
    } else if (targetNode.bindings) {
      const remapped = remapTextRunBindingsRecord(targetNode.bindings, origins)
      if (!sameBindingsRecord(targetNode.bindings, remapped)) {
        patch.bindings = remapped
      }
    }
    return
  }
  const baseBindings = hasBindings
    ? (isBindingRecord(patch.bindings) ? { ...patch.bindings } : undefined)
    : (targetNode.bindings ? { ...targetNode.bindings } : undefined)
  if (!targetNode.textRuns?.length && !textRunBindingMap(baseBindings)) {
    if (hasBindings && (!baseBindings || !Object.keys(baseBindings).length)) {
      patch.bindings = undefined
    }
    return
  }
  const probe: DesignNode = {
    ...targetNode,
    textRuns: targetNode.textRuns ? targetNode.textRuns.map(run => ({ ...run })) : undefined,
    bindings: baseBindings,
  }
  replaceText(probe, patch.text as string)
  patch.textRuns = probe.textRuns?.length ? probe.textRuns : undefined
  if (hasBindings || !sameBindingsRecord(targetNode.bindings, probe.bindings)) {
    patch.bindings = probe.bindings
  }
}

export function styleTextRange(
  node: DesignNode, start: number, end: number, patch: Partial<Omit<TextRun, 'start' | 'end'>>,
  source?: FontSourceRecord,
) {
  const valid = boundaries(node.text)
  if (start >= end || !valid.has(start) || !valid.has(end)) throw new Error('请选择完整字素范围')
  const cuts = new Set([start, end, ...(node.textRuns || []).flatMap(run => [run.start, run.end])])
  const points = [...cuts].sort((a, b) => a - b), runs: TextRun[] = []
  const fontOrigins: number[] = []
  const bindingOrigins: number[] = []
  const clearedPropsByRun: (ReadonlySet<string> | undefined)[] = []
  const setsFont = Object.hasOwn(patch, 'fontId')
  const patchedProps = Object.keys(patch)
  const clearedOnEdit = patchedProps.length ? new Set(patchedProps) : undefined
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i], b = points[i + 1]
    const origin = node.textRuns?.findIndex(run => run.start <= a && b <= run.end) ?? -1
    const old = node.textRuns?.[origin]
    const edited = a >= start && b <= end
    if (!old && !edited) continue
    const next = { ...old, ...(edited ? patch : {}), start: a, end: b }
    if (edited) {
      for (const key of patchedProps) {
        if ((patch as Record<string, unknown>)[key] === undefined) {
          delete (next as Record<string, unknown>)[key]
        }
      }
    }
    if (edited && setsFont && !Object.hasOwn(patch, 'variations')) delete next.variations
    runs.push(next)
    bindingOrigins.push(origin)
    clearedPropsByRun.push(edited ? clearedOnEdit : undefined)
    if (source?.runs) fontOrigins.push(edited && setsFont ? -1 : origin)
  }
  node.textRuns = runs
  remapTextRunBindings(node, bindingOrigins, clearedPropsByRun)
  return remapSourceFontRuns(source, fontOrigins)
}
/** Explicit half-open UTF-16 edit; never infer its position from repeated text.
 * Inserted text inherits the run containing start (right-biased); at EOF only,
 * it inherits the immediately preceding run. A gap means layer-default style.
 * Reject cross-edge grapheme joins rather than consume any unselected text. */
export function replaceTextRange(node: DesignNode, start: number, end: number, inserted: string, source?: FontSourceRecord) {
  return applyTextRange(node, start, end, inserted, source)
}

/** Apply non-overlapping ascending half-open UTF-16 ranges in one linear pass.
 * Concatenates the target text once and validates/remaps grapheme boundaries
 * and runs once instead of re-segmenting the whole string per match. */
export function replaceTextRanges(
  node: DesignNode,
  spans: readonly (readonly [number, number])[],
  inserted: string,
  source?: FontSourceRecord,
) {
  const records = spans.map(span => {
    if (!Array.isArray(span) || span.length !== 2) throw new Error('请选择完整字素范围')
    return { start: span[0], end: span[1], value: inserted }
  })
  return replaceTextSpans(node, records, source)
}

/** Regex capture substitutions can differ per hit. Validate all original
 * ranges, then rebuild text and inherited run offsets in a single pass. */
export function replaceTextSpans(
  node: DesignNode,
  spans: readonly { start: number; end: number; value: string }[],
  source?: FontSourceRecord,
) {
  const old = node.text
  if (node.kind !== 'text' && !node.connector) throw new Error('请选择完整字素范围')
  const valid = boundaries(old)
  let previousEnd = 0
  for (const { start, end, value } of spans) {
    if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)) throw new Error('插入文字必须是有效的 UTF-16')
    if (!Number.isInteger(start) || !Number.isInteger(end) || start > end || start < previousEnd || !valid.has(start) || !valid.has(end))
      throw new Error('请选择完整字素范围')
    previousEnd = end
  }
  const active = spans.filter(({ start, end, value: inserted }) => old.slice(start, end) !== inserted)
  if (!active.length) return
  const nextLength = old.length + active.reduce((sum, { start, end, value: inserted }) => sum + inserted.length - (end - start), 0)
  if (nextLength > MAX_TEXT_CODE_UNITS && nextLength > old.length)
    throw new Error(`文字不能超过 ${MAX_TEXT_CODE_UNITS} 个 UTF-16 单元`)
  const parts: string[] = []
  let cursor = 0
  for (const { start, end, value: inserted } of active) {
    parts.push(old.slice(cursor, start), inserted)
    cursor = end
  }
  parts.push(old.slice(cursor))
  const text = parts.join('')
  const nextBoundaries = boundaries(text)
  let shift = 0
  for (const { start, end, value: inserted } of active) {
    const nextStart = start + shift, nextEnd = nextStart + inserted.length
    if (!nextBoundaries.has(nextStart) || !nextBoundaries.has(nextEnd))
      throw new Error('插入或删除会连接选区外的字素；请扩大选区并显式提供完整字素')
    shift += inserted.length - (end - start)
  }
  const runs = node.textRuns ?? []
  const pieces: { run: TextRun; origin: number }[] = []
  let runIndex = 0
  const emitRange = (from: number, to: number, offset: number) => {
    if (from >= to) return
    while (runIndex < runs.length && runs[runIndex].end <= from) runIndex++
    let index = runIndex
    while (index < runs.length) {
      const run = runs[index]
      if (run.end <= from) { index++; continue }
      if (run.start >= to) break
      const start = Math.max(run.start, from), end = Math.min(run.end, to)
      if (start < end) pieces.push({ run: { ...run, start: start + offset, end: end + offset }, origin: index })
      if (run.end >= to) break
      index++
    }
    runIndex = index
  }
  let inheritIndex = 0
  let eofInherited: number | undefined
  const inheritedRunAt = (start: number) => {
    if (start === old.length) {
      eofInherited ??= runs.findIndex(run => run.end === start)
      return eofInherited
    }
    while (inheritIndex < runs.length && runs[inheritIndex].end <= start) inheritIndex++
    const run = runs[inheritIndex]
    return run && run.start <= start && start < run.end ? inheritIndex : -1
  }
  let originalCursor = 0
  shift = 0
  for (const { start, end, value: inserted } of active) {
    emitRange(originalCursor, start, shift)
    if (inserted.length) {
      const inherited = inheritedRunAt(start)
      if (inherited >= 0) {
        const nextStart = start + shift
        pieces.push({
          run: { ...runs[inherited], start: nextStart, end: nextStart + inserted.length },
          origin: inherited,
        })
      }
    }
    shift += inserted.length - (end - start)
    originalCursor = end
  }
  emitRange(originalCursor, old.length, shift)
  const preserveOrigin = !!source?.runs
  const runBindings = textRunBindingMap(node.bindings)
  const merged: { run: TextRun; origin: number }[] = []
  for (const piece of pieces) {
    const prev = merged[merged.length - 1]
    if (
      prev &&
      prev.run.end === piece.run.start &&
      (!preserveOrigin || prev.origin === piece.origin) &&
      sameRunBindings(runBindings, prev.origin, piece.origin) &&
      sameRunStyle(prev.run, piece.run)
    ) {
      prev.run.end = piece.run.end
    } else {
      merged.push(piece)
    }
  }
  if (merged.length > 4096 || merged.some(({ run }) => !nextBoundaries.has(run.start) || !nextBoundaries.has(run.end)))
    throw new Error('文字样式区间必须位于完整字素边界且不超过 4096 段')
  node.text = text
  if (node.textRuns) node.textRuns = merged.map(({ run }) => run)
  remapTextRunBindings(node, merged.map(({ origin }) => origin))
  if (source?.runs) return remapSourceFontRuns(source, merged.map(({ origin }) => origin))
}

/** Figma plugin insertion selects a whole neighboring run, including its absent fields. */
export function insertTextWithNeighborStyle(node: DesignNode, start: number, inserted: string, useStyle: 'BEFORE' | 'AFTER') {
  applyTextRange(node, start, start, inserted, undefined, useStyle === 'BEFORE')
}

function applyTextRange(node: DesignNode, start: number, end: number, inserted: string, source?: FontSourceRecord, preferPrevious = false) {
  const old = node.text, valid = boundaries(old)
  if ((node.kind !== 'text' && !node.connector) || !Number.isInteger(start) || !Number.isInteger(end) || start > end || !valid.has(start) || !valid.has(end))
    throw new Error('请选择完整字素范围')
  if (typeof inserted !== 'string' || /[\uD800-\uDFFF]/u.test(inserted)) throw new Error('插入文字必须是有效的 UTF-16')
  const nextLength = old.length - (end - start) + inserted.length
  if (nextLength > MAX_TEXT_CODE_UNITS && nextLength > old.length)
    throw new Error(`文字不能超过 ${MAX_TEXT_CODE_UNITS} 个 UTF-16 单元`)
  const text = old.slice(0, start) + inserted + old.slice(end), nextEnd = start + inserted.length
  const nextBoundaries = boundaries(text)
  if (!nextBoundaries.has(start) || !nextBoundaries.has(nextEnd))
    throw new Error('插入或删除会连接选区外的字素；请扩大选区并显式提供完整字素')
  // Exact replacement is a true no-op, including the existing run segmentation.
  if (old.slice(start, end) === inserted) return
  const inherited = (node.textRuns || []).findIndex(run => start === old.length
    ? run.end === start
    : preferPrevious && start > 0
      ? run.start < start && start <= run.end
      : run.start <= start && start < run.end)
  const pieces = replaceRunRanges(node, start, end, nextEnd, inherited, !!source?.runs)
  if (pieces.length > 4096 || pieces.some(({ run }) => !nextBoundaries.has(run.start) || !nextBoundaries.has(run.end)))
    throw new Error('文字样式区间必须位于完整字素边界且不超过 4096 段')
  // Publish only after all local checks; callers may also use this on a draft.
  node.text = text
  if (node.textRuns) node.textRuns = pieces.map(({ run }) => run)
  remapTextRunBindings(node, pieces.map(({ origin }) => origin))
  if (source?.runs) return remapSourceFontRuns(source, pieces.map(({ origin }) => origin))
}

function sameRunStyle(a: TextRun, b: TextRun): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const key of keys) {
    if (key === 'start' || key === 'end') continue
    const av = (a as Record<string, unknown>)[key]
    const bv = (b as Record<string, unknown>)[key]
    if (av === bv) continue
    if (av && bv && typeof av === 'object' && typeof bv === 'object' && JSON.stringify(av) === JSON.stringify(bv)) {
      continue
    }
    return false
  }
  return true
}

function replaceRunRanges(node: DesignNode, start: number, end: number, nextEnd: number, inherited: number, preserveOrigin = false) {
  const pieces: { run: TextRun; origin: number }[] = []
  const delta = nextEnd - end
  for (const [origin, run] of (node.textRuns || []).entries()) {
    if (run.start < start) pieces.push({ run: { ...run, end: Math.min(run.end, start) }, origin })
    if (run.end > end) pieces.push({
      run: { ...run, start: Math.max(run.start, end) + delta, end: run.end + delta }, origin,
    })
  }
  const run = node.textRuns?.[inherited]
  if (run && nextEnd > start) pieces.push({ run: { ...run, start, end: nextEnd }, origin: inherited })
  pieces.sort((a, b) => a.run.start - b.run.start)
  const runBindings = textRunBindingMap(node.bindings)
  const merged: { run: TextRun; origin: number }[] = []
  for (const piece of pieces) {
    const prev = merged[merged.length - 1]
    if (
      prev &&
      prev.run.end === piece.run.start &&
      (!preserveOrigin || prev.origin === piece.origin) &&
      sameRunBindings(runBindings, prev.origin, piece.origin) &&
      sameRunStyle(prev.run, piece.run)
    ) {
      prev.run.end = piece.run.end
    } else {
      merged.push(piece)
    }
  }
  return merged
}
/** Preserve styles outside the edit; inserted text inherits the insertion style. */
export function replaceText(node: DesignNode, text: string, source?: FontSourceRecord) {
  const old = node.text,
    oldBoundaries = boundaries(old),
    nextBoundaries = boundaries(text)
  let start = 0
  while (start < old.length && start < text.length && old[start] === text[start]) start++
  while (start && (!oldBoundaries.has(start) || !nextBoundaries.has(start))) start--
  let end = old.length,
    nextEnd = text.length
  while (end > start && nextEnd > start && old[end - 1] === text[nextEnd - 1]) {
    end--
    nextEnd--
  }
  while (end < old.length && (!oldBoundaries.has(end) || !nextBoundaries.has(nextEnd))) {
    end++
    nextEnd++
  }
  const inherited = node.textRuns?.findIndex(run => start === old.length
    ? run.end === start
    : run.start <= start && start < run.end) ?? -1
  const pieces = replaceRunRanges(node, start, end, nextEnd, inherited, !!source?.runs)
    .filter(({ run }) => run.start < run.end)
  node.text = text
  if (node.textRuns) node.textRuns = pieces.map(({ run }) => run)
  remapTextRunBindings(node, pieces.map(({ origin }) => origin))
  if (source?.runs) return remapSourceFontRuns(source, pieces.map(({ origin }) => origin))
}

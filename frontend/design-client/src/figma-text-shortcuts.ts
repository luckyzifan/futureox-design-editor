import { current, isDraft } from 'immer'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { defaultTextStyle, type DesignDocument, type DesignNode, type TextListStyle, type TextParagraph, type TextRun, type TextStyle } from './model'
import { isGraphemeBoundaryAt } from './intl-text'
import { applyWholeTextStyle, styleTextRange } from './text'
import type { ShortcutAction } from './shortcut-profiles'
import { interfacePreference, type UiMode } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { detachSharedStyleFieldInDraft } from './shared-style-apply'
import { unbindNodeProperties } from './node-bindings'

/** Text commands shared by canvas selection and the inline editor.
 * Key mappings are defined in shortcut-profiles for each keyboard layout. */
export const figmaTextCommands = [
  'decrease-font-size', 'increase-font-size',
  'decrease-font-weight', 'increase-font-weight',
  'decrease-letter-spacing', 'increase-letter-spacing',
  'decrease-line-height', 'increase-line-height',
  'toggle-text-underline', 'text-bullet-list', 'text-numbered-list', 'text-list-none',
] as const
export type FigmaTextCommand = typeof figmaTextCommands[number]
export function isFigmaTextCommand(command: ShortcutAction | string): command is FigmaTextCommand {
  return (figmaTextCommands as readonly string[]).includes(command)
}
export function figmaTextCommandRepeats(command: FigmaTextCommand) {
  return command === 'decrease-font-size' || command === 'increase-font-size'
    || command === 'decrease-font-weight' || command === 'increase-font-weight'
    || command === 'decrease-letter-spacing' || command === 'increase-letter-spacing'
    || command === 'decrease-line-height' || command === 'increase-line-height'
}
const labels: Record<FigmaTextCommand, string> = {
  'decrease-font-size': '调整字号', 'increase-font-size': '调整字号',
  'decrease-font-weight': '调整字重', 'increase-font-weight': '调整字重',
  'decrease-letter-spacing': '调整字距', 'increase-letter-spacing': '调整字距',
  'decrease-line-height': '调整行高', 'increase-line-height': '调整行高',
  'toggle-text-underline': '下划线', 'text-bullet-list': '项目符号列表', 'text-numbered-list': '编号列表',
  'text-list-none': '清除列表',
}
const roundDesign = (value: number) => Math.round(value * 1e6) / 1e6
function stepFontSize(size: number, delta: 1 | -1) {
  if (!Number.isFinite(size)) return undefined
  const next = Math.min(4096, Math.max(1, roundDesign(size + delta)))
  return next === size ? undefined : next
}
const MIN_WEIGHT_STEP = 100
const MAX_WEIGHT_STEP = 900
function stepWeight(weight: number, delta: 1 | -1) {
  if (!Number.isFinite(weight)) return undefined
  if (delta < 0) {
    if (weight <= MIN_WEIGHT_STEP) return undefined
    const next = Math.max(MIN_WEIGHT_STEP, (Math.ceil(weight / 100) - 1) * 100)
    return next === weight ? undefined : next
  }
  if (weight >= MAX_WEIGHT_STEP) return undefined
  const next = Math.min(MAX_WEIGHT_STEP, (Math.floor(weight / 100) + 1) * 100)
  return next === weight ? undefined : next
}
function stepTracking(current: number, fontSize: number, delta: 1 | -1, mode: UiMode) {
  // Sketch 2026.4.2 changes tracking by 0.55 px per step at 40 px.
  const fraction = mode === 'sketch' ? 0.01375 : 0.01
  const next = Math.min(1000, Math.max(-1000, roundDesign(current + delta * fontSize * fraction)))
  return next === current ? undefined : next
}
function stepLine(multiplier: number, fontSize: number, delta: 1 | -1) {
  const next = Math.min(10, Math.max(0.1, roundDesign((multiplier * fontSize + delta) / fontSize)))
  return next === multiplier ? undefined : next
}
function deltaOf(command: FigmaTextCommand): 1 | -1 {
  return command.startsWith('decrease') ? -1 : 1
}
function ensureStyle(node: DesignNode): TextStyle {
  node.textStyle ??= defaultTextStyle()
  return node.textStyle
}
function coversWholeText(node: DesignNode, range: readonly [number, number]) {
  return range[0] === 0 && range[1] === node.text.length
}
export function paragraphSpans(text: string) {
  const spans: { start: number; end: number }[] = []
  const breaks = /\r\n|[\n\r\u2028\u2029]/g
  let start = 0
  for (const match of text.matchAll(breaks)) {
    spans.push({ start, end: match.index })
    start = match.index + match[0].length
  }
  spans.push({ start, end: text.length })
  return spans
}
function paragraphsOverlapping(node: DesignNode, range: readonly [number, number]) {
  const [start, end] = range
  const spans = paragraphSpans(node.text)
  if (start === end) {
    const found = [...spans].reverse().find(span => span.start <= start && start <= span.end)
    return found ? [found] : []
  }
  return spans.filter(span => span.start < end && span.end > start)
}
function runAt(node: DesignNode, index: number) {
  return (node.textRuns ?? []).find(run => run.start <= index && (index < run.end || index === node.text.length && run.end === index))
}
export function listKindAt(node: DesignNode, index: number): TextListStyle | undefined {
  const own = runAt(node, index)?.paragraph?.list
  if (own === 'none') return undefined
  if (own === 'bullet' || own === 'ordered' || own === 'checklist') return own
  return node.textStyle?.list
}
export function textSelectionIsList(node: DesignNode, range: readonly [number, number]) {
  return node.kind === 'text' && paragraphsOverlapping(node, range).some(span => listKindAt(node, span.start) !== undefined)
}
export function levelAt(node: DesignNode, index: number) {
  return runAt(node, index)?.paragraph?.listLevel ?? node.textStyle?.listLevel ?? 0
}
export function paragraphBase(node: DesignNode, existing?: TextParagraph): TextParagraph {
  return {
    align: existing?.align ?? node.textStyle?.align ?? 'start',
    minimumLineHeight: existing?.minimumLineHeight ?? 0,
    maximumLineHeight: existing?.maximumLineHeight ?? 0,
    spacing: existing?.spacing ?? node.textStyle?.paragraphSpacing ?? 0,
    indent: existing?.indent ?? node.textStyle?.paragraphIndent ?? 0,
  }
}
const onGrapheme = isGraphemeBoundaryAt
function writeParagraph(node: DesignNode, paragraph: { start: number; end: number }, value: TextParagraph) {
  if (paragraph.start >= paragraph.end) return false
  if (!onGrapheme(node.text, paragraph.start) || !onGrapheme(node.text, paragraph.end)) return false
  // Paragraph attributes must cover the whole paragraph: anchoring them to the
  // first grapheme loses list/indent state as soon as that character is deleted.
  styleTextRange(node, paragraph.start, paragraph.end, { paragraph: value })
  return true
}
function paragraphOverride(node: DesignNode) {
  return (node.textRuns ?? []).some(run => run.paragraph?.list !== undefined || run.paragraph?.listLevel !== undefined)
}
function pruneIncompatibleListOptions(style: TextStyle, targetList: TextListStyle | undefined): boolean {
  let changed = false
  const drop = <K extends keyof TextStyle>(key: K) => {
    if (style[key] !== undefined) {
      delete style[key]
      changed = true
    }
  }
  if (targetList === undefined) {
    drop('list')
    drop('listLevel')
    drop('isFirstLineOfList')
  }
  if (targetList !== 'ordered') {
    drop('listStart')
    drop('listNumberStyle')
    drop('listStartOffset')
  }
  if (targetList !== 'bullet') {
    drop('listBullet')
  }
  if (targetList !== 'bullet' && targetList !== 'ordered') {
    drop('listPrefix')
    drop('listSuffix')
  }
  if (targetList !== 'checklist') {
    drop('checklistChecked')
  }
  return changed
}
function clearNodeList(node: DesignNode) {
  const style = ensureStyle(node)
  let changed = pruneIncompatibleListOptions(style, undefined)
  for (const run of node.textRuns ?? []) if (run.paragraph) {
    if (run.paragraph.list !== undefined || run.paragraph.listLevel !== undefined ||
        run.paragraph.listStartOffset !== undefined || run.paragraph.isFirstLineOfList !== undefined ||
        run.paragraph.checklistChecked !== undefined) {
      changed = true
    }
    delete run.paragraph.list
    delete run.paragraph.listLevel
    delete run.paragraph.listStartOffset
    delete run.paragraph.isFirstLineOfList
    delete run.paragraph.checklistChecked
  }
  return changed
}
function setNodeList(node: DesignNode, kind: TextListStyle | 'none') {
  if (kind === 'none') return clearNodeList(node)
  const style = ensureStyle(node)
  const spans = paragraphSpans(node.text)
  const nonEmptySpans = spans.filter(span => span.start < span.end)
  const checkSpans = nonEmptySpans.length ? nonEmptySpans : spans
  const allSameKind = checkSpans.every(span => listKindAt(node, span.start) === kind)
  // A second press of the same list shortcut removes the whole-layer list,
  // matching Figma/Sketch toggles instead of silently keeping the list.
  if (allSameKind && (style.list === kind || nonEmptySpans.length > 0)) return clearNodeList(node)
  style.list = kind
  pruneIncompatibleListOptions(style, kind)
  for (const run of node.textRuns ?? []) if (run.paragraph) {
    // Switching between bullet and ordered preserves nested indentation levels.
    if (run.paragraph.list !== undefined) {
      if (run.paragraph.listLevel !== undefined && run.paragraph.listLevel > 0) run.paragraph.list = kind
      else delete run.paragraph.list
    }
    if (kind !== 'ordered') delete run.paragraph.listStartOffset
    if (kind !== 'checklist') delete run.paragraph.checklistChecked
  }
  return true
}
function setList(node: DesignNode, kind: TextListStyle | 'none', range: 'all' | readonly [number, number]) {
  const spans = range === 'all' ? paragraphSpans(node.text) : paragraphsOverlapping(node, range)
  if (!spans.length) return false
  if (spans.length === paragraphSpans(node.text).length) return setNodeList(node, kind)
  const remove = kind === 'none' || spans.every(span => listKindAt(node, span.start) === kind)
  const inheritedLevel = node.textStyle?.listLevel ?? 0
  let changed = false
  for (const span of spans) {
    const currentKind = listKindAt(node, span.start)
    if (kind === 'none' && !currentKind) continue
    const existing = runAt(node, span.start)?.paragraph
    if (!remove && currentKind === kind) continue
    if (remove) {
      changed = writeParagraph(node, span, { ...paragraphBase(node, existing), list: 'none' }) || changed
      continue
    }
    const keptLevel = currentKind ? levelAt(node, span.start) : 0
    changed = writeParagraph(node, span, {
      ...paragraphBase(node, existing),
      list: kind,
      ...(keptLevel > 0 || inheritedLevel > 0 ? { listLevel: keptLevel } : {}),
    }) || changed
  }
  return changed
}
export function exitListOnEmptyParagraph(node: DesignNode, offset: number): boolean {
  if (node.kind !== 'text' || node.locked) return false
  const spans = paragraphSpans(node.text)
  const target = [...spans].reverse().find(span => span.start <= offset && offset <= span.end)
  if (!target || target.start !== target.end) return false
  const kind = listKindAt(node, target.start)
  if (!kind) return false
  if (spans.length === 1) return clearNodeList(node)
  const inheritedList = node.textStyle?.list
  const inheritedLevel = node.textStyle?.listLevel
  if (inheritedList) {
    for (const span of spans) {
      if (span === target || span.start >= span.end) continue
      const existing = runAt(node, span.start)?.paragraph
      const spanKind = listKindAt(node, span.start)
      if (!spanKind) continue
      const spanLevel = existing?.listLevel ?? inheritedLevel ?? 0
      writeParagraph(node, span, {
        ...paragraphBase(node, existing),
        list: spanKind,
        ...(spanLevel > 0 ? { listLevel: spanLevel } : {}),
      })
    }
    if (node.textStyle) {
      pruneIncompatibleListOptions(node.textStyle, undefined)
    }
  }
  return true
}

export function setTextAlignment(node: DesignNode, align: TextStyle['align'], range: 'all' | readonly [number, number]) {
  if (range === 'all' || coversWholeText(node, range)) {
    applyWholeTextStyle(node, { align })
    return
  }
  for (const span of paragraphsOverlapping(node, range)) {
    const previous = runAt(node, span.start)?.paragraph
    writeParagraph(node, span, { ...paragraphBase(node, previous), align })
  }
}
export function adjustListIndent(node: DesignNode, range: readonly [number, number], direction: 1 | -1) {
  if (node.kind !== 'text' || node.locked) return false
  const targets = paragraphsOverlapping(node, range).filter(span => listKindAt(node, span.start))
  if (!targets.length) return false
  if (paragraphSpans(node.text).length === 1 && !paragraphOverride(node)) {
    const style = node.textStyle
    if (!style?.list) return false
    const next = (style.listLevel ?? 0) + direction
    if (next < 0 || next > 4) return false
    if (next === 0) delete style.listLevel
    else style.listLevel = next
    return true
  }
  let changed = false
  for (const span of targets) {
    const next = levelAt(node, span.start) + direction
    if (next < 0 || next > 4) continue
    const existing = runAt(node, span.start)?.paragraph
    const kind = listKindAt(node, span.start)
    if (!kind) continue
    const value = { ...paragraphBase(node, existing), list: kind, listLevel: next }
    changed = writeParagraph(node, span, value) || changed
  }
  return changed
}
const TEXT_INDENT_STEP_PX = 16
const TEXT_INDENT_MAX_PX = 10000

/** Adjust indentation on a text node: indents/outdents list levels (0..4) for
 * list paragraphs, or adjusts paragraphIndent by ±16px for plain paragraphs. */
export function adjustTextIndentation(
  node: DesignNode,
  range: 'all' | readonly [number, number],
  direction: 1 | -1,
): boolean {
  if (node.kind !== 'text' || node.locked) return false
  const effectiveRange: readonly [number, number] = range === 'all' ? [0, node.text.length] : range
  const spans = range === 'all' ? paragraphSpans(node.text) : paragraphsOverlapping(node, effectiveRange)
  if (!spans.length) return false
  if (spans.some(span => listKindAt(node, span.start) !== undefined)) {
    return adjustListIndent(node, effectiveRange, direction)
  }
  const style = ensureStyle(node)
  if (range === 'all' || coversWholeText(node, effectiveRange) || paragraphSpans(node.text).length <= 1) {
    const currentIndent = style.paragraphIndent ?? 0
    const nextIndent = Math.max(0, Math.min(TEXT_INDENT_MAX_PX, Math.round((currentIndent + direction * TEXT_INDENT_STEP_PX) * 100) / 100))
    if (nextIndent === currentIndent) return false
    style.paragraphIndent = nextIndent
    for (const run of node.textRuns ?? []) {
      if (run.paragraph) run.paragraph.indent = nextIndent
    }
    return true
  }
  let changed = false
  for (const span of spans) {
    const existing = runAt(node, span.start)?.paragraph
    const base = paragraphBase(node, existing)
    const nextIndent = Math.max(0, Math.min(TEXT_INDENT_MAX_PX, Math.round((base.indent + direction * TEXT_INDENT_STEP_PX) * 100) / 100))
    if (nextIndent === base.indent) continue
    changed = writeParagraph(node, span, { ...base, indent: nextIndent }) || changed
  }
  return changed
}

export function commitTextIndentation(
  editor: Editor,
  nodeId: string,
  range: 'all' | readonly [number, number],
  direction: 1 | -1,
): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, version } = editor.state
  const target = doc.nodes[nodeId]
  if (!target || target.kind !== 'text' || target.locked || isEffectivelyLocked(doc, nodeId, editor.parentMap(doc))) return false
  const mode = interfacePreference.getSnapshot().uiMode
  const label = direction > 0 ? '增加缩进' : '减少缩进'
  editor.update([nodeId], (node, draft) => {
    if (mode === 'figma' && node.styleRefs?.textStyle) {
      const probe = probeTextNodeWithStyle(node, draft)
      if (!adjustTextIndentation(probe, range, direction)) return
      detachSharedStyleFieldInDraft(node, 'textStyle', draft)
    }
    const changed = adjustTextIndentation(node, range, direction)
    if (changed) {
      unbindNodeProperties(node, ['textStyle.paragraphIndent'])
    }
  }, label)
  return editor.state.version !== version
}

export function applySelectionTextIndentation(editor: Editor, direction: 1 | -1): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, selection, version } = editor.state
  const parents = editor.parentMap(doc)
  const ids = selection.filter(id => {
    const target = doc.nodes[id]
    return !!target && target.kind === 'text' && !isEffectivelyLocked(doc, id, parents)
  })
  if (!ids.length) return false
  const mode = interfacePreference.getSnapshot().uiMode
  const label = direction > 0 ? '增加缩进' : '减少缩进'
  editor.update(ids, (node, draft) => {
    if (mode === 'figma' && node.styleRefs?.textStyle) {
      const probe = probeTextNodeWithStyle(node, draft)
      if (!adjustTextIndentation(probe, 'all', direction)) return
      detachSharedStyleFieldInDraft(node, 'textStyle', draft)
    }
    const changed = adjustTextIndentation(node, 'all', direction)
    if (changed) {
      unbindNodeProperties(node, ['textStyle.paragraphIndent'])
    }
  }, label)
  return editor.state.version !== version
}
function slices(node: DesignNode, start: number, end: number) {
  const style = node.textStyle
  const base = {
    fontSize: node.fontSize,
    weight: style?.weight ?? 400,
    letter: style?.letterSpacing ?? 0,
    line: style?.lineHeightPixels !== undefined ? style.lineHeightPixels / node.fontSize : style?.lineHeight ?? 1.35,
  }
  const pieces: { start: number; end: number; fontSize: number; weight: number; letter: number; line: number }[] = []
  let cursor = start
  for (const run of [...(node.textRuns ?? [])].sort((a, b) => a.start - b.start)) {
    if (run.end <= start || run.start >= end) continue
    const from = Math.max(run.start, start)
    const to = Math.min(run.end, end)
    if (from > cursor) pieces.push({ start: cursor, end: from, ...base })
    pieces.push({
      start: from, end: to,
      fontSize: run.fontSize ?? base.fontSize,
      weight: run.weight ?? base.weight,
      letter: run.letterSpacing ?? base.letter,
      line: run.lineHeight ?? (style?.lineHeightPixels !== undefined
        ? style.lineHeightPixels / (run.fontSize ?? base.fontSize) : base.line),
    })
    cursor = to
  }
  if (cursor < end) pieces.push({ start: cursor, end, ...base })
  return pieces
}
function mapRange(node: DesignNode, start: number, end: number, patchFor: (piece: ReturnType<typeof slices>[number]) => Partial<TextRun> | undefined) {
  if (!onGrapheme(node.text, start) || !onGrapheme(node.text, end)) return false
  let changed = false
  for (const piece of slices(node, start, end)) {
    const patch = patchFor(piece)
    if (!patch || !onGrapheme(node.text, piece.start) || !onGrapheme(node.text, piece.end)) continue
    styleTextRange(node, piece.start, piece.end, patch)
    changed = true
  }
  return changed
}
function rangeUnderlined(node: DesignNode, start: number, end: number) {
  let cursor = start
  for (const run of [...(node.textRuns ?? [])].sort((a, b) => a.start - b.start)) {
    if (run.end <= cursor) continue
    if (run.start > cursor || !run.underline) return false
    cursor = Math.min(end, run.end)
    if (cursor >= end) return start < end
  }
  return false
}
function toggleUnderline(node: DesignNode, range: 'all' | readonly [number, number]) {
  const start = range === 'all' ? 0 : range[0]
  const end = range === 'all' ? node.text.length : range[1]
  if (start === end) {
    if (!node.text.length) return false
    const span = caretSpan(node, start)
    return toggleUnderline(node, span === 'all' ? [0, node.text.length] : span)
  }
  if (start >= end || !onGrapheme(node.text, start) || !onGrapheme(node.text, end)) return false
  styleTextRange(node, start, end, { underline: !rangeUnderlined(node, start, end) })
  return true
}
function caretSpan(node: DesignNode, offset: number): 'all' | readonly [number, number] {
  const length = node.text.length
  const clamped = Math.max(0, Math.min(length, offset))
  const run = runAt(node, clamped)
  if (run) {
    if (run.start === 0 && run.end === length) return 'all'
    return [run.start, run.end]
  }
  const runs = [...(node.textRuns ?? [])].sort((a, b) => a.start - b.start)
  let gapStart = 0
  let gapEnd = length
  for (const candidate of runs) {
    if (candidate.start >= candidate.end) continue
    if (candidate.end <= clamped) gapStart = Math.max(gapStart, candidate.end)
    else if (candidate.start > clamped) { gapEnd = Math.min(gapEnd, candidate.start); break }
  }
  if (gapStart === 0 && gapEnd === length) return 'all'
  return gapStart < gapEnd ? [gapStart, gapEnd] : 'all'
}
function adjustSize(node: DesignNode, delta: 1 | -1, range: 'all' | readonly [number, number]) {
  if (range === 'all' || coversWholeText(node, range)) {
    let changed = false
    const next = stepFontSize(node.fontSize, delta)
    if (next !== undefined) { node.fontSize = next; changed = true }
    for (const run of node.textRuns ?? []) if (run.fontSize !== undefined) {
      const runNext = stepFontSize(run.fontSize, delta)
      if (runNext !== undefined) { run.fontSize = runNext; changed = true }
    }
    if (changed) unbindNodeProperties(node, ['fontSize'])
    return changed
  }
  const [start, end] = range
  if (start === end) return adjustSize(node, delta, caretSpan(node, start))
  return mapRange(node, start, end, piece => {
    const next = stepFontSize(piece.fontSize, delta)
    return next === undefined ? undefined : { fontSize: next }
  })
}
function adjustWeight(node: DesignNode, delta: 1 | -1, range: 'all' | readonly [number, number]) {
  if (range === 'all' || coversWholeText(node, range)) {
    let changed = false
    const next = stepWeight(node.textStyle?.weight ?? 400, delta)
    if (next !== undefined) { ensureStyle(node).weight = next; changed = true }
    for (const run of node.textRuns ?? []) if (run.weight !== undefined) {
      const runNext = stepWeight(run.weight, delta)
      if (runNext !== undefined) { run.weight = runNext; changed = true }
    }
    if (changed) unbindNodeProperties(node, ['textStyle.weight'])
    return changed
  }
  const [start, end] = range
  if (start === end) return adjustWeight(node, delta, caretSpan(node, start))
  return mapRange(node, start, end, piece => {
    const next = stepWeight(piece.weight, delta)
    return next === undefined ? undefined : { weight: next }
  })
}
function adjustTracking(node: DesignNode, delta: 1 | -1, range: 'all' | readonly [number, number], mode: UiMode) {
  if (range === 'all' || coversWholeText(node, range)) {
    let changed = false
    const next = stepTracking(node.textStyle?.letterSpacing ?? 0, node.fontSize, delta, mode)
    if (next !== undefined) { ensureStyle(node).letterSpacing = next; changed = true }
    for (const run of node.textRuns ?? []) if (run.letterSpacing !== undefined) {
      const runNext = stepTracking(run.letterSpacing, run.fontSize ?? node.fontSize, delta, mode)
      if (runNext !== undefined) { run.letterSpacing = runNext; changed = true }
    }
    if (changed) unbindNodeProperties(node, ['textStyle.letterSpacing'])
    return changed
  }
  const [start, end] = range
  if (start === end) return adjustTracking(node, delta, caretSpan(node, start), mode)
  return mapRange(node, start, end, piece => {
    const next = stepTracking(piece.letter, piece.fontSize, delta, mode)
    return next === undefined ? undefined : { letterSpacing: next }
  })
}
function adjustLine(node: DesignNode, delta: 1 | -1, range: 'all' | readonly [number, number], mode: UiMode = 'figma') {
  if (range === 'all' || coversWholeText(node, range)) {
    let changed = false
    const savedRunLines = (node.textRuns ?? []).map(run => run.lineHeight)
    const style = node.textStyle
    const pixels = style?.lineHeightPixels
    if (pixels === undefined) {
      const next = stepLine(style?.lineHeight ?? 1.35, node.fontSize, delta)
      if (next !== undefined) {
        applyWholeTextStyle(node, { lineHeight: next,
          ...(mode === 'figma' && style?.lineHeightAuto ? { lineBoxBaseline: 'figma-pixel-leading' as const } : {}) })
        changed = true
      }
    } else {
      const next = Math.max(.1, Math.min(40960, pixels + delta))
      if (next !== pixels) {
        applyWholeTextStyle(node, { lineHeightPixels: next,
          lineHeight: Math.max(.1, Math.min(10, next / node.fontSize)) })
        changed = true
      }
    }
    const runs = node.textRuns ?? []
    for (let i = 0; i < runs.length; i++) {
      const prevLine = savedRunLines[i]
      if (prevLine === undefined) continue
      const run = runs[i]
      const runFontSize = run.fontSize ?? node.fontSize
      const runNext = stepLine(prevLine, runFontSize, delta)
      const effectiveLine = runNext ?? prevLine
      run.lineHeight = effectiveLine
      if (runNext !== undefined) changed = true
      if (run.paragraph) {
        run.paragraph.minimumLineHeight = run.paragraph.maximumLineHeight =
          Math.min(10000, Math.max(0, effectiveLine * runFontSize))
      }
    }
    if (changed) unbindNodeProperties(node, ['textStyle.lineHeight'])
    return changed
  }
  const [start, end] = range
  if (start === end) return adjustLine(node, delta, caretSpan(node, start), mode)
  return mapRange(node, start, end, piece => {
    const next = stepLine(piece.line, piece.fontSize, delta)
    return next === undefined ? undefined : { lineHeight: next }
  })
}
function applyTextCommand(node: DesignNode, command: FigmaTextCommand, range: 'all' | readonly [number, number], mode: UiMode) {
  if (command === 'text-bullet-list' || command === 'text-numbered-list') return setList(node, command === 'text-bullet-list' ? 'bullet' : 'ordered', range)
  if (command === 'text-list-none') return setList(node, 'none', range)
  if (command === 'toggle-text-underline') return toggleUnderline(node, range)
  const delta = deltaOf(command)
  if (command.endsWith('font-size')) return adjustSize(node, delta, range)
  if (command.endsWith('font-weight')) return adjustWeight(node, delta, range)
  if (command.includes('letter-spacing')) return adjustTracking(node, delta, range, mode)
  return adjustLine(node, delta, range, mode)
}
function probeTextNodeWithStyle(node: DesignNode, draft?: DesignDocument): DesignNode {
  const probe = cloneValue(isDraft(node) ? current(node) : node)
  if (probe.styleRefs?.textStyle && draft) {
    const rawDraft = isDraft(draft) ? current(draft) : draft
    if (rawDraft.designSystem?.styles[probe.styleRefs.textStyle]) {
      detachSharedStyleFieldInDraft(probe, 'textStyle', {
        ...rawDraft,
        nodes: { [probe.id]: probe },
      })
    }
  }
  return probe
}
export function adjustTextNode(
  node: DesignNode,
  command: FigmaTextCommand,
  range: 'all' | readonly [number, number] = 'all',
  mode: UiMode = 'figma',
  draft?: DesignDocument,
) {
  if (node.kind !== 'text' || node.locked) return false
  if (mode === 'figma' && node.styleRefs?.textStyle) {
    const probe = probeTextNodeWithStyle(node, draft)
    if (!applyTextCommand(probe, command, range, mode)) return false
    detachSharedStyleFieldInDraft(node, 'textStyle', draft)
  }
  return applyTextCommand(node, command, range, mode)
}
function committed(editor: Editor, version: number) {
  return editor.state.version !== version
}
export function applyFigmaTextShortcut(editor: Editor, command: FigmaTextCommand) {
  if (editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const ids = editor.state.selection.filter(id => {
    const node = doc.nodes[id]
    return !!node && node.kind === 'text'
  })
  if (!ids.length) return false
  if (editor.selectionSplitsLocked() || ids.some(id => isEffectivelyLocked(doc, id, parents))) return false
  const version = editor.state.version
  const mode = interfacePreference.getSnapshot().uiMode
  editor.update(ids, (node, draft) => { adjustTextNode(node, command, 'all', mode, draft) }, labels[command])
  return committed(editor, version)
}
export function commitFigmaTextCommand(editor: Editor, id: string, command: FigmaTextCommand, range: readonly [number, number]) {
  const node = editor.state.doc.nodes[id]
  if (!node || node.kind !== 'text' || node.locked || editor.state.busy || editor.interactionActive) return false
  if (isEffectivelyLocked(editor.state.doc, id, editor.parentMap())) return false
  const mode = interfacePreference.getSnapshot().uiMode
  const version = editor.state.version
  editor.update([id], (currentNode, draft) => { adjustTextNode(currentNode, command, range, mode, draft) }, labels[command])
  return committed(editor, version)
}
export function commitListIndent(editor: Editor, id: string, range: readonly [number, number], direction: 1 | -1) {
  const node = editor.state.doc.nodes[id]
  if (!node || node.kind !== 'text' || node.locked || editor.state.busy || editor.interactionActive) return false
  if (isEffectivelyLocked(editor.state.doc, id, editor.parentMap())) return false
  const mode = interfacePreference.getSnapshot().uiMode
  const version = editor.state.version
  editor.update([id], (currentNode, draft) => {
    if (mode === 'figma' && currentNode.styleRefs?.textStyle) {
      const probe = probeTextNodeWithStyle(currentNode, draft)
      if (!adjustListIndent(probe, range, direction)) return
      detachSharedStyleFieldInDraft(currentNode, 'textStyle', draft)
    }
    adjustListIndent(currentNode, range, direction)
  }, '调整列表缩进')
  return committed(editor, version)
}

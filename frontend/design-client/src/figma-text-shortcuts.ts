import { current, isDraft } from 'immer'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import type { ParentMap } from './geometry'
import { defaultTextStyle, type DesignDocument, type DesignNode, type TextListStyle, type TextParagraph, type TextRun, type TextStyle } from './model'
import { isGraphemeBoundaryAt } from './intl-text'
import { applyWholeTextStyle, styleTextRange } from './text'
import type { ShortcutAction } from './shortcut-profiles'
import { interfacePreference, type InterfaceLocale, type UiMode } from './interface-preference'
import { isEffectivelyHidden, isEffectivelyLocked } from './layer-lock'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason, type ProtectedNodeScope } from './protected-node'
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
const COMMAND_LABELS: Record<InterfaceLocale, Record<FigmaTextCommand, string>> = {
  'zh-CN': {
    'decrease-font-size': '调整字号', 'increase-font-size': '调整字号',
    'decrease-font-weight': '调整字重', 'increase-font-weight': '调整字重',
    'decrease-letter-spacing': '调整字距', 'increase-letter-spacing': '调整字距',
    'decrease-line-height': '调整行高', 'increase-line-height': '调整行高',
    'toggle-text-underline': '下划线', 'text-bullet-list': '项目符号列表', 'text-numbered-list': '编号列表',
    'text-list-none': '清除列表',
  },
  en: {
    'decrease-font-size': 'Adjust Font Size', 'increase-font-size': 'Adjust Font Size',
    'decrease-font-weight': 'Adjust Font Weight', 'increase-font-weight': 'Adjust Font Weight',
    'decrease-letter-spacing': 'Adjust Letter Spacing', 'increase-letter-spacing': 'Adjust Letter Spacing',
    'decrease-line-height': 'Adjust Line Height', 'increase-line-height': 'Adjust Line Height',
    'toggle-text-underline': 'Toggle Underline', 'text-bullet-list': 'Bulleted List', 'text-numbered-list': 'Numbered List',
    'text-list-none': 'Clear List',
  },
}
const INDENT_LABELS: Record<InterfaceLocale, { increase: string; decrease: string; list: string }> = {
  'zh-CN': { increase: '增加缩进', decrease: '减少缩进', list: '调整列表缩进' },
  en: { increase: 'Increase Indentation', decrease: 'Decrease Indentation', list: 'Adjust List Indentation' },
}
function commandLabel(command: FigmaTextCommand): string {
  return COMMAND_LABELS[interfacePreference.getSnapshot().locale][command]
}
function indentLabel(direction: 1 | -1): string {
  const labels = INDENT_LABELS[interfacePreference.getSnapshot().locale]
  return direction > 0 ? labels.increase : labels.decrease
}
function listIndentLabel(): string {
  return INDENT_LABELS[interfacePreference.getSnapshot().locale].list
}
function normalizeRange(range: readonly [number, number]): readonly [number, number] {
  return range[0] <= range[1] ? range : [range[1], range[0]]
}
function normalizeTextRange(range: 'all' | readonly [number, number]): 'all' | readonly [number, number] {
  return range === 'all' ? 'all' : normalizeRange(range)
}
function canEditTextNode(
  doc: DesignDocument,
  pageId: string,
  id: string,
  parents: ParentMap,
  scope: ProtectedNodeScope,
): boolean {
  if (isProtectedPage(doc, pageId)) return false
  const target = doc.nodes[id]
  if (!target || target.kind !== 'text' || target.locked) return false
  if (isEffectivelyLocked(doc, id, parents) || isEffectivelyHidden(doc, id, parents)) return false
  return protectedNodeReason(doc, id, scope) === null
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
  if (!Number.isFinite(current) || !Number.isFinite(fontSize) || !(fontSize > 0)) return undefined
  // Sketch 2026.4.2 changes tracking by 0.55 px per step at 40 px.
  const fraction = mode === 'sketch' ? 0.01375 : 0.01
  const next = Math.min(1000, Math.max(-1000, roundDesign(current + delta * fontSize * fraction)))
  return !Number.isFinite(next) || next === current ? undefined : next
}
function stepLine(multiplier: number, fontSize: number, delta: 1 | -1) {
  if (!Number.isFinite(multiplier) || !Number.isFinite(fontSize) || !(fontSize > 0)) return undefined
  const next = Math.min(10, Math.max(0.1, roundDesign((multiplier * fontSize + delta) / fontSize)))
  return !Number.isFinite(next) || next === multiplier ? undefined : next
}
function deltaOf(command: FigmaTextCommand): 1 | -1 {
  return command.startsWith('decrease') ? -1 : 1
}
function ensureStyle(node: DesignNode): TextStyle {
  node.textStyle ??= defaultTextStyle()
  return node.textStyle
}
function coversWholeText(node: DesignNode, range: readonly [number, number]) {
  const [start, end] = normalizeRange(range)
  return start === 0 && end === node.text.length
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
  const [start, end] = normalizeRange(range)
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
function writableParagraphSpan(node: DesignNode, paragraph: { start: number; end: number }) {
  if (paragraph.start < paragraph.end) return paragraph
  if (paragraph.start !== paragraph.end) return null
  const spans = paragraphSpans(node.text)
  const idx = spans.findIndex(span => span.start === paragraph.start && span.end === paragraph.end)
  if (idx < 0) return null
  if (idx + 1 < spans.length && paragraph.start < spans[idx + 1].start) {
    return { start: paragraph.start, end: spans[idx + 1].start }
  }
  if (idx > 0 && spans[idx - 1].start < spans[idx - 1].end && spans[idx - 1].end < paragraph.start) {
    return { start: spans[idx - 1].end, end: paragraph.start }
  }
  return null
}
function writeParagraph(node: DesignNode, paragraph: { start: number; end: number }, value: TextParagraph) {
  const target = writableParagraphSpan(node, paragraph)
  if (!target || target.start >= target.end) return false
  if (!onGrapheme(node.text, target.start) || !onGrapheme(node.text, target.end)) return false
  // Paragraph attributes must cover the whole paragraph: anchoring them to the
  // first grapheme loses list/indent state as soon as that character is deleted.
  styleTextRange(node, target.start, target.end, { paragraph: value })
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
  const normalized = normalizeTextRange(range)
  const spans = normalized === 'all' ? paragraphSpans(node.text) : paragraphsOverlapping(node, normalized)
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
  let targetIndex = -1
  for (let i = spans.length - 1; i >= 0; i--) {
    if (spans[i].start <= offset && offset <= spans[i].end) {
      targetIndex = i
      break
    }
  }
  if (targetIndex < 0) return false
  const target = spans[targetIndex]
  if (target.start !== target.end) return false
  const kind = listKindAt(node, target.start)
  if (!kind) return false
  if (spans.length === 1) return clearNodeList(node)
  let changed = false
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
      changed = pruneIncompatibleListOptions(node.textStyle, undefined) || changed
    }
  }
  if (listKindAt(node, target.start) !== undefined) {
    const existing = runAt(node, target.start)?.paragraph
    const breakSpan = targetIndex + 1 < spans.length
      ? { start: target.start, end: spans[targetIndex + 1].start }
      : targetIndex > 0
        ? { start: spans[targetIndex - 1].end, end: target.start }
        : null
    if (breakSpan && breakSpan.start < breakSpan.end) {
      changed = writeParagraph(node, breakSpan, { ...paragraphBase(node, existing), list: 'none' }) || changed
    }
  }
  return changed && listKindAt(node, target.start) === undefined
}

export function setTextAlignment(node: DesignNode, align: TextStyle['align'], range: 'all' | readonly [number, number]) {
  const normalized = normalizeTextRange(range)
  if (normalized === 'all' || coversWholeText(node, normalized)) {
    applyWholeTextStyle(node, { align })
    return
  }
  for (const span of paragraphsOverlapping(node, normalized)) {
    const previous = runAt(node, span.start)?.paragraph
    writeParagraph(node, span, { ...paragraphBase(node, previous), align })
  }
}
export function adjustListIndent(node: DesignNode, range: readonly [number, number], direction: 1 | -1) {
  if (node.kind !== 'text' || node.locked) return false
  const targets = paragraphsOverlapping(node, normalizeRange(range)).filter(span => listKindAt(node, span.start))
  if (!targets.length) return false
  if (paragraphSpans(node.text).length === 1 && !paragraphOverride(node)) {
    const style = node.textStyle
    if (!style?.list) return false
    const currentLevel = style.listLevel ?? 0
    if (!Number.isFinite(currentLevel)) return false
    const next = currentLevel + direction
    if (next < 0 || next > 4) return false
    if (next === 0) delete style.listLevel
    else style.listLevel = next
    return true
  }
  let changed = false
  for (const span of targets) {
    const currentLevel = levelAt(node, span.start)
    if (!Number.isFinite(currentLevel)) continue
    const next = currentLevel + direction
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

function adjustTextIndentationKind(
  node: DesignNode,
  range: 'all' | readonly [number, number],
  direction: 1 | -1,
): 'list' | 'paragraph' | false {
  if (node.kind !== 'text' || node.locked) return false
  const normalized = normalizeTextRange(range)
  const effectiveRange: readonly [number, number] = normalized === 'all' ? [0, node.text.length] : normalized
  const spans = normalized === 'all' ? paragraphSpans(node.text) : paragraphsOverlapping(node, effectiveRange)
  if (!spans.length) return false
  if (spans.some(span => listKindAt(node, span.start) !== undefined)) {
    return adjustListIndent(node, effectiveRange, direction) ? 'list' : false
  }
  const style = ensureStyle(node)
  if (normalized === 'all' || coversWholeText(node, effectiveRange) || paragraphSpans(node.text).length <= 1) {
    const currentIndent = style.paragraphIndent ?? 0
    if (!Number.isFinite(currentIndent)) return false
    const nextIndent = Math.max(0, Math.min(TEXT_INDENT_MAX_PX, Math.round((currentIndent + direction * TEXT_INDENT_STEP_PX) * 100) / 100))
    if (!Number.isFinite(nextIndent) || nextIndent === currentIndent) return false
    style.paragraphIndent = nextIndent
    for (const run of node.textRuns ?? []) {
      if (run.paragraph) run.paragraph.indent = nextIndent
    }
    return 'paragraph'
  }
  let changed = false
  for (const span of spans) {
    const existing = runAt(node, span.start)?.paragraph
    const base = paragraphBase(node, existing)
    if (!Number.isFinite(base.indent)) continue
    const nextIndent = Math.max(0, Math.min(TEXT_INDENT_MAX_PX, Math.round((base.indent + direction * TEXT_INDENT_STEP_PX) * 100) / 100))
    if (!Number.isFinite(nextIndent) || nextIndent === base.indent) continue
    changed = writeParagraph(node, span, { ...base, indent: nextIndent }) || changed
  }
  return changed ? 'paragraph' : false
}

/** Adjust indentation on a text node: indents/outdents list levels (0..4) for
 * list paragraphs, or adjusts paragraphIndent by ±16px for plain paragraphs. */
export function adjustTextIndentation(
  node: DesignNode,
  range: 'all' | readonly [number, number],
  direction: 1 | -1,
): boolean {
  return adjustTextIndentationKind(node, range, direction) !== false
}

export function commitTextIndentation(
  editor: Editor,
  nodeId: string,
  range: 'all' | readonly [number, number],
  direction: 1 | -1,
): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page, version } = editor.state
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  if (!canEditTextNode(doc, page, nodeId, parents, scope)) return false
  const mode = interfacePreference.getSnapshot().uiMode
  const label = indentLabel(direction)
  editor.update([nodeId], (node, draft) => {
    if (mode === 'figma' && node.styleRefs?.textStyle) {
      const probe = probeTextNodeWithStyle(node, draft)
      if (!adjustTextIndentation(probe, range, direction)) return
      detachSharedStyleFieldInDraft(node, 'textStyle', draft)
    }
    const kind = adjustTextIndentationKind(node, range, direction)
    if (kind === 'paragraph') {
      unbindNodeProperties(node, ['textStyle.paragraphIndent'])
    }
  }, label)
  return editor.state.version !== version
}

export function applySelectionTextIndentation(editor: Editor, direction: 1 | -1): boolean {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page, selection, version } = editor.state
  if (isProtectedPage(doc, page)) return false
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  const ids = selection.filter(id => {
    const target = doc.nodes[id]
    return !!target && target.kind === 'text'
  })
  if (!ids.length) return false
  if (editor.selectionSplitsLocked() || ids.some(id => !canEditTextNode(doc, page, id, parents, scope))) return false
  const mode = interfacePreference.getSnapshot().uiMode
  const label = indentLabel(direction)
  editor.update(ids, (node, draft) => {
    if (mode === 'figma' && node.styleRefs?.textStyle) {
      const probe = probeTextNodeWithStyle(node, draft)
      if (!adjustTextIndentation(probe, 'all', direction)) return
      detachSharedStyleFieldInDraft(node, 'textStyle', draft)
    }
    const kind = adjustTextIndentationKind(node, 'all', direction)
    if (kind === 'paragraph') {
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
  const normalized = normalizeTextRange(range)
  const start = normalized === 'all' ? 0 : normalized[0]
  const end = normalized === 'all' ? node.text.length : normalized[1]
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
  const normalized = normalizeTextRange(range)
  if (normalized === 'all' || coversWholeText(node, normalized)) {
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
  const [start, end] = normalized
  if (start === end) return adjustSize(node, delta, caretSpan(node, start))
  return mapRange(node, start, end, piece => {
    const next = stepFontSize(piece.fontSize, delta)
    return next === undefined ? undefined : { fontSize: next }
  })
}
function adjustWeight(node: DesignNode, delta: 1 | -1, range: 'all' | readonly [number, number]) {
  const normalized = normalizeTextRange(range)
  if (normalized === 'all' || coversWholeText(node, normalized)) {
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
  const [start, end] = normalized
  if (start === end) return adjustWeight(node, delta, caretSpan(node, start))
  return mapRange(node, start, end, piece => {
    const next = stepWeight(piece.weight, delta)
    return next === undefined ? undefined : { weight: next }
  })
}
function adjustTracking(node: DesignNode, delta: 1 | -1, range: 'all' | readonly [number, number], mode: UiMode) {
  const normalized = normalizeTextRange(range)
  if (normalized === 'all' || coversWholeText(node, normalized)) {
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
  const [start, end] = normalized
  if (start === end) return adjustTracking(node, delta, caretSpan(node, start), mode)
  return mapRange(node, start, end, piece => {
    const next = stepTracking(piece.letter, piece.fontSize, delta, mode)
    return next === undefined ? undefined : { letterSpacing: next }
  })
}
function adjustLine(node: DesignNode, delta: 1 | -1, range: 'all' | readonly [number, number], mode: UiMode = 'figma') {
  const normalized = normalizeTextRange(range)
  if (normalized === 'all' || coversWholeText(node, normalized)) {
    let changed = false
    const savedRunLines = (node.textRuns ?? []).map(run => run.lineHeight)
    const savedParagraphLineBounds = (node.textRuns ?? []).map(run =>
      run.paragraph
        ? { min: run.paragraph.minimumLineHeight, max: run.paragraph.maximumLineHeight }
        : undefined,
    )
    const style = node.textStyle
    const pixels = style?.lineHeightPixels
    if (pixels === undefined) {
      const next = stepLine(style?.lineHeight ?? 1.35, node.fontSize, delta)
      if (next !== undefined) {
        applyWholeTextStyle(node, { lineHeight: next,
          ...(mode === 'figma' && style?.lineHeightAuto ? { lineBoxBaseline: 'figma-pixel-leading' as const } : {}) })
        changed = true
      }
    } else if (Number.isFinite(pixels) && Number.isFinite(node.fontSize) && node.fontSize > 0) {
      const next = Math.max(.1, Math.min(40960, pixels + delta))
      if (next !== pixels) {
        applyWholeTextStyle(node, { lineHeightPixels: next,
          lineHeight: Math.max(.1, Math.min(10, next / node.fontSize)) })
        changed = true
      }
    }
    const runs = node.textRuns ?? []
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i]
      const savedBounds = savedParagraphLineBounds[i]
      if (run.paragraph && savedBounds) {
        if (savedBounds.min === 0) run.paragraph.minimumLineHeight = 0
        if (savedBounds.max === 0) run.paragraph.maximumLineHeight = 0
      }
      const prevLine = savedRunLines[i]
      if (prevLine === undefined) continue
      const runFontSize = run.fontSize ?? node.fontSize
      const runNext = stepLine(prevLine, runFontSize, delta)
      const effectiveLine = runNext ?? prevLine
      run.lineHeight = effectiveLine
      if (runNext !== undefined) changed = true
      if (run.paragraph) {
        const pxLine = Math.min(10000, Math.max(0, effectiveLine * runFontSize))
        if (savedBounds ? savedBounds.min > 0 : run.paragraph.minimumLineHeight > 0) {
          run.paragraph.minimumLineHeight = pxLine
        }
        if (savedBounds ? savedBounds.max > 0 : run.paragraph.maximumLineHeight > 0) {
          run.paragraph.maximumLineHeight = pxLine
        }
      }
    }
    if (changed) unbindNodeProperties(node, ['textStyle.lineHeight'])
    return changed
  }
  const [start, end] = normalized
  if (start === end) return adjustLine(node, delta, caretSpan(node, start), mode)
  return mapRange(node, start, end, piece => {
    const next = stepLine(piece.line, piece.fontSize, delta)
    return next === undefined ? undefined : { lineHeight: next }
  })
}
function applyTextCommand(node: DesignNode, command: FigmaTextCommand, range: 'all' | readonly [number, number], mode: UiMode) {
  const normalized = normalizeTextRange(range)
  if (command === 'text-bullet-list' || command === 'text-numbered-list') return setList(node, command === 'text-bullet-list' ? 'bullet' : 'ordered', normalized)
  if (command === 'text-list-none') return setList(node, 'none', normalized)
  if (command === 'toggle-text-underline') return toggleUnderline(node, normalized)
  const delta = deltaOf(command)
  if (command.endsWith('font-size')) return adjustSize(node, delta, normalized)
  if (command.endsWith('font-weight')) return adjustWeight(node, delta, normalized)
  if (command.includes('letter-spacing')) return adjustTracking(node, delta, normalized, mode)
  return adjustLine(node, delta, normalized, mode)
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
  const normalized = normalizeTextRange(range)
  if (mode === 'figma' && node.styleRefs?.textStyle) {
    const probe = probeTextNodeWithStyle(node, draft)
    if (!applyTextCommand(probe, command, normalized, mode)) return false
    detachSharedStyleFieldInDraft(node, 'textStyle', draft)
  }
  return applyTextCommand(node, command, normalized, mode)
}
function committed(editor: Editor, version: number) {
  return editor.state.version !== version
}
export function applyFigmaTextShortcut(editor: Editor, command: FigmaTextCommand) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page } = editor.state
  if (isProtectedPage(doc, page)) return false
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  const ids = editor.state.selection.filter(id => {
    const node = doc.nodes[id]
    return !!node && node.kind === 'text'
  })
  if (!ids.length) return false
  if (editor.selectionSplitsLocked() || ids.some(id => !canEditTextNode(doc, page, id, parents, scope))) return false
  const version = editor.state.version
  const mode = interfacePreference.getSnapshot().uiMode
  editor.update(ids, (node, draft) => { adjustTextNode(node, command, 'all', mode, draft) }, commandLabel(command))
  return committed(editor, version)
}
export function commitFigmaTextCommand(editor: Editor, id: string, command: FigmaTextCommand, range: readonly [number, number]) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page } = editor.state
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  if (!canEditTextNode(doc, page, id, parents, scope)) return false
  const mode = interfacePreference.getSnapshot().uiMode
  const version = editor.state.version
  const normalized = normalizeRange(range)
  editor.update([id], (currentNode, draft) => { adjustTextNode(currentNode, command, normalized, mode, draft) }, commandLabel(command))
  return committed(editor, version)
}
export function commitListIndent(editor: Editor, id: string, range: readonly [number, number], direction: 1 | -1) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const { doc, page } = editor.state
  const parents = editor.parentMap(doc)
  const scope = createProtectedNodeScope(doc, parents)
  if (!canEditTextNode(doc, page, id, parents, scope)) return false
  const mode = interfacePreference.getSnapshot().uiMode
  const version = editor.state.version
  const normalized = normalizeRange(range)
  editor.update([id], (currentNode, draft) => {
    if (mode === 'figma' && currentNode.styleRefs?.textStyle) {
      const probe = probeTextNodeWithStyle(currentNode, draft)
      if (!adjustListIndent(probe, normalized, direction)) return
      detachSharedStyleFieldInDraft(currentNode, 'textStyle', draft)
    }
    adjustListIndent(currentNode, normalized, direction)
  }, listIndentLabel())
  return committed(editor, version)
}

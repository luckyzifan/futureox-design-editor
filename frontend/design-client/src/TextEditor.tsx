import { indexTextGeometry, selectionRects } from './text-edit-geometry'
import { ActionSource } from './canvas-action-diagnostics'
import { createInputDiagnostics, InputFamily, InputPhase } from './input-diagnostics'
import {apply,matrixString} from './geometry'
import { uprightTextMatrix } from './text-transform'
import { propertyUnits } from './property-units'
import { translateProperty } from './property-interface-messages'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { defaultTextStyle, type DesignDocument, type DesignNode, type Matrix, type TextRun } from './model'
import { adjacentGraphemeBoundary, adjacentWordBoundary, graphemeBoundaries, paragraphRangeAt, replaceText, replaceTextRange, styleTextRange, wordRangeAt } from './text'
import { adjacentVisualOffset, wordBoundaryOffsets } from './text-navigation'
import { activateDocumentFonts, kernelTextLayout, pickingGeometryEpoch } from './kernel/picking'
import type { Editor } from './engine'
import { registerPendingEdit, pendingEditsChanged } from './pending-edits'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { sourceFonts, storeRemappedSourceFonts, type FontResource, type FontSourceRecord } from './font-matching'
import { isBundledCjkTypeface, isBundledTypeface, loadBundledCjkTypeface, loadBundledTypeface } from './bundled-import-fonts'
import { AppSelect } from './AppSelect'
import { FigmaFontPicker, FigmaFontStyleSelect, type ResolvedFontSelection } from './FigmaFontPicker'
import { ColorSwatchPicker } from './ColorInput'
import { splitFamilyAndStyle } from './font-family-groups'
import { boundedBatchFacesForDocument, MAX_DOCUMENT_FONT_RESOURCES, parseImportedFontFiles, pickPrimaryImportedFace } from './font-file-import'
import { useFontFaceSelectOptions } from './FontFaceOptions'
import { withFontResource } from './font-management'
import { ImportOwner, importStep, type ImportRequest } from './import-ownership'
import { equalValue } from './document-patch'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { applySmartTypographyEdit } from './smart-typography'
import { matchesTypefaceShortcut, openTypefaceSelect } from './typeface-shortcut'
import { resolveShortcut, shortcutPlatform } from './shortcut-profiles'
import { getShortcutProfile, isShortcutProfileExplicit } from './shortcut-preference'
import { commitFigmaTextCommand, commitListIndent, exitListOnEmptyParagraph, figmaTextCommandRepeats, isFigmaTextCommand, levelAt, listKindAt, paragraphBase, paragraphSpans, setTextAlignment, textSelectionIsList } from './figma-text-shortcuts'
import { bindInlineTypography, editSketchTypography, isSketchTypographyCommand, isTextAlignment, TEXT_SCRIPT_BASELINE_RATIO, type TypographyCommand } from './sketch-typography'
import { requestSketchListOptionsDialog } from './sketch-list-options'
import { findTableCellContext, stepTableCellTextId } from './board-tools'
import { growStickyNoteToText } from './sticky-note-sizing'
import { ActionContextMenu } from './ActionContextMenu'
import { dispatchEditorCommand } from './editor-commands'
import { applyWholeTextStyle, baselineTextStylePatch, updateTextLayerTitle } from './text'
import { clearLiveTextGeometry, setLiveTextGeometry } from './live-text-geometry'
import { richTextRunPatch, type ParsedRichText } from './rich-text-paste'
import { notifyActiveTextEditChanged, registerActiveTextEdit, type ActiveTextEditSession } from './active-text-edit'
import { parseEmbeddedFontVariations } from './font-fvar'


const RICH_TEXT_EXTRA_COPY = {
  en: {
    letterSpacingAria: 'Selected text letter spacing',
    letterSpacingTitle: 'Letter spacing',
    baselineAria: 'Selected text baseline offset',
    baselineTitle: 'Baseline offset',
    superscript: 'Superscript',
    subscript: 'Subscript',
  },
  'zh-CN': {
    letterSpacingAria: '选中文字字距',
    letterSpacingTitle: '字间距',
    baselineAria: '选中文字基线偏移',
    baselineTitle: '基线偏移',
    superscript: '上标',
    subscript: '下标',
  },
} as const
import { normalizeSafePrototypeUrl } from './safe-url'

import {
  isTextEditorInspectorTarget,
  isTextEditorKeepAliveTarget,
  isTextEditorPopoverTarget,
} from './text-editor-keep-alive'
export {
  isTextEditorInspectorTarget,
  isTextEditorKeepAliveTarget,
  isTextEditorPopoverTarget,
} from './text-editor-keep-alive'

type RunSegment<T = unknown> = TextRun | undefined
function selectionRunSegments(node: DesignNode, start: number, end: number): RunSegment[] {
  if (start >= end) return []
  const cuts = new Set<number>([start, end])
  for (const run of node.textRuns ?? []) {
    if (run.end <= start || run.start >= end) continue
    cuts.add(Math.max(start, run.start))
    cuts.add(Math.min(end, run.end))
  }
  const points = [...cuts].sort((a, b) => a - b)
  const segments: RunSegment[] = []
  for (let index = 0; index + 1 < points.length; index++) {
    const from = points[index], to = points[index + 1]
    if (from >= to) continue
    segments.push(node.textRuns?.find(candidate => candidate.start <= from && from < candidate.end))
  }
  return segments
}
/** Distinct effective values across the selected grapheme span. */
function selectionRunValues<T>(node: DesignNode, start: number, end: number, pick: (run: RunSegment) => T): T[] {
  return selectionRunSegments(node, start, end).map(pick)
}
function mixedSelectionValues<T>(values: T[]): boolean {
  if (values.length < 2) return false
  const first = JSON.stringify(values[0])
  return values.some(value => JSON.stringify(value) !== first)
}

function comparableRuns(runs: DesignNode['textRuns']) {
  // Native layout may reorder fields and omit defaults when it returns runs.
  return (runs ?? []).map(run => Object.fromEntries(Object.entries(run).filter(([name, value]) =>
    value !== undefined && !(value === false && ['underline', 'italic', 'strikethrough'].includes(name)))))
}
const sameRuns = (a: DesignNode['textRuns'], b: DesignNode['textRuns']) =>
  equalValue(comparableRuns(a), comparableRuns(b))
/** Fields the canvas draft authors. A concurrent edit only conflicts with the
 * fields this draft actually changed: scrubbing the Sketch inspector font size
 * while typing must keep the typed text instead of discarding the whole draft. */
const textDraftFields = ['text', 'fontSize', 'textStyle', 'textRuns'] as const
type TextDraftField = typeof textDraftFields[number]
function textDraftEdits(draft: DesignNode, baseline: DesignNode) {
  const edited = new Set<TextDraftField>()
  if (draft.text !== baseline.text) edited.add('text')
  if (draft.fontSize !== baseline.fontSize) edited.add('fontSize')
  if (!equalValue(draft.textStyle, baseline.textStyle)) edited.add('textStyle')
  if (!sameRuns(draft.textRuns, baseline.textRuns)) edited.add('textRuns')
  return edited
}
function textDraftConflicts(draft: DesignNode, baseline: DesignNode, live: DesignNode) {
  const edited = textDraftEdits(draft, baseline), conflicts = new Set<TextDraftField>()
  if (edited.has('text') && live.text !== baseline.text) conflicts.add('text')
  if (edited.has('fontSize') && live.fontSize !== baseline.fontSize) conflicts.add('fontSize')
  if (edited.has('textStyle') && !equalValue(live.textStyle, baseline.textStyle)) conflicts.add('textStyle')
  if (edited.has('textRuns') && !sameRuns(live.textRuns, baseline.textRuns)) conflicts.add('textRuns')
  return { edited, conflicts }
}

type TextLine = { start: number; end: number; width: number; y: number; height: number; baselineOffset?: number }
type CaretAffinity = 'downstream' | 'upstream'
/** Wrapped lines share a boundary (`line[0].end === line[1].start`). Caret
 * affinity distinguishes the visual end of the wrapped line (`upstream`) from
 * the visual start of the next line (`downstream`). */
function lineAtOffset(lines: readonly TextLine[], offset: number, affinity: CaretAffinity = 'downstream'): TextLine | undefined {
  if (affinity === 'upstream') {
    return lines.find(line => line.start < offset && offset <= line.end) ??
      lines.find(line => line.start === offset) ??
      lines.at(-1)
  }
  return lines.find(line => line.start === offset) ??
    lines.find(line => line.start < offset && offset <= line.end) ??
    lines.at(-1)
}
function lineIndexAtOffset(lines: readonly TextLine[], offset: number, affinity: CaretAffinity = 'downstream') {
  const line = lineAtOffset(lines, offset, affinity)
  return line ? lines.indexOf(line) : 0
}
function isSoftWrapBoundary(lines: readonly TextLine[], index: number): boolean {
  return index >= 0 && index + 1 < lines.length && lines[index].end === lines[index + 1].start
}

function clearTextBinding(n: DesignNode) {
  if (!n.bindings?.text) return
  const next = { ...n.bindings }
  delete next.text
  if (Object.keys(next).length) n.bindings = next
  else delete n.bindings
}

export function TextInput({
  node,
  editor,
  onClose,
  canvas = false,
  style,
}: {
  node: DesignNode
  editor: Editor
  onClose?: () => void
  canvas?: boolean
  style?: React.CSSProperties
}) {
  const { tr } = useProfessionalDialogText()
  const diagnostic = useMemo(() => createInputDiagnostics(editor, InputFamily.text, canvas ? ActionSource.keyboard : ActionSource.properties), [editor, canvas])
  useEffect(() => () => diagnostic.dispose(), [diagnostic])
  const input = useRef<HTMLTextAreaElement>(null),
    composing = useRef(false),
    blurred = useRef(false),
    done = useRef(false)
  const session = useRef(editor.sessionGeneration)
  const original = useRef(node.text),
    value = useRef(node.text)
  const finish = (cancel = false) => {
    if (done.current) return true
    if (composing.current) return false
    done.current = true
    const changed = value.current !== original.current
    if (!cancel && value.current !== original.current) {
      diagnostic.start()
      if (editor.sessionGeneration !== session.current || editor.state.doc.nodes[node.id]?.text !== original.current) {
        done.current = false
        diagnostic.valid(false)
        editor.notify('文字已被其他操作修改；输入仍保留在编辑框，请复制或按 Esc 取消')
        return false
      }
      const replace = (n: DesignNode, doc: DesignDocument) => {
        clearTextBinding(n)
        updateTextLayerTitle(n, value.current)
        const source = replaceText(n, value.current, sourceFonts(doc, n))
        storeRemappedSourceFonts(doc, n.id, source)
        growStickyNoteToText(doc, n.id)
      }
      if (canvas) editor.update([node.id], replace, '编辑文字')
      else editor.updateProperties([node.id], replace, '编辑文字')
      if (editor.state.doc.nodes[node.id]?.text !== value.current) {
        done.current = false
        diagnostic.finish(false, false)
        return false
      }
    }
    if (cancel) diagnostic.cancel(); else diagnostic.finish(changed, true)
    original.current = value.current
    pendingEditsChanged(editor)
    onClose?.()
    return true
  }
  const commit = useRef(finish)
  commit.current = finish
  useEffect(() => registerPendingEdit(editor, {
    dirty: () => composing.current || value.current !== original.current,
    commit: () => commit.current(),
  }), [editor, node.id])
  useEffect(() => {
    if (!composing.current && value.current === original.current) {
      original.current = node.text
      value.current = node.text
      if (input.current) input.current.value = node.text
    }
  }, [node.text])
  useEffect(() => {
    if (canvas) {
      input.current?.focus()
      input.current?.select()
    }
  }, [canvas])
  return (
    <textarea
      ref={input}
      aria-label={tr(canvas ? '画布文字编辑' : '文字内容')}
      className={canvas ? 'canvas-text-input' : undefined}
      defaultValue={node.text}
      spellCheck={interfacePreference.getSnapshot().uiMode === 'figma' ? interfacePreference.getSnapshot().figmaSpellCheck : true}
      dir="auto"
      style={style}
      onFocus={() => {
        diagnostic.event(InputPhase.focus)
        done.current = false
        blurred.current = false
      }}
      onChange={(e) => {
        diagnostic.start()
        const prefs = interfacePreference.getSnapshot()
        const inputType = (e.nativeEvent as InputEvent)?.inputType
        if (
          !composing.current &&
          prefs.uiMode === 'figma' &&
          prefs.figmaSmartQuotes &&
          (!inputType || inputType === 'insertText') &&
          e.currentTarget.selectionStart === e.currentTarget.selectionEnd
        ) {
          const smart = applySmartTypographyEdit(value.current, e.currentTarget.value, e.currentTarget.selectionStart)
          if (smart) {
            e.currentTarget.value = smart.text
            e.currentTarget.setSelectionRange(smart.caret, smart.caret)
            value.current = smart.text
            done.current = false
            pendingEditsChanged(editor)
            return
          }
        }
        value.current = e.currentTarget.value
        done.current = false
        pendingEditsChanged(editor)
      }}
      onCompositionStart={() => {
        diagnostic.start(); diagnostic.event(InputPhase.compositionStart)
        done.current = false
        composing.current = true
        pendingEditsChanged(editor)
      }}
      onCompositionEnd={(e) => {
        diagnostic.event(InputPhase.compositionEnd)
        composing.current = false
        value.current = e.currentTarget.value
        pendingEditsChanged(editor)
        if (blurred.current) finish()
      }}
      onBlur={() => {
        diagnostic.event(InputPhase.blur)
        blurred.current = true
        finish()
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.nativeEvent.isComposing || composing.current) return
        if (e.key === 'Escape') {
          e.preventDefault()
          const cancel = !canvas
          if (cancel) {
            input.current!.value = original.current
            value.current = original.current
          }
          if (!finish(cancel) && !cancel) finish(true)
        }
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault()
          finish()
          input.current?.blur()
        }
      }}
    />
  )
}

export function CanvasTextEditor({
  onPreview,
  document,
  node,
  editor,
  matrix,
  viewport = { width: 1000, height: 800 },
  onClose,
  onNavigateCell,
  isCurrent,
  discardIfEmpty = false,
  newLayer = false,
  onPrimaryEnter,
  initialCaret,
}: {
  onPreview: (node: DesignNode | null, fonts?: DesignDocument['fonts']) => void
  document: DesignDocument
  node: DesignNode
  editor: Editor
  matrix: Matrix
  viewport?: { width: number; height: number }
  /** Optional caret offset for click-into-another-text editing; defaults to select-all. */
  initialCaret?: number
  onClose: (restoreCanvasFocus?: boolean) => void
  onNavigateCell?: (nextTextId: string) => void
  isCurrent?: () => boolean
  /** A layer created by the text tool is removed when the field stays empty. */
  discardIfEmpty?: boolean
  /** Amend the creation history entry so new text + first input undo in one. */
  newLayer?: boolean
  /** Primary+Enter already committed the draft; owner may create the next note. */
  onPrimaryEnter?: () => void
}) {
  const { tr } = useProfessionalDialogText()
  const { locale, uiMode, figmaSpellCheck } = useInterfacePreferences()
  const extraCopy = RICH_TEXT_EXTRA_COPY[locale]
  const diagnostic = useMemo(() => createInputDiagnostics(editor, InputFamily.richText, ActionSource.keyboard), [editor])
  useEffect(() => () => diagnostic.dispose(), [diagnostic])
  const initialOffset = initialCaret === undefined ? node.text.length : Math.max(0, Math.min(node.text.length, initialCaret))
  const initialSelection: [number, number] = [initialCaret === undefined ? 0 : initialOffset, initialOffset]
  const [draft, setDraft] = useState(() => structuredClone(node)),
    [compositionText, setCompositionText] = useState<string | null>(null),
    [selection, setSelection] = useState<[number, number]>(initialSelection),
    [error, setError] = useState(''),
    [toolbarSize, setToolbarSize] = useState({ width: 420, height: 44 }),
    [draftFontsRevision, setDraftFontsRevision] = useState(0),
    [, setTypingStyleRevision] = useState(0),
    [caretAffinity, setCaretAffinity] = useState<CaretAffinity>('downstream'),
    [linkPromptOpen, setLinkPromptOpen] = useState(false)
  const selectionRef = useRef<[number, number]>(initialSelection)
  selectionRef.current = selection
  const applyActiveRangeStyleRef = useRef<(patch: Partial<TextRun>, range: [number, number], label?: string) => boolean>(() => false)
  const caretAffinityRef = useRef<CaretAffinity>('downstream')
  const updateCaretAffinity = (next: CaretAffinity) => {
    if (caretAffinityRef.current === next) return
    caretAffinityRef.current = next
    setCaretAffinity(next)
  }
  const newLayerCommitted = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null),
    root = useRef<HTMLDivElement>(null),
    toolbar = useRef<HTMLDivElement>(null),
    typeface = useRef<HTMLButtonElement>(null),
    composing = useRef(false),
    done = useRef(false),
    original = useRef(node),
    session = useRef(editor.sessionGeneration),
    blurred = useRef(false),
    inspectorInteraction = useRef(false),
    anchor = useRef<{ offset: number; pointerId: number } | null>(null),
    clickRun = useRef<{ at: number; offset: number; count: number }>({ at: 0, offset: -1, count: 0 }),
    latest = useRef(draft)
  useEffect(() => {
    const clear = () => { anchor.current = null }
    window.addEventListener('blur', clear)
    return () => window.removeEventListener('blur', clear)
  }, [])
  const [originalSource] = useState(() => sourceFonts(document, node))
  const editedSource = useRef<FontSourceRecord | undefined>(undefined)
  const beforeInputRange = useRef<[number, number] | null>(null)
  const compositionRange = useRef<[number, number] | null>(null)
  const pendingSelection = useRef<[number, number] | null>(null)
  const typingStyle = useRef<{ offset: number; patch: Partial<TextRun> } | null>(null)
  const [fontRequests] = useState(() => new ImportOwner())
  const pendingFont = useRef<ImportRequest | undefined>(undefined)
  const finishAfterFont = useRef(false)
  const draftFonts = useRef<DesignDocument['fonts']>(undefined)
  const batchImportedIds = useRef<Set<string>>(new Set())
  const stagedFonts = draftFonts.current
  const previewFonts = useMemo(() => {
    void draftFontsRevision
    return stagedFonts && { ...document.fonts, ...stagedFonts }
  }, [document.fonts, stagedFonts, draftFontsRevision])
  const fontFaceSelectOptions = useFontFaceSelectOptions(previewFonts ?? document.fonts)
  useEffect(() => { fontRequests.activate(); return () => fontRequests.dispose() }, [fontRequests])
  const draftChanged = () => batchImportedIds.current.size > 0 ||
    latest.current.text !== original.current.text ||
    latest.current.fontSize !== original.current.fontSize ||
    !equalValue(latest.current.textStyle, original.current.textStyle) ||
    JSON.stringify(latest.current.textRuns) !== JSON.stringify(original.current.textRuns) ||
    (editedSource.current !== undefined && !equalValue(editedSource.current, originalSource))
  latest.current = draft
  useLayoutEffect(() => {
    const element = toolbar.current
    if (!element) return
    const measure = () => {
      const { width, height } = element.getBoundingClientRect()
      if (width && height) setToolbarSize(old => old.width === width && old.height === height ? old : { width, height })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [viewport.width, viewport.height, selection[0], selection[1], linkPromptOpen])
  // IME pre-edit text stays out of the committed draft, but the canvas preview
  // must show the composed characters before the platform commits them.
  const previewDraft = useMemo(() => {
    if (compositionText === null || compositionText === draft.text) return draft
    const next = structuredClone(draft)
    replaceText(next, compositionText)
    return next
  }, [draft, compositionText])
  useLayoutEffect(() => { onPreview(previewDraft, previewFonts) }, [previewDraft, previewFonts, onPreview])
  useLayoutEffect(() => {
    const pending = pendingSelection.current
    if (!pending) return
    pendingSelection.current = null
    const field = input.current
    if (field) field.setSelectionRange(pending[0], pending[1])
  }, [draft])
  useLayoutEffect(() => () => {
    if (draftFonts.current) activateDocumentFonts(editor.state.doc)
    onPreview(null)
  }, [editor, onPreview])
  const fontEpoch = pickingGeometryEpoch()
  const {layout, liveMeasuredWidth, liveMeasuredHeight, layoutError} = useMemo(() => {
    let layout: ReturnType<typeof kernelTextLayout> | undefined
    let liveMeasuredWidth = previewDraft.width
    let liveMeasuredHeight = previewDraft.height
    try {
      if (previewFonts) activateDocumentFonts({ ...document, fonts: previewFonts })
      layout = kernelTextLayout(previewDraft, true)
      if (!previewDraft.textPath && layout) {
        const s = previewDraft.sizing
        if (s?.width === 'hug') {
          const min = s.minWidth ?? 0.01, max = s.maxWidth ?? 1e7
          liveMeasuredWidth = Math.min(max, Math.max(min, Math.max(layout.width, 0.01)))
        }
        if (s?.height === 'hug') {
          const min = s.minHeight ?? 0.01, max = s.maxHeight ?? 1e7
          liveMeasuredHeight = Math.min(max, Math.max(min, Math.max(layout.height, 0.01)))
        }
        // Canvas.tsx shifts the rendered node using kernelLayout's resolved box
        // dimensions. Recompute glyph positions at those live dimensions so
        // centered/right auto-width text does not double-apply alignment shift.
        if (Math.abs(liveMeasuredWidth - previewDraft.width) > 1e-6 || Math.abs(liveMeasuredHeight - previewDraft.height) > 1e-6) {
          layout = kernelTextLayout({ ...previewDraft, width: liveMeasuredWidth, height: liveMeasuredHeight }, true)
        }
      }
      return { layout, liveMeasuredWidth, liveMeasuredHeight }
    } catch (e) {
      return { layout, liveMeasuredWidth, liveMeasuredHeight, layoutError: String(e) }
    }
  }, [previewDraft, previewFonts, document.fonts, fontEpoch])
  useEffect(() => { if (layoutError && !error) setError(layoutError) }, [layoutError, error])
  useLayoutEffect(() => {
    if (done.current || (isCurrent && !isCurrent())) return
    if (previewDraft.sizing?.width !== 'hug' && previewDraft.sizing?.height !== 'hug') return
    setLiveTextGeometry(editor, {
      nodeId: node.id,
      session: session.current,
      page: editor.state.page,
      documentId: document.id,
      width: liveMeasuredWidth,
      height: liveMeasuredHeight,
    })
  }, [editor, node.id, document.id, previewDraft.sizing?.width, previewDraft.sizing?.height, liveMeasuredWidth, liveMeasuredHeight, isCurrent])
  useLayoutEffect(() => () => {
    clearLiveTextGeometry(editor, node.id)
  }, [editor, node.id])
  useEffect(() => {
    if (isCurrent && !isCurrent()) return
    input.current?.focus()
    input.current?.setSelectionRange(initialSelection[0], initialSelection[1])
  }, [node.id])
  useEffect(() => {
    const field = input.current
    if (!field) return
    const capture = () => {
      if (!composing.current) beforeInputRange.current = [field.selectionStart, field.selectionEnd]
    }
    field.addEventListener('beforeinput', capture)
    return () => field.removeEventListener('beforeinput', capture)
  }, [])
  const clearMovedTypingStyle = (start: number, end: number) => {
    const pending = typingStyle.current
    if (pending && (start !== end || start !== pending.offset)) {
      typingStyle.current = null
      setTypingStyleRevision(v => v + 1)
    }
  }
  const sync = () => {
    if (input.current) {
      const { selectionStart, selectionEnd } = input.current
      clearMovedTypingStyle(selectionStart, selectionEnd)
      // A programmatic visual caret move can emit a native select event with
      // the same logical range. Do not erase its soft-wrap affinity.
      if (selectionStart !== selectionRef.current[0] || selectionEnd !== selectionRef.current[1]) updateCaretAffinity('downstream')
      selectionRef.current = [selectionStart, selectionEnd]
      setSelection([selectionStart, selectionEnd])
    }
  }
  const select = (a: number, b = a, affinity: CaretAffinity = 'downstream') => {
    clearMovedTypingStyle(a, b)
    updateCaretAffinity(affinity)
    const next: [number, number] = [Math.min(a, b), Math.max(a, b)]
    selectionRef.current = next
    input.current?.focus()
    input.current?.setSelectionRange(next[0], next[1], a > b ? 'backward' : 'forward')
    setSelection(next)
  }
  const finish = (cancel = false, restoreCanvasFocus = false) => {
    if (isCurrent && !isCurrent()) return true
    if (done.current) return true
    if (composing.current) return false
    if (!cancel && pendingFont.current) {
      if (restoreCanvasFocus) finishAfterFont.current = true
      return false
    }
    // A text tool click creates a placeholder layer immediately. Escaping or
    // clearing the field must remove that layer instead of leaving an invisible
    // ghost, and its first commit stays part of the creation undo step.
    if (discardIfEmpty && !latest.current.text.trim()) {
      const live = editor.state.doc.nodes[node.id]
      if (live && !editor.rollbackCreatedLayer(node.id)) editor.removeNodes([node.id], '删除空白文字')
      diagnostic.cancel()
      fontRequests.invalidate()
      pendingFont.current = undefined
      finishAfterFont.current = false
      done.current = true
      pendingEditsChanged(editor)
      notifyActiveTextEditChanged(editor)
      onClose(restoreCanvasFocus)
      return true
    }
    const changed = draftChanged()
    if (!cancel && changed) {
      diagnostic.start()
      const live = editor.state.doc.nodes[node.id]
      const { edited, conflicts } = live
        ? textDraftConflicts(latest.current, original.current, live)
        : { edited: textDraftEdits(latest.current, original.current), conflicts: new Set<TextDraftField>(['text']) }
      // Object identity changes on any unrelated inspector edit, including a
      // font-size scrub that keeps this canvas session focused. Only a field
      // this draft authored can actually conflict; the text measurement (and
      // the hug width solved from it) must still commit on edit end.
      if (editor.sessionGeneration !== session.current || conflicts.size) {
        diagnostic.valid(false)
        setError('图层已被修改，当前输入保留；请复制文字后取消')
        return false
      }
      const resultVersion = editor.state.version
      editor.update(
        [node.id],
        (n, doc) => {
          const idsToCommit = new Set([
            ...(latest.current.textRuns?.map(run => run.fontId) ?? []),
            ...batchImportedIds.current,
          ])
          for (const id of idsToCommit) {
            const resource = id && draftFonts.current?.[id]
            if (resource) doc.fonts = withFontResource(doc.fonts, id, resource)
          }
          if (edited.has('text')) {
            clearTextBinding(n)
            if (!n.connector) updateTextLayerTitle(n, latest.current.text)
            n.text = latest.current.text
          }
          if (edited.has('fontSize')) n.fontSize = latest.current.fontSize
          if (edited.has('textStyle')) {
            if (latest.current.textStyle) n.textStyle = latest.current.textStyle
            else delete n.textStyle
          }
          if (edited.has('textRuns')) n.textRuns = latest.current.textRuns
          storeRemappedSourceFonts(doc, n.id, editedSource.current)
          if (edited.has('text') || edited.has('fontSize') || edited.has('textStyle'))
            growStickyNoteToText(doc, n.id)
        },
        '编辑富文本',
        undefined,
        newLayer && !newLayerCommitted.current,
      )
      const committed = editor.state.doc.nodes[node.id]
      const versionUpdated = resultVersion !== editor.state.version
      if (!committed ||
          (edited.has('text') && committed.text !== latest.current.text) ||
          (edited.has('fontSize') && committed.fontSize !== latest.current.fontSize) ||
          (edited.has('textStyle') && !equalValue(committed.textStyle, latest.current.textStyle)) ||
          (edited.has('textRuns') && !sameRuns(committed.textRuns, latest.current.textRuns)) ||
          (editedSource.current && !versionUpdated)) {
        diagnostic.finish(false, false)
        return false
      }
    }
    if (cancel) diagnostic.cancel(); else diagnostic.finish(changed, true)
    fontRequests.invalidate()
    pendingFont.current = undefined
    finishAfterFont.current = false
    done.current = true
    pendingEditsChanged(editor)
    notifyActiveTextEditChanged(editor)
    onClose(restoreCanvasFocus)
    return true
  }
  const commit = useRef(finish)
  commit.current = finish
  useEffect(() => registerPendingEdit(editor, {
    dirty: () => !done.current && (composing.current || !!pendingFont.current || draftChanged()),
    commit: () => commit.current(),
  }), [editor, node.id])
  // Keep the session alive while the right inspector owns focus (and later
  // commit when focus moves to any other outside surface).
  useEffect(() => {
    const scope = globalThis.document
    if (!scope || typeof scope.addEventListener !== 'function') return
    const onFocusIn = (event: Event) => {
      if (done.current || composing.current) return
      const target = event.target as Element | null
      if (!target) return
      if (root.current?.contains(target) || isTextEditorKeepAliveTarget(target) || target.closest?.('.text-edit-context-menu')) return
      blurred.current = true
      inspectorInteraction.current = false
      commit.current()
    }
    scope.addEventListener('focusin', onFocusIn, true)
    return () => scope.removeEventListener('focusin', onFocusIn, true)
  }, [])
  // Inspector edits change the committed node while the canvas editor stays
  // mounted. Adopt them when this draft is clean so later typing continues
  // from the whole-layer inspector change instead of overwriting it.
  useEffect(() => {
    if (composing.current || done.current || node === original.current || draftChanged()) return
    const next = structuredClone(node)
    original.current = node
    latest.current = next
    setDraft(next)
  }, [node])
  const change = (
    text: string,
    smartEdit?: { replaceStart: number; styledStart: number; styledEnd: number },
  ) => {
    diagnostic.start()
    let n = structuredClone(latest.current)
    const pending = typingStyle.current, source = editedSource.current ?? originalSource
    const [start, end] = beforeInputRange.current ?? selection
    beforeInputRange.current = null
    const addedEnd = text.length - (n.text.length - end)
    const atTypingCaret = pending && start === end && start === pending.offset
    const isSmartTyping = !!smartEdit && atTypingCaret &&
      smartEdit.replaceStart >= 0 && smartEdit.replaceStart <= start &&
      smartEdit.styledStart === smartEdit.replaceStart && smartEdit.styledEnd > smartEdit.styledStart &&
      text.slice(0, smartEdit.replaceStart) === n.text.slice(0, smartEdit.replaceStart) &&
      text.slice(smartEdit.styledEnd) === n.text.slice(end)
    const isInsertion = atTypingCaret && addedEnd > start &&
      text.slice(0, start) === n.text.slice(0, start) && text.slice(addedEnd) === n.text.slice(end)
    let fonts: FontSourceRecord | undefined
    if (isSmartTyping) {
      try {
        fonts = replaceTextRange(
          n,
          smartEdit.replaceStart,
          end,
          text.slice(smartEdit.styledStart, smartEdit.styledEnd),
          source,
        )
        fonts = styleTextRange(n, smartEdit.styledStart, smartEdit.styledEnd, pending.patch, fonts ?? source) ?? fonts
        if ((n.textRuns?.length ?? 0) > 4096) throw new Error('文字样式区间超过 4096 段')
        pending.offset = smartEdit.styledEnd
      } catch {
        n = structuredClone(latest.current)
        fonts = replaceText(n, text, source)
      }
    } else if (isInsertion) {
      try {
        fonts = replaceTextRange(n, start, end, text.slice(start, addedEnd), source)
        fonts = styleTextRange(n, start, addedEnd, pending.patch, fonts ?? source) ?? fonts
        if ((n.textRuns?.length ?? 0) > 4096) throw new Error('文字样式区间超过 4096 段')
        pending.offset = addedEnd
      } catch {
        // Browser input can join graphemes across the caret. Keep the actual
        // input under the existing text edit path when the range is ambiguous.
        n = structuredClone(latest.current)
        fonts = replaceText(n, text, source)
      }
    } else fonts = replaceText(n, text, source)
    if (fonts) editedSource.current = fonts
    latest.current = n
    setDraft(n)
    pendingEditsChanged(editor)
    setError('')
    sync()
  }
  const style = (patch: Partial<TextRun>, range = selection, resource?: FontResource, restoreFocus = true) => {
    diagnostic.start(); diagnostic.event(InputPhase.start, { fieldFamily: InputFamily.richStyle })
    try {
      const n = structuredClone(latest.current)
      const fonts = styleTextRange(n, ...range, patch, editedSource.current ?? originalSource)
      // A whole-text range edit also normalizes the baseline style and retires
      // the now-redundant runs, exactly like applyWholeTextStyle in the
      // non-editing shortcuts (#4729). Partial ranges keep producing runs.
      if (range[0] === 0 && range[1] === n.text.length) applyWholeTextStyle(n, baselineTextStylePatch(patch))
      if (patch.fontId && resource) {
        const current = { ...editor.state.doc.fonts, ...draftFonts.current }
        if (withFontResource(current, patch.fontId, resource) !== current)
          draftFonts.current = { ...draftFonts.current, [patch.fontId]: resource }
      }
      if (fonts) editedSource.current = fonts
      latest.current = n
      setDraft(n)
      pendingEditsChanged(editor)
      setError('')
      if (!blurred.current && restoreFocus) select(...range)
    } catch (e) {
      setError(String(e))
    }
  }
  /** Collapsed carets style the next typed text instead of throwing from a
   * zero-length grapheme range. */
  const patchStyle = (patch: Partial<TextRun>, range = selection, resource?: FontResource, restoreFocus = true) => {
    if (range[0] < range[1]) {
      style(patch, range, resource, restoreFocus)
      return
    }
    const existing = typingStyle.current?.offset === range[0] ? typingStyle.current.patch : {}
    typingStyle.current = { offset: range[0], patch: { ...existing, ...patch } }
    setTypingStyleRevision(v => v + 1)
    pendingEditsChanged(editor)
    if (!blurred.current && restoreFocus) select(...range)
  }
  const chooseFont = async (id: string) => {
    fontRequests.invalidate()
    pendingFont.current = undefined
    finishAfterFont.current = false
    const patch = { fontId: id || undefined }
    if ((!isBundledTypeface(id) && !isBundledCjkTypeface(id)) || selection[0] === selection[1]) {
      style(patch)
      pendingEditsChanged(editor)
      return
    }
    const request = fontRequests.begin(editor)
    const before = latest.current
    const range = selection
    pendingFont.current = request
    pendingEditsChanged(editor)
    try {
      const resource = await importStep(request, () => isBundledCjkTypeface(id)
        ? loadBundledCjkTypeface(id, request.signal)
        : loadBundledTypeface(id, request.signal))
      const field = input.current
      if (done.current || composing.current || (isCurrent && !isCurrent()) || latest.current !== before ||
          editor.state.doc.nodes[node.id] !== original.current ||
          field?.selectionStart !== range[0] || field.selectionEnd !== range[1]) return
      style(patch, range, resource)
    } catch (error) {
      if (request.isCurrent()) {
        if (blurred.current) editor.notify(String(error))
        else setError(String(error))
      }
    } finally {
      request.finish()
      if (pendingFont.current === request) {
        pendingFont.current = undefined
        const restoreCanvasFocus = finishAfterFont.current
        finishAfterFont.current = false
        pendingEditsChanged(editor)
        if (blurred.current || restoreCanvasFocus) commit.current(false, restoreCanvasFocus)
      }
    }
  }
  const stageDraftResource = (id: string, resource?: FontResource) => {
    if (!id || id === 'default' || !resource) return
    const current = { ...editor.state.doc.fonts, ...draftFonts.current }
    if (withFontResource(current, id, resource) !== current) {
      draftFonts.current = { ...draftFonts.current, [id]: resource }
      setDraftFontsRevision((r) => r + 1)
    }
  }
  const applyToolbarFont = (resolved: ResolvedFontSelection) => {
    fontRequests.invalidate()
    pendingFont.current = undefined
    finishAfterFont.current = false
    const range = selection
    if (range[0] < range[1]) {
      style({ fontId: resolved.fontId, weight: resolved.weight, italic: resolved.italic }, range, resolved.resource)
      pendingEditsChanged(editor)
      return
    }
    stageDraftResource(resolved.fontId, resolved.resource)
    const existingPending = typingStyle.current?.offset === range[0] ? typingStyle.current.patch : {}
    typingStyle.current = {
      offset: range[0],
      patch: { ...existingPending, fontId: resolved.fontId, weight: resolved.weight, italic: resolved.italic },
    }
    pendingEditsChanged(editor)
    if (!blurred.current) select(...range)
  }
  const clearToolbarFont = () => {
    fontRequests.invalidate()
    pendingFont.current = undefined
    finishAfterFont.current = false
    const range = selection
    if (range[0] < range[1]) {
      style({ fontId: undefined }, range)
    } else if (typingStyle.current?.offset === range[0]) {
      const nextPatch = { ...typingStyle.current.patch }
      delete nextPatch.fontId
      typingStyle.current = Object.keys(nextPatch).length ? { offset: range[0], patch: nextPatch } : null
    }
    pendingEditsChanged(editor)
    if (!blurred.current) select(...range)
  }
  const importToolbarFonts = async (selectedFiles: FileList | File[]) => {
    const list = Array.from(selectedFiles)
    if (!list.length) return
    const request = fontRequests.begin(editor)
    const range = selection
    pendingFont.current = request
    pendingEditsChanged(editor)
    try {
      const faces = await parseImportedFontFiles(list, request, locale)
      if (!faces.length) return
      const currentWeight =
        draft.textRuns?.find((r) => r.start <= range[0] && range[0] < Math.max(r.end, r.start + 1))?.weight ??
        draft.textStyle?.weight ??
        400
      const primaryCandidate = pickPrimaryImportedFace(faces, currentWeight, false)!
      const existingMerged = { ...editor.state.doc.fonts, ...draftFonts.current }
      const { accepted } = boundedBatchFacesForDocument(existingMerged, faces, primaryCandidate.id)
      if (accepted.length === 0) throw new Error(translateProperty(`字体资源超过 ${MAX_DOCUMENT_FONT_RESOURCES} 项`, locale))
      let nextDraftFonts = { ...(draftFonts.current ?? {}) }
      for (const face of accepted) {
        const check = { ...editor.state.doc.fonts, ...nextDraftFonts }
        if (withFontResource(check, face.id, face.resource) !== check) {
          nextDraftFonts = { ...nextDraftFonts, [face.id]: face.resource }
        }
        batchImportedIds.current.add(face.id)
      }
      draftFonts.current = nextDraftFonts
      setDraftFontsRevision((r) => r + 1)
      const primary = accepted.find((f) => f.id === primaryCandidate.id) ?? accepted[0]!
      if (range[0] < range[1]) {
        style({ fontId: primary.id, weight: primary.weight }, range, primary.resource)
      } else {
        const existingPending = typingStyle.current?.offset === range[0] ? typingStyle.current.patch : {}
        typingStyle.current = {
          offset: range[0],
          patch: { ...existingPending, fontId: primary.id, weight: primary.weight },
        }
        if (!blurred.current) select(...range)
      }
    } catch (err) {
      if (request.isCurrent()) setError(String(err))
    } finally {
      request.finish()
      if (pendingFont.current === request) {
        pendingFont.current = undefined
        pendingEditsChanged(editor)
      }
    }
  }
  const formatShortcut = (letter: string, field: HTMLTextAreaElement) => {
    // Separate preceding typed text into its own undoable step before applying
    // formatting so Cmd+Z undoes only the latest typing/format step instead of
    // wiping the whole newly-created text layer (#5036).
    if (draftChanged()) flushDraft(field, true, false)
    const start = field.selectionStart, end = field.selectionEnd, node = latest.current
    const run = node.textRuns?.find(run => run.start <= start && (start < run.end || start === node.text.length && run.end === start))
    const pending = start === end && typingStyle.current?.offset === start ? typingStyle.current.patch : {}
    const weight = pending.weight ?? run?.weight ?? node.textStyle?.weight ?? 400
    const range = start < end
    const segments = range ? selectionRunSegments(node, start, end) : []
    const segmentValues = <T,>(pick: (run: RunSegment) => T) => segments.map(pick)
    const weightMixed = range && mixedSelectionValues(segmentValues(candidate => candidate?.weight ?? node.textStyle?.weight ?? 400))
    const italicMixed = range && mixedSelectionValues(segmentValues(candidate => !!(candidate?.italic ?? node.textStyle?.italic ?? false)))
    const underlineMixed = range && mixedSelectionValues(segmentValues(candidate => !!candidate?.underline))
    const strikeMixed = range && mixedSelectionValues(segmentValues(candidate => !!candidate?.strikethrough))
    const active = (field: 'italic' | 'underline' | 'strikethrough', base: boolean) =>
      Object.hasOwn(pending, field)
        ? !!pending[field]
        : run && Object.hasOwn(run, field) ? !!run[field] : base
    const toggle = (field: 'italic' | 'underline' | 'strikethrough', base: boolean, mixed: boolean): Partial<TextRun> => {
      const on = !mixed && active(field, base)
      // An inherited whole-layer/run style needs an explicit `false` local
      // override; `undefined` would fall back to the inherited value.
      let off = base || (run !== undefined && (run.start < start || run.end > end))
      if (!off) for (const other of node.textRuns ?? []) {
        if (other === run || (other.end > start && other.start < end)) continue
        if (Object.hasOwn(other, field) ? !!other[field] : base) { off = true; break }
      }
      const value = on ? (off ? false : undefined) : true
      return field === 'italic' ? { italic: value } : field === 'underline' ? { underline: value } : { strikethrough: value }
    }
    const patch: Partial<TextRun> = letter === 'b' ? { weight: weightMixed ? 700 : weight >= 600 ? 400 : 700 }
      : letter === 'i' ? toggle('italic', !!node.textStyle?.italic, italicMixed)
      : letter === 'x' ? toggle('strikethrough', false, strikeMixed)
      : toggle('underline', false, underlineMixed)
    if (range) style(patch, [start, end])
    else {
      typingStyle.current = { offset: start, patch: { ...pending, ...patch } }
      setTypingStyleRevision(v => v + 1)
    }
  }
  const adopt = (nextSelection: [number, number], focus = true) => {
    const committed = editor.state.doc.nodes[node.id]
    if (!committed) return
    original.current = committed
    const clone = structuredClone(committed)
    latest.current = clone
    const len = committed.text.length
    const clamped: [number, number] = [
      Math.max(0, Math.min(len, Math.min(nextSelection[0], nextSelection[1]))),
      Math.max(0, Math.min(len, Math.max(nextSelection[0], nextSelection[1]))),
    ]
    pendingSelection.current = clamped
    selectionRef.current = clamped
    setDraft(clone)
    if (focus) select(clamped[0], clamped[1])
    else {
      updateCaretAffinity('downstream')
      setSelection(clamped)
    }
  }
  const flushDraft = (field: HTMLTextAreaElement, focus = true, allowAmend = true,
    range?: [number, number], historyLabel = '编辑富文本') => {
    if (!draftChanged()) return true
    if (editor.sessionGeneration !== session.current) return false
    const live = editor.state.doc.nodes[node.id]
    if (!live) return false
    const { edited, conflicts } = textDraftConflicts(latest.current, original.current, live)
    if (conflicts.size) return false
    const version = editor.state.version
    editor.update([node.id], (n, doc) => {
      const idsToCommit = new Set([
        ...(latest.current.textRuns?.map(run => run.fontId) ?? []),
        ...batchImportedIds.current,
      ])
      for (const id of idsToCommit) {
        const resource = id && draftFonts.current?.[id]
        if (resource) doc.fonts = withFontResource(doc.fonts, id, resource)
      }
      batchImportedIds.current.clear()
      if (edited.has('text')) {
        clearTextBinding(n)
        if (!n.connector) updateTextLayerTitle(n, latest.current.text)
        n.text = latest.current.text
      }
      if (edited.has('fontSize')) n.fontSize = latest.current.fontSize
      if (edited.has('textStyle')) {
        if (latest.current.textStyle) n.textStyle = latest.current.textStyle
        else delete n.textStyle
      }
      if (edited.has('textRuns')) n.textRuns = latest.current.textRuns
      storeRemappedSourceFonts(doc, n.id, editedSource.current)
      if (edited.has('text') || edited.has('fontSize') || edited.has('textStyle'))
        growStickyNoteToText(doc, n.id)
    }, historyLabel, undefined, allowAmend && newLayer && !newLayerCommitted.current)
    if (editor.state.version === version) return false
    if (newLayer) newLayerCommitted.current = true
    adopt(range ?? [field.selectionStart, field.selectionEnd], focus)
    return true
  }
  // Inspector edits during an active region selection become their own
  // undoable rich-text step on that subrange, never a whole-layer overwrite.
  applyActiveRangeStyleRef.current = (patch, range, label) => {
    if (done.current || composing.current || (isCurrent && !isCurrent())) return false
    const field = input.current
    if (!field || editor.sessionGeneration !== session.current) return false
    if (draftChanged() && !flushDraft(field, false, false, range, label)) return false
    style(patch, range, undefined, false)
    if (draftChanged()) flushDraft(field, false, false, range, label)
    return true
  }
  useEffect(() => {
    const activeSession: ActiveTextEditSession = {
      nodeId: node.id,
      editorSession: session.current,
      isActive: () => !done.current && !composing.current &&
        editor.sessionGeneration === session.current && (!isCurrent || isCurrent()),
      selection: () => selectionRef.current,
      applyStyle: (patch, range, label) => applyActiveRangeStyleRef.current(patch, range, label),
    }
    return registerActiveTextEdit(editor, activeSession)
  }, [editor, node.id])
  useEffect(() => {
    notifyActiveTextEditChanged(editor)
  }, [editor, selection[0], selection[1], draft])
  useEffect(() => {
    const scope = globalThis.document
    if (!scope || typeof scope.addEventListener !== 'function') return
    const onPointerDown = (event: Event) => {
      if (done.current || composing.current) return
      if (!isTextEditorInspectorTarget(event.target as Element | null)) return
      blurred.current = true
      inspectorInteraction.current = true
      const field = input.current
      if (field && draftChanged()) flushDraft(field, false)
    }
    scope.addEventListener('pointerdown', onPointerDown, true)
    return () => scope.removeEventListener('pointerdown', onPointerDown, true)
  }, [])
  const openToolbarFontPicker = () => {
    const trigger = toolbar.current?.querySelector<HTMLButtonElement>('.figma-font-trigger')
    if (trigger && !trigger.disabled) {
      trigger.focus({ preventScroll: true })
      trigger.click()
      return true
    }
    return openTypefaceSelect(typeface.current)
  }
  const applyTypography = (command: TypographyCommand, field: HTMLTextAreaElement) => {
    if (composing.current || done.current || pendingFont.current || isCurrent && !isCurrent()) return false
    const range: [number, number] = [field.selectionStart, field.selectionEnd]
    if (command === 'text-change-typeface') {
      if (!openToolbarFontPicker()) return false
      setSelection(range)
      return true
    }
    if (command === 'text-list-options') return requestSketchListOptionsDialog(editor)
    if (command === 'text-bold' || command === 'text-italic' || command === 'text-underline' || command === 'text-strikethrough') {
      formatShortcut(command === 'text-bold' ? 'b' : command === 'text-italic' ? 'i' : command === 'text-underline' ? 'u' : 'x', field)
      return true
    }
    if (!flushDraft(field, true, false)) return false
    if (isFigmaTextCommand(command)) {
      if (!commitFigmaTextCommand(editor, node.id, command, range)) return false
    } else {
      const version = editor.state.version
      editor.updateProperties([node.id], (target, draft) => editSketchTypography(target, draft, command, range), '修改文字排版')
      if (editor.state.version === version) return false
    }
    adopt(range)
    return true
  }
  useLayoutEffect(() => {
    const field = input.current
    if (!field) return
    return bindInlineTypography(editor, { field, apply: command => applyTypography(command, field), pasteRichText })
  })
  const geometry = useMemo(() => indexTextGeometry(layout, !!draft.textPath), [layout, draft.textPath])
  const verticalText = draft.textStyle?.writingMode === 'vertical' && !draft.textPath
  const verticalWrapped = verticalText && !!draft.textStyle?.wrap && draft.height > 0
  const flowStart = (g: { y: number; size: number; pathTransform?: Matrix }) => g.pathTransform ? g.y : g.y - g.size
  const flowEnd = (g: { y: number; size: number; advance: number; pathTransform?: Matrix }) =>
    g.pathTransform ? g.y + g.advance : g.y - g.size + g.advance
  const columnLeft = (line: TextLine) => {
    if (!verticalWrapped || !layout) return 0
    const index = layout.lines.indexOf(line)
    let x = 0
    for (let i = 0; i < index; i++) x += layout.lines[i].width
    return x
  }
  const point = (offset: number, lineHint?: TextLine, affinity: CaretAffinity = caretAffinity) => {
    const l = lineHint ?? geometry.line(offset, affinity)
    if (verticalText) {
      const columnX = l ? columnLeft(l) : 0
      const glyphs = l ? geometry.glyphs(l) : []
      const covering = glyphs.find(g => g.clusterEnd > offset)
      const anchor = covering ?? glyphs.at(-1)
      const boundary = covering ? flowStart(covering) : anchor ? flowEnd(anchor) : l?.y ?? 0
      const columnWidth = l?.width || draft.fontSize * 1.35
      return {
        x: columnX + columnWidth / 2,
        y: boundary,
        flat: { x: columnX, y: boundary },
        height: columnWidth,
        pose: undefined,
        vertical: true,
      }
    }
    const {covering, previous} = geometry.lookup(l, offset)
    let x: number
    let pose = covering?.pathTransform,
      poseY = covering?.baselineY,
      poseTop = covering?.top
    if (covering) {
      x = covering.rtl ? covering.right : covering.left
    } else {
      const prevCluster = previous
      if (prevCluster) {
        x = prevCluster.rtl ? prevCluster.left : prevCluster.right
        pose = prevCluster.pathTransform
        poseY = prevCluster.baselineY
        poseTop = prevCluster.top
      } else {
        const rtl = draft.textStyle?.direction === 'rtl'
        const align = draft.textStyle?.align ?? 'start'
        x = align === 'center' ? liveMeasuredWidth / 2 : (align === 'end' && !rtl) || (align === 'start' && rtl) ? liveMeasuredWidth : 0
      }
    }
    // Path glyphs keep the baseline as y=0 after pathTransform, so overlays
    // anchor at the line's glyph top relative to that baseline instead of
    // extending downward from it. Flat horizontal text keeps line.y.
    let y = l?.y || 0
    if (pose && poseY !== undefined)
      y = poseTop ?? (l ? l.baselineOffset !== undefined ? l.baselineOffset - l.height : l.y - poseY : -draft.fontSize * 0.8)
    const flat = { x, y }
    return { ...(pose ? apply(pose, flat) : flat), flat, height: l?.height || draft.fontSize * 1.35, pose, vertical: false }
  }
  const hitWithAffinity = (event: React.PointerEvent): { offset: number; affinity: CaretAffinity } => {
    const rect = root.current!.getBoundingClientRect()
    // SVG screen CTM includes all surrounding editor offsets and rotation.
    const svg = root.current!.querySelector('svg')!,
      ctm = svg.getScreenCTM()
    const p = ctm
      ? new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse())
      : { x: event.clientX - rect.x, y: event.clientY - rect.y }
    const allLines = layout?.lines ?? [], allGlyphs = layout?.glyphs ?? []
    if (verticalText) {
      if (!allLines.length) return { offset: 0, affinity: 'downstream' }
      let bestLine = allLines[0], bestScore = Infinity, columnX = 0
      for (const line of allLines) {
        const left = columnX
        if (verticalWrapped) columnX += line.width
        const dx = Math.max(left - p.x, p.x - (left + line.width), 0)
        const dy = Math.max(line.y - p.y, p.y - (line.y + line.height), 0)
        const score = Math.max(dx, dy)
        if (score < bestScore) { bestScore = score; bestLine = line }
      }
      const candidates = allGlyphs.filter(g => bestLine.start <= g.cluster && g.cluster < bestLine.end)
      let best = bestLine.end, distance = Infinity
      for (const g of candidates) {
        const d = Math.abs(flowStart(g) - p.y)
        if (d < distance) { distance = d; best = g.cluster }
      }
      const last = candidates.at(-1)
      if (last) {
        const d = Math.abs(flowEnd(last) - p.y)
        if (d < distance) { distance = d; best = bestLine.end }
      }
      const lineIdx = allLines.indexOf(bestLine)
      const affinity: CaretAffinity = best === bestLine.end && isSoftWrapBoundary(allLines, lineIdx) ? 'upstream' : 'downstream'
      return { offset: best, affinity }
    }
    const l = layout?.lines.reduce((best, l) =>
      Math.abs(l.y + l.height / 2 - p.y) < Math.abs(best.y + best.height / 2 - p.y) ? l : best,
    )
    const candidates = geometry.glyphs(l)
    let best = l?.start || 0,
      distance = Infinity
    for (const g of candidates) {
      const edges: [number, number][] = g.rtl
        ? [[g.x, g.clusterEnd], [g.x + g.advance, g.cluster]]
        : [[g.x, g.cluster], [g.x + g.advance, g.clusterEnd]]
      for (const [x, index] of edges) {
        const target = g.pathTransform ? apply(g.pathTransform, { x, y: g.y - g.size / 2 }) : { x, y: p.y }
        const d = Math.hypot(target.x - p.x, target.y - p.y)
        if (d < distance) { distance = d; best = index }
      }
    }
    const lineIdx = l && layout?.lines ? layout.lines.indexOf(l) : -1
    const affinity: CaretAffinity = l && best === l.end && isSoftWrapBoundary(layout?.lines ?? [], lineIdx) ? 'upstream' : 'downstream'
    return { offset: best, affinity }
  }
  const hit = (event: React.PointerEvent) => hitWithAffinity(event).offset
  const navigate = (e: React.KeyboardEvent) => {
    if (!layout || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
    // Read the live textarea selection. Programmatic caret moves and native
    // selection changes do not always run through onSelect before a chord.
    const field = input.current
    const liveStart = field?.selectionStart ?? selection[0]
    const liveEnd = field?.selectionEnd ?? selection[1]
    const backward = field?.selectionDirection === 'backward'
    const focus = backward ? liveStart : liveEnd
    const anchor = backward ? liveEnd : liveStart
    const focusGlyph = layout.glyphs.find(g => g.cluster <= focus && focus < g.clusterEnd)
      ?? layout.glyphs.find(g => g.clusterEnd === focus)
    const isRtl = focusGlyph ? !!focusGlyph.rtl : draft.textStyle?.direction === 'rtl'
    const visualStep = (key: string): -1 | 1 => (key === 'ArrowLeft' ? (isRtl ? 1 : -1) : (isRtl ? -1 : 1))
    const focusLineIndex = lineIndexAtOffset(layout.lines, focus, caretAffinityRef.current)
    const focusLine = layout.lines[focusLineIndex]
    let mixedLine = false
    let lineBaseRtl = draft.textStyle?.direction === 'rtl'
    if (focusLine && !verticalText) {
      let sawLtr = false, sawRtl = false
      let firstGlyph: { cluster: number; rtl?: boolean } | undefined
      for (const glyph of geometry.glyphs(focusLine)) {
        if (glyph.cluster < focusLine.start || glyph.cluster >= focusLine.end) continue
        if (glyph.rtl) sawRtl = true
        else sawLtr = true
        if (!firstGlyph || glyph.cluster < firstGlyph.cluster) firstGlyph = glyph
      }
      mixedLine = sawLtr && sawRtl
      if (draft.textStyle?.direction !== 'rtl' && draft.textStyle?.direction !== 'ltr') lineBaseRtl = !!firstGlyph?.rtl
    }
    let mixedAffinity: CaretAffinity = 'downstream'
    const mixedStep = (key: 'ArrowLeft' | 'ArrowRight', unit: 'grapheme' | 'word'): number | undefined => {
      if (!mixedLine || !focusLine || focus < focusLine.start || focus > focusLine.end) return undefined
      const boundaries = (line: TextLine) => unit === 'word'
        ? wordBoundaryOffsets(draft.text, line.start, line.end)
        : graphemeBoundaries(draft.text).filter(offset => offset >= line.start && offset <= line.end)
      const affinityFor = (offset: number, line: TextLine, index: number): CaretAffinity =>
        offset === line.end && isSoftWrapBoundary(layout.lines, index) ? 'upstream' : 'downstream'
      const next = adjacentVisualOffset(boundaries(focusLine), focus, key, offset => point(offset, focusLine).x)
      if (next !== focus) {
        mixedAffinity = affinityFor(next, focusLine, focusLineIndex)
        return next
      }
      // A clamped in-line result means we reached its visual edge, not
      // necessarily the end of the paragraph. Enter the adjacent line at its
      // matching visual edge, keeping the explicit shared wrap affinity.
      const forward = (key === 'ArrowRight') !== lineBaseRtl
      const index = focusLineIndex + (forward ? 1 : -1)
      const line = layout.lines[index]
      if (!line) { mixedAffinity = caretAffinityRef.current; return focus }
      const right = key === 'ArrowRight'
      let edge: number | undefined, edgeX = right ? Infinity : -Infinity
      for (const offset of boundaries(line)) {
        const x = point(offset, line).x
        if (edge === undefined || (right ? x < edgeX || (x === edgeX && offset < edge) : x > edgeX || (x === edgeX && offset > edge))) {
          edge = offset; edgeX = x
        }
      }
      const entered = edge ?? line.start
      mixedAffinity = affinityFor(entered, line, index)
      return entered
    }
    // ⌘/Ctrl + arrows, ⌥ + arrows. macOS moved these chords to the hidden
    // 1px textarea before this handler, where the line geometry is wrong.
    const primary = shortcutPlatform() === 'mac' ? e.metaKey : e.ctrlKey
    if (primary && !e.altKey) {
      e.preventDefault()
      let next = focus
      let nextAffinity: CaretAffinity = 'downstream'
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (shortcutPlatform() === 'mac') {
          const lineIdx = lineIndexAtOffset(layout.lines, focus, caretAffinityRef.current)
          const line = layout.lines[lineIdx]
          if ((e.key === 'ArrowLeft') !== lineBaseRtl) next = line?.start ?? 0
          else {
            next = line?.end ?? draft.text.length
            if (line && isSoftWrapBoundary(layout.lines, lineIdx)) nextAffinity = 'upstream'
          }
        } else {
          next = mixedStep(e.key, 'word') ?? adjacentWordBoundary(draft.text, focus, visualStep(e.key))
          nextAffinity = mixedAffinity
        }
      } else if (e.key === 'ArrowUp') next = 0
      else if (e.key === 'ArrowDown') next = draft.text.length
      else return
      select(e.shiftKey ? anchor : next, next, nextAffinity)
      return
    }
    if (e.altKey) {
      e.preventDefault()
      let next = focus
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        next = mixedStep(e.key, 'word') ?? adjacentWordBoundary(draft.text, focus, visualStep(e.key))
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        const paragraph = paragraphRangeAt(draft.text, focus)
        next = e.key === 'ArrowUp' ? paragraph[0] : paragraph[1]
      } else return
      select(e.shiftKey ? anchor : next, next, mixedAffinity)
      return
    }
    e.preventDefault()
    let next = focus
    let nextAffinity: CaretAffinity = 'downstream'
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      if (!e.shiftKey && liveStart !== liveEnd) {
        if (!verticalText) {
          const startX = point(liveStart).x, endX = point(liveEnd).x
          next = e.key === 'ArrowLeft'
            ? (startX <= endX ? liveStart : liveEnd)
            : (startX >= endX ? liveStart : liveEnd)
        } else next = (e.key === 'ArrowLeft') !== isRtl ? liveStart : liveEnd
      } else {
        next = mixedStep(e.key, 'grapheme') ?? adjacentGraphemeBoundary(draft.text, focus, visualStep(e.key))
        nextAffinity = mixedAffinity
      }
    } else {
      const i = lineIndexAtOffset(layout.lines, focus, caretAffinityRef.current),
        targetIndex = Math.max(
          0,
          Math.min(
            layout.lines.length - 1,
            i + (e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0),
          ),
        ),
        line = layout.lines[targetIndex]
      if (e.key === 'Home') next = line.start
      else if (e.key === 'End') {
        next = line.end
        if (isSoftWrapBoundary(layout.lines, targetIndex)) nextAffinity = 'upstream'
      } else {
        const x = point(focus, layout.lines[i], caretAffinityRef.current).x
        let distance = Infinity
        for (const candidate of graphemeBoundaries(draft.text)) {
          if (candidate < line.start || candidate > line.end) continue
          const d = Math.abs(point(candidate, line).x - x)
          if (d < distance) {
            distance = d
            next = candidate
          }
        }
        if (next === line.end && isSoftWrapBoundary(layout.lines, targetIndex)) nextAffinity = 'upstream'
      }
    }
    select(e.shiftKey ? anchor : next, next, nextAffinity)
  }
  const caret = point(
    input.current?.selectionDirection === 'backward' ? selection[0] : selection[1],
  ),
    fill = draft.fills[0]?.color || '#222222'
  const verticalSelection = layout && verticalText
    ? layout.glyphs.filter(g => g.cluster < selection[1] && g.clusterEnd > selection[0]).map(g => {
        const line = geometry.line(g.cluster)
        const columnX = line ? columnLeft(line) : 0
        const start = flowStart(g), end = flowEnd(g)
        return { x: columnX, y: start, width: line?.width || g.advance, height: Math.max(0, end - start), pose: undefined }
      })
    : null
  // Auto-width text grows past its authored box while typing. The edit surface
  // must cover the laid-out glyphs so a click after the original width still
  // lands in the editor instead of closing it.
  const surfaceWidth = Math.max(liveMeasuredWidth, layout?.width || 0),
    surfaceHeight = Math.max(liveMeasuredHeight, layout?.height || 0)
  const displayMatrix = uprightTextMatrix(matrix, surfaceWidth, surfaceHeight)
  const screenScale = Math.max(1e-9, Math.hypot(displayMatrix[0], displayMatrix[1]), Math.hypot(displayMatrix[2], displayMatrix[3]))
  const caretWidth = 1 / Math.max(1e-9, Math.hypot(displayMatrix[0], displayMatrix[1]))
  const caretThickness = 1 / Math.max(1e-9, Math.hypot(displayMatrix[2], displayMatrix[3]))
  const borderWidth = 1 / screenScale
  // The run covering the selection start feeds the toolbar defaults; runs
  // without an explicit fontId/weight inherit the node's text style.
  const activeRun = draft.textRuns?.find(
    (r) => r.start <= selection[0] && selection[0] < Math.max(r.end, r.start + 1),
  )
  const linkedRunAtCaret = selection[0] === selection[1]
    ? draft.textRuns?.find(run => !!run.link && run.start <= selection[0] && selection[0] < run.end)
    : undefined
  const pendingAtCaret = selection[0] === selection[1] && typingStyle.current?.offset === selection[0]
    ? typingStyle.current.patch
    : undefined
  const runFontId = pendingAtCaret?.fontId ?? activeRun?.fontId ?? '',
    effectiveRunFontId = runFontId || draft.textStyle?.fontId || 'default',
    runColor = pendingAtCaret?.color ?? activeRun?.color ?? fill,
    runWeight = pendingAtCaret?.weight ?? activeRun?.weight ?? draft.textStyle?.weight ?? 400,
    effectiveRunFontMeta = stagedFonts?.[effectiveRunFontId] ?? document.fonts?.[effectiveRunFontId],
    runItalic =
      pendingAtCaret?.italic ??
      activeRun?.italic ??
      draft.textStyle?.italic ??
      (effectiveRunFontMeta
        ? splitFamilyAndStyle(effectiveRunFontMeta.family ?? '', effectiveRunFontMeta.postscript).italic
        : false),
    runUnderline = !!(pendingAtCaret?.underline ?? activeRun?.underline),
    runStrikethrough = !!(pendingAtCaret?.strikethrough ?? activeRun?.strikethrough),
    styleUnitScale = editor.state.doc.nodes[node.id] ? propertyUnits(editor.state.doc, node.id).style : 1,
    runFontSize = (pendingAtCaret?.fontSize ?? activeRun?.fontSize ?? draft.fontSize) * styleUnitScale,
    runLetterSpacing = pendingAtCaret?.letterSpacing ?? activeRun?.letterSpacing ?? draft.textStyle?.letterSpacing ?? 0,
    runBaselineOffset = pendingAtCaret?.baselineOffset ?? activeRun?.baselineOffset ?? 0,
    runVariations = pendingAtCaret?.variations ?? (activeRun?.variations !== undefined ? activeRun.variations : draft.textStyle?.variations) ?? [],
    rawRunColor = pendingAtCaret?.color ?? activeRun?.color ?? fill,
    runColorHex = /^#[0-9a-f]{6}$/i.test(rawRunColor) ? rawRunColor : '#222222',
    runLink = pendingAtCaret?.link ?? linkedRunAtCaret?.link ?? activeRun?.link ?? '',
    runAlign = draft.textStyle?.align ?? 'start'
  const hasRange = selection[0] < selection[1]
  const segments = hasRange ? selectionRunSegments(draft, selection[0], selection[1]) : []
  const rangeValues = <T,>(pick: (run: TextRun | undefined) => T) => segments.map(pick)
  const fontSizeMixed = hasRange && mixedSelectionValues(rangeValues(run => run?.fontSize ?? draft.fontSize))
  const weightMixed = hasRange && mixedSelectionValues(rangeValues(run => run?.weight ?? draft.textStyle?.weight ?? 400))
  const fontIdMixed = hasRange && mixedSelectionValues(rangeValues(run => run?.fontId ?? draft.textStyle?.fontId ?? 'default'))
  const italicMixed = hasRange && mixedSelectionValues(rangeValues(run => !!(run?.italic ?? draft.textStyle?.italic ?? false)))
  const underlineMixed = hasRange && mixedSelectionValues(rangeValues(run => !!run?.underline))
  const strikeMixed = hasRange && mixedSelectionValues(rangeValues(run => !!run?.strikethrough))
  const alignMixed = hasRange && mixedSelectionValues(rangeValues(run => run?.paragraph?.align ?? draft.textStyle?.align ?? 'start'))
  const letterSpacingMixed = hasRange && mixedSelectionValues(rangeValues(run => run?.letterSpacing ?? draft.textStyle?.letterSpacing ?? 0))
  const baselineOffsetMixed = hasRange && mixedSelectionValues(rangeValues(run => run?.baselineOffset ?? 0))
  const inlineFontAxes = (parseEmbeddedFontVariations(effectiveRunFontMeta)?.axes ?? [])
    .filter(axis => !axis.hidden && axis.tag !== 'wght')
  const [fontSizeDraft, setFontSizeDraft] = useState<string | null>(null)
  const fontSizeDraftRef = useRef<string | null>(null)
  const setFontSizeInputDraft = (value: string | null) => {
    fontSizeDraftRef.current = value
    setFontSizeDraft(value)
  }
  const [fontWeightDraft, setFontWeightDraft] = useState<string | null>(null)
  const [letterSpacingDraft, setLetterSpacingDraft] = useState<string | null>(null)
  const [baselineOffsetDraft, setBaselineOffsetDraft] = useState<string | null>(null)
  // Live-previewed toolbar fields keep their own draft boundary so Escape
  // can undo that preview without cancelling the whole canvas edit.
  type ToolbarPreviewEdit = {
    before: DesignNode
    beforeTyping: typeof typingStyle.current
    beforeSource: typeof editedSource.current
    last: DesignNode
    lastTyping: typeof typingStyle.current
  }
  const weightEdit = useRef<ToolbarPreviewEdit | null>(null)
  const letterSpacingEdit = useRef<ToolbarPreviewEdit | null>(null)
  const baselineOffsetEdit = useRef<ToolbarPreviewEdit | null>(null)
  const previewToolbarStyle = (
    slot: { current: ToolbarPreviewEdit | null },
    patch: Parameters<typeof patchStyle>[0],
  ) => {
    if (!slot.current || slot.current.last !== latest.current || slot.current.lastTyping !== typingStyle.current) {
      slot.current = {
        before: latest.current, beforeTyping: typingStyle.current, beforeSource: editedSource.current,
        last: latest.current, lastTyping: typingStyle.current,
      }
    }
    patchStyle(patch, selection, undefined, false)
    slot.current.last = latest.current
    slot.current.lastTyping = typingStyle.current
  }
  const cancelToolbarPreviewEdit = (
    slot: { current: ToolbarPreviewEdit | null },
    clearDraft: () => void,
  ) => {
    const edit = slot.current
    slot.current = null
    clearDraft()
    if (!edit || latest.current !== edit.last || typingStyle.current !== edit.lastTyping) return
    latest.current = edit.before
    editedSource.current = edit.beforeSource
    typingStyle.current = edit.beforeTyping
    setDraft(edit.before)
    setTypingStyleRevision(v => v + 1)
    pendingEditsChanged(editor)
  }
  const [linkDraft, setLinkDraft] = useState<string | null>(null)
  useEffect(() => {
    if (!linkPromptOpen || !linkInput.current) return
    linkInput.current.focus({ preventScroll: true })
    linkInput.current.select()
  }, [linkPromptOpen])
  const linkDraftRef = useRef<string | null>(null)
  const setLinkInputDraft = (value: string | null) => {
    linkDraftRef.current = value
    setLinkDraft(value)
  }
  const commitLink = (value: string, restoreFocus: boolean): boolean => {
    const trimmed = value.trim()
    const linkedRun = selection[0] === selection[1]
      ? latest.current.textRuns?.find(run => !!run.link && run.start <= selection[0] && selection[0] < run.end)
      : undefined
    const target: [number, number] = linkedRun ? [linkedRun.start, linkedRun.end] : selection
    const applyLink = (link: string | undefined) => {
      if (linkedRun) style({ link }, target, undefined, false)
      else patchStyle({ link }, target, undefined, false)
    }
    if (trimmed === '') {
      applyLink(undefined)
      setLinkInputDraft(null)
      setLinkPromptOpen(false)
      setError('')
      if (restoreFocus) select(...selection)
      return true
    }
    const link = normalizeSafePrototypeUrl(trimmed)
    if (!link) {
      setError('请输入 HTTP(S) 或邮件链接')
      return false
    }
    applyLink(link)
    setLinkInputDraft(null)
    setLinkPromptOpen(false)
    setError('')
    if (restoreFocus) select(...selection)
    return true
  }
  const [textContextMenu, setTextContextMenu] = useState<{ x: number; y: number; range: [number, number] } | null>(null)
  const textContextOpen = useRef(false)
  textContextOpen.current = !!textContextMenu
  const fontSizeInput = useRef<HTMLInputElement>(null)
  const fontWeightInput = useRef<HTMLInputElement>(null)
  const letterSpacingInput = useRef<HTMLInputElement>(null)
  const baselineOffsetInput = useRef<HTMLInputElement>(null)
  const linkInput = useRef<HTMLInputElement>(null)
  const replaceSelectionText = (range: [number, number], inserted: string, plain = false) => {
    const [start, end] = range
    const current = latest.current
    const safeStart = Math.max(0, Math.min(current.text.length, start))
    const safeEnd = Math.max(safeStart, Math.min(current.text.length, end))
    const n = structuredClone(current)
    const source = editedSource.current ?? originalSource
    let fonts = replaceTextRange(n, safeStart, safeEnd, inserted, source)
    if (plain && inserted.length > 0) {
      fonts = styleTextRange(n, safeStart, safeStart + inserted.length, {
        fontId: undefined,
        fontSize: undefined,
        weight: undefined,
        italic: undefined,
        underline: undefined,
        strikethrough: undefined,
        color: undefined,
        link: undefined,
      }, fonts ?? source) ?? fonts
    }
    if (fonts) editedSource.current = fonts
    latest.current = n
    const caretOffset = safeStart + inserted.length
    pendingSelection.current = [caretOffset, caretOffset]
    setDraft(n)
    pendingEditsChanged(editor)
    setError('')
    select(caretOffset, caretOffset)
  }
  const pasteRichText = (parsed: ParsedRichText) => {
    const field = input.current
    if (!field || composing.current || done.current || pendingFont.current || (isCurrent && !isCurrent())) return false
    const range: [number, number] = beforeInputRange.current ?? [field.selectionStart, field.selectionEnd]
    const [start, end] = range
    const current = latest.current
    const safeStart = Math.max(0, Math.min(current.text.length, start))
    const safeEnd = Math.max(safeStart, Math.min(current.text.length, end))
    const n = structuredClone(current)
    const source = editedSource.current ?? originalSource
    let fonts = replaceTextRange(n, safeStart, safeEnd, parsed.text, source)
    if (parsed.text.length > 0) {
      fonts = styleTextRange(n, safeStart, safeStart + parsed.text.length, {
        fontId: undefined, fontSize: undefined, weight: undefined, italic: undefined,
        underline: undefined, strikethrough: undefined, color: undefined, link: undefined,
      }, fonts ?? source) ?? fonts
      for (const run of parsed.runs) {
        const runStart = safeStart + run.start, runEnd = safeStart + run.end
        if (runStart >= runEnd) continue
        try {
          fonts = styleTextRange(n, runStart, runEnd, richTextRunPatch(run, !!editor.state.doc.colorManagement), fonts ?? source) ?? fonts
        } catch {
          // A clipboard run boundary that falls inside a grapheme is skipped.
        }
      }
    }
    if (fonts) editedSource.current = fonts
    latest.current = n
    const caretOffset = safeStart + parsed.text.length
    pendingSelection.current = [caretOffset, caretOffset]
    setDraft(n)
    pendingEditsChanged(editor)
    setError('')
    select(caretOffset, caretOffset)
    return true
  }
  const applyTextCase = (textCase: 'original' | 'upper' | 'lower' | 'title', range: [number, number]) => {
    const field = input.current
    if (!field || composing.current || done.current || pendingFont.current || (isCurrent && !isCurrent())) return
    if (textCase === 'original' || textCase === 'upper' || textCase === 'lower') {
      const cmd = textCase === 'original' ? 'text-case-none' : textCase === 'upper' ? 'text-case-upper' : 'text-case-lower'
      select(range[0], range[1])
      applyTypography(cmd, field)
      return
    }
    select(range[0], range[1])
    if (!flushDraft(field)) return
    const version = editor.state.version
    editor.updateProperties([node.id], (target, doc) => {
      if (doc.schemaVersion < 15) doc.schemaVersion = 15
      if (range[0] === range[1] || (range[0] === 0 && range[1] === target.text.length)) {
        applyWholeTextStyle(target, { textCase: 'title' })
      } else {
        storeRemappedSourceFonts(doc, target.id, styleTextRange(target, range[0], range[1], { textCase: 'title' }, sourceFonts(doc, target)))
      }
    }, '修改文字大小写')
    if (editor.state.version !== version) adopt(range)
  }
  const closeTextContextMenu = (restoreRange?: [number, number]) => {
    textContextOpen.current = false
    setTextContextMenu(null)
    if (restoreRange && !done.current) select(restoreRange[0], restoreRange[1])
  }
  useEffect(() => {
    const activeEl = globalThis.document?.activeElement
    if (activeEl !== fontSizeInput.current) setFontSizeInputDraft(null)
    if (activeEl !== fontWeightInput.current) setFontWeightDraft(null)
    if (activeEl !== letterSpacingInput.current) setLetterSpacingDraft(null)
    if (activeEl !== baselineOffsetInput.current) setBaselineOffsetDraft(null)
    if (activeEl !== linkInput.current) setLinkInputDraft(null)
  }, [selection[0], selection[1], runFontSize, runWeight, runLetterSpacing, runBaselineOffset, runLink])
  // Matrix maps document coordinates into canvas CSS pixels. Only the anchor
  // uses it: controls remain outside the transformed text surface.
  const selectionPoint = point(selection[0])
  const screenAnchor = apply(displayMatrix, selectionPoint)
  const boxCorners = [
    apply(displayMatrix, { x: 0, y: 0 }),
    apply(displayMatrix, { x: surfaceWidth, y: 0 }),
    apply(displayMatrix, { x: surfaceWidth, y: surfaceHeight }),
    apply(displayMatrix, { x: 0, y: surfaceHeight }),
  ]
  const boxTopY = Math.min(...boxCorners.map(c => c.y))
  const boxBottomY = Math.max(...boxCorners.map(c => c.y))
  const uiModeNow = interfacePreference.getSnapshot().uiMode
  // Figma inline editing keeps the canvas clear for plain text. The rich
  // toolbar appears for an explicit range, an existing link, or a request to
  // edit a link (⌘K). Sketch keeps its always-visible formatting bar.
  const showToolbar = uiModeNow === 'sketch' || hasRange || linkPromptOpen || !!linkedRunAtCaret
  const floatingToolbar = typeof globalThis.document !== 'undefined'
    ? globalThis.document.querySelector<HTMLElement>('.canvas-workspace > .floating-toolbar')
    : null
  const floatingToolbarHeight = floatingToolbar
    ? (floatingToolbar.getBoundingClientRect().height > 0
      ? Math.ceil(floatingToolbar.getBoundingClientRect().height + 24)
      : (uiModeNow === 'figma' ? 72 : 8))
    : 8
  const topClearance = uiModeNow === 'sketch' ? 60 : 8
  const toolbarWidth = Math.min(toolbarSize.width, Math.max(0, viewport.width - 16))
  const toolbarLeft = Math.max(8, Math.min(viewport.width - toolbarWidth - 8, screenAnchor.x))
  const preferredTop = boxTopY - toolbarSize.height - 8
  const maxTop = Math.max(topClearance, viewport.height - toolbarSize.height - floatingToolbarHeight)
  const toolbarTop = Math.max(topClearance, Math.min(maxTop,
    preferredTop >= topClearance ? preferredTop : boxBottomY + 8))
  const setAlign = (align: 'start' | 'center' | 'end') => {
    const n = structuredClone(latest.current)
    setTextAlignment(n, align, selection[0] < selection[1] ? selection : 'all')
    latest.current = n
    setDraft(n)
    pendingEditsChanged(editor)
  }
  const commitFontSizeDraft = (raw: string | null) => {
    const pending = fontSizeDraftRef.current
    if (pending === null) return
    setFontSizeInputDraft(null)
    const value = raw ?? pending
    const parsed = Number(value)
    if (value.trim() !== '' && Number.isFinite(parsed) && parsed > 0) {
      const clamped = Math.max(1, Math.min(4096, parsed / styleUnitScale))
      patchStyle({ fontSize: clamped }, selection, undefined, false)
    }
  }
  return (
    <div
      ref={root}
      className="rich-text-editor"
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.defaultPrevented && !composing.current && !e.nativeEvent.isComposing && e.target !== input.current) {
          e.preventDefault()
          if (!finish(false, true) && !pendingFont.current) finish(true, true)
        }
      }}
      onFocus={() => { diagnostic.event(InputPhase.focus); blurred.current = false; inspectorInteraction.current = false }}
      onBlur={(e) => {
        const related = e.relatedTarget as Element | null
        if (textContextOpen.current || related?.closest('.text-edit-context-menu')) return
        const active = globalThis.document?.activeElement ?? null
        if (isTextEditorPopoverTarget(related) || isTextEditorPopoverTarget(active)) {
          blurred.current = true
          return
        }
        if (isTextEditorInspectorTarget(related) || isTextEditorInspectorTarget(active)) {
          diagnostic.event(InputPhase.blur)
          blurred.current = true
          inspectorInteraction.current = true
          const field = input.current
          if (!composing.current && field) flushDraft(field, false)
          return
        }
        if (!root.current?.contains(related)) { diagnostic.event(InputPhase.blur); blurred.current = true; inspectorInteraction.current = false; finish() }
      }}
    >
      {showToolbar && <div
        ref={toolbar}
        className="rich-text-toolbar"
        data-testid="canvas-text-toolbar"
        role="toolbar"
        aria-label={tr('文字格式')}
        style={{ zIndex: 21, left: toolbarLeft, top: toolbarTop, maxWidth: Math.max(0, viewport.width - 16), maxHeight: Math.max(0, viewport.height - topClearance - 8), pointerEvents: 'auto' }}
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) e.preventDefault()
        }}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) e.preventDefault()
        }}
      >
        <button type="button" title={tr('下划线')} aria-label={tr('下划线')} aria-pressed={underlineMixed ? 'mixed' : runUnderline} onClick={() => {
          const field = input.current
          if (field) formatShortcut('u', field)
        }}>
          <span className="rich-text-format-underline" aria-hidden="true">U</span>
        </button>
        <button type="button" title={tr('删除线')} aria-label={tr('删除线')} aria-pressed={strikeMixed ? 'mixed' : runStrikethrough} onClick={() => {
          const field = input.current
          if (field) formatShortcut('x', field)
        }}>
          <span className="rich-text-format-strike" aria-hidden="true">S</span>
        </button>
        <button type="button" title={tr('粗体')} aria-label={tr('粗体')} aria-pressed={weightMixed ? 'mixed' : runWeight >= 600} onClick={() => {
          const field = input.current
          if (field) formatShortcut('b', field)
        }}>
          <strong>B</strong>
        </button>
        <button type="button" title={tr('斜体')} aria-label={tr('斜体')} aria-pressed={italicMixed ? 'mixed' : runItalic} onClick={() => {
          const field = input.current
          if (field) formatShortcut('i', field)
        }}>
          <em>I</em>
        </button>
        {(() => {
          const isRtl = draft.textStyle?.direction === 'rtl'
          const alignButtons = isRtl
            ? ([['end', '左对齐', '⫷'], ['center', '居中对齐', '≡'], ['start', '右对齐', '⫸']] as const)
            : ([['start', '左对齐', '⫷'], ['center', '居中对齐', '≡'], ['end', '右对齐', '⫸']] as const)
          return alignButtons.map(([align, label, glyph]) => (
            <button key={label} type="button" title={tr(label)} aria-label={tr(label)} aria-pressed={alignMixed ? 'mixed' : runAlign === align}
              onClick={() => setAlign(align)}>{glyph}</button>
          ))
        })()}
        <button
          type="button"
          onClick={() =>
            patchStyle({ underline: false, strikethrough: false, color: undefined, link: undefined })
          }
        >
          {tr('清除装饰')}
        </button>
        <ColorSwatchPicker
          label={tr('选中文字颜色')}
          value={runColor}
          portalContainer={root.current}
          commitPending={false}
          onBeforeOpen={sync}
          onChange={(color) => patchStyle({ color }, selection, undefined, false)}
        />
        <input
          ref={fontSizeInput}
          aria-label={tr('选中文字字号')}
          type="number"
          min={styleUnitScale}
          max={4096 * styleUnitScale}
          placeholder={fontSizeMixed && fontSizeDraft === null ? tr('混合') : undefined}
          value={fontSizeDraft ?? (fontSizeMixed ? '' : String(Number(runFontSize.toFixed(2))))}
          onChange={(e) => setFontSizeInputDraft(e.target.value)}
          onBlur={(e) => commitFontSizeDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && !composing.current) {
              e.preventDefault()
              e.stopPropagation()
              setFontSizeInputDraft(null)
              select(...selection)
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              commitFontSizeDraft(e.currentTarget.value)
              select(...selection)
            }
          }}
        />
        <FigmaFontPicker
          variant="toolbar"
          portalContainer={root.current}
          editor={editor}
          docFonts={document.fonts}
          draftFonts={stagedFonts}
          activeFontId={effectiveRunFontId}
          activeWeight={runWeight}
          activeItalic={runItalic}
          allowInherit
          isInherited={runFontId === ''}
          mixed={fontIdMixed}
          onSelectResolved={applyToolbarFont}
          onSelectInherit={clearToolbarFont}
          onImportFiles={importToolbarFonts}
          onBeforeOpen={sync}
          onRestoreFocus={() => select(...selection)}
        />
        <FigmaFontStyleSelect
          variant="toolbar"
          editor={editor}
          docFonts={document.fonts}
          draftFonts={stagedFonts}
          activeFontId={effectiveRunFontId}
          activeWeight={runWeight}
          activeItalic={runItalic}
          mixed={weightMixed || italicMixed || fontIdMixed}
          onSelectResolved={applyToolbarFont}
        />
        <AppSelect
          triggerRef={typeface}
          ariaLabel={tr('选中文字字体')}
          tabIndex={-1}
          className="sr-only-typeface-select"
          menuClassName="rich-text-editor-font-menu"
          value={runFontId}
          options={[
            { value: '', label: tr('跟随文本样式') },
            ...fontFaceSelectOptions,
          ]}
          onChange={next => void chooseFont(next)}
          onTriggerKeyDown={e => {
            if (e.key !== 'Escape' || e.nativeEvent.isComposing || interfacePreference.getSnapshot().uiMode !== 'sketch') return
            e.preventDefault()
            e.stopPropagation()
            select(...selection)
          }}
        />
        <input
          ref={fontWeightInput}
          aria-label={tr('选中文字字重')}
          type="number"
          min={1}
          max={1000}
          placeholder={weightMixed && fontWeightDraft === null ? tr('混合') : undefined}
          value={fontWeightDraft ?? (weightMixed ? '' : String(runWeight))}
          onChange={(e) => {
            const raw = e.target.value
            setFontWeightDraft(raw)
            const parsed = Number(raw)
            if (raw.trim() !== '' && Number.isFinite(parsed) && parsed >= 1) {
              previewToolbarStyle(weightEdit, { weight: Math.min(1000, Math.max(1, parsed)) })
            }
          }}
          onBlur={() => { weightEdit.current = null; setFontWeightDraft(null) }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && !composing.current) {
              e.preventDefault()
              e.stopPropagation()
              cancelToolbarPreviewEdit(weightEdit, () => setFontWeightDraft(null))
              select(...selection)
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              weightEdit.current = null
              e.preventDefault()
              setFontWeightDraft(null)
              select(...selection)
            }
          }}
        />
        <input
          ref={letterSpacingInput}
          data-testid="rich-text-letter-spacing"
          aria-label={extraCopy.letterSpacingAria}
          title={extraCopy.letterSpacingTitle}
          type="number"
          min={-1000}
          max={1000}
          step={0.1}
          placeholder={letterSpacingMixed && letterSpacingDraft === null ? tr('混合') : undefined}
          value={letterSpacingDraft ?? (letterSpacingMixed ? '' : String(Number(runLetterSpacing.toFixed(2))))}
          onChange={(e) => {
            const raw = e.target.value
            setLetterSpacingDraft(raw)
            const parsed = Number(raw)
            if (raw.trim() !== '' && Number.isFinite(parsed)) {
              previewToolbarStyle(letterSpacingEdit, { letterSpacing: Math.max(-1000, Math.min(1000, parsed)) })
            }
          }}
          onBlur={() => { letterSpacingEdit.current = null; setLetterSpacingDraft(null) }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && !composing.current) {
              e.preventDefault()
              e.stopPropagation()
              cancelToolbarPreviewEdit(letterSpacingEdit, () => setLetterSpacingDraft(null))
              select(...selection)
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              letterSpacingEdit.current = null
              e.preventDefault()
              setLetterSpacingDraft(null)
              select(...selection)
            }
          }}
        />
        <input
          ref={baselineOffsetInput}
          data-testid="rich-text-baseline-offset"
          aria-label={extraCopy.baselineAria}
          title={extraCopy.baselineTitle}
          type="number"
          min={-4096}
          max={4096}
          step={1}
          placeholder={baselineOffsetMixed && baselineOffsetDraft === null ? tr('混合') : undefined}
          value={baselineOffsetDraft ?? (baselineOffsetMixed ? '' : String(Number(runBaselineOffset.toFixed(2))))}
          onChange={(e) => {
            const raw = e.target.value
            setBaselineOffsetDraft(raw)
            const parsed = Number(raw)
            if (raw.trim() !== '' && Number.isFinite(parsed)) {
              const value = Math.max(-4096, Math.min(4096, parsed))
              previewToolbarStyle(baselineOffsetEdit, { baselineOffset: value === 0 ? undefined : value })
            }
          }}
          onBlur={() => { baselineOffsetEdit.current = null; setBaselineOffsetDraft(null) }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && !composing.current) {
              e.preventDefault()
              e.stopPropagation()
              cancelToolbarPreviewEdit(baselineOffsetEdit, () => setBaselineOffsetDraft(null))
              select(...selection)
            } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              baselineOffsetEdit.current = null
              e.preventDefault()
              setBaselineOffsetDraft(null)
              select(...selection)
            }
          }}
        />
        <button type="button" data-testid="rich-text-superscript"
          title={extraCopy.superscript}
          aria-label={extraCopy.superscript}
          aria-pressed={!baselineOffsetMixed && runBaselineOffset > 0}
          onClick={() => {
            const field = input.current
            if (!field) return
            if (field.selectionStart < field.selectionEnd) applyTypography('text-baseline-superscript', field)
            else {
              const active = !baselineOffsetMixed && runBaselineOffset > 0
              const value = active
                ? 0
                : Math.max(1, Math.round((activeRun?.fontSize ?? draft.fontSize) * TEXT_SCRIPT_BASELINE_RATIO * 1000) / 1000)
              patchStyle({ baselineOffset: value }, selection, undefined, false)
            }
          }}>x²</button>
        <button type="button" data-testid="rich-text-subscript"
          title={extraCopy.subscript}
          aria-label={extraCopy.subscript}
          aria-pressed={!baselineOffsetMixed && runBaselineOffset < 0}
          onClick={() => {
            const field = input.current
            if (!field) return
            if (field.selectionStart < field.selectionEnd) applyTypography('text-baseline-subscript', field)
            else {
              const active = !baselineOffsetMixed && runBaselineOffset < 0
              const value = active
                ? 0
                : -Math.max(1, Math.round((activeRun?.fontSize ?? draft.fontSize) * TEXT_SCRIPT_BASELINE_RATIO * 1000) / 1000)
              patchStyle({ baselineOffset: value }, selection, undefined, false)
            }
          }}>x₂</button>
        {inlineFontAxes.map(axis => {
          const currentValue = runVariations.find(v => v.tag === axis.tag)?.value ?? axis.default
          return (
            <label key={axis.tag} className="fvar-axis-row rich-text-axis">
              <span>{axis.name} ({axis.tag}): {Math.round(currentValue * 100) / 100}</span>
              <input
                type="range"
                data-testid={`fvar-axis-slider-${axis.tag}`}
                aria-label={`${axis.name} (${axis.tag})`}
                min={axis.min}
                max={axis.max}
                step={axis.max - axis.min <= 10 ? 0.1 : 1}
                value={Math.max(axis.min, Math.min(axis.max, currentValue))}
                onChange={(e) => {
                  const value = Number(e.currentTarget.value)
                  if (!Number.isFinite(value)) return
                  const current = pendingAtCaret?.variations ?? (activeRun?.variations !== undefined ? activeRun.variations : draft.textStyle?.variations) ?? []
                  const next = current.some(v => v.tag === axis.tag)
                    ? current.map(v => v.tag === axis.tag ? { tag: axis.tag, value } : v)
                    : [...current, { tag: axis.tag, value }]
                  patchStyle({ variations: next.slice(0, 16) }, selection, undefined, false)
                }}
              />
            </label>
          )
        })}
        <input
          ref={linkInput}
          aria-label={tr('文字链接')}
          type="url"
          placeholder="https://…"
          value={linkDraft ?? runLink}
          onChange={(e) => setLinkInputDraft(e.target.value)}
          onBlur={() => {
            const draft = linkDraftRef.current
            if (draft !== null) commitLink(draft, false)
            else {
              setLinkDraft(null)
              setLinkPromptOpen(false)
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setLinkInputDraft(null)
              setLinkPromptOpen(false)
              setError('')
              select(...selection)
              return
            }
            if (e.key !== 'Enter') return
            e.preventDefault()
            e.stopPropagation()
            commitLink(e.currentTarget.value, true)
          }}
        />
        <button type="button" onClick={() => {
          const draft = linkDraftRef.current
          if (draft !== null && !commitLink(draft, false)) return
          finish(false, true)
        }}>
          {tr('完成')}
        </button>
        <button type="button" onClick={() => finish(true, true)}>
          {tr('取消')}
        </button>
      </div>}
      <div
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        transformOrigin: '0 0',
        transform: `matrix(${displayMatrix.join(',')})`,
        width: surfaceWidth,
        minHeight: surfaceHeight,
        zIndex: 20,
        background: 'transparent',
        pointerEvents: 'auto',
      }}
      >
      <svg
        width={surfaceWidth}
        height={surfaceHeight}
        style={{ overflow: 'visible', display: 'block' }}
        onPointerDown={(e) => {
          if (e.button !== 0 || (anchor.current && anchor.current.pointerId !== e.pointerId)) return
          e.preventDefault()
          const hitResult = hitWithAffinity(e)
          const at = hitResult.offset
          // Pointer events report detail 0 in Chromium, so a 400 ms click run
          // at the same grapheme is the reliable double/triple click signal.
          const previous = clickRun.current
          const now = globalThis.performance?.now?.() ?? Date.now()
          const count = e.detail > 1
            ? e.detail
            : previous.offset === at && now - previous.at <= 400 ? previous.count + 1 : 1
          clickRun.current = { at: now, offset: at, count }
          // Double click selects the platform word, triple click the whole
          // paragraph. A drag after either still extends from that anchor.
          const span = count >= 3
            ? paragraphRangeAt(draft.text, at)
            : count === 2 ? wordRangeAt(draft.text, at) : null
          const backward = input.current?.selectionDirection === 'backward'
          const offset = e.shiftKey ? (backward ? selection[1] : selection[0]) : span ? span[0] : at
          anchor.current = { offset, pointerId: e.pointerId }
          select(offset, span ? span[1] : at, span || e.shiftKey ? 'downstream' : hitResult.affinity)
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          const active = anchor.current
          if (active && active.pointerId === e.pointerId) select(active.offset, hit(e))
        }}
        onPointerUp={(e) => {
          if (anchor.current?.pointerId === e.pointerId) anchor.current = null
        }}
        onPointerCancel={(e) => {
          if (anchor.current?.pointerId === e.pointerId) anchor.current = null
        }}
        onLostPointerCapture={(e) => {
          if (anchor.current?.pointerId === e.pointerId) anchor.current = null
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          anchor.current = null
          if (done.current || composing.current) return
          const field = input.current
          const liveRange: [number, number] = field
            ? [field.selectionStart, field.selectionEnd]
            : selection
          textContextOpen.current = true
          setTextContextMenu({ x: e.clientX, y: e.clientY, range: liveRange })
        }}
      >
        <rect
          data-testid="canvas-text-edit-border"
          x={0}
          y={0}
          width={surfaceWidth}
          height={surfaceHeight}
          fill="none"
          stroke="#7755dd"
          strokeWidth={borderWidth}
          pointerEvents="none"
        />
        {layout && (verticalSelection ?? selectionRects(layout.glyphs, selection, offset => {
          const line = geometry.line(offset, caretAffinity)
          return draft.textPath || !line ? point(offset) : { flat: { y: line.y }, height: line.height }
        })).map(({ x, y, width, height, pose }, i) =>
          <rect key={i} x={x} y={y} width={width} height={height} transform={pose ? matrixString(pose) : undefined} fill="#0d99ff" fillOpacity={.2} />
        )}
        {selection[0] === selection[1] && (caret.vertical
          ? <rect x={caret.flat.x} y={caret.flat.y - caretThickness / 2} width={caret.height} height={caretThickness} transform={caret.pose?matrixString(caret.pose):undefined} fill="#7755dd" />
          : <rect x={caret.flat.x} y={caret.flat.y} width={caretWidth} height={caret.height} transform={caret.pose?matrixString(caret.pose):undefined} fill="#7755dd" />)}
      </svg>
      <textarea
        ref={input}
        aria-label={tr('画布文字编辑')}
        data-canvas-text-editor=""
        onFocus={() => setLinkPromptOpen(false)}
        value={compositionText ?? draft.text}
        spellCheck={uiMode === 'figma' ? figmaSpellCheck : true}
        style={{
          position: 'absolute',
          left: caret.vertical ? caret.flat.x : caret.x,
          top: caret.vertical ? caret.flat.y : caret.y,
          width: caret.vertical ? caret.height : 1,
          height: caret.vertical ? 1 : caret.height,
          opacity: 0,
          padding: 0,
          border: 0,
          resize: 'none',
        }}
        onChange={(e) => {
          if (composing.current || (e.nativeEvent as InputEvent)?.isComposing) {
            setCompositionText(e.target.value)
            selectionRef.current = [e.target.selectionStart, e.target.selectionEnd]
            setSelection([e.target.selectionStart, e.target.selectionEnd])
            return
          }
          if (e.target.value === latest.current.text) {
            beforeInputRange.current = null
            sync()
            return
          }
          const prefs = interfacePreference.getSnapshot()
          const inputType = (e.nativeEvent as InputEvent)?.inputType
          if (
            prefs.uiMode === 'figma' &&
            prefs.figmaSmartQuotes &&
            (!inputType || inputType === 'insertText') &&
            e.target.selectionStart === e.target.selectionEnd
          ) {
            const rawCaret = e.target.selectionStart
            const smart = applySmartTypographyEdit(
              latest.current.text,
              e.target.value,
              rawCaret,
              beforeInputRange.current,
            )
            if (smart) {
              const consumedBefore = rawCaret - smart.caret
              const replaceStart = Math.max(0, rawCaret - 1 - consumedBefore)
              e.target.value = smart.text
              e.target.setSelectionRange(smart.caret, smart.caret)
              change(smart.text, { replaceStart, styledStart: replaceStart, styledEnd: smart.caret })
              return
            }
          }
          change(e.target.value)
        }}
        onSelect={() => {
          if (composing.current) {
            if (input.current) {
              selectionRef.current = [input.current.selectionStart, input.current.selectionEnd]
              setSelection([input.current.selectionStart, input.current.selectionEnd])
            }
            return
          }
          sync()
        }}
        onCompositionStart={(e) => {
          diagnostic.start(); diagnostic.event(InputPhase.compositionStart)
          composing.current = true
          const target = e?.currentTarget
          compositionRange.current = beforeInputRange.current ?? (target ? [target.selectionStart, target.selectionEnd] : [latest.current.text.length, latest.current.text.length])
          setCompositionText(target ? target.value : latest.current.text)
          pendingEditsChanged(editor)
        }}
        onCompositionEnd={(e) => {
          diagnostic.event(InputPhase.compositionEnd)
          composing.current = false
          setCompositionText(null)
          if (compositionRange.current) {
            beforeInputRange.current = compositionRange.current
            compositionRange.current = null
          }
          const committedValue = e?.currentTarget ? e.currentTarget.value : latest.current.text
          if (committedValue !== latest.current.text) {
            change(committedValue)
          } else {
            pendingEditsChanged(editor)
            sync()
          }
          if (blurred.current) {
            if (inspectorInteraction.current) {
              if (input.current) flushDraft(input.current, false)
            } else finish()
          }
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || composing.current || e.nativeEvent.keyCode === 229) return
          const sketch = interfacePreference.getSnapshot().uiMode === 'sketch'
          if (sketch && matchesTypefaceShortcut(e.nativeEvent)) {
            const { selectionStart, selectionEnd } = e.currentTarget
            if (openToolbarFontPicker()) {
              e.preventDefault()
              setSelection([selectionStart, selectionEnd])
            }
            return
          }
          const letter = e.key.toLowerCase()
          const primary = shortcutPlatform() === 'mac' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
          if (primary && !e.altKey && ((!e.shiftKey && letter === 'k') || (e.shiftKey && letter === 'u' && !sketch)) && e.nativeEvent.keyCode !== 229) {
            e.preventDefault()
            if (e.repeat || done.current || (isCurrent && !isCurrent())) return
            const field = e.currentTarget
            const range: [number, number] = [field.selectionStart, field.selectionEnd]
            clearMovedTypingStyle(range[0], range[1])
            setSelection(range)
            setLinkPromptOpen(true)
            const target = linkInput.current
            if (target) {
              target.focus({ preventScroll: true })
              target.select()
            }
            return
          }
          if (primary && !e.altKey && e.nativeEvent.keyCode !== 229 && (
            (!e.shiftKey && ['b', 'i', 'u'].includes(letter)) ||
            (e.shiftKey && letter === 'x')
          )) {
            e.preventDefault()
            if (!e.repeat && !done.current && (!isCurrent || isCurrent())) formatShortcut(letter, e.currentTarget)
            return
          }
          const snapshot = interfacePreference.getSnapshot()
          if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
            const range: [number, number] = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]
            const pendingPara = range[0] === range[1] && typingStyle.current?.offset === range[0]
              ? typingStyle.current.patch.paragraph
              : undefined
            const inList = pendingPara?.list !== undefined
              ? pendingPara.list !== 'none'
              : textSelectionIsList(latest.current, range)
            // Tab inside a list indents its paragraphs. It must never move
            // focus out of the editor and close the edit session.
            if (inList) {
              e.preventDefault()
              if (e.repeat || done.current || (isCurrent && !isCurrent())) return
              const dir: 1 | -1 = e.shiftKey ? -1 : 1
              if (flushDraft(e.currentTarget) && commitListIndent(editor, node.id, range, dir)) {
                adopt(range)
                return
              }
              if (range[0] === range[1]) {
                const currentNode = latest.current
                const spans = paragraphSpans(currentNode.text)
                const span = [...spans].reverse().find(s => s.start <= range[0] && range[0] <= s.end)
                if (span && span.start === span.end) {
                  const kind = (pendingPara?.list && pendingPara.list !== 'none' ? pendingPara.list : undefined)
                    ?? listKindAt(currentNode, span.start)
                  if (kind) {
                    const prevLevel = pendingPara?.listLevel ?? levelAt(currentNode, span.start)
                    const nextLevel = Math.max(0, Math.min(4, prevLevel + dir))
                    const existingPending = typingStyle.current?.offset === range[0] ? typingStyle.current.patch : {}
                    typingStyle.current = {
                      offset: range[0],
                      patch: {
                        ...existingPending,
                        paragraph: { ...paragraphBase(currentNode, pendingPara), list: kind, listLevel: nextLevel },
                      },
                    }
                    pendingEditsChanged(editor)
                  }
                }
              }
              return
            }
            if (findTableCellContext(editor.state.doc, node.id)) {
              e.preventDefault()
              e.stopPropagation()
              if (e.repeat || done.current || (isCurrent && !isCurrent())) return
              if (!flushDraft(e.currentTarget)) return
              const nextCellTextId = stepTableCellTextId(editor, node.id, e.shiftKey ? -1 : 1, snapshot.locale)
              if (nextCellTextId && onNavigateCell) {
                done.current = true
                pendingEditsChanged(editor)
                onNavigateCell(nextCellTextId)
              }
              return
            }
            // Plain text has no list/table target for Tab: insert a literal
            // tab at the caret and keep focus/selection inside the editor.
            e.preventDefault()
            if (done.current || (isCurrent && !isCurrent())) return
            replaceSelectionText(range, '\t')
            return
          }
          if (primary && !e.altKey && letter === 'z') {
            e.preventDefault()
            if (e.repeat || done.current || (isCurrent && !isCurrent())) return
            const range: [number, number] = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]
            // Pending caret formatting (e.g. Cmd+B before typing) cancels on
            // Undo without popping the preceding committed text step.
            if (!e.shiftKey && !draftChanged() && typingStyle.current) {
              typingStyle.current = null
              setTypingStyleRevision(v => v + 1)
              pendingEditsChanged(editor)
              return
            }
            // Commit the draft as its own history entry (never amending the
            // initial text-creation step) so Cmd+Z reverts only the recent
            // text/style change instead of deleting a newly created text layer (#5036).
            if (!flushDraft(e.currentTarget, true, false)) return
            if (e.shiftKey) editor.redo()
            else editor.undo()
            adopt(range)
            return
          }
          const shortcut = resolveShortcut(e.nativeEvent, {
            profile: getShortcutProfile(), platform: shortcutPlatform(),
            uiMode: snapshot.uiMode,
            ...(snapshot.uiMode === 'figma' ? { keyboardLayout: snapshot.figmaKeyboardLayout } : {}),
            profileExplicit: isShortcutProfileExplicit(),
          })?.command
          const ignoreFigmaTextShortcuts = snapshot.uiMode === 'figma' && snapshot.figmaIgnoreTextShortcuts
          if (shortcut && isFigmaTextCommand(shortcut) && !ignoreFigmaTextShortcuts) {
            e.preventDefault()
            if ((e.repeat && !figmaTextCommandRepeats(shortcut)) || done.current || (isCurrent && !isCurrent())) return
            applyTypography(shortcut, e.currentTarget)
            return
          }
          if (shortcut && ((isTextAlignment(shortcut) && (sketch || (!ignoreFigmaTextShortcuts && shortcutPlatform() === 'windows'))) ||
              (sketch && isSketchTypographyCommand(shortcut)))) {
            if (applyTypography(shortcut, e.currentTarget)) e.preventDefault()
            return
          }
          if (!sketch && !ignoreFigmaTextShortcuts && (shortcut === 'bring-forward' || shortcut === 'send-backward')) {
            e.preventDefault()
            if (e.repeat || done.current || (isCurrent && !isCurrent())) return
            const range: [number, number] = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]
            const direction = shortcut === 'bring-forward' ? 1 : -1
            if (!flushDraft(e.currentTarget)) return
            const current = editor.state.doc.nodes[node.id]
            if (current && textSelectionIsList(current, range)) {
              if (commitListIndent(editor, node.id, range, direction)) adopt(range)
            } else editor.reorder(direction > 0 ? 'forward' : 'backward')
            return
          }
          if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.nativeEvent.isComposing && !composing.current) {
            const range: [number, number] = [e.currentTarget.selectionStart, e.currentTarget.selectionEnd]
            if (range[0] === range[1] && !done.current && (!isCurrent || isCurrent())) {
              const currentNode = latest.current
              const pendingPara = typingStyle.current?.offset === range[0] ? typingStyle.current.patch.paragraph : undefined
              const spans = paragraphSpans(currentNode.text)
              const span = [...spans].reverse().find(s => s.start <= range[0] && range[0] <= s.end)
              const activeKind = pendingPara?.list !== undefined
                ? (pendingPara.list === 'none' ? undefined : pendingPara.list)
                : (span ? listKindAt(currentNode, span.start) : undefined)
              if (span && activeKind) {
                if (span.start === span.end) {
                  // Enter on an empty list line exits the list cleanly.
                  e.preventDefault()
                  const next = structuredClone(currentNode)
                  exitListOnEmptyParagraph(next, range[0])
                  latest.current = next
                  setDraft(next)
                  typingStyle.current = null
                  pendingEditsChanged(editor)
                  return
                }
                const curLevel = pendingPara?.listLevel ?? levelAt(currentNode, span.start)
                if (curLevel > 0) {
                  const existingPending = typingStyle.current?.offset === range[0] ? typingStyle.current.patch : {}
                  typingStyle.current = {
                    offset: range[0] + 1,
                    patch: {
                      ...existingPending,
                      paragraph: { ...paragraphBase(currentNode, pendingPara), list: activeKind, listLevel: curLevel },
                    },
                  }
                }
              }
            }
          }
          navigate(e)
          if (e.key === 'Escape') {
            e.preventDefault()
            if (!finish(false, true) && !pendingFont.current) finish(true, true)
          }
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault()
            if (e.repeat || done.current) return
            if (onPrimaryEnter) {
              if (finish(false, true)) onPrimaryEnter()
              return
            }
            finish(false, true)
          }
        }}
      />
      </div>
      {error && <div role="alert" className="rich-text-error" style={{ position: 'absolute', left: toolbarLeft, top: toolbarTop + toolbarSize.height, pointerEvents: 'auto' }}>{tr(error)}</div>}
      {textContextMenu && (() => {
        const [selStart, selEnd] = textContextMenu.range
        const hasRange = selEnd > selStart
        const en = locale === 'en'
        const readClipboard = async () => {
          try {
            return await navigator.clipboard?.readText?.() ?? ''
          } catch {
            return ''
          }
        }
        const writeClipboard = (textValue: string) => {
          try {
            void navigator.clipboard?.writeText?.(textValue)
          } catch {
            // Clipboard permission may be unavailable in restricted contexts.
          }
        }
        return (
          <ActionContextMenu
            className="text-edit-context-menu"
            point={{ x: textContextMenu.x, y: textContextMenu.y }}
            label={en ? 'Text editing' : '文字编辑'}
            onClose={() => closeTextContextMenu(textContextMenu.range)}
          >
            <button type="button" role="menuitem" data-menu-command="cut" disabled={!hasRange}
              onClick={() => {
                const slice = latest.current.text.slice(selStart, selEnd)
                closeTextContextMenu()
                writeClipboard(slice)
                replaceSelectionText([selStart, selEnd], '')
              }}>
              {en ? 'Cut' : '剪切'}
            </button>
            <button type="button" role="menuitem" data-menu-command="copy" disabled={!hasRange}
              onClick={() => {
                const slice = latest.current.text.slice(selStart, selEnd)
                writeClipboard(slice)
                closeTextContextMenu([selStart, selEnd])
              }}>
              {en ? 'Copy' : '复制'}
            </button>
            <button type="button" role="menuitem" data-menu-command="paste"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu()
                void readClipboard().then(clip => {
                  if (done.current) return
                  if (clip) replaceSelectionText(targetRange, clip, false)
                  else select(targetRange[0], targetRange[1])
                })
              }}>
              {en ? 'Paste' : '粘贴'}
            </button>
            <button type="button" role="menuitem" data-menu-command="paste-plain"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu()
                void readClipboard().then(clip => {
                  if (done.current) return
                  const normalized = clip.replace(/\r\n?/g, '\n')
                  if (normalized) replaceSelectionText(targetRange, normalized, true)
                  else select(targetRange[0], targetRange[1])
                })
              }}>
              {en ? 'Paste as plain text' : '粘贴为纯文本'}
            </button>
            <div role="separator" />
            <button type="button" role="menuitem" data-menu-command="text-bullet-list"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu(targetRange)
                const field = input.current
                if (field) applyTypography('text-bullet-list', field)
              }}>
              {en ? 'Bulleted list' : '项目符号列表'}
            </button>
            <button type="button" role="menuitem" data-menu-command="text-numbered-list"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu(targetRange)
                const field = input.current
                if (field) applyTypography('text-numbered-list', field)
              }}>
              {en ? 'Numbered list' : '编号列表'}
            </button>
            <button type="button" role="menuitem" data-menu-command="text-list-none"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu(targetRange)
                const field = input.current
                if (field) applyTypography('text-list-none', field)
              }}>
              {en ? 'No list' : '清除列表'}
            </button>
            <div role="separator" />
            <button type="button" role="menuitem" data-menu-command="text-case-upper"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu()
                applyTextCase('upper', targetRange)
              }}>
              {en ? 'UPPERCASE' : '全部大写'}
            </button>
            <button type="button" role="menuitem" data-menu-command="text-case-lower"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu()
                applyTextCase('lower', targetRange)
              }}>
              {en ? 'lowercase' : '全部小写'}
            </button>
            <button type="button" role="menuitem" data-menu-command="text-case-title"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu()
                applyTextCase('title', targetRange)
              }}>
              {en ? 'Title Case' : '词首大写'}
            </button>
            <button type="button" role="menuitem" data-menu-command="text-case-none"
              onClick={() => {
                const targetRange: [number, number] = [selStart, selEnd]
                closeTextContextMenu()
                applyTextCase('original', targetRange)
              }}>
              {en ? 'Original case' : '原始大小写'}
            </button>
            <div role="separator" />
            <button type="button" role="menuitem" data-menu-command="outline-stroke"
              onClick={() => {
                closeTextContextMenu()
                if (finish(false, true)) void dispatchEditorCommand(editor, 'outline-stroke')
              }}>
              {en ? 'Outline Text' : '文字转轮廓'}
            </button>
          </ActionContextMenu>
        )
      })()}
    </div>
  )
}

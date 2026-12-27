import { useActiveTextEditRange } from './active-text-edit'
import { SketchSelect } from './SketchSelect'
import { usePropertyText, translateProperty } from './property-interface-messages'
import { HostFileInput } from './HostFileInput'
import {
  clampListLevel,
  listLevelPreviewMarker,
  MAX_LIST_LEVEL,
  MAX_OPENTYPE_FEATURES,
  openTypeFeatureState,
  openTypeGroupsForFont,
  setOpenTypeFeature,
} from './typography-advanced'
import { parseEmbeddedFontGsub } from './font-gsub'
import { UnitNumberField } from './UnitNumberField'
import { propertyUnits, styleUnitDescription } from './property-units'
import { SystemFontPicker } from './SystemFontPicker'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { AlignLeft, AlignCenter, AlignRight, AlignJustify } from 'lucide-react'
import { FontManagementPanel } from './FontManagementPanel'
import { applySelectionFont, unmatchedEditableSourceFontUsage } from './font-management'
import { commitPendingEdits, pendingEditsChanged, registerPendingEdit } from './pending-edits'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useEditorPanelSlice, useEditorReadOnly } from './editor-selectors'
import { figmaDevMode, useFigmaDevMode } from './figma-dev-mode'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { ImportOwner, importStep } from './import-ownership'
import { isBundledCjkTypeface, isBundledTypeface, loadBundledCjkTypeface, loadBundledTypeface } from './bundled-import-fonts'
import { splitFamilyAndStyle } from './font-family-groups'
import { FigmaFontPicker, FigmaFontStyleSelect, useHostLocalFonts, type ResolvedFontSelection } from './FigmaFontPicker'
import { resolveListedFace } from './font-catalog'
import { FONT_IMPORT_ACCEPT, MAX_DOCUMENT_FONT_RESOURCES, installAndApplyImportedFonts, parseImportedFontFiles } from './font-file-import'
import { pickedFilesToFiles } from './host-picked-files'
import { desktopBridge } from './desktop'
import { FontFaceOptions } from './FontFaceOptions'
import { defaultTextStyle, defaultSizing, type DesignDocument, type DesignNode, type TextRun, type TextStyle, type TextParagraph } from './model'
import type { Editor } from './engine'
import { MixedNumberField } from './MixedNumberField'
import { NumberField } from './fields'
import { PropertyVariableSlot } from './PropertyVariableSlot'
import { MenuSelect } from './MenuSelect'
import type { ReactNode } from 'react'
import { applyWholeTextStyle, applyTextBaselineOffsetToRange, applyTextStyleToRange, styleTextRange, wholeTextCase, wholeTextRunValues } from './text'
import { sourceFonts, sourceNameResolved, storeRemappedSourceFonts, unmatchedSourceFontRequests } from './font-matching'
import { beginSharedStyleEdit, beginTextRunsEdit, detachEditedTextRuns, detachEditedTextStyle } from './inspector-style-edit'
import { parseEmbeddedFontVariations } from './font-fvar'
import { editSketchTypography, type SketchTypographyCommand } from './sketch-typography'
import { validOpenTypeFeature } from './opentype-features'
import { unbindTextStylePatch } from './node-bindings'

/** Comma-separated draft -> string[]; empty items drop at save time only. */
export function parseCommaList(text: string) {
  return text.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
}

export { unmatchedSourceFonts as unmatchedSketchFonts } from './font-matching'
/** Kernel limits: at most 16 toggles, each at most 32 characters. */
export function featuresIssue(items: string[], locale: 'zh-CN' | 'en' = 'zh-CN') {
  if (items.length > 16) return translateProperty('特性最多 16 项', locale)
  const long = items.find((item) => item.length > 32)
  if (long) return locale === 'en' ? `Feature ${long} exceeds 32 characters` : `特性 ${long} 超过 32 字符`
  const invalid = items.find((item) => !validOpenTypeFeature(item))
  return invalid ? `${translateProperty('OpenType 特性格式无效', locale)}: ${invalid}` : ''
}
/** Fallback ids must resolve like fontId: "default" or a document font. */
export function fallbacksIssue(items: string[], fonts: Record<string, unknown> | undefined, locale: 'zh-CN' | 'en' = 'zh-CN') {
  if (items.length > 16) return translateProperty('后备字体最多 16 项', locale)
  const missing = items.find((id) => id !== 'default' && !(fonts && Object.hasOwn(fonts, id)))
  return missing ? (locale === 'en' ? `Font resource ${missing} does not exist` : `字体资源 ${missing} 不存在`) : ''
}
/** Variation axes are 4-character alphanumeric tags; wght follows font weight. */
export const variationTagValid = (tag: string) => /^[a-zA-Z0-9]{4}$/.test(tag) && tag !== 'wght'
export function variationsIssue(rows: { tag: string; value: string }[], locale: 'zh-CN' | 'en' = 'zh-CN') {
  const filled = rows.filter((r) => r.tag.trim() !== '' || r.value.trim() !== '')
  if (filled.length > 16) return translateProperty('变体轴最多 16 项', locale)
  const seen = new Set<string>()
  for (const row of filled) {
    const tag = row.tag.trim()
    const rawValue = row.value.trim()
    if (tag === 'wght') return translateProperty('wght 由字重字段控制', locale)
    if (!variationTagValid(tag)) return translateProperty('轴标签需为 4 位字母或数字', locale)
    if (seen.has(tag)) return locale === 'en' ? `Duplicate axis tag ${tag}` : `变体轴标签 ${tag} 重复`
    seen.add(tag)
    const num = Number(rawValue)
    if (rawValue === '' || !Number.isFinite(num) || Math.abs(num) > 10000)
      return locale === 'en' ? `Axis ${tag || '?'} has an invalid value` : `轴 ${tag || '?'} 的数值无效`
  }
  return ''
}
function wholeTextItalic(node: DesignNode): boolean {
  if (!node.text.length || !node.textRuns?.length) return false
  let covered = 0
  for (const run of node.textRuns) {
    if (run.start !== covered || !run.italic) return false
    covered = run.end
  }
  return covered === node.text.length
}
type TextParagraphRange = { start: number; end: number }
const MAX_PARAGRAPH_OPTIONS = 200
/** Scan once and retain only the selectable paragraph ranges. The reducer UI
 * never needs the full text of every paragraph in a huge layer. */
function scanTextParagraphs(text: string): { ranges: TextParagraphRange[]; total: number } {
  const ranges: TextParagraphRange[] = []
  let total = 0
  const pattern = /[^\r\n\u2028\u2029]*(?:\r\n|[\r\n\u2028\u2029]|$)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text))) {
    if (!match[0].length) break
    total++
    if (ranges.length <= MAX_PARAGRAPH_OPTIONS)
      ranges.push({ start: match.index, end: match.index + match[0].length })
  }
  return { ranges, total }
}
function mergeListDelta(current: readonly string[] | undefined, base: readonly string[], next: readonly string[], cap: number) {
  const baseSet = new Set(base)
  const nextSet = new Set(next)
  const removed = new Set(base.filter(item => !nextSet.has(item)))
  const added = next.filter(item => !baseSet.has(item))
  const merged = (current ?? []).filter(item => !removed.has(item))
  for (const item of added) {
    if (!merged.includes(item) && merged.length < cap) merged.push(item)
  }
  return merged
}
function mergeVariationsDelta(
  current: readonly { tag: string; value: number }[] | undefined,
  base: readonly { tag: string; value: number }[],
  next: readonly { tag: string; value: number }[],
) {
  const baseMap = new Map(base.map(v => [v.tag, v.value]))
  const nextMap = new Map(next.map(v => [v.tag, v.value]))
  const removed = new Set([...baseMap.keys()].filter(tag => !nextMap.has(tag)))
  const changed = next.filter(v => !baseMap.has(v.tag) || baseMap.get(v.tag) !== v.value)
  const merged = (current ?? []).filter(v => !removed.has(v.tag)).map(v => ({ ...v }))
  for (const axis of changed) {
    const existing = merged.find(v => v.tag === axis.tag)
    if (existing) existing.value = axis.value
    else if (merged.length < 16) merged.push({ ...axis })
  }
  return merged
}
type VariationRow = { tag: string; value: string }
type LineHeightMode = 'auto' | 'percent' | 'pixels'
export function TextStylePanel({
  editor,
  node,
  ids,
  fontSizeField,
}: {
  editor: Editor
  node: DesignNode
  ids: string[]
  fontSizeField?: ReactNode
}) {
  const { uiMode, figmaPropertyLabels, letterSpacingUnits } = useInterfacePreferences()
  const activeTextRange = useActiveTextEditRange(editor, node.kind === 'text' ? node.id : undefined)
  const applyStyle = (target: DesignNode, patch: Partial<TextStyle>, draft?: DesignDocument) => {
    if (activeTextRange && target.kind === 'text') {
      const whole = target.text.length === 0 || (activeTextRange[0] <= 0 && activeTextRange[1] >= target.text.length)
      if (whole) unbindTextStylePatch(target, patch)
      const fonts = applyTextStyleToRange(target, activeTextRange[0], activeTextRange[1], patch, draft ? sourceFonts(draft, target) : undefined)
      if (draft && fonts) storeRemappedSourceFonts(draft, target.id, fonts)
    } else {
      unbindTextStylePatch(target, patch)
      applyWholeTextStyle(target, patch)
    }
  }
  const letterSpacingUnit = letterSpacingUnits[uiMode]
  const setLetterSpacingUnit = (unit: 'px' | 'percent') =>
    interfacePreference.set({ letterSpacingUnits: { ...letterSpacingUnits, [uiMode]: unit } })
  const showPropertyLabels = uiMode === 'figma' && figmaPropertyLabels
  const [paragraphIndex, setParagraphIndex] = useState(0)
  const paragraphScan = useMemo(() => scanTextParagraphs(node.text), [node.text])
  const paragraphs = paragraphScan.ranges
  const paragraphCount = paragraphScan.total
  const paragraphRange = paragraphs[Math.min(paragraphIndex, Math.max(0, paragraphCount - 1))]
  const paragraph: TextParagraph = paragraphRange && node.textRuns?.find(r => r.start <= paragraphRange.start && paragraphRange.start < r.end)?.paragraph
    || { align: node.textStyle?.align ?? 'start', minimumLineHeight: 0, maximumLineHeight: 0, spacing: node.textStyle?.paragraphSpacing ?? 0, indent: node.textStyle?.paragraphIndent ?? 0 }
  const updateParagraph = (patch: Partial<TextParagraph>) => {
    if (!paragraphRange || !canMutateText()) return
    editor.updateProperties(ids, (n, draft) => {
      if (n.kind !== 'text') return
      const targetScan = scanTextParagraphs(n.text)
      if (!targetScan.total) return
      const targetRange = targetScan.ranges[Math.min(paragraphIndex, targetScan.total - 1)]
      if (!targetRange) return
      const existing: TextParagraph = n.textRuns?.find(r => r.start <= targetRange.start && targetRange.start < r.end)?.paragraph
        || { align: n.textStyle?.align ?? 'start', minimumLineHeight: 0, maximumLineHeight: 0, spacing: n.textStyle?.paragraphSpacing ?? 0, indent: n.textStyle?.paragraphIndent ?? 0 }
      const alignmentOnly = Object.keys(patch).length > 0 && Object.keys(patch).every(k => k === 'align')
      const runsEdit = uiMode === 'figma' && !alignmentOnly ? beginTextRunsEdit(n) : undefined
      const fonts = styleTextRange(n, targetRange.start, targetRange.end,
        { paragraph: { ...existing, ...patch } }, sourceFonts(draft, n))
      storeRemappedSourceFonts(draft, n.id, fonts)
      if (runsEdit) detachEditedTextRuns(n, runsEdit)
    }, '修改段落样式')
  }
  const { locale, tr } = usePropertyText()
  // Match the Inspector's camera-independent, bounded preview cadence. A
  // direct full-state subscription would rebuild these controls on every pan.
  const doc = useEditorPanelSlice(editor, panel => panel.doc, Object.is)
  const readOnly = useEditorReadOnly(editor)
  const devMode = useFigmaDevMode()
  const parents = editor.parentMap(doc)
  const protectedScope = createProtectedNodeScope(doc, parents)
  const targetIds = ids.length ? ids : [node.id]
  const protectedTarget = isProtectedPage(doc, editor.state.page) ||
    targetIds.some(id => !!doc.nodes[id] && protectedNodeReason(doc, id, protectedScope) !== null)
  const editBlocked = readOnly || (uiMode === 'figma' && devMode) || protectedTarget
  const canMutateText = () => {
    if (editor.readOnly || (uiMode === 'figma' && figmaDevMode())) return false
    const liveDoc = editor.state.doc
    if (isProtectedPage(liveDoc, editor.state.page)) return false
    const liveParents = editor.parentMap(liveDoc)
    const liveScope = createProtectedNodeScope(liveDoc, liveParents)
    return !targetIds.some(id => !!liveDoc.nodes[id] && protectedNodeReason(liveDoc, id, liveScope) !== null)
  }
  const units = propertyUnits(doc, node.id, parents)
  const styleDescription = styleUnitDescription(doc, [node.id], parents)
  const rawUnmatchedRequests = useMemo(() => unmatchedSourceFontRequests(doc, node), [doc, node])
  const localFonts = useHostLocalFonts(rawUnmatchedRequests.some((req) => !req.digest))
  const unmatchedFonts = useMemo(() => {
    const unresolved = new Set<string>()
    for (const req of rawUnmatchedRequests) {
      if (unresolved.has(req.name)) continue
      if (req.digest || !resolveListedFace(req.name, localFonts)) unresolved.add(req.name)
    }
    return [...unresolved]
  }, [rawUnmatchedRequests, localFonts])
  const [imports] = useState(() => new ImportOwner())
  useEffect(() => { imports.activate(); return () => imports.dispose() }, [imports])
  const [detachFontStyle, setDetachFontStyle] = useState(false)
  const fontTargetsKey = ids.join('\0')
  useLayoutEffect(() => { imports.invalidate(); setDetachFontStyle(false) }, [imports, editor, fontTargetsKey])
  const file = useRef<HTMLInputElement>(null)
  const variationAxesRef = useRef<HTMLDivElement>(null)
  const variationRowsRef = useRef<HTMLDivElement>(null)
  const pickingFonts = useRef(false)
  const variationAxisGesture = useRef<{ pointer: number; session: number } | null>(null)
  const style = { ...defaultTextStyle(), ...node.textStyle }
  const textCase = wholeTextCase(node)
  const fontIdValues = wholeTextRunValues(node, run => run?.fontId ?? style.fontId)
  const fontIdMixed = fontIdValues.length > 1
  const alignValues = wholeTextRunValues(node, run => run?.paragraph?.align ?? style.align)
  const alignMixed = alignValues.length > 1
  const lineHeightMode: LineHeightMode = style.lineHeightAuto ? 'auto' : style.lineHeightPixels !== undefined ? 'pixels' : 'percent'
  // Drafts for the comma-list fields stay local until blur; the effect
  // re-syncs them whenever the committed value moves (undo, other panels).
  const featuresValue = (style.features ?? []).join(',')
  const fallbacksValue = (style.fallbacks ?? []).join(',')
  const variationsValue = JSON.stringify(style.variations ?? [])
  const [featuresDraft, setFeaturesDraft] = useState(featuresValue)
  const [fallbacksDraft, setFallbacksDraft] = useState(fallbacksValue)
  const [variationRows, setVariationRows] = useState<VariationRow[]>(() =>
    (style.variations ?? []).map((v) => ({ tag: v.tag, value: String(v.value) })),
  )
  useEffect(() => setFeaturesDraft(featuresValue), [featuresValue])
  useEffect(() => setFallbacksDraft(fallbacksValue), [fallbacksValue])
  useEffect(
    () => setVariationRows((style.variations ?? []).map((v) => ({ tag: v.tag, value: String(v.value) }))),
    [variationsValue],
  )
  const featuresItems = parseCommaList(featuresDraft),
    featuresHint = featuresIssue(featuresItems, locale)
  const fallbacksItems = parseCommaList(fallbacksDraft),
    fallbacksHint = fallbacksIssue(fallbacksItems, doc.fonts, locale)
  const variationsHint = variationsIssue(variationRows, locale)
  useEffect(() => {
    const input = file.current
    const onCancel = () => imports.invalidate()
    input?.addEventListener('cancel', onCancel)
    return () => input?.removeEventListener('cancel', onCancel)
  })
  const update = (patch: Partial<TextStyle>) => {
    if (!canMutateText()) return
    editor.updateProperties(
      ids,
      (n, draft) => {
        const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
        applyStyle(n, patch, draft)
        if (patch.wrap !== undefined) {
          n.sizing = {
            ...defaultSizing(),
            ...n.sizing,
            width: n.sizing?.width === 'fill' ? 'fill' : (patch.wrap ? 'fixed' : 'hug'),
            height: n.sizing?.height === 'fill' ? 'fill' : 'hug',
          }
        }
        // A local typography edit replaces a linked Figma text style in the
        // same history entry instead of being overwritten by resolve_node.
        // Figma text styles do not carry horizontal or vertical alignment (#3142).
        const patchKeys = Object.keys(patch)
        const alignmentOnly = patchKeys.length > 0 && patchKeys.every(k => k === 'align' || k === 'verticalAlign')
        if (styleEdit && !alignmentOnly) detachEditedTextStyle(n, styleEdit, true)
      },
      '修改文字排版',
    )
  }
  const runValuesForActiveRange = <T,>(pick: (run: TextRun | undefined) => T): T[] => {
    if (!activeTextRange || activeTextRange[0] >= activeTextRange[1]) return wholeTextRunValues(node, pick)
    const cuts = new Set<number>([activeTextRange[0], activeTextRange[1]])
    for (const run of node.textRuns ?? []) {
      if (run.end <= activeTextRange[0] || run.start >= activeTextRange[1]) continue
      cuts.add(Math.max(activeTextRange[0], run.start))
      cuts.add(Math.min(activeTextRange[1], run.end))
    }
    const points = [...cuts].sort((a, b) => a - b)
    const values = new Set<T>()
    for (let index = 0; index + 1 < points.length; index++) {
      const from = points[index], to = points[index + 1]
      if (from >= to) continue
      values.add(pick(node.textRuns?.find(run => run.start <= from && from < run.end)))
    }
    return [...values]
  }
  const applyBaselineCommand = (command: SketchTypographyCommand) => {
    if (!canMutateText()) return
    editor.updateProperties(ids, (n, draft) => {
      const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
      const range = activeTextRange && n.id === node.id ? activeTextRange : 'all'
      editSketchTypography(n, draft, command, range)
      if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
    }, '修改文字排版')
  }
  const updateBaselineOffset = (offset: number) => {
    if (!canMutateText()) return
    editor.updateProperties(ids, (n, draft) => {
      const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
      const range = activeTextRange && n.id === node.id ? activeTextRange : null
      if (range) {
        const fonts = applyTextStyleToRange(n, range[0], range[1], { baselineOffset: offset }, sourceFonts(draft, n))
        if (fonts) storeRemappedSourceFonts(draft, n.id, fonts)
      } else {
        const fonts = applyTextBaselineOffsetToRange(n, 0, n.text.length, offset, sourceFonts(draft, n))
        if (fonts) storeRemappedSourceFonts(draft, n.id, fonts)
      }
      if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
    }, '修改文字排版')
  }
  const updateLetterSpacingPercent = (pct: number) => {
    if (!canMutateText()) return
    editor.updateProperties(
      ids,
      (n, draft) => {
        const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
        const range = activeTextRange && n.id === node.id ? activeTextRange : null
        const run = range ? n.textRuns?.find(candidate => candidate.start <= range[0] && range[0] < Math.max(candidate.end, candidate.start + 1)) : undefined
        const fontSize = run?.fontSize ?? n.fontSize
        applyStyle(n, { letterSpacing: Math.round(((pct / 100) * fontSize) * 1000) / 1000 }, draft)
        if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
      },
      '修改文字排版',
    )
  }
  const updateLineHeight = (mode: LineHeightMode, value?: number) => {
    if (!canMutateText()) return
    editor.updateProperties(ids, (n, draft) => {
      const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
      if (mode === 'auto') {
        applyStyle(n, { lineHeightAuto: true, ...(uiMode === 'figma' ? { lineBoxBaseline: 'figma-font-metrics' as const } : {}) }, draft)
      } else {
        const previous = n.textStyle ?? defaultTextStyle()
        const pixels = previous.lineHeightPixels ?? previous.lineHeight * n.fontSize
        const lineHeightPixels = mode === 'pixels' ? value ?? Math.max(.1, Math.min(40960, Math.round(pixels))) : undefined
        const multiplier = lineHeightPixels !== undefined ? lineHeightPixels / n.fontSize
          : value === undefined ? pixels / n.fontSize : value / 100
        applyStyle(n, {
          lineHeight: Math.max(.1, Math.min(10, multiplier)), lineHeightPixels,
          lineHeightAuto: false, ...(uiMode === 'figma' ? { lineBoxBaseline: 'figma-pixel-leading' as const } : {}),
        }, draft)
      }
      if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
    }, '修改文字排版')
  }
  const resolveLineHeightInput = (text: string, original: number) => {
    const trimmed = text.trim()
    if (!trimmed || /^(?:auto|自动)$/i.test(trimmed))
      return { value: original, unitChanged: true, commit: () => updateLineHeight('auto') }
    const px = /^([0-9]*\.?[0-9]+)\s*px$/i.exec(trimmed)
    if (px) {
      const value = Number(px[1])
      return Number.isFinite(value) && value >= .1 && value <= 40960
        ? { value: original, unitChanged: true, commit: () => updateLineHeight('pixels', value) } : undefined
    }
    const pct = /^([0-9]*\.?[0-9]+)\s*%$/.exec(trimmed)
    if (pct) {
      const value = Number(pct[1])
      return Number.isFinite(value) && value >= 10 && value <= 1000
        ? { value: original, unitChanged: true, commit: () => updateLineHeight('percent', value) } : undefined
    }
    return undefined
  }
  const updateVariationAxis = (tag: string, value: number) => {
    if (!canMutateText()) return
    editor.updateProperties(ids, (n, draft) => {
      const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
      if (tag === 'wght') {
        applyStyle(n, { weight: Math.max(1, Math.min(1000, value)) }, draft)
      } else {
        const existing = n.textStyle?.variations ?? []
        const next = existing.some(axis => axis.tag === tag)
          ? existing.map(axis => axis.tag === tag ? { tag, value } : axis)
          : [...existing, { tag, value }]
        applyStyle(n, { variations: next.slice(0, 16) }, draft)
      }
      if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
    }, '修改文字排版')
  }
  const endVariationAxisGesture = (cancel: boolean) => {
    const gesture = variationAxisGesture.current
    if (!gesture) return
    variationAxisGesture.current = null
    if (editor.sessionGeneration !== gesture.session) return
    if (cancel) editor.cancel()
    else editor.commit()
  }
  useEffect(() => () => {
    const gesture = variationAxisGesture.current
    if (!gesture) return
    variationAxisGesture.current = null
    if (editor.sessionGeneration === gesture.session && editor.interactionActive) editor.cancel()
  }, [editor])
  // These pre-existing list/axis inputs keep local drafts. Font application,
  // replacement, save and navigation must honor them just like DraftInput.
  const composing = useRef(false), draftSession = useRef(editor.sessionGeneration)
  const draftRows = JSON.stringify(variationRows)
  const committedRows = JSON.stringify((style.variations ?? []).map(v => ({ tag: v.tag, value: String(v.value) })))
  const draftsDirty = () => composing.current || featuresDraft !== featuresValue || fallbacksDraft !== fallbacksValue || draftRows !== committedRows
  if (!draftsDirty()) draftSession.current = editor.sessionGeneration
  const pending = useRef<{ dirty: () => boolean; commit: (dropIncompleteVariations?: boolean) => boolean }>({ dirty: () => false, commit: () => true })
  pending.current = { dirty: draftsDirty, commit: (dropIncompleteVariations = false) => {
    if (composing.current || draftSession.current !== editor.sessionGeneration || featuresHint || fallbacksHint) return false
    const effectiveRows = dropIncompleteVariations
      ? variationRows.filter((row) => row.tag.trim() !== '' && row.value.trim() !== '')
      : variationRows
    if (variationsIssue(effectiveRows, locale)) return false
    const editFeatures = featuresDraft !== featuresValue
    const editFallbacks = fallbacksDraft !== fallbacksValue
    const editVariations = JSON.stringify(effectiveRows) !== committedRows
    const nextVariations = toVariations(effectiveRows)
    const patch: Partial<TextStyle> = {}
    if (editFeatures) patch.features = featuresItems.length ? featuresItems : undefined
    if (editFallbacks) patch.fallbacks = fallbacksItems
    if (editVariations) patch.variations = nextVariations.length ? nextVariations : undefined
    if (editFeatures || editFallbacks || editVariations) {
      if (!canMutateText()) return false
      if (ids.length <= 1) {
        update(patch)
      } else {
        const baseFeatures = style.features ?? []
        const baseFallbacks = style.fallbacks ?? []
        const baseVariations = style.variations ?? []
        editor.updateProperties(
          ids,
          (n) => {
            const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
            const nodePatch: Partial<TextStyle> = {}
            if (editFeatures) {
              const merged = mergeListDelta(n.textStyle?.features, baseFeatures, featuresItems, MAX_OPENTYPE_FEATURES)
              nodePatch.features = merged.length ? merged : undefined
            }
            if (editFallbacks) {
              nodePatch.fallbacks = mergeListDelta(n.textStyle?.fallbacks, baseFallbacks, fallbacksItems, 16)
            }
            if (editVariations) {
              const merged = mergeVariationsDelta(n.textStyle?.variations, baseVariations, nextVariations)
              nodePatch.variations = merged.length ? merged : undefined
            }
            applyWholeTextStyle(n, nodePatch)
            if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
          },
          '修改文字排版',
        )
      }
      const next = editor.state.doc.nodes[node.id]?.textStyle
      if (!next || Object.keys(patch).some(key => JSON.stringify(next[key as keyof TextStyle] ?? []) !== JSON.stringify(patch[key as keyof TextStyle] ?? []))) return false
    }
    setFeaturesDraft(featuresItems.join(',')); setFallbacksDraft(fallbacksItems.join(','))
    setVariationRows(nextVariations.map(v => ({ tag: v.tag, value: String(v.value) })))
    return true
  } }
  useEffect(() => registerPendingEdit(editor, {
    dirty: () => pending.current.dirty(),
    commit: () => pending.current.commit(true),
    ownsTarget: (target) => !!variationAxesRef.current?.contains(target) || !!variationRowsRef.current?.contains(target),
  }), [editor])
  useEffect(() => { pendingEditsChanged(editor) }, [editor, featuresDraft, fallbacksDraft, draftRows])
  const selectFont = async (id: string) => {
    if (!canMutateText()) return
    imports.invalidate()
    const options = { detachSharedStyle: detachFontStyle }
    if (!isBundledTypeface(id) && !isBundledCjkTypeface(id)) {
      applySelectionFont(editor, ids, id, options)
      return
    }
    if (!commitPendingEdits(editor)) return
    const { page, selection } = editor.state
    const request = imports.begin(editor)
    try {
      const resource = await importStep(request, () => isBundledCjkTypeface(id)
        ? loadBundledCjkTypeface(id, request.signal)
        : loadBundledTypeface(id, request.signal))
      if (editor.state.page !== page || editor.state.selection !== selection) return
      const result = applySelectionFont(editor, ids, id, options, resource)
      if (result.status === 'blocked' || result.status === 'rejected') editor.notify(result.message)
    } catch (error) {
      if (request.isCurrent()) editor.notify(String(error))
    } finally { request.finish() }
  }
  const applyResolvedFont = (selection: ResolvedFontSelection) => {
    if (!canMutateText()) return
    imports.invalidate()
    const result = applySelectionFont(
      editor,
      ids,
      selection.fontId,
      { detachSharedStyle: uiMode === 'figma' ? true : detachFontStyle, weight: selection.weight, italic: selection.italic },
      selection.resource,
    )
    if (result.status === 'blocked' || result.status === 'rejected') editor.notify(result.message)
  }
  const importFontFiles = async (selectedFiles: FileList | File[]) => {
    if (!canMutateText()) return
    const list = Array.from(selectedFiles)
    if (!list.length || !commitPendingEdits(editor)) return
    const request = imports.begin(editor)
    try {
      const faces = await parseImportedFontFiles(list, request, locale)
      if (!faces.length) return
      request.assertCurrent()
      const batch = installAndApplyImportedFonts(editor, ids, faces, {
        detachSharedStyle: detachFontStyle,
        preferredWeight: style.weight,
        preferredItalic: style.italic,
        locale,
      })
      if (batch.editResult && (batch.editResult.status === 'blocked' || batch.editResult.status === 'rejected')) {
        editor.notify(batch.editResult.message)
      } else if (batch.installedCount > 1) {
        const names = batch.families.join(locale === 'en' ? ', ' : '、')
        editor.notify(
          locale === 'en'
            ? batch.skippedCap > 0
              ? `Imported ${batch.installedCount} font faces (${names}); skipped ${batch.skippedCap} over the 32-resource limit`
              : `Imported ${batch.installedCount} font faces (${names})`
            : batch.skippedCap > 0
              ? `已批量导入 ${batch.installedCount} 款字体切面（${names}）；超出 ${MAX_DOCUMENT_FONT_RESOURCES} 项上限已跳过 ${batch.skippedCap} 款`
              : `已批量导入 ${batch.installedCount} 款字体切面（${names}）`,
        )
      }
    } catch (error) {
      if (request.isCurrent()) editor.notify(String(error))
    } finally {
      request.finish()
    }
  }
  // Import TTF / OTF (#3430): desktop routes through the host's localized
  // picker; the hidden input stays for the browser and test fallback.
  const pickFontFiles = async () => {
    if (!canMutateText()) return
    const pick = desktopBridge()?.pickFontFiles
    if (!pick) { file.current?.click(); return }
    if (pickingFonts.current) return
    pickingFonts.current = true
    const pickSession = editor.sessionGeneration
    const pickPage = editor.state.page
    try {
      const picked = await pick()
      if (editor.sessionGeneration !== pickSession || editor.state.page !== pickPage) return
      if (picked.status === 'cancelled') return
      if (picked.status !== 'ok') { editor.notify(picked.message); return }
      if (!picked.files.length) return
      await importFontFiles(pickedFilesToFiles(picked.files))
    } catch (error) {
      editor.notify(error instanceof Error ? error.message : String(error))
    } finally { pickingFonts.current = false }
  }
  const hint = (text: string) =>
    text ? <p role="alert" style={{ color: '#bf3d34', margin: 0 }}>{text}</p> : null
  const hasMissingFonts = useMemo(() => unmatchedEditableSourceFontUsage(doc).length > 0, [doc])
  const fontToolsControls = <>
      <SystemFontPicker editor={editor} ids={ids} detachSharedStyle={uiMode === 'figma' ? true : detachFontStyle} />
      {/* Batch replacement owns a separate, explicit detach choice. */}
      <details open={hasMissingFonts || undefined}><summary>{tr("字体管理与批量替换")}</summary><FontManagementPanel editor={editor} ids={ids} includeNative={false} detachSharedStyle={detachFontStyle} onDetachSharedStyleChange={setDetachFontStyle} /></details>
      <button type="button" disabled={editBlocked} title={tr("导入 TTF / OTF / TTC 字体（可多选）")} onClick={() => { if (!editBlocked && canMutateText() && commitPendingEdits(editor)) { imports.invalidate(); void pickFontFiles() } }}>{tr("导入 TTF / OTF 字体")}</button>
      <HostFileInput
        ref={file}
        multiple
        accept={FONT_IMPORT_ACCEPT}
        hidden
        onFiles={async (selected) => {
          if (!selected.length) return
          await importFontFiles(selected)
        }}
      />
  </>
  const parsedFvar = parseEmbeddedFontVariations(doc.fonts?.[style.fontId])
  const defaultNoto = style.fontId === 'default' || isBundledCjkTypeface(style.fontId)
  const fvarTable = (parsedFvar?.axes.length ?? 0) > 0 || !defaultNoto
    ? (parsedFvar ?? { axes: [], instances: [] })
    : { axes: [{ tag: 'wght', name: 'Weight', min: 100, default: 400, max: 900, hidden: false }], instances: [] }
  // The weight field reads the effective value across the runs (#4729): a
  // uniform override shows that value, mixed runs fall back to the Mixed
  // presentation instead of the untouched layer weight.
  const runWeights = wholeTextRunValues(node, run => run?.weight ?? style.weight)
  const runItalics = wholeTextRunValues(node, run => !!(run?.italic ?? style.italic ?? false))
  const weightMixed = runWeights.length > 1
  const italicMixed = runItalics.length > 1
  const fontStyleMixed = weightMixed || italicMixed || fontIdMixed
  const effectiveWeight = runWeights.length === 1 ? runWeights[0] : style.weight
  const rawWeightField = (
    <MixedNumberField historyLabel="字重" diagnosticFamily={2} unit="number"
      disabled={editBlocked}
      label={tr("字重")}
      caption={uiMode === 'figma' ? (locale === 'en' ? 'Wt' : '字重') : undefined}
      value={runWeights.length === 1 ? runWeights[0] : undefined}
      bases={runWeights.length === 1 ? undefined : runWeights}
      min={1}
      max={1000}
      onChange={(weight) => update({ weight })}
    />
  )
  const weightField = uiMode === 'figma' ? (
    <PropertyVariableSlot editor={editor} nodeId={node.id} path="textStyle.weight" kinds={['number']}
      applyLabel="应用字重变量" boundPrefix={{ zh: '字重变量', en: 'Font weight variable' }} unbindLabel="解除字重变量"
      searchLabel="搜索字重变量" filterLabel="字重变量集合" listLabel="字重变量" emptyLabel="没有匹配的数值变量">
      {rawWeightField}
    </PropertyVariableSlot>
  ) : rawWeightField
  const letterSpacingRawValues = runValuesForActiveRange(run => run?.letterSpacing ?? style.letterSpacing)
  const letterSpacingRaw = letterSpacingRawValues.length === 1 ? letterSpacingRawValues[0] : style.letterSpacing
  const letterSpacingValues = runValuesForActiveRange(run => {
    const letterSpacing = run?.letterSpacing ?? style.letterSpacing
    if (letterSpacingUnit !== 'percent') return letterSpacing * units.style
    const fontSize = run?.fontSize ?? node.fontSize
    return Math.round(((letterSpacing / Math.max(1, fontSize)) * 100) * 100) / 100
  })
  const letterSpacingDisplay = letterSpacingUnit === 'percent'
    ? letterSpacingValues.length === 1 ? letterSpacingValues[0] : Math.round(((letterSpacingRaw / Math.max(1, node.fontSize)) * 100) * 100) / 100
    : letterSpacingRaw
  const letterSpacingMixed = letterSpacingValues.length > 1
  const baselineOffsetLabel = tr('基线偏移')
  const baselineOffsetValues = runValuesForActiveRange(run => run?.baselineOffset ?? 0)
  const baselineOffsetMixed = baselineOffsetValues.length > 1
  const uniformBaselineOffset = baselineOffsetValues.length === 1 ? baselineOffsetValues[0] : 0
  const baselineOffsetField = baselineOffsetMixed ? (
    <MixedNumberField unitDescription={styleDescription} historyLabel="基线偏移" diagnosticFamily={2} unit="length"
      disabled={editBlocked}
      label={baselineOffsetLabel} caption={uiMode === 'figma' ? '↕' : undefined}
      value={undefined} bases={baselineOffsetValues.map(value => value * units.style)}
      min={-4096 * units.style} max={4096 * units.style}
      onChange={(offset) => updateBaselineOffset(offset / units.style)} />
  ) : (
    <UnitNumberField unitDescription={styleDescription} historyLabel="基线偏移" diagnosticFamily={2} unit="length" unitScale={units.style}
      disabled={editBlocked}
      hideUnitSuffix label={baselineOffsetLabel} caption={uiMode === 'figma' ? '↕' : undefined} testId="text-baseline-offset"
      value={uniformBaselineOffset} min={-4096} max={4096}
      onChange={updateBaselineOffset} />
  )
  const letterSpacingPercentLabel = locale === 'en' ? 'Letter spacing (%)' : '字间距（%）'
  const rawLetterSpacingField = (
    <div className="letter-spacing-field-group">
      <MenuSelect<'px' | 'percent'>
        testId="letter-spacing-unit"
        label={locale === 'en' ? 'Letter spacing unit' : '字间距单位'}
        value={letterSpacingUnit}
        options={[
          { value: 'px', label: 'px' },
          { value: 'percent', label: '%' },
        ]}
        onChange={setLetterSpacingUnit}
      />
      {letterSpacingUnit === 'percent' ? (
        letterSpacingMixed ? (
          <MixedNumberField
            disabled={editBlocked}
            historyLabel="字间距"
            diagnosticFamily={2}
            unit="number"
            label={letterSpacingPercentLabel}
            caption={uiMode === 'figma' ? '|A|%' : undefined}
            value={undefined}
            bases={letterSpacingValues}
            min={-500}
            max={500}
            onChange={(pct) => updateLetterSpacingPercent(pct)}
          />
        ) : (
          <NumberField
            disabled={editBlocked}
            historyLabel="字间距"
            diagnosticFamily={2}
            unit="number"
            label={letterSpacingPercentLabel}
            caption={uiMode === 'figma' ? '|A|%' : undefined}
            value={letterSpacingDisplay}
            min={-500}
            max={500}
            onChange={(pct) => updateLetterSpacingPercent(pct)}
          />
        )
      ) : letterSpacingMixed ? (
        <MixedNumberField unitDescription={styleDescription} historyLabel="字间距" diagnosticFamily={2} unit="length"
          disabled={editBlocked}
          label={tr("字间距")}
          caption={uiMode === 'figma' ? '|A|' : undefined}
          value={undefined}
          bases={letterSpacingValues}
          min={-1000 * units.style}
          max={1000 * units.style}
          onChange={(letterSpacing) => update({ letterSpacing: letterSpacing / units.style })}
        />
      ) : (
        <UnitNumberField unitDescription={styleDescription} historyLabel="字间距" diagnosticFamily={2} unit="length" unitSuffix="px" unitScale={units.style}
          disabled={editBlocked}
          hideUnitSuffix
          label={tr("字间距")}
          caption={uiMode === 'figma' ? '|A|' : undefined}
          value={letterSpacingRaw}
          min={-1000}
          max={1000}
          onChange={(letterSpacing) => update({ letterSpacing })}
        />
      )}
    </div>
  )
  const letterSpacingField = uiMode === 'figma' ? (
    <PropertyVariableSlot editor={editor} nodeId={node.id} path="textStyle.letterSpacing" kinds={['number']}
      applyLabel="应用字间距变量" boundPrefix={{ zh: '字间距变量', en: 'Letter spacing variable' }} unbindLabel="解除字间距变量"
      searchLabel="搜索字间距变量" filterLabel="字间距变量集合" listLabel="字间距变量" emptyLabel="没有匹配的数值变量">
      {rawLetterSpacingField}
    </PropertyVariableSlot>
  ) : rawLetterSpacingField
  const activeFontMeta = doc.fonts?.[style.fontId]
  const resolvedHostFont = useMemo(() => {
    if (style.fontId !== 'default' || localFonts.length === 0) return undefined
    const src = sourceFonts(doc, node)
    let candidate: string | undefined
    if (typeof src.style === 'string' && !src.digest && !sourceNameResolved(src, src.style)) {
      candidate = src.style
    } else if (src.runs) {
      const unresolvedRuns = [
        ...new Set(
          Object.entries(src.runs)
            .filter(([idx, name]) => {
              if (!name || src.runDigests?.[idx] || sourceNameResolved(src, name)) return false
              const run = node.textRuns?.[Number(idx)]
              return !!run && (run.fontId ?? 'default') === 'default'
            })
            .map(([, name]) => name),
        ),
      ]
      if (unresolvedRuns.length === 1) candidate = unresolvedRuns[0]
    }
    return candidate ? resolveListedFace(candidate, localFonts) : undefined
  }, [doc, localFonts, node, style.fontId])
  const parsedGsub = useMemo(
    () => parseEmbeddedFontGsub(activeFontMeta),
    [activeFontMeta],
  )
  const openTypeGroups = useMemo(
    () => openTypeGroupsForFont(parsedGsub.features, locale),
    [parsedGsub, locale],
  )
  const activeItalic =
    (activeFontMeta ? splitFamilyAndStyle(activeFontMeta.family ?? '', activeFontMeta.postscript).italic : false) ||
    (resolvedHostFont?.italic ?? false) ||
    style.italic === true ||
    wholeTextItalic(node)
  const selectedParagraph = Math.min(paragraphIndex, Math.max(0, paragraphCount - 1))
  const paragraphOptionIndexes: number[] = []
  if (paragraphCount) {
    for (let i = 0; i < Math.min(paragraphCount, MAX_PARAGRAPH_OPTIONS); i++) paragraphOptionIndexes.push(i)
    if (selectedParagraph >= MAX_PARAGRAPH_OPTIONS && paragraphRange) paragraphOptionIndexes.push(selectedParagraph)
  }
  const paragraphOptions = paragraphOptionIndexes.map(i => {
    const range = paragraphs[i]!
    const label = node.text.slice(range.start, Math.min(range.end, range.start + 160)).trim().slice(0, 24)
    return { value: String(i), label: `${i + 1} · ${label || tr('空段落')}` }
  })
  return (
    <div className="text-style-panel" onCompositionStartCapture={() => { composing.current = true; pendingEditsChanged(editor) }} onCompositionEndCapture={() => { composing.current = false; pendingEditsChanged(editor) }}>
      <div className="figma-typeface-row">
        <FigmaFontPicker
          editor={editor}
          docFonts={doc.fonts}
          activeFontId={style.fontId}
          activeWeight={effectiveWeight}
          activeItalic={activeItalic}
          mixed={fontIdMixed}
          disabled={editBlocked}
          hostFont={resolvedHostFont}
          onSelectResolved={applyResolvedFont}
          onImportFiles={importFontFiles}
        />
        <SketchSelect
          aria-label={tr("文字字体")}
          data-layer-typeface
          tabIndex={-1}
          className="sr-only-typeface-select"
          disabled={editBlocked}
          value={style.fontId}
          onChange={(e) => selectFont(e.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing || interfacePreference.getSnapshot().uiMode !== 'sketch') return
            event.preventDefault()
            event.stopPropagation()
            document.querySelector<HTMLElement>('[data-testid="canvas"]')?.focus({ preventScroll: true })
          }}
        >
          <FontFaceOptions fonts={doc.fonts} />
        </SketchSelect>
      </div>
      {uiMode === 'figma' && Boolean(node.bindings?.['textStyle.fontId']) && (
        <PropertyVariableSlot editor={editor} nodeId={node.id} path="textStyle.fontId" kinds={['string']} preserveField
          applyLabel="应用字体变量" boundPrefix={{ zh: '字体变量', en: 'Font variable' }} unbindLabel="解除字体变量"
          searchLabel="搜索字体变量" filterLabel="字体变量集合" listLabel="字体变量" emptyLabel="没有匹配的文字变量" />
      )}
      {unmatchedFonts.length > 0 && <p role="status" aria-label={tr("原字体匹配状态")}>{tr("原字体未匹配：")}{unmatchedFonts.join('、')}{tr("。当前使用回退字体，可选择本机字体或导入字体替换。")}</p>}
      {fontSizeField ? (
        <div className="field-grid figma-type-weight-size">
          <FigmaFontStyleSelect
            editor={editor}
            docFonts={doc.fonts}
            activeFontId={style.fontId}
            activeWeight={effectiveWeight}
            activeItalic={activeItalic}
            mixed={fontStyleMixed}
            disabled={editBlocked}
            hostFont={resolvedHostFont}
            onSelectResolved={applyResolvedFont}
          />
          {uiMode === 'figma' && Boolean(node.bindings?.['textStyle.weight']) && (
            <PropertyVariableSlot editor={editor} nodeId={node.id} path="textStyle.weight" kinds={['number']} preserveField
              applyLabel="应用字重变量" boundPrefix={{ zh: '字重变量', en: 'Font weight variable' }} unbindLabel="解除字重变量"
              searchLabel="搜索字重变量" filterLabel="字重变量集合" listLabel="字重变量" emptyLabel="没有匹配的数值变量" />
          )}
          {fontSizeField}
        </div>
      ) : (
        <div className="field-grid figma-type-weight-size">
          <FigmaFontStyleSelect
            editor={editor}
            docFonts={doc.fonts}
            activeFontId={style.fontId}
            activeWeight={effectiveWeight}
            activeItalic={activeItalic}
            mixed={fontStyleMixed}
            disabled={editBlocked}
            hostFont={resolvedHostFont}
            onSelectResolved={applyResolvedFont}
          />
          {weightField}
        </div>
      )}
      <div className="field-grid figma-type-metrics">
        {(() => {
          const autoLineHeightField = (
            <NumberField key="auto" historyLabel="行高" diagnosticFamily={2}
              disabled={editBlocked}
              unit="percent" hideUnitSuffix
              label={tr('行高（%）')} caption="↕"
              displayText={tr('自动')}
              value={style.lineHeight * 100}
              min={10} max={1000}
              resolveInput={resolveLineHeightInput}
              onChange={value => updateLineHeight('percent', value)} />
          )
          const lineHeightValues = wholeTextRunValues(node, run => lineHeightMode === 'pixels'
            ? run?.lineHeight !== undefined ? run.lineHeight * (run.fontSize ?? node.fontSize)
              : style.lineHeightPixels ?? style.lineHeight * node.fontSize
            : (run?.lineHeight ?? style.lineHeight) * 100)
          const lineHeightMixed = lineHeightValues.length > 1
          const lineHeightCell = uiMode === 'figma' && lineHeightMode === 'auto' ? autoLineHeightField : (
            <div className="figma-line-height-cell">
              <MenuSelect<LineHeightMode> label={tr('行高模式')} value={lineHeightMode}
                disabled={editBlocked}
                options={[
                  { value: 'auto', label: tr('自动') },
                  { value: 'percent', label: '%' },
                  { value: 'pixels', label: 'px' },
                ]}
                onChange={mode => {
                  if (commitPendingEdits(editor)) updateLineHeight(mode)
                }} />
              {lineHeightMixed ? (
                <MixedNumberField key={lineHeightMode === 'pixels' ? 'pixels' : 'percent'} historyLabel="行高" diagnosticFamily={2}
                  disabled={editBlocked}
                  unit={lineHeightMode === 'pixels' ? 'length' : 'percent'}
                  label={tr(lineHeightMode === 'pixels' ? '行高（px）' : '行高（%）')}
                  caption="↕"
                  value={undefined}
                  bases={lineHeightValues}
                  min={lineHeightMode === 'pixels' ? .1 : 10} max={lineHeightMode === 'pixels' ? 40960 : 1000}
                  onChange={value => updateLineHeight(lineHeightMode === 'pixels' ? 'pixels' : 'percent', value)} />
              ) : (
                <NumberField key={lineHeightMode === 'pixels' ? 'pixels' : 'percent'} historyLabel="行高" diagnosticFamily={2}
                  disabled={editBlocked}
                  unit={lineHeightMode === 'pixels' ? 'length' : 'percent'}
                  hideUnitSuffix
                  label={tr(lineHeightMode === 'pixels' ? '行高（px）' : '行高（%）')}
                  caption="↕"
                  displayText={lineHeightMode === 'auto' ? tr('自动') : undefined}
                  value={lineHeightMode === 'pixels' ? style.lineHeightPixels ?? style.lineHeight * node.fontSize : style.lineHeight * 100}
                  min={lineHeightMode === 'pixels' ? .1 : 10} max={lineHeightMode === 'pixels' ? 40960 : 1000}
                  resolveInput={resolveLineHeightInput}
                  onChange={value => updateLineHeight(lineHeightMode === 'pixels' ? 'pixels' : 'percent', value)} />
              )}
            </div>
          )
          return uiMode === 'figma' ? (
            <PropertyVariableSlot editor={editor} nodeId={node.id} path="textStyle.lineHeight" kinds={['number']}
              applyLabel="应用行高变量" boundPrefix={{ zh: '行高变量', en: 'Line height variable' }} unbindLabel="解除行高变量"
              searchLabel="搜索行高变量" filterLabel="行高变量集合" listLabel="行高变量" emptyLabel="没有匹配的数值变量">
              {lineHeightCell}
            </PropertyVariableSlot>
          ) : lineHeightCell
        })()}
        {letterSpacingField}
      </div>
      <div className="figma-type-align-row">
        <div className="sketch-text-alignment figma-text-alignment" role="group" aria-label={locale === 'en' ? 'Horizontal align' : '水平对齐'}>
          {(() => {
            const rtl = style.direction === 'rtl'
            const buttons = [
              [rtl ? 'end' : 'start', '起始', AlignLeft],
              ['center', '居中', AlignCenter],
              [rtl ? 'start' : 'end', '末尾', AlignRight],
              ['justify', '两端对齐', AlignJustify],
            ] as const
            return <>
              {alignMixed && <span className="text-align-mixed" data-testid="text-align-mixed" aria-label={tr('混合')}>{tr('混合')}</span>}
              {buttons.map(([align, label, Icon]) => <button type="button" key={label} disabled={editBlocked}
                aria-label={tr(label)} title={tr(label)} aria-pressed={!alignMixed && style.align === align}
                onClick={() => update({ align })}><Icon size={14} />
                {showPropertyLabels && <span className="property-control-caption" aria-hidden="true">{tr(label)}</span>}
              </button>)}
            </>
          })()}
        </div>
        <MenuSelect label={tr('文本垂直对齐')} disabled={editBlocked} value={style.verticalAlign ?? 'top'}
          options={[
            { value: 'top', label: locale === 'en' ? 'Top' : '顶部' },
            { value: 'center', label: locale === 'en' ? 'Center' : '居中' },
            { value: 'bottom', label: locale === 'en' ? 'Bottom' : '底部' },
          ]}
          onChange={verticalAlign => update({ verticalAlign: verticalAlign as TextStyle['verticalAlign'] })} />
      </div>
      {(() => {
        const runs = node.textRuns ?? []
        const activeDecRange = activeTextRange && activeTextRange[0] < activeTextRange[1] ? activeTextRange : null
        const underlineValues = runValuesForActiveRange(r => !!r?.underline)
        const strikeValues = runValuesForActiveRange(r => !!r?.strikethrough)
        const hasUnderline = node.text.length > 0 && runs.length > 0 && underlineValues.length > 0 && underlineValues.every(Boolean)
        const hasStrike = node.text.length > 0 && runs.length > 0 && strikeValues.length > 0 && strikeValues.every(Boolean)
        const decCopy = { en: { group: 'Decoration', none: 'None', italic: 'Italic', underline: 'Underline', strike: 'Strikethrough' }, 'zh-CN': { group: '文本装饰', none: '无装饰', italic: '斜体', underline: '下划线', strike: '删除线' } }[locale]
        const toggleDecoration = (kind: 'none' | 'underline' | 'strikethrough') => {
          if (!canMutateText()) return
          editor.updateProperties(ids, (n, draft) => {
            if (!n.text.length) return
            const next = kind === 'none'
              ? { underline: undefined, strikethrough: undefined }
              : kind === 'underline'
                ? { underline: hasUnderline ? undefined : true }
                : { strikethrough: hasStrike ? undefined : true }
            const runsEdit = uiMode === 'figma' ? beginTextRunsEdit(n) : undefined
            const range = activeDecRange && n.id === node.id ? activeDecRange : null
            const start = range ? Math.max(0, Math.min(n.text.length, range[0])) : 0
            const end = range ? Math.max(start, Math.min(n.text.length, range[1])) : n.text.length
            if (end <= start) return
            const fonts = styleTextRange(n, start, end, next, sourceFonts(draft, n))
            storeRemappedSourceFonts(draft, n.id, fonts)
            if (runsEdit) detachEditedTextRuns(n, runsEdit)
          }, '修改文本装饰')
        }
        return (
          <div className="figma-text-decorations" data-testid="text-decoration-controls" role="group" aria-label={decCopy.group} style={{ display: 'inline-flex', gap: 1 }}>
            <button type="button" disabled={editBlocked} aria-label={decCopy.none} title={decCopy.none} aria-pressed={!hasUnderline && !hasStrike} onClick={() => toggleDecoration('none')}>
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M3 7h8" /></svg>
            </button>
            <button type="button" disabled={editBlocked} data-testid="figma-text-italic-toggle" aria-label={decCopy.italic} title={decCopy.italic} aria-pressed={activeItalic}
              onClick={() => update({ italic: !activeItalic })} style={{ fontStyle: 'italic' }}>I</button>
            <button type="button" disabled={editBlocked} aria-label={decCopy.underline} title={decCopy.underline} aria-pressed={hasUnderline} onClick={() => toggleDecoration('underline')}>
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M4 2.5v4.2a3 3 0 0 0 6 0V2.5M3 11.5h8" /></svg>
            </button>
            <button type="button" disabled={editBlocked} aria-label={decCopy.strike} title={decCopy.strike} aria-pressed={hasStrike} onClick={() => toggleDecoration('strikethrough')}>
              <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true"><path d="M4.2 3.7c.5-.8 1.5-1.2 2.8-1.2 1.5 0 2.6.5 3 1.3M9.8 10.3c-.5.8-1.5 1.2-2.8 1.2-1.5 0-2.6-.5-3-1.3M2.5 7h9" /></svg>
            </button>
          </div>
        )
      })()}
      {(() => {
        const isEn = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
        const secondaryTypeControls = <>
          {fvarTable.axes.length > 0 && (
            <div ref={variationAxesRef} data-variation-axes-group="" className="fvar-axis-controls" data-testid="fvar-axis-controls">
              {tr('变体轴')}
              <div className="fvar-axis-sliders" data-testid="fvar-axis-sliders">
                {fvarTable.instances.length > 0 && (
                  <label className="labeled-select">
                    <span>{isEn ? 'Named instance' : '命名实例'}</span>
                    <MenuSelect
                      testId="fvar-instance-select"
                      label={isEn ? 'Variable font instance' : '可变字体实例'}
                      disabled={editBlocked}
                      value=""
                      options={[
                        { value: '', label: isEn ? 'Select instance…' : '选择命名实例…' },
                        ...fvarTable.instances.map((inst, idx) => ({ value: String(idx), label: inst.name })),
                      ]}
                      onChange={value => {
                        const inst = fvarTable.instances[Number(value)]
                        if (!inst) return
                        const patch: Partial<TextStyle> = {}
                        const nextVars: { tag: string; value: number }[] = []
                        for (const [tag, val] of Object.entries(inst.coordinates)) {
                          if (tag === 'wght') patch.weight = Math.max(1, Math.min(1000, val))
                          else if (variationTagValid(tag)) nextVars.push({ tag, value: val })
                        }
                        patch.variations = nextVars.length ? nextVars : undefined
                        update(patch)
                      }}
                    />
                  </label>
                )}
                {fvarTable.axes.filter((axis) => !axis.hidden).map((axis) => {
                  const currentValue = axis.tag === 'wght'
                    ? style.weight
                    : (style.variations?.find((v) => v.tag === axis.tag)?.value ?? axis.default)
                  return (
                    <label key={axis.tag} className="fvar-axis-row">
                      <span>{axis.name} ({axis.tag}): {Math.round(currentValue * 100) / 100}</span>
                      <input
                        type="range"
                        data-testid={`fvar-axis-slider-${axis.tag}`}
                        aria-label={`${axis.name} (${axis.tag})`}
                        disabled={editBlocked}
                        min={axis.min}
                        max={axis.max}
                        step={axis.max - axis.min <= 10 ? 0.1 : 1}
                        value={Math.max(axis.min, Math.min(axis.max, currentValue))}
                        onPointerDown={(event) => {
                          if (editBlocked || !canMutateText() || event.button !== 0 || !event.isPrimary || editor.interactionActive || editor.state.busy || !commitPendingEdits(editor)) {
                            event.preventDefault()
                            return
                          }
                          event.stopPropagation()
                          variationAxisGesture.current = { pointer: event.pointerId, session: editor.sessionGeneration }
                          editor.begin(axis.tag === 'wght' ? '调整字重' : '调整变体轴')
                          event.currentTarget.setPointerCapture?.(event.pointerId)
                        }}
                        onChange={(e) => {
                          const val = Number(e.currentTarget.value)
                          if (!Number.isFinite(val)) return
                          const gesture = variationAxisGesture.current
                          if (gesture && editor.sessionGeneration !== gesture.session) return
                          updateVariationAxis(axis.tag, val)
                        }}
                        onPointerUp={(event) => {
                          if (variationAxisGesture.current?.pointer === event.pointerId) endVariationAxisGesture(false)
                        }}
                        onPointerCancel={(event) => {
                          if (variationAxisGesture.current?.pointer === event.pointerId) endVariationAxisGesture(true)
                        }}
                        onLostPointerCapture={(event) => {
                          if (variationAxisGesture.current?.pointer === event.pointerId) endVariationAxisGesture(true)
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape' && variationAxisGesture.current) {
                            event.preventDefault()
                            event.stopPropagation()
                            endVariationAxisGesture(true)
                          }
                        }}
                      />
                    </label>
                  )
                })}
              </div>
            </div>
          )}
          <div className="field-grid figma-type-baseline-row" data-testid="text-baseline-row">
            {baselineOffsetField}
            <div className="text-baseline-controls" data-testid="text-baseline-controls" role="group"
              aria-label={tr('基线')} style={{ display: 'inline-flex', gap: 2 }}>
              <button type="button" disabled={editBlocked} title={tr('上标')} aria-label={tr('上标')}
                aria-pressed={!baselineOffsetMixed && uniformBaselineOffset > 0}
                onClick={() => applyBaselineCommand('text-baseline-superscript')}>x²</button>
              <button type="button" disabled={editBlocked} title={tr('下标')} aria-label={tr('下标')}
                aria-pressed={!baselineOffsetMixed && uniformBaselineOffset < 0}
                onClick={() => applyBaselineCommand('text-baseline-subscript')}>x₂</button>
              <button type="button" disabled={editBlocked} title={tr('提高基线')} aria-label={tr('提高基线')}
                onClick={() => applyBaselineCommand('text-baseline-raise')}>↑</button>
              <button type="button" disabled={editBlocked} title={tr('降低基线')} aria-label={tr('降低基线')}
                onClick={() => applyBaselineCommand('text-baseline-lower')}>↓</button>
              <button type="button" disabled={editBlocked} title={tr('使用默认基线')} aria-label={tr('使用默认基线')}
                onClick={() => applyBaselineCommand('text-baseline-default')}>↺</button>
            </div>
          </div>
          {fontSizeField && weightField}
          {fontToolsControls}
          <label className="check-row">
            <input
              type="checkbox"
              disabled={editBlocked}
              checked={style.wrap}
              onChange={(e) => update({ wrap: e.target.checked })}
            />{tr("按文本框宽度换行")}</label>
          {(uiMode === 'figma' || style.wrapStyle === 'balance' || style.wrapStyle === 'pretty') && style.wrap && <label className="labeled-select">{tr('换行方式')}<MenuSelect
            label={tr('换行方式')}
            disabled={editBlocked}
            value={style.wrapStyle ?? 'auto'}
            options={[
              { value: 'auto', label: tr('自动') },
              { value: 'balance', label: tr('平衡') },
              { value: 'pretty', label: tr('避免末行孤词') },
            ]}
            onChange={value => update({ wrapStyle: value === 'balance' || value === 'pretty' ? value : undefined })}
          /></label>}
          {(uiMode === 'figma' || style.truncation === 'ending') && <label className="check-row">
            <input
              type="checkbox"
              disabled={editBlocked}
              aria-label={tr('末尾截断')}
              checked={style.truncation === 'ending'}
              onChange={(event) => {
                if (!canMutateText()) return
                const ending = event.target.checked
                editor.updateProperties(ids, (n) => {
                  const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
                  applyWholeTextStyle(n, ending ? { truncation: 'ending' } : { truncation: undefined, maxLines: undefined })
                  if (ending) {
                    applyWholeTextStyle(n, { wrap: true })
                    n.sizing = {
                      ...defaultSizing(),
                      ...n.sizing,
                      width: n.sizing?.width === 'fill' ? 'fill' : 'fixed',
                    }
                  }
                  if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
                }, '修改文字排版')
              }}
            />{tr('末尾截断')}</label>}
          {style.truncation === 'ending' && style.writingMode !== 'vertical' && !node.textPath && <>
            <label className="check-row">
              <input
                type="checkbox"
                disabled={editBlocked}
                aria-label={tr('限制行数')}
                checked={style.maxLines !== undefined}
                onChange={(event) => update({ maxLines: event.target.checked ? style.maxLines ?? 1 : undefined })}
              />{tr('限制行数')}</label>
            {style.maxLines !== undefined && <NumberField testId="text-max-lines" historyLabel="最大行数" diagnosticFamily={2} unit="number"
              disabled={editBlocked}
              label={tr('最大行数')} value={style.maxLines} min={1} max={10000}
              onChange={(value) => update({ maxLines: Math.max(1, Math.min(10000, Math.round(value))) })} />}
          </>}
          <label className="labeled-select">
            {locale === 'en' ? 'Vertical trim' : '垂直裁切'}
            <MenuSelect
              testId="text-leading-trim"
              label={locale === 'en' ? 'Vertical trim' : '垂直裁切'}
              disabled={editBlocked}
              value={style.leadingTrim ?? 'standard'}
              options={[
                { value: 'standard', label: locale === 'en' ? 'Standard' : '标准行框' },
                { value: 'cap-height', label: locale === 'en' ? 'Cap height to baseline' : '大写高度至基线' },
              ]}
              onChange={value =>
                update({
                  leadingTrim: value === 'cap-height' ? 'cap-height' : undefined,
                })
              }
            />
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              disabled={editBlocked}
              data-testid="text-hanging-punctuation"
              checked={!!style.hangingPunctuation}
              onChange={(event) => update({ hangingPunctuation: event.currentTarget.checked || undefined })}
            />
            {locale === 'en' ? 'Hanging punctuation' : '悬挂标点'}
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              disabled={editBlocked}
              data-testid="text-hanging-list"
              checked={!!style.hangingList}
              onChange={(event) => update({ hangingList: event.currentTarget.checked || undefined })}
            />
            {locale === 'en' ? 'Hanging list' : '悬挂列表'}
          </label>
          <div className="field-grid text-paragraph-fields">
            <UnitNumberField disabled={editBlocked} unitDescription={styleDescription} historyLabel="段落间距" diagnosticFamily={2} unit="length" unitScale={units.style} label={tr("段落间距")} caption={uiMode === 'figma' ? '¶' : undefined} value={style.paragraphSpacing||0} min={0} max={10000} onChange={paragraphSpacing=>update({paragraphSpacing})}/>
            <UnitNumberField disabled={editBlocked} unitDescription={styleDescription} historyLabel="首行缩进" diagnosticFamily={2} unit="length" unitScale={units.style} label={tr("首行缩进")} caption={uiMode === 'figma' ? '⇥' : undefined} value={style.paragraphIndent||0} min={-10000} max={10000} onChange={paragraphIndent=>update({paragraphIndent})}/>
          </div>
          <>
            <label className="labeled-select">{tr('列表样式')}<MenuSelect
              testId="data-layer-list-type"
              label={tr('列表样式')}
              disabled={editBlocked}
              value={style.list ?? ''}
              options={[
                { value: '', label: tr('无') },
                { value: 'bullet', label: tr('项目符号列表') },
                { value: 'ordered', label: tr('编号列表') },
                ...(uiMode === 'figma'
                  ? [{ value: 'checklist', label: tr('检查清单') }]
                  : style.list === 'checklist'
                    ? [{ value: 'checklist', label: tr('检查清单'), disabled: true }]
                    : []),
              ]}
              onChange={value => {
                if (uiMode !== 'figma' && value === 'checklist') return
                update({
                  list: (value || undefined) as TextStyle['list'],
                  listLevel: value ? style.listLevel : undefined,
                  ...(value ? {} : { isFirstLineOfList: undefined }),
                  ...(value === 'ordered' ? {} : { listStartOffset: undefined, listStart: undefined, listNumberStyle: undefined }),
                  ...(value === 'bullet' ? {} : { listBullet: undefined }),
                  ...(value === 'bullet' || value === 'ordered' ? {} : { listPrefix: undefined, listSuffix: undefined }),
                  ...(value === 'checklist' ? {} : { checklistChecked: undefined }),
                })
              }}
            /></label>
            {style.list === 'ordered' && <NumberField disabled={editBlocked} historyLabel="起始编号" diagnosticFamily={2} unit="number"
              label={tr('起始编号')} value={style.listStartOffset ?? style.listStart ?? 1} min={1} max={100000}
              onChange={value => {
                const start = Math.round(value)
                update({ listStartOffset: start <= 1 ? undefined : start, listStart: undefined })
              }} />}
            {style.list === 'checklist' && <label className="check-row">
              <input type="checkbox" disabled={editBlocked} aria-label={tr('已勾选')} checked={!!style.checklistChecked}
                onChange={event => update({ checklistChecked: event.target.checked })} />
              {tr('已勾选')}
            </label>}
            {style.list && (() => {
              const level = clampListLevel(style.listLevel ?? 0)
              return (
                <div className="list-indent-controls" data-testid="list-indent-controls">
                  <span className="list-indent-label">
                    {locale === 'en'
                      ? `Nest level ${level + 1} (${listLevelPreviewMarker(style.list, level)})`
                      : `嵌套层级 ${level + 1}（${listLevelPreviewMarker(style.list, level)}）`}
                  </span>
                  <div className="list-indent-buttons">
                    <button
                      type="button"
                      aria-label={locale === 'en' ? 'Decrease list indent' : '减少列表缩进'}
                      title={locale === 'en' ? 'Decrease indent (Shift+Tab)' : '减少缩进 (Shift+Tab)'}
                      disabled={editBlocked || level <= 0}
                      onClick={() => {
                        const next = clampListLevel(level - 1)
                        update({ list: style.list, listLevel: next === 0 ? undefined : next })
                      }}
                    >
                      ⇤
                    </button>
                    <button
                      type="button"
                      aria-label={locale === 'en' ? 'Increase list indent' : '增加列表缩进'}
                      title={locale === 'en' ? 'Increase indent (Tab)' : '增加缩进 (Tab)'}
                      disabled={editBlocked || level >= MAX_LIST_LEVEL}
                      onClick={() => {
                        const next = clampListLevel(level + 1)
                        update({ list: style.list, listLevel: next })
                      }}
                    >
                      ⇥
                    </button>
                  </div>
                </div>
              )
            })()}
            {(uiMode === 'figma' || style.list) && (
              <UnitNumberField disabled={editBlocked} unitDescription={styleDescription} historyLabel="列表间距" diagnosticFamily={2} unit="length"
                unitScale={units.style} label={tr('列表间距')} caption={locale === 'en' ? 'List' : '列距'} value={style.listSpacing ?? 0} min={0} max={10000}
                onChange={listSpacing => update({ listSpacing })} />
            )}
          </>
          {paragraphCount > 0 && <details><summary>{tr('分段样式')}</summary>
            {paragraphCount > MAX_PARAGRAPH_OPTIONS && <small>{locale === 'en'
              ? `Showing the first ${Math.min(paragraphCount, MAX_PARAGRAPH_OPTIONS)} of ${paragraphCount} paragraphs.`
              : `仅显示前 ${Math.min(paragraphCount, MAX_PARAGRAPH_OPTIONS)} 段，共 ${paragraphCount} 段。`}</small>}
            <label>{tr('段落')}<MenuSelect
              label={tr('选择段落')}
              value={String(selectedParagraph)}
              options={paragraphOptions}
              onChange={value => setParagraphIndex(Number(value))}
            /></label>
            <label>{tr('对齐')}<MenuSelect
              label={tr('段落对齐')}
              disabled={editBlocked}
              value={paragraph.align}
              options={[
                { value: 'start', label: tr('起始') },
                { value: 'center', label: tr('居中') },
                { value: 'end', label: tr('末尾') },
                { value: 'justify', label: tr('两端对齐') },
              ]}
              onChange={align => updateParagraph({ align: align as TextParagraph['align'] })}
            /></label>
            <label>{locale === 'en' ? 'Paragraph list' : '本段列表'}<MenuSelect
              label={locale === 'en' ? 'Paragraph list style' : '本段列表样式'}
              disabled={editBlocked}
              value={paragraph.list ?? ''}
              options={[
                { value: '', label: locale === 'en' ? 'Inherit layer' : '继承图层' },
                { value: 'none', label: tr('无') },
                { value: 'bullet', label: tr('项目符号列表') },
                { value: 'ordered', label: tr('编号列表') },
                ...(uiMode === 'figma'
                  ? [{ value: 'checklist', label: tr('检查清单') }]
                  : paragraph.list === 'checklist'
                    ? [{ value: 'checklist', label: tr('检查清单'), disabled: true }]
                    : []),
              ]}
              onChange={value => {
                if (uiMode !== 'figma' && value === 'checklist') return
                if (!value) updateParagraph({ list: undefined, listLevel: undefined, listStartOffset: undefined, isFirstLineOfList: undefined, checklistChecked: undefined })
                else if (value === 'none') updateParagraph({ list: 'none', listLevel: undefined, listStartOffset: undefined, isFirstLineOfList: undefined, checklistChecked: undefined })
                else updateParagraph({
                  list: value as 'bullet' | 'ordered' | 'checklist',
                  listLevel: paragraph.listLevel,
                  ...(value === 'ordered' ? {} : { listStartOffset: undefined }),
                  ...(value === 'checklist' ? {} : { checklistChecked: undefined }),
                })
              }}
            /></label>
            {(() => {
              const effectiveList = paragraph.list === 'none' ? undefined : (paragraph.list ?? style.list)
              if (!effectiveList) return null
              const pLevel = clampListLevel(paragraph.listLevel ?? style.listLevel ?? 0)
              return (
                <div className="list-indent-controls" data-testid="paragraph-list-indent-controls">
                  <span className="list-indent-label">
                    {locale === 'en'
                      ? `Paragraph level ${pLevel + 1} (${listLevelPreviewMarker(effectiveList, pLevel)})`
                      : `本段层级 ${pLevel + 1}（${listLevelPreviewMarker(effectiveList, pLevel)}）`}
                  </span>
                  <div className="list-indent-buttons">
                    <button
                      type="button"
                      aria-label={locale === 'en' ? 'Decrease paragraph list indent' : '减少本段缩进'}
                      disabled={editBlocked || pLevel <= 0}
                      onClick={() => updateParagraph({ list: effectiveList, listLevel: clampListLevel(pLevel - 1) })}
                    >
                      ⇤
                    </button>
                    <button
                      type="button"
                      aria-label={locale === 'en' ? 'Increase paragraph list indent' : '增加本段缩进'}
                      disabled={editBlocked || pLevel >= MAX_LIST_LEVEL}
                      onClick={() => updateParagraph({ list: effectiveList, listLevel: clampListLevel(pLevel + 1) })}
                    >
                      ⇥
                    </button>
                  </div>
                </div>
              )
            })()}
            {paragraph.list === 'ordered' || (paragraph.list === undefined && style.list === 'ordered') ? <>
              <NumberField disabled={editBlocked} historyLabel="起始编号" diagnosticFamily={2} unit="number"
                label={tr('起始编号')} value={paragraph.listStartOffset ?? style.listStartOffset ?? style.listStart ?? 1} min={1} max={100000}
                onChange={value => updateParagraph({ listStartOffset: Math.round(value) <= 1 ? undefined : Math.round(value) })} />
              <label className="check-row">
                <input type="checkbox" disabled={editBlocked} aria-label={tr('从此段重新编号')}
                  checked={!!paragraph.isFirstLineOfList}
                  onChange={event => updateParagraph({ isFirstLineOfList: event.target.checked ? true : undefined })} />
                {tr('从此段重新编号')}
              </label>
            </> : null}
            {paragraph.list === 'checklist' || (paragraph.list === undefined && style.list === 'checklist') ? <label className="check-row">
              <input type="checkbox" disabled={editBlocked} aria-label={tr('已勾选')}
                checked={paragraph.checklistChecked ?? style.checklistChecked ?? false}
                onChange={event => updateParagraph({ checklistChecked: event.target.checked })} />
              {tr('已勾选')}
            </label> : null}
            <NumberField disabled={editBlocked} label="段落最小行高" value={paragraph.minimumLineHeight} min={0} max={paragraph.maximumLineHeight || 10000} onChange={minimumLineHeight=>updateParagraph({minimumLineHeight})}/>
            <NumberField disabled={editBlocked} label="段落最大行高" value={paragraph.maximumLineHeight} min={0} max={10000} onChange={maximumLineHeight=>updateParagraph({maximumLineHeight})}/>
            <small>{tr('行高为文档单位，0 表示不限制。')}</small>
            <NumberField disabled={editBlocked} label="本段段后间距" value={paragraph.spacing} min={0} max={10000} onChange={spacing=>updateParagraph({spacing})}/>
            <NumberField disabled={editBlocked} label="本段首行缩进" value={paragraph.indent} min={-10000} max={10000} onChange={indent=>updateParagraph({indent})}/>
          </details>}
          <label className="labeled-select">{tr("方向")}<MenuSelect
              label={tr("文字方向")}
              disabled={editBlocked}
              value={style.direction}
              options={[
                { value: 'auto', label: tr("自动") },
                { value: 'ltr', label: tr("从左到右") },
                { value: 'rtl', label: tr("从右到左") },
              ]}
              onChange={direction => update({ direction: direction as TextStyle['direction'] })}
            /></label>
          <label className="labeled-select">{tr('文字大小写')}<MenuSelect
            label={tr('文字大小写')}
            disabled={editBlocked}
            value={textCase}
            options={[
              ...(textCase === 'mixed' ? [{ value: 'mixed', label: tr('混合'), disabled: true }] : []),
              { value: 'original', label: tr('按原文') },
              { value: 'upper', label: tr('全部大写') },
              { value: 'lower', label: tr('全部小写') },
              { value: 'title', label: tr('词首大写') },
              ...(uiMode === 'figma' || textCase === 'smallCaps' || textCase === 'smallCapsForced' ? [
                { value: 'smallCaps', label: tr('小型大写') },
                { value: 'smallCapsForced', label: tr('强制小型大写') },
              ] : []),
            ]}
            onChange={value => update({ textCase: value as TextStyle['textCase'] })}
          /></label>
          <label className="labeled-select">{tr("排版走向")}<MenuSelect
              label={tr("文字排版走向")}
              disabled={editBlocked}
              value={style.writingMode ?? 'horizontal'}
              options={[
                { value: 'horizontal', label: tr("水平") },
                { value: 'vertical', label: tr("竖排") },
              ]}
              onChange={writingMode => update({ writingMode: writingMode === 'vertical' ? 'vertical' : undefined })}
            /></label>
          <div className="opentype-visual-panel" data-testid="opentype-visual-panel">
            <div className="opentype-visual-header">
              <span>{locale === 'en' ? 'OpenType features' : 'OpenType 特性面板'}</span>
            </div>
            {openTypeGroups.map(group => (
              <div className="opentype-group" key={group.id}>
                <span className="opentype-group-title">{locale === 'en' ? group.en : group.zh}</span>
                <div className="opentype-chip-grid" role="group" aria-label={locale === 'en' ? group.en : group.zh}>
                  {group.items.map(spec => {
                    const active = openTypeFeatureState(style.features, spec.tag, !!spec.defaultOn)
                    const name = locale === 'en' ? spec.en : spec.zh
                    return (
                      <button
                        key={spec.tag}
                        type="button"
                        disabled={editBlocked}
                        className="opentype-chip"
                        data-opentype-tag={spec.tag}
                        aria-pressed={active}
                        title={`${name} (${spec.tag})`}
                        onClick={() => {
                          if (!canMutateText()) return
                          const nextEnabled = !active
                          const primaryNext = setOpenTypeFeature(style.features, spec, nextEnabled)
                          setFeaturesDraft((primaryNext ?? []).join(','))
                          editor.updateProperties(
                            ids,
                            (n) => {
                              const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
                              const next = setOpenTypeFeature(n.textStyle?.features, spec, nextEnabled)
                              applyWholeTextStyle(n, { features: next })
                              if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
                            },
                            '修改文字排版',
                          )
                        }}
                      >
                        <span className="opentype-chip-sample" aria-hidden="true">{spec.sample}</span>
                        <span className="opentype-chip-label">{name}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
          <label className="text-style-text-field"><span className="text-style-field-label">{tr("OpenType 特性")}</span><input
              aria-label={tr("OpenType 特性")}
              disabled={editBlocked}
              type="text"
              placeholder="-liga,kern,ss01"
              value={featuresDraft}
              onChange={(e) => setFeaturesDraft(e.currentTarget.value)}
              onBlur={() => { pending.current.commit() }}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
            />
          </label>
          {hint(featuresHint)}
          <div ref={variationRowsRef} data-variation-rows-group="">{tr("变体轴")}
            {variationRows.map((row, i) => (
              <div className="feature-row" key={i}>
                <input
                  aria-label={`${locale === 'en' ? 'Variation axis tag' : '变体轴标签'} ${i + 1}`}
                  disabled={editBlocked}
                  type="text"
                  placeholder="wdth"
                  value={row.tag}
                  onChange={(e) => setVariationRows(variationRows.map((r, j) => j === i ? { ...r, tag: e.currentTarget.value } : r))}
                  onBlur={commitVariations}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                    else if (e.key === 'Escape') {
                      e.preventDefault()
                      e.stopPropagation()
                      setVariationRows((style.variations ?? []).map((v) => ({ tag: v.tag, value: String(v.value) })))
                      e.currentTarget.blur()
                    }
                  }}
                />
                <input
                  aria-label={`${locale === 'en' ? 'Variation axis value' : '变体轴数值'} ${i + 1}`}
                  disabled={editBlocked}
                  type="text"
                  inputMode="decimal"
                  value={row.value}
                  onChange={(e) => setVariationRows(variationRows.map((r, j) => j === i ? { ...r, value: e.currentTarget.value } : r))}
                  onBlur={commitVariations}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                    else if (e.key === 'Escape') {
                      e.preventDefault()
                      e.stopPropagation()
                      setVariationRows((style.variations ?? []).map((v) => ({ tag: v.tag, value: String(v.value) })))
                      e.currentTarget.blur()
                    }
                  }}
                />
                {row.tag.trim() === 'wght' && <span>{tr("由字重字段控制")}</span>}
                <button
                  type="button"
                  disabled={editBlocked}
                  aria-label={`${locale === 'en' ? 'Remove variation axis' : '删除变体轴'} ${i + 1}`}
                  onClick={() => {
                    if (!canMutateText()) return
                    const removedTag = row.tag.trim()
                    const next = variationRows.filter((_, j) => j !== i)
                    setVariationRows(next)
                    if (!variationsIssue(next)) {
                      if (ids.length <= 1) {
                        const vars = toVariations(next)
                        update({ variations: vars.length ? vars : undefined })
                      } else if (variationTagValid(removedTag)) {
                        editor.updateProperties(
                          ids,
                          (n) => {
                            const styleEdit = uiMode === 'figma' ? beginSharedStyleEdit(n) : undefined
                            const kept = (n.textStyle?.variations ?? []).filter(v => v.tag !== removedTag)
                            applyWholeTextStyle(n, { variations: kept.length ? kept : undefined })
                            if (styleEdit) detachEditedTextStyle(n, styleEdit, false)
                          },
                          '修改文字排版',
                        )
                      }
                    }
                  }}
                >
                  −
                </button>
              </div>
            ))}
            <button
              type="button"
              disabled={editBlocked}
              aria-label={tr("添加变体轴")}
              onClick={() => { if (!editBlocked) setVariationRows([...variationRows, { tag: '', value: '' }]) }}
            >
              ＋
            </button>
          </div>
          {hint(variationsHint)}
          <label className="text-style-text-field"><span className="text-style-field-label">{tr("后备字体")}</span><input
              aria-label={tr("后备字体")}
              disabled={editBlocked}
              type="text"
              placeholder={tr("逗号分隔字体资源编号")}
              value={fallbacksDraft}
              onChange={(e) => setFallbacksDraft(e.currentTarget.value)}
              onBlur={() => { pending.current.commit() }}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur() }}
            />
          </label>
          {hint(fallbacksHint)}
        </>
        return (
          <details className="layout-options figma-type-advanced" open={unmatchedFonts.length > 0 || undefined}>
            <summary>{locale === 'en' ? 'Type settings & fonts' : '更多排版与字体管理'}</summary>
            {secondaryTypeControls}
          </details>
        )
      })()}
    </div>
  )
  function toVariations(rows: VariationRow[]) {
    return rows
      .filter((r) => r.value.trim() !== '')
      .map((r) => ({ tag: r.tag.trim(), value: Number(r.value.trim()) }))
      .filter((v) => variationTagValid(v.tag) && Number.isFinite(v.value) && Math.abs(v.value) <= 10000)
  }
  function commitVariations() { pending.current.commit() }
}

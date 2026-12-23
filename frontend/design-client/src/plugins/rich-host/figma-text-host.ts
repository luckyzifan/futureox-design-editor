import { defaultTextStyle, type DesignDocument, type DesignNode, type Paint, type TextRun, type TextStyle } from '../../model'
import { figmaTextRunColor } from './colors'
import { figmaDocumentColorSpace } from './document-color-profile'
import { PluginApiError } from './errors'
import { replaceTextStyleFont } from './figma-text-fonts'
import {
  applyPluginTextEdit,
  applyPluginTextRangeStyle,
  parseFigmaHyperlink,
  parseFigmaRangeTextCase,
  readTextRangeFontNames,
  readTextRangeProperty,
  styledTextSegments,
  validateRangeOffsets,
  type TextSegmentHelpers,
} from './text-segments'
import { finite, record, shortText } from './value-guards'

export type FigmaTextHostContext = {
  stagedDocument(): DesignDocument
  textHelpers(node: DesignNode): TextSegmentHelpers
  ensureRoom(): void
  queueTextResult(id: string, node: DesignNode, styleChanged: boolean): void
  requireFont(family: string, style: string): { fontId: string; weight: number; italic: boolean }
  mapRangeFills(value: unknown): Paint[]
  lineHeightOf(value: unknown, fontSize: number): { auto: boolean; multiplier: number; pixels?: number }
  letterSpacingOf(value: unknown, fontSize: number): number
  applyStyleId(id: string, field: 'fillStyleId' | 'textStyleId', styleId: string | null): void
}

export type FigmaTextHostResult = { handled: true; value: unknown } | { handled: false }

export function handleFigmaTextHostOp(op: string, body: Record<string, unknown>, ctx: FigmaTextHostContext): FigmaTextHostResult {
  if (op === 'textSegments') {
    const id = shortText(body.id, 'id', 80)
    const node = ctx.stagedDocument().nodes[id]
    if (!node) throw new PluginApiError('not_found', 'Node does not exist')
    return { handled: true, value: styledTextSegments(node, body.fields, body.start, body.end, ctx.textHelpers(node)) }
  }
  if (op === 'textRangeRead' || op === 'textRangeFontNames') {
    const id = shortText(body.id, 'id', 80)
    const node = ctx.stagedDocument().nodes[id]
    if (!node) throw new PluginApiError('not_found', 'Node does not exist')
    return {
      handled: true,
      value: op === 'textRangeFontNames'
        ? readTextRangeFontNames(node, body.start, body.end, ctx.textHelpers(node))
        : readTextRangeProperty(node, body.field, body.start, body.end, ctx.textHelpers(node)),
    }
  }
  if (op !== 'textEdit' && op !== 'textRangeWrite') return { handled: false }
  const id = shortText(body.id, 'id', 80)
  ctx.ensureRoom()
  const stagedNode = ctx.stagedDocument().nodes[id]
  if (!stagedNode) throw new PluginApiError('not_found', 'Node does not exist')
  const docNode = structuredClone(stagedNode)
  if (docNode.kind !== 'text') throw new PluginApiError('invalid_kind', 'Text range methods require a text node')
  if (docNode.locked) throw new PluginApiError('locked', 'Locked text nodes cannot be edited')
  let styleChanged = false
  if (op === 'textEdit') {
    const editMode = body.mode === 'delete' ? 'delete' : 'insert'
    applyPluginTextEdit(
      docNode,
      editMode,
      body.start,
      editMode === 'delete' ? body.end : body.value,
      body.useStyle,
    )
  } else {
    const field = String(body.field)
    if (field === 'fillStyleId' || field === 'textStyleId') {
      const raw = body.value
      if (raw !== null && raw !== undefined && raw !== '' && typeof raw !== 'string')
        throw new PluginApiError('invalid_value', `${field} must be a style id string`)
      const styleId = raw === null || raw === undefined || raw === '' ? null : shortText(raw, field, 128)
      const [start, end] = validateRangeOffsets(docNode.text.length, body.start, body.end)
      if (start === end) return { handled: true, value: null }
      if (start !== 0 || end !== docNode.text.length)
        throw new PluginApiError('unsupported_api', 'Partial-range shared style ids are not supported')
      ctx.applyStyleId(id, field, styleId)
      return { handled: true, value: null }
    }
    const value = body.value
    const patch: Partial<Omit<TextRun, 'start' | 'end'>> = {}
    let skipRangeStyle = false
    if (field === 'fontSize') {
      patch.fontSize = finite(value, 'fontSize', 1, 4096)
    } else if (field === 'fontName') {
      const font = record(value, 'fontName')
      const resolved = ctx.requireFont(
        shortText(font.family, 'fontName.family', 200),
        shortText(font.style ?? 'Regular', 'fontName.style', 80),
      )
      patch.fontId = resolved.fontId
      patch.weight = resolved.weight
      patch.italic = resolved.italic
      const [start, end] = validateRangeOffsets(docNode.text.length, body.start, body.end)
      if (start === 0 && end === docNode.text.length) {
        docNode.textStyle = replaceTextStyleFont(docNode.textStyle, resolved)
        styleChanged = true
      }
    } else if (field === 'fills') {
      const mapped = ctx.mapRangeFills(value)
      if (mapped.some(p => p.kind !== 'solid'))
        throw new PluginApiError('unsupported_api', 'Range text fills currently support SOLID paints')
      const visibleSolid = mapped.find(p => p.visible !== false)
      if (visibleSolid) {
        // Runs already persist explicit alpha in the document space; opaque
        // sRGB colors keep their existing hex form.
        const { color, opacity } = visibleSolid
        patch.color = figmaTextRunColor(color, opacity, figmaDocumentColorSpace(ctx.stagedDocument()))
      } else {
        patch.color = undefined
      }
    } else if (field === 'textDecoration') {
      if (value !== 'NONE' && value !== 'UNDERLINE' && value !== 'STRIKETHROUGH')
        throw new PluginApiError('unsupported_api', `Range textDecoration ${String(value)} is not available`)
      patch.underline = value === 'UNDERLINE' ? true : undefined
      patch.strikethrough = value === 'STRIKETHROUGH' ? true : undefined
    } else if (field === 'textCase') {
      patch.textCase = parseFigmaRangeTextCase(value)
    } else if (field === 'letterSpacing') {
      patch.letterSpacing = ctx.letterSpacingOf(value, docNode.fontSize || 16)
    } else if (field === 'lineHeight') {
      const parsed = ctx.lineHeightOf(value, docNode.fontSize || 16)
      const [start, end] = validateRangeOffsets(docNode.text.length, body.start, body.end)
      const fullRange = start < end && start === 0 && end === docNode.text.length
      const clearRunLineHeights = () => {
        if (docNode.textRuns?.length)
          docNode.textRuns = docNode.textRuns.map(({ lineHeight: _lineHeight, ...run }) => run)
      }
      if (parsed.pixels !== undefined) {
        if (start === end) {
          skipRangeStyle = true
        } else if (fullRange && !docNode.textRuns?.some(run => run.paragraph !== undefined)) {
          const style = { ...defaultTextStyle(), ...(docNode.textStyle ?? {}) }
          style.lineHeightAuto = false
          style.lineHeight = parsed.multiplier
          style.lineHeightPixels = parsed.pixels
          docNode.textStyle = style
          clearRunLineHeights()
          styleChanged = true
          skipRangeStyle = true
        } else {
          // Partial-range pixel line heights are stored as a multiplier against
          // the effective base font size; runs with paragraph metrics keep
          // their fixed paragraph spacing.
          const baseSize = docNode.fontSize || 16
          patch.lineHeight = Math.max(0.1, Math.min(10, parsed.pixels / Math.max(baseSize, 1)))
        }
      } else if (parsed.auto && fullRange) {
        const style = { ...defaultTextStyle(), ...(docNode.textStyle ?? {}) }
        style.lineHeightAuto = true
        style.lineHeight = style.lineHeight || 1.35
        delete style.lineHeightPixels
        docNode.textStyle = style
        clearRunLineHeights()
        styleChanged = true
        skipRangeStyle = true
      } else {
        patch.lineHeight = parsed.auto ? undefined : parsed.multiplier
        if (!parsed.auto && fullRange) {
          const style = { ...defaultTextStyle(), ...(docNode.textStyle ?? {}) }
          style.lineHeightAuto = false
          style.lineHeight = parsed.multiplier
          delete style.lineHeightPixels
          docNode.textStyle = style
          styleChanged = true
        }
      }
    } else if (field === 'hyperlink') {
      patch.link = parseFigmaHyperlink(value)
    } else {
      throw new PluginApiError('unsupported_api', `Range property ${field} is not available`)
    }
    if (!skipRangeStyle) applyPluginTextRangeStyle(docNode, body.start, body.end, patch)
  }
  ctx.queueTextResult(id, docNode, styleChanged)
  return { handled: true, value: null }
}

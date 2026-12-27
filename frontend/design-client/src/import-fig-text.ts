import { parseFontStyle } from './font-catalog'
import type { ImportWarningSink } from './import-warnings'
import { getGraphemeSegmenter, isPrintableAscii } from './intl-text'
import type { DesignNode, Matrix, TextParagraph, TextRun, TextStyle } from './model'
import { validRangeAxes } from './model'
import { utf8ByteLength } from './shared/encoding'
import { validTextLinkUrl } from './safe-url'

export type FigInstanceTextLayout = {
  owner: string
  path: string
  template: string
  name: string
  digest: string
  width: number
  height: number
  transform: Matrix
}

const FALLBACK_WEIGHT_PATTERNS: ReadonlyArray<readonly [RegExp, number]> = [
  [/extrablack|ultrablack/, 950],
  [/extrabold|ultrabold/, 800],
  [/semibold|demibold/, 600],
  [/extralight|ultralight/, 200],
  [/hairline|thin/, 100],
  [/black|heavy/, 900],
  [/bold/, 700],
  [/medium/, 500],
  [/light/, 300],
  [/regular|normal|book|roman/, 400],
]

/** Unified Figma FontName.style parser: resolves weight (including Heavy=900
 * and bare Italic/Oblique=400) and italic flag consistently across text layers,
 * rich-text runs, styles, and component overrides. */
export function parseFigFontStyle(style: string | undefined): { weight?: number; italic: boolean } {
  const raw = (style || '').trim()
  if (!raw) return { italic: false }
  const parsed = parseFontStyle(raw)
  if (parsed.weight !== undefined || parsed.italic) {
    return { weight: parsed.weight ?? 400, italic: parsed.italic }
  }
  const compact = raw.toLowerCase().replace(/[\s_-]/g, '')
  const italic = /italic|oblique/.test(compact)
  for (const [pattern, value] of FALLBACK_WEIGHT_PATTERNS) {
    if (pattern.test(compact)) return { weight: value, italic }
  }
  return italic ? { weight: 400, italic: true } : { italic: false }
}
const fontName = (font: any): string | undefined => font?.postscript || [font?.family,font?.style].filter(Boolean).join(' ') || undefined
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** Older FIG exports encode Auto as PERCENT 100. Require a measured
 * auto-resizing box whose lines advance by the rounded intrinsic height.
 * A Futureox archive marks the author in meta.json: its writer emits PERCENT
 * 100 only for Auto (an authored 100% is RAW 1.0), so no derived native cache
 * is needed there. Native Figma archives keep the measured check. */
export function hasFigAutomaticLineHeight(record: any, size: number, trustedGenerator = false): boolean {
  if (record.lineHeight?.units !== 'PERCENT' || record.lineHeight.value !== 100 ||
      record.textData?.styleOverrideTable?.some((run: any) => run.lineHeight !== undefined)) return false
  if (trustedGenerator) return true
  if (!['WIDTH_AND_HEIGHT', 'HEIGHT'].includes(record.textAutoResize)) return false
  const derived = record.derivedTextData
  const lines = derived?.baselines
  const intrinsic = derived?.fontMetaData?.[0]?.fontLineHeight * size
  const advance = Math.round(intrinsic)
  return derived?.fontMetaData?.length === 1 && Number.isFinite(intrinsic) && advance > 0 &&
    Math.abs(advance - size) > 0.5 && Array.isArray(lines) && lines.length > 0 &&
    Math.abs(derived.layoutSize?.y - lines.length * advance) < 1e-3 &&
    lines.every((line, index) => (Math.abs(line?.lineHeight - intrinsic) < 1e-3 ||
      Math.abs(line?.lineHeight - advance) < 1e-3) &&
      Math.abs(line?.lineY - index * advance) < 1e-3)
}

/** Literal run-level PIXELS / PERCENT / RAW values. */
function lineHeightMultiplier(value: any, size: number): number | undefined {
  if (!value || typeof value !== 'object' || !finite(value.value) || !(size >= 1)) return
  if (value.units === 'PIXELS') return value.value / size
  if (value.units === 'PERCENT') return value.value / 100
  if (value.units === 'RAW') return value.value
}
function letterSpacingPixels(value: any, size: number): number | undefined {
  if (!value || typeof value !== 'object' || !finite(value.value)) return
  if (value.units === 'PIXELS') return value.value
  if (value.units === 'PERCENT' && size >= 1) return size * value.value / 100
}
/** Figma wrap styles and ending truncation. The full string stays editable;
 * layout recomputes the break and the ellipsis from the box. */
export function applyFigTextLayout(style: TextStyle, record: any, warnings?: { add(message: string): unknown }) {
  const wrap = record?.textWrapStyle
  if (wrap === 'AUTO') delete style.wrapStyle
  else if (wrap === 'BALANCE') style.wrapStyle = 'balance'
  else if (wrap === 'PRETTY') style.wrapStyle = 'pretty'
  else if (wrap !== undefined) warnings?.add(`文字换行 ${wrap} 尚需核对`)
  const truncation = record?.textTruncation
  if (truncation !== undefined) {
    if (truncation === 'DISABLED') {
      delete style.truncation
      delete style.maxLines
    } else if (truncation === 'ENDING') {
      style.truncation = 'ending'
    } else {
      warnings?.add(`文字截断 ${truncation} 尚需核对`)
    }
  }
  const leadingTrim = record?.leadingTrim
  if (leadingTrim !== undefined) {
    if (leadingTrim === 'CAP_HEIGHT') style.leadingTrim = 'cap-height'
    else if (leadingTrim === 'NONE') delete style.leadingTrim
    else warnings?.add(`垂直修边 ${leadingTrim} 尚需核对`)
  }
  const writingMode = record?.textWritingMode
  if (writingMode !== undefined) {
    if (writingMode === 'VERTICAL') style.writingMode = 'vertical'
    else if (writingMode === 'HORIZONTAL') delete style.writingMode
    else warnings?.add(`书写方向 ${writingMode} 尚需核对`)
  }
}

export function figTextCase(value: unknown): TextRun['textCase'] {
  switch (value) {
    case 'UPPER': return 'upper'
    case 'LOWER': return 'lower'
    case 'TITLE': return 'title'
    case 'SMALL_CAPS': return 'smallCaps'
    case 'SMALL_CAPS_FORCED': return 'smallCapsForced'
    case 'ORIGINAL': return 'original'
  }
}

const HEX_TABLE = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))

function digestHex(bytes: unknown): string | undefined {
  if (!(bytes instanceof Uint8Array) || bytes.length !== 20) return
  let hex = ''
  for (let i = 0; i < 20; i++) hex += HEX_TABLE[bytes[i]]
  return hex
}
function fontKey(font: any) {
  return [font?.family, font?.style].filter(Boolean).join('\0').toLowerCase()
}
/** Verify that an occurrence measured the same declared face and text range. */
export function figInstanceTextFace(record: any, measured: any, text: string) {
  if (!record?.fontName?.family || !Array.isArray(measured?.fontMetaData) ||
      measured.fontMetaData.length !== 1 || !Array.isArray(measured.baselines) ||
      measured.baselines[0]?.firstCharacter !== 0 || measured.baselines.at(-1)?.endCharacter !== text.length) return
  const face = measured.fontMetaData[0]
  const name = fontName(record.fontName)
  const digest = digestHex(face?.fontDigest)
  if (name && digest && fontKey(face?.key) === fontKey(record.fontName)) return { name, digest }
}
/** SHA-1 values FIG stored on the measured face. Empty when the file has none. */
function figFontDigests(record: any) {
  const byKey = new Map<string, string>()
  for (const meta of [...(record.derivedTextData?.fontMetaData || []), ...(record.textData?.fontMetaData || [])]) {
    const digest = digestHex(meta?.fontDigest)
    const key = fontKey(meta?.key)
    if (digest && key && !byKey.has(key)) byKey.set(key, digest)
  }
  return byKey
}

// Only the positions of explicit wght entries are needed on export. The
// numbers always come from the current editable weight, never this record.
type NativeFace = {family:string; style:string; postscript:string}
type NativeFaces = {layer?:NativeFace; ranges:[number,number,NativeFace][]}
export type WeightSlots = {layer?: number; ranges: [number, number, number][]; names?:NativeFaces}

function nativeFace(raw: any): NativeFace | undefined {
  const plain = (v:unknown) => typeof v==='string' && v.trim().length > 0 && v.length<=200
    && !/\p{Cc}/u.test(v) && utf8ByteLength(v)<=200
  if(!plain(raw?.family) || !plain(raw.style) || raw.postscript!=='' && !plain(raw.postscript)) return
  const {family,style,postscript} = raw
  return {family,style,postscript}
}

type ImportedFontMaps = {
  runs?: Record<string, string>
  runDigests?: Record<string, string>
  slots?: WeightSlots
}

const importedFontMapsByNode = new WeakMap<object, ImportedFontMaps>()

/** Figma Desktop archives have one style ID per code point. Document
 * offsets use UTF-16. Preserve legacy UTF-16 arrays while still expanding
 * code-point arrays (including those with trailing 0 sentinels). */
function utf16StyleIds(text: string, ids: readonly number[]): readonly number[] {
  if (!ids.length) return ids
  let codePoints = 0
  let hasSurrogate = false
  for (const ch of text) {
    codePoints++
    if (ch.length === 2) hasSurrogate = true
  }
  if (!hasSurrogate) return ids
  const expand = (limit: number) => {
    const expanded: number[] = []
    let count = 0
    for (const ch of text) {
      if (count === limit) break
      const id = ids[count++]
      expanded.push(id)
      if (ch.length === 2) expanded.push(id)
    }
    return expanded
  }
  if (ids.length <= codePoints) return expand(ids.length)
  let trailingAllZero = true
  for (let i = codePoints; i < ids.length; i++) {
    if (ids[i] !== 0) { trailingAllZero = false; break }
  }
  if (!trailingAllZero) return ids
  if (ids.length !== text.length) return expand(codePoints)
  // `ids.length === text.length` with trailing zeros past `codePoints`:
  // keep legacy UTF-16 arrays where every surrogate pair agrees (and single-
  // code-point partial surrogate tests like '🙂' with [1, 0]), but expand
  // multi-code-point code-point-indexed arrays whose low surrogates disagree.
  if (codePoints > 1) {
    let utf16Offset = 0
    for (const ch of text) {
      if (ch.length === 2 && utf16Offset + 1 < ids.length && ids[utf16Offset] !== ids[utf16Offset + 1]) {
        return expand(codePoints)
      }
      utf16Offset += ch.length
    }
  }
  return ids
}

/** Figma stores `fillPaints` bottom-to-top; the last visible paint is visually topmost. */
export function topVisibleFigFillPaint(fillPaints: unknown): any {
  if (!Array.isArray(fillPaints)) return undefined
  for (let index = fillPaints.length - 1; index >= 0; index--) {
    const paint = fillPaints[index]
    if (paint && paint.visible !== false) return paint
  }
  return undefined
}

/** Index the style table once. The text and grapheme boundaries stay intact. */
export function importFigTextRuns(node: DesignNode, record: any, warnings: ImportWarningSink, colorSpace: 'srgb' | 'display-p3' = 'srgb',
  slots?: WeightSlots, restoreSketchParagraphs = false) {
  const styles = new Map<number, any>((record.textData?.styleOverrideTable || []).map((s: any)=>[s.styleID,s]))
  const ids = utf16StyleIds(node.text ?? '', record.textData?.characterStyleIDs || [])
  const runs: TextRun[] = [], fonts: Record<string,string> = {}, runDigests: Record<string, string> = {}
  const digests = figFontDigests(record)
  const layerParsed = parseFigFontStyle(record.fontName?.style)
  const named = layerParsed.weight ?? 400
  const layerItalic = Boolean(node.textStyle?.italic || layerParsed.italic)
  const layer = rangeAxes(record.fontVariations)
  const names:NativeFaces = {layer:nativeFace(record.fontName),ranges:[]}
  if (node.textStyle) node.textStyle.weight = layer?.weight ?? named
  if (slots && layer?.slot !== undefined) slots.layer = layer.slot
  const canRestoreSketchParagraphs = restoreSketchParagraphs &&
    (!Array.isArray(record.textData?.lines) || record.textData.lines.every((line: any) => (line?.lineType ?? 'PLAIN') === 'PLAIN'))
  let previous: unknown
  if (ids.length && styles.size && node.text) {
    const applyStyleRange = (start: number, end: number) => {
      const id=ids[start], style=styles.get(id)
      if (id === 0 || !style) { previous=undefined; return }
      if (id === previous && runs.at(-1)?.end === start) { runs.at(-1)!.end=end; return }
      const run: TextRun = {start,end}
      if (style.fontSize !== undefined) {
        if (finite(style.fontSize) && style.fontSize >= 1 && style.fontSize <= 4096) {
          run.fontSize = style.fontSize
        } else {
          warnings.add(`文字片段 fontSize=${style.fontSize} 尚需核对`)
        }
      }
      if (style.fontName) {
        const parsedStyle = parseFigFontStyle(style.fontName.style)
        run.weight = parsedStyle.weight ?? 400
        if (parsedStyle.italic) run.italic = true
        else if (layerItalic) run.italic = false
      }
      const caseValue=figTextCase(style.textCase)
      if (caseValue) run.textCase=caseValue
      else if (style.textCase) warnings.add(`文字片段大小写 ${style.textCase} 尚需核对`)
      const fill = topVisibleFigFillPaint(style.fillPaints)
      if (fill?.type==='SOLID' && fill.color) {
        const {r=0,g=0,b=0,a=1}=fill.color
        const opacity = fill.opacity ?? 1
        if (finite(r) && finite(g) && finite(b) && finite(a) && finite(opacity)) {
          const clampUnit = (v: number) => Math.max(0, Math.min(1, v))
          const clampP3 = (v: number) => Math.max(-65504, Math.min(65504, v))
          const outOfRange =
            (colorSpace === 'srgb' && (r < 0 || r > 1 || g < 0 || g > 1 || b < 0 || b > 1)) ||
            (colorSpace !== 'srgb' && (Math.abs(r) > 65504 || Math.abs(g) > 65504 || Math.abs(b) > 65504)) ||
            a < 0 || a > 1 || opacity < 0 || opacity > 1
          const cr = colorSpace === 'srgb' ? clampUnit(r) : clampP3(r)
          const cg = colorSpace === 'srgb' ? clampUnit(g) : clampP3(g)
          const cb = colorSpace === 'srgb' ? clampUnit(b) : clampP3(b)
          const ca = clampUnit(clampUnit(a) * clampUnit(opacity))
          if (outOfRange) warnings.add('文字片段填充颜色超出有效范围，已裁剪')
          run.color=`color(${colorSpace} ${cr} ${cg} ${cb} / ${ca})`
        } else {
          warnings.add('文字片段填充颜色无效，已忽略')
        }
      } else if (fill) warnings.add('文字片段非纯色填充尚需核对')
      if (style.hyperlink && typeof style.hyperlink === 'object') {
        const url = style.hyperlink.url
        if (typeof url === 'string' && url) {
          if (validTextLinkUrl(url)) run.link = url
          else warnings.add(`hyperlink.url=${url} was not applied`)
        }
      }
      const effectiveDecoration = style.textDecoration ?? record.textDecoration
      if (effectiveDecoration === 'UNDERLINE') run.underline = true
      if (effectiveDecoration === 'STRIKETHROUGH') run.strikethrough = true
      if (style.textDecorationStyle && style.textDecorationStyle !== 'SOLID' && style.textDecorationStyle !== 'NONE') {
        warnings.add(`textDecorationStyle=${style.textDecorationStyle} 尚需核对`)
      }
      if (style.textDecorationSkipInk === false) warnings.add('textDecorationSkipInk=false 尚需核对')
      if (style.textDecorationThickness !== undefined && style.textDecorationThickness !== null) warnings.add('textDecorationThickness 尚需核对')
      if (style.textDecorationOffset !== undefined && style.textDecorationOffset !== null) warnings.add('textDecorationOffset 尚需核对')
      const metricSize = run.fontSize ?? node.fontSize
      const lineHeight = lineHeightMultiplier(style.lineHeight, metricSize)
      // Our writer emits RAW for segment lineHeight and PIXELS for the
      // re-expressed fixed Sketch paragraph. Only restore the latter for
      // our own archive carrying a retained Sketch line box; ordinary FIG
      // segment units and list formatting keep their existing semantics.
      const pixels = style.lineHeight?.value
      const align = style.textAlignHorizontal === undefined ? node.textStyle?.align
        : style.textAlignHorizontal === 'CENTER' ? 'center'
        : style.textAlignHorizontal === 'RIGHT' ? 'end'
        : style.textAlignHorizontal === 'JUSTIFIED' ? 'justify'
        : style.textAlignHorizontal === 'LEFT' ? 'start' : undefined
      const spacing = style.paragraphSpacing ?? 0, indent = style.paragraphIndent ?? 0
      if (canRestoreSketchParagraphs && style.lineHeight?.units === 'PIXELS' &&
          Number.isFinite(pixels) && pixels > 0 && pixels <= 10000 &&
          align && Number.isFinite(spacing) && spacing >= 0 && spacing <= 10000 &&
          Number.isFinite(indent) && Math.abs(indent) <= 10000) {
        run.paragraph = { align, minimumLineHeight: pixels, maximumLineHeight: pixels, spacing, indent }
      } else {
        if (style.lineHeight !== undefined && (lineHeight === undefined || lineHeight < 0.1 || lineHeight > 10)) warnings.add('文字片段 lineHeight 尚需核对')
        else if (lineHeight !== undefined) run.lineHeight = lineHeight
        if (style.textAlignHorizontal !== undefined || style.paragraphSpacing !== undefined || style.paragraphIndent !== undefined) {
          const paragraphAlign = style.textAlignHorizontal === undefined ? (node.textStyle?.align ?? 'start') : align
          const paragraphSpacing = style.paragraphSpacing ?? node.textStyle?.paragraphSpacing ?? 0
          const paragraphIndent = style.paragraphIndent ?? node.textStyle?.paragraphIndent ?? 0
          if (paragraphAlign && Number.isFinite(paragraphSpacing) && paragraphSpacing >= 0 && paragraphSpacing <= 10000 &&
              Number.isFinite(paragraphIndent) && Math.abs(paragraphIndent) <= 10000) {
            run.paragraph = {
              align: paragraphAlign,
              minimumLineHeight: 0, maximumLineHeight: 0,
              spacing: paragraphSpacing, indent: paragraphIndent,
            }
          }
        }
      }
      const tracking = letterSpacingPixels(style.letterSpacing, metricSize)
      if (style.letterSpacing !== undefined && (tracking === undefined || Math.abs(tracking) > 1000)) warnings.add('文字片段 letterSpacing 尚需核对')
      else if (tracking !== undefined) run.letterSpacing = tracking
      const font=fontName(style.fontName)
      if (font) {
        const index = String(runs.length)
        fonts[index]=font
        const digest = digests.get(fontKey(style.fontName))
        if (digest) runDigests[index] = digest
      }
      if (style.textAlignHorizontal !== undefined && !run.paragraph) warnings.add('文字片段 textAlignHorizontal 尚需核对')
      runs.push(run); previous=id
    }
    if (isPrintableAscii(node.text)) {
      for (let start = 0; start < node.text.length; start++) applyStyleRange(start, start + 1)
    } else {
      for (const segment of getGraphemeSegmenter().segment(node.text)) {
        applyStyleRange(segment.index, segment.index + segment.segment.length)
      }
    }
  }
  // Do not promote a partial surrogate pair or combining sequence to a
  // whole-grapheme variation. Other typography retains its existing path.
  for (const run of runs) {
    const entry = styles.get(ids[run.start])
    const face = nativeFace(entry?.fontName)
    const values = entry?.fontVariations
    const hasOt = entry?.toggledOnOTFeatures !== undefined || entry?.toggledOffOTFeatures !== undefined ||
      hasFontVariantKeys(entry)
    if (!face && values === undefined && !hasOt) continue
    let i = run.start + 1
    while (i < run.end && ids[i] === ids[run.start]) i++
    if (i < run.end) {
      warnings.add('FIG 文字区段的字体或字体轴在字符内部发生变化。请保留原始 .fig 文件。')
      continue
    }
    if (face) names.ranges.push([run.start,run.end,face])
    if (hasOt) {
      const otFeatures: string[] = []
      collectFontVariantFeatures(entry, otFeatures)
      let validOt = true
      for (const [field, on] of [['toggledOnOTFeatures', true], ['toggledOffOTFeatures', false]] as const) {
        const tags = entry?.[field]
        if (tags === undefined) continue
        if (!Array.isArray(tags)) { validOt = false; break }
        for (const tag of tags) {
          if (typeof tag !== 'string') { validOt = false; break }
          const mapped = `${on ? '' : '-'}${tag.toLowerCase()}`
          if (!featureTag.test(mapped)) { validOt = false; break }
          pushOtFeature(otFeatures, tag.toLowerCase(), on)
        }
      }
      if (validOt && otFeatures.length <= 16) {
        if (otFeatures.length || hasExplicitClearFontVariant(entry)) run.features = otFeatures
      } else {
        warnings.add('无法应用此 FIG 文字区段的 OpenType 特性。请保留原始 .fig 文件。')
      }
    }
    if (values === undefined) continue
    const settings = rangeAxes(values)
    if (!settings) {
      warnings.add('无法应用此 FIG 文字区段的字体轴。请保留原始 .fig 文件。')
      continue
    }
    run.variations = settings.axes
    if (settings.slot !== undefined) {
      run.weight = settings.weight
      slots?.ranges.push([run.start, run.end, settings.slot])
    } else if (layer?.weight !== undefined) run.weight ??= named
  }
  if (slots && (names.layer || names.ranges.length)) {
    if (utf8ByteLength(JSON.stringify(names)) > 64*1024) {
      names.ranges = []
      warnings.add('FIG 文字区段的字体名称超出存储上限。请保留原始 .fig 文件。')
    }
    if (names.layer || names.ranges.length) slots.names = names
  }
  if (runs.length && (record.textDecoration === 'UNDERLINE' || record.textDecoration === 'STRIKETHROUGH')) {
    const baseFlags = record.textDecoration === 'UNDERLINE' ? { underline: true } : { strikethrough: true }
    const withGaps: TextRun[] = []
    const remappedFonts: Record<string, string> = {}
    const remappedDigests: Record<string, string> = {}
    let cursor = 0
    for (let i = 0; i < runs.length; i++) {
      const run = runs[i]
      if (cursor < run.start) {
        withGaps.push({ start: cursor, end: run.start, ...baseFlags })
      }
      const nextIndex = String(withGaps.length)
      const oldIndex = String(i)
      if (fonts[oldIndex]) remappedFonts[nextIndex] = fonts[oldIndex]
      if (runDigests[oldIndex]) remappedDigests[nextIndex] = runDigests[oldIndex]
      withGaps.push(run)
      cursor = run.end
    }
    if (cursor < node.text.length) {
      withGaps.push({ start: cursor, end: node.text.length, ...baseFlags })
    }
    node.textRuns = withGaps
    for (const k of Object.keys(fonts)) delete fonts[k]
    Object.assign(fonts, remappedFonts)
    for (const k of Object.keys(runDigests)) delete runDigests[k]
    Object.assign(runDigests, remappedDigests)
  } else if (runs.length) {
    node.textRuns = runs
  }
  const style = fontName(record.fontName)
  const digest = digests.get(fontKey(record.fontName))
  const hasDigests = Object.keys(runDigests).length > 0
  importedFontMapsByNode.set(node, {
    runs: fonts,
    ...(hasDigests ? { runDigests } : {}),
    ...(slots ? { slots } : {}),
  })
  return {
    ...(style ? { style } : {}),
    runs: fonts,
    ...(digest ? { digest } : {}),
    ...(hasDigests ? { runDigests } : {}),
  }
}

const featureTag = /^-?[a-z0-9]{4}$/
function axisTag(variation: any, strict = false): string | undefined {
  const bits = variation?.axisTag
  if (typeof bits === 'number' && Number.isInteger(bits) && bits >= 0 && bits <= 0xffffffff) {
    const bytes = [(bits >>> 24) & 255, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255]
    const tag = String.fromCharCode(...bytes)
    if (/^[A-Za-z0-9]{4}$/.test(tag)) return tag
  }
  if ((!strict || bits === undefined) && typeof variation?.axisName === 'string' && /^[A-Za-z0-9]{4}$/.test(variation.axisName)) {
    return variation.axisName
  }
  return undefined
}

// Missing NodeChange.fontVariations inherits the layer. An empty vector
// explicitly resets all its axes. Never turn an invalid list into a reset.
function rangeAxes(values: unknown) {
  if (!Array.isArray(values) || values.length > 17) return
  const axes = values.map(axis => ({ tag: axisTag(axis,true) ?? '', value: axis?.value }))
  const slot = axes.findIndex(a => a.tag === 'wght')
  if (slot < 0) return validRangeAxes(axes) ? {axes} : undefined
  const [{value}] = axes.splice(slot, 1)
  if (!finite(value) || value < 1 || value > 1000 || !validRangeAxes(axes)) return
  return {axes, weight:value, slot}
}

const FONT_VARIANT_BOOL_TAGS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['fontVariantCommonLigatures', ['liga', 'clig']],
  ['fontVariantContextualLigatures', ['calt']],
  ['fontVariantDiscretionaryLigatures', ['dlig']],
  ['fontVariantHistoricalLigatures', ['hlig']],
  ['fontVariantOrdinal', ['ordn']],
  ['fontVariantSlashedZero', ['zero']],
]
const FONT_VARIANT_ENUM_KEYS = [
  'fontVariantNumericFigure',
  'fontVariantNumericSpacing',
  'fontVariantNumericFraction',
  'fontVariantCaps',
  'fontVariantPosition',
] as const

function hasFontVariantKeys(source: any): boolean {
  if (!source || typeof source !== 'object') return false
  return FONT_VARIANT_BOOL_TAGS.some(([k]) => source[k] !== undefined) ||
    FONT_VARIANT_ENUM_KEYS.some(k => source[k] !== undefined)
}

function hasExplicitClearFontVariant(source: any): boolean {
  if (!source || typeof source !== 'object') return false
  return FONT_VARIANT_ENUM_KEYS.some(k => source[k] === 'NORMAL')
}

function pushOtFeature(features: string[], tag: string, on: boolean) {
  const off = `-${tag}`
  for (let i = features.length - 1; i >= 0; i--) {
    if (features[i] === tag || features[i] === off) features.splice(i, 1)
  }
  features.push(on ? tag : off)
}

function collectFontVariantFeatures(source: any, features: string[]) {
  if (!source || typeof source !== 'object') return
  for (const [field, tags] of FONT_VARIANT_BOOL_TAGS) {
    if (typeof source[field] === 'boolean') {
      for (const tag of tags) pushOtFeature(features, tag, source[field])
    }
  }
  if (source.fontVariantNumericFigure === 'LINING') pushOtFeature(features, 'lnum', true)
  else if (source.fontVariantNumericFigure === 'OLDSTYLE') pushOtFeature(features, 'onum', true)
  if (source.fontVariantNumericSpacing === 'PROPORTIONAL') pushOtFeature(features, 'pnum', true)
  else if (source.fontVariantNumericSpacing === 'TABULAR') pushOtFeature(features, 'tnum', true)
  if (source.fontVariantNumericFraction === 'DIAGONAL') pushOtFeature(features, 'frac', true)
  else if (source.fontVariantNumericFraction === 'STACKED') pushOtFeature(features, 'afrc', true)
  switch (source.fontVariantCaps) {
    case 'SMALL': pushOtFeature(features, 'smcp', true); break
    case 'ALL_SMALL': pushOtFeature(features, 'smcp', true); pushOtFeature(features, 'c2sc', true); break
    case 'PETITE': pushOtFeature(features, 'pcap', true); break
    case 'ALL_PETITE': pushOtFeature(features, 'pcap', true); pushOtFeature(features, 'c2pc', true); break
    case 'UNICASE': pushOtFeature(features, 'unic', true); break
    case 'TITLING': pushOtFeature(features, 'titl', true); break
  }
  if (source.fontVariantPosition === 'SUB') pushOtFeature(features, 'subs', true)
  else if (source.fontVariantPosition === 'SUPER') pushOtFeature(features, 'sups', true)
}

/** Node-level OpenType toggles, fontVariant*, variation axes, vertical alignment and decoration.
 * `wght` stays on the weight field. */
export function importFigTextExtras(node: DesignNode, record: any, warnings: ImportWarningSink) {
  const style = node.textStyle
  if (!style) return
  const features: string[] = []
  collectFontVariantFeatures(record, features)
  for (const [field, on] of [['toggledOnOTFeatures', true], ['toggledOffOTFeatures', false]] as const) {
    const tags = record[field]
    if (tags === undefined) continue
    if (!Array.isArray(tags)) throw new Error(`FIG ${field} 无效；原文件未修改`)
    for (const tag of tags) {
      if (typeof tag !== 'string') throw new Error(`FIG OpenType 特性 ${String(tag)} 无效；原文件未修改`)
      const mapped = `${on ? '' : '-'}${tag.toLowerCase()}`
      if (!featureTag.test(mapped)) throw new Error(`FIG OpenType 特性 ${tag} 暂不能表达；原文件未修改`)
      pushOtFeature(features, tag.toLowerCase(), on)
    }
  }
  if (features.length > 16) throw new Error('FIG OpenType 特性超过 16 项；原文件未修改')
  if (features.length) style.features = features
  if (record.textDecorationStyle && record.textDecorationStyle !== 'SOLID' && record.textDecorationStyle !== 'NONE') {
    warnings.add(`textDecorationStyle=${record.textDecorationStyle} 尚需核对`)
  }
  if (record.textDecorationSkipInk === false) warnings.add('textDecorationSkipInk=false 尚需核对')
  if (record.textDecorationThickness !== undefined && record.textDecorationThickness !== null) warnings.add('textDecorationThickness 尚需核对')
  if (record.textDecorationOffset !== undefined && record.textDecorationOffset !== null) warnings.add('textDecorationOffset 尚需核对')
  if (record.fontVariations !== undefined) {
    if (!Array.isArray(record.fontVariations)) throw new Error('FIG 字体变体轴无效；原文件未修改')
    const axes: { tag: string; value: number }[] = []
    const seenTags = new Set<string>()
    let wghtCount = 0
    let validWght: number | undefined
    for (const variation of record.fontVariations) {
      const strictTag = axisTag(variation, true)
      const tag = strictTag ?? axisTag(variation)
      if (tag === 'wght') {
        wghtCount++
        if (finite(variation?.value) && variation.value >= 1 && variation.value <= 1000) {
          validWght = variation.value
        }
        continue
      }
      const value = variation?.value
      if (typeof value !== 'number' || !Number.isFinite(value)) continue
      if (!tag || Math.abs(value) > 10000 || seenTags.has(tag)) {
        throw new Error(`FIG 字体变体轴 ${tag || variation?.axisTag || variation?.axisName || ''} 无效；原文件未修改`)
      }
      seenTags.add(tag)
      axes.push({ tag, value })
    }
    if (axes.length > 16) throw new Error('FIG 字体变体轴超过 16 项；原文件未修改')
    if (axes.length) style.variations = axes
    if (wghtCount === 1 && validWght !== undefined) style.weight = validWght
    else if (wghtCount > 0)
      warnings.add('无法应用 FIG 图层的可变字重。请保留原始 .fig 文件。')
  }
  const vertical = record.textAlignVertical
  if (vertical !== undefined && vertical !== 'TOP') {
    if (vertical === 'CENTER') style.verticalAlign = 'center'
    else if (vertical === 'BOTTOM') style.verticalAlign = 'bottom'
    else warnings.add(`文字垂直对齐 ${vertical} 尚需核对`)
  }
  const decoration = record.textDecoration
  if (!node.text || (decoration !== 'UNDERLINE' && decoration !== 'STRIKETHROUGH')) {
    if (decoration && decoration !== 'NONE' && decoration !== 'UNDERLINE' && decoration !== 'STRIKETHROUGH') {
      warnings.add(`文字装饰 ${decoration} 尚需核对`)
    }
    return
  }
  if (!node.textRuns?.length) node.textRuns = [{
    start: 0,
    end: node.text.length,
    ...(decoration === 'UNDERLINE' ? { underline: true } : { strikethrough: true }),
  }]
}

function noteOnce(warnings: ImportWarningSink | undefined, seen: string[], message: string) {
  if (seen.includes(message)) return
  seen.push(message)
  warnings?.add(message)
}

function paragraphRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  let start = 0
  for (let index = 0; index < text.length; index++) {
    const character = text[index]
    if (character !== '\n' && character !== '\r' && character !== '\u2028' && character !== '\u2029') continue
    if (character === '\n' && index > 0 && text[index - 1] === '\r') {
      start = index + 1
      continue
    }
    ranges.push([start, index])
    start = index + 1
  }
  ranges.push([start, text.length])
  return ranges
}

function indentationLevel(value: any, warnings: ImportWarningSink | undefined, seen: string[]): number {
  if (value?.indentationLevel === undefined) return 0
  const level = value.indentationLevel
  if (typeof level !== 'number' || !Number.isInteger(level)) {
    noteOnce(warnings, seen, 'indentationLevel is not an integer and was ignored')
    return 0
  }
  if (level >= 0 && level <= 4) return level
  noteOnce(warnings, seen, `indentationLevel=${level} is outside 0..=4; the list uses the nearest supported level`)
  return Math.max(0, Math.min(4, level))
}

function listedParagraph(
  style: TextStyle,
  list: 'bullet' | 'ordered' | 'checklist',
  level: number,
  meta: { listStartOffset?: number; isFirstLineOfList?: boolean; checklistChecked?: boolean } = {},
): TextParagraph {
  return {
    align: style.align,
    minimumLineHeight: 0,
    maximumLineHeight: 0,
    spacing: style.paragraphSpacing ?? 0,
    indent: style.paragraphIndent ?? 0,
    list,
    ...(level > 0 ? { listLevel: level } : {}),
    ...(meta.listStartOffset !== undefined && Number.isInteger(meta.listStartOffset) && meta.listStartOffset > 0
      ? { listStartOffset: Math.min(100000, meta.listStartOffset) } : {}),
    ...(meta.isFirstLineOfList ? { isFirstLineOfList: true } : {}),
    ...(list === 'checklist' ? { checklistChecked: !!meta.checklistChecked } : {}),
  }
}

function mergeListParagraph(existing: TextParagraph | undefined, incoming: TextParagraph): TextParagraph {
  if (!existing) return incoming
  const {
    list: _list,
    listLevel: _listLevel,
    listStartOffset: _listStartOffset,
    isFirstLineOfList: _isFirstLineOfList,
    checklistChecked: _checklistChecked,
    ...rest
  } = existing
  return {
    ...rest,
    list: incoming.list,
    ...(incoming.listLevel !== undefined ? { listLevel: incoming.listLevel } : {}),
    ...(incoming.listStartOffset !== undefined ? { listStartOffset: incoming.listStartOffset } : {}),
    ...(incoming.isFirstLineOfList !== undefined ? { isFirstLineOfList: incoming.isFirstLineOfList } : {}),
    ...(incoming.checklistChecked !== undefined ? { checklistChecked: incoming.checklistChecked } : {}),
  }
}

function attachParagraph(
  runs: TextRun[],
  start: number,
  end: number,
  paragraph: TextParagraph,
  nextParagraphStart?: number,
) {
  if (start >= end) return
  runs.sort((a, b) => a.start - b.start)
  const index = runs.findIndex(run => run.start <= start && start < run.end)
  if (index >= 0) {
    const run = runs[index]
    if (run.start === start) {
      if (nextParagraphStart !== undefined && run.end > nextParagraphStart) {
        const tail = { ...run, start: nextParagraphStart }
        run.end = nextParagraphStart
        runs.splice(index + 1, 0, tail)
      }
      run.paragraph = mergeListParagraph(run.paragraph, paragraph)
      return
    }
    const right = { ...run, start, paragraph: mergeListParagraph(run.paragraph, paragraph) }
    run.end = start
    if (nextParagraphStart !== undefined && right.end > nextParagraphStart) {
      const tail = { ...run, start: nextParagraphStart, end: right.end }
      right.end = nextParagraphStart
      runs.splice(index + 1, 0, right, tail)
      return
    }
    runs.splice(index + 1, 0, right)
    return
  }
  const next = runs.find(run => run.start > start)?.start ?? end
  const runEnd = Math.min(next, end)
  if (runEnd > start) runs.push({ start, end: runEnd, paragraph })
  runs.sort((a, b) => a.start - b.start)
}

/** Ordered, unordered, and checklist FIG lines use the list layout, including
 * ordered starts, segment restarts, and checklist checked state. A layer URL
 * is kept on the text runs. */
export function importFigTextLists(
  node: { text: string; textStyle?: TextStyle; textRuns?: TextRun[] },
  record: any,
  warnings?: ImportWarningSink,
  fontMaps?: { runs?: Record<string, string>; runDigests?: Record<string, string> },
) {
  const style = node.textStyle
  if (!style) return
  const trackedFonts: ImportedFontMaps | undefined = fontMaps ?? importedFontMapsByNode.get(node)
  const initialSpans = trackedFonts && node.textRuns?.length
    ? node.textRuns.map((run, i) => ({
        start: run.start,
        end: run.end,
        font: trackedFonts.runs?.[String(i)],
        digest: trackedFonts.runDigests?.[String(i)],
      }))
    : undefined
  const seen: string[] = []
  const text = node.text || ''
  const lines = record?.textData?.lines
  if (lines !== undefined && !Array.isArray(lines)) {
    noteOnce(warnings, seen, 'textData.lines is not an array and was not applied')
  }
  if (Array.isArray(lines) && lines.length) {
    let rtlCount = 0
    let ltrCount = 0
    let explicitLtr = false
    for (const line of lines) {
      const sourceDir = line?.sourceDirectionality
      const resolvedDir = line?.directionality
      const explicit = line?.directionalityIntent === 'EXPLICIT'
      const dir = resolvedDir ?? sourceDir
      if (dir === 'RTL' || sourceDir === 'RTL') rtlCount++
      else if (dir === 'LTR' || sourceDir === 'LTR') {
        ltrCount++
        if (sourceDir === 'LTR' || (resolvedDir === 'LTR' && explicit)) explicitLtr = true
      }
    }
    if (rtlCount > 0) {
      style.direction = 'rtl'
      if (ltrCount > 0) {
        noteOnce(warnings, seen, 'textData.lines contains mixed LTR/RTL paragraphs; applied rtl direction to layer')
      }
    } else if (explicitLtr) {
      style.direction = 'ltr'
    }
    const paragraphs = paragraphRanges(text)
    const hasNonPlain = lines.some((line: any) => (line?.lineType ?? 'PLAIN') !== 'PLAIN' || (typeof line?.indentationLevel === 'number' && line.indentationLevel > 0))
    if (lines.length !== paragraphs.length && !hasNonPlain) {
      // Plain text with extra/fewer trailing line metadata entries needs no list formatting or warning.
    } else {
      const count = Math.min(lines.length, paragraphs.length)
      if (lines.length > paragraphs.length && lines.slice(count).some((line: any) => (line?.lineType ?? 'PLAIN') !== 'PLAIN')) {
        noteOnce(warnings, seen, `textData.lines (${lines.length}) exceeds paragraphs (${paragraphs.length}); trailing list items were not applied`)
      }
      const items = lines.slice(0, count).map((line: any, index: number) => {
        const lineType = line?.lineType ?? 'PLAIN'
        let kind: 'plain' | 'bullet' | 'ordered' | 'checklist' = 'plain'
        if (lineType === 'ORDERED_LIST') kind = 'ordered'
        else if (lineType === 'UNORDERED_LIST') kind = 'bullet'
        else if (lineType === 'CHECKLIST') kind = 'checklist'
        else if (lineType !== 'PLAIN') noteOnce(warnings, seen, `lineType=${lineType} is not applied`)
        let listStartOffset: number | undefined
        if ((kind === 'ordered' || kind === 'checklist') && line?.listStartOffset !== undefined) {
          if (typeof line.listStartOffset === 'number' && Number.isInteger(line.listStartOffset) && line.listStartOffset > 0 && line.listStartOffset <= 100000) {
            listStartOffset = line.listStartOffset
          } else if (line.listStartOffset !== 0) {
            noteOnce(warnings, seen, `listStartOffset=${line.listStartOffset} was ignored`)
          }
        }
        const isFirstLineOfList = line?.isFirstLineOfList === true
        const checklistChecked = line?.isLineChecked === true || line?.checked === true
        return { kind, level: indentationLevel(line, warnings, seen), listStartOffset, isFirstLineOfList, checklistChecked }
      })
      const listed = items.filter(item => item.kind !== 'plain')
      const sameKindLevel = listed.length > 0 && listed.every(item => item.kind === listed[0].kind && item.level === listed[0].level)
      const needsParagraphSegments = listed.some((item, index) =>
        (item.kind === 'ordered' && index > 0 && (item.isFirstLineOfList || item.listStartOffset !== undefined)) ||
        (item.kind === 'checklist' && item.checklistChecked !== listed[0].checklistChecked))
      const uniform = items.length === paragraphs.length && listed.length === items.length && sameKindLevel && !needsParagraphSegments
      delete style.listStartOffset
      delete style.checklistChecked
      delete style.isFirstLineOfList
      if (uniform && listed.length) {
        const kind = listed[0].kind as 'bullet' | 'ordered' | 'checklist'
        style.list = kind
        style.listLevel = listed[0].level > 0 ? listed[0].level : undefined
        if (kind === 'ordered' && listed[0].listStartOffset !== undefined) style.listStartOffset = listed[0].listStartOffset
        if (kind === 'checklist') style.checklistChecked = !!listed[0].checklistChecked
      } else {
        delete style.list
        delete style.listLevel
        if (listed.length) {
          node.textRuns ??= []
          for (let index = 0; index < items.length; index++) {
            const item = items[index]
            if (item.kind === 'plain') {
              if (item.level > 0) {
                noteOnce(warnings, seen, `PLAIN indentationLevel=${item.level} is not applied as a list marker`)
              }
              continue
            }
            const [start, end] = paragraphs[index]
            const coverEnd = end > start ? end : (text[start] ? start + text[start].length : start)
            if (coverEnd <= start) noteOnce(warnings, seen, 'an empty trailing list item was not styled')
            else attachParagraph(node.textRuns, start, coverEnd, listedParagraph(style, item.kind, item.level, {
              listStartOffset: item.listStartOffset,
              isFirstLineOfList: item.isFirstLineOfList && (index > 0 || item.kind === 'ordered'),
              checklistChecked: item.checklistChecked,
            }), paragraphs[index + 1]?.[0])
          }
        } else {
          for (const item of items) {
            if (item.kind === 'plain' && item.level > 0) {
              noteOnce(warnings, seen, `PLAIN indentationLevel=${item.level} is not applied as a list marker`)
            }
          }
        }
      }
    }
  } else if (record?.textListData) {
    const data = record.textListData
    const level = indentationLevel(data, warnings, seen)
    if (data.bulletType === 'ORDERED' || data.bulletType === 'UNORDERED' || data.bulletType === 'CHECKLIST') {
      style.list = data.bulletType === 'ORDERED' ? 'ordered' : data.bulletType === 'CHECKLIST' ? 'checklist' : 'bullet'
      style.listLevel = level > 0 ? level : undefined
      if (data.bulletType === 'CHECKLIST') style.checklistChecked = data.isLineChecked === true || data.checked === true
    } else if (data.bulletType === 'INDENT') {
      noteOnce(warnings, seen, 'textListData.bulletType=INDENT is not drawn as a list marker')
    } else if (data.bulletType && data.bulletType !== 'NO_LIST') {
      noteOnce(warnings, seen, `textListData.bulletType=${data.bulletType} is not applied`)
    }
    if (typeof data.lineNumber === 'number' && Number.isInteger(data.lineNumber) && data.lineNumber > 1 && data.lineNumber <= 100000) {
      if (style.list === 'ordered') style.listStartOffset = data.lineNumber
    } else if (typeof data.lineNumber === 'number' && data.lineNumber !== 0 && data.lineNumber !== 1) {
      noteOnce(warnings, seen, `textListData.lineNumber=${data.lineNumber} is not applied; ordered items start at 1`)
    }
  }
  const link = record?.hyperlink
  if (link) {
    if (link.openInNewTab === true) noteOnce(warnings, seen, 'hyperlink.openInNewTab is not applied')
    if (link.guid || link.cmsTarget) noteOnce(warnings, seen, 'hyperlink target other than a URL was not applied')
    const url = link.url
    if (typeof url === 'string' && url) {
      if (!validTextLinkUrl(url)) noteOnce(warnings, seen, `hyperlink.url=${url} was not applied`)
      else if (!text) noteOnce(warnings, seen, `hyperlink.url=${url} was not applied to empty text`)
      else {
        node.textRuns ??= []
        const runs = node.textRuns
        runs.sort((a, b) => a.start - b.start)
        const extra: TextRun[] = []
        let cursor = 0
        let index = 0
        while (cursor < text.length) {
          if (index < runs.length && runs[index].start <= cursor && cursor < runs[index].end) {
            if (!runs[index].link) runs[index].link = url
            cursor = runs[index].end
            index++
            continue
          }
          if (index < runs.length && runs[index].start < cursor) {
            index++
            continue
          }
          const next = index < runs.length ? runs[index].start : text.length
          if (next <= cursor) break
          extra.push({ start: cursor, end: Math.min(next, text.length), link: url })
          cursor = Math.min(next, text.length)
        }
        if (extra.length) {
          runs.push(...extra)
          runs.sort((a, b) => a.start - b.start)
        }
      }
    } else if (url !== undefined) noteOnce(warnings, seen, 'hyperlink.url is empty and was not applied')
  }
  if (record?.maxLines !== undefined) {
    if (typeof record.maxLines === 'number' && Number.isInteger(record.maxLines) && record.maxLines >= 1 && record.maxLines <= 10000 && style.truncation === 'ending') {
      style.maxLines = record.maxLines
    } else if (record.maxLines === 0) {
      delete style.maxLines
    } else if (typeof record.maxLines === 'number' && Number.isInteger(record.maxLines) && record.maxLines > 0) {
      noteOnce(warnings, seen, `maxLines=${record.maxLines} is not applied; the full string stays editable`)
    } else if (typeof record.maxLines === 'number' && record.maxLines < 0) {
      noteOnce(warnings, seen, `maxLines=${record.maxLines} is not applied`)
    } else if (typeof record.maxLines !== 'number' || !Number.isInteger(record.maxLines)) {
      noteOnce(warnings, seen, `maxLines=${record.maxLines} is not applied`)
    }
  }
  if (record?.hangingPunctuation === true) style.hangingPunctuation = true
  else if (record?.hangingPunctuation === false) style.hangingPunctuation = false
  else if (record?.hangingPunctuation !== undefined) {
    noteOnce(warnings, seen, 'hangingPunctuation is not a boolean and was not applied')
  }
  if (record?.hangingList === true) style.hangingList = true
  else if (record?.hangingList === false) style.hangingList = false
  else if (record?.hangingList !== undefined) {
    noteOnce(warnings, seen, 'hangingList is not a boolean and was not applied')
  }
  if (trackedFonts && initialSpans?.length && node.textRuns?.length) {
    const remappedRuns: Record<string, string> = {}
    const remappedDigests: Record<string, string> = {}
    for (let i = 0; i < node.textRuns.length; i++) {
      const run = node.textRuns[i]
      const origin = initialSpans.find(s => s.start <= run.start && run.end <= s.end)
      if (!origin) continue
      if (origin.font) remappedRuns[String(i)] = origin.font
      if (origin.digest) remappedDigests[String(i)] = origin.digest
    }
    if (trackedFonts.runs) {
      for (const k of Object.keys(trackedFonts.runs)) delete trackedFonts.runs[k]
      Object.assign(trackedFonts.runs, remappedRuns)
    }
    if (trackedFonts.runDigests) {
      for (const k of Object.keys(trackedFonts.runDigests)) delete trackedFonts.runDigests[k]
      Object.assign(trackedFonts.runDigests, remappedDigests)
    }
    const slots = trackedFonts.slots
    if (slots?.ranges.length) {
      const remappedSlots: [number, number, number][] = []
      for (const run of node.textRuns) {
        const hit = slots.ranges.find(([s, e]) => s <= run.start && run.end <= e)
        if (hit) remappedSlots.push([run.start, run.end, hit[2]])
      }
      slots.ranges = remappedSlots
    }
    if (slots?.names?.ranges.length) {
      const remappedNames: typeof slots.names.ranges = []
      for (const run of node.textRuns) {
        const hit = slots.names.ranges.find(([s, e]) => s <= run.start && run.end <= e)
        if (hit) remappedNames.push([run.start, run.end, hit[2]])
      }
      slots.names.ranges = remappedNames
    }
  }
}

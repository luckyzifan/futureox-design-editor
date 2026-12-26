import React from 'react'
import { blank, node, defaultTextStyle, SHADER_CODE_LAYER_SCHEMA, validateDocument, type DesignDocument, type DesignNode } from './model'
import { kernelTextLayout } from './kernel/picking'
import { cssFontStyle } from './svg-font-face'
import { xmlSafeText } from './svg-xml'

export const EDITABLE_TEXT_WARNING = 'Editable SVG references font families without embedding fonts. Missing fonts, fallback, shaping and browser layout can change appearance; use outlines for visual fidelity.'
const EDITABLE_RUN_COLOR_RE = /^(?:#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|color\(\s*(?:srgb|display-p3)\s+-?(?:\d+\.?\d*|\.\d+)\s+-?(?:\d+\.?\d*|\.\d+)\s+-?(?:\d+\.?\d*|\.\d+)(?:\s*\/\s*(?:\d+\.?\d*|\.\d+)%?)?\s*\))$/i
const EDITABLE_TEXT_STYLE_RE = /^(?:white-space\s*:\s*pre|mix-blend-mode\s*:\s*(?:normal|multiply|screen|overlay|darken|lighten|color-dodge|color-burn|hard-light|soft-light|difference|exclusion|hue|saturation|color|luminosity))$/i
const EDITABLE_BASELINE_SHIFT_RE = /^-?(?:\d+\.?\d*|\.\d+)px$/
// Line placement is represented by tspans. Keep the original model and run
// offsets intact even if a style boundary falls between CR and LF.
function lineContent(text: string) {
  return xmlSafeText(text.replace(/[\r\n]/g, ''))
}

function supported(n: DesignNode) {
  const s = n.textStyle
  if (n.textRuns?.some(r => r.color && !EDITABLE_RUN_COLOR_RE.test(r.color.trim()))) throw new Error('Editable SVG run colors require hexadecimal or CSS Color 4 sRGB/Display P3 colors')
  if (n.textPath || s?.writingMode === 'vertical' || s?.features?.length || s?.variations?.length || s?.align === 'justify' || (s?.textCase && s.textCase !== 'original') || n.textRuns?.some(r => r.paragraph?.align === 'justify' || r.link || r.features?.length || r.variations !== undefined || (r.textCase && r.textCase !== 'original')))
    throw new Error('Editable SVG does not support text paths, vertical/justified text, OpenType overrides, case transforms or links; use outlines')
  if (n.fills.filter(p => p.visible).length !== 1 || n.strokes.some(s => s.visible)) throw new Error('Editable SVG requires one visible text fill and no text strokes; use outlines')
}
export function EditableSvgText({ n, fonts, paintProps }: { n: DesignNode; fonts: DesignDocument['fonts']; paintProps: React.SVGProps<SVGPathElement> }) {
  supported(n)
  const family = (id = 'default') => id === 'default' ? 'Noto Sans SC' : fonts?.[id]?.family || id
  const cssFamily = (id?: string) => [id || n.textStyle?.fontId || 'default', ...(n.textStyle?.fallbacks || []), 'default'].filter((id,index,ids)=>ids.indexOf(id)===index).map(id => JSON.stringify(family(id))).join(', ') + ', sans-serif'
  const layoutNode = {
    ...n,
    fills: [],
    strokes: [],
    effects: [],
    textRuns: n.textRuns?.map(({ color: _color, ...rest }) => rest),
  }
  const layout = kernelTextLayout(layoutNode)
  const metadata = JSON.stringify({ text: n.text, fontSize: n.fontSize, textStyle: n.textStyle, textRuns: n.textRuns, width: n.width, height: n.height, fontFamilies: Object.fromEntries(['default', n.textStyle?.fontId || 'default', ...(n.textStyle?.fallbacks || []), ...(n.textRuns || []).map(r=>r.fontId || 'default')].map(id=>[id,family(id)])) })
  const nodeFontId = n.textStyle?.fontId || 'default'
  // The embedded face metadata wins over guessing from the family name, so
  // MyriadPro-It/HelveticaNeue-Obl and files without a postscript still match.
  const faceItalic = (id: string) => /italic|oblique/i.test(fonts?.[id]?.style || '')
  const italicFor = (id: string, runItalic?: boolean) => runItalic ?? n.textStyle?.italic ?? faceItalic(id)
  const visibleLineText = layout.lines.map(line => lineContent(n.text.slice(line.start, line.end))).join('')
  const fullSafeText = lineContent(n.text)
  const isTruncated = n.textStyle?.truncation === 'ending' && layout.lines.length > 0 && visibleLineText.length < fullSafeText.length
  return <text {...paintProps as unknown as React.SVGProps<SVGTextElement>} data-editable-text="1" data-text-model={metadata} fontFamily={cssFamily()} fontSize={n.fontSize} fontStyle={italicFor(nodeFontId) ? 'italic' : cssFontStyle(family(nodeFontId), fonts?.[nodeFontId]?.postscript)} fontWeight={n.textStyle?.weight || 400} letterSpacing={n.textStyle?.letterSpacing || 0} xmlSpace="preserve" style={{...paintProps.style, whiteSpace:'pre'}} direction={n.textStyle?.direction === 'rtl' ? 'rtl' : 'ltr'}>
    {(layout.listMarkers ?? []).map((marker, idx) => (
      <tspan key={`marker-${idx}`} data-list-marker="1" x={marker.x} y={marker.y}>{xmlSafeText(marker.text)}</tspan>
    ))}
    {layout.lines.map((line, i) => {
      const isTruncatedLastLine = isTruncated && i === layout.lines.length - 1
      const glyphs = layout.glyphs.filter(g => g.cluster >= line.start && (g.cluster < line.end || (isTruncatedLastLine && line.start === line.end && g.cluster === line.start)))
      const glyph = glyphs[0]
      // SVG start anchors follow direction. The shaped line's right edge is the
      // RTL anchor; anchoring to its first glyph incorrectly shifts the line.
      const rtl = n.textStyle?.direction === 'rtl'
      const x = glyphs.length ? (rtl ? glyphs.reduce((edge, g) => Math.max(edge, g.x + g.advance), -Infinity) : glyphs.reduce((edge, g) => Math.min(edge, g.x), Infinity)) : 0
      const cuts = [...new Set([line.start, line.end, ...(n.textRuns || []).flatMap(r => [r.start,r.end]).filter(p => p > line.start && p < line.end)])].sort((a,b)=>a-b)
      const ellipsisRun = isTruncatedLastLine ? n.textRuns?.find(r => r.start <= line.start && r.end > line.start) : undefined
      const ellipsisFont = ellipsisRun?.fontId || n.textStyle?.fontId || 'default'
      const firstGlyphRun = glyph ? n.textRuns?.find(r => r.start <= glyph.cluster && r.end > glyph.cluster) : undefined
      const unshiftedGlyph = glyphs.find(g => {
        const run = n.textRuns?.find(r => r.start <= g.cluster && r.end > g.cluster)
        return !run?.baselineOffset
      })
      const lineY = unshiftedGlyph?.y ?? (glyph ? glyph.y + (firstGlyphRun?.baselineOffset ?? 0) : line.y + n.fontSize)
      return <tspan key={i} x={x} y={lineY}>{cuts.slice(0,-1).map((start,j) => {
        const run = n.textRuns?.find(r => r.start <= start && r.end > start)
        const runFont = run?.fontId || n.textStyle?.fontId || 'default'
        const textStyleDeco = n.textStyle as (typeof n.textStyle & { underline?: boolean; strikethrough?: boolean }) | undefined
        const hasUnderline = run?.underline ?? textStyleDeco?.underline
        const hasStrike = run?.strikethrough ?? textStyleDeco?.strikethrough
        const baselineShift = run?.baselineOffset !== undefined && Number.isFinite(run.baselineOffset) && run.baselineOffset !== 0
          ? `${Math.round(run.baselineOffset * 1000) / 1000}px`
          : undefined
        return <tspan key={j} fontFamily={cssFamily(run?.fontId)} fontSize={run?.fontSize || n.fontSize} fontStyle={italicFor(runFont, run?.italic) ? 'italic' : cssFontStyle(family(runFont), fonts?.[runFont]?.postscript)} fontWeight={run?.weight || n.textStyle?.weight || 400} letterSpacing={run?.letterSpacing} baselineShift={baselineShift} fill={run?.color || paintProps.fill} textDecoration={[hasUnderline ? 'underline' : '', hasStrike ? 'line-through' : ''].filter(Boolean).join(' ') || undefined}>{lineContent(n.text.slice(start,cuts[j+1]))}</tspan>
      })}{isTruncatedLastLine ? <tspan key="ellipsis" data-truncation-ellipsis="1" fontFamily={cssFamily(ellipsisRun?.fontId)} fontSize={ellipsisRun?.fontSize || n.fontSize} fontStyle={italicFor(ellipsisFont, ellipsisRun?.italic) ? 'italic' : cssFontStyle(family(ellipsisFont), fonts?.[ellipsisFont]?.postscript)} fontWeight={ellipsisRun?.weight || n.textStyle?.weight || 400} letterSpacing={0} fill={ellipsisRun?.color || paintProps.fill}>…</tspan> : null}</tspan>
    })}
  </text>
}
/** Only our bounded generated text tree is admitted. Metadata is untrusted and
 * validated as a document before any fields are copied into the imported node. */
export function readEditableSvgText(el: Element, target: DesignNode, fonts: DesignDocument['fonts'], admitDescendant: (relativeDepth: number) => void): boolean {
  if (el.getAttribute('data-editable-text') !== '1') return false
  const allowedAttributes = ['data-editable-text','data-text-model','font-family','font-size','font-style','font-weight','letter-spacing','xml:space','style','direction','fill','fill-opacity','fill-rule']
  if (Array.from(el.attributes).some(a => !allowedAttributes.includes(a.name))) throw new Error('Unsupported editable SVG text attribute')
  const declarations = (el.getAttribute('style') || '').split(';').filter(Boolean)
  if (declarations.some(d => !EDITABLE_TEXT_STYLE_RE.test(d.trim()))) throw new Error('Unsupported editable SVG text style')
  // The ordinary importer does not visit these model-backed descendants.
  // Charge them to its SAME depth/node budget before reading the model. Walk
  // with DOM pointers, avoiding recursion or an unbounded selector result.
  const allowedChildAttrs = ['x','y','font-family','font-size','font-style','font-weight','letter-spacing','baseline-shift','fill','text-decoration','data-list-marker','data-truncation-ellipsis']
  let child: Element | null = el.firstElementChild, relativeDepth = 1
  let markerCount = 0
  let sawEllipsis = false
  while (child) {
    admitDescendant(relativeDepth)
    if (child.localName !== 'tspan' || Array.from(child.attributes).some(a => !allowedChildAttrs.includes(a.name))) throw new Error('Unsupported editable SVG text child or attribute')
    const baselineShiftAttr = child.getAttribute('baseline-shift')
    if (baselineShiftAttr !== null && !EDITABLE_BASELINE_SHIFT_RE.test(baselineShiftAttr.trim())) {
      throw new Error('Unsupported editable SVG text child or attribute')
    }
    const isMarker = child.hasAttribute('data-list-marker')
    const isEllipsis = child.hasAttribute('data-truncation-ellipsis')
    if (isMarker && isEllipsis) throw new Error('Unsupported editable SVG text child or attribute')
    if (isMarker) {
      if (child.getAttribute('data-list-marker') !== '1' || relativeDepth !== 1 || child.firstElementChild) throw new Error('Unsupported editable SVG text child or attribute')
      const markerText = child.textContent || ''
      if (!markerText.length || markerText.length > 64) throw new Error('Editable SVG text content does not match its model')
      markerCount++
    }
    if (isEllipsis) {
      if (child.getAttribute('data-truncation-ellipsis') !== '1' || child.firstElementChild || sawEllipsis || child.textContent !== '…') throw new Error('Editable SVG text content does not match its model')
      sawEllipsis = true
    }
    if (child.firstElementChild) { child = child.firstElementChild; relativeDepth++; continue }
    while (child && child !== el && !child.nextElementSibling) { child = child.parentElement; relativeDepth-- }
    if (!child || child === el) break
    child = child.nextElementSibling
  }
  let visibleContent = ''
  let trailingAfterEllipsis = false
  let seenEllipsisNode = false
  const collectContent = (parent: Node) => {
    for (let nodeCur = parent.firstChild; nodeCur; nodeCur = nodeCur.nextSibling) {
      if (nodeCur.nodeType === 3) {
        const text = nodeCur.nodeValue || ''
        if (text.length && seenEllipsisNode) trailingAfterEllipsis = true
        visibleContent += text
      } else if (nodeCur.nodeType === 1) {
        const elem = nodeCur as Element
        if (elem.getAttribute('data-list-marker') === '1') continue
        if (elem.getAttribute('data-truncation-ellipsis') === '1') { seenEllipsisNode = true; continue }
        collectContent(elem)
      }
    }
  }
  collectContent(el)
  if (trailingAfterEllipsis) throw new Error('Editable SVG text content does not match its model')
  const raw = el.getAttribute('data-text-model') || ''
  if (raw.length > 1024 * 1024) throw new Error('Editable SVG text metadata exceeds budget')
  const value = JSON.parse(raw)
  const allowed = ['text','fontSize','textStyle','textRuns','width','height']
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k) && k !== 'fontFamilies')) throw new Error('Invalid editable SVG text metadata')
  if (value.textRuns !== undefined && (!Array.isArray(value.textRuns) ||
      value.textRuns.some((run: unknown) => !run || typeof run !== 'object' || Array.isArray(run) ||
        ('color' in run && typeof run.color !== 'string')))) {
    throw new Error('Invalid editable SVG text metadata')
  }
  const probe = node('text'); for (const key of allowed) if (Object.hasOwn(value,key)) (probe as unknown as Record<string,unknown>)[key] = value[key]
  const resolve = (id: string) => {
    if (typeof id !== 'string') throw new Error('Invalid editable SVG font reference')
    return id === 'default' ? (!!fonts?.__svg_bundled_default && fonts.__svg_bundled_default.family === value.fontFamilies?.default ? '__svg_bundled_default' : id) : Object.entries(fonts || {}).find(([key,font]) => key === id && font.family === value.fontFamilies?.[id])?.[0] || 'default'
  }
  const embeddedDefault = !!fonts?.__svg_bundled_default && fonts.__svg_bundled_default.family === value.fontFamilies?.default
  if (!probe.textStyle && embeddedDefault) probe.textStyle = defaultTextStyle()
  if (probe.textStyle) { probe.textStyle = {...probe.textStyle, fontId: resolve(probe.textStyle.fontId ?? 'default'), fallbacks: Array.isArray(probe.textStyle.fallbacks) ? probe.textStyle.fallbacks.map(resolve) : probe.textStyle.fallbacks} }
  if (embeddedDefault && probe.textStyle && probe.textStyle.fontId !== '__svg_bundled_default' && Array.isArray(probe.textStyle.fallbacks) && !probe.textStyle.fallbacks.includes('__svg_bundled_default')) probe.textStyle.fallbacks = [...probe.textStyle.fallbacks, '__svg_bundled_default']
  if (Array.isArray(probe.textRuns)) probe.textRuns = probe.textRuns.map(r=>({...r,...(r.fontId ? {fontId:resolve(r.fontId)} : {})}))
  // The reader must validate its own exported italic (27), list (33),
  // ending-truncation (37), and baselineOffset (43) text. Use the newest
  // schema for this admission probe; the target document promotes as needed.
  const doc = blank(); doc.schemaVersion = SHADER_CODE_LAYER_SCHEMA; doc.fonts = fonts; doc.nodes[probe.id] = probe; doc.pages[0].children = [probe.id]
  if (probe.textRuns?.some(r => r.color && /^color\(\s*(?:display-p3|srgb)\b/i.test(r.color.trim()))) {
    doc.colorManagement = { documentSpace: 'display-p3', compositingSpace: 'display-p3', referenceWhiteNits: 203, peakLuminanceNits: 203 }
    delete doc.rasterProfile
  }
  validateDocument(doc); supported(probe)
  const hasListStyle =
    Boolean(probe.textStyle?.list) ||
    Boolean(probe.textRuns?.some(r => r.paragraph?.list && r.paragraph.list !== 'none'))
  const paragraphCount = probe.text.split(/\r\n|[\r\n\u2028\u2029]/).length
  if (markerCount > 0 && (!hasListStyle || markerCount > paragraphCount)) {
    throw new Error('Editable SVG text content does not match its model')
  }
  const modelText = lineContent(probe.text)
  if (sawEllipsis) {
    if (probe.textStyle?.truncation !== 'ending' || visibleContent.length >= modelText.length || !modelText.startsWith(visibleContent)) {
      throw new Error('Editable SVG text content does not match its model')
    }
  } else if (visibleContent !== modelText) {
    throw new Error('Editable SVG text content does not match its model')
  }
  for (const key of allowed) if (Object.hasOwn(value,key)) (target as unknown as Record<string,unknown>)[key] = (probe as unknown as Record<string,unknown>)[key]
  if (embeddedDefault && !Object.hasOwn(value,'textStyle')) target.textStyle = probe.textStyle
  return true
}

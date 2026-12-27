import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EXPORT_LIMITS, exportDesignCode } from './automation/export'
import { convertCssUnits, DEV_CODEGEN_LIMITS, devCodeCompatibilityWarnings, generateDevCode, type DevCodePlatform, type DevCodeUnit } from './dev-codegen'
import { maximumStrokeWidth } from './stroke-profile'
import { applyAncestorScaleForDevCss, devBoxModel, devExportRows, devTokenRows, discoverDevAssets, type DevAutoAsset, type DevSyntax } from './dev-handoff'
import { paintReadout, parsePickerColor } from './color-field'
import { dispatchEditorCommand } from './editor-commands'
import { selectionParentBounds } from './canvas-view'
import { figmaPositionOffset, sketchFrameDistance } from './sketch-frame-distance'
import { desktopBridge } from './desktop'
import { devStatusApplies, devStatusLocked, setDevStatus } from './dev-status'
import type { Editor } from './engine'
import { changeAnnotation } from './editor-mutation-policy'
import { saveSingleExport } from './export-delivery'
import type { LayerExportColorProfile } from './export-metadata'
import { ensureExportExtension, exportFileName } from './export-names'
import { allParents, type ParentMap } from './geometry'
import {
  APPROXIMATE_HTML_NOTICE_EN,
  APPROXIMATE_HTML_NOTICE_ZH,
  formatHtmlCssSnippet,
  sandboxedCodePreview,
} from './html-handoff-utils'
import { writeClipboardPlainText } from './clipboard-plain-text'
import { uid, type DesignDocument, type DesignNode, type Effect, type ExportSetting, type LocalReview, type Paint, type SpatialEffects, type Stroke } from './model'
import { AppSelect } from './AppSelect'
import {
  DEFAULT_ANNOTATION_CATEGORIES,
  PINNABLE_ANNOTATION_PROPERTIES,
  annotationCategoryLabel,
  annotationPropertyLabel,
  formatReviewCategoryLabel,
  resolveAnnotationCategory,
} from './annotation-constants'
import { propertyUnitReader, type PropertyUnitReader } from './property-units'
import { convertDevLength, DEV_UNITS, devUnitPreference, useDevUnit, type DevUnit } from './ruler-units'
import { getNumberFormat } from './intl-text'
import { useInterfacePreferences } from './interface-preference'
import { defaultReviewAuthor } from './review-export'
import { DevCodeConnectEntry } from './CodeConnectPanel'
import { DEV_COLOR_FORMAT_OPTIONS, formatDevColor, readDevColorFormat, writeDevColorFormat, type DevColorFormat } from './dev-color-formats'
import { DevComponentSources, DevSharedStyles } from './dev-sources'
import { resolveDocumentFontFamily } from './font-family-resolution'
import { ANIMATION_PROPERTY_CHANNELS, semanticTrackKeyframes, type AnimationPropertyChannel, type AnimationTrack, type Easing } from './animation'
import { exportAnimationCss, exportAnimationLottieJson, exportAnimationSvgSmil } from './animation-export'
import { isMotionVariable, variableValue } from './design-system'
import type { PrototypeAction } from './prototype'
import { InteractiveCodePreview } from './InteractiveCodePreview'
import { codePreviewSourceFromDesignCode, type CodePreviewSource } from './code-preview-source'

const DEV_INSPECTOR_NUMBER_OPTIONS: Intl.NumberFormatOptions = Object.freeze({ maximumFractionDigits: 3 })

type CodeLanguage = DevCodePlatform | 'html'

const CODE_BREAK_AFTER = /([{};:,()])/

/** Split handoff code at syntax punctuation so wrapping prefers declaration
 * boundaries instead of splitting identifiers mid-word. */
function breakableCode(code: string): ReactNode[] {
  const nodes: ReactNode[] = []
  code.split(CODE_BREAK_AFTER).forEach((part, index) => {
    if (!part) return
    nodes.push(part)
    if (index % 2 === 1) nodes.push(<wbr key={`wbr-${index}`} />)
  })
  return nodes
}

const LANG_LABELS: Record<CodeLanguage, string> = {
  css: 'CSS',
  scss: 'SCSS',
  tailwind: 'Tailwind CSS',
  'react-tailwind': 'React JSX + Tailwind',
  html: 'HTML',
  swiftui: 'iOS (SwiftUI)',
  compose: 'Android (Compose)',
}

const COMPOSE_COMPAT_NOTICE = {
  en: (minVersion: string, api: string) =>
    `Compatibility: ${api} requires Jetpack ${minVersion}. Projects on Compose UI 1.7/1.8 will fail to compile unless upgraded or drawn via drawWithContent / Canvas.`,
  'zh-CN': (minVersion: string, api: string) =>
    `兼容性提示：${api} 需要 Jetpack ${minVersion}。Compose UI 1.7/1.8 项目直接编译会报错，请升级 Compose UI 或改用 drawWithContent / Canvas 绘制。`,
} as const

function defaultCodeUnitFor(language: CodeLanguage, devUnit: DevUnit): DevCodeUnit {
  if (language === 'swiftui') return 'pt'
  if (language === 'compose') return 'dp'
  return devUnit === 'dp' ? 'px' : devUnit
}

const CODE_LANGUAGES: readonly CodeLanguage[] = ['css', 'scss', 'tailwind', 'react-tailwind', 'html', 'swiftui', 'compose']

const DEV_LIVE_NODE_LIMIT = Math.min(DEV_CODEGEN_LIMITS.maxNodes, 200)

type DevAdHocDraft = {
  format: ExportSetting['format']
  scale: string
  suffix: string
  affixMode: 'suffix' | 'prefix'
}

const DEFAULT_DEV_ADHOC_DRAFT: DevAdHocDraft = { format: 'png', scale: '1x', suffix: '', affixMode: 'suffix' }

const DEV_ADHOC_FORMATS: readonly { value: ExportSetting['format']; label: string }[] = [
  { value: 'png', label: 'PNG' },
  { value: 'jpeg', label: 'JPG' },
  { value: 'svg', label: 'SVG' },
  { value: 'pdf', label: 'PDF' },
  { value: 'pdf-vector', label: 'PDF (Vector)' },
  { value: 'webp', label: 'WebP' },
  { value: 'avif', label: 'AVIF' },
  { value: 'tiff', label: 'TIFF' },
  { value: 'heic', label: 'HEIC' },
  { value: 'eps', label: 'EPS' },
]

function parseDevAdHocSize(raw: string): { unit: 'x' | 'w' | 'h'; value: number } | null {
  const normalized = raw.trim().toLowerCase().replace(/×/g, 'x')
  const match = /^([+]?(?:\d+\.?\d*|\.\d+))\s*([xwh])?$/.exec(normalized)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value) || value <= 0) return null
  const unit = (match[2] ?? 'x') as 'x' | 'w' | 'h'
  if (unit !== 'x' && (!Number.isInteger(value) || value < 1)) return null
  if (unit === 'x' && (value < 0.001 || value > 128)) return null
  return { unit, value }
}

function selectedSubtreeCount(document: DesignDocument, selection: readonly string[]): number {
  let count = 0
  const stack = [...selection]
  const visited = new Set<string>()
  while (stack.length) {
    const id = stack.pop()
    if (!id || visited.has(id)) continue
    visited.add(id)
    const node = document.nodes[id]
    if (!node || !node.visible) continue
    count += 1
    if (count > DEV_LIVE_NODE_LIMIT) return count
    for (const child of node.children) stack.push(child)
  }
  return count
}

export { DEFAULT_ANNOTATION_CATEGORIES, PINNABLE_ANNOTATION_PROPERTIES }

/** Human-readable label for a variable or style binding path so raw internal
 * property paths (`fills.0.color`, `strokes.0.paint.color`, etc.) are never
 * exposed in Dev Mode UI (AGENTS.md Rule 4). */
export function formatDevTokenPath(path: string, en: boolean): string {
  const fillColor = /^fills\.(\d+)\.color$/.exec(path)
  if (fillColor) {
    const idx = Number(fillColor[1]) + 1
    return en ? (idx === 1 ? 'Fill color' : `Fill ${idx} color`) : (idx === 1 ? '填充颜色' : `填充 ${idx} 颜色`)
  }
  const fillOpacity = /^fills\.(\d+)\.opacity$/.exec(path)
  if (fillOpacity) {
    const idx = Number(fillOpacity[1]) + 1
    return en ? (idx === 1 ? 'Fill opacity' : `Fill ${idx} opacity`) : (idx === 1 ? '填充不透明度' : `填充 ${idx} 不透明度`)
  }
  const strokeColor = /^strokes\.(\d+)\.paint\.color$/.exec(path)
  if (strokeColor) {
    const idx = Number(strokeColor[1]) + 1
    return en ? (idx === 1 ? 'Stroke color' : `Stroke ${idx} color`) : (idx === 1 ? '描边颜色' : `描边 ${idx} 颜色`)
  }
  const strokeWidth = /^strokes\.(\d+)\.width$/.exec(path)
  if (strokeWidth) {
    const idx = Number(strokeWidth[1]) + 1
    return en ? (idx === 1 ? 'Stroke width' : `Stroke ${idx} width`) : (idx === 1 ? '描边粗细' : `描边 ${idx} 粗细`)
  }
  const effectColor = /^effects\.(\d+)\.color$/.exec(path)
  if (effectColor) {
    const idx = Number(effectColor[1]) + 1
    return en ? `Effect ${idx} color` : `效果 ${idx} 颜色`
  }
  const effectRadius = /^effects\.(\d+)\.radius$/.exec(path)
  if (effectRadius) {
    const idx = Number(effectRadius[1]) + 1
    return en ? `Effect ${idx} blur` : `效果 ${idx} 模糊`
  }
  const effectField = /^effects\.(\d+)\.([\w.]+)$/.exec(path)
  if (effectField) {
    const idx = Number(effectField[1]) + 1
    const labels: Record<string, readonly [zh: string, en: string]> = {
      spread: ['扩展', 'spread'],
      x: ['偏移 X', 'X'],
      y: ['偏移 Y', 'Y'],
      amount: ['强度', 'amount'],
      opacity: ['不透明度', 'opacity'],
      'glass.depth': ['玻璃深度', 'glass depth'],
      'glass.splay': ['玻璃光线扩散', 'glass splay'],
      'glass.refraction': ['玻璃折射', 'glass refraction'],
      'glass.dispersion': ['玻璃色散', 'glass dispersion'],
      'glass.lightAngle': ['玻璃光线角度', 'glass light angle'],
      'glass.lightIntensity': ['玻璃照明强度', 'glass light intensity'],
      'glass.tintColor': ['玻璃染色', 'glass tint'],
      'noise.density': ['噪点密度', 'noise density'],
      'noise.noiseSize': ['噪点尺寸', 'noise size'],
      'texture.noiseSize': ['纹理尺寸', 'texture size'],
    }
    const label = labels[effectField[2]]
    if (label) return en ? `Effect ${idx} ${label[1]}` : `效果 ${idx} ${label[0]}`
  }
  const radiiMatch = /^radii\.(\d+)$/.exec(path)
  if (radiiMatch) {
    const corners = en ? ['Top-left radius', 'Top-right radius', 'Bottom-right radius', 'Bottom-left radius']
      : ['左上圆角', '右上圆角', '右下圆角', '左下圆角']
    return corners[Number(radiiMatch[1])] ?? (en ? 'Corner radius' : '圆角')
  }
  const padMatch = /^layout\.padding\.(\d+)$/.exec(path)
  if (padMatch) {
    const edges = en ? ['Padding top', 'Padding right', 'Padding bottom', 'Padding left']
      : ['上内边距', '右内边距', '下内边距', '左内边距']
    return edges[Number(padMatch[1])] ?? (en ? 'Padding' : '内边距')
  }
  const named: Record<string, readonly [zh: string, en: string]> = {
    fills: ['填充样式', 'Fill style'],
    strokes: ['描边样式', 'Stroke style'],
    effects: ['效果样式', 'Effect style'],
    textStyle: ['文字样式', 'Text style'],
    width: ['宽度变量', 'Width token'],
    height: ['高度变量', 'Height token'],
    opacity: ['不透明度变量', 'Opacity token'],
    cornerRadius: ['圆角变量', 'Corner radius token'],
    fontSize: ['字号变量', 'Font size token'],
    text: ['文本变量', 'Text token'],
    visible: ['可见性变量', 'Visibility token'],
    'layout.gap': ['间距变量', 'Gap token'],
    'layout.lineGap': ['换行间距变量', 'Wrap gap token'],
    'textStyle.letterSpacing': ['字距变量', 'Letter spacing token'],
    'textStyle.lineHeight': ['行高变量', 'Line height token'],
    'textStyle.paragraphSpacing': ['段距变量', 'Paragraph spacing token'],
  }
  if (Object.hasOwn(named, path)) return named[path][en ? 1 : 0]
  return en ? 'Bound token' : '绑定变量'
}

// Use the same byte-exact sRGB readout as the design inspector. Preserve the
// authored notation for fractional, alpha, wide-gamut and extended colors.
function devPaintColor(color: string) {
  if (!/^color\(srgb\s/i.test(color.trim())) return color
  const parsed = parsePickerColor(color)
  if (!parsed?.editable || parsed.space !== 'srgb' || (parsed.alpha !== undefined && parsed.alpha !== 1)) return color
  const readout = paintReadout(color)
  return /^[0-9A-F]{6}$/.test(readout) ? `#${readout}` : color
}

function summarizeDevPaint(
  paint: Paint,
  en: boolean,
  formatNumber: (n: number) => string,
  colorFormat: DevColorFormat = 'hex',
  documentSpace = 'srgb',
): string | null {
  if (!paint.visible) return null
  const alphaSuffix = paint.opacity < 1 ? ` · ${formatNumber(paint.opacity * 100)}%` : ''
  if (paint.kind === 'solid') {
    if (!paint.color) return null
    if (colorFormat === 'hex') return devPaintColor(paint.color) + alphaSuffix
    return formatDevColor(paint.color, paint.opacity, colorFormat, documentSpace)
  }
  if (paint.kind === 'linear' || paint.kind === 'radial' || paint.kind === 'angular' || paint.kind === 'diamond') {
    const kindLabels: Record<'linear' | 'radial' | 'angular' | 'diamond', readonly [string, string]> = {
      linear: ['线性渐变', 'Linear gradient'],
      radial: ['径向渐变', 'Radial gradient'],
      angular: ['角度渐变', 'Angular gradient'],
      diamond: ['菱形渐变', 'Diamond gradient'],
    }
    const stops = (paint.stops ?? [])
      .map(stop => `${colorFormat === 'hex' ? devPaintColor(stop.color) : formatDevColor(stop.color, 1, colorFormat, documentSpace)} ${formatNumber(stop.offset * 100)}%`)
      .join(', ')
    const angleText = paint.kind === 'linear' || paint.kind === 'angular'
      ? ` ${formatNumber(paint.angle ?? 0)}°`
      : ''
    return `${kindLabels[paint.kind][en ? 1 : 0]}${angleText}${stops ? ` (${stops})` : ''}${alphaSuffix}`
  }
  if (paint.kind === 'mesh') {
    const dims = paint.mesh ? ` ${paint.mesh.rows}×${paint.mesh.columns}` : ''
    return `${en ? 'Mesh gradient' : '网格渐变'}${dims}${alphaSuffix}`
  }
  if (paint.kind === 'image') {
    const fitLabels: Record<string, readonly [string, string]> = {
      cover: ['填充', 'Fill'],
      contain: ['适应', 'Fit'],
      stretch: ['拉伸', 'Stretch'],
    }
    const fit = fitLabels[paint.fit ?? 'cover']?.[en ? 1 : 0] ?? (en ? 'Fill' : '填充')
    return `${paint.video ? (en ? 'Video' : '视频') : (en ? 'Image' : '图片')} (${fit})${alphaSuffix}`
  }
  return null
}

function summarizeDevStroke(
  stroke: Stroke,
  en: boolean,
  scaleStyle: number,
  formatLength: (px: number) => string,
  formatNumber: (n: number) => string,
  colorFormat: DevColorFormat = 'hex',
  documentSpace = 'srgb',
  nodeStrokeWeights?: DesignNode['strokeWeights'],
): string | null {
  if (!stroke.visible || !stroke.paint.visible) return null
  const alignLabels: Record<Stroke['align'], readonly [string, string]> = {
    inside: ['内部', 'Inside'],
    center: ['居中', 'Center'],
    outside: ['外部', 'Outside'],
  }
  const capLabels: Record<Stroke['cap'], readonly [string, string]> = {
    butt: ['平头', 'Butt'],
    round: ['圆头', 'Round'],
    square: ['方头', 'Square'],
  }
  const joinLabels: Record<Stroke['join'], readonly [string, string]> = {
    miter: ['尖角', 'Miter'],
    round: ['圆角', 'Round'],
    bevel: ['斜切', 'Bevel'],
  }
  const paintSummary = summarizeDevPaint(stroke.paint, en, formatNumber, colorFormat, documentSpace)
  const sides = stroke.sideWeights ?? nodeStrokeWeights
  const widthSummary = sides
    ? (sides.some(weight => weight !== sides[0])
      ? sides.map(weight => formatLength(weight * scaleStyle)).join(' / ')
      : formatLength(sides[0] * scaleStyle))
    : formatLength(maximumStrokeWidth(stroke) * scaleStyle)
  const parts = [
    widthSummary,
    alignLabels[stroke.align]?.[en ? 1 : 0] ?? stroke.align,
    ...(paintSummary ? [paintSummary] : []),
  ]
  const dash = stroke.dash.trim()
  if (dash) {
    const offset = stroke.dashOffset ? (en ? ` (offset ${formatNumber(stroke.dashOffset)})` : `（偏移 ${formatNumber(stroke.dashOffset)}）`) : ''
    parts.push(`${en ? 'Dash' : '虚线'} ${dash}${offset}`)
  }
  const capLabel = capLabels[stroke.cap]?.[en ? 1 : 0] ?? stroke.cap
  const joinLabel = joinLabels[stroke.join]?.[en ? 1 : 0] ?? stroke.join
  parts.push(`${en ? 'Cap' : '端点'} ${capLabel}`, `${en ? 'Join' : '连接'} ${joinLabel}`)
  return parts.join(' · ')
}

function summarizeDevEffect(
  fx: Effect,
  en: boolean,
  scaleStyle: number,
  formatLength: (px: number) => string,
  formatNumber: (n: number) => string,
  colorFormat: DevColorFormat = 'hex',
  documentSpace = 'srgb',
): [string, string] | null {
  if (!fx.visible) return null
  if (fx.kind === 'shadow' || fx.kind === 'inner-shadow') {
    const label = fx.kind === 'shadow' ? (en ? 'Drop shadow' : '投影') : (en ? 'Inner shadow' : '内阴影')
    const x = formatLength((fx.x ?? 0) * scaleStyle)
    const y = formatLength((fx.y ?? 0) * scaleStyle)
    const blur = formatLength((fx.radius ?? 0) * scaleStyle)
    const spread = fx.spread ? ` / ${formatLength(fx.spread * scaleStyle)}` : ''
    const color = fx.color ? ` · ${formatDevColor(fx.color, fx.opacity ?? 1, colorFormat, documentSpace)}` : ''
    return [label, `X ${x}, Y ${y}, ${en ? 'Blur' : '模糊'} ${blur}${spread}${color}`]
  }
  if (fx.kind === 'blur' || fx.kind === 'gaussian-blur' || fx.kind === 'background-blur' || fx.kind === 'motion-blur' || fx.kind === 'zoom-blur') {
    const labels: Record<string, readonly [string, string]> = {
      blur: ['图层模糊', 'Layer blur'],
      'gaussian-blur': ['图层模糊', 'Layer blur'],
      'background-blur': ['背景模糊', 'Background blur'],
      'motion-blur': ['动感模糊', 'Motion blur'],
      'zoom-blur': ['缩放模糊', 'Zoom blur'],
    }
    const radius = formatLength((fx.radius ?? 0) * scaleStyle)
    return [labels[fx.kind][en ? 1 : 0], radius]
  }
  if (fx.kind === 'glass') {
    const parts = [`${en ? 'Frost' : '磨砂'} ${formatLength((fx.radius ?? 0) * scaleStyle)}`]
    const glass = fx.glass
    if (glass) {
      parts.push(`${en ? 'Depth' : '深度'} ${formatLength(glass.depth * scaleStyle)}`)
      parts.push(`${en ? 'Refraction' : '折射'} ${formatNumber(glass.refraction * 100)}%`)
      parts.push(`${en ? 'Dispersion' : '色散'} ${formatNumber(glass.dispersion * 100)}%`)
      parts.push(`${en ? 'Splay' : '光线扩散'} ${formatNumber((glass.splay ?? 0) * 100)}%`)
      parts.push(`${en ? 'Light angle' : '光线角度'} ${formatNumber(glass.lightAngle)}°`)
      parts.push(`${en ? 'Light intensity' : '照明强度'} ${formatNumber(glass.lightIntensity * 100)}%`)
      if (glass.bevelSize !== undefined && glass.bevelSize !== 1) parts.push(`${en ? 'Bevel' : '倒角宽度'} ${formatLength(glass.bevelSize * scaleStyle)}`)
      if (glass.material) {
        const materials: Record<string, readonly [string, string]> = {
          clear: ['清透', 'Clear'],
          tinted: ['染色', 'Tinted'],
          custom: ['自定义', 'Custom'],
        }
        parts.push(`${en ? 'Material' : '材质'} ${materials[glass.material]?.[en ? 1 : 0] ?? glass.material}`)
      }
      const tint = glass.tintColor ?? (glass.material === 'tinted' ? fx.color : undefined)
      if (tint) parts.push(`${en ? 'Tint' : '染色'} ${formatDevColor(tint, 1, colorFormat, documentSpace)}`)
    }
    if (fx.amount) parts.push(`${en ? 'Amount' : '强度'} ${formatNumber(fx.amount)}`)
    return [en ? 'Glass' : '液态玻璃', parts.join(' · ')]
  }
  if (fx.kind === 'noise') {
    const noise = fx.noise ?? { mode: 'monotone' as const, density: fx.amount || 0.5, noiseSize: [4, 4] as [number, number], seed: 1 }
    const modes: Record<string, readonly [string, string]> = {
      monotone: ['单色', 'Mono'],
      duotone: ['双色', 'Duo'],
      multitone: ['多色', 'Multi'],
    }
    const parts = [
      `${en ? 'Mode' : '模式'} ${modes[noise.mode]?.[en ? 1 : 0] ?? noise.mode}`,
      `${en ? 'Density' : '密度'} ${formatNumber(noise.density)}`,
      `${en ? 'Noise size' : '噪点尺寸'} ${formatLength(noise.noiseSize[0] * scaleStyle)} × ${formatLength(noise.noiseSize[1] * scaleStyle)}`,
      `${en ? 'Seed' : '种子'} ${noise.seed ?? 1}`,
      `${en ? 'Opacity' : '不透明度'} ${formatNumber(fx.opacity * 100)}%`,
      `${en ? 'Noise color' : '噪点颜色'} ${formatDevColor(fx.color, fx.opacity, colorFormat, documentSpace)}`,
    ]
    if (noise.secondaryColor) {
      parts.push(`${en ? 'Secondary color' : '辅色'} ${formatDevColor(noise.secondaryColor, 1, colorFormat, documentSpace)}`)
    }
    return [en ? 'Noise' : '噪声', parts.join(' · ')]
  }
  if (fx.kind === 'texture') {
    const texture = fx.texture
    const parts = [
      `${en ? 'Radius' : '半径'} ${formatLength((fx.radius ?? 0) * scaleStyle)}`,
      `${en ? 'Opacity' : '不透明度'} ${formatNumber(fx.opacity * 100)}%`,
    ]
    if (texture) {
      parts.push(`${en ? 'Texture size' : '纹理尺寸'} ${formatLength(texture.noiseSize[0] * scaleStyle)} × ${formatLength(texture.noiseSize[1] * scaleStyle)}`)
      parts.push(`${en ? 'Clip to shape' : '裁剪到形状'} ${texture.clipToShape ? (en ? 'Yes' : '是') : (en ? 'No' : '否')}`)
      const style = texture.noise ?? 'figma'
      parts.push(`${en ? 'Style' : '样式'} ${style === 'figma' ? (en ? 'Grain' : '颗粒') : style === 'gabor' ? 'Gabor' : style === 'perlin' ? 'Perlin' : style}`)
    }
    return [en ? 'Texture' : '纹理', parts.join(' · ')]
  }
  return null
}

function summarizeDevSpatial(
  spatial: SpatialEffects,
  en: boolean,
  formatLength: (px: number) => string,
  formatNumber: (n: number) => string,
): [string, string][] {
  const rows: [string, string][] = []
  const pose = spatial.pose
  if (pose) {
    if (!pose.visible) rows.push([en ? '3D transform' : '3D 变换', en ? 'Hidden' : '已隐藏'])
    rows.push(
      [en ? 'Rotation X' : 'X 旋转', `${formatNumber(pose.rotateX)}°`],
      [en ? 'Rotation Y' : 'Y 旋转', `${formatNumber(pose.rotateY)}°`],
      [en ? 'Rotation Z' : 'Z 旋转', `${formatNumber(pose.rotateZ)}°`],
      [en ? 'Depth' : '深度', formatLength(pose.depth)],
      [en ? 'Origin' : '原点', `${formatNumber(pose.origin[0] * 100)}% / ${formatNumber(pose.origin[1] * 100)}%`],
      [en ? 'Backface' : '背面', pose.backfaceVisible ? (en ? 'Visible' : '显示') : (en ? 'Hidden' : '隐藏')],
    )
    if (pose.extrusion && pose.extrusion.depth > 0) {
      rows.push([en ? 'Extrusion depth' : '挤出深度', formatLength(pose.extrusion.depth)])
      if (pose.extrusion.color) rows.push([en ? 'Side color' : '侧面颜色', pose.extrusion.color])
      rows.push([en ? 'Lighting' : '光照', `${formatNumber((pose.extrusion.lighting ?? 0.5) * 100)}%`])
    }
  }
  const perspective = spatial.perspective
  if (perspective) {
    const distance = formatLength(perspective.distance)
    rows.push([en ? 'Perspective' : '透视', perspective.visible ? distance : `${distance} · ${en ? 'Hidden' : '已隐藏'}`])
    const origin: [number, number] = perspective.origin ?? [0.5, 0.5]
    rows.push([en ? 'Vanishing point' : '灭点', `${formatNumber(origin[0] * 100)}% / ${formatNumber(origin[1] * 100)}%`])
  }
  if (spatial.preserve3d) rows.push([en ? 'Preserve 3D' : '保留 3D', en ? 'Enabled' : '已启用'])
  return rows
}

function devValueColor(value: string): string | undefined {
  const hex = /#[0-9a-f]{3,8}\b/i.exec(value)
  if (hex) return hex[0]
  const functional = /(?:rgba?|hsla?|color)\([^)]*\)/i.exec(value)
  if (functional) return functional[0]
  return /^(?:transparent|white|black)$/i.test(value.trim()) ? value.trim() : undefined
}

function BoxModel({ document, node, parents, locale, unit, unitsFor }: {
  document: DesignDocument; node: DesignNode; parents: ParentMap; locale: string; unit: DevUnit; unitsFor: PropertyUnitReader
}) {
  const box = devBoxModel(node, document, parents, unitsFor(node.id))
  const en = locale === 'en'
  const conv = (px: number) => convertDevLength(px, unit)
  const formatter = getNumberFormat(locale, DEV_INSPECTOR_NUMBER_OPTIONS)
  const format = (px: number) => formatter.format(conv(px))
  const scaledWidth = conv(box.width)
  const scaledHeight = conv(box.height)
  const scaledPadding = box.padding.map(conv)
  const scaledBorder = conv(box.border)
  const scaledGap = box.gap === null ? '' : conv(box.gap)
  return <div className="dev-box-model" data-testid="dev-box-model" data-unit={unit}
    data-width={scaledWidth} data-height={scaledHeight}
    data-padding={scaledPadding.join(',')} data-border={scaledBorder} data-gap={scaledGap}>
    <div className="dev-box-caption">{en ? 'Border' : '描边'} {format(box.border)}</div>
    <div className="dev-box-pad" data-edge="top">{format(box.padding[0])}</div>
    <div className="dev-box-middle">
      <span data-edge="left">{format(box.padding[3])}</span>
      <div className="dev-box-content">{format(box.width)} × {format(box.height)}</div>
      <span data-edge="right">{format(box.padding[1])}</span>
    </div>
    <div className="dev-box-pad" data-edge="bottom">{format(box.padding[2])}</div>
    {box.gap !== null && <div className="dev-box-caption">{en ? 'Gap' : '间距'} {format(box.gap)}</div>}
  </div>
}

function pinnedPropertySummary(document: DesignDocument, node: DesignNode | undefined, prop: string, unit: DevUnit, locale: string, unitsFor: PropertyUnitReader): string {
  if (!node) return prop
  const units = unitsFor(node.id)
  const formatter = getNumberFormat(locale, DEV_INSPECTOR_NUMBER_OPTIONS)
  const fmt = (px: number) => `${formatter.format(convertDevLength(px, unit))}${unit}`
  switch (prop) {
    case 'width': return `width: ${fmt(node.width * units.x)}`
    case 'height': return `height: ${fmt(node.height * units.y)}`
    case 'fontSize': return node.kind === 'text' ? `fontSize: ${fmt(node.fontSize * units.style)}` : prop
    case 'opacity': return `opacity: ${Math.round(node.opacity * 100)}%`
    case 'cornerRadius': return `cornerRadius: ${fmt((node.radii?.[0] ?? 0) * units.style)}`
    case 'gap': return node.layout && node.layout.mode !== 'none'
      ? `gap: ${fmt(node.layout.gap * (node.layout.mode === 'vertical' ? units.y : units.x))}` : prop
    case 'fills': {
      const solid = node.fills.find(f => f.visible && f.opacity > 0 && f.kind === 'solid')
      return solid?.color ? `fills: ${solid.color}` : prop
    }
    case 'strokes': {
      const s = node.strokes.find(st => st.visible && st.paint.visible)
      return s ? `strokes: ${fmt(s.width * units.style)}` : prop
    }
    default: return prop
  }
}

function DevAnnotationsSection({ editor, document, page, selection, locale, unit, unitsFor }: {
  editor: Editor; document: DesignDocument; page: string; selection: string[]; locale: string; unit: DevUnit; unitsFor: PropertyUnitReader
}) {
  const en = locale === 'en'
  const [draftText, setDraftText] = useState('')
  const [composerOpen, setComposerOpen] = useState(false)
  const [categoryId, setCategoryId] = useState('')
  const [pinnedProps, setPinnedProps] = useState<string[]>([])
  const [replyTarget, setReplyTarget] = useState<string | null>(null)
  const [replyText, setReplyText] = useState('')
  const composer = useRef<HTMLTextAreaElement>(null)
  const replyComposer = useRef<HTMLTextAreaElement>(null)
  const categories = useMemo(() => {
    const custom = document.designSystem?.annotationCategories ?? []
    const seen = new Set(custom.map(c => c.id))
    return [...custom, ...DEFAULT_ANNOTATION_CATEGORIES.filter(c => !seen.has(c.id))]
  }, [document.designSystem?.annotationCategories])

  const selectedSet = useMemo(() => new Set(selection), [selection])
  const annotations: LocalReview[] = useMemo(() => {
    const pageAnnotations = (document.reviews ?? []).filter(r => r.pageId === page && r.kind === 'annotation')
    if (selectedSet.size > 0) return pageAnnotations.filter(r => r.nodeId && selectedSet.has(r.nodeId))
    return pageAnnotations
  }, [document.reviews, page, selectedSet])

  useEffect(() => {
    if (composerOpen && annotations.length === 0) composer.current?.focus({ preventScroll: true })
  }, [composerOpen, annotations.length])
  const targetNodeId = selection.find(id => !!document.nodes[id])

  const addAnnotation = () => {
    const trimmed = (composer.current?.value ?? draftText).trim()
    if (!trimmed || trimmed.length > 10000) return
    const category = categories.find(c => c.id === categoryId)
    const properties = pinnedProps.slice(0, 64)
    const result = changeAnnotation(editor, '添加标注', doc => {
      if (doc.schemaVersion < 10) doc.schemaVersion = 10
      ;(doc.reviews ??= []).push({
        id: uid(),
        pageId: page,
        nodeId: targetNodeId,
        position: { x: 0, y: 0 },
        kind: 'annotation',
        resolved: false,
        messages: [{ id: uid(), author: defaultReviewAuthor(en ? 'en' : 'zh-CN'), text: trimmed, createdAt: Date.now() }],
        ...(category ? { category } : {}),
        ...(properties.length ? { properties, pinnedProperties: properties.slice(0, 16) } : {}),
      })
    })
    if (result.status !== 'rejected') {
      if (composer.current) composer.current.value = ''
      setDraftText('')
      setPinnedProps([])
    }
  }

  const submitReply = (reviewId: string) => {
    const trimmed = (replyComposer.current?.value ?? replyText).trim()
    if (!trimmed || trimmed.length > 10000) return
    const result = changeAnnotation(editor, '回复标注', doc => {
      doc.reviews?.find(r => r.id === reviewId)?.messages.push({
        id: uid(), author: defaultReviewAuthor(en ? 'en' : 'zh-CN'), text: trimmed, createdAt: Date.now(),
      })
    })
    if (result.status !== 'rejected') {
      if (replyComposer.current) replyComposer.current.value = ''
      setReplyText('')
      setReplyTarget(null)
    }
  }

  return <section aria-label={en ? 'Annotations' : '标注'} data-testid="dev-annotations" className="dev-annotations">
    <h3>{en ? 'Annotations' : '标注'}</h3>
    {annotations.length === 0 && !composerOpen && (
      <div className="dev-annotations-empty">
        <p className="muted">{en ? 'No annotations on this selection.' : '当前选中图层暂无标注。'}</p>
        <button type="button" data-testid="dev-add-annotation" onClick={() => setComposerOpen(true)}>
          {en ? 'Add annotation' : '添加标注'}
        </button>
      </div>
    )}
    {annotations.length > 0 && (
      <ul className="dev-annotation-list">
        {annotations.map(ann => {
          const ownerNode = ann.nodeId ? document.nodes[ann.nodeId] : undefined
          const resolvedCategory = resolveAnnotationCategory(ann.category, categories)
          const pinnedPropsList = ann.pinnedProperties ?? ann.properties ?? []
          return <li key={ann.id} data-testid="dev-annotation-item" data-annotation-id={ann.id} data-resolved={ann.resolved || undefined}>
            <div className="dev-annotation-meta">
              {ann.category && (
                <span className="annotation-category-badge" data-testid="annotation-category-badge"
                  style={{ borderColor: resolvedCategory?.color }}>
                  {resolvedCategory && <i style={{ background: resolvedCategory.color }} aria-hidden="true" />}
                  {formatReviewCategoryLabel(ann.category, en, categories)}
                </span>
              )}
              {ann.resolved && <span className="muted">{en ? 'Resolved' : '已解决'}</span>}
            </div>
            {pinnedPropsList.length > 0 && (
              <div className="annotation-pinned-properties" data-testid="annotation-pinned-properties">
                {pinnedPropsList.map(prop => (
                  <span key={prop} className="annotation-property-chip">
                    {pinnedPropertySummary(document, ownerNode, prop, unit, locale, unitsFor)}
                  </span>
                ))}
              </div>
            )}
            {ann.messages.map(m => (
              <article key={m.id}>
                <strong>{m.author}</strong>
                <p style={{ whiteSpace: 'pre-wrap' }}>{m.text}</p>
              </article>
            ))}
            <div className="dev-annotation-actions">
              <button type="button" onClick={() => setReplyTarget(replyTarget === ann.id ? null : ann.id)}>
                {en ? 'Reply' : '回复'}
              </button>
              <button type="button" onClick={() => changeAnnotation(editor, ann.resolved ? '重新打开标注' : '解决标注', doc => {
                const target = doc.reviews?.find(r => r.id === ann.id)
                if (target) target.resolved = !target.resolved
              })}>
                {ann.resolved ? (en ? 'Reopen' : '重新打开') : (en ? 'Resolve' : '标为已解决')}
              </button>
              <button type="button" onClick={() => changeAnnotation(editor, '删除标注', doc => {
                doc.reviews = (doc.reviews ?? []).filter(r => r.id !== ann.id)
              })}>
                {en ? 'Delete' : '删除标注'}
              </button>
            </div>
            {replyTarget === ann.id && (
              <form onSubmit={e => { e.preventDefault(); submitReply(ann.id) }}>
                <textarea ref={replyComposer} aria-label={en ? 'Reply to annotation' : '回复标注'} defaultValue={replyText}
                  onChange={e => setReplyText(e.currentTarget.value)}
                  onCompositionEnd={e => setReplyText(e.currentTarget.value)} maxLength={10000} />
                <button type="submit" disabled={!replyText.trim()}>{en ? 'Save reply' : '保存回复'}</button>
              </form>
            )}
          </li>
        })}
      </ul>
    )}
    {(annotations.length > 0 || composerOpen) && <form className="dev-annotation-composer" data-testid="dev-annotation-composer"
      onSubmit={e => { e.preventDefault(); addAnnotation() }}>
      <AppSelect
        ariaLabel={en ? 'Annotation category' : '标注分类'}
        value={categoryId}
        options={[
          { value: '', label: en ? 'No category' : '无分类' },
          ...categories.map(cat => ({ value: cat.id, label: annotationCategoryLabel(cat, en) })),
        ]}
        onChange={setCategoryId}
      />
      {targetNodeId && (
        <div className="annotation-pin-selector" role="group" aria-label={en ? 'Pinned properties' : '钉选属性'}>
          {PINNABLE_ANNOTATION_PROPERTIES.map(prop => (
            <label key={prop} style={{ whiteSpace: 'nowrap' }}>
              <input type="checkbox" checked={pinnedProps.includes(prop)}
                onChange={e => setPinnedProps(prev => e.target.checked ? [...prev, prop] : prev.filter(p => p !== prop))} />
              {annotationPropertyLabel(prop, en)}
            </label>
          ))}
        </div>
      )}
      <textarea ref={composer} aria-label={en ? 'Annotation text' : '标注正文'}
        placeholder={en ? 'Add annotation…' : '添加标注…'}
        defaultValue="" onChange={e => setDraftText(e.currentTarget.value)}
        onCompositionEnd={e => setDraftText(e.currentTarget.value)} maxLength={10000} />
      <button type="submit" disabled={!draftText.trim()}>{en ? 'Add annotation' : '添加标注'}</button>
    </form>}
  </section>
}

const DEV_MOTION_CHANNEL_LABELS: Record<AnimationPropertyChannel, readonly [string, string]> = {
  position: ['位置', 'Position'],
  size: ['尺寸', 'Size'],
  rotation: ['旋转', 'Rotation'],
  opacity: ['不透明度', 'Opacity'],
  radii: ['圆角', 'Corner radius'],
  fills: ['填充', 'Fills'],
  strokes: ['描边', 'Strokes'],
  effects: ['效果', 'Effects'],
}

function devEasingText(easing: Easing, format: (value: number) => string): string {
  if (easing.kind === 'named') return easing.name
  if (easing.kind === 'cubic') {
    return `cubic-bezier(${format(easing.x1)}, ${format(easing.y1)}, ${format(easing.x2)}, ${format(easing.y2)})`
  }
  if (easing.kind === 'spring') {
    return `spring(mass ${format(easing.mass)}, stiffness ${format(easing.stiffness)}, damping ${format(easing.damping)})`
  }
  return easing.kind
}

function prototypeMotionVariableIds(document: DesignDocument, selection: readonly string[]): Set<string> {
  const found = new Set<string>()
  const visit = (actions: readonly PrototypeAction[] | undefined) => {
    for (const action of actions ?? []) {
      if (action.transitionDurationVar) found.add(action.transitionDurationVar)
      if (action.transitionEasingVar) found.add(action.transitionEasingVar)
      visit(action.thenActions)
      for (const branch of action.elseIf ?? []) visit(branch.actions)
      visit(action.elseActions)
    }
  }
  const interactions = document.prototype?.interactions
  if (!interactions) return found
  for (const id of selection) {
    for (const interaction of interactions[id] ?? []) {
      visit(interaction.actions)
      visit(interaction.endActions)
    }
  }
  return found
}

function DevMotionSection({ document, page, selection, en, locale, onCopy }: {
  document: DesignDocument; page: string; selection: string[]; en: boolean; locale: string
  onCopy: (text: string, label: string) => Promise<void>
}) {
  const format = (value: number) => getNumberFormat(locale, DEV_INSPECTOR_NUMBER_OPTIONS).format(value)
  const formatMs = (value: number) => `${Number.isInteger(value) ? value : format(value)} ms`
  const layers = selection.map(id => document.nodes[id]).filter((layer): layer is DesignNode => Boolean(layer))
  const entries = layers.flatMap(layer => (document.animations ?? []).flatMap(clip => {
    const track = clip.tracks.find(candidate => candidate.nodeId === layer.id)
    const motion = clip.motion?.pathTrims?.some(item => item.nodeId === layer.id) ||
      clip.motion?.textAnimations?.some(item => item.nodeId === layer.id)
    return track || motion ? [{ layer, clip, track }] : []
  }))
  if (!entries.length) return null
  const system = document.designSystem
  const boundIds = prototypeMotionVariableIds(document, selection)
  const pageModes = document.pages.find(item => item.id === page)?.variableModes ?? {}
  const mod = { ...(system?.activeModes ?? {}), ...pageModes }
  const motionVariables = system
    ? Object.entries(system.variables).filter(([, variable]) => isMotionVariable(variable.kind))
    : []
  const resolveVariable = (id: string) => {
    if (!system) return ''
    try {
      const value = variableValue(system, id, mod)
      const variable = system.variables[id]
      if (variable?.kind === 'timing' && typeof value === 'number') return formatMs(value)
      return String(value)
    } catch {
      return en ? 'Unavailable' : '不可用'
    }
  }
  const repeatLabels: Record<string, readonly [string, string]> = {
    once: ['播放一次', 'Once'],
    loop: ['循环', 'Loop'],
    alternate: ['往返', 'Alternate'],
  }
  const renderKeyframes = (track: AnimationTrack) => {
    const keyframes = semanticTrackKeyframes(track)
    const shown = keyframes.slice(0, 32)
    return <div className="dev-motion-keyframes" data-testid="dev-motion-keyframes">
      {shown.map((keyframe, index) => {
        const easing = devEasingText(keyframe.easing, format)
        return <div key={`${keyframe.timeMs}:${index}`} className="dev-motion-keyframe" data-testid="dev-motion-keyframe"
          data-time-ms={keyframe.timeMs} data-easing={easing}>
          <span>{formatMs(keyframe.timeMs)}</span>{' '}<span>{easing}</span>
        </div>
      })}
      {keyframes.length > shown.length && <div className="muted">+{keyframes.length - shown.length} {en ? 'more keyframes' : '个关键帧'}</div>}
      {track.properties && ANIMATION_PROPERTY_CHANNELS.flatMap(channel => {
        const keys = track.properties?.[channel]
        if (!keys?.length) return []
        const limited = keys.slice(0, 16)
        return [<div key={`channel:${channel}`} className="dev-motion-channel" data-testid="dev-motion-property-channel"
          data-channel={channel}>
          <strong>{DEV_MOTION_CHANNEL_LABELS[channel][en ? 1 : 0]}</strong>
          {limited.map((key, index) => {
            const easing = devEasingText(key.easing, format)
            return <div key={`${key.timeMs}:${index}`} className="dev-motion-keyframe" data-testid="dev-motion-keyframe"
              data-channel={channel} data-time-ms={key.timeMs} data-easing={easing}>
              <span>{formatMs(key.timeMs)}</span>{' '}<span>{easing}</span>
            </div>
          })}
          {keys.length > limited.length && <div className="muted">+{keys.length - limited.length} {en ? 'more' : '项'}</div>}
        </div>]
      })}
    </div>
  }
  return <section aria-label={en ? 'Motion' : '动效'} data-testid="dev-motion" className="dev-motion">
    <h3>{en ? 'Motion' : '动效'}</h3>
    {motionVariables.length > 0 && <div className="dev-motion-variables" data-testid="dev-motion-variables">
      <h4>{en ? 'Motion variables' : '动效变量'}</h4>
      <dl>
        {motionVariables.map(([id, variable]) => {
          const bound = boundIds.has(id)
          return <div key={id} className="dev-property-row" data-testid="dev-motion-variable"
            data-variable-id={id} data-variable-kind={variable.kind} data-bound={bound || undefined}>
            <dt>{variable.name}</dt>
            <dd>{resolveVariable(id)}{bound ? (en ? ' · Bound' : ' · 已绑定') : ''}</dd>
          </div>
        })}
      </dl>
    </div>}
    {entries.map(({ layer, clip, track }) => {
      const keyframes = track ? semanticTrackKeyframes(track) : []
      const easings = [...new Set(keyframes.map(keyframe => devEasingText(keyframe.easing, format)))]
      const clipId = `${layer.id}:${clip.id}`
      return <div key={clipId} className="dev-motion-clip" data-testid="dev-motion-clip"
        data-clip-id={clip.id} data-layer-id={layer.id}>
        <h4>{clip.name || clip.id}</h4>
        <dl>
          <div className="dev-property-row" data-testid="dev-motion-row" data-property="clip">
            <dt>{en ? 'Clip' : '所属 Clip'}</dt><dd>{clip.name || clip.id}</dd>
          </div>
          <div className="dev-property-row" data-testid="dev-motion-row" data-property="duration">
            <dt>{en ? 'Duration' : '时长'}</dt><dd>{formatMs(clip.durationMs)}</dd>
          </div>
          {clip.delayMs > 0 && <div className="dev-property-row" data-testid="dev-motion-row" data-property="delay">
            <dt>{en ? 'Delay' : '延迟'}</dt><dd>{formatMs(clip.delayMs)}</dd>
          </div>}
          <div className="dev-property-row" data-testid="dev-motion-row" data-property="repeat">
            <dt>{en ? 'Repeat' : '重复'}</dt><dd>{repeatLabels[clip.repeat]?.[en ? 1 : 0] ?? clip.repeat}</dd>
          </div>
          {easings.length > 0 && <div className="dev-property-row" data-testid="dev-motion-row" data-property="easing">
            <dt>{en ? 'Easing' : '缓动'}</dt><dd>{easings.join(' / ')}</dd>
          </div>}
          {track && <div className="dev-property-row" data-testid="dev-motion-row" data-property="keyframes">
            <dt>{en ? 'Keyframes' : '关键帧'}</dt><dd>{keyframes.length}</dd>
          </div>}
        </dl>
        {track && <div data-testid="dev-motion-track" data-node-id={layer.id}>{renderKeyframes(track)}</div>}
        <div className="dev-motion-actions">
          <button type="button" data-testid="dev-motion-copy-css"
            onClick={() => void onCopy(exportAnimationCss(document, clip).css, 'CSS @keyframes')}>
            {en ? 'Copy CSS @keyframes' : '复制 CSS @keyframes'}
          </button>
          <button type="button" data-testid="dev-motion-copy-lottie"
            onClick={() => void onCopy(exportAnimationLottieJson(document, clip).json, 'Lottie JSON')}>
            {en ? 'Copy Lottie JSON' : '复制 Lottie JSON'}
          </button>
          <button type="button" data-testid="dev-motion-copy-smil"
            onClick={() => void onCopy(exportAnimationSvgSmil(document, clip).svg, 'Animated SVG')}>
            {en ? 'Copy Animated SVG' : '复制 Animated SVG'}
          </button>
        </div>
      </div>
    })}
  </section>
}

/** Bounded selection-scoped code preview shown in Figma Dev Mode. The
 * workspace clipboard is a host capability: design-app:// windows deny the
 * browser clipboard API, so the desktop bridge is tried first and the web
 * fallback is kept for tabs. */
export function DevInspector({ editor, document, page, selection, locale, syntax = 'css', onSyntaxChange, onCompareChanges }: {
  editor: Editor; document: DesignDocument; page: string; selection: string[]; locale: string
  syntax?: DevSyntax; onSyntaxChange?: (syntax: DevSyntax) => void
  onCompareChanges?: () => void
}) {
  const { uiMode } = useInterfacePreferences()
  const devUnit = useDevUnit()
  const [code, setCode] = useState('')
  const [language, setLanguage] = useState<CodeLanguage>(syntax)
  const [reactComponentWrapper, setReactComponentWrapper] = useState(false)
  const [codeUnit, setCodeUnit] = useState<DevCodeUnit>(() => defaultCodeUnitFor(syntax, devUnitPreference.getSnapshot()))
  const [unitScale, setUnitScale] = useState<number>(1)
  const [customGeneratedLabel, setCustomGeneratedLabel] = useState<string | null>(null)
  const [previewDoc, setPreviewDoc] = useState<string | null>(null)
  const [interactiveSource, setInteractiveSource] = useState<CodePreviewSource | null>(null)
  const [message, setMessage] = useState('')
  const [colorFormat, setColorFormat] = useState<DevColorFormat>(() => readDevColorFormat())
  const [copyNotice, setCopyNotice] = useState('')
  const [exportingKey, setExportingKey] = useState<string | null>(null)
  const [exportStatus, setExportStatus] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null)
  const [adHocDrafts, setAdHocDrafts] = useState<Record<string, DevAdHocDraft>>({})
  const [devExportColorProfile, setDevExportColorProfile] = useState<LayerExportColorProfile>('DOCUMENT')
  const mounted = useRef(true)
  const lastEmittedSyntax = useRef<DevSyntax>(syntax)
  const prevDevUnitRef = useRef<DevUnit>(devUnit)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    setDevExportColorProfile('DOCUMENT')
  }, [document.id])
  useEffect(() => {
    if (prevDevUnitRef.current === devUnit) return
    prevDevUnitRef.current = devUnit
    if (language !== 'swiftui' && language !== 'compose') {
      setCodeUnit(defaultCodeUnitFor(language, devUnit))
    }
  }, [devUnit, language])
  const en = locale === 'en'
  const documentSpace = document.colorManagement?.documentSpace ?? 'srgb'
  const copyPlain = useCallback(async (text: string, label: string) => {
    try {
      const clipboard = desktopBridge()?.clipboard
      if (clipboard) {
        const result = await clipboard.write({ text })
        if (!mounted.current) return
        if (result.status === 'cancelled') { setMessage(en ? 'Copy cancelled' : '已取消复制'); return }
        if (result.status !== 'ok') { setMessage(result.message); return }
      } else {
        await writeClipboardPlainText(text)
      }
      if (mounted.current) setMessage(en ? `Copied ${label}` : `已复制 ${label}`)
    } catch (error) {
      if (mounted.current) setMessage(error instanceof Error ? error.message : (en ? 'Clipboard unavailable' : '无法访问剪贴板'))
    }
  }, [en])
  const parents = useMemo(() => allParents(document), [document])
  const unitsFor = propertyUnitReader(document, parents)
  const codeDisplay = useMemo(() => (language === 'css' || language === 'scss' || language === 'html' ? breakableCode(code) : code), [code, language])
  const numberFormatter = getNumberFormat(locale, DEV_INSPECTOR_NUMBER_OPTIONS)
  const formatNumber = (value: number) => numberFormatter.format(value)
  const formatLength = (px: number) => {
    const converted = convertDevLength(px, devUnit)
    return devUnit === 'px' ? formatNumber(converted) : `${formatNumber(converted)}${devUnit}`
  }
  const copyDevValue = useCallback(async (value: string) => {
    const copy = async (text: string) => {
      const clipboard = desktopBridge()?.clipboard
      if (clipboard) {
        const result = await clipboard.write({ text })
        if (result.status === 'ok') {
          setCopyNotice(en ? 'Copied' : '已复制')
          return
        }
        if (result.status === 'cancelled') {
          setCopyNotice(en ? 'Copy cancelled' : '已取消复制')
          return
        }
        throw new Error(result.message)
      }
      if (!navigator.clipboard?.writeText) throw new Error(en ? 'Clipboard unavailable' : '无法访问剪贴板')
      await writeClipboardPlainText(text)
      setCopyNotice(en ? 'Copied' : '已复制')
    }
    try {
      await copy(value)
    } catch (error) {
      setCopyNotice(error instanceof Error ? error.message : String(error))
    }
  }, [en])
  const layers = selection.flatMap(id => document.nodes[id] ?? [])
  const handoff = layers.filter(devStatusApplies)
  const markedCount = handoff.filter(layer => layer.devStatus === 'ready' || layer.devStatus === 'completed').length
  const marked = handoff.length > 0 && markedCount === handoff.length
  const mixed = markedCount > 0 && markedCount < handoff.length
  const allCompleted = handoff.length > 0 && handoff.every(layer => layer.devStatus === 'completed')
  const locked = handoff.some(layer => devStatusLocked(document, layer.id, parents))
  const subtreeCount = useMemo(() => selectedSubtreeCount(document, selection), [document, selection])
  const largeSelection = subtreeCount > DEV_LIVE_NODE_LIMIT
  const effectivePlatform: CodeLanguage = language === 'tailwind' && reactComponentWrapper ? 'react-tailwind' : language
  const preserveNextMessageRef = useRef(false)
  const clearTransientMessage = useCallback(() => {
    if (preserveNextMessageRef.current) {
      preserveNextMessageRef.current = false
      return
    }
    setMessage('')
  }, [])
  const generateCode = useCallback((force = false) => {
    setCustomGeneratedLabel(null)
    if (!selection.length) {
      setCode('')
      clearTransientMessage()
      return
    }
    if (!force && largeSelection) {
      setCode('')
      preserveNextMessageRef.current = false
      setMessage(en
        ? `This selection contains more than ${DEV_LIVE_NODE_LIMIT} layers. Choose Generate to build code on demand.`
        : `所选子树超过 ${DEV_LIVE_NODE_LIMIT} 个图层，请点击“生成”按需构建代码。`)
      return
    }
    try {
      if (language === 'css') {
        const generated = generateDevCode(document, {
          pageId: page,
          nodeIds: selection,
          platform: 'css',
          unit: codeUnit,
          unitScale,
        })
        setCode(generated)
        clearTransientMessage()
        setPreviewDoc(prev => {
          if (!prev) return null
          try {
            return sandboxedCodePreview(exportDesignCode(document, { pageId: page, nodeIds: selection, maxNodes: EXPORT_LIMITS.nodes }))
          } catch {
            return null
          }
        })
        return
      }
      if (language === 'scss') {
        const scss = generateDevCode(document, { pageId: page, nodeIds: selection, platform: 'scss', unit: codeUnit, unitScale })
        setCode(scss)
        setPreviewDoc(prev => (prev
          ? sandboxedCodePreview(exportDesignCode(document, { pageId: page, nodeIds: selection, maxNodes: EXPORT_LIMITS.nodes }))
          : null))
        clearTransientMessage()
        return
      }
      if (language === 'html') {
        const scaledDoc = applyAncestorScaleForDevCss(document, selection, parents)
        const result = exportDesignCode(scaledDoc, {
          pageId: page,
          nodeIds: selection,
          maxNodes: EXPORT_LIMITS.nodes,
          syntax: 'css',
        })
        const cssUnit: DevCodeUnit = codeUnit === 'dp' ? 'px' : codeUnit
        const convertedResult = cssUnit === 'px' && unitScale === 1
          ? result
          : { ...result, css: convertCssUnits(result.css, cssUnit, unitScale, 16) }
        setCode(formatHtmlCssSnippet(convertedResult))
        setPreviewDoc(prev => (prev ? sandboxedCodePreview(result) : null))
        clearTransientMessage()
        return
      }
      const generated = generateDevCode(document, {
        pageId: page,
        nodeIds: selection,
        platform: effectivePlatform as DevCodePlatform,
        unit: codeUnit,
        unitScale,
      })
      setCode(generated)
      clearTransientMessage()
    } catch (error) {
      setCode('')
      setPreviewDoc(null)
      preserveNextMessageRef.current = false
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [document, page, selection, parents, language, effectivePlatform, codeUnit, unitScale, largeSelection, en, clearTransientMessage])
  useEffect(() => { generateCode() }, [generateCode])
  useEffect(() => {
    if (syntax === lastEmittedSyntax.current) return
    lastEmittedSyntax.current = syntax
    setLanguage(syntax)
    setCodeUnit(defaultCodeUnitFor(syntax, devUnit))
  }, [syntax, devUnit])
  const chooseLanguage = (next: CodeLanguage, preserveNotice = false) => {
    if (!preserveNotice) {
      preserveNextMessageRef.current = false
      setMessage('')
    }
    setLanguage(next)
    setReactComponentWrapper(next === 'react-tailwind')
    if (next === 'swiftui') setCodeUnit('pt')
    else if (next === 'compose') setCodeUnit('dp')
    else if (codeUnit === 'pt' || codeUnit === 'dp') setCodeUnit(defaultCodeUnitFor(next, devUnit))
    const mapped: DevSyntax = next === 'swiftui' ? 'swiftui' : next === 'compose' ? 'compose' : 'css'
    lastEmittedSyntax.current = mapped
    onSyntaxChange?.(mapped)
  }
  const exports = layers.flatMap(layer => devExportRows(layer).map((row, index) => ({
    ...row,
    key: layer.id + ':' + index,
    name: layer.name,
    layer,
    setting: layer.exportSettings?.[index] as ExportSetting,
    settingIndex: index,
  })))
  const autoAssets = useMemo(() => discoverDevAssets(document, selection), [document, selection])
  const resolveDevEncoding = (
    rowProfile: LayerExportColorProfile,
    layerId: string,
    selectionHasUnbounded: (doc: DesignDocument, pageId: string, selected: readonly string[], includeHidden?: boolean) => boolean,
    fallbackManagedSrgb = false,
  ): 'srgb' | 'display-p3' | '' => {
    if (rowProfile === 'DISPLAY_P3') return 'display-p3'
    if (rowProfile === 'SRGB') return 'srgb'
    if (devExportColorProfile === 'DISPLAY_P3') return 'display-p3'
    if (devExportColorProfile === 'SRGB') return 'srgb'
    if (document.colorManagement?.documentSpace === 'display-p3' && !selectionHasUnbounded(document, page, [layerId], true)) {
      return 'display-p3'
    }
    return fallbackManagedSrgb ? 'srgb' : ''
  }
  const exportAutoAsset = async (asset: DevAutoAsset) => {
    const layer = document.nodes[asset.nodeId]
    if (!layer || exportingKey !== null) return
    const key = `auto:${asset.nodeId}`
    setExportingKey(key)
    setExportStatus(null)
    try {
      const [{ exportImage }, { layerPresetTarget, layerExportColorOutput, selectionHasUnboundedColor }] = await Promise.all([
        import('./export'),
        import('./export-metadata'),
      ])
      const format: 'png' | 'svg' = asset.kind === 'image' ? 'png' : 'svg'
      const target = layerPresetTarget(document, layer, {}, true)
      const encoding = resolveDevEncoding('DOCUMENT', layer.id, selectionHasUnboundedColor, true)
      const colorOutput = layerExportColorOutput(document, layer.id, encoding)
      const result = await exportImage(document, page, format, 1, colorOutput, undefined, target,
        format === 'svg' ? { svgOutlineText: false } : undefined)
      const outName = exportFileName(layer.name || asset.nodeId, format)
      const saved = await saveSingleExport(outName, result.blob, en ? 'en' : 'zh-CN')
      if (mounted.current) {
        if (saved.status === 'cancelled') setExportStatus({ kind: 'status', text: en ? 'Export cancelled' : '已取消导出' })
        else if (saved.status === 'ok') setExportStatus({ kind: 'status', text: en ? `Exported ${saved.displayName}` : `已导出 ${saved.displayName}` })
        else setExportStatus({ kind: 'alert', text: en ? `Export failed: ${saved.message}` : `导出失败：${saved.message}` })
      }
    } catch (error) {
      if (mounted.current) {
        const detail = error instanceof Error ? error.message : String(error)
        setExportStatus({ kind: 'alert', text: en ? `Export failed: ${detail}` : `导出失败：${detail}` })
      }
    } finally {
      if (mounted.current) setExportingKey(null)
    }
  }
  const exportPreset = async (row: (typeof exports)[number]) => {
    if (exportingKey !== null || !row.setting) return
    setExportingKey(row.key)
    setExportStatus(null)
    try {
      const [{ exportImage, filename, layerExportTarget, rasterExportBounds }, {
        fitSketchExport, formatLayerExportStem, layerExportColorOutput, readLayerExportOptions, exportPdfQualityScale,
        readSketchExportAffixMode, readSketchExportSize, selectionHasUnboundedColor, sketchExportScale,
      }, { layerExportEncoder, layerExportNamingSetting }, {
        needsCustomJpegTranscode, needsCustomPngTranscode, needsLossyWebpTranscode, transcodePngBlob,
      }] =
        await Promise.all([
          import('./export'),
          import('./export-metadata'),
          import('./layer-export-choices'),
          import('./export-transcode'),
        ])
      const encoder = layerExportEncoder(row.setting.format, true)
      const isVector = encoder === 'svg' || encoder === 'eps' || encoder === 'pdf-vector'
      const rowOptions = readLayerExportOptions(document, row.layer, row.settingIndex)
      const presetTarget = layerExportTarget(document, page, row.layer, row.settingIndex, true)
      const size = readSketchExportSize(document, row.layer, row.settingIndex)
      const bounds = rasterExportBounds(document, page, presetTarget, encoder)
      const scale = sketchExportScale(size, bounds)
      if (!Number.isFinite(scale) || scale < 0.001 || scale > 128) throw new Error('导出倍率必须在 0.001–128 之间')
      const target = isVector ? presetTarget : fitSketchExport(presetTarget, size, 64_000_000)
      const encoding = resolveDevEncoding(rowOptions.colorProfile, row.layer.id, selectionHasUnboundedColor)
      const colorOutput = layerExportColorOutput(document, row.layer.id, encoding)
      const rasterOpts = {
        jpegQuality: rowOptions.jpegQuality,
        webpLossless: rowOptions.webpLossless,
        webpQuality: rowOptions.webpQuality,
        saveForWeb: rowOptions.saveForWeb,
        interlacePng: rowOptions.interlacePng,
        progressiveJpeg: rowOptions.progressiveJpeg,
      }
      const customPng = encoder === 'png' && needsCustomPngTranscode(rasterOpts)
      const customJpeg = encoder === 'jpeg' && needsCustomJpegTranscode(rasterOpts)
      const customWebp = encoder === 'webp' && needsLossyWebpTranscode(rasterOpts)
      const renderFormat = customJpeg || customWebp ? 'png' : encoder
      const runOptions = {
        jpegQuality: encoder === 'jpeg' ? rowOptions.jpegQuality : undefined,
        svgIncludeId: encoder === 'svg' ? rowOptions.svgIncludeId : undefined,
        svgOutlineText: encoder === 'svg' ? rowOptions.svgOutlineText : undefined,
        svgSimplifyStroke: encoder === 'svg' ? rowOptions.svgSimplifyStroke : undefined,
        svgCompression: encoder === 'svg' ? rowOptions.svgCompression : undefined,
        pdfRasterScale: encoder === 'pdf-vector' ? exportPdfQualityScale(rowOptions.pdfQuality) : undefined,
      }
      const asset = await exportImage(document, page, renderFormat, scale, colorOutput, undefined, target, runOptions)
      const svgGzip = encoder === 'svg' && rowOptions.svgCompression === 'gzip'
      let blob = asset.blob
      if ((customPng || customJpeg || customWebp) && (encoder === 'png' || encoder === 'jpeg' || encoder === 'webp')) {
        const transcoded = await transcodePngBlob(asset.blob, encoder, scale, {
          ...rasterOpts,
          ...(colorOutput?.space === 'display-p3' ? { colorSpace: 'display-p3' as const } : {}),
        })
        blob = transcoded.blob
      }
      const affixMode = readSketchExportAffixMode(document, row.layer, row.settingIndex)
      const naming = layerExportNamingSetting(row.setting, size, true, encoder, affixMode)
      const ext = row.setting.format === 'jpeg' ? 'jpg' : row.setting.format === 'pdf-vector' ? 'pdf' : svgGzip ? 'svgz' : row.setting.format
      const outName = ensureExportExtension(filename(formatLayerExportStem(row.layer.name, naming, affixMode)), ext)
      const saved = await saveSingleExport(outName, blob, en ? 'en' : 'zh-CN')
      if (mounted.current) {
        if (saved.status === 'cancelled') {
          setExportStatus({ kind: 'status', text: en ? 'Export cancelled' : '已取消导出' })
        } else if (saved.status === 'ok') {
          setExportStatus({ kind: 'status', text: en ? `Exported ${saved.displayName}` : `已导出 ${saved.displayName}` })
        } else {
          setExportStatus({ kind: 'alert', text: en ? `Export failed: ${saved.message}` : `导出失败：${saved.message}` })
        }
      }
    } catch (error) {
      if (mounted.current) {
        const detail = error instanceof Error ? error.message : String(error)
        setExportStatus({ kind: 'alert', text: en ? `Export failed: ${detail}` : `导出失败：${detail}` })
      }
    } finally {
      if (mounted.current) setExportingKey(null)
    }
  }
  const exportAdHoc = async (layer: DesignNode) => {
    const key = `adhoc:${layer.id}`
    if (exportingKey !== null) return
    setExportingKey(key)
    setExportStatus(null)
    try {
      const draft = adHocDrafts[layer.id] ?? DEFAULT_DEV_ADHOC_DRAFT
      const parsedSize = parseDevAdHocSize(draft.scale)
      if (!parsedSize) throw new Error('导出倍率必须为 0.001–128 倍或有效的像素宽高')
      const [{ exportImage, filename, layerExportTarget, rasterExportBounds }, {
        fitSketchExport, formatLayerExportStem, layerExportColorOutput,
        selectionHasUnboundedColor, sketchExportScale,
      }, { layerExportEncoder, layerExportNamingSetting }] =
        await Promise.all([
          import('./export'),
          import('./export-metadata'),
          import('./layer-export-choices'),
        ])
      const figmaMode = uiMode === 'figma'
      const encoder = layerExportEncoder(draft.format, figmaMode)
      const target = layerExportTarget(document, page, layer, -1, figmaMode)
      const bounds = rasterExportBounds(document, page, target, encoder)
      const scale = sketchExportScale(parsedSize, bounds)
      if (!Number.isFinite(scale) || scale < 0.001 || scale > 128) throw new Error('导出倍率必须在 0.001–128 之间')
      const isVector = encoder === 'svg' || encoder === 'eps' || encoder === 'pdf-vector'
      const fitted = isVector ? target : fitSketchExport(target, parsedSize, 64_000_000)
      const encoding = resolveDevEncoding('DOCUMENT', layer.id, selectionHasUnboundedColor)
      const colorOutput = layerExportColorOutput(document, layer.id, encoding)
      const asset = await exportImage(document, page, encoder, scale, colorOutput, undefined, fitted)
      const setting = {
        id: key,
        format: draft.format,
        scale: parsedSize.unit === 'x' ? parsedSize.value : 0,
        suffix: draft.suffix,
      }
      const naming = layerExportNamingSetting(setting, parsedSize, figmaMode, encoder, draft.affixMode)
      const ext = draft.format === 'jpeg' ? 'jpg' : draft.format === 'pdf-vector' ? 'pdf' : draft.format
      const outName = ensureExportExtension(filename(formatLayerExportStem(layer.name, naming, draft.affixMode)), ext)
      const saved = await saveSingleExport(outName, asset.blob, en ? 'en' : 'zh-CN')
      if (mounted.current) {
        if (saved.status === 'cancelled') {
          setExportStatus({ kind: 'status', text: en ? 'Export cancelled' : '已取消导出' })
        } else if (saved.status === 'ok') {
          setExportStatus({ kind: 'status', text: en ? `Exported ${saved.displayName}` : `已导出 ${saved.displayName}` })
        } else {
          setExportStatus({ kind: 'alert', text: en ? `Export failed: ${saved.message}` : `导出失败：${saved.message}` })
        }
      }
    } catch (error) {
      if (mounted.current) {
        const detail = error instanceof Error ? error.message : String(error)
        setExportStatus({ kind: 'alert', text: en ? `Export failed: ${detail}` : `导出失败：${detail}` })
      }
    } finally {
      if (mounted.current) setExportingKey(null)
    }
  }
  const unitSelector = (
    <div className="dev-unit-bar">
      <label>
        <span>{en ? 'Units' : '单位'}</span>
        <AppSelect<DevUnit>
          ariaLabel={en ? 'Dev Mode unit' : 'Dev Mode 单位'}
          triggerTestId="dev-unit-select"
          value={devUnit}
          options={DEV_UNITS.map(unit => ({ value: unit, label: unit }))}
          onChange={unit => devUnitPreference.set(unit)}
        />
      </label>
      <label>
        <span>{en ? 'Color format' : '颜色格式'}</span>
        <AppSelect<DevColorFormat>
          ariaLabel={en ? 'Color format' : '颜色格式'}
          triggerTestId="dev-color-format"
          value={colorFormat}
          options={DEV_COLOR_FORMAT_OPTIONS.map(option => ({ value: option.value, label: option.label }))}
          onChange={format => { setColorFormat(format); writeDevColorFormat(format) }}
        />
      </label>
    </div>
  )
  const activeCodeLabel = customGeneratedLabel ?? LANG_LABELS[effectivePlatform]
  const langTitle = LANG_LABELS[effectivePlatform]
  if (!layers.length) return <div className="dev-inspector" data-ui-mode={uiMode}>
    {unitSelector}
    <p>{en ? 'Select a layer to inspect its properties.' : '选择图层以检查属性。'}</p>
    <DevAnnotationsSection key="dev-annotations" editor={editor} document={document} page={page} selection={selection} locale={locale} unit={devUnit} unitsFor={unitsFor} />
  </div>
  return <div className="dev-inspector" data-ui-mode={uiMode}>
    {unitSelector}
    {copyNotice && <p role="status" className="dev-copy-status" data-testid="dev-copy-status">{copyNotice}</p>}
    {handoff.length > 0 && <section aria-label={en ? 'Ready for dev' : '待开发'}>
      <h3>{en ? 'Ready for dev' : '待开发'}</h3>
      <label className="dev-status-toggle">
        <input type="checkbox" role="switch" data-testid="dev-status-toggle"
          ref={el => { if (el) el.indeterminate = mixed }}
          aria-label={en ? 'Toggle ready for dev status' : '切换待开发状态'}
          aria-checked={mixed ? 'mixed' : marked}
          checked={marked} disabled={locked}
          onChange={() => { setDevStatus(editor, handoff.map(layer => layer.id), marked ? null : 'ready') }} />
        <span>{mixed
          ? (en ? 'Mixed (Ready for dev)' : '混合（待开发）')
          : marked
            ? (allCompleted
              ? (en ? 'Completed' : '已完成')
              : (en ? 'Ready for dev' : '待开发'))
            : (en ? 'Mark as ready for dev' : '标为待开发')}</span>
      </label>
      <div className="dev-status-actions">
        <button
          type="button"
          data-testid="dev-status-completed"
          disabled={locked}
          aria-pressed={allCompleted}
          onClick={() => {
            setDevStatus(editor, handoff.map(layer => layer.id), allCompleted ? 'ready' : 'completed')
          }}
        >
          {allCompleted ? (en ? 'Mark ready' : '恢复待开发') : (en ? 'Mark completed' : '标为已完成')}
        </button>
        <button
          type="button"
          data-testid="dev-compare-changes"
          title={en ? 'Compare changes against saved local versions' : '与本地已保存版本对比更改'}
          onClick={() => onCompareChanges?.()}
        >
          {en ? 'Compare changes' : '对比更改'}
        </button>
      </div>
    </section>}
    {layers.map(layer => <section key={layer.id} aria-label={layer.name}>
      <h3>{layer.name}</h3>
      <BoxModel document={document} node={layer} parents={parents} locale={locale} unit={devUnit} unitsFor={unitsFor} />
      <dl>
        {(() => {
          // Rotated and scaled layers expose their effective display units,
          // matching Inspector.tsx rather than raw unscaled local numbers.
          const units = unitsFor(layer.id)
          const bounds = selectionParentBounds(document, layer.id)
          // Match the design inspector's displayed coordinate space.
          const frameDistance = uiMode === 'sketch' ? sketchFrameDistance(document, layer.id, parents) : undefined
          const positionOffset = uiMode === 'figma' ? figmaPositionOffset(document, layer.id, parents)
            : frameDistance ? { x: frameDistance.offsetX, y: frameDistance.offsetY } : { x: 0, y: 0 }
          const radii = layer.radii ?? [0, 0, 0, 0]
          const hasRadius = radii.some(r => r > 0)
          const uniformRadius = hasRadius && radii.every(r => Math.abs(r - radii[0]) <= 1e-6)
          const radiusText = hasRadius
            ? (uniformRadius
              ? formatLength(radii[0] * units.style)
              : radii.map(r => formatLength(r * units.style)).join(' / '))
            : null
          const groups: { key: string; label: string; rows: [string, string][] }[] = [
            {
              key: 'layout', label: en ? 'Layout' : '布局',
              rows: [
                ['X', formatLength((bounds.x + positionOffset.x) * units.parentX)],
                ['Y', formatLength((bounds.y + positionOffset.y) * units.parentY)],
                [en ? 'Width' : '宽度', formatLength(layer.width * units.x)],
                [en ? 'Height' : '高度', formatLength(layer.height * units.y)],
                ...(radiusText ? [[en ? 'Corner radius' : '圆角', radiusText]] as [string, string][] : []),
                ...(layer.layout && layer.layout.mode !== 'none'
                  ? [[en ? 'Gap' : '间距', formatLength(layer.layout.gap * (layer.layout.mode === 'vertical' ? units.y : units.x))]] as [string, string][] : []),
              ],
            },
            { key: 'appearance', label: en ? 'Appearance' : '外观', rows: [[en ? 'Opacity' : '不透明度', `${formatNumber(layer.opacity * 100)}%`]] },
            ...(layer.kind === 'text' ? [{
              key: 'text', label: en ? 'Text' : '文本',
              rows: [
                [en ? 'Font' : '字体', resolveDocumentFontFamily(document, layer.textStyle?.fontId)],
                [en ? 'Font size' : '字号', formatLength(layer.fontSize * units.style)],
                [en ? 'Content' : '内容', layer.text],
              ] as [string, string][],
            }] : []),
            {
              key: 'fills', label: en ? 'Fills' : '填充',
              rows: layer.fills.flatMap(fill => {
                const summary = summarizeDevPaint(fill, en, formatNumber, colorFormat, documentSpace)
                return summary ? [[en ? 'Fill' : '填充', summary] as [string, string]] : []
              }),
            },
            {
              key: 'strokes', label: en ? 'Strokes' : '描边',
              rows: layer.strokes.flatMap(st => {
                const summary = summarizeDevStroke(st, en, units.style, formatLength, formatNumber, colorFormat, documentSpace, layer.strokeWeights)
                return summary ? [[en ? 'Stroke' : '描边', summary] as [string, string]] : []
              }),
            },
            {
              key: 'effects', label: en ? 'Effects' : '效果',
              rows: layer.effects.flatMap(fx => {
                const summary = summarizeDevEffect(fx, en, units.style, formatLength, formatNumber, colorFormat, documentSpace)
                return summary ? [summary] : []
              }),
            },
            ...(layer.spatial ? [{
              key: 'spatial', label: en ? '3D Transform' : '3D 变换',
              rows: summarizeDevSpatial(layer.spatial, en, formatLength, formatNumber),
            }] : []),
            {
              key: 'tokens', label: en ? 'Variables & Styles' : '变量与样式',
              rows: devTokenRows(document, layer).flatMap(token => [
                [formatDevTokenPath(token.path, en), token.name] as [string, string],
                ...(token.web ? [['Web', token.web] as [string, string]] : []),
                ...(token.ios ? [['iOS', token.ios] as [string, string]] : []),
                ...(token.android ? [['Android', token.android] as [string, string]] : []),
              ]),
            },
          ]
          return groups.filter(group => group.rows.length > 0).map(group => <Fragment key={group.key}>
            <div className="dev-property-group-heading" data-testid={`dev-property-group-${group.key}`}>
              <span>{group.label}</span>
              <button type="button"
                aria-label={en ? `Copy ${group.label}` : `复制${group.label}`}
                title={en ? `Copy ${group.label}` : `复制${group.label}`}
                onClick={() => void copyPlain(group.rows.map(([label, value]) => `${label}: ${value}`).join('\n'), group.label)}>
                {en ? 'Copy' : '复制'}
              </button>
            </div>
            {group.rows.map(([label, value], index) => {
              const color = devValueColor(value)
              return <div key={`${label}:${index}`} className="dev-property-row" role="button" tabIndex={0}
                data-property={label}
            data-testid="dev-property-row" data-copy-value={value} data-copy-color={color}
            title={en ? `Copy ${value}` : `复制 ${value}`}
            onClick={() => void copyDevValue(value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              void copyDevValue(value)
            }}>
            <dt>{label}</dt>
            <dd>{color && <button type="button" className="dev-color-swatch" data-testid="dev-color-swatch"
              aria-label={en ? `Copy color ${color}` : `复制颜色 ${color}`}
              style={{ background: color }}
              onClick={event => { event.stopPropagation(); void copyDevValue(color) }} />}{value}</dd>
          </div>
        })}</Fragment>)
        })()}
      </dl>
      <DevComponentSources editor={editor} document={document} node={layer} parents={parents} en={en} onCopy={copyPlain} />
      <DevSharedStyles document={document} node={layer} en={en} onCopy={copyPlain} />
      <DevMotionSection document={document} page={page} selection={[layer.id]} en={en} locale={locale} onCopy={copyPlain} />
    </section>)}
    <DevAnnotationsSection key="dev-annotations" editor={editor} document={document} page={page} selection={selection} locale={locale} unit={devUnit} unitsFor={unitsFor} />
    <section aria-label={en ? 'Code' : '代码'}>
      <h3>{en ? 'Code' : '代码'}</h3>
      <div className="dev-codegen-controls">
        <AppSelect<CodeLanguage>
          ariaLabel={en ? 'Code language' : '代码语言'}
          triggerTestId="dev-code-lang"
          value={language}
          options={CODE_LANGUAGES.map(item => ({ value: item, label: LANG_LABELS[item] }))}
          onChange={chooseLanguage}
        />
        <AppSelect<DevCodeUnit>
          ariaLabel={en ? 'Unit' : '代码单位'}
          triggerTestId="dev-code-unit"
          value={codeUnit}
          options={[
            { value: 'px', label: 'px' },
            { value: 'rem', label: 'rem' },
            { value: 'pt', label: 'pt' },
            { value: 'dp', label: 'dp' },
          ]}
          onChange={setCodeUnit}
        />
        <AppSelect
          ariaLabel={en ? 'Unit scale' : '缩放倍率'}
          triggerTestId="dev-code-scale"
          value={String(unitScale)}
          options={[
            { value: '1', label: '1x' },
            { value: '2', label: '2x' },
            { value: '3', label: '3x' },
          ]}
          onChange={scale => setUnitScale(Number(scale))}
        />
        {code && <button type="button" className="dev-code-copy-btn" data-testid="dev-copy-code" onClick={async () => {
          const clipboard = desktopBridge()?.clipboard
          if (clipboard) {
            try {
              const result = await clipboard.write({ text: code })
              if (result.status === 'ok') setMessage(en ? activeCodeLabel + ' copied' : '已复制 ' + activeCodeLabel)
              else setMessage(result.status === 'cancelled' ? (en ? 'Copy cancelled' : '已取消复制') : result.message)
            } catch (error) {
              setMessage(error instanceof Error ? error.message : String(error))
            }
            return
          }
          if (!navigator.clipboard?.writeText) { setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板'); return }
          try {
            await writeClipboardPlainText(code)
            setMessage(en ? activeCodeLabel + ' copied' : '已复制 ' + activeCodeLabel)
          } catch {
            setMessage(en ? 'Clipboard unavailable' : '无法访问剪贴板')
          }
        }}>{en ? 'Copy ' + activeCodeLabel : '复制 ' + activeCodeLabel}</button>}
        {(language === 'tailwind' || language === 'react-tailwind') && (
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
            <input
              type="checkbox"
              data-testid="dev-react-component-toggle"
              checked={language === 'react-tailwind' || reactComponentWrapper}
              onChange={e => {
                setReactComponentWrapper(e.target.checked)
                if (e.target.checked) setLanguage('react-tailwind')
                else setLanguage(prev => prev === 'react-tailwind' ? 'tailwind' : prev)
              }}
            />
            {en ? 'React JSX component' : 'React JSX 组件'}
          </label>
        )}
      </div>
      {code && <>
        {devCodeCompatibilityWarnings(effectivePlatform, code).map(warning => (
          <p
            key={warning.id}
            role="note"
            data-testid="dev-code-compat-notice"
            data-min-version={warning.minVersion}
            style={{ fontSize: 11, margin: '4px 0', padding: '6px 8px', borderRadius: 6, background: 'var(--surface-warning, rgba(245, 158, 11, 0.12))', color: 'var(--text-warning, #b45309)' }}
          >
            {COMPOSE_COMPAT_NOTICE[en ? 'en' : 'zh-CN'](warning.minVersion, warning.api)}
          </p>
        ))}
        <pre data-testid="dev-generated-code" aria-label={customGeneratedLabel
          ? (en ? `Generated ${customGeneratedLabel}` : `生成的 ${customGeneratedLabel}`)
          : en ? `Generated ${activeCodeLabel}` : `生成的 ${activeCodeLabel}`}>{codeDisplay}</pre>
      </>}
      {message && <p role="status">{message}</p>}
      <details className="dev-code-handoff" data-testid="dev-code-handoff">
        <summary>{en ? 'HTML handoff & preview' : 'HTML 交付与预览'}</summary>
        <div className="dev-code-handoff-actions">
          <button type="button" data-testid="dev-generate-code" onClick={() => generateCode(true)}>
            {en ? `Generate ${langTitle}` : `生成 ${langTitle}`}
          </button>
          {language !== 'html' && (
            <button
              type="button"
              onClick={() => chooseLanguage('html')}
            >
              {en ? 'Generate HTML' : '生成 HTML'}
            </button>
          )}
          <button
            type="button"
            onClick={() => void (async () => {
              try {
                const { copyDesignHtml } = await import('./html-handoff')
                const { snippet } = await copyDesignHtml(document, { pageId: page, nodeIds: selection })
                if (language !== 'html' || codeUnit === 'pt' || codeUnit === 'dp') {
                  preserveNextMessageRef.current = true
                }
                chooseLanguage('html', true)
                setCode(snippet)
                setMessage(en ? 'HTML + CSS copied' : '已复制 HTML + CSS')
              } catch (error) {
                preserveNextMessageRef.current = false
                setMessage(error instanceof Error ? error.message : String(error))
              }
            })()}
          >
            {en ? 'Copy as HTML' : '复制为 HTML'}
          </button>
          <button
            type="button"
            onClick={() => void (async () => {
              try {
                const { exportDesignHtmlZip } = await import('./html-handoff')
                const base = layers.length === 1 ? layers[0].name : document.name
                const out = await exportDesignHtmlZip(document, base, { pageId: page, nodeIds: selection })
                setMessage(
                  out.status === 'cancelled'
                    ? (en ? 'Export cancelled' : '已取消导出')
                    : (en ? `Exported ${out.displayName ?? 'design-html.zip'}` : `已导出 ${out.displayName ?? 'design-html.zip'}`),
                )
              } catch (error) {
                setMessage(error instanceof Error ? error.message : String(error))
              }
            })()}
          >
            {en ? 'Export HTML ZIP' : '导出 HTML 包'}
          </button>
          <button
            type="button"
            onClick={() => {
              if (previewDoc) {
                setPreviewDoc(null)
                return
              }
              try {
                const result = exportDesignCode(document, { pageId: page, nodeIds: selection, maxNodes: EXPORT_LIMITS.nodes })
                setPreviewDoc(sandboxedCodePreview(result))
                setMessage('')
              } catch (error) {
                setMessage(error instanceof Error ? error.message : String(error))
              }
            }}
          >
            {previewDoc ? (en ? 'Hide preview' : '收起预览') : (en ? 'Preview HTML' : '预览 HTML')}
          </button>
          <button
            type="button"
            data-testid="dev-interactive-preview"
            aria-label="Point and edit"
            onClick={() => {
              if (interactiveSource) {
                setInteractiveSource(null)
                return
              }
              try {
                const result = exportDesignCode(document, { pageId: page, nodeIds: selection, maxNodes: EXPORT_LIMITS.nodes })
                setInteractiveSource(codePreviewSourceFromDesignCode(result))
                setMessage('')
              } catch (error) {
                setMessage(error instanceof Error ? error.message : String(error))
              }
            }}
          >
            {interactiveSource ? (en ? 'Hide Point and edit' : '收起点选即改') : (en ? 'Point and edit' : '点选即改')}
          </button>
        </div>
        <p className="muted" style={{ fontSize: 11, margin: '4px 0' }}>
          {en ? APPROXIMATE_HTML_NOTICE_EN : APPROXIMATE_HTML_NOTICE_ZH}
        </p>
      </details>
      {previewDoc && (
        <iframe
          title={en ? 'Sandboxed HTML preview' : '沙箱 HTML 预览'}
          sandbox=""
          srcDoc={previewDoc}
          style={{ width: '100%', height: 200, border: '1px solid var(--workspace-border)', borderRadius: 6, background: '#fff', marginBottom: 6 }}
        />
      )}
      {interactiveSource && (
        <InteractiveCodePreview
          editor={editor}
          initialSource={interactiveSource}
          initialName={document.name}
          locale={locale as 'zh-CN' | 'en'}
          embedded
          onClose={() => setInteractiveSource(null)}
        />
      )}
    </section>
    <section aria-label={en ? 'Assets' : '资源'} data-testid="dev-assets" className="dev-assets">
      <h3>{en ? 'Assets' : '资源'}</h3>
      {autoAssets.length > 0 ? <ul>{autoAssets.map(asset => {
        const key = `auto:${asset.nodeId}`
        return <li key={asset.id} className="dev-export-row" data-testid="dev-auto-asset"
          data-asset-node-id={asset.nodeId} data-asset-kind={asset.kind}>
          <span>{asset.kind === 'image' ? (en ? 'Image' : '图片') : (en ? 'Icon' : '图标')} · {asset.name} · {asset.format.toUpperCase()}</span>
          <button type="button" className="dev-export-btn" data-testid={`dev-auto-asset-export-${asset.nodeId}`}
            disabled={exportingKey !== null}
            aria-label={en ? `Export ${asset.name} ${asset.format.toUpperCase()}` : `导出 ${asset.name} ${asset.format.toUpperCase()}`}
            onClick={() => void exportAutoAsset(asset)}>
            {exportingKey === key ? (en ? 'Exporting…' : '导出中…') : (en ? 'Export' : '导出')}
          </button>
        </li>
      })}</ul> : <p className="muted">{en ? 'No icons or images discovered in this selection.' : '所选内容中未发现图标或图片资源。'}</p>}
    </section>
    <section aria-label={en ? 'Export' : '切图'} className="dev-export">
      <h3>{en ? 'Export' : '切图'}</h3>
      {document.colorManagement && <label className="dev-export-row">
        <span>{en ? 'Color profile' : '色彩配置'}</span>
        <AppSelect<LayerExportColorProfile>
          ariaLabel={en ? 'Export color profile' : '导出色彩配置'}
          triggerTestId="dev-export-color-profile"
          value={devExportColorProfile}
          disabled={exportingKey !== null}
          options={[
            { value: 'DOCUMENT', label: en ? 'Document default' : '与文档一致' },
            { value: 'DISPLAY_P3', label: 'Display P3' },
            { value: 'SRGB', label: 'sRGB' },
          ]}
          onChange={profile => setDevExportColorProfile(profile)}
        />
      </label>}
      {exports.length > 0 && <ul>{exports.map(row => <li key={row.key} className="dev-export-row">
        <span>{row.name} · {row.format} @{row.scale}x{row.suffix ? ' ' + row.suffix : ''}</span>
        <button
          type="button"
          className="dev-export-btn"
          data-testid={`dev-export-preset-${row.settingIndex}`}
          disabled={exportingKey !== null}
          aria-label={en ? `Export ${row.name} ${row.format} @${row.scale}x` : `导出 ${row.name} ${row.format} @${row.scale}x`}
          onClick={() => void exportPreset(row)}
        >
          {exportingKey === row.key ? (en ? 'Exporting…' : '导出中…') : (en ? 'Export' : '导出')}
        </button>
      </li>)}</ul>}
      {layers.filter(layer => !layer.exportSettings?.length).map(layer => {
        const draft = adHocDrafts[layer.id] ?? DEFAULT_DEV_ADHOC_DRAFT
        const updateDraft = (patch: Partial<DevAdHocDraft>) => setAdHocDrafts(previous => ({
          ...previous,
          [layer.id]: { ...(previous[layer.id] ?? DEFAULT_DEV_ADHOC_DRAFT), ...patch },
        }))
        const key = `adhoc:${layer.id}`
        const exportLabel = en ? 'Export as' : '导出为'
        return <div key={layer.id} className="dev-export-row dev-export-as" data-testid="dev-export-as"
          data-layer-name={layer.name}>
          <span>{exportLabel} · {layer.name}</span>
          <AppSelect<ExportSetting['format']>
            ariaLabel={en ? 'Export as format' : '导出为格式'}
            triggerTestId="dev-export-as-format"
            value={draft.format}
            disabled={exportingKey !== null}
            options={DEV_ADHOC_FORMATS}
            onChange={format => updateDraft({ format })}
          />
          <input
            type="text"
            aria-label={en ? 'Export as scale' : '导出为倍率'}
            data-testid="dev-export-as-scale"
            value={draft.scale}
            disabled={exportingKey !== null}
            onChange={event => updateDraft({ scale: event.currentTarget.value })}
          />
          <AppSelect<'suffix' | 'prefix'>
            ariaLabel={en ? 'Export as affix mode' : '导出为前后缀模式'}
            triggerTestId="dev-export-as-affix-mode"
            value={draft.affixMode}
            disabled={exportingKey !== null}
            options={[
              { value: 'suffix', label: en ? 'Suffix' : '后缀' },
              { value: 'prefix', label: en ? 'Prefix' : '前缀' },
            ]}
            onChange={affixMode => updateDraft({ affixMode })}
          />
          <input
            type="text"
            aria-label={draft.affixMode === 'prefix'
              ? (en ? 'Export as prefix' : '导出为前缀')
              : (en ? 'Export as suffix' : '导出为后缀')}
            data-testid="dev-export-as-affix"
            placeholder={draft.affixMode === 'prefix' ? (en ? 'Prefix' : '前缀') : (en ? 'Suffix' : '后缀')}
            value={draft.suffix}
            disabled={exportingKey !== null}
            onChange={event => updateDraft({ suffix: event.currentTarget.value })}
          />
          <button
            type="button"
            className="dev-export-btn"
            data-testid="dev-export-as-button"
            disabled={exportingKey !== null}
            aria-label={exportLabel}
            title={en ? `Export ${layer.name} as` : `导出 ${layer.name} 为`}
            onClick={() => void exportAdHoc(layer)}
          >
            {exportingKey === key ? (en ? 'Exporting…' : '导出中…') : exportLabel}
          </button>
        </div>
      })}
      {exportStatus && <p role={exportStatus.kind}>{exportStatus.text}</p>}
      <button type="button" onClick={() => void dispatchEditorCommand(editor, 'copy-as-png')}>{en ? 'Copy PNG' : '复制 PNG'}</button>
    </section>
    <DevCodeConnectEntry editor={editor} document={document} selection={selection} locale={locale} />
  </div>
}

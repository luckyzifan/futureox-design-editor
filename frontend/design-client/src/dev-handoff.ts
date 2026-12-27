import { EXPORT_LIMITS, exportDevCssCode as exportDesignCode } from './automation/export'
import type { DesignDocument, DesignNode } from './model'
import { allParents, type ParentMap } from './geometry'
import { propertyUnitReader, propertyUnits, type PropertyUnitReader } from './property-units'
import { convertDevLength, formatDevCssLength, type DevUnit } from './ruler-units'
import { maximumStrokeWidth } from './stroke-profile'
import { decomposeLayerMatrix } from './rotation-field'
import { stackOrder } from './layer-order'
import { sharedStyleBindingsForField, type SharedStyleField } from './shared-style-apply'

export type DevSyntax = 'css' | 'swiftui' | 'compose'

export type DevBoxModel = {
  width: number
  height: number
  padding: [number, number, number, number]
  border: number
  gap: number | null
}

export type DevTokenRow = {
  path: string
  name: string
  web?: string
  ios?: string
  android?: string
}

function effectiveStrokeWidth(node: DesignNode, stroke: DesignNode['strokes'][number]): number {
  const sides = stroke.sideWeights ?? node.strokeWeights
  return sides ? Math.max(0, ...sides) : maximumStrokeWidth(stroke)
}

export function devBoxModel(node: DesignNode, document?: DesignDocument, parents?: ParentMap, precomputedUnits?: { x: number; y: number; style: number }): DevBoxModel {
  const units = precomputedUnits ?? (document && document.nodes[node.id] ? propertyUnits(document, node.id, parents) : { x: 1, y: 1, style: 1 })
  const rawPadding = node.layout && node.layout.mode !== 'none' ? node.layout.padding : [0, 0, 0, 0] as [number, number, number, number]
  const padding: [number, number, number, number] = [
    rawPadding[0] * units.y,
    rawPadding[1] * units.x,
    rawPadding[2] * units.y,
    rawPadding[3] * units.x,
  ]
  const border = node.strokes.reduce((max, stroke) => {
    if (!stroke.visible || !stroke.paint.visible) return max
    const width = effectiveStrokeWidth(node, stroke)
    return width > 0 ? Math.max(max, width) : max
  }, 0) * units.style
  const gap = node.layout && node.layout.mode !== 'none'
    ? node.layout.gap * (node.layout.mode === 'vertical' ? units.y : units.x)
    : null
  return { width: node.width * units.x, height: node.height * units.y, padding, border, gap }
}

const SHARED_STYLE_FIELDS = new Set<string>(['fills', 'strokes', 'textStyle', 'effects', 'layoutGrids'])

export function devTokenRows(document: DesignDocument, node: DesignNode): DevTokenRow[] {
  const rows: DevTokenRow[] = []
  const seenPaths = new Set<string>()
  const variables = document.designSystem?.variables
  const styles = document.designSystem?.styles
  for (const [path, variableId] of Object.entries(node.bindings || {})) {
    const variable = variables && Object.hasOwn(variables, variableId) ? variables[variableId] : undefined
    if (!variable) continue
    seenPaths.add(path)
    rows.push({
      path,
      name: variable.name,
      web: variable.codeSyntax?.WEB,
      ios: variable.codeSyntax?.iOS,
      android: variable.codeSyntax?.ANDROID,
    })
  }
  for (const [path, styleId] of Object.entries(node.styleRefs || {})) {
    if (path === 'fills' && node.sketchLayerStyleOverridden === true) continue
    if (path === 'textStyle' && node.sketchTextStyleOverridden === true) continue
    const style = styles && Object.hasOwn(styles, styleId) ? styles[styleId] : undefined
    if (!style) continue
    rows.push({ path, name: style.name })
    const styleBindings = SHARED_STYLE_FIELDS.has(path)
      ? sharedStyleBindingsForField(path as SharedStyleField, style)
      : (style.bindings || {})
    for (const [bindingPath, variableId] of Object.entries(styleBindings)) {
      if (seenPaths.has(bindingPath)) continue
      const variable = variables && Object.hasOwn(variables, variableId) ? variables[variableId] : undefined
      if (!variable) continue
      seenPaths.add(bindingPath)
      rows.push({
        path: bindingPath,
        name: variable.name,
        web: variable.codeSyntax?.WEB,
        ios: variable.codeSyntax?.iOS,
        android: variable.codeSyntax?.ANDROID,
      })
    }
  }
  return rows
}

export function devExportRows(node: DesignNode) {
  return (node.exportSettings ?? []).map(setting => ({
    format: setting.format,
    scale: setting.scale,
    suffix: setting.suffix,
  }))
}

function num(value: number) {
  if (!Number.isFinite(value)) return '0'
  return String(Math.round(value * 1000) / 1000)
}

function layerName(name: string) {
  return name.replace(/[\r\n\u2028\u2029]/g, ' ').slice(0, 80)
}

function sourceLiteral(text: string, syntax: 'swiftui' | 'compose'): string {
  const escaped = Array.from(text).map(char => {
    if (char === '\\' || char === '"' || (syntax === 'compose' && char === '$')) return '\\' + char
    if (char === '\n') return '\\n'
    if (char === '\r') return '\\r'
    if (char === '\t') return '\\t'
    const code = char.codePointAt(0)!
    if (code >= 0x20 && code !== 0x7f && code !== 0x2028 && code !== 0x2029 && (code < 0xd800 || code > 0xdfff)) return char
    const hex = (code >= 0xd800 && code <= 0xdfff ? 0xfffd : code).toString(16)
    return syntax === 'swiftui' ? '\\u{' + hex + '}' : '\\u' + hex.padStart(4, '0')
  }).join('')
  return '"' + escaped + '"'
}

type SolidRgba = { r: number; g: number; b: number; a: number; p3: boolean }

function parseSolidAlpha(raw: string | undefined): number | undefined {
  if (raw === undefined) return 1
  const trimmed = raw.trim()
  const value = trimmed.endsWith('%') ? Number(trimmed.slice(0, -1)) / 100 : Number(trimmed)
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : undefined
}

function parseSolidHue(token: string): number {
  const lower = token.trim().toLowerCase()
  if (lower.endsWith('deg')) return Number(lower.slice(0, -3))
  if (lower.endsWith('rad')) return (Number(lower.slice(0, -3)) * 180) / Math.PI
  if (lower.endsWith('grad')) return Number(lower.slice(0, -4)) * 0.9
  if (lower.endsWith('turn')) return Number(lower.slice(0, -4)) * 360
  return Number(lower)
}

function parseSolid(color: string): SolidRgba | undefined {
  const trimmed = color.trim()
  if (trimmed.toLowerCase() === 'transparent') return { r: 0, g: 0, b: 0, a: 0, p3: false }
  const hex = /^#([0-9a-f]{3,8})$/i.exec(trimmed)
  if (hex) {
    const digits = hex[1]
    if (![3, 4, 6, 8].includes(digits.length)) return undefined
    const expand = (value: string) => parseInt(value.length === 1 ? value + value : value, 16) / 255
    const step = digits.length <= 4 ? 1 : 2
    const channels = [0, 1, 2].map(index => expand(digits.slice(index * step, index * step + step)))
    const alpha = digits.length === 4 ? expand(digits.slice(3, 4))
      : digits.length === 8 ? expand(digits.slice(6, 8)) : 1
    return { r: channels[0], g: channels[1], b: channels[2], a: alpha, p3: false }
  }
  const rgbMatch = /^rgba?\(\s*([^)]+)\)$/i.exec(trimmed)
  if (rgbMatch) {
    const [rgbPart, slashAlpha, extra] = rgbMatch[1].split('/')
    if (extra !== undefined) return undefined
    const parts = rgbPart.includes(',')
      ? (slashAlpha !== undefined ? [] : rgbPart.split(',').map(p => p.trim()))
      : rgbPart.trim().split(/\s+/).filter(Boolean)
    if (parts.length !== 3 && !(rgbPart.includes(',') && parts.length === 4)) return undefined
    const channels = parts.slice(0, 3).map(token => {
      if (!token) return Number.NaN
      return token.endsWith('%') ? Number(token.slice(0, -1)) / 100 : Number(token) / 255
    })
    const alpha = parseSolidAlpha(slashAlpha ?? parts[3])
    if (alpha === undefined || !channels.every(Number.isFinite)) return undefined
    return {
      r: Math.max(0, Math.min(1, channels[0])),
      g: Math.max(0, Math.min(1, channels[1])),
      b: Math.max(0, Math.min(1, channels[2])),
      a: alpha,
      p3: false,
    }
  }
  const hslMatch = /^hsla?\(\s*([^)]+)\)$/i.exec(trimmed)
  if (hslMatch) {
    const [hslPart, slashAlpha, extra] = hslMatch[1].split('/')
    if (extra !== undefined) return undefined
    const parts = hslPart.includes(',')
      ? (slashAlpha !== undefined ? [] : hslPart.split(',').map(p => p.trim()))
      : hslPart.trim().split(/\s+/).filter(Boolean)
    if (parts.length !== 3 && !(hslPart.includes(',') && parts.length === 4)) return undefined
    const hRaw = parseSolidHue(parts[0])
    const s = parts[1].endsWith('%') ? Number(parts[1].slice(0, -1)) / 100 : Number(parts[1])
    const l = parts[2].endsWith('%') ? Number(parts[2].slice(0, -1)) / 100 : Number(parts[2])
    const alpha = parseSolidAlpha(slashAlpha ?? parts[3])
    if (alpha === undefined || !Number.isFinite(hRaw) || !Number.isFinite(s) || !Number.isFinite(l)) return undefined
    const h = ((hRaw % 360) + 360) % 360
    const sat = Math.max(0, Math.min(1, s))
    const lit = Math.max(0, Math.min(1, l))
    const c = (1 - Math.abs(2 * lit - 1)) * sat
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
    const m = lit - c / 2
    const [r1, g1, b1] =
      h < 60 ? [c, x, 0] :
      h < 120 ? [x, c, 0] :
      h < 180 ? [0, c, x] :
      h < 240 ? [0, x, c] :
      h < 300 ? [x, 0, c] : [c, 0, x]
    return { r: r1 + m, g: g1 + m, b: b1 + m, a: alpha, p3: false }
  }
  const p3 = /^color\(\s*display-p3\s+/i.test(trimmed)
  if (!p3 && !/^color\(\s*srgb\s+/i.test(trimmed)) return undefined
  if (!trimmed.endsWith(')')) return undefined
  const body = trimmed.slice(trimmed.indexOf('(') + 1, -1).replaceAll('/', ' ').trim().split(/\s+/)
  if (body.length < 4) return undefined
  const values = body.slice(1, 4).map(token => (token.endsWith('%') ? Number(token.slice(0, -1)) / 100 : Number(token)))
  const alpha = parseSolidAlpha(body[4])
  if (alpha === undefined || !values.every(Number.isFinite)) return undefined
  return { r: values[0], g: values[1], b: values[2], a: alpha, p3 }
}

function swiftColor(color: SolidRgba, opacity = 1) {
  const alpha = Math.max(0, Math.min(1, color.a * opacity))
  const channel = (value: number) => num(value)
  return color.p3
    ? `Color(.displayP3, red: ${channel(color.r)}, green: ${channel(color.g)}, blue: ${channel(color.b)}, opacity: ${num(alpha)})`
    : `Color(red: ${channel(color.r)}, green: ${channel(color.g)}, blue: ${channel(color.b)}, opacity: ${num(alpha)})`
}

function composeColor(color: SolidRgba, opacity = 1) {
  const alpha = Math.max(0, Math.min(1, color.a * opacity))
  if (color.p3)
    return `Color(colorSpace = ColorSpaces.DisplayP3, red = ${num(color.r)}f, green = ${num(color.g)}f, blue = ${num(color.b)}f, alpha = ${num(alpha)}f)`
  const byte = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 255)
  const argb = ((byte(alpha) << 24) | (byte(color.r) << 16) | (byte(color.g) << 8) | byte(color.b)) >>> 0
  return `Color(0x${argb.toString(16).toUpperCase().padStart(8, '0')})`
}

function swiftLinearPoints(angleDeg: number): [string, string] {
  const norm = ((angleDeg % 360) + 360) % 360
  if (Math.abs(norm) < 1e-4 || Math.abs(norm - 360) < 1e-4) return ['.leading', '.trailing']
  if (Math.abs(norm - 90) < 1e-4) return ['.top', '.bottom']
  if (Math.abs(norm - 180) < 1e-4) return ['.trailing', '.leading']
  if (Math.abs(norm - 270) < 1e-4) return ['.bottom', '.top']
  if (Math.abs(norm - 45) < 1e-4) return ['.topLeading', '.bottomTrailing']
  if (Math.abs(norm - 135) < 1e-4) return ['.topTrailing', '.bottomLeading']
  if (Math.abs(norm - 225) < 1e-4) return ['.bottomTrailing', '.topLeading']
  if (Math.abs(norm - 315) < 1e-4) return ['.bottomLeading', '.topTrailing']
  const rad = (norm * Math.PI) / 180
  const dx = Math.cos(rad)
  const dy = Math.sin(rad)
  const sx = num(0.5 - dx * 0.5)
  const sy = num(0.5 - dy * 0.5)
  const ex = num(0.5 + dx * 0.5)
  const ey = num(0.5 + dy * 0.5)
  return [`UnitPoint(x: ${sx}, y: ${sy})`, `UnitPoint(x: ${ex}, y: ${ey})`]
}

function composeLinearOffsets(angleDeg: number, width: number, height: number): [string, string] {
  const norm = ((angleDeg % 360) + 360) % 360
  if (Math.abs(norm) < 1e-4 || Math.abs(norm - 360) < 1e-4) {
    return ['Offset(0f, 0f)', 'Offset(Float.POSITIVE_INFINITY, 0f)']
  }
  if (Math.abs(norm - 90) < 1e-4) {
    return ['Offset(0f, 0f)', 'Offset(0f, Float.POSITIVE_INFINITY)']
  }
  if (Math.abs(norm - 180) < 1e-4) {
    return ['Offset(Float.POSITIVE_INFINITY, 0f)', 'Offset(0f, 0f)']
  }
  if (Math.abs(norm - 270) < 1e-4) {
    return ['Offset(0f, Float.POSITIVE_INFINITY)', 'Offset(0f, 0f)']
  }
  const rad = (norm * Math.PI) / 180
  const dx = Math.cos(rad)
  const dy = Math.sin(rad)
  const w = Math.max(1, width)
  const h = Math.max(1, height)
  const sx = num((0.5 - dx * 0.5) * w)
  const sy = num((0.5 - dy * 0.5) * h)
  const ex = num((0.5 + dx * 0.5) * w)
  const ey = num((0.5 + dy * 0.5) * h)
  return [`Offset(${sx}f, ${sy}f)`, `Offset(${ex}f, ${ey}f)`]
}

function gradientStopOpacity(stop: DesignNode['fills'][number]['stops'][number]): number {
  const raw = (stop as { opacity?: unknown }).opacity
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 1
}

function paintFill(
  document: DesignDocument,
  node: DesignNode,
  syntax: 'swiftui' | 'compose',
  box: Pick<DevBoxModel, 'width' | 'height'>,
  unit: DevUnit,
): string | undefined {
  let paint: DesignNode['fills'][number] | undefined
  for (let index = node.fills.length - 1; index >= 0; index--) {
    const candidate = node.fills[index]
    if (candidate.visible && candidate.opacity > 0) { paint = candidate; break }
  }
  if (!paint) return undefined
  const color = paint.kind === 'solid' ? parseSolid(paint.color) : undefined
  if (color) return syntax === 'swiftui' ? swiftColor(color, paint.opacity) : composeColor(color, paint.opacity)
  if (['linear', 'radial', 'angular', 'diamond'].includes(paint.kind) && paint.stops.length >= 2) {
    const sorted = [...paint.stops]
      .map((stop, index) => ({ stop, index }))
      .sort((a, b) => (a.stop.offset - b.stop.offset) || (a.index - b.index))
      .map(entry => entry.stop)
    const parsedStops = sorted.map(stop => {
      const rgba = parseSolid(stop.color)
      if (!rgba) return undefined
      const location = Math.max(0, Math.min(1, Number.isFinite(stop.offset) ? stop.offset : 0))
      const effectiveOpacity = paint.opacity * gradientStopOpacity(stop)
      const formattedColor = syntax === 'swiftui'
        ? swiftColor(rgba, effectiveOpacity)
        : composeColor(rgba, effectiveOpacity)
      return { location, formattedColor }
    })
    if (parsedStops.every((entry): entry is { location: number; formattedColor: string } => !!entry)) {
      if (syntax === 'compose') {
        const stopPairs = parsedStops.map(entry => `${num(entry.location)}f to ${entry.formattedColor}`).join(', ')
        if (paint.kind === 'linear') {
          const [start, end] = composeLinearOffsets(
            Number.isFinite(paint.angle) ? paint.angle : 0,
            convertDevLength(box.width, unit),
            convertDevLength(box.height, unit),
          )
          return `Brush.linearGradient(colorStops = arrayOf(${stopPairs}), start = ${start}, end = ${end})`
        }
        const fn = paint.kind === 'radial' || paint.kind === 'diamond' ? 'radialGradient' : 'sweepGradient'
        return `Brush.${fn}(colorStops = arrayOf(${stopPairs}))`
      }
      const swiftStops = parsedStops
        .map(entry => `Gradient.Stop(color: ${entry.formattedColor}, location: ${num(entry.location)})`)
        .join(', ')
      if (paint.kind === 'radial' || paint.kind === 'diamond') {
        const endRadius = num(convertDevLength(Math.max(box.width, box.height) / 2, unit))
        return `RadialGradient(stops: [${swiftStops}], center: .center, startRadius: 0, endRadius: ${endRadius})`
      }
      if (paint.kind === 'angular') {
        return `AngularGradient(stops: [${swiftStops}], center: .center)`
      }
      const [startPoint, endPoint] = swiftLinearPoints(Number.isFinite(paint.angle) ? paint.angle : 0)
      return `LinearGradient(stops: [${swiftStops}], startPoint: ${startPoint}, endPoint: ${endPoint})`
    }
  }
  return undefined
}

function topVisibleStroke(node: DesignNode): DesignNode['strokes'][number] | undefined {
  for (let index = node.strokes.length - 1; index >= 0; index--) {
    const item = node.strokes[index]
    if (item.visible && item.paint.visible && item.paint.opacity > 0 && effectiveStrokeWidth(node, item) > 0) {
      return item
    }
  }
  return undefined
}

function nonUniformSideWeights(
  node: DesignNode,
  stroke: DesignNode['strokes'][number],
): [number, number, number, number] | undefined {
  const weights = stroke.sideWeights ?? node.strokeWeights
  if (!weights || !weights.some(w => w > 0)) return undefined
  if (weights.every(w => Math.abs(w - weights[0]) <= 1e-6)) return undefined
  return weights
}

function formatGridTrackSummary(
  tracks: NonNullable<NonNullable<DesignNode['layout']>['gridColumns']>,
  unit: DevUnit,
): string {
  return tracks.map(track => {
    if (track.mode === 'fixed') return `${num(convertDevLength(track.value, unit))}${unit}`
    if (track.mode === 'flex') return `${num(track.value)}fr`
    return 'auto'
  }).join(' ')
}

function cornerRadii(node: DesignNode, units: { style: number }): [number, number, number, number] {
  return node.radii.map(radius => Math.max(0, radius * units.style)) as [number, number, number, number]
}

function swiftShape(node: DesignNode, radii: [number, number, number, number], unit: DevUnit): string {
  const convert = (px: number) => num(convertDevLength(px, unit))
  if (node.kind === 'ellipse') return 'Ellipse()'
  if (radii.every(radius => radius === 0)) return 'Rectangle()'
  if (radii.every(radius => Math.abs(radius - radii[0]) < 1e-9))
    return `RoundedRectangle(cornerRadius: ${convert(radii[0])}, style: .continuous)`
  return `UnevenRoundedRectangle(topLeadingRadius: ${convert(radii[0])}, bottomLeadingRadius: ${convert(radii[3])}, bottomTrailingRadius: ${convert(radii[2])}, topTrailingRadius: ${convert(radii[1])})`
}

const COMPOSE_OVAL_SHAPE = 'GenericShape { size, _ -> addOval(Rect(Offset.Zero, size)) }'

function swiftFontWeight(weight: number): string {
  if (weight <= 150) return '.ultraLight'
  if (weight <= 250) return '.thin'
  if (weight <= 350) return '.light'
  if (weight <= 450) return '.regular'
  if (weight <= 550) return '.medium'
  if (weight <= 650) return '.semibold'
  if (weight <= 750) return '.bold'
  if (weight <= 850) return '.heavy'
  return '.black'
}

function isItalicText(node: DesignNode): boolean {
  if (node.textRuns?.length) return node.textRuns.every(run => run.italic ?? node.textStyle?.italic)
  return Boolean(node.textStyle?.italic)
}

function composeShape(node: DesignNode, radii: [number, number, number, number], unit: DevUnit, width = node.width, height = node.height): string {
  if (node.kind === 'ellipse') {
    return Math.abs(width - height) <= 1e-3 ? 'CircleShape' : COMPOSE_OVAL_SHAPE
  }
  if (radii.every(radius => radius === 0)) return 'RectangleShape'
  const convert = (px: number) => num(convertDevLength(px, unit))
  return `RoundedCornerShape(topStart = ${convert(radii[0])}.dp, topEnd = ${convert(radii[1])}.dp, bottomEnd = ${convert(radii[2])}.dp, bottomStart = ${convert(radii[3])}.dp)`
}

function readDevUnits(document: DesignDocument, node: DesignNode, parents?: ParentMap, unitsFor?: PropertyUnitReader) {
  if (!document.nodes[node.id]) return { x: 1, y: 1, style: 1 }
  return unitsFor ? unitsFor(node.id) : propertyUnits(document, node.id, parents)
}

function transformOf(node: DesignNode) {
  const { rotation, flipH, flipV } = decomposeLayerMatrix(node.transform)
  return {
    rotation: Number.isFinite(rotation) && Math.abs(rotation) > 1e-6 ? Math.round(rotation * 1000) / 1000 : 0,
    flipH,
    flipV,
  }
}

function tokenComments(document: DesignDocument, node: DesignNode, syntax: 'swiftui' | 'compose') {
  return devTokenRows(document, node).flatMap(row => {
    const value = syntax === 'swiftui' ? row.ios : row.android
    return value ? [`// ${layerName(row.name)}: ${layerName(value)}`] : []
  })
}

function swiftChildren(document: DesignDocument, node: DesignNode, unit: DevUnit, parents?: ParentMap, depth = 0, unitsFor?: PropertyUnitReader): { lines: string[]; absolute: DesignNode[] } {
  const children = node.children.flatMap(id => document.nodes[id] && document.nodes[id].visible ? [document.nodes[id]] : [])
  if (!children.length) return { lines: [], absolute: [] }
  const layout = node.layout
  const hasAutoLayout = !!layout && layout.mode !== 'none'
  const reverseFlow = Boolean(hasAutoLayout && layout && stackOrder(layout) === 'first-on-top')
  const rawFlowChildren = hasAutoLayout ? children.filter(child => !child.sizing?.absolute) : children
  const flowChildren = reverseFlow ? [...rawFlowChildren].reverse() : rawFlowChildren
  const absolute = hasAutoLayout ? children.filter(child => !!child.sizing?.absolute) : []
  const flow = layout && (layout.mode === 'horizontal' || layout.mode === 'vertical')
  const gap = layout && flow ? convertDevLength(layout.gap, unit) : 0
  const lines: string[] = []
  if (layout?.mode === 'grid') {
    const colGap = convertDevLength(layout.gap, unit)
    const rowGap = convertDevLength(layout.lineGap ?? layout.gap, unit)
    const cols = Math.max(1, layout.gridColumns?.length || layout.columns || 1)
    const hasSpans = flowChildren.some(child => (child.sizing?.columnSpan ?? 1) > 1 || (child.sizing?.rowSpan ?? 1) > 1)
    if (layout.gridRows?.length) {
      lines.push(`// Grid rows: ${formatGridTrackSummary(layout.gridRows, unit)}`)
    }
    if (hasSpans) {
      if (layout.gridColumns?.length) {
        lines.push(`// Grid columns: ${formatGridTrackSummary(layout.gridColumns, unit)}`)
      }
      lines.push(`Grid(horizontalSpacing: ${num(colGap)}, verticalSpacing: ${num(rowGap)}) {`)
      let rowBuf: DesignNode[] = []
      let colAcc = 0
      const flushRow = () => {
        if (!rowBuf.length) return
        lines.push('    GridRow {')
        for (const child of rowBuf) {
          const nested = swiftSnippet(document, child, unit, parents, depth + 1, unitsFor).split('\n')
          const span = Math.max(1, Math.round(child.sizing?.columnSpan ?? 1))
          if (span > 1) nested.push(`    .gridCellColumns(${span})`)
          lines.push(...nested.map(line => '        ' + line))
        }
        lines.push('    }')
        rowBuf = []
        colAcc = 0
      }
      for (const child of flowChildren) {
        const span = Math.max(1, Math.round(child.sizing?.columnSpan ?? 1))
        if (colAcc > 0 && colAcc + span > cols) flushRow()
        rowBuf.push(child)
        colAcc += span
        if (colAcc >= cols) flushRow()
      }
      flushRow()
      lines.push('}')
    } else {
      const colSpecs = layout.gridColumns?.length
        ? layout.gridColumns.map(track => {
            if (track.mode === 'fixed') {
              return `GridItem(.fixed(${num(convertDevLength(track.value, unit))}), spacing: ${num(colGap)})`
            }
            if (track.mode === 'flex' && (track.min !== undefined || track.max !== undefined)) {
              const args: string[] = []
              if (track.min !== undefined) args.push(`minimum: ${num(convertDevLength(track.min, unit))}`)
              if (track.max !== undefined) args.push(`maximum: ${num(convertDevLength(track.max, unit))}`)
              return `GridItem(.flexible(${args.join(', ')}), spacing: ${num(colGap)})`
            }
            return `GridItem(.flexible(), spacing: ${num(colGap)})`
          })
        : Array.from({ length: cols }, () => `GridItem(.flexible(), spacing: ${num(colGap)})`)
      lines.push(`LazyVGrid(columns: [${colSpecs.join(', ')}], spacing: ${num(rowGap)}) {`)
      for (const child of flowChildren) {
        lines.push(...swiftSnippet(document, child, unit, parents, depth + 1, unitsFor).split('\n').map(line => '    ' + line))
      }
      lines.push('}')
    }
  } else if (flow && layout) {
    const horizontal = layout.mode === 'horizontal'
    const stack = horizontal ? 'HStack' : 'VStack'
    const align = layout.align === 'center' ? '.center'
      : layout.align === 'end' ? (horizontal ? '.bottom' : '.trailing')
        : (horizontal ? '.top' : '.leading')
    if (layout.wrap) lines.push('// Wrap requires a custom SwiftUI Layout; this stack is a non-wrapping approximation.')
    lines.push(`${stack}(alignment: ${align}, spacing: ${num(gap)}) {`)
    for (const child of flowChildren) lines.push(...swiftSnippet(document, child, unit, parents, depth + 1, unitsFor).split('\n').map(line => '    ' + line))
    lines.push('}')
  } else {
    lines.push('ZStack(alignment: .topLeading) {')
    for (const child of children) {
      const nested = swiftSnippet(document, child, unit, parents, depth + 1, unitsFor).split('\n')
      const last = nested.length - 1
      const offsetX = num(convertDevLength(child.transform[4], unit))
      const offsetY = num(convertDevLength(child.transform[5], unit))
      nested[last] = `${nested[last]}.offset(x: ${offsetX}, y: ${offsetY})`
      lines.push(...nested.map(line => '    ' + line))
    }
    lines.push('}')
  }
  return { lines, absolute }
}

function swiftSnippet(document: DesignDocument, node: DesignNode, unit: DevUnit = 'px', parents?: ParentMap, depth = 0, unitsFor?: PropertyUnitReader) {
  const lines = [`// ${layerName(node.name)}`]
  const units = readDevUnits(document, node, parents, unitsFor)
  const convert = (px: number) => convertDevLength(px, unit)
  const box = devBoxModel(node, document, parents, units)
  const radii = cornerRadii(node, units)
  const shape = swiftShape(node, radii, unit)
  const fill = paintFill(document, node, 'swiftui', box, unit)
  const { lines: children, absolute } = swiftChildren(document, node, unit, parents, depth, unitsFor)
  const container = children.length > 0
  const paddingLine = box.padding.some(value => value > 0)
    ? `    .padding(EdgeInsets(top: ${num(convert(box.padding[0]))}, leading: ${num(convert(box.padding[3]))}, bottom: ${num(convert(box.padding[2]))}, trailing: ${num(convert(box.padding[1]))}))`
    : null
  const frameLine = `    .frame(width: ${num(convert(box.width))}, height: ${num(convert(box.height))})`
  if (node.kind === 'text') {
    const body = sourceLiteral(node.text, 'swiftui')
    lines.push(`Text(verbatim: ${body})`, `    .font(.system(size: ${num(convert(node.fontSize * units.style))}))`)
    if (fill) lines.push(`    .foregroundStyle(${fill})`)
    if (node.textStyle?.weight !== undefined && node.textStyle.weight !== 400) lines.push(`    .fontWeight(${swiftFontWeight(node.textStyle.weight)})`)
    if (isItalicText(node)) lines.push('    .italic()')
    if (node.textStyle?.letterSpacing) lines.push(`    .tracking(${num(convert(node.textStyle.letterSpacing * units.style))})`)
    if (node.textStyle?.align === 'center') lines.push('    .multilineTextAlignment(.center)')
    else if (node.textStyle?.align === 'end') lines.push('    .multilineTextAlignment(.trailing)')
    const maxLines = node.textStyle?.maxLines
    if (typeof maxLines === 'number' && Number.isSafeInteger(maxLines) && maxLines >= 1 && maxLines < Number.MAX_SAFE_INTEGER) {
      lines.push(`    .lineLimit(${maxLines})`)
    }
    if (paddingLine) lines.push(paddingLine)
    lines.push(frameLine)
  } else if (container) {
    lines.push(...children)
    if (paddingLine) lines.push(paddingLine)
    lines.push(frameLine)
    if (fill) lines.push(`    .background(${shape}.fill(${fill}))`)
    if (absolute.length > 0) {
      lines.push('    .overlay(alignment: .topLeading) {')
      if (absolute.length > 1) lines.push('        ZStack(alignment: .topLeading) {')
      const indent = absolute.length > 1 ? '            ' : '        '
      for (const child of absolute) {
        const nested = swiftSnippet(document, child, unit, parents, depth + 1, unitsFor).split('\n')
        const offsetX = convert(child.transform[4] * units.x)
        const offsetY = convert(child.transform[5] * units.y)
        if (offsetX !== 0 || offsetY !== 0) {
          nested.push(`    .offset(x: ${num(offsetX)}, y: ${num(offsetY)})`)
        }
        lines.push(...nested.map(line => indent + line))
      }
      if (absolute.length > 1) lines.push('        }')
      lines.push('    }')
    }
  } else {
    lines.push(`    ${shape}`)
    if (fill) lines.push(`    .fill(${fill})`)
    if (paddingLine) lines.push(paddingLine)
    lines.push(frameLine)
  }
  const stroke = topVisibleStroke(node)
  if (stroke) {
    const rgba = stroke.paint.kind === 'solid' ? parseSolid(stroke.paint.color) : undefined
    if (node.kind === 'text') {
      const strokeWidth = num(convert(effectiveStrokeWidth(node, stroke) * units.style))
      const paintDesc = rgba ? swiftColor(rgba, stroke.paint.opacity) : `${stroke.paint.kind} paint`
      lines.push(`    // Text stroke (${strokeWidth}, ${paintDesc}): SwiftUI Text has no direct glyph-outline modifier; box border omitted.`)
    } else if (rgba) {
      const strokeColor = swiftColor(rgba, stroke.paint.opacity)
      const sideWeights = nonUniformSideWeights(node, stroke)
      if (sideWeights) {
        const edges: [string, number, 'height' | 'width'][] = [
          ['.top', sideWeights[0], 'height'],
          ['.trailing', sideWeights[1], 'width'],
          ['.bottom', sideWeights[2], 'height'],
          ['.leading', sideWeights[3], 'width'],
        ]
        for (const [alignment, weight, axis] of edges) {
          if (!(weight > 0)) continue
          const thickness = num(convert(weight * units.style))
          lines.push(
            `    .overlay(alignment: ${alignment}) {`,
            `        Rectangle().fill(${strokeColor}).frame(${axis}: ${thickness})`,
            '    }',
          )
        }
      } else {
        lines.push(`    .overlay(${shape}.stroke(${strokeColor}, lineWidth: ${num(convert(effectiveStrokeWidth(node, stroke) * units.style))}))`)
      }
    }
  }
  const shadow = node.effects.find(effect => effect.visible && effect.kind === 'shadow')
  if (shadow) {
    const rgba = parseSolid(shadow.color)
    if (rgba) lines.push(`    .shadow(color: ${swiftColor(rgba, shadow.opacity)}, radius: ${num(convert(shadow.radius * units.style))}, x: ${num(convert(shadow.x * units.x))}, y: ${num(convert(shadow.y * units.y))})`)
  }
  const blur = node.effects.find(effect => effect.visible && (effect.kind === 'blur' || effect.kind === 'gaussian-blur'))
  if (blur) lines.push(`    .blur(radius: ${num(convert(blur.radius * units.style))})`)
  if (node.opacity < 1) lines.push(`    .opacity(${num(node.opacity)})`)
  const transform = transformOf(node)
  if (transform.rotation) lines.push(`    .rotationEffect(.degrees(${num(transform.rotation)}))`)
  if (transform.flipH || transform.flipV) {
    lines.push(`    .scaleEffect(x: ${transform.flipH ? -1 : 1}, y: ${transform.flipV ? -1 : 1})`)
  }
  lines.push(...tokenComments(document, node, 'swiftui'))
  return lines.join('\n')
}

/** Compose separates in-line item spacing from arrangement of the wrapped lines. */
function composeWrapArrangement(alignment: string, gap: number, horizontal: boolean): string {
  if (alignment === 'space-between') return 'Arrangement.SpaceBetween'
  if (alignment === 'space-around') return 'Arrangement.SpaceAround'
  if (alignment === 'space-evenly') return 'Arrangement.SpaceEvenly'
  const suffix = alignment === 'center' || alignment === 'unsafe-center'
    ? horizontal ? ', Alignment.CenterHorizontally' : ', Alignment.CenterVertically'
    : alignment === 'end' || alignment === 'unsafe-end'
      ? horizontal ? ', Alignment.End' : ', Alignment.Bottom'
      : ''
  return `Arrangement.spacedBy(${num(gap)}.dp${suffix})`
}

function composeChildren(
  document: DesignDocument,
  node: DesignNode,
  unit: DevUnit,
  parents?: ParentMap,
  depth = 0,
  unitsFor?: PropertyUnitReader,
  innerPaddingModifier?: string,
): { lines: string[]; hasAbsoluteOverlay: boolean } {
  const children = node.children.flatMap(id => document.nodes[id] && document.nodes[id].visible ? [document.nodes[id]] : [])
  if (!children.length) return { lines: [], hasAbsoluteOverlay: false }
  const layout = node.layout
  const hasAutoLayout = !!layout && layout.mode !== 'none'
  const reverseFlow = Boolean(hasAutoLayout && layout && stackOrder(layout) === 'first-on-top')
  const rawFlowChildren = hasAutoLayout ? children.filter(child => !child.sizing?.absolute) : children
  const flowChildren = reverseFlow ? [...rawFlowChildren].reverse() : rawFlowChildren
  const absoluteChildren = hasAutoLayout ? children.filter(child => !!child.sizing?.absolute) : []
  const hasAbsoluteOverlay = absoluteChildren.length > 0
  const flow = layout && (layout.mode === 'horizontal' || layout.mode === 'vertical')
  const gap = layout && flow ? convertDevLength(layout.gap, unit) : 0
  const flowModifierArg = hasAbsoluteOverlay && innerPaddingModifier
    ? `modifier = Modifier.fillMaxSize()${innerPaddingModifier}`
    : hasAbsoluteOverlay
      ? 'modifier = Modifier.fillMaxSize()'
      : undefined
  const lines: string[] = []
  if (layout?.mode === 'grid') {
    const cols = Math.max(1, layout.gridColumns?.length || layout.columns || 1)
    const hGap = convertDevLength(layout.gap, unit)
    const vGap = convertDevLength(layout.lineGap ?? layout.gap, unit)
    const trackNotes: string[] = []
    if (layout.gridColumns?.length) trackNotes.push(`cols: ${formatGridTrackSummary(layout.gridColumns, unit)}`)
    if (layout.gridRows?.length) trackNotes.push(`rows: ${formatGridTrackSummary(layout.gridRows, unit)}`)
    lines.push(`// Grid layout (${cols} columns${trackNotes.length ? `; ${trackNotes.join(', ')}` : ''})`)
    lines.push(
      'LazyVerticalGrid(',
      `    columns = GridCells.Fixed(${cols}),`,
      `    horizontalArrangement = Arrangement.spacedBy(${num(hGap)}.dp),`,
      `    verticalArrangement = Arrangement.spacedBy(${num(vGap)}.dp),`,
      ...(flowModifierArg ? [`    ${flowModifierArg},`] : []),
      ') {',
    )
    for (const child of flowChildren) {
      const span = Math.max(1, Math.round(child.sizing?.columnSpan ?? 1))
      lines.push(span > 1 ? `    item(span = { GridItemSpan(${span}) }) {` : '    item {')
      const nested = composeSnippet(document, child, unit, parents, depth + 1, unitsFor).split('\n')
      lines.push(...nested.map(line => '        ' + line))
      lines.push('    }')
    }
    lines.push('}')
  } else if (flow && layout) {
    const horizontal = layout.mode === 'horizontal'
    if (layout.wrap) {
      const linesAlign = layout.alignContent ?? layout.sketchWrapAlignment ?? layout.align
      const crossGap = convertDevLength(layout.lineGap, unit)
      const main = composeWrapArrangement(layout.justify, gap, horizontal)
      const cross = composeWrapArrangement(linesAlign, crossGap, !horizontal)
      const center = layout.align === 'center' || layout.align === 'unsafe-center'
      const end = layout.align === 'end' || layout.align === 'unsafe-end'
      const align = horizontal
        ? center ? 'Alignment.CenterVertically' : end ? 'Alignment.Bottom' : 'Alignment.Top'
        : center ? 'Alignment.CenterHorizontally' : end ? 'Alignment.End' : 'Alignment.Start'
      if (layout.reverseFlow || layout.align === 'baseline' || layout.align === 'stretch' ||
          children.some(child => child.sizing?.absolute || child.sizing?.alignSelf || (child.sizing?.width ?? 'fixed') !== 'fixed' || (child.sizing?.height ?? 'fixed') !== 'fixed')) {
        lines.push('// Review responsive sizing, absolute, reverse flow and baseline/stretch alignment in this Compose approximation.')
      }
      const arrangement = horizontal
        ? `horizontalArrangement = ${main}, verticalArrangement = ${cross}, itemVerticalAlignment = ${align}`
        : `verticalArrangement = ${main}, horizontalArrangement = ${cross}, itemHorizontalAlignment = ${align}`
      const wrapModifier = hasAbsoluteOverlay && innerPaddingModifier
        ? `Modifier.fillMaxSize()${innerPaddingModifier}`
        : 'Modifier.fillMaxSize()'
      lines.push(`${horizontal ? 'FlowRow' : 'FlowColumn'}(modifier = ${wrapModifier}, ${arrangement}) {`)
    } else {
      const main = composeWrapArrangement(layout.justify, gap, horizontal)
      const center = layout.align === 'center' || layout.align === 'unsafe-center'
      const end = layout.align === 'end' || layout.align === 'unsafe-end'
      const modPrefix = flowModifierArg ? `${flowModifierArg}, ` : ''
      if (horizontal) {
        const alignArg = center ? ', verticalAlignment = Alignment.CenterVertically'
          : end ? ', verticalAlignment = Alignment.Bottom' : ''
        lines.push(`Row(${modPrefix}horizontalArrangement = ${main}${alignArg}) {`)
      } else {
        const alignArg = center ? ', horizontalAlignment = Alignment.CenterHorizontally'
          : end ? ', horizontalAlignment = Alignment.End' : ''
        lines.push(`Column(${modPrefix}verticalArrangement = ${main}${alignArg}) {`)
      }
    }
    for (const child of flowChildren) {
      const nested = composeSnippet(document, child, unit, parents, depth + 1, unitsFor).split('\n')
      lines.push(...nested.map(line => '    ' + line))
    }
    lines.push('}')
  } else {
    lines.push('Box {')
    for (const child of children) {
      const nested = composeSnippet(document, child, unit, parents, depth + 1, unitsFor, {
        x: convertDevLength(child.transform[4], unit),
        y: convertDevLength(child.transform[5], unit),
      }).split('\n')
      lines.push(...nested.map(line => '    ' + line))
    }
    lines.push('}')
  }
  if (hasAbsoluteOverlay) {
    for (const child of absoluteChildren) {
      const nested = composeSnippet(document, child, unit, parents, depth + 1, unitsFor, {
        x: convertDevLength(child.transform[4], unit),
        y: convertDevLength(child.transform[5], unit),
      }).split('\n')
      lines.push(...nested)
    }
  }
  return { lines, hasAbsoluteOverlay }
}

function composeSnippet(document: DesignDocument, node: DesignNode, unit: DevUnit = 'px', parents?: ParentMap, depth = 0, unitsFor?: PropertyUnitReader, offset?: { x: number; y: number }) {
  const units = readDevUnits(document, node, parents, unitsFor)
  const convert = (px: number) => convertDevLength(px, unit)
  const box = devBoxModel(node, document, parents, units)
  const shape = composeShape(node, cornerRadii(node, units), unit, box.width, box.height)
  const fill = paintFill(document, node, 'compose', box, unit)
  const rawPadding = box.padding.some(value => value > 0)
    ? `.padding(start = ${num(convert(box.padding[3]))}.dp, top = ${num(convert(box.padding[0]))}.dp, end = ${num(convert(box.padding[1]))}.dp, bottom = ${num(convert(box.padding[2]))}.dp)`
    : ''
  const { lines: children, hasAbsoluteOverlay } = composeChildren(document, node, unit, parents, depth, unitsFor, rawPadding || undefined)
  const container = children.length > 0
  const padding = rawPadding && !hasAbsoluteOverlay ? `\n    ${rawPadding}` : ''
  const modifiers: string[] = [`size(${num(convert(box.width))}.dp, ${num(convert(box.height))}.dp)`]
  if (offset && (offset.x !== 0 || offset.y !== 0)) {
    modifiers.push(`offset(x = ${num(offset.x)}.dp, y = ${num(offset.y)}.dp)`)
  }
  if (node.kind !== 'text' && fill) {
    const background = fill.startsWith('Brush.') ? `background(${fill}, ${shape})` : `background(${fill}${shape === 'RectangleShape' ? '' : `, ${shape}`})`
    modifiers.push(background)
  }
  const stroke = topVisibleStroke(node)
  const strokeRgba = stroke && stroke.paint.kind === 'solid' ? parseSolid(stroke.paint.color) : undefined
  let textStrokeNote = ''
  if (stroke) {
    if (node.kind === 'text') {
      const strokeWidth = num(convert(effectiveStrokeWidth(node, stroke) * units.style))
      const paintDesc = strokeRgba ? composeColor(strokeRgba, stroke.paint.opacity) : `${stroke.paint.kind} paint`
      textStrokeNote = `\n// Text stroke (${strokeWidth}.dp, ${paintDesc}): use TextStyle(drawStyle = Stroke(...)) for glyph outlines; box border omitted.`
    } else if (strokeRgba) {
      const strokeExpr = composeColor(strokeRgba, stroke.paint.opacity)
      const sideWeights = nonUniformSideWeights(node, stroke)
      if (sideWeights) {
        const edges: [number, string, string][] = [
          [sideWeights[0], 'Offset(0f, 0f)', 'Offset(size.width, 0f)'],
          [sideWeights[1], 'Offset(size.width, 0f)', 'Offset(size.width, size.height)'],
          [sideWeights[2], 'Offset(0f, size.height)', 'Offset(size.width, size.height)'],
          [sideWeights[3], 'Offset(0f, 0f)', 'Offset(0f, size.height)'],
        ]
        const drawLines = edges
          .filter(([weight]) => weight > 0)
          .map(([weight, start, end]) =>
            `            drawLine(color = ${strokeExpr}, start = ${start}, end = ${end}, strokeWidth = ${num(convert(weight * units.style))}.dp.toPx())`)
        if (drawLines.length) modifiers.push(`drawBehind {\n${drawLines.join('\n')}\n        }`)
      } else {
        modifiers.push(`border(${num(convert(effectiveStrokeWidth(node, stroke) * units.style))}.dp, ${strokeExpr}, ${shape})`)
      }
    }
  }
  const shadow = node.effects.find(effect => effect.visible && effect.kind === 'shadow')
  if (shadow && parseSolid(shadow.color))
    modifiers.push(`shadow(elevation = ${num(convert(shadow.radius * units.style))}.dp, shape = ${shape})`)
  const blur = node.effects.find(effect => effect.visible && (effect.kind === 'blur' || effect.kind === 'gaussian-blur'))
  if (blur) modifiers.push(`blur(${num(convert(blur.radius * units.style))}.dp)`)
  if (node.opacity < 1) modifiers.push(`alpha(${num(node.opacity)}f)`)
  const transform = transformOf(node)
  if (transform.rotation) modifiers.push(`rotate(${num(transform.rotation)}f)`)
  if (transform.flipH || transform.flipV) {
    modifiers.push(`scale(scaleX = ${transform.flipH ? -1 : 1}f, scaleY = ${transform.flipV ? -1 : 1}f)`)
  }
  const note = tokenComments(document, node, 'compose').map(line => `\n${line}`).join('')
  if (node.kind === 'text') {
    const body = sourceLiteral(node.text, 'compose')
    const fillArg = fill
      ? (fill.startsWith('Brush.') ? `style = TextStyle(brush = ${fill})` : `color = ${fill}`)
      : ''
    const style = [
      node.textStyle?.weight ? `fontWeight = FontWeight(${Math.round(node.textStyle.weight)})` : '',
      isItalicText(node) ? 'fontStyle = FontStyle.Italic' : '',
      node.textStyle?.letterSpacing ? `letterSpacing = ${num(convert(node.textStyle.letterSpacing * units.style))}.sp` : '',
      node.textStyle?.align === 'center' ? 'textAlign = TextAlign.Center' : node.textStyle?.align === 'end' ? 'textAlign = TextAlign.End' : '',
      typeof node.textStyle?.maxLines === 'number' && Number.isSafeInteger(node.textStyle.maxLines) && node.textStyle.maxLines >= 1 && node.textStyle.maxLines < Number.MAX_SAFE_INTEGER ? `maxLines = ${node.textStyle.maxLines}` : '',
      fillArg,
    ].filter(Boolean)
    return `// ${layerName(node.name)}${note}${textStrokeNote}\nText(\n    text = ${body},\n    fontSize = ${num(convert(node.fontSize * units.style))}.sp${style.length ? `,\n    ${style.join(',\n    ')}` : ''},\n    modifier = Modifier\n        .${modifiers.join('\n        .')}${padding}\n)`
  }
  const modifier = `modifier = Modifier\n        .${modifiers.join('\n        .')}${padding}`
  return container
    ? `// ${layerName(node.name)}${note}\nBox(\n    ${modifier}\n) {\n${children.join('\n')}\n}`
    : `// ${layerName(node.name)}${note}\nBox(\n    ${modifier}\n) {\n}`
}

const SCALED_DEV_NODE_FACTORS = new WeakMap<DesignNode, { sx: number; sy: number; ss: number }>()

export function ancestorScaleFactorsForNode(node: DesignNode): { sx: number; sy: number; ss: number } {
  return SCALED_DEV_NODE_FACTORS.get(node) ?? { sx: 1, sy: 1, ss: 1 }
}

function scaleNodeForStandaloneCss(node: DesignNode, scaleX: number, scaleY: number, scaleStyle: number): DesignNode {
  if (Math.abs(scaleX - 1) <= 1e-9 && Math.abs(scaleY - 1) <= 1e-9 && Math.abs(scaleStyle - 1) <= 1e-9) return node
  const next: DesignNode = {
    ...node,
    width: node.width * scaleX,
    height: node.height * scaleY,
    fontSize: node.fontSize * scaleStyle,
    radii: node.radii.map(r => r * scaleStyle) as DesignNode['radii'],
    ...(node.cornerRadius !== undefined ? { cornerRadius: node.cornerRadius * scaleStyle } : {}),
    strokes: node.strokes.map(s => ({
      ...s,
      width: s.width * scaleStyle,
      ...(s.sideWeights ? { sideWeights: s.sideWeights.map(w => w * scaleStyle) as NonNullable<typeof s.sideWeights> } : {}),
      ...(s.widthProfile?.length ? { widthProfile: s.widthProfile.map(stop => ({ ...stop, left: stop.left * scaleStyle, right: stop.right * scaleStyle })) } : {}),
    })),
    ...(node.effects.length
      ? {
          effects: node.effects.map(effect => ({
            ...effect,
            x: effect.x * scaleX,
            y: effect.y * scaleY,
            radius: effect.radius * scaleStyle,
            spread: effect.spread * scaleStyle,
          })),
        }
      : {}),
  }
  if (node.sizing) {
    next.sizing = {
      ...node.sizing,
      minWidth: node.sizing.minWidth * scaleX,
      maxWidth: node.sizing.maxWidth > 0 && node.sizing.maxWidth < 1e6 ? node.sizing.maxWidth * scaleX : node.sizing.maxWidth,
      minHeight: node.sizing.minHeight * scaleY,
      maxHeight: node.sizing.maxHeight > 0 && node.sizing.maxHeight < 1e6 ? node.sizing.maxHeight * scaleY : node.sizing.maxHeight,
    }
  }
  if (node.spatial) {
    next.spatial = {
      ...node.spatial,
      ...(node.spatial.perspective ? { perspective: { ...node.spatial.perspective, distance: node.spatial.perspective.distance * scaleStyle } } : {}),
      ...(node.spatial.pose
        ? {
            pose: {
              ...node.spatial.pose,
              depth: node.spatial.pose.depth * scaleStyle,
              ...(node.spatial.pose.extrusion ? { extrusion: { ...node.spatial.pose.extrusion, depth: node.spatial.pose.extrusion.depth * scaleStyle } } : {}),
            },
          }
        : {}),
    }
  }
  if (node.strokeWeights) {
    next.strokeWeights = node.strokeWeights.map(w => w * scaleStyle) as DesignNode['strokeWeights']
  }
  if (node.layout) {
    const primaryScale = node.layout.mode === 'vertical' ? scaleY : scaleX
    const crossScale = node.layout.mode === 'vertical' ? scaleX : scaleY
    const clampTrack = (value: number, factor: number) => Math.max(0, Math.min(1e5, value * factor))
    const scaleTracks = (tracks: typeof node.layout.gridColumns, factor: number) => tracks?.map(track => ({
      ...track,
      ...(track.mode === 'fixed' ? { value: clampTrack(track.value, factor) } : {}),
      ...(track.min !== undefined ? { min: clampTrack(track.min, factor) } : {}),
      ...(track.max !== undefined ? { max: clampTrack(track.max, factor) } : {}),
    }))
    next.layout = {
      ...node.layout,
      gap: node.layout.gap * primaryScale,
      lineGap: (node.layout.lineGap ?? 0) * crossScale,
      padding: [
        node.layout.padding[0] * scaleY,
        node.layout.padding[1] * scaleX,
        node.layout.padding[2] * scaleY,
        node.layout.padding[3] * scaleX,
      ],
      ...(node.layout.gridColumns ? { gridColumns: scaleTracks(node.layout.gridColumns, scaleX) } : {}),
      ...(node.layout.gridRows ? { gridRows: scaleTracks(node.layout.gridRows, scaleY) } : {}),
    }
  }
  if (node.textStyle) {
    next.textStyle = {
      ...node.textStyle,
      letterSpacing: (node.textStyle.letterSpacing ?? 0) * scaleStyle,
      ...(node.textStyle.lineHeightPixels !== undefined ? { lineHeightPixels: node.textStyle.lineHeightPixels * scaleStyle } : {}),
    }
  }
  if (node.textRuns?.length) {
    next.textRuns = node.textRuns.map(run => ({
      ...run,
      ...(run.fontSize !== undefined ? { fontSize: run.fontSize * scaleStyle } : {}),
      ...(run.letterSpacing !== undefined ? { letterSpacing: run.letterSpacing * scaleStyle } : {}),
      ...(run.baselineOffset !== undefined ? { baselineOffset: run.baselineOffset * scaleStyle } : {}),
    }))
  }
  SCALED_DEV_NODE_FACTORS.set(next, { sx: scaleX, sy: scaleY, ss: scaleStyle })
  return next
}

function scaleSubtreeForStandaloneCss(
  source: Record<string, DesignNode>,
  out: Record<string, DesignNode>,
  id: string,
  scaleX: number,
  scaleY: number,
  scaleStyle: number,
  isRoot: boolean,
) {
  const node = source[id]
  if (!node) return
  const scaled = scaleNodeForStandaloneCss(node, scaleX, scaleY, scaleStyle)
  if (!isRoot) {
    scaled.transform = [
      node.transform[0],
      node.transform[1],
      node.transform[2],
      node.transform[3],
      node.transform[4] * scaleX,
      node.transform[5] * scaleY,
    ]
  }
  out[id] = scaled
  for (const childId of node.children) {
    scaleSubtreeForStandaloneCss(source, out, childId, scaleX, scaleY, scaleStyle, false)
  }
}

export function applyAncestorScaleForDevCss(document: DesignDocument, nodeIds: readonly string[], parents: ParentMap): DesignDocument {
  const selected = new Set(nodeIds)
  let scaledNodes: Record<string, DesignNode> | undefined
  for (const id of nodeIds) {
    const node = document.nodes[id]
    if (!node) continue
    // Only apply ancestor scale when no ancestor is also being exported (so
    // the parent's CSS transform doesn't double-scale this node).
    let ancestor = parents.get(id)
    let hasSelectedAncestor = false
    while (ancestor && document.nodes[ancestor]) {
      if (selected.has(ancestor)) { hasSelectedAncestor = true; break }
      ancestor = parents.get(ancestor)
    }
    if (hasSelectedAncestor) continue
    const units = propertyUnits(document, id, parents)
    const ownX = Math.hypot(node.transform[0], node.transform[1]) || 1
    const ownY = Math.hypot(node.transform[2], node.transform[3]) || 1
    const sx = units.x / ownX
    const sy = units.y / ownY
    const ss = units.style / Math.max(ownX, ownY)
    if (Math.abs(sx - 1) <= 1e-9 && Math.abs(sy - 1) <= 1e-9 && Math.abs(ss - 1) <= 1e-9) continue
    scaledNodes ??= { ...document.nodes }
    scaleSubtreeForStandaloneCss(document.nodes, scaledNodes, id, sx, sy, ss, true)
  }
  return scaledNodes ? { ...document, nodes: scaledNodes } : document
}


export type DevAutoAsset = {
  id: string
  nodeId: string
  name: string
  kind: 'icon' | 'image'
  format: 'svg' | 'png'
}

/** Bounded automatic discovery of icons and image-filled layers inside the
 * selected subtrees for Figma-style Dev Mode Assets. Manual export presets are
 * listed separately; discovery never mutates the document. */
export function discoverDevAssets(document: DesignDocument, nodeIds: readonly string[]): DevAutoAsset[] {
  const assets: DevAutoAsset[] = []
  const seen = new Set<string>()
  const hasImagePaint = (node: DesignNode) =>
    [...node.fills, ...node.strokes.map(stroke => stroke.paint)].some(paint => paint.visible && paint.kind === 'image' && !!paint.image)
  for (const rootId of nodeIds) {
    const stack = [rootId]
    while (stack.length && assets.length < 64) {
      const id = stack.pop()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const node = document.nodes[id]
      if (!node || !node.visible || node.kind === 'slice') continue
      if (hasImagePaint(node)) {
        assets.push({ id: `image:${node.id}`, nodeId: node.id, name: node.name, kind: 'image', format: 'png' })
      } else if (node.kind === 'vector' || node.booleanOperation || node.network) {
        assets.push({ id: `icon:${node.id}`, nodeId: node.id, name: node.name, kind: 'icon', format: 'svg' })
      }
      for (let index = node.children.length - 1; index >= 0; index--) stack.push(node.children[index])
    }
  }
  return assets
}

/** Dev Mode shows the selected layer's own rules instead of the standalone
 * page boilerplate (`*`, `html/body`, `.design-scene`). SCSS `$variable` and
 * `@mixin` declarations remain ahead of the node rules so copied SCSS compiles
 * cleanly without undefined symbols. */
export function focusDevCss(css: string): string {
  const prelude: string[] = []
  const rules: string[] = []
  for (const line of css.trimEnd().split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    if (/^\$[A-Za-z_][A-Za-z0-9_-]*\s*:.+;$/.test(trimmed) || /^@mixin\s+[A-Za-z_][A-Za-z0-9_-]*\b/.test(trimmed)) {
      prelude.push(line)
      continue
    }
    if (trimmed.startsWith('*{') || trimmed.startsWith('html,body') || trimmed.startsWith('.design-scene')) continue
    if (trimmed.startsWith('.design-fallback-fill{') || (trimmed.startsWith('@supports') && trimmed.includes('.design-fallback-fill'))) {
      rules.push(line)
      continue
    }
    if (trimmed.includes('#design-node-') || trimmed.includes('.design-node-')) {
      rules.push(line)
    }
  }
  if (!rules.length) return ''
  // Keep the minimal positioning contract for a standalone layer snippet
  // without the standalone page reset / scene wrapper boilerplate.
  return [
    ...prelude,
    '.design-node{position:absolute;left:0;top:0;transform-origin:0 0;isolation:isolate}',
    ...rules,
  ].join('\n')
}

export function devHandoffCode(document: DesignDocument, pageId: string, nodeIds: readonly string[], syntax: DevSyntax, unit: DevUnit = 'px'): { text: string; error?: string } {
  const nodes = nodeIds.flatMap(id => document.nodes[id] ? [document.nodes[id]] : [])
  if (!nodes.length) return { text: '' }
  const parents = allParents(document)
  if (syntax === 'css') {
    try {
      const targetDoc = applyAncestorScaleForDevCss(document, nodes.map(node => node.id), parents)
      let css = focusDevCss(exportDesignCode(targetDoc, { pageId, nodeIds: nodes.map(node => node.id), maxNodes: EXPORT_LIMITS.nodes, keepBoxPaint: true, devColorTokens: true }).css)
      const cssUnit: DevUnit = unit === 'dp' ? 'px' : unit
      if (cssUnit !== 'px') {
        css = css.replace(/var\(--[A-Za-z_0-9-]+\)|(-?(?:\d+(?:\.\d+)?|\.\d+))px\b/g, (match, raw) => raw === undefined ? match : formatDevCssLength(Number(raw), cssUnit))
      }
      return { text: css }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { text: '', error: message.replace(/\s+/g, ' ').slice(0, 240) }
    }
  }
  if (nodes.length > EXPORT_LIMITS.nodes || nodes.some(node => node.kind === 'text' && node.text.length > 4096))
    return { text: '', error: 'Select fewer layers or shorter text to generate a bounded snippet.' }
  const unitsFor = propertyUnitReader(document, parents)
  return { text: nodes.map(node => syntax === 'swiftui' ? swiftSnippet(document, node, unit, parents, 0, unitsFor) : composeSnippet(document, node, unit, parents, 0, unitsFor)).join('\n\n') }
}

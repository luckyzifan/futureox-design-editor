import { EXPORT_LIMITS, exportDesignCode } from './automation/export'
import type { DesignDocument, DesignNode } from './model'
import { allParents, type ParentMap } from './geometry'
import { propertyUnits } from './property-units'
import { convertDevLength, formatDevCssLength, type DevUnit } from './ruler-units'
import { maximumStrokeWidth } from './stroke-profile'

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

export function devBoxModel(node: DesignNode, document?: DesignDocument, parents?: ParentMap): DevBoxModel {
  const units = document && document.nodes[node.id] ? propertyUnits(document, node.id, parents) : { x: 1, y: 1, style: 1 }
  const rawPadding = node.layout && node.layout.mode !== 'none' ? node.layout.padding : [0, 0, 0, 0] as [number, number, number, number]
  const padding: [number, number, number, number] = [
    rawPadding[0] * units.y,
    rawPadding[1] * units.x,
    rawPadding[2] * units.y,
    rawPadding[3] * units.x,
  ]
  const border = node.strokes.reduce((max, stroke) => stroke.visible && stroke.paint.visible && stroke.width > 0
    ? Math.max(max, maximumStrokeWidth(stroke)) : max, 0) * units.style
  const gap = node.layout && (node.layout.mode === 'horizontal' || node.layout.mode === 'vertical')
    ? node.layout.gap * (node.layout.mode === 'horizontal' ? units.x : units.y)
    : null
  return { width: node.width * units.x, height: node.height * units.y, padding, border, gap }
}

export function devTokenRows(document: DesignDocument, node: DesignNode): DevTokenRow[] {
  const rows: DevTokenRow[] = []
  for (const [path, variableId] of Object.entries(node.bindings || {})) {
    const variable = document.designSystem?.variables[variableId]
    if (!variable) continue
    rows.push({
      path,
      name: variable.name,
      web: variable.codeSyntax?.WEB,
      ios: variable.codeSyntax?.iOS,
      android: variable.codeSyntax?.ANDROID,
    })
  }
  for (const [path, styleId] of Object.entries(node.styleRefs || {})) {
    const style = document.designSystem?.styles[styleId]
    if (!style) continue
    rows.push({ path, name: style.name })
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

function solidColor(node: DesignNode) {
  const fill = [...node.fills].reverse().find(paint => paint.visible && paint.opacity > 0 && paint.kind === 'solid' && /^#[0-9a-f]{6}$/i.test(paint.color))
  return fill && fill.kind === 'solid' ? fill.color : undefined
}

function swiftColor(hex: string) {
  const value = Number.parseInt(hex.slice(1), 16)
  const channel = (shift: number) => num(((value >> shift) & 255) / 255)
  return `Color(red: ${channel(16)}, green: ${channel(8)}, blue: ${channel(0)})`
}

function composeColor(hex: string) {
  return `Color(0xFF${hex.slice(1).toUpperCase()})`
}

function swiftSnippet(document: DesignDocument, node: DesignNode, unit: DevUnit = 'px', parents?: ParentMap) {
  const lines = [`// ${layerName(node.name)}`]
  const units = document.nodes[node.id] ? propertyUnits(document, node.id, parents) : { x: 1, y: 1, style: 1 }
  const convert = (px: number) => convertDevLength(px, unit)
  const color = solidColor(node)
  const radius = (node.radii?.[0] ?? 0) * units.style
  if (node.kind === 'text') {
    const body = sourceLiteral(node.text, 'swiftui')
    lines.push(`Text(verbatim: ${body})`, `    .font(.system(size: ${num(convert(node.fontSize * units.style))}))`)
  } else if (node.kind === 'ellipse') {
    lines.push('Ellipse()')
    if (color) lines.push(`    .fill(${swiftColor(color)})`)
  } else if (radius > 0) {
    lines.push(`RoundedRectangle(cornerRadius: ${num(convert(radius))}, style: .continuous)`)
    if (color) lines.push(`    .fill(${swiftColor(color)})`)
  } else {
    lines.push('Rectangle()')
    if (color) lines.push(`    .fill(${swiftColor(color)})`)
  }
  const box = devBoxModel(node, document, parents)
  if (box.padding.some(value => value > 0)) {
    lines.push(`    .padding(EdgeInsets(top: ${num(convert(box.padding[0]))}, leading: ${num(convert(box.padding[3]))}, bottom: ${num(convert(box.padding[2]))}, trailing: ${num(convert(box.padding[1]))}))`)
  }
  lines.push(`    .frame(width: ${num(convert(box.width))}, height: ${num(convert(box.height))})`)
  if (node.opacity < 1) lines.push(`    .opacity(${num(node.opacity)})`)
  const token = devTokenRows(document, node).find(row => row.ios)
  if (token?.ios) lines.push(`    // ${layerName(token.ios)}`)
  return lines.join('\n')
}

function composeSnippet(document: DesignDocument, node: DesignNode, unit: DevUnit = 'px', parents?: ParentMap) {
  const units = document.nodes[node.id] ? propertyUnits(document, node.id, parents) : { x: 1, y: 1, style: 1 }
  const convert = (px: number) => convertDevLength(px, unit)
  const box = devBoxModel(node, document, parents)
  const color = solidColor(node)
  const radius = (node.radii?.[0] ?? 0) * units.style
  const padding = box.padding.some(value => value > 0)
    ? `\n        .padding(start = ${num(convert(box.padding[3]))}.dp, top = ${num(convert(box.padding[0]))}.dp, end = ${num(convert(box.padding[1]))}.dp, bottom = ${num(convert(box.padding[2]))}.dp)`
    : ''
  const token = devTokenRows(document, node).find(row => row.android)
  const note = token?.android ? `\n// ${layerName(token.android)}` : ''
  if (node.kind === 'text') {
    const body = sourceLiteral(node.text, 'compose')
    return `// ${layerName(node.name)}${note}\nText(\n    text = ${body},\n    fontSize = ${num(convert(node.fontSize * units.style))}.sp,\n    modifier = Modifier.size(${num(convert(box.width))}.dp, ${num(convert(box.height))}.dp)${padding}\n)`
  }
  const background = color
    ? `\n        .background(${composeColor(color)}${radius > 0 ? `, RoundedCornerShape(${num(convert(radius))}.dp)` : ''})`
    : ''
  return `// ${layerName(node.name)}${note}\nBox(\n    modifier = Modifier\n        .size(${num(convert(box.width))}.dp, ${num(convert(box.height))}.dp)${background}${padding}\n)`
}

function scaleNodeForStandaloneCss(node: DesignNode, scaleX: number, scaleY: number, scaleStyle: number): DesignNode {
  if (Math.abs(scaleX - 1) <= 1e-9 && Math.abs(scaleY - 1) <= 1e-9 && Math.abs(scaleStyle - 1) <= 1e-9) return node
  const next: DesignNode = {
    ...node,
    width: node.width * scaleX,
    height: node.height * scaleY,
    fontSize: node.fontSize * scaleStyle,
    radii: node.radii.map(r => r * scaleStyle) as DesignNode['radii'],
    strokes: node.strokes.map(s => ({ ...s, width: s.width * scaleStyle })),
  }
  if (node.strokeWeights) {
    next.strokeWeights = node.strokeWeights.map(w => w * scaleStyle) as DesignNode['strokeWeights']
  }
  if (node.layout) {
    const primaryScale = node.layout.mode === 'horizontal' ? scaleX : scaleY
    const crossScale = node.layout.mode === 'horizontal' ? scaleY : scaleX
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
    }))
  }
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

function applyAncestorScaleForDevCss(document: DesignDocument, nodeIds: readonly string[], parents: ParentMap): DesignDocument {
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

export function devHandoffCode(document: DesignDocument, pageId: string, nodeIds: readonly string[], syntax: DevSyntax, unit: DevUnit = 'px'): { text: string; error?: string } {
  const nodes = nodeIds.flatMap(id => document.nodes[id] ? [document.nodes[id]] : [])
  if (!nodes.length) return { text: '' }
  const parents = allParents(document)
  if (syntax === 'css') {
    try {
      const targetDoc = applyAncestorScaleForDevCss(document, nodes.map(node => node.id), parents)
      let css = exportDesignCode(targetDoc, { pageId, nodeIds: nodes.map(node => node.id), maxNodes: EXPORT_LIMITS.nodes }).css
      if (unit !== 'px') {
        css = css.replace(/(-?(?:\d+(?:\.\d+)?|\.\d+))px\b/g, (_match, raw) => formatDevCssLength(Number(raw), unit))
      }
      return { text: css }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { text: '', error: message.replace(/\s+/g, ' ').slice(0, 240) }
    }
  }
  if (nodes.length > EXPORT_LIMITS.nodes || nodes.some(node => node.kind === 'text' && node.text.length > 4096))
    return { text: '', error: 'Select fewer layers or shorter text to generate a bounded snippet.' }
  return { text: nodes.map(node => syntax === 'swiftui' ? swiftSnippet(document, node, unit, parents) : composeSnippet(document, node, unit, parents)).join('\n\n') }
}

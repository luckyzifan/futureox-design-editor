import { exportDesignCode } from './automation/export'
import type { DesignDocument, DesignNode } from './model'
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

export function devBoxModel(node: DesignNode): DevBoxModel {
  const padding = node.layout && node.layout.mode !== 'none' ? node.layout.padding : [0, 0, 0, 0] as [number, number, number, number]
  const border = node.strokes.reduce((max, stroke) => stroke.visible && stroke.paint.visible && stroke.width > 0
    ? Math.max(max, maximumStrokeWidth(stroke)) : max, 0)
  const gap = node.layout && (node.layout.mode === 'horizontal' || node.layout.mode === 'vertical') ? node.layout.gap : null
  return { width: node.width, height: node.height, padding, border, gap }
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
  return name.replace(/[\r\n]/g, ' ').slice(0, 80)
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

function swiftSnippet(document: DesignDocument, node: DesignNode) {
  const lines = [`// ${layerName(node.name)}`]
  const color = solidColor(node)
  const radius = node.radii?.[0] ?? 0
  if (node.kind === 'text') {
    const body = node.text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ').slice(0, 80)
    lines.push(`Text("${body}")`, `    .font(.system(size: ${num(node.fontSize)}))`)
  } else if (node.kind === 'ellipse') {
    lines.push('Ellipse()')
    if (color) lines.push(`    .fill(${swiftColor(color)})`)
  } else if (radius > 0) {
    lines.push(`RoundedRectangle(cornerRadius: ${num(radius)}, style: .continuous)`)
    if (color) lines.push(`    .fill(${swiftColor(color)})`)
  } else {
    lines.push('Rectangle()')
    if (color) lines.push(`    .fill(${swiftColor(color)})`)
  }
  const box = devBoxModel(node)
  if (box.padding.some(value => value > 0)) {
    lines.push(`    .padding(EdgeInsets(top: ${num(box.padding[0])}, leading: ${num(box.padding[3])}, bottom: ${num(box.padding[2])}, trailing: ${num(box.padding[1])}))`)
  }
  lines.push(`    .frame(width: ${num(node.width)}, height: ${num(node.height)})`)
  if (node.opacity < 1) lines.push(`    .opacity(${num(node.opacity)})`)
  const token = devTokenRows(document, node).find(row => row.ios)
  if (token?.ios) lines.push(`    // ${token.ios}`)
  return lines.join('\n')
}

function composeSnippet(document: DesignDocument, node: DesignNode) {
  const box = devBoxModel(node)
  const color = solidColor(node)
  const radius = node.radii?.[0] ?? 0
  const padding = box.padding.some(value => value > 0)
    ? `\n        .padding(start = ${num(box.padding[3])}.dp, top = ${num(box.padding[0])}.dp, end = ${num(box.padding[1])}.dp, bottom = ${num(box.padding[2])}.dp)`
    : ''
  const token = devTokenRows(document, node).find(row => row.android)
  const note = token?.android ? `\n// ${token.android}` : ''
  if (node.kind === 'text') {
    const body = node.text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ').slice(0, 80)
    return `// ${layerName(node.name)}${note}\nText(\n    text = "${body}",\n    fontSize = ${num(node.fontSize)}.sp,\n    modifier = Modifier.size(${num(node.width)}.dp, ${num(node.height)}.dp)${padding}\n)`
  }
  const background = color
    ? `\n        .background(${composeColor(color)}${radius > 0 ? `, RoundedCornerShape(${num(radius)}.dp)` : ''})`
    : ''
  return `// ${layerName(node.name)}${note}\nBox(\n    modifier = Modifier\n        .size(${num(node.width)}.dp, ${num(node.height)}.dp)${background}${padding}\n)`
}

export function devHandoffCode(document: DesignDocument, pageId: string, nodeIds: readonly string[], syntax: DevSyntax): { text: string; error?: string } {
  const nodes = nodeIds.flatMap(id => document.nodes[id] ? [document.nodes[id]] : []).slice(0, 8)
  if (!nodes.length) return { text: '' }
  if (syntax === 'css') {
    try {
      return { text: exportDesignCode(document, { pageId, nodeIds: nodes.map(node => node.id) }).css }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { text: '', error: message.replace(/\s+/g, ' ').slice(0, 240) }
    }
  }
  return { text: nodes.map(node => syntax === 'swiftui' ? swiftSnippet(document, node) : composeSnippet(document, node)).join('\n\n') }
}

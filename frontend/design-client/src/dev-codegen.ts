import { exportDesignCode } from './automation/export'
import type { DesignDocument, DesignNode } from './model'

export type DevCodePlatform = 'css' | 'scss' | 'tailwind' | 'swiftui' | 'compose'
export type DevCodeUnit = 'px' | 'rem' | 'pt' | 'dp'

export type DevCodeOptions = {
  pageId: string
  nodeIds: string[]
  platform: DevCodePlatform
  unit: DevCodeUnit
  unitScale?: number
  remBase?: number
}

function round(value: number, places = 2): number {
  const factor = 10 ** places
  return Math.round(value * factor) / factor
}

export function formatUnitValue(pxValue: number, unit: DevCodeUnit, scale = 1, remBase = 16): string {
  const scaled = pxValue * scale
  if (unit === 'rem') return `${round(scaled / Math.max(1, remBase), 4)}rem`
  if (unit === 'pt') return `${round(scaled, 2)}pt`
  if (unit === 'dp') return `${round(scaled, 2)}.dp`
  return `${round(scaled, 2)}px`
}

export function resolveTokenCodeSyntax(
  document: DesignDocument,
  node: DesignNode,
  path: string,
  platform: DevCodePlatform,
): string | undefined {
  const varId = node.bindings?.[path]
  if (!varId) return undefined
  const variable = document.designSystem?.variables[varId]
  if (!variable) return undefined
  if (platform === 'swiftui') return variable.codeSyntax?.iOS || variable.codeSyntax?.WEB
  if (platform === 'compose') return variable.codeSyntax?.ANDROID || variable.codeSyntax?.WEB
  return variable.codeSyntax?.WEB
}

function solidFill(node: DesignNode): string | undefined {
  return node.fills.find(f => f.visible && f.kind === 'solid' && f.color)?.color
}

function solidStroke(node: DesignNode): { color: string; width: number } | undefined {
  const s = node.strokes.find(st => st.visible && st.paint.visible && st.paint.kind === 'solid')
  return s ? { color: s.paint.color, width: s.width } : undefined
}

function hexToSwiftColor(hex: string): string {
  const clean = hex.replace('#', '')
  if (clean.length === 6) {
    const r = round(parseInt(clean.slice(0, 2), 16) / 255, 3)
    const g = round(parseInt(clean.slice(2, 4), 16) / 255, 3)
    const b = round(parseInt(clean.slice(4, 6), 16) / 255, 3)
    return `Color(red: ${r}, green: ${g}, blue: ${b})`
  }
  return `Color("${hex}")`
}

function hexToComposeColor(hex: string): string {
  const clean = hex.replace('#', '').toUpperCase()
  if (clean.length === 6) return `Color(0xFF${clean})`
  if (clean.length === 8) return `Color(0x${clean.slice(6, 8)}${clean.slice(0, 6)})`
  return `Color(0xFF000000)`
}

function generateTailwindForNode(document: DesignDocument, node: DesignNode, unit: DevCodeUnit, scale: number, remBase: number): string {
  const classes: string[] = []
  const wToken = resolveTokenCodeSyntax(document, node, 'width', 'tailwind')
  const hToken = resolveTokenCodeSyntax(document, node, 'height', 'tailwind')
  classes.push(`w-[${wToken ?? formatUnitValue(node.width, unit, scale, remBase)}]`)
  classes.push(`h-[${hToken ?? formatUnitValue(node.height, unit, scale, remBase)}]`)
  if (node.layout && node.layout.mode !== 'none') {
    classes.push(node.layout.mode === 'grid' ? 'grid' : 'flex')
    if (node.layout.mode === 'vertical') classes.push('flex-col')
    if (node.layout.mode === 'grid') classes.push(`grid-cols-${Math.max(1, node.layout.columns)}`)
    if (node.layout.gap) classes.push(`gap-[${formatUnitValue(node.layout.gap, unit, scale, remBase)}]`)
    const [pt, pr, pb, pl] = node.layout.padding
    if (pt || pr || pb || pl) {
      if (pt === pb && pr === pl && pt === pr) classes.push(`p-[${formatUnitValue(pt, unit, scale, remBase)}]`)
      else classes.push(`pt-[${formatUnitValue(pt, unit, scale, remBase)}] pr-[${formatUnitValue(pr, unit, scale, remBase)}] pb-[${formatUnitValue(pb, unit, scale, remBase)}] pl-[${formatUnitValue(pl, unit, scale, remBase)}]`)
    }
  }
  const fill = solidFill(node)
  const fillToken = resolveTokenCodeSyntax(document, node, 'fills.0.color', 'tailwind')
  if (fillToken) classes.push(node.kind === 'text' ? `text-[${fillToken}]` : `bg-[${fillToken}]`)
  else if (fill) classes.push(node.kind === 'text' ? `text-[${fill}]` : `bg-[${fill}]`)
  const border = solidStroke(node)
  if (border) {
    classes.push(`border-[${formatUnitValue(border.width, unit, scale, remBase)}]`)
    classes.push(`border-[${resolveTokenCodeSyntax(document, node, 'strokes.0.paint.color', 'tailwind') ?? border.color}]`)
  }
  const r = node.radii?.[0] ?? 0
  if (r > 0) classes.push(`rounded-[${formatUnitValue(r, unit, scale, remBase)}]`)
  if (node.opacity < 1) classes.push(`opacity-[${round(node.opacity, 3)}]`)
  if (node.kind === 'text') {
    classes.push(`text-[${formatUnitValue(node.fontSize, unit, scale, remBase)}]`)
    if (node.textStyle?.weight && node.textStyle.weight !== 400) classes.push(`font-[${node.textStyle.weight}]`)
    return `<p className="${classes.join(' ')}">${node.text}</p>`
  }
  return `<div className="${classes.join(' ')}" />`
}

function generateSwiftUIForNode(document: DesignDocument, node: DesignNode, scale: number): string {
  const lines: string[] = []
  const w = round(node.width * scale, 2)
  const h = round(node.height * scale, 2)
  const fill = solidFill(node)
  const fillToken = resolveTokenCodeSyntax(document, node, 'fills.0.color', 'swiftui')
  const r = round((node.radii?.[0] ?? 0) * scale, 2)
  if (node.kind === 'text') {
    const family = document.fonts?.[node.textStyle?.fontId ?? 'default']?.family ?? 'System'
    lines.push(`Text(${JSON.stringify(node.text)})`)
    lines.push(`  .font(.custom(${JSON.stringify(family)}, size: ${round(node.fontSize * scale, 2)}))`)
    if (fillToken) lines.push(`  .foregroundStyle(${fillToken})`)
    else if (fill) lines.push(`  .foregroundStyle(${hexToSwiftColor(fill)})`)
  } else {
    const container = node.layout?.mode === 'horizontal' ? `HStack(spacing: ${round(node.layout.gap * scale, 2)})`
      : node.layout?.mode === 'vertical' ? `VStack(spacing: ${round(node.layout.gap * scale, 2)})`
        : 'ZStack'
    lines.push(`${container} {`)
    lines.push(`  // ${node.name}`)
    lines.push(`}`)
    if (fillToken) lines.push(`  .background(${fillToken})`)
    else if (fill) lines.push(`  .background(${hexToSwiftColor(fill)})`)
  }
  lines.push(`  .frame(width: ${w}, height: ${h})`)
  if (r > 0) lines.push(`  .clipShape(RoundedRectangle(cornerRadius: ${r}))`)
  if (node.opacity < 1) lines.push(`  .opacity(${round(node.opacity, 3)})`)
  const border = solidStroke(node)
  if (border) {
    const strokeToken = resolveTokenCodeSyntax(document, node, 'strokes.0.paint.color', 'swiftui')
    lines.push(`  .overlay(RoundedRectangle(cornerRadius: ${r}).stroke(${strokeToken ?? hexToSwiftColor(border.color)}, lineWidth: ${round(border.width * scale, 2)}))`)
  }
  return lines.join('\n')
}

function generateComposeForNode(document: DesignDocument, node: DesignNode, scale: number): string {
  const mods: string[] = [
    `.size(width = ${round(node.width * scale, 2)}.dp, height = ${round(node.height * scale, 2)}.dp)`,
  ]
  const fill = solidFill(node)
  const fillToken = resolveTokenCodeSyntax(document, node, 'fills.0.color', 'compose')
  const r = round((node.radii?.[0] ?? 0) * scale, 2)
  if (node.kind !== 'text' && (fillToken || fill)) {
    const colorExpr = fillToken ?? hexToComposeColor(fill!)
    mods.push(r > 0 ? `.background(${colorExpr}, RoundedCornerShape(${r}.dp))` : `.background(${colorExpr})`)
  }
  const border = solidStroke(node)
  if (border) {
    const strokeToken = resolveTokenCodeSyntax(document, node, 'strokes.0.paint.color', 'compose')
    mods.push(`.border(${round(border.width * scale, 2)}.dp, ${strokeToken ?? hexToComposeColor(border.color)}, RoundedCornerShape(${r}.dp))`)
  }
  if (node.opacity < 1) mods.push(`.alpha(${round(node.opacity, 3)}f)`)
  const modChain = `Modifier\n  ${mods.join('\n  ')}`
  if (node.kind === 'text') {
    const colorArg = fillToken ? `, color = ${fillToken}` : fill ? `, color = ${hexToComposeColor(fill)}` : ''
    return `Text(\n  text = ${JSON.stringify(node.text)},\n  fontSize = ${round(node.fontSize * scale, 2)}.sp${colorArg},\n  modifier = ${modChain}\n)`
  }
  const comp = node.layout?.mode === 'horizontal' ? 'Row' : node.layout?.mode === 'vertical' ? 'Column' : 'Box'
  return `${comp}(\n  modifier = ${modChain}\n) {\n  // ${node.name}\n}`
}

function convertCssUnits(css: string, unit: DevCodeUnit, scale: number, remBase: number): string {
  if (unit === 'px' && scale === 1) return css
  return css.replace(/(-?\d+(?:\.\d+)?)px\b/g, (_, raw) => {
    const n = Number(raw)
    if (!Number.isFinite(n)) return `${raw}px`
    return formatUnitValue(n, unit, scale, remBase)
  })
}

export function generateDevCode(document: DesignDocument, options: DevCodeOptions): string {
  const scale = options.unitScale && Number.isFinite(options.unitScale) && options.unitScale > 0 ? options.unitScale : 1
  const remBase = options.remBase && Number.isFinite(options.remBase) && options.remBase > 0 ? options.remBase : 16
  if (options.platform === 'css' || options.platform === 'scss') {
    const exported = exportDesignCode(document, {
      pageId: options.pageId,
      nodeIds: options.nodeIds,
      syntax: options.platform,
      keepBoxPaint: true,
    })
    const raw = options.platform === 'scss' ? exported.scss ?? exported.css : exported.css
    return convertCssUnits(raw, options.unit, scale, remBase)
  }
  const nodes = options.nodeIds.map(id => document.nodes[id]).filter(Boolean)
  if (!nodes.length) return ''
  if (options.platform === 'tailwind') {
    return nodes.map(n => generateTailwindForNode(document, n, options.unit, scale, remBase)).join('\n\n')
  }
  if (options.platform === 'swiftui') {
    return nodes.map(n => generateSwiftUIForNode(document, n, scale)).join('\n\n')
  }
  return nodes.map(n => generateComposeForNode(document, n, scale)).join('\n\n')
}

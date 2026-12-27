/**
 * Canvas Brand & Design System Extractor.
 *
 * Scans the live Figma/Futureox document to distill brand colors, typography
 * hierarchy, corner radii, spacing rhythm, and component inventory into
 * ready-to-save local Design Memory rules and a structured Markdown Design
 * System Knowledge Base spec — so designers never have to re-explain brand rules.
 */
import type { Editor } from '../engine'
import type { DesignMemoryCategory } from '../desktop'
import { pageDivider, protectedPageIds } from '../fig-document'
import { interfacePreference, type InterfaceLocale } from '../interface-preference'
import type { DesignDocument, DesignNode } from '../model'

export interface ExtractedDesignSystem {
  docName: string
  scannedNodes: number
  colors: Array<{ hex: string; count: number }>
  fontSizes: Array<{ size: number; count: number }>
  fontFamilies: string[]
  radii: Array<{ radius: number; count: number }>
  frameSizes: string[]
  memoryItems: Array<{ content: string; category: DesignMemoryCategory; pinned: boolean }>
  knowledgeDoc: { title: string; tags: string[]; content: string }
}

/** Walk visible user-editable pages top-down, pruning hidden subtrees and excluding
 * protected pages (external read-only libraries, Figma internal pages, Sketch auxiliary pages). */
export function collectVisibleUserNodes(doc: DesignDocument): DesignNode[] {
  const hiddenPages = protectedPageIds(doc)
  const visibleNodes: DesignNode[] = []
  const visited = new Set<string>()
  const visit = (id: string) => {
    if (visited.has(id)) return
    const current = doc.nodes[id]
    if (!current || !current.visible) return
    visited.add(id)
    visibleNodes.push(current)
    if (Array.isArray(current.children)) {
      for (const childId of current.children) visit(childId)
    }
  }
  for (const page of doc.pages) {
    if (hiddenPages.has(page.id) || pageDivider(page)) continue
    for (const rootId of page.children) visit(rootId)
  }
  return visibleNodes
}

const EXTRACT_COPY: Readonly<Record<InterfaceLocale, {
  colorMemory: (docName: string, palette: string) => string
  typographyMemory: (docName: string, families: string[], sizes: number[]) => string
  layoutMemory: (docName: string, radii: number[], frameSizes: string[]) => string
  docTitle: (docName: string) => string
  heading: (docName: string) => string
  scannedLine: (count: number) => string
  colorSection: string
  colorRow: (hex: string, count: number) => string
  noColors: string
  typographySection: string
  fontFamiliesRow: (families: string[]) => string
  defaultFontFamily: string
  fontSizesRow: (sizes: Array<{ size: number; count: number }>) => string
  noTextLayers: string
  radiiSection: string
  radiiRow: (radii: Array<{ radius: number; count: number }>) => string
  noRadii: string
  frameSizesRow: (frameSizes: string[]) => string
  noFrames: string
  componentsSection: string
}>> = {
  'zh-CN': {
    colorMemory: (docName, palette) => `【${docName}】画布高频品牌色板：${palette}`,
    typographyMemory: (docName, families, sizes) => {
      const famStr = families.length ? `字体 ${families.join(' / ')}，` : ''
      const sizeStr = sizes.length ? `常用字号 ${sizes.map(size => `${size}px`).join(' / ')}` : ''
      return `【${docName}】排版体系：${famStr}${sizeStr}`
    },
    layoutMemory: (docName, radii, frameSizes) => {
      const parts: string[] = []
      if (radii.length) parts.push(`常用圆角 ${radii.map(radius => `${radius}px`).join(' / ')}`)
      if (frameSizes.length) parts.push(`画板尺寸 ${frameSizes.slice(0, 3).join('、')}`)
      return `【${docName}】布局与圆角规范：${parts.join('；')}`
    },
    docTitle: docName => `${docName} 设计系统规范`,
    heading: docName => `# ${docName} 设计系统规范（自动提取）`,
    scannedLine: count => `扫描可见图层：${count} 个。`,
    colorSection: '## 色彩体系',
    colorRow: (hex, count) => `- \`${hex}\`（使用 ${count} 次）`,
    noColors: '- 当前画布尚未检测到纯色填充。',
    typographySection: '## 字体与字号层级',
    fontFamiliesRow: families => `- 字体族：${families.join('、')}`,
    defaultFontFamily: '- 字体族：默认系统无衬线字体',
    fontSizesRow: sizes => `- 字号阶梯：${sizes.map(f => `${f.size}px (${f.count}处)`).join(' · ')}`,
    noTextLayers: '- 暂未检测到文字图层。',
    radiiSection: '## 圆角与画板尺寸',
    radiiRow: radii => `- 圆角 Token：${radii.map(r => `${r.radius}px`).join(' / ')}`,
    noRadii: '- 圆角：直角 (0px)',
    frameSizesRow: frameSizes => `- 主画板尺寸：${frameSizes.join('、')}`,
    noFrames: '- 画板：自适应容器',
    componentsSection: '## 组件清单',
  },
  en: {
    colorMemory: (docName, palette) => `[${docName}] Frequent brand color palette: ${palette}`,
    typographyMemory: (docName, families, sizes) => {
      const parts: string[] = []
      if (families.length) parts.push(`fonts ${families.join(' / ')}`)
      if (sizes.length) parts.push(`common sizes ${sizes.map(size => `${size}px`).join(' / ')}`)
      return `[${docName}] Typography system: ${parts.join(', ')}`
    },
    layoutMemory: (docName, radii, frameSizes) => {
      const parts: string[] = []
      if (radii.length) parts.push(`common radii ${radii.map(radius => `${radius}px`).join(' / ')}`)
      if (frameSizes.length) parts.push(`frame sizes ${frameSizes.slice(0, 3).join(', ')}`)
      return `[${docName}] Layout & corner radius rules: ${parts.join('; ')}`
    },
    docTitle: docName => `${docName} Design System Spec`,
    heading: docName => `# ${docName} Design System Spec (Auto-extracted)`,
    scannedLine: count => `Scanned visible layers: ${count}.`,
    colorSection: '## Color System',
    colorRow: (hex, count) => `- \`${hex}\` (used ${count} ${count === 1 ? 'time' : 'times'})`,
    noColors: '- No solid fills detected on the current canvas.',
    typographySection: '## Typography & Type Scale',
    fontFamiliesRow: families => `- Font families: ${families.join(', ')}`,
    defaultFontFamily: '- Font families: Default system sans-serif',
    fontSizesRow: sizes => `- Font size scale: ${sizes.map(f => `${f.size}px (${f.count})`).join(' · ')}`,
    noTextLayers: '- No text layers detected yet.',
    radiiSection: '## Corner Radii & Frame Sizes',
    radiiRow: radii => `- Radius tokens: ${radii.map(r => `${r.radius}px`).join(' / ')}`,
    noRadii: '- Corner radius: sharp (0px)',
    frameSizesRow: frameSizes => `- Primary frame sizes: ${frameSizes.join(', ')}`,
    noFrames: '- Frames: responsive container',
    componentsSection: '## Components',
  },
}

function normalizeLocale(locale: InterfaceLocale | string | undefined): InterfaceLocale {
  if (typeof locale === 'string' && /^en(?:$|[-_])/i.test(locale.trim())) return 'en'
  return 'zh-CN'
}

function canonicalColorToken(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('#')) {
    const body = trimmed.slice(1)
    if (/^[0-9a-fA-F]{3}$/.test(body)) {
      return `#${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}`.toUpperCase()
    }
    if (/^[0-9a-fA-F]{4}$/.test(body)) {
      const expanded = `${body[0]}${body[0]}${body[1]}${body[1]}${body[2]}${body[2]}${body[3]}${body[3]}`.toUpperCase()
      return expanded.endsWith('FF') ? `#${expanded.slice(0, 6)}` : `#${expanded}`
    }
    if (/^[0-9a-fA-F]{8}$/.test(body) && body.slice(6).toUpperCase() === 'FF') {
      return `#${body.slice(0, 6).toUpperCase()}`
    }
    return `#${body.toUpperCase()}`
  }
  return trimmed.toLowerCase()
}

export function extractDesignSystemFromCanvas(
  editor: Editor,
  locale: InterfaceLocale | string = interfacePreference.getSnapshot().locale,
): ExtractedDesignSystem {
  const resolvedLocale = normalizeLocale(locale)
  const copy = EXTRACT_COPY[resolvedLocale]
  const doc = editor.state.doc
  const nodes = collectVisibleUserNodes(doc)

  const colorCounts = new Map<string, number>()
  const sizeCounts = new Map<number, number>()
  const familyCounts = new Map<string, number>()
  const radiusCounts = new Map<number, number>()
  const frameSizeSet = new Set<string>()
  const componentNames: string[] = []

  for (const n of nodes) {
    for (const fill of n.fills) {
      if (fill.visible && fill.kind === 'solid' && fill.color &&
          (fill.opacity === undefined || (Number.isFinite(fill.opacity) && fill.opacity > 0))) {
        const hex = canonicalColorToken(fill.color)
        colorCounts.set(hex, (colorCounts.get(hex) || 0) + 1)
      }
    }
    if (n.kind === 'text') {
      const rawFontSize = n.fontSize === undefined ? 14 : n.fontSize
      if (typeof rawFontSize === 'number' && Number.isFinite(rawFontSize) && rawFontSize > 0) {
        const sz = Math.round(rawFontSize)
        if (sz > 0) sizeCounts.set(sz, (sizeCounts.get(sz) || 0) + 1)
      }
      const rawFontId = n.textStyle?.fontId?.trim()
      if (rawFontId && rawFontId.toLowerCase() !== 'default') {
        const resolvedFamily = doc.fonts?.[rawFontId]?.family?.trim() || rawFontId
        if (resolvedFamily && resolvedFamily.toLowerCase() !== 'default') {
          familyCounts.set(resolvedFamily, (familyCounts.get(resolvedFamily) || 0) + 1)
        }
      }
    }
    if (Array.isArray(n.radii)) {
      const nodeRadii = new Set<number>()
      for (const raw of n.radii.slice(0, 4)) {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) continue
        const r = Math.round(raw)
        if (r > 0) nodeRadii.add(r)
      }
      for (const r of nodeRadii) {
        radiusCounts.set(r, (radiusCounts.get(r) || 0) + 1)
      }
    }
    if (n.kind === 'frame' && Number.isFinite(n.width) && Number.isFinite(n.height) && n.width >= 200 && n.height >= 120) {
      frameSizeSet.add(`${Math.round(n.width)}×${Math.round(n.height)}`)
    }
    if ((n.component || n.componentSet) && componentNames.length < 16) {
      componentNames.push(n.name)
    }
  }

  const colors = [...colorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([hex, count]) => ({ hex, count }))

  const fontSizes = [...sizeCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([size, count]) => ({ size, count }))

  const fontFamilies = [...familyCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([fam]) => fam)

  const radii = [...radiusCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([radius, count]) => ({ radius, count }))

  const frameSizes = [...frameSizeSet].slice(0, 6)

  const memoryItems: Array<{ content: string; category: DesignMemoryCategory; pinned: boolean }> = []
  const paletteSeparator: Readonly<Record<InterfaceLocale, string>> = { 'zh-CN': '、', en: ', ' }
  if (colors.length > 0) {
    memoryItems.push({
      content: copy.colorMemory(doc.name, colors.slice(0, 6).map(c => c.hex).join(paletteSeparator[resolvedLocale])),
      category: 'color',
      pinned: true,
    })
  }
  if (fontSizes.length > 0 || fontFamilies.length > 0) {
    memoryItems.push({
      content: copy.typographyMemory(doc.name, fontFamilies, fontSizes.map(f => f.size)),
      category: 'typography',
      pinned: true,
    })
  }
  if (radii.length > 0 || frameSizes.length > 0) {
    memoryItems.push({
      content: copy.layoutMemory(doc.name, radii.map(r => r.radius), frameSizes),
      category: 'layout',
      pinned: false,
    })
  }

  const mdLines = [
    copy.heading(doc.name),
    '',
    copy.scannedLine(nodes.length),
    '',
    copy.colorSection,
    colors.length
      ? colors.map(c => copy.colorRow(c.hex, c.count)).join('\n')
      : copy.noColors,
    '',
    copy.typographySection,
    fontFamilies.length ? copy.fontFamiliesRow(fontFamilies) : copy.defaultFontFamily,
    fontSizes.length
      ? copy.fontSizesRow(fontSizes)
      : copy.noTextLayers,
    '',
    copy.radiiSection,
    radii.length ? copy.radiiRow(radii) : copy.noRadii,
    frameSizes.length ? copy.frameSizesRow(frameSizes) : copy.noFrames,
  ]
  if (componentNames.length > 0) {
    mdLines.push('', copy.componentsSection, componentNames.map(c => `- ${c}`).join('\n'))
  }

  return {
    docName: doc.name,
    scannedNodes: nodes.length,
    colors,
    fontSizes,
    fontFamilies,
    radii,
    frameSizes,
    memoryItems,
    knowledgeDoc: {
      title: copy.docTitle(doc.name),
      tags: ['design-system', 'brand', 'tokens'],
      content: mdLines.join('\n'),
    },
  }
}

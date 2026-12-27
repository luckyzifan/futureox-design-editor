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
  return trimmed.toUpperCase()
}

export function extractDesignSystemFromCanvas(editor: Editor): ExtractedDesignSystem {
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
      if (fill.visible && fill.kind === 'solid' && fill.color) {
        const hex = canonicalColorToken(fill.color)
        colorCounts.set(hex, (colorCounts.get(hex) || 0) + 1)
      }
    }
    if (n.kind === 'text') {
      const sz = Math.round(n.fontSize || 14)
      if (sz > 0) sizeCounts.set(sz, (sizeCounts.get(sz) || 0) + 1)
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
    if (n.kind === 'frame' && n.width >= 200 && n.height >= 120) {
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
  if (colors.length > 0) {
    memoryItems.push({
      content: `【${doc.name}】画布高频品牌色板：${colors.slice(0, 6).map(c => c.hex).join('、')}`,
      category: 'color',
      pinned: true,
    })
  }
  if (fontSizes.length > 0 || fontFamilies.length > 0) {
    const famStr = fontFamilies.length ? `字体 ${fontFamilies.join(' / ')}，` : ''
    const sizeStr = fontSizes.length ? `常用字号 ${fontSizes.map(f => `${f.size}px`).join(' / ')}` : ''
    memoryItems.push({
      content: `【${doc.name}】排版体系：${famStr}${sizeStr}`,
      category: 'typography',
      pinned: true,
    })
  }
  if (radii.length > 0 || frameSizes.length > 0) {
    const parts: string[] = []
    if (radii.length) parts.push(`常用圆角 ${radii.map(r => `${r.radius}px`).join(' / ')}`)
    if (frameSizes.length) parts.push(`画板尺寸 ${frameSizes.slice(0, 3).join('、')}`)
    memoryItems.push({
      content: `【${doc.name}】布局与圆角规范：${parts.join('；')}`,
      category: 'layout',
      pinned: false,
    })
  }

  const mdLines = [
    `# ${doc.name} 设计系统规范（自动提取）`,
    '',
    `扫描可见图层：${nodes.length} 个。`,
    '',
    '## 色彩体系',
    colors.length
      ? colors.map(c => `- \`${c.hex}\`（使用 ${c.count} 次）`).join('\n')
      : '- 当前画布尚未检测到纯色填充。',
    '',
    '## 字体与字号层级',
    fontFamilies.length ? `- 字体族：${fontFamilies.join('、')}` : '- 字体族：默认系统无衬线字体',
    fontSizes.length
      ? `- 字号阶梯：${fontSizes.map(f => `${f.size}px (${f.count}处)`).join(' · ')}`
      : '- 暂未检测到文字图层。',
    '',
    '## 圆角与画板尺寸',
    radii.length ? `- 圆角 Token：${radii.map(r => `${r.radius}px`).join(' / ')}` : '- 圆角：直角 (0px)',
    frameSizes.length ? `- 主画板尺寸：${frameSizes.join('、')}` : '- 画板：自适应容器',
  ]
  if (componentNames.length > 0) {
    mdLines.push('', '## 组件清单', componentNames.map(c => `- ${c}`).join('\n'))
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
      title: `${doc.name} 设计系统规范`,
      tags: ['design-system', 'brand', 'tokens'],
      content: mdLines.join('\n'),
    },
  }
}

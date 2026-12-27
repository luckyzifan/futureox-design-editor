/** Pure-local component search by name, visual features and structure.
 * Scans only nodes already present in the open document (including enabled
 * local libraries). Never calls the network or mutates the document. */
import type { Editor } from '../engine'
import type { DesignDocument, DesignNode } from '../model'
import type { InterfaceLocale } from '../interface-preference'
import { componentSources } from '../components'
import { componentLibraryOwners, emptySystem } from '../design-system'
import { internalPageIds } from '../fig-document'

export type LocalComponentMatch = {
  id: string
  name: string
  sourceId: string | null
  sourceName: string
  score: number
  colors: string[]
  tagsZh: string[]
  tagsEn: string[]
  detailZh: string
  detailEn: string
  width: number
  height: number
}

type VisualFeature = {
  node: DesignNode
  colors: string[]
  tagsZh: string[]
  tagsEn: string[]
  searchTextZh: string
  searchTextEn: string
}

type ColorKey = 'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'purple' | 'pink' | 'neutral'

const COPY: Readonly<Record<InterfaceLocale, {
  currentDocument: string
  componentKind: (kind: string) => string
  colorNames: Record<ColorKey, string>
  rounded: string
  pill: string
  card: string
  button: string
  input: string
  icon: string
  avatar: string
  list: string
  text: string
  outlined: string
  shadow: string
  image: string
  autoLayout: string
  horizontal: string
  vertical: string
  grid: string
  detail: (colors: number, features: number) => string
}>> = {
  'zh-CN': {
    currentDocument: '当前文档',
    componentKind: kind => `${kind} 组件`,
    colorNames: { red: '红色', orange: '橙色', yellow: '黄色', green: '绿色', cyan: '青色', blue: '蓝色', purple: '紫色', pink: '粉色', neutral: '中性色' },
    rounded: '圆角', pill: '胶囊', card: '卡片', button: '按钮', input: '输入框', icon: '图标', avatar: '头像',
    list: '列表', text: '带文字', outlined: '描边', shadow: '阴影', image: '图片', autoLayout: '自动布局',
    horizontal: '横向', vertical: '纵向', grid: '网格',
    detail: (colors, features) => `${colors} 种颜色 · ${features} 个视觉特征`,
  },
  en: {
    currentDocument: 'Current document',
    componentKind: kind => `${kind} component`,
    colorNames: { red: 'red', orange: 'orange', yellow: 'yellow', green: 'green', cyan: 'cyan', blue: 'blue', purple: 'purple', pink: 'pink', neutral: 'neutral' },
    rounded: 'rounded', pill: 'pill', card: 'card', button: 'button', input: 'input', icon: 'icon', avatar: 'avatar',
    list: 'list', text: 'with text', outlined: 'outlined', shadow: 'shadow', image: 'image', autoLayout: 'auto layout',
    horizontal: 'horizontal', vertical: 'vertical', grid: 'grid',
    detail: (colors, features) => `${colors} colors · ${features} visual features`,
  },
}

function normalizeLocale(locale: InterfaceLocale | string | undefined): InterfaceLocale {
  if (typeof locale === 'string' && /^en(?:$|[-_])/i.test(locale.trim())) return 'en'
  return 'zh-CN'
}

function localeCopy(locale: InterfaceLocale | string) {
  return COPY[normalizeLocale(locale)]
}

function parseHex(color: string): { r: number; g: number; b: number } | null {
  const raw = color.trim().replace(/^#/, '')
  const expanded = raw.length === 3 ? raw.split('').map(char => char + char).join('') : raw
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return null
  return {
    r: Number.parseInt(expanded.slice(0, 2), 16),
    g: Number.parseInt(expanded.slice(2, 4), 16),
    b: Number.parseInt(expanded.slice(4, 6), 16),
  }
}

function colorKey(color: string): ColorKey | null {
  const rgb = parseHex(color)
  if (!rgb) return null
  const r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min
  const light = (max + min) / 2
  const sat = delta === 0 ? 0 : delta / (1 - Math.abs(2 * light - 1))
  if (sat < 0.14) return 'neutral'
  let hue = 0
  if (max === r) hue = ((g - b) / delta) % 6
  else if (max === g) hue = (b - r) / delta + 2
  else hue = (r - g) / delta + 4
  hue = (hue * 60 + 360) % 360
  if (hue < 15 || hue >= 345) return 'red'
  if (hue < 45) return 'orange'
  if (hue < 70) return 'yellow'
  if (hue < 165) return 'green'
  if (hue < 195) return 'cyan'
  if (hue < 255) return 'blue'
  if (hue < 290) return 'purple'
  return 'pink'
}

function featureForDoc(doc: DesignDocument, node: DesignNode): VisualFeature {
  const zh = COPY['zh-CN']
  const en = COPY.en
  const tagsZh = new Set<string>()
  const tagsEn = new Set<string>()
  const colors = new Set<string>()
  let text = ''
  let childCount = 0
  let hasImage = false
  let hasStroke = false
  let hasShadow = false
  const visited = new Set<string>()
  const walk = (current: DesignNode, depth: number) => {
    if (depth > 8 || visited.has(current.id) || current.visible === false) return
    visited.add(current.id)
    childCount += current.children.length
    if (current.strokes.some(s => s.visible !== false && (s.paint?.opacity === undefined || (Number.isFinite(s.paint.opacity) && s.paint.opacity > 0)))) {
      hasStroke = true
    }
    if (current.effects.some(effect => effect.visible !== false && (effect.kind === 'shadow' || effect.kind === 'inner-shadow'))) {
      hasShadow = true
    }
    for (const fill of current.fills) {
      if (!fill.visible || (fill.opacity !== undefined && (!Number.isFinite(fill.opacity) || fill.opacity <= 0))) continue
      if (fill.kind === 'image') { hasImage = true; continue }
      if (fill.kind === 'solid' && typeof fill.color === 'string') colors.add(fill.color.toLowerCase())
    }
    if (current.kind === 'text' && current.text.trim()) {
      text += ` ${current.text.trim().slice(0, 120)}`
      tagsZh.add(zh.text)
      tagsEn.add(en.text)
    }
    for (const childId of current.children) {
      const child = Object.hasOwn(doc.nodes, childId) ? doc.nodes[childId] : undefined
      if (child && child.visible !== false) walk(child, depth + 1)
    }
  }
  walk(node, 0)
  const colorList = [...colors].slice(0, 12)
  for (const color of colorList) {
    const key = colorKey(color)
    if (!key) continue
    tagsZh.add(zh.colorNames[key])
    tagsEn.add(en.colorNames[key])
    if (key === 'neutral') {
      const rgb = parseHex(color)
      if (rgb) {
        const light = (rgb.r + rgb.g + rgb.b) / 3 > 150
        tagsZh.add(light ? '浅色' : '深色')
        tagsEn.add(light ? 'light' : 'dark')
      }
    }
  }
  const radii = node.radii ?? []
  if (radii.some(radius => radius > 0)) {
    tagsZh.add(zh.rounded)
    tagsEn.add(en.rounded)
    if (node.height > 0 && Math.max(...radii) >= node.height / 2 - 1) {
      tagsZh.add(zh.pill)
      tagsEn.add(en.pill)
    }
  }
  const maxDim = Math.max(node.width, node.height)
  const isContainer = node.kind === 'frame' || node.kind === 'group' || node.kind === 'section'
  if (node.layout && node.layout.mode !== 'none') {
    tagsZh.add(zh.autoLayout)
    tagsEn.add(en.autoLayout)
    if (node.layout.mode === 'horizontal') { tagsZh.add(zh.horizontal); tagsEn.add(en.horizontal) }
    if (node.layout.mode === 'vertical') { tagsZh.add(zh.vertical); tagsEn.add(en.vertical) }
    if (node.layout.mode === 'grid') { tagsZh.add(zh.grid); tagsEn.add(en.grid) }
  }
  if (isContainer && node.width >= 160 && node.height >= 120) { tagsZh.add(zh.card); tagsEn.add(en.card) }
  if (maxDim <= 64) { tagsZh.add(zh.icon); tagsEn.add(en.icon) }
  if (node.width >= 48 && node.width <= 120 && Math.abs(node.width - node.height) <= 24 && (hasImage || node.kind === 'ellipse')) {
    tagsZh.add(zh.avatar); tagsEn.add(en.avatar)
  }
  if (node.height > 0 && node.height <= 60 && node.width >= 72 && text.trim() && node.kind !== 'section') {
    tagsZh.add(zh.button); tagsEn.add(en.button)
  }
  if (node.height >= 28 && node.height <= 64 && node.width >= 120 && !text.trim() && !isContainer) {
    tagsZh.add(zh.input); tagsEn.add(en.input)
  }
  if (hasStroke) { tagsZh.add(zh.outlined); tagsEn.add(en.outlined) }
  if (hasShadow) { tagsZh.add(zh.shadow); tagsEn.add(en.shadow) }
  if (hasImage) { tagsZh.add(zh.image); tagsEn.add(en.image) }
  if (childCount >= 3 && isContainer) { tagsZh.add(zh.list); tagsEn.add(en.list) }
  const kindZh = zh.componentKind(node.kind)
  const kindEn = en.componentKind(node.kind)
  return {
    node,
    colors: colorList,
    tagsZh: [...tagsZh],
    tagsEn: [...tagsEn],
    searchTextZh: `${node.name} ${node.kind} ${kindZh} ${[...tagsZh].join(' ')} ${colorList.join(' ')} ${text}`.toLowerCase(),
    searchTextEn: `${node.name} ${node.kind} ${kindEn} ${[...tagsEn].join(' ')} ${colorList.join(' ')} ${text}`.toLowerCase(),
  }
}

function excludedInternalNodeIds(doc: DesignDocument): Set<string> {
  const excludedPages = new Set(internalPageIds(doc))
  const directInternal = (doc as { internalPages?: unknown }).internalPages
  if (Array.isArray(directInternal)) {
    for (const id of directInternal) {
      if (typeof id === 'string') excludedPages.add(id)
    }
  }
  for (const page of doc.pages) {
    const meta = page as { internalOnly?: unknown }
    if (meta.internalOnly === true) excludedPages.add(page.id)
  }
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary)) {
    for (const id of Object.keys(auxiliary)) excludedPages.add(id)
  }
  const excludedNodes = new Set<string>()
  if (!excludedPages.size) return excludedNodes
  const visit = (id: string) => {
    if (excludedNodes.has(id) || !Object.hasOwn(doc.nodes, id)) return
    excludedNodes.add(id)
    const node = doc.nodes[id]
    if (Array.isArray(node.children)) {
      for (const childId of node.children) visit(childId)
    }
  }
  for (const page of doc.pages) {
    if (!excludedPages.has(page.id)) continue
    for (const rootId of page.children) visit(rootId)
  }
  return excludedNodes
}

function componentFeatures(doc: DesignDocument): VisualFeature[] {
  const excludedNodes = excludedInternalNodeIds(doc)
  const seen = new Set<string>()
  const features: VisualFeature[] = []
  const add = (node: DesignNode) => {
    if (seen.has(node.id) || node.instanceOrigin || excludedNodes.has(node.id)) return
    seen.add(node.id)
    features.push(featureForDoc(doc, node))
  }
  for (const node of componentSources(doc)) add(node)
  for (const node of Object.values(doc.nodes)) {
    if (node.componentSet && !node.component) add(node)
  }
  return features
}

function compactSearch(value: string) {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** Return local components ranked by text and visual/structure similarity. */
export function searchLocalComponents(editor: Editor, query: string, locale: InterfaceLocale | string, limit = 12): LocalComponentMatch[] {
  if (typeof limit !== 'number' || Number.isNaN(limit) || limit <= 0) return []
  const doc = editor.state.doc
  const copy = localeCopy(locale)
  const owners = componentLibraryOwners(doc.designSystem ?? emptySystem())
  const features = componentFeatures(doc)
  const trimmed = query.trim().toLowerCase()
  const compactQuery = compactSearch(trimmed)
  const tokens = trimmed.split(/[\s,，。;；/]+/).filter(Boolean)
  const matches: LocalComponentMatch[] = []
  for (const feature of features) {
    const node = feature.node
    const sourceId = owners.get(node.id) ?? null
    const library = sourceId ? doc.designSystem?.libraries?.[sourceId] : undefined
    const name = node.name || node.kind
    let score = 0
    if (!trimmed) score = 1
    else {
      const nameLower = name.toLowerCase()
      if (nameLower === trimmed) score += 20
      else if (nameLower.startsWith(trimmed)) score += 12
      else if (nameLower.includes(trimmed)) score += 7
      const haystackZh = feature.searchTextZh
      const haystackEn = feature.searchTextEn
      const compactZh = compactSearch(haystackZh)
      const compactEn = compactSearch(haystackEn)
      if (compactQuery && (compactZh.includes(compactQuery) || compactEn.includes(compactQuery))) score += 8
      for (const token of tokens) {
        if (!token) continue
        const tokenCompact = compactSearch(token)
        if (feature.tagsZh.some(tag => compactSearch(tag) === tokenCompact) || feature.tagsEn.some(tag => compactSearch(tag) === tokenCompact)) score += 7
        else if (feature.tagsZh.some(tag => compactSearch(tag).includes(tokenCompact)) || feature.tagsEn.some(tag => compactSearch(tag).includes(tokenCompact))) score += 4
        else if (haystackZh.includes(token) || haystackEn.includes(token)) score += 3
      }
      if (feature.colors.some(color => trimmed.includes(color))) score += 8
    }
    if (!trimmed || score > 0) matches.push({
      id: node.id,
      name,
      sourceId,
      sourceName: library?.name ?? copy.currentDocument,
      score,
      colors: feature.colors,
      tagsZh: feature.tagsZh,
      tagsEn: feature.tagsEn,
      detailZh: COPY['zh-CN'].detail(feature.colors.length, feature.tagsZh.length),
      detailEn: COPY.en.detail(feature.colors.length, feature.tagsEn.length),
      width: node.width,
      height: node.height,
    })
  }
  matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
  return Number.isFinite(limit) ? matches.slice(0, Math.floor(limit)) : matches
}

/** Bilingual visual/structure alias phrase for ⌘K component rows. */
export function componentVisualSearchAliases(editor: Editor, nodeId: string, locale: InterfaceLocale | string): string[] {
  const doc = editor.state.doc
  const node = doc.nodes[nodeId]
  if (!node) return []
  const feature = featureForDoc(doc, node)
  const resolved = normalizeLocale(locale)
  const copy = COPY[resolved]
  const localeTags: Readonly<Record<InterfaceLocale, string[]>> = { 'zh-CN': feature.tagsZh, en: feature.tagsEn }
  return [
    feature.tagsZh.join(' '),
    feature.tagsEn.join(' '),
    feature.colors.join(' '),
    copy.detail(feature.colors.length, localeTags[resolved].length),
  ].filter(Boolean)
}

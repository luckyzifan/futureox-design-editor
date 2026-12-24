/** Pure-local component search by name, visual features and structure.
 * Scans only nodes already present in the open document (including enabled
 * local libraries). Never calls the network or mutates the document. */
import type { Editor } from '../engine'
import type { DesignDocument, DesignNode } from '../model'
import type { InterfaceLocale } from '../interface-preference'
import { componentSources } from '../components'
import { componentLibraryOwners, emptySystem } from '../design-system'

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

const OTHER_LOCALE: Readonly<Record<InterfaceLocale, InterfaceLocale>> = { 'zh-CN': 'en', en: 'zh-CN' }

function localeCopy(locale: InterfaceLocale) {
  return COPY[locale] ?? COPY['zh-CN']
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

function featureForDoc(doc: DesignDocument, node: DesignNode, locale: InterfaceLocale): VisualFeature {
  const copy = localeCopy(locale)
  const tagsZh = new Set<string>()
  const tagsEn = new Set<string>()
  const colors = new Set<string>()
  let text = ''
  let childCount = 0
  let hasImage = false
  let hasStroke = false
  let hasShadow = false
  const walk = (current: DesignNode, depth: number) => {
    if (depth > 8) return
    childCount += current.children.length
    if (current.strokes.length) hasStroke = true
    if (current.effects.some(effect => effect.kind === 'shadow' || effect.kind === 'inner-shadow')) hasShadow = true
    for (const fill of current.fills) {
      if (!fill.visible) continue
      if (fill.kind === 'image') { hasImage = true; continue }
      if (fill.kind === 'solid' && typeof fill.color === 'string') colors.add(fill.color.toLowerCase())
    }
    if (current.kind === 'text' && current.text.trim()) {
      text += ` ${current.text.trim().slice(0, 120)}`
      tagsZh.add(copy.text)
      tagsEn.add(copy.text)
    }
    for (const childId of current.children) {
      const child = doc.nodes[childId]
      if (child) walk(child, depth + 1)
    }
  }
  walk(node, 0)
  const colorList = [...colors].slice(0, 12)
  for (const color of colorList) {
    const key = colorKey(color)
    if (!key) continue
    tagsZh.add(copy.colorNames[key])
    tagsEn.add(copy.colorNames[key])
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
    tagsZh.add(copy.rounded)
    tagsEn.add(copy.rounded)
    if (node.height > 0 && Math.max(...radii) >= node.height / 2 - 1) {
      tagsZh.add(copy.pill)
      tagsEn.add(copy.pill)
    }
  }
  const maxDim = Math.max(node.width, node.height)
  const isContainer = node.kind === 'frame' || node.kind === 'group' || node.kind === 'section'
  if (node.layout && node.layout.mode !== 'none') {
    tagsZh.add(copy.autoLayout)
    tagsEn.add(copy.autoLayout)
    if (node.layout.mode === 'horizontal') { tagsZh.add(copy.horizontal); tagsEn.add(copy.horizontal) }
    if (node.layout.mode === 'vertical') { tagsZh.add(copy.vertical); tagsEn.add(copy.vertical) }
    if (node.layout.mode === 'grid') { tagsZh.add(copy.grid); tagsEn.add(copy.grid) }
  }
  if (isContainer && node.width >= 160 && node.height >= 120) { tagsZh.add(copy.card); tagsEn.add(copy.card) }
  if (maxDim <= 64) { tagsZh.add(copy.icon); tagsEn.add(copy.icon) }
  if (node.width >= 48 && node.width <= 120 && Math.abs(node.width - node.height) <= 24 && (hasImage || node.kind === 'ellipse')) {
    tagsZh.add(copy.avatar); tagsEn.add(copy.avatar)
  }
  if (node.height <= 60 && node.width >= 72 && text.trim() && !isContainer) {
    tagsZh.add(copy.button); tagsEn.add(copy.button)
  }
  if (node.height >= 28 && node.height <= 64 && node.width >= 120 && !text.trim() && !isContainer) {
    tagsZh.add(copy.input); tagsEn.add(copy.input)
  }
  if (hasStroke) { tagsZh.add(copy.outlined); tagsEn.add(copy.outlined) }
  if (hasShadow) { tagsZh.add(copy.shadow); tagsEn.add(copy.shadow) }
  if (hasImage) { tagsZh.add(copy.image); tagsEn.add(copy.image) }
  if (childCount >= 3 && isContainer) { tagsZh.add(copy.list); tagsEn.add(copy.list) }
  const kindZh = copy.componentKind(node.kind)
  const kindEn = COPY.en.componentKind(node.kind)
  return {
    node,
    colors: colorList,
    tagsZh: [...tagsZh],
    tagsEn: [...tagsEn],
    searchTextZh: `${node.name} ${node.kind} ${kindZh} ${[...tagsZh].join(' ')} ${colorList.join(' ')} ${text}`.toLowerCase(),
    searchTextEn: `${node.name} ${node.kind} ${kindEn} ${[...tagsEn].join(' ')} ${colorList.join(' ')} ${text}`.toLowerCase(),
  }
}

function componentFeatures(doc: DesignDocument, locale: InterfaceLocale): VisualFeature[] {
  const seen = new Set<string>()
  const features: VisualFeature[] = []
  const add = (node: DesignNode) => {
    if (seen.has(node.id) || node.instanceOrigin) return
    seen.add(node.id)
    features.push(featureForDoc(doc, node, locale))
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
export function searchLocalComponents(editor: Editor, query: string, locale: InterfaceLocale, limit = 12): LocalComponentMatch[] {
  const doc = editor.state.doc
  const copy = localeCopy(locale)
  const owners = componentLibraryOwners(doc.designSystem ?? emptySystem())
  const features = componentFeatures(doc, locale)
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
      detailZh: copy.detail(feature.colors.length, feature.tagsZh.length),
      detailEn: copy.detail(feature.colors.length, feature.tagsEn.length),
      width: node.width,
      height: node.height,
    })
  }
  matches.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
  return matches.slice(0, Math.max(1, limit))
}

/** Bilingual visual/structure alias phrase for ⌘K component rows. */
export function componentVisualSearchAliases(editor: Editor, nodeId: string, locale: InterfaceLocale): string[] {
  const doc = editor.state.doc
  const node = doc.nodes[nodeId]
  if (!node) return []
  const feature = featureForDoc(doc, node, locale)
  const other = featureForDoc(doc, node, OTHER_LOCALE[locale] ?? 'zh-CN')
  const copy = localeCopy(locale)
  return [
    feature.tagsZh.join(' '),
    feature.tagsEn.join(' '),
    other.tagsZh.join(' '),
    other.tagsEn.join(' '),
    feature.colors.join(' '),
    copy.detail(feature.colors.length, feature.tagsZh.length),
  ].filter(Boolean)
}

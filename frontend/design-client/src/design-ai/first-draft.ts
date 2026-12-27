/** Local-only First Draft generator. Builds an editable starting frame from a
 * subject, screen type, visual theme and (optionally) a palette from a local
 * component library already present in the document. No model/network call is
 * made and the result commits through one undoable editor transaction. */
import { aiWriteBlocked } from './write-access'
import { truncateText } from './text-bounds'
import { commitPendingEdits } from '../pending-edits'
import type { Editor } from '../engine'
import { node, paint, stroke, type DesignDocument, type DesignNode } from '../model'
import type { InterfaceLocale } from '../interface-preference'

export type FirstDraftScreen = 'landing' | 'mobile' | 'dashboard'
export type FirstDraftTheme = 'clean' | 'editorial' | 'dark' | 'playful'

export type FirstDraftInput = {
  subject: string
  screen: FirstDraftScreen
  theme: FirstDraftTheme
  libraryId: string
}

export type FirstDraftLibraryOption = {
  id: string
  name: string
  detail: string
  componentCount: number
}

const COPY: Readonly<Record<InterfaceLocale, {
  title: string
  subject: string
  subjectPlaceholder: string
  screen: string
  theme: string
  library: string
  create: string
  cancel: string
  close: string
  subjectRequired: string
  readOnly: string
  devModeReadOnly: string
  createFailed: string
  localOnly: string
  changeLabel: string
  builtinLibrary: string
  builtinDetail: string
  libraryDetail: (count: number) => string
  screens: Record<FirstDraftScreen, string>
  themes: Record<FirstDraftTheme, string>
  brand: string
  nav: string[]
  heroSubtitle: (subject: string) => string
  primaryCta: string
  secondaryCta: string
  features: (subject: string) => { title: string; body: string }[]
  footer: (subject: string) => string
  mobileItems: string[]
  stats: string[]
  chartTitle: string
  chartRows: string[]
  componentsTitle: string
  frameSuffix: string
}>> = {
  'zh-CN': {
    title: 'First Draft 起稿',
    subject: '主题',
    subjectPlaceholder: '例如：秋日咖啡品牌落地页',
    screen: '画布类型',
    theme: '风格主题',
    library: '本地组件库',
    create: '生成草稿',
    cancel: '取消',
    close: '关闭 First Draft',
    subjectRequired: '请输入主题',
    readOnly: '只读文档无法修改',
    devModeReadOnly: '开发模式只能查看，不能修改文档',
    createFailed: '当前无法生成草稿，请稍后重试',
    localOnly: '完全基于本机模板、主题预设与文档内本地组件库生成可编辑图层，不调用模型或网络。',
    changeLabel: 'First Draft 起稿',
    builtinLibrary: '本地基础组件',
    builtinDetail: '内置可编辑基础图层',
    libraryDetail: count => `使用 ${count} 个本地组件`,
    screens: { landing: '桌面落地页 · 1440×900', mobile: '移动端页面 · 390×844', dashboard: '仪表盘 · 1280×800' },
    themes: { clean: '简洁清爽', editorial: '编辑杂志', dark: '深色科技', playful: '轻快活泼' },
    brand: '品牌',
    nav: ['产品', '案例', '定价', '关于'],
    heroSubtitle: subject => `为「${subject}」打造的清晰首屏：价值主张、行动按钮与可编辑内容模块。`,
    primaryCta: '立即开始',
    secondaryCta: '了解更多',
    features: subject => [
      { title: '核心价值', body: `用一句话说明「${subject}」为何值得选择。` },
      { title: '可信细节', body: '补充真实的数据、流程或客户反馈。' },
      { title: '行动入口', body: '放置清晰的下一步按钮或联系方式。' },
    ],
    footer: subject => `© ${subject} · 本地 First Draft 草稿`,
    mobileItems: ['今日推荐', '快速操作', '最近更新'],
    stats: ['活跃用户', '转化率', '平均时长'],
    chartTitle: '本周趋势',
    chartRows: ['周一', '周二', '周三', '周四', '周五'],
    componentsTitle: '本地组件',
    frameSuffix: 'First Draft',
  },
  en: {
    title: 'First Draft',
    subject: 'Subject',
    subjectPlaceholder: 'For example: autumn coffee brand landing page',
    screen: 'Screen',
    theme: 'Theme',
    library: 'Local library',
    create: 'Create draft',
    cancel: 'Cancel',
    close: 'Close First Draft',
    subjectRequired: 'Enter a subject',
    readOnly: 'Read-only document cannot be modified',
    devModeReadOnly: 'Dev Mode is view-only; documents cannot be modified',
    createFailed: 'Cannot create a draft right now',
    localOnly: 'Builds editable layers from local templates, theme presets and local component libraries already in this document. No model or network request is made.',
    changeLabel: 'First Draft',
    builtinLibrary: 'Local basic components',
    builtinDetail: 'Built-in editable starter layers',
    libraryDetail: count => `Uses ${count} local components`,
    screens: { landing: 'Desktop landing · 1440×900', mobile: 'Mobile screen · 390×844', dashboard: 'Dashboard · 1280×800' },
    themes: { clean: 'Clean', editorial: 'Editorial', dark: 'Dark tech', playful: 'Playful' },
    brand: 'Brand',
    nav: ['Product', 'Work', 'Pricing', 'About'],
    heroSubtitle: subject => `A clear opening screen for “${subject}”: value proposition, calls to action, and editable content blocks.`,
    primaryCta: 'Get started',
    secondaryCta: 'Learn more',
    features: subject => [
      { title: 'Core value', body: `Explain in one line why “${subject}” is worth choosing.` },
      { title: 'Trusted detail', body: 'Add real numbers, process steps, or customer feedback.' },
      { title: 'Next action', body: 'Place a clear next-step button or contact path.' },
    ],
    footer: subject => `© ${subject} · local First Draft`,
    mobileItems: ['Today', 'Quick actions', 'Recent updates'],
    stats: ['Active users', 'Conversion', 'Avg. time'],
    chartTitle: 'Weekly trend',
    chartRows: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
    componentsTitle: 'Local components',
    frameSuffix: 'First Draft',
  },
}

type Palette = { canvas: string; surface: string; text: string; muted: string; accent: string; accentText: string; border: string; soft: string }

const THEMES: Readonly<Record<FirstDraftTheme, Palette>> = {
  clean: { canvas: '#ffffff', surface: '#f8fafc', text: '#0f172a', muted: '#64748b', accent: '#2563eb', accentText: '#ffffff', border: '#e2e8f0', soft: '#dbeafe' },
  editorial: { canvas: '#f8f3ea', surface: '#fffdf8', text: '#2b2118', muted: '#786552', accent: '#b45309', accentText: '#ffffff', border: '#e4d8c4', soft: '#f3e5cd' },
  dark: { canvas: '#0b1220', surface: '#111c2f', text: '#f8fafc', muted: '#94a3b8', accent: '#38bdf8', accentText: '#082f49', border: '#1e293b', soft: '#172554' },
  playful: { canvas: '#fff7ed', surface: '#ffffff', text: '#3b0764', muted: '#7e5f93', accent: '#ec4899', accentText: '#ffffff', border: '#f5d0e6', soft: '#fce7f3' },
}

const SCREEN_SIZE: Readonly<Record<FirstDraftScreen, { width: number; height: number }>> = {
  landing: { width: 1440, height: 900 },
  mobile: { width: 390, height: 844 },
  dashboard: { width: 1280, height: 800 },
}

const LOCALE_KEY: Readonly<Record<InterfaceLocale, 'zh-CN' | 'en'>> = { 'zh-CN': 'zh-CN', en: 'en' }

function copyFor(locale: InterfaceLocale) {
  return COPY[LOCALE_KEY[locale] ?? 'zh-CN']
}

function validHex(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : null
}

function firstSolidColor(doc: DesignDocument, nodeId: string): string | null {
  const seen = new Set<string>()
  const queue = [nodeId]
  while (queue.length && seen.size < 64) {
    const id = queue.shift()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const current = doc.nodes[id]
    if (!current || current.visible === false) continue
    for (const fill of current.fills) {
      if (fill.visible === false || fill.kind !== 'solid') continue
      const color = validHex(fill.color)
      if (color) return color
    }
    for (const child of current.children) queue.push(child)
  }
  return null
}

type ResolvedLibrary = {
  option: FirstDraftLibraryOption
  accent: string | null
  componentNames: string[]
}

function resolveLibrary(editor: Editor, libraryId: string, locale: InterfaceLocale): ResolvedLibrary {
  const text = copyFor(locale)
  const doc = editor.state.doc
  if (libraryId.startsWith('library:')) {
    const id = libraryId.slice('library:'.length)
    const library = doc.designSystem?.libraries?.[id]
    if (library) {
      const ids = [...library.componentIds, ...Object.values(library.nodeMap ?? {})]
      let accent: string | null = null
      const componentNames: string[] = []
      for (const componentId of ids) {
        const component = doc.nodes[componentId]
        if (!component) continue
        if (!accent) accent = firstSolidColor(doc, componentId)
        if (componentNames.length < 3 && component.name) componentNames.push(component.name)
      }
      if (!componentNames.length) {
        for (const entry of Object.keys(library.nodeMap ?? {}).slice(0, 3)) componentNames.push(entry)
      }
      return {
        option: { id: libraryId, name: library.name, detail: text.libraryDetail(Math.max(library.componentIds.length, Object.keys(library.nodeMap ?? {}).length)), componentCount: Math.max(library.componentIds.length, Object.keys(library.nodeMap ?? {}).length) },
        accent,
        componentNames,
      }
    }
  }
  return {
    option: { id: 'local-basic', name: text.builtinLibrary, detail: text.builtinDetail, componentCount: 0 },
    accent: null,
    componentNames: [],
  }
}

export function firstDraftLibraries(editor: Editor, locale: InterfaceLocale): FirstDraftLibraryOption[] {
  const text = copyFor(locale)
  const options: FirstDraftLibraryOption[] = [
    { id: 'local-basic', name: text.builtinLibrary, detail: text.builtinDetail, componentCount: 0 },
  ]
  for (const [id, library] of Object.entries(editor.state.doc.designSystem?.libraries ?? {})) {
    const count = Math.max(library.componentIds.length, Object.keys(library.nodeMap ?? {}).length)
    if (count <= 0) continue
    options.push({ id: `library:${id}`, name: library.name, detail: text.libraryDetail(count), componentCount: count })
  }
  return options
}

export function firstDraftCopy(locale: InterfaceLocale) {
  const text = copyFor(locale)
  return {
    title: text.title,
    subject: text.subject,
    subjectPlaceholder: text.subjectPlaceholder,
    screen: text.screen,
    theme: text.theme,
    library: text.library,
    create: text.create,
    cancel: text.cancel,
    close: text.close,
    subjectRequired: text.subjectRequired,
    readOnly: text.readOnly,
    devModeReadOnly: text.devModeReadOnly,
    createFailed: text.createFailed,
    localOnly: text.localOnly,
    screens: [
      { value: 'landing' as const, label: text.screens.landing },
      { value: 'mobile' as const, label: text.screens.mobile },
      { value: 'dashboard' as const, label: text.screens.dashboard },
    ],
    themes: [
      { value: 'clean' as const, label: text.themes.clean },
      { value: 'editorial' as const, label: text.themes.editorial },
      { value: 'dark' as const, label: text.themes.dark },
      { value: 'playful' as const, label: text.themes.playful },
    ],
  }
}

/** Build and commit one editable draft frame. Returns the root frame id, or
 * undefined when the editor is busy or the input is invalid. */
export function createFirstDraft(editor: Editor, input: FirstDraftInput, locale: InterfaceLocale): string | undefined {
  const subject = truncateText(input.subject.trim(), 120)
  if (!subject || aiWriteBlocked(editor) || editor.state.busy || editor.interactionActive) return undefined
  if (!commitPendingEdits(editor) || aiWriteBlocked(editor) || editor.state.busy || editor.interactionActive) return undefined
  const text = copyFor(locale)
  const resolved = resolveLibrary(editor, input.libraryId, locale)
  const palette = { ...THEMES[input.theme], ...(resolved.accent ? { accent: resolved.accent } : {}) }
  const size = SCREEN_SIZE[input.screen]
  const pageId = editor.state.page
  let frameId = ''
  const result = editor.change(text.changeLabel, draft => {
    const page = draft.pages.find(item => item.id === pageId)
    if (!page) throw new Error('Draft page is unavailable')
    let maxRight = 0
    let found = false
    for (const rootId of page.children) {
      const root = draft.nodes[rootId]
      if (!root) continue
      const right = root.transform[4] + root.width
      if (Number.isFinite(right)) {
        maxRight = found ? Math.max(maxRight, right) : right
        found = true
      }
    }
    const originX = found ? maxRight + 120 : 0
    const frame = addNode(draft, node('frame', originX, 0, size.width, size.height), undefined, page.children)
    frame.name = `${subject} · ${text.frameSuffix}`
    frame.fills = [paint(palette.canvas)]
    frame.clip = true
    frame.radii = [16, 16, 16, 16]
    frameId = frame.id

    const rect = (parent: DesignNode, x: number, y: number, width: number, height: number, fill: string, name: string, radius = 0, border?: string) => {
      const item = addNode(draft, node('rectangle', x, y, width, height), parent, parent.children)
      item.name = name
      item.fills = fill ? [paint(fill)] : []
      item.strokes = border ? [stroke(border, 1)] : []
      item.radii = [radius, radius, radius, radius]
      return item
    }
    const label = (parent: DesignNode, x: number, y: number, width: number, height: number, content: string, fontSize: number, color: string, name: string) => {
      const item = addNode(draft, node('text', x, y, width, height), parent, parent.children)
      item.name = name
      item.text = content
      item.fontSize = fontSize
      item.fills = [paint(color)]
      return item
    }

    if (input.screen === 'landing') {
      rect(frame, 48, 40, 1344, 56, palette.surface, 'Navigation', 14, palette.border)
      label(frame, 72, 54, 200, 28, text.brand, 20, palette.text, 'Brand')
      text.nav.forEach((item, index) => label(frame, 620 + index * 100, 58, 90, 20, item, 14, palette.muted, `Nav ${index + 1}`))
      rect(frame, 1260, 50, 104, 36, palette.accent, 'Nav CTA', 18)
      label(frame, 1284, 58, 72, 20, text.primaryCta, 13, palette.accentText, 'Nav CTA label')
      label(frame, 48, 160, 900, 120, subject, 64, palette.text, 'Hero title')
      label(frame, 48, 290, 760, 64, text.heroSubtitle(subject), 20, palette.muted, 'Hero subtitle')
      rect(frame, 48, 380, 168, 52, palette.accent, 'Primary button', 14)
      label(frame, 76, 394, 130, 24, text.primaryCta, 15, palette.accentText, 'Primary CTA label')
      rect(frame, 232, 380, 148, 52, palette.surface, 'Secondary button', 14, palette.border)
      label(frame, 258, 394, 110, 24, text.secondaryCta, 15, palette.text, 'Secondary CTA label')
      rect(frame, 880, 150, 512, 320, palette.soft, 'Hero visual', 24, palette.border)
      rect(frame, 920, 200, 432, 220, palette.surface, 'Hero visual card', 18, palette.border)
      label(frame, 948, 230, 300, 34, text.brand, 22, palette.text, 'Hero visual title')
      rect(frame, 948, 286, 260, 12, palette.soft, 'Hero visual line 1', 6)
      rect(frame, 948, 312, 200, 12, palette.soft, 'Hero visual line 2', 6)
      text.features(subject).forEach((feature, index) => {
        const x = 48 + index * 454
        rect(frame, x, 560, 432, 216, palette.surface, `Feature card ${index + 1}`, 18, palette.border)
        label(frame, x + 24, 586, 360, 28, feature.title, 20, palette.text, `Feature title ${index + 1}`)
        label(frame, x + 24, 626, 380, 64, feature.body, 15, palette.muted, `Feature body ${index + 1}`)
      })
      label(frame, 48, 824, 700, 24, text.footer(subject), 13, palette.muted, 'Footer')
      const chips = resolved.componentNames.slice(0, 3)
      if (chips.length) {
        label(frame, 940, 824, 180, 20, text.componentsTitle, 12, palette.muted, 'Local library label')
        chips.forEach((name, index) => {
          rect(frame, 1120 + index * 78, 814, 72, 28, palette.soft, `Library chip ${index + 1}`, 14)
          label(frame, 1128 + index * 78, 820, 58, 16, truncateText(name, 10), 10, palette.text, `Library chip label ${index + 1}`)
        })
      }
    } else if (input.screen === 'mobile') {
      label(frame, 20, 28, 120, 22, text.brand, 16, palette.text, 'Brand')
      label(frame, 20, 84, 350, 84, subject, 32, palette.text, 'Hero title')
      label(frame, 20, 178, 340, 60, text.heroSubtitle(subject), 14, palette.muted, 'Hero subtitle')
      rect(frame, 20, 254, 350, 52, palette.accent, 'Primary button', 14)
      label(frame, 44, 268, 240, 24, text.primaryCta, 15, palette.accentText, 'Primary CTA label')
      text.mobileItems.forEach((item, index) => {
        const y = 336 + index * 108
        rect(frame, 20, y, 350, 92, palette.surface, `Mobile card ${index + 1}`, 16, palette.border)
        rect(frame, 36, y + 16, 60, 60, palette.soft, `Mobile card thumb ${index + 1}`, 12)
        label(frame, 112, y + 24, 220, 24, item, 16, palette.text, `Mobile card title ${index + 1}`)
        rect(frame, 112, y + 58, 160, 10, palette.border, `Mobile card line ${index + 1}`, 5)
      })
      rect(frame, 0, 748, 390, 96, palette.surface, 'Bottom navigation', 0, palette.border)
      rect(frame, 20, 792, 350, 36, palette.accent, 'Bottom CTA', 18)
      label(frame, 148, 800, 120, 20, text.primaryCta, 13, palette.accentText, 'Bottom CTA label')
    } else {
      rect(frame, 0, 0, 240, 800, palette.surface, 'Sidebar', 0, palette.border)
      label(frame, 24, 28, 160, 28, text.brand, 18, palette.text, 'Brand')
      text.nav.forEach((item, index) => {
        rect(frame, 20, 96 + index * 52, 200, 40, index === 0 ? palette.soft : palette.surface, `Sidebar item ${index + 1}`, 10)
        label(frame, 36, 106 + index * 52, 150, 20, item, 14, index === 0 ? palette.text : palette.muted, `Sidebar label ${index + 1}`)
      })
      label(frame, 280, 36, 700, 48, subject, 34, palette.text, 'Dashboard title')
      label(frame, 280, 88, 640, 24, text.heroSubtitle(subject), 14, palette.muted, 'Dashboard subtitle')
      text.stats.forEach((stat, index) => {
        const x = 280 + index * 316
        rect(frame, x, 144, 292, 116, palette.surface, `Stat card ${index + 1}`, 16, palette.border)
        label(frame, x + 20, 162, 200, 22, stat, 14, palette.muted, `Stat label ${index + 1}`)
        label(frame, x + 20, 192, 200, 40, `${[1284, 7.4, 4.2][index] ?? 0}`, 28, palette.text, `Stat value ${index + 1}`)
      })
      rect(frame, 280, 292, 592, 440, palette.surface, 'Chart card', 18, palette.border)
      label(frame, 306, 318, 300, 26, text.chartTitle, 18, palette.text, 'Chart title')
      text.chartRows.forEach((row, index) => {
        const y = 372 + index * 64
        label(frame, 306, y, 80, 20, row, 13, palette.muted, `Chart row label ${index + 1}`)
        rect(frame, 390, y + 2, 180 + index * 56, 18, index === 4 ? palette.accent : palette.soft, `Chart bar ${index + 1}`, 9)
      })
      rect(frame, 904, 292, 320, 440, palette.surface, 'List card', 18, palette.border)
      label(frame, 928, 318, 240, 26, text.componentsTitle, 18, palette.text, 'List title')
      ;(resolved.componentNames.length ? resolved.componentNames : text.mobileItems).slice(0, 4).forEach((name, index) => {
        rect(frame, 928, 366 + index * 74, 272, 58, palette.soft, `List item ${index + 1}`, 12)
        label(frame, 946, 384 + index * 74, 220, 22, truncateText(name, 22), 14, palette.text, `List item label ${index + 1}`)
      })
    }
  })
  if (result.status !== 'committed' || !frameId) return undefined
  editor.select([frameId])
  if (typeof editor.requestReveal === 'function') editor.requestReveal([frameId])
  return frameId
}

function addNode(doc: DesignDocument, item: DesignNode, parent: DesignNode | undefined, children: string[]) {
  doc.nodes[item.id] = item
  if (parent) parent.children.push(item.id)
  else children.push(item.id)
  return item
}

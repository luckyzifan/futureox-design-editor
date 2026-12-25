import { emptySystem } from './design-system'
import { currentNewDocumentColorProfile, type InterfaceLocale, type SketchNewDocumentColorProfile } from './interface-preference'
import { blankForLocale, defaultTextStyle, node, paint, stroke, validateDocument, type DesignDocument, type DesignNode } from './model'

export type DesignTemplateEntry = {
  id: string
  name: Record<InterfaceLocale, string>
  description: Record<InterfaceLocale, string>
}

/** Original, self-contained product templates shipped with the desktop client.
 * They are ordinary editable documents: no network fetch, hosted asset or
 * third-party artwork is involved. */
export const designTemplateLibrary: readonly DesignTemplateEntry[] = [
  {
    id: 'design-mobile-banking',
    name: { 'zh-CN': '移动银行 App', en: 'Mobile Banking App' },
    description: { 'zh-CN': '账户总览、快捷操作与交易列表', en: 'Account overview, quick actions and transactions' },
  },
  {
    id: 'design-saas-dashboard',
    name: { 'zh-CN': 'SaaS 数据仪表盘', en: 'SaaS Analytics Dashboard' },
    description: { 'zh-CN': '侧边导航、指标卡片与趋势面板', en: 'Sidebar, metric cards and trend panels' },
  },
  {
    id: 'design-landing-page',
    name: { 'zh-CN': '产品落地页', en: 'Product Landing Page' },
    description: { 'zh-CN': '首屏、功能亮点与行动号召', en: 'Hero, feature highlights and calls to action' },
  },
  {
    id: 'design-onboarding-flow',
    name: { 'zh-CN': '新手引导流程', en: 'Onboarding Flow' },
    description: { 'zh-CN': '三步引导画框与进度指示', en: 'Three-step onboarding frames with progress' },
  },
] as const

export const designTemplates = designTemplateLibrary
export const finishedHomeTemplates = designTemplateLibrary

export function designTemplateEntry(id: string) {
  return designTemplateLibrary.find(entry => entry.id === id)
}

export function designTemplateSummaries(locale: InterfaceLocale = 'zh-CN') {
  return designTemplateLibrary.map(entry => ({
    id: entry.id,
    name: entry.name[locale],
    description: entry.description[locale],
  }))
}

function append(document: DesignDocument, parent: DesignNode | undefined, item: DesignNode) {
  item.name ||= item.kind
  document.nodes[item.id] = item
  ;(parent ? parent.children : document.pages[0].children).push(item.id)
  return item
}

function frame(document: DesignDocument, parent: DesignNode | undefined, x: number, y: number, width: number, height: number, name: string, fill: string, radius = 0, border?: string) {
  const item = append(document, parent, node('frame', x, y, width, height))
  item.name = name
  item.blend = 'pass-through'
  item.fills = fill ? [paint(fill)] : []
  item.strokes = border ? [stroke(border, 1)] : []
  item.radii = [radius, radius, radius, radius]
  item.clip = true
  return item
}

function rect(document: DesignDocument, parent: DesignNode, x: number, y: number, width: number, height: number, name: string, fill: string, radius = 0, border?: string) {
  const item = append(document, parent, node('rectangle', x, y, width, height))
  item.name = name
  item.fills = fill ? [paint(fill)] : []
  item.strokes = border ? [stroke(border, 1)] : []
  item.radii = [radius, radius, radius, radius]
  return item
}

function circle(document: DesignDocument, parent: DesignNode, x: number, y: number, size: number, name: string, fill: string) {
  const item = append(document, parent, node('ellipse', x, y, size, size))
  item.name = name
  item.fills = [paint(fill)]
  item.strokes = []
  return item
}

function label(document: DesignDocument, parent: DesignNode, x: number, y: number, width: number, height: number, text: string, size: number, color: string, name: string, weight = 400) {
  const item = append(document, parent, node('text', x, y, width, height))
  item.name = name
  item.text = text
  item.fontSize = size
  item.textStyle = { ...defaultTextStyle(), weight }
  item.fills = [paint(color)]
  return item
}

function baseSystem(document: DesignDocument, palette: { accent: string; surface: string; ink: string; muted: string }) {
  const system = (document.designSystem = emptySystem())
  system.collections.SketchColors = { name: 'Colors', modes: ['Default'], defaultMode: 'Default' }
  system.activeModes.SketchColors = 'Default'
  system.variables.accent = { name: 'Brand/Accent', collection: 'SketchColors', kind: 'color', values: { Default: palette.accent } }
  system.variables.surface = { name: 'Surface/Card', collection: 'SketchColors', kind: 'color', values: { Default: palette.surface } }
  system.variables.ink = { name: 'Text/Primary', collection: 'SketchColors', kind: 'color', values: { Default: palette.ink } }
  system.variables.muted = { name: 'Text/Muted', collection: 'SketchColors', kind: 'color', values: { Default: palette.muted } }
  system.styles.title = { name: 'Type/Title', kind: 'text', value: { ...defaultTextStyle(), fontSize: 24, weight: 700 } }
  system.styles.body = { name: 'Type/Body', kind: 'text', value: { ...defaultTextStyle(), fontSize: 14 } }
  document.schemaVersion = Math.max(document.schemaVersion, 4) as DesignDocument['schemaVersion']
}

function mobileBanking(locale: InterfaceLocale, colorProfile: SketchNewDocumentColorProfile | undefined) {
  const en = locale === 'en'
  const document = blankForLocale(locale, en ? 'Mobile Banking App' : '移动银行 App', colorProfile)
  baseSystem(document, { accent: '#3157e8', surface: '#ffffff', ink: '#172033', muted: '#687386' })
  const board = frame(document, undefined, 0, 0, 390, 844, en ? 'Account overview' : '账户总览', '#f3f6ff')
  const hero = frame(document, board, 20, 28, 350, 210, 'Balance card', '#3157e8', 28)
  label(document, hero, 24, 22, 180, 20, en ? 'Total balance' : '总资产', 13, '#dfe7ff', 'Balance label')
  label(document, hero, 24, 50, 260, 46, '$24,860.50', 34, '#ffffff', 'Balance', 700)
  rect(document, hero, 24, 126, 140, 44, en ? 'Send' : '转账', '#ffffff', 14)
  label(document, hero, 48, 139, 100, 20, en ? 'Send' : '转账', 13, '#3157e8', 'Send label', 600)
  rect(document, hero, 176, 126, 132, 44, en ? 'Request' : '收款', '#5b79f0', 14)
  label(document, hero, 200, 139, 100, 20, en ? 'Request' : '收款', 13, '#ffffff', 'Request label', 600)
  const actions = frame(document, board, 20, 258, 350, 88, 'Quick actions', '#ffffff', 20, '#e3e9f8')
  for (let index = 0; index < 4; index++) {
    const x = 14 + index * 84
    circle(document, actions, x + 14, 14, 36, `Action icon ${index + 1}`, index === 0 ? '#3157e8' : '#edf1fb')
    label(document, actions, x, 58, 72, 18, [en ? 'Top up' : '充值', en ? 'Cards' : '卡片', en ? 'Bills' : '账单', en ? 'More' : '更多'][index], 11, '#4d5a70', `Action ${index + 1}`)
  }
  label(document, board, 24, 374, 200, 24, en ? 'Recent activity' : '最近交易', 18, '#172033', 'Activity heading', 700)
  const rows = en ? [['Coffee Lab', '-$6.40'], ['Monthly salary', '+$4,800'], ['Cloud storage', '-$12.00']] : [['街角咖啡', '-¥32.00'], ['本月工资', '+¥18,500'], ['云端存储', '-¥68.00']]
  rows.forEach(([name, amount], index) => {
    const row = frame(document, board, 20, 410 + index * 88, 350, 72, name, '#ffffff', 18, '#e3e9f8')
    circle(document, row, 16, 18, 36, `${name} icon`, index === 1 ? '#dff7eb' : '#e8edff')
    label(document, row, 66, 16, 170, 22, name, 14, '#172033', 'Merchant', 600)
    label(document, row, 66, 40, 170, 18, en ? 'Today · Card' : '今天 · 银行卡', 11, '#7b8799', 'Meta')
    label(document, row, 238, 24, 96, 24, amount, 14, amount.startsWith('-') ? '#172033' : '#178a55', 'Amount', 600)
  })
  return validateDocument(document)
}

function saasDashboard(locale: InterfaceLocale, colorProfile: SketchNewDocumentColorProfile | undefined) {
  const en = locale === 'en'
  const document = blankForLocale(locale, en ? 'SaaS Analytics Dashboard' : 'SaaS 数据仪表盘', colorProfile)
  baseSystem(document, { accent: '#0f9f8f', surface: '#ffffff', ink: '#15202f', muted: '#627083' })
  const board = frame(document, undefined, 0, 0, 1440, 900, en ? 'Workspace overview' : '工作区总览', '#f4f7f9')
  const sidebar = frame(document, board, 0, 0, 248, 900, 'Sidebar', '#10263b')
  circle(document, sidebar, 28, 30, 32, 'Logo mark', '#0f9f8f')
  label(document, sidebar, 72, 34, 150, 24, 'Northstar', 18, '#ffffff', 'Brand', 700)
  const nav = en ? ['Overview', 'Reports', 'Customers', 'Billing', 'Settings'] : ['总览', '报告', '客户', '账单', '设置']
  nav.forEach((item, index) => {
    if (index === 0) rect(document, sidebar, 16, 104, 216, 44, item, '#1e425d', 12)
    label(document, sidebar, 32, 118 + index * 54, 180, 20, item, 14, index === 0 ? '#ffffff' : '#9db2c6', `Nav ${index + 1}`, index === 0 ? 600 : 400)
  })
  label(document, board, 288, 36, 420, 36, en ? 'Overview' : '总览', 28, '#15202f', 'Page heading', 700)
  rect(document, board, 1232, 36, 168, 40, en ? 'Export report' : '导出报告', '#0f9f8f', 10)
  label(document, board, 1260, 48, 130, 20, en ? 'Export report' : '导出报告', 13, '#ffffff', 'Export label', 600)
  const metrics = en ? [['Revenue', '$128.4k', '+12.5%'], ['Active users', '18,240', '+8.1%'], ['Conversion', '4.86%', '+1.2%']] : [['收入', '¥928k', '+12.5%'], ['活跃用户', '18,240', '+8.1%'], ['转化率', '4.86%', '+1.2%']]
  metrics.forEach(([name, value, delta], index) => {
    const card = frame(document, board, 288 + index * 392, 108, 368, 156, name, '#ffffff', 18, '#e1e8ee')
    label(document, card, 24, 22, 180, 20, name, 13, '#627083', 'Metric label')
    label(document, card, 24, 54, 220, 42, value, 30, '#15202f', 'Metric value', 700)
    label(document, card, 24, 112, 120, 18, delta, 12, '#0f8f68', 'Metric trend', 600)
    rect(document, card, 224, 104, 120, 32, en ? 'View' : '查看', '#eef7f5', 8)
  })
  const chart = frame(document, board, 288, 296, 736, 368, 'Revenue chart', '#ffffff', 18, '#e1e8ee')
  label(document, chart, 24, 22, 240, 22, en ? 'Monthly recurring revenue' : '月度经常性收入', 16, '#15202f', 'Chart title', 600)
  const heights = [88, 120, 104, 164, 142, 208, 190, 232, 216, 256]
  heights.forEach((height, index) => rect(document, chart, 36 + index * 67, 312 - height, 34, height, `Bar ${index + 1}`, index === heights.length - 1 ? '#0f9f8f' : '#bfe4df', 8))
  const activity = frame(document, board, 1056, 296, 344, 368, 'Activity', '#ffffff', 18, '#e1e8ee')
  label(document, activity, 22, 22, 200, 22, en ? 'Latest activity' : '最新动态', 16, '#15202f', 'Activity title', 600)
  for (let index = 0; index < 4; index++) {
    circle(document, activity, 22, 76 + index * 66, 32, `Avatar ${index + 1}`, ['#dff3ef', '#e9eefc', '#fff0da', '#f4e5f8'][index])
    label(document, activity, 66, 74 + index * 66, 230, 18, en ? `Workspace update ${index + 1}` : `工作区更新 ${index + 1}`, 13, '#243247', 'Update title')
    label(document, activity, 66, 96 + index * 66, 230, 16, en ? '2 minutes ago' : '2 分钟前', 11, '#7a8798', 'Update time')
  }
  return validateDocument(document)
}

function landingPage(locale: InterfaceLocale, colorProfile: SketchNewDocumentColorProfile | undefined) {
  const en = locale === 'en'
  const document = blankForLocale(locale, en ? 'Product Landing Page' : '产品落地页', colorProfile)
  baseSystem(document, { accent: '#7c4dff', surface: '#ffffff', ink: '#17162b', muted: '#67657c' })
  const board = frame(document, undefined, 0, 0, 1440, 1024, en ? 'Product landing' : '产品落地页', '#fbfaff')
  const nav = frame(document, board, 0, 0, 1440, 84, 'Navigation', '#ffffff', 0, '#ece9f8')
  circle(document, nav, 96, 26, 32, 'Logo mark', '#7c4dff')
  label(document, nav, 140, 30, 160, 24, 'Orbit', 20, '#17162b', 'Brand', 700)
  const links = en ? ['Product', 'Solutions', 'Pricing', 'Docs'] : ['产品', '方案', '定价', '文档']
  links.forEach((item, index) => label(document, nav, 760 + index * 96, 32, 90, 20, item, 14, '#4d4b63', `Nav ${index + 1}`))
  rect(document, nav, 1216, 22, 128, 40, en ? 'Start free' : '免费开始', '#7c4dff', 10)
  label(document, nav, 1240, 34, 110, 18, en ? 'Start free' : '免费开始', 13, '#ffffff', 'Nav CTA', 600)
  label(document, board, 96, 196, 560, 26, en ? 'DESIGN WORKSPACE' : '设计工作空间', 13, '#7c4dff', 'Eyebrow', 700)
  label(document, board, 96, 238, 620, 160, en ? 'Turn bold ideas into\nshipped products.' : '把大胆想法\n变成可交付产品。', 52, '#17162b', 'Hero headline', 700)
  label(document, board, 96, 430, 520, 64, en ? 'Plan, design and hand off in one focused local workspace. No account required.' : '在一个专注的本地工作空间完成规划、设计与交付，无需账号。', 17, '#67657c', 'Hero body')
  rect(document, board, 96, 532, 168, 52, en ? 'Start for free' : '免费开始', '#7c4dff', 12)
  label(document, board, 126, 548, 128, 20, en ? 'Start for free' : '免费开始', 15, '#ffffff', 'Primary CTA', 600)
  rect(document, board, 280, 532, 156, 52, en ? 'View demo' : '查看演示', '#ffffff', 12, '#dcd7ee')
  label(document, board, 314, 548, 110, 20, en ? 'View demo' : '查看演示', 15, '#4d4b63', 'Secondary CTA', 600)
  const preview = frame(document, board, 760, 172, 584, 440, 'Product preview', '#1e1838', 24)
  rect(document, preview, 24, 24, 536, 56, 'Toolbar', '#2c2450', 12)
  circle(document, preview, 44, 42, 18, 'Tool dot 1', '#ff7a8a')
  circle(document, preview, 72, 42, 18, 'Tool dot 2', '#ffd166')
  circle(document, preview, 100, 42, 18, 'Tool dot 3', '#63e6be')
  rect(document, preview, 24, 104, 148, 312, 'Sidebar', '#2a2249', 14)
  rect(document, preview, 196, 104, 364, 168, 'Canvas card', '#ffffff', 14)
  label(document, preview, 222, 128, 220, 26, en ? 'Launch checklist' : '发布清单', 18, '#17162b', 'Preview title', 600)
  for (let index = 0; index < 3; index++) {
    circle(document, preview, 222 + index * 88, 180, 20, `Step ${index + 1}`, index === 0 ? '#7c4dff' : '#d9d3f2')
    rect(document, preview, 222 + index * 88, 216, 64, 10, `Step line ${index + 1}`, '#d9d3f2', 5)
  }
  rect(document, preview, 196, 296, 174, 120, 'Stat card', '#f1edff', 14)
  rect(document, preview, 386, 296, 174, 120, 'Files card', '#2a2249', 14)
  const featureTitles = en ? ['Local-first files', 'Reusable systems', 'Handoff clarity'] : ['本地优先文件', '可复用设计系统', '清晰交付']
  const featureBodies = en ? ['Your documents stay on this computer.', 'Build components, styles and templates once.', 'Inspect every layer with exact values.'] : ['文档保存在这台电脑上。', '一次搭建组件、样式与模板。', '用精确数值检查每个图层。']
  featureTitles.forEach((title, index) => {
    const card = frame(document, board, 96 + index * 424, 700, 384, 196, title, '#ffffff', 18, '#e8e3f6')
    circle(document, card, 24, 24, 44, `${title} icon`, '#f0eaff')
    label(document, card, 24, 86, 300, 26, title, 18, '#17162b', 'Feature title', 600)
    label(document, card, 24, 124, 330, 48, featureBodies[index], 14, '#67657c', 'Feature body')
  })
  return validateDocument(document)
}

function onboardingFlow(locale: InterfaceLocale, colorProfile: SketchNewDocumentColorProfile | undefined) {
  const en = locale === 'en'
  const document = blankForLocale(locale, en ? 'Onboarding Flow' : '新手引导流程', colorProfile)
  baseSystem(document, { accent: '#ff7a45', surface: '#ffffff', ink: '#1e2534', muted: '#6e7788' })
  const steps = en ? [
    ['Welcome', 'Meet your new workspace'],
    ['Choose a focus', 'Pick the templates you need most'],
    ['You are ready', 'Create your first local document'],
  ] : [
    ['欢迎使用', '认识你的新工作空间'],
    ['选择关注方向', '挑选最常用的模板类型'],
    ['准备就绪', '创建你的第一个本地文档'],
  ]
  steps.forEach(([title, body], index) => {
    const x = index * 470
    const board = frame(document, undefined, x, 0, 390, 844, `Step ${index + 1} · ${title}`, '#fff8f4')
    rect(document, board, 24, 28, 342, 8, 'Progress track', '#ffe0d2', 4)
    rect(document, board, 24, 28, 342 * ((index + 1) / steps.length), 8, 'Progress value', '#ff7a45', 4)
    const illustration = frame(document, board, 44, 120, 302, 302, 'Illustration', index === 0 ? '#ff7a45' : index === 1 ? '#ffd166' : '#4ecdc4', 42)
    for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
      if (row === 1 && col === 1) circle(document, illustration, 107, 107, 88, 'Focus orb', '#ffffff')
      else rect(document, illustration, 46 + col * 78, 56 + row * 78, 52, 52, `Tile ${row * 3 + col + 1}`, '#ffffff', 14)
    }
    label(document, board, 44, 478, 302, 76, title, 30, '#1e2534', 'Step title', 700)
    label(document, board, 44, 566, 302, 52, body, 16, '#6e7788', 'Step body')
    circle(document, board, 174, 686, 42, 'Primary action', '#1e2534')
    if (index > 0) label(document, board, 44, 696, 120, 20, en ? 'Back' : '上一步', 14, '#6e7788', 'Back action', 600)
    label(document, board, 246, 696, 120, 20, index === steps.length - 1 ? (en ? 'Start' : '开始') : (en ? 'Next' : '下一步'), 14, '#ff7a45', 'Next action', 600)
  })
  return validateDocument(document)
}

export function documentFromDesignTemplate(
  id: string,
  locale: InterfaceLocale = 'zh-CN',
  colorProfile: SketchNewDocumentColorProfile | undefined = currentNewDocumentColorProfile(),
): DesignDocument | undefined {
  if (id === 'design-mobile-banking') return mobileBanking(locale, colorProfile)
  if (id === 'design-saas-dashboard') return saasDashboard(locale, colorProfile)
  if (id === 'design-landing-page') return landingPage(locale, colorProfile)
  if (id === 'design-onboarding-flow') return onboardingFlow(locale, colorProfile)
  return undefined
}

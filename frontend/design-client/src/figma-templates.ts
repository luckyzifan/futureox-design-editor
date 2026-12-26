import type { Editor } from './engine'
import { isProtectedPage, pageDivider } from './fig-document'
import { currentNewDocumentColorProfile, interfacePreference, type InterfaceLocale, type SketchNewDocumentColorProfile } from './interface-preference'
import { installBuiltinSketchLibrariesIntoDocument } from './sketch-builtin-libraries'
import { blankForLocale, node, paint, stroke, uid, validateDocument, type DesignDocument, type DesignNode } from './model'
import { documentFromDesignTemplate } from './design-templates'
import { documentFromHomeTemplate } from './home-templates'
import { importClipboardDependencies, remapReferences } from './components'
import { remapDesignDependencies } from './design-system'
import { validateDesignSystemDocument } from './automation/design-system'
import { copyReferencedRasterAssets } from './raster-assets'
import { copySketchNodeMetadata } from './sketch-node-bindings'
import { remapDuplicatedSliceIncludedLayerIds } from './slice-export-layers'
import { utf8ByteLength } from './shared/encoding'

const isEnglish = (locale: InterfaceLocale) => locale !== 'zh-CN'

export type FigmaTemplateCategory = 'ui-kit' | 'wireframe'

export type FigmaTemplateEntry = {
  id: string
  category: FigmaTemplateCategory
  name: Record<InterfaceLocale, string>
  description: Record<InterfaceLocale, string>
}

/** Local starter libraries. These are original wireframe/UI-kit scaffolds,
 * not copies of Figma or Sketch artwork. */
export const figmaTemplateLibrary: readonly FigmaTemplateEntry[] = [
  {
    id: 'figma-ui-kit-components',
    category: 'ui-kit',
    name: { 'zh-CN': 'UI Kit · 基础组件', en: 'UI Kit · Core components' },
    description: { 'zh-CN': '按钮、输入框与卡片样式', en: 'Buttons, inputs and cards' },
  },
  {
    id: 'figma-ui-kit-forms',
    category: 'ui-kit',
    name: { 'zh-CN': 'UI Kit · 表单控件', en: 'UI Kit · Form controls' },
    description: { 'zh-CN': '表单字段与交互状态', en: 'Form fields and states' },
  },
  {
    id: 'figma-wireframe-mobile',
    category: 'wireframe',
    name: { 'zh-CN': '线框图 · 移动端', en: 'Wireframe · Mobile' },
    description: { 'zh-CN': '390 × 844 移动端线框', en: '390 × 844 mobile wireframe' },
  },
  {
    id: 'figma-wireframe-web',
    category: 'wireframe',
    name: { 'zh-CN': '线框图 · 网页', en: 'Wireframe · Web' },
    description: { 'zh-CN': '1440 × 900 桌面网页线框', en: '1440 × 900 desktop web wireframe' },
  },
]

export function figmaTemplateSectionLabels(locale: InterfaceLocale) {
  const en = isEnglish(locale)
  return {
    library: en ? 'UI Kit and wireframe templates' : 'UI Kit 与线框模板',
    custom: en ? 'Custom templates' : '自定义模板',
    saveName: en ? 'New template name' : '新模板名称',
    save: en ? 'Save current design as template' : '保存当前设计为模板',
    saved: en ? 'Template saved locally' : '已保存到本地模板库',
    uiKit: en ? 'UI Kit' : 'UI Kit',
    wireframe: en ? 'Wireframe' : '线框',
  }
}

export const CUSTOM_FIGMA_TEMPLATES_KEY = 'futureox.figma-custom-templates.v1'
const MAX_CUSTOM_TEMPLATES = 32
const MAX_CUSTOM_TEMPLATE_BYTES = 2 * 1024 * 1024

export type CustomFigmaTemplate = {
  id: string
  name: string
  createdAt: number
  documentJson: string
}

export type FigmaTemplateSummary = {
  id: string
  category: FigmaTemplateCategory | 'custom'
  name: string
  description: string
  custom?: boolean
}

function storage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    return undefined
  }
}

function bytesOf(value: string) {
  return typeof TextEncoder === 'undefined' ? value.length : utf8ByteLength(value)
}

function addNode(document: DesignDocument, item: DesignNode, parent?: DesignNode) {
  document.nodes[item.id] = item
  ;(parent ? parent.children : document.pages[0].children).push(item.id)
  return item
}

function rect(document: DesignDocument, parent: DesignNode, x: number, y: number, width: number, height: number, fill: string, name: string, radius = 0, border?: string) {
  const item = addNode(document, node('rectangle', x, y, width, height), parent)
  item.name = name
  item.fills = fill ? [paint(fill)] : []
  item.strokes = border ? [stroke(border, 1)] : []
  item.radii = [radius, radius, radius, radius]
  return item
}

function text(document: DesignDocument, parent: DesignNode, x: number, y: number, width: number, height: number, content: string, size: number, color: string, name: string) {
  const item = addNode(document, node('text', x, y, width, height), parent)
  item.name = name
  item.text = content
  item.fontSize = size
  item.fills = [paint(color)]
  return item
}

function uiKitDocument(locale: InterfaceLocale, variant: 'components' | 'forms', colorProfile: SketchNewDocumentColorProfile | undefined = currentNewDocumentColorProfile()) {
  const title = isEnglish(locale)
    ? (variant === 'components' ? 'UI Kit - Core components' : 'UI Kit - Form controls')
    : (variant === 'components' ? 'UI 组件库 - 基础组件' : 'UI 组件库 - 表单控件')
  const document = blankForLocale(locale, title, colorProfile)
  const frame = addNode(document, node('frame', 0, 0, 880, 560))
  frame.name = title
  frame.fills = [paint('#f8fafc')]
  frame.clip = true
  text(document, frame, 48, 36, 600, 44, title, 28, '#111827', 'Title')
  text(document, frame, 48, 86, 720, 28, isEnglish(locale) ? 'Local reusable controls and states' : '本地可复用的控件与状态', 15, '#64748b', 'Subtitle')
  if (variant === 'components') {
    for (const [index, label] of [[0, isEnglish(locale) ? 'Primary' : '主要'], [1, isEnglish(locale) ? 'Secondary' : '次要'], [2, isEnglish(locale) ? 'Disabled' : '禁用']] as const) {
      const x = 48 + index * 184
      const button = addNode(document, node('frame', x, 152, 160, 48), frame)
      button.name = `Button / ${label}`
      button.fills = [paint(index === 0 ? '#2563eb' : index === 1 ? '#ffffff' : '#e2e8f0')]
      button.strokes = index === 1 ? [stroke('#cbd5e1', 1)] : []
      button.radii = [10, 10, 10, 10]
      button.clip = true
      text(document, button, 20, 14, 120, 22, label, 14, index === 0 ? '#ffffff' : '#334155', 'Label')
    }
    const card = addNode(document, node('frame', 48, 240, 344, 248), frame)
    card.name = 'Card / Default'
    card.fills = [paint('#ffffff')]
    card.strokes = [stroke('#e2e8f0', 1)]
    card.radii = [16, 16, 16, 16]
    card.clip = true
    rect(document, card, 24, 24, 64, 64, '#dbeafe', 'Icon')
    text(document, card, 24, 108, 280, 30, isEnglish(locale) ? 'Card title' : '卡片标题', 20, '#0f172a', 'Heading')
    text(document, card, 24, 148, 292, 64, isEnglish(locale) ? 'Supporting copy for the card component.' : '卡片组件的说明文字，可替换为实际内容。', 14, '#64748b', 'Body')
    const field = addNode(document, node('frame', 432, 240, 400, 88), frame)
    field.name = 'Input / Default'
    field.fills = []
    text(document, field, 0, 0, 160, 20, isEnglish(locale) ? 'Email address' : '邮箱地址', 13, '#475569', 'Label')
    rect(document, field, 0, 28, 400, 48, '#ffffff', 'Field', 10, '#cbd5e1')
    text(document, field, 16, 42, 300, 20, 'name@example.com', 14, '#94a3b8', 'Placeholder')
  } else {
    const fields = isEnglish(locale) ? ['Full name', 'Email address', 'Password', 'Workspace'] : ['姓名', '邮箱地址', '密码', '工作区']
    fields.forEach((label, index) => {
      const y = 148 + index * 88
      text(document, frame, 48, y, 220, 20, label, 13, '#475569', `Label ${index + 1}`)
      rect(document, frame, 48, y + 26, 360, 44, '#ffffff', `Input ${index + 1}`, 10, '#cbd5e1')
    })
    const panel = addNode(document, node('frame', 480, 148, 352, 360), frame)
    panel.name = 'Checkbox group'
    panel.fills = [paint('#ffffff')]
    panel.strokes = [stroke('#e2e8f0', 1)]
    panel.radii = [16, 16, 16, 16]
    panel.clip = true
    for (let index = 0; index < 4; index++) {
      const box = rect(document, panel, 24, 28 + index * 56, 24, 24, index === 0 ? '#2563eb' : '#ffffff', `Checkbox ${index + 1}`, 6, '#94a3b8')
      box.fills = [paint(index === 0 ? '#2563eb' : '#ffffff')]
      text(document, panel, 64, 28 + index * 56, 240, 24, isEnglish(locale) ? `Option ${index + 1}` : `选项 ${index + 1}`, 14, '#334155', `Option label ${index + 1}`)
    }
  }
  return validateDocument(document)
}

function wireframeDocument(locale: InterfaceLocale, mobile: boolean, colorProfile: SketchNewDocumentColorProfile | undefined = currentNewDocumentColorProfile()) {
  const title = isEnglish(locale) ? (mobile ? 'Wireframe - Mobile' : 'Wireframe - Web') : (mobile ? '线框图 - 移动端' : '线框图 - 网页')
  const document = blankForLocale(locale, title, colorProfile)
  const width = mobile ? 390 : 1440
  const height = mobile ? 844 : 900
  const frame = addNode(document, node('frame', 0, 0, width, height))
  frame.name = title
  frame.fills = [paint('#ffffff')]
  frame.clip = true
  const line = '#cbd5e1'
  const panel = '#f1f5f9'
  rect(document, frame, 0, 0, width, mobile ? 72 : 84, panel, 'Header', 0, line)
  text(document, frame, mobile ? 20 : 40, mobile ? 24 : 28, 180, 24, isEnglish(locale) ? 'Product' : '产品名称', 18, '#334155', 'Brand')
  if (mobile) {
    rect(document, frame, 16, 96, 358, 180, panel, 'Hero card', 16, line)
    for (let index = 0; index < 4; index++) {
      const y = 304 + index * 104
      rect(document, frame, 16, y, 72, 72, panel, `Thumbnail ${index + 1}`, 12, line)
      rect(document, frame, 104, y + 8, 196, 16, panel, `Line ${index + 1}`, 6)
      rect(document, frame, 104, y + 36, 148, 12, panel, `Meta ${index + 1}`, 6)
    }
    rect(document, frame, 0, height - 72, width, 72, panel, 'Bottom navigation', 0, line)
  } else {
    rect(document, frame, 0, 84, 248, height - 84, panel, 'Sidebar', 0, line)
    for (let index = 0; index < 6; index++) {
      rect(document, frame, 24, 124 + index * 46, 176, 16, '#e2e8f0', `Nav item ${index + 1}`, 6)
    }
    const cards = [0, 1, 2].map(index => {
      const x = 288 + index * 368
      rect(document, frame, x, 124, 336, 196, panel, `Summary card ${index + 1}`, 14, line)
      return x
    })
    for (let row = 0; row < 2; row++) {
      for (let col = 0; col < 2; col++) {
        rect(document, frame, 288 + col * 548, 360 + row * 236, 516, 204, '#ffffff', `Content card ${row * 2 + col + 1}`, 14, line)
      }
    }
    void cards
  }
  return validateDocument(document)
}

export function documentFromLibraryTemplate(id: string, locale: InterfaceLocale = 'zh-CN', colorProfile: SketchNewDocumentColorProfile | undefined = currentNewDocumentColorProfile()): DesignDocument | undefined {
  if (id === 'figma-ui-kit-components' || id === 'figma-ui-kit-forms')
    return uiKitDocument(locale, id === 'figma-ui-kit-forms' ? 'forms' : 'components', colorProfile)
  if (id === 'figma-wireframe-mobile') return wireframeDocument(locale, true, colorProfile)
  if (id === 'figma-wireframe-web') return wireframeDocument(locale, false, colorProfile)
  return undefined
}

export function listCustomTemplates(): CustomFigmaTemplate[] {
  const target = storage()
  if (!target) return []
  try {
    const raw = target.getItem(CUSTOM_FIGMA_TEMPLATES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap(item => {
      if (!item || typeof item !== 'object') return []
      const record = item as Partial<CustomFigmaTemplate>
      if (typeof record.id !== 'string' || !record.id || typeof record.name !== 'string' || !record.name.trim() ||
          typeof record.documentJson !== 'string' || typeof record.createdAt !== 'number') return []
      return [{ id: record.id, name: record.name, createdAt: record.createdAt, documentJson: record.documentJson }]
    }).slice(0, MAX_CUSTOM_TEMPLATES)
  } catch {
    return []
  }
}

function writeCustomTemplates(templates: readonly CustomFigmaTemplate[]) {
  const target = storage()
  if (!target) throw new Error('本地模板存储不可用')
  target.setItem(CUSTOM_FIGMA_TEMPLATES_KEY, JSON.stringify(templates.slice(0, MAX_CUSTOM_TEMPLATES)))
}

export function saveCustomTemplate(document: DesignDocument, name: string, locale: InterfaceLocale = 'zh-CN'): CustomFigmaTemplate {
  const trimmed = name.trim()
  if (!trimmed || Array.from(trimmed).length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed))
    throw new Error(isEnglish(locale) ? 'Enter a valid template name' : '请输入有效的模板名称')
  const snapshot = structuredClone(document)
  snapshot.id = uid()
  validateDocument(snapshot)
  const documentJson = JSON.stringify(snapshot)
  if (bytesOf(documentJson) > MAX_CUSTOM_TEMPLATE_BYTES)
    throw new Error(isEnglish(locale) ? 'Template is too large to save locally' : '模板过大，无法保存到本地')
  const templates = listCustomTemplates()
  const record: CustomFigmaTemplate = {
    id: `custom-${uid()}`,
    name: trimmed,
    createdAt: Date.now(),
    documentJson,
  }
  writeCustomTemplates([record, ...templates.filter(item => item.id !== record.id)])
  return record
}

export function removeCustomTemplate(id: string): boolean {
  const templates = listCustomTemplates()
  const next = templates.filter(item => item.id !== id)
  if (next.length === templates.length) return false
  const target = storage()
  if (!target) return false
  target.setItem(CUSTOM_FIGMA_TEMPLATES_KEY, JSON.stringify(next))
  return true
}

export function documentFromCustomTemplate(id: string, locale: InterfaceLocale = 'zh-CN'): DesignDocument | undefined {
  const record = listCustomTemplates().find(item => item.id === id)
  if (!record) return undefined
  try {
    const parsed = validateDocument(JSON.parse(record.documentJson) as DesignDocument)
    parsed.id = uid()
    parsed.name = record.name
    return parsed
  } catch {
    throw new Error(isEnglish(locale) ? 'This custom template is no longer valid' : '该自定义模板已损坏')
  }
}

/** Resolve a home starter, ship template library entry or local custom template. */
export function documentFromTemplate(id: string, locale: InterfaceLocale = 'zh-CN', colorProfile: SketchNewDocumentColorProfile | undefined = currentNewDocumentColorProfile()): DesignDocument {
  if (id.startsWith('custom-')) {
    const custom = documentFromCustomTemplate(id, locale)
    if (custom) return custom
  }
  if (id.startsWith('figma-')) {
    const library = documentFromLibraryTemplate(id, locale, colorProfile)
    if (library) return library
  }
  const design = documentFromDesignTemplate(id, locale, colorProfile)
  const result = design ?? documentFromHomeTemplate(id, locale, colorProfile)
  return interfacePreference.getSnapshot().uiMode === 'sketch'
    ? installBuiltinSketchLibrariesIntoDocument(result)
    : result
}

export function figmaTemplateSummaries(locale: InterfaceLocale = 'zh-CN'): FigmaTemplateSummary[] {
  return [
    ...figmaTemplateLibrary.map(entry => ({
      id: entry.id,
      category: entry.category,
      name: entry.name[locale],
      description: entry.description[locale],
    })),
    ...listCustomTemplates().map(record => ({
      id: record.id,
      category: 'custom' as const,
      name: record.name,
      description: isEnglish(locale) ? 'Custom local template' : '本地自定义模板',
      custom: true,
    })),
  ]
}

/** Insert the template's page content into the current document without
 * touching the source document or existing layers. */
export function insertFigmaTemplate(editor: Editor, id: string, options?: { locale?: InterfaceLocale; position?: { x: number; y: number } }): boolean {
  const locale = options?.locale ?? 'zh-CN'
  if (editor.readOnly || editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  const currentPage = doc.pages.find(page => page.id === editor.state.page)
  if (!currentPage || isProtectedPage(doc, currentPage.id) || pageDivider(currentPage)) return false
  const source = documentFromLibraryTemplate(id, locale) ?? documentFromCustomTemplate(id, locale)
  if (!source) return false
  const sourcePage = source.pages[0]
  const roots = sourcePage?.children ?? []
  if (!roots.length) return false
  const view = editor.state.view
  const position = options?.position ?? { x: (-view.x + 80) / view.zoom, y: (-view.y + 80) / view.zoom }
  const firstRoot = source.nodes[roots[0]]
  const offsetX = position.x - (firstRoot?.transform[4] ?? 0)
  const offsetY = position.y - (firstRoot?.transform[5] ?? 0)
  let created: string[] = []
  const result = editor.change(isEnglish(locale) ? 'Insert template' : '插入模板', draft => {
    const idMap = new Map<string, string>()
    const collect = (nodeId: string) => {
      if (idMap.has(nodeId)) return
      const item = source.nodes[nodeId]
      if (!item) return
      idMap.set(nodeId, uid())
      for (const childId of item.children) collect(childId)
    }
    for (const rootId of roots) collect(rootId)
    const selectedNodes = [...idMap.keys()]
      .map(oldId => source.nodes[oldId])
      .filter((item): item is DesignNode => !!item)
    // Import reachable component definitions, shared styles/variables and font
    // resources into the draft. Resource IDs colliding with the live document
    // are remapped before any cloned node is published.
    const dependencies = importClipboardDependencies(draft, source, selectedNodes, idMap)
    copyReferencedRasterAssets(
      draft,
      source,
      [...dependencies.nodeIds.keys()]
        .map(oldId => source.nodes[oldId])
        .filter((item): item is DesignNode => !!item),
    )
    for (const [oldId, newId] of idMap) {
      const item = source.nodes[oldId]
      if (!item) continue
      const clone = structuredClone(item)
      clone.id = newId
      clone.children = item.children.map(childId => idMap.get(childId)).filter((value): value is string => !!value)
      if (roots.includes(oldId)) {
        clone.transform = [clone.transform[0], clone.transform[1], clone.transform[2], clone.transform[3], clone.transform[4] + offsetX, clone.transform[5] + offsetY]
      }
      remapReferences(clone, dependencies.nodeIds, source)
      remapDesignDependencies(clone, dependencies.designSystem)
      draft.nodes[newId] = clone
      copySketchNodeMetadata(source, item, draft, clone)
    }
    remapDuplicatedSliceIncludedLayerIds(draft, dependencies.nodeIds, source)
    const draftPage = draft.pages.find(page => page.id === currentPage.id)
    if (!draftPage || isProtectedPage(draft, draftPage.id) || pageDivider(draftPage)) {
      throw new Error(isEnglish(locale) ? 'Target page is read-only' : '当前页面受保护，无法插入模板')
    }
    for (const rootId of roots) {
      const mapped = idMap.get(rootId)
      if (mapped) draftPage.children.push(mapped)
    }
    created = roots.map(rootId => idMap.get(rootId)).filter((value): value is string => !!value)
    draft.schemaVersion = Math.max(draft.schemaVersion, source.schemaVersion) as DesignDocument['schemaVersion']
  }, undefined, undefined, undefined, undefined, validateDesignSystemDocument)
  if (result.status === 'committed' && created.length) editor.select(created)
  return result.status === 'committed'
}

/** Context AI actions on the current selection (Figma 126 Actions parity).
 * Every action is dispatched through the existing assistant gateway; prompts are
 * built from selection metadata only, never from document secrets. */
import type { Editor } from '../engine'
import { commitPendingEdits } from '../pending-edits'
import { lockedSelectionIds } from '../canvas-menu-model'
import { aiWriteBlocked } from './write-access'
import { interfacePreference, type InterfaceLocale } from '../interface-preference'
import { openAgentDock } from './design-agent-dock'
import { requestAgentTarget, type SelectionAiAction } from './target-event'

export type { SelectionAiAction } from './target-event'

export type TranslateLanguage =
  | 'en' | 'zh-CN' | 'ja' | 'ko' | 'fr' | 'de' | 'es' | 'pt' | 'it' | 'ru' | 'ar'

export type RewriteTone = 'natural' | 'concise' | 'formal' | 'friendly' | 'persuasive'
export type RewriteLength = 'same' | 'shorter' | 'longer'

export type SelectionAiOptions = {
  translateLanguage?: TranslateLanguage
  rewriteTone?: RewriteTone
  rewriteLength?: RewriteLength
}

export const TRANSLATE_LANGUAGES: readonly { id: TranslateLanguage; zh: string; en: string }[] = Object.freeze([
  { id: 'en', zh: '英语', en: 'English' },
  { id: 'zh-CN', zh: '简体中文', en: 'Simplified Chinese' },
  { id: 'ja', zh: '日语', en: 'Japanese' },
  { id: 'ko', zh: '韩语', en: 'Korean' },
  { id: 'fr', zh: '法语', en: 'French' },
  { id: 'de', zh: '德语', en: 'German' },
  { id: 'es', zh: '西班牙语', en: 'Spanish' },
  { id: 'pt', zh: '葡萄牙语', en: 'Portuguese' },
  { id: 'it', zh: '意大利语', en: 'Italian' },
  { id: 'ru', zh: '俄语', en: 'Russian' },
  { id: 'ar', zh: '阿拉伯语', en: 'Arabic' },
])

export const REWRITE_TONES: readonly { id: RewriteTone; zh: string; en: string; promptZh: string; promptEn: string }[] = Object.freeze([
  { id: 'natural', zh: '自然', en: 'Natural', promptZh: '自然流畅', promptEn: 'natural and fluent' },
  { id: 'concise', zh: '简洁', en: 'Concise', promptZh: '简洁凝练', promptEn: 'concise and tight' },
  { id: 'formal', zh: '正式', en: 'Formal', promptZh: '正式专业', promptEn: 'formal and professional' },
  { id: 'friendly', zh: '友好', en: 'Friendly', promptZh: '亲切友好', promptEn: 'friendly and approachable' },
  { id: 'persuasive', zh: '有说服力', en: 'Persuasive', promptZh: '有说服力、突出行动动机', promptEn: 'persuasive and action-oriented' },
])

export const REWRITE_LENGTHS: readonly { id: RewriteLength; zh: string; en: string; instructionZh: string; instructionEn: string }[] = Object.freeze([
  { id: 'same', zh: '保持原长度', en: 'Keep length', instructionZh: '保持与原文字数相近', instructionEn: 'keep approximately the same length' },
  { id: 'shorter', zh: '缩短', en: 'Shorter', instructionZh: '精简约 30% 的篇幅', instructionEn: 'shorten by about 30%' },
  { id: 'longer', zh: '扩写', en: 'Longer', instructionZh: '在保留原意基础上适度扩写', instructionEn: 'expand modestly while keeping the meaning' },
])

const LOCAL_MODE_BLOCKED: Readonly<Record<InterfaceLocale, (label: string) => string>> = {
  'zh-CN': label => `「${label}」需先在设计助手设置中配置模型连接。本机规则模式不会发送外部请求，本次没有修改画布。`,
  en: label => `“${label}” needs a configured model connection. Configure one in Design Assistant settings first. Local rules mode sends no external requests and changed nothing.`,
}

const MODEL_SETTINGS_ACTION: Readonly<Record<InterfaceLocale, string>> = {
  'zh-CN': '配置模型连接',
  en: 'Configure model connection',
}

const LABELS: Readonly<Record<SelectionAiAction, readonly [string, string]>> = {
  'rename-layers': ['AI 重命名选中图层', 'AI rename selected layers'],
  'rewrite-text': ['AI 改写选中文本', 'AI rewrite selected text'],
  'shorten-text': ['AI 浓缩选中文本', 'AI shorten selected text'],
  'translate-text': ['AI 翻译选中文本', 'AI translate selected text'],
  'replace-content': ['AI 替换内容', 'AI replace content'],
  'duplicate-with-new-content': ['AI 复制并填充新内容', 'AI duplicate with new content'],
  'make-prototype': ['AI 生成原型连线', 'AI make prototype connections'],
}

const CONTEXT_MESSAGES: Readonly<Record<InterfaceLocale, {
  readOnly: string
  selectLayer: string
  locked: string
  textRequired: string
  frameRequired: string
  autoLayoutRequired: string
  autoLayoutTextRequired: string
  selectionScope: string
}>> = {
  'zh-CN': {
    readOnly: '当前页面或文档处于只读模式',
    selectLayer: '请先选中图层',
    locked: '选区或父级已锁定',
    textRequired: '请选择至少一个含文字的文本图层',
    frameRequired: '请选择至少一个画框',
    autoLayoutRequired: '请选择自动布局中的卡片、列表项或自动布局容器',
    autoLayoutTextRequired: '所选自动布局项没有可替换的文本内容',
    selectionScope: '当前选中图层',
  },
  en: {
    readOnly: 'This page or document is read-only.',
    selectLayer: 'Select at least one layer',
    locked: 'The selection or an ancestor is locked',
    textRequired: 'Select at least one text layer with content',
    frameRequired: 'Select at least one frame',
    autoLayoutRequired: 'Select a card, list item, or container inside auto layout',
    autoLayoutTextRequired: 'The selected auto layout item has no text content to replace',
    selectionScope: 'the selected layers',
  },
}

const LOCALE_INDEX: Readonly<Record<InterfaceLocale, 0 | 1>> = {
  'zh-CN': 0,
  en: 1,
}

function normalizeLocale(locale: InterfaceLocale | string | undefined): InterfaceLocale {
  if (typeof locale === 'string' && /^en(?:$|[-_])/i.test(locale.trim())) return 'en'
  return 'zh-CN'
}

function isNodeVisible(
  doc: Editor['state']['doc'],
  parents: ReadonlyMap<string, string>,
  id: string,
): boolean {
  let cursor: string | undefined = id
  const seen = new Set<string>()
  while (cursor && Object.hasOwn(doc.nodes, cursor)) {
    if (seen.has(cursor)) return false
    seen.add(cursor)
    if (doc.nodes[cursor].visible === false) return false
    cursor = parents.get(cursor)
  }
  return true
}

/** Truthful local-mode refusal for selection AI actions that require semantic reasoning. */
export function selectionAiLocalBlockedMessage(action: SelectionAiAction, locale: InterfaceLocale | string): string {
  const resolved = normalizeLocale(locale)
  return LOCAL_MODE_BLOCKED[resolved](selectionAiLabel(action, resolved))
}

export function selectionAiModelSettingsLabel(locale: InterfaceLocale | string): string {
  return MODEL_SETTINGS_ACTION[normalizeLocale(locale)]
}

export function selectionAiLabel(action: SelectionAiAction, locale: InterfaceLocale | string): string {
  return LABELS[action][LOCALE_INDEX[normalizeLocale(locale)]]
}

/** Translate and rewrite expose explicit language/tone/length choices before
 * the prompt is dispatched. Other selection actions dispatch directly. */
export function selectionAiNeedsOptions(action: SelectionAiAction): boolean {
  return action === 'translate-text' || action === 'rewrite-text'
}

export type AutoLayoutContentContext = {
  containers: { id: string; name: string; textNodes: { id: string; text: string }[] }[]
  textCount: number
}

/** Find selected auto layout containers, or cards/items whose parent is auto layout.
 * Read-only: never mutates the document or walks outside the current selection. */
export function autoLayoutContentContext(editor: Editor): AutoLayoutContentContext {
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const isAncestorHiddenOrLocked = (id: string): boolean => {
    let cursor: string | undefined = id
    while (cursor && doc.nodes[cursor]) {
      const current = doc.nodes[cursor]
      if (current.visible === false || current.locked === true) return true
      cursor = parents.get(cursor)
    }
    return false
  }
  const containers = new Map<string, { id: string; name: string; textNodes: { id: string; text: string }[] }>()
  const collectText = (at: string, result: { id: string; text: string }[]) => {
    const node = doc.nodes[at]
    if (!node || node.visible === false || node.locked === true) return
    if (node.kind === 'text' && node.text.trim()) result.push({ id: node.id, text: node.text.slice(0, 160) })
    for (const child of node.children) collectText(child, result)
  }
  for (const selectedId of editor.state.selection) {
    const selected = doc.nodes[selectedId]
    if (!selected || selected.visible === false || selected.locked === true || isAncestorHiddenOrLocked(selectedId)) continue
    let containerId: string | undefined
    if (selected.layout && selected.layout.mode !== 'none') containerId = selected.id
    else {
      let parent = parents.get(selectedId)
      while (parent && doc.nodes[parent]) {
        const node = doc.nodes[parent]
        if (node.layout && node.layout.mode !== 'none') { containerId = parent; break }
        parent = parents.get(parent)
      }
    }
    if (!containerId) continue
    const container = doc.nodes[containerId]
    if (!container || container.visible === false || container.locked === true) continue
    const scopeId = containerId === selected.id ? containerId : selectedId
    if (containers.has(scopeId)) continue
    const scope = doc.nodes[scopeId]
    if (!scope || scope.visible === false || scope.locked === true) continue
    const existing = {
      id: scopeId,
      name: scope.name || scope.kind,
      textNodes: [] as { id: string; text: string }[],
    }
    collectText(scopeId, existing.textNodes)
    containers.set(scopeId, existing)
  }
  const list = [...containers.values()].filter(item => item.textNodes.length > 0)
  return { containers: list, textCount: list.reduce((total, item) => total + item.textNodes.length, 0) }
}

/** Shared admission for ⌘K rows and context-menu rows. Busy/interaction gates
 * are handled by the hosts before this runs. */
export function selectionAiReason(editor: Editor, action: SelectionAiAction, locale: InterfaceLocale | string): string | undefined {
  const copy = CONTEXT_MESSAGES[normalizeLocale(locale)]
  if (aiWriteBlocked(editor)) return copy.readOnly
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const nodes = editor.state.selection.map(id => doc.nodes[id]).filter(Boolean)
  if (!nodes.length) return copy.selectLayer
  if (lockedSelectionIds(editor).length) return copy.locked
  if (action === 'rewrite-text' || action === 'shorten-text' || action === 'translate-text') {
    return nodes.some(node => node.kind === 'text' && isNodeVisible(doc, parents, node.id) && node.text.trim()) ? undefined : copy.textRequired
  }
  if (action === 'replace-content' || action === 'duplicate-with-new-content') {
    const containerPresent = nodes.some(node => node.layout && node.layout.mode !== 'none')
    const inAutoLayout = nodes.some(node => {
      let parent = parents.get(node.id)
      while (parent && doc.nodes[parent]) {
        const layout = doc.nodes[parent].layout
        if (layout && layout.mode !== 'none') return true
        parent = parents.get(parent)
      }
      return false
    })
    if (!containerPresent && !inAutoLayout) return copy.autoLayoutRequired
    return autoLayoutContentContext(editor).textCount > 0 ? undefined : copy.autoLayoutTextRequired
  }
  if (action === 'make-prototype') {
    return nodes.some(node => node.kind === 'frame' || node.kind === 'section') ? undefined : copy.frameRequired
  }
  return undefined
}

function translateLanguage(id: TranslateLanguage | undefined, text: string) {
  const resolved = id ?? (/[\u3400-\u9fff]/.test(text) ? 'en' : 'zh-CN')
  return TRANSLATE_LANGUAGES.find(item => item.id === resolved) ?? TRANSLATE_LANGUAGES[0]
}

const PROMPT_BUILDERS: Readonly<Record<InterfaceLocale, {
  scope: (names: readonly string[]) => string
  rename: (scope: string) => string
  rewrite: (scope: string, tone: typeof REWRITE_TONES[number], length: typeof REWRITE_LENGTHS[number]) => string
  shorten: (scope: string) => string
  translate: (scope: string, language: typeof TRANSLATE_LANGUAGES[number]) => string
  replaceContent: (scope: string, context: AutoLayoutContentContext) => string
  duplicateContent: (scope: string, context: AutoLayoutContentContext) => string
  makePrototype: (scope: string) => string
}>> = {
  'zh-CN': {
    scope: names => names.length ? names.map(name => `「${name}」`).join('、') : CONTEXT_MESSAGES['zh-CN'].selectionScope,
    rename: scope => `用 AI 重命名 ${scope}：根据每个图层的内容、文字与用途生成简洁语义化名称（批量时保持同一命名体系），只修改图层名称，不要改动画布上任何其他属性。`,
    rewrite: (scope, tone, length) => `用 AI 改写 ${scope} 的文字：语气风格为${tone.zh}（${tone.promptZh}），${length.instructionZh}；保持语义与信息准确，只替换文字内容，保持字号、字重与布局不变。`,
    shorten: scope => `浓缩 ${scope} 的文字：在不丢失关键信息的前提下精简约 30%，保持原语言；只替换文字内容，不改字号与布局。`,
    translate: (scope, language) => `翻译 ${scope} 的文字为目标语言：${language.zh}（${language.en}，${language.id}）；只替换文字内容，保持字号、字重与布局不变。`,
    replaceContent: (scope, context) => {
      const fields = context.containers.slice(0, 8).map(item => {
        const texts = item.textNodes.slice(0, 8).map(entry => `「${entry.text.replace(/\s+/g, ' ').slice(0, 80)}」`).join('')
        return `「${item.name}」：${texts || '（无文本）'}`
      }).join('；')
      return `为 ${scope} 的自动布局内容批量替换文本：基于现有字段 ${fields.slice(0, 1200)}，为每一项生成多样化、真实可信的新文案（相同字段保持含义对应、每项内容不重复），保持原语言风格、字号、字重与自动布局不变，只替换文字内容。`
    },
    duplicateContent: (scope, context) => {
      const fields = context.containers.slice(0, 8).map(item => item.name).join('、')
      return `复制 ${scope} 的自动布局项（${fields || scope}）并填充新内容：保留原项布局、尺寸与样式，在新副本中生成不同于原项的多样化真实文案；只新增副本并替换副本文字，不改动原项。`
    },
    makePrototype: scope => `为 ${scope} 自动生成原型连线：按画框在当前页面上的阅读顺序（先左右后上下）把相邻画框连接为 On click → Navigate to，并保留已有链接。`,
  },
  en: {
    scope: names => names.length ? names.map(name => `“${name}”`).join(', ') : CONTEXT_MESSAGES.en.selectionScope,
    rename: scope => `Rename ${scope} with AI: generate concise, semantic layer names based on each layer's content, text, and purpose (keep a consistent naming scheme across the batch). Update only layer names; do not change any other canvas properties.`,
    rewrite: (scope, tone, length) => `Rewrite the text in ${scope}: use a ${tone.en.toLowerCase()} tone (${tone.promptEn}) and ${length.instructionEn}. Preserve meaning and accuracy, replace only the text content, and keep font size, weight, and layout unchanged.`,
    shorten: scope => `Shorten the text in ${scope} by about 30% without losing key information, keeping the original language. Replace only the text content and keep font size and layout unchanged.`,
    translate: (scope, language) => `Translate the text in ${scope} into ${language.en} (${language.id}). Replace only the text content and keep font size, weight, and layout unchanged.`,
    replaceContent: (scope, context) => {
      const fields = context.containers.slice(0, 8).map(item => {
        const texts = item.textNodes.slice(0, 8).map(entry => `“${entry.text.replace(/\s+/g, ' ').slice(0, 80)}”`).join(', ')
        return `“${item.name}”: ${texts || '(no text)'}`
      }).join('; ')
      return `Batch replace auto layout text content in ${scope}: based on the existing fields ${fields.slice(0, 1200)}, generate diverse, realistic new copy for each item (keep corresponding fields aligned without repeating items). Keep the original language style, font size, weight, and auto layout unchanged; replace only text content.`
    },
    duplicateContent: (scope, context) => {
      const fields = context.containers.slice(0, 8).map(item => item.name).join(', ')
      return `Duplicate the auto layout items in ${scope} (${fields || scope}) and populate them with new content: keep the original layout, size, and styles, and generate diverse realistic copy in the new copies that differs from the originals. Only add new copies and replace their text; do not modify the originals.`
    },
    makePrototype: scope => `Automatically create prototype connections for ${scope}: connect adjacent frames in reading order on the current page (left-to-right, then top-to-bottom) using On click → Navigate to, preserving existing links.`,
  },
}

export function selectionAiPrompt(
  editor: Editor,
  action: SelectionAiAction,
  options?: SelectionAiOptions,
  locale: InterfaceLocale | string = interfacePreference.getSnapshot().locale,
): string {
  const builder = PROMPT_BUILDERS[normalizeLocale(locale)]
  const doc = editor.state.doc
  const parents = editor.parentMap()
  const names = editor.state.selection
    .map(id => doc.nodes[id]?.name)
    .filter((name): name is string => !!name)
    .slice(0, 12)
  const scope = builder.scope(names)
  if (action === 'rename-layers') return builder.rename(scope)
  if (action === 'rewrite-text') {
    const tone = REWRITE_TONES.find(item => item.id === (options?.rewriteTone ?? 'natural')) ?? REWRITE_TONES[0]
    const length = REWRITE_LENGTHS.find(item => item.id === (options?.rewriteLength ?? 'same')) ?? REWRITE_LENGTHS[0]
    return builder.rewrite(scope, tone, length)
  }
  if (action === 'shorten-text') return builder.shorten(scope)
  if (action === 'translate-text') {
    const selectedText = doc.nodes ? editor.state.selection
      .map(id => doc.nodes[id])
      .filter(node => node?.kind === 'text' && isNodeVisible(doc, parents, node.id) && node.locked !== true)
      .map(node => node?.text ?? '')
      .join(' ') : ''
    const language = translateLanguage(options?.translateLanguage, selectedText)
    return builder.translate(scope, language)
  }
  if (action === 'replace-content') return builder.replaceContent(scope, autoLayoutContentContext(editor))
  if (action === 'duplicate-with-new-content') return builder.duplicateContent(scope, autoLayoutContentContext(editor))
  return builder.makePrototype(scope)
}

/** Prefill-and-send one selection action through the docked assistant. */
export function requestSelectionAi(editor: Editor, action: SelectionAiAction, options?: SelectionAiOptions): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  if (aiWriteBlocked(editor) || !commitPendingEdits(editor)) return false
  const locale = interfacePreference.getSnapshot().locale
  if (editor.state.busy || editor.interactionActive || selectionAiReason(editor, action, locale)) return false
  requestAgentTarget({
    pageId: editor.state.page,
    prompt: selectionAiPrompt(editor, action, options, locale),
    send: true,
    selectionAction: action,
  })
  return true
}

/** Open (or focus) the docked assistant without pinning a page target. */
export function requestOpenDesignAssistant(editor: Editor): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  if (!commitPendingEdits(editor)) return false
  openAgentDock()
  return true
}

/** Context AI actions on the current selection (Figma 126 Actions parity).
 * Every action is dispatched through the existing assistant gateway; prompts are
 * built from selection metadata only, never from document secrets. */
import type { Editor } from '../engine'
import { commitPendingEdits } from '../pending-edits'
import { lockedSelectionIds } from '../canvas-menu-model'
import type { InterfaceLocale } from '../interface-preference'
import { openAgentDock } from './design-agent-dock'
import { requestAgentTarget, type SelectionAiAction } from './target-event'

export type { SelectionAiAction } from './target-event'

const LOCAL_MODE_BLOCKED: Readonly<Record<InterfaceLocale, (label: string) => string>> = {
  'zh-CN': label => `「${label}」需先在设计助手设置中配置模型连接。本机规则模式不会发送外部请求，本次没有修改画布。`,
  en: label => `“${label}” needs a configured model connection. Configure one in Design Assistant settings first. Local rules mode sends no external requests and changed nothing.`,
}

const MODEL_SETTINGS_ACTION: Readonly<Record<InterfaceLocale, string>> = {
  'zh-CN': '配置模型连接',
  en: 'Configure model connection',
}

/** Truthful local-mode refusal for selection AI actions that require semantic reasoning. */
export function selectionAiLocalBlockedMessage(action: SelectionAiAction, locale: InterfaceLocale): string {
  return LOCAL_MODE_BLOCKED[locale](selectionAiLabel(action, locale))
}

export function selectionAiModelSettingsLabel(locale: InterfaceLocale): string {
  return MODEL_SETTINGS_ACTION[locale]
}

const LABELS: Readonly<Record<SelectionAiAction, readonly [string, string]>> = {
  'rename-layers': ['AI 重命名选中图层', 'AI rename selected layers'],
  'rewrite-text': ['AI 改写选中文本', 'AI rewrite selected text'],
  'shorten-text': ['AI 浓缩选中文本', 'AI shorten selected text'],
  'translate-text': ['AI 翻译选中文本', 'AI translate selected text'],
  'make-prototype': ['AI 生成原型连线', 'AI make prototype connections'],
}

export function selectionAiLabel(action: SelectionAiAction, locale: InterfaceLocale): string {
  return LABELS[action][locale === 'en' ? 1 : 0]
}

/** Shared admission for ⌘K rows and context-menu rows. Busy/interaction gates
 * are handled by the hosts before this runs. */
export function selectionAiReason(editor: Editor, action: SelectionAiAction, locale: InterfaceLocale): string | undefined {
  const phrase = (zh: string, en: string) => (locale === 'en' ? en : zh)
  const nodes = editor.state.selection.map(id => editor.state.doc.nodes[id]).filter(Boolean)
  if (!nodes.length) return phrase('请先选中图层', 'Select at least one layer')
  if (lockedSelectionIds(editor).length) return phrase('选区或父级已锁定', 'The selection or an ancestor is locked')
  if (action === 'rewrite-text' || action === 'shorten-text' || action === 'translate-text') {
    return nodes.some(node => node.kind === 'text' && node.text.trim())
      ? undefined
      : phrase('请选择至少一个含文字的文本图层', 'Select at least one text layer with content')
  }
  if (action === 'make-prototype') {
    return nodes.some(node => node.kind === 'frame' || node.kind === 'section')
      ? undefined
      : phrase('请选择至少一个画框', 'Select at least one frame')
  }
  return undefined
}

export function selectionAiPrompt(editor: Editor, action: SelectionAiAction): string {
  const names = editor.state.selection
    .map(id => editor.state.doc.nodes[id]?.name)
    .filter((name): name is string => !!name)
    .slice(0, 12)
  const scope = names.length ? names.map(name => `「${name}」`).join('、') : '当前选中图层'
  if (action === 'rename-layers')
    return `用 AI 重命名 ${scope}：根据每个图层的内容、文字与用途生成简洁语义化名称（批量时保持同一命名体系），只修改图层名称，不要改动画布上任何其他属性。`
  if (action === 'rewrite-text')
    return `改写 ${scope} 的文字：保持原语言、语义与信息量，让表达更自然有力；只替换文字内容，保持字号、字重与布局不变。`
  if (action === 'shorten-text')
    return `浓缩 ${scope} 的文字：在不丢失关键信息的前提下精简约 30%，保持原语言；只替换文字内容，不改字号与布局。`
  if (action === 'translate-text')
    return `翻译 ${scope} 的文字：如果当前是中文则翻译成地道的英文，如果已经是英文则翻译成中文；只替换文字内容，保持字号与布局不变。`
  return `为 ${scope} 自动生成原型连线：按画框在当前页面上的阅读顺序（先左右后上下）把相邻画框连接为 On click → Navigate to，并保留已有链接。`
}

/** Prefill-and-send one selection action through the docked assistant. */
export function requestSelectionAi(editor: Editor, action: SelectionAiAction): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  if (!commitPendingEdits(editor)) return false
  requestAgentTarget({
    pageId: editor.state.page,
    prompt: selectionAiPrompt(editor, action),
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
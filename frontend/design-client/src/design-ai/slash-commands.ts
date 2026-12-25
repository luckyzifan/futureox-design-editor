/**
 * `/` Slash command registry and parser for the Figma AI dialog.
 * Adapted from Cookieboty/nomi-ai (`packages/ai-chat/src/slash/`, MIT License,
 * Copyright (c) 2026 Cookieboty and contributors): slash commands run locally
 * without consuming LLM tokens and render structured inline system cards.
 */

export type PermissionMode = 'plan' | 'ask' | 'auto'

export interface SlashCommandDef {
  name: string
  aliases?: string[]
  argHint?: string
  description: string
  descriptionEn: string
}

export const SLASH_COMMANDS: readonly SlashCommandDef[] = Object.freeze([
  {
    name: 'mcp',
    description: '查看内置 Design MCP（147 工具）、已解锁工具组与外部 MCP 服务器',
    descriptionEn: 'Inspect built-in Design MCP (147 tools) and external MCP servers',
  },
  {
    name: 'context',
    description: '查看当前画布、选区、MCP 工具数与本会话用量',
    descriptionEn: 'Show canvas target, selection, active MCP tools, and token usage',
  },
  {
    name: 'page',
    aliases: ['summary', 'summarize'],
    description: '本地汇总当前页的画板、图层、文字、组件与变量（不消耗模型用量）',
    descriptionEn: 'Summarize the active page locally: frames, layers, text, components and variables',
  },
  {
    name: 'screenshot',
    aliases: ['shot', 'capture'],
    description: '截取当前选中图层或画板 PNG 并附着到输入框（支持多模态视觉问答）',
    descriptionEn: 'Capture current selection or page PNG and attach to composer',
  },
  {
    name: 'model',
    argHint: '[模型名]',
    description: '查看可用模型或切换当前对话使用的模型',
    descriptionEn: 'List or switch the model for the current conversation',
  },
  {
    name: 'mode',
    argHint: '[plan | ask | auto]',
    description: '切换写入权限模式（plan 只读规划 · ask 写入前确认 · auto 自动执行）',
    descriptionEn: 'Switch write permission mode (plan / ask / auto)',
  },
  {
    name: 'skills',
    aliases: ['skill'],
    argHint: '[技能名]',
    description: '列出或激活设计技能（SKILL.md）',
    descriptionEn: 'List or activate a design skill (SKILL.md)',
  },
  {
    name: 'memory',
    aliases: ['mem'],
    argHint: '[关键词 | add 内容]',
    description: '查看、搜索或写入本地长期设计记忆（品牌色、字号、组件偏好）',
    descriptionEn: 'Inspect, search, or save local design memory',
  },
  {
    name: 'kb',
    aliases: ['knowledge'],
    argHint: '[关键词]',
    description: '离线检索本地设计规范知识库（BM25 文档切块检索）',
    descriptionEn: 'Search local design knowledge base offline',
  },
  {
    name: 'usage',
    aliases: ['cost'],
    description: '查看本地用量、缓存命中率、估算费用、Coding Plan 与脱敏统计',
    descriptionEn: 'Inspect local token usage, cache hit rate, cost, and privacy redactions',
  },
  {
    name: 'lint',
    aliases: ['audit'],
    description: '离线执行 WCAG 对比度、字号、点击热区、4px 栅格与反 AI 模板化静态设计审查（零用量）',
    descriptionEn: 'Run deterministic offline Craft & WCAG accessibility linter (zero tokens)',
  },
  {
    name: 'jury',
    aliases: ['critique'],
    description: '基于静态审查基线启动同会话多角色设计评审（视觉 / 品牌 / 无障碍 / 文案加权评分）',
    descriptionEn: 'Seed a same-session weighted Design Jury critique from deterministic canvas facts',
  },
  {
    name: 'changes',
    aliases: ['diff'],
    description: '打开或查看 AI 对当前画布图层所做的实时变更对比',
    descriptionEn: 'Toggle or inspect live AI canvas layer changes diff',
  },
  {
    name: 'annotate',
    aliases: ['annotation', 'annotations'],
    description: '打开画布 AI 标注队列（多图层批量修改，一键合并发送）',
    descriptionEn: 'Open the canvas AI annotation queue (batch multiple layers in one send)',
  },
  {
    name: 'compact',
    description: '立即压缩当前对话历史上下文，释放上下文窗口',
    descriptionEn: 'Compact conversation history immediately to save context window',
  },
  {
    name: 'new',
    aliases: ['clear'],
    description: '开启全新设计对话并重置上下文',
    descriptionEn: 'Start a fresh design conversation',
  },
  {
    name: 'help',
    description: '显示所有可用斜杠命令与快捷能力',
    descriptionEn: 'Show all available slash commands',
  },
])

export interface ParsedSlash {
  command: string
  args: string
  raw: string
}

export function parseSlashInput(input: string): ParsedSlash | null {
  const trimmed = input.trimStart()
  if (!trimmed.startsWith('/')) return null
  const match = /^\/([a-zA-Z0-9_-]*)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (!match) return null
  return {
    command: (match[1] || '').toLowerCase(),
    args: (match[2] || '').trim(),
    raw: trimmed,
  }
}

export function filterSlashCommands(input: string): SlashCommandDef[] {
  const parsed = parseSlashInput(input)
  if (!parsed) return []
  // Once user typed a space after a known command, hide completion list (hint bar takes over)
  if (input.trimStart().includes(' ')) return []
  const prefix = parsed.command
  if (!prefix) return [...SLASH_COMMANDS]
  return SLASH_COMMANDS.filter(
    cmd =>
      cmd.name.startsWith(prefix) ||
      (cmd.aliases || []).some(alias => alias.startsWith(prefix)),
  )
}

export function resolveSlashCommand(command: string): SlashCommandDef | undefined {
  const lower = command.toLowerCase()
  return SLASH_COMMANDS.find(cmd => cmd.name === lower || (cmd.aliases || []).includes(lower))
}

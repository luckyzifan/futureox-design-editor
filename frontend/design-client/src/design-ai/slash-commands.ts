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
    description: '查看当前画布、选区、MCP 工具数与本会话 Token 用量',
    descriptionEn: 'Show canvas target, selection, active MCP tools, and token usage',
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

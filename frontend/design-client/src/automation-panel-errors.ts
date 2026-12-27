import type { AutomationText } from './automation-interface-messages'

/** Matches the native host + SQLite automation config bound (automation.rs). */
export const AUTOMATION_RETENTION_MIN = 1
export const AUTOMATION_RETENTION_MAX = 90

export function validAutomationRetentionDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) &&
    value >= AUTOMATION_RETENTION_MIN && value <= AUTOMATION_RETENTION_MAX
}

const HOST_PATH_OR_OS_ERROR_RE = /(?:^|[\s"'(:=[{,<])(?:\/[^\s"'`<>|:,;)]+\/[^\s"'`<>|:,;)]*|[A-Za-z]:[\\/][^\s"'`<>|:,;)]*|\\\\[^\\\s"'`<>|]+\\[^\s"'`<>|:,;)]*|file:\/\/[^\s"'`<>|]+)|\b(?:ENOENT|EACCES|EPERM|EROFS|ENOSPC|EIO|EISDIR|ENOTDIR|EADDRINUSE|ECONNREFUSED|SQLITE_[A-Z_]+)\b|\(os error \d+\)/i

/** Keep raw Electron IPC wrappers and backend text out of the dialog alert. */
export function publicAutomationError(error: unknown, text: AutomationText): string {
  const raw = error instanceof Error ? error.message : String(error)
  const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return text.desktopActionFailed
  if (cleaned.includes('Error invoking remote method') || /invalid automation preferences/i.test(cleaned)) {
    return /invalid automation preferences/i.test(cleaned) ? text.retentionRange : text.desktopActionFailed
  }
  if (HOST_PATH_OR_OS_ERROR_RE.test(cleaned)) return text.desktopActionFailed
  return Array.from(cleaned).slice(0, 300).join('')
}

/** Map host audit failure strings to localized, content-free UI copy. */
export function publicAuditErrorMessage(raw: string | undefined, text: AutomationText): string {
  if (!raw) return ''
  return /queue is full/i.test(raw) ? text.auditQueueFull : text.auditUnavailableGeneric
}

/** Map local MCP startup failure reasons to localized, content-free UI copy. */
export function publicMcpUnavailableMessage(
  kind: 'figma' | 'sketch',
  reason: string | undefined,
  text: AutomationText,
): string {
  const prefix = kind === 'figma' ? text.figmaMcpUnavailable : text.sketchMcpUnavailable
  return reason === 'session-changed' ? `${prefix}${text.mcpSessionChanged}` : `${prefix}${text.mcpStartUnavailable}`
}

import type { AutomationText } from './automation-interface-messages'

/** Matches the native host + SQLite automation config bound (automation.rs). */
export const AUTOMATION_RETENTION_MIN = 1
export const AUTOMATION_RETENTION_MAX = 90

export function validAutomationRetentionDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) &&
    value >= AUTOMATION_RETENTION_MIN && value <= AUTOMATION_RETENTION_MAX
}

/** Keep raw Electron IPC wrappers and backend text out of the dialog alert. */
export function publicAutomationError(error: unknown, text: AutomationText): string {
  const raw = error instanceof Error ? error.message : String(error)
  const cleaned = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return text.desktopActionFailed
  if (cleaned.includes('Error invoking remote method') || /invalid automation preferences/i.test(cleaned)) {
    return /invalid automation preferences/i.test(cleaned) ? text.retentionRange : text.desktopActionFailed
  }
  return Array.from(cleaned).slice(0, 300).join('')
}

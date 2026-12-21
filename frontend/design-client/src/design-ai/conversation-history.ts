/**
 * Resolves visible conversation row actions (edit/resend, regenerate, fork)
 * against the LLM message history even after `/compact` or automatic
 * compaction replaced older turns with a summary message.
 *
 * `LlmMessage.sourceRowId` links streamed user messages to their visible row.
 * When a targeted row was summarized away we fail closed (empty context for
 * edit/regenerate; empty fork history when the summary would leak later turns)
 * instead of appending a new prompt after stale future messages.
 */
import type { LlmMessage } from './agent-loop'

export interface ConversationHistoryRow {
  id: string
  role: string
  text?: string
}

const COMPACTED_PREFIX = '[上下文已自动压缩'

function isCompactionSummary(message: LlmMessage): boolean {
  return message.role === 'user' && message.content.startsWith(COMPACTED_PREFIX)
}

function matchesRowText(content: string, text: string): boolean {
  if (!text) return false
  return content === text || content.endsWith(text) || content.endsWith(`\n${text}`)
}

function taggedRowIndex(
  message: LlmMessage,
  rowsById: ReadonlyMap<string, number>,
): number | undefined {
  if (!message.sourceRowId) return undefined
  return rowsById.get(message.sourceRowId)
}

/** Returns the message slice before the edited/regenerated user row. */
export function truncateLlmMessagesBeforeUser(
  rows: readonly ConversationHistoryRow[],
  rowIndex: number,
  messages: readonly LlmMessage[],
): LlmMessage[] {
  const target = rows[rowIndex]
  if (!target || target.role !== 'user') return messages.slice()
  const rowsById = new Map(rows.map((row, index) => [row.id, index]))
  const taggedUsers = messages.filter(message => message.role === 'user' && message.sourceRowId)
  if (taggedUsers.length > 0) {
    const exact = messages.findIndex(message => message.role === 'user' && message.sourceRowId === target.id)
    if (exact >= 0) return messages.slice(0, exact)
    // The target turn was summarized away (or replaced); drop the summary and
    // every retained later turn instead of sending stale future context.
    return []
  }

  const userCountBefore = rows.slice(0, rowIndex).filter(row => row.role === 'user').length
  let seenUsers = 0
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role !== 'user') continue
    if (seenUsers === userCountBefore) return messages.slice(0, index)
    seenUsers += 1
  }

  if (target.text) {
    const matches: number[] = []
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]
      if (message.role === 'user' && matchesRowText(message.content, target.text)) matches.push(index)
    }
    if (matches.length > 0) {
      const priorSame = rows.slice(0, rowIndex)
        .filter(row => row.role === 'user' && row.text === target.text).length
      const picked = matches.length > priorSame ? matches[priorSame] : matches[matches.length - 1]
      return messages.slice(0, picked)
    }
  }
  if (messages.some(isCompactionSummary)) return []
  return messages.slice()
}

/** Returns the message slice through the forked row (exclusive of later turns). */
export function truncateLlmMessagesThroughRow(
  rows: readonly ConversationHistoryRow[],
  rowIndex: number,
  messages: readonly LlmMessage[],
): LlmMessage[] {
  const target = rows[rowIndex]
  if (!target) return []
  const rowsById = new Map(rows.map((row, index) => [row.id, index]))
  const hasSummary = messages.some(isCompactionSummary)
  const taggedUsers = messages.filter(message => message.role === 'user' && message.sourceRowId)
  if (taggedUsers.length > 0) {
    const earliestTaggedRow = Math.min(
      ...taggedUsers
        .map(message => taggedRowIndex(message, rowsById))
        .filter((index): index is number => index !== undefined),
    )
    if (hasSummary && Number.isFinite(earliestTaggedRow) && rowIndex < earliestTaggedRow - 1) {
      // The summary contains turns after the requested fork point.
      return []
    }
    for (let index = 0; index < messages.length; index += 1) {
      const row = taggedRowIndex(messages[index], rowsById)
      if (row !== undefined && row > rowIndex) return messages.slice(0, index)
    }
    return messages.slice()
  }

  const userCount = rows.slice(0, rowIndex + 1).filter(row => row.role === 'user').length
  let seenUsers = 0
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (message.role !== 'user') continue
    seenUsers += 1
    if (seenUsers > userCount) return messages.slice(0, index)
  }
  if (hasSummary) {
    const nextUser = rows.slice(rowIndex + 1).find(row => row.role === 'user')
    if (nextUser?.text) {
      const nextIndex = messages.findIndex(message =>
        message.role === 'user' && matchesRowText(message.content, nextUser.text || ''))
      if (nextIndex >= 0) return messages.slice(0, nextIndex)
    }
    if (nextUser) return []
  }
  return messages.slice()
}

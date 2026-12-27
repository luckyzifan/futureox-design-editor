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

function untaggedCompactedSuffix(
  rows: readonly ConversationHistoryRow[],
  messages: readonly LlmMessage[],
): {
  allUserRowIndices: number[]
  retainedUserIndices: number[]
  retainedStartOrdinal: number
} | null {
  let lastSummaryIndex = -1
  for (let index = 0; index < messages.length; index += 1) {
    if (isCompactionSummary(messages[index])) lastSummaryIndex = index
  }
  const retainedUserIndices: number[] = []
  for (let index = lastSummaryIndex + 1; index < messages.length; index += 1) {
    if (messages[index].role === 'user') retainedUserIndices.push(index)
  }
  const allUserRowIndices: number[] = []
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index].role === 'user') allUserRowIndices.push(index)
  }
  const retainedStartOrdinal = allUserRowIndices.length - retainedUserIndices.length
  if (retainedStartOrdinal < 0) return null
  for (let offset = 0; offset < retainedUserIndices.length; offset += 1) {
    const rowText = rows[allUserRowIndices[retainedStartOrdinal + offset]]?.text
    if (rowText && !matchesRowText(messages[retainedUserIndices[offset]].content, rowText)) {
      return null
    }
  }
  return { allUserRowIndices, retainedUserIndices, retainedStartOrdinal }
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

  if (messages.some(isCompactionSummary)) {
    const aligned = untaggedCompactedSuffix(rows, messages)
    if (!aligned) return []
    const targetOrdinal = aligned.allUserRowIndices.indexOf(rowIndex)
    if (targetOrdinal < 0 || targetOrdinal < aligned.retainedStartOrdinal) return []
    return messages.slice(0, aligned.retainedUserIndices[targetOrdinal - aligned.retainedStartOrdinal])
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
    const resolvedIndices = taggedUsers
      .map(message => taggedRowIndex(message, rowsById))
      .filter((index): index is number => index !== undefined)
    if (resolvedIndices.length === 0) {
      // Zero tagged sourceRowIds resolve against visible rows: fail closed
      // instead of leaking a stale summary or future turns.
      return []
    }
    const earliestTaggedRow = Math.min(...resolvedIndices)
    if (hasSummary && rowIndex < earliestTaggedRow - 1) {
      // The summary contains turns after the requested fork point.
      return []
    }
    for (let index = 0; index < messages.length; index += 1) {
      const row = taggedRowIndex(messages[index], rowsById)
      if (row !== undefined && row > rowIndex) return messages.slice(0, index)
    }
    return messages.slice()
  }

  if (hasSummary) {
    const aligned = untaggedCompactedSuffix(rows, messages)
    if (!aligned) return []
    if (aligned.retainedUserIndices.length === 0) {
      const hasLaterRows = rows.slice(rowIndex + 1).some(row => row.role === 'user' || row.role === 'agent' || row.role === 'assistant')
      return hasLaterRows ? [] : messages.slice()
    }
    const earliestRetainedRow = aligned.allUserRowIndices[aligned.retainedStartOrdinal]
    if (rowIndex < earliestRetainedRow - 1) return []
    for (let offset = 0; offset < aligned.retainedUserIndices.length; offset += 1) {
      const retainedRow = aligned.allUserRowIndices[aligned.retainedStartOrdinal + offset]
      if (retainedRow > rowIndex) return messages.slice(0, aligned.retainedUserIndices[offset])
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
  return messages.slice()
}

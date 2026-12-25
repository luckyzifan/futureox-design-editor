import { sanitizeLlmMessages, sliceRecentLlmMessages } from './agent-loop'
import type { SavedSession } from './agent-panel-types'
import { recordLocalError } from '../local-diagnostics'

const SESSION_STORAGE_KEY = 'futureox.design-agent.sessions.v1'
export const MAX_STORED_SESSIONS = 24

export function loadStoredSessions(): SavedSession[] {
  try {
    const raw = window.localStorage?.getItem(SESSION_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    // A stored conversation without a document owner cannot be assigned to a
    // file safely. Drop it instead of showing another file's chat in this one.
    return parsed
      .filter((entry): entry is SavedSession => Boolean(
        entry && typeof entry === 'object' &&
        typeof entry.id === 'string' && typeof entry.documentId === 'string' && entry.documentId.length > 0 &&
        Array.isArray(entry.rows) && Array.isArray(entry.llmMessages),
      ))
      .slice(0, MAX_STORED_SESSIONS)
      .map(entry => ({
        ...entry,
        llmMessages: sanitizeLlmMessages(entry.llmMessages),
      }))
  } catch {
    return []
  }
}

export function saveStoredSessions(sessions: SavedSession[]) {
  try {
    const compact = sessions.slice(0, MAX_STORED_SESSIONS).map(s => ({
      ...s,
      rows: s.rows.slice(-40).map(r => ({
        ...r,
        streaming: false,
        images: undefined,
        tools: r.tools?.map(t => ({ ...t, images: undefined, output: t.output?.slice(0, 600) })),
      })),
      llmMessages: sliceRecentLlmMessages(s.llmMessages, 24).map(m => ({ ...m, images: undefined })),
    }))
    window.localStorage?.setItem(SESSION_STORAGE_KEY, JSON.stringify(compact))
  } catch (error) { recordLocalError('storage', error, 'STORAGE_ERROR') }
}

import type { DesignDocument, LocalReview } from './model'
import { getDateTimeFormat } from './intl-text'

const AUTHOR_STORAGE_KEY = 'futureox-review-author-name'
const EDITED_AT_STORAGE_KEY = 'futureox-review-edited-at'
const MAX_EDITED_ENTRIES = 500

const DEFAULT_AUTHORS: Readonly<Record<'zh-CN' | 'en', string>> = Object.freeze({ 'zh-CN': '本机用户', en: 'Local user' })

/** Default author for newly created comments and annotations, per interface
 * language. Stored reviews keep the author they were saved with. */
export function defaultReviewAuthor(language: 'zh-CN' | 'en' = 'zh-CN'): string {
  return DEFAULT_AUTHORS[language]
}

/** Formula prefixes neutralized in spreadsheet CSV exports (OWASP CSV injection defense). */
const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/

/**
 * RFC 4180 CSV cell escaping with spreadsheet formula-injection neutralization.
 * Leading formula characters (`=`, `+`, `-`, `@`, `\t`, `\r`, even after leading whitespace)
 * are prefixed with `'` so Excel / Sheets / Numbers never evaluate review text as formulas.
 */
export function csvEscapeCell(raw: string): string {
  const text = String(raw ?? '')
  const safe = FORMULA_TRIGGER_RE.test(text) ? `'${text}` : text
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`
  }
  return safe
}

const REVIEW_TIMESTAMP_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
export function formatReviewTimestamp(ms: number, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  try {
    return getDateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', REVIEW_TIMESTAMP_OPTIONS).format(new Date(ms))
  } catch {
    return new Date(ms).toISOString()
  }
}

export function reviewEditKey(documentId: string, reviewId: string, messageId: string): string {
  return `${documentId}:${reviewId}:${messageId}`
}

export function loadReviewAuthorName(locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  try {
    const saved = localStorage.getItem(AUTHOR_STORAGE_KEY)?.trim()
    // A stored built-in default follows the interface language; only a typed
    // name is the user's own in every language.
    if (saved && saved.length <= 200) return Object.values(DEFAULT_AUTHORS).includes(saved) ? defaultReviewAuthor(locale) : saved
  } catch {
    /* Storage denied; use default. */
  }
  return defaultReviewAuthor(locale)
}

export function saveReviewAuthorName(name: string, locale: 'zh-CN' | 'en' = 'zh-CN'): string {
  const clean = name.trim().slice(0, 200) || defaultReviewAuthor(locale)
  try {
    localStorage.setItem(AUTHOR_STORAGE_KEY, clean)
  } catch {
    /* Session-only fallback. */
  }
  return clean
}

export function loadReviewEditedMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(EDITED_AT_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const clean: Record<string, number> = {}
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) clean[k] = v
    }
    return clean
  } catch {
    return {}
  }
}

export function recordReviewEditedAt(
  map: Readonly<Record<string, number>>,
  key: string,
  timestamp = Date.now(),
): Record<string, number> {
  const next: Record<string, number> = { ...map, [key]: timestamp }
  const keys = Object.keys(next)
  if (keys.length > MAX_EDITED_ENTRIES) {
    keys.sort((a, b) => (next[a] ?? 0) - (next[b] ?? 0))
    for (const stale of keys.slice(0, keys.length - MAX_EDITED_ENTRIES)) {
      delete next[stale]
    }
  }
  try {
    localStorage.setItem(EDITED_AT_STORAGE_KEY, JSON.stringify(next))
  } catch {
    /* Session-only fallback. */
  }
  return next
}

/**
 * Export local comments & annotations to RFC 4180 CSV with formula-injection safety.
 */
export function exportReviewsToCsv(
  doc: DesignDocument,
  reviews: readonly LocalReview[],
  editedMap: Readonly<Record<string, number>> = {},
): string {
  const pageNames = new Map(doc.pages.map(p => [p.id, p.name]))
  const parents = new Map<string, string>()
  for (const node of Object.values(doc.nodes)) {
    for (const child of node.children) parents.set(child, node.id)
  }
  const location = (review: LocalReview) => {
    let section = ''
    let frame = ''
    if (review.nodeId && doc.nodes[review.nodeId]) {
      for (let at: string | undefined = review.nodeId; at; at = parents.get(at)) {
        const node = doc.nodes[at]
        if (!node) break
        if (!frame && node.kind === 'frame') frame = node.name
        if (!section && node.kind === 'section') section = node.name
        if (frame && section) break
      }
    }
    return { section, frame }
  }
  const header = [
    'Thread ID',
    'Page',
    'Section',
    'Frame',
    'Type',
    'Status',
    'X',
    'Y',
    'Message #',
    'Author',
    'Created At',
    'Edited At',
    'Message',
  ].map(csvEscapeCell).join(',')

  const lines: string[] = [header]
  for (const review of reviews) {
    const pageName = pageNames.get(review.pageId) || review.pageId
    const { section, frame } = location(review)
    const kindLabel = review.kind === 'annotation' ? 'Annotation' : 'Comment'
    const statusLabel = review.resolved ? 'Resolved' : 'Open'
    const x = Math.round(review.position.x * 100) / 100
    const y = Math.round(review.position.y * 100) / 100
    review.messages.forEach((m, index) => {
      const editedAt = editedMap[reviewEditKey(doc.id, review.id, m.id)]
      const row = [
        review.id,
        pageName,
        section,
        frame,
        kindLabel,
        statusLabel,
        String(x),
        String(y),
        String(index + 1),
        m.author,
        new Date(m.createdAt).toISOString(),
        editedAt ? new Date(editedAt).toISOString() : '',
        m.text,
      ]
      lines.push(row.map(csvEscapeCell).join(','))
    })
  }
  return `${lines.join('\r\n')}\r\n`
}

/**
 * Export local comments & annotations to grouped Markdown for archival / offline review.
 */
export function exportReviewsToMarkdown(
  doc: DesignDocument,
  reviews: readonly LocalReview[],
  editedMap: Readonly<Record<string, number>> = {},
  locale: 'zh-CN' | 'en' = 'zh-CN',
): string {
  const en = locale === 'en'
  const pageNames = new Map(doc.pages.map(p => [p.id, p.name]))
  const lines: string[] = [
    `# ${doc.name} — ${en ? 'Comments & Annotations' : '评论与标注'}`,
    '',
    en
      ? `Exported ${reviews.length} thread(s).`
      : `共导出 ${reviews.length} 条评审线程。`,
    '',
  ]
  for (const [idx, review] of reviews.entries()) {
    const pageName = pageNames.get(review.pageId) || review.pageId
    const kind = review.kind === 'annotation' ? (en ? 'Annotation' : '标注') : (en ? 'Comment' : '评论')
    const status = review.resolved ? (en ? 'Resolved' : '已解决') : (en ? 'Open' : '未解决')
    const check = review.resolved ? 'x' : ' '
    lines.push(
      `## [${check}] #${idx + 1} · ${kind} (${status}) — ${pageName} (${Math.round(review.position.x)}, ${Math.round(review.position.y)})`,
    )
    lines.push('')
    for (const m of review.messages) {
      const created = formatReviewTimestamp(m.createdAt, locale)
      const editedAt = editedMap[reviewEditKey(doc.id, review.id, m.id)]
      const editedSuffix = editedAt
        ? (en ? ` (edited ${formatReviewTimestamp(editedAt, locale)})` : `（已编辑 ${formatReviewTimestamp(editedAt, locale)}）`)
        : ''
      lines.push(`- **${m.author}** · ${created}${editedSuffix}`)
      lines.push(`  ${m.text.replace(/\r?\n/g, '\n  ')}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

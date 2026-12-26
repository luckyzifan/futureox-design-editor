import type { DesignDocument, LocalReview, Point } from './model'
import { formatReviewCategoryLabel } from './annotation-constants'
import { allParents, apply, worldMatrix } from './geometry'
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
  const date = new Date(ms)
  if (!Number.isFinite(date.getTime())) return ''
  try {
    return getDateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', REVIEW_TIMESTAMP_OPTIONS).format(date)
  } catch {
    return date.toISOString()
  }
}

function formatReviewIsoTimestamp(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  const date = new Date(ms)
  return Number.isFinite(date.getTime()) ? date.toISOString() : ''
}

function sanitizeMarkdownInline(raw: string): string {
  return String(raw ?? '').replace(/(?:\r\n|[\r\n\u2028\u2029])+/g, ' ').trim()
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

/** Resolve a review pin's canvas world coordinates. Layer-anchored reviews
 * store node-local offsets; unanchored pins already store world coordinates. */
export function reviewWorldPosition(
  doc: DesignDocument,
  review: Pick<LocalReview, 'nodeId' | 'position'>,
  parents?: ReadonlyMap<string, string>,
): Point {
  if (review.nodeId && doc.nodes[review.nodeId]) {
    return apply(worldMatrix(doc, review.nodeId, parents), review.position)
  }
  return review.position
}

function csvNumericCell(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return String(Object.is(value, -0) ? 0 : value)
}

function reviewLocation(
  doc: DesignDocument,
  review: LocalReview,
  parents: ReadonlyMap<string, string>,
): { section: string; frame: string; layer: string } {
  let section = ''
  let frame = ''
  let layer = ''
  if (review.nodeId && doc.nodes[review.nodeId]) {
    layer = doc.nodes[review.nodeId].name
    for (let at: string | undefined = review.nodeId; at; at = parents.get(at)) {
      const node = doc.nodes[at]
      if (!node) break
      if (!frame && node.kind === 'frame') frame = node.name
      if (!section && node.kind === 'section') section = node.name
      if (frame && section) break
    }
  }
  return { section, frame, layer }
}

function reviewCategoryCsv(doc: DesignDocument, review: LocalReview): string {
  if (!review.category) return ''
  if (typeof review.category === 'string') {
    const custom = doc.designSystem?.annotationCategories?.find(cat => cat.id === review.category)
    return custom?.label ?? review.category
  }
  return review.category.label || review.category.id
}

function reviewPinnedProperties(review: LocalReview): readonly string[] {
  return review.pinnedProperties ?? review.properties ?? []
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
  const parents = allParents(doc)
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
    'Layer',
    'Category',
    'Pinned Properties',
  ].map(csvEscapeCell).join(',')

  const lines: string[] = [header]
  for (const review of reviews) {
    const pageName = pageNames.get(review.pageId) || review.pageId
    const { section, frame, layer } = reviewLocation(doc, review, parents)
    const kindLabel = review.kind === 'annotation' ? 'Annotation' : 'Comment'
    const statusLabel = review.resolved ? 'Resolved' : 'Open'
    const pos = reviewWorldPosition(doc, review, parents)
    const x = Math.round(pos.x * 100) / 100
    const y = Math.round(pos.y * 100) / 100
    const category = reviewCategoryCsv(doc, review)
    const pinnedProps = reviewPinnedProperties(review).join(', ')
    review.messages.forEach((m, index) => {
      const editedAt = editedMap[reviewEditKey(doc.id, review.id, m.id)]
      const cells = [
        csvEscapeCell(review.id),
        csvEscapeCell(pageName),
        csvEscapeCell(section),
        csvEscapeCell(frame),
        csvEscapeCell(kindLabel),
        csvEscapeCell(statusLabel),
        csvNumericCell(x),
        csvNumericCell(y),
        csvNumericCell(index + 1),
        csvEscapeCell(m.author),
        csvEscapeCell(formatReviewIsoTimestamp(m.createdAt)),
        csvEscapeCell(formatReviewIsoTimestamp(editedAt)),
        csvEscapeCell(m.text),
        csvEscapeCell(layer),
        csvEscapeCell(category),
        csvEscapeCell(pinnedProps),
      ]
      lines.push(cells.join(','))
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
  const parents = allParents(doc)
  const lines: string[] = [
    `# ${sanitizeMarkdownInline(doc.name)} — ${en ? 'Comments & Annotations' : '评论与标注'}`,
    '',
    en
      ? `Exported ${reviews.length} thread(s).`
      : `共导出 ${reviews.length} 条评审线程。`,
    '',
  ]
  for (const [idx, review] of reviews.entries()) {
    const pageName = sanitizeMarkdownInline(pageNames.get(review.pageId) || review.pageId)
    const { section, frame, layer } = reviewLocation(doc, review, parents)
    const breadcrumbParts = [section, frame, layer]
      .map(sanitizeMarkdownInline)
      .filter((part, i, arr) => part && part !== arr[i - 1])
    const breadcrumb = breadcrumbParts.length ? ` · ${breadcrumbParts.join(' / ')}` : ''
    const kind = review.kind === 'annotation' ? (en ? 'Annotation' : '标注') : (en ? 'Comment' : '评论')
    const status = review.resolved ? (en ? 'Resolved' : '已解决') : (en ? 'Open' : '未解决')
    const check = review.resolved ? 'x' : ' '
    const pos = reviewWorldPosition(doc, review, parents)
    const rx = Object.is(Math.round(pos.x), -0) ? 0 : Math.round(pos.x)
    const ry = Object.is(Math.round(pos.y), -0) ? 0 : Math.round(pos.y)
    lines.push(
      `## [${check}] #${idx + 1} · ${kind} (${status}) — ${pageName}${breadcrumb} (${rx}, ${ry})`,
    )
    const categoryLabel = review.category
      ? sanitizeMarkdownInline(formatReviewCategoryLabel(review.category, en, doc.designSystem?.annotationCategories))
      : ''
    const pinnedProps = reviewPinnedProperties(review).map(sanitizeMarkdownInline).filter(Boolean)
    if (categoryLabel || pinnedProps.length) {
      lines.push('')
      if (categoryLabel) lines.push(`- **${en ? 'Category' : '分类'}**: ${categoryLabel}`)
      if (pinnedProps.length) lines.push(`- **${en ? 'Pinned properties' : '钉选属性'}**: ${pinnedProps.join(', ')}`)
    }
    lines.push('')
    for (const m of review.messages) {
      const created = formatReviewTimestamp(m.createdAt, locale)
      const editedAt = editedMap[reviewEditKey(doc.id, review.id, m.id)]
      const formattedEdited = editedAt !== undefined ? formatReviewTimestamp(editedAt, locale) : ''
      const editedSuffix = formattedEdited
        ? (en ? ` (edited ${formattedEdited})` : `（已编辑 ${formattedEdited}）`)
        : ''
      lines.push(`- **${sanitizeMarkdownInline(m.author)}** · ${created}${editedSuffix}`)
      lines.push(`  ${String(m.text ?? '').replace(/\r\n|[\r\n\u2028\u2029]/g, '\n  ')}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { AppSelect } from './AppSelect'
import { useEditorPanelSlice, useEditorReadOnlyMessage } from './editor-selectors'
import { figmaDevMode, useFigmaDevMode } from './figma-dev-mode'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import { SKETCH_RULER_SIZE, sketchToolbarBottom } from './sketch-layout-metrics'
import type { Editor } from './engine'
import { changeAnnotation, changeComment } from './editor-mutation-policy'
import { isProtectedPage, protectedPageIds } from './fig-document'
import { translateProfessional, useProfessionalDialogText } from './professional-dialog-messages'
import { uid, type AnnotationCategory, type DesignNode, type LocalReview, type Point, type ReviewCategory } from './model'
import {
  DEFAULT_ANNOTATION_CATEGORIES,
  PINNABLE_ANNOTATION_PROPERTIES,
  annotationCategoryLabel,
  formatReviewCategoryLabel,
  resolveAnnotationCategory,
} from './annotation-constants'

const REVIEW_CATEGORIES: readonly { id: ReviewCategory; zh: string; en: string }[] = [
  { id: 'general', zh: '通用', en: 'General' },
  { id: 'development', zh: '开发', en: 'Development' },
  { id: 'interaction', zh: '交互', en: 'Interaction' },
  { id: 'accessibility', zh: '无障碍', en: 'Accessibility' },
  { id: 'content', zh: '文案', en: 'Content' },
]

const PINNABLE_PROPERTIES: readonly { id: string; zh: string; en: string }[] = [
  { id: 'width', zh: '宽度', en: 'Width' },
  { id: 'height', zh: '高度', en: 'Height' },
  { id: 'cornerRadius', zh: '圆角', en: 'Corner radius' },
  { id: 'fontSize', zh: '字号', en: 'Font size' },
  { id: 'fills', zh: '填充', en: 'Fill' },
  { id: 'strokes', zh: '描边', en: 'Stroke' },
  { id: 'opacity', zh: '不透明度', en: 'Opacity' },
  { id: 'gap', zh: '间距', en: 'Gap' },
]
const PINNED_PROPERTY_LABELS: Readonly<Record<string, { zh: string; en: string }>> = {
  ...Object.fromEntries(PINNABLE_PROPERTIES.map(prop => [prop.id, { zh: prop.zh, en: prop.en }])),
}
function pinnedPropertyLabel(prop: string, en: boolean) {
  const label = PINNED_PROPERTY_LABELS[prop]
  return label ? (en ? label.en : label.zh) : prop
}

function formatPinnedPx(value: number): string {
  return `${Math.round(value * 100) / 100}px`
}

export function formatPinnedPropertyValue(node: DesignNode, prop: string): string | undefined {
  switch (prop) {
    case 'width': return formatPinnedPx(node.width)
    case 'height': return formatPinnedPx(node.height)
    case 'cornerRadius': {
      if (node.kind === 'polygon' || node.kind === 'star') {
        return formatPinnedPx(node.cornerRadius ?? 0)
      }
      const radii = node.radii
      if (Array.isArray(radii) && radii.length > 0 && radii.every(Number.isFinite)) {
        const hasAnyRadius = radii.some((v) => v > 0)
        if (!hasAnyRadius && typeof node.cornerRadius === 'number' && Number.isFinite(node.cornerRadius) && node.cornerRadius > 0) {
          return formatPinnedPx(node.cornerRadius)
        }
        const uniform = radii.every((v) => Math.abs(v - radii[0]) <= 1e-6)
        return uniform ? formatPinnedPx(radii[0]) : radii.map(formatPinnedPx).join(' / ')
      }
      return formatPinnedPx(node.cornerRadius ?? 0)
    }
    case 'fontSize': return node.kind === 'text' ? `${node.fontSize}px` : undefined
    case 'fills': {
      const visibleFills = node.fills.filter((f) => f.visible !== false)
      const solid = visibleFills.find((f) => f.kind === 'solid')
      return solid?.color ?? (visibleFills[0]?.kind ?? 'none')
    }
    case 'strokes': {
      const stroke = node.strokes.find((st) => st.visible && st.paint.visible)
      if (!stroke) return 'none'
      const widthText = formatPinnedPx(stroke.width)
      return stroke.paint.kind === 'solid' && stroke.paint.color ? `${widthText} ${stroke.paint.color}` : widthText
    }
    case 'opacity': return `${Math.round(node.opacity * 100)}%`
    case 'gap':
      return node.layout && node.layout.mode !== 'none'
        ? formatPinnedPx(node.layout.gap)
        : undefined
    default: return undefined
  }
}
import { apply, inverse, worldMatrix } from './geometry'
import { worldToScreen, type CanvasCamera } from './canvas-camera'
import { commitPendingEdits, registerPendingEdit, pendingEditsChanged } from './pending-edits'
import { download } from './persistence'
import { filename } from './export-names'
import {
  defaultReviewAuthor,
  exportReviewsToCsv,
  exportReviewsToMarkdown,
  formatReviewTimestamp,
  loadReviewAuthorName,
  loadReviewEditedMap,
  recordReviewEditedAt,
  reviewEditKey,
  saveReviewAuthorName,
} from './review-export'
import { reviewPoint } from './review-geometry'
export { reviewPoint } from './review-geometry'

function saveLocalReview(
  editor: Editor,
  text: string,
  optionsOrAuthor?: string | { category?: AnnotationCategory | ReviewCategory; properties?: string[]; pinnedProperties?: string[]; authorName?: string },
): boolean {
  const options = typeof optionsOrAuthor === 'string' ? { authorName: optionsOrAuthor } : optionsOrAuthor
  const locale = interfacePreference.getSnapshot().locale
  const authorName = options?.authorName ?? loadReviewAuthorName(locale)
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 10000) return false
  const state = editor.state
  const draft = state.commentDraft
  const current = state.doc.reviews?.find((review) => review.id === state.commentSelection)
  const author = authorName.trim().slice(0, 200) || defaultReviewAuthor(locale)
  const message = { id: uid(), author, text: trimmed, createdAt: Date.now() }
  if (draft) {
    const draftPageId = draft.pageId && state.doc.pages.some(p => p.id === draft.pageId) ? draft.pageId : state.page
    if (isProtectedPage(state.doc, draftPageId)) return false
    const id = uid()
    const result = (draft.kind === 'annotation' ? changeAnnotation : changeComment)(editor, draft.kind === 'annotation' ? '添加标注' : '添加本地评论', (doc) => {
      const targetPageId = draft.pageId && doc.pages.some(p => p.id === draft.pageId) && !isProtectedPage(doc, draft.pageId) ? draft.pageId : state.page
      const nodeId = draft.nodeId && doc.nodes[draft.nodeId] ? draft.nodeId : undefined
      const position = nodeId ? apply(inverse(worldMatrix(doc, nodeId)), draft.position) : draft.position
      const savedProps = (options?.pinnedProperties ?? options?.properties)?.slice(0, 16)
      ;(doc.reviews ??= []).push({
        id,
        pageId: targetPageId,
        nodeId,
        position,
        kind: draft.kind,
        resolved: false,
        messages: [message],
        ...(draft.kind === 'annotation' && options?.category ? { category: options.category } : {}),
        ...(draft.kind === 'annotation' && savedProps?.length ? { properties: [...savedProps], pinnedProperties: [...savedProps] } : {}),
      })
    })
    if (result.status === 'rejected') return false
    const prefs = interfacePreference.getSnapshot()
    if (draft.kind === 'comment') {
      if (prefs.uiMode === 'sketch' && !prefs.sketchComments) interfacePreference.set({ sketchComments: true })
      else if (prefs.uiMode !== 'sketch' && !prefs.figmaComments) interfacePreference.set({ figmaComments: true })
    } else if (draft.kind === 'annotation' && prefs.uiMode !== 'sketch' && !prefs.figmaAnnotations) {
      interfacePreference.set({ figmaAnnotations: true })
    }
    editor.set({ commentDraft: undefined, commentSelection: id })
    return true
  }
  if (!current || isProtectedPage(state.doc, current.pageId)) return false
  const result = (current.kind === 'annotation' ? changeAnnotation : changeComment)(editor, current.kind === 'annotation' ? '回复标注' : '回复本地评论', (doc) => {
    doc.reviews!.find((review) => review.id === current.id)!.messages.push(message)
  })
  return result.status !== 'rejected'
}
const FIGMA_DEV_ONLY_MESSAGE = '开发模式只能查看，不能修改文档'

function isReviewWriteBlockedLive(editor: Editor): boolean {
  return editor.readOnly && !(figmaDevMode() && editor.readOnlyMessage === FIGMA_DEV_ONLY_MESSAGE)
}

function useReviewWriteBlocked(editor: Editor): boolean {
  const readOnlyMessage = useEditorReadOnlyMessage(editor)
  const devMode = useFigmaDevMode()
  return !!readOnlyMessage && !(devMode && readOnlyMessage === FIGMA_DEV_ONLY_MESSAGE)
}

export function ReviewsPanel({ editor }: { editor: Editor }) {
  const { locale, tr } = useProfessionalDialogText()
  const en = locale === 'en'
  const tx = (zh: string, enText: string) => (en ? enText : zh)
  const readOnlyBlocked = useReviewWriteBlocked(editor)
  const {
    uiMode,
    sketchComments,
    sketchResolved,
    figmaComments,
    figmaAnnotations,
    figmaResolved,
  } = useInterfacePreferences()
  const sketch = uiMode === 'sketch'
  const s = useEditorPanelSlice(editor, panel => ({
      doc: panel.doc,
      page: panel.page,
      tool: panel.tool,
      commentDraft: panel.commentDraft,
      commentSelection: panel.commentSelection,
    })),
    [text, setText] = useState(''),
    [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'resolved'>(() =>
      (sketch ? sketchResolved : figmaResolved) ? 'all' : 'open'),
    [kindFilter, setKindFilter] = useState<'all' | 'comment' | 'annotation'>('all'),
    [pageScope, setPageScope] = useState<'current' | 'all'>('current'),
    [searchQuery, setSearchQuery] = useState(''),
    [authorName, setAuthorName] = useState(() => loadReviewAuthorName(locale)),
    [editingMessageId, setEditingMessageId] = useState<string | null>(null),
    [editText, setEditText] = useState(''),
    [editedMap, setEditedMap] = useState<Record<string, number>>(() => loadReviewEditedMap())
  const hiddenPages = useMemo(() => protectedPageIds(s.doc), [s.doc])
  const resolved = sketch ? sketchResolved : figmaResolved
  const reviewKindAllowed = (r: LocalReview) =>
    sketch ? r.kind === 'comment' && sketchComments : (r.kind === 'comment' ? figmaComments : figmaAnnotations)
  const reviewAvailable = (r: LocalReview) => {
    if (hiddenPages.has(r.pageId)) return false
    if (!reviewKindAllowed(r)) return false
    if (r.resolved && !resolved) return false
    if (sketch && r.kind !== 'comment' && r.resolved) return false
    return true
  }
  const reviewVisible = (r: LocalReview, showResolved = resolved) => {
    if (hiddenPages.has(r.pageId)) return false
    if (pageScope === 'current' && r.pageId !== s.page) return false
    if (!reviewKindAllowed(r)) return false
    if (r.resolved && !showResolved) return false
    if (sketch && r.kind !== 'comment' && r.resolved) return false
    if (statusFilter === 'resolved') return r.resolved
    if (statusFilter === 'open') return !r.resolved
    return !r.resolved || showResolved
  }
  const selectedReview = s.doc.reviews?.find((r) => r.id === s.commentSelection)
  // A pin explicitly selected on the canvas must stay inspectable even when
  // the list's status/search/page filters hide its row.
  const current = selectedReview && reviewAvailable(selectedReview) ? selectedReview : undefined
  const reviewWriteDisabled = readOnlyBlocked || (!!current && isProtectedPage(s.doc, current.pageId))
  useEffect(() => {
    if (readOnlyBlocked) {
      setEditingMessageId(null)
      setEditText('')
    }
  }, [readOnlyBlocked])
  useEffect(() => {
    if (resolved && statusFilter === 'open') setStatusFilter('all')
    else if (!resolved && statusFilter !== 'open') setStatusFilter('open')
  }, [resolved, statusFilter])
  const draft = sketch && s.commentDraft?.kind === 'annotation' ? undefined : s.commentDraft
  function setResolved(on: boolean) {
    interfacePreference.set(sketch ? { sketchResolved: on } : { figmaResolved: on })
    setStatusFilter(on ? 'all' : 'open')
    if (!on && selectedReview?.resolved) {
      dirty.current = ''
      setText('')
      editor.set({ commentSelection: undefined })
      pendingEditsChanged(editor)
    }
  }
  const dirty = useRef(''),
    submitting = useRef(false),
    composing = useRef(false),
    input = useRef<HTMLTextAreaElement>(null)
  dirty.current = text
  useEffect(
    () =>
      registerPendingEdit(editor, {
        dirty: () => !!dirty.current || composing.current,
        commit: () => {
          if (submitting.current && !composing.current) return true
          input.current?.focus()
          editor.notify(translateProfessional('请先保存或取消评论草稿', interfacePreference.getSnapshot().locale))
          return false
        },
      }),
    [editor],
  )
  const isAnnotation = !sketch && (draft ? draft.kind === 'annotation' : current ? current.kind === 'annotation' : s.tool === 'annotate')
  useEffect(() => {
    setText('')
    setEditingMessageId(null)
    setEditText('')
  }, [s.commentSelection, draft, editor.sessionGeneration])
  const pageNameById = useMemo(
    () => new Map(s.doc.pages.map(p => [p.id, p.name])),
    [s.doc.pages],
  )
  const activeKindFilter = sketch && kindFilter === 'annotation' ? 'all' : kindFilter
  const filteredReviews = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return (s.doc.reviews || []).filter(r => {
      if (!reviewVisible(r)) return false
      if (activeKindFilter !== 'all' && r.kind !== activeKindFilter) return false
      if (q) {
        const hit = r.messages.some(
          m => m.text.toLowerCase().includes(q) || m.author.toLowerCase().includes(q),
        )
        if (!hit) return false
      }
      return true
    })
  }, [s.doc.reviews, hiddenPages, s.page, pageScope, statusFilter, resolved, activeKindFilter, searchQuery, sketch, sketchComments, figmaComments, figmaAnnotations])
  const close = () => {
    if (!commitPendingEdits(editor)) return
    editor.set({ tool: 'select', commentDraft: undefined, commentSelection: undefined })
  }
  function submit() {
    if (reviewWriteDisabled || isReviewWriteBlockedLive(editor) || !text.trim() || text.length > 10000 || composing.current) return
    submitting.current = true
    const ready = commitPendingEdits(editor)
    submitting.current = false
    if (!ready || !saveLocalReview(editor, text, authorName)) return
    dirty.current = ''
    setText('')
    pendingEditsChanged(editor)
  }
  function saveEditedMessage(reviewId: string, messageId: string) {
    if (reviewWriteDisabled || isReviewWriteBlockedLive(editor)) return
    const nextText = editText.trim()
    if (!nextText || nextText.length > 10000) return
    const targetReview = s.doc.reviews?.find(r => r.id === reviewId)
    if (!targetReview || isProtectedPage(s.doc, targetReview.pageId)) return
    const isAnn = targetReview.kind === 'annotation'
    const result = (isAnn ? changeAnnotation : changeComment)(editor, isAnn ? '编辑标注' : '编辑本地评论', (d) => {
      const target = d.reviews?.find(r => r.id === reviewId)?.messages.find(m => m.id === messageId)
      if (target) target.text = nextText
    })
    if (result.status === 'rejected') return
    setEditedMap(prev => recordReviewEditedAt(prev, reviewEditKey(s.doc.id, reviewId, messageId)))
    setEditingMessageId(null)
    setEditText('')
  }
  function deleteSingleMessage(reviewId: string, messageId: string) {
    if (reviewWriteDisabled || isReviewWriteBlockedLive(editor)) return
    const targetReview = s.doc.reviews?.find(r => r.id === reviewId)
    if (!targetReview || isProtectedPage(s.doc, targetReview.pageId)) return
    const isAnn = targetReview.kind === 'annotation'
    if (targetReview.messages.length <= 1) {
      const result = (isAnn ? changeAnnotation : changeComment)(editor, isAnn ? '删除标注' : '删除本地评论', (d) => {
        d.reviews = d.reviews!.filter(r => r.id !== reviewId)
      })
      if (result.status === 'rejected') return
      editor.set({ commentSelection: undefined })
      return
    }
    const result = (isAnn ? changeAnnotation : changeComment)(editor, isAnn ? '删除标注回复' : '删除评论回复', (d) => {
      const review = d.reviews?.find(r => r.id === reviewId)
      if (review) review.messages = review.messages.filter(m => m.id !== messageId)
    })
    if (result.status === 'rejected') return
    if (editingMessageId === messageId) {
      setEditingMessageId(null)
      setEditText('')
    }
  }
  function exportCsv() {
    if (!filteredReviews.length) return
    const csv = exportReviewsToCsv(s.doc, filteredReviews, editedMap)
    download(`${filename(s.doc.name)}-comments.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  }
  function exportMarkdown() {
    if (!filteredReviews.length) return
    const md = exportReviewsToMarkdown(s.doc, filteredReviews, editedMap, locale)
    download(`${filename(s.doc.name)}-comments.md`, new Blob([md], { type: 'text/markdown;charset=utf-8' }))
  }
  return (
    <aside
      className="inspector local-reviews"
      aria-label={tr('本地评论与标注')}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.target === input.current && e.key === 'Enter' && !e.altKey &&
            !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          // Sketch submits with Command+Enter. Figma comments submit with
          // Enter or Command/Ctrl+Enter; Shift+Enter keeps a line break.
          const submitChord = sketch
            ? (e.metaKey || e.ctrlKey) && !e.shiftKey
            : e.metaKey || e.ctrlKey || !e.shiftKey
          if (submitChord) {
            e.preventDefault()
            if (!e.repeat) submit()
            return
          }
        }
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault()
        if (e.repeat) return
        if (draft) {
          dirty.current = ''
          setText('')
          editor.set({ tool: 'select', commentDraft: undefined, commentSelection: undefined })
          pendingEditsChanged(editor)
          return
        }
        if (current) {
          dirty.current = ''
          setText('')
          editor.set({ commentSelection: undefined })
        }
      }}
    >
      <header className="panel-title">
        <strong>{tr(isAnnotation ? '标注' : '评论')}</strong>
        <button aria-label={tr(isAnnotation ? '关闭标注' : '关闭评论')} onClick={close}>
          ×
        </button>
      </header>
      <p className="muted">{tr('保存在本机设计文件中')}</p>
      <div className="review-controls" style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 8 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11 }}>
          <span>{tx('作者名称', 'Author')}</span>
          <input
            type="text"
            maxLength={200}
            aria-label={tx('本地评论作者名', 'Local comment author name')}
            value={authorName}
            onChange={e => setAuthorName(e.target.value)}
            onBlur={() => setAuthorName(saveReviewAuthorName(authorName, locale))}
            style={{ flex: 1, minWidth: 0 }}
          />
        </label>
        <input
          type="search"
          aria-label={tx('搜索评论与标注', 'Search comments and annotations')}
          placeholder={tx('搜索评论内容或作者…', 'Search text or author…')}
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
        />
        <div role="group" aria-label={tx('状态筛选', 'Status filter')} className="review-filter-row">
          {(['all', 'open', 'resolved'] as const).map(status => (
            <button
              key={status}
              type="button"
              className="review-filter"
              aria-pressed={statusFilter === status}
              onClick={() => {
                if (status === 'open') {
                  setResolved(false)
                } else {
                  interfacePreference.set(sketch ? { sketchResolved: true } : { figmaResolved: true })
                  setStatusFilter(status)
                }
              }}
            >
              {status === 'all' ? tx('全部', 'All') : status === 'open' ? tx('未解决', 'Open') : tx('已解决', 'Resolved')}
            </button>
          ))}
        </div>
        <div role="group" aria-label={tx('类型筛选', 'Kind filter')} className="review-filter-row">
          {(sketch ? (['all', 'comment'] as const) : (['all', 'comment', 'annotation'] as const)).map(kind => (
            <button
              key={kind}
              type="button"
              className="review-filter"
              aria-pressed={activeKindFilter === kind}
              onClick={() => setKindFilter(kind)}
            >
              {kind === 'all' ? tx('全部类型', 'All types') : kind === 'comment' ? tx('评论', 'Comments') : tx('标注', 'Annotations')}
            </button>
          ))}
        </div>
        <div role="group" aria-label={tx('页面范围', 'Page scope')} className="review-filter-row">
          <button
            type="button"
            className="review-filter"
            aria-pressed={pageScope === 'current'}
            onClick={() => setPageScope('current')}
          >
            {tx('当前页', 'Current page')}
          </button>
          <button
            type="button"
            className="review-filter"
            aria-pressed={pageScope === 'all'}
            onClick={() => setPageScope('all')}
          >
            {tx('全部页面', 'All pages')}
          </button>
        </div>
        <label className="review-show-resolved">
          <input type="checkbox" checked={resolved} onChange={(e) => setResolved(e.target.checked)} />
          {tr('显示已解决')}
        </label>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={!filteredReviews.length}
            onClick={exportCsv}
          >
            {tx('将评论导出为 CSV 格式…', 'Export comments as CSV…')}
          </button>
          <button
            type="button"
            disabled={!filteredReviews.length}
            onClick={exportMarkdown}
          >
            {tx('导出 Markdown', 'Export Markdown')}
          </button>
        </div>
      </div>
      {!draft && !current && <p>{tr(isAnnotation ? '点击画布放置标注，或选择已有标注。' : '点击画布放置评论，或选择已有评论。')}</p>}
      {filteredReviews.map((r) => {
        const lastMsg = r.messages[r.messages.length - 1]
        const pageLabel = pageScope === 'all' ? pageNameById.get(r.pageId) : undefined
        return (
          <button
            key={r.id}
            className="review-thread"
            aria-pressed={r.id === current?.id}
            onClick={() => {
              if (!commitPendingEdits(editor)) return
              if (isProtectedPage(editor.state.doc, r.pageId)) return
              const nextTool = r.kind === 'annotation' ? 'annotate' : 'comments'
              if (r.pageId !== editor.state.page) {
                if (!editor.switchPage(r.pageId)) return
              }
              editor.set({ tool: nextTool, commentSelection: r.id, commentDraft: undefined })
            }}
          >
            <span>
              {tr(r.kind === 'annotation' ? '标注' : '评论')}
              {r.category ? ` · ${formatReviewCategoryLabel(r.category, en, s.doc.designSystem?.annotationCategories)}` : ''}
              {r.resolved ? tr('· 已解决') : ''}
              {pageLabel ? ` · ${pageLabel}` : ''}
            </span>
            <span>{r.messages[0]?.text}</span>
            <small>
              {tr(`${r.messages.length} 条消息`)}
              {lastMsg ? ` · ${formatReviewTimestamp(lastMsg.createdAt, locale)}` : ''}
            </small>
          </button>
        )
      })}
      {current && (
        <section aria-label={tr(current.kind === 'annotation' ? '标注内容' : '评论内容')}>
          {(() => {
            const customCategories = s.doc.designSystem?.annotationCategories
            const resolvedCategory = resolveAnnotationCategory(current.category, customCategories)
            return resolvedCategory ? (
              <div className="annotation-category-badge" data-testid="annotation-category-badge" style={{ borderColor: resolvedCategory.color }}>
                <i style={{ background: resolvedCategory.color }} aria-hidden="true" />
                {annotationCategoryLabel(resolvedCategory, en)}
              </div>
            ) : null
          })()}
          {current.kind === 'annotation' && (() => {
            const customCategories = s.doc.designSystem?.annotationCategories ?? []
            const currentCatId = typeof current.category === 'string' ? current.category : (current.category?.id ?? 'general')
            const activePinned = current.pinnedProperties ?? current.properties ?? []
            const ownerNode = current.nodeId ? s.doc.nodes[current.nodeId] : undefined
            const extraCustom = customCategories.filter((cat) => !REVIEW_CATEGORIES.some((builtIn) => builtIn.id === cat.id))
            return (
              <div className="annotation-meta" data-testid="annotation-meta">
                <label>
                  <span>{tr('分类')}</span>
                  <AppSelect
                    triggerTestId="annotation-category-select"
                    ariaLabel={tr('标注分类')}
                    disabled={reviewWriteDisabled}
                    value={currentCatId}
                    options={[
                      ...REVIEW_CATEGORIES.map((c) => ({ value: c.id, label: en ? c.en : c.zh })),
                      ...extraCustom.map((cat) => ({ value: cat.id, label: annotationCategoryLabel(cat, en) })),
                    ]}
                    onChange={(nextValue) => {
                      if (reviewWriteDisabled || isReviewWriteBlockedLive(editor)) return
                      const nextCat = nextValue as ReviewCategory
                      changeAnnotation(editor, '更新标注分类', (d) => {
                        const target = d.reviews?.find((r) => r.id === current.id)
                        if (target) {
                          const foundObj = resolveAnnotationCategory(nextCat, d.designSystem?.annotationCategories)
                          target.category = foundObj ? { ...foundObj } : nextCat
                        }
                      })
                    }}
                  />
                </label>
                {ownerNode && (
                  <div className="annotation-pinned-properties" data-testid="annotation-pinned-properties">
                    <div className="annotation-pin-toggles">
                      {PINNABLE_PROPERTIES.map((prop) => {
                        const pinned = activePinned.includes(prop.id)
                        return (
                          <label key={prop.id} className="annotation-pin-option">
                            <input
                              type="checkbox"
                              data-testid={`annotation-pin-${prop.id}`}
                              disabled={reviewWriteDisabled}
                              checked={pinned}
                              onChange={(e) => {
                                if (reviewWriteDisabled || isReviewWriteBlockedLive(editor)) return
                                changeAnnotation(editor, '更新锚定属性', (d) => {
                                  const target = d.reviews?.find((r) => r.id === current.id)
                                  if (!target) return
                                  const next = new Set(target.pinnedProperties ?? target.properties ?? [])
                                  if (e.target.checked) next.add(prop.id)
                                  else next.delete(prop.id)
                                  const list = [...next]
                                  // Keep properties and pinnedProperties synchronized across Design and Dev modes.
                                  target.pinnedProperties = list
                                  target.properties = [...list]
                                })
                              }}
                            />
                            {pinnedPropertyLabel(prop.id, en)}
                          </label>
                        )
                      })}
                    </div>
                    {activePinned.length > 0 && (
                      <div className="annotation-pin-chips" data-testid="annotation-pin-chips">
                        {activePinned.map((prop) => {
                          const value = formatPinnedPropertyValue(ownerNode, prop)
                          const label = pinnedPropertyLabel(prop, en)
                          return (
                            <span key={prop} className="annotation-pin-chip annotation-property-chip" data-testid={`annotation-chip-${prop}`}>
                              {value !== undefined ? `${label}: ${value}` : label}
                            </span>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })()}
          {current.messages.map((m) => {
            const editedAt = editedMap[reviewEditKey(s.doc.id, current.id, m.id)]
            const editingThis = editingMessageId === m.id
            return (
              <article key={m.id}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <strong>{m.author}</strong>
                  <time dateTime={new Date(m.createdAt).toISOString()} style={{ fontSize: 10, opacity: 0.72 }}>
                    {formatReviewTimestamp(m.createdAt, locale)}
                    {editedAt ? ` · ${tx('已编辑', 'Edited')}` : ''}
                  </time>
                </div>
                {editingThis ? (
                  <form
                    onSubmit={e => {
                      e.preventDefault()
                      saveEditedMessage(current.id, m.id)
                    }}
                  >
                    <textarea
                      aria-label={tx('编辑消息内容', 'Edit message text')}
                      disabled={reviewWriteDisabled}
                      maxLength={10000}
                      value={editText}
                      onChange={e => setEditText(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button type="submit" disabled={reviewWriteDisabled || !editText.trim()}>
                        {tx('保存编辑', 'Save edit')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingMessageId(null)
                          setEditText('')
                        }}
                      >
                        {tx('取消', 'Cancel')}
                      </button>
                    </div>
                  </form>
                ) : (
                  <>
                    <p style={{ whiteSpace: 'pre-wrap' }}>{m.text}</p>
                    <div style={{ display: 'flex', gap: 4, fontSize: 11 }}>
                      <button
                        type="button"
                        disabled={reviewWriteDisabled}
                        aria-label={tx('编辑此条消息', 'Edit message')}
                        onClick={() => {
                          if (reviewWriteDisabled) return
                          setEditingMessageId(m.id)
                          setEditText(m.text)
                        }}
                      >
                        {tx('编辑', 'Edit')}
                      </button>
                      <button
                        type="button"
                        disabled={reviewWriteDisabled}
                        aria-label={tx('删除此条消息', 'Delete message')}
                        onClick={() => deleteSingleMessage(current.id, m.id)}
                      >
                        {tx('删除', 'Delete')}
                      </button>
                    </div>
                  </>
                )}
              </article>
            )
          })}
          <button
            disabled={reviewWriteDisabled}
            onClick={() => {
              if (reviewWriteDisabled || isReviewWriteBlockedLive(editor)) return
              const nextResolved = !current.resolved
              const applyReview = current.kind === 'annotation' ? changeAnnotation : changeComment
              const result = applyReview(
                editor,
                current.kind === 'annotation'
                  ? (current.resolved ? '重新打开标注' : '解决标注')
                  : (current.resolved ? '重新打开评论' : '解决评论'),
                (d) => {
                  const target = d.reviews?.find((r) => r.id === current.id)
                  if (target) target.resolved = nextResolved
                },
              )
              if (result.status !== 'rejected' && nextResolved && !resolved) {
                dirty.current = ''
                setText('')
                editor.set({ commentSelection: undefined })
                pendingEditsChanged(editor)
              }
            }}
          >
            {tr(current.resolved ? '重新打开' : '标为已解决')}
          </button>
          <button
            disabled={reviewWriteDisabled}
            onClick={() => {
              if (reviewWriteDisabled || isReviewWriteBlockedLive(editor)) return
              const result = (current.kind === 'annotation' ? changeAnnotation : changeComment)(editor, current.kind === 'annotation' ? '删除标注' : '删除本地评论', (d) => {
                if (d.reviews) d.reviews = d.reviews.filter((r) => r.id !== current.id)
              })
              if (result.status !== 'rejected') editor.set({ commentSelection: undefined })
            }}
          >
            {tr(current.kind === 'annotation' ? '删除标注' : '删除评论')}
          </button>
        </section>
      )}
      {current && !draft && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          <textarea
            ref={input}
            disabled={reviewWriteDisabled}
            onCompositionStart={() => {
              composing.current = true
              pendingEditsChanged(editor)
            }}
            onCompositionEnd={() => {
              composing.current = false
              pendingEditsChanged(editor)
            }}
            aria-label={tr('回复正文')}
            placeholder={tr('回复…')}
            maxLength={10000}
            value={text}
            onChange={(e) => {
              dirty.current = e.target.value
              setText(e.target.value)
              pendingEditsChanged(editor)
            }}
            autoFocus={!reviewWriteDisabled}
          />
          <button type="submit" disabled={reviewWriteDisabled || !text.trim()}>
            {tr('保存回复')}
          </button>
        </form>
      )}
    </aside>
  )
}

const COMMENT_POPOVER_WIDTH = 232
const COMMENT_POPOVER_HEIGHT = 132

/** In-place comment pin and composer. The inspector keeps the thread list. */
export function CommentDraftComposer({ editor, draft, view, viewport }: {
  editor: Editor
  draft: { position: Point; nodeId?: string; kind: 'comment' | 'annotation' }
  view: CanvasCamera
  viewport: { width: number; height: number }
}) {
  const { tr } = useProfessionalDialogText()
  const { uiMode, locale, interfaceScale } = useInterfacePreferences()
  const en = locale === 'en'
  const readOnlyBlocked = useReviewWriteBlocked(editor)
  const [text, setText] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [pinnedProps, setPinnedProps] = useState<string[]>([])
  const customCategories = editor.state.doc.designSystem?.annotationCategories ?? []
  const categories = [
    ...customCategories,
    ...DEFAULT_ANNOTATION_CATEGORIES.filter((c) => !customCategories.some((item) => item.id === c.id)),
  ]
  const dirty = useRef(''),
    submitting = useRef(false),
    composing = useRef(false),
    input = useRef<HTMLTextAreaElement>(null),
    offViewportRef = useRef(false)
  const screen = worldToScreen(view, draft.position)
  const offViewport = viewport.width <= 0 || viewport.height <= 0 ||
    screen.x < -32 || screen.x > viewport.width + 32 || screen.y < -32 || screen.y > viewport.height + 32
  offViewportRef.current = offViewport
  dirty.current = text
  const discardDraft = (exitTool = false) => {
    dirty.current = ''
    composing.current = false
    setText('')
    editor.set(exitTool
      ? { tool: 'select', commentDraft: undefined, commentSelection: undefined }
      : { commentDraft: undefined })
    pendingEditsChanged(editor)
  }
  useEffect(() => { setText(''); setCategoryId(''); setPinnedProps([]) }, [draft, editor.sessionGeneration])
  useEffect(
    () =>
      registerPendingEdit(editor, {
        dirty: () => !!dirty.current || composing.current,
        commit: () => {
          if (submitting.current && !composing.current) return true
          if (offViewportRef.current) {
            // An off-viewport draft has no anchored popover on screen; release it
            // cleanly on page switch / close instead of soft-locking the editor.
            discardDraft(false)
            return true
          }
          input.current?.focus()
          editor.notify(translateProfessional('请先保存或取消评论草稿', interfacePreference.getSnapshot().locale))
          return false
        },
      }),
    [editor],
  )
  useEffect(() => {
    if (!offViewport || typeof window === 'undefined') return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation?.()
      if (!event.repeat) discardDraft(true)
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [offViewport, editor])
  function submit() {
    if (readOnlyBlocked || !text.trim() || text.length > 10000 || composing.current) return
    submitting.current = true
    const ready = commitPendingEdits(editor)
    submitting.current = false
    if (!ready || !saveLocalReview(editor, text, draft.kind === 'annotation' ? {
      category: categories.find((c) => c.id === categoryId),
      properties: pinnedProps,
      pinnedProperties: pinnedProps,
    } : undefined)) return
    dirty.current = ''
    setText('')
    pendingEditsChanged(editor)
  }
  if (viewport.width <= 0 || viewport.height <= 0) return null
  if (offViewport) {
    if (!text && !composing.current) return null
    const bottomMargin = uiMode === 'figma' ? 84 : 16
    return (
      <div
        className="comment-popover comment-offscreen-bar"
        data-testid="comment-draft-offscreen-bar"
        role="region"
        aria-label={tr(draft.kind === 'annotation' ? '未保存的标注草稿在当前视口外' : '未保存的评论草稿在当前视口外')}
        style={{ position: 'absolute', left: '50%', bottom: bottomMargin, transform: 'translateX(-50%)', zIndex: 40 }}
        onPointerDownCapture={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        <span>{tr(draft.kind === 'annotation' ? '未保存的标注草稿在当前视口外' : '未保存的评论草稿在当前视口外')}</span>
        <div className="comment-actions">
          <button type="button" disabled={readOnlyBlocked || !text.trim()} onClick={submit}>
            {tr(draft.kind === 'annotation' ? '保存标注' : '保存评论')}
          </button>
          <button type="button" data-testid="comment-draft-offscreen-cancel" onClick={() => discardDraft(false)}>
            {tr('取消')}
          </button>
        </div>
      </div>
    )
  }
  const minTop = uiMode === 'sketch' ? sketchToolbarBottom(interfaceScale) + 8 + (editor.state.rulers ? SKETCH_RULER_SIZE : 0) : 8
  const bottomMargin = uiMode === 'figma' ? 76 : 12
  const left = Math.max(8, Math.min(screen.x + 18, Math.max(8, viewport.width - COMMENT_POPOVER_WIDTH - 8)))
  const top = Math.max(minTop, Math.min(screen.y - 12, Math.max(minTop, viewport.height - COMMENT_POPOVER_HEIGHT - bottomMargin)))
  const popoverStyle: CSSProperties = { left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)` }
  return (
    <>
      <svg
        className="comment-draft-pin"
        data-testid="comment-draft-pin"
        width="28"
        height="28"
        viewBox="0 0 28 28"
        aria-hidden="true"
        style={{ left: 0, top: 0, transform: `translate3d(${screen.x}px, ${screen.y}px, 0) translate(-4px, -26px)` }}
      >
        <path
          d="M7 5.2h13.2a2 2 0 0 1 2 2v7.4a2 2 0 0 1-2 2H12.4L8.2 21.2v-4.6H7a2 2 0 0 1-2-2V7.2a2 2 0 0 1 2-2z"
          fill={draft.kind === 'annotation' ? '#c46fe6' : uiMode === 'sketch' ? '#595bff' : '#0d99ff'}
          stroke="white"
          strokeWidth="1.6"
        />
      </svg>
      <form
        className="comment-popover"
        data-testid="comment-draft-popover"
        style={popoverStyle}
        onPointerDownCapture={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.target === input.current && event.key === 'Enter' && !event.altKey &&
              !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            const submitChord = uiMode === 'sketch'
              ? (event.metaKey || event.ctrlKey) && !event.shiftKey
              : event.metaKey || event.ctrlKey || !event.shiftKey
            if (submitChord) {
              event.preventDefault()
              if (!event.repeat) submit()
              return
            }
          }
          if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (event.repeat) return
          dirty.current = ''
          setText('')
          editor.set({ tool: 'select', commentDraft: undefined, commentSelection: undefined })
          pendingEditsChanged(editor)
        }}
      >
        {draft.kind === 'annotation' && (
          <div className="annotation-draft-options annotation-draft-meta" data-testid="annotation-draft-meta">
            <AppSelect
              triggerTestId="annotation-draft-category"
              ariaLabel={tr('标注分类')}
              disabled={readOnlyBlocked}
              value={categoryId}
              options={[
                { value: '', label: tr('无分类') },
                ...categories.map((cat) => ({ value: cat.id, label: annotationCategoryLabel(cat, en) })),
              ]}
              onChange={setCategoryId}
            />
            {draft.nodeId && (
              <div className="annotation-pin-selector" role="group" aria-label={tr('钉选属性')}>
                {PINNABLE_ANNOTATION_PROPERTIES.map((prop) => (
                  <label key={prop}>
                    <input type="checkbox" disabled={readOnlyBlocked} data-testid={`annotation-draft-pin-${prop}`} checked={pinnedProps.includes(prop)}
                      onChange={(e) => setPinnedProps((prev) => e.target.checked ? [...prev, prop] : prev.filter((p) => p !== prop))} />
                    {pinnedPropertyLabel(prop, en)}
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
        <textarea
          ref={input}
          disabled={readOnlyBlocked}
          onCompositionStart={() => {
            composing.current = true
            pendingEditsChanged(editor)
          }}
          onCompositionEnd={() => {
            composing.current = false
            pendingEditsChanged(editor)
          }}
          aria-label={tr(draft.kind === 'annotation' ? '标注正文' : '评论正文')}
          placeholder={tr(draft.kind === 'annotation' ? '添加标注…' : '添加评论…')}
          maxLength={10000}
          value={text}
          autoFocus={!readOnlyBlocked}
          onChange={(event) => {
            dirty.current = event.target.value
            setText(event.target.value)
            pendingEditsChanged(editor)
          }}
        />
        <div className="comment-actions">
          <button type="submit" disabled={readOnlyBlocked || !text.trim()}>
            {tr(draft.kind === 'annotation' ? '保存标注' : '保存评论')}
          </button>
          <button
            type="button"
            onClick={() => {
              dirty.current = ''
              setText('')
              editor.set({ commentDraft: undefined })
              pendingEditsChanged(editor)
            }}
          >
            {tr('取消')}
          </button>
        </div>
      </form>
    </>
  )
}

/** In-canvas comment thread popover shown when a review pin is clicked while the
 * right inspector is collapsed or UI chrome is hidden, so clicking a pin never
 * appears unresponsive. */
export function CommentThreadPopover({ editor, review, view, viewport }: {
  editor: Editor
  review: LocalReview
  view: CanvasCamera
  viewport: { width: number; height: number }
}) {
  const { tr } = useProfessionalDialogText()
  const { uiMode, interfaceScale } = useInterfacePreferences()
  const readOnlyBlocked = useReviewWriteBlocked(editor)
  const reviewWriteDisabled = readOnlyBlocked || isProtectedPage(editor.state.doc, review.pageId)
  const [text, setText] = useState('')
  const dirty = useRef(''), submitting = useRef(false), composing = useRef(false), offViewportRef = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const worldPos = reviewPoint(editor, review)
  const screen = worldToScreen(view, worldPos)
  const offViewport = viewport.width <= 0 || viewport.height <= 0 ||
    screen.x < -32 || screen.x > viewport.width + 32 || screen.y < -32 || screen.y > viewport.height + 32
  offViewportRef.current = offViewport
  dirty.current = text
  const close = () => {
    dirty.current = ''
    composing.current = false
    setText('')
    editor.set({ commentSelection: undefined })
    pendingEditsChanged(editor)
  }
  useEffect(() => setText(''), [review.id, editor.sessionGeneration])
  useEffect(() => {
    const closeOnOutside = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.('[data-testid="comment-thread-popover"],[data-testid="comment-thread-offscreen-bar"]')) return
      if (!dirty.current) editor.set({ commentSelection: undefined })
    }
    window.addEventListener('pointerdown', closeOnOutside, true)
    return () => window.removeEventListener('pointerdown', closeOnOutside, true)
  }, [editor])
  useEffect(
    () =>
      registerPendingEdit(editor, {
        dirty: () => !!dirty.current || composing.current,
        commit: () => {
          if (submitting.current && !composing.current) return true
          if (offViewportRef.current) {
            close()
            return true
          }
          input.current?.focus()
          editor.notify(translateProfessional('请先保存或取消评论草稿', interfacePreference.getSnapshot().locale))
          return false
        },
      }),
    [editor],
  )
  useEffect(() => {
    if (!offViewport || typeof window === 'undefined') return
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation?.()
      if (!event.repeat) close()
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [offViewport, editor])
  const submit = () => {
    if (reviewWriteDisabled || !text.trim() || text.length > 10000 || composing.current) return
    submitting.current = true
    const ready = commitPendingEdits(editor)
    submitting.current = false
    if (!ready || !saveLocalReview(editor, text)) return
    dirty.current = ''
    setText('')
    pendingEditsChanged(editor)
  }
  if (viewport.width <= 0 || viewport.height <= 0) return null
  if (offViewport) {
    if (!text && !composing.current) return null
    const bottomMargin = uiMode === 'figma' ? 84 : 16
    return (
      <div
        className="comment-popover comment-offscreen-bar"
        data-testid="comment-thread-offscreen-bar"
        role="region"
        aria-label={tr('未保存的回复草稿在当前视口外')}
        style={{ position: 'absolute', left: '50%', bottom: bottomMargin, transform: 'translateX(-50%)', zIndex: 40 }}
        onPointerDownCapture={(event) => event.stopPropagation()}
        onWheel={(event) => event.stopPropagation()}
      >
        <span>{tr('未保存的回复草稿在当前视口外')}</span>
        <div className="comment-actions">
          <button type="button" disabled={reviewWriteDisabled || !text.trim()} onClick={submit}>{tr('保存回复')}</button>
          <button type="button" onClick={close}>{tr('取消')}</button>
        </div>
      </div>
    )
  }
  const width = 264, height = 260
  const rulers = !!editor.state.rulers
  const minTop = (uiMode === 'sketch' ? sketchToolbarBottom(interfaceScale) : 8) + (rulers ? SKETCH_RULER_SIZE : 0)
  const bottomMargin = uiMode === 'figma' ? 76 : 16
  const left = Math.max(8, Math.min(screen.x + 18, Math.max(8, viewport.width - width - 8)))
  const top = Math.max(minTop, Math.min(screen.y - 12, Math.max(minTop, viewport.height - height - bottomMargin)))
  return (
    <section
      className="comment-popover comment-thread-popover"
      data-testid="comment-thread-popover"
      aria-label={tr(review.kind === 'annotation' ? '标注内容' : '评论内容')}
      style={{ left: 0, top: 0, transform: `translate3d(${left}px, ${top}px, 0)` }}
      onPointerDownCapture={(event) => event.stopPropagation()}
      onWheel={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.target === input.current && event.key === 'Enter' && !event.altKey &&
            !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
          const submitChord = uiMode === 'sketch'
            ? (event.metaKey || event.ctrlKey) && !event.shiftKey
            : event.metaKey || event.ctrlKey || !event.shiftKey
          if (submitChord) {
            event.preventDefault()
            if (!event.repeat) submit()
            return
          }
        }
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          if (!event.repeat) close()
        }
      }}
    >
      <header className="comment-thread-header">
        <strong>{tr(review.kind === 'annotation' ? '标注' : '评论')}{review.resolved ? ` ${tr('· 已解决')}` : ''}</strong>
        <button type="button" aria-label={tr(review.kind === 'annotation' ? '关闭标注' : '关闭评论')} onClick={close}>×</button>
      </header>
      <div className="comment-thread-messages">
        {review.messages.map(m => (
          <article key={m.id}>
            <strong>{m.author}</strong>
            <p style={{ whiteSpace: 'pre-wrap' }}>{m.text}</p>
          </article>
        ))}
      </div>
      <div className="comment-actions">
        <button type="button" disabled={reviewWriteDisabled} onClick={() => {
          if (reviewWriteDisabled || isProtectedPage(editor.state.doc, review.pageId)) return
          const nextResolved = !review.resolved
          const isAnn = review.kind === 'annotation'
          ;(isAnn ? changeAnnotation : changeComment)(
            editor,
            isAnn
              ? (review.resolved ? '重新打开标注' : '解决标注')
              : (review.resolved ? '重新打开评论' : '解决评论'),
            (d) => {
              const target = d.reviews?.find(r => r.id === review.id)
              if (target) target.resolved = nextResolved
            },
          )
        }}>{tr(review.resolved ? '重新打开' : '标为已解决')}</button>
        <button type="button" disabled={reviewWriteDisabled} onClick={() => {
          if (reviewWriteDisabled || isProtectedPage(editor.state.doc, review.pageId)) return
          const isAnn = review.kind === 'annotation'
          const result = (isAnn ? changeAnnotation : changeComment)(
            editor,
            isAnn ? '删除标注' : '删除本地评论',
            (d) => {
              d.reviews = d.reviews?.filter(r => r.id !== review.id)
            },
          )
          if (result.status !== 'rejected') close()
        }}>{tr(review.kind === 'annotation' ? '删除标注' : '删除评论')}</button>
      </div>
      <form onSubmit={(event) => { event.preventDefault(); submit() }}>
        <textarea
          ref={input}
          disabled={reviewWriteDisabled}
          aria-label={tr('回复正文')}
          placeholder={tr('回复…')}
          maxLength={10000}
          value={text}
          onCompositionStart={() => { composing.current = true; pendingEditsChanged(editor) }}
          onCompositionEnd={() => { composing.current = false; pendingEditsChanged(editor) }}
          onChange={(event) => {
            dirty.current = event.target.value
            setText(event.target.value)
            pendingEditsChanged(editor)
          }}
        />
        <div className="comment-actions">
          <button type="submit" disabled={reviewWriteDisabled || !text.trim()}>{tr('保存回复')}</button>
        </div>
      </form>
    </section>
  )
}

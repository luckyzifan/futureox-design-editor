import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import type { Editor } from './engine'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { uid, type LocalReview, type Point } from './model'
import { apply, inverse, worldMatrix } from './geometry'
import { worldToScreen, type CanvasCamera } from './canvas-camera'
import { commitPendingEdits, registerPendingEdit, pendingEditsChanged } from './pending-edits'
import { download } from './persistence'
import { filename } from './export'
import {
  exportReviewsToCsv,
  exportReviewsToMarkdown,
  formatReviewTimestamp,
  loadReviewAuthorName,
  loadReviewEditedMap,
  recordReviewEditedAt,
  reviewEditKey,
  saveReviewAuthorName,
} from './review-export'
export function reviewPoint(editor: Editor, review: LocalReview): Point {
  return review.nodeId && editor.state.doc.nodes[review.nodeId]
    ? apply(worldMatrix(editor.state.doc, review.nodeId), review.position)
    : review.position
}

function saveLocalReview(editor: Editor, text: string, authorName = loadReviewAuthorName()): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 10000) return false
  const state = editor.state
  const draft = state.commentDraft
  const current = state.doc.reviews?.find((review) => review.id === state.commentSelection)
  const author = authorName.trim().slice(0, 200) || '本机用户'
  const message = { id: uid(), author, text: trimmed, createdAt: Date.now() }
  if (draft) {
    const id = uid()
    const result = editor.change(draft.kind === 'annotation' ? '添加标注' : '添加本地评论', (doc) => {
      const nodeId = draft.nodeId && doc.nodes[draft.nodeId] ? draft.nodeId : undefined
      const position = nodeId ? apply(inverse(worldMatrix(doc, nodeId)), draft.position) : draft.position
      ;(doc.reviews ??= []).push({
        id,
        pageId: state.page,
        nodeId,
        position,
        kind: draft.kind,
        resolved: false,
        messages: [message],
      })
    })
    if (result.status === 'rejected') return false
    editor.set({ commentDraft: undefined, commentSelection: id })
    return true
  }
  if (!current) return false
  const result = editor.change('回复本地评论', (doc) => {
    doc.reviews!.find((review) => review.id === current.id)!.messages.push(message)
  })
  return result.status !== 'rejected'
}
export function ReviewsPanel({ editor }: { editor: Editor }) {
  const { locale, tr } = useProfessionalDialogText()
  const en = locale === 'en'
  const tx = (zh: string, enText: string) => (en ? enText : zh)
  const { uiMode, sketchResolved } = useInterfacePreferences()
  const sketch = uiMode === 'sketch'
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot),
    [text, setText] = useState(''),
    [showResolved, setShowResolved] = useState(false),
    [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'resolved'>('open'),
    [kindFilter, setKindFilter] = useState<'all' | 'comment' | 'annotation'>('all'),
    [pageScope, setPageScope] = useState<'current' | 'all'>('current'),
    [searchQuery, setSearchQuery] = useState(''),
    [authorName, setAuthorName] = useState(() => loadReviewAuthorName()),
    [editingMessageId, setEditingMessageId] = useState<string | null>(null),
    [editText, setEditText] = useState(''),
    [editedMap, setEditedMap] = useState<Record<string, number>>(() => loadReviewEditedMap())
  const resolved = sketch ? sketchResolved : showResolved
  function setResolved(on: boolean) {
    if (sketch) interfacePreference.set({sketchResolved:on})
    else setShowResolved(on)
    setStatusFilter(on ? 'all' : 'open')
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
          editor.notify('请先保存或取消评论草稿')
          return false
        },
      }),
    [editor],
  )
  const current = s.doc.reviews?.find((r) => r.id === s.commentSelection),
    draft = s.commentDraft
  useEffect(() => {
    setText('')
    setEditingMessageId(null)
    setEditText('')
  }, [s.commentSelection, draft, editor.sessionGeneration])
  const pageNameById = useMemo(
    () => new Map(s.doc.pages.map(p => [p.id, p.name])),
    [s.doc.pages],
  )
  const filteredReviews = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return (s.doc.reviews || []).filter(r => {
      if (pageScope === 'current' && r.pageId !== s.page) return false
      if (statusFilter === 'open' && !resolved && r.resolved) return false
      if (statusFilter === 'resolved' && !r.resolved) return false
      if (kindFilter !== 'all' && r.kind !== kindFilter) return false
      if (q) {
        const hit = r.messages.some(
          m => m.text.toLowerCase().includes(q) || m.author.toLowerCase().includes(q),
        )
        if (!hit) return false
      }
      return true
    })
  }, [s.doc.reviews, s.page, pageScope, statusFilter, resolved, kindFilter, searchQuery])
  const close = () => {
    if (!commitPendingEdits(editor)) return
    editor.set({ tool: 'select', commentDraft: undefined, commentSelection: undefined })
  }
  function submit() {
    if (!text.trim() || text.length > 10000 || composing.current) return
    submitting.current = true
    const ready = commitPendingEdits(editor)
    submitting.current = false
    if (!ready || !saveLocalReview(editor, text, authorName)) return
    dirty.current = ''
    setText('')
    pendingEditsChanged(editor)
  }
  function saveEditedMessage(reviewId: string, messageId: string) {
    const nextText = editText.trim()
    if (!nextText || nextText.length > 10000) return
    const result = editor.change('编辑本地评论', (d) => {
      const target = d.reviews?.find(r => r.id === reviewId)?.messages.find(m => m.id === messageId)
      if (target) target.text = nextText
    })
    if (result.status === 'rejected') return
    setEditedMap(prev => recordReviewEditedAt(prev, reviewEditKey(s.doc.id, reviewId, messageId)))
    setEditingMessageId(null)
    setEditText('')
  }
  function deleteSingleMessage(reviewId: string, messageId: string) {
    const targetReview = s.doc.reviews?.find(r => r.id === reviewId)
    if (!targetReview) return
    if (targetReview.messages.length <= 1) {
      editor.change('删除本地评论', (d) => {
        d.reviews = d.reviews!.filter(r => r.id !== reviewId)
      })
      editor.set({ commentSelection: undefined })
      return
    }
    editor.change('删除评论回复', (d) => {
      const review = d.reviews?.find(r => r.id === reviewId)
      if (review) review.messages = review.messages.filter(m => m.id !== messageId)
    })
    if (editingMessageId === messageId) {
      setEditingMessageId(null)
      setEditText('')
    }
  }
  function exportCsv() {
    const rows = filteredReviews.length ? filteredReviews : (s.doc.reviews || [])
    const csv = exportReviewsToCsv(s.doc, rows, editedMap)
    download(`${filename(s.doc.name)}-comments.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  }
  function exportMarkdown() {
    const rows = filteredReviews.length ? filteredReviews : (s.doc.reviews || [])
    const md = exportReviewsToMarkdown(s.doc, rows, editedMap, locale)
    download(`${filename(s.doc.name)}-comments.md`, new Blob([md], { type: 'text/markdown;charset=utf-8' }))
  }
  return (
    <aside
      className="inspector local-reviews"
      aria-label={tr('本地评论与标注')}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (sketch && e.target === input.current && e.key === 'Enter' && e.metaKey &&
            !e.shiftKey && !e.altKey && !e.ctrlKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          e.preventDefault()
          if (!e.repeat) submit()
          return
        }
        if (e.key !== 'Escape' || !draft || e.nativeEvent.isComposing) return
        e.preventDefault()
        if (e.repeat) return
        dirty.current = ''
        setText('')
        editor.set({ tool: 'select', commentDraft: undefined, commentSelection: undefined })
        pendingEditsChanged(editor)
      }}
    >
      <header className="panel-title">
        <strong>{tr(draft?.kind === 'annotation' ? '标注' : '评论')}</strong>
        <button aria-label={tr('关闭评论')} onClick={close}>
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
            onBlur={() => setAuthorName(saveReviewAuthorName(authorName))}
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
        <div role="group" aria-label={tx('状态筛选', 'Status filter')} style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {(['all', 'open', 'resolved'] as const).map(status => (
            <button
              key={status}
              type="button"
              aria-pressed={statusFilter === status}
              onClick={() => {
                setStatusFilter(status)
                if (status === 'open') setResolved(false)
                else if (status === 'all') setResolved(true)
              }}
            >
              {status === 'all' ? tx('全部', 'All') : status === 'open' ? tx('未解决', 'Open') : tx('已解决', 'Resolved')}
            </button>
          ))}
        </div>
        <div role="group" aria-label={tx('类型与页面范围', 'Kind and page scope')} style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          {(['all', 'comment', 'annotation'] as const).map(kind => (
            <button
              key={kind}
              type="button"
              aria-pressed={kindFilter === kind}
              onClick={() => setKindFilter(kind)}
            >
              {kind === 'all' ? tx('全部类型', 'All types') : kind === 'comment' ? tx('评论', 'Comments') : tx('标注', 'Annotations')}
            </button>
          ))}
          <button
            type="button"
            aria-pressed={pageScope === 'current'}
            onClick={() => setPageScope('current')}
          >
            {tx('当前页', 'Current page')}
          </button>
          <button
            type="button"
            aria-pressed={pageScope === 'all'}
            onClick={() => setPageScope('all')}
          >
            {tx('全部页面', 'All pages')}
          </button>
        </div>
        <label>
          <input type="checkbox" checked={resolved} onChange={(e) => setResolved(e.target.checked)} />
          {tr('显示已解决')}
        </label>
        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
          <button
            type="button"
            disabled={!(s.doc.reviews?.length)}
            onClick={exportCsv}
          >
            {tx('将评论导出为 CSV 格式…', 'Export comments as CSV…')}
          </button>
          <button
            type="button"
            disabled={!(s.doc.reviews?.length)}
            onClick={exportMarkdown}
          >
            {tx('导出 Markdown', 'Export Markdown')}
          </button>
        </div>
      </div>
      {!draft && !current && <p>{tr('点击画布放置评论，或选择已有评论。')}</p>}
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
              if (r.pageId !== s.page && s.doc.pages.some(p => p.id === r.pageId)) {
                editor.set({ page: r.pageId, commentSelection: r.id, commentDraft: undefined })
              } else {
                editor.set({ commentSelection: r.id, commentDraft: undefined })
              }
            }}
          >
            <span>
              {tr(r.kind === 'annotation' ? '标注' : '评论')} {r.resolved ? tr('· 已解决') : ''}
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
        <section aria-label={tr('评论内容')}>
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
                      maxLength={10000}
                      value={editText}
                      onChange={e => setEditText(e.target.value)}
                    />
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button type="submit" disabled={!editText.trim()}>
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
                        aria-label={tx('编辑此条消息', 'Edit message')}
                        onClick={() => {
                          setEditingMessageId(m.id)
                          setEditText(m.text)
                        }}
                      >
                        {tx('编辑', 'Edit')}
                      </button>
                      <button
                        type="button"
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
            onClick={() =>
              editor.change(current.resolved ? '重新打开评论' : '解决评论', (d) => {
                d.reviews!.find((r) => r.id === current.id)!.resolved = !current.resolved
              })
            }
          >
            {tr(current.resolved ? '重新打开' : '标为已解决')}
          </button>
          <button
            onClick={() => {
              editor.change('删除本地评论', (d) => {
                d.reviews = d.reviews!.filter((r) => r.id !== current.id)
              })
              editor.set({ commentSelection: undefined })
            }}
          >
            {tr('删除评论')}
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
            autoFocus
          />
          <button type="submit" disabled={!text.trim()}>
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
  const { uiMode } = useInterfacePreferences()
  const [text, setText] = useState('')
  const dirty = useRef(''),
    submitting = useRef(false),
    composing = useRef(false),
    input = useRef<HTMLTextAreaElement>(null)
  dirty.current = text
  useEffect(() => setText(''), [draft, editor.sessionGeneration])
  useEffect(
    () =>
      registerPendingEdit(editor, {
        dirty: () => !!dirty.current || composing.current,
        commit: () => {
          if (submitting.current && !composing.current) return true
          input.current?.focus()
          editor.notify('请先保存或取消评论草稿')
          return false
        },
      }),
    [editor],
  )
  if (viewport.width <= 0 || viewport.height <= 0) return null
  const screen = worldToScreen(view, draft.position)
  const left = Math.max(8, Math.min(screen.x + 18, Math.max(8, viewport.width - COMMENT_POPOVER_WIDTH - 8)))
  const top = Math.max(8, Math.min(screen.y - 12, Math.max(8, viewport.height - COMMENT_POPOVER_HEIGHT - 76)))
  const popoverStyle: CSSProperties = { left, top }
  function submit() {
    if (!text.trim() || text.length > 10000 || composing.current) return
    submitting.current = true
    const ready = commitPendingEdits(editor)
    submitting.current = false
    if (!ready || !saveLocalReview(editor, text)) return
    dirty.current = ''
    setText('')
    pendingEditsChanged(editor)
  }
  return (
    <>
      <svg
        className="comment-draft-pin"
        data-testid="comment-draft-pin"
        width="28"
        height="28"
        viewBox="0 0 28 28"
        aria-hidden="true"
        style={{ left: screen.x, top: screen.y }}
      >
        <path
          d="M7 5.2h13.2a2 2 0 0 1 2 2v7.4a2 2 0 0 1-2 2H12.4L8.2 21.2v-4.6H7a2 2 0 0 1-2-2V7.2a2 2 0 0 1 2-2z"
          fill={draft.kind === 'annotation' ? '#c46fe6' : '#0d99ff'}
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
          if (uiMode === 'sketch' && event.target === input.current && event.key === 'Enter' && event.metaKey &&
              !event.shiftKey && !event.altKey && !event.ctrlKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault()
            if (!event.repeat) submit()
            return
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
        <textarea
          ref={input}
          onCompositionStart={() => {
            composing.current = true
            pendingEditsChanged(editor)
          }}
          onCompositionEnd={() => {
            composing.current = false
            pendingEditsChanged(editor)
          }}
          aria-label={tr('评论正文')}
          placeholder={tr('添加评论…')}
          maxLength={10000}
          value={text}
          autoFocus
          onChange={(event) => {
            dirty.current = event.target.value
            setText(event.target.value)
            pendingEditsChanged(editor)
          }}
        />
        <div className="comment-actions">
          <button type="submit" disabled={!text.trim()}>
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

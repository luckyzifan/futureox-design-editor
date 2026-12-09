import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { interfacePreference, useInterfacePreferences } from './interface-preference'
import type { Editor } from './engine'
import { useProfessionalDialogText } from './professional-dialog-messages'
import { uid, type DesignNode, type LocalReview, type Point, type ReviewCategory } from './model'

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
  { id: 'opacity', zh: '不透明度', en: 'Opacity' },
]

export function formatPinnedPropertyValue(node: DesignNode, prop: string): string | undefined {
  switch (prop) {
    case 'width': return `${Math.round(node.width * 100) / 100}px`
    case 'height': return `${Math.round(node.height * 100) / 100}px`
    case 'cornerRadius': {
      const r = node.radii?.[0] ?? node.cornerRadius ?? 0
      return `${Math.round(r * 100) / 100}px`
    }
    case 'fontSize': return node.kind === 'text' ? `${node.fontSize}px` : undefined
    case 'fills': {
      const solid = node.fills.find((f) => f.visible && f.kind === 'solid')
      return solid?.color ?? (node.fills[0]?.kind ?? 'none')
    }
    case 'opacity': return `${Math.round(node.opacity * 100)}%`
    default: return undefined
  }
}
import { apply, inverse, worldMatrix } from './geometry'
import { worldToScreen, type CanvasCamera } from './canvas-camera'
import { commitPendingEdits, registerPendingEdit, pendingEditsChanged } from './pending-edits'
export function reviewPoint(editor: Editor, review: LocalReview): Point {
  return review.nodeId && editor.state.doc.nodes[review.nodeId]
    ? apply(worldMatrix(editor.state.doc, review.nodeId), review.position)
    : review.position
}

function saveLocalReview(
  editor: Editor,
  text: string,
  meta?: { category?: ReviewCategory; pinnedProperties?: string[] },
): boolean {
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > 10000) return false
  const state = editor.state
  const draft = state.commentDraft
  const current = state.doc.reviews?.find((review) => review.id === state.commentSelection)
  const message = { id: uid(), author: '本机用户', text: trimmed, createdAt: Date.now() }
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
        ...(draft.kind === 'annotation' && meta?.category ? { category: meta.category } : {}),
        ...(draft.kind === 'annotation' && meta?.pinnedProperties?.length
          ? { pinnedProperties: [...meta.pinnedProperties] }
          : {}),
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
  const { tr } = useProfessionalDialogText()
  const { uiMode, sketchResolved } = useInterfacePreferences()
  const sketch = uiMode === 'sketch'
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot ?? editor.snapshot),
    [text, setText] = useState(''),
    [showResolved, setShowResolved] = useState(false)
  const resolved = sketch ? sketchResolved : showResolved
  function setResolved(on: boolean) {
    if (sketch) interfacePreference.set({sketchResolved:on})
    else setShowResolved(on)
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
  useEffect(() => setText(''), [s.commentSelection, draft, editor.sessionGeneration])
  const close = () => {
    if (!commitPendingEdits(editor)) return
    editor.set({ tool: 'select', commentDraft: undefined, commentSelection: undefined })
  }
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
      <label>
        <input type="checkbox" checked={resolved} onChange={(e) => setResolved(e.target.checked)} />
        {tr('显示已解决')}
      </label>
      {!draft && !current && <p>{tr('点击画布放置评论，或选择已有评论。')}</p>}
      {(s.doc.reviews || [])
        .filter((r) => r.pageId === s.page && (resolved || !r.resolved))
        .map((r) => (
          <button
            key={r.id}
            className="review-thread"
            aria-pressed={r.id === current?.id}
            onClick={() => {
              if (commitPendingEdits(editor)) editor.set({ commentSelection: r.id, commentDraft: undefined })
            }}
          >
            <span>
              {tr(r.kind === 'annotation' ? '标注' : '评论')} {r.resolved ? tr('· 已解决') : ''}
            </span>
            <span>{r.messages[0]?.text}</span>
            <small>{tr(`${r.messages.length} 条消息`)}</small>
          </button>
        ))}
      {current && (
        <section aria-label={tr('评论内容')}>
          {current.kind === 'annotation' && (
            <div className="annotation-meta" data-testid="annotation-meta">
              <label>
                <span>{tr('分类')}</span>
                <select
                  data-testid="annotation-category-select"
                  aria-label={tr('标注分类')}
                  value={current.category ?? 'general'}
                  onChange={(e) => {
                    const nextCat = e.target.value as ReviewCategory
                    editor.change('更新标注分类', (d) => {
                      const target = d.reviews?.find((r) => r.id === current.id)
                      if (target) target.category = nextCat
                    })
                  }}
                >
                  {REVIEW_CATEGORIES.map((c) => (
                    <option key={c.id} value={c.id}>{tr(c.zh)}</option>
                  ))}
                </select>
              </label>
              {current.nodeId && s.doc.nodes[current.nodeId] && (
                <div className="annotation-pinned-properties" data-testid="annotation-pinned-properties">
                  <div className="annotation-pin-toggles">
                    {PINNABLE_PROPERTIES.map((prop) => {
                      const pinned = (current.pinnedProperties || []).includes(prop.id)
                      return (
                        <label key={prop.id} className="annotation-pin-option">
                          <input
                            type="checkbox"
                            data-testid={`annotation-pin-${prop.id}`}
                            checked={pinned}
                            onChange={(e) => {
                              editor.change('更新锚定属性', (d) => {
                                const target = d.reviews?.find((r) => r.id === current.id)
                                if (!target) return
                                const next = new Set(target.pinnedProperties || [])
                                if (e.target.checked) next.add(prop.id)
                                else next.delete(prop.id)
                                target.pinnedProperties = next.size ? [...next] : undefined
                              })
                            }}
                          />
                          {tr(prop.zh)}
                        </label>
                      )
                    })}
                  </div>
                  {(current.pinnedProperties || []).length > 0 && (
                    <div className="annotation-pin-chips" data-testid="annotation-pin-chips">
                      {(current.pinnedProperties || []).map((prop) => {
                        const value = formatPinnedPropertyValue(s.doc.nodes[current.nodeId!]!, prop)
                        if (value === undefined) return null
                        return (
                          <span key={prop} className="annotation-pin-chip" data-testid={`annotation-chip-${prop}`}>
                            {prop}: {value}
                          </span>
                        )
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
          {current.messages.map((m) => (
            <article key={m.id}>
              <strong>{m.author}</strong>
              <p style={{ whiteSpace: 'pre-wrap' }}>{m.text}</p>
            </article>
          ))}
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
  const [category, setCategory] = useState<ReviewCategory>('development')
  const [pinnedProperties, setPinnedProperties] = useState<string[]>([])
  const dirty = useRef(''),
    submitting = useRef(false),
    composing = useRef(false),
    input = useRef<HTMLTextAreaElement>(null)
  dirty.current = text
  useEffect(() => {
    setText('')
    setCategory('development')
    setPinnedProperties([])
  }, [draft, editor.sessionGeneration])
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
    if (!ready || !saveLocalReview(editor, text, draft.kind === 'annotation' ? { category, pinnedProperties } : undefined)) return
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
        {draft.kind === 'annotation' && (
          <div className="annotation-draft-meta" data-testid="annotation-draft-meta">
            <select
              data-testid="annotation-draft-category"
              aria-label={tr('标注分类')}
              value={category}
              onChange={(e) => setCategory(e.target.value as ReviewCategory)}
            >
              {REVIEW_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{tr(c.zh)}</option>
              ))}
            </select>
            {draft.nodeId && (
              <div className="annotation-pin-toggles">
                {PINNABLE_PROPERTIES.map((prop) => (
                  <label key={prop.id} className="annotation-pin-option">
                    <input
                      type="checkbox"
                      data-testid={`annotation-draft-pin-${prop.id}`}
                      checked={pinnedProperties.includes(prop.id)}
                      onChange={(e) => {
                        setPinnedProperties((prev) =>
                          e.target.checked ? [...prev, prop.id] : prev.filter((item) => item !== prop.id),
                        )
                      }}
                    />
                    {tr(prop.zh)}
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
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

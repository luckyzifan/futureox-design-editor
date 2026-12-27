import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, GitCompare, RotateCcw, Star } from 'lucide-react'
import './design-agent.css'
import type { Editor } from '../engine'
import { useEditorReadOnly } from '../editor-selectors'
import { isProtectedPage } from '../fig-document'
import { useFigmaDevMode } from '../figma-dev-mode'
import { useInterfacePreferences } from '../interface-preference'
import { captureCanvasSnapshot, type DesignChangeItem, type LayerSnapshot } from './design-changes'
import {
  checkpointPreviewBounds,
  cloneCheckpointDocument,
  getAiCheckpoint,
  listAiCheckpoints,
  recordAiTurnCheckpoint,
  restoreAiCheckpoint,
  setAiCheckpointFavorite,
  subscribeAiCheckpoints,
  type AiCheckpoint,
  type AiCheckpointRestoreResult,
} from './ai-checkpoints'

export type AiCheckpointTurnInput = {
  sessionId: string
  turnId: string
  prompt: string
  toolName?: string
  before: Map<string, LayerSnapshot>
  changes: readonly DesignChangeItem[]
}

export type AiCheckpointRestoreOutcome = boolean | AiCheckpointRestoreResult

function normalizeRestore(outcome: AiCheckpointRestoreOutcome): AiCheckpointRestoreResult {
  if (typeof outcome === 'boolean') return { ok: outcome }
  return outcome
}

function useCheckpointSubscription() {
  const [version, setVersion] = useState(0)
  useEffect(() => subscribeAiCheckpoints(() => setVersion(current => current + 1)), [])
  return version
}

/** Panel-side recorder: captures the post-turn document and exposes store state. */
export function useAiCheckpointRecorder(editor: Editor, documentId: string) {
  const version = useCheckpointSubscription()
  const checkpoints = useMemo(() => listAiCheckpoints(documentId), [documentId, version])
  const record = useCallback((input: AiCheckpointTurnInput) => {
    const after = captureCanvasSnapshot(editor, false)
    const snapshot = cloneCheckpointDocument(editor.state.doc)
    return recordAiTurnCheckpoint({
      documentId,
      sessionId: input.sessionId,
      turnId: input.turnId,
      prompt: input.prompt,
      ...(input.toolName ? { toolName: input.toolName } : {}),
      before: input.before,
      after,
      changes: input.changes,
      snapshot,
    })
  }, [documentId, editor])
  const rollback = useCallback((checkpoint: AiCheckpoint) => restoreAiCheckpoint(editor, checkpoint), [editor])
  return { checkpoints, record, rollback }
}

const noopSubscribe = () => () => {}

export function AiCheckpointThumbnail({ checkpoint, compact = false }: {
  checkpoint: AiCheckpoint
  compact?: boolean
}) {
  const width = compact ? 76 : 112
  const height = compact ? 46 : 64
  const bounds = checkpointPreviewBounds(checkpoint.preview)
  const pad = 5
  const safeWidth = Number.isFinite(bounds.width) && bounds.width > 0 ? bounds.width : 1
  const safeHeight = Number.isFinite(bounds.height) && bounds.height > 0 ? bounds.height : 1
  const rawScale = Math.min((width - pad * 2) / safeWidth, (height - pad * 2) / safeHeight)
  const scale = Number.isFinite(rawScale) && rawScale > 0 ? rawScale : 1
  return (
    <svg
      className="nomi-checkpoint-thumb"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label={checkpoint.prompt || checkpoint.turnId}
      data-checkpoint-thumb="true"
    >
      <rect x="0" y="0" width={width} height={height} rx="6" fill="var(--cd-color-surface, #f8fafc)" />
      {checkpoint.preview.length === 0 && (
        <rect x={width / 2 - 12} y={height / 2 - 7} width="24" height="14" rx="3" fill="none" stroke="var(--cd-color-border, #cbd5e1)" strokeDasharray="3 2" />
      )}
      {checkpoint.preview.map((shape, index) => {
        const x = pad + (shape.x - bounds.minX) * scale
        const y = pad + (shape.y - bounds.minY) * scale
        const w = Math.max(2, Math.max(1, shape.width) * scale)
        const h = Math.max(2, Math.max(1, shape.height) * scale)
        const color = shape.fill.startsWith('#')
          ? shape.fill
          : shape.changeType === 'added' ? '#21734b' : shape.changeType === 'deleted' ? '#b8382f' : '#9a5b13'
        return (
          <rect
            key={`${shape.nodeId}-${index}`}
            x={x}
            y={y}
            width={w}
            height={h}
            rx="1.5"
            fill={shape.changeType === 'deleted' ? 'none' : color}
            fillOpacity={shape.changeType === 'modified' ? 0.7 : 0.85}
            stroke={color}
            strokeWidth="1"
            strokeDasharray={shape.changeType === 'deleted' ? '2 1.5' : undefined}
          />
        )
      })}
    </svg>
  )
}

export function AiCheckpointCard({
  checkpoint,
  editor,
  locale: providedLocale,
  compact = false,
  allowRestore = true,
  onSelectNode,
  onRestore,
}: {
  checkpoint: AiCheckpoint
  editor?: Editor
  locale?: 'zh-CN' | 'en'
  compact?: boolean
  allowRestore?: boolean
  onSelectNode?: (nodeId: string) => void
  onRestore?: (checkpoint: AiCheckpoint) => AiCheckpointRestoreOutcome | Promise<AiCheckpointRestoreOutcome>
}) {
  const preferences = useInterfacePreferences()
  const locale = providedLocale ?? preferences.locale
  const en = locale === 'en'
  const editorReadOnly = useEditorReadOnly(editor)
  const devMode = useFigmaDevMode()
  const pageProtected = useSyncExternalStore(
    editor ? editor.subscribe : noopSubscribe,
    () => (editor ? isProtectedPage(editor.state.doc, editor.state.page) : false),
    () => false,
  )
  const [diffOpen, setDiffOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const counts = checkpoint.summary
  const editorBlocked = Boolean(editor) && (editorReadOnly || pageProtected || (preferences.uiMode === 'figma' && devMode))
  const canRestore = allowRestore && !editorBlocked && (Boolean(editor) || Boolean(onRestore))

  const toggleFavorite = () => {
    setAiCheckpointFavorite(checkpoint.id, !checkpoint.favorite)
  }

  const restore = async () => {
    if (busy || !canRestore) return
    if (editor && (editor.readOnly || isProtectedPage(editor.state.doc, editor.state.page))) {
      setError(en ? 'Rollback is unavailable on a read-only document or protected page.' : '当前文档为只读或处于受保护页面，无法回滚检查点。')
      return
    }
    setBusy(true)
    setError('')
    setStatus('')
    try {
      let outcome: AiCheckpointRestoreResult
      if (onRestore) {
        outcome = normalizeRestore(await onRestore(checkpoint))
      } else if (editor) {
        outcome = restoreAiCheckpoint(editor, checkpoint)
      } else {
        outcome = { ok: false, error: en ? 'Rollback is unavailable here.' : '当前入口暂不可回滚。' }
      }
      if (!mountedRef.current) return
      if (outcome.ok) setStatus(en ? 'Restored this AI version.' : '已回滚到此 AI 迭代版本。')
      else setError(outcome.error || (en ? 'Could not restore this checkpoint.' : '无法回滚到此检查点。'))
    } catch (failure) {
      if (!mountedRef.current) return
      setError(failure instanceof Error ? failure.message : (en ? 'Could not restore this checkpoint.' : '无法回滚到此检查点。'))
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const title = checkpoint.prompt.trim() || (en ? 'AI iteration' : 'AI 迭代修改')

  return (
    <div
      className={`nomi-checkpoint-card${compact ? ' is-compact' : ''}${checkpoint.favorite ? ' is-favorite' : ''}`}
      data-checkpoint-id={checkpoint.id}
      data-checkpoint-favorite={checkpoint.favorite ? 'true' : 'false'}
    >
      <div className="nomi-checkpoint-main">
        <AiCheckpointThumbnail checkpoint={checkpoint} compact={compact} />
        <div className="nomi-checkpoint-info">
          <div className="nomi-checkpoint-head">
            <strong className="nomi-checkpoint-title" title={title}>{title}</strong>
            <span className="nomi-checkpoint-counts">
              {counts.added > 0 && <span className="is-add">+{counts.added}</span>}
              {counts.modified > 0 && <span className="is-mod">~{counts.modified}</span>}
              {counts.deleted > 0 && <span className="is-del">-{counts.deleted}</span>}
            </span>
          </div>
          <div className="nomi-checkpoint-meta">
            <span className="nomi-sys-badge">{en ? 'AI checkpoint' : 'AI 检查点'}</span>
            <span>{new Date(checkpoint.createdAt).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</span>
            {checkpoint.toolName && <code>{checkpoint.toolName}</code>}
            {checkpoint.snapshotOmitted && (
              <span className="nomi-badge-warn">{en ? 'Diff rollback' : '轻量差异回滚'}</span>
            )}
            {checkpoint.restoredAt && (
              <span className="nomi-badge-ok">{en ? 'Restored before' : '曾回滚'}</span>
            )}
          </div>
        </div>
      </div>
      <div className="nomi-checkpoint-actions">
        <button
          type="button"
          className={`nomi-mini-btn${checkpoint.favorite ? ' is-active' : ''}`}
          data-checkpoint-favorite-btn="true"
          aria-pressed={checkpoint.favorite}
          aria-label={checkpoint.favorite
            ? (en ? 'Remove checkpoint favorite' : '取消收藏检查点')
            : (en ? 'Favorite checkpoint' : '收藏检查点')}
          title={checkpoint.favorite ? (en ? 'Remove favorite' : '取消收藏') : (en ? 'Favorite this iteration' : '收藏此迭代版本')}
          onClick={toggleFavorite}
        >
          <Star size={11} fill={checkpoint.favorite ? 'currentColor' : 'none'} />
          <span>{checkpoint.favorite ? (en ? 'Favorited' : '已收藏') : (en ? 'Favorite' : '收藏')}</span>
        </button>
        <button
          type="button"
          className={`nomi-mini-btn${diffOpen ? ' is-active' : ''}`}
          data-checkpoint-diff-btn="true"
          aria-expanded={diffOpen}
          title={en ? 'Preview property differences for this turn' : '预览本轮属性差异'}
          onClick={() => setDiffOpen(current => !current)}
        >
          {diffOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          <GitCompare size={10} />
          <span>{en ? 'Property diff' : '属性差异'}</span>
        </button>
        <button
          type="button"
          className="nomi-mini-btn"
          data-checkpoint-rollback-btn="true"
          disabled={busy || !canRestore}
          aria-label={en ? 'Roll back to this AI version' : '回滚到此 AI 版本'}
          title={!allowRestore
            ? (en ? 'Rollback is unavailable in read-only mode' : '只读模式下不可回滚')
            : !canRestore
              ? (en ? 'Rollback is unavailable here' : '当前入口暂不可回滚')
              : (en ? 'Restore the canvas to this historical AI iteration' : '一键将画布回滚到这一轮 AI 迭代版本')}
          onClick={() => void restore()}
        >
          <RotateCcw size={11} />
          <span>{en ? 'Roll back' : '一键回滚'}</span>
        </button>
      </div>
      {diffOpen && (
        <div className="nomi-checkpoint-diff" data-checkpoint-diff="true">
          {checkpoint.changes.length === 0 ? (
            <p className="nomi-changes-empty">{en ? 'No layer property changes recorded.' : '本轮没有记录图层属性变更。'}</p>
          ) : (
            <ul className="nomi-checkpoint-diff-list">
              {checkpoint.changes.slice(0, 12).map(change => (
                <li key={change.id} className={`nomi-change-row is-${change.changeType}`}>
                  <div className="nomi-change-row-head">
                    <span className={`nomi-change-tag is-${change.changeType}`}>
                      {change.changeType === 'added'
                        ? (en ? 'Added' : '新增')
                        : change.changeType === 'deleted'
                          ? (en ? 'Deleted' : '删除')
                          : (en ? 'Edited' : '修改')}
                    </span>
                    {onSelectNode ? (
                      <button type="button" className="nomi-change-node-btn" onClick={() => onSelectNode(change.nodeId)} title={change.nodeId}>
                        <span>{change.name}</span>
                        <code>{change.nodeKind}</code>
                      </button>
                    ) : (
                      <span className="nomi-change-node-del">
                        {change.name} <code>{change.nodeKind}</code>
                      </span>
                    )}
                  </div>
                  {change.props.length > 0 && (
                    <div className="nomi-change-props">
                      {change.props.slice(0, 4).map((prop, index) => (
                        <div key={`${prop.field}-${index}`} className="nomi-change-prop">
                          <span className="nomi-change-prop-label">{prop.label}</span>
                          {prop.before !== undefined && (
                            <span className="nomi-change-before">
                              {prop.isColor && prop.before.startsWith('#') && (
                                <span className="nomi-color-swatch" style={{ background: prop.before }} />
                              )}
                              {prop.before}
                            </span>
                          )}
                          {prop.before !== undefined && prop.after !== undefined && <span className="nomi-change-arrow">→</span>}
                          {prop.after !== undefined && (
                            <span className="nomi-change-after">
                              {prop.isColor && prop.after.startsWith('#') && (
                                <span className="nomi-color-swatch" style={{ background: prop.after }} />
                              )}
                              {prop.after}
                            </span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {status && <p className="nomi-checkpoint-status" role="status">{status}</p>}
      {error && <p className="nomi-checkpoint-error" role="alert">{error}</p>}
    </div>
  )
}

export function AiCheckpointCardForRow({
  checkpointId,
  editor,
  onSelectNode,
}: {
  checkpointId: string
  editor: Editor
  onSelectNode?: (nodeId: string) => void
}) {
  const version = useCheckpointSubscription()
  const checkpoint = useMemo(() => getAiCheckpoint(checkpointId), [checkpointId, version])
  if (!checkpoint) return null
  return <AiCheckpointCard checkpoint={checkpoint} editor={editor} compact onSelectNode={onSelectNode} />
}

/** Shared history list used in the AI changes drawer and DocumentHistoryDialog. */
export function AiCheckpointHistoryList({
  documentId,
  editor,
  allowRestore = true,
  showEmpty = true,
  onRestore,
}: {
  documentId: string
  editor?: Editor
  allowRestore?: boolean
  showEmpty?: boolean
  onRestore?: (checkpoint: AiCheckpoint) => AiCheckpointRestoreOutcome | Promise<AiCheckpointRestoreOutcome>
}) {
  const preferences = useInterfacePreferences()
  const locale = preferences.locale
  const en = locale === 'en'
  const version = useCheckpointSubscription()
  const checkpoints = useMemo(() => listAiCheckpoints(documentId), [documentId, version])
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const visible = favoritesOnly ? checkpoints.filter(item => item.favorite) : checkpoints
  if (!checkpoints.length && !showEmpty) return null
  return (
    <section
      className="nomi-checkpoint-history"
      data-testid="ai-checkpoint-history"
      aria-label={en ? 'AI iteration checkpoints' : 'AI 迭代检查点'}
    >
      <div className="nomi-checkpoint-history-head">
        <strong>{en ? 'AI iteration checkpoints' : 'AI 迭代检查点'} ({checkpoints.length})</strong>
        <button
          type="button"
          className={`nomi-mini-btn${favoritesOnly ? ' is-active' : ''}`}
          aria-pressed={favoritesOnly}
          data-checkpoint-filter-favorites="true"
          onClick={() => setFavoritesOnly(current => !current)}
        >
          <Star size={10} fill={favoritesOnly ? 'currentColor' : 'none'} />
          <span>{en ? 'Favorites only' : '仅看收藏'}</span>
        </button>
      </div>
      {visible.length === 0 ? (
        <p className="nomi-changes-empty">
          {en
            ? (checkpoints.length ? 'No favorite checkpoints yet.' : 'No AI turn checkpoints yet. Every AI canvas write will be recorded here automatically.')
            : (checkpoints.length ? '还没有收藏的检查点。' : '本会话尚无 AI 迭代检查点；每轮 AI 写入画布后将自动记录，可预览、收藏或一键回滚。')}
        </p>
      ) : (
        <div className="nomi-checkpoint-list">
          {visible.map(checkpoint => (
            <AiCheckpointCard
              key={checkpoint.id}
              checkpoint={checkpoint}
              editor={editor}
              locale={locale}
              compact
              allowRestore={allowRestore}
              onRestore={onRestore}
            />
          ))}
        </div>
      )}
    </section>
  )
}

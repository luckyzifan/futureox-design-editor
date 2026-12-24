/**
 * Figma-native Design Changes Diff Panel, Persistent Task Plan Checklist,
 * and Collapsible Context Compaction Bar.
 *
 * Adapted from Cookieboty/nomi-ai (`changes-panel-git`, `Tasks`, and
 * `ContextCompaction`, MIT License, Copyright (c) 2026 Cookieboty and contributors).
 */
import { useState } from 'react'
import {
  CheckCircle2,
  ChevronRight,
  Circle,
  GitCompare,
  Layers,
  ListTodo,
  Loader2,
  Minimize2,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react'
import type { Editor } from '../engine'
import type { DesignChangeItem } from './design-changes'
import type { TaskPlanState } from './mcp-tool-bridge'
import type { ContextCompactionInfo } from './agent-loop'
import { formatTokenCount } from './provider-presets'
import { translateAgent, useAgentText } from './agent-english'
import { useInterfacePreferences, type InterfaceLocale } from '../interface-preference'
import { AiCheckpointHistoryList } from './AiCheckpointViews'

export function DesignChangesPanel({
  changes,
  editor,
  onSelectNode,
  onRevertItem,
  onRevertTurn,
  turnCount = 0,
  onUndo,
  onClear,
  onClose,
}: {
  changes: DesignChangeItem[]
  editor?: Editor
  onSelectNode: (nodeId: string) => void
  onRevertItem?: (item: DesignChangeItem) => void
  onRevertTurn?: () => void
  turnCount?: number
  onUndo: () => void
  onClear: () => void
  onClose: () => void
}) {
  const { tr } = useAgentText()
  const [filter, setFilter] = useState<'all' | 'added' | 'modified' | 'deleted'>('all')
  const added = changes.filter(c => c.changeType === 'added').length
  const modified = changes.filter(c => c.changeType === 'modified').length
  const deleted = changes.filter(c => c.changeType === 'deleted').length
  const visible = filter === 'all' ? changes : changes.filter(c => c.changeType === filter)

  return (
    <section className="nomi-changes-drawer" aria-label={tr("AI 画布变更对比")}>
      <div className="nomi-changes-head">
        <div className="nomi-changes-title">
          <GitCompare size={13} />
          <span>{tr("画布图层变更")} ({changes.length})</span>
          <span className="nomi-changes-counts">
            {added > 0 && <span className="is-add">+{added}</span>}
            {modified > 0 && <span className="is-mod">~{modified}</span>}
            {deleted > 0 && <span className="is-del">-{deleted}</span>}
          </span>
        </div>
        <div className="nomi-changes-actions">
          <button type="button" className="nomi-mini-btn" onClick={onUndo} title={tr("撤销上一步画布修改")}>
            <RotateCcw size={11} /> {tr("撤销上步")}
          </button>
          {onRevertTurn && turnCount > 0 && (
            <button type="button" className="nomi-mini-btn" data-revert-turn onClick={onRevertTurn}
              title={tr("用一个原子事务还原本轮 AI 对话触碰的全部图层")}>
              <RotateCcw size={11} /> {tr("撤销本轮")} ({turnCount})
            </button>
          )}
          {changes.length > 0 && (
            <button type="button" className="nomi-mini-btn" onClick={onClear} title={tr("清空变更列表")}>
              <Trash2 size={11} />
            </button>
          )}
          <button type="button" className="nomi-mini-btn" onClick={onClose}>{tr("收起")}</button>
        </div>
      </div>

      {changes.length > 0 && (
        <div className="nomi-changes-filters" role="tablist" aria-label={tr("按变更类型筛选")}>
          <button type="button" className={`nomi-mini-btn${filter === 'all' ? ' is-active' : ''}`} onClick={() => setFilter('all')}>{tr("全部")} ({changes.length})</button>
          {added > 0 && <button type="button" className={`nomi-mini-btn${filter === 'added' ? ' is-active' : ''}`} onClick={() => setFilter('added')}>{tr("新增")} ({added})</button>}
          {modified > 0 && <button type="button" className={`nomi-mini-btn${filter === 'modified' ? ' is-active' : ''}`} onClick={() => setFilter('modified')}>{tr("修改")} ({modified})</button>}
          {deleted > 0 && <button type="button" className={`nomi-mini-btn${filter === 'deleted' ? ' is-active' : ''}`} onClick={() => setFilter('deleted')}>{tr("删除")} ({deleted})</button>}
        </div>
      )}

      {visible.length === 0 ? (
        <div className="nomi-changes-empty">{tr("本会话暂无匹配的 AI 画布图层变更。当助手创建或修改图层时，将在此实时记录属性差异。")}</div>
      ) : (
        <ul className="nomi-changes-list">
          {visible.map(item => (
            <li key={item.id} className={`nomi-change-row is-${item.changeType}${item.reverted ? ' is-reverted' : ''}`}>
              <div className="nomi-change-row-head">
                <span className={`nomi-change-tag is-${item.changeType}`}>
                  {item.changeType === 'added' ? tr('新增') : item.changeType === 'deleted' ? tr('删除') : tr('修改')}
                </span>
                {item.changeType !== 'deleted' || item.reverted ? (
                  <button
                    type="button"
                    className="nomi-change-node-btn"
                    onClick={() => onSelectNode(item.nodeId)}
                    title={`${tr("点击定位图层")} ${item.nodeId}`}
                  >
                    <Layers size={11} />
                    <span>{item.name}</span>
                    <code>{item.nodeKind}</code>
                  </button>
                ) : (
                  <span className="nomi-change-node-del">
                    {item.name} <code>{item.nodeKind}</code>
                  </span>
                )}
                <span className="nomi-change-row-tail">
                  {item.reverted ? (
                    <span className="nomi-badge-ok">{tr("已撤销")}</span>
                  ) : onRevertItem ? (
                    <button
                      type="button"
                      className="nomi-mini-btn"
                      aria-label={`${tr("撤销图层")} ${item.name}`}
                      title={tr("仅还原这一个图层的改动，不影响其他图层")}
                      onClick={() => onRevertItem(item)}
                    >
                      <RotateCcw size={10} /> {tr("撤销此图层")}
                    </button>
                  ) : null}
                </span>
              </div>
              {item.props.length > 0 && (
                <div className="nomi-change-props">
                  {item.props.map((p, idx) => (
                    <div key={idx} className="nomi-change-prop">
                      <span className="nomi-change-prop-label">{p.label}</span>
                      {p.before !== undefined && (
                        <span className="nomi-change-before">
                          {p.isColor && p.before.startsWith('#') && (
                            <span className="nomi-color-swatch" style={{ background: p.before }} />
                          )}
                          {p.before}
                        </span>
                      )}
                      {p.before !== undefined && p.after !== undefined && <span className="nomi-change-arrow">→</span>}
                      {p.after !== undefined && (
                        <span className="nomi-change-after">
                          {p.isColor && p.after.startsWith('#') && (
                            <span className="nomi-color-swatch" style={{ background: p.after }} />
                          )}
                          {p.after}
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
      {editor && (
        <AiCheckpointHistoryList documentId={editor.state.doc.id} editor={editor} />
      )}
    </section>
  )
}

export function TaskPlanCard({
  plan,
  onDismiss,
  locale: preferredLocale,
}: {
  plan: TaskPlanState
  onDismiss: () => void
  /** A detached window carries the editor locale in its snapshot. */
  locale?: InterfaceLocale
}) {
  const preference = useInterfacePreferences()
  const tr = (source: string) => translateAgent(source, preferredLocale ?? preference.locale)
  const [open, setOpen] = useState(true)
  const done = plan.steps.filter(s => s.status === 'completed').length

  return (
    <section className="nomi-task-plan" aria-label={`任务清单：${plan.title}`}>
      <div className="nomi-task-plan-head">
        <button type="button" className="nomi-task-plan-toggle" onClick={() => setOpen(v => !v)}>
          <ChevronRight size={13} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 0.15s' }} />
          <ListTodo size={13} />
          <strong>{plan.title}</strong>
          <span className="nomi-task-plan-count">{done}/{plan.steps.length}</span>
        </button>
        <button type="button" className="nomi-mini-btn" onClick={onDismiss} aria-label={tr("隐藏任务清单")}>×</button>
      </div>
      {open && (
        <ul className="nomi-task-plan-list">
          {plan.steps.map(step => (
            <li key={step.id} className={`nomi-task-step is-${step.status}`}>
              <span className="nomi-task-icon">
                {step.status === 'completed' ? (
                  <CheckCircle2 size={13} />
                ) : step.status === 'in_progress' ? (
                  <span className="nomi-tool-status nomi-tool-spin"><Loader2 size={13} /></span>
                ) : step.status === 'failed' ? (
                  <XCircle size={13} />
                ) : (
                  <Circle size={13} />
                )}
              </span>
              <span className="nomi-task-step-body">
                <span>{step.title}</span>
                {step.note && <span className="nomi-task-step-note">{step.note}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function ContextCompactionBar({ info }: { info: ContextCompactionInfo }) {
  const { tr } = useAgentText()
  const [open, setOpen] = useState(false)
  return (
    <div className="nomi-compact-bar" data-open={open}>
      <button type="button" className="nomi-compact-head" onClick={() => setOpen(v => !v)}>
        <Minimize2 size={12} />
        <span>
          上下文已压缩 · {info.beforeMessages} → {info.afterMessages} 条消息 · {formatTokenCount(info.beforeTokens)} → {formatTokenCount(info.afterTokens)} tok
        </span>
        <ChevronRight size={12} className="nomi-compact-chevron" />
      </button>
      {open && <pre className="nomi-tool-pre" style={{ marginTop: 6 }}>{info.summary}</pre>}
    </div>
  )
}

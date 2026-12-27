/**
 * Figma-native Design Changes Diff Panel, Persistent Task Plan Checklist,
 * and Collapsible Context Compaction Bar.
 *
 * Adapted from Cookieboty/nomi-ai (`changes-panel-git`, `Tasks`, and
 * `ContextCompaction`, MIT License, Copyright (c) 2026 Cookieboty and contributors).
 */
import { useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import {
  CheckCircle2,
  ChevronRight,
  Circle,
  GitCompare,
  Layers,
  ListTodo,
  Loader2,
  Minimize2,
  Plus,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react'
import type { Editor } from '../engine'
import { useEditorReadOnly } from '../editor-selectors'
import { isProtectedPage } from '../fig-document'
import { useFigmaDevMode } from '../figma-dev-mode'
import type { DesignChangeItem } from './design-changes'
import type { TaskPlanState, TaskPlanStep } from './mcp-tool-bridge'
import { MAX_PLAN_CONSTRAINTS, MAX_PLAN_STEPS, MAX_PLAN_STEP_TITLE, finalizeEditedPlan } from './plan-mode'
import type { ContextCompactionInfo } from './agent-loop'
import { formatTokenCount } from './provider-presets'
import { useAgentText } from './agent-english'
import { useInterfacePreferences, type InterfaceLocale } from '../interface-preference'
import { AiCheckpointHistoryList } from './AiCheckpointViews'

const noopSubscribe = () => () => {}

type ChangeFilter = 'all' | 'added' | 'modified' | 'deleted'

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
  const { uiMode } = useInterfacePreferences()
  const editorReadOnly = useEditorReadOnly(editor)
  const devMode = useFigmaDevMode()
  const pageProtected = useSyncExternalStore(
    editor ? editor.subscribe : noopSubscribe,
    () => (editor ? isProtectedPage(editor.state.doc, editor.state.page) : false),
    () => false,
  )
  const mutationsBlocked = Boolean(editor) && (editorReadOnly || pageProtected || (uiMode === 'figma' && devMode))
  const [filter, setFilter] = useState<ChangeFilter>('all')
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const added = changes.filter(c => c.changeType === 'added').length
  const modified = changes.filter(c => c.changeType === 'modified').length
  const deleted = changes.filter(c => c.changeType === 'deleted').length
  const filterTabs: Array<{ id: ChangeFilter; label: string }> = [
    { id: 'all', label: `${tr('全部')} (${changes.length})` },
    ...(added > 0 ? [{ id: 'added' as const, label: `${tr('新增')} (${added})` }] : []),
    ...(modified > 0 ? [{ id: 'modified' as const, label: `${tr('修改')} (${modified})` }] : []),
    ...(deleted > 0 ? [{ id: 'deleted' as const, label: `${tr('删除')} (${deleted})` }] : []),
  ]
  const activeFilter: ChangeFilter = filterTabs.some(tab => tab.id === filter) ? filter : 'all'
  const visible = activeFilter === 'all' ? changes : changes.filter(c => c.changeType === activeFilter)

  const handleTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!filterTabs.length) return
    let nextIndex = -1
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % filterTabs.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + filterTabs.length) % filterTabs.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = filterTabs.length - 1
    if (nextIndex < 0) return
    event.preventDefault()
    setFilter(filterTabs[nextIndex].id)
    tabRefs.current[nextIndex]?.focus()
  }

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
          <button
            type="button"
            className="nomi-mini-btn"
            disabled={mutationsBlocked}
            onClick={() => { if (!mutationsBlocked) onUndo() }}
            title={tr("撤销上一步画布修改")}
          >
            <RotateCcw size={11} /> {tr("撤销上步")}
          </button>
          {onRevertTurn && turnCount > 0 && (
            <button
              type="button"
              className="nomi-mini-btn"
              data-revert-turn
              disabled={mutationsBlocked}
              onClick={() => { if (!mutationsBlocked) onRevertTurn() }}
              title={tr("用一个原子事务还原本轮 AI 对话触碰的全部图层")}
            >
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
          {filterTabs.map((tab, index) => {
            const selected = activeFilter === tab.id
            return (
              <button
                key={tab.id}
                ref={el => { tabRefs.current[index] = el }}
                type="button"
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                className={`nomi-mini-btn${selected ? ' is-active' : ''}`}
                onClick={() => setFilter(tab.id)}
                onKeyDown={event => handleTabKeyDown(event, index)}
              >
                {tab.label}
              </button>
            )
          })}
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
                      disabled={mutationsBlocked}
                      aria-label={`${tr("撤销图层")} ${item.name}`}
                      title={tr("仅还原这一个图层的改动，不影响其他图层")}
                      onClick={() => { if (!mutationsBlocked) onRevertItem(item) }}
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

type PlanCardCopy = {
  checklist: (title: string) => string
  hide: string
  planTitle: string
  stepsLabel: string
  constraintsLabel: string
  stepLabel: string
  constraintLabel: string
  stepPlaceholder: string
  constraintPlaceholder: string
  addStep: string
  addConstraint: string
  removeStep: (index: number) => string
  removeConstraint: (index: number) => string
  approve: string
  approving: string
  approveFailed: string
  emptySteps: string
  emptyConstraints: string
}

const PLAN_CARD_COPY: Readonly<Record<InterfaceLocale, PlanCardCopy>> = {
  'zh-CN': {
    checklist: title => `任务清单：${title}`,
    hide: '隐藏任务清单',
    planTitle: '计划标题',
    stepsLabel: '步骤',
    constraintsLabel: '约束条件',
    stepLabel: '步骤',
    constraintLabel: '约束条件',
    stepPlaceholder: '步骤说明',
    constraintPlaceholder: '约束说明',
    addStep: '添加步骤',
    addConstraint: '添加约束',
    removeStep: index => `删除步骤 ${index}`,
    removeConstraint: index => `删除约束 ${index}`,
    approve: '批准并执行',
    approving: '正在执行…',
    approveFailed: '执行计划失败，请重试。',
    emptySteps: '暂无步骤，点击「添加步骤」。',
    emptyConstraints: '暂无约束，点击「添加约束」。',
  },
  en: {
    checklist: title => `Task plan: ${title}`,
    hide: 'Hide task list',
    planTitle: 'Plan title',
    stepsLabel: 'Steps',
    constraintsLabel: 'Constraints',
    stepLabel: 'Step',
    constraintLabel: 'Constraint',
    stepPlaceholder: 'Describe this step',
    constraintPlaceholder: 'Describe this constraint',
    addStep: 'Add step',
    addConstraint: 'Add constraint',
    removeStep: index => `Remove step ${index}`,
    removeConstraint: index => `Remove constraint ${index}`,
    approve: 'Approve & execute',
    approving: 'Executing…',
    approveFailed: 'Could not execute the plan. Try again.',
    emptySteps: 'No steps yet — use “Add step”.',
    emptyConstraints: 'No constraints yet — use “Add constraint”.',
  },
}

const COMPACTION_BAR_COPY: Readonly<Record<InterfaceLocale, (info: ContextCompactionInfo) => string>> = {
  'zh-CN': info =>
    `上下文已压缩 · ${info.beforeMessages} → ${info.afterMessages} 条消息 · ${formatTokenCount(info.beforeTokens)} → ${formatTokenCount(info.afterTokens)} tok`,
  en: info =>
    `Context compacted · ${info.beforeMessages} → ${info.afterMessages} messages · ${formatTokenCount(info.beforeTokens)} → ${formatTokenCount(info.afterTokens)} tok`,
}

function stepIcon(status: TaskPlanStep['status']) {
  if (status === 'completed') return <CheckCircle2 size={13} />
  if (status === 'in_progress') return <span className="nomi-tool-status nomi-tool-spin"><Loader2 size={13} /></span>
  if (status === 'failed') return <XCircle size={13} />
  return <Circle size={13} />
}

export function TaskPlanCard({
  plan,
  onDismiss,
  locale: preferredLocale,
  onApprove,
  busy = false,
}: {
  plan: TaskPlanState
  onDismiss: () => void
  /** A detached window carries the editor locale in its snapshot. */
  locale?: InterfaceLocale
  /** When provided, the plan becomes an editable structured checklist with one-click approval. */
  onApprove?: (plan: TaskPlanState) => void | Promise<void>
  busy?: boolean
}) {
  const preference = useInterfacePreferences()
  const locale = preferredLocale ?? preference.locale
  const copy = PLAN_CARD_COPY[locale]
  const [open, setOpen] = useState(true)
  const editable = typeof onApprove === 'function'
  const [title, setTitle] = useState(plan.title)
  const [steps, setSteps] = useState<TaskPlanStep[]>(() => plan.steps.map(step => ({ ...step })))
  const [constraints, setConstraints] = useState<string[]>(() => [...(plan.constraints ?? [])])
  const [submitting, setSubmitting] = useState(false)
  const [approveError, setApproveError] = useState('')
  const mountedRef = useRef(true)
  const syncedVersionRef = useRef(plan.updatedAt)
  const latestPlanRef = useRef(plan)
  latestPlanRef.current = plan

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  useEffect(() => {
    if (syncedVersionRef.current === plan.updatedAt) return
    syncedVersionRef.current = plan.updatedAt
    const latest = latestPlanRef.current
    setTitle(latest.title)
    setSteps(latest.steps.map(step => ({ ...step })))
    setConstraints([...(latest.constraints ?? [])])
    setApproveError('')
  }, [plan.updatedAt])

  const displayedSteps = editable ? steps : plan.steps
  const displayedConstraints = editable ? constraints : (plan.constraints ?? [])
  const done = displayedSteps.filter(s => s.status === 'completed').length
  const approveDisabled = busy || submitting || !steps.some(step => step.title.trim())
  const approve = async () => {
    if (!onApprove || approveDisabled) return
    const next = finalizeEditedPlan(plan, title, steps, constraints)
    if (!next.steps.length) return
    setApproveError('')
    setSubmitting(true)
    try {
      await onApprove(next)
    } catch (error) {
      if (mountedRef.current) {
        setApproveError(error instanceof Error && error.message.trim() ? error.message : copy.approveFailed)
      }
    } finally {
      if (mountedRef.current) setSubmitting(false)
    }
  }

  return (
    <section className="nomi-task-plan" aria-label={copy.checklist(plan.title)}>
      <div className="nomi-task-plan-head">
        <button type="button" className="nomi-task-plan-toggle" onClick={() => setOpen(v => !v)}>
          <ChevronRight size={13} style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 0.15s' }} />
          <ListTodo size={13} />
          <strong>{editable ? (title.trim() || plan.title) : plan.title}</strong>
          <span className="nomi-task-plan-count">{done}/{displayedSteps.length}</span>
        </button>
        <button type="button" className="nomi-mini-btn" onClick={onDismiss} aria-label={copy.hide}>×</button>
      </div>
      {open && (
        <div className="nomi-task-plan-body">
          {editable && (
            <label className="nomi-task-plan-field">
              <span>{copy.planTitle}</span>
              <input
                data-testid="task-plan-title"
                aria-label={copy.planTitle}
                value={title}
                maxLength={200}
                onChange={event => setTitle(event.target.value)}
              />
            </label>
          )}
          <div className="nomi-task-plan-section">{copy.stepsLabel}</div>
          {displayedSteps.length === 0 && <p className="nomi-task-step-note">{copy.emptySteps}</p>}
          <ul className="nomi-task-plan-list">
            {displayedSteps.map((step, index) => (
              <li key={step.id} className={`nomi-task-step is-${step.status}`}>
                <span className="nomi-task-icon">{stepIcon(step.status)}</span>
                <span className="nomi-task-step-body">
                  {editable ? (
                    <input
                      data-testid="task-plan-step-input"
                      data-step-id={step.id}
                      aria-label={`${copy.stepLabel} ${index + 1}`}
                      placeholder={copy.stepPlaceholder}
                      value={step.title}
                      maxLength={MAX_PLAN_STEP_TITLE}
                      onChange={event => setSteps(current => current.map(item => item.id === step.id ? { ...item, title: event.target.value } : item))}
                    />
                  ) : (
                    <span>{step.title}</span>
                  )}
                  {step.note && <span className="nomi-task-step-note">{step.note}</span>}
                </span>
                {editable && (
                  <button
                    type="button"
                    className="nomi-mini-btn"
                    data-testid="task-plan-step-remove"
                    aria-label={copy.removeStep(index + 1)}
                    title={copy.removeStep(index + 1)}
                    onClick={() => setSteps(current => current.filter(item => item.id !== step.id))}
                  >
                    <Trash2 size={10} />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {editable && (
            <button
              type="button"
              className="nomi-mini-btn"
              data-testid="task-plan-add-step"
              disabled={steps.length >= MAX_PLAN_STEPS}
              onClick={() => setSteps(current => current.length >= MAX_PLAN_STEPS ? current : [...current, { id: `step-${crypto.randomUUID()}`, title: '', status: 'pending' }])}
            >
              <Plus size={11} /> {copy.addStep}
            </button>
          )}
          {(editable || displayedConstraints.length > 0) && (
            <>
              <div className="nomi-task-plan-section">{copy.constraintsLabel}</div>
              {displayedConstraints.length === 0 ? (
                <p className="nomi-task-step-note">{copy.emptyConstraints}</p>
              ) : (
                <ul className="nomi-task-plan-list nomi-task-plan-constraints">
                  {displayedConstraints.map((constraint, index) => (
                    <li key={index} className="nomi-task-step">
                      <span className="nomi-task-icon">•</span>
                      <span className="nomi-task-step-body">
                        {editable ? (
                          <input
                            data-testid="task-plan-constraint-input"
                            aria-label={`${copy.constraintLabel} ${index + 1}`}
                            placeholder={copy.constraintPlaceholder}
                            value={constraint}
                            maxLength={MAX_PLAN_STEP_TITLE}
                            onChange={event => setConstraints(current => current.map((item, itemIndex) => itemIndex === index ? event.target.value : item))}
                          />
                        ) : (
                          <span>{constraint}</span>
                        )}
                      </span>
                      {editable && (
                        <button
                          type="button"
                          className="nomi-mini-btn"
                          data-testid="task-plan-constraint-remove"
                          aria-label={copy.removeConstraint(index + 1)}
                          title={copy.removeConstraint(index + 1)}
                          onClick={() => setConstraints(current => current.filter((_, itemIndex) => itemIndex !== index))}
                        >
                          <Trash2 size={10} />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {editable && (
                <button
                  type="button"
                  className="nomi-mini-btn"
                  data-testid="task-plan-add-constraint"
                  disabled={constraints.length >= MAX_PLAN_CONSTRAINTS}
                  onClick={() => setConstraints(current => current.length >= MAX_PLAN_CONSTRAINTS ? current : [...current, ''])}
                >
                  <Plus size={11} /> {copy.addConstraint}
                </button>
              )}
            </>
          )}
          {editable && approveError && (
            <p role="alert" className="design-agent-failure">{approveError}</p>
          )}
          {editable && (
            <div className="nomi-task-plan-actions">
              <button
                type="button"
                className="primary nomi-task-plan-approve"
                data-testid="task-plan-approve"
                disabled={approveDisabled}
                onClick={() => void approve()}
              >
                {busy || submitting ? copy.approving : copy.approve}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export function ContextCompactionBar({ info }: { info: ContextCompactionInfo }) {
  const { locale } = useAgentText()
  const [open, setOpen] = useState(false)
  return (
    <div className="nomi-compact-bar" data-open={open}>
      <button type="button" className="nomi-compact-head" onClick={() => setOpen(v => !v)}>
        <Minimize2 size={12} />
        <span>{COMPACTION_BAR_COPY[locale](info)}</span>
        <ChevronRight size={12} className="nomi-compact-chevron" />
      </button>
      {open && <pre className="nomi-tool-pre" style={{ marginTop: 6 }}>{info.summary}</pre>}
    </div>
  )
}

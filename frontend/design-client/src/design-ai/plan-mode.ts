/**
 * Editable Plan Mode helpers.
 *
 * Local-rules Plan Mode stages a deterministic operation batch without
 * touching the document. The structured plan card edits only planning text;
 * approving executes the staged batch through the same single-transaction
 * `applyAgentOperations` path (one undo step), and streaming Plan Mode sends
 * the edited structured plan as the next, write-enabled turn.
 */
import type { Editor } from '../engine'
import type { InterfaceLocale } from '../interface-preference'
import { commitPendingEdits } from '../pending-edits'
import {
  applyAgentOperations,
  explainApplyFailure,
  type AgentFence,
  type AgentOperation,
} from './apply-operations'
import { captureCanvasSnapshot, diffCanvasSnapshots, type DesignChangeItem } from './design-changes'
import type { TaskPlanState, TaskPlanStep } from './mcp-tool-bridge'
import { aiWriteBlocked } from './write-access'

export const MAX_PLAN_STEP_TITLE = 500
export const MAX_PLAN_CONSTRAINTS = 12
export const MAX_PLAN_STEPS = 50

export type PendingLocalPlan = {
  /** Identifies the task-plan snapshot whose operations are staged here. */
  planUpdatedAt: number
  operations: AgentOperation[]
  mutationId: string
  fence: AgentFence
  pageId: string
}

export type ApprovedLocalPlanOutcome =
  | { ok: true; diff: DesignChangeItem[] }
  | { ok: false; reason: string }

type PlanModeCopy = {
  pendingTitle: string
  pendingFallback: string
  defaultConstraints: readonly string[]
  executionHeader: (title: string, count: number) => string
  executionStep: (index: number, title: string) => string
  executionConstraintsHeader: string
  executionConstraint: (constraint: string) => string
  executionFooter: string
  executedMessage: (title: string, count: number) => string
  blockedMessage: string
  stalePlanMessage: string
  readOnlyMessage: string
  pendingEditMessage: string
}

const PLAN_MODE_COPY: Readonly<Record<InterfaceLocale, PlanModeCopy>> = {
  'zh-CN': {
    pendingTitle: '待执行修改计划',
    pendingFallback: '应用已规划的画布修改',
    defaultConstraints: ['仅修改计划中列出的图层与属性', '全部改动合并为一次原子提交，支持单步撤销'],
    executionHeader: (title, count) => `已批准以下设计计划，请立即执行：${title}（共 ${count} 步）。全部画布修改合并为一次原子 design_batch_apply 提交，确保单步撤销；完成后更新任务清单。`,
    executionStep: (index, title) => `${index}. ${title}`,
    executionConstraintsHeader: '约束条件：',
    executionConstraint: constraint => `- ${constraint}`,
    executionFooter: '只修改计划涵盖的内容；若某项无法执行，请说明原因，不要部分写入。',
    executedMessage: (title, count) => `已按批准的计划「${title}」执行 ${count} 处画布变更，可用一次撤销恢复。`,
    blockedMessage: '这张计划没有可执行的步骤。',
    stalePlanMessage: '计划内容已变更，旧的暂存操作已失效，请重新生成计划后再执行。',
    readOnlyMessage: '当前页面或文档处于只读模式，无法执行计划修改。',
    pendingEditMessage: '请先完成当前输入或操作，再执行计划修改。',
  },
  en: {
    pendingTitle: 'Pending edit plan',
    pendingFallback: 'Apply the planned canvas edits',
    defaultConstraints: ['Edit only the layers and properties listed in the plan', 'Apply all changes in one atomic transaction with single-step undo'],
    executionHeader: (title, count) => `The following design plan is approved; execute it now: ${title} (${count} ${count === 1 ? 'step' : 'steps'}). Combine all canvas edits into one atomic design_batch_apply transaction with single-step undo, then update the task checklist.`,
    executionStep: (index, title) => `${index}. ${title}`,
    executionConstraintsHeader: 'Constraints:',
    executionConstraint: constraint => `- ${constraint}`,
    executionFooter: 'Edit only what the plan covers; if a step cannot be completed, explain why instead of partially writing.',
    executedMessage: (title, count) => `Executed the approved plan “${title}” (${count} canvas ${count === 1 ? 'change' : 'changes'}); one Undo restores it.`,
    blockedMessage: 'This plan has no executable steps.',
    stalePlanMessage: 'The plan was modified after its operations were staged; regenerate the plan before executing.',
    readOnlyMessage: 'This page or document is read-only; the planned edits cannot be applied.',
    pendingEditMessage: 'Finish the current edit or interaction before executing the plan.',
  },
}

export function normalizePlanLocale(locale?: string | null): InterfaceLocale {
  if (typeof locale === 'string') {
    const normalized = locale.trim().toLowerCase()
    if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) {
      return 'en'
    }
  }
  return 'zh-CN'
}

function samePlanSteps(a: readonly TaskPlanStep[], b: readonly TaskPlanStep[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].id !== b[i].id || a[i].title !== b[i].title || a[i].status !== b[i].status || (a[i].note ?? '') !== (b[i].note ?? '')) {
      return false
    }
  }
  return true
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function buildLocalTaskPlan(
  summaryLines: readonly string[],
  locale: InterfaceLocale | string = 'zh-CN',
  now = Date.now(),
): TaskPlanState {
  const copy = PLAN_MODE_COPY[normalizePlanLocale(locale)]
  const steps: TaskPlanStep[] = summaryLines.slice(0, 20).map((title, index) => ({
    id: `local-step-${index + 1}`,
    title: title.slice(0, MAX_PLAN_STEP_TITLE),
    status: 'pending',
  }))
  return {
    title: copy.pendingTitle,
    steps: steps.length > 0 ? steps : [{ id: 'local-step-1', title: copy.pendingFallback, status: 'pending' }],
    constraints: [...copy.defaultConstraints],
    updatedAt: now,
  }
}

/** Trim author-editable text and advance updatedAt whenever the plan changes
 * so stale staged local operations cannot be replayed after an edit. */
export function finalizeEditedPlan(
  plan: TaskPlanState,
  title: string,
  steps: readonly TaskPlanStep[],
  constraints: readonly string[],
  now = Date.now(),
): TaskPlanState {
  const nextTitle = title.trim().slice(0, 200) || plan.title
  const nextSteps = steps
    .map(step => ({ ...step, title: step.title.trim().slice(0, MAX_PLAN_STEP_TITLE) }))
    .filter(step => step.title.length > 0)
    .slice(0, MAX_PLAN_STEPS)
  const nextConstraints = constraints
    .map(constraint => constraint.trim().slice(0, MAX_PLAN_STEP_TITLE))
    .filter(Boolean)
    .slice(0, MAX_PLAN_CONSTRAINTS)
  const modified = nextTitle !== plan.title
    || !samePlanSteps(plan.steps, nextSteps)
    || !sameStringList(plan.constraints ?? [], nextConstraints)
  const nextUpdatedAt = modified
    ? (Number.isFinite(plan.updatedAt)
        ? (Number.isFinite(now) && now > plan.updatedAt ? now : plan.updatedAt + 1)
        : (Number.isFinite(now) ? now : Date.now()))
    : plan.updatedAt
  return {
    ...plan,
    title: nextTitle,
    steps: nextSteps,
    constraints: nextConstraints,
    updatedAt: nextUpdatedAt,
  }
}

export async function executeApprovedLocalPlan(
  editor: Editor,
  pending: PendingLocalPlan,
  plan: TaskPlanState,
  locale: InterfaceLocale | string = 'zh-CN',
): Promise<ApprovedLocalPlanOutcome> {
  const resolvedLocale = normalizePlanLocale(locale)
  const copy = PLAN_MODE_COPY[resolvedLocale]
  if (!pending.operations.length) return { ok: false, reason: copy.blockedMessage }
  const hasExecutableStep = Array.isArray(plan.steps)
    && plan.steps.some(step => typeof step?.title === 'string' && step.title.trim().length > 0)
  if (!hasExecutableStep) return { ok: false, reason: copy.blockedMessage }
  if (!Number.isFinite(pending.planUpdatedAt) || !Number.isFinite(plan.updatedAt) || pending.planUpdatedAt !== plan.updatedAt) {
    return { ok: false, reason: copy.stalePlanMessage }
  }
  if (!pending.pageId || pending.pageId !== editor.state.page) {
    return { ok: false, reason: copy.stalePlanMessage }
  }
  if (editor.readOnly || aiWriteBlocked(editor)) {
    return { ok: false, reason: editor.readOnlyMessage || copy.readOnlyMessage }
  }
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) {
    return { ok: false, reason: copy.pendingEditMessage }
  }
  if (editor.readOnly || aiWriteBlocked(editor)) {
    return { ok: false, reason: editor.readOnlyMessage || copy.readOnlyMessage }
  }
  if (pending.pageId !== editor.state.page) {
    return { ok: false, reason: copy.stalePlanMessage }
  }
  const before = captureCanvasSnapshot(editor)
  const label = plan.title.trim().slice(0, 120) || copy.pendingTitle
  const applied = await applyAgentOperations(editor, pending.operations, label, pending.mutationId, pending.fence, resolvedLocale)
  if (!applied.ok) return { ok: false, reason: explainApplyFailure(applied.error, resolvedLocale) }
  const diff = diffCanvasSnapshots(before, captureCanvasSnapshot(editor), 'local-rules')
  return { ok: true, diff }
}

export function planExecutionPrompt(plan: TaskPlanState, locale: InterfaceLocale | string = 'zh-CN'): string {
  const copy = PLAN_MODE_COPY[normalizePlanLocale(locale)]
  const lines = [copy.executionHeader(plan.title, plan.steps.length)]
  plan.steps.forEach((step, index) => {
    const note = step.note ? ` — ${step.note}` : ''
    lines.push(copy.executionStep(index + 1, `${step.title}${note}`))
  })
  const constraints = (plan.constraints ?? []).map(item => item.trim()).filter(Boolean)
  if (constraints.length > 0) {
    lines.push(copy.executionConstraintsHeader)
    for (const constraint of constraints) lines.push(copy.executionConstraint(constraint))
  }
  lines.push(copy.executionFooter)
  return lines.join('\n')
}

export function planExecutedMessage(plan: TaskPlanState, changeCount: number, locale: InterfaceLocale | string = 'zh-CN'): string {
  return PLAN_MODE_COPY[normalizePlanLocale(locale)].executedMessage(plan.title.trim() || plan.title, changeCount)
}

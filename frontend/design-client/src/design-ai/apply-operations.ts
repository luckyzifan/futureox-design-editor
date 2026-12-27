import type { Editor } from '../engine'
import type { InterfaceLocale } from '../interface-preference'
import { createEditorDesignAutomation } from '../automation'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'
import { operationSummaryCopy } from './agent-runtime-i18n'
import { aiWriteBlocked } from './write-access'

export type AgentOperation = { method: string; params: Record<string, unknown> }

/** Document owner captured before the assistant request is awaited. */
export type AgentFence = { documentId: string; session: number; revision: number }

export function agentFence(editor: Editor): AgentFence {
  return { documentId: editor.state.doc.id, session: editor.sessionGeneration, revision: editor.state.version }
}

export function normalizeApplyLocale(locale?: string | null): InterfaceLocale {
  if (typeof locale === 'string') {
    const normalized = locale.trim().toLowerCase()
    if (normalized === 'en' || normalized.startsWith('en-') || normalized.startsWith('en_')) {
      return 'en'
    }
  }
  return 'zh-CN'
}

const APPLY_FAILURE_COPY: Readonly<Record<InterfaceLocale, {
  stale_revision: string
  session_mismatch: string
  document_mismatch: string
  value_conflict: string
  read_only: string
  invalid_result: string
  fallback: string
}>> = {
  'zh-CN': {
    stale_revision: '请求开始后文档又被修改了，这次助手结果没有写入。',
    session_mismatch: '编辑会话已经换过，这次助手结果没有写入。',
    document_mismatch: '当前文档已经换过，这次助手结果没有写入。',
    value_conflict: '要修改的内容和请求时不一致，这次助手结果没有写入。',
    read_only: '当前页面或文档处于只读模式，这次助手结果没有写入。',
    invalid_result: '设计操作没有返回可识别的结果',
    fallback: '操作没有写入画布',
  },
  en: {
    stale_revision: 'The document changed after the request started; this assistant result was not written.',
    session_mismatch: 'The editing session changed; this assistant result was not written.',
    document_mismatch: 'The active document changed; this assistant result was not written.',
    value_conflict: 'The target content changed after the request started; this assistant result was not written.',
    read_only: 'This page or document is read-only; this assistant result was not written.',
    invalid_result: 'Design operation did not return a recognizable result.',
    fallback: 'The operation was not written to the canvas.',
  },
}

export function explainApplyFailure(
  error?: { code?: string; message?: string },
  locale: InterfaceLocale | string = 'zh-CN',
): string {
  const copy = APPLY_FAILURE_COPY[normalizeApplyLocale(locale)]
  switch (error?.code) {
    case 'stale_revision': return copy.stale_revision
    case 'session_mismatch': return copy.session_mismatch
    case 'document_mismatch': return copy.document_mismatch
    case 'value_conflict': return copy.value_conflict
    case 'read_only': return error.message || copy.read_only
    case 'invalid_result': return error.message || copy.invalid_result
    default: return error?.message || copy.fallback
  }
}

export type AgentApplyResult = {
  ok: boolean
  result?: unknown
  error?: { code?: string; message?: string }
}

function isAgentApplyResult(value: unknown): value is AgentApplyResult {
  if (!value || typeof value !== 'object') return false
  const record = value as { ok?: unknown; error?: unknown }
  if (typeof record.ok !== 'boolean') return false
  if (record.error === undefined) return true
  if (!record.error || typeof record.error !== 'object') return false
  const error = record.error as { code?: unknown; message?: unknown }
  return (error.code === undefined || typeof error.code === 'string')
    && (error.message === undefined || typeof error.message === 'string')
}

/** Human-readable, bounded description of what an agent batch will change.
 * Used only for the visible plan / confirmation UI; it never decides policy. */
export function summarizeAgentOperations(editor: Editor, operations: AgentOperation[], maxLines = 20, locale: InterfaceLocale | string = 'zh-CN'): string[] {
  const doc = editor.state.doc
  const copy = operationSummaryCopy(normalizeApplyLocale(locale))
  const limit = Number.isFinite(maxLines) ? Math.max(0, Math.floor(maxLines)) : 20
  const nameOf = (id: unknown) => {
    const node = typeof id === 'string' && Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
    return node ? (node.name || node.kind) : typeof id === 'string' ? id : copy.unnamedLayer
  }
  const idsOf = (params: Record<string, unknown>) => {
    if (Array.isArray(params.ids)) return params.ids
    if (typeof params.nodeId === 'string') return [params.nodeId]
    if (typeof params.id === 'string') return [params.id]
    return []
  }
  const colorOf = (params: Record<string, unknown>) => {
    const fills = Array.isArray(params.fills) ? params.fills : []
    const color = fills.find(fill => fill && typeof fill === 'object' && typeof (fill as { color?: unknown }).color === 'string')
    return color ? String((color as { color: string }).color) : ''
  }
  const styleNameOf = (id: unknown) => {
    if (typeof id !== 'string') return copy.sharedStyle
    const styles = doc.designSystem?.styles
    const style = styles && Object.hasOwn(styles, id) ? styles[id] : undefined
    return copy.quote(style ? (style.name || id) : id)
  }
  const untitled = copy.untitled
  const visibleOps = operations.filter(operation => operation.method !== 'selection.set')
  const lines: string[] = []
  for (const operation of visibleOps) {
    if (lines.length >= limit) {
      const remaining = visibleOps.length - lines.length
      if (remaining > 0) lines.push(copy.moreChanges(remaining))
      break
    }
    const params = operation.params || {}
    const ids = idsOf(params)
    const names = ids.map(nameOf)
    const subject = copy.subject(names)
    switch (operation.method) {
      case 'page.create':
        lines.push(copy.pageCreate(String(params.name || untitled)))
        break
      case 'page.setCurrent':
        lines.push(copy.pageSetCurrent)
        break
      case 'selection.set':
        break
      case 'style.set': {
        const color = colorOf(params)
        lines.push(copy.styleSet(subject || copy.targetLayer, color))
        break
      }
      case 'style.create':
        lines.push(copy.styleCreate(copy.styleKind(params.kind), String(params.name || params.id || untitled)))
        break
      case 'style.update':
        lines.push(copy.styleUpdate(styleNameOf(params.styleId)))
        break
      case 'style.delete':
        lines.push(copy.styleDelete(styleNameOf(params.styleId)))
        break
      case 'style.apply':
        lines.push(copy.styleApply(subject || copy.targetLayer, styleNameOf(params.styleId)))
        break
      case 'style.unapply':
        lines.push(copy.styleUnapply(subject || copy.targetLayer, String(params.field || '')))
        break
      case 'style.bindVariable':
        lines.push(copy.styleBindVariable(styleNameOf(params.styleId), String(params.path || '')))
        break
      case 'style.unbindVariable':
        lines.push(copy.styleUnbindVariable(styleNameOf(params.styleId), String(params.path || '')))
        break
      case 'node.patch': {
        const patch = params.patch && typeof params.patch === 'object' ? params.patch as Record<string, unknown> : {}
        if (patch.radii !== undefined) {
          let values: string[]
          if (Array.isArray(patch.radii)) {
            values = [0, 1, 2, 3].map(index => {
              const v = patch.radii instanceof Array ? patch.radii[index] : undefined
              return typeof v === 'number' && Number.isFinite(v) ? String(v) : '0'
            })
          } else if (typeof patch.radii === 'number' && Number.isFinite(patch.radii)) {
            const s = String(patch.radii)
            values = [s, s, s, s]
          } else {
            const radii = patch.radii && typeof patch.radii === 'object' ? patch.radii as Record<string, unknown> : {}
            values = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'].map(key => {
              const value = Object.hasOwn(radii, key) ? radii[key] : undefined
              return typeof value === 'number' && Number.isFinite(value) ? String(value) : '0'
            })
          }
          const label = values.every(value => value === values[0]) ? values[0] : values.join('/')
          lines.push(copy.radius(subject || copy.targetLayer, label))
        } else if (patch.fontSize !== undefined) lines.push(copy.fontSize(subject || copy.targetLayer, String(patch.fontSize)))
        else if (patch.opacity !== undefined) lines.push(copy.opacity(subject || copy.targetLayer))
        else lines.push(copy.property(subject || copy.targetLayer))
        break
      }
      case 'node.update':
        lines.push(copy.moveOrResize(subject || copy.targetLayer))
        break
      case 'node.create':
        lines.push(copy.nodeCreate(String(params.name || params.kind || untitled)))
        break
      case 'text.set':
        lines.push(copy.textSet(subject || copy.targetText, String(params.text || '').slice(0, 80)))
        break
      case 'text.replaceRange':
        lines.push(copy.textSet(subject || copy.targetText, String(params.text || '').slice(0, 80)))
        break
      default:
        lines.push(`${subject ? `${subject} ` : ''}${operation.method}`)
    }
  }
  return lines.length ? lines : [copy.fallback]
}

export async function applyAgentOperations(
  editor: Editor,
  operations: AgentOperation[],
  label: string,
  mutationId: string,
  fence: AgentFence,
  locale: InterfaceLocale | string = 'zh-CN',
): Promise<AgentApplyResult> {
  const copy = APPLY_FAILURE_COPY[normalizeApplyLocale(locale)]
  if (editor.readOnly || aiWriteBlocked(editor)) {
    return { ok: false, error: { code: 'read_only', message: editor.readOnlyMessage || copy.read_only } }
  }
  if (fence.documentId !== editor.state.doc.id) {
    return { ok: false, error: { code: 'document_mismatch', message: copy.document_mismatch } }
  }
  if (fence.session !== editor.sessionGeneration) {
    return { ok: false, error: { code: 'session_mismatch', message: copy.session_mismatch } }
  }
  if (fence.revision !== editor.state.version) {
    return { ok: false, error: { code: 'stale_revision', message: copy.stale_revision } }
  }
  if (!operations.length) return { ok: true, result: { skipped: true } }
  const api = createEditorDesignAutomation(editor)
  const backend = new OperationBackend({
    capabilities: api.capabilities(),
    execute: (request: unknown) => api.execute(request as Parameters<typeof api.execute>[0]),
  })
  const value = await backend.callTool('design_batch_apply', {
    documentId: fence.documentId,
    session: fence.session,
    expectedRevision: fence.revision,
    params: { operations, label: label.slice(0, 200), mutationId },
  })
  if (!isAgentApplyResult(value)) {
    return { ok: false, error: { code: 'invalid_result', message: copy.invalid_result } }
  }
  return value
}

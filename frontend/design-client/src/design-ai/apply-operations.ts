import type { Editor } from '../engine'
import { createEditorDesignAutomation } from '../automation'
import { OperationBackend } from '../../../design-mcp/src/operation-backend.mjs'

export type AgentOperation = { method: string; params: Record<string, unknown> }

/** Document owner captured before the assistant request is awaited. */
export type AgentFence = { documentId: string; session: number; revision: number }

export function agentFence(editor: Editor): AgentFence {
  return { documentId: editor.state.doc.id, session: editor.sessionGeneration, revision: editor.state.version }
}

export function explainApplyFailure(error?: { code?: string; message?: string }): string {
  switch (error?.code) {
    case 'stale_revision': return '请求开始后文档又被修改了，这次助手结果没有写入。'
    case 'session_mismatch': return '编辑会话已经换过，这次助手结果没有写入。'
    case 'document_mismatch': return '当前文档已经换过，这次助手结果没有写入。'
    case 'value_conflict': return '要修改的内容和请求时不一致，这次助手结果没有写入。'
    default: return error?.message || '操作没有写入画布'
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
export function summarizeAgentOperations(editor: Editor, operations: AgentOperation[], maxLines = 20): string[] {
  const doc = editor.state.doc
  const nameOf = (id: unknown) => {
    const node = typeof id === 'string' ? doc.nodes[id] : undefined
    return node ? (node.name || node.kind) : typeof id === 'string' ? id : '图层'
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
    if (typeof id !== 'string') return '共享样式'
    const style = doc.designSystem?.styles[id]
    return style ? `「${style.name || id}」` : `「${id}」`
  }
  const styleLabel = (value: unknown) => {
    switch (value) {
      case 'paint': return '颜色'
      case 'text': return '文字'
      case 'effect': return '效果'
      case 'grid': return '布局网格'
      default: return '共享'
    }
  }
  const lines: string[] = []
  for (const operation of operations) {
    if (lines.length >= maxLines) {
      lines.push(`…另有 ${operations.length - maxLines} 项改动`)
      break
    }
    const params = operation.params || {}
    const ids = idsOf(params)
    const names = ids.map(nameOf)
    const subject = names.length ? `「${names.slice(0, 3).join('」「')}」` : ''
    switch (operation.method) {
      case 'page.create':
        lines.push(`新建页面「${String(params.name || '未命名')}」`)
        break
      case 'page.setCurrent':
        lines.push(`切换目标页面`)
        break
      case 'selection.set':
        break
      case 'style.set': {
        const color = colorOf(params)
        lines.push(`${subject || '目标图层'} 填充${color ? `改为 ${color}` : '调整'}`)
        break
      }
      case 'style.create':
        lines.push(`新建${styleLabel(params.kind)}共享样式「${String(params.name || params.id || '未命名')}」`)
        break
      case 'style.update':
        lines.push(`更新共享样式${styleNameOf(params.styleId)}`)
        break
      case 'style.delete':
        lines.push(`删除共享样式${styleNameOf(params.styleId)}`)
        break
      case 'style.apply':
        lines.push(`${subject || '目标图层'} 应用共享样式${styleNameOf(params.styleId)}`)
        break
      case 'style.unapply':
        lines.push(`${subject || '目标图层'} 解除 ${String(params.field || '')} 共享样式`)
        break
      case 'style.bindVariable':
        lines.push(`为共享样式${styleNameOf(params.styleId)}绑定变量 ${String(params.path || '')}`)
        break
      case 'style.unbindVariable':
        lines.push(`解除共享样式${styleNameOf(params.styleId)}的变量 ${String(params.path || '')}`)
        break
      case 'node.patch': {
        const patch = params.patch && typeof params.patch === 'object' ? params.patch as Record<string, unknown> : {}
        if (patch.radii !== undefined) {
          const radii = patch.radii && typeof patch.radii === 'object' ? patch.radii as Record<string, unknown> : {}
          const values = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'].map(key => typeof radii[key] === 'number' ? String(radii[key]) : '0')
          const label = values.every(value => value === values[0]) ? values[0] : values.join('/')
          lines.push(`${subject || '目标图层'} 圆角改为 ${label}`)
        } else if (patch.fontSize !== undefined) lines.push(`${subject || '目标图层'} 字号改为 ${String(patch.fontSize)}`)
        else if (patch.opacity !== undefined) lines.push(`${subject || '目标图层'} 不透明度调整`)
        else lines.push(`${subject || '目标图层'} 属性调整`)
        break
      }
      case 'node.update':
        lines.push(`${subject || '目标图层'} 位置或尺寸调整`)
        break
      case 'node.create':
        lines.push(`新建图层「${String(params.name || params.kind || '未命名')}」`)
        break
      case 'text.set':
        lines.push(`${subject || '目标文字'} 文字改为「${String(params.text || '').slice(0, 80)}」`)
        break
      case 'text.replaceRange':
        lines.push(`${subject || '目标文字'} 文字改为「${String(params.text || '').slice(0, 80)}」`)
        break
      default:
        lines.push(`${subject ? `${subject} ` : ''}${operation.method}`)
    }
  }
  return lines.length ? lines : ['画布属性调整']
}

export async function applyAgentOperations(editor: Editor, operations: AgentOperation[], label: string, mutationId: string, fence: AgentFence): Promise<AgentApplyResult> {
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
    return { ok: false, error: { code: 'invalid_result', message: '设计操作没有返回可识别的结果' } }
  }
  return value
}

import type { Editor } from './engine'
import type { DesignDocument } from './model'

/** Host-owned operation kinds that stay usable while the only active
 * restriction is Figma Dev Mode read-only. External automation cannot supply
 * this value; caller labels and document content never grant authority. */
export type FigmaDevMutationExemption = 'dev-status' | 'annotation' | 'comment' | 'measurement'

const EXEMPT_LABELS: Record<FigmaDevMutationExemption, ReadonlySet<string>> = {
  'dev-status': new Set(['标记待开发', '清除交付状态']),
  annotation: new Set([
    '添加标注', '编辑标注', '回复标注', '删除标注回复', '解决标注', '重新打开标注', '删除标注', '更新标注分类', '更新锚定属性',
  ]),
  comment: new Set([
    '添加本地评论', '编辑本地评论', '回复本地评论', '删除评论回复', '解决评论', '重新打开评论', '删除本地评论', '移动评论图钉',
  ]),
  measurement: new Set(['添加测量线', '删除测量线', '清除测量线']),
}

/** The exemption is an internal code capability, not a request field. The label
 * must still match the declared operation kind so a mistaken call site cannot
 * widen Dev Mode's allowlist. */
export function permitsFigmaDevMutation(exemption: FigmaDevMutationExemption | undefined, label: string): boolean {
  return !!exemption && Object.hasOwn(EXEMPT_LABELS, exemption) && EXEMPT_LABELS[exemption].has(label)
}

function changeExempt(editor: Editor, exemption: FigmaDevMutationExemption, label: string, change: (document: DesignDocument) => void) {
  return editor.change(label, change, undefined, undefined, 'user', 'other', undefined, false, undefined, undefined, exemption)
}

export function changeAnnotation(editor: Editor, label: string, change: (document: DesignDocument) => void) {
  return changeExempt(editor, 'annotation', label, change)
}

export function changeComment(editor: Editor, label: string, change: (document: DesignDocument) => void) {
  return changeExempt(editor, 'comment', label, change)
}

export function changeDevStatus(editor: Editor, label: string, change: (document: DesignDocument) => void) {
  return changeExempt(editor, 'dev-status', label, change)
}

export function changeMeasure(editor: Editor, label: string, change: (document: DesignDocument) => void) {
  return changeExempt(editor, 'measurement', label, change)
}

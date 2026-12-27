/**
 * Local canvas multi-element AI annotation queue.
 *
 * Annotations are ephemeral session-level edit notes anchored to real layers
 * across pages. They never mutate the document or the undo stack by
 * themselves; sending the queue merges every note into one prompt for the
 * current assistant session, which applies the requested edits as one atomic
 * canvas transaction.
 */
import type { Editor } from '../engine'
import type { InterfaceLocale } from '../interface-preference'
import type { Point } from '../model'
import { apply, tryInverse, worldMatrix } from '../geometry'
import { isProtectedPage } from '../fig-document'
import { isEffectivelyLocked } from '../layer-lock'
import { openAgentDock } from './design-agent-dock'
import { findNodePageId } from './design-changes'
import { formatLayerRef } from './layer-references'
import { commitPendingEdits } from '../pending-edits'
import { requestAgentTarget, type AgentTargetDetail } from './target-event'
import { aiWriteBlocked } from './write-access'

export const MAX_ANNOTATION_QUEUE_ITEMS = 24
export const MAX_ANNOTATION_NOTE_LENGTH = 800

export type AiAnnotation = {
  id: string
  pageId: string
  nodeId: string
  nodeName: string
  /** Anchor point in node-local design units (same convention as local reviews). */
  position: Point
  note: string
  createdAt: number
}

export type AnnotationQueueState = {
  open: boolean
  docId: string | null
  items: AiAnnotation[]
  activeId: string | null
}

export type AnnotationQueueSendResult = { sent: boolean; reason?: string }

type AnnotationQueueCopy = {
  title: string
  hint: string
  close: string
  addSelection: (count: number) => string
  addSelectionDisabled: string
  empty: string
  layerMissing: string
  remove: (index: number) => string
  locate: (name: string) => string
  noteLabel: (index: number) => string
  notePlaceholder: string
  pagePrefix: string
  clear: string
  send: (count: number) => string
  sending: string
  needNotes: string
  missingLayers: string
  lockedLayers: string
  pendingEdit: string
  readOnly: string
  readOnlyBlocked: string
  limitReached: (limit: number) => string
  pinLabel: (index: number, name: string) => string
  queueLabel: string
  actionLabel: string
  promptHeader: (count: number) => string
  promptItem: (index: number, page: string, ref: string, note: string) => string
  promptFooter: string
}

const ANNOTATION_QUEUE_COPY: Readonly<Record<InterfaceLocale, AnnotationQueueCopy>> = {
  'zh-CN': {
    title: 'AI 标注队列',
    hint: '点击画布图层添加锚点标注，也可为当前所选图层批量添加；全部写完后一键合并发送，由 AI 在一次原子提交中修改。',
    close: '关闭 AI 标注队列',
    addSelection: count => `为所选图层添加标注${count > 0 ? ` (${count})` : ''}`,
    addSelectionDisabled: '请先在画布上选择至少一个图层',
    empty: '队列为空：点击画布图层或使用「为所选图层添加标注」开始。',
    layerMissing: '图层已不存在，请删除此标注',
    remove: index => `删除第 ${index + 1} 条标注`,
    locate: name => `定位到图层 ${name}`,
    noteLabel: index => `第 ${index + 1} 条标注修改说明`,
    notePlaceholder: '描述这一处要如何修改…',
    pagePrefix: '页面',
    clear: '清空',
    send: count => `合并发送 (${count})`,
    sending: '正在发送…',
    needNotes: '请先为每条标注填写修改说明。',
    missingLayers: '部分标注的图层已不存在，请删除或重新标注后再发送。',
    lockedLayers: '部分标注的图层或其父级已锁定，请解锁或删除后再发送。',
    pendingEdit: '请先完成当前编辑，再发送标注队列。',
    readOnly: '当前页面或文档处于只读模式，无法发送标注修改。',
    readOnlyBlocked: '当前文档为只读或处于受保护页面，无法添加或发送标注。',
    limitReached: limit => `标注队列最多 ${limit} 条，请先发送或删除部分标注。`,
    pinLabel: (index, name) => `AI 标注 ${index}：${name}`,
    queueLabel: 'AI 画布标注队列',
    actionLabel: 'AI 标注队列…',
    promptHeader: count => `请按以下画布标注队列批量修改（共 ${count} 条，跨图层/画板）。请把所有改动合并为一次原子 design_batch_apply 提交，保留单步撤销，并逐条对照锚点：`,
    promptItem: (index, page, ref, note) => `${index}. 页面「${page}」· ${ref}：${note}`,
    promptFooter: '约束：仅修改每条标注点名的图层与属性；未提及的图层、布局与样式保持不变。',
  },
  en: {
    title: 'AI annotation queue',
    hint: 'Click a layer on the canvas to anchor a note, or add notes for the current selection. Send all notes together and the assistant applies them in one atomic batch.',
    close: 'Close AI annotation queue',
    addSelection: count => `Annotate selected layers${count > 0 ? ` (${count})` : ''}`,
    addSelectionDisabled: 'Select at least one layer on the canvas first',
    empty: 'The queue is empty. Click a layer on the canvas or annotate the current selection.',
    layerMissing: 'Layer no longer exists — delete this annotation',
    remove: index => `Delete annotation ${index + 1}`,
    locate: name => `Locate layer ${name}`,
    noteLabel: index => `Annotation ${index + 1} note`,
    notePlaceholder: 'Describe the change for this anchor…',
    pagePrefix: 'Page',
    clear: 'Clear',
    send: count => `Send all (${count})`,
    sending: 'Sending…',
    needNotes: 'Add a note to every annotation first.',
    missingLayers: 'Some annotated layers no longer exist; delete or re-anchor them before sending.',
    lockedLayers: 'Some annotated layers or their parents are locked; unlock or remove them before sending.',
    pendingEdit: 'Finish the current edit before sending the annotation queue.',
    readOnly: 'This page or document is read-only; annotation edits cannot be sent.',
    readOnlyBlocked: 'This document or page is read-only; annotations cannot be added or sent.',
    limitReached: limit => `The annotation queue holds at most ${limit} annotations; send or delete some first.`,
    pinLabel: (index, name) => `AI annotation ${index}: ${name}`,
    queueLabel: 'AI canvas annotation queue',
    actionLabel: 'AI annotations…',
    promptHeader: count => `Apply every canvas annotation below in one batch (${count} annotations across layers/artboards). Combine all edits into a single atomic design_batch_apply transaction so one Undo restores everything, and match each annotation to its anchor:`,
    promptItem: (index, page, ref, note) => `${index}. Page “${page}” · ${ref}: ${note}`,
    promptFooter: 'Constraints: edit only the layers and properties named in each annotation; keep unmentioned layers, layout, and styles unchanged.',
  },
}

function normalizeQueueLocale(locale: InterfaceLocale | string | undefined): InterfaceLocale {
  return typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim()) ? 'en' : 'zh-CN'
}

export function annotationQueueCopy(locale: InterfaceLocale | string): AnnotationQueueCopy {
  return ANNOTATION_QUEUE_COPY[normalizeQueueLocale(locale)]
}

export function annotationQueueLabel(locale: InterfaceLocale | string): string {
  return annotationQueueCopy(locale).queueLabel
}

export function annotationQueueActionLabel(locale: InterfaceLocale | string): string {
  return annotationQueueCopy(locale).actionLabel
}

const listeners = new Set<() => void>()
let state: AnnotationQueueState = { open: false, docId: null, items: [], activeId: null }

function emit() {
  for (const listener of [...listeners]) listener()
}

export function subscribeAnnotationQueue(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function annotationQueueSnapshot() {
  return state
}

function stateForDocument(docId: string): AnnotationQueueState {
  return state.docId === docId ? state : { open: false, docId, items: [], activeId: null }
}

export function openAnnotationQueue(editor: Editor) {
  const docId = editor.state.doc.id
  const current = stateForDocument(docId)
  state = { ...current, open: true, docId, activeId: null }
  emit()
}

export function closeAnnotationQueue() {
  if (!state.open && state.activeId === null) return
  state = { ...state, open: false, activeId: null }
  emit()
}

export function setActiveAnnotation(id: string | null) {
  if (state.activeId === id) return
  state = { ...state, activeId: id }
  emit()
}

export function syncAnnotationQueueDocument(editor: Editor) {
  const docId = editor.state.doc.id
  if (state.docId !== null && state.docId !== docId) {
    state = { open: false, docId: null, items: [], activeId: null }
    emit()
  }
}

export function resetAnnotationQueueForTests() {
  state = { open: false, docId: null, items: [], activeId: null }
  listeners.clear()
}

export function annotationLocalAnchor(nodeWidth: number, nodeHeight: number): Point {
  void nodeHeight
  return {
    x: Math.max(0, Math.min(Number.isFinite(nodeWidth) ? nodeWidth : 0, 24)),
    y: 0,
  }
}

export function addAnnotation(
  editor: Editor,
  nodeId: string,
  note = '',
  position?: Point,
): AiAnnotation | null {
  if (typeof note !== 'string') return null
  if (aiWriteBlocked(editor)) return null
  const doc = editor.state.doc
  const node = Object.hasOwn(doc.nodes, nodeId) ? doc.nodes[nodeId] : undefined
  if (!node) return null
  if (isEffectivelyLocked(doc, nodeId)) return null
  const pageId = findNodePageId(editor, nodeId)
  if (!pageId || isProtectedPage(doc, pageId)) return null
  const current = stateForDocument(doc.id)
  if (current.items.length >= MAX_ANNOTATION_QUEUE_ITEMS) return null
  const anchor = position && Number.isFinite(position.x) && Number.isFinite(position.y)
    ? position
    : annotationLocalAnchor(node.width, node.height)
  const item: AiAnnotation = {
    id: `ai-ann-${crypto.randomUUID()}`,
    pageId,
    nodeId,
    nodeName: node.name || node.kind,
    position: { x: anchor.x, y: anchor.y },
    note: note.slice(0, MAX_ANNOTATION_NOTE_LENGTH),
    createdAt: Date.now(),
  }
  state = { open: true, docId: doc.id, items: [...current.items, item], activeId: item.id }
  emit()
  return item
}

export function addAnnotationsForSelection(editor: Editor): { added: number; skipped: number } {
  if (aiWriteBlocked(editor)) return { added: 0, skipped: editor.state.selection.length }
  const doc = editor.state.doc
  const current = stateForDocument(doc.id)
  let room = Math.max(0, MAX_ANNOTATION_QUEUE_ITEMS - current.items.length)
  if (room === 0) return { added: 0, skipped: editor.state.selection.length }
  const seen = new Set<string>()
  const items = [...current.items]
  let added = 0
  let skipped = 0
  let firstId: string | null = null
  for (const id of editor.state.selection) {
    if (seen.has(id)) continue
    seen.add(id)
    const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
    if (!node) continue
    if (isEffectivelyLocked(doc, id)) { skipped += 1; continue }
    const pageId = findNodePageId(editor, id)
    if (!pageId || isProtectedPage(doc, pageId)) { skipped += 1; continue }
    if (room === 0) { skipped += 1; continue }
    const item: AiAnnotation = {
      id: `ai-ann-${crypto.randomUUID()}`,
      pageId,
      nodeId: id,
      nodeName: node.name || node.kind,
      position: annotationLocalAnchor(node.width, node.height),
      note: '',
      createdAt: Date.now(),
    }
    items.push(item)
    if (!firstId) firstId = item.id
    added += 1
    room -= 1
  }
  if (added > 0) {
    state = { open: true, docId: doc.id, items, activeId: firstId }
    emit()
  }
  return { added, skipped }
}

export function updateAnnotation(id: string, patch: Partial<Pick<AiAnnotation, 'note' | 'pageId' | 'nodeId' | 'nodeName' | 'position'>>) {
  if (!state.items.some(item => item.id === id)) return
  if (patch.note !== undefined && typeof patch.note !== 'string') return
  if (patch.pageId !== undefined && typeof patch.pageId !== 'string') return
  if (patch.nodeId !== undefined && typeof patch.nodeId !== 'string') return
  if (patch.nodeName !== undefined && typeof patch.nodeName !== 'string') return
  let nextPosition: Point | undefined
  if (patch.position !== undefined) {
    if (
      !patch.position ||
      typeof patch.position.x !== 'number' || !Number.isFinite(patch.position.x) ||
      typeof patch.position.y !== 'number' || !Number.isFinite(patch.position.y)
    ) {
      return
    }
    nextPosition = { x: patch.position.x, y: patch.position.y }
  }
  state = {
    ...state,
    items: state.items.map(item => {
      if (item.id !== id) return item
      const note = patch.note !== undefined ? patch.note.slice(0, MAX_ANNOTATION_NOTE_LENGTH) : item.note
      return {
        ...item,
        ...(patch.pageId !== undefined ? { pageId: patch.pageId } : {}),
        ...(patch.nodeId !== undefined ? { nodeId: patch.nodeId } : {}),
        ...(patch.nodeName !== undefined ? { nodeName: patch.nodeName } : {}),
        ...(nextPosition !== undefined ? { position: nextPosition } : {}),
        note,
      }
    }),
  }
  emit()
}

export function removeAnnotation(id: string) {
  if (!state.items.some(item => item.id === id)) return
  state = {
    ...state,
    items: state.items.filter(item => item.id !== id),
    activeId: state.activeId === id ? null : state.activeId,
  }
  emit()
}

export function clearAnnotationQueue() {
  if (state.items.length === 0 && state.activeId === null) return
  state = { ...state, items: [], activeId: null }
  emit()
}

function resolvedPageId(editor: Editor, item: AiAnnotation): string {
  return editor.state.doc.nodes[item.nodeId]
    ? findNodePageId(editor, item.nodeId) ?? item.pageId
    : item.pageId
}

export function annotationWorldPoint(editor: Editor, item: AiAnnotation): Point | null {
  const doc = editor.state.doc
  if (!Object.hasOwn(doc.nodes, item.nodeId)) return null
  if (!Number.isFinite(item.position.x) || !Number.isFinite(item.position.y)) return null
  const world = apply(worldMatrix(doc, item.nodeId), item.position)
  return Number.isFinite(world.x) && Number.isFinite(world.y) ? world : null
}

export function anchorFromWorldPoint(editor: Editor, nodeId: string, world: Point): Point | null {
  const doc = editor.state.doc
  if (!doc.nodes[nodeId]) return null
  if (!Number.isFinite(world.x) || !Number.isFinite(world.y)) return null
  const inv = tryInverse(worldMatrix(doc, nodeId))
  if (!inv) return null
  const local = apply(inv, world)
  return Number.isFinite(local.x) && Number.isFinite(local.y) ? local : null
}

export function locateAnnotation(editor: Editor, item: AiAnnotation): boolean {
  if (editor.state.busy || editor.interactionActive) return false
  const doc = editor.state.doc
  if (!Object.hasOwn(doc.nodes, item.nodeId)) return false
  const pageId = findNodePageId(editor, item.nodeId)
  if (!pageId || isProtectedPage(doc, pageId)) return false
  if (doc.pages.some(page => page.id === pageId) && editor.state.page !== pageId) editor.switchPage(pageId)
  editor.select([item.nodeId])
  editor.requestReveal([item.nodeId])
  setActiveAnnotation(item.id)
  return true
}

export function annotationQueueIssues(editor: Editor, items: readonly AiAnnotation[], locale: InterfaceLocale | string): string[] {
  const copy = annotationQueueCopy(locale)
  if (items.length === 0) return [copy.empty]
  const doc = editor.state.doc
  const issues: string[] = []
  if (items.some(item => !item.note.trim())) issues.push(copy.needNotes)
  if (items.some(item => !Object.hasOwn(doc.nodes, item.nodeId))) issues.push(copy.missingLayers)
  if (items.some(item => isProtectedPage(doc, resolvedPageId(editor, item)))) issues.push(copy.readOnlyBlocked)
  if (items.some(item => Object.hasOwn(doc.nodes, item.nodeId) && isEffectivelyLocked(doc, item.nodeId))) {
    issues.push(copy.lockedLayers)
  }
  return issues
}

export function annotationQueuePrompt(editor: Editor, items: readonly AiAnnotation[], locale: InterfaceLocale | string): string {
  const doc = editor.state.doc
  const copy = annotationQueueCopy(locale)
  const valid = items.filter(item => Object.hasOwn(doc.nodes, item.nodeId))
  if (valid.length === 0) return ''
  const pageName = (pageId: string) => doc.pages.find(page => page.id === pageId)?.name || pageId
  const lines: string[] = [copy.promptHeader(valid.length)]
  valid.forEach((item, index) => {
    const node = doc.nodes[item.nodeId]
    const pageId = resolvedPageId(editor, item)
    const name = node?.name || item.nodeName || item.nodeId
    const ref = formatLayerRef(name, item.nodeId)
    lines.push(copy.promptItem(index + 1, pageName(pageId), ref, item.note.trim()))
  })
  lines.push(copy.promptFooter)
  return lines.join('\n')
}

export function sendAnnotationQueue(editor: Editor, locale: InterfaceLocale | string): AnnotationQueueSendResult {
  const copy = annotationQueueCopy(locale)
  if (editor.readOnly || aiWriteBlocked(editor)) {
    return { sent: false, reason: editor.readOnlyMessage || copy.readOnlyBlocked }
  }
  const current = stateForDocument(editor.state.doc.id)
  if (current.items.length === 0) return { sent: false, reason: copy.empty }
  if (editor.state.busy || editor.interactionActive) {
    return { sent: false, reason: copy.pendingEdit }
  }
  const issues = annotationQueueIssues(editor, current.items, locale)
  if (issues.length > 0) return { sent: false, reason: issues[0] }
  if (!commitPendingEdits(editor)) return { sent: false, reason: copy.pendingEdit }
  if (editor.readOnly || aiWriteBlocked(editor)) {
    return { sent: false, reason: editor.readOnlyMessage || copy.readOnly }
  }
  if (editor.state.busy || editor.interactionActive) {
    return { sent: false, reason: copy.pendingEdit }
  }
  const postCommitIssues = annotationQueueIssues(editor, current.items, locale)
  if (postCommitIssues.length > 0) return { sent: false, reason: postCommitIssues[0] }
  const prompt = annotationQueuePrompt(editor, current.items, locale)
  const selection = [...new Set(current.items.map(item => item.nodeId))]
  const detail: AgentTargetDetail = {
    pageId: editor.state.page,
    prompt,
    send: true,
    selection,
  }
  requestAgentTarget(detail)
  openAgentDock(detail)
  state = { open: false, docId: editor.state.doc.id, items: [], activeId: null }
  emit()
  return { sent: true }
}

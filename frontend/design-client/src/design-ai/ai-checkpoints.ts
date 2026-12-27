/**
 * Per-turn AI conversation version checkpoints (#5868).
 *
 * Every AI turn that writes to the canvas records a lightweight local
 * checkpoint linked to the conversation row, document and session. The
 * checkpoint keeps property diffs, a geometry/color thumbnail preview and a
 * bounded document snapshot so any historical AI iteration can be restored in
 * one click. Favorites are persisted locally; nothing leaves this machine.
 */
import type { Editor } from '../engine'
import { isProtectedPage } from '../fig-document'
import { figmaDevMode } from '../figma-dev-mode'
import { interfacePreference, type InterfaceLocale } from '../interface-preference'
import { isEffectivelyLocked } from '../layer-lock'
import { validateDocument, type DesignDocument } from '../model'
import { commitPendingEdits } from '../pending-edits'
import {
  findNodePageId,
  revertDesignChanges,
  type DesignChangeItem,
  type LayerSnapshot,
} from './design-changes'

type CheckpointCopy = {
  wrongDocument: string
  readOnly: string
  devMode: string
  protectedPage: string
  protectedPageModified: string
  pendingEdit: string
  invalidSnapshot: string
  restoreTitle: string
  restoreFailed: string
  noSnapshot: string
  cannotAdopt: string
  storageFailed: string
}

const CHECKPOINT_COPY: Readonly<Record<InterfaceLocale, CheckpointCopy>> = {
  'zh-CN': {
    wrongDocument: '检查点不属于当前文档',
    readOnly: '当前文档处于只读模式，无法回滚检查点',
    devMode: '开发模式只能查看，不能回滚检查点',
    protectedPage: '当前页面为受保护的外部组件库或内部页，无法回滚检查点',
    protectedPageModified: '检查点回滚会修改或删除受保护的外部组件库或内部页，已阻止回滚',
    pendingEdit: '请先完成当前输入或操作再回滚',
    invalidSnapshot: '检查点快照数据无效，无法安全回滚',
    restoreTitle: '回滚 AI 检查点',
    restoreFailed: '当前编辑无法安全回滚，请先完成编辑后重试',
    noSnapshot: '该检查点没有可用快照，无法回滚',
    cannotAdopt: '请先完成当前输入或操作，再回滚 AI 检查点；当前修改已保留',
    storageFailed: '无法保存 AI 检查点到本地存储，当前存储空间不足或不可用',
  },
  en: {
    wrongDocument: 'This checkpoint does not belong to the current document.',
    readOnly: 'The current document is read-only; checkpoints cannot be restored.',
    devMode: 'Dev Mode is view-only; checkpoints cannot be restored.',
    protectedPage: 'This page is a protected external library or internal page; checkpoints cannot be restored.',
    protectedPageModified: 'Restoring this checkpoint would modify or remove a protected external library or internal page.',
    pendingEdit: 'Finish the current input or edit before restoring a checkpoint.',
    invalidSnapshot: 'The checkpoint snapshot is invalid and cannot be safely restored.',
    restoreTitle: 'Restore AI checkpoint',
    restoreFailed: 'Could not safely restore this checkpoint; finish active edits and try again.',
    noSnapshot: 'This checkpoint has no usable snapshot and cannot be restored.',
    cannotAdopt: 'Finish the current input or edit before restoring an AI checkpoint; current edits were kept.',
    storageFailed: 'Could not persist the AI checkpoint to local storage (quota exceeded or storage unavailable).',
  },
}

function resolveCheckpointLocale(locale?: InterfaceLocale | string): InterfaceLocale {
  const raw = locale ?? interfacePreference.getSnapshot().locale
  return typeof raw === 'string' && /^en(?:[-_]|$)/i.test(raw.trim()) ? 'en' : 'zh-CN'
}

function checkpointCopy(locale?: InterfaceLocale | string): CheckpointCopy {
  return CHECKPOINT_COPY[resolveCheckpointLocale(locale)]
}

function collectPageNodeIds(doc: DesignDocument, pageChildren: readonly string[]): string[] {
  const out: string[] = []
  const visited = new Set<string>()
  const stack = [...pageChildren].reverse()
  while (stack.length > 0) {
    const id = stack.pop()
    if (!id || visited.has(id) || !Object.hasOwn(doc.nodes, id)) continue
    visited.add(id)
    out.push(id)
    const node = doc.nodes[id]
    for (let i = node.children.length - 1; i >= 0; i -= 1) stack.push(node.children[i])
  }
  return out
}

function protectedPagesDiffer(currentDoc: DesignDocument, targetDoc: DesignDocument): boolean {
  const currentProtected = currentDoc.pages.filter(page => isProtectedPage(currentDoc, page.id))
  const targetProtected = targetDoc.pages.filter(page => isProtectedPage(targetDoc, page.id))
  if (currentProtected.length === 0 && targetProtected.length === 0) return false
  if (currentProtected.length !== targetProtected.length) return true
  const targetById = new Map(targetProtected.map(page => [page.id, page]))
  for (const currentPage of currentProtected) {
    const targetPage = targetById.get(currentPage.id)
    if (!targetPage) return true
    if (JSON.stringify(currentPage) !== JSON.stringify(targetPage)) return true
    const currentNodeIds = collectPageNodeIds(currentDoc, currentPage.children)
    const targetNodeIds = collectPageNodeIds(targetDoc, targetPage.children)
    if (currentNodeIds.length !== targetNodeIds.length) return true
    for (let i = 0; i < currentNodeIds.length; i += 1) {
      const nodeId = currentNodeIds[i]
      if (nodeId !== targetNodeIds[i]) return true
      if (JSON.stringify(currentDoc.nodes[nodeId]) !== JSON.stringify(targetDoc.nodes[nodeId])) return true
    }
  }
  return false
}

export const AI_CHECKPOINTS_KEY = 'futureox.design-agent.checkpoints.v1'
export const AI_CHECKPOINTS_CHANGED = 'futureox-design-ai-checkpoints-changed'
export const MAX_AI_CHECKPOINTS = 60
export const MAX_AI_CHECKPOINTS_PER_DOCUMENT = 30
export const MAX_AI_CHECKPOINT_SNAPSHOT_CHARS = 1_500_000

export type AiCheckpointChangeKind = 'added' | 'modified' | 'deleted'

export type AiCheckpointSummary = {
  added: number
  modified: number
  deleted: number
  total: number
}

export type AiCheckpointPreviewShape = {
  nodeId: string
  name: string
  nodeKind: string
  changeType: AiCheckpointChangeKind
  x: number
  y: number
  width: number
  height: number
  fill: string
}

export type AiCheckpoint = {
  id: string
  documentId: string
  sessionId: string
  turnId: string
  prompt: string
  toolName?: string
  createdAt: number
  favorite: boolean
  summary: AiCheckpointSummary
  changes: DesignChangeItem[]
  preview: AiCheckpointPreviewShape[]
  /** Post-turn document snapshot used for exact rollback across arbitrary edits. */
  snapshot?: DesignDocument
  /** True when the snapshot exceeded the local size budget; rollback then uses
   * the atomic per-layer revert fallback and fails closed if it cannot apply. */
  snapshotOmitted?: boolean
  restoredAt?: number
}

export type AiCheckpointRecordInput = {
  documentId: string
  sessionId: string
  turnId: string
  prompt: string
  toolName?: string
  before: Map<string, LayerSnapshot>
  after?: Map<string, LayerSnapshot>
  changes: readonly DesignChangeItem[]
  snapshot?: DesignDocument
  createdAt?: number
}

export type AiCheckpointRestoreResult = {
  ok: boolean
  error?: string
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function summarizeChanges(changes: readonly DesignChangeItem[]): AiCheckpointSummary {
  let added = 0
  let modified = 0
  let deleted = 0
  for (const change of changes) {
    if (change.changeType === 'added') added += 1
    else if (change.changeType === 'modified') modified += 1
    else if (change.changeType === 'deleted') deleted += 1
  }
  return { added, modified, deleted, total: added + modified + deleted }
}

function previewShapes(
  before: Map<string, LayerSnapshot> | undefined,
  after: Map<string, LayerSnapshot> | undefined,
  changes: readonly DesignChangeItem[],
): AiCheckpointPreviewShape[] {
  const shapes: AiCheckpointPreviewShape[] = []
  for (const change of changes.slice(0, 24)) {
    const layer = change.changeType === 'deleted'
      ? before?.get(change.nodeId)
      : (after?.get(change.nodeId) ?? before?.get(change.nodeId))
    if (layer) {
      shapes.push({
        nodeId: change.nodeId,
        name: layer.name,
        nodeKind: layer.kind,
        changeType: change.changeType,
        x: layer.x,
        y: layer.y,
        width: layer.width,
        height: layer.height,
        fill: layer.fill || '',
      })
    } else {
      shapes.push({
        nodeId: change.nodeId,
        name: change.name,
        nodeKind: change.nodeKind,
        changeType: change.changeType,
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        fill: '',
      })
    }
  }
  return shapes
}

function cloneChangeForStorage(item: DesignChangeItem, keepBeforeNode: boolean): DesignChangeItem {
  const stored: DesignChangeItem = {
    id: item.id,
    nodeId: item.nodeId,
    name: item.name,
    nodeKind: item.nodeKind,
    changeType: item.changeType,
    timestamp: item.timestamp,
    props: item.props.map(prop => ({ ...prop })),
    ...(item.toolName ? { toolName: item.toolName } : {}),
    ...(item.pageId ? { pageId: item.pageId } : {}),
    ...(item.parentId ? { parentId: item.parentId } : {}),
    ...(item.childIndex !== undefined ? { childIndex: item.childIndex } : {}),
    ...(item.beforeInteractionsJson !== undefined ? { beforeInteractionsJson: item.beforeInteractionsJson } : {}),
    ...(item.originalLocations ? { originalLocations: cloneJson(item.originalLocations) } : {}),
    ...(item.reverted ? { reverted: true } : {}),
  }
  if (keepBeforeNode && item.beforeNode) stored.beforeNode = cloneJson(item.beforeNode)
  return stored
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isValidChangeKind(value: unknown): value is AiCheckpointChangeKind {
  return value === 'added' || value === 'modified' || value === 'deleted'
}

function isStoredChange(value: unknown): value is DesignChangeItem {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' &&
    typeof value.nodeId === 'string' &&
    typeof value.name === 'string' &&
    typeof value.nodeKind === 'string' &&
    isValidChangeKind(value.changeType) &&
    Array.isArray(value.props)
}

function normalizeCheckpoint(raw: unknown): AiCheckpoint | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || typeof raw.documentId !== 'string' || typeof raw.sessionId !== 'string') return null
  if (typeof raw.turnId !== 'string' || typeof raw.prompt !== 'string') return null
  if (!Array.isArray(raw.changes) || !raw.changes.every(isStoredChange)) return null
  const changes = raw.changes.map(item => cloneChangeForStorage(item, Boolean(item.beforeNode)))
  const preview: AiCheckpointPreviewShape[] = Array.isArray(raw.preview)
    ? raw.preview.filter((shape): shape is AiCheckpointPreviewShape => isRecord(shape) &&
      typeof shape.nodeId === 'string' && isValidChangeKind(shape.changeType) &&
      typeof shape.x === 'number' && Number.isFinite(shape.x) &&
      typeof shape.y === 'number' && Number.isFinite(shape.y) &&
      typeof shape.width === 'number' && Number.isFinite(shape.width) &&
      typeof shape.height === 'number' && Number.isFinite(shape.height))
    : []
  const snapshot = isRecord(raw.snapshot) && Array.isArray(raw.snapshot.pages) && isRecord(raw.snapshot.nodes)
    ? raw.snapshot as unknown as DesignDocument
    : undefined
  return {
    id: raw.id,
    documentId: raw.documentId,
    sessionId: raw.sessionId,
    turnId: raw.turnId,
    prompt: raw.prompt,
    ...(typeof raw.toolName === 'string' ? { toolName: raw.toolName } : {}),
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    favorite: raw.favorite === true,
    summary: summarizeChanges(changes),
    changes,
    preview,
    ...(snapshot ? { snapshot } : {}),
    ...(raw.snapshotOmitted === true ? { snapshotOmitted: true } : {}),
    ...(typeof raw.restoredAt === 'number' ? { restoredAt: raw.restoredAt } : {}),
  }
}

function readStoredCheckpoints(): AiCheckpoint[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage?.getItem(AI_CHECKPOINTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: AiCheckpoint[] = []
    for (const entry of parsed) {
      const normalized = normalizeCheckpoint(entry)
      if (normalized) out.push(normalized)
    }
    return out
  } catch (error) {
    void error
    return []
  }
}

function writeStoredCheckpoints(list: AiCheckpoint[]): boolean {
  if (typeof window === 'undefined') return false
  try {
    window.localStorage?.setItem(AI_CHECKPOINTS_KEY, JSON.stringify(list))
    return true
  } catch (error) {
    void error
    return false
  }
}

function notifyChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(AI_CHECKPOINTS_CHANGED))
}

export function subscribeAiCheckpoints(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onLocal = () => listener()
  const onStorage = (event: StorageEvent) => {
    if (event.key === AI_CHECKPOINTS_KEY) listener()
  }
  window.addEventListener(AI_CHECKPOINTS_CHANGED, onLocal)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(AI_CHECKPOINTS_CHANGED, onLocal)
    window.removeEventListener('storage', onStorage)
  }
}

/** Newest-first checkpoints for one document, or all documents when omitted. */
export function listAiCheckpoints(documentId?: string): AiCheckpoint[] {
  const all = readStoredCheckpoints()
  const filtered = documentId ? all.filter(item => item.documentId === documentId) : all
  return filtered.sort((a, b) => b.createdAt - a.createdAt)
}

export function getAiCheckpoint(id: string): AiCheckpoint | undefined {
  return readStoredCheckpoints().find(item => item.id === id)
}

export function createAiCheckpoint(input: AiCheckpointRecordInput): AiCheckpoint {
  const changes = input.changes.map(item => cloneChangeForStorage(item, false))
  const snapshot = input.snapshot && JSON.stringify(input.snapshot).length <= MAX_AI_CHECKPOINT_SNAPSHOT_CHARS
    ? cloneJson(input.snapshot)
    : undefined
  const storedChanges = snapshot
    ? input.changes.map(item => cloneChangeForStorage(item, false))
    : input.changes.map(item => cloneChangeForStorage(item, true))
  const createdAt = input.createdAt ?? Date.now()
  return {
    id: `chk-${crypto.randomUUID()}`,
    documentId: input.documentId,
    sessionId: input.sessionId,
    turnId: input.turnId,
    prompt: input.prompt.trim().slice(0, 4000),
    ...(input.toolName ? { toolName: input.toolName } : {}),
    createdAt,
    favorite: false,
    summary: summarizeChanges(storedChanges.length ? storedChanges : changes),
    changes: storedChanges,
    preview: previewShapes(input.before, input.after, input.changes),
    ...(snapshot ? { snapshot } : { snapshotOmitted: true }),
  }
}

export function recordAiTurnCheckpoint(input: AiCheckpointRecordInput): AiCheckpoint {
  const checkpoint = createAiCheckpoint(input)
  const existing = readStoredCheckpoints().filter(item => item.id !== checkpoint.id)
  const sameDocument = [checkpoint, ...existing.filter(item => item.documentId === checkpoint.documentId)]
  const keepIds = new Set<string>()
  let autoKept = 0
  for (const item of sameDocument) {
    if (item.favorite || autoKept < MAX_AI_CHECKPOINTS_PER_DOCUMENT) {
      keepIds.add(item.id)
      if (!item.favorite) autoKept += 1
    }
  }
  let merged = [checkpoint, ...existing].filter(item =>
    item.documentId !== checkpoint.documentId || keepIds.has(item.id))
  if (merged.length > MAX_AI_CHECKPOINTS) {
    // Always retain the newly recorded turn checkpoint; evict oldest non-favorites
    // first, and only evict the oldest favorite if favorites alone fill the cap.
    const others = merged.filter(item => item.id !== checkpoint.id)
    const favorites = others
      .filter(item => item.favorite)
      .sort((a, b) => b.createdAt - a.createdAt)
    const rest = others
      .filter(item => !item.favorite)
      .sort((a, b) => b.createdAt - a.createdAt)
    merged = [checkpoint, ...favorites, ...rest].slice(0, MAX_AI_CHECKPOINTS)
  }
  if (!writeStoredCheckpoints(merged)) {
    throw new Error(checkpointCopy().storageFailed)
  }
  notifyChanged()
  return checkpoint
}

export function setAiCheckpointFavorite(id: string, favorite: boolean): AiCheckpoint | undefined {
  const all = readStoredCheckpoints()
  let updated: AiCheckpoint | undefined
  const next = all.map(item => {
    if (item.id !== id) return item
    updated = { ...item, favorite }
    return updated
  })
  if (!updated) return undefined
  if (!writeStoredCheckpoints(next)) {
    throw new Error(checkpointCopy().storageFailed)
  }
  notifyChanged()
  return updated
}

export function clearAiCheckpoints(documentId?: string): number {
  const all = readStoredCheckpoints()
  const next = documentId ? all.filter(item => item.documentId !== documentId) : []
  if (next.length === all.length) return 0
  if (!writeStoredCheckpoints(next)) {
    throw new Error(checkpointCopy().storageFailed)
  }
  notifyChanged()
  return all.length - next.length
}

function canAtomicallyRevertChanges(editor: Editor, pendingChanges: readonly DesignChangeItem[]): boolean {
  if (!pendingChanges.length) return false
  const doc = editor.state.doc
  const parents = editor.parentMap(doc)
  const preserveIds = new Set(pendingChanges.filter(item => item.changeType !== 'added').map(item => item.nodeId))
  const hasLockedAddedDescendant = (item: DesignChangeItem): boolean => {
    const seen = new Set<string>([item.nodeId])
    const stack = [...(doc.nodes[item.nodeId]?.children ?? [])]
    while (stack.length > 0) {
      const id = stack.pop()
      if (!id || seen.has(id)) continue
      seen.add(id)
      const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined
      if (!node) continue
      if (!preserveIds.has(id) && !item.originalLocations?.[id] && node.locked) return true
      for (const childId of node.children) stack.push(childId)
    }
    return false
  }
  for (const item of pendingChanges) {
    if (item.changeType === 'modified') {
      if (!item.beforeNode || !Object.hasOwn(doc.nodes, item.nodeId)) return false
      if (isEffectivelyLocked(doc, item.nodeId, parents)) return false
      if (item.parentId && Object.hasOwn(doc.nodes, item.parentId) && isEffectivelyLocked(doc, item.parentId, parents)) return false
    } else if (item.changeType === 'added') {
      if (!Object.hasOwn(doc.nodes, item.nodeId)) return false
      if (isEffectivelyLocked(doc, item.nodeId, parents) || hasLockedAddedDescendant(item)) return false
    } else if (item.changeType === 'deleted') {
      if (!item.beforeNode || Object.hasOwn(doc.nodes, item.nodeId)) return false
      if (item.parentId && Object.hasOwn(doc.nodes, item.parentId) && isEffectivelyLocked(doc, item.parentId, parents)) return false
    } else {
      return false
    }
  }
  return true
}

/**
 * One-click rollback to a historical AI iteration. Prefers the exact post-turn
 * snapshot applied as a single undoable transaction (preserving prior undo
 * history and respecting all read-only restrictions); falls back to the atomic
 * per-layer revert only when no snapshot was retained.
 */
export function restoreAiCheckpoint(editor: Editor, checkpoint: AiCheckpoint, locale?: InterfaceLocale | string): AiCheckpointRestoreResult {
  const copy = checkpointCopy(locale)
  if (checkpoint.documentId !== editor.state.doc.id) {
    return { ok: false, error: copy.wrongDocument }
  }
  if (editor.readOnly) {
    return { ok: false, error: editor.readOnlyMessage || copy.readOnly }
  }
  if (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode()) {
    return { ok: false, error: copy.devMode }
  }
  if (isProtectedPage(editor.state.doc, editor.state.page)) {
    return { ok: false, error: copy.protectedPage }
  }
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) {
    return { ok: false, error: copy.pendingEdit }
  }
  let ok = false
  if (checkpoint.snapshot) {
    let target: DesignDocument
    try {
      target = validateDocument(cloneJson(checkpoint.snapshot))
    } catch {
      return { ok: false, error: copy.invalidSnapshot }
    }
    if (target.id !== editor.state.doc.id) {
      return { ok: false, error: copy.wrongDocument }
    }
    if (protectedPagesDiffer(editor.state.doc, target)) {
      return { ok: false, error: copy.protectedPageModified }
    }
    if (!target.pages.some(page => page.id === editor.state.page) && !target.pages.some(page => !isProtectedPage(target, page.id))) {
      return { ok: false, error: copy.protectedPage }
    }
    const nextSelection = editor.state.selection.filter(id => Object.hasOwn(target.nodes, id))
    const result = editor.change(copy.restoreTitle, draft => {
      const record = draft as unknown as Record<string, unknown>
      for (const key of Object.keys(record)) {
        if (!(key in target)) delete record[key]
      }
      Object.assign(record, target)
    }, nextSelection)
    ok = result.status === 'committed' || result.status === 'unchanged'
    if (!ok) return { ok: false, error: (result.status === 'rejected' && result.message) || copy.restoreFailed }
    if (!editor.state.doc.pages.some(page => page.id === editor.state.page)) {
      const fallbackPage = editor.state.doc.pages.find(page => !isProtectedPage(editor.state.doc, page.id))
      if (fallbackPage) editor.set({ page: fallbackPage.id })
    }
  } else {
    const pendingChanges = checkpoint.changes.filter(item => !item.reverted)
    if (!pendingChanges.length) {
      return { ok: false, error: copy.noSnapshot }
    }
    const touchesProtected = pendingChanges.some(item => {
      const pageId = (Object.hasOwn(editor.state.doc.nodes, item.nodeId) ? findNodePageId(editor, item.nodeId) : undefined) ?? item.pageId
      return Boolean(pageId && isProtectedPage(editor.state.doc, pageId))
    })
    if (touchesProtected) {
      return { ok: false, error: copy.protectedPageModified }
    }
    if (!canAtomicallyRevertChanges(editor, pendingChanges)) {
      return { ok: false, error: copy.restoreFailed }
    }
    const ids = revertDesignChanges(editor, pendingChanges)
    ok = ids.length === pendingChanges.length
    if (!ok) return { ok: false, error: copy.restoreFailed }
  }
  const all = readStoredCheckpoints()
  const next = all.map(item => item.id === checkpoint.id ? { ...item, restoredAt: Date.now() } : item)
  if (writeStoredCheckpoints(next)) notifyChanged()
  return { ok: true }
}

/** Host/app entry used by the document history dialog to roll back an AI
 * checkpoint while preserving unsaved-input guards and closing the dialog. */
export function rollbackAiCheckpointDocument(
  editor: Editor,
  checkpoint: AiCheckpoint,
  canAdopt: boolean,
  onRestored?: () => void,
  locale?: InterfaceLocale | string,
): AiCheckpointRestoreResult {
  if (!canAdopt) return { ok: false, error: checkpointCopy(locale).cannotAdopt }
  const outcome = restoreAiCheckpoint(editor, checkpoint, locale)
  if (outcome.ok) onRestored?.()
  return outcome
}

/** Deep clone helper shared with store consumers that need serializable snapshots. */
export function cloneCheckpointDocument(document: DesignDocument): DesignDocument {
  return cloneJson(document)
}

/** Links a recorded checkpoint to the last assistant message row of a turn. */
export function attachCheckpointToRows<T extends { role: string; checkpointId?: string }>(rows: T[], checkpointId?: string): T[] {
  if (!checkpointId) return rows
  let index = -1
  for (let cursor = rows.length - 1; cursor >= 0; cursor -= 1) {
    if (rows[cursor]?.role === 'agent') { index = cursor; break }
  }
  if (index < 0) return rows
  return rows.map((row, cursor) => cursor === index ? { ...row, checkpointId } : row)
}

/** Lightweight bounding box for the SVG thumbnail; never mutates the shapes. */
export function checkpointPreviewBounds(shapes: readonly AiCheckpointPreviewShape[]): {
  minX: number
  minY: number
  width: number
  height: number
} {
  if (!shapes.length) return { minX: 0, minY: 0, width: 1, height: 1 }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  let found = false
  for (const shape of shapes) {
    if (!Number.isFinite(shape.x) || !Number.isFinite(shape.y)) continue
    const w = Number.isFinite(shape.width) ? Math.max(1, shape.width) : 1
    const h = Number.isFinite(shape.height) ? Math.max(1, shape.height) : 1
    const right = shape.x + w
    const bottom = shape.y + h
    minX = Math.min(minX, shape.x)
    minY = Math.min(minY, shape.y)
    maxX = Math.max(maxX, Number.isFinite(right) ? right : Number.MAX_VALUE)
    maxY = Math.max(maxY, Number.isFinite(bottom) ? bottom : Number.MAX_VALUE)
    found = true
  }
  if (!found) return { minX: 0, minY: 0, width: 1, height: 1 }
  const rawWidth = maxX - minX
  const rawHeight = maxY - minY
  return {
    minX,
    minY,
    width: Number.isFinite(rawWidth) ? Math.max(1, rawWidth) : Number.MAX_VALUE,
    height: Number.isFinite(rawHeight) ? Math.max(1, rawHeight) : Number.MAX_VALUE,
  }
}

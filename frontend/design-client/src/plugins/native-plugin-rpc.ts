import type { CommittedEditReceipt, Editor } from '../engine'
import { protectedPageIds } from '../fig-document'
import { node, type DesignDocument, type DesignNode, type Kind, type Paint } from '../model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from '../protected-node'
import { isWellFormedText } from '../shared/text'

const READ_LIMIT = 500
const MAX_TITLE = 200
const MAX_TEXT = 10_000

function nativeRpcError(code: string, message: string) {
  return Object.assign(new Error(message), { code })
}

function buildParentMap(document: DesignDocument) {
  const parents = new Map<string, string>()
  for (const page of document.pages) {
    for (const id of page.children) {
      if (document.nodes[id] && !parents.has(id)) parents.set(id, page.id)
    }
  }
  for (const parent of Object.values(document.nodes)) {
    for (const id of parent.children) {
      if (document.nodes[id] && !parents.has(id)) parents.set(id, parent.id)
    }
  }
  return parents
}

function isLockedLayer(document: DesignDocument, parents: Map<string, string>, id: string) {
  const visited = new Set<string>()
  let current: string | undefined = id
  while (current && !visited.has(current)) {
    visited.add(current)
    const node = document.nodes[current]
    if (!node) return false
    if (node.locked === true) return true
    current = parents.get(current)
  }
  return false
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function finite(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Native plugin ${name} is invalid`)
  }
  return value
}

function paintView(paint: Paint) {
  return {
    id: paint.id, kind: paint.kind, color: paint.color, opacity: paint.opacity, visible: paint.visible,
    angle: paint.angle, fit: paint.fit, blend: paint.blend,
    stops: paint.stops?.map(stop => ({ offset: stop.offset, color: stop.color })),
    ...(paint.kind === 'image' ? { hasImage: Boolean(paint.image) } : {}),
  }
}

function nodeView(document: DesignDocument, id: string, parentId: string | null) {
  const node = document.nodes[id]
  if (!node) return null
  return {
    id: node.id,
    kind: node.kind,
    name: node.name,
    parentId,
    children: [...node.children],
    width: node.width,
    height: node.height,
    transform: [...node.transform],
    x: node.transform[4],
    y: node.transform[5],
    visible: node.visible,
    locked: node.locked,
    opacity: node.opacity,
    blend: node.blend,
    ...(node.kind === 'text' ? { text: node.text, fontSize: node.fontSize } : {}),
    fills: node.fills.map(paintView),
    strokes: node.strokes.map(stroke => ({
      id: stroke.id, width: stroke.width, align: stroke.align, cap: stroke.cap, join: stroke.join,
      visible: stroke.visible, dash: stroke.dash, paint: paintView(stroke.paint),
    })),
  }
}

export function readNativeDocument(editor: Editor, raw: unknown) {
  const params = raw === undefined || raw === null ? {} : raw
  if (!isRecord(params)) throw new Error('Native plugin document read parameters are invalid')
  const document = editor.authoredDocument
  const hiddenPages = protectedPageIds(document)
  const visiblePages = document.pages.filter(item => !hiddenPages.has(item.id))
  const explicitPage = params.pageId !== undefined
  const pageId = explicitPage ? params.pageId : editor.state.page
  if (typeof pageId !== 'string' || !pageId) throw new Error('Native plugin pageId is invalid')
  const page = explicitPage
    ? document.pages.find(item => item.id === pageId)
    : (document.pages.find(item => item.id === pageId && !hiddenPages.has(item.id)) ?? visiblePages[0])
  if (!page) {
    if (explicitPage) throw nativeRpcError('PAGE_NOT_FOUND', 'Native plugin page not found')
    if (document.pages.length > 0) throw nativeRpcError('PROTECTED_PAGE', 'Native plugin cannot read a protected or read-only page')
    throw new Error('Native plugin document has no page')
  }
  if (hiddenPages.has(page.id)) {
    throw nativeRpcError('PROTECTED_PAGE', 'Native plugin cannot read a protected or read-only page')
  }
  const limit = params.limit === undefined ? 200 : finite(params.limit, 'limit', 1, READ_LIMIT)
  const requested = params.nodeIds
  if (requested !== undefined && (!Array.isArray(requested) || requested.length > 100 ||
      requested.some(id => typeof id !== 'string' || !id || id.length > 80))) {
    throw new Error('Native plugin nodeIds are invalid')
  }
  const parents = buildParentMap(document)
  const scope = createProtectedNodeScope(document, parents)
  const nodes: ReturnType<typeof nodeView>[] = []
  let truncated = false
  if (Array.isArray(requested)) {
    for (const id of requested) {
      if (nodes.length >= limit) { truncated = true; break }
      if (protectedNodeReason(document, id, scope) !== null) continue
      const entry = nodeView(document, id, null)
      if (entry) nodes.push(entry)
    }
  } else {
    const queue: { id: string; parentId: string | null }[] = page.children.map(id => ({ id, parentId: null }))
    for (let index = 0; index < queue.length; index++) {
      if (nodes.length >= limit) { truncated = true; break }
      const item = queue[index]
      if (protectedNodeReason(document, item.id, scope) !== null) continue
      const entry = nodeView(document, item.id, item.parentId)
      if (!entry) continue
      nodes.push(entry)
      for (const childId of document.nodes[item.id]?.children ?? []) queue.push({ id: childId, parentId: item.id })
    }
  }
  return {
    id: document.id,
    name: document.name,
    pageId: page.id,
    pages: visiblePages.map(item => ({ id: item.id, name: item.name, childIds: [...item.children] })),
    selection: editor.state.selection.filter(id => protectedNodeReason(document, id, scope) === null),
    nodes,
    truncated,
  }
}

const CREATE_KINDS = new Set<Kind>(['rectangle', 'ellipse', 'frame', 'text'])
const UPDATE_KEYS = new Set(['name', 'text', 'visible', 'locked', 'opacity', 'width', 'height', 'x', 'y'])

type PlannedUpdate = { type: 'update'; id: string; changes: Record<string, unknown> }
type PlannedCreate = { type: 'create'; node: DesignNode; parentId: string | null }
type PlannedOperation = PlannedUpdate | PlannedCreate

function sanitizeChanges(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) throw new Error('Native plugin node changes are invalid')
  const keys = Object.keys(raw)
  if (!keys.length || keys.some(key => !UPDATE_KEYS.has(key))) throw new Error('Native plugin node changes are invalid')
  const changes: Record<string, unknown> = {}
  if (Object.hasOwn(raw, 'name')) {
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > MAX_TITLE || /[\u0000-\u001f\u007f]/.test(raw.name) || !isWellFormedText(raw.name)) {
      throw new Error('Native plugin node name is invalid')
    }
    changes.name = raw.name
  }
  if (Object.hasOwn(raw, 'text')) {
    if (typeof raw.text !== 'string' || raw.text.length > MAX_TEXT || !isWellFormedText(raw.text)) throw new Error('Native plugin node text is invalid')
    changes.text = raw.text
  }
  for (const key of ['visible', 'locked']) {
    if (Object.hasOwn(raw, key)) {
      if (typeof raw[key] !== 'boolean') throw new Error(`Native plugin node ${key} is invalid`)
      changes[key] = raw[key]
    }
  }
  if (Object.hasOwn(raw, 'opacity')) changes.opacity = finite(raw.opacity, 'opacity', 0, 1)
  for (const key of ['width', 'height']) {
    if (Object.hasOwn(raw, key)) changes[key] = finite(raw[key], key, 0.01, 1e7)
  }
  for (const key of ['x', 'y']) {
    if (Object.hasOwn(raw, key)) changes[key] = finite(raw[key], key, -1e7, 1e7)
  }
  return changes
}

function applyNativeDocumentWrite(editor: Editor, raw: unknown): { result: { applied: number; createdIds: string[]; revision: number }; receipt?: CommittedEditReceipt } {
  if (editor.state.busy) {
    throw nativeRpcError('EDITOR_BUSY', 'Native plugin cannot write while the editor is busy')
  }
  if (editor.interactionActive) {
    throw nativeRpcError('INTERACTION_ACTIVE', 'Native plugin cannot write during an active interaction')
  }
  if (!isRecord(raw) || !Array.isArray(raw.operations) || raw.operations.length < 1 || raw.operations.length > 64) {
    throw new Error('Native plugin document write requires 1–64 operations')
  }
  const document = editor.authoredDocument
  const parents = buildParentMap(document)
  const scope = createProtectedNodeScope(document, parents)
  const planned: PlannedOperation[] = []
  for (const item of raw.operations) {
    if (!isRecord(item) || typeof item.type !== 'string') throw new Error('Native plugin document operation is invalid')
    if (item.type === 'update') {
      if (typeof item.id !== 'string' || !document.nodes[item.id]) throw new Error('Native plugin update target does not exist')
      const target = document.nodes[item.id]
      const reason = protectedNodeReason(document, item.id, scope)
      if (reason === 'library' || reason === 'page') {
        throw nativeRpcError('PROTECTED_PAGE', 'Native plugin cannot modify a protected or read-only layer')
      }
      if (reason === 'cycle') {
        throw nativeRpcError('INVALID_STRUCTURE', 'Native plugin encountered cyclic layer ancestry')
      }
      if (target.instanceOrigin) {
        throw nativeRpcError('INSTANCE_STRUCTURE', 'Native plugin cannot modify generated instance internals')
      }
      if (isLockedLayer(document, parents, item.id)) {
        throw nativeRpcError('NATIVE_NODE_LOCKED', 'Native plugin cannot modify a locked layer')
      }
      const changes = sanitizeChanges(item.changes)
      if (Object.hasOwn(changes, 'text') && target.kind !== 'text') {
        throw new Error('Native plugin text can only be set on text nodes')
      }
      planned.push({ type: 'update', id: item.id, changes })
    } else if (item.type === 'create') {
      if (typeof item.kind !== 'string' || !CREATE_KINDS.has(item.kind as Kind)) throw new Error('Native plugin create kind is invalid')
      const x = item.x === undefined ? 0 : finite(item.x, 'x', -1e7, 1e7)
      const y = item.y === undefined ? 0 : finite(item.y, 'y', -1e7, 1e7)
      const width = item.width === undefined ? 160 : finite(item.width, 'width', 0.01, 1e7)
      const height = item.height === undefined ? 120 : finite(item.height, 'height', 0.01, 1e7)
      const created = node(item.kind as Kind, x, y, width, height)
      if (item.name !== undefined) {
        if (typeof item.name !== 'string' || !item.name.trim() || item.name.length > MAX_TITLE || /[\u0000-\u001f\u007f]/.test(item.name) || !isWellFormedText(item.name)) {
          throw new Error('Native plugin node name is invalid')
        }
        created.name = item.name
      }
      if (item.text !== undefined) {
        if (typeof item.text !== 'string' || item.text.length > MAX_TEXT || !isWellFormedText(item.text)) throw new Error('Native plugin node text is invalid')
        if (created.kind !== 'text') throw new Error('Native plugin text can only be set on text nodes')
        created.text = item.text
      }
      let parentId: string | null = null
      if (item.parentId !== undefined && item.parentId !== null) {
        if (typeof item.parentId !== 'string') throw new Error('Native plugin parentId is invalid')
        if (item.parentId === editor.state.page) {
          if (isProtectedPage(document, editor.state.page)) {
            throw nativeRpcError('PROTECTED_PAGE', 'Native plugin cannot create on a protected or read-only page')
          }
        } else {
          const parentNode = document.nodes[item.parentId]
          if (!parentNode) throw new Error('Native plugin parent does not exist')
          const reason = protectedNodeReason(document, item.parentId, scope)
          if (reason === 'library' || reason === 'page') {
            throw nativeRpcError('PROTECTED_PAGE', 'Native plugin cannot create inside a protected or read-only layer')
          }
          if (reason === 'cycle') {
            throw nativeRpcError('INVALID_STRUCTURE', 'Native plugin encountered cyclic layer ancestry')
          }
          if (parentNode.instanceOrigin) {
            throw nativeRpcError('INSTANCE_STRUCTURE', 'Native plugin cannot create inside generated instance internals')
          }
          if (isLockedLayer(document, parents, item.parentId)) {
            throw nativeRpcError('NATIVE_NODE_LOCKED', 'Native plugin cannot create inside a locked layer')
          }
        }
        parentId = item.parentId
      } else {
        const page = document.pages.find(candidate => candidate.id === editor.state.page) ?? document.pages[0]
        if (!page) throw new Error('Native plugin document has no page')
        if (isProtectedPage(document, page.id)) {
          throw nativeRpcError('PROTECTED_PAGE', 'Native plugin cannot create on a protected or read-only page')
        }
      }
      planned.push({ type: 'create', node: created, parentId })
    } else {
      throw new Error('Native plugin document operation is unsupported')
    }
  }
  const result = editor.change('原生插件更新文档', draft => {
    for (const operation of planned) {
      if (operation.type === 'update') {
        const target = draft.nodes[operation.id]
        if (!target) throw new Error('Native plugin update target does not exist')
        for (const [key, value] of Object.entries(operation.changes)) {
          if (key === 'x' || key === 'y') {
            const t = target.transform
            target.transform = [t[0], t[1], t[2], t[3], key === 'x' ? value as number : t[4], key === 'y' ? value as number : t[5]]
          } else if (key === 'text') {
            if (target.kind !== 'text') throw new Error('Native plugin text can only be set on text nodes')
            target.text = value as string
          } else {
            ;(target as unknown as Record<string, unknown>)[key] = value
          }
        }
      } else {
        draft.nodes[operation.node.id] = operation.node
        const parent = operation.parentId
        if (parent && draft.nodes[parent]) draft.nodes[parent].children.push(operation.node.id)
        else {
          const page = draft.pages.find(item => item.id === editor.state.page) ?? draft.pages[0]
          if (!page) throw new Error('Native plugin document has no page')
          page.children.push(operation.node.id)
        }
      }
    }
  })
  if (result.status !== 'committed') throw new Error(result.message || 'Native plugin document update was rejected')
  const receipt = editor.committedEditReceipt(result)
  return {
    result: {
      applied: planned.length,
      createdIds: planned.flatMap(operation => operation.type === 'create' ? [operation.node.id] : []),
      revision: result.revision,
    },
    ...(receipt ? { receipt } : {}),
  }
}

export function writeNativeDocument(editor: Editor, raw: unknown) {
  return applyNativeDocumentWrite(editor, raw).result
}

/** Rollback-capable transaction for one v2 native plugin run. Successful writes
 * are ordinary undoable editor edits; a failed or cancelled run rolls back the
 * exact consecutive committed tail without leaving ghost layers or undo steps. */
export function createNativeDocumentTransaction(editor: Editor) {
  let receipts: CommittedEditReceipt[] = []
  let state: 'open' | 'committed' | 'rolled-back' = 'open'
  const assertOpen = () => {
    if (state !== 'open') throw nativeRpcError('NATIVE_TRANSACTION_CLOSED', 'Native plugin document transaction is no longer active')
  }
  return {
    get active() { return state === 'open' },
    read(raw: unknown) {
      assertOpen()
      return readNativeDocument(editor, raw)
    },
    write(raw: unknown) {
      assertOpen()
      const outcome = applyNativeDocumentWrite(editor, raw)
      if (outcome.receipt) receipts.push(outcome.receipt)
      return outcome.result
    },
    commit() {
      if (state !== 'open') return false
      state = 'committed'
      receipts = []
      return true
    },
    rollback() {
      if (state === 'rolled-back') return true
      if (state === 'committed') return false
      state = 'rolled-back'
      if (!receipts.length) return true
      const pending = receipts
      receipts = []
      try { return editor.rollbackCommittedEdits(pending) } catch { return false }
    },
  }
}

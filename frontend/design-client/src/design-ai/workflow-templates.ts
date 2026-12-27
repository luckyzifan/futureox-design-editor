/**
 * Local reusable workflow template library (#5868).
 *
 * A template bundles a prompt blueprint, optional Make Kit / design skill and
 * local component library bindings, plus an optional captured starting canvas
 * skeleton. Everything is stored and replayed locally with zero network calls.
 */
import type { Editor } from '../engine'
import { isProtectedPage } from '../fig-document'
import { figmaDevMode } from '../figma-dev-mode'
import { interfacePreference } from '../interface-preference'
import { uid, type DesignDocument, type DesignNode } from '../model'
import { commitPendingEdits } from '../pending-edits'

export const WORKFLOW_TEMPLATES_KEY = 'futureox.design-agent.workflow-templates.v1'
export const WORKFLOW_TEMPLATES_CHANGED = 'futureox-design-ai-workflow-templates-changed'
export const MAX_WORKFLOW_TEMPLATES = 40
export const MAX_WORKFLOW_TEMPLATE_SKELETON_CHARS = 1_500_000
export const MAX_WORKFLOW_TEMPLATE_NAME = 120
export const MAX_WORKFLOW_TEMPLATE_PROMPT = 4000

export type WorkflowTemplateLibraryRef = {
  id: string
  name: string
}

export type WorkflowTemplateMakeKit = {
  skillName: string
  libraries: WorkflowTemplateLibraryRef[]
}

export type WorkflowTemplateSkeleton = {
  pageName: string
  roots: string[]
  nodes: Record<string, DesignNode>
}

export type WorkflowTemplate = {
  id: string
  name: string
  description: string
  promptBlueprint: string
  makeKit: WorkflowTemplateMakeKit
  skeleton?: WorkflowTemplateSkeleton
  createdAt: number
  updatedAt: number
  useCount: number
  lastUsedAt?: number
}

export type WorkflowTemplateErrorCode =
  | 'EMPTY_NAME'
  | 'EMPTY_PROMPT'
  | 'BUSY'
  | 'READ_ONLY'
  | 'PROTECTED_PAGE'
  | 'SKELETON_TOO_LARGE'
  | 'APPLY_FAILED'
  | 'NOT_FOUND'

export class WorkflowTemplateError extends Error {
  readonly code: WorkflowTemplateErrorCode
  constructor(code: WorkflowTemplateErrorCode, message: string) {
    super(message)
    this.name = 'WorkflowTemplateError'
    this.code = code
  }
}

export type CaptureWorkflowTemplateInput = {
  name: string
  description?: string
  promptBlueprint: string
  skillName?: string
  libraryIds?: readonly string[]
  includeSkeleton?: boolean
}

export type ApplyWorkflowTemplateResult = {
  ok: boolean
  templateId: string
  insertedRootIds: string[]
  missingLibraries: string[]
  promptBlueprint: string
  skillName: string
  error?: WorkflowTemplateErrorCode
}

export function workflowTemplateErrorMessage(code: WorkflowTemplateErrorCode | string, locale: string): string {
  const en = typeof locale === 'string' && locale.toLowerCase().startsWith('en')
  if (code === 'EMPTY_NAME') return en ? 'Enter a template name.' : '请填写模板名称。'
  if (code === 'EMPTY_PROMPT') return en ? 'Enter a prompt blueprint.' : '请填写提示词蓝图。'
  if (code === 'BUSY') return en ? 'Finish the current edit or operation first.' : '请先完成当前输入或编辑操作后再试。'
  if (code === 'READ_ONLY') return en ? 'This document is read-only; templates cannot be applied.' : '当前文档为只读模式，无法套用模板。'
  if (code === 'PROTECTED_PAGE') return en
    ? 'This page is a protected external library or internal page; switch to an editable page first.'
    : '当前页面为受保护的外部组件库或内部页，请先切换到可编辑页面后再套用模板。'
  if (code === 'SKELETON_TOO_LARGE') return en
    ? 'The starting canvas skeleton is too large to store locally. Save a smaller selection.'
    : '起始画布骨架超过本地模板存储上限，请只选中较小的画板或图层后保存。'
  if (code === 'NOT_FOUND') return en ? 'This template no longer exists.' : '该模板已不存在。'
  return en ? 'The template could not be applied to the canvas.' : '无法把模板套用到当前画布。'
}

export function workflowTemplateApplyBlockCode(editor: Editor): 'READ_ONLY' | 'PROTECTED_PAGE' | 'BUSY' | null {
  if (editor.readOnly || (interfacePreference.getSnapshot().uiMode === 'figma' && figmaDevMode())) {
    return 'READ_ONLY'
  }
  if (editor.state.busy || editor.interactionActive) {
    return 'BUSY'
  }
  const pageId = editor.state.page
  if (!editor.state.doc.pages.some(item => item.id === pageId) || isProtectedPage(editor.state.doc, pageId)) {
    return 'PROTECTED_PAGE'
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function normalizeTemplate(raw: unknown): WorkflowTemplate | null {
  if (!isRecord(raw)) return null
  if (typeof raw.id !== 'string' || typeof raw.name !== 'string' || typeof raw.promptBlueprint !== 'string') return null
  if (!raw.name.trim() || !raw.promptBlueprint.trim()) return null
  const makeKitRaw = isRecord(raw.makeKit) ? raw.makeKit : {}
  const libraries = Array.isArray(makeKitRaw.libraries)
    ? makeKitRaw.libraries.filter((entry): entry is WorkflowTemplateLibraryRef => isRecord(entry) &&
      typeof entry.id === 'string' && typeof entry.name === 'string').map(entry => ({ id: entry.id, name: entry.name }))
    : []
  const skeletonRaw = isRecord(raw.skeleton) ? raw.skeleton : undefined
  let skeleton: WorkflowTemplateSkeleton | undefined
  if (skeletonRaw && Array.isArray(skeletonRaw.roots) && isRecord(skeletonRaw.nodes)) {
    const rawNodes = skeletonRaw.nodes as Record<string, unknown>
    const validNodes: Record<string, DesignNode> = {}
    for (const [nodeId, entry] of Object.entries(rawNodes)) {
      if (
        isRecord(entry) &&
        typeof entry.id === 'string' &&
        Array.isArray(entry.children) &&
        Array.isArray(entry.transform) &&
        entry.transform.length === 6
      ) {
        validNodes[nodeId] = entry as unknown as DesignNode
      }
    }
    const validRoots = skeletonRaw.roots.filter(
      (id): id is string => typeof id === 'string' && Object.hasOwn(validNodes, id),
    )
    if (validRoots.length) {
      skeleton = {
        pageName: typeof skeletonRaw.pageName === 'string' ? skeletonRaw.pageName : '',
        roots: validRoots,
        nodes: validNodes,
      }
    }
  }
  return {
    id: raw.id,
    name: raw.name.trim().slice(0, MAX_WORKFLOW_TEMPLATE_NAME),
    description: typeof raw.description === 'string' ? raw.description.slice(0, 500) : '',
    promptBlueprint: raw.promptBlueprint.slice(0, MAX_WORKFLOW_TEMPLATE_PROMPT),
    makeKit: {
      skillName: typeof makeKitRaw.skillName === 'string' ? makeKitRaw.skillName.trim().slice(0, 120) : '',
      libraries,
    },
    ...(skeleton && skeleton.roots.length ? { skeleton } : {}),
    createdAt: typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
    updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    useCount: typeof raw.useCount === 'number' && Number.isFinite(raw.useCount) ? Math.max(0, Math.round(raw.useCount)) : 0,
    ...(typeof raw.lastUsedAt === 'number' ? { lastUsedAt: raw.lastUsedAt } : {}),
  }
}

function readStoredTemplates(): WorkflowTemplate[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage?.getItem(WORKFLOW_TEMPLATES_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: WorkflowTemplate[] = []
    for (const entry of parsed) {
      const normalized = normalizeTemplate(entry)
      if (normalized) out.push(normalized)
    }
    return out
  } catch (error) {
    void error
    return []
  }
}

function writeStoredTemplates(list: WorkflowTemplate[]): boolean {
  if (typeof window === 'undefined') return false
  try {
    window.localStorage?.setItem(WORKFLOW_TEMPLATES_KEY, JSON.stringify(list.slice(0, MAX_WORKFLOW_TEMPLATES)))
    return true
  } catch (error) {
    void error
    return false
  }
}

function notifyTemplatesChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(WORKFLOW_TEMPLATES_CHANGED))
}

export function subscribeWorkflowTemplates(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const onLocal = () => listener()
  const onStorage = (event: StorageEvent) => {
    if (event.key === WORKFLOW_TEMPLATES_KEY) listener()
  }
  window.addEventListener(WORKFLOW_TEMPLATES_CHANGED, onLocal)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(WORKFLOW_TEMPLATES_CHANGED, onLocal)
    window.removeEventListener('storage', onStorage)
  }
}

export function listWorkflowTemplates(): WorkflowTemplate[] {
  return readStoredTemplates().sort((a, b) => b.updatedAt - a.updatedAt)
}

export function listDocumentLibraries(doc: Pick<DesignDocument, 'designSystem'>): WorkflowTemplateLibraryRef[] {
  return Object.entries(doc.designSystem?.libraries ?? {}).map(([id, library]) => ({ id, name: library.name || id }))
}

function selectedSkeletonRoots(doc: DesignDocument, pageId: string, selection: readonly string[]): string[] {
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  const attached = new Set<string>()
  const parents = new Map<string, string>()
  const visit = (id: string, parent: string) => {
    if (attached.has(id)) return
    attached.add(id)
    if (parent) parents.set(id, parent)
    const node = doc.nodes[id]
    if (!node) return
    for (const childId of node.children) visit(childId, id)
  }
  for (const rootId of page.children) visit(rootId, '')
  const chosen = selection.filter(id => attached.has(id))
  if (!chosen.length) return page.children.filter(id => Boolean(doc.nodes[id]))
  const chosenSet = new Set(chosen)
  return chosen.filter(id => {
    let parent = parents.get(id)
    while (parent) {
      if (chosenSet.has(parent)) return false
      parent = parents.get(parent)
    }
    return true
  })
}

function captureSkeleton(editor: Editor): WorkflowTemplateSkeleton | undefined {
  const doc = editor.state.doc
  const pageId = editor.state.page
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return undefined
  const roots = selectedSkeletonRoots(doc, pageId, editor.state.selection)
  if (!roots.length) return undefined
  const nodes: Record<string, DesignNode> = {}
  let skippedForSize = false
  const maxChars = MAX_WORKFLOW_TEMPLATE_SKELETON_CHARS
  let approximated = 0
  const visit = (id: string) => {
    if (skippedForSize || nodes[id]) return
    const node = doc.nodes[id]
    if (!node) return
    const cloned = cloneJson(node)
    const encoded = JSON.stringify(cloned)
    approximated += encoded.length
    if (approximated > maxChars) {
      skippedForSize = true
      return
    }
    nodes[id] = cloned
    for (const childId of node.children) visit(childId)
  }
  for (const rootId of roots) visit(rootId)
  if (skippedForSize) {
    throw new WorkflowTemplateError('SKELETON_TOO_LARGE', '起始画布骨架超过本地模板存储上限')
  }
  return { pageName: page.name, roots: [...roots], nodes }
}

export function saveWorkflowTemplate(input: {
  name: string
  description?: string
  promptBlueprint: string
  makeKit?: WorkflowTemplateMakeKit
  skeleton?: WorkflowTemplateSkeleton
}): WorkflowTemplate {
  const name = input.name.trim().slice(0, MAX_WORKFLOW_TEMPLATE_NAME)
  if (!name) throw new WorkflowTemplateError('EMPTY_NAME', '请填写模板名称')
  const promptBlueprint = input.promptBlueprint.trim().slice(0, MAX_WORKFLOW_TEMPLATE_PROMPT)
  if (!promptBlueprint) throw new WorkflowTemplateError('EMPTY_PROMPT', '请填写提示词蓝图')
  if (input.skeleton && JSON.stringify(input.skeleton).length > MAX_WORKFLOW_TEMPLATE_SKELETON_CHARS) {
    throw new WorkflowTemplateError('SKELETON_TOO_LARGE', '起始画布骨架超过本地模板存储上限')
  }
  const now = Date.now()
  const template: WorkflowTemplate = {
    id: `tpl-${crypto.randomUUID()}`,
    name,
    description: (input.description ?? '').trim().slice(0, 500),
    promptBlueprint,
    makeKit: {
      skillName: (input.makeKit?.skillName ?? '').trim().slice(0, 120),
      libraries: (input.makeKit?.libraries ?? []).slice(0, 12).map(entry => ({ id: entry.id, name: entry.name })),
    },
    ...(input.skeleton && input.skeleton.roots.length ? { skeleton: cloneJson(input.skeleton) } : {}),
    createdAt: now,
    updatedAt: now,
    useCount: 0,
  }
  const existing = readStoredTemplates().filter(item => item.id !== template.id)
  const saved = writeStoredTemplates([template, ...existing])
  if (!saved && typeof window !== 'undefined') {
    throw new WorkflowTemplateError('SKELETON_TOO_LARGE', '本地模板存储空间不足')
  }
  notifyTemplatesChanged()
  return template
}

export function captureWorkflowTemplate(editor: Editor, input: CaptureWorkflowTemplateInput): WorkflowTemplate {
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) {
    throw new WorkflowTemplateError('BUSY', '请先完成当前输入或编辑操作')
  }
  const skeleton = input.includeSkeleton === false ? undefined : captureSkeleton(editor)
  const docLibraries = listDocumentLibraries(editor.state.doc)
  const wanted = new Set(input.libraryIds ?? [])
  return saveWorkflowTemplate({
    name: input.name,
    description: input.description ?? '',
    promptBlueprint: input.promptBlueprint,
    makeKit: {
      skillName: input.skillName?.trim() ?? '',
      libraries: docLibraries.filter(library => wanted.has(library.id)),
    },
    ...(skeleton ? { skeleton } : {}),
  })
}

export function deleteWorkflowTemplate(id: string): boolean {
  const existing = readStoredTemplates()
  const next = existing.filter(item => item.id !== id)
  if (next.length === existing.length) return false
  writeStoredTemplates(next)
  notifyTemplatesChanged()
  return true
}

function markTemplateUsed(id: string) {
  const existing = readStoredTemplates()
  const next = existing.map(item => item.id === id
    ? { ...item, useCount: item.useCount + 1, lastUsedAt: Date.now(), updatedAt: Date.now() }
    : item)
  if (writeStoredTemplates(next)) notifyTemplatesChanged()
}

function cloneSkeletonNodes(skeleton: WorkflowTemplateSkeleton): {
  nodes: Record<string, DesignNode>
  roots: string[]
  minX: number
  minY: number
} {
  const idMap = new Map<string, string>()
  for (const oldId of Object.keys(skeleton.nodes)) idMap.set(oldId, uid())
  const nodes: Record<string, DesignNode> = {}
  let minX = Infinity
  let minY = Infinity
  for (const [oldId, original] of Object.entries(skeleton.nodes)) {
    if (!isRecord(original)) continue
    const copy = cloneJson(original)
    const nextId = idMap.get(oldId) ?? uid()
    copy.id = nextId
    copy.children = (Array.isArray(original.children) ? original.children : [])
      .map(childId => idMap.get(childId))
      .filter((childId): childId is string => Boolean(childId))
    if (copy.instance?.componentId) {
      const mapped = idMap.get(copy.instance.componentId)
      if (mapped) copy.instance.componentId = mapped
    }
    if (copy.instanceOrigin) {
      const mappedOwner = idMap.get(copy.instanceOrigin.owner)
      const mappedSource = idMap.get(copy.instanceOrigin.source)
      copy.instanceOrigin = {
        ...copy.instanceOrigin,
        ...(mappedOwner ? { owner: mappedOwner } : {}),
        ...(mappedSource ? { source: mappedSource } : {}),
      }
    }
    nodes[nextId] = copy
  }
  const roots = skeleton.roots
    .map(rootId => idMap.get(rootId))
    .filter((rootId): rootId is string => Boolean(rootId))
  for (const rootId of roots) {
    const node = nodes[rootId]
    if (!node) continue
    minX = Math.min(minX, node.transform[4])
    minY = Math.min(minY, node.transform[5])
  }
  return {
    nodes,
    roots,
    minX: Number.isFinite(minX) ? minX : 0,
    minY: Number.isFinite(minY) ? minY : 0,
  }
}

/**
 * One-click apply: inserts the captured starting skeleton as fresh editable
 * layers, reports any bound libraries missing from the current document, and
 * returns the prompt/skill binding for the caller to place in the composer.
 */
export function applyWorkflowTemplate(editor: Editor, template: WorkflowTemplate): ApplyWorkflowTemplateResult {
  const missingLibraries = template.makeKit.libraries
    .filter(library => !Object.hasOwn(editor.state.doc.designSystem?.libraries ?? {}, library.id))
    .map(library => library.name)
  const base: ApplyWorkflowTemplateResult = {
    ok: true,
    templateId: template.id,
    insertedRootIds: [],
    missingLibraries,
    promptBlueprint: template.promptBlueprint,
    skillName: template.makeKit.skillName,
  }
  const blocked = workflowTemplateApplyBlockCode(editor)
  if (blocked) {
    return { ...base, ok: false, error: blocked }
  }
  if (template.skeleton && template.skeleton.roots.length) {
    if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor)) {
      return { ...base, ok: false, error: 'BUSY' }
    }
    const postCommitBlocked = workflowTemplateApplyBlockCode(editor)
    if (postCommitBlocked) {
      return { ...base, ok: false, error: postCommitBlocked }
    }
    const pageId = editor.state.page
    const cloned = cloneSkeletonNodes(template.skeleton)
    if (!cloned.roots.length) return { ...base, ok: false, error: 'APPLY_FAILED' }
    const inserted: string[] = []
    const outcome = editor.change(`套用工作流模板：${template.name}`, draft => {
      const page = draft.pages.find(item => item.id === pageId) ?? draft.pages[0]
      if (!page) throw new Error('页面不可用')
      let maxRight = 0
      let hasContent = false
      for (const rootId of page.children) {
        const root = draft.nodes[rootId]
        if (!root) continue
        const right = root.transform[4] + root.width
        if (Number.isFinite(right)) {
          maxRight = hasContent ? Math.max(maxRight, right) : right
          hasContent = true
        }
      }
      const targetX = hasContent ? maxRight + 120 : 0
      const dx = targetX - cloned.minX
      const dy = 0 - cloned.minY
      const rootSet = new Set(cloned.roots)
      for (const node of Object.values(cloned.nodes)) {
        if (rootSet.has(node.id)) {
          node.transform = [node.transform[0], node.transform[1], node.transform[2], node.transform[3], node.transform[4] + dx, node.transform[5] + dy]
        }
        draft.nodes[node.id] = node
      }
      for (const rootId of cloned.roots) {
        page.children.push(rootId)
        inserted.push(rootId)
      }
    })
    if (outcome.status !== 'committed' || !inserted.length) {
      return { ...base, ok: false, error: 'APPLY_FAILED' }
    }
    editor.select(inserted)
    if (typeof editor.requestReveal === 'function') editor.requestReveal(inserted)
    markTemplateUsed(template.id)
    return { ...base, insertedRootIds: inserted }
  }
  markTemplateUsed(template.id)
  return base
}

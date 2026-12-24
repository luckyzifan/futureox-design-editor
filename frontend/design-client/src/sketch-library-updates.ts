import { cloneValue } from './draft'
import { installLibrary, publishLibrary, variableValue, type LibraryPackage } from './design-system'
import { equalValue } from './document-patch'
import type { Editor } from './engine'
import type { InterfaceLocale } from './interface-preference'
import type { DesignDocument, DesignNode } from './model'
import { registerLibrarySource } from './sketch-library-links'
import { markSketchDocumentLibraryEnabled } from './sketch-library-operations'
import {
  registerSketchLibrary,
  sketchLibraryPackage,
  sketchLibraryRecord,
} from './sketch-library-registry'
import type { SketchComponentCategory } from './SketchComponentsView'

export type SketchLibraryChangeStatus = 'changed' | 'added' | 'removed'
export type SketchLibraryChange = {
  key: string
  kind: 'component' | 'template' | 'style' | 'variable'
  id: string
  name: string
  status: SketchLibraryChangeStatus
  category: SketchComponentCategory
  beforeNodeId?: string
  afterNodeId?: string
  styleId?: string
  color?: string
}

type NodeGraph = Record<string, DesignNode>

function nodeGraph(doc: DesignDocument, rootId: string): NodeGraph {
  const graph: NodeGraph = {}
  const stack = [rootId]
  while (stack.length) {
    const id = stack.pop()
    if (!id || graph[id] || !doc.nodes[id]) continue
    const node = doc.nodes[id]
    graph[id] = node
    stack.push(...node.children)
  }
  return graph
}

function nodeRoots(doc: DesignDocument): DesignNode[] {
  const componentChildren = new Set<string>()
  for (const node of Object.values(doc.nodes)) {
    if (node.component || node.componentSet) for (const child of node.children) componentChildren.add(child)
  }
  const metadata = (doc.designSystem?.sketchContainers?.nodeMetadata ?? {}) as Record<string, { bindings?: Record<string, string> }>
  return Object.values(doc.nodes).filter(node =>
    (node.component || node.componentSet || node.sketchTemplate ||
      (node.kind === 'section' && metadata[node.id]?.bindings?.sketchInactiveVariantSpecs)) &&
    !node.instanceOrigin && !componentChildren.has(node.id))
}

function nodeStableKey(node: DesignNode) {
  return node.component || node.componentSet ? node.componentKey || node.id : node.id
}

function categoryForRoot(node: DesignNode): SketchComponentCategory {
  if (node.sketchTemplate && !node.component && !node.componentSet) return node.graphic ? 'graphics' : 'frames'
  return 'symbols'
}

function collectStyleIds(doc: DesignDocument) {
  return Object.entries(doc.designSystem?.styles ?? {}).filter(([, style]) =>
    style.kind === 'paint' || style.kind === 'text' || style.kind === 'effect')
}

function resolveColor(doc: DesignDocument, id: string): string | undefined {
  const system = doc.designSystem
  if (!system) return
  try {
    const value = variableValue(system, id)
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

/** Compare the resources published by a library document. Stable component
 * keys and authored IDs identify each component, template, style and color. */
export function sketchLibraryChanges(previous: DesignDocument | undefined, next: DesignDocument): SketchLibraryChange[] {
  const changes: SketchLibraryChange[] = []
  const oldRoots = new Map<string, DesignNode>()
  if (previous) for (const node of nodeRoots(previous)) oldRoots.set(nodeStableKey(node), node)
  const newRoots = new Map<string, DesignNode>()
  for (const node of nodeRoots(next)) newRoots.set(nodeStableKey(node), node)

  for (const [key, oldNode] of oldRoots) {
    const newNode = newRoots.get(key)
    if (previous) {
      const before = nodeGraph(previous, oldNode.id)
      if (newNode && equalValue(before, nodeGraph(next, newNode.id))) continue
    }
    const template = oldNode.sketchTemplate && !oldNode.component && !oldNode.componentSet
    changes.push({
      key: `node:${key}`,
      kind: template ? 'template' : 'component',
      id: oldNode.id,
      name: oldNode.name,
      status: newNode ? 'changed' : 'removed',
      category: categoryForRoot(oldNode),
      beforeNodeId: oldNode.id,
      ...(newNode ? { afterNodeId: newNode.id } : {}),
    })
  }
  for (const [key, newNode] of newRoots) {
    if (oldRoots.has(key)) continue
    const template = newNode.sketchTemplate && !newNode.component && !newNode.componentSet
    changes.push({
      key: `node:${key}`,
      kind: template ? 'template' : 'component',
      id: newNode.id,
      name: newNode.name,
      status: 'added',
      category: categoryForRoot(newNode),
      afterNodeId: newNode.id,
    })
  }

  const oldStyles = new Map(previous ? collectStyleIds(previous) : [])
  const newStyles = new Map(collectStyleIds(next))
  for (const [id, oldStyle] of oldStyles) {
    const newStyle = newStyles.get(id)
    if (newStyle && equalValue(oldStyle, newStyle)) continue
    changes.push({
      key: `style:${id}`,
      kind: 'style',
      id,
      name: oldStyle.name,
      status: newStyle ? 'changed' : 'removed',
      category: oldStyle.kind === 'text' ? 'text' : 'layer',
      styleId: id,
    })
  }
  for (const [id, newStyle] of newStyles) {
    if (oldStyles.has(id)) continue
    changes.push({
      key: `style:${id}`,
      kind: 'style',
      id,
      name: newStyle.name,
      status: 'added',
      category: newStyle.kind === 'text' ? 'text' : 'layer',
      styleId: id,
    })
  }

  const oldVariables = new Map(Object.entries(previous?.designSystem?.variables ?? {}).filter(([, variable]) => variable.kind === 'color'))
  const newVariables = new Map(Object.entries(next.designSystem?.variables ?? {}).filter(([, variable]) => variable.kind === 'color'))
  if (previous) {
    for (const [id, oldVariable] of oldVariables) {
      const newVariable = newVariables.get(id)
      if (newVariable && equalValue(oldVariable, newVariable)) continue
      const color = resolveColor(previous, id) ?? resolveColor(next, id)
      changes.push({
        key: `variable:${id}`,
        kind: 'variable',
        id,
        name: oldVariable.name,
        status: newVariable ? 'changed' : 'removed',
        category: 'color',
        ...(color ? { color } : {}),
      })
    }
  }
  for (const [id, newVariable] of newVariables) {
    if (oldVariables.has(id)) continue
    const color = resolveColor(next, id)
    changes.push({
      key: `variable:${id}`,
      kind: 'variable',
      id,
      name: newVariable.name,
      status: 'added',
      category: 'color',
      ...(color ? { color } : {}),
    })
  }
  return changes.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key))
}

function removeNodeGraph(doc: DesignDocument, rootId: string) {
  const graph = nodeGraph(doc, rootId)
  for (const id of Object.keys(graph)) delete doc.nodes[id]
  for (const page of doc.pages) page.children = page.children.filter(id => !(id in graph))
  for (const node of Object.values(doc.nodes)) {
    if (node.children.some(id => id in graph)) node.children = node.children.filter(id => !(id in graph))
  }
}

function restoreNodeGraph(doc: DesignDocument, previous: DesignDocument, rootId: string) {
  if (!previous.nodes[rootId]) return
  if (doc.nodes[rootId]) removeNodeGraph(doc, rootId)
  const graph = nodeGraph(previous, rootId)
  for (const [id, node] of Object.entries(graph)) doc.nodes[id] = cloneValue(node)
}

/** Build a release containing only the checked resource changes. Unchecked
 * changes keep their previous (or absent) definition before the package is
 * validated and its digest recomputed. */
export async function buildSketchLibraryUpdatePackage(
  previous: DesignDocument | undefined,
  next: LibraryPackage,
  selected: ReadonlySet<string>,
): Promise<LibraryPackage> {
  const changes = sketchLibraryChanges(previous, next.document)
  if (!changes.length || changes.every(change => selected.has(change.key))) return next
  const merged = cloneValue(next.document)
  merged.designSystem ??= {
    collections: {}, variables: {}, activeModes: {}, styles: {}, libraries: {},
  }
  for (const change of changes) {
    if (selected.has(change.key)) continue
    if (change.kind === 'component' || change.kind === 'template') {
      if (change.afterNodeId) removeNodeGraph(merged, change.afterNodeId)
      if (previous && change.beforeNodeId) restoreNodeGraph(merged, previous, change.beforeNodeId)
    } else if (change.kind === 'style') {
      const oldStyle = previous?.designSystem?.styles[change.id]
      if (oldStyle) merged.designSystem.styles[change.id] = cloneValue(oldStyle)
      else delete merged.designSystem.styles[change.id]
    } else {
      const oldVariable = previous?.designSystem?.variables[change.id]
      if (oldVariable) {
        merged.designSystem.variables[change.id] = cloneValue(oldVariable)
        const collectionId = oldVariable.collection
        if (collectionId && !merged.designSystem.collections[collectionId] && previous?.designSystem?.collections[collectionId])
          merged.designSystem.collections[collectionId] = cloneValue(previous.designSystem.collections[collectionId])
        if (previous?.designSystem?.activeModes?.[collectionId] !== undefined)
          merged.designSystem.activeModes[collectionId] = previous.designSystem.activeModes[collectionId]
      } else {
        delete merged.designSystem.variables[change.id]
      }
    }
  }
  const built = await publishLibrary(merged, next.version, true)
  return {
    ...built,
    id: next.id,
    name: next.name,
    version: next.version,
  }
}

export type ApplySketchLibraryUpdateOptions = {
  file?: File
  workingId?: string
  locale?: InterfaceLocale
  designSnapshot?: boolean
}

export function applySketchLibraryUpdatePackage(
  editor: Editor,
  base: DesignDocument,
  pkg: LibraryPackage,
  options?: ApplySketchLibraryUpdateOptions,
): boolean {
  if (editor.authoredDocument !== base || editor.state.busy || editor.interactionActive) return false
  const locale = options?.locale ?? 'zh-CN'
  const en = locale === 'en'
  const result = editor.change(en ? 'Update Library' : '更新组件库', draft => {
    markSketchDocumentLibraryEnabled(draft, pkg.id)
    installLibrary(draft, pkg, options?.designSnapshot)
  })
  if (result.status === 'rejected') {
    const message = result.message || (en ? 'Could not update the library.' : '无法更新组件库。')
    editor.notify(message, { key: 'sketchLibraryImportFailed', error: message })
    return false
  }
  const previous = sketchLibraryRecord(pkg.id)
  registerSketchLibrary({
    id: pkg.id,
    name: pkg.name,
    version: pkg.version,
    digest: pkg.digest,
    ...(options?.file ? { file: options.file } : {}),
    package: pkg,
    enabled: previous?.enabled ?? true,
  })
  if (options?.file || options?.workingId)
    registerLibrarySource(editor, pkg.id, options.file, options.workingId, pkg)
  return true
}

export type SketchLibraryUpdateCandidate = {
  id: string
  name: string
  installedVersion: number
  latestVersion: number
  installedDigest: string
  latestDigest: string
  previous?: DesignDocument
  next: LibraryPackage
}

/** Installed libraries whose registered release is newer than the copy in the
 * current document. Used by the toolbar update notice. */
export function availableSketchLibraryUpdates(doc: DesignDocument): SketchLibraryUpdateCandidate[] {
  const updates: SketchLibraryUpdateCandidate[] = []
  for (const [id, library] of Object.entries(doc.designSystem?.libraries ?? {})) {
    const record = sketchLibraryRecord(id)
    if (!record || record.digest === library.digest) continue
    const next = sketchLibraryPackage(record.id, record.digest)
    if (!next) continue
    const previous = sketchLibraryPackage(id, library.digest)?.document
    updates.push({
      id: record.id,
      name: library.name || record.name || record.id,
      installedVersion: library.version,
      latestVersion: Math.max(record.version, next.version),
      installedDigest: library.digest,
      latestDigest: next.digest,
      ...(previous ? { previous } : {}),
      next,
    })
  }
  return updates.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}

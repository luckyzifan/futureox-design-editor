import { allParents } from './geometry'
import { isEffectivelyLocked } from './layer-lock'
import { uid, validFlowName, type DesignDocument, type DesignNode } from './model'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

export type PrototypeFlow = { id: string; name: string; startNode: string; description?: string }

const FLOW_DESCRIPTION_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
export const validFlowDescription = (description: string) =>
  description.length <= 2000 && !FLOW_DESCRIPTION_CONTROL.test(description)

export function hasComponentSetAncestor(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string> = allParents(doc)) {
  for (let current = parents.get(id); current && doc.nodes[current]; current = parents.get(current)) {
    if (doc.nodes[current].componentSet) return true
  }
  return false
}

function ownerPage(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  let parent = parents.get(id)
  while (parent && doc.nodes[parent]) parent = parents.get(parent)
  return parent
}

/** Sections and import groups can contain page-level frames. A frame within
 * another frame is an interaction source, with the outer frame as its start. */
export function outerPrototypeFrame(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string> = allParents(doc)): string | undefined {
  let current: string | undefined = id
  let outer: string | undefined
  while (current && doc.nodes[current]) {
    const node = doc.nodes[current]
    if (node.kind === 'frame' && !node.instanceOrigin && !node.componentSet) outer = current
    current = parents.get(current)
  }
  return current ? outer : undefined
}

function isEffectivelyVisible(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>): boolean {
  let current: string | undefined = id
  const seen = new Set<string>()
  while (current && doc.nodes[current]) {
    if (seen.has(current)) return false
    seen.add(current)
    if (!doc.nodes[current].visible) return false
    current = parents.get(current)
  }
  return true
}

function isValidPrototypeFlowStart(
  doc: DesignDocument,
  pageId: string,
  startNode: string,
  parents: ReadonlyMap<string, string>,
): boolean {
  const node = doc.nodes[startNode]
  if (
    !node ||
    node.kind !== 'frame' ||
    node.component ||
    node.componentSet ||
    node.instanceOrigin ||
    !isEffectivelyVisible(doc, startNode, parents) ||
    isEffectivelyLocked(doc, startNode, parents) ||
    ownerPage(doc, startNode, parents) !== pageId ||
    outerPrototypeFrame(doc, startNode, parents) !== startNode ||
    hasComponentSetAncestor(doc, startNode, parents)
  ) return false
  return !protectedNodeReason(doc, startNode, createProtectedNodeScope(doc, parents))
}

/** Top-level frames and sections in document order. Frames inside sections
 * remain prototype screens, while frames nested in another frame do not. */
export function topLevelPrototypeTargets(doc: DesignDocument, pageId: string): DesignNode[] {
  if (isProtectedPage(doc, pageId)) return []
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return []
  const targets: DesignNode[] = []
  const seen = new Set<string>()
  const visit = (id: string, depth: number) => {
    if (depth > 64 || seen.has(id)) return
    seen.add(id)
    const node = doc.nodes[id]
    if (!node || !node.visible || node.instanceOrigin) return
    if (node.kind === 'frame') {
      if (!node.component && !node.componentSet) targets.push(node)
      return
    }
    if (node.kind !== 'section' || node.componentSet) return
    targets.push(node)
    for (const child of node.children) visit(child, depth + 1)
  }
  for (const id of page.children) visit(id, 0)
  return targets
}

/** Navigate to only targets another top-level frame on the current page.
 * Missing candidates leave the target empty instead of inventing an invalid one. */
export function defaultPrototypeNavigateTarget(doc: DesignDocument, pageId: string, sourceId: string): string | undefined {
  if (!doc.nodes[sourceId] || !doc.pages.some(page => page.id === pageId)) return undefined
  const sourceFrame = outerPrototypeFrame(doc, sourceId, allParents(doc))
  return topLevelPrototypeTargets(doc, pageId)
    .find(node => node.kind === 'frame' && node.id !== sourceId && node.id !== sourceFrame)?.id
}

export function prototypeFlowsOnPage(doc: DesignDocument, pageId: string): PrototypeFlow[] {
  const prototype = doc.prototype
  if (!prototype) return []
  const parents = allParents(doc)
  const flows = (prototype.flows ?? []).filter(flow => ownerPage(doc, flow.startNode, parents) === pageId)
  const legacy = prototype.startNode
  // An empty ID represents the existing single start until it is edited.
  // Authored flow IDs are always nonempty.
  if (legacy && doc.nodes[legacy]?.kind === 'frame' && !doc.nodes[legacy].componentSet && !doc.nodes[legacy].instanceOrigin &&
      !hasComponentSetAncestor(doc, legacy, parents) &&
      ownerPage(doc, legacy, parents) === pageId && !flows.some(flow => flow.startNode === legacy))
    flows.unshift({ id: '', name: 'Flow 1', startNode: legacy })
  return flows
}

export function addPrototypeFlow(doc: DesignDocument, pageId: string, startNode: string) {
  if (isProtectedPage(doc, pageId)) throw new Error('受保护页面无法编辑原型流程')
  const parents = allParents(doc)
  if (!isValidPrototypeFlowStart(doc, pageId, startNode, parents)) throw new Error('请选择可编辑的顶层画框')
  const flows = prototypeFlowsOnPage(doc, pageId)
  if (flows.some(flow => flow.startNode === startNode)) return
  const names = new Set(flows.map(flow => flow.name))
  let sequence = 1
  while (names.has(`Flow ${sequence}`)) sequence++
  const prototype = doc.prototype ??= { interactions: {} }
  ;(prototype.flows ??= []).push({ id: uid(), name: `Flow ${sequence}`, startNode })
}

export function updatePrototypeFlow(doc: DesignDocument, pageId: string, id: string, patch: Partial<Pick<PrototypeFlow, 'name' | 'startNode' | 'description'>>) {
  if (isProtectedPage(doc, pageId)) throw new Error('受保护页面无法编辑原型流程')
  const flows = prototypeFlowsOnPage(doc, pageId)
  const flow = flows.find(flow => flow.id === id)
  if (!flow) throw new Error('原型流程已不存在')
  const parents = allParents(doc)
  if (isEffectivelyLocked(doc, flow.startNode, parents)) throw new Error('起点画框已锁定，无法修改原型流程')
  const { name = flow.name, startNode = flow.startNode, description } = patch
  const trimmedName = name.trim()
  if (!validFlowName(name)) throw new Error('无效或重复的原型起点')
  if (flows.some(candidate => candidate.id !== flow.id && candidate.name.trim() === trimmedName))
    throw new Error('同页已存在同名原型流程')
  if (startNode !== flow.startNode && (
    !isValidPrototypeFlowStart(doc, pageId, startNode, parents) ||
    flows.some(candidate => candidate.startNode === startNode)
  )) throw new Error('无效或重复的原型起点')
  const trimmedDescription = typeof description === 'string' ? description.trim() : flow.description
  if (trimmedDescription !== undefined && !validFlowDescription(trimmedDescription))
    throw new Error('无效的流程描述')
  const prototype = doc.prototype
  if (!prototype) throw new Error('原型流程已不存在')
  const assignDescription = (target: PrototypeFlow) => {
    if (trimmedDescription) target.description = trimmedDescription
    else delete target.description
  }
  if (id) {
    const target = prototype.flows?.find(item => item.id === id)
    if (!target) throw new Error('原型流程已不存在')
    Object.assign(target, { name: trimmedName, startNode })
    assignDescription(target)
  } else {
    const target: PrototypeFlow = { id: uid(), name: trimmedName, startNode }
    assignDescription(target)
    ;(prototype.flows ??= []).unshift(target)
    delete prototype.startNode
  }
}

export function removePrototypeFlow(doc: DesignDocument, pageId: string, id: string) {
  if (isProtectedPage(doc, pageId)) throw new Error('受保护页面无法编辑原型流程')
  const flow = prototypeFlowsOnPage(doc, pageId).find(item => item.id === id)
  if (!flow) return
  if (isEffectivelyLocked(doc, flow.startNode)) throw new Error('起点画框已锁定，无法移除原型流程')
  const prototype = doc.prototype
  if (!prototype) return
  if (!id) delete prototype.startNode
  else if (prototype.flows) {
    prototype.flows = prototype.flows.filter(item => item.id !== id)
    if (!prototype.flows.length) delete prototype.flows
  }
}

function firstVisibleFrameOnPage(doc: DesignDocument, pageId: string): string | undefined {
  if (isProtectedPage(doc, pageId)) return undefined
  const page = doc.pages.find(item => item.id === pageId)
  if (!page) return undefined
  const seen = new Set<string>()
  const visit = (id: string, depth: number): string | undefined => {
    if (depth > 64 || seen.has(id)) return undefined
    seen.add(id)
    const node = doc.nodes[id]
    if (!node || !node.visible || node.instanceOrigin) return undefined
    if (node.kind === 'frame') {
      return !node.component && !node.componentSet ? node.id : undefined
    }
    if ((node.kind === 'section' || node.kind === 'group') && !node.componentSet) {
      for (const child of node.children) {
        const found = visit(child, depth + 1)
        if (found) return found
      }
    }
    return undefined
  }
  for (const id of page.children) {
    const found = visit(id, 0)
    if (found) return found
  }
  return undefined
}

function firstPresentationFrame(doc: DesignDocument, id: string, depth = 0): string | undefined {
  const node = doc.nodes[id]
  if (!node || !node.visible || depth > 8) return
  if (node.kind === 'frame' && !node.componentSet && !node.instanceOrigin) return id
  for (const child of node.children) {
    const found = firstPresentationFrame(doc, child, depth + 1)
    if (found) return found
  }
}

/** Play starts on a paintable frame. A component set is the container, not the screen. */
export function presentationFrame(doc: DesignDocument, pageId?: string, preferred?: string): string | undefined {
  const start = defaultPrototypeStart(doc, preferred, pageId)
  if (!start || !doc.nodes[start]) return start
  const painted = firstPresentationFrame(doc, start)
  if (painted) return painted
  const page = (pageId && doc.pages.find(item => item.id === pageId)) ||
    doc.pages.find(item => !isProtectedPage(doc, item.id)) ||
    doc.pages[0]
  for (const id of page?.children ?? []) {
    const found = firstPresentationFrame(doc, id)
    if (found) return found
  }
  return start
}

export function defaultPrototypeStart(doc: DesignDocument, preferred?: string, pageId?: string) {
  if (preferred !== undefined) return preferred
  const legacy = doc.prototype?.startNode
  const parents = allParents(doc)
  if (pageId) {
    if (isProtectedPage(doc, pageId)) return undefined
    const first = prototypeFlowsOnPage(doc, pageId)[0]
    if (first) return first.startNode
    if (legacy && ownerPage(doc, legacy, parents) === pageId) return legacy
    const frame = firstVisibleFrameOnPage(doc, pageId)
    if (frame) return frame
    const page = doc.pages.find(item => item.id === pageId)
    return page?.children.find(id => doc.nodes[id]?.visible)
  }
  if (legacy) {
    if (!doc.nodes[legacy]) return legacy
    const legacyPage = ownerPage(doc, legacy, parents)
    if (!legacyPage || !isProtectedPage(doc, legacyPage)) return legacy
  }
  for (const flow of doc.prototype?.flows ?? []) {
    if (!doc.nodes[flow.startNode]) continue
    const flowPage = ownerPage(doc, flow.startNode, parents)
    if (flowPage && !isProtectedPage(doc, flowPage)) return flow.startNode
  }
  const editablePages = doc.pages.filter(page => !isProtectedPage(doc, page.id))
  for (const page of editablePages) {
    const frame = firstVisibleFrameOnPage(doc, page.id)
    if (frame) return frame
  }
  for (const page of editablePages) {
    const visibleChild = page.children.find(id => doc.nodes[id]?.visible)
    if (visibleChild) return visibleChild
  }
  return undefined
}

export function invalidatedFlowStarts(before: DesignDocument, after: DesignDocument): string[] {
  const starts = new Set((before.prototype?.flows ?? []).map(flow => flow.startNode))
  const legacy = before.prototype?.startNode
  // Older imported documents may use a different kind of start marker.
  // Apply the frame contract only to a previously valid legacy frame start.
  if (legacy && after.prototype?.startNode === legacy) {
    const parents = allParents(before)
    const node = before.nodes[legacy]
    if (node?.kind === 'frame' && !node.componentSet && !node.instanceOrigin &&
        outerPrototypeFrame(before, legacy, parents) === legacy &&
        !hasComponentSetAncestor(before, legacy, parents)) starts.add(legacy)
  }
  if (!starts.size) return []
  const parents = allParents(after)
  return [...starts].filter(startNode => {
    const node = after.nodes[startNode]
    return !node || node.kind !== 'frame' || node.componentSet || node.instanceOrigin ||
      outerPrototypeFrame(after, startNode, parents) !== startNode ||
      hasComponentSetAncestor(after, startNode, parents)
  })
}

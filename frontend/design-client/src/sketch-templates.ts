import { remapPasteReplacePrototypeTarget } from './clipboard-semantics'
import { cloneValue } from './draft'
import { duplicateGraph } from './duplicate-graph'
import type { Editor } from './engine'
import { internalPageIds, isProtectedPage, protectedPageIds } from './fig-document'
import { interfacePreference } from './interface-preference'
import { framePlacementRight } from './frame-presets'
import { allParents, apply, bounds, boxPoints } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { isNodeOnProtectedPage, owningPageId, pruneSliceIncludedLayerIds, subtreeHasLockedNode } from './protected-page-guard'
import { sketchFrameAdjustsContent, sketchFrameContentPatches } from './sketch-frame-resize'
import { sketchTemplateSection, tileSketchSection } from './sketch-sections'

function hiddenNonLibraryPageIds(doc: DesignDocument): Set<string> {
  const hidden = new Set(internalPageIds(doc))
  const auxiliary = doc.designSystem?.sketchContainers?.sketchAuxiliaryPages
  if (auxiliary && typeof auxiliary === 'object' && !Array.isArray(auxiliary)) {
    for (const id of Object.keys(auxiliary)) hidden.add(id)
  }
  return hidden
}

/** Library records remain source definitions. Placing a template always
 * creates an independent editable graph, including authored grids and guides. */
export function sketchTemplates(doc:DesignDocument,graphic:boolean) {
  const byId = new Map<string, string>()
  for (const [key,lib] of Object.entries(doc.designSystem?.libraries??{}))
    for(const id of Object.values(lib.nodeMap)) byId.set(id,key)
  const nonLibraryHidden = hiddenNonLibraryPageIds(doc)
  const protectedPages = protectedPageIds(doc)
  const parents = allParents(doc)
  return Object.values(doc.nodes).flatMap(node=>{
    if (!node.sketchTemplate || !!node.graphic!==graphic || node.instanceOrigin || node.instance || node.component || node.componentSet) return []
    const library = byId.get(node.id)
    const pageId = owningPageId(doc, node.id, parents)
    if (pageId && nonLibraryHidden.has(pageId)) return []
    if (!library && pageId && protectedPages.has(pageId)) return []
    return [{node,library}]
  })
}

function isTemplateSourceAllowed(doc: DesignDocument, templateId: string): boolean {
  const source = doc.nodes[templateId]
  if (!source?.sketchTemplate || source.instanceOrigin || source.instance || source.component || source.componentSet) return false
  const pageId = owningPageId(doc, templateId, allParents(doc))
  if (pageId && hiddenNonLibraryPageIds(doc).has(pageId)) return false
  return true
}

export type SketchTemplateTargetGate = 'ready' | 'locked' | 'instance' | 'unavailable' | 'stale'
const templateMismatchText = {
  'zh-CN': '请为所选图层选择匹配的画框或图形模板',
  en: 'Choose a matching Frame or Graphic template for the selected layer',
} as const

function templateTargetLocked(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  const seen = new Set<string>()
  for (let current: string | undefined = id; current && doc.nodes[current]; current = parents.get(current)) {
    if (!seen.add(current)) return true
    if (doc.nodes[current].locked) return true
  }
  return subtreeHasLockedNode(doc, id)
}

function templateTargetPage(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>) {
  const seen = new Set<string>()
  let current = id
  while (doc.nodes[current]) {
    if (!seen.add(current)) return
    const parent = parents.get(current)
    if (!parent) return
    if (!doc.nodes[parent]) return parent
    current = parent
  }
}

/** Locate the owning component instance slot entry when `targetId` sits directly
 * inside a materialized slot host. Returns `null` if its direct parent is a
 * non-slot `instance` / `instanceOrigin` container that forbids structural edits. */
function findOwnedSlotEntry(
  doc: DesignDocument,
  targetId: string,
  parents: ReadonlyMap<string, string>,
): { ownerId: string; slotId: string } | null | undefined {
  const parentId = parents.get(targetId)
  const parent = parentId ? doc.nodes[parentId] : undefined
  if (!parent) return undefined
  if (parent.instance && !parent.instanceOrigin) return null
  if (!parent.instanceOrigin) return undefined
  const owner = doc.nodes[parent.instanceOrigin.owner]
  const spec = owner?.instance
  if (!owner || !spec?.slotContents) return null
  const compSlots = doc.nodes[spec.componentId]?.component?.slots
  for (const [slotId, roots] of Object.entries(spec.slotContents)) {
    if (compSlots?.[slotId]?.targetKey === parent.instanceOrigin.key && roots.includes(targetId)) {
      return { ownerId: owner.id, slotId }
    }
  }
  return null
}

function subtreeAllowedInComponentSlot(doc: DesignDocument, rootId: string): boolean {
  const stack = [rootId]
  const seen = new Set<string>()
  while (stack.length) {
    const id = stack.pop()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const layer = doc.nodes[id]
    if (!layer || layer.locked || layer.component || layer.componentSet || layer.kind === 'section' || (id === rootId && layer.kind === 'slice')) {
      return false
    }
    for (const childId of layer.children) stack.push(childId)
  }
  return true
}

/** Frame and Graphic containers can both be replaced by templates. Size preset
 * gates remain stricter because they only resize ordinary frames. */
export function sketchTemplateTargetGate(
  doc: DesignDocument,
  page: string,
  selection: readonly string[],
  parents: ReadonlyMap<string, string>,
  targetId?: string,
): SketchTemplateTargetGate {
  if (isProtectedPage(doc, page)) return 'locked'
  const id = targetId ?? (selection.length === 1 ? selection[0] : '')
  if (!id || selection.length !== 1 || selection[0] !== id) return targetId ? 'stale' : 'unavailable'
  const target = doc.nodes[id]
  if (!target || target.kind !== 'frame') return targetId ? 'stale' : 'unavailable'
  if (target.instance || target.instanceOrigin || target.component || target.componentSet) return 'instance'
  if (findOwnedSlotEntry(doc, id, parents) === null) return 'instance'
  if (isNodeOnProtectedPage(doc, id, parents) || templateTargetLocked(doc, id, parents)) return 'locked'
  if (templateTargetPage(doc, id, parents) !== page) return 'stale'
  return 'ready'
}

/** Replace a selected frame or graphic container with an independent editable
 * copy of a Frame/Graphic template while preserving its placement and size. */
export function replaceSketchTemplateWith(editor:Editor,templateId:string,targetId?:string) {
  const pageId=editor.state.page,generation=editor.sessionGeneration
  if (editor.readOnly || isProtectedPage(editor.state.doc, pageId) || editor.state.busy || editor.interactionActive ||
      !commitPendingEdits(editor) || editor.state.page!==pageId || editor.sessionGeneration!==generation) return
  const target=editor.state.doc.nodes[targetId ?? editor.state.selection[0] ?? '']
  const gate=sketchTemplateTargetGate(editor.state.doc,pageId,editor.state.selection,editor.parentMap(),targetId)
  const source=editor.authoredDocument.nodes[templateId]
  if (!target || gate!=='ready' || !isTemplateSourceAllowed(editor.authoredDocument, templateId) || !source ||
      !!source.graphic!==!!target.graphic) {
    const message = templateMismatchText[interfacePreference.getSnapshot().locale]
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    return
  }
  let placedId=''
  const result=editor.change(target.graphic ? '替换图形模板' : '替换画框模板',draft=>{
    const draftParents = allParents(draft)
    if (isProtectedPage(draft, pageId) || isNodeOnProtectedPage(draft, target.id, draftParents) || templateTargetLocked(draft, target.id, draftParents)) {
      throw new Error('目标图层已锁定或位于受保护页面')
    }
    const slotEntry = findOwnedSlotEntry(draft, target.id, draftParents)
    if (slotEntry === null) throw new Error('实例内部结构由主组件控制，请先分离实例')
    const graph:Record<string,DesignNode>={}
    const pending=[templateId]
    while(pending.length){
      const id=pending.pop()
      if (!id || graph[id] || !draft.nodes[id]) throw new Error('模板层级无效')
      graph[id]=draft.nodes[id]
      for(const child of graph[id].children) pending.push(child)
    }
    const oldIds=[target.id]
    for(let cursor=0;cursor<oldIds.length;cursor++){
      const current=draft.nodes[oldIds[cursor]]
      if(current) for(const child of current.children) oldIds.push(child)
    }
    const dup=duplicateGraph(draft,{nodes:graph,roots:[templateId],document:draft},{page:pageId})
    placedId=dup.roots[0]
    const clearQueue=[placedId], cleared=new Set<string>()
    while(clearQueue.length){
      const id=clearQueue.pop()
      if(!id || cleared.has(id)) continue
      cleared.add(id)
      const current=draft.nodes[id]
      if(!current) continue
      delete current.sketchTemplate
      for(const child of current.children) clearQueue.push(child)
    }
    if (slotEntry && !subtreeAllowedInComponentSlot(draft, placedId)) {
      throw new Error('模板内容包含无法置入组件插槽的图层')
    }
    const page=draft.pages.find(p=>p.id===pageId)
    let siblings:string[]|undefined=page?.children
    let index=siblings?.indexOf(target.id) ?? -1
    if(index<0){
      for(const candidate of Object.values(draft.nodes)){
        const at=candidate.children.indexOf(target.id)
        if(at>=0){ siblings=candidate.children; index=at; break }
      }
    }
    if(!siblings || index<0) throw new Error('无法定位所选模板容器')
    const pageChildren=page?.children
    if(pageChildren){
      const appended=pageChildren.indexOf(placedId)
      if(appended>=0) pageChildren.splice(appended,1)
    }
    siblings[index]=placedId
    if (slotEntry) {
      const slotRoots = draft.nodes[slotEntry.ownerId]?.instance?.slotContents?.[slotEntry.slotId]
      if (slotRoots) {
        const slotIndex = slotRoots.indexOf(target.id)
        if (slotIndex >= 0) slotRoots[slotIndex] = placedId
      }
    }
    const placed=draft.nodes[placedId]
    const [a,b,c,d,x,y]=target.transform
    placed.transform=[a,b,c,d,x,y]
    placed.locked=false
    placed.visible=true
    if (target.exportSettings?.length) placed.exportSettings = cloneValue(target.exportSettings)
    if (target.devStatus !== undefined) placed.devStatus = cloneValue(target.devStatus)
    if(placed.width!==target.width||placed.height!==target.height){
      const nextWidth=target.width,nextHeight=target.height
      const contentPatches=!sketchFrameAdjustsContent(draft,placed)
        ? sketchFrameContentPatches(draft,placedId,{width:nextWidth,height:nextHeight})
        : undefined
      placed.width=nextWidth
      placed.height=nextHeight
      if(contentPatches) for(const [childId,patch] of Object.entries(contentPatches)){
        const child=draft.nodes[childId]
        if(child) Object.assign(child,patch)
      }
    }
    remapPasteReplacePrototypeTarget(draft, target.id, placedId)
    if (draft.reviews?.length) {
      for (const review of draft.reviews) {
        if (review.nodeId === target.id) review.nodeId = placedId
      }
    }
    pruneSliceIncludedLayerIds(draft, new Set(oldIds), new Map([[target.id, placedId]]))
    for(const oldId of oldIds) delete draft.nodes[oldId]
    if(draft.prototype?.interactions){
      for(const oldId of oldIds) delete draft.prototype.interactions[oldId]
    }
  })
  if(result.status!=='committed')return
  editor.select([placedId])
  editor.set({tool:'select'})
  editor.requestReveal([placedId])
  return placedId
}

export function placeSketchTemplate(editor:Editor,templateId:string,options?:{swap?:boolean}) {
  const pageId=editor.state.page, generation=editor.sessionGeneration
  if (editor.readOnly || isProtectedPage(editor.state.doc, pageId) || editor.state.busy || editor.interactionActive ||
      !commitPendingEdits(editor) || editor.state.page!==pageId || editor.sessionGeneration!==generation) return
  const source=editor.authoredDocument.nodes[templateId]
  if (!isTemplateSourceAllowed(editor.authoredDocument, templateId) || !source) {
    editor.notify(interfacePreference.getSnapshot().locale === 'en'
      ? 'This template is no longer available'
      : '该模板已不可用')
    return
  }
  const section=sketchTemplateSection(editor)
  let placedId=''
  const result=editor.change('置入画框模板',draft=>{
    const graph:Record<string,DesignNode>={}
    const pending=[templateId]
    while(pending.length){
      const id=pending.pop()!
      if (graph[id] || !draft.nodes[id]) throw new Error('画框模板层级无效')
      graph[id]=draft.nodes[id]
      for(const child of graph[id].children) pending.push(child)
    }
    const right=section?0:framePlacementRight(draft,pageId)
    let anchorY=0
    if(!section && Number.isFinite(right)) {
      const page=draft.pages.find(p=>p.id===pageId)
      let maxRight=-Infinity
      for(const rootId of page?.children ?? []) {
        const root=draft.nodes[rootId]
        if(!root) continue
        const box=bounds(boxPoints({x:0,y:0,width:root.width,height:root.height}).map(pt=>apply(root.transform,pt)))
        if(Number.isFinite(box.x) && Number.isFinite(box.y) && box.x+box.width>=maxRight) {
          maxRight=box.x+box.width
          anchorY=box.y
        }
      }
    }
    const dup=duplicateGraph(draft,{nodes:graph,roots:[templateId],document:draft},{page:pageId})
    placedId=dup.roots[0]
    const clearQueue=[placedId]
    const cleared=new Set<string>()
    while(clearQueue.length){
      const id=clearQueue.pop()!
      if(cleared.has(id)) continue
      cleared.add(id)
      const n=draft.nodes[id]
      if(!n) continue
      delete n.sketchTemplate
      for(const child of n.children) clearQueue.push(child)
    }
    const placed=draft.nodes[placedId]
    placed.locked=false
    placed.visible=true
    if (options?.swap && Number.isFinite(placed.width + placed.height) && placed.width > 0 && placed.height > 0 && placed.width !== placed.height) {
      const nextWidth = placed.height
      const nextHeight = placed.width
      const contentPatches = !sketchFrameAdjustsContent(draft, placed)
        ? sketchFrameContentPatches(draft, placedId, { width: nextWidth, height: nextHeight })
        : undefined
      placed.width = nextWidth
      placed.height = nextHeight
      if (contentPatches) {
        for (const [childId, patch] of Object.entries(contentPatches)) {
          const child = draft.nodes[childId]
          if (child) Object.assign(child, patch)
        }
      }
    }
    const [a,b,c,d]=source.transform
    if(section){
      const page=draft.pages.find(p=>p.id===pageId)!
      page.children.splice(page.children.indexOf(placedId),1)
      draft.nodes[section].children.push(placedId)
      placed.transform=[a,b,c,d,0,0]
      tileSketchSection(draft,section,[placedId])
    } else {
      const targetX=Number.isFinite(right)?right+64:0
      const targetY=Number.isFinite(right)?anchorY:0
      const box=bounds(boxPoints({x:0,y:0,width:placed.width,height:placed.height}).map(pt=>apply([a,b,c,d,0,0],pt)))
      placed.transform=[a,b,c,d,targetX-box.x,targetY-box.y]
    }
  })
  if(result.status!=='committed')return
  editor.select([placedId])
  editor.set({tool:'select'})
  editor.requestReveal([placedId])
  return placedId
}

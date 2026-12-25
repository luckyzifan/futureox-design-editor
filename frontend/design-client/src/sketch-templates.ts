import { duplicateGraph } from './duplicate-graph'
import type { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { framePlacementRight } from './frame-presets'
import { apply, bounds, boxPoints } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { sketchFrameAdjustsContent, sketchFrameContentPatches } from './sketch-frame-resize'
import { sketchTemplateSection, tileSketchSection } from './sketch-sections'

/** Library records remain source definitions. Placing a template always
 * creates an independent editable graph, including authored grids and guides. */
export function sketchTemplates(doc:DesignDocument,graphic:boolean) {
  const byId = new Map<string, string>()
  for (const [key,lib] of Object.entries(doc.designSystem?.libraries??{}))
    for(const id of Object.values(lib.nodeMap)) byId.set(id,key)
  return Object.values(doc.nodes).flatMap(node=>
    node.sketchTemplate && !!node.graphic===graphic && !node.instanceOrigin && !node.instance && !node.component && !node.componentSet
      ? [{node,library:byId.get(node.id)}] : [])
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
  return false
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

/** Frame and Graphic containers can both be replaced by templates. Size preset
 * gates remain stricter because they only resize ordinary frames. */
export function sketchTemplateTargetGate(
  doc: DesignDocument,
  page: string,
  selection: readonly string[],
  parents: ReadonlyMap<string, string>,
  targetId?: string,
): SketchTemplateTargetGate {
  const id = targetId ?? (selection.length === 1 ? selection[0] : '')
  if (!id || selection.length !== 1 || selection[0] !== id) return targetId ? 'stale' : 'unavailable'
  const target = doc.nodes[id]
  if (!target || target.kind !== 'frame') return targetId ? 'stale' : 'unavailable'
  if (target.instance || target.instanceOrigin || target.component || target.componentSet) return 'instance'
  if (templateTargetLocked(doc, id, parents)) return 'locked'
  if (templateTargetPage(doc, id, parents) !== page) return 'stale'
  return 'ready'
}

/** Replace a selected frame or graphic container with an independent editable
 * copy of a Frame/Graphic template while preserving its placement and size. */
export function replaceSketchTemplateWith(editor:Editor,templateId:string,targetId?:string) {
  const pageId=editor.state.page,generation=editor.sessionGeneration
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor) ||
      editor.state.page!==pageId || editor.sessionGeneration!==generation) return
  const target=editor.state.doc.nodes[targetId ?? editor.state.selection[0] ?? '']
  const gate=sketchTemplateTargetGate(editor.state.doc,pageId,editor.state.selection,editor.parentMap(),targetId)
  const source=editor.authoredDocument.nodes[templateId]
  if (!target || gate!=='ready' || !source?.sketchTemplate || source.instanceOrigin || source.instance || source.component ||
      !!source.graphic!==!!target.graphic) {
    const message = templateMismatchText[interfacePreference.getSnapshot().locale]
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    return
  }
  let placedId=''
  const result=editor.change(target.graphic ? '替换图形模板' : '替换画框模板',draft=>{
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
    const placed=draft.nodes[placedId]
    const [a,b,c,d,x,y]=target.transform
    placed.transform=[a,b,c,d,x,y]
    placed.locked=false
    placed.visible=true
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
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor) ||
      editor.state.page!==pageId || editor.sessionGeneration!==generation) return
  const source=editor.authoredDocument.nodes[templateId]
  if (!source?.sketchTemplate || source.instanceOrigin || source.instance || source.component) {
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

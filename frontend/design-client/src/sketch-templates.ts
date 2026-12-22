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

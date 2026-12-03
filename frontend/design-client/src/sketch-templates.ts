import { duplicateGraph } from './duplicate-graph'
import type { Editor } from './engine'
import { framePlacementRight } from './frame-presets'
import type { DesignDocument, DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { sketchTemplateSection, tileSketchSection } from './sketch-sections'

/** Library records remain source definitions. Placing a template always
 * creates an independent editable graph, including authored grids and guides. */
export function sketchTemplates(doc:DesignDocument,graphic:boolean) {
  const byId = new Map<string, string>()
  for (const [key,lib] of Object.entries(doc.designSystem?.libraries??{}))
    for(const id of Object.values(lib.nodeMap)) byId.set(id,key)
  return Object.values(doc.nodes).flatMap(node=>
    node.sketchTemplate && !!node.graphic===graphic && !node.instanceOrigin && !node.instance && !node.component
      ? [{node,library:byId.get(node.id)}] : [])
}

export function placeSketchTemplate(editor:Editor,templateId:string) {
  const pageId=editor.state.page, generation=editor.sessionGeneration
  if (editor.state.busy || editor.interactionActive || !commitPendingEdits(editor) ||
      editor.state.page!==pageId || editor.sessionGeneration!==generation) return
  const source=editor.authoredDocument.nodes[templateId]
  if (!source?.sketchTemplate || source.instanceOrigin || source.instance || source.component) return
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
    const dup=duplicateGraph(draft,{nodes:graph,roots:[templateId],document:draft},{page:pageId})
    placedId=dup.roots[0]
    const placed=draft.nodes[placedId]
    delete placed.sketchTemplate
    placed.locked=false
    placed.visible=true
    placed.transform=[1,0,0,1,Number.isFinite(right)?right+64:0,0]
    if(section){
      const page=draft.pages.find(p=>p.id===pageId)!
      page.children.splice(page.children.indexOf(placedId),1)
      draft.nodes[section].children.push(placedId)
      placed.transform=[1,0,0,1,0,0]
      tileSketchSection(draft,section,[placedId])
    } else if(Number.isFinite(right)) placed.transform[5]=source.transform[5]
  })
  if(result.status!=='committed')return
  editor.select([placedId])
  editor.set({tool:'select'})
  editor.requestReveal([placedId])
  return placedId
}

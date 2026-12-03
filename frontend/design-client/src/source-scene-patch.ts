import type { DesignDocument, DesignNode, VectorGeometry } from './model'
import { equalValue, peekChangedNodes } from './document-patch'
import { emptySystem } from './design-system'
import { sketchPageColor } from './sketch-page-color'

export type SourceNodeEdit={patch:Record<string,unknown>;geometryScale?:[number,number];variantCatalog?:{properties:string;inactive?:string}}
// This is a transport proof, not a second mutation implementation. The native
// source owner applies and validates the actual f64 geometry operation.
function scaled(a:VectorGeometry,b:VectorGeometry,sx:number,sy:number):boolean{
  if(a.fillRule!==b.fillRule||(a.stroke===undefined)!==(b.stroke===undefined))return false
  const pairs=[[a.fill,b.fill],...(a.stroke&&b.stroke?[[a.stroke,b.stroke]]:[])]
  return pairs.every(([old,next])=>old.length===next.length&&old.every((command,i)=>{
    const value=next[i]
    if(command==='close'||value==='close')return command===value
    const [key,coords]=Object.entries(command)[0],entry=Object.entries(value)[0]
    return key===entry[0]&&coords.length===entry[1].length&&coords.every((v:number,j:number)=>Object.is(v*(j%2?sy:sx),entry[1][j]))
  }))
}
export function sourceNodeEdit(before:DesignNode,after:DesignNode):SourceNodeEdit|null{
  const patch:Record<string,unknown>={}
  for(const key of new Set([...Object.keys(before),...Object.keys(after)])){
    const a=before[key as keyof DesignNode],b=after[key as keyof DesignNode]
    if(!Object.is(a,b)&&!equalValue(a,b))patch[key]=b??(key==='componentSet'?false:null)
  }
  // Boolean output geometry is derived from the retained operands. Persist
  // the authored operand edits, not a materialized network/render-cache blob.
  if(before.booleanOperation&&before.booleanOperation===after.booleanOperation&&equalValue(before.children,after.children)){
    delete patch.network;delete patch.vectorGeometry
  }
  if(!Object.keys(patch).length)return null
  const sx=after.width/before.width,sy=after.height/before.height
  if(patch.vectorGeometry&&before.vectorGeometry&&after.vectorGeometry&&[sx,sy].every(v=>Number.isFinite(v)&&v>0)&&scaled(before.vectorGeometry,after.vectorGeometry,sx,sy)){
    delete patch.vectorGeometry
    return {patch,geometryScale:[sx,sy]}
  }
  return {patch}
}

type Metadata = Record<string,{bindings?:Record<string,string>}>
type Header = Omit<DesignDocument,'nodes'>
type PageColors = Record<string,{canvasColor?:ReturnType<typeof sketchPageColor>}>
const colors = (header:Header) => header.designSystem?.sketchContainers?.sketchPageMetadata as PageColors | undefined
function withoutPageColor(header:Header, pageId:string) {
  const system = header.designSystem ?? emptySystem()
  const containers = {...system.sketchContainers}
  const metadata = { ...colors(header) }, page = { ...metadata[pageId] }
  delete page.canvasColor
  if (Object.keys(page).length) metadata[pageId]=page
  else delete metadata[pageId]
  if (Object.keys(metadata).length) containers.sketchPageMetadata=metadata
  else delete containers.sketchPageMetadata
  return { ...header, schemaVersion: Math.max(header.schemaVersion,4),
    pages: header.pages.map((page,i) => i ? page : {...page,background:''}),
    designSystem:{ ...system,sketchContainers:containers } }
}

const structureError='此页面会话支持已有图层的属性编辑；结构修改请先撤销，再进入局部对象编辑。'

/** Persist only known property changes. Compare all remaining document
 * metadata with the baseline before sending anything to the source host. */
export function sourceSceneEdits(before: DesignDocument, after: DesignDocument) {
  const changes:Record<string,SourceNodeEdit> = {}
  for (const [id,node] of Object.entries(peekChangedNodes(before,after))) {
    if (!node) throw Error(structureError)
    const previous = before.nodes[id]
    if (!previous) throw Error('新增图层需要局部对象编辑会话。')
    const edit = sourceNodeEdit(previous,node)
    if (edit) changes[id] = edit
  }
  const {nodes:_a,...old} = before, {nodes:_b,...next} = after
  const oldNodes = old.designSystem?.sketchContainers?.nodeMetadata as Metadata | undefined
  const newNodes = next.designSystem?.sketchContainers?.nodeMetadata as Metadata | undefined
  if (oldNodes && newNodes && oldNodes !== newNodes) {
    const checked = {...newNodes}
    for (const [id,entry] of Object.entries(newNodes)) {
      const a=oldNodes[id]?.bindings, b=entry?.bindings
      if (!a?.sketchVariantProperties || !b?.sketchVariantProperties || a===b) continue
      if (a.sketchVariantProperties===b.sketchVariantProperties && a.sketchInactiveVariantSpecs===b.sketchInactiveVariantSpecs) continue
      const fields:Record<string,string> = {...b,sketchVariantProperties:a.sketchVariantProperties}
      if (a.sketchInactiveVariantSpecs !== undefined) fields.sketchInactiveVariantSpecs = a.sketchInactiveVariantSpecs
      else delete fields.sketchInactiveVariantSpecs
      checked[id] = {...entry,bindings:fields}
      const change = changes[id] ??= {patch:{}}
      change.variantCatalog = {properties:b.sketchVariantProperties,inactive:b.sketchInactiveVariantSpecs}
    }
    next.designSystem = {...next.designSystem!, sketchContainers:{...next.designSystem!.sketchContainers,nodeMetadata:checked}}
  }
  const page = after.pages[0], a=colors(old)?.[page.id]?.canvasColor, b=colors(next)?.[page.id]?.canvasColor
  if (before.pages[0].background !== page.background || !equalValue(a,b)) {
    if (!equalValue(withoutPageColor(old,page.id), withoutPageColor(next,page.id))) throw Error(structureError)
    const value = sketchPageColor(after,page)
    return { nodes: changes, pageColor:{ pageId:page.id, background:page.background, value:b || value.enabled ? value : null } }
  }
  if (!equalValue(old,next) && JSON.stringify(old)!==JSON.stringify(next)) throw Error(structureError)
  return changes
}

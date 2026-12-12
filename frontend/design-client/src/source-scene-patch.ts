import type { DesignDocument, DesignNode, VectorGeometry } from './model'
import { equalValue, peekChangedNodes } from './document-patch'
import { emptySystem } from './design-system'
import { sketchPageColor } from './sketch-page-color'
import { remapInstance } from './components'
import { sketchExportPresetBindings } from './sketch-node-bindings'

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

/** A materialized instance has no native child records. Check every child
 * against its real template before omitting the generated subtree. Authored
 * slot content, a missing source or an unrelated child must still fail. */
function swapChildren(doc:DesignDocument, owners:Set<string>) {
  const generated=new Map<string,string>()
  for (const owner of owners) {
    const instance=doc.nodes[owner]
    const source=doc.nodes[instance.instance!.componentId]
    if (!source?.component) throw Error(structureError)
    function visit(ids:string[],expected:string[],prefix:string) {
      if (ids.length!==expected.length) throw Error(structureError)
      for (const [index,id] of ids.entries()) {
        const layer=doc.nodes[id], origin=layer?.instanceOrigin
        const source=doc.nodes[expected[index]]
        const path=prefix+(source?.componentKey || source?.id)
        if (!source || !origin || origin.owner!==owner || origin.source!==source.id ||
            origin.key!==path || generated.has(id) || !!layer.instance!==!!source.instance)
          throw Error(structureError)
        generated.set(id,owner)
        const target=layer.instance ? doc.nodes[layer.instance.componentId] : source
        if (!target || layer.instance && !target.component) throw Error(structureError)
        visit(layer.children,target.children,layer.instance ? path+'/' : prefix)
      }
    }
    visit(instance.children,source.children,'')
  }
  return generated
}

/** Persist only known property changes. Compare all remaining document
 * metadata with the baseline before sending anything to the source host. */
export function sourceSceneEdits(before: DesignDocument, after: DesignDocument) {
  const changes:Record<string,SourceNodeEdit> = {}
  const edits = Object.entries(peekChangedNodes(before,after))
  const swaps = new Set<string>()
  for (const [id,node] of edits) {
    const old=before.nodes[id]
    if (!old?.instance || !node?.instance || old.instanceOrigin || node.instanceOrigin ||
        old.instance.componentId===node.instance.componentId) continue
    const remapped=remapInstance(before,old.instance,node.instance.componentId,'zh-CN')
    if (!equalValue(remapped,node.instance)) throw Error(structureError)
    swaps.add(id)
  }
  const oldGenerated=swapChildren(before,swaps), nextGenerated=swapChildren(after,swaps)
  for (const [id,node] of edits) {
    const previous = before.nodes[id]
    const owner=oldGenerated.get(id) ?? nextGenerated.get(id)
    if (owner) {
      if ((previous && oldGenerated.get(id)!==owner) || (node && nextGenerated.get(id)!==owner))
        throw Error(structureError)
      continue
    }
    if (!node) throw Error(structureError)
    if (!previous) throw Error('新增图层需要局部对象编辑会话。')
    const edit = sourceNodeEdit(previous,node)
    if (edit && swaps.has(id)) {
      delete edit.patch.children
      // Template paint and labels on a resolved instance are derived. Keep
      // actual pose, tint and any other independent placement edits.
      const oldSource=before.nodes[previous.instance!.componentId], source=after.nodes[node.instance!.componentId]
      for (const key of ['name','radii','smoothing','clip','strokes','exportSettings'] as const)
        if (equalValue(previous[key],oldSource[key]) && equalValue(node[key],source[key])) delete edit.patch[key]
      const localFills=(n:DesignNode)=>n.fills.filter(p=>p.id!=='sketch-master-style-fill' && p.id!=='sketch-symbol-background')
      if (equalValue(localFills(previous),localFills(node))) delete edit.patch.fills
    }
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


/** Structural saves contain changed authored nodes from the current view.
 * A page edit also carries the order of roots owned by that window. */
export function sourceSubtreeEdits(before: DesignDocument, after: DesignDocument, root: string, page = false) {
  const oldRoots = before.pages[0]?.children
  const nextRoots = after.pages[0]?.children
  if (!oldRoots || !nextRoots || (!page && (oldRoots.length !== 1 || oldRoots[0] !== root)))
    return undefined
  const changes = peekChangedNodes(before, after)
  const changedRoots = page && !equalValue(oldRoots, nextRoots)
  if (!changedRoots && !Object.entries(changes).some(([id, node]) => !node || !before.nodes[id]))
    return undefined
  const { nodes: omittedBefore, ...beforeHeader } = before
  const { nodes: omittedAfter, ...afterHeader } = after
  if (page) {
    beforeHeader.pages = beforeHeader.pages.map((entry, index) => index === 0 ? { ...entry, children: [] } : entry)
    afterHeader.pages = afterHeader.pages.map((entry, index) => index === 0 ? { ...entry, children: [] } : entry)
  }
  const subtree: typeof changes = Object.create(null)
  const nodePatches: Record<string, { set: Record<string, unknown>; remove?: string[] }> = Object.create(null)
  const copiedExportMetadata: Record<string, Record<string, string>> = Object.create(null)
  const metadata = afterHeader.designSystem?.sketchContainers?.nodeMetadata as Metadata | undefined
  for (const [id, next] of Object.entries(changes)) {
    const previous = before.nodes[id]
    if (!previous || !next) {
      subtree[id] = next
      const entry = next && metadata?.[id]
      if (entry?.bindings && Object.keys(entry).length === 1 &&
          Object.keys(entry.bindings).every(key => sketchExportPresetBindings.some(allowed => allowed === key)))
        copiedExportMetadata[id] = entry.bindings
      continue
    }
    // Keep the native record's untouched fields, including values that
    // received different serialization defaults in the working editor.
    const oldFields = previous as Record<string, unknown>
    const fields = next as Record<string, unknown>
    const set: Record<string, unknown> = Object.create(null)
    const remove: string[] = []
    for (const field of new Set([...Object.keys(oldFields), ...Object.keys(fields)])) {
      if (equalValue(oldFields[field], fields[field])) continue
      if (fields[field] === undefined) remove.push(field)
      else set[field] = fields[field]
    }
    if (Object.keys(set).length || remove.length)
      nodePatches[id] = { set, ...(remove.length ? { remove } : {}) }
  }
  const copiedIds = Object.keys(copiedExportMetadata)
  if (copiedIds.length) {
    const baselineMetadata = beforeHeader.designSystem?.sketchContainers?.nodeMetadata
    const remainingMetadata = { ...metadata }
    for (const id of copiedIds) delete remainingMetadata[id]
    const sketchContainers = { ...afterHeader.designSystem!.sketchContainers }
    if (baselineMetadata || Object.keys(remainingMetadata).length) sketchContainers.nodeMetadata = remainingMetadata
    else delete sketchContainers.nodeMetadata
    afterHeader.designSystem = { ...afterHeader.designSystem!, sketchContainers }
  }
  if (!equalValue(beforeHeader, afterHeader))
    throw Error('请在当前源对象内编辑图层，保留页面设置。')
  return { subtree, ...(Object.keys(nodePatches).length ? { nodePatches } : {}),
    ...(copiedIds.length ? { copiedExportMetadata } : {}), ...(page ? { pageRoots: nextRoots } : {}) }
}

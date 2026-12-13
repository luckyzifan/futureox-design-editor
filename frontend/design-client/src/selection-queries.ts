import { variantOwner } from './sketch-variants'
import type { UiMode } from './interface-preference'
import { readSketchNodeBinding } from './sketch-node-bindings'
import type {DesignDocument,DesignNode} from './model'
import {allParents,scene,type ParentMap} from './geometry'
import {marqueeScope} from './selection-hierarchy'
export type SelectionQuery='fill'|'stroke'|'effect'|'text'|'font'|'instance'|'properties'|'matching'|'inverse'
function normalized(value:unknown):unknown {
  if(Array.isArray(value))return value.map(normalized)
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='id').sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,normalized(v)]))
  return value
}
/** Only paints the canvas actually shows may match. A hidden entry is not an
 * authored appearance the user can point at. */
function visibleEntries<T extends {visible?: boolean}>(items:readonly T[]):T[] {
  return items.filter(item=>item.visible!==false)
}
function normalizeColorValue(value: string | undefined): string | undefined {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : value
}
function normalizePaintValue(p: DesignNode['fills'][number]) {
  return {
    ...p,
    color: normalizeColorValue(p.color),
    ...(p.stops ? { stops: p.stops.map(stop => ({ ...stop, color: normalizeColorValue(stop.color)! })) } : {}),
    ...(p.mesh ? { mesh: { ...p.mesh, points: p.mesh.points.map(pt => ({ ...pt, color: normalizeColorValue(pt.color)! })) } } : {}),
  }
}
function entryBindings(bindings: Record<string, string> | undefined, prefix: string) {
  if (!bindings) return undefined
  const entries = Object.entries(bindings)
    .filter(([key]) => key === prefix || key.startsWith(prefix + '.'))
    .map(([key, value]) => [key.slice(prefix.length), value] as const)
    .sort(([a], [b]) => a.localeCompare(b))
  return entries.length ? entries : undefined
}
function signature(n:DesignNode,kind:SelectionQuery){
  switch(kind){
    case 'fill':{
      const fills=n.fills
        .map((p,index)=>p.visible===false?null:[normalizePaintValue(p),entryBindings(n.bindings,`fills.${index}`)] as const)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      // An absent appearance is no shared trait: matching it page-wide would
      // select every container, group and text that simply has no fill.
      return fills.length||n.styleRefs?.fills?[fills,n.styleRefs?.fills]:undefined
    }
    case 'stroke':{
      const strokes=n.strokes
        .map((s,index)=>s.visible===false?null:[{...s,paint:normalizePaintValue(s.paint)},entryBindings(n.bindings,`strokes.${index}`)] as const)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      return strokes.length||n.styleRefs?.strokes?[strokes,n.styleRefs?.strokes]:undefined
    }
    case 'effect':{
      const effects=n.effects
        .map((e,index)=>e.visible===false?null:[{...e,color:normalizeColorValue(e.color)},entryBindings(n.bindings,`effects.${index}`)] as const)
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
      return effects.length||n.styleRefs?.effects?[effects,n.styleRefs?.effects]:undefined
    }
    case 'font':{
      if(n.kind!=='text')return undefined
      const baseFont=n.textStyle?.fontId||'default'
      const baseWeight=n.textStyle?.weight||400
      const baseItalic=!!n.textStyle?.italic
      const runFonts=(n.textRuns??[])
        .map(r=>[r.fontId||baseFont,r.weight??baseWeight,r.italic??baseItalic] as const)
        .filter(([font,weight,italic])=>font!==baseFont||weight!==baseWeight||italic!==baseItalic)
      return [baseFont,baseWeight,baseItalic,runFonts.length?runFonts:undefined]
    }
    case 'text':return n.kind==='text'?[n.fontSize,n.textStyle,n.textRuns?.map(r=>({...r,start:undefined,end:undefined}))]:undefined
    case 'instance':return n.instance?.componentId
    // Appearance only: two equal-looking layers match regardless of size.
    default:return [n.kind,n.opacity,n.blend,visibleEntries(n.fills).map(normalizePaintValue),visibleEntries(n.strokes).map(s=>({...s,paint:normalizePaintValue(s.paint)})),visibleEntries(n.effects).map(e=>({...e,color:normalizeColorValue(e.color)})),
      n.radii,n.smoothing,n.fontSize,n.textStyle,n.bindings,n.styleRefs]
  }
}
/** Matching objects share their named/type path below a top-level container.
 * Occurrence indices disambiguate siblings and sections constrain the scope. */
export type MatchingKeyCache={keys:Map<string,string|undefined>;twins:Map<string,Map<string,number>>}
export function createMatchingKeyCache():MatchingKeyCache{return{keys:new Map(),twins:new Map()}}
function twinIndex(d:DesignDocument,parent:string,id:string,cache?:MatchingKeyCache):number{
  const n=d.nodes[id]
  if(!cache)return d.nodes[parent].children.filter(child=>d.nodes[child].kind===n.kind&&d.nodes[child].name===n.name).indexOf(id)
  let table=cache.twins.get(parent)
  if(!table){
    table=new Map();const counts=new Map<string,number>()
    for(const child of d.nodes[parent].children){
      const item=d.nodes[child],key=`${item.kind}\0${item.name}`,index=counts.get(key)??0
      counts.set(key,index+1);table.set(child,index)
    }
    cache.twins.set(parent,table)
  }
  return table.get(id)??-1
}
function matchingPathPart(d: DesignDocument, parent: string, id: string, cache: MatchingKeyCache | undefined, matchTextStyle: boolean) {
  const node = d.nodes[id]
  return matchTextStyle
    ? ['text-style', normalized(signature(node, 'text'))]
    : [node.kind, node.name, twinIndex(d, parent, id, cache)]
}

function hierarchyKey(d:DesignDocument,id:string,parents:ParentMap,cache?:MatchingKeyCache, matchTextStyle = false):string|undefined{
  if(!matchTextStyle&&cache?.keys.has(id))return cache.keys.get(id)
  const path:unknown[]=[],section=(()=>{let p=parents.get(id);while(p&&d.nodes[p]){if(d.nodes[p].kind==='section')return p;p=parents.get(p)}return null})()
  let current=id
  while(true){
    const parent=parents.get(current)
    if(!parent||!d.nodes[parent]||d.nodes[parent].kind==='section')break
    path.unshift(matchingPathPart(d,parent,current,cache,matchTextStyle && current === id));current=parent
  }
  const result=path.length?JSON.stringify([section,path]):undefined
  if (!matchTextStyle) cache?.keys.set(id,result)
  return result
}
export function matchingLayerKey(d:DesignDocument,id:string,parents:ParentMap=allParents(d),cache?:MatchingKeyCache){
  return d.nodes[id]?hierarchyKey(d,id,parents,cache):undefined
}
export function selectionHasMatchingLayers(d:DesignDocument,selected:readonly string[],parents:ParentMap=allParents(d)){
  return selected.some(id=>matchingLayerKey(d,id,parents)!==undefined)
}
/** Deepest hit at or below the shallow target that matches the current nested selection. */
export function shiftMatchingClickTarget(d:DesignDocument,page:string,selected:readonly string[],shallowId:string|null,leafId:string|null,parents:ParentMap=allParents(d)):string|null{
  if(!shallowId||!leafId||leafId===shallowId)return shallowId
  const keys=new Set(selected.map(id=>matchingLayerKey(d,id,parents)).filter((key):key is string=>!!key))
  if(!keys.size)return shallowId
  const seen=new Set<string>()
  let at:string|undefined=leafId
  while(at&&!seen.has(at)){
    seen.add(at)
    const key=matchingLayerKey(d,at,parents)
    if(key&&keys.has(key))return at
    if(at===shallowId)break
    const parent=parents.get(at)
    if(!parent||parent===page||!d.nodes[parent])break
    at=parent
  }
  return shallowId
}
/** In Sketch, subsections organize variant sources. They are outside the
 * compared layer path, and never broaden the search to another set. */
function variantMatchingKey(d:DesignDocument,id:string,parents:ParentMap,cache:MatchingKeyCache,matchTextStyle = false) {
  const path:unknown[]=[]
  let current=id
  while (true) {
    const node=d.nodes[current]
    if (node.component) {
      const owner=variantOwner(d,current,parents)
      return owner?.componentSet && path.length ? JSON.stringify(['variant',owner.id,path]) : undefined
    }
    const parent=parents.get(current)
    if (!parent || !d.nodes[parent]) return
    path.push(matchingPathPart(d,parent,current,cache,matchTextStyle && current === id))
    current=parent
  }
}
function automaticallyNamedText(d: DesignDocument, id: string) {
  const node = d.nodes[id]
  if (node?.kind !== 'text') return false
  const firstLine = node.text.split(/\r?\n/,1)[0].trim()
  if (!firstLine || node.name !== firstLine) return false
  const raw = readSketchNodeBinding(d,node,'sketchLayerFlags')
  if (raw === undefined) return true
  try {
    const flags = JSON.parse(raw)
    return !!flags && typeof flags === 'object' && !Array.isArray(flags) && flags.nameIsFixed !== true
  } catch {
    return false
  }
}

export function querySelection(d:DesignDocument,page:string,selected:string[],kind:SelectionQuery,mode?:UiMode):string[]{
  const entries=scene(d,page).filter(e=>!e.locked),ids=new Set(selected),parents=allParents(d)
  if(kind==='inverse'){
    // Invert inside the container the selection belongs to, not the page. A
    // locked or hidden selected child still scopes to its authored parent.
    const scope=marqueeScope(d,page,selected,parents,true)
    return entries.filter(e=>e.parent===scope&&!ids.has(e.id)).map(e=>e.id)
  }
  const cache=createMatchingKeyCache()
  const key=(id:string, matchTextStyle = false)=>kind!=='matching' ? signature(d.nodes[id],kind)
    : (mode==='sketch' ? variantMatchingKey(d,id,parents,cache,matchTextStyle) : undefined) ?? hierarchyKey(d,id,parents,cache,matchTextStyle)
  const keys = new Set<string>(), textKeys = new Set<string>()
  for (const id of selected) {
    if (!d.nodes[id]) continue
    // Sketch uses the formatting of an automatically named source text
    // layer. Candidate text names can be explicit, and multiple siblings
    // at the same relative level can match the same style.
    const textStyle = kind === 'matching' && mode === 'sketch' && automaticallyNamedText(d,id)
    const value = key(id,textStyle)
    if (value !== undefined) (textStyle ? textKeys : keys).add(JSON.stringify(normalized(value)))
  }
  if(!keys.size && !textKeys.size)return [...selected]
  return entries.filter(e=>{
    if (textKeys.size && d.nodes[e.id]?.kind === 'text') {
      const textKey = key(e.id,true)
      if (textKey !== undefined && textKeys.has(JSON.stringify(normalized(textKey)))) return true
    }
    if (!keys.size) return false
    const value=key(e.id)
    return value!==undefined&&keys.has(JSON.stringify(normalized(value)))
  }).map(e=>e.id)
}

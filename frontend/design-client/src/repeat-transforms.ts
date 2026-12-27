import { cloneValue } from './draft'
import { rebaseNodeAnimations } from './animation-rebase'
import { allParents, type ParentMap } from './geometry'
import { interfacePreference, type InterfaceLocale } from './interface-preference'
import { isEffectivelyLocked } from './layer-lock'
import { utf8ByteLength } from './shared/encoding'
import { clearNonLayoutSizing } from './layout-sizing'
import { node as createSceneNode, uid, type DesignDocument, type DesignNode, type Matrix, type Point } from './model'
import type { OperationStatus } from './operation-status-messages'
import { commitPendingEdits } from './pending-edits'
import { scenePoseSource } from './pose-document'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { readSliceIncludedLayerIds, setSliceIncludedLayerIds } from './slice-export-layers'
/** Total appearances includes the source. Transform = (T(delta) T(pivot)
 * R(radians) S(scale) T(-pivot))^i × source transform, in parent coordinates. */
export type RepeatTransform = { count: number; translation: Point; pivot: Point; rotation: number; scale: Point }
export const REPEAT_MAX_NODES = 16384, REPEAT_MAX_BYTES = 16 * 1024 * 1024
const mul=(a:Matrix,b:Matrix):Matrix=>[a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]]
const identity=():Matrix=>[1,0,0,1,0,0]
const finite=(v:unknown,max=1e7):v is number=>typeof v==='number'&&Number.isFinite(v)&&Math.abs(v)<=max
const point=(v:unknown):v is Point=>!!v&&typeof v==='object'&&Object.keys(v).length===2&&finite((v as Point).x)&&finite((v as Point).y)
const REPEAT_PRECISION_ERROR: Record<InterfaceLocale, string> = {
  'zh-CN': '重复变换超出精度预算',
  en: 'Repeat transform exceeds precision budget.',
}
const REPEAT_INVALID_PARAMS_ERROR: Record<InterfaceLocale, string> = {
  'zh-CN': '重复变换参数无效：次数 1–256，正缩放 0.01–100',
  en: 'Invalid repeat transform parameters: count must be 1–256 and scale must be 0.01–100.',
}
function checkTransform(t:Matrix,locale:InterfaceLocale=interfacePreference.getSnapshot().locale) { if(t.some(v=>!finite(v,1e9))||Math.abs(t[0]*t[3]-t[1]*t[2])<1e-12)throw Error(REPEAT_PRECISION_ERROR[locale]) }
export function repeatStep(r:RepeatTransform):Matrix {
 const s=Math.sin(r.rotation),c=Math.cos(r.rotation),a=c*r.scale.x,b=s*r.scale.x,d=c*r.scale.y,e=-s*r.scale.y
 return [a,b,e,d,r.translation.x+r.pivot.x-a*r.pivot.x-e*r.pivot.y,r.translation.y+r.pivot.y-b*r.pivot.x-d*r.pivot.y]
}
export function validateRepeat(r:RepeatTransform,locale:InterfaceLocale=interfacePreference.getSnapshot().locale) {
 if(!r||typeof r!=='object'||Object.keys(r).sort().join(',')!=='count,pivot,rotation,scale,translation'||!Number.isInteger(r.count)||r.count<1||r.count>256||!point(r.translation)||!point(r.pivot)||!point(r.scale)||!finite(r.rotation,Math.PI*2*100)||r.scale.x<0.01||r.scale.x>100||r.scale.y<0.01||r.scale.y>100)throw Error(REPEAT_INVALID_PARAMS_ERROR[locale])
 let power=identity();for(let i=1;i<r.count;i++){power=mul(repeatStep(r),power);checkTransform(power,locale)}
}
export const hasRepeats=(d:DesignDocument)=>{
 for(const id in d.nodes){if(!Object.hasOwn(d.nodes,id))continue;if(d.nodes[id].repeat!==undefined)return true}
 return false
}
const repeatIdEncoder=new TextEncoder()
export function repeatDerivedId(path:string) {
 const bytes=repeatIdEncoder.encode(path)
 let h0=2166136261,h1=2166136261^0x9e3779b9,h2=2166136261^0x85ebca6b,h3=2166136261^0xc2b2ae35
 for(const b of bytes){h0=Math.imul(h0^b,16777619);h1=Math.imul(h1^b,16777619);h2=Math.imul(h2^b,16777619);h3=Math.imul(h3^b,16777619)}
 const hex=[h0,h1,h2,h3].map(h=>(h>>>0).toString(16).padStart(8,'0')).join('')
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`
}
export function validateRepeatDocument(d:DesignDocument) {
 if(!hasRepeats(d))return
 for(const n of Object.values(d.nodes).filter(n=>n.booleanOperation)){
  const pending=[...n.children],seen=new Set<string>();while(pending.length){const id=pending.pop()!;if(seen.has(id))throw Error('重复源存在循环');seen.add(id);const child=d.nodes[id];if(!child)throw Error('缺少重复源');if(child.repeat)throw Error('布尔操作内部的重复需先显式展开');pending.push(...child.children)}
 }
 let nodes=0,bytes=0;const seen=new Set<string>()
 function walk(id:string,m:number,depth:number){
  if(depth>64||seen.has(id))throw Error('重复源存在循环');seen.add(id)
  const n=d.nodes[id];if(!n)throw Error('缺少重复源');if(n.repeat){validateRepeat(n.repeat);if(n.mask||n.kind==='slice')throw Error('蒙版和切片不能拥有重复变换');let power=identity();for(let i=0;i<n.repeat.count;i++){checkTransform(mul(power,n.transform));power=mul(repeatStep(n.repeat),power)}}
  const nextM=m*(n.repeat?.count??1)
  if(n.repeat||m>1){
   nodes+=nextM;if(nodes>REPEAT_MAX_NODES)throw Error('重复场景超过 16384 个节点')
   bytes+=(utf8ByteLength(JSON.stringify(n))+512)*nextM;if(bytes>REPEAT_MAX_BYTES)throw Error('重复场景超过 16 MiB')
  }
  for(const c of n.children)walk(c,nextM,depth+1)
 }
 for(const p of d.pages)for(const id of p.children)walk(id,1,0)
 const unvisitedRepeat=Object.keys(d.nodes).filter(id=>!seen.has(id)&&d.nodes[id]?.repeat!==undefined)
 if(unvisitedRepeat.length){
  const unvisitedChild=new Set<string>()
  for(const id of Object.keys(d.nodes)){if(seen.has(id))continue;for(const c of d.nodes[id].children)unvisitedChild.add(c)}
  for(const id of Object.keys(d.nodes)){if(seen.has(id)||unvisitedChild.has(id))continue;if(rawSubtreeHasRepeat(d,id))walk(id,1,0)}
  for(const id of unvisitedRepeat){if(!seen.has(id))walk(id,1,0)}
 }
}
const recentScenes:DesignDocument[]=[]
const cache=new WeakMap<DesignDocument,DesignDocument>(),origins=new WeakMap<DesignDocument,Map<string,string>>(),expandedFrom=new WeakMap<DesignDocument,DesignDocument>()
export function repeatSourceId(d:DesignDocument,id:string) {return origins.get(d)?.get(id)??id}
export function repeatExpandedOrigin(d:DesignDocument):DesignDocument|undefined {return expandedFrom.get(d)}
function repeatDisjointInDoc(d:DesignDocument,ids:readonly string[]):boolean {
 const parents=new Map<string,string>()
 for(const n of Object.values(d.nodes))for(const c of n.children)parents.set(c,n.id)
 let visited=0
 for(const id of ids){
  let at:string|undefined=id,depth=0
  while(at&&depth<128){const n=d.nodes[at];if(!n||n.repeat!==undefined)return false;at=parents.get(at);depth++}
  if(depth>=128)return false
  const stack=[...(d.nodes[id]?.children??[])]
  while(stack.length){if(++visited>512)return false;const cid=stack.pop()!,ch=d.nodes[cid];if(!ch||ch.repeat!==undefined)return false;for(const g of ch.children)stack.push(g)}
 }
 return true
}
/** Disposable immutable scene. Never persist this result or use it as Editor state. */
export function expandRepeats(d:DesignDocument):DesignDocument {
 const cached=cache.get(d);if(cached)return cached
 if(!hasRepeats(d))return d
 const pose=scenePoseSource(d)
 if(pose){
  const prevExpanded=cache.get(pose.document),prevOrigins=prevExpanded?origins.get(prevExpanded):undefined
  const movedIds=Object.keys(pose.transforms)
  if(prevExpanded&&prevOrigins&&movedIds.length&&movedIds.every(id=>!!prevExpanded.nodes[id]&&!d.nodes[id]?.repeat)&&repeatDisjointInDoc(pose.document,movedIds)){
   const nodes={...prevExpanded.nodes}
   for(const id of movedIds){
    const moved=d.nodes[id]
    checkTransform(moved.transform)
    nodes[id]={...prevExpanded.nodes[id],transform:moved.transform}
   }
   const result={...prevExpanded,nodes}
   cache.set(d,result);origins.set(result,prevOrigins);expandedFrom.set(result,d)
   recentScenes.push(d);while(recentScenes.length>2)cache.delete(recentScenes.shift()!)
   return result
  }
 }
 validateRepeatDocument(d)
 const nodes:Record<string,DesignNode>={},sourceIds=new Map<string,string>()
 function walk(id:string,path:string):string[]{
  const source=d.nodes[id],count=source.repeat?.count??1,step=source.repeat?repeatStep(source.repeat):identity(),roots:string[]=[];let power=identity()
  for(let i=0;i<count;i++){
   const p=i===0?path:`${path}/${id}:${i}`,newId=p?repeatDerivedId(`repeat.v1${p}/${id}`):id
   if(p&&d.nodes[newId])throw Error('重复节点标识冲突')
   const transform=mul(power,source.transform);checkTransform(transform)
   const n={...source,id:newId,transform,children:source.children.flatMap(c=>walk(c,p))};delete n.repeat
   if(p){delete n.component;delete n.componentKey;delete n.componentSet;delete n.instance;delete n.instanceOrigin}
   if(nodes[newId])throw Error('重复节点标识冲突');nodes[newId]=n;sourceIds.set(newId,id);roots.push(newId);power=mul(step,power)
  }return roots
 }
 const pages=d.pages.map(p=>({...p,children:p.children.flatMap(id=>walk(id,''))})),result={...d,pages,nodes}
 cache.set(d,result);origins.set(result,sourceIds);expandedFrom.set(result,d)
 // Undo history retains authored snapshots. Do not multiply the derived-scene
 // budget by every history entry: retain at most two reusable expansions.
 recentScenes.push(d);while(recentScenes.length>2)cache.delete(recentScenes.shift()!)
 return result
}
export { repeatAfterLocalTransform, setNodeTransformWithRepeat, transformRepeatPivot, translateNodeWithRepeat, translateRepeatPivot } from './commands/structure-plan'

export function defaultRepeat(n:DesignNode):RepeatTransform {return {count:3,translation:{x:n.width+16,y:0},pivot:{x:n.transform[4],y:n.transform[5]},rotation:0,scale:{x:1,y:1}}}

function subtreeHasRepeat(d: DesignDocument, id: string, seen = new Set<string>()): boolean {
  if (seen.has(id)) return false
  seen.add(id)
  const n = d.nodes[id]
  if (!n || n.instanceOrigin) return false
  if (n.repeat !== undefined) return true
  if (n.instance) return false
  return n.children.some(childId => subtreeHasRepeat(d, childId, seen))
}

function rawSubtreeHasRepeat(d: DesignDocument, id: string, seen = new Set<string>()): boolean {
  if (seen.has(id)) return false
  seen.add(id)
  const n = d.nodes[id]
  if (!n) return false
  if (n.repeat !== undefined) return true
  return n.children.some(childId => rawSubtreeHasRepeat(d, childId, seen))
}

/** True when any requested target carries or encloses a repeat exclusively
 * inside instance-generated (`instanceOrigin`) internals that cannot be baked
 * without detaching the instance first (#6889). */
export function hasBlockedInstanceRepeatTarget(d: DesignDocument, targetIds: readonly string[]): boolean {
  for (const id of new Set(targetIds)) {
    const n = d.nodes[id]
    if (!n) continue
    if (n.instanceOrigin && rawSubtreeHasRepeat(d, id)) return true
    if (n.instance && n.repeat === undefined && rawSubtreeHasRepeat(d, id)) return true
    if (!n.instance && !n.instanceOrigin && !subtreeHasRepeat(d, id) && rawSubtreeHasRepeat(d, id)) return true
  }
  return false
}

function collectSubtreeSnap(d: DesignDocument, id: string, out: Record<string, DesignNode>) {
  if (out[id]) return
  const n = d.nodes[id]
  if (!n) return
  out[id] = cloneValue(n)
  for (const childId of n.children) collectSubtreeSnap(d, childId, out)
}

const REPEAT_VARIANT_ERROR: Record<InterfaceLocale, string> = {
  'zh-CN': '组件集变体成员不能直接烘焙重复变换，请先移出组件集或取消重复变换',
  en: 'Variant members inside a component set cannot bake repeat transforms directly.',
}

const REPEAT_COMPONENT_ERROR: Record<InterfaceLocale, string> = {
  'zh-CN': '主组件或组件集不能直接烘焙重复变换，请先取消重复变换',
  en: 'Main components and component sets cannot bake direct repeat transforms.',
}

const REPEAT_PROTECTED_ERROR: Record<InterfaceLocale, string> = {
  'zh-CN': '受保护页面为只读，无法修改',
  en: 'Protected or read-only pages cannot be modified.',
}

const REPEAT_COPY_FALLBACK: Record<InterfaceLocale, string> = {
  'zh-CN': '图层',
  en: 'Layer',
}

const REPEAT_BAKED_SUFFIX: Record<InterfaceLocale, string> = {
  'zh-CN': '(重复烘焙)',
  en: '(Baked Repeat)',
}

const REPEAT_LOCKED_ERROR: Record<InterfaceLocale, string> = {
  'zh-CN': '请先解锁选中的图层及其父级',
  en: 'Unlock selected layers and their parents before editing.',
}

const REPEAT_INSTANCE_ERROR: Record<InterfaceLocale, string> = {
  'zh-CN': '实例内部结构由主组件控制，请先分离实例',
  en: 'Instance internal structure is controlled by its main component. Detach the instance first.',
}

const REPEAT_BAKE_UNDO_LABEL: Record<InterfaceLocale, string> = {
  'zh-CN': '烘焙重复变换',
  en: 'Bake Repeat Transforms',
}

function cubicAxisRange(p0: number, p1: number, p2: number, p3: number): [number, number] {
  let min = Math.min(p0, p3)
  let max = Math.max(p0, p3)
  const a = -p0 + 3 * p1 - 3 * p2 + p3
  const b = p0 - 2 * p1 + p2
  const c = p1 - p0
  const sample = (t: number) => {
    if (!(t > 0 && t < 1)) return
    const s = 1 - t
    const value = s * s * s * p0 + 3 * s * s * t * p1 + 3 * s * t * t * p2 + t * t * t * p3
    if (value < min) min = value
    if (value > max) max = value
  }
  if (Math.abs(a) <= 1e-12) {
    if (Math.abs(b) > 1e-12) sample(-c / (2 * b))
  } else {
    const disc = b * b - a * c
    if (disc >= 0) {
      const root = Math.sqrt(disc)
      sample((-b + root) / a)
      sample((-b - root) / a)
    }
  }
  return [min, max]
}

function quadAxisRange(p0: number, p1: number, p2: number): [number, number] {
  let min = Math.min(p0, p2)
  let max = Math.max(p0, p2)
  const denom = p0 - 2 * p1 + p2
  if (Math.abs(denom) > 1e-12) {
    const t = (p0 - p1) / denom
    if (t > 0 && t < 1) {
      const s = 1 - t
      const value = s * s * p0 + 2 * s * t * p1 + t * t * p2
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  return [min, max]
}

function readSourceSketchBinding(d: DesignDocument, node: DesignNode, key: string): string | undefined {
  const metadata = d.designSystem?.sketchContainers?.nodeMetadata as
    | Record<string, { bindings?: Record<string, unknown> }>
    | undefined
  const value = node.bindings?.[key] ?? metadata?.[node.id]?.bindings?.[key]
  return typeof value === 'string' ? value : undefined
}

function syncBakedSliceIncludedLayerIds(
  d: DesignDocument,
  expandedBySource: ReadonlyMap<string, readonly string[]>,
  sourceSnapshots: Readonly<Record<string, DesignNode>>,
): void {
  if (!expandedBySource.size) return
  const aliasMap = new Map<string, readonly string[]>()
  for (const [srcId, produced] of expandedBySource) {
    if (produced.length <= 1) continue
    aliasMap.set(srcId.toUpperCase(), produced)
    const src = sourceSnapshots[srcId]
    if (!src || src.kind === 'slice') continue
    for (const key of ['sketchObjectId', 'sketchLayerFromLibraryObjectID', 'sketchInstalledWireID'] as const) {
      const bound = readSourceSketchBinding(d, src, key)
      if (bound) aliasMap.set(bound.toUpperCase(), produced)
    }
  }
  if (!aliasMap.size) return
  for (const slice of Object.values(d.nodes)) {
    if (!slice || slice.kind !== 'slice') continue
    const included = readSliceIncludedLayerIds(d, slice)
    if (!included.length) continue
    let changed = false
    const next: string[] = []
    const seen = new Set<string>()
    for (const layerId of included) {
      const replacement = expandedBySource.get(layerId) ?? aliasMap.get(layerId.toUpperCase())
      if (replacement && replacement.length > 1) {
        changed = true
        for (const id of replacement) {
          if (!seen.has(id)) {
            seen.add(id)
            next.push(id)
          }
        }
      } else if (!seen.has(layerId)) {
        seen.add(layerId)
        next.push(layerId)
      }
    }
    if (changed) setSliceIncludedLayerIds(d, slice, next)
  }
}

function isInsideComponentSetStructure(
  d: DesignDocument,
  nodeId: string,
  parents: ParentMap,
): boolean {
  let at = parents.get(nodeId)
  const seen = new Set<string>()
  while (at && d.nodes[at] && !seen.has(at)) {
    seen.add(at)
    const parent = d.nodes[at]
    if (parent.componentSet) return true
    if (parent.kind === 'section' && !parent.component && !parent.instance) {
      at = parents.get(at)
      continue
    }
    break
  }
  return false
}

function subtreeHasLockedRepeat(
  d: DesignDocument,
  id: string,
  underRepeat: boolean,
  seen = new Set<string>(),
): boolean {
  if (seen.has(id)) return false
  seen.add(id)
  const n = d.nodes[id]
  if (!n || n.instanceOrigin) return false
  const nextUnderRepeat = underRepeat || n.repeat !== undefined
  if (n.locked && (nextUnderRepeat || subtreeHasRepeat(d, id))) return true
  if (n.instance) return false
  return n.children.some(childId => subtreeHasLockedRepeat(d, childId, nextUnderRepeat, seen))
}

function componentSetSubtreeHasVariantRepeat(
  d: DesignDocument,
  id: string,
  seen = new Set<string>(),
): boolean {
  if (seen.has(id)) return false
  seen.add(id)
  const n = d.nodes[id]
  if (!n || n.instanceOrigin) return false
  for (const childId of n.children) {
    const child = d.nodes[childId]
    if (!child || child.instanceOrigin) continue
    if (child.repeat !== undefined) return true
    if (child.kind === 'section' && !child.component && !child.instance) {
      if (componentSetSubtreeHasVariantRepeat(d, childId, seen)) return true
    }
  }
  return false
}

function subtreeHasComponentSetVariantRepeat(
  d: DesignDocument,
  id: string,
  seen = new Set<string>(),
): boolean {
  if (seen.has(id)) return false
  seen.add(id)
  const n = d.nodes[id]
  if (!n || n.instanceOrigin) return false
  if (n.componentSet && componentSetSubtreeHasVariantRepeat(d, id)) return true
  if (n.instance) return false
  return n.children.some(childId => subtreeHasComponentSetVariantRepeat(d, childId, seen))
}

function subtreeHasDirectComponentRepeat(
  d: DesignDocument,
  id: string,
  seen = new Set<string>(),
): boolean {
  if (seen.has(id)) return false
  seen.add(id)
  const n = d.nodes[id]
  if (!n || n.instanceOrigin) return false
  if ((n.component || n.componentSet) && n.repeat !== undefined) return true
  if (n.instance) return false
  return n.children.some(childId => subtreeHasDirectComponentRepeat(d, childId, seen))
}

export type BakeRepeatsBlockReason = 'protected' | 'locked' | 'component-set-variant' | 'component'

export function bakeRepeatsBlockReason(
  d: DesignDocument,
  targetIds: readonly string[],
  parents: ParentMap = allParents(d),
): BakeRepeatsBlockReason | null {
  const uniqueIds = [...new Set(targetIds)]
  if (!uniqueIds.length) return null
  const scope = createProtectedNodeScope(d, parents)
  for (const id of uniqueIds) {
    if (!d.nodes[id]) continue
    if (protectedNodeReason(d, id, scope) !== null) return 'protected'
  }
  for (const id of uniqueIds) {
    const n = d.nodes[id]
    if (!n) continue
    if (isEffectivelyLocked(d, id, parents)) return 'locked'
    if (!n.instanceOrigin && subtreeHasLockedRepeat(d, id, false)) return 'locked'
  }
  for (const id of uniqueIds) {
    const n = d.nodes[id]
    if (!n || n.instanceOrigin) continue
    if (n.repeat !== undefined && isInsideComponentSetStructure(d, id, parents)) {
      return 'component-set-variant'
    }
    if ((n.componentSet || (n.kind === 'section' && !n.component && !n.instance && isInsideComponentSetStructure(d, id, parents))) &&
        componentSetSubtreeHasVariantRepeat(d, id)) {
      return 'component-set-variant'
    }
    if (subtreeHasComponentSetVariantRepeat(d, id)) {
      return 'component-set-variant'
    }
  }
  for (const id of uniqueIds) {
    const n = d.nodes[id]
    if (!n || n.instanceOrigin) continue
    if (subtreeHasDirectComponentRepeat(d, id)) {
      return 'component'
    }
  }
  return null
}

/** Freeze non-destructive `repeat` transforms on `targetIds` (and any nested repeats)
 * into real, independently editable `DesignNode` layers inside a group at the original z-index. */
export function bakeRepeatsInDocument(
  d: DesignDocument,
  targetIds: readonly string[],
  makeId: () => string = uid,
  locale: InterfaceLocale = interfacePreference.getSnapshot().locale,
): string[] {
  validateRepeatDocument(d)
  const parents = allParents(d)
  if (bakeRepeatsBlockReason(d, targetIds, parents) !== null) return []
  const parentChildren = new Map<string, string[]>()
  const parentIdOf = new Map<string, string>()
  for (const page of d.pages) {
    for (const cid of page.children) parentChildren.set(cid, page.children)
  }
  for (const n of Object.values(d.nodes)) {
    for (const cid of n.children) {
      parentChildren.set(cid, n.children)
      parentIdOf.set(cid, n.id)
    }
  }

  const bakedSelection: string[] = []
  const expandedBySource = new Map<string, string[]>()
  const allSnapshots: Record<string, DesignNode> = {}
  const candidateTargets = [...new Set(targetIds)].filter(id => {
    const n = d.nodes[id]
    return !!n && !n.instanceOrigin && !isEffectivelyLocked(d, id, parents) && parentChildren.has(id) && subtreeHasRepeat(d, id)
  })
  const candidateSet = new Set(candidateTargets)
  const uniqueTargets = candidateTargets.filter(id => {
    let at = parents.get(id)
    const visited = new Set<string>()
    while (at && !visited.has(at)) {
      visited.add(at)
      if (candidateSet.has(at)) return false
      at = parents.get(at)
    }
    return true
  })

  for (const rootId of uniqueTargets) {
    const siblings = parentChildren.get(rootId)
    if (!siblings) continue
    const at = siblings.indexOf(rootId)
    if (at < 0) continue

    const snap: Record<string, DesignNode> = {}
    collectSubtreeSnap(d, rootId, snap)
    Object.assign(allSnapshots, snap)
    for (const oldId of Object.keys(snap)) delete d.nodes[oldId]

    const applyPt = (m: Matrix, x: number, y: number): Point => ({
      x: m[0] * x + m[2] * y + m[4],
      y: m[1] * x + m[3] * y + m[5],
    })

    const wrapExpandedCopies = (
      expandedIds: string[],
      source: DesignNode,
      parentFlows: boolean,
    ): string => {
      let groupId = makeId()
      while (d.nodes[groupId] || snap[groupId]) groupId = makeId()
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      const includePt = (x: number, y: number) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
      }
      const includeSubtree = (nodeId: string, parentMatrix: Matrix) => {
        const cur = d.nodes[nodeId]
        if (!cur) return
        const m = mul(parentMatrix, cur.transform)
        if (cur.kind === 'group' && cur.children.length > 0) {
          for (const cid of cur.children) includeSubtree(cid, m)
          return
        }
        if (cur.network && cur.network.vertices.length > 0) {
          const byId = new Map<string, Point>()
          for (const v of cur.network.vertices) {
            const pt = applyPt(m, v.x, v.y)
            byId.set(v.id, pt)
            includePt(pt.x, pt.y)
          }
          for (const edge of cur.network.edges) {
            if (!edge.c1 && !edge.c2) continue
            const a = byId.get(edge.from)
            const b = byId.get(edge.to)
            if (!a || !b) continue
            const c1 = edge.c1 ? applyPt(m, edge.c1.x, edge.c1.y) : a
            const c2 = edge.c2 ? applyPt(m, edge.c2.x, edge.c2.y) : b
            const [x0, x1] = cubicAxisRange(a.x, c1.x, c2.x, b.x)
            const [y0, y1] = cubicAxisRange(a.y, c1.y, c2.y, b.y)
            includePt(x0, y0)
            includePt(x1, y1)
          }
        } else if (
          cur.vectorGeometry &&
          (cur.vectorGeometry.fill.length > 0 || (cur.vectorGeometry.stroke?.length ?? 0) > 0)
        ) {
          const walkCommands = (commands: readonly (typeof cur.vectorGeometry.fill)[number][]) => {
            let pen: Point | undefined
            for (const cmd of commands) {
              if (cmd === 'close') continue
              if ('move' in cmd) {
                pen = applyPt(m, cmd.move[0], cmd.move[1])
                includePt(pen.x, pen.y)
              } else if ('line' in cmd) {
                pen = applyPt(m, cmd.line[0], cmd.line[1])
                includePt(pen.x, pen.y)
              } else if ('quad' in cmd) {
                const c = applyPt(m, cmd.quad[0], cmd.quad[1])
                const p = applyPt(m, cmd.quad[2], cmd.quad[3])
                if (pen) {
                  const [x0, x1] = quadAxisRange(pen.x, c.x, p.x)
                  const [y0, y1] = quadAxisRange(pen.y, c.y, p.y)
                  includePt(x0, y0)
                  includePt(x1, y1)
                } else {
                  includePt(c.x, c.y)
                  includePt(p.x, p.y)
                }
                pen = p
              } else if ('cubic' in cmd) {
                const c1 = applyPt(m, cmd.cubic[0], cmd.cubic[1])
                const c2 = applyPt(m, cmd.cubic[2], cmd.cubic[3])
                const p = applyPt(m, cmd.cubic[4], cmd.cubic[5])
                if (pen) {
                  const [x0, x1] = cubicAxisRange(pen.x, c1.x, c2.x, p.x)
                  const [y0, y1] = cubicAxisRange(pen.y, c1.y, c2.y, p.y)
                  includePt(x0, y0)
                  includePt(x1, y1)
                } else {
                  includePt(c1.x, c1.y)
                  includePt(c2.x, c2.y)
                  includePt(p.x, p.y)
                }
                pen = p
              }
            }
          }
          walkCommands(cur.vectorGeometry.fill)
          if (cur.vectorGeometry.stroke) walkCommands(cur.vectorGeometry.stroke)
        } else {
          const w = Math.max(0, cur.width)
          const h = Math.max(0, cur.height)
          for (const [cx, cy] of [[0, 0], [w, 0], [w, h], [0, h]] as const) {
            const pt = applyPt(m, cx, cy)
            includePt(pt.x, pt.y)
          }
        }
        if (!cur.clip && cur.children.length > 0) {
          for (const cid of cur.children) includeSubtree(cid, m)
        }
      }
      for (const cid of expandedIds) includeSubtree(cid, identity())
      const ux = Number.isFinite(minX) ? minX : 0
      const uy = Number.isFinite(minY) ? minY : 0
      const uw = Number.isFinite(minX) && Number.isFinite(maxX) ? Math.max(0.01, maxX - minX) : Math.max(1, source.width)
      const uh = Number.isFinite(minY) && Number.isFinite(maxY) ? Math.max(0.01, maxY - minY) : Math.max(1, source.height)
      const grp = createSceneNode('group', ux, uy, uw, uh)
      grp.id = groupId
      grp.name = `${source.name || REPEAT_COPY_FALLBACK[locale]} ${REPEAT_BAKED_SUFFIX[locale]}`
      grp.fills = []
      grp.strokes = []
      grp.effects = []
      grp.blend = 'pass-through'
      grp.transform = [1, 0, 0, 1, ux, uy]
      if (source.constraints) grp.constraints = cloneValue(source.constraints)
      if (source.sizing) {
        const inherited = cloneValue(source.sizing)
        if (inherited.width === 'hug') inherited.width = 'fixed'
        if (inherited.height === 'hug') inherited.height = 'fixed'
        grp.sizing = parentFlows ? inherited : (clearNonLayoutSizing(inherited) ?? inherited)
      }
      for (const cid of expandedIds) {
        const child = d.nodes[cid]
        if (!child) continue
        child.transform = [
          child.transform[0],
          child.transform[1],
          child.transform[2],
          child.transform[3],
          child.transform[4] - ux,
          child.transform[5] - uy,
        ]
        if (child.sizing) {
          const cleaned = clearNonLayoutSizing(child.sizing)
          if (cleaned) child.sizing = cleaned
        }
        if (child.constraints) {
          child.constraints = { ...child.constraints, referenceWidth: null, referenceHeight: null }
        }
      }
      grp.children = expandedIds
      rebaseNodeAnimations(d, expandedIds, [1, 0, 0, 1, -ux, -uy])
      d.nodes[groupId] = grp
      for (const cid of expandedIds) parentChildren.set(cid, grp.children)
      return groupId
    }

    const expandNode = (srcId: string, keepOriginalId: boolean, instanceOwnerId?: string): string[] => {
      const source = snap[srcId]
      if (!source) return []
      // Generated instance children belong to their component master; never
      // expand repeats inside an instance subtree.
      const freezeInstanceChild = Boolean(source.instanceOrigin)
      const count = freezeInstanceChild ? 1 : (source.repeat?.count ?? 1)
      const step = !freezeInstanceChild && source.repeat ? repeatStep(source.repeat) : identity()
      const sourceFlows = !!source.layout && source.layout.mode !== 'none'
      let power = identity()
      const produced: string[] = []
      for (let i = 0; i < count; i++) {
        const useOrig = keepOriginalId && i === 0
        let newId = useOrig ? srcId : makeId()
        while (!useOrig && (d.nodes[newId] || snap[newId])) newId = makeId()
        const transform = mul(power, source.transform)
        checkTransform(transform)
        const nextOwner = !useOrig && source.instance ? newId : instanceOwnerId
        const children = source.children.flatMap(cid => {
          const expanded = expandNode(cid, useOrig, nextOwner)
          if (expanded.length > 1) {
            const childSource = snap[cid]
            if (childSource) {
              return [wrapExpandedCopies(expanded, childSource, sourceFlows)]
            }
          }
          return expanded
        })
        const copy = cloneValue(source)
        copy.id = newId
        copy.transform = transform
        copy.children = children
        if (!freezeInstanceChild) delete copy.repeat
        if (!useOrig) {
          copy.name = `${source.name || REPEAT_COPY_FALLBACK[locale]} ${i + 1}`
          delete copy.component
          delete copy.componentKey
          delete copy.componentSet
          if (copy.instanceOrigin && instanceOwnerId) {
            copy.instanceOrigin = { ...copy.instanceOrigin, owner: instanceOwnerId }
          } else {
            delete copy.instanceOrigin
          }
        }
        d.nodes[newId] = copy
        for (const cid of children) parentChildren.set(cid, copy.children)
        produced.push(newId)
        power = mul(step, power)
      }
      if (produced.length > 1 || !keepOriginalId) {
        const bucket = expandedBySource.get(srcId) ?? []
        bucket.push(...produced)
        expandedBySource.set(srcId, bucket)
      }
      return produced
    }

    const rootSource = snap[rootId]
    const expandedRoots = expandNode(rootId, true)
    if (expandedRoots.length > 1) {
      const parentId = parentIdOf.get(rootId)
      const parentNode = parentId ? d.nodes[parentId] : undefined
      const parentFlows = !!parentNode?.layout && parentNode.layout.mode !== 'none'
      const groupId = wrapExpandedCopies(expandedRoots, rootSource, parentFlows)
      siblings.splice(at, 1, groupId)
      parentChildren.set(groupId, siblings)
      bakedSelection.push(groupId)
    } else if (expandedRoots.length === 1) {
      siblings.splice(at, 1, expandedRoots[0])
      parentChildren.set(expandedRoots[0], siblings)
      bakedSelection.push(expandedRoots[0])
    }
  }

  syncBakedSliceIncludedLayerIds(d, expandedBySource, allSnapshots)
  return bakedSelection
}

/** Shared editor command entrypoint for baking repeat transforms with fail-closed
 * instance protection and localized user notices (#6889). */
export function executeBakeSelectionRepeats(
  editor: {
    readOnly?: boolean
    interactionActive?: boolean
    state: { doc: DesignDocument; version: number; page?: string; busy?: boolean }
    topSelection: () => string[]
    change: (label: string, fn: (doc: DesignDocument) => void, selection?: string[]) => { status: string; message?: string; revision: number }
    notify: (message: string, status?: OperationStatus) => void
  },
  selected?: readonly string[],
) {
  if (editor.readOnly || editor.state.busy || editor.interactionActive) {
    return { status: 'rejected' as const, revision: editor.state.version }
  }
  if (!commitPendingEdits(editor)) {
    return { status: 'rejected' as const, revision: editor.state.version }
  }
  if (editor.readOnly || editor.state.busy || editor.interactionActive) {
    return { status: 'rejected' as const, revision: editor.state.version }
  }
  const doc = editor.state.doc
  const locale = interfacePreference.getSnapshot().locale
  if (editor.state.page && isProtectedPage(doc, editor.state.page)) {
    editor.notify(REPEAT_PROTECTED_ERROR[locale], { key: 'geometryReadOnly' })
    return { status: 'rejected' as const, revision: editor.state.version }
  }
  const ids = [...(selected ?? editor.topSelection())]
  if (!ids.length) return
  const blocked = bakeRepeatsBlockReason(doc, ids)
  if (blocked === 'protected') {
    editor.notify(REPEAT_PROTECTED_ERROR[locale], { key: 'geometryReadOnly' })
    return { status: 'rejected' as const, revision: editor.state.version }
  }
  if (blocked === 'locked') {
    editor.notify(REPEAT_LOCKED_ERROR[locale], { key: 'lockedLayerEditBlocked' })
    return { status: 'rejected' as const, revision: editor.state.version }
  }
  if (blocked === 'component-set-variant') {
    const message = REPEAT_VARIANT_ERROR[locale]
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    return { status: 'rejected' as const, revision: editor.state.version, message }
  }
  if (blocked === 'component') {
    const message = REPEAT_COMPONENT_ERROR[locale]
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    return { status: 'rejected' as const, revision: editor.state.version, message }
  }
  const probe = cloneValue(doc)
  let nextSelection: string[]
  try {
    nextSelection = bakeRepeatsInDocument(probe, ids, uid, locale)
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : REPEAT_INVALID_PARAMS_ERROR[locale]
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    return { status: 'rejected' as const, revision: editor.state.version, message }
  }
  if (!nextSelection.length) {
    if (hasBlockedInstanceRepeatTarget(doc, ids)) {
      editor.notify(REPEAT_INSTANCE_ERROR[locale], { key: 'repeatInstanceProtected' })
      return { status: 'rejected' as const, revision: editor.state.version }
    }
    return
  }
  const seededIds = Object.keys(probe.nodes).filter(k => !doc.nodes[k])
  let cursor = 0
  let result: { status: string; message?: string; revision: number }
  try {
    result = editor.change(
      REPEAT_BAKE_UNDO_LABEL[locale],
      draft => {
        bakeRepeatsInDocument(draft, ids, () => seededIds[cursor++] ?? uid(), locale)
      },
      nextSelection,
    )
  } catch (error) {
    const message = error instanceof Error && error.message ? error.message : REPEAT_INVALID_PARAMS_ERROR[locale]
    editor.notify(message, { key: 'operationFailedCanvasRetained', error: message })
    return { status: 'rejected' as const, revision: editor.state.version, message }
  }
  if (result.status === 'rejected' && result.message) {
    editor.notify(result.message, { key: 'operationFailedCanvasRetained', error: result.message })
  }
  return result
}

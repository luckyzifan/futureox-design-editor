import type { Editor } from './engine'
import type { DesignNode } from './model'
import { NumberField } from './fields'
import { isEffectivelyLocked } from './layer-lock'
import { usePropertyText } from './property-interface-messages'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { defaultRepeat, type RepeatTransform } from './repeat-transforms'

/** Shared Web/Electron inspector. Each committed edit is one Editor undo entry. */
export function RepeatPanel({editor,node}:{editor:Editor;node:DesignNode}) {
 const { tr } = usePropertyText()
 const r=node.repeat
 if ((node.mask || node.kind === 'slice') && !r) return null
 const isInstanceChild = Boolean(node.instanceOrigin)
 const parents = editor.parentMap()
 const protectedTarget = isProtectedPage(editor.state.doc, editor.state.page)
  || protectedNodeReason(editor.state.doc, node.id, createProtectedNodeScope(editor.state.doc, parents)) !== null
 const locked = editor.readOnly
  || protectedTarget
  || isEffectivelyLocked(editor.state.doc, node.id, parents)
  || isInstanceChild
  || editor.state.busy
  || editor.interactionActive
 // The history label stays the operation identifier. Only the visible copy follows the locale.
 const replace=(next?:RepeatTransform)=>{
  if (locked) return
  editor.change('重复变换',d=>{
   if (isProtectedPage(d, editor.state.page) || protectedNodeReason(d, node.id, createProtectedNodeScope(d)) !== null) return
   const n=d.nodes[node.id];if(!n || n.instanceOrigin || isEffectivelyLocked(d, node.id))return
   if(next){
    if(n.mask || n.kind === 'slice') return
    const count = Math.max(1, Math.min(256, Math.round(next.count)))
    if(!Number.isFinite(count)) return
    if(d.schemaVersion<15)d.schemaVersion=15
    n.repeat={...next,count}
   }else delete n.repeat
  })
 }
 const axis=(key:'translation'|'pivot'|'scale',axis:'x'|'y',value:number)=>r&&replace({...r,[key]:{...r[key],[axis]:value}})
 return <section className="repeat-panel" aria-label={tr('非破坏性重复变换')}>
  <h4>{tr('重复变换')}</h4>
  {isInstanceChild && <small data-testid="repeat-instance-hint">{tr('实例内部结构由主组件控制，请先分离实例再编辑或烘焙重复变换。')}</small>}
  {!r?<button type="button" disabled={locked} onClick={()=>replace(defaultRepeat(node))}>{tr('添加重复变换')}</button>:<>
   <NumberField label={tr('总次数（包含源）')} value={r.count} min={1} max={256} step={1} disabled={locked} onChange={v=>{if(Number.isFinite(v))replace({...r,count:Math.max(1,Math.min(256,Math.round(v)))})}}/>
   <NumberField label={tr('每步 X 位移')} value={r.translation.x} disabled={locked} onChange={v=>axis('translation','x',v)}/>
   <NumberField label={tr('每步 Y 位移')} value={r.translation.y} disabled={locked} onChange={v=>axis('translation','y',v)}/>
   <NumberField label={tr('每步旋转（度）')} value={r.rotation*180/Math.PI} disabled={locked} onChange={v=>replace({...r,rotation:v*Math.PI/180})}/>
   <NumberField label={tr('每步 X 缩放')} value={r.scale.x} min={0.01} max={100} step={0.1} disabled={locked} onChange={v=>axis('scale','x',v)}/>
   <NumberField label={tr('每步 Y 缩放')} value={r.scale.y} min={0.01} max={100} step={0.1} disabled={locked} onChange={v=>axis('scale','y',v)}/>
   <NumberField label={tr('枢轴 X（父坐标）')} value={r.pivot.x} disabled={locked} onChange={v=>axis('pivot','x',v)}/>
   <NumberField label={tr('枢轴 Y（父坐标）')} value={r.pivot.y} disabled={locked} onChange={v=>axis('pivot','y',v)}/>
   <small>{tr('副本由源实时派生，选中副本会编辑源。先缩放、绕枢轴旋转，再位移；每步相对父坐标。最多 256 次，展开不超过 16384 节点 / 16 MiB。')}</small>
   <button type="button" disabled={locked} onClick={()=>replace()}>{tr('移除重复（保留源）')}</button>
   <button type="button" disabled={locked} onClick={()=>{ if (!locked) editor.bakeSelectionRepeats([node.id]) }} data-testid="bake-repeat-button">{tr('烘焙为独立图层')}</button>
  </>}
 </section>
}

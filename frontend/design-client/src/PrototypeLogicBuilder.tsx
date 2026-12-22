import { useEffect, useMemo, useRef, useState } from 'react'
import { logicActionLegend, useProfessionalDialogText } from './professional-dialog-messages'
import { validatePrototype } from './automation/interactions'
import type { DesignDocument, DesignNode } from './model'
import type { Interaction, PrototypeAction } from './prototype'
import type { Expr } from './prototype-logic'
const literal = ():Expr => ({kind:'literal',value:true})
type LogicVariable = { kind: string; name: string }
const logicVariables = (doc: DesignDocument): [string, LogicVariable][] =>
  Object.entries(doc.designSystem?.variables || {}).filter(([, value]) =>
    value.kind === 'number' || value.kind === 'string' || value.kind === 'boolean' || value.kind === 'color')
const literalValueFor = (kind: LogicVariable['kind'] | undefined) =>
  kind === 'number' ? 0 : kind === 'boolean' ? true : kind === 'color' ? '#000000' : ''
const literalFor = (kind: LogicVariable['kind'] | undefined): Expr =>
  ({ kind: 'literal', value: literalValueFor(kind) })

const LOGIC_ACTION_LABELS: Readonly<Record<string, readonly [zh: string, en: string]>> = {
  if: ['条件分支', 'Conditional (if)'],
  'set-variable': ['设置变量', 'Set variable'],
  navigate: ['跳转到', 'Navigate to'],
  overlay: ['打开浮层', 'Open overlay'],
  'swap-overlay': ['替换浮层', 'Swap overlay'],
  'change-to': ['切换组件变体', 'Change to'],
  'open-link': ['打开链接', 'Open link'],
  back: ['返回', 'Back'],
  'close-overlay': ['关闭浮层', 'Close overlay'],
  'scroll-to': ['滚动到', 'Scroll to'],
}

const BINARY_OP_LABELS: Readonly<Record<string, readonly [zh: string, en: string]>> = {
  eq: ['等于 (=)', 'Equals (=)'],
  ne: ['不等于 (≠)', 'Not equal (≠)'],
  lt: ['小于 (<)', 'Less than (<)'],
  lte: ['小于等于 (≤)', 'Less or equal (≤)'],
  gt: ['大于 (>)', 'Greater than (>)'],
  gte: ['大于等于 (≥)', 'Greater or equal (≥)'],
  and: ['并且 (AND)', 'And'],
  or: ['或者 (OR)', 'Or'],
  add: ['加 (+)', 'Add (+)'],
  subtract: ['减 (−)', 'Subtract (−)'],
  multiply: ['乘 (×)', 'Multiply (×)'],
  divide: ['除 (÷)', 'Divide (÷)'],
  concat: ['拼接文本', 'Concatenate'],
}

function collectPageNodeIds(doc: DesignDocument, pageId: string): Set<string> {
  const page = doc.pages.find(p => p.id === pageId)
  const ids = new Set<string>()
  if (!page) return ids
  const walk = (id: string) => {
    if (ids.has(id)) return
    const node = doc.nodes[id]
    if (!node) return
    ids.add(id)
    for (const child of node.children) walk(child)
  }
  for (const child of page.children) walk(child)
  return ids
}

function resolveLogicPageId(doc: DesignDocument, ownerId: string | undefined, explicitPageId?: string): string | undefined {
  if (explicitPageId && doc.pages.some(p => p.id === explicitPageId)) return explicitPageId
  if (ownerId) {
    for (const page of doc.pages) {
      if (collectPageNodeIds(doc, page.id).has(ownerId)) return page.id
    }
  }
  return doc.pages[0]?.id
}

function logicTargetsForAction(
  doc: DesignDocument,
  pageNodeIds: Set<string>,
  kind: PrototypeAction['kind'],
  currentTarget?: string,
): DesignNode[] {
  const nodes: DesignNode[] = []
  const seen = new Set<string>()
  for (const id of pageNodeIds) {
    const n = doc.nodes[id]
    if (!n || n.instanceOrigin) continue
    if (kind === 'navigate' || kind === 'overlay' || kind === 'swap-overlay') {
      if (n.kind !== 'frame' && (kind !== 'navigate' || n.kind !== 'section')) continue
    } else if (kind === 'change-to') {
      if (!n.component) continue
    }
    seen.add(n.id)
    nodes.push(n)
  }
  if (currentTarget && !seen.has(currentTarget) && doc.nodes[currentTarget]) {
    nodes.push(doc.nodes[currentTarget])
  }
  return nodes
}

/** Commit a literal text draft without turning `-`, `.` or an empty field into NaN. */
export function literalDraft(value: Expr & { kind: 'literal' }, text: string): Expr {
  if (typeof value.value !== 'number') return { ...value, value: text }
  const next = Number(text)
  return text.trim() && Number.isFinite(next) ? { ...value, value: next } : value
}
function LiteralValue({ value, onChange }: { value: Expr & { kind: 'literal' }; onChange: (value: Expr) => void }) {
  const { tr, locale } = useProfessionalDialogText()
  // Numbers keep a local draft so an empty field, `-` or `.` never commits NaN.
  const [draft, setDraft] = useState(String(value.value))
  const editing = useRef(false)
  useEffect(() => { if (!editing.current) setDraft(String(value.value)) }, [value.value])
  if (typeof value.value === 'boolean') return <select aria-label={tr('常量值')} value={String(value.value)} onChange={e => onChange({ ...value, value: e.target.value === 'true' })}>
    <option value="true">{locale === 'en' ? 'True' : '真'}</option><option value="false">{locale === 'en' ? 'False' : '假'}</option>
  </select>
  const update = (text: string) => {
    setDraft(text)
    // Intermediate `-`, `.` or an empty field stays in the draft only.
    const next = literalDraft(value, text)
    if (next !== value) onChange(next)
  }
  return <input aria-label={tr('常量值')} value={draft}
    onFocus={() => { editing.current = true }}
    onChange={e => update(e.target.value)}
    onBlur={() => {
      editing.current = false
      const next = literalDraft(value, draft)
      if (next !== value) onChange(next)
      else setDraft(String(value.value))
    }}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
}
function Expression({value,onChange,doc,depth=0}:{value:Expr;onChange:(e:Expr)=>void;doc:DesignDocument;depth?:number}){
  const { tr, locale } = useProfessionalDialogText()
  if(depth>16)return <span role="alert">{tr('表达式深度超过限制')}</span>
  const variables = logicVariables(doc)
  return <fieldset><legend>{tr('表达式')}</legend><select aria-label={tr('表达式类型')} value={value.kind} onChange={e=>onChange(e.target.value==='variable'?{kind:'variable',id:variables[0]?.[0]||''}:e.target.value==='unary'?{kind:'unary',op:'not',arg:literal()}:e.target.value==='binary'?{kind:'binary',op:'eq',left:literal(),right:literal()}:literal())}>
    <option value="literal">{tr('常量')}</option><option value="variable">{tr('变量')}</option><option value="unary">{tr('一元运算')}</option><option value="binary">{tr('二元运算')}</option></select>
    {value.kind==='literal'&&<><select aria-label={tr('常量类型')} value={typeof value.value} onChange={e=>onChange({kind:'literal',value:literalValueFor(e.target.value)})}><option value="boolean">{tr('布尔')}</option><option value="number">{tr('数字')}</option><option value="string">{tr('文本')}</option></select><LiteralValue value={value} onChange={onChange}/></>}
    {value.kind==='variable'&&<select aria-label={tr('表达式变量')} value={value.id} onChange={e=>onChange({...value,id:e.target.value})}>{variables.map(([id,v])=><option key={id} value={id}>{v.name}</option>)}</select>}
    {value.kind==='unary'&&<><select aria-label={tr('一元运算符')} value={value.op} onChange={e=>onChange({...value,op:e.target.value as 'not'|'negate'})}><option value="not">{tr('非')}</option><option value="negate">{tr('取负')}</option></select><Expression doc={doc} depth={depth+1} value={value.arg} onChange={arg=>onChange({...value,arg})}/></>}
    {value.kind==='binary'&&<><select aria-label={tr('二元运算符')} value={value.op} onChange={e=>onChange({...value,op:e.target.value as typeof value.op})}>{(['eq','ne','lt','lte','gt','gte','and','or','add','subtract','multiply','divide','concat'] as const).map(op=><option key={op} value={op}>{BINARY_OP_LABELS[op][locale === 'en' ? 1 : 0]}</option>)}</select><Expression doc={doc} depth={depth+1} value={value.left} onChange={left=>onChange({...value,left})}/><Expression doc={doc} depth={depth+1} value={value.right} onChange={right=>onChange({...value,right})}/></>}
  </fieldset>
}
function Actions({actions,onChange,doc,pageNodeIds,depth=0}:{actions:PrototypeAction[];onChange:(a:PrototypeAction[])=>void;doc:DesignDocument;pageNodeIds:Set<string>;depth?:number}){
  const { tr, locale } = useProfessionalDialogText()
  const update=(index:number,action:PrototypeAction)=>onChange(actions.map((a,i)=>i===index?action:a))
  const variables = logicVariables(doc)
  if(depth>16)return <span role="alert">{tr('分支深度超过限制')}</span>
  return <div>{actions.map((a,i)=>{
    const targets = ['navigate','overlay','swap-overlay','change-to','scroll-to'].includes(a.kind)
      ? logicTargetsForAction(doc, pageNodeIds, a.kind, a.target)
      : []
    return <fieldset key={i}><legend>{logicActionLegend(i + 1, locale)}</legend><select aria-label={tr('逻辑动作类型')} value={a.kind} onChange={e=>{
      const nextKind = e.target.value as PrototypeAction['kind']
      if (nextKind === 'if') update(i, {kind:'if',expression:literal(),thenActions:[],elseActions:[]})
      else if (nextKind === 'set-variable') update(i, {kind:'set-variable',target:variables[0]?.[0],expression:literalFor(variables[0]?.[1].kind)})
      else if (nextKind === 'open-link') update(i, {kind:'open-link',url:'https://example.com',openInNewTab:true})
      else if (nextKind === 'back' || nextKind === 'close-overlay') update(i, {kind:nextKind})
      else {
        const nextTargets = logicTargetsForAction(doc, pageNodeIds, nextKind)
        update(i, {kind:nextKind,target:nextTargets[0]?.id})
      }
    }}>{(['if','set-variable','navigate','overlay','swap-overlay','change-to','open-link','back','close-overlay','scroll-to'] as const).map(k=><option key={k} value={k}>{LOGIC_ACTION_LABELS[k][locale === 'en' ? 1 : 0]}</option>)}</select>
    {a.kind==='if'&&<><Expression doc={doc} value={a.expression!} onChange={expression=>update(i,{...a,expression})}/><h5>{tr('如果成立')}</h5><Actions doc={doc} pageNodeIds={pageNodeIds} depth={depth+1} actions={a.thenActions||[]} onChange={thenActions=>update(i,{...a,thenActions})}/><h5>{tr('否则')}</h5><Actions doc={doc} pageNodeIds={pageNodeIds} depth={depth+1} actions={a.elseActions||[]} onChange={elseActions=>update(i,{...a,elseActions})}/></>}
    {a.kind==='set-variable'&&<><select aria-label={tr('赋值变量')} value={a.target||''} onChange={e=>{const v=doc.designSystem?.variables[e.target.value];update(i,{...a,target:e.target.value,value:undefined,expression:literalFor(v?.kind)})}}>{variables.map(([id,v])=><option key={id} value={id}>{v.name}</option>)}</select><Expression doc={doc} value={a.expression||{kind:'literal',value:a.value??0}} onChange={expression=>update(i,{...a,value:undefined,expression})}/></>}
    {a.kind==='open-link'&&<input aria-label={tr('外部链接地址')} value={a.url||''} onChange={e=>update(i,{...a,url:e.target.value})}/>}
    {['navigate','overlay','swap-overlay','change-to','scroll-to'].includes(a.kind)&&<select aria-label={tr('逻辑目标')} value={a.target||''} onChange={e=>update(i,{...a,target:e.target.value})}>{targets.map(n=><option key={n.id} value={n.id}>{n.name}</option>)}</select>}
    <button type="button" onClick={()=>onChange(actions.filter((_,j)=>i!==j))}>{tr('删除逻辑动作')}</button><button type="button" disabled={i===0} onClick={()=>{const next=[...actions];[next[i-1],next[i]]=[next[i],next[i-1]];onChange(next)}}>{tr('上移')}</button>
  </fieldset>})}<button type="button" disabled={actions.length>=32||depth>=16} onClick={()=>onChange([...actions,{kind:'if',expression:literal(),thenActions:[],elseActions:[]}])}>{tr('添加条件分支')}</button><button type="button" disabled={actions.length>=32} onClick={()=>onChange([...actions,{kind:'back'}])}>{tr('添加顺序动作')}</button></div>
}
export function PrototypeLogicBuilder({doc,event,pageId,onChange}:{doc:DesignDocument;event:Interaction;pageId?:string;onChange:(a:PrototypeAction[])=>void}){
  const { tr } = useProfessionalDialogText()
  const [draft,setDraft]=useState(event.actions),[error,setError]=useState('')
  useEffect(()=>setDraft(event.actions),[event.actions])
  const ownerId = useMemo(
    () => Object.entries(doc.prototype?.interactions||{}).find(([,events])=>events.includes(event))?.[0],
    [doc.prototype?.interactions, event],
  )
  const resolvedPageId = useMemo(
    () => resolveLogicPageId(doc, ownerId, pageId),
    [doc, ownerId, pageId],
  )
  const pageNodeIds = useMemo(
    () => (resolvedPageId ? collectPageNodeIds(doc, resolvedPageId) : new Set<string>()),
    [doc, resolvedPageId],
  )
  const apply=()=>{try { const owner=Object.entries(doc.prototype?.interactions||{}).find(([,events])=>events.includes(event))?.[0];if(!owner)throw new Error('Interaction owner missing');validatePrototype(doc,{interactions:{[owner]:[{...event,actions:draft}]}});onChange(draft);setError('') }catch(e){setError(String(e))}}
  return <details><summary>{tr('高级逻辑构建器')}</summary><p>{tr('按顺序执行；数字 ±10¹²、文本 4096 字节、深度 16、单事件 256 节点。媒体与异步动作不支持。')}</p><Actions doc={doc} pageNodeIds={pageNodeIds} actions={draft} onChange={setDraft}/><button type="button" onClick={apply}>{tr('应用逻辑')}</button><button type="button" onClick={()=>{setDraft(event.actions);setError('')}}>{tr('放弃逻辑编辑')}</button>{error&&<p role="alert">{tr(error)}</p>}</details>
}

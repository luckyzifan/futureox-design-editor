/** Authored interaction data only. Uses the editor's atomic commit/validation boundary. */
import { current, isDraft, type Draft } from 'immer'
import { createClip, promoteLayoutSpacingSchema, recordKeyframe, type AnimationClip, type Easing } from '../animation'
import { allParents } from '../geometry'
import { isProtectedPage, pageDivider } from '../fig-document'
import { isEffectivelyLocked } from '../layer-lock'
import { hasExtendedPrototypeTriggers, PROTOTYPE_FLOW_SCHEMA, PROTOTYPE_TRIGGER_SCHEMA, uid, validatePrototypeFlows, type DesignDocument, type LocalReview } from '../model'
import { isPrototypeTrigger, normalizePrototypeKey } from '../prototype-triggers'
import { type Interaction, type Prototype, isPrototypeEasing, isSafePrototypeUrl, hasSchemaExtras, PROTOTYPE_TRANSITION_STYLES, prunePrototypeReferences } from '../prototype'
import { hasLogic, validateLogicActions } from '../prototype-logic'
import { prototypeInteractionNeedsSchema38, prototypeNeedsSchema38 } from '../schema-features'
import { hasControlCharacters, isWellFormedText } from '../shared/text'
import { AutomationError, type AutomationExtension } from './types'

const str = (v: unknown, name: string, max = 200) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max || hasControlCharacters(v) || !isWellFormedText(v)) {
    throw new Error(`Invalid ${name}`)
  }
  return v
}
const num = (v: unknown, name: string, lo: number, hi: number) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`Invalid ${name}`)
  return v
}
const obj = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Expected object')
  return v as Record<string, unknown>
}
/** Immer drafts cannot be structuredClone'd. The prototype panel validates inside
 * editor.change, so unwrap before cloning or the transition select rolls back. */
const copy = <T>(v: T): T => structuredClone(isDraft(v) ? current<T>(v as Draft<T>) : v)
const page = (d: DesignDocument, id: unknown) => {
  const p = d.pages.find(p => p.id === id)
  if (!p) throw new Error('Page not found')
  return p
}
const editablePage = (d: DesignDocument, id: unknown) => {
  const p = page(d, id)
  if (isProtectedPage(d, p.id) || pageDivider(p)) throw new Error('Cannot modify protected or read-only page')
  return p
}
function nodePageMap(d: DesignDocument): Map<string, string> {
  const map = new Map<string, string>()
  for (const p of d.pages) {
    const pending = [...p.children]
    while (pending.length) {
      const id = pending.pop()
      if (!id || map.has(id)) continue
      map.set(id, p.id)
      const children = d.nodes[id]?.children
      if (children?.length) pending.push(...children)
    }
  }
  return map
}
function assertNonVolatileNode(d: DesignDocument, nodeId: string, context: string) {
  if (d.nodes[nodeId]?.instanceOrigin) {
    throw new Error(`Cannot attach ${context} to generated instance internals`)
  }
}
function assertEditablePrototypeHost(d: DesignDocument, nodeId: string, nodePages: Map<string, string>) {
  const target = Object.hasOwn(d.nodes, nodeId) ? d.nodes[nodeId] : undefined
  if (!target) throw new Error('Invalid interaction owner')
  if (isEffectivelyLocked(d, nodeId)) throw new Error('Cannot modify prototype interactions on a locked layer')
  if (target.instanceOrigin) throw new Error('Cannot attach prototype interactions to generated instance internals')
  const ownerPageId = nodePages.get(nodeId)
  if (!ownerPageId || isProtectedPage(d, ownerPageId)) {
    throw new Error('Cannot modify prototype interactions on a protected or read-only page')
  }
}
function assertEditablePrototypeTargets(d: DesignDocument, events: readonly Interaction[], nodePages: Map<string, string>) {
  for (const event of events) {
    const pending = [...event.actions, ...(Array.isArray(event.endActions) ? event.endActions : [])]
    while (pending.length) {
      const action = pending.pop()
      if (!action) continue
      if (action.kind === 'if') {
        if (Array.isArray(action.thenActions)) pending.push(...action.thenActions)
        if (Array.isArray(action.elseIf)) {
          for (const branch of action.elseIf) {
            if (branch && Array.isArray(branch.actions)) pending.push(...branch.actions)
          }
        }
        if (Array.isArray(action.elseActions)) pending.push(...action.elseActions)
        continue
      }
      if ((NODE_TARGET_ACTIONS.includes(action.kind) || action.kind === 'media') && action.target !== undefined) {
        const targetPageId = nodePages.get(String(action.target))
        if (!targetPageId || isProtectedPage(d, targetPageId)) {
          throw new Error('Prototype action target cannot reside on a protected or read-only page')
        }
      }
      if (ANIMATION_ACTIONS.includes(action.kind) && typeof action.clipId === 'string') {
        const targetClip = d.animations?.find(c => c.id === action.clipId)
        if (!targetClip || isProtectedPage(d, targetClip.pageId)) {
          throw new Error('Prototype animation clip cannot reside on a protected or read-only page')
        }
      }
    }
  }
}
function visiblePrototype(d: DesignDocument): Prototype {
  const proto = d.prototype
  if (!proto) return { interactions: {} }
  const nodePages = nodePageMap(d)
  const isVisibleNode = (nodeId: string) => {
    const pageId = nodePages.get(nodeId)
    return !!pageId && !isProtectedPage(d, pageId)
  }
  const interactions: Record<string, Interaction[]> = {}
  for (const [ownerId, events] of Object.entries(proto.interactions)) {
    if (isVisibleNode(ownerId)) interactions[ownerId] = copy(events)
  }
  const out: Prototype = { interactions }
  if (proto.startNode !== undefined && isVisibleNode(proto.startNode)) {
    out.startNode = proto.startNode
  }
  if (proto.flows !== undefined) {
    const flows = proto.flows.filter(flow => isVisibleNode(flow.startNode))
    if (flows.length || !proto.flows.length) out.flows = copy(flows)
  }
  return out
}
function assertEditablePageId(d: DesignDocument, pageId: string, context: string) {
  if (isProtectedPage(d, pageId)) throw new Error(`Cannot modify ${context} on a protected or read-only page`)
}
function members(d: DesignDocument, pageId: string) {
  const seen = new Set<string>(), pending = [...page(d, pageId).children]
  while (pending.length) { const id = pending.pop()!; if (seen.has(id)) continue; seen.add(id); pending.push(...(d.nodes[id]?.children ?? [])) }
  return seen
}
function ids(d: DesignDocument, value: unknown, pageId: string) {
  if (!Array.isArray(value) || !value.length || value.length > 1024) throw new Error('Expected 1–1024 node IDs')
  const owned = members(d, pageId)
  return [...new Set(value.map(v => { const id = str(v, 'node ID', 128); if (!owned.has(id)) throw new Error('Node outside page'); return id }))]
}
function clip(d: DesignDocument, value: unknown): AnimationClip {
  const c = d.animations?.find(c => c.id === str(value, 'clip ID', 128))
  if (!c) throw new Error('Animation not found')
  return c
}
function easing(v: unknown): Easing {
  if (v === undefined) return { kind: 'linear' }
  const e = obj(v)
  if (e.kind === 'linear' || e.kind === 'hold') return { kind: e.kind }
  if (e.kind === 'named' && typeof e.name === 'string' && /^ease-(in|out|in-out)-(sine|quad|cubic|quart|quint|expo|circ)$/.test(e.name)) return { kind: 'named', name: e.name as Extract<Easing,{kind:'named'}>['name'] }
  if (e.kind === 'cubic') return { kind: 'cubic', x1:num(e.x1,'x1',0,1), y1:num(e.y1,'y1',-10,10), x2:num(e.x2,'x2',0,1), y2:num(e.y2,'y2',-10,10) }
  if (e.kind === 'spring') return { kind:'spring',mass:num(e.mass,'mass',0.0001,1e6),stiffness:num(e.stiffness,'stiffness',0.0001,1e6),damping:num(e.damping,'damping',0,1e6),velocity:num(e.velocity,'velocity',-1e6,1e6) }
  throw new Error('Unsupported easing')
}
const S = { type:'string', minLength:1, maxLength:128 }
const text = { type:'string', minLength:1, maxLength:10000 }
const nodes = { type:'array',items:S,minItems:1,maxItems:1024 }
function tool(name:string, description:string, mutates:boolean, properties:Record<string,unknown>, required:string[], execute:AutomationExtension['execute']):AutomationExtension {
  return {name,description,mutates,inputSchema:{type:'object',properties,required,additionalProperties:false},execute}
}
function reviews(d:DesignDocument,id:unknown) {
  const r=d.reviews?.find(r=>r.id===str(id,'review ID',128));if(!r)throw new Error('Review not found');return r
}
function assertClipTracksUnlocked(d: DesignDocument, c: AnimationClip) {
  const parents = allParents(d)
  const hasLocked = c.tracks.some(t => isEffectivelyLocked(d, t.nodeId, parents)) ||
    (c.motion?.pathTrims?.some(t => isEffectivelyLocked(d, t.nodeId, parents)) ?? false) ||
    (c.motion?.textAnimations?.some(t => isEffectivelyLocked(d, t.nodeId, parents)) ?? false)
  if (hasLocked) throw new AutomationError('locked_node', '动画图层已锁定，请先解锁')
}

function editReview(d:DesignDocument,p:Record<string,unknown>) {
  const r=reviews(d,p.id)
  assertEditablePageId(d,r.pageId,'reviews')
  if(p.messageId!==undefined){
    for(const key of ['kind','nodeId','category','properties','pinnedProperties']) if(p[key]!==undefined)throw new Error('Message edits only accept text')
    if(p.text===undefined)throw new Error('Message text required')
    const m=r.messages.find(m=>m.id===str(p.messageId,'message ID',128));if(!m)throw new Error('Message not found')
    m.text=str(p.text,'text',10000);return copy(m)
  }
  if(p.text!==undefined)throw new Error('Supply messageId to edit message text')
  let changed=false
  let nextKind: LocalReview['kind'] | undefined
  if(p.kind!==undefined){
    if(p.kind!=='comment'&&p.kind!=='annotation')throw new Error('Invalid review kind')
    nextKind=p.kind;changed=true
  }
  let hasNodeId=false
  let nextNodeId: string | undefined
  if(p.nodeId!==undefined){
    hasNodeId=true
    if(p.nodeId!==null){
      const nodeId=str(p.nodeId,'node ID',128)
      if(!d.nodes[nodeId]||!members(d,r.pageId).has(nodeId))throw new Error('Node outside page')
      assertNonVolatileNode(d,nodeId,'review')
      nextNodeId=nodeId
    }
    changed=true
  }
  let hasCategory=false
  let nextCategory: LocalReview['category'] | undefined
  if(p.category!==undefined){
    hasCategory=true
    if(p.category!==null){
      if(typeof p.category==='string'){
        if(!['general','development','interaction','accessibility','content'].includes(p.category))throw new Error('Invalid review category')
        nextCategory=p.category as LocalReview['category']
      } else {
        const c=obj(p.category),id=str(c.id,'category id',128),label=str(c.label,'category label',128),color=str(c.color,'category color',128)
        nextCategory={id,label,color}
      }
    }
    changed=true
  }
  const listUpdates: Array<{ key: 'properties' | 'pinnedProperties'; value: string[] | null }> = []
  for(const key of ['properties','pinnedProperties'] as const){
    if(p[key]===undefined)continue
    if(p[key]===null){listUpdates.push({key,value:null});changed=true;continue}
    const rawList=p[key]
    if(!Array.isArray(rawList)||rawList.length>128)throw new Error('Invalid annotation properties')
    const list=rawList.map(v=>str(v,'annotation property',128))
    if(new Set(list).size!==list.length)throw new Error('Duplicate annotation property')
    listUpdates.push({key,value:list});changed=true
  }
  if(!changed)throw new Error('review.edit requires at least one field')
  if(nextKind!==undefined)r.kind=nextKind
  if(hasNodeId){
    if(nextNodeId===undefined)delete r.nodeId
    else r.nodeId=nextNodeId
  }
  if(hasCategory){
    if(nextCategory===undefined)delete r.category
    else r.category=nextCategory
  }
  for(const {key,value} of listUpdates){
    if(value===null)delete r[key]
    else r[key]=value
  }
  return copy(r)
}
const SUPPORTED_PROTOTYPE_ACTIONS = new Set([
  'if','navigate','swap-with','overlay','swap-overlay','change-to','open-link','media','set-visibility',
  'play-animation','pause-animation','stop-animation','back','close-overlay','scroll-to','set-variable',
])
const PROTOTYPE_ACTION_FIELDS = [
  'url','linkParam','openInNewTab','transitionStyle','springPreset','springParams','expression','thenActions','elseIf','elseActions',
  'kind','target','targetNodeId','value','durationMs','easingCurve','overlayPosition','targetVariable','targetVariableModeId',
  'targetVariableSetId','targetVariableSetKey','targetVariableData','mediaAction','mediaSkipByAmount',
  'mediaSkipToTime','transitionShouldSmartAnimate','transitionOverridesEnabled','transitionPreserveScroll',
  'transitionResetScrollPosition','transitionResetInteractiveComponents','transitionResetVideoPosition',
  'scrollOffset','alignX','alignY','transitionDurationVar','transitionEasingVar','clipId',
]
const PROTOTYPE_INTERACTION_FIELDS = ['trigger','actions','delayMs','mediaHitTimeMs','condition','key','endActions']
const NODE_TARGET_ACTIONS = ['navigate','swap-with','overlay','swap-overlay','change-to','scroll-to','set-visibility']
const ANIMATION_ACTIONS = ['play-animation','pause-animation','stop-animation']
const DIRECTIONAL_TRANSITION_KINDS = ['navigate','swap-with','back','overlay','swap-overlay']
export function validatePrototype(d:DesignDocument, value:unknown): Prototype {
  const p=obj(value)
  if(Object.keys(p).some(k=>!['startNode','interactions','flows'].includes(k)))throw new Error('Unknown prototype field')
  validatePrototypeFlows(d, p.flows)
  if(p.startNode!==undefined && !Object.hasOwn(d.nodes, str(p.startNode,'start node',128)))throw new Error('Start node not found')
  const interactions=obj(p.interactions)
  if(Object.keys(interactions).length>10000)throw new Error('Too many interaction owners')
  for(const [id,raw] of Object.entries(interactions)){
    if(!Object.hasOwn(d.nodes, id)||!Array.isArray(raw)||raw.length>32)throw new Error('Invalid interaction owner/list')
    for(const value of raw){
      const event=obj(value)
      if(Object.keys(event).some(k=>!PROTOTYPE_INTERACTION_FIELDS.includes(k)))throw new Error('Unknown interaction field')
      if(!isPrototypeTrigger(event.trigger)||!Array.isArray(event.actions)||event.actions.length>32)throw new Error('Invalid interaction')
      if(event.trigger==='key'&&normalizePrototypeKey(event.key)!==event.key)throw new Error('Invalid prototype key')
      if(event.key!==undefined&&event.trigger!=='key')throw new Error('Invalid prototype key')
      if(event.endActions!==undefined&&event.trigger!=='while-hovering'&&event.trigger!=='while-pressing')throw new Error('Prototype end actions require a maintained trigger')
      if(event.endActions!==undefined&&(!Array.isArray(event.endActions)||event.endActions.length>32))throw new Error('Invalid interaction')
      if(event.delayMs!==undefined)num(event.delayMs,'delayMs',0,1e6)
      if(event.mediaHitTimeMs!==undefined){
        if(event.trigger!=='on-media-hit')throw new Error('mediaHitTimeMs requires on-media-hit trigger')
        if(event.delayMs!==undefined)throw new Error('Interaction cannot specify both delayMs and mediaHitTimeMs')
        const hitMs=num(event.mediaHitTimeMs,'mediaHitTimeMs',0,1e6)
        if(!Number.isInteger(hitMs))throw new Error('Invalid mediaHitTimeMs')
      }
      if(event.trigger==='on-media-end'&&event.delayMs!==undefined&&event.delayMs!==0)throw new Error('Prototype on-media-end trigger cannot carry a hit time')
      if(event.condition!==undefined){const c=obj(event.condition);if(Object.keys(c).some(k=>!['variable','equals'].includes(k)))throw new Error('Unknown condition field');if(!d.designSystem?.variables||!Object.hasOwn(d.designSystem.variables,String(c.variable)))throw new Error('Condition variable not found')}
      validateLogicActions(d,event.actions as import('../prototype').PrototypeAction[])
      if(event.endActions)validateLogicActions(d,event.endActions as import('../prototype').PrototypeAction[])
      const pending=[...event.actions,...(Array.isArray(event.endActions)?event.endActions:[])]
      while(pending.length){
        const rawAction=pending.pop()
        const a=obj(rawAction)
        if(Object.keys(a).some(k=>!PROTOTYPE_ACTION_FIELDS.includes(k)))throw new Error('Unknown prototype action field')
        const kind=String(a.kind)
        if(!SUPPORTED_PROTOTYPE_ACTIONS.has(kind))throw new Error('Unsupported prototype action')
        if(NODE_TARGET_ACTIONS.includes(kind)){
          if(kind==='navigate'&&a.target===undefined){}
          else if(typeof a.target!=='string'||!Object.hasOwn(d.nodes,a.target))throw new Error('Action target not found')
        }
        if(a.scrollOffset!==undefined){
          if(kind!=='scroll-to')throw new Error('scrollOffset requires a scroll-to action')
          const offset=obj(a.scrollOffset)
          if(Object.keys(offset).some(key=>key!=='x'&&key!=='y'))throw new Error('Unknown scroll offset field')
          num(offset.x,'scrollOffset.x',-1e7,1e7);num(offset.y,'scrollOffset.y',-1e7,1e7)
        }
        if(a.alignX!==undefined||a.alignY!==undefined){
          if(kind!=='scroll-to')throw new Error('Scroll alignment requires a scroll-to action')
          if(a.alignX!==undefined&&!['start','center','end'].includes(String(a.alignX)))throw new Error('Invalid scroll alignment')
          if(a.alignY!==undefined&&!['start','center','end'].includes(String(a.alignY)))throw new Error('Invalid scroll alignment')
        }
        if(a.springParams!==undefined){
          const sp=obj(a.springParams)
          if(Object.keys(sp).some(k=>!['mass','stiffness','damping','initialVelocity'].includes(k)))throw new Error('Unknown springParams field')
          num(sp.mass,'springParams.mass',0.0001,1e6)
          num(sp.stiffness,'springParams.stiffness',0.0001,1e6)
          num(sp.damping,'springParams.damping',0,1e6)
          if(sp.initialVelocity!==undefined)num(sp.initialVelocity,'springParams.initialVelocity',-1e6,1e6)
        }
        if(a.transitionResetVideoPosition!==undefined&&typeof a.transitionResetVideoPosition!=='boolean')throw new Error('Invalid video reset flag')
        if(kind==='change-to'&&(typeof a.target!=='string'||!Object.hasOwn(d.nodes,a.target)||!d.nodes[a.target]?.component))throw new Error('Prototype change-to destination must be a component')
        if(kind==='open-link'&&a.target!==undefined)throw new Error('Prototype open-link action cannot target a node')
        if(kind==='open-link'){
          if(a.url===undefined&&a.linkParam===undefined)throw new Error('Invalid external prototype URL or target')
          if(a.url!==undefined&&!isSafePrototypeUrl(a.url))throw new Error('Invalid external prototype URL or target')
          if(a.openInNewTab!==undefined&&typeof a.openInNewTab!=='boolean')throw new Error('Invalid external prototype URL or target')
        }
        if(kind!=='open-link' && (a.url!==undefined || a.linkParam!==undefined || a.openInNewTab!==undefined))throw new Error('URL fields require an open-link action')
        if(kind==='media'&&a.target!==undefined&&(typeof a.target!=='string'||!Object.hasOwn(d.nodes,a.target)))throw new Error('Action target not found')
        if(ANIMATION_ACTIONS.includes(kind)){
          if(a.target!==undefined)throw new Error('Prototype animation action cannot target a node')
          const clipId=a.clipId
          if(typeof clipId!=='string'||!clipId||clipId.length>128||!d.animations?.some(c=>c.id===clipId))throw new Error('Missing or invalid prototype animation clipId')
        } else if(a.clipId!==undefined)throw new Error('Prototype clipId requires an animation bridge action')
        if(kind==='set-visibility'&&a.value!==undefined&&typeof a.value!=='boolean'&&!['show','hide','toggle'].includes(String(a.value)))throw new Error('Invalid visibility mode')
        if(a.transitionStyle!==undefined){
          const style=String(a.transitionStyle), validStyle=kind==='change-to'
            ? ['none','dissolve'].includes(style)
            : DIRECTIONAL_TRANSITION_KINDS.includes(kind) && (PROTOTYPE_TRANSITION_STYLES as readonly string[]).includes(style)
          if(!validStyle)throw new Error('Invalid directional transition')
        }
        if(kind==='set-variable'){
          const varId = a.targetVariable || (a.targetVariableData as {id?:string}|undefined)?.id || a.target
          const modeId = a.targetVariableModeId || (a.targetVariableData as {modeId?:string}|undefined)?.modeId
          const setId = a.targetVariableSetId || a.targetVariableSetKey
          const isModeSwitch = !varId && a.value === undefined && !!modeId && !!setId
          if (isModeSwitch) {
            const cols = d.designSystem?.collections
            const col = cols && Object.hasOwn(cols, String(setId)) ? cols[String(setId)] : undefined
            if (!col || !col.modes.includes(String(modeId))) throw new Error('Action variable mode not found')
          } else if (!d.designSystem?.variables || !Object.hasOwn(d.designSystem.variables, String(varId))) {
            throw new Error('Action variable not found')
          }
        }
        if(kind==='if'){
          pending.push(...a.thenActions as unknown[],...a.elseActions as unknown[])
          if(Array.isArray(a.elseIf)){
            for(const branch of a.elseIf){
              const b=obj(branch)
              if(Array.isArray(b.actions))pending.push(...b.actions)
            }
          }
        }
        if(a.durationMs!==undefined)num(a.durationMs,'durationMs',0,10000)
        if(a.easingCurve!==undefined&&!isPrototypeEasing(a.easingCurve))throw new Error('Invalid prototype easing')
      }
    }
  }
  return copy(p as unknown as Prototype)
}
export const interactionExtensions: AutomationExtension[] = [
  tool('prototype.get','Read authored prototype actions; does not execute navigation.',false,{},[],d=>visiblePrototype(d)),
  tool('prototype.set','Replace authored prototype graph atomically; validates targets. Does not launch URLs or execute actions.',true,{prototype:{type:'object'}},['prototype'],(d,p)=>{
    const next=validatePrototype(d,p.prototype)
    const nodePages=nodePageMap(d)
    if(next.startNode!==undefined){
      const startPageId=nodePages.get(next.startNode)
      if(!startPageId||isProtectedPage(d,startPageId))throw new Error('Prototype startNode cannot reside on a protected or read-only page')
      assertNonVolatileNode(d,next.startNode,'prototype startNode')
    }
    if(next.flows){
      for(const flow of next.flows){
        const flowPageId=nodePages.get(flow.startNode)
        if(!flowPageId||isProtectedPage(d,flowPageId))throw new Error('Prototype flow startNode cannot reside on a protected or read-only page')
        assertNonVolatileNode(d,flow.startNode,'prototype flow startNode')
      }
    }
    const prevInteractions=d.prototype?.interactions??{}
    const allOwners=new Set([...Object.keys(prevInteractions),...Object.keys(next.interactions)])
    for(const ownerId of allOwners){
      const prevList=prevInteractions[ownerId]
      const nextList=next.interactions[ownerId]
      if(!prevList||!nextList||JSON.stringify(prevList)!==JSON.stringify(nextList)){
        assertEditablePrototypeHost(d,ownerId,nodePages)
      }
      if(nextList)assertEditablePrototypeTargets(d,nextList,nodePages)
    }
    d.prototype=next
    const events=Object.values(d.prototype.interactions)
    const extended=events.some(events=>events.some(e=>e.actions.some(a=>a.easingCurve!==undefined||a.overlayPosition!==undefined||hasSchemaExtras(a))))
    const logic=events.some(list=>list.some(e=>hasLogic(e.actions)||(e.endActions?hasLogic(e.endActions):false)))
    let required=4
    if(extended)required=Math.max(required,12)
    if(logic)required=Math.max(required,15)
    if(hasExtendedPrototypeTriggers(d))required=Math.max(required,PROTOTYPE_TRIGGER_SCHEMA)
    if(d.prototype.flows!==undefined)required=Math.max(required,PROTOTYPE_FLOW_SCHEMA)
    if(prototypeNeedsSchema38(d))required=Math.max(required,38)
    d.schemaVersion=Math.max(d.schemaVersion,required) as DesignDocument['schemaVersion']
    return copy(d.prototype)
  }),
  tool('prototype.interaction.set','Add or replace one interaction using the shared prototype validator. Undoable and batch-compatible.',true,{nodeId:S,index:{type:'integer',minimum:0,maximum:31},interaction:{type:'object'}},['nodeId','index','interaction'],(d,p)=>{
    const nodeId=str(p.nodeId,'node ID',128),index=num(p.index,'index',0,31)
    if(!Number.isInteger(index)||!Object.hasOwn(d.nodes, nodeId))throw new Error('Invalid interaction index/owner')
    const nodePages=nodePageMap(d)
    assertEditablePrototypeHost(d,nodeId,nodePages)
    const next=copy(d.prototype??{interactions:{}}),events=next.interactions[nodeId]??=[]
    if(index>events.length)throw new Error('Interaction index must replace or append')
    events[index]=copy(p.interaction as Interaction)
    const validated=validatePrototype(d,next)
    const saved=validated.interactions[nodeId]?.[index]
    if(!saved)throw new Error('Invalid interaction')
    assertEditablePrototypeTargets(d,[saved],nodePages)
    d.prototype=validated
    const floor=prototypeInteractionNeedsSchema38(saved)?38:
      (['drag','key','mouse-down','mouse-up','touch-down','touch-up','while-hovering','while-pressing'] as string[]).includes(saved.trigger)||saved.key||saved.endActions?PROTOTYPE_TRIGGER_SCHEMA:
      hasLogic(saved.actions)||(saved.endActions?hasLogic(saved.endActions):false)?15:12
    d.schemaVersion=Math.max(d.schemaVersion,floor) as DesignDocument['schemaVersion']
    return copy(saved)
  }),
  tool('prototype.interaction.remove','Remove one interaction atomically; undoable and batch-compatible.',true,{nodeId:S,index:{type:'integer',minimum:0,maximum:31}},['nodeId','index'],(d,p)=>{
    const nodeId=str(p.nodeId,'node ID',128),next=copy(d.prototype??{interactions:{}}),events=next.interactions[nodeId],index=num(p.index,'index',0,31)
    if(!Number.isInteger(index)||!events?.[index])throw new Error('Interaction not found')
    assertEditablePrototypeHost(d,nodeId,nodePageMap(d))
    events.splice(index,1);if(!events.length)delete next.interactions[nodeId]
    d.prototype=validatePrototype(d,next);return {removed:true}
  }),
  tool('animation.list','List authored animation clips and track counts.',false,{pageId:S},[],(d,p)=>({clips:(d.animations??[]).filter(c=>!isProtectedPage(d,c.pageId)&&(p.pageId===undefined||c.pageId===p.pageId)).map(({tracks,...c})=>({...c,trackCount:tracks.length}))})),
  tool('animation.get','Read one authored animation clip.',false,{id:S},['id'],(d,p)=>{const c=clip(d,p.id);if(isProtectedPage(d,c.pageId))throw new Error('Animation not found');return copy(c)}),
  tool('animation.create','Create a clip from current authored node poses; no rendering or playback.',true,{pageId:S,nodeIds:nodes,descendants:{type:'boolean'},name:{type:'string',minLength:1,maxLength:200}},['pageId','nodeIds'],(d,p)=>{
    const pageId=editablePage(d,p.pageId).id
    if(p.descendants!==undefined&&typeof p.descendants!=='boolean')throw new Error('Invalid descendants')
    if((d.animations?.length??0)>=256)throw new Error('Animation limit reached')
    const targetIds=ids(d,p.nodeIds,pageId)
    for(const targetId of targetIds)assertNonVolatileNode(d,targetId,'animation track')
    const c=createClip(d,pageId,targetIds,p.descendants!==false)
    if(p.name!==undefined)c.name=str(p.name,'name')
    ;(d.animations??=[]).push(c);d.schemaVersion=Math.max(d.schemaVersion,5) as DesignDocument['schemaVersion'];promoteLayoutSpacingSchema(d);return copy(c)
  }),
  tool('animation.update','Update clip timing/name without silently dropping keyframes.',true,{id:S,name:{type:'string',minLength:1,maxLength:200},durationMs:{type:'number',minimum:1,maximum:1e6},delayMs:{type:'number',minimum:0,maximum:1e6},repeat:{enum:['once','loop','alternate']}},['id'],(d,p)=>{
    const c=clip(d,p.id)
    assertEditablePageId(d,c.pageId,'animations')
    assertClipTracksUnlocked(d,c)
    const nextName=p.name!==undefined?str(p.name,'name'):undefined
    let nextDuration: number | undefined
    if(p.durationMs!==undefined){
      const n=num(p.durationMs,'durationMs',1,1e6)
      if(c.tracks.some(t=>t.keyframes.some(k=>k.timeMs>n)))throw new Error('Duration would discard keyframes')
      nextDuration=n
    }
    const nextDelay=p.delayMs!==undefined?num(p.delayMs,'delayMs',0,1e6):undefined
    let nextRepeat: AnimationClip['repeat'] | undefined
    if(p.repeat!==undefined){
      if(!['once','loop','alternate'].includes(String(p.repeat)))throw new Error('Invalid repeat')
      nextRepeat=p.repeat as AnimationClip['repeat']
    }
    if(nextName!==undefined)c.name=nextName
    if(nextDuration!==undefined)c.durationMs=nextDuration
    if(nextDelay!==undefined)c.delayMs=nextDelay
    if(nextRepeat!==undefined)c.repeat=nextRepeat
    return copy(c)
  }),
  tool('animation.delete','Delete one authored animation clip.',true,{id:S},['id'],(d,p)=>{
    const c=clip(d,p.id)
    assertEditablePageId(d,c.pageId,'animations')
    assertClipTracksUnlocked(d,c)
    const beforeSnapshot: DesignDocument = { ...d, animations: [...(d.animations ?? [])] }
    d.animations=(d.animations??[]).filter(x=>x.id!==c.id)
    prunePrototypeReferences(beforeSnapshot, d)
    return {id:c.id}
  }),
  tool('animation.keyframe.record','Record current authored node poses into a clip at a time; replaces same-time keys.',true,{id:S,nodeIds:nodes,timeMs:{type:'number',minimum:0,maximum:1e6},easing:{type:'object'},descendants:{type:'boolean'}},['id','nodeIds','timeMs'],(d,p)=>{
    const c=clip(d,p.id);assertEditablePageId(d,c.pageId,'animations');if(p.descendants!==undefined&&typeof p.descendants!=='boolean')throw new Error('Invalid descendants')
    const targetIds=ids(d,p.nodeIds,c.pageId)
    for(const targetId of targetIds)assertNonVolatileNode(d,targetId,'animation track')
    recordKeyframe(d,c,targetIds,num(p.timeMs,'timeMs',0,c.durationMs),easing(p.easing),p.descendants!==false);return copy(c)
  }),
  tool('animation.keyframe.remove','Remove an exact-time keyframe; refuses to leave a track empty.',true,{id:S,nodeId:S,timeMs:{type:'number',minimum:0,maximum:1e6}},['id','nodeId','timeMs'],(d,p)=>{
    const c=clip(d,p.id);assertEditablePageId(d,c.pageId,'animations');const t=c.tracks.find(t=>t.nodeId===p.nodeId);if(!t)throw new Error('Track not found')
    if(isEffectivelyLocked(d,t.nodeId))throw new Error('动画图层已锁定，请先解锁')
    const at=t.keyframes.findIndex(k=>k.timeMs===num(p.timeMs,'timeMs',0,c.durationMs));if(at<0)throw new Error('Keyframe not found');if(t.keyframes.length===1)throw new Error('Cannot empty a track');t.keyframes.splice(at,1);return copy(c)
  }),
  tool('review.list','Read local comments/annotations; no remote publishing.',false,{pageId:S,offset:{type:'integer',minimum:0},limit:{type:'integer',minimum:1,maximum:100}},[],(d,p)=>{
    const offset=num(p.offset??0,'offset',0,1e6),limit=num(p.limit??50,'limit',1,100);if(!Number.isInteger(offset)||!Number.isInteger(limit))throw new Error('Invalid pagination')
    const rows=(d.reviews??[]).filter(r=>!isProtectedPage(d,r.pageId)&&(p.pageId===undefined||r.pageId===p.pageId));return{items:copy(rows.slice(offset,offset+limit)),total:rows.length,nextOffset:offset+limit<rows.length?offset+limit:null}
  }),
  tool('review.create','Create a local automation-authored comment or annotation. Never impersonates a human author.',true,{pageId:S,nodeId:S,x:{type:'number'},y:{type:'number'},text,kind:{enum:['comment','annotation']}},['pageId','x','y','text'],(d,p)=>{
    const pageId=editablePage(d,p.pageId).id
    if(p.nodeId!==undefined){
      const [targetId]=ids(d,[p.nodeId],pageId)
      assertNonVolatileNode(d,targetId,'review')
    }
    const kind=p.kind??'comment';if(kind!=='comment'&&kind!=='annotation')throw new Error('Invalid review kind')
    if((d.reviews?.length??0)>=2000)throw new Error('Review limit reached')
    const r:LocalReview={id:uid(),pageId,...(p.nodeId?{nodeId:String(p.nodeId)}:{}),position:{x:num(p.x,'x',-1e7,1e7),y:num(p.y,'y',-1e7,1e7)},kind,resolved:false,messages:[{id:uid(),author:'Automation',text:str(p.text,'text',10000),createdAt:Date.now()}]}
    ;(d.reviews??=[]).push(r);d.schemaVersion=Math.max(d.schemaVersion,10) as DesignDocument['schemaVersion'];return copy(r)
  }),
  tool('review.reply','Append an automation-authored message to a local review.',true,{id:S,text},['id','text'],(d,p)=>{const r=reviews(d,p.id);assertEditablePageId(d,r.pageId,'reviews');if(r.messages.length>=1000)throw new Error('Message limit reached');const m={id:uid(),author:'Automation',text:str(p.text,'text',10000),createdAt:Date.now()};r.messages.push(m);return copy(m)}),
  tool('review.edit','Edit one existing local review message or annotation metadata; author and timestamps are immutable.',true,{id:S,messageId:S,text,kind:{enum:['comment','annotation']},nodeId:{type:['string','null']},category:{type:['object','string','null']},properties:{type:['array','null'],maxItems:128},pinnedProperties:{type:['array','null'],maxItems:128}},['id'],editReview),
  tool('review.update','Alias of review.edit for updating local review content or annotation metadata.',true,{id:S,messageId:S,text,kind:{enum:['comment','annotation']},nodeId:{type:['string','null']},category:{type:['object','string','null']},properties:{type:['array','null'],maxItems:128},pinnedProperties:{type:['array','null'],maxItems:128}},['id'],editReview),
  tool('review.deleteMessage','Delete one message from a local review while keeping at least one message.',true,{id:S,messageId:S},['id','messageId'],(d,p)=>{
    const r=reviews(d,p.id);assertEditablePageId(d,r.pageId,'reviews');const messageId=str(p.messageId,'message ID',128), at=r.messages.findIndex(m=>m.id===messageId)
    if(at<0)throw new Error('Message not found')
    if(r.messages.length<=1)throw new Error('Cannot delete the only message')
    const [removed]=r.messages.splice(at,1);return {id:r.id,messageId:removed.id}
  }),
  tool('review.resolve','Set the resolved state of a local review.',true,{id:S,resolved:{type:'boolean'}},['id','resolved'],(d,p)=>{const r=reviews(d,p.id);assertEditablePageId(d,r.pageId,'reviews');if(typeof p.resolved!=='boolean')throw new Error('Invalid resolved');r.resolved=p.resolved;return copy(r)}),
  tool('review.delete','Delete a local review through undoable document transaction.',true,{id:S},['id'],(d,p)=>{const r=reviews(d,p.id);assertEditablePageId(d,r.pageId,'reviews');d.reviews=(d.reviews??[]).filter(x=>x.id!==r.id);return{id:r.id}}),
]

import {
  definitionOwner,
  effectiveComponentProperties,
  family,
  insertInstance,
  instanceReferences,
  swapInstance,
  templateMap,
} from './components'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { allParents, type ParentMap } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'
import { allActions } from './prototype-logic'
import { interactivePath } from './selection-hierarchy'
import { applySketchLayerStyle } from './sketch-layer-style'
import { applySketchTextStyle } from './sketch-text-style'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { sketchComponentEntries } from './sketch-variants'
import { sketchAssetDisabled } from './sketch-library-external'

const REPLACE_MESSAGES = {
  en: {
    protectedPage: 'Cannot replace layers on a protected or read-only library page.',
    cyclicComponent: 'Cannot replace this layer with a component that would create a cyclic dependency.',
    descendantReferences: 'Cannot replace this container with a component because its child layers still have animations, prototype interactions, reviews, or connectors. Remove those references first.',
  },
  'zh-CN': {
    protectedPage: '无法替换受保护或只读外部库页面中的图层。',
    cyclicComponent: '不能将图层替换为会形成循环依赖的组件。',
    descendantReferences: '无法替换为组件：所选容器的子图层仍包含动效、原型交互、批注或连线引用，请先清理相关引用。',
  },
} as const

const RETAINED_REPLACE_BINDING_KEYS = [
  'sketchLayerFlags',
  'sketchModernLayout', 'sketchModernLayoutModeled', 'sketchLegacyConstraints',
  'sketchFixedUnpinnedAxes', 'sketchStack', 'sketchInferredGroupLayout', 'sketchSmartLayout',
  'sketchExportFormatFields', 'sketchTrimTransparentPixels', 'sketchExportLayerOptions',
  'sketchExportIncludedLayerIds', 'exportGroupContentsOnly', 'sketchOmitFrameFillInExport',
  'sketchSourceHotspot', 'sketchFlowOverlay', 'sketchOverlay', 'figOverlayFrameSettings',
  'sketchPrototypeViewport', 'sketchPrototypePaging', 'prototypeDevicePreset', 'prototypeExtendedKeys',
] as const

function replaceMessage(key: keyof typeof REPLACE_MESSAGES['en']): string {
  const locale = interfacePreference.getSnapshot().locale
  return REPLACE_MESSAGES[locale][key]
}

function componentDependencies(doc: DesignDocument, componentId: string, parents: ParentMap): Set<string> {
  const deps = new Set<string>()
  const comp = doc.nodes[componentId]
  if (!comp?.component) return deps
  for (const targetId of new Set(templateMap(doc, componentId).values())) {
    const node = doc.nodes[targetId]
    if (!node) continue
    for (const ref of instanceReferences(doc, node, parents)) deps.add(ref)
  }
  for (const prop of Object.values(effectiveComponentProperties(doc, componentId, parents))) {
    if (prop.kind !== 'instance-swap') continue
    if (typeof prop.defaultValue === 'string' && doc.nodes[prop.defaultValue]?.component) {
      deps.add(prop.defaultValue)
    }
    if (prop.variantValues) {
      for (const value of Object.values(prop.variantValues)) {
        if (typeof value === 'string' && doc.nodes[value]?.component) deps.add(value)
      }
    }
  }
  return deps
}

function wouldCreateComponentCycle(
  doc: DesignDocument,
  targetIds: readonly string[],
  candidateId: string,
  parents: ParentMap,
): boolean {
  const enclosing = new Set<string>()
  for (const id of targetIds) {
    const owner = definitionOwner(doc, id, parents)
    if (owner) enclosing.add(owner)
  }
  if (!enclosing.size) return false
  if (enclosing.has(candidateId)) return true
  const visited = new Set<string>([candidateId])
  const stack = [candidateId]
  while (stack.length) {
    const current = stack.pop()
    if (!current) continue
    for (const dep of componentDependencies(doc, current, parents)) {
      if (enclosing.has(dep)) return true
      if (!visited.has(dep)) {
        visited.add(dep)
        stack.push(dep)
      }
    }
  }
  return false
}

function hasReferencedDescendants(doc: DesignDocument, descendantIds: ReadonlySet<string>): boolean {
  if (!descendantIds.size) return false
  if (doc.animations?.some(clip => clip.tracks.some(track => descendantIds.has(track.nodeId)))) {
    return true
  }
  if (doc.prototype) {
    if (doc.prototype.startNode && descendantIds.has(doc.prototype.startNode)) return true
    if (doc.prototype.flows?.some(flow => descendantIds.has(flow.startNode))) return true
    for (const [ownerId, events] of Object.entries(doc.prototype.interactions ?? {})) {
      if (descendantIds.has(ownerId)) return true
      for (const event of events) {
        const actions = allActions([...event.actions, ...(event.endActions ?? [])])
        if (actions.some(action => typeof action.target === 'string' && descendantIds.has(action.target))) {
          return true
        }
      }
    }
  }
  if (doc.reviews?.some(review => review.nodeId !== undefined && descendantIds.has(review.nodeId))) {
    return true
  }
  for (const other of Object.values(doc.nodes)) {
    if (descendantIds.has(other.id) || !other.connector) continue
    if (
      (other.connector.from.nodeId && descendantIds.has(other.connector.from.nodeId)) ||
      (other.connector.to.nodeId && descendantIds.has(other.connector.to.nodeId))
    ) {
      return true
    }
  }
  return false
}

export const sketchReplaceCommands = ['sketch-replace-with-component','sketch-replace-layer-style','sketch-replace-text-style'] as const
export type SketchReplaceKind = 'component' | 'paint' | 'text'
export type ReplaceSelection = {
  kind: SketchReplaceKind
  ids: string[]
  page: string
  generation: number
  base: DesignDocument
}

function insideBooleanOperation(doc: DesignDocument, id: string, parents: ReadonlyMap<string, string>): boolean {
  for (let at = parents.get(id); at && doc.nodes[at]; at = parents.get(at)) {
    if (doc.nodes[at].booleanOperation) return true
  }
  return false
}

function eligible(editor:Editor,kind:SketchReplaceKind) {
  if (editor.readOnly || interfacePreference.getSnapshot().uiMode !== 'sketch' || editor.state.busy || editor.interactionActive) return []
  const {doc,page}=editor.state, parents=editor.parentMap(doc)
  if (isProtectedPage(doc, page)) return []
  const protectedScope = createProtectedNodeScope(doc, parents)
  const ids=editor.topSelection()
  if (ids.length!==editor.topSelection(true).length || ids.some(id=>!interactivePath(doc,page,id,false,parents).length)) return []
  for (const id of ids) {
    if (protectedNodeReason(doc, id, protectedScope) !== null) return []
    const n=doc.nodes[id]
    if (n.instanceOrigin || n.kind==='slice' || n.kind==='section' || n.componentSet) return []
    if (kind==='paint') {
      if (n.instance) return []
    } else if (kind==='text') {
      if (n.instance || n.kind!=='text') return []
    } else {
      if (insideBooleanOperation(doc, id, parents)) return []
      if (!n.instance) {
        const pending=[id]
        while (pending.length) {
          const child=doc.nodes[pending.pop()!]
          if (child.component || child.componentSet || child.locked || child.mask) return []
          if (!child.instance) for (const key of child.children) pending.push(key)
        }
      }
    }
  }
  return ids
}

export const canReplaceSketchSelection=(editor:Editor,kind:SketchReplaceKind)=>eligible(editor,kind).length>0

export function replacementSelection(editor:Editor,kind:SketchReplaceKind):ReplaceSelection|undefined {
  const ids=eligible(editor,kind)
  return ids.length ? {kind,ids,page:editor.state.page,generation:editor.sessionGeneration,base:editor.authoredDocument} : undefined
}

export function sketchReplacementCandidates(target:ReplaceSelection) {
  const {base,kind,ids}=target
  if (kind==='paint' || kind==='text') return Object.entries(base.designSystem?.styles??{})
    .filter(([id,style])=>style.kind===kind && !sketchAssetDisabled(base, kind==='paint'?'layer':'text', id))
    .map(([id,{name}])=>({id,name}))
  const parents = allParents(base)
  return sketchComponentEntries(base, ids.length===1 ? base.nodes[ids[0]].instance?.componentId : undefined)
    .filter(source=>!sketchAssetDisabled(base,'symbols',source.id))
    .filter(source=>!ids.every(id=>base.nodes[id].instance?.componentId===source.id))
    .filter(source=>!wouldCreateComponentCycle(base, ids, source.id, parents))
}

/** Keep authored placement identity and sibling index. Never flatten a
 * component to pictures or replace the main definition with a copy. */
function replaceComponent(doc:DesignDocument, page:string, n:DesignNode, source:string, parent:string|undefined) {
  const parents = allParents(doc)
  if (insideBooleanOperation(doc, n.id, parents)) {
    throw new Error('不能将布尔运算操作数替换为组件。')
  }
  if (wouldCreateComponentCycle(doc, [n.id], source, parents)) {
    throw new Error(replaceMessage('cyclicComponent'))
  }
  const bounds={width:n.width,height:n.height}
  if (n.instance) {
    const prefs=interfacePreference.getSnapshot()
    swapInstance(doc,n.id,source,prefs.locale,prefs.sketchPreserveInstanceSize)
    return
  }
  const descendants = new Set<string>()
  const collect = [...n.children]
  while (collect.length) {
    const childId = collect.pop()
    if (!childId || descendants.has(childId)) continue
    descendants.add(childId)
    const childNode = doc.nodes[childId]
    if (childNode) for (const next of childNode.children) collect.push(next)
  }
  if (hasReferencedDescendants(doc, descendants)) {
    throw new Error(replaceMessage('descendantReferences'))
  }
  const siblings = parent && doc.nodes[parent] ? doc.nodes[parent].children : doc.pages.find(p=>p.id===page)!.children
  const temporary = insertInstance(doc,source,page,{x:0,y:0},parent && doc.nodes[parent]?parent:undefined)
  if (siblings.pop()!==temporary) throw new Error('组件置入位置已更改')
  const placement=doc.nodes[temporary]
  const name=family(doc,source)?.name ?? doc.nodes[source].name
  const {id}=n
  for (const old of descendants) delete doc.nodes[old]
  delete doc.nodes[temporary]
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string,{bindings?:Record<string,string>}>|undefined
  if (metadata?.[id]) {
    const previous=metadata[id].bindings ?? {}
    const retained=Object.fromEntries(RETAINED_REPLACE_BINDING_KEYS.filter(k=>Object.hasOwn(previous,k)).map(k=>[k,previous[k]]))
    if (Object.keys(retained).length) metadata[id]={...metadata[id],bindings:retained}
    else {
      const nextEntry = {...metadata[id]}
      delete nextEntry.bindings
      if (Object.keys(nextEntry).length) metadata[id] = nextEntry
      else delete metadata[id]
    }
  }
  placement.id=id
  placement.name=name
  placement.width=n.width
  placement.height=n.height
  placement.transform=[...n.transform]
  placement.constraints=cloneValue(n.constraints)
  placement.sizing=cloneValue(n.sizing)
  placement.componentKey=n.componentKey
  placement.variableModes=cloneValue(n.variableModes)
  placement.exportSettings=cloneValue(n.exportSettings)
  placement.maskChain=n.maskChain
  delete placement.sketchTemplate
  placement.instance!.overrides.$root={ ...bounds, name,
    ...(placement.exportSettings?.length ? {exportSettings:cloneValue(placement.exportSettings)} : {}),
  }
  doc.nodes[id]=placement
  // Let the existing responsive Sketch resolver scale unpinned children.
  setSketchNodeBinding(doc,placement,'sketchResponsiveSymbolInstance','true')
}

export function replaceSketchSelection(editor:Editor,target:ReplaceSelection,source:string) {
  const current=()=>{
    const now=replacementSelection(editor,target.kind)
    return now?.base===target.base && now.generation===target.generation && now.page===target.page &&
      now.ids.length===target.ids.length && now.ids.every((id,i)=>id===target.ids[i])
  }
  const en=interfacePreference.getSnapshot().locale==='en'
  if (!current() || !commitPendingEdits(editor) || !current()) return en
    ? 'The selection changed. Open Replace again.' : '选区已变化，请重新打开替换列表。'
  if (!sketchReplacementCandidates(target).some(item=>item.id===source)) return en
    ? 'This replacement is unavailable.' : '此替换项已不可用。'
  const parents=editor.parentMap(target.base)
  const result=editor.change(target.kind==='paint'?'替换图层样式':target.kind==='text'?'替换文字样式':'替换为组件',doc=>{
    if (isProtectedPage(doc, target.page)) throw new Error(replaceMessage('protectedPage'))
    const protectedScope = createProtectedNodeScope(doc)
    for(const id of target.ids) {
      if (protectedNodeReason(doc, id, protectedScope) !== null) throw new Error(replaceMessage('protectedPage'))
      const n=doc.nodes[id]
      if(target.kind==='component') {
        replaceComponent(doc,target.page,n,source,parents.get(id))
      } else if(target.kind==='text') {
        const style=doc.designSystem!.styles[source]
        if (style?.kind === 'text') applySketchTextStyle(doc, n, source, style)
        else n.styleRefs = { ...n.styleRefs, textStyle: source }
      } else {
        const style=doc.designSystem!.styles[source]
        // Replacing a style also removes effects and borders absent from
        // the new style. The resulting paint reference stays library-linked.
        if(n.styleRefs){delete n.styleRefs.strokes;delete n.styleRefs.effects}
        n.strokes=[]
        n.effects=[]
        applySketchLayerStyle(n,source,style,doc)
      }
    }
  },target.ids)
  if(result.status==='rejected') return result.message
  if(result.status!=='committed' && result.status!=='unchanged') return en ? 'Finish the current edit first.' : '请先完成当前编辑。'
}

const dialogs=new WeakMap<Editor,(kind:SketchReplaceKind)=>void>()
export function bindSketchSelectionReplacement(editor:Editor,open:(kind:SketchReplaceKind)=>void) {
  dialogs.set(editor,open)
  return ()=>{ if(dialogs.get(editor)===open)dialogs.delete(editor) }
}
export function requestSketchSelectionReplacement(editor:Editor,kind:SketchReplaceKind) {
  if(canReplaceSketchSelection(editor,kind)) dialogs.get(editor)?.(kind)
}

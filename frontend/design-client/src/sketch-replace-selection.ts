import { family, insertInstance, swapInstance } from './components'
import { cloneValue } from './draft'
import type { Editor } from './engine'
import { allParents } from './geometry'
import type { DesignDocument, DesignNode } from './model'
import { interfacePreference } from './interface-preference'
import { commitPendingEdits } from './pending-edits'
import { interactivePath } from './selection-hierarchy'
import { applySketchLayerStyle } from './sketch-layer-style'
import { applySketchTextStyle } from './sketch-text-style'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { sketchComponentEntries } from './sketch-variants'
import { sketchAssetDisabled } from './sketch-library-external'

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
  const ids=editor.topSelection()
  if (ids.length!==editor.topSelection(true).length || ids.some(id=>!interactivePath(doc,page,id,false,parents).length)) return []
  for (const id of ids) {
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
  return sketchComponentEntries(base, ids.length===1 ? base.nodes[ids[0]].instance?.componentId : undefined)
    .filter(source=>!sketchAssetDisabled(base,'symbols',source.id))
    .filter(source=>!ids.every(id=>base.nodes[id].instance?.componentId===source.id))
}

/** Keep authored placement identity and sibling index. Never flatten a
 * component to pictures or replace the main definition with a copy. */
function replaceComponent(doc:DesignDocument, page:string, n:DesignNode, source:string, parent:string|undefined) {
  if (insideBooleanOperation(doc, n.id, allParents(doc))) {
    throw new Error('不能将布尔运算操作数替换为组件。')
  }
  const bounds={width:n.width,height:n.height}
  if (n.instance) {
    const prefs=interfacePreference.getSnapshot()
    swapInstance(doc,n.id,source,prefs.locale,prefs.sketchPreserveInstanceSize)
    return
  }
  const siblings = parent && doc.nodes[parent] ? doc.nodes[parent].children : doc.pages.find(p=>p.id===page)!.children
  const temporary = insertInstance(doc,source,page,{x:0,y:0},parent && doc.nodes[parent]?parent:undefined)
  if (siblings.pop()!==temporary) throw new Error('组件置入位置已更改')
  const placement=doc.nodes[temporary]
  const name=family(doc,source)?.name ?? doc.nodes[source].name
  const {id}=n
  const pending=[...n.children]
  while (pending.length) {
    const old=pending.pop()!
    for (const child of doc.nodes[old].children) pending.push(child)
    delete doc.nodes[old]
  }
  delete doc.nodes[temporary]
  const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as
    Record<string,{bindings?:Record<string,string>}>|undefined
  if (metadata?.[id]) {
    const previous=metadata[id].bindings ?? {}
    const keys=['sketchModernLayout','sketchModernLayoutModeled','sketchLegacyConstraints',
      'sketchExportFormatFields','sketchTrimTransparentPixels']
    metadata[id]={bindings:Object.fromEntries(keys.filter(k=>Object.hasOwn(previous,k)).map(k=>[k,previous[k]]))}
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
    for(const id of target.ids) {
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

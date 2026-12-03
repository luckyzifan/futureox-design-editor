import { remapInstance, swapInstance } from './components'
import { equalValue } from './document-patch'
import type { Editor } from './engine'
import { allParents, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import type { DesignDocument, DesignNode } from './model'
import { commitPendingEdits } from './pending-edits'
import { interactivePath } from './selection-hierarchy'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { variantOwner } from './sketch-variants'

type Library = NonNullable<DesignDocument['designSystem']>['libraries'][string]
type Problem = 'missing'|'ambiguous'|'unavailable'|'incompatible'
export type LibrarySwapRow = {
  id:string; page:string; from:string; label:string; to?:string; problem?:Problem
}

function catalog(doc:DesignDocument,library:Library,parents:ParentMap) {
  const byId = new Map<string,{key:string;label:string}>()
  const byPath = new Map<string,string[]>()
  const owned = new Set(Object.values(library.nodeMap))
  const roots = new Set(library.componentIds)
  for (const id of owned) {
    const master=doc.nodes[id]
    if (!master?.component || !library.pageId) continue
    const set=variantOwner(doc,id,parents)
    if (set && !set.componentSet) continue
    const path=interactivePath(doc,library.pageId,id,true,parents)
    if (!roots.has(path[0]) || path.some(key=>!owned.has(key))) continue
    // Variant identity is its configuration, never a display name or ordinal.
    const names=(set ? path.slice(0,-1) : path).map(id=>doc.nodes[id].name)
    if (names.some(name=>!name.trim())) continue
    const config=set && Object.keys(master.component.variants).sort().map(k=>[k,master.component!.variants[k]])
    const key=JSON.stringify([names,config??null])
    const label=[...names,...config?.map(([axis,value])=>axis+'='+value)??[]].join(' / ')
    byId.set(id,{key,label})
    byPath.set(key,[...byPath.get(key)??[],id])
  }
  return {byId,byPath,owned}
}

/** Explicit replacement between two already-installed, complete libraries.
 * Never attach a missing external dependency by name. */
export function previewLibrarySwaps(doc:DesignDocument,from:string,to:string,selection?:readonly string[]):LibrarySwapRow[] {
  const libraries=doc.designSystem?.libraries
  if (!libraries?.[from] || !libraries[to] || from===to) return []
  const parents=allParents(doc)
  const a=catalog(doc,libraries[from],parents), b=catalog(doc,libraries[to],parents)
  const selected=selection && new Set(selection)
  const installed=Object.values(libraries)
  const libraryPages=new Set(installed.map(lib=>lib.pageId))
  const libraryNodes=new Set(installed.flatMap(lib=>Object.values(lib.nodeMap)))
  const symbols=new Map<string,string>()
  const conflicting=new Set<string>()
  for (const n of Object.values(doc.nodes)) {
    if(!n.component)continue
    const symbol=readSketchNodeBinding(doc,n,'symbolID')?.toUpperCase()
    if(!symbol)continue
    const old=symbols.get(symbol)
    if(old){conflicting.add(old);conflicting.add(n.id)}
    symbols.set(symbol,n.id)
  }
  const rows:LibrarySwapRow[]=[]
  function consider(placement:DesignNode,page:string) {
    const source=placement.instance!.componentId
    if (!a.owned.has(source)) return
    const entry=a.byId.get(source)
    const row:LibrarySwapRow={id:placement.id,page,from:source,label:entry?.label ?? doc.nodes[source]?.name ?? source}
    rows.push(row)
    if (!entry || !interactivePath(doc,page,placement.id,false,parents).length) {
      row.problem='unavailable'; return
    }
    const targets=b.byPath.get(entry.key) ?? []
    if (a.byPath.get(entry.key)!.length!==1 || targets.length>1) {
      row.problem='ambiguous'; return
    }
    if (!targets.length) { row.problem='missing'; return }
    const target=targets[0]
    if (target===source || a.owned.has(target) || b.owned.has(source) ||
        conflicting.has(source) || conflicting.has(target)) {
      row.problem='ambiguous'; return
    }
    if (readSketchNodeBinding(doc,placement,'sketchStaleOverrides')) {
      row.problem='incompatible'; return
    }
    try {
      remapInstance(doc,placement.instance!,target,'en')
      row.to=target
    } catch { row.problem='incompatible' }
  }
  for (const page of doc.pages) {
    if (libraryPages.has(page.id)) continue
    const visit=(id:string,included:boolean)=>{
      const node=doc.nodes[id]
      if (libraryNodes.has(id) || node.instanceOrigin) return
      const active=included || !!selected?.has(id)
      if (node.instance) {
        if (active) consider(node,page.id)
        return
      }
      node.children.forEach(child=>visit(child,active))
    }
    page.children.forEach(id=>visit(id,!selected))
  }
  return rows
}

export function replaceLibraryInstances(editor:Editor,base:DesignDocument,from:string,to:string,
  chosen:readonly LibrarySwapRow[],selection?:readonly string[],keepSize=true) {
  const {uiMode,locale}=interfacePreference.getSnapshot()
  if (uiMode!=='sketch' || editor.state.busy || editor.interactionActive || !chosen.length ||
      !commitPendingEdits(editor) || editor.authoredDocument!==base ||
      selection && !equalValue(editor.state.selection,selection)) return false
  const allowed=new Map(previewLibrarySwaps(base,from,to,selection).map(row=>[row.id,row]))
  const seen=new Set<string>()
  for (const row of chosen) {
    if (!row.to || row.problem || seen.has(row.id) || !equalValue(row,allowed.get(row.id))) return false
    seen.add(row.id)
  }
  return editor.change('替换组件库实例',doc=>{
    for (const {id,to} of chosen) {
      const {width,height}=doc.nodes[id]
      swapInstance(doc,id,to!,locale)
      const target=doc.nodes[to!]
      if (keepSize && (target.width!==width || target.height!==height)) {
        const overrides=doc.nodes[id].instance!.overrides
        overrides.$root={...overrides.$root,width,height}
      }
    }
  }).status==='committed'
}

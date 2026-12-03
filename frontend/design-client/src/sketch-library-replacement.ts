import { inheritLibraryTextSize } from './sketch-library-resources'
import { applySketchLayerStyle } from './sketch-layer-style'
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

export type LibraryKind = 'all' | 'symbol' | 'layer' | 'text' | 'color'
type AssetRow = LibrarySwapRow & { kind?: Exclude<LibraryKind,'all'|'symbol'>; field?:string }

export function libraryRowKey(row: AssetRow) {
  return JSON.stringify([row.id,row.kind ?? 'symbol',row.field ?? ''])
}

function resourceIndex(doc: DesignDocument, library:string) {
  const system=doc.designSystem!
  const byId=new Map<string,{key:string;label:string;kind:AssetRow['kind']}>()
  const byPath=new Map<string,string[]>()
  function add(id:string, kind: NonNullable<AssetRow['kind']>, label:string, location='') {
    if (!id.startsWith(library+'/') || !label.trim()) return
    const key=JSON.stringify([kind,location,label])
    byId.set(kind+':'+id,{key,label,kind})
    byPath.set(key,[...byPath.get(key)??[],id])
  }
  for (const [id,style] of Object.entries(system.styles)) {
    if (style.kind==='paint' || style.kind==='text') add(id, style.kind==='paint'?'layer':'text',style.name)
  }
  for (const [id,variable] of Object.entries(system.variables)) {
    const collection = system.collections[variable.collection]
    // Native swatch collections display the library's name. Only the group's
    // path (part of the swatch name) is intrinsic to the color being replaced.
    if (variable.kind==='color' && collection) add(id,'color',variable.name,
      variable.collection===library+'/SketchColors'?'':collection.name)
  }
  return {byId,byPath}
}

/** Revalidate the same rows before committing a mixed replacement. An
 * ambiguous style or color never silently chooses the first namesake. */
export function previewLibraryResources(doc:DesignDocument, from:string, to:string, kind:LibraryKind,
  selection?:readonly string[]):AssetRow[] {
  const s=doc.designSystem
  if (!s?.libraries[from] || !s.libraries[to] || from===to) return []
  const rows:AssetRow[] = kind==='symbol'||kind==='all' ? previewLibrarySwaps(doc,from,to,selection) : []
  if (kind==='symbol') return rows
  const a=resourceIndex(doc,from),b=resourceIndex(doc,to)
  const parent=allParents(doc)
  const pages=new Set(Object.values(s.libraries).map(lib=>lib.pageId))
  const roots=selection && new Set(selection)
  for (const page of doc.pages) {
    if(pages.has(page.id)) continue
    const visit=(id:string,within:boolean)=>{
      const n=doc.nodes[id]
      const included=within||!!roots?.has(id)
      if (n.instance||n.instanceOrigin) return
      if (included) {
        const check=(type:NonNullable<AssetRow['kind']>, field:string, source:string) => {
          if (kind!=='all' && type!==kind) return
          const entry=a.byId.get(type+':'+source)
          if (!entry) return
          const targets=b.byPath.get(entry.key) ?? []
          const row:AssetRow={id,page:page.id,from:source,kind:type,field,label:entry.label}
          if (!interactivePath(doc,page.id,id,false,parent).length) row.problem='unavailable'
          else if (targets.length>1 || a.byPath.get(entry.key)!.length>1) row.problem='ambiguous'
          else if (!targets.length) row.problem='missing'
          else if (type==='layer' && (n.sketchLayerStyleOverridden || n.styleRefs?.strokes || n.styleRefs?.effects ||
              Object.keys(n.bindings||{}).some(key=>/^(fills|strokes|effects)\./.test(key)))) row.problem='incompatible'
          else row.to=targets[0]
          rows.push(row)
        }
        if(n.styleRefs?.fills) check('layer','fills',n.styleRefs.fills)
        if(n.styleRefs?.textStyle) check('text','textStyle',n.styleRefs.textStyle)
        for (const [field,key] of Object.entries(n.bindings??{})) {
          if (/^(fills\.\d+|strokes\.\d+\.paint)\.color$/.test(field)) check('color',field,key)
        }
      }
      n.children.forEach(child=>visit(child,included))
    }
    page.children.forEach(id=>visit(id,!roots))
  }
  return rows
}

export function replaceLibraryInstances(editor:Editor,base:DesignDocument,from:string,to:string,
  chosen:readonly AssetRow[],selection?:readonly string[],keepSize=true) {
  const {uiMode,locale}=interfacePreference.getSnapshot()
  if (uiMode!=='sketch' || editor.state.busy || editor.interactionActive || !chosen.length ||
      !commitPendingEdits(editor) || editor.authoredDocument!==base ||
      selection && !equalValue(editor.state.selection,selection)) return false
  const allowed=new Map(previewLibraryResources(base,from,to,'all',selection).map(row=>[libraryRowKey(row),row]))
  const seen=new Set<string>()
  for (const row of chosen) {
    if (!row.to || row.problem || seen.has(libraryRowKey(row)) || !equalValue(row,allowed.get(libraryRowKey(row)))) return false
    seen.add(libraryRowKey(row))
  }
  return editor.change(chosen.some(row=>row.kind) ? '替换组件库' : '替换组件库实例',doc=>{
    for (const {id,to,kind,field} of chosen) {
      const n=doc.nodes[id]
      if (kind==='color') { n.bindings![field!]=to!; continue }
      if (kind==='text') {
        const styles=doc.designSystem!.styles
        inheritLibraryTextSize(n,styles[n.styleRefs!.textStyle].value,styles[to!].value)
        n.styleRefs!.textStyle=to!
        continue
      }
      if (kind==='layer') {
        n.strokes=[];n.effects=[]
        applySketchLayerStyle(n,to!,doc.designSystem!.styles[to!])
        continue
      }
      const {width,height}=n
      swapInstance(doc,id,to!,locale)
      const target=doc.nodes[to!]
      if (keepSize && (target.width!==width || target.height!==height)) {
        const overrides=doc.nodes[id].instance!.overrides
        overrides.$root={...overrides.$root,width,height}
      }
    }
  }).status==='committed'
}

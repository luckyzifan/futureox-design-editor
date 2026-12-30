import { cloneValue } from './draft'
import { inheritSketchTypography, syncInstanceOverrideTextStyle, syncInstanceOverrideSharedCorners } from './sketch-library-resources'
import { bumpStyleEffectsSchema, type LayerStyle } from './sketch-layer-style'
import { applySharedCorners } from './sketch-shared-corners'
import { applySharedFade, readSharedStyleFade } from './sketch-shared-fade'
import { clearSketchStyleBindings, clearSketchStyleCornerBindings } from './sketch-style-variable-bindings'
import { effectiveComponentProperties, remapInstance, swapInstance } from './components'
import { equalValue } from './document-patch'
import { installLibrary, isSketchLayoutReceiptBinding, uninstallLibrary, type LibraryPackage } from './design-system'
import type { Editor } from './engine'
import { protectedPageIds } from './fig-document'
import { allParents, type ParentMap } from './geometry'
import { interfacePreference } from './interface-preference'
import { stroke, type ComponentInstance, type DesignDocument, type DesignNode, type Effect, type LayoutGrid, type Paint } from './model'
import { commitPendingEdits } from './pending-edits'
import { interactivePath } from './selection-hierarchy'
import { readSketchNodeBinding } from './sketch-node-bindings'
import { variantOwner } from './sketch-variants'

type Library = NonNullable<DesignDocument['designSystem']>['libraries'][string]
type Problem = 'missing'|'ambiguous'|'unavailable'|'incompatible'

function ownLibrary(doc: DesignDocument, id: string): Library | undefined {
  const libraries = doc.designSystem?.libraries
  return libraries && Object.hasOwn(libraries, id) ? libraries[id] : undefined
}

function ownStyle(doc: DesignDocument, id: string | undefined): LayerStyle | undefined {
  const styles = doc.designSystem?.styles
  return id && styles && Object.hasOwn(styles, id) ? styles[id] : undefined
}
export type LibrarySwapRow = {
  id:string; page:string; from:string; label:string; to?:string; problem?:Problem
  /** Stable remote target ID when the replacement library is installed in the same transaction. */
  toSource?:string
  overrideKey?:string; propertyKey?:string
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

function asPlainRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function resolveOverrideComponentId(
  doc: DesignDocument,
  owner: DesignNode,
  overrideKey: string,
  ov: Record<string, unknown>,
): string | undefined {
  const instance = owner.instance
  if (!instance) return undefined
  if (overrideKey === '$root') return instance.componentId
  if (typeof ov.swapComponent === 'string' && doc.nodes[ov.swapComponent]?.component) return ov.swapComponent
  const segments = overrideKey.split('/')
  let currentCompId: string | undefined = instance.componentId
  let currentPropValues: Record<string, unknown> = {
    ...(instance.propertyValues ?? {}),
    ...(asPlainRecord(instance.overrides.$root?.propertyValues) ?? {}),
  }
  for (let i = 0; i < segments.length; i++) {
    const comp = currentCompId ? doc.nodes[currentCompId] : undefined
    if (!comp?.component) { currentCompId = undefined; break }
    const seg = segments[i]
    const stack = [...comp.children]
    let matched: DesignNode | undefined
    while (stack.length) {
      const childId = stack.pop()
      const child = childId ? doc.nodes[childId] : undefined
      if (!child || child.instanceOrigin) continue
      if ((child.componentKey || child.id) === seg) { matched = child; break }
      if (!child.instance) {
        for (const grandchild of child.children) stack.push(grandchild)
      }
    }
    if (!matched) { currentCompId = undefined; break }
    let nextCompId = matched.instance?.componentId
    const props = effectiveComponentProperties(doc, comp.id)
    for (const [propId, prop] of Object.entries(props)) {
      if (prop.kind !== 'instance-swap' || prop.unbound) continue
      const targets = [prop.targetKey, ...(prop.alsoTargets ?? []), ...(prop.variantTargets?.[comp.id] ?? [])]
      if (!targets.includes(seg) && !targets.includes(matched.id)) continue
      const candidate = typeof currentPropValues[propId] === 'string' ? currentPropValues[propId] : prop.defaultValue
      if (typeof candidate === 'string' && doc.nodes[candidate]?.component) nextCompId = candidate
    }
    const prefix = segments.slice(0, i + 1).join('/')
    const swapped = instance.overrides[prefix]?.swapComponent
    if (typeof swapped === 'string' && doc.nodes[swapped]?.component) nextCompId = swapped
    if (i === segments.length - 1) return nextCompId
    const sameMaster = nextCompId === matched.instance?.componentId
    currentCompId = nextCompId
    currentPropValues = {
      ...(sameMaster ? (matched.instance?.propertyValues ?? {}) : {}),
      ...(asPlainRecord(instance.overrides[prefix]?.propertyValues) ?? {}),
    }
  }
  for (const candidate of Object.values(doc.nodes)) {
    if (candidate.instanceOrigin?.owner === owner.id && candidate.instanceOrigin.key === overrideKey) {
      return candidate.instance?.componentId
    }
  }
  return undefined
}

/** Explicit replacement between two already-installed, complete libraries.
 * Never attach a missing external dependency by name. */
export function previewLibrarySwaps(doc:DesignDocument,from:string,to:string,selection?:readonly string[]):LibrarySwapRow[] {
  const libraries=doc.designSystem?.libraries
  const fromLib=ownLibrary(doc,from), toLib=ownLibrary(doc,to)
  if (!libraries || !fromLib || !toLib || from===to) return []
  const parents=allParents(doc)
  const a=catalog(doc,fromLib,parents), b=catalog(doc,toLib,parents)
  const selected=selection && new Set(selection)
  const installed=Object.values(libraries)
  const skippedPages=protectedPageIds(doc)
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
  function subOverridesFor(instance:ComponentInstance, prefix:string):ComponentInstance['overrides'] {
    const out:ComponentInstance['overrides']={}
    const head=prefix+'/'
    for(const [k,v] of Object.entries(instance.overrides))
      if(k.startsWith(head)) out[k.slice(head.length)]=v
    return out
  }
  function consider(placement:DesignNode,page:string,source:string,opts?:{overrideKey?:string;propertyKey?:string}) {
    if (!a.owned.has(source)) return
    const entry=a.byId.get(source)
    const row:LibrarySwapRow={
      id:placement.id,page,from:source,label:entry?.label ?? doc.nodes[source]?.name ?? source,
      ...(opts?.overrideKey!==undefined ? {overrideKey:opts.overrideKey} : {}),
      ...(opts?.propertyKey!==undefined ? {propertyKey:opts.propertyKey} : {}),
    }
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
    if (!opts && readSketchNodeBinding(doc,placement,'sketchStaleOverrides')) {
      row.problem='incompatible'; return
    }
    try {
      if (!opts) remapInstance(doc,placement.instance!,target,'en')
      else if (opts.overrideKey !== undefined && opts.propertyKey === undefined) {
        const sub=subOverridesFor(placement.instance!,opts.overrideKey)
        const ovPropValues = asPlainRecord(placement.instance?.overrides[opts.overrideKey]?.propertyValues)
        const propertyValues = (ovPropValues ?? {}) as ComponentInstance['propertyValues']
        if (Object.keys(sub).length || Object.keys(propertyValues).length) {
          remapInstance(doc,{componentId:source,overrides:sub,propertyValues},target,'en')
        }
      }
      row.to=target
    } catch { row.problem='incompatible' }
  }
  const selectedDerivedKeys=(ownerId:string)=>{
    if(!selected) return undefined
    const keys=new Set<string>()
    for(const sel of selected) {
      const n=doc.nodes[sel]
      if(n?.instanceOrigin?.owner===ownerId) keys.add(n.instanceOrigin.key)
    }
    return keys
  }
  const considerNestedPropertyValues = (placement: DesignNode, pageId: string, overrideKey: string, ov: Record<string, unknown>) => {
    const propValues = asPlainRecord(ov.propertyValues)
    if (!propValues) return
    const targetCompId = resolveOverrideComponentId(doc, placement, overrideKey, ov)
    if (!targetCompId) return
    const nestedProps = effectiveComponentProperties(doc, targetCompId)
    for (const [propertyKey, value] of Object.entries(propValues)) {
      if (nestedProps[propertyKey]?.kind === 'instance-swap' && typeof value === 'string') {
        consider(placement, pageId, value, { overrideKey, propertyKey })
      }
    }
  }
  const visited = new Set<string>()
  for (const page of doc.pages) {
    if (skippedPages.has(page.id)) continue
    const visit=(id:string,included:boolean)=>{
      if (visited.has(id)) return
      const node=doc.nodes[id]
      if (!node || libraryNodes.has(id) || node.instanceOrigin) return
      visited.add(id)
      const active=included || !!selected?.has(id)
      if (node.instance) {
        if (active) {
          consider(node,page.id,node.instance.componentId)
          for (const [overrideKey,ov] of Object.entries(node.instance.overrides)) {
            if (typeof ov.swapComponent==='string') consider(node,page.id,ov.swapComponent,{overrideKey})
            considerNestedPropertyValues(node,page.id,overrideKey,ov)
          }
          const props=effectiveComponentProperties(doc,node.instance.componentId)
          for (const [propertyKey,value] of Object.entries(node.instance.propertyValues ?? {}))
            if (props[propertyKey]?.kind==='instance-swap' && typeof value==='string')
              consider(node,page.id,value,{propertyKey})
        } else {
          const derived=selectedDerivedKeys(node.id)
          if (derived?.size) for (const [overrideKey,ov] of Object.entries(node.instance.overrides)) {
            if (!derived.has(overrideKey)) continue
            if (typeof ov.swapComponent==='string') consider(node,page.id,ov.swapComponent,{overrideKey})
            considerNestedPropertyValues(node,page.id,overrideKey,ov)
          }
        }
        node.children.forEach(child=>visit(child,active))
        for (const slotRoots of Object.values(node.instance.slotContents ?? {})) {
          for (const slotRootId of slotRoots) visit(slotRootId, active)
        }
        return
      }
      node.children.forEach(child=>visit(child,active))
    }
    page.children.forEach(id=>visit(id,!selected))
  }
  return rows
}

export type LibraryKind = 'all' | 'symbol' | 'layer' | 'text' | 'color'
type ResourceKind = 'layer' | 'effect' | 'text' | 'color' | 'variable'
type AssetRow = LibrarySwapRow & { kind?: ResourceKind; field?:string }

function paintStyleOwnsChannel(style: LayerStyle | undefined, channel: 'strokes' | 'effects'): boolean {
  if (style?.kind !== 'paint') return false
  return ((channel === 'strokes' ? style.strokes?.length : style.effects?.length) ?? 0) > 0
}

function matchesResourceFilter(filter: LibraryKind, type: ResourceKind): boolean {
  if (filter === 'all') return true
  if (filter === 'layer') return type === 'layer' || type === 'effect'
  return type === filter
}

export function libraryRowKey(row: AssetRow) {
  return JSON.stringify([
    row.id,
    row.kind ?? 'symbol',
    row.field ?? '',
    ...(row.overrideKey !== undefined ? [row.overrideKey] : []),
    ...(row.propertyKey !== undefined ? [row.propertyKey] : []),
  ])
}

function resourceIndex(doc: DesignDocument, library:string) {
  const system=doc.designSystem
  const byId=new Map<string,{key:string;label:string;kind:ResourceKind}>()
  const byPath=new Map<string,string[]>()
  if (!system) return {byId,byPath}
  function add(id:string, kind: ResourceKind, label:string, location='') {
    if (!id.startsWith(library+'/') || !label.trim()) return
    const key=JSON.stringify([kind,location,label])
    byId.set(kind+':'+id,{key,label,kind})
    byPath.set(key,[...byPath.get(key)??[],id])
  }
  for (const [id,style] of Object.entries(system.styles)) {
    if (style.kind==='paint') add(id,'layer',style.name,'paint')
    else if (style.kind==='effect') add(id,'effect',style.name,'effect')
    else if (style.kind==='grid') add(id,'layer',style.name,'grid')
    else if (style.kind==='text') add(id,'text',style.name,'text')
  }
  for (const [id,variable] of Object.entries(system.variables)) {
    const collection = Object.hasOwn(system.collections, variable.collection) ? system.collections[variable.collection] : undefined
    if (!collection) continue
    // Native swatch collections display the library's name. Only the group's
    // path (part of the swatch name) is intrinsic to the color being replaced.
    if (variable.kind==='color') add(id,'color',variable.name,
      variable.collection===library+'/SketchColors'?'':collection.name)
    else add(id,'variable',variable.name,`${variable.kind}:${collection.name}`)
  }
  return {byId,byPath}
}

/** Revalidate the same rows before committing a mixed replacement. An
 * ambiguous style or color never silently chooses the first namesake. When a
 * global library package is supplied it is installed into a probe copy so the
 * same preview works before the target is embedded in the document. */
export function previewLibraryResources(doc:DesignDocument, from:string, to:string, kind:LibraryKind,
  selection?:readonly string[], targetPackage?:LibraryPackage):AssetRow[] {
  if (!ownLibrary(doc, from) || from.toLowerCase()===to.toLowerCase()) return []
  let working=doc
  const installingTarget=!ownLibrary(doc, to)
  let targetId=to
  if (installingTarget) {
    if (!targetPackage || targetPackage.id.toLowerCase()!==to.toLowerCase() || !targetPackage.document?.id) return []
    targetId=targetPackage.id
    if (from.toLowerCase()===targetId.toLowerCase()) return []
    working=cloneValue(doc)
    installLibrary(working, targetPackage)
  }
  const s=working.designSystem
  if (!s) return []
  const rows:AssetRow[] = kind==='symbol'||kind==='all' ? previewLibrarySwaps(working,from,targetId,selection) : []
  const attachSourceTargets=(list:AssetRow[])=>{
    if (!installingTarget) return list
    const library=ownLibrary(working, targetId)
    if (!library) return list
    const localToSource=new Map(Object.entries(library.nodeMap).map(([source,local])=>[local,source]))
    for (const row of list) {
      if (row.kind===undefined && row.to && localToSource.has(row.to)) row.toSource=localToSource.get(row.to)
    }
    return list
  }
  if (kind==='symbol') return attachSourceTargets(rows)
  const a=resourceIndex(working,from),b=resourceIndex(working,targetId)
  const parent=allParents(working)
  const skippedPages=protectedPageIds(working)
  const libraryNodes=new Set(Object.values(s.libraries).flatMap(lib=>Object.values(lib.nodeMap)))
  const roots=selection && new Set(selection)
  const selectedDerivedKeys=(ownerId:string)=>{
    if(!roots) return undefined
    const keys=new Set<string>()
    for(const sel of roots) {
      const node=working.nodes[sel]
      if(node?.instanceOrigin?.owner===ownerId) keys.add(node.instanceOrigin.key)
    }
    return keys
  }
  const visited = new Set<string>()
  for (const page of working.pages) {
    if(skippedPages.has(page.id)) continue
    const visit=(id:string,within:boolean)=>{
      if (visited.has(id)) return
      const n=working.nodes[id]
      if (!n || n.instanceOrigin || libraryNodes.has(id)) return
      visited.add(id)
      const included=within||!!roots?.has(id)
      const check=(type:ResourceKind, field:string, source:string,
        targetRecord:{
          styleRefs?:Record<string,string>
          bindings?:Record<string,string>
          sketchLayerStyleOverridden?:boolean
          sketchTextStyleOverridden?:boolean
        },
        overrideKey?:string) => {
        if (!matchesResourceFilter(kind, type)) return
        const entry=a.byId.get(type+':'+source)
        if (!entry) return
        const targets=b.byPath.get(entry.key) ?? []
        const row:AssetRow={
          id,page:page.id,from:source,kind:type,field,label:entry.label,
          ...(overrideKey!==undefined ? {overrideKey} : {}),
        }
        const sourceMatches = a.byPath.get(entry.key)?.length ?? 0
        const bindingKeys = Object.keys(targetRecord.bindings || {})
        const hasBindingPrefix = (prefix: string) =>
          bindingKeys.some(key => key === prefix || key.startsWith(`${prefix}.`))
        if (!interactivePath(working,page.id,id,false,parent).length) row.problem='unavailable'
        else if (targets.length>1 || sourceMatches>1) row.problem='ambiguous'
        else if (!targets.length) row.problem='missing'
        else if (type==='layer' && field==='fills') {
          const oldStyle = ownStyle(working, source)
          const newStyle = ownStyle(working, targets[0])
          const ownsStrokes = paintStyleOwnsChannel(oldStyle, 'strokes') || paintStyleOwnsChannel(newStyle, 'strokes')
          const ownsEffects = paintStyleOwnsChannel(oldStyle, 'effects') || paintStyleOwnsChannel(newStyle, 'effects')
          const clearsStrokeWeights = ownsStrokes && !newStyle?.strokes?.length
          const clearsCorners = overrideKey === undefined && !!newStyle?.sketchCorners?.enabled && (n.kind === 'rectangle' || n.kind === 'frame')
          const conflictingBinding =
            hasBindingPrefix('fills') ||
            (ownsStrokes && hasBindingPrefix('strokes')) ||
            (clearsStrokeWeights && hasBindingPrefix('strokeWeights')) ||
            (ownsEffects && hasBindingPrefix('effects')) ||
            (clearsCorners && (hasBindingPrefix('radii') || hasBindingPrefix('cornerRadius')))
          if (targetRecord.sketchLayerStyleOverridden ||
              (ownsStrokes && targetRecord.styleRefs?.strokes) ||
              (ownsEffects && targetRecord.styleRefs?.effects) ||
              conflictingBinding) {
            row.problem='incompatible'
          } else {
            row.to=targets[0]
          }
        } else if (type==='layer' && field==='strokes') {
          const newStyle = ownStyle(working, targets[0])
          const clearsStrokeWeights = !newStyle?.strokes?.length && (!Array.isArray(newStyle?.value) || !newStyle.value.length)
          if (hasBindingPrefix('strokes') || (clearsStrokeWeights && hasBindingPrefix('strokeWeights'))) row.problem='incompatible'
          else row.to=targets[0]
        } else if (type==='layer' && field==='layoutGrids') {
          if (hasBindingPrefix('layoutGrids')) row.problem='incompatible'
          else row.to=targets[0]
        } else if (type==='effect' && field==='effects') {
          if (hasBindingPrefix('effects')) row.problem='incompatible'
          else row.to=targets[0]
        } else if (type==='text' && targetRecord.sketchTextStyleOverridden) {
          row.problem='incompatible'
        } else {
          row.to=targets[0]
        }
        rows.push(row)
      }
      const inspectRecord=(
        targetRecord:{
          styleRefs?:Record<string,string>
          bindings?:Record<string,string>
          sketchLayerStyleOverridden?:boolean
          sketchTextStyleOverridden?:boolean
        },
        overrideKey?:string,
      ) => {
        const styleRefs = targetRecord.styleRefs
        if (styleRefs?.fills) check('layer','fills',styleRefs.fills,targetRecord,overrideKey)
        if (styleRefs?.strokes) check('layer','strokes',styleRefs.strokes,targetRecord,overrideKey)
        if (styleRefs?.effects) check('effect','effects',styleRefs.effects,targetRecord,overrideKey)
        if (styleRefs?.layoutGrids) check('layer','layoutGrids',styleRefs.layoutGrids,targetRecord,overrideKey)
        if (styleRefs?.textStyle) check('text','textStyle',styleRefs.textStyle,targetRecord,overrideKey)
        for (const [field,key] of Object.entries(targetRecord.bindings??{})) {
          if (isSketchLayoutReceiptBinding(field)) continue
          if (a.byId.has('color:'+key)) check('color',field,key,targetRecord,overrideKey)
          else if (a.byId.has('variable:'+key)) check('variable',field,key,targetRecord,overrideKey)
        }
      }
      if (included) inspectRecord(n)
      if (n.instance) {
        const derived=included ? undefined : selectedDerivedKeys(n.id)
        if (included || derived?.size) {
          for (const [overrideKey,ov] of Object.entries(n.instance.overrides)) {
            if (!included && !derived?.has(overrideKey)) continue
            const styleRefs = ov.styleRefs as Record<string, string> | undefined
            const bindings = ov.bindings as Record<string, string> | undefined
            const sketchLayerStyleOverridden = ov.sketchLayerStyleOverridden === true ? true : undefined
            const sketchTextStyleOverridden = ov.sketchTextStyleOverridden === true ? true : undefined
            inspectRecord({ styleRefs, bindings, sketchLayerStyleOverridden, sketchTextStyleOverridden }, overrideKey)
          }
        }
      }
      n.children.forEach(child=>visit(child,included))
      if (n.instance?.slotContents) {
        for (const slotRoots of Object.values(n.instance.slotContents)) {
          for (const slotRootId of slotRoots) visit(slotRootId, included)
        }
      }
    }
    page.children.forEach(id=>visit(id,!roots))
  }
  return attachSourceTargets(rows)
}

function orderReplacementRows(rows: readonly AssetRow[]): AssetRow[] {
  const group = (row: AssetRow) => {
    if (row.kind !== undefined) return row.overrideKey !== undefined ? 0 : 2
    if (row.overrideKey !== undefined && row.propertyKey !== undefined) return 0
    if (row.overrideKey !== undefined) return 1
    if (row.propertyKey !== undefined) return 3
    return 4
  }
  const depth = (row: AssetRow) => (row.overrideKey ?? '').split('/').length
  return [...rows].sort((x, y) => {
    const gx = group(x), gy = group(y)
    if (gx !== gy) return gx - gy
    if (gx === 1) return depth(y) - depth(x)
    return 0
  })
}

function applyReplacementRows(doc: DesignDocument, ordered: readonly AssetRow[], locale: 'zh-CN' | 'en', keepSize: boolean) {
  const styles = doc.designSystem?.styles
  for (const {id,from,to,kind,field,overrideKey,propertyKey} of ordered) {
    const n=doc.nodes[id]
    if (!n || !to) continue
    if (propertyKey!==undefined) {
      if (!n.instance) continue
      if (overrideKey!==undefined) {
        const ov=n.instance.overrides[overrideKey]
        const values=asPlainRecord(ov?.propertyValues)
        if (values) values[propertyKey]=to
      } else {
        n.instance.propertyValues[propertyKey]=to
      }
      continue
    }
    if (overrideKey!==undefined) {
      if (!n.instance) continue
      const ov=n.instance.overrides[overrideKey]
      if (!ov) continue
      const bindings=ov.bindings as Record<string,string>|undefined
      const styleRefs=ov.styleRefs as Record<string,string>|undefined
      if (kind==='color' || kind==='variable') {
        if (!bindings || typeof field!=='string') continue
        bindings[field]=to
        continue
      }
      if (kind==='text') {
        if (!styleRefs?.textStyle || typeof field!=='string' || !styles) continue
        syncInstanceOverrideTextStyle(doc,n,overrideKey,ownStyle(doc,styleRefs.textStyle)?.value,ownStyle(doc,to)?.value,{ preserveBindings: true })
        styleRefs.textStyle=to
        delete ov.sketchTextStyleOverridden
        continue
      }
      if (kind==='layer' || kind==='effect') {
        if (!styleRefs || typeof field!=='string') continue
        const oldStyle = ownStyle(doc, from)
        const newStyle = ownStyle(doc, to)
        ov.styleRefs={...styleRefs,[field]:to}
        if (field==='fills') {
          delete ov.fills
          if (paintStyleOwnsChannel(oldStyle, 'strokes') || paintStyleOwnsChannel(newStyle, 'strokes')) {
            delete ov.strokes
            if (!newStyle?.strokes?.length) delete ov.strokeWeights
          }
          if (paintStyleOwnsChannel(oldStyle, 'effects') || paintStyleOwnsChannel(newStyle, 'effects')) delete ov.effects
          delete ov.sketchLayerStyleOverridden
          syncInstanceOverrideSharedCorners(doc,n,overrideKey,newStyle?.sketchCorners)
        } else if (field==='strokes') {
          delete ov.strokes
          if (!newStyle?.strokes?.length && (!Array.isArray(newStyle?.value) || !newStyle.value.length)) {
            delete ov.strokeWeights
          }
        } else if (field==='effects') {
          delete ov.effects
        } else if (field==='layoutGrids') {
          delete ov.layoutGrids
          if (bindings) {
            for (const key of Object.keys(bindings)) {
              if (key === 'layoutGrids' || key.startsWith('layoutGrids.')) delete bindings[key]
            }
            if (!Object.keys(bindings).length) delete ov.bindings
          }
        }
        continue
      }
      const head=overrideKey+'/'
      const sub:ComponentInstance['overrides']={}
      for(const [k,v] of Object.entries(n.instance.overrides))
        if(k.startsWith(head)) sub[k.slice(head.length)]=cloneValue(v)
      const rawPropValues = asPlainRecord(ov.propertyValues)
      const propValues = (rawPropValues ? cloneValue(rawPropValues) : {}) as ComponentInstance['propertyValues']
      if((Object.keys(sub).length || Object.keys(propValues).length) && typeof ov.swapComponent==='string') {
        const remapped=remapInstance(doc,{componentId:ov.swapComponent,overrides:sub,propertyValues:propValues},to,locale)
        for(const k of Object.keys(n.instance.overrides)) if(k.startsWith(head)) delete n.instance.overrides[k]
        for(const [k,v] of Object.entries(remapped.overrides)) n.instance.overrides[head+k]=v
        if (Object.keys(remapped.propertyValues).length) ov.propertyValues=remapped.propertyValues
        else delete ov.propertyValues
      }
      ov.swapComponent=to
      continue
    }
    if (kind==='color' || kind==='variable') {
      if (!n.bindings || typeof field!=='string') continue
      n.bindings[field]=to
      continue
    }
    if (kind==='text') {
      if (!n.styleRefs?.textStyle || typeof field!=='string' || !styles) continue
      const prevStyle = ownStyle(doc, n.styleRefs.textStyle)
      const nextStyle = ownStyle(doc, to)
      if (prevStyle && nextStyle) inheritSketchTypography(n, prevStyle.value, nextStyle.value, { preserveBindings: true })
      n.styleRefs.textStyle=to
      delete n.sketchTextStyleOverridden
      continue
    }
    if (kind==='effect') {
      const nextStyle = ownStyle(doc, to)
      if (!nextStyle || nextStyle.kind!=='effect') continue
      clearSketchStyleBindings(n, ['effects'])
      n.effects = cloneValue(nextStyle.value as Effect[])
      n.styleRefs = { ...n.styleRefs, effects: to }
      bumpStyleEffectsSchema(doc, n.effects)
      continue
    }
    if (kind==='layer') {
      const oldStyle = ownStyle(doc, from)
      const nextStyle = ownStyle(doc, to)
      if (!nextStyle) continue
      if (field==='strokes') {
        clearSketchStyleBindings(n, ['strokes'])
        if (nextStyle.strokes?.length) {
          n.strokes = cloneValue(nextStyle.strokes)
        } else {
          const paints = cloneValue(nextStyle.value as Paint[])
          for (let i = 0; i < paints.length; i++) {
            if (n.strokes[i]) n.strokes[i] = { ...n.strokes[i], paint: paints[i] }
            else n.strokes.push({ ...stroke('#000000', 1), paint: paints[i] })
          }
          n.strokes.length = paints.length
        }
        if (!n.strokes.length) {
          clearSketchStyleBindings(n, ['strokeWeights'])
          delete n.strokeWeights
        }
        n.styleRefs = { ...n.styleRefs, strokes: to }
        continue
      }
      if (field==='layoutGrids') {
        clearSketchStyleBindings(n, ['layoutGrids'])
        n.layoutGrids = cloneValue(nextStyle.value as LayoutGrid[])
        n.styleRefs = { ...n.styleRefs, layoutGrids: to }
        if (doc.schemaVersion < 14) doc.schemaVersion = 14
        continue
      }
      clearSketchStyleCornerBindings(n, nextStyle.sketchCorners)
      clearSketchStyleBindings(n, ['fills'])
      applySharedCorners(n, nextStyle.sketchCorners)
      n.fills = cloneValue(nextStyle.value as Paint[])
      if (!n.styleRefs?.strokes && (paintStyleOwnsChannel(oldStyle, 'strokes') || paintStyleOwnsChannel(nextStyle, 'strokes'))) {
        clearSketchStyleBindings(n, ['strokes'])
        n.strokes = cloneValue(nextStyle.strokes ?? [])
        if (!n.strokes.length) {
          clearSketchStyleBindings(n, ['strokeWeights'])
          delete n.strokeWeights
        }
      }
      if (!n.styleRefs?.effects && (paintStyleOwnsChannel(oldStyle, 'effects') || paintStyleOwnsChannel(nextStyle, 'effects'))) {
        clearSketchStyleBindings(n, ['effects'])
        n.effects = cloneValue(nextStyle.effects ?? [])
      }
      const prevFade = readSharedStyleFade(doc, from)
      const nextFade = readSharedStyleFade(doc, to)
      if (prevFade !== undefined || nextFade !== undefined) applySharedFade(n, nextFade, doc)
      n.styleRefs = { ...n.styleRefs, fills: to }
      delete n.sketchLayerStyleOverridden
      bumpStyleEffectsSchema(doc, nextStyle.effects, nextFade)
      continue
    }
    swapInstance(doc,id,to,locale,keepSize)
  }
}

export function replaceLibraryInstances(editor:Editor,base:DesignDocument,from:string,to:string,
  chosen:readonly AssetRow[],selection?:readonly string[],keepSize=true,targetPackage?:LibraryPackage) {
  const {uiMode,locale}=interfacePreference.getSnapshot()
  if (uiMode!=='sketch' || editor.readOnly || editor.state.busy || editor.interactionActive || !chosen.length ||
      !commitPendingEdits(editor) || editor.authoredDocument!==base ||
      selection && !equalValue(editor.state.selection,selection)) return false
  if (!ownLibrary(base, from) || from.toLowerCase()===to.toLowerCase()) return false
  const installingTarget = !ownLibrary(base, to)
  let targetId = to
  if (installingTarget) {
    if (!targetPackage || targetPackage.id.toLowerCase()!==to.toLowerCase()) return false
    targetId = targetPackage.id
  }
  if (from.toLowerCase()===targetId.toLowerCase()) return false
  const normalize=(row:AssetRow):AssetRow=>installingTarget && row.kind===undefined && row.toSource
    ? {...row, to:row.toSource}
    : row
  const allowed=new Map(previewLibraryResources(base,from,targetId,'all',selection,targetPackage).map(row=>[libraryRowKey(row),normalize(row)]))
  const seen=new Set<string>()
  for (const row of chosen) {
    if (!row.to || row.problem || seen.has(libraryRowKey(row)) || !equalValue(normalize(row),allowed.get(libraryRowKey(row)))) return false
    seen.add(libraryRowKey(row))
  }
  // Resource overrides feed nested swaps, which feed top-level resources and
  // property/instance swaps; deepest nested swaps apply first.
  const ordered=orderReplacementRows(chosen).map(row => installingTarget && row.kind === undefined && row.toSource
    ? { ...row, to: row.toSource }
    : row)
  try {
    return editor.change(chosen.some(row=>row.kind) ? '替换组件库' : '替换组件库实例',doc=>{
      if (installingTarget) {
        if (!targetPackage) throw new Error('缺少目标组件库')
        installLibrary(doc, targetPackage)
        const target=ownLibrary(doc, targetId)
        for (const row of ordered) {
          if (row.kind===undefined && row.toSource) {
            const local=target && Object.hasOwn(target.nodeMap, row.toSource) ? target.nodeMap[row.toSource] : undefined
            if (local) row.to=local
          }
        }
      }
      applyReplacementRows(doc, ordered, locale, keepSize)
    }).status==='committed'
  } catch {
    return false
  }
}

/** Clear pre-materialization references to `from` on generated `instanceOrigin`
 * nodes before `uninstallLibrary` runs inside the same transaction. Authored
 * nodes are untouched, so `uninstallLibrary` still fails closed on any real
 * remaining reference, and the kernel rematerializes every instance on commit. */
function clearStaleMaterializedLibraryRefs(doc: DesignDocument, from: string) {
  const system = doc.designSystem
  const library = ownLibrary(doc, from)
  if (!system || !library) return
  const prefix = `${from}/`
  const libraryNodes = new Set([...Object.values(library.nodeMap), ...library.componentIds])
  const sharedNodes = new Set<string>()
  for (const [otherId, other] of Object.entries(system.libraries)) {
    if (otherId === from) continue
    for (const nodeId of [...Object.values(other.nodeMap), ...other.componentIds]) {
      if (libraryNodes.has(nodeId)) sharedNodes.add(nodeId)
    }
  }
  const removedNodes = new Set([...libraryNodes].filter(nodeId => !sharedNodes.has(nodeId)))
  const foreign = (value: unknown) => typeof value === 'string' && (removedNodes.has(value) || value.startsWith(prefix))
  const stripMap = (record: Record<string, unknown>) => {
    for (const field of ['bindings', 'styleRefs'] as const) {
      const map = asPlainRecord(record[field])
      if (!map) continue
      for (const [k, v] of Object.entries(map)) {
        if (foreign(v)) delete map[k]
      }
      if (!Object.keys(map).length) delete record[field]
    }
    const modes = asPlainRecord(record.variableModes)
    if (modes) {
      for (const k of Object.keys(modes)) {
        if (foreign(k)) delete modes[k]
      }
      if (!Object.keys(modes).length) delete record.variableModes
    }
  }
  for (const node of Object.values(doc.nodes)) {
    if (!node.instanceOrigin || removedNodes.has(node.id) || sharedNodes.has(node.id)) continue
    stripMap(node as unknown as Record<string, unknown>)
    if (!node.instance) continue
    if (foreign(node.instance.componentId)) {
      delete node.instance
      continue
    }
    for (const [propKey, value] of Object.entries(node.instance.propertyValues ?? {})) {
      if (foreign(value)) delete node.instance.propertyValues[propKey]
    }
    for (const ov of Object.values(node.instance.overrides ?? {})) {
      if (foreign(ov.swapComponent)) delete ov.swapComponent
      const propValues = asPlainRecord(ov.propertyValues)
      if (propValues) {
        for (const [propKey, value] of Object.entries(propValues)) {
          if (foreign(value)) delete propValues[propKey]
        }
        if (!Object.keys(propValues).length) delete ov.propertyValues
      }
      stripMap(ov)
    }
  }
}

/** Replace the only installed external library with a newly prepared local
 * library file in one transaction. Same-ID files update in place; a different
 * library ID remaps every matching resource. A scoped selection or resource
 * type filter keeps the old library for remaining resources instead of
 * silently replacing the whole document. */
export function replaceSingleLibraryWithPackage(editor: Editor, base: DesignDocument, from: string,
  pkg: LibraryPackage, keepSize = true, options?: { kind?: LibraryKind; selection?: readonly string[] }) {
  const { uiMode, locale } = interfacePreference.getSnapshot()
  if (uiMode !== 'sketch' || editor.readOnly || editor.state.busy || editor.interactionActive ||
      !commitPendingEdits(editor) || editor.authoredDocument !== base ||
      !ownLibrary(base, from)) return false
  const kind = options?.kind ?? 'all'
  const selection = options?.selection
  const partial = kind !== 'all' || !!selection
  try {
    const result = editor.change('替换组件库', draft => {
      if (pkg.id === from) {
        installLibrary(draft, pkg)
        return
      }
      installLibrary(draft, pkg)
      const probe = cloneValue(draft)
      const rows = previewLibraryResources(probe, from, pkg.id, kind, selection) as AssetRow[]
      if (!rows.length || rows.some(row => !row.to || row.problem)) {
        let message = '部分组件库资源没有唯一匹配项。'
        if (locale === 'en') message = 'Some library resources have no unique match.'
        throw new Error(message)
      }
      const ordered = orderReplacementRows(rows)
      applyReplacementRows(draft, ordered, locale, keepSize)
      if (!partial) {
        clearStaleMaterializedLibraryRefs(draft, from)
        uninstallLibrary(draft, from)
      }
    })
    return result.status === 'committed'
  } catch {
    return false
  }
}

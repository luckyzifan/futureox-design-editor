import type { DesignSystem, LibraryPackage } from './design-system'
import { uid, type DesignNode } from './model'

type Swatch = {do_objectID:string; name:string; value:unknown}
type ForeignSwatch = {libraryID:string; remoteSwatchID:string; localSwatch:Swatch}
const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i

/** Local variable keys are namespaced like the library's other dependencies.
 * Sketch layers reference a local swatch UUID. Updates keep that address
 * while replacing its value from the original library definition. */
export function installSketchResources(system:DesignSystem, pkg:LibraryPackage) {
  const incoming=pkg.document.designSystem
  const source=incoming?.sketchContainers
  if (!source || !incoming) return
  const target=system.sketchContainers ??= {}
  const namespace=(id:string)=>pkg.id+'/'+id
  const ids=source.sketchSwatchVariables as Record<string,string>|undefined
  const raw=(source.sharedSwatches as {objects?:Swatch[]}|undefined)?.objects
  if (ids && Array.isArray(raw)) {
    const owned={...target.sketchSwatchVariables as Record<string,string>}
    const entries=[...(target.foreignSwatches ?? []) as ForeignSwatch[]]
    const existing=new Map<string,number>()
    for (const [i,entry] of entries.entries()) {
      if (entry.libraryID?.toLowerCase()!==pkg.id.toLowerCase()) continue
      const key=entry.remoteSwatchID?.toUpperCase()
      if (!key) continue
      if (existing.has(key)) throw new Error('组件库色板 ID 不唯一')
      existing.set(key,i)
    }
    for (const swatch of raw) {
      const id=swatch?.do_objectID
      if (!uuid.test(id) || ids[id]!==id || !Object.hasOwn(incoming.variables,id)) continue
      const index=existing.get(id.toUpperCase())
      const old=index===undefined ? undefined : entries[index]
      const wire=old?.localSwatch?.do_objectID ?? uid().toUpperCase()
      if (!uuid.test(wire)) throw new Error('组件库本地色板 ID 无效')
      const record={_class:'MSImmutableForeignSwatch',do_objectID:uid().toUpperCase(),symbolPrivate:false,
        ...old,libraryID:pkg.id.toUpperCase(),remoteSwatchID:id,sourceLibraryName:pkg.name,
        localSwatch:{...structuredClone(swatch),do_objectID:wire}}
      if (index===undefined) entries.push(record)
      else entries[index]=record
      owned[namespace(id)]=wire
      const collection=system.collections[namespace(incoming.variables[id].collection)]
      if (collection) collection.name=pkg.name
    }
    target.foreignSwatches=entries
    target.sketchSwatchVariables=owned
  }
  // Only a native library's own shared definitions acquire its identity.
  // Already-foreign entries continue to belong to their original library.
  const fidelity=source.sharedStyleFidelity as Record<string,unknown>|undefined
  if (!fidelity) return
  const foreign=new Set<string>()
  for (const table of ['foreignTextStyles','foreignLayerStyles']) {
    const records=source[table]
    if(Array.isArray(records)) for(const row of records) foreign.add(row?.localSharedStyle?.do_objectID)
  }
  const styles={...target.sketchInstalledStyles as Record<string,string>}
  for (const id of Object.keys(incoming.styles)) {
    if(uuid.test(id) && !foreign.has(id) && Object.hasOwn(fidelity,id)) styles[namespace(id)]=pkg.id
  }
  if(Object.keys(styles).length) target.sketchInstalledStyles=styles
}

// Sketch stores the source size with the style, FD stores it on the layer.
// Change inherited sizes only. Mixed runs or manual overrides keep their size.
export function inheritLibraryTextSize(node: DesignNode, from: unknown, to: unknown) {
  const before=(from as {fontSize?:number})?.fontSize
  const after=(to as {fontSize?:number})?.fontSize
  if (node.kind !== 'text' || typeof before !== 'number' ||
      typeof after !== 'number' || !Number.isFinite(after) || after < 1 || after > 4096 ||
      node.fontSize !== before || node.bindings?.fontSize) return
  node.fontSize=after
  for (const run of node.textRuns ?? []) if (run.fontSize===before) run.fontSize=after
}

import type { DesignDocument, DesignNode, VectorGeometry } from './model'
import { equalValue, peekChangedNodes } from './document-patch'
import { emptySystem } from './design-system'
import { sketchPageColor } from './sketch-page-color'
import { remapInstance } from './components'
import { interfacePreference } from './interface-preference'
import { sketchInheritedCopyBindings } from './sketch-node-bindings'

const resolveLocale = (locale: string | undefined): 'en' | 'zh-CN' =>
  typeof locale === 'string' && /^en(?:[-_]|$)/i.test(locale.trim()) ? 'en' : 'zh-CN'

export type SourceNodeEdit={patch:Record<string,unknown>;geometryScale?:[number,number];variantCatalog?:{properties:string;inactive?:string};exportBindings?:Record<string,string|null>}
const SOURCE_EXPORT_BINDING_KEYS=['sketchExportFormatFields','sketchTrimTransparentPixels','exportGroupContentsOnly'] as const
// Optional-when-default DesignNode fields backed by non-Option serde(default)
// fields on Rust scene::Node. Removing/undoing them back to `undefined` must
// emit their typed default (`[]`, `{}`, `false`, `0`), never `null`.
const OMITTED_NODE_FIELD_DEFAULTS: Readonly<Record<string, () => unknown>> = {
  exportSettings: () => [],
  layoutGrids: () => [],
  textRuns: () => [],
  guides: () => [],
  bindings: () => ({}),
  styleRefs: () => ({}),
  variableModes: () => ({}),
  componentSetProperties: () => ({}),
  componentSet: () => false,
  constrainProportions: () => false,
  autoCorners: () => false,
  sketchLayerStyleOverridden: () => false,
  sketchTextStyleOverridden: () => false,
  graphic: () => false,
  sketchTemplate: () => false,
  cornerRadius: () => 0,
  pathOffset: () => 0,
}
// This is a transport proof, not a second mutation implementation. The native
// source owner applies and validates the actual f64 geometry operation.
function scaled(a:VectorGeometry,b:VectorGeometry,sx:number,sy:number):boolean{
  if(a.fillRule!==b.fillRule||(a.stroke===undefined)!==(b.stroke===undefined))return false
  const pairs=[[a.fill,b.fill],...(a.stroke&&b.stroke?[[a.stroke,b.stroke]]:[])]
  return pairs.every(([old,next])=>old.length===next.length&&old.every((command,i)=>{
    const value=next[i]
    if(command==='close'||value==='close')return command===value
    const [key,coords]=Object.entries(command)[0],entry=Object.entries(value)[0]
    return key===entry[0]&&coords.length===entry[1].length&&coords.every((v:number,j:number)=>Object.is(v*(j%2?sy:sx),entry[1][j]))
  }))
}
export function sourceNodeEdit(before:DesignNode,after:DesignNode):SourceNodeEdit|null{
  const patch:Record<string,unknown>={}
  for(const key of new Set([...Object.keys(before),...Object.keys(after)])){
    const fallback=Object.hasOwn(OMITTED_NODE_FIELD_DEFAULTS,key)?OMITTED_NODE_FIELD_DEFAULTS[key]:undefined
    const a=before[key as keyof DesignNode]??(fallback?fallback():undefined)
    const b=after[key as keyof DesignNode]??(fallback?fallback():undefined)
    if(!Object.is(a,b)&&!equalValue(a,b))patch[key]=b??null
  }
  // Boolean output geometry is derived from the retained operands. Persist
  // the authored operand edits, not a materialized network/render-cache blob.
  if(before.booleanOperation&&before.booleanOperation===after.booleanOperation&&equalValue(before.children,after.children)){
    delete patch.network;delete patch.vectorGeometry
  }
  if(!Object.keys(patch).length)return null
  const sx=after.width/before.width,sy=after.height/before.height
  if(patch.vectorGeometry&&before.vectorGeometry&&after.vectorGeometry&&[sx,sy].every(v=>Number.isFinite(v)&&v>0)&&scaled(before.vectorGeometry,after.vectorGeometry,sx,sy)){
    delete patch.vectorGeometry
    return {patch,geometryScale:[sx,sy]}
  }
  return {patch}
}

type NodeMetadataEntry = { bindings?: Record<string, string>; styleRefs?: Record<string, string>; [key: string]: unknown }
type Metadata = Record<string, NodeMetadataEntry>
type Header = Omit<DesignDocument,'nodes'>
type PageColors = Record<string,{canvasColor?:ReturnType<typeof sketchPageColor>}>
const colors = (header:Header) => header.designSystem?.sketchContainers?.sketchPageMetadata as PageColors | undefined
function normalizeSchemaVersion<T extends { schemaVersion: number }>(a: T, b: T): [T, T] {
  if (
    Number.isInteger(a.schemaVersion) && a.schemaVersion >= 1 &&
    Number.isInteger(b.schemaVersion) && b.schemaVersion >= 1 &&
    a.schemaVersion !== b.schemaVersion
  ) {
    const version = Math.max(a.schemaVersion, b.schemaVersion)
    return [{ ...a, schemaVersion: version }, { ...b, schemaVersion: version }]
  }
  return [a, b]
}
function withoutPageColor(header:Header, pageId:string) {
  const system = header.designSystem ?? emptySystem()
  const containers = {...system.sketchContainers}
  const metadata = { ...colors(header) }, page = { ...metadata[pageId] }
  delete page.canvasColor
  if (Object.keys(page).length) metadata[pageId]=page
  else delete metadata[pageId]
  if (Object.keys(metadata).length) containers.sketchPageMetadata=metadata
  else delete containers.sketchPageMetadata
  return { ...header, schemaVersion: Math.max(header.schemaVersion,4),
    pages: header.pages.map((page,i) => i ? page : {...page,background:''}),
    designSystem:{ ...system,sketchContainers:containers } }
}

const structureError='此页面会话支持已有图层的属性编辑；结构修改请先撤销，再进入局部对象编辑。'

/** A materialized instance has no native child records. Check every child
 * against its real template before omitting the generated subtree. Authored
 * slot content, a missing source or an unrelated child must still fail. */
function swapChildren(doc:DesignDocument, owners:Set<string>) {
  const generated=new Map<string,string>()
  for (const owner of owners) {
    const instance=doc.nodes[owner]
    const source=doc.nodes[instance.instance!.componentId]
    if (!source?.component) throw Error(structureError)
    function visit(ids:string[],expected:string[],prefix:string) {
      if (ids.length!==expected.length) throw Error(structureError)
      for (const [index,id] of ids.entries()) {
        const layer=doc.nodes[id], origin=layer?.instanceOrigin
        const source=doc.nodes[expected[index]]
        const path=prefix+(source?.componentKey || source?.id)
        if (!source || !origin || origin.owner!==owner || origin.source!==source.id ||
            origin.key!==path || generated.has(id) || !!layer.instance!==!!source.instance)
          throw Error(structureError)
        generated.set(id,owner)
        const target=layer.instance ? doc.nodes[layer.instance.componentId] : source
        if (!target || layer.instance && !target.component) throw Error(structureError)
        visit(layer.children,target.children,layer.instance ? path+'/' : prefix)
      }
    }
    visit(instance.children,source.children,'')
  }
  return generated
}

/** Persist known property and prototype interaction changes. Compare all
 * remaining document metadata with the baseline before sending anything to the source host. */
export function sourceSceneEdits(before: DesignDocument, after: DesignDocument) {
  const changes:Record<string,SourceNodeEdit> = {}
  const edits = Object.entries(peekChangedNodes(before,after))
  const swaps = new Set<string>()
  for (const [id,node] of edits) {
    const old=before.nodes[id]
    if (!old?.instance || !node?.instance || old.instanceOrigin || node.instanceOrigin ||
        old.instance.componentId===node.instance.componentId) continue
    const remapped=remapInstance(before,old.instance,node.instance.componentId,resolveLocale(interfacePreference.getSnapshot().locale))
    if (!equalValue(remapped,node.instance)) throw Error(structureError)
    swaps.add(id)
  }
  const oldGenerated=swapChildren(before,swaps), nextGenerated=swapChildren(after,swaps)
  for (const [id,node] of edits) {
    const previous = before.nodes[id]
    const owner=oldGenerated.get(id) ?? nextGenerated.get(id)
    if (owner) {
      if ((previous && oldGenerated.get(id)!==owner) || (node && nextGenerated.get(id)!==owner))
        throw Error(structureError)
      continue
    }
    if (!node) throw Error(structureError)
    if (!previous) throw Error('新增图层需要局部对象编辑会话。')
    const edit = sourceNodeEdit(previous,node)
    if (edit && swaps.has(id)) {
      delete edit.patch.children
      // Template paint and labels on a resolved instance are derived. Keep
      // actual pose, tint and any other independent placement edits.
      const oldSource=before.nodes[previous.instance!.componentId], source=after.nodes[node.instance!.componentId]
      for (const key of ['name','radii','smoothing','clip','strokes','exportSettings'] as const)
        if (equalValue(previous[key],oldSource[key]) && equalValue(node[key],source[key])) delete edit.patch[key]
      const localFills=(n:DesignNode)=>n.fills.filter(p=>p.id!=='sketch-master-style-fill' && p.id!=='sketch-symbol-background')
      if (equalValue(localFills(previous),localFills(node))) delete edit.patch.fills
    }
    if (edit) changes[id] = edit
  }
  const {nodes:_a,prototype:_pa,...old} = before, {nodes:_b,prototype:_pb,...next} = after
  if (before.prototype?.startNode !== after.prototype?.startNode || !equalValue(before.prototype?.flows, after.prototype?.flows))
    throw Error(structureError)
  const interactionsChanged = !equalValue(before.prototype?.interactions, after.prototype?.interactions)
  if (interactionsChanged) {
    const beforeInteractions = before.prototype?.interactions ?? {}
    const afterInteractions = after.prototype?.interactions ?? {}
    for (const id of new Set([...Object.keys(beforeInteractions), ...Object.keys(afterInteractions)])) {
      if (equalValue(beforeInteractions[id], afterInteractions[id])) continue
      if (!before.nodes[id] || !after.nodes[id]) throw Error(structureError)
      changes[id] ??= { patch: {} }
    }
  }
  const oldNodes = old.designSystem?.sketchContainers?.nodeMetadata as Metadata | undefined
  const newNodes = next.designSystem?.sketchContainers?.nodeMetadata as Metadata | undefined
  if (oldNodes !== newNodes && (oldNodes || newNodes)) {
    const checked: Metadata = { ...(newNodes ?? {}) }
    const ids = new Set([...Object.keys(oldNodes ?? {}), ...Object.keys(newNodes ?? {})])
    for (const id of ids) {
      const a = oldNodes?.[id]?.bindings, b = newNodes?.[id]?.bindings
      if (a === b) continue
      let fields: Record<string, string> | undefined = b ? { ...b } : undefined
      let mutated = false
      if (a?.sketchVariantProperties && b?.sketchVariantProperties &&
          (a.sketchVariantProperties !== b.sketchVariantProperties || a.sketchInactiveVariantSpecs !== b.sketchInactiveVariantSpecs)) {
        fields ??= {}
        fields.sketchVariantProperties = a.sketchVariantProperties
        if (a.sketchInactiveVariantSpecs !== undefined) fields.sketchInactiveVariantSpecs = a.sketchInactiveVariantSpecs
        else delete fields.sketchInactiveVariantSpecs
        const change = changes[id] ??= { patch: {} }
        change.variantCatalog = { properties: b.sketchVariantProperties, inactive: b.sketchInactiveVariantSpecs }
        mutated = true
      }
      if (before.nodes[id] && after.nodes[id]) {
        for (const key of SOURCE_EXPORT_BINDING_KEYS) {
          const oldVal = a?.[key], newVal = b?.[key]
          if (oldVal === newVal) continue
          const change = changes[id] ??= { patch: {} }
          change.exportBindings ??= {}
          change.exportBindings[key] = newVal ?? null
          fields ??= {}
          if (oldVal !== undefined) fields[key] = oldVal
          else delete fields[key]
          mutated = true
        }
      }
      if (!mutated) continue
      const nextEntry: NodeMetadataEntry = { ...(newNodes?.[id] ?? {}) }
      if (fields && Object.keys(fields).length) nextEntry.bindings = fields
      else delete nextEntry.bindings
      if (Object.keys(nextEntry).length) checked[id] = nextEntry
      else delete checked[id]
    }
    if (next.designSystem) {
      const nextContainers = { ...next.designSystem.sketchContainers }
      if (Object.keys(checked).length) nextContainers.nodeMetadata = checked
      else delete nextContainers.nodeMetadata
      const nextSystem = { ...next.designSystem }
      if (Object.keys(nextContainers).length) nextSystem.sketchContainers = nextContainers
      else delete nextSystem.sketchContainers
      if (!old.designSystem && equalValue(nextSystem, emptySystem())) {
        delete next.designSystem
      } else {
        next.designSystem = nextSystem
      }
    } else if (old.designSystem && Object.keys(checked).length) {
      next.designSystem = { ...emptySystem(), sketchContainers: { nodeMetadata: checked } }
    }
  }
  const page = after.pages[0], a=colors(old)?.[page.id]?.canvasColor, b=colors(next)?.[page.id]?.canvasColor
  if (before.pages[0].background !== page.background || !equalValue(a,b)) {
    const [oldNorm, nextNorm] = normalizeSchemaVersion(withoutPageColor(old, page.id), withoutPageColor(next, page.id))
    if (!equalValue(oldNorm, nextNorm)) throw Error(structureError)
    const value = sketchPageColor(after,page)
    return { nodes: changes, pageColor:{ pageId:page.id, background:page.background, value:b || value.enabled ? value : null },
      ...(interactionsChanged ? { prototypeInteractions: after.prototype?.interactions ?? {} } : {}) }
  }
  const [oldNorm, nextNorm] = normalizeSchemaVersion(old, next)
  if (!equalValue(oldNorm,nextNorm) && JSON.stringify(oldNorm)!==JSON.stringify(nextNorm)) throw Error(structureError)
  return interactionsChanged ? { nodes: changes, prototypeInteractions: after.prototype?.interactions ?? {} } : changes
}


/** Identify ephemeral generated nodes materialized inside resolved
 * symbolInstances. Authored slot children (without `instanceOrigin`) or
 * orphaned `instanceOrigin` nodes remain intact so validation fails closed. */
function materializedInstanceNodes(doc: DesignDocument): Set<string> {
  const generated = new Set<string>()
  const visited = new Set<string>()
  for (const node of Object.values(doc.nodes)) {
    if (!node.instance || node.instanceOrigin) continue
    const owner = node.id
    const subtree: string[] = []
    let pure = true
    const walk = (ids: readonly string[]) => {
      for (const cid of ids) {
        if (visited.has(cid)) { pure = false; return }
        const child = doc.nodes[cid]
        if (!child || !child.instanceOrigin || child.instanceOrigin.owner !== owner) {
          pure = false
          return
        }
        visited.add(cid)
        subtree.push(cid)
        walk(child.children)
        if (!pure) return
      }
    }
    walk(node.children)
    if (pure) {
      for (const cid of subtree) generated.add(cid)
    }
  }
  return generated
}

function authoredNodeView(
  doc: DesignDocument,
  node: DesignNode,
  generated: Set<string>,
  normalizeNewInstance: boolean,
): DesignNode {
  if (!node.instance || node.instanceOrigin) return node
  const children = node.children.filter(cid => !generated.has(cid))
  if (!normalizeNewInstance) {
    return children.length === node.children.length ? node : { ...node, children }
  }
  const normalized: DesignNode = { ...node, children }
  const template = doc.nodes[node.instance.componentId]
  const rootOverrides = node.instance.overrides?.$root as Record<string, unknown> | undefined
  if (template?.component) {
    const fills = normalized.fills.filter(
      p => p.id !== 'sketch-master-style-fill' && p.id !== 'sketch-symbol-background',
    )
    if (fills.length !== normalized.fills.length) normalized.fills = fills
    if (!rootOverrides?.clip && normalized.clip === template.clip) normalized.clip = false
    if (!rootOverrides?.smoothing && normalized.smoothing === template.smoothing) normalized.smoothing = 0
    if (!rootOverrides?.radii && equalValue(normalized.radii, template.radii)) normalized.radii = [0, 0, 0, 0]
    if (!rootOverrides?.strokes && equalValue(normalized.strokes, template.strokes)) normalized.strokes = []
    const metadata = doc.designSystem?.sketchContainers?.nodeMetadata as Metadata | undefined
    if (
      !rootOverrides?.exportSettings &&
      !metadata?.[node.id] &&
      equalValue(normalized.exportSettings, template.exportSettings)
    ) {
      normalized.exportSettings = []
    }
  }
  return normalized
}

function copiedInheritedBindings(entry: NodeMetadataEntry | undefined): Record<string, string> | undefined {
  if (!entry?.bindings || typeof entry.bindings !== 'object' || Array.isArray(entry.bindings)) return undefined
  for (const key of Object.keys(entry)) {
    if (key === 'bindings') continue
    if (key === 'styleRefs') {
      const refs = entry.styleRefs
      if (refs && typeof refs === 'object' && !Array.isArray(refs) && Object.keys(refs).length === 0) continue
    }
    return undefined
  }
  const keys = Object.keys(entry.bindings)
  if (!keys.length) return undefined
  if (!keys.every(key => sketchInheritedCopyBindings.some(allowed => allowed === key))) return undefined
  return entry.bindings
}

function stripHeaderNodeMetadata(header: Header, removeIds: readonly string[]) {
  const current = header.designSystem?.sketchContainers?.nodeMetadata as Metadata | undefined
  if (!current) return
  const remaining = { ...current }
  for (const id of removeIds) delete remaining[id]
  const sketchContainers = { ...header.designSystem!.sketchContainers }
  if (Object.keys(remaining).length) sketchContainers.nodeMetadata = remaining
  else delete sketchContainers.nodeMetadata
  header.designSystem = { ...header.designSystem!, sketchContainers }
}

/** Structural saves contain changed authored nodes from the current view.
 * A page edit also carries the order of roots owned by that window. */
export function sourceSubtreeEdits(
  before: DesignDocument,
  after: DesignDocument,
  root: string,
  page = false,
  sessionMetadata?: Metadata,
) {
  const oldRoots = before.pages[0]?.children
  const nextRoots = after.pages[0]?.children
  if (!oldRoots || !nextRoots || (!page && (oldRoots.length !== 1 || oldRoots[0] !== root)))
    return undefined
  const beforeGenerated = materializedInstanceNodes(before)
  const afterGenerated = materializedInstanceNodes(after)
  const changes = peekChangedNodes(before, after)
  const authoredChanges = Object.entries(changes).filter(([id, next]) => {
    const oldInGen = before.nodes[id] ? beforeGenerated.has(id) : true
    const nextInGen = next ? afterGenerated.has(id) : true
    return !(oldInGen && nextInGen)
  })
  const changedRoots = page && !equalValue(oldRoots, nextRoots)
  if (before.prototype?.startNode !== after.prototype?.startNode ||
      !equalValue(before.prototype?.flows, after.prototype?.flows))
    throw Error('请在当前源对象内编辑图层，保留页面设置。')
  const interactionsChanged = !equalValue(before.prototype?.interactions, after.prototype?.interactions)
  if (!changedRoots && !authoredChanges.some(([id, node]) => !node || !before.nodes[id]) && !interactionsChanged)
    return undefined
  const { nodes: omittedBefore, ...beforeRawHeader } = before
  const { nodes: omittedAfter, ...afterRawHeader } = after
  const stripPrototypeInteractions = (header: Header): Header => {
    if (!header.prototype) return header
    const { interactions: _interactions, ...rest } = header.prototype
    const next = { ...header }
    if (Object.keys(rest).length) next.prototype = rest as DesignDocument['prototype']
    else delete next.prototype
    return next
  }
  const beforeHeader = stripPrototypeInteractions(beforeRawHeader)
  const afterHeader = stripPrototypeInteractions(afterRawHeader)
  if (page) {
    beforeHeader.pages = beforeHeader.pages.map((entry, index) => index === 0 ? { ...entry, children: [] } : entry)
    afterHeader.pages = afterHeader.pages.map((entry, index) => index === 0 ? { ...entry, children: [] } : entry)
  }
  const subtree: typeof changes = Object.create(null)
  const nodePatches: Record<string, { set: Record<string, unknown>; remove?: string[] }> = Object.create(null)
  const copiedExportMetadata: Record<string, Record<string, string>> = Object.create(null)
  const restoredNodeMetadata: Record<string, NodeMetadataEntry> = Object.create(null)
  const deletedIds: string[] = []
  const metadata = afterHeader.designSystem?.sketchContainers?.nodeMetadata as Metadata | undefined
  for (const [id, next] of authoredChanges) {
    const previous = before.nodes[id]
    if (!previous || !next) {
      if (!next) {
        subtree[id] = null
        deletedIds.push(id)
        continue
      }
      subtree[id] = authoredNodeView(after, next, afterGenerated, true)
      const entry = metadata?.[id]
      if (entry) {
        const inherited = copiedInheritedBindings(entry)
        if (inherited) copiedExportMetadata[id] = inherited
        else if (sessionMetadata?.[id] && equalValue(entry, sessionMetadata[id]))
          restoredNodeMetadata[id] = entry
      }
      continue
    }
    // Keep the native record's untouched fields, including values that
    // received different serialization defaults in the working editor.
    const oldFields = authoredNodeView(before, previous, beforeGenerated, false) as Record<string, unknown>
    const fields = authoredNodeView(after, next, afterGenerated, false) as Record<string, unknown>
    const set: Record<string, unknown> = Object.create(null)
    const remove: string[] = []
    for (const field of new Set([...Object.keys(oldFields), ...Object.keys(fields)])) {
      if (equalValue(oldFields[field], fields[field])) continue
      if (fields[field] === undefined) remove.push(field)
      else set[field] = fields[field]
    }
    if (Object.keys(set).length || remove.length)
      nodePatches[id] = { set, ...(remove.length ? { remove } : {}) }
  }
  if (interactionsChanged) {
    const beforeInteractions = before.prototype?.interactions ?? {}
    const afterInteractions = after.prototype?.interactions ?? {}
    for (const id of new Set([...Object.keys(beforeInteractions), ...Object.keys(afterInteractions)])) {
      if (equalValue(beforeInteractions[id], afterInteractions[id])) continue
      if (!before.nodes[id] && !after.nodes[id])
        throw Error('请在当前源对象内编辑图层，保留页面设置。')
      // Interaction-only edits still name the unchanged source layer so the
      // native transaction is allowed to rewrite its prototypeInteractions.
      if (!Object.hasOwn(subtree, id) && !Object.hasOwn(nodePatches, id))
        nodePatches[id] = { set: {} }
    }
  }
  const copiedIds = Object.keys(copiedExportMetadata)
  const restoredIds = Object.keys(restoredNodeMetadata)
  stripHeaderNodeMetadata(beforeHeader, deletedIds)
  stripHeaderNodeMetadata(afterHeader, [...copiedIds, ...restoredIds])
  if (!beforeHeader.designSystem && afterHeader.designSystem && equalValue(afterHeader.designSystem, emptySystem())) {
    delete afterHeader.designSystem
  }
  const [oldNorm, nextNorm] = normalizeSchemaVersion(beforeHeader, afterHeader)
  if (!equalValue(oldNorm, nextNorm))
    throw Error('请在当前源对象内编辑图层，保留页面设置。')
  return { subtree, ...(Object.keys(nodePatches).length ? { nodePatches } : {}),
    ...(copiedIds.length ? { copiedExportMetadata } : {}),
    ...(restoredIds.length ? { restoredNodeMetadata } : {}),
    ...(interactionsChanged ? { prototypeInteractions: after.prototype?.interactions ?? {} } : {}),
    ...(page ? { pageRoots: nextRoots } : {}) }
}

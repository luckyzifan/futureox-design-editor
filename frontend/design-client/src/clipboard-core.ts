/** SOURCE-ONLY CANDIDATE. Install beside engine.ts; no endpoint imports this file.
 * Plans are NOT native-admitted documents or authorization capabilities.
 * Only the existing automation staging/fenced Editor commit may adopt a plan.
 */
import {blank,uid,validateDocument,type DesignDocument,type DesignNode,type Point} from './model'
import {cloneValue} from './draft'
import {allParents,worldMatrix,bounds,boxPoints,apply,clampConnectorPoint,unionBounds,multiply,translate,inverse} from './geometry'
import * as Components from './components'
import {remapDesignDependencies} from './design-system'
import {copySketchNodeMetadata,copySketchOrdinaryGroupBinding} from './sketch-node-bindings'
import {captureClipboardSemantics,clipboardDependencyNodes,applyClipboardSemantics,hasClipboardSemantics,normalizedClipboardOverrideInteractions} from './clipboard-semantics'
import {remapPrototypeClipIds} from './prototype-clip-remap'
import {copyProperties,readProperties,pasteProperties,PROPERTY_PREFIX,type PropertyKind} from './property-clipboard'
import {sanitizeDocumentColorsForUnmanaged} from './unmanaged-colors'
import { utf8ByteLength } from './shared/encoding'
import { resourceLimits } from './resource-budget'
import { copyReferencedRasterAssets } from './raster-assets'
import { filename } from './export-names'
import { createProtectedNodeScope, isProtectedPage, protectedNodeReason } from './protected-node'

const clipboardLimits=resourceLimits()
export const MAX_PACKET_BYTES=clipboardLimits.maxClipboardPacketBytes
export const MAX_PROPERTY_TARGETS=clipboardLimits.maxPropertyTargets
export const MAX_NODE_ROOTS=clipboardLimits.maxBatchPasteRoots
const encodedBytes=(s:string)=>utf8ByteLength(s)
function bounded(s:string){if(typeof s!=='string'||s.length>MAX_PACKET_BYTES||encodedBytes(s)>MAX_PACKET_BYTES)throw Error(`Clipboard packet exceeds ${Math.round(MAX_PACKET_BYTES/1024/1024)} MiB`);return s}
function keys(value:unknown,allowed:string[]){if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!allowed.includes(k)))throw Error('Unsupported clipboard fields')}
function ids(value:unknown):asserts value is string[]{if(!Array.isArray(value)||!value.length||value.length>20000||value.some(v=>typeof v!=='string'||!v))throw Error('Explicit nonempty node IDs required')}
/** Bound arbitrary JSON nesting before schema recursion, including unknown fields. */
function json(source:string){const value=JSON.parse(bounded(source));const values:unknown[]=[value],depths:number[]=[0];while(values.length){const v=values.pop()!,depth=depths.pop()!;if(depth>256)throw Error('Clipboard JSON too deep');if(typeof v==='number'&&!Number.isFinite(v))throw Error('Nonfinite clipboard number');if(v&&typeof v==='object')for(const key of Object.keys(v)){values.push((v as Record<string,unknown>)[key]);depths.push(depth+1)}}return value}

function captureSelection(source:DesignDocument,nodeIds:string[]){
  const parents=allParents(source),selected=new Set(nodeIds)
  for(const id of selected)if(!source.nodes[id])throw Error('Source node missing')
  const sceneOrder:string[]=[];const order=(id:string)=>{sceneOrder.push(id);source.nodes[id].children.forEach(order)};source.pages.forEach(page=>page.children.forEach(order))
  const roots=sceneOrder.filter(id=>selected.has(id)).filter(id=>{let parent=parents.get(id);while(parent&&source.nodes[parent]){if(selected.has(parent))return false;parent=parents.get(parent)}return true})
    const nodes: Record<string, DesignNode> = {}
    const visit = (id: string) => {
      nodes[id] = cloneValue(source.nodes[id])
      nodes[id].children.forEach(visit)
    }
    roots.forEach(visit)
    roots.forEach((id) => {
      nodes[id].transform = worldMatrix(source, id, parents)
    })
    let byOriginOwner: Map<string, DesignNode[]> | undefined
    for (const root of roots) {
      const original = nodes[root],
        origin = original.instanceOrigin
      if (!origin) {
        if (!original.component && !original.componentSet) {
          let at = parents.get(root), inside = false
          while (at && source.nodes[at]) {
            if (source.nodes[at].component) { inside = true; break }
            at = parents.get(at)
          }
          if (inside) Components.stripCopiedComponentKeys(nodes, [root])
        }
        continue
      }
      if (original.instance) {
        if (!byOriginOwner) {
          byOriginOwner = new Map()
          for (const n of Object.values(nodes)) {
            const owner = n.instanceOrigin?.owner
            if (!owner) continue
            const bucket = byOriginOwner.get(owner)
            if (bucket) bucket.push(n)
            else byOriginOwner.set(owner, [n])
          }
        }
        // A generated nested root includes template/override modes. On lifting
        // it to an authored root retain only its source placement selections;
        // the instance specification and lifted overrides supply the defaults.
        original.variableModes = cloneValue(source.nodes[origin.source]?.variableModes)
        if (!original.variableModes) delete original.variableModes
        const outer = source.nodes[origin.owner]?.instance
        if (outer) {
          for (const [k, v] of Object.entries(outer.overrides)) {
            if (k === origin.key) {
              const lifted = cloneValue(v)
              if (typeof lifted.swapComponent === 'string' && lifted.swapComponent) {
                original.instance.componentId = lifted.swapComponent
              }
              delete lifted.swapComponent
              if (Object.keys(lifted).length) {
                original.instance.overrides.$root = {
                  ...original.instance.overrides.$root,
                  ...lifted,
                }
              }
            } else if (k.startsWith(origin.key + '/')) {
              const subKey = k.slice(origin.key.length + 1)
              original.instance.overrides[subKey] = {
                ...original.instance.overrides[subKey],
                ...cloneValue(v),
              }
            }
          }
        }
        if (original.instance.overrides.$root) {
          if (typeof original.instance.overrides.$root.swapComponent === 'string' && original.instance.overrides.$root.swapComponent) {
            original.instance.componentId = original.instance.overrides.$root.swapComponent
          }
          delete original.instance.overrides.$root.swapComponent
          if (!Object.keys(original.instance.overrides.$root).length) {
            delete original.instance.overrides.$root
          }
        }
        delete original.instanceOrigin
        for (const n of byOriginOwner.get(origin.owner) || [])
          if (
            n.instanceOrigin?.owner === origin.owner &&
            n.instanceOrigin.key.startsWith(origin.key + '/')
          )
            n.instanceOrigin = {
              ...n.instanceOrigin,
              owner: root,
              key: n.instanceOrigin.key.slice(origin.key.length + 1),
            }
      } else {
        const clear = (id: string) => {
          const n = nodes[id]
          delete n.instanceOrigin
          delete n.instance
          delete n.componentKey
          n.children.forEach(clear)
        }
        clear(root)
      }
    }
    return { nodes, roots, document: source }
}

export function captureNodeGraph(source:DesignDocument,nodeIds:string[]){
  validateDocument(source);ids(nodeIds)
  return {...captureSelection(source,nodeIds),document:cloneValue(source)}
}

export function remapCopiedConnector(
  n: DesignNode,
  sourceDoc: DesignDocument,
  includedIds: ReadonlySet<string>,
  nodeIdMap?: ReadonlyMap<string, string>,
  delta?: Point,
) {
  const conn = n.connector
  if (!conn) return
  const dx = delta?.x ?? 0
  const dy = delta?.y ?? 0
  for (const side of ['from', 'to'] as const) {
    const ep = conn[side]
    if (ep.nodeId) {
      if (includedIds.has(ep.nodeId)) {
        ep.nodeId = nodeIdMap?.get(ep.nodeId) ?? ep.nodeId
        if (ep.point && (dx !== 0 || dy !== 0)) {
          const point = clampConnectorPoint({ x: ep.point.x + dx, y: ep.point.y + dy })
          if (point) ep.point = point
        }
      } else {
        const target = sourceDoc.nodes[ep.nodeId]
        let resolved = ep.point ? { x: ep.point.x, y: ep.point.y } : { x: n.transform[4], y: n.transform[5] }
        if (target && ep.anchor) {
          resolved = apply(worldMatrix(sourceDoc, ep.nodeId), {
            x: target.width * ep.anchor.x,
            y: target.height * ep.anchor.y,
          })
        } else if (target) {
          resolved = apply(worldMatrix(sourceDoc, ep.nodeId), {
            x: target.width * 0.5,
            y: target.height * 0.5,
          })
        }
        const point = clampConnectorPoint({ x: resolved.x + dx, y: resolved.y + dy })
        if (point) ep.point = point
        delete ep.nodeId
        delete ep.anchor
      }
    } else if (ep.point && (dx !== 0 || dy !== 0)) {
      const point = clampConnectorPoint({ x: ep.point.x + dx, y: ep.point.y + dy })
      if (point) ep.point = point
    }
  }
}

export function selectedDocument(
  source: DesignDocument, nodeIds: string[], name: string, rootLimit = 1000,
  remappedSources?: Map<string, string>,
) {
  validateDocument(source);ids(nodeIds)
  const content=captureSelection(source,nodeIds)
  if(content.roots.length>rootLimit)throw Error(`Selection exceeds ${rootLimit} roots`)
  const semantics=captureClipboardSemantics(content.document,Object.values(content.nodes),content.roots,{external:true})
  const safeName=typeof name==='string'?filename(name):'design'
  const document=blank(safeName);document.schemaVersion=source.schemaVersion
  document.colorManagement=cloneValue(source.colorManagement);document.rasterProfile=source.rasterProfile
  const includedIds=new Set(Object.keys(content.nodes))
  const mapping=new Map(Object.keys(content.nodes).map(id=>[id,id]))
  const dependencies=Components.importClipboardDependencies(document,content.document,clipboardDependencyNodes(Object.values(content.nodes),semantics),mapping,{recordImportedOrigin:false})
  copyReferencedRasterAssets(document,content.document,[...Object.values(content.nodes),...Object.values(document.nodes)],[],semantics.animations)
  if (remappedSources) {
    for (const [sourceId, exportedId] of dependencies.nodeIds) {
      if (sourceId !== exportedId) remappedSources.set(exportedId, sourceId)
    }
  }
  for(const [id,n]of Object.entries(content.nodes)){
    copySketchOrdinaryGroupBinding(content.document, n, document, n)
    copySketchNodeMetadata(content.document, n, document, n)
    Components.remapReferences(n,dependencies.nodeIds,content.document);remapDesignDependencies(n,dependencies.designSystem)
    remapCopiedConnector(n, content.document, includedIds, dependencies.nodeIds)
    document.nodes[id]=n
  }
  document.pages[0].children=[...content.roots]
  const remapped=applyClipboardSemantics(document,content.document,content.roots,dependencies.nodeIds,dependencies.designSystem,semantics,document.pages[0].id,0)
  validateDocument(document)
  return {document,roots:content.roots.map(id=>remapped.get(id)!),selection:content.roots}
}
export function serializeNodePacket(source:DesignDocument,nodeIds:string[]):string{
  const selection=selectedDocument(source,nodeIds,'剪贴板',MAX_NODE_ROOTS)
  return bounded(JSON.stringify({format:'forma-nodes',version:1,...selection}))
}

/** Only a private schema-checked graph; deliberately NOT native admission. */
export function parsePortablePacket(source:string){
  const packet=json(source);keys(packet,['format','version','document','roots','selection','placements'])
  if(packet.format!=='forma-nodes'||packet.version!==1)throw Error('Unsupported node packet')
  ids(packet.roots);if(packet.roots.length>MAX_NODE_ROOTS)throw Error(`Clipboard supports at most ${MAX_NODE_ROOTS} roots`)
  if(new Set(packet.roots).size!==packet.roots.length)throw Error('Duplicate packet roots')
  const document=validateDocument(packet.document),roots=packet.roots as string[]
  for(const key of ['sourceSession','grant','owner'])if(Object.hasOwn(document,key))throw Error('Portable packet cannot carry capabilities')
  if(roots.some(id=>!document.pages.some(page=>page.children.includes(id))))throw Error('Invalid page-root clipboard')
  const nodes:Record<string,DesignNode>={};const visit=(id:string)=>{nodes[id]=document.nodes[id];nodes[id].children.forEach(visit)};roots.forEach(visit)
  if(packet.selection!==undefined){ids(packet.selection);if(packet.selection.some((id:string)=>!nodes[id]))throw Error('Selection outside copied graph')}
  if(packet.placements!==undefined){keys(packet.placements,roots);for(const placement of Object.values(packet.placements) as any[]){keys(placement,['transform','outsideX','outsideY']);if(!Array.isArray(placement.transform)||placement.transform.length!==6||placement.transform.some((v:unknown)=>typeof v!=='number'||!Number.isFinite(v)||Math.abs(v)>1e7)||typeof placement.outsideX!=='boolean'||typeof placement.outsideY!=='boolean')throw Error('Invalid placement');inverse(placement.transform)}}
  captureClipboardSemantics(document,Object.values(nodes),roots,{external:true})
  // Closed-carrier proof: regenerate ONLY selected + reachable dependencies and
  // reject any additional document data. Generated resource identities alone
  // are reconciled; caller-chosen dictionary/node IDs are never rewritten.
  const projectedSelection=selectedDocument(document,roots,document.name,MAX_NODE_ROOTS)
  bounded(JSON.stringify({format:'forma-nodes',version:1,...projectedSelection}))
  const projected=projectedSelection.document
  projected.id=document.id
  projected.name=document.name
  if(projected.pages.length!==document.pages.length)throw Error('Clipboard contains unrelated pages')
  const pageIds=new Map(projected.pages.map((page,index)=>[page.id,document.pages[index].id]))
  projected.pages.forEach((page,index)=>{page.id=document.pages[index].id})
  if((projected.animations?.length||0)!==(document.animations?.length||0))throw Error('Clipboard contains unrelated animations')
  const projectedClipIds=new Map<string,string>()
  projected.animations?.forEach((clip,index)=>{
    const original=document.animations?.[index]
    if(!original)throw Error('Clipboard contains unrelated animations')
    projectedClipIds.set(clip.id,original.id)
    clip.id=original.id;clip.pageId=pageIds.get(clip.pageId)||clip.pageId
  })
  if(projectedClipIds.size){
    if(projected.prototype)for(const events of Object.values(projected.prototype.interactions))remapPrototypeClipIds(events,projectedClipIds)
    for(const current of Object.values(projected.nodes))for(const fields of Object.values(current.instance?.overrides??{})){
      const events=normalizedClipboardOverrideInteractions(fields.prototypeInteractions)
      if(events)remapPrototypeClipIds(events,projectedClipIds)
    }
  }
  if(canonical(projected)!==canonical(document))throw Error('Clipboard is not a minimal selected dependency carrier')
  return {document,nodes,roots,selection:(packet.selection||roots) as string[]}
}
export type PageRootPaste={pageId:string;mode:'inPlace';position?:never}|{pageId:string;mode:'here';position:Point}
export type ClipboardPlan={candidate:DesignDocument;createdRoots:string[];selection:string[];nativeAdmissionRequired:true}
export function planNodePaste(snapshot:DesignDocument,serialized:string,options:PageRootPaste):ClipboardPlan{
  keys(options,['pageId','mode','position']);validateDocument(snapshot)
  if(!snapshot.pages.some(p=>p.id===options.pageId))throw Error('Destination page missing')
  if(isProtectedPage(snapshot,options.pageId))throw Error('Protected destination page')
  if(options.mode!=='inPlace'&&options.mode!=='here')throw Error('Unsupported paste mode')
  if(options.mode==='inPlace'&&Object.hasOwn(options,'position'))throw Error('inPlace forbids position')
  const content=parsePortablePacket(serialized),candidate=cloneValue(snapshot)
  const sanitizeCandidate=()=>{if(!candidate.colorManagement)sanitizeDocumentColorsForUnmanaged(candidate,false)}
  // A caller-chosen document UUID is never same-session authority. Disable the
  // existing same-document dependency fast paths for every portable import.
  do{content.document.id=uid()}while(content.document.id===candidate.id)
  candidate.schemaVersion=Math.max(candidate.schemaVersion,content.document.schemaVersion) as DesignDocument['schemaVersion']
  let delta={x:0,y:0}
  if(options.mode==='here'){
    keys(options.position,['x','y']);const position=options.position
    if(!Number.isFinite(position.x)||!Number.isFinite(position.y))throw Error('Finite world position required')
    // A vector network requires native geometry. Never silently use its box.
    if(content.roots.some(id=>{const n=content.nodes[id];return !['rectangle','ellipse'].includes(n.kind)||n.children.length||n.network||n.booleanOperation||n.pathOffset}))throw Error('Unsupported: here requires proven native-free leaf bounds')
    const box=unionBounds(content.roots.map(id=>{const n=content.nodes[id];return bounds(boxPoints({x:0,y:0,width:n.width,height:n.height}).map(p=>apply(n.transform,p)))}))
    delta={x:position.x-box.x,y:position.y-box.y}
  }
  const semantics=captureClipboardSemantics(content.document,Object.values(content.nodes),content.roots,{external:true})
  if(content.roots.length===1&&content.nodes[content.roots[0]].component&&!hasClipboardSemantics(semantics)){
    const source=content.nodes[content.roots[0]],componentId=Components.importDefinitions(candidate,content.document,source.id)
    copyReferencedRasterAssets(candidate,content.document,Object.values(content.nodes),[],semantics.animations)
    const created=Components.insertInstance(candidate,componentId,options.pageId,{x:source.transform[4]+delta.x,y:source.transform[5]+delta.y})
    // Explicit page-root coordinate semantics retain rotation/scale, unlike UI smart paste.
    candidate.nodes[created].transform=multiply(translate(delta.x,delta.y),source.transform)
    sanitizeCandidate();validateDocument(candidate);bounded(JSON.stringify(candidate));return {candidate,createdRoots:[created],selection:[created],nativeAdmissionRequired:true}
  }
  const includedIds=new Set(Object.keys(content.nodes))
  const mapping=new Map(Object.keys(content.nodes).map(id=>[id,uid()]))
  const dependencies=Components.importClipboardDependencies(candidate,content.document,clipboardDependencyNodes(Object.values(content.nodes),semantics),mapping)
  copyReferencedRasterAssets(candidate,content.document,Object.values(content.nodes),[],semantics.animations)
  for(const [id,source]of Object.entries(content.nodes)){
    const n=cloneValue(source);Components.remapReferences(n,dependencies.nodeIds,content.document);remapDesignDependencies(n,dependencies.designSystem)
    remapCopiedConnector(n, content.document, includedIds, mapping, delta)
    if(n.instanceOrigin&&source.instanceOrigin)n.instanceOrigin.owner=mapping.get(source.instanceOrigin.owner)||n.instanceOrigin.owner
    n.id=mapping.get(id)!;n.children=n.children.map(child=>mapping.get(child)!)
    if(content.roots.includes(id))n.transform=multiply(translate(delta.x,delta.y),n.transform)
    copySketchOrdinaryGroupBinding(content.document, source, candidate, n)
    copySketchNodeMetadata(content.document, source, candidate, n)
    candidate.nodes[n.id]=n
  }
  candidate.pages.find(p=>p.id===options.pageId)!.children.push(...content.roots.map(id=>mapping.get(id)!))
  const finalRoots=applyClipboardSemantics(candidate,content.document,content.roots,dependencies.nodeIds,dependencies.designSystem,semantics,options.pageId,delta,{internal:false})
  sanitizeCandidate();validateDocument(candidate);bounded(JSON.stringify(candidate))
  return {candidate,createdRoots:content.roots.map(id=>finalRoots.get(id)!),selection:content.selection.map(id=>mapping.get(id)!),nativeAdmissionRequired:true}
}

function canonical(value:unknown):string {if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';if(value&&typeof value==='object'){const entries=Object.entries(value).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0);let out='{';for(let i=0;i<entries.length;i++){if(i)out+=',';out+=JSON.stringify(entries[i][0])+':'+canonical(entries[i][1])}return out+'}'}return JSON.stringify(value)}
/** Reprojection whitelist: reject hidden text, interactions, animations, unknown
 * carrier fields and unreferenced dictionaries instead of merely ignoring them. */
export function parsePropertyPacket(serialized:string){
  bounded(serialized);if(!serialized.startsWith(PROPERTY_PREFIX))throw Error('Expected property packet')
  const value=json(serialized.slice(PROPERTY_PREFIX.length));keys(value,['format','version','kind','document','selective'])
  const packet=readProperties(serialized),reprojected=readProperties(copyProperties(packet.document,packet.node.id,packet.kind))
  const normalized=cloneValue(reprojected.document),original=packet.document,root=packet.node.id
  const projectedId=reprojected.node.id;normalized.id=original.id;normalized.pages[0].id=original.pages[0].id
  normalized.nodes[root]=normalized.nodes[projectedId];delete normalized.nodes[projectedId];normalized.nodes[root].id=root;normalized.pages[0].children=[root]
  if(canonical(normalized)!==canonical(original))throw Error('Property packet is not a minimal style-only carrier')
  return packet
}
export function serializePropertyPacket(source:DesignDocument,nodeIds:string[],kind:PropertyKind='all'){
  validateDocument(source);ids(nodeIds);if(nodeIds.length!==1||!['all','fills','strokes','effects'].includes(kind))throw Error('Exactly one property source required')
  return bounded(copyProperties(source,nodeIds[0],kind))
}
export function planPropertyPaste(snapshot:DesignDocument,serialized:string,targetIds:string[]){
  validateDocument(snapshot);ids(targetIds);if(targetIds.length>MAX_PROPERTY_TARGETS||new Set(targetIds).size!==targetIds.length)throw Error('Invalid property targets')
  const parents=allParents(snapshot)
  const protectedScope=createProtectedNodeScope(snapshot,parents)
  for(const id of targetIds){
    if(!snapshot.nodes[id])throw Error('Property target missing')
    let current:string|undefined=id
    const seen=new Set<string>()
    while(current&&snapshot.nodes[current]){
      if(seen.has(current))throw Error('Cyclic layer ancestry')
      seen.add(current)
      if(snapshot.nodes[current].locked)throw Error('Locked property target')
      if(snapshot.nodes[current].visible===false)throw Error('Hidden property target')
      current=parents.get(current)
    }
    const protectedReason=protectedNodeReason(snapshot,id,protectedScope)
    if(protectedReason==='library')throw Error('Read-only library property target')
    if(protectedReason==='page')throw Error('Protected page property target')
    if(protectedReason==='cycle')throw Error('Cyclic layer ancestry')
    const origin=snapshot.nodes[id].instanceOrigin
    if(origin&&!snapshot.nodes[origin.owner]?.instance)throw Error('Invalid instance property target')
  }
  const packet=parsePropertyPacket(serialized)
  // Prevent a small packet expanding into an oversized candidate through N targets.
  const styleBytes=encodedBytes(JSON.stringify(packet.node));if(styleBytes*targetIds.length>MAX_PACKET_BYTES)throw Error('Property expansion exceeds budget')
  const candidate=cloneValue(snapshot)
  do{packet.document.id=uid()}while(packet.document.id===candidate.id)
  candidate.schemaVersion=Math.max(candidate.schemaVersion,packet.document.schemaVersion) as DesignDocument['schemaVersion']
  pasteProperties(candidate,targetIds,packet)
  // Derived instance sublayers persist style edits exclusively through their
  // host instance overrides; keep the synced sublayer body untouched until
  // native admission materializes overrides.
  for(const id of targetIds){
    if(snapshot.nodes[id]?.instanceOrigin)candidate.nodes[id]=cloneValue(snapshot.nodes[id])
  }
  validateDocument(candidate)
  if(encodedBytes(JSON.stringify(candidate))>MAX_PACKET_BYTES)throw Error('Candidate exceeds document budget')
  return {candidate,nativeAdmissionRequired:true as const}
}

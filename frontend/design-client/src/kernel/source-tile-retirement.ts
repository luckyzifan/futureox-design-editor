import {PAGE_MEMORY_POLICIES,TileResidencyLedger,type ResidentTile} from './page-memory-policy'

/** Within the existing capacity only. The last completed source viewport has
 * a stronger claim than an older zoom level or a recently touched preview. */
export function sourceTileRetirement<T extends {key:string;used:number}>(tiles:Iterable<T>,
  completed:Iterable<ReadonlySet<string>>, preferLast:boolean, wider?:ReadonlySet<string>,
  zoomReturn?:ReadonlySet<string>):T[] {
  const history=[...completed]
  const rank=(key:string)=>{
    if(zoomReturn?.has(key))return history.length+2
    if(wider?.has(key))return history.length+1
    for(let i=history.length-1;i>=0;i--)if(history[i].has(key))return preferLast?i+1:1
    return 0
  }
  // Rank each key once. The sort used to recompute it inside the comparator,
  // so a cache over its cap paid history lookups on every comparison.
  const ranks=new Map<string,number>()
  return [...tiles].sort((a,b)=>{
    let first=ranks.get(a.key);if(first===undefined)ranks.set(a.key,first=rank(a.key))
    let second=ranks.get(b.key);if(second===undefined)ranks.set(b.key,second=rank(b.key))
    return first-second||a.used-b.used
  })
}

/** Coarsest completed cohort in the existing two-slot history. It is the
 * picture a 3200% → 100%/25% return still has. The old caller only passed
 * this set while the live raster scale was at least 2, so the return to 25%
 * (scale 0.5 at DPR 2) evicted it first and the new viewport had nothing
 * left to paint. The current scale's own keys are not a second cohort. */
export function zoomOutRetentionCohort<T>(history:Iterable<readonly [number,T]>,currentScale:number):T|undefined{
  if(!(currentScale>0)||!Number.isFinite(currentScale))return
  let bestScale=Infinity,best:T|undefined
  for(const [scale,value] of history){
    if(!(scale>0)||!Number.isFinite(scale)||scale>=bestScale)continue
    bestScale=scale;best=value
  }
  if(best===undefined||bestScale===currentScale)return
  return best
}

/** Two completed density cohorts, as before. Repeated nearly equal high zooms
 * replace their nearest cohort instead of throwing out the wide return view.
 * This is eviction priority only; no camera/key/sample value is quantized. */
export function rememberSourceTier(history:Map<number,Set<string>>,scale:number,keys:Set<string>){
  history.delete(scale)
  if(history.size>=2){
    const nearest=[...history.keys()].sort((a,b)=>Math.abs(Math.log(a/scale))-Math.abs(Math.log(b/scale)))[0]
    history.delete(nearest)
  }
  history.set(scale,keys)
}

export type SourceTileRetentionTile={key:string;used:number;bytes?:Uint8Array;linear?:Float32Array;
  width?:number;height?:number;color?:unknown;gpuTile?:number;bitmap?:ImageBitmap}
export type SourceTileRetentionLimits={count:number;bytes:number}
export type SourceTileRetentionOptions<T extends {key:string;used:number}>={
  /** Planned active viewport tile count, as already passed to the count cap. */
  plannedTiles:number
  /** Fixed/bounded residency ceiling; omit for the balanced inactive allowance. */
  byteLimit?:number
  /** Active viewport keys that must remain resident. */
  protectedKeys?:ReadonlySet<string>
  /** Additional never-evicted keys, such as overview and strip overview tiles. */
  isProtected?:(tile:T)=>boolean
  /** Existing sourceTileRetirement cohort arguments. */
  wider?:ReadonlySet<string>
  zoomReturn?:ReadonlySet<string>
}

export const SOURCE_TILE_RETENTION_MIN_COUNT=32
export const SOURCE_TILE_RETENTION_COUNT_MULTIPLIER=3
/** Fixed bounded history allowance, independent of source document size or
 * caller input. It mirrors the default balanced inactive-surface budget. */
export const SOURCE_TILE_RETENTION_BYTES=PAGE_MEMORY_POLICIES.balanced.inactiveBytes
const EMPTY_TILE_BYTES=new Uint8Array(0)

export function sourceTileRetentionLimit(plannedTiles:number,byteLimit=SOURCE_TILE_RETENTION_BYTES):SourceTileRetentionLimits{
  const planned=Number.isFinite(plannedTiles)&&plannedTiles>0?Math.floor(plannedTiles):0
  return {
    count:Math.max(SOURCE_TILE_RETENTION_MIN_COUNT,planned*SOURCE_TILE_RETENTION_COUNT_MULTIPLIER),
    bytes:Number.isFinite(byteLimit)&&byteLimit>0?byteLimit:Infinity,
  }
}

function residentTile(tile:SourceTileRetentionTile):ResidentTile{
  const width=typeof tile.width==='number'&&Number.isFinite(tile.width)&&tile.width>0?tile.width:0
  const height=typeof tile.height==='number'&&Number.isFinite(tile.height)&&tile.height>0?tile.height:0
  const bytes=tile.bytes&&typeof tile.bytes.byteLength==='number'&&tile.bytes.buffer?tile.bytes:EMPTY_TILE_BYTES
  const linear=tile.linear&&typeof tile.linear.byteLength==='number'&&tile.linear.buffer?tile.linear:undefined
  return {
    bytes,linear,width,height,color:tile.color,
    gpuTile:typeof tile.gpuTile==='number'&&Number.isFinite(tile.gpuTile)?tile.gpuTile:undefined,
    bitmap:tile.bitmap,
  }
}

/** Plan the victim list for the existing count cap plus a bounded residency
 * byte ceiling. Retirement order is exactly sourceTileRetirement; protected
 * active viewport, overview and strip overview keys are never included.
 * Shared buffers, GPU handles and bitmaps count once. Missing or zero tile
 * measurements contribute zero bytes, so the count cap remains the safe
 * fallback when residency cannot be determined. Invalid byte limits likewise
 * disable only the byte dimension instead of evicting the whole cache. */
export function sourceTileRetentionPlan<T extends SourceTileRetentionTile>(
  tiles:Iterable<T>,completed:Iterable<ReadonlySet<string>>,preferLast:boolean,
  options:SourceTileRetentionOptions<T>):T[]{
  const all=[...tiles],limits=sourceTileRetentionLimit(options.plannedTiles,options.byteLimit)
  const references=new Map<T,number>(),residents=new Map<T,ResidentTile>(),ledger=new TileResidencyLedger([])
  for(const tile of all){
    const count=(references.get(tile)??0)+1
    references.set(tile,count)
    if(count>1)continue
    const resident=residentTile(tile)
    residents.set(tile,resident)
    ledger.add(resident)
  }
  if(all.length<=limits.count&&ledger.bytes<=limits.bytes)return []
  const victims:T[]=[]
  let count=all.length
  for(const tile of sourceTileRetirement(all,completed,preferLast,options.wider,options.zoomReturn)){
    if(count<=limits.count&&ledger.bytes<=limits.bytes)break
    if(options.protectedKeys?.has(tile.key)||options.isProtected?.(tile))continue
    const refs=references.get(tile)??0
    if(refs<=0)continue
    references.set(tile,refs-1)
    if(refs===1){
      const resident=residents.get(tile)
      if(resident){ledger.remove(resident);residents.delete(tile)}
    }
    count--
    victims.push(tile)
  }
  return victims
}

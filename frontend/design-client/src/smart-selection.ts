import type {Bounds,DesignDocument,Matrix,Point} from './model'
import { repeatAfterLocalTransform, type RepeatTransform } from './repeat-transforms'
import { resourceLimits } from './resource-budget'
import {allParents,scene,unionBounds,multiply,inverse,worldMatrix,translate,type SceneEntry} from './geometry'
import {createProtectedNodeScope,isProtectedPage,protectedNodeReason} from './protected-node'
export type SmartTrack={ids:string[];bounds:Bounds}
export type SmartSelection={ids:string[];boxes:Record<string,Bounds>;x:SmartTrack[];y:SmartTrack[];gapX:number;gapY:number;unevenAxis?:'x'|'y';gapsX?:number[];gapsY?:number[];allowUnevenLine?:boolean}
function tracks(ids:string[],boxes:Record<string,Bounds>,axis:'x'|'y'):SmartTrack[]{
  const length=axis==='x'?'width':'height',sorted=[...ids].sort((a,b)=>boxes[a][axis]-boxes[b][axis]),groups:SmartTrack[]=[]
  let end=-Infinity
  for(const id of sorted){const b=boxes[id]
    if(b[axis]<end-0.01){const group=groups.at(-1)!;group.ids.push(id);group.bounds=unionBounds(group.ids.map(id=>boxes[id]));end=Math.min(end,b[axis]+b[length])}
    else {groups.push({ids:[id],bounds:{...b}});end=b[axis]+b[length]}
  }
  return groups
}
function trackGaps(tracks: SmartTrack[], axis: 'x' | 'y'): number[] {
  const length = axis === 'x' ? 'width' : 'height'
  return tracks.slice(1).map((track, index) =>
    track.bounds[axis] - tracks[index].bounds[axis] - tracks[index].bounds[length])
}
function gap(values: readonly number[]): number | null {
  if (!values.length) return 0
  return values.every(value => value >= -0.01 && Math.abs(value - values[0]) <= 0.02) ? values[0] : null
}
/** Validate full rectangular grids and partial last-row grids (e.g. 3+2, 4+3,
 * 2+1) where every non-final row populates all columns and the final row fills
 * a non-empty contiguous prefix starting at column 0, with at most 1 item per cell. */
function isValidGridTracks(x: readonly SmartTrack[], y: readonly SmartTrack[]): boolean {
  if (!x.length || !y.length) return false
  const colOf = new Map<string, number>()
  for (let c = 0; c < x.length; c++) {
    for (const id of x[c].ids) colOf.set(id, c)
  }
  for (let r = 0; r < y.length; r++) {
    const row = y[r]
    const seen = new Set<number>()
    for (const id of row.ids) {
      const c = colOf.get(id)
      if (c === undefined || seen.has(c)) return false
      seen.add(c)
    }
    const expectedCols = r < y.length - 1 ? x.length : row.ids.length
    if (expectedCols < 1 || row.ids.length !== expectedCols) return false
    for (let c = 0; c < expectedCols; c++) {
      if (!seen.has(c)) return false
    }
  }
  return true
}
function alignFraction(start: number, size: number, trackStart: number, trackSize: number, fallback: number): number {
  const slack = trackSize - size
  if (slack <= 0.01) return fallback
  return Math.max(0, Math.min(1, (start - trackStart) / slack))
}
const clusterSlack = 0.01
const spacingSlack = 0.02
/** Connected overlap on one axis, expanding the far edge. This is the same row
 * test Tidy uses. The shrinking frontier in `tracks` splits that chain. */
function expandingClusters(ids: string[], boxes: Record<string, Bounds>, axis: 'x' | 'y'): string[][] {
  const length = axis === 'x' ? 'width' : 'height'
  const sorted = [...ids].sort((a, b) => boxes[a][axis] - boxes[b][axis])
  const groups: { ids: string[]; end: number }[] = []
  for (const id of sorted) {
    const box = boxes[id]
    const end = box[axis] + box[length]
    const group = groups.at(-1)
    if (group && box[axis] < group.end - clusterSlack) {
      group.ids.push(id)
      group.end = Math.max(group.end, end)
    } else groups.push({ ids: [id], end })
  }
  return groups.map(group => group.ids)
}
function centerSpread(ids: string[], boxes: Record<string, Bounds>, axis: 'x' | 'y'): number {
  const length = axis === 'x' ? 'width' : 'height'
  const centers = ids.map(id => boxes[id][axis] + boxes[id][length] / 2)
  const mean = centers.reduce((sum, value) => sum + value, 0) / centers.length
  return centers.reduce((sum, value) => sum + (value - mean) ** 2, 0)
}
/** Horizontal when the selection is one row, vertical when it is one column.
 * A pile that overlaps on both axes follows the longer side, then the wider
 * center spread. A diagonal stays neither. */
function sketchLineAxis(ids: string[], boxes: Record<string, Bounds>): 'x' | 'y' | null {
  const oneRow = expandingClusters(ids, boxes, 'y').length === 1
  const oneColumn = expandingClusters(ids, boxes, 'x').length === 1
  if (oneRow && !oneColumn) return 'x'
  if (oneColumn && !oneRow) return 'y'
  if (!oneRow || !oneColumn) return null
  const spreadX = centerSpread(ids, boxes, 'x')
  const spreadY = centerSpread(ids, boxes, 'y')
  if (spreadX > spreadY + clusterSlack) return 'x'
  if (spreadY > spreadX + clusterSlack) return 'y'
  const bounds = unionBounds(ids.map(id => boxes[id]))
  if (bounds.width > bounds.height + clusterSlack) return 'x'
  if (bounds.height > bounds.width + clusterSlack) return 'y'
  return 'x'
}
function sketchLineSelection(ids: string[], boxes: Record<string, Bounds>): SmartSelection | null {
  const axis = sketchLineAxis(ids, boxes)
  if (!axis) return null
  const cross = axis === 'x' ? 'y' : 'x'
  const sorted = [...ids].sort((a, b) => boxes[a][axis] - boxes[b][axis] || boxes[a][cross] - boxes[b][cross])
  const main = sorted.map(id => ({ ids: [id], bounds: { ...boxes[id] } }))
  const across = { ids: [...ids], bounds: unionBounds(main.map(track => track.bounds)) }
  const gaps = trackGaps(main, axis)
  const even = gaps.every(value => Math.abs(value - gaps[0]) <= spacingSlack) ? gaps[0] : null
  const value = even ?? gaps.reduce((sum, gapValue) => sum + gapValue, 0) / gaps.length
  return {
    ids: [...ids], boxes, x: axis === 'x' ? main : [across], y: axis === 'y' ? main : [across],
    gapX: axis === 'x' ? value : 0, gapY: axis === 'y' ? value : 0,
    ...(axis === 'x' ? { gapsX: gaps } : { gapsY: gaps }),
    ...(even === null ? { unevenAxis: axis } : {}),
    allowUnevenLine: true,
  }
}
/** Geometric inference only. Never changes parentage or treats auto-layout
 * children as freely positioned objects. No retained inference in the file. */
export function smartSelection(doc:DesignDocument,page:string,ids:string[],publishedEntries?:readonly SceneEntry[],
  allowUnevenLine = false):SmartSelection|null{
  if(isProtectedPage(doc,page))return null
  if(ids.length<2||ids.length>resourceLimits().maxSmartSelectionLayers)return null
  const selected = new Set(ids)
  const entries = (publishedEntries ?? scene(doc,page)).filter(entry => selected.has(entry.id))
  const protectedScope = createProtectedNodeScope(doc)
  if (entries.length !== ids.length || entries.some(entry => {
    const node = doc.nodes[entry.id], parent = doc.nodes[entry.parent]
    return entry.locked || entry.ancestors.some(id => selected.has(id)) || node.instanceOrigin ||
      protectedNodeReason(doc, entry.id, protectedScope) !== null ||
      (parent?.layout && parent.layout.mode !== 'none' && !node.sizing?.absolute)
  })) return null
  const boxes=Object.fromEntries(entries.map(e=>[e.id,e.bounds]))
  // The Inspector can space a rough row or column before Tidy. Canvas handles
  // still require the even grid below, including its non-negative gap rule.
  if (allowUnevenLine) {
    const line = sketchLineSelection(ids, boxes)
    if (line) return line
  }
  const x=tracks(ids,boxes,'x'),y=tracks(ids,boxes,'y')
  if(!isValidGridTracks(x,y))return null
  const gapsX = trackGaps(x, 'x'), gapsY = trackGaps(y, 'y')
  const gapX = gap(gapsX), gapY = gap(gapsY)
  if (gapX !== null && gapY !== null) return { ids: [...ids], boxes, x, y, gapX, gapY, gapsX, gapsY,
    ...(allowUnevenLine ? { allowUnevenLine: true } : {}) }
  // A single-gap Sketch scrub preserves the rectangular track topology.
  // Retain both axes so the next scrub can change a different row or column.
  if (!allowUnevenLine || gapsX.some(g => g < -0.01) || gapsY.some(g => g < -0.01)) return null
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
  return { ids: [...ids], boxes, x, y, gapX: gapX ?? mean(gapsX), gapY: gapY ?? mean(gapsY),
    unevenAxis: gapX === null ? 'x' : 'y', gapsX, gapsY, allowUnevenLine: true }
}
/**
 * Infer a same-parent row or column around a single selected Sketch layer.
 * Two siblings alone cannot distinguish an evenly spaced run from any pair.
 */
export function smartSelectionForLayer(doc: DesignDocument, page: string, id: string,
  publishedEntries?: readonly SceneEntry[]): SmartSelection | null {
  if (isProtectedPage(doc, page)) return null
  const entries = publishedEntries ?? scene(doc, page)
  const current = entries.find(entry => entry.id === id)
  if (!current || current.locked || doc.nodes[id]?.instanceOrigin) return null
  if (protectedNodeReason(doc, id, createProtectedNodeScope(doc)) !== null) return null
  const layout = doc.nodes[current.parent]?.layout
  const autoLayoutParent = !!layout && layout.mode !== 'none'
  if (autoLayoutParent && !doc.nodes[id]?.sizing?.absolute) return null
  const siblings = entries.filter(entry =>
    entry.parent === current.parent &&
    (!autoLayoutParent || !!doc.nodes[entry.id]?.sizing?.absolute),
  )
  if (siblings.length < 3 || siblings.length > resourceLimits().maxSmartSelectionLayers) return null

  const axisModels: Record<'x' | 'y', Map<string, SmartSelection>> = { x: new Map(), y: new Map() }
  for (const axis of ['x', 'y'] as const) {
    const cross = axis === 'x' ? 'y' : 'x'
    const length = axis === 'x' ? 'width' : 'height'
    const crossLength = axis === 'x' ? 'height' : 'width'
    const box = current.bounds
    const ordered = siblings.filter(({ bounds }) =>
      Math.min(bounds[cross] + bounds[crossLength], box[cross] + box[crossLength]) -
      Math.max(bounds[cross], box[cross]) > 0.01)
      .sort((a, b) => a.bounds[axis] - b.bounds[axis])
    const selected = ordered.findIndex(entry => entry.id === id)
    if (selected < 0) continue
    const gapAt = (index: number) =>
      ordered[index + 1].bounds[axis] - ordered[index].bounds[axis] - ordered[index].bounds[length]
    for (const seed of [selected - 1, selected]) {
      if (seed < 0 || seed + 1 >= ordered.length) continue
      const spacing = gapAt(seed)
      if (spacing < -0.01) continue
      let first = seed
      let last = seed + 1
      const matches = (index: number) => Math.abs(gapAt(index) - spacing) <= 0.02
      while (first > 0 && matches(first - 1)) first--
      while (last + 1 < ordered.length && matches(last)) last++
      if (last - first < 2) continue
      const ids = ordered.slice(first, last + 1).map(entry => entry.id)
      const model = smartSelection(doc, page, ids, entries)
      if (model && model[cross].length === 1 && model[axis].length === ids.length)
        axisModels[axis].set(ids.join('\n'), { ...model, allowUnevenLine: true })
    }
  }
  const rows = [...axisModels.x.values()]
  const cols = [...axisModels.y.values()]
  const gridCandidates: SmartSelection[] = []
  for (const row of rows) {
    for (const col of cols) {
      const cells = new Set<string>()
      let complete = true
      for (const cId of row.ids) {
        const cb = row.boxes[cId]
        for (const rId of col.ids) {
          const rb = col.boxes[rId]
          const match = siblings.find(entry =>
            !entry.locked &&
            !doc.nodes[entry.id]?.instanceOrigin &&
            Math.min(entry.bounds.x + entry.bounds.width, cb.x + cb.width) - Math.max(entry.bounds.x, cb.x) > 0.01 &&
            Math.min(entry.bounds.y + entry.bounds.height, rb.y + rb.height) - Math.max(entry.bounds.y, rb.y) > 0.01,
          )
          if (!match) { complete = false; break }
          cells.add(match.id)
        }
        if (!complete) break
      }
      if (complete && cells.size === row.ids.length * col.ids.length) {
        const grid = smartSelection(doc, page, [...cells], entries)
        if (grid && grid.x.length === row.ids.length && grid.y.length === col.ids.length) {
          gridCandidates.push({ ...grid, allowUnevenLine: true })
        }
      }
    }
  }
  if (gridCandidates.length) {
    gridCandidates.sort((a, b) => b.ids.length - a.ids.length)
    return gridCandidates[0]
  }
  const ranked = [
    ...rows.map(model => ({ axis: 'x' as const, model })),
    ...cols.map(model => ({ axis: 'y' as const, model })),
  ].sort((a, b) => b.model.ids.length - a.model.ids.length || (a.axis === b.axis ? 0 : a.axis === 'x' ? -1 : 1))
  const [best, other] = ranked
  if (!best) return null
  if (other && best.model.ids.length === other.model.ids.length && best.axis === other.axis) return null
  return best.model
}

function patchesFor(doc:DesignDocument,positions:Record<string,Point>):Record<string,{transform:Matrix;repeat?:RepeatTransform}>{
  const parents=allParents(doc),out:Record<string,{transform:Matrix;repeat?:RepeatTransform}>={}
  for(const [id,p] of Object.entries(positions)){
    const parent=parents.get(id),basis=parent&&doc.nodes[parent]?worldMatrix(doc,parent,parents):[1,0,0,1,0,0] as Matrix
    const transform=multiply(inverse(basis),multiply(translate(p.x,p.y),worldMatrix(doc,id,parents)))
    const node=doc.nodes[id]
    out[id]=node?.repeat?{transform,repeat:repeatAfterLocalTransform(node.transform,transform,node.repeat)}:{transform}
  }
  return out
}
export function smartSpacing(doc:DesignDocument,model:SmartSelection,axis:'x'|'y',value:number,index?:number){
  if(!Number.isFinite(value)||Math.abs(value)>1e6)throw Error('间距数值无效')
  const positions: Record<string,Point> = {}
  const length = axis === 'x' ? 'width' : 'height'
  const gaps = axis === 'x' ? model.gapsX : model.gapsY
  const original = axis === 'x' ? model.gapX : model.gapY
  let cursor = model[axis][0].bounds[axis]
  const perGap = index !== undefined && model.allowUnevenLine === true
  for (const [at, { bounds, ids }] of model[axis].entries()) {
    const delta = cursor - bounds[axis]
    for (const id of ids) positions[id] = axis === 'x' ? { x: delta, y: 0 } : { x: 0, y: delta }
    // Figma spacing handles redistribute every gap evenly; only lines that
    // explicitly allow uneven spacing keep a single-gap drag.
    const currentGap = gaps?.[at] ?? original
    cursor += bounds[length] + (perGap ? (at === index ? value : currentGap) : value)
  }
  return patchesFor(doc,positions)
}
export function smartReorder(doc:DesignDocument,model:SmartSelection,marked:string[],target:string,swap=false){
  const axis=model.y.length===1?'x':model.x.length===1?'y':null,positions:Record<string,Point>={}
  if(!marked.length||!model.ids.includes(target)||marked.includes(target))return patchesFor(doc,positions)
  if(axis){
    const order=model[axis].map(t=>t.ids[0]),moving=order.filter(id=>marked.includes(id)),rest=order.filter(id=>!marked.includes(id)),at=rest.indexOf(target)
    if(at<0)return {}
    if(swap&&moving.length===1){const i=order.indexOf(moving[0]),j=order.indexOf(target);[order[i],order[j]]=[order[j],order[i]]}
    else {const after=order.indexOf(moving[0])<order.indexOf(target);rest.splice(at+(after?1:0),0,...moving);order.splice(0,order.length,...rest)}
    let cursor=model[axis][0].bounds[axis];const length=axis==='x'?'width':'height',defaultGap=axis==='x'?model.gapX:model.gapY,gaps=axis==='x'?model.gapsX:model.gapsY
    order.forEach((id,slot)=>{positions[id]=axis==='x'?{x:cursor-model.boxes[id].x,y:0}:{x:0,y:cursor-model.boxes[id].y};cursor+=model.boxes[id][length]+(gaps?.[slot]??defaultGap)})
  }else{
    // The grid reflows as row-major slots. Command drag swaps exactly two slots.
    const rows=model.y.map(row=>[...row.ids].sort((a,b)=>model.boxes[a].x-model.boxes[b].x))
    const order=rows.flat()
    const moving=order.filter(id=>marked.includes(id))
    const rest=order.filter(id=>!marked.includes(id))
    const at=rest.indexOf(target)
    if(!moving.length||at<0)return {}
    if(swap&&moving.length===1){const from=order.indexOf(moving[0]),to=order.indexOf(target);[order[from],order[to]]=[order[to],order[from]]}
    else {const after=order.indexOf(moving[0])<order.indexOf(target);rest.splice(at+(after?1:0),0,...moving);order.splice(0,order.length,...rest)}
    // Recompute column and row sizes from the reordered cells. Reusing old
    // slot sizes let a tall cell moved into a short row overlap its neighbours.
    const count=Math.max(...rows.map(row=>row.length))
    const gap=model.gapX,rowGap=model.gapY
    const left=model.x[0]?.bounds.x??0
    const top=model.y[0]?.bounds.y??Math.min(...model.ids.map(cell=>model.boxes[cell].y))
    const colBoundsById=new Map<string,Bounds>()
    for(const track of model.x)for(const id of track.ids)colBoundsById.set(id,track.bounds)
    const rowBoundsById=new Map<string,Bounds>()
    for(const track of model.y)for(const id of track.ids)rowBoundsById.set(id,track.bounds)
    let offset=0
    const chunks=rows.map(row=>{const chunk=order.slice(offset,offset+row.length);offset+=row.length;return chunk})
    // Widths follow the reordered cells, so a wide layer moved into a narrow
    // column gets a column wide enough to contain it.
    const widths=Array.from({length:count},(_,column)=>Math.max(0,...chunks.map(row=>row[column]?model.boxes[row[column]].width:0)))
    let rowTop=top
    chunks.forEach((row,rowIndex)=>{
      const rowHeight=row.length?Math.max(0,...row.map(cell=>model.boxes[cell].height)):0
      let cursor=left
      row.forEach((cell,column)=>{
        const box=model.boxes[cell]
        const origCol=colBoundsById.get(cell)
        const origRow=rowBoundsById.get(cell)
        const alignX=origCol?alignFraction(box.x,box.width,origCol.x,origCol.width,0):0
        const alignY=origRow?alignFraction(box.y,box.height,origRow.y,origRow.height,0.5):0.5
        positions[cell]={
          x:cursor+(widths[column]-box.width)*alignX-box.x,
          y:rowTop+(rowHeight-box.height)*alignY-box.y,
        }
        cursor+=widths[column]+(model.gapsX?.[column]??gap)
      })
      rowTop+=rowHeight+(model.gapsY?.[rowIndex]??rowGap)
    })
  }
  return patchesFor(doc,positions)
}

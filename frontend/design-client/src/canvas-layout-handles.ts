import {defaultSizing,LAYOUT_GAP_LIMIT,type AutoLayout,type Bounds,type DesignDocument,type DesignNode,type GridTrack,type Point,type Sizing} from './model'
import {apply,boxPoints,bounds,inverse,worldMatrix} from './geometry'
import {sketchReservesSpace} from './sketch-container-sizing'
import {layoutGridProjectionJson} from './grid-overlay'
import {clampGridChildrenToTrackCount} from './layout-properties'
export {clampGridChildrenToTrackCount}
export type LayoutBand={x:number;y:number;width:number;height:number}
export type LayoutHandle={key:string;point:Point;axis:'x'|'y';padding?:number;property?:'gap'|'lineGap';sign:number;value:number;band:LayoutBand;pair?:readonly [string,string]}
export type GridCellRect={col:number;row:number;x:number;y:number;width:number;height:number;occupied:boolean}
export type GridTrackDivider={axis:'col'|'row';index:number;position:number;start:number;end:number}
export type GridOverlay={
  columns:number
  rows:number
  colPositions:number[]
  colSizes:number[]
  rowPositions:number[]
  rowSizes:number[]
  cells:GridCellRect[]
  columnDividers:GridTrackDivider[]
  rowDividers:GridTrackDivider[]
  innerWidth:number
  innerHeight:number
}
export type GridCellSnapResult={
  columnStart:number
  rowStart:number
  cell:GridCellRect
  empty:boolean
}
function clampTrackSize(track:GridTrack,size:number):number{
  let result=Number.isFinite(size)?size:0
  if(track.min!==undefined&&Number.isFinite(track.min))result=Math.max(track.min,result)
  if(track.max!==undefined&&Number.isFinite(track.max))result=Math.min(track.max,result)
  return result
}
const MAX_GRID_COLS=64
const MAX_GRID_ROWS=256
function resolveTrackSizes(tracks:readonly GridTrack[]|undefined,count:number,innerSize:number,gap:number):number[]{
  const n=Math.max(1,Math.min(MAX_GRID_ROWS,Number.isFinite(count)?Math.floor(count):1))
  const list:GridTrack[]=Array.from({length:n},(_,i)=>tracks?.[i]??{mode:'flex',value:1})
  const safeGap=Number.isFinite(gap)?Math.max(0,gap):0
  const safeInner=Number.isFinite(innerSize)?innerSize:0
  const totalGap=Math.max(0,n-1)*safeGap
  const avail=Math.max(0,safeInner-totalGap)
  const sizes=new Array<number>(n).fill(0)
  const flexIndices:number[]=[]
  let nonFlexSum=0
  for(let i=0;i<n;i++){
    const t=list[i]
    if(t.mode==='fixed'){
      const v=clampTrackSize(t,Math.max(0,Number.isFinite(t.value)?t.value:0))
      sizes[i]=v
      nonFlexSum+=v
    }else{
      flexIndices.push(i)
    }
  }
  const flexWeight=(t:GridTrack)=>t.mode==='flex'?(Number.isFinite(t.value)?Math.max(0.01,t.value):1):1
  let remaining=avail-nonFlexSum
  let active=[...flexIndices]
  while(active.length>0){
    const weightSum=active.reduce((sum,i)=>sum+flexWeight(list[i]),0)
    if(weightSum<=0)break
    const unit=Math.max(0,remaining)/weightSum
    let violation=0
    let anyViolated=false
    for(const i of active){
      const t=list[i]
      const w=flexWeight(t)
      const candidate=unit*w
      const clamped=clampTrackSize(t,candidate)
      if(Math.abs(clamped-candidate)>1e-9){
        violation+=clamped-candidate
        anyViolated=true
      }
    }
    if(!anyViolated){
      for(const i of active){
        const t=list[i]
        const w=flexWeight(t)
        sizes[i]=clampTrackSize(t,unit*w)
      }
      break
    }
    const freezeMin=violation>0
    const nextActive:number[]=[]
    let froze=false
    for(const i of active){
      const t=list[i]
      const w=flexWeight(t)
      const candidate=unit*w
      const clamped=clampTrackSize(t,candidate)
      const shouldFreeze=freezeMin?(clamped>candidate+1e-9):(clamped<candidate-1e-9)
      if(shouldFreeze){
        sizes[i]=clamped
        remaining-=clamped
        froze=true
      }else{
        nextActive.push(i)
      }
    }
    if(!froze){
      for(const i of active){
        const t=list[i]
        const w=flexWeight(t)
        sizes[i]=clampTrackSize(t,unit*w)
      }
      break
    }
    active=nextActive
  }
  return sizes.map(s=>Math.max(1,Number.isFinite(s)?s:1))
}
export function computeGridOccupancy(
  doc:DesignDocument,
  id:string,
  excludeChildId?:string,
):{occupied:boolean[][];rows:number;cols:number}{
  const n=doc.nodes[id],l=n?.layout
  if(!n||!l||l.mode!=='grid')return {occupied:[],rows:0,cols:0}
  const cols=Math.max(1,Math.min(MAX_GRID_COLS,Number.isFinite(l.columns)?Math.floor(l.columns):1))
  const visibleChildren=n.children
    .filter(cid=>cid!==excludeChildId)
    .map(cid=>doc.nodes[cid])
    .filter(c=>c&&c.visible&&!c.sizing?.absolute&&!(c.mask&&c.maskType!=='shape'))
  const reverses=l.stackingOrder==='first-on-top'||(l.stackingOrder===undefined&&l.reverseFlow===true)
  const ordered=reverses?[...visibleChildren].reverse():visibleChildren
  const occupied:boolean[][]=[]
  const ensureRows=(need:number)=>{
    const capped=Math.min(MAX_GRID_ROWS,Math.max(0,Number.isFinite(need)?Math.floor(need):0))
    while(occupied.length<capped)occupied.push(new Array<boolean>(cols).fill(false))
  }
  const mark=(row:number,col:number,rowSpan:number,colSpan:number)=>{
    if(row<0||row>=MAX_GRID_ROWS)return
    const rowEnd=Math.min(MAX_GRID_ROWS,row+rowSpan)
    ensureRows(rowEnd)
    for(let r=row;r<rowEnd;r++){
      for(let c=col;c<Math.min(cols,col+colSpan);c++)occupied[r][c]=true
    }
  }
  const isFree=(row:number,col:number,rowSpan:number,colSpan:number)=>{
    if(row<0||row>=MAX_GRID_ROWS||row+rowSpan>MAX_GRID_ROWS||col<0||col+colSpan>cols)return false
    ensureRows(row+rowSpan)
    for(let r=row;r<row+rowSpan;r++){
      for(let c=col;c<col+colSpan;c++){
        if(occupied[r][c])return false
      }
    }
    return true
  }
  const safeSpan=(raw:number|undefined,limit:number)=>Math.max(1,Math.min(limit,typeof raw==='number'&&Number.isFinite(raw)?Math.floor(raw):1))
  const safeStart=(raw:number,limit:number)=>Math.max(0,Math.min(limit,(Number.isFinite(raw)?Math.floor(raw):1)-1))
  // Exact 3-pass CSS Grid placement matching Rust grid_solver.rs (#4946).
  // Pass 1: definite row + column placement.
  for(const child of ordered){
    const s=child.sizing
    if(s?.columnStart===undefined||s?.rowStart===undefined)continue
    const span=safeSpan(s.columnSpan,cols)
    const rowSpan=safeSpan(s.rowSpan,MAX_GRID_ROWS)
    const c=safeStart(s.columnStart,cols-span)
    const r=safeStart(s.rowStart,MAX_GRID_ROWS-1)
    mark(r,c,rowSpan,span)
  }
  // Pass 2: definite row only — never drop when target row is full; spill to next free row.
  for(const child of ordered){
    const s=child.sizing
    if(s?.columnStart!==undefined||s?.rowStart===undefined)continue
    const span=safeSpan(s.columnSpan,cols)
    const rowSpan=safeSpan(s.rowSpan,MAX_GRID_ROWS)
    let r=safeStart(s.rowStart,MAX_GRID_ROWS-1)
    let placed=false
    for(let guard=0;guard<MAX_GRID_ROWS&&r<MAX_GRID_ROWS&&!placed;guard++){
      for(let c=0;c+span<=cols;c++){
        if(isFree(r,c,rowSpan,span)){mark(r,c,rowSpan,span);placed=true;break}
      }
      if(!placed)r++
    }
  }
  // Pass 3: definite column only and auto-placed items in document order.
  let cursor=0
  for(const child of ordered){
    const s=child.sizing
    if(s?.rowStart!==undefined)continue
    const span=safeSpan(s?.columnSpan,cols)
    const rowSpan=safeSpan(s?.rowSpan,MAX_GRID_ROWS)
    if(s?.columnStart!==undefined){
      const c=safeStart(s.columnStart,cols-span)
      let r=Math.floor(cursor/cols)+(cursor%cols>c?1:0)
      while(!isFree(r,c,rowSpan,span)&&r<MAX_GRID_ROWS)r++
      if(r<MAX_GRID_ROWS){
        mark(r,c,rowSpan,span)
        cursor=r*cols+c+span
      }
      continue
    }
    let guard=0
    while(guard++<4096){
      const r=Math.floor(cursor/cols),c=cursor%cols
      if(r>=MAX_GRID_ROWS)break
      if(isFree(r,c,rowSpan,span)){
        mark(r,c,rowSpan,span)
        cursor+=span
        break
      }
      cursor++
    }
  }
  const rows=Math.min(MAX_GRID_ROWS,Math.max(1,Math.min(MAX_GRID_COLS,l.gridRows?.length??0),occupied.length,Math.ceil(Math.max(1,visibleChildren.length)/cols)))
  ensureRows(rows)
  return {occupied,rows,cols}
}
function kernelGridTracks(doc:DesignDocument,id:string,excludeChildId?:string):{colPositions:number[];colSizes:number[];rowPositions:number[];rowSizes:number[]}|null{
  const n=doc.nodes[id],l=n?.layout
  if(!n||!l||l.mode!=='grid'||!n.children.length)return null
  const childIds=excludeChildId?n.children.filter(cid=>cid!==excludeChildId):n.children
  if(!childIds.length)return null
  try{
    const box=(node:DesignNode)=>({
      id:node.id,kind:node.kind,visible:node.visible,width:node.width,height:node.height,
      transform:node.transform,sizing:node.sizing,
      ...(node.layout&&{layout:node.layout}),
      ...(node.textStyle&&{textStyle:node.textStyle,text:node.textStyle.direction==='auto'?node.text.slice(0,256):''}),
    })
    const nodes=Object.fromEntries(childIds.flatMap(cid=>{const c=doc.nodes[cid];return c?[[cid,box(c)]]:[]}))
    const source={...nodes,[id]:{...box(n),layout:l,children:childIds}}
    const plan=JSON.parse(layoutGridProjectionJson(JSON.stringify(source),id)) as {cols:{start:number;end:number}[];rows:{start:number;end:number}[];padding:number[]}
    if(!plan?.cols?.length||!plan?.rows?.length)return null
    const padLeft=plan.padding?.[3]??l.padding[3],padTop=plan.padding?.[0]??l.padding[0]
    return {
      colPositions:plan.cols.map(c=>padLeft+c.start),
      colSizes:plan.cols.map(c=>Math.max(1,c.end-c.start)),
      rowPositions:plan.rows.map(r=>padTop+r.start),
      rowSizes:plan.rows.map(r=>Math.max(1,r.end-r.start)),
    }
  }catch{return null}
}
export function gridLayoutOverlay(doc:DesignDocument,id:string,options?:{excludeChildId?:string}):GridOverlay|null{
  const n=doc.nodes[id],l=n?.layout
  if(!n||!l||l.mode!=='grid')return null
  const [padTop,padRight,padBottom,padLeft]=l.padding
  const {occupied,rows:occRows,cols:occCols}=computeGridOccupancy(doc,id,options?.excludeChildId)
  const innerWidth=Math.max(1,n.width-padLeft-padRight)
  const innerHeight=Math.max(1,n.height-padTop-padBottom)
  const solved=kernelGridTracks(doc,id,options?.excludeChildId)
  let cols=occCols,rows=occRows
  let colSizes:number[],rowSizes:number[],colPositions:number[],rowPositions:number[]
  if(solved&&solved.colSizes.length===occCols&&solved.rowSizes.length>=occRows){
    rows=solved.rowSizes.length
    colSizes=solved.colSizes;colPositions=solved.colPositions
    rowSizes=solved.rowSizes;rowPositions=solved.rowPositions
  }else{
    colSizes=resolveTrackSizes(l.gridColumns,cols,innerWidth,l.gap)
    rowSizes=resolveTrackSizes(l.gridRows,rows,innerHeight,l.lineGap)
    colPositions=[]
    let cx=padLeft
    for(let i=0;i<cols;i++){colPositions.push(cx);cx+=colSizes[i]+l.gap}
    rowPositions=[]
    let ry=padTop
    for(let j=0;j<rows;j++){rowPositions.push(ry);ry+=rowSizes[j]+l.lineGap}
  }
  const cells:GridCellRect[]=[]
  for(let r=0;r<rows;r++){
    for(let c=0;c<cols;c++){
      cells.push({
        col:c,
        row:r,
        x:colPositions[c],
        y:rowPositions[r],
        width:colSizes[c],
        height:rowSizes[r],
        occupied:Boolean(occupied[r]?.[c]),
      })
    }
  }
  const columnDividers:GridTrackDivider[]=[]
  for(let c=0;c<cols-1;c++){
    columnDividers.push({axis:'col',index:c,position:colPositions[c]+colSizes[c]+l.gap/2,start:padTop,end:Math.max(padTop+1,n.height-padBottom)})
  }
  const rowDividers:GridTrackDivider[]=[]
  for(let r=0;r<rows-1;r++){
    rowDividers.push({axis:'row',index:r,position:rowPositions[r]+rowSizes[r]+l.lineGap/2,start:padLeft,end:Math.max(padLeft+1,n.width-padRight)})
  }
  return {columns:cols,rows,colPositions,colSizes,rowPositions,rowSizes,cells,columnDividers,rowDividers,innerWidth,innerHeight}
}
export function emptyGridCells(doc:DesignDocument,id:string,excludeChildId?:string):GridCellRect[]{
  const overlay=gridLayoutOverlay(doc,id,{excludeChildId})
  return overlay?overlay.cells.filter(cell=>!cell.occupied):[]
}
/** Snap a world-space drag point onto a CSS Grid container's 1-based `(columnStart, rowStart)` cell. */
export function snapPointToGridCell(
  doc:DesignDocument,
  gridId:string,
  worldPoint:Point,
  options?:{excludeChildId?:string;columnSpan?:number;rowSpan?:number},
):GridCellSnapResult|null{
  if(!Number.isFinite(worldPoint.x)||!Number.isFinite(worldPoint.y))return null
  const grid=doc.nodes[gridId]
  if(!grid||grid.layout?.mode!=='grid')return null
  const matrix=worldMatrix(doc,gridId)
  const det=matrix[0]*matrix[3]-matrix[1]*matrix[2]
  if(!Number.isFinite(det)||Math.abs(det)<1e-9)return null
  const local=apply(inverse(matrix),worldPoint)
  if(!Number.isFinite(local.x)||!Number.isFinite(local.y)||local.x<0||local.y<0||local.x>grid.width||local.y>grid.height)return null
  const overlay=gridLayoutOverlay(doc,gridId,{excludeChildId:options?.excludeChildId})
  if(!overlay||!overlay.cells.length)return null
  const rawColSpan=options?.columnSpan!==undefined&&Number.isFinite(options.columnSpan)?Math.floor(options.columnSpan):1
  const rawRowSpan=options?.rowSpan!==undefined&&Number.isFinite(options.rowSpan)?Math.floor(options.rowSpan):1
  const colSpan=Math.max(1,Math.min(overlay.columns,rawColSpan))
  const rowSpan=Math.max(1,Math.min(overlay.rows,rawRowSpan))
  let bestCol=0
  let bestColDist=Infinity
  for(let c=0;c<overlay.columns;c++){
    const start=overlay.colPositions[c],end=start+overlay.colSizes[c]
    const dist=local.x<start?start-local.x:local.x>end?local.x-end:0
    if(dist<bestColDist){bestColDist=dist;bestCol=c}
  }
  let bestRow=0
  let bestRowDist=Infinity
  for(let r=0;r<overlay.rows;r++){
    const start=overlay.rowPositions[r],end=start+overlay.rowSizes[r]
    const dist=local.y<start?start-local.y:local.y>end?local.y-end:0
    if(dist<bestRowDist){bestRowDist=dist;bestRow=r}
  }
  const clampedCol=Math.max(0,Math.min(overlay.columns-colSpan,bestCol))
  const clampedRow=Math.max(0,Math.min(overlay.rows-rowSpan,bestRow))
  const cell=overlay.cells[clampedRow*overlay.columns+clampedCol]
  if(!cell)return null
  let empty=true
  for(let r=clampedRow;r<clampedRow+rowSpan;r++){
    for(let c=clampedCol;c<clampedCol+colSpan;c++){
      if(overlay.cells[r*overlay.columns+c]?.occupied){empty=false;break}
    }
    if(!empty)break
  }
  return {columnStart:clampedCol+1,rowStart:clampedRow+1,cell,empty}
}
export function formatGridTrackReadout(track:GridTrack|undefined,px:number):string{
  const roundedPx=Math.round(px)
  if(!track||track.mode==='fixed')return `${roundedPx}px`
  if(track.mode==='flex')return `${Number(track.value.toFixed(2))}fr (${roundedPx}px)`
  return `hug (${roundedPx}px)`
}
export function resizeGridTrack(
  layout:AutoLayout,
  axis:'col'|'row',
  index:number,
  deltaPx:number,
  trackSizes:readonly number[],
  options?:{preserveFr?:boolean;stepPx?:number},
):AutoLayout{
  if(!Number.isFinite(deltaPx)||!Number.isInteger(index))return {...layout}
  const count=axis==='col'?Math.max(1,layout.columns):Math.max(1,trackSizes.length)
  if(index<0||index>=count)return {...layout}
  const explicitTracks=axis==='col'?layout.gridColumns:layout.gridRows
  const next={...layout}
  const implicitIsFlex=axis==='col'||layout.fillRows===true
  const current:GridTrack[]=Array.from({length:count},(_,i)=>{
    const source=explicitTracks?.[i]
    if(source)return {...source}
    if(options?.preserveFr!==false&&implicitIsFlex)return {mode:'flex',value:1}
    const rawSize=trackSizes[i]
    return {mode:'fixed',value:Math.max(16,Math.round(Number.isFinite(rawSize)?rawSize:100))}
  })
  const minTrackPx=(t:GridTrack)=>Math.max(16,t.min!==undefined&&Number.isFinite(t.min)?t.min:16)
  const maxTrackPx=(t:GridTrack)=>t.max!==undefined&&Number.isFinite(t.max)?Math.max(16,t.max):1e5
  const step=options?.stepPx&&Number.isFinite(options.stepPx)&&options.stepPx>0?options.stepPx:1
  const snap=(v:number)=>Math.round(v/step)*step
  const hasAdjacent=index+1<count
  const t0=current[index]
  const t1=hasAdjacent?current[index+1]:undefined
  const raw0=trackSizes[index]
  const raw1=hasAdjacent?trackSizes[index+1]:0
  const s0=Number.isFinite(raw0)&&raw0>0?raw0:100
  const s1=hasAdjacent?(Number.isFinite(raw1)&&raw1>0?raw1:100):0

  if(options?.preserveFr!==false&&hasAdjacent&&t0.mode==='flex'&&t1?.mode==='flex'){
    const totalPx=Math.max(32,s0+s1)
    const min0=minTrackPx(t0),min1=minTrackPx(t1)
    const max0=Math.min(maxTrackPx(t0),totalPx-min1)
    const hi0=Math.max(min0,max0)
    const lo0=Math.min(hi0,Math.max(min0,totalPx-maxTrackPx(t1)))
    const next0Px=Math.max(lo0,Math.min(hi0,s0+deltaPx))
    const next1Px=Math.max(min1,Math.min(maxTrackPx(t1),totalPx-next0Px))
    const v0=Number.isFinite(t0.value)&&t0.value>0?t0.value:1
    const v1=Number.isFinite(t1.value)&&t1.value>0?t1.value:1
    const totalFr=v0+v1
    const denom=Math.max(1,next0Px+next1Px)
    const fr0=Math.max(0.01,Math.round(totalFr*(next0Px/denom)*100)/100)
    const fr1=Math.max(0.01,Math.round((totalFr-fr0)*100)/100)
    current[index]={...t0,mode:'flex',value:fr0}
    current[index+1]={...t1,mode:'flex',value:fr1}
  }else if(hasAdjacent&&current[index].mode==='fixed'&&current[index+1].mode==='fixed'){
    const totalPx=Math.max(32,s0+s1)
    const min0=minTrackPx(current[index]),min1=minTrackPx(current[index+1])
    const max0=Math.min(maxTrackPx(current[index]),totalPx-min1)
    const hi0=Math.max(min0,max0)
    const lo0=Math.min(hi0,Math.max(min0,totalPx-maxTrackPx(current[index+1])))
    const next0=Math.max(lo0,Math.min(hi0,snap(s0+deltaPx)))
    const next1=Math.max(min1,Math.min(maxTrackPx(current[index+1]),Math.round(totalPx-next0)))
    current[index]={...current[index],mode:'fixed',value:next0}
    current[index+1]={...current[index+1],mode:'fixed',value:next1}
  }else{
    const curMin=minTrackPx(current[index]),curMax=maxTrackPx(current[index])
    const curSize=Math.max(curMin,Math.min(curMax,snap(s0+deltaPx)))
    current[index]={...(current[index].min!==undefined?{min:current[index].min}:{}),...(current[index].max!==undefined?{max:current[index].max}:{}),mode:'fixed',value:curSize}
  }
  if(axis==='col')next.gridColumns=current
  else next.gridRows=current
  return next
}
export function mutateGridTrackCount(
  layout:AutoLayout,
  axis:'col'|'row',
  delta:1|-1,
  currentRows:number,
  doc?:DesignDocument,
  gridId?:string,
):AutoLayout{
  if((delta!==1&&delta!==-1)||!Number.isFinite(currentRows)||!Number.isFinite(layout.columns))return {...layout}
  const next={...layout}
  if(axis==='col'){
    const cols=Math.max(1,Math.min(64,layout.columns+delta))
    next.columns=cols
    if(layout.gridColumns?.length){
      const copy:GridTrack[]=layout.gridColumns.slice(0,cols)
      while(copy.length<cols)copy.push({mode:'flex',value:1})
      next.gridColumns=copy
    }
    if(delta<0&&doc&&gridId){
      clampGridChildrenToTrackCount(doc,gridId,{clampCols:true,clampRows:false,colCount:cols})
    }
  }else{
    const safeRows=Math.max(1,Math.min(64,Math.round(currentRows)))
    const rows=Math.max(1,Math.min(64,safeRows+delta))
    const defaultRow=():GridTrack=>layout.fillRows?{mode:'flex',value:1}:{mode:'hug'}
    const base:GridTrack[]=layout.gridRows?.length?[...layout.gridRows]:Array.from({length:safeRows},defaultRow)
    const copy:GridTrack[]=base.slice(0,rows)
    while(copy.length<rows)copy.push(defaultRow())
    next.gridRows=copy
    if(delta<0&&doc&&gridId){
      clampGridChildrenToTrackCount(doc,gridId,{clampCols:false,clampRows:true,rowCount:rows})
    }
  }
  return next
}
export function updateGridChildSpan(sizing:Sizing|undefined,axis:'col'|'row',delta:1|-1,maxSpan:number):Sizing{
  const base={...defaultSizing(),...sizing}
  const safeDelta=delta===1||delta===-1?delta:0
  const cap=Number.isFinite(maxSpan)?Math.max(1,Math.min(64,Math.floor(maxSpan))):1
  const curCol=Number.isFinite(base.columnSpan)?Math.floor(base.columnSpan):1
  const curRow=Number.isFinite(base.rowSpan)?Math.floor(base.rowSpan):1
  if(axis==='col')base.columnSpan=Math.max(1,Math.min(cap,curCol+safeDelta))
  else base.rowSpan=Math.max(1,Math.min(cap,curRow+safeDelta))
  return base
}
export function setGridChildSpan(sizing:Sizing|undefined,axis:'col'|'row',span:number):Sizing{
  const base={...defaultSizing(),...sizing}
  const cap=Math.max(1,Math.min(64,Math.round(Number.isFinite(span)?span:1)))
  if(axis==='col')base.columnSpan=cap
  else base.rowSpan=cap
  return base
}
function gridTrackCount(layout:AutoLayout,axis:'col'|'row',currentRows:number):number{
  const safeCols=Number.isFinite(layout.columns)?Math.floor(layout.columns):1
  const safeRows=Number.isFinite(currentRows)?Math.floor(currentRows):1
  if(axis==='col')return Math.max(1,Math.min(64,Math.max(safeCols,layout.gridColumns?.length??0)))
  return Math.max(1,Math.min(64,Math.max(safeRows,layout.gridRows?.length??0)))
}
function defaultGridTrack(layout:AutoLayout,axis:'col'|'row'):GridTrack{
  if(axis==='col'||layout.fillRows)return {mode:'flex',value:1}
  return {mode:'hug'}
}
function materializeGridTracks(layout:AutoLayout,axis:'col'|'row',currentRows:number):GridTrack[]{
  const count=gridTrackCount(layout,axis,currentRows)
  const explicit=axis==='col'?layout.gridColumns:layout.gridRows
  return Array.from({length:count},(_,index)=>{
    const track=explicit?.[index]
    return track?{...track}:defaultGridTrack(layout,axis)
  })
}
/** Compact track-pill label: `1fr`, `200px`, or `Auto`. */
export function formatGridTrackPill(track:GridTrack|undefined):string{
  if(!track||track.mode==='hug')return 'Auto'
  const rounded=Number(track.value.toFixed(2))
  return track.mode==='fixed'?`${rounded}px`:`${rounded}fr`
}
export function cycleGridTrack(layout:AutoLayout,axis:'col'|'row',index:number,currentRows:number,trackSizes:readonly number[]=[]):AutoLayout{
  if(!Number.isInteger(index))return {...layout}
  const count=gridTrackCount(layout,axis,currentRows)
  if(index<0||index>=count)return {...layout}
  const tracks=materializeGridTracks(layout,axis,currentRows)
  const current=tracks[index]
  const minLimit=current.min!==undefined&&Number.isFinite(current.min)?current.min:undefined
  const maxLimit=current.max!==undefined&&Number.isFinite(current.max)?current.max:undefined
  const limits={...(minLimit!==undefined?{min:minLimit}:{}),...(maxLimit!==undefined?{max:maxLimit}:{})}
  if(current.mode==='fixed')tracks[index]={mode:'flex',value:1,...limits}
  else if(current.mode==='flex')tracks[index]={mode:'hug',...limits}
  else {
    const measured=trackSizes[index]
    let value=Math.max(16,Math.round(typeof measured==='number'&&Number.isFinite(measured)?measured:100))
    if(maxLimit!==undefined)value=Math.min(value,maxLimit)
    if(minLimit!==undefined)value=Math.max(value,minLimit)
    tracks[index]={mode:'fixed',value,...limits}
  }
  const next={...layout}
  if(axis==='col')next.gridColumns=tracks
  else next.gridRows=tracks
  return next
}
/** Remap a grid child's explicit track start/span when inserting or removing a track at 0-based `index` (#6981). */
export function remapGridChildSizingForTrackEdit(
  sizing:Sizing|undefined,
  axis:'col'|'row',
  op:'insert'|'remove',
  index:number,
  nextTrackCount:number,
):Sizing|undefined{
  if(!sizing||sizing.absolute||!Number.isInteger(index)||!Number.isFinite(nextTrackCount))return undefined
  const safeCount=Math.max(1,Math.min(64,Math.round(nextTrackCount)))
  const slot=index+1
  const startKey=axis==='col'?'columnStart':'rowStart'
  const spanKey=axis==='col'?'columnSpan':'rowSpan'
  const start=sizing[startKey]
  const span=sizing[spanKey]??1
  let nextStart=start
  let nextSpan=span
  if(op==='insert'){
    if(start!==undefined){
      if(start>=slot)nextStart=Math.min(safeCount,start+1)
      nextSpan=Math.max(1,Math.min(span,safeCount-(nextStart??1)+1))
    }
  }else{
    if(start!==undefined){
      let remappedStart=start
      if(start>slot)remappedStart=start-1
      else if(start===slot){
        if(span>1)nextSpan=span-1
        remappedStart=Math.min(start,safeCount)
      }else if(start+span-1>=slot&&span>1){
        nextSpan=span-1
      }
      nextStart=Math.max(1,Math.min(safeCount,remappedStart))
      nextSpan=Math.max(1,Math.min(nextSpan,safeCount-nextStart+1))
    }else if(span>safeCount){
      nextSpan=safeCount
    }
  }
  if(nextStart===start&&nextSpan===span)return undefined
  return {
    ...sizing,
    ...(nextStart!==undefined?{[startKey]:nextStart}:{}),
    [spanKey]:nextSpan,
  }
}
/** Atomically insert/remove one grid track and remap explicit child start/span indices (#6981). */
export function applyGridTrackEdit(
  doc:DesignDocument,
  gridId:string,
  axis:'col'|'row',
  op:'insert'|'remove',
  index:number,
  currentRows:number,
):boolean{
  if(!Number.isInteger(index))return false
  const target=doc.nodes[gridId]
  const layout=target?.layout
  if(!target||!layout||layout.mode!=='grid')return false
  const prevCount=gridTrackCount(layout,axis,currentRows)
  const nextLayout=op==='insert'
    ? insertGridTrack(layout,axis,index,currentRows)
    : removeGridTrack(layout,axis,index,currentRows)
  const nextCount=axis==='col'?nextLayout.columns:(nextLayout.gridRows?.length??prevCount)
  if(nextCount===prevCount)return false
  target.layout=nextLayout
  for(const childId of target.children){
    const child=doc.nodes[childId]
    if(!child)continue
    const nextSizing=remapGridChildSizingForTrackEdit(child.sizing,axis,op,index,nextCount)
    if(nextSizing)child.sizing=nextSizing
  }
  return true
}
/** Insert one default track at `index` (0..count), preserving every other track. */
export function insertGridTrack(layout:AutoLayout,axis:'col'|'row',index:number,currentRows:number):AutoLayout{
  if(!Number.isInteger(index))return {...layout}
  const count=gridTrackCount(layout,axis,currentRows)
  if(count>=64||index<0||index>count)return {...layout}
  const tracks=materializeGridTracks(layout,axis,currentRows)
  tracks.splice(index,0,defaultGridTrack(layout,axis))
  const next={...layout}
  if(axis==='col'){
    next.columns=count+1
    next.gridColumns=tracks
  }else next.gridRows=tracks
  return next
}
/** Remove the track at `index` while keeping the grid at one or more tracks. */
export function removeGridTrack(layout:AutoLayout,axis:'col'|'row',index:number,currentRows:number):AutoLayout{
  if(!Number.isInteger(index))return {...layout}
  const count=gridTrackCount(layout,axis,currentRows)
  if(count<=1||index<0||index>=count)return {...layout}
  const tracks=materializeGridTracks(layout,axis,currentRows)
  tracks.splice(index,1)
  const next={...layout}
  if(axis==='col'){
    next.columns=count-1
    next.gridColumns=tracks
  }else next.gridRows=tracks
  return next
}
export function gridTrackIndexAt(overlay:GridOverlay,axis:'col'|'row',position:number):number{
  const positions=axis==='col'?overlay.colPositions:overlay.rowPositions
  const sizes=axis==='col'?overlay.colSizes:overlay.rowSizes
  let best=0,bestDistance=Infinity
  for(let index=0;index<positions.length;index++){
    const start=positions[index],end=start+(sizes[index]??0)
    const distance=position<start?start-position:position>end?position-end:0
    if(distance<bestDistance){
      best=index
      bestDistance=distance
      if(distance===0)break
    }
  }
  return best
}
export function gridChildSpanForDrag(overlay:GridOverlay,axis:'col'|'row',startIndex:number,position:number):number{
  const count=axis==='col'?overlay.columns:overlay.rows
  const start=Math.max(0,Math.min(count-1,startIndex))
  const target=gridTrackIndexAt(overlay,axis,position)
  return Math.max(1,Math.min(count-start,target-start+1))
}
/** `bounds(boxPoints({x:0,y:0,width,height}).map(p=>apply(transform,p)))`, kept
 * allocation-free with the same point and arithmetic order. */
function transformedBounds(n:DesignNode):Bounds{
  const m=n.transform,w=0+n.width,h=0+n.height
  const p0x=m[0]*0+m[2]*0+m[4],p0y=m[1]*0+m[3]*0+m[5]
  const p1x=m[0]*w+m[2]*0+m[4],p1y=m[1]*w+m[3]*0+m[5]
  const p2x=m[0]*w+m[2]*h+m[4],p2y=m[1]*w+m[3]*h+m[5]
  const p3x=m[0]*0+m[2]*h+m[4],p3y=m[1]*0+m[3]*h+m[5]
  let x=Infinity,y=Infinity,right=-Infinity,bottom=-Infinity
  x=Math.min(x,p0x);y=Math.min(y,p0y);right=Math.max(right,p0x);bottom=Math.max(bottom,p0y)
  x=Math.min(x,p1x);y=Math.min(y,p1y);right=Math.max(right,p1x);bottom=Math.max(bottom,p1y)
  x=Math.min(x,p2x);y=Math.min(y,p2y);right=Math.max(right,p2x);bottom=Math.max(bottom,p2y)
  x=Math.min(x,p3x);y=Math.min(y,p3y);right=Math.max(right,p3x);bottom=Math.max(bottom,p3y)
  return {x,y,width:right-x,height:bottom-y}
}
function gapBand(a:Bounds,b:Bounds,axis:'x'|'y'):LayoutBand{
  const length=axis==='x'?'width':'height',cross=axis==='x'?'y':'x',crossLength=axis==='x'?'height':'width'
  const start=a[axis]+a[length],end=b[axis],crossStart=Math.min(a[cross],b[cross])
  const crossSize=Math.max(0,Math.max(a[cross]+a[crossLength],b[cross]+b[crossLength])-crossStart)
  const main=Math.abs(end-start),origin=Math.min(start,end)
  return axis==='x'?{x:origin,y:crossStart,width:main,height:crossSize}:{x:crossStart,y:origin,width:crossSize,height:main}
}
export function layoutHandles(doc:DesignDocument,id:string):LayoutHandle[]{
  const n=doc.nodes[id],l=n?.layout;if(!n||!l||l.mode==='none')return []
  const [t,r,b,left]=l.padding,handles:LayoutHandle[]=[
    {key:'top',point:{x:n.width/2,y:t},axis:'y',padding:0,sign:1,value:t,band:{x:0,y:0,width:n.width,height:Math.max(0,t)}},
    {key:'right',point:{x:n.width-r,y:n.height/2},axis:'x',padding:1,sign:-1,value:r,band:{x:n.width-Math.max(0,r),y:0,width:Math.max(0,r),height:n.height}},
    {key:'bottom',point:{x:n.width/2,y:n.height-b},axis:'y',padding:2,sign:-1,value:b,band:{x:0,y:n.height-Math.max(0,b),width:n.width,height:Math.max(0,b)}},
    {key:'left',point:{x:left,y:n.height/2},axis:'x',padding:3,sign:1,value:left,band:{x:0,y:0,width:Math.max(0,left),height:n.height}},
  ]
  const children=n.children.map(id=>doc.nodes[id]).filter(c=>c&&(c.visible||sketchReservesSpace(doc,c))&&!c.sizing?.absolute).map(c=>({id:c.id,bounds:transformedBounds(c)}))
  const pairKey=(a:string,b:string)=>a<b?a+'\0'+b:b+'\0'+a
  const seenPairs=new Set<string>()
  const addGapHandle=(axis:'x'|'y',length:'width'|'height',cross:'x'|'y',crossLength:'width'|'height',a:Bounds,b:Bounds,aId:string,bId:string,key:string,property:'gap'|'lineGap')=>{
    const mid=(a[axis]+a[length]+b[axis])/2,across=(Math.max(a[cross],b[cross])+Math.min(a[cross]+a[crossLength],b[cross]+b[crossLength]))/2
    const handle:LayoutHandle={key,axis,point:axis==='x'?{x:mid,y:across}:{x:across,y:mid},property,sign:1,value:property==='gap'?l.gap:l.lineGap,band:gapBand(a,b,axis)}
    Object.defineProperty(handle,'pair',{value:[aId,bId] as const,enumerable:false})
    seenPairs.add(pairKey(aId,bId))
    handles.push(handle)
  }
  // Wrapped Auto Layout with deep negative gap or lineGap can reverse child or
  // line coordinates across rows, so group by flow order matching layout.rs (#7149).
  if(l.mode!=='grid'&&l.wrap&&(l.gap<0||l.lineGap<0)){
    const horizontal=l.mode==='horizontal'
    const mainAxis:'x'|'y'=horizontal?'x':'y',crossAxis:'x'|'y'=horizontal?'y':'x'
    const mainLength:'width'|'height'=horizontal?'width':'height',crossLength:'width'|'height'=horizontal?'height':'width'
    const reverses=l.stackingOrder==='first-on-top'||(l.stackingOrder===undefined&&l.reverseFlow===true)
    const ordered=reverses?[...children].reverse():children
    const autoSpaced=['space-between','space-around','space-evenly'].includes(l.justify)
    const effectiveGap=autoSpaced?0:l.gap
    const padStart=horizontal?left:t,padEnd=horizontal?r:b
    const capacity=Math.max(0,(horizontal?n.width:n.height)-padStart-padEnd)
    const lines:typeof ordered[]=[]
    let lineCursor=0,lineMin=0,lineMax=0
    for(const item of ordered){
      const natural=item.bounds[mainLength]
      const row=lines.at(-1)
      const nextStart=lineCursor+effectiveGap
      const nextMin=Math.min(lineMin,nextStart)
      const nextMax=Math.max(lineMax,nextStart+natural)
      if(row&&row.length>0&&nextMax-nextMin>capacity+1e-6){
        lines.push([item])
        lineCursor=natural;lineMin=0;lineMax=natural
      }else if(!row){
        lines.push([item])
        lineCursor=natural;lineMin=0;lineMax=natural
      }else{
        row.push(item)
        lineCursor=nextStart+natural;lineMin=nextMin;lineMax=nextMax
      }
    }
    let gapIndex=0
    if(!autoSpaced){
      for(const row of lines){
        for(let i=0;i+1<row.length;i++){
          addGapHandle(mainAxis,mainLength,crossAxis,crossLength,row[i].bounds,row[i+1].bounds,row[i].id,row[i+1].id,`${mainAxis}-${gapIndex++}`,'gap')
        }
      }
    }
    let lineGapIndex=0
    for(let rowIndex=0;rowIndex+1<lines.length;rowIndex++){
      const rowA=lines[rowIndex],rowB=lines[rowIndex+1]
      let emittedForPair=false
      for(const itemA of rowA){
        const a=itemA.bounds
        let bestB:typeof itemA|undefined
        for(const itemB of rowB){
          const b=itemB.bounds
          if(Math.min(a[mainAxis]+a[mainLength],b[mainAxis]+b[mainLength])>Math.max(a[mainAxis],b[mainAxis])+.01){
            bestB=itemB;break
          }
        }
        if(!bestB||seenPairs.has(pairKey(itemA.id,bestB.id)))continue
        addGapHandle(crossAxis,crossLength,mainAxis,mainLength,a,bestB.bounds,itemA.id,bestB.id,`${crossAxis}-${lineGapIndex++}`,'lineGap')
        emittedForPair=true
      }
      if(!emittedForPair&&rowA.length>0&&rowB.length>0){
        let bestA=rowA[0],bestB=rowB[0],bestDist=Infinity
        for(const itemA of rowA){
          const ca=itemA.bounds[mainAxis]+itemA.bounds[mainLength]/2
          for(const itemB of rowB){
            const cb=itemB.bounds[mainAxis]+itemB.bounds[mainLength]/2
            const dist=Math.abs(ca-cb)
            if(dist<bestDist){bestDist=dist;bestA=itemA;bestB=itemB}
          }
        }
        if(!seenPairs.has(pairKey(bestA.id,bestB.id))){
          addGapHandle(crossAxis,crossLength,mainAxis,mainLength,bestA.bounds,bestB.bounds,bestA.id,bestB.id,`${crossAxis}-${lineGapIndex++}`,'lineGap')
        }
      }
    }
    return handles
  }
  // Adjacent geometric neighbours cover wrapped rows and grid gutters too.
  for(const axis of ['x','y'] as const){
    const length=axis==='x'?'width':'height',cross=axis==='x'?'y':'x',crossLength=axis==='x'?'height':'width',sorted=[...children].sort((a,b)=>a.bounds[axis]-b.bounds[axis])
    const main=l.mode==='grid'?axis==='x':axis===(l.mode==='horizontal'?'x':'y')
    for(let i=0;i<sorted.length;i++){
      const a=sorted[i].bounds
      let b:Bounds|undefined,bId:string|undefined
      for(let j=i+1;j<sorted.length;j++){
        const c=sorted[j].bounds
        // Negative gaps overlap adjacent children; the next child still starts
        // after the current one instead of waiting past the current end edge.
        if(c[axis]>=a[axis]+.01&&Math.min(a[cross]+a[crossLength],c[cross]+c[crossLength])>Math.max(a[cross],c[cross])+.01){b=c;bId=sorted[j].id;break}
      }
      if(!b||!bId)continue
      if(!main&&!l.wrap&&l.mode!=='grid')continue
      if(main&&['space-between','space-around','space-evenly'].includes(l.justify))continue
      addGapHandle(axis,length,cross,crossLength,a,b,sorted[i].id,bId,`${axis}-${i}`,main?'gap':'lineGap')
    }
    // Deep negative gaps can make adjacent flow children start at the same or
    // decreasing coordinate, which the sorted geometric probe above misses.
    if(l.mode!=='grid'&&!l.wrap&&main&&(main?l.gap:l.lineGap)<0&&!['space-between','space-around','space-evenly'].includes(l.justify)){
      let next=handles.filter(h=>h.axis===axis&&h.padding===undefined).length
      for(let i=0;i+1<children.length;i++){
        const a=children[i],b=children[i+1]
        if(seenPairs.has(pairKey(a.id,b.id)))continue
        const A=a.bounds,B=b.bounds
        if(Math.min(A[cross]+A[crossLength],B[cross]+B[crossLength])<=Math.max(A[cross],B[cross])+.01)continue
        if(Math.max(A[axis],B[axis])>Math.min(A[axis]+A[length],B[axis]+B[length])+.01)continue
        addGapHandle(axis,length,cross,crossLength,A,B,a.id,b.id,`${axis}-${next++}`,'gap')
      }
    }
  }
  return handles
}
export function layoutHandleForPair(doc:DesignDocument,id:string,pair:readonly [string,string],axis:'x'|'y',key:string):LayoutHandle|undefined{
  const n=doc.nodes[id],l=n?.layout;if(!n||!l||l.mode==='none')return undefined
  const a=doc.nodes[pair[0]],b=doc.nodes[pair[1]]
  if(!a||!b||a.sizing?.absolute||b.sizing?.absolute)return undefined
  const A=transformedBounds(a),B=transformedBounds(b)
  const length=axis==='x'?'width':'height',cross=axis==='x'?'y':'x',crossLength=axis==='x'?'height':'width'
  const main=l.mode==='grid'?axis==='x':axis===(l.mode==='horizontal'?'x':'y')
  const mid=(A[axis]+A[length]+B[axis])/2,across=(Math.max(A[cross],B[cross])+Math.min(A[cross]+A[crossLength],B[cross]+B[crossLength]))/2
  const handle:LayoutHandle={key,axis,point:axis==='x'?{x:mid,y:across}:{x:across,y:mid},property:main?'gap':'lineGap',sign:1,value:main?l.gap:l.lineGap,band:gapBand(A,B,axis)}
  Object.defineProperty(handle,'pair',{value:[pair[0],pair[1]] as const,enumerable:false})
  return handle
}
export type LayoutPaddingMode = 'individual' | 'paired' | 'unpaired'
export function adjustLayoutHandle(layout:AutoLayout,h:LayoutHandle,delta:number,{alt,shift,ctrl,gapMin,paddingMode}:{alt:boolean;shift:boolean;ctrl:boolean;gapMin:number;paddingMode?:LayoutPaddingMode}):AutoLayout{
  if(!Number.isFinite(delta)||!Number.isFinite(h.value)||!Number.isFinite(h.sign)||!Number.isFinite(gapMin))return {...layout,padding:[...layout.padding] as AutoLayout['padding']}
  let value=h.value+delta*h.sign
  if(!ctrl)value=Math.round(value/(shift&&!alt?10:1))*(shift&&!alt?10:1)
  value=h.padding===undefined?Math.min(LAYOUT_GAP_LIMIT,Math.max(gapMin,value)):Math.min(LAYOUT_GAP_LIMIT,Math.max(0,value))
  const next={...layout,padding:[...layout.padding] as AutoLayout['padding']}
  if(h.padding!==undefined){
    next.padding[h.padding]=value
    if(paddingMode==='paired')next.padding=[value,value,value,value]
    else if(paddingMode==='unpaired')next.padding[(h.padding+2)%4]=value
    else if(paddingMode===undefined){
      if(alt)next.padding[(h.padding+2)%4]=value
      if(alt&&shift)next.padding=[value,value,value,value]
    }
  }else if(h.property)next[h.property]=value
  return next
}

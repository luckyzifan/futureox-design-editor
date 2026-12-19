import {defaultSizing,LAYOUT_GAP_LIMIT,type AutoLayout,type Bounds,type DesignDocument,type GridTrack,type DesignNode,type Point,type Sizing} from './model'
export type LayoutBand={x:number;y:number;width:number;height:number}
export type LayoutHandle={key:string;point:Point;axis:'x'|'y';padding?:number;property?:'gap'|'lineGap';sign:number;value:number;band:LayoutBand}
export type GridCellRect={col:number;row:number;x:number;y:number;width:number;height:number}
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
function resolveTrackSizes(tracks:readonly GridTrack[]|undefined,count:number,innerSize:number,gap:number):number[]{
  const n=Math.max(1,count)
  const list:GridTrack[]=Array.from({length:n},(_,i)=>tracks?.[i]??{mode:'flex',value:1})
  const totalGap=Math.max(0,n-1)*Math.max(0,gap)
  const avail=Math.max(0,innerSize-totalGap)
  let fixedSum=0,frSum=0
  for(const t of list){
    if(t.mode==='fixed')fixedSum+=Math.max(0,t.value)
    else frSum+=t.mode==='flex'?Math.max(0.01,t.value):1
  }
  const rem=Math.max(0,avail-fixedSum)
  return list.map(t=>t.mode==='fixed'?Math.max(1,t.value):Math.max(1,rem*((t.mode==='flex'?Math.max(0.01,t.value):1)/Math.max(0.01,frSum))))
}
export function gridLayoutOverlay(doc:DesignDocument,id:string):GridOverlay|null{
  const n=doc.nodes[id],l=n?.layout
  if(!n||!l||l.mode!=='grid')return null
  const [padTop,padRight,padBottom,padLeft]=l.padding
  const cols=Math.max(1,l.columns)
  const visibleChildren=n.children.map(cid=>doc.nodes[cid]).filter(c=>c&&c.visible&&!c.sizing?.absolute)
  const inferredRows=Math.max(1,l.gridRows?.length??0,Math.ceil(Math.max(1,visibleChildren.length)/cols))
  const rows=Math.max(1,inferredRows)
  const innerWidth=Math.max(1,n.width-padLeft-padRight)
  const innerHeight=Math.max(1,n.height-padTop-padBottom)
  const colSizes=resolveTrackSizes(l.gridColumns,cols,innerWidth,l.gap)
  const rowSizes=resolveTrackSizes(l.gridRows,rows,innerHeight,l.lineGap)
  const colPositions:number[]=[]
  let cx=padLeft
  for(let i=0;i<cols;i++){colPositions.push(cx);cx+=colSizes[i]+l.gap}
  const rowPositions:number[]=[]
  let ry=padTop
  for(let j=0;j<rows;j++){rowPositions.push(ry);ry+=rowSizes[j]+l.lineGap}
  const cells:GridCellRect[]=[]
  for(let r=0;r<rows;r++){
    for(let c=0;c<cols;c++){
      cells.push({col:c,row:r,x:colPositions[c],y:rowPositions[r],width:colSizes[c],height:rowSizes[r]})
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
export function resizeGridTrack(layout:AutoLayout,axis:'col'|'row',index:number,deltaPx:number,trackSizes:readonly number[]):AutoLayout{
  const count=axis==='col'?Math.max(1,layout.columns):Math.max(1,trackSizes.length)
  const next={...layout}
  const current:GridTrack[]=Array.from({length:count},(_,i)=>{
    const source=axis==='col'?layout.gridColumns?.[i]:layout.gridRows?.[i]
    return source?{...source}:{mode:'fixed',value:Math.max(16,Math.round(trackSizes[i]??100))}
  })
  const curSize=Math.max(16,Math.round((trackSizes[index]??100)+deltaPx))
  current[index]={mode:'fixed',value:curSize}
  if(axis==='col')next.gridColumns=current
  else next.gridRows=current
  return next
}
export function mutateGridTrackCount(layout:AutoLayout,axis:'col'|'row',delta:1|-1,currentRows:number):AutoLayout{
  const next={...layout}
  if(axis==='col'){
    const cols=Math.max(1,Math.min(64,layout.columns+delta))
    next.columns=cols
    if(layout.gridColumns?.length){
      const copy:GridTrack[]=layout.gridColumns.slice(0,cols)
      while(copy.length<cols)copy.push({mode:'flex',value:1})
      next.gridColumns=copy
    }
  }else{
    const rows=Math.max(1,Math.min(64,currentRows+delta))
    const base:GridTrack[]=layout.gridRows?.length?[...layout.gridRows]:Array.from({length:currentRows},()=>({mode:'flex' as const,value:1}))
    const copy:GridTrack[]=base.slice(0,rows)
    while(copy.length<rows)copy.push({mode:'flex',value:1})
    next.gridRows=copy
  }
  return next
}
export function updateGridChildSpan(sizing:Sizing|undefined,axis:'col'|'row',delta:1|-1,maxSpan:number):Sizing{
  const base={...defaultSizing(),...sizing}
  const cap=Math.max(1,Math.min(64,maxSpan))
  if(axis==='col')base.columnSpan=Math.max(1,Math.min(cap,base.columnSpan+delta))
  else base.rowSpan=Math.max(1,Math.min(cap,base.rowSpan+delta))
  return base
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
  const children=n.children.map(id=>doc.nodes[id]).filter(c=>c.visible&&!c.sizing?.absolute).map(c=>({id:c.id,bounds:transformedBounds(c)}))
  // Adjacent geometric neighbours cover wrapped rows and grid gutters too.
  for(const axis of ['x','y'] as const){
    const length=axis==='x'?'width':'height',cross=axis==='x'?'y':'x',crossLength=axis==='x'?'height':'width',sorted=[...children].sort((a,b)=>a.bounds[axis]-b.bounds[axis])
    for(let i=0;i<sorted.length;i++){
      const a=sorted[i].bounds,aEnd=a[axis]+a[length]
      let b:Bounds|undefined
      for(let j=i+1;j<sorted.length;j++){
        const c=sorted[j].bounds
        if(c[axis]>=aEnd-.01&&Math.min(a[cross]+a[crossLength],c[cross]+c[crossLength])>Math.max(a[cross],c[cross])+.01){b=c;break}
      }
      if(!b)continue
      const main=l.mode==='grid'?axis==='x':axis===(l.mode==='horizontal'?'x':'y')
      if(!main&&!l.wrap&&l.mode!=='grid')continue
      if(main&&['space-between','space-around','space-evenly'].includes(l.justify))continue
      const mid=(a[axis]+a[length]+b[axis])/2,across=(Math.max(a[cross],b[cross])+Math.min(a[cross]+a[crossLength],b[cross]+b[crossLength]))/2
      handles.push({key:`${axis}-${i}`,axis,point:axis==='x'?{x:mid,y:across}:{x:across,y:mid},property:main?'gap':'lineGap',sign:1,value:main?l.gap:l.lineGap,band:gapBand(a,b,axis)})
    }
  }
  return handles
}
export function adjustLayoutHandle(layout:AutoLayout,h:LayoutHandle,delta:number,{alt,shift,ctrl,gapMin}:{alt:boolean;shift:boolean;ctrl:boolean;gapMin:number}):AutoLayout{
  let value=h.value+delta*h.sign
  if(!ctrl)value=Math.round(value/(shift&&!alt?10:1))*(shift&&!alt?10:1)
  value=h.padding===undefined?Math.min(LAYOUT_GAP_LIMIT,Math.max(gapMin,value)):Math.min(1e6,Math.max(0,value))
  const next={...layout,padding:[...layout.padding] as AutoLayout['padding']}
  if(h.padding!==undefined){next.padding[h.padding]=value;if(alt)next.padding[(h.padding+2)%4]=value;if(alt&&shift)next.padding=[value,value,value,value]}
  else if(h.property)next[h.property]=value
  return next
}

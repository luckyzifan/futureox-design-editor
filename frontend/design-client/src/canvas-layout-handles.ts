import {LAYOUT_GAP_LIMIT,type AutoLayout,type Bounds,type DesignDocument,type Point} from './model'
import {apply,boxPoints,bounds} from './geometry'
export type LayoutBand={x:number;y:number;width:number;height:number}
export type LayoutHandle={key:string;point:Point;axis:'x'|'y';padding?:number;property?:'gap'|'lineGap';sign:number;value:number;band:LayoutBand}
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
  const children=n.children.map(id=>doc.nodes[id]).filter(c=>c.visible&&!c.sizing?.absolute).map(c=>({id:c.id,bounds:bounds(boxPoints({x:0,y:0,width:c.width,height:c.height}).map(p=>apply(c.transform,p)))}))
  // Adjacent geometric neighbours cover wrapped rows and grid gutters too.
  for(const axis of ['x','y'] as const){
    const length=axis==='x'?'width':'height',cross=axis==='x'?'y':'x',crossLength=axis==='x'?'height':'width',sorted=[...children].sort((a,b)=>a.bounds[axis]-b.bounds[axis])
    for(let i=0;i<sorted.length;i++){
      const a=sorted[i].bounds,b=sorted.slice(i+1).find(c=>c.bounds[axis]>=a[axis]+a[length]-.01&&Math.min(a[cross]+a[crossLength],c.bounds[cross]+c.bounds[crossLength])>Math.max(a[cross],c.bounds[cross])+.01)?.bounds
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

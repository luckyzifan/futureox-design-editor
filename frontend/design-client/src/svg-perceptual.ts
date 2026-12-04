// The visible part is an ordinary, standalone SVG gradient. Optional
// metadata preserves the original stops only while that visible ramp agrees.
import type { DesignDocument, DesignNode, Paint, Stroke } from './model'
import { svg_perceptual_stops_json } from './generated/design-kernel/design_kernel'
import {validColor} from './color'

type Mode = 'oklab'|'oklch'
type Stop = {offset:number; rgb:number[]; alpha:number}
type Receipt = {version:1; mode:Mode; stops:Paint['stops']}
type VisibleStop = {offset:number; stopColor:string; stopOpacity:number}
export type CompatibleRamp = {source:Receipt; stops:VisibleStop[]}
export type CompatibleRamps = ReadonlyMap<string,CompatibleRamp>
const wireKey='data-futureox-gradient'
const perceptual=(p:Paint)=>p.colorInterpolation==='oklab'||p.colorInterpolation==='oklch'

// SVG's object bounding box excludes the stroke. For this closed rectangle
// that is exactly the box Sketch uses to anchor the gradient. An expanded
// outline or a clipped inside/outside stroke would use different geometry.
export function plainGradientBorder(n: DesignNode, s: Stroke) {
  return n.kind==='rectangle' && n.width>0 && n.height>0 && !n.children.length &&
    !n.network && !n.vectorGeometry && !n.vectorBrush && !n.pathOffset && !n.booleanOperation &&
    !n.cornerStyle && !n.cornerStyles && !n.smoothing && n.radii.every(r=>r===0) &&
    !n.fills.some(p=>p.visible) && n.strokes.filter(s=>s.visible).length===1 &&
    !n.mask && s.paint.visible && (s.paint.kind==='linear' || s.paint.kind==='radial') &&
    s.align==='center' && s.width>0 && s.join==='miter' && (s.miterLimit??4)>=Math.SQRT2 &&
    !n.strokeWeights && !s.sideWeights && !s.widthProfile?.length &&
    !s.dash && !s.dashOffset &&
    (!s.startMarker || s.startMarker==='none') && (!s.endMarker || s.endMarker==='none')
}

function inspect(doc:DesignDocument,roots:readonly string[]) {
  const paints=new Map<string,Paint>()
  let blocked=!!doc.colorManagement,requested=false
  function add(id:string,p:Paint){
    requested=true
    if(!['linear','radial'].includes(p.kind) || p.stops.length<2 || p.stops.length>64 ||
       !p.stops.every(s=>validColor(s.color)))blocked=true
    paints.set(id,p)
  }
  function visit(id:string){
    const n=doc.nodes[id]
    if(!n?.visible)return
    if(n.mask || n.sketchFade?.enabled || !['normal','pass-through'].includes(n.blend) ||
       n.effects.some(e=>e.visible) || n.spatial || n.repeat || n.vectorBrush)blocked=true
    n.fills.filter(p=>p.visible).forEach((p,i)=>{
      if(p.blend!=='normal' || ['image','mesh','angular','diamond'].includes(p.kind))blocked=true
      if(perceptual(p))add('paint-'+id+'-'+i,p)
    })
    n.strokes.filter(s=>s.visible).forEach((s,i)=>{
      if(!s.paint.visible)return
      if(s.paint.blend!=='normal' || s.paint.kind==='image')blocked=true
      if(perceptual(s.paint)){
        if(!plainGradientBorder(n,s))blocked=true
        add('stroke-'+id+'-'+i,s.paint)
      }
    })
    n.children.forEach(visit)
  }
  roots.forEach(visit)
  const state = !requested ? 'none' : blocked ? 'blocked' : 'available'
  return {paints,state} as const
}

export function svgGradientOption(doc:DesignDocument,node:string) {
  return inspect(doc,[node]).state
}

function visibleStops(kind:string,source:Receipt):VisibleStop[] {
  const input={kind,color:'#000000',colorInterpolation:source.mode,stops:source.stops}
  const samples:Stop[]=JSON.parse(svg_perceptual_stops_json(JSON.stringify(input)))
  return samples.map(s=>({
    offset:s.offset,stopOpacity:s.alpha,stopColor:'rgb('+s.rgb.map(x=>x*100+'%').join(',')+')',
  }))
}

export function compatibleRamps(doc:DesignDocument,roots:readonly string[]):CompatibleRamps {
  const plan=inspect(doc,roots)
  if(plan.state!=='available')throw Error('此图层无法生成兼容的 sRGB 矢量渐变')
  const result=new Map<string,CompatibleRamp>()
  let remaining=12000
  for(const [id,p] of plan.paints){
    const source:Receipt={version:1,mode:p.colorInterpolation as Mode,
      stops:p.stops.map(({offset,color})=>({offset,color}))}
    const stops=visibleStops(p.kind,source)
    remaining-=stops.length
    if(remaining<0)throw Error('生成的 SVG 色标过多，请分开导出图层')
    result.set(id,{source,stops})
  }
  return result
}

/** Do not trust an annotation from another file as executable paint. Admit
 * only the original bounded numeric stops and verify every visible stop. */
export function originalSvgRamp(gradient:Element,stops:Element[]):(Receipt & {opacity:number})|undefined {
  if (!gradient.hasAttribute(wireKey))return
  const raw=gradient.getAttribute(wireKey)
  if(raw===null)return
  const invalid=()=>Error('SVG 渐变色标或坐标已更改，无法安全恢复原始插值')
  if(raw.length>32768 || stops.length>4096 || gradient.hasAttribute('href') ||
     gradient.hasAttribute('xlink:href') || gradient.hasAttribute('style'))throw invalid()
  // SVG stylesheet rules can override presentation attributes, even when
  // the stylesheet is inside an unpainted <defs>. The verified format has
  // no CSS rules or external stylesheets. Ordinary SVG takes its old path.
  const xml=gradient.ownerDocument
  if(xml.getElementsByTagNameNS('*','style').length || xml.getElementsByTagNameNS('*','link').length ||
     Array.from(xml.childNodes).some(n=>n.nodeType===7 && n.nodeName==='xml-stylesheet'))throw invalid()
  for(let item:Element|null=gradient;item;item=item.parentElement)
    if(item.hasAttribute('class') || item.hasAttribute('style'))throw invalid()
  const attributes=['id',wireKey,'color-interpolation','gradientTransform','x1','x2','y1','y2']
  if(Array.from(gradient.attributes).some(a=>!attributes.includes(a.name)))throw invalid()
  const data=JSON.parse(raw)
  const kind=gradient.localName==='linearGradient'?'linear':'radial'
  if(data?.version!==1 || !['oklab','oklch'].includes(data.mode) ||
     data.kind!==kind || gradient.getAttribute('color-interpolation')!=='sRGB' ||
     !Number.isFinite(data.opacity) || data.opacity<0 || data.opacity>1 ||
     !data.geometry || typeof data.geometry!=='object' || Array.isArray(data.geometry) ||
     !Array.isArray(data.stops) || data.stops.length<2 || data.stops.length>64)throw invalid()
  // Never restore private coordinates. Bind the receipt to the emitted
  // attributes, then let the regular SVG parser consume live geometry.
  for(const key of ['x1','y1','x2','y2','cx','cy','fx','fy','fr','r',
      'gradientTransform','gradientUnits','spreadMethod']){
    if(gradient.hasAttribute(key)!==Object.hasOwn(data.geometry,key) ||
      gradient.hasAttribute(key) && gradient.getAttribute(key)!==String(data.geometry[key])) throw invalid()
  }
  const source:Receipt={version:1,mode:data.mode,stops:data.stops.map((s:Paint['stops'][number])=>{
    if(!Number.isFinite(s?.offset) || !validColor(s?.color))throw invalid()
    return {offset:s.offset,color:s.color}
  })}
  const expected=visibleStops(kind,source)
  if(expected.length!==stops.length)throw invalid()
  for(const [i,s] of stops.entries()){
    if(s.localName!=='stop' || s.attributes.length!==3 || s.children.length ||
       s.getAttribute('offset')!==String(expected[i].offset) ||
       s.getAttribute('stop-color')!==expected[i].stopColor ||
       s.getAttribute('stop-opacity')!==String(expected[i].stopOpacity))throw invalid()
  }
  return {...source,opacity:data.opacity}
}

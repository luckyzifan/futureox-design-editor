import type { GpuScene,Rect } from './types'
import type { CanvasCamera } from '../../canvas-camera'
const contentOwner=Symbol('compiled-content-owner')
const contentContract=Symbol('compiled-pixel-contract')
const PLACEMENT_KEYS = new Set(['width','height','view','gpuViewport','prepareViewport','captureViewport','frameResources','gpuRetainTileFragments','gpuCanonicalTileDemand','gpuCanonicalTileParts','gpuCullEmptyGaussian','gpuAnalyticRegions'])
function legacyPixelSourceContract(options:Record<string,unknown>){
  const normalized:Record<string,unknown>={...options,checkerboard:options.checkerboard??false}
  return JSON.stringify(Object.fromEntries(Object.keys(normalized).filter(key=>!PLACEMENT_KEYS.has(key)).sort().map(key=>[key,normalized[key]])))
}
const INTEGER_KEY=/^(0|[1-9]\d*)$/
/** Crop/transport parameters do not change world pixels. Every other kernel
 * option, including the page and math profile, remains part of this key. */
export function pixelSourceContract(options:Record<string,unknown>){
  const keys=Object.keys(options)
  let hasCheckerboard=false
  for(let i=0;i<keys.length;i++)if(keys[i]==='checkerboard'){hasCheckerboard=true;break}
  if(!hasCheckerboard)keys.push('checkerboard')
  keys.sort()
  let result='{',first=true
  for(let i=0;i<keys.length;i++){
    const key=keys[i]
    if(PLACEMENT_KEYS.has(key))continue
    if(key==='toJSON'||(INTEGER_KEY.test(key)&&Number(key)<=4294967294))return legacyPixelSourceContract(options)
    const value=key==='checkerboard'?options.checkerboard??false:options[key]
    if(typeof value==='bigint'||typeof value==='function')return legacyPixelSourceContract(options)
    if(value!==null&&typeof value==='object'&&typeof (value as {toJSON?:unknown}).toJSON==='function')return legacyPixelSourceContract(options)
    const encoded=JSON.stringify(value)
    if(encoded===undefined)continue
    if(!first)result+=','
    first=false
    result+=JSON.stringify(key)+':'+encoded
  }
  return result+'}'
}
export function bindContentOwner(scene:GpuScene,owner:object,contract?:string){
  Object.defineProperty(scene,contentOwner,{value:owner,enumerable:true})
  if(contract!==undefined)Object.defineProperty(scene,contentContract,{value:contract,enumerable:true})
}
export type PageBackgroundProof={owner:object;contract?:string;view:CanvasCamera;bounds:readonly (readonly number[])[];pixel?:[number,number]}
export type PixelContentProof=Pick<PageBackgroundProof,'owner'|'contract'> & { raster?:{view:CanvasCamera;rect:Rect} }
export function pixelContentProof(scene:GpuScene):PixelContentProof|undefined{
  if (scene.gestureSoftEffects || scene.interactionLocalFootprint) return
  const owner=(scene as unknown as Record<symbol,object>)[contentOwner],contract=(scene as unknown as Record<symbol,unknown>)[contentContract]
  return owner&&typeof contract==='string'?{owner,contract}:undefined
}
/** A sampled output texel, not a JS color conversion, supplies the exact
 * uniform page background. Unknown/background-dependent display tiers decline. */
export function pageBackgroundSource(scene:GpuScene):Omit<PageBackgroundProof,'pixel'>|undefined{
  const owner=(scene as unknown as Record<symbol,object>)[contentOwner], bounds=scene.pagePaintRects
  if(scene.interactionLocalFootprint||scene.gestureSoftEffects||!owner||!bounds||scene.transparent||scene.grid||scene.checkerboard||scene.resolve||scene.presentation||scene.softwareRaster)return
  if(bounds.some(b=>b.length!==4||!b.every(Number.isFinite)||b[0]>b[2]||b[1]>b[3]))return
  const contract=(scene as unknown as Record<symbol,unknown>)[contentContract]
  return {owner,...(typeof contract==='string'?{contract}:{}),view:{...scene.view},bounds:bounds.map(b=>b.slice())}
}
export function pageBackgroundProof(source:Omit<PageBackgroundProof,'pixel'>,output:Rect,width:number,height:number):PageBackgroundProof{
  const {owner,contract,view,bounds}=source
  for(const [x,y] of [[0,0],[width-1,0],[0,height-1],[width-1,height-1],
    [Math.floor(width/2),0],[0,Math.floor(height/2)],[width-1,Math.floor(height/2)],[Math.floor(width/2),height-1]]){
    const px=output.x+x,py=output.y+y
    if(bounds.every(b=>px+1<=b[0]||py+1<=b[1]||px>=b[2]||py>=b[3]))
      return {owner,...(contract===undefined?{}:{contract}),view,bounds,pixel:[(x+.5)/width,(y+.5)/height]}
  }
  return source
}
export function backgroundPaintRects(proof:PageBackgroundProof,view:CanvasCamera,dpr:number,width:number,height:number){
  // Only constant background is certified here. Reprojected content keeps
  // the existing compositor's samples and independent phase-quality result.
  // Translation of conservative support is rounded outwards, never inwards.
  if(view.zoom*dpr!==proof.view.zoom)return
  const dx=view.x*dpr-proof.view.x,dy=view.y*dpr-proof.view.y
  if(!Number.isFinite(dx)||!Number.isFinite(dy)||Math.abs(dx)>16_000_000||Math.abs(dy)>16_000_000)return
  return proof.bounds.map(b=>{
    const x=Math.max(0,Math.floor(b[0]+dx)),y=Math.max(0,Math.floor(b[1]+dy))
    const right=Math.min(width,Math.ceil(b[2]+dx)),bottom=Math.min(height,Math.ceil(b[3]+dy))
    return {x,y,width:Math.max(0,right-x),height:Math.max(0,bottom-y)}
  }).filter(b=>b.width>0&&b.height>0)
}

/** Non-exact preview counterpart of backgroundPaintRects across zoom changes:
 * transforms certified page paint support into the live camera's physical
 * pixel lattice with a conservative 1 px outward guard so pasteboard gaps
 * outside artwork can be filled with the sampled output texel during zoom-out
 * without ever certifying settled exact output. */
export function previewBackgroundPaintRects(proof:PageBackgroundProof,view:CanvasCamera,dpr:number,width:number,height:number){
  if(!proof.pixel||!(proof.view.zoom>0)||!(view.zoom>0)||!(dpr>0))return
  const scale=(view.zoom*dpr)/proof.view.zoom
  const vx=view.x*dpr,vy=view.y*dpr
  if(!Number.isFinite(scale)||scale<=0||scale>1e6||!Number.isFinite(vx)||!Number.isFinite(vy)||
    !Number.isFinite(proof.view.x)||!Number.isFinite(proof.view.y))return
  const pad=scale===1?0:1
  const out:{x:number;y:number;width:number;height:number}[]=[]
  for(const b of proof.bounds){
    const x0=(b[0]-proof.view.x)*scale+vx,y0=(b[1]-proof.view.y)*scale+vy
    const x1=(b[2]-proof.view.x)*scale+vx,y1=(b[3]-proof.view.y)*scale+vy
    if(!Number.isFinite(x0)||!Number.isFinite(y0)||!Number.isFinite(x1)||!Number.isFinite(y1))return
    const x=Math.max(0,Math.floor(x0)-pad),y=Math.max(0,Math.floor(y0)-pad)
    const right=Math.min(width,Math.ceil(x1)+pad),bottom=Math.min(height,Math.ceil(y1)+pad)
    if(right>x&&bottom>y)out.push({x,y,width:right-x,height:bottom-y})
  }
  return out
}

/** The complete native support, not a catalogue/selection box, proves that a
 * requested physical tile contains only the previously sampled background. */
export function emptyBackgroundTile(proof:PageBackgroundProof,owner:object,contract:string,view:CanvasCamera,output:Rect){
  if(proof.owner!==owner||proof.contract!==contract||!proof.pixel||view.zoom!==proof.view.zoom)return false
  if(![output.x,output.y,output.w,output.h,view.x,view.y].every(Number.isFinite)||output.w<=0||output.h<=0)return false
  const dx=view.x-proof.view.x,dy=view.y-proof.view.y
  if(Math.abs(dx)>16_000_000||Math.abs(dy)>16_000_000)return false
  return proof.bounds.every(b=>output.x+output.w<=Math.floor(b[0]+dx)||output.y+output.h<=Math.floor(b[1]+dy)||
    output.x>=Math.ceil(b[2]+dx)||output.y>=Math.ceil(b[3]+dy))
}

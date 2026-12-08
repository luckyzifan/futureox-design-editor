/** Display-only WebGPU 2-pass separable Gaussian blur for SDR canvas presentation.
 * Replaces 3-box × 2-axis (6-pass) analytic display blur with 1 horizontal +
 * 1 vertical float32 Gaussian pass for `0 < sigma <= 24`, supporting both
 * RGBA (`layerFormat`) and scalar alpha (`r32float`) targets as well as
 * edge-clamped background blurs.
 *
 * Includes hardware bilinear tap-folding (`canvasGaussianBilinearWgsl`,
 * Graphite `kernel_taps` formula) that folds adjacent symmetric tap pairs into
 * a single linear-filtered `textureSampleLevel`, halving texture fetches when
 * the source texture format is filterable (`rgba16float`, `rgba8unorm`, or
 * `rgba32float` with `float32-filterable`).
 *
 * Strictly gated on explicit opt-in (`VITE_DESIGN_CANVAS_GAUSSIAN_2PASS === '1'`)
 * and SDR WebGPU canvas presentation (`!readback && present && managed && !hdr &&
 * !displayMath && !softwareRaster && !displayFilters &&
 * VITE_DESIGN_CANVAS_BLUR_FLOAT !== '0'`). All default display, PNG, readback,
 * export, HDR, displayMath, and software outputs retain the exact rational box
 * filter path. */

export const MAX_BILINEAR_GAUSSIAN_PAIRS = 16

export interface BilinearGaussianTap {
  readonly distance: number
  readonly weight: number
}

export interface BilinearGaussianKernel {
  readonly centerWeight: number
  readonly pairs: readonly BilinearGaussianTap[]
}

/** Fold symmetric discrete Gaussian tap pairs `(d, d + 1)` into hardware
 * bilinear sampling offsets `(d_pair, w_pair)` where:
 *   w_pair = w_near + w_far
 *   d_pair = (d_near * w_near + (d_near + 1) * w_far) / w_pair
 * Normalized so `centerWeight + 2 * sum(pairs[i].weight) == 1`. */
export function computeBilinearGaussianTaps(sigma: number, radius: number): BilinearGaussianKernel {
  const r = Math.max(0, Math.min(MAX_BILINEAR_GAUSSIAN_PAIRS * 2, Math.floor(radius)))
  if (!Number.isFinite(sigma) || sigma <= 0 || r === 0) {
    return { centerWeight: 1, pairs: [] }
  }
  const invTwoSigmaSq = 1 / (2 * sigma * sigma)
  const raw = new Float64Array(r + 1)
  raw[0] = 1
  let total = 1
  for (let i = 1; i <= r; i++) {
    const w = Math.exp(-i * i * invTwoSigmaSq)
    raw[i] = w
    total += 2 * w
  }
  const invTotal = 1 / total
  const pairs: BilinearGaussianTap[] = []
  for (let i = 1; i <= r; i += 2) {
    const near = raw[i] * invTotal
    if (i + 1 <= r) {
      const far = raw[i + 1] * invTotal
      const weight = near + far
      if (weight > 0) {
        const distance = (i * near + (i + 1) * far) / weight
        pairs.push({ distance, weight })
      }
    } else if (near > 0) {
      pairs.push({ distance: i, weight: near })
    }
  }
  return { centerWeight: raw[0] * invTotal, pairs }
}

/** Pack folded bilinear Gaussian taps into `Params.values[11..19]` (floats 44..79)
 * and set `u[43] = 1` to signal that folded tap uniforms are populated. */
export function packBilinearGaussianUniforms(
  u: Float32Array,
  sigma: number,
  radius: number,
  sourceWidth: number,
  sourceHeight: number,
): BilinearGaussianKernel {
  const kernel = computeBilinearGaussianTaps(sigma, radius)
  u[43] = 1
  u[44] = kernel.centerWeight
  u[45] = kernel.pairs.length
  u[46] = sourceWidth > 0 ? 1 / sourceWidth : 0
  u[47] = sourceHeight > 0 ? 1 / sourceHeight : 0
  for (let i = 0; i < MAX_BILINEAR_GAUSSIAN_PAIRS; i += 2) {
    const base = 48 + (i >> 1) * 4
    const a = kernel.pairs[i]
    const b = kernel.pairs[i + 1]
    u[base] = a ? a.distance : 0
    u[base + 1] = a ? a.weight : 0
    u[base + 2] = b ? b.distance : 0
    u[base + 3] = b ? b.weight : 0
  }
  return kernel
}

export const canvasGaussianWgsl = `struct Params {values:array<vec4<f32>,64>}
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var sourceA:texture_2d<f32>;
@group(0) @binding(2) var sourceB:texture_2d<f32>;
@group(0) @binding(3) var sourceC:texture_2d<f32>;
fn u(i:u32)->vec4<f32>{return params.values[i];}

fn loadRgba(coord:vec2<i32>,size:vec2<i32>,clampEdge:bool)->vec4<f32>{
 if(clampEdge){
  let c=clamp(coord,vec2<i32>(0),size-vec2<i32>(1));
  return textureLoad(sourceA,c,0);
 }
 if(any(coord<vec2<i32>(0))||any(coord>=size)){return vec4<f32>(0.0);}
 return textureLoad(sourceA,coord,0);
}

fn loadAlpha(coord:vec2<i32>,size:vec2<i32>,clampEdge:bool,srcScalar:bool)->f32{
 var v:vec4<f32>;
 if(clampEdge){
  let c=clamp(coord,vec2<i32>(0),size-vec2<i32>(1));
  v=textureLoad(sourceA,c,0);
 }else{
  if(any(coord<vec2<i32>(0))||any(coord>=size)){return 0.0;}
  v=textureLoad(sourceA,coord,0);
 }
 return select(v.a,v.r,srcScalar);
}

@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{
 let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.0-1.0,1.0-y*2.0,0.0,1.0);
}

@fragment fn fragmentRgba(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0u).xy;
 let coord=vec2<i32>(floor(p-u(1u).xy));
 let size=vec2<i32>(u(1u).zw);
 let cfg=u(9u);
 let opts=u(10u);
 let step=select(vec2<i32>(0,1),vec2<i32>(1,0),cfg.y<0.5);
 let clampEdge=cfg.z>0.5;
 let radius=i32(cfg.w);
 let invTwoSigmaSq=opts.x;
 let srcScalar=opts.y>0.5;
 let alphaOnly=opts.z>0.5;
 if(!clampEdge){
  let crossCoord=select(coord.x,coord.y,cfg.y<0.5);
  let crossSize=select(size.x,size.y,cfg.y<0.5);
  if(crossCoord<0||crossCoord>=crossSize){return vec4<f32>(0.0);}
 }
 if(alphaOnly){
  var sum=loadAlpha(coord,size,clampEdge,srcScalar);
  var wSum=1.0;
  let stepW=exp(-invTwoSigmaSq);
  let stepW2=stepW*stepW;
  var w=1.0;
  var ratio=stepW;
  for(var i=1;i<=radius;i=i+1){
   w=w*ratio;
   ratio=ratio*stepW2;
   let d=step*i;
   sum=sum+w*(loadAlpha(coord+d,size,clampEdge,srcScalar)+loadAlpha(coord-d,size,clampEdge,srcScalar));
   wSum=wSum+2.0*w;
  }
  return vec4<f32>(0.0,0.0,0.0,clamp(sum/wSum,0.0,1.0));
 }
 var sum=loadRgba(coord,size,clampEdge);
 var wSum=1.0;
 let stepW=exp(-invTwoSigmaSq);
 let stepW2=stepW*stepW;
 var w=1.0;
 var ratio=stepW;
 for(var i=1;i<=radius;i=i+1){
  w=w*ratio;
  ratio=ratio*stepW2;
  let d=step*i;
  sum=sum+w*(loadRgba(coord+d,size,clampEdge)+loadRgba(coord-d,size,clampEdge));
  wSum=wSum+2.0*w;
 }
 return clamp(sum/wSum,vec4<f32>(0.0),vec4<f32>(1.0));
}

@fragment fn fragmentScalar(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0u).xy;
 let coord=vec2<i32>(floor(p-u(1u).xy));
 let size=vec2<i32>(u(1u).zw);
 let cfg=u(9u);
 let opts=u(10u);
 let step=select(vec2<i32>(0,1),vec2<i32>(1,0),cfg.y<0.5);
 let clampEdge=cfg.z>0.5;
 let radius=i32(cfg.w);
 let invTwoSigmaSq=opts.x;
 let srcScalar=opts.y>0.5;
 if(!clampEdge){
  let crossCoord=select(coord.x,coord.y,cfg.y<0.5);
  let crossSize=select(size.x,size.y,cfg.y<0.5);
  if(crossCoord<0||crossCoord>=crossSize){return vec4<f32>(0.0);}
 }
 var sum=loadAlpha(coord,size,clampEdge,srcScalar);
 var wSum=1.0;
 let stepW=exp(-invTwoSigmaSq);
 let stepW2=stepW*stepW;
 var w=1.0;
 var ratio=stepW;
 for(var i=1;i<=radius;i=i+1){
  w=w*ratio;
  ratio=ratio*stepW2;
  let d=step*i;
  sum=sum+w*(loadAlpha(coord+d,size,clampEdge,srcScalar)+loadAlpha(coord-d,size,clampEdge,srcScalar));
  wSum=wSum+2.0*w;
 }
 return vec4<f32>(clamp(sum/wSum,0.0,1.0),0.0,0.0,0.0);
}
`

/** Hardware bilinear tap-folded separable Gaussian shader (2x fewer texture
 * fetches on filterable targets). Uses ClampToEdge linear sampling for edge-
 * clamped backdrop blurs and interior texels; thin zero-padded borders fall
 * back to exact zero-outside `textureLoad` so zero boundaries never leak. */
export const canvasGaussianBilinearWgsl = `struct Params {values:array<vec4<f32>,64>}
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var sourceA:texture_2d<f32>;
@group(0) @binding(2) var linearSampler:sampler;
fn u(i:u32)->vec4<f32>{return params.values[i];}

fn tapPair(idx:u32)->vec2<f32>{
 let word=u(12u+(idx>>1u));
 return select(word.xy,word.zw,(idx&1u)==1u);
}

fn loadZeroRgba(coord:vec2<i32>,size:vec2<i32>)->vec4<f32>{
 if(any(coord<vec2<i32>(0))||any(coord>=size)){return vec4<f32>(0.0);}
 return textureLoad(sourceA,coord,0);
}

fn loadZeroAlpha(coord:vec2<i32>,size:vec2<i32>,srcScalar:bool)->f32{
 if(any(coord<vec2<i32>(0))||any(coord>=size)){return 0.0;}
 let v=textureLoad(sourceA,coord,0);
 return select(v.a,v.r,srcScalar);
}

@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{
 let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.0-1.0,1.0-y*2.0,0.0,1.0);
}

@fragment fn fragmentRgba(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0u).xy;
 let rel=p-u(1u).xy;
 let coord=vec2<i32>(floor(rel));
 let size=vec2<i32>(u(1u).zw);
 let cfg=u(9u);
 let opts=u(10u);
 let hdr=u(11u);
 let horiz=cfg.y<0.5;
 let clampEdge=cfg.z>0.5;
 let radius=i32(cfg.w);
 let invTwoSigmaSq=opts.x;
 let srcScalar=opts.y>0.5;
 let alphaOnly=opts.z>0.5;
 let axisCoord=select(coord.y,coord.x,horiz);
 let axisSize=select(size.y,size.x,horiz);
 if(!clampEdge){
  let crossCoord=select(coord.x,coord.y,horiz);
  let crossSize=select(size.x,size.y,horiz);
  if(crossCoord<0||crossCoord>=crossSize){return vec4<f32>(0.0);}
 }
 let useFolded=clampEdge||(axisCoord>=radius&&axisCoord<axisSize-radius);
 if(useFolded){
  let invSize=hdr.zw;
  let uv=(vec2<f32>(coord)+vec2<f32>(0.5))*invSize;
  let uvStep=select(vec2<f32>(0.0,invSize.y),vec2<f32>(invSize.x,0.0),horiz);
  let pairCount=u32(hdr.y);
  if(alphaOnly){
   let cSample=textureSampleLevel(sourceA,linearSampler,uv,0.0);
   var sum=select(cSample.a,cSample.r,srcScalar)*hdr.x;
   for(var i=0u;i<pairCount;i=i+1u){
    let pair=tapPair(i);
    let d=uvStep*pair.x;
    let a=textureSampleLevel(sourceA,linearSampler,uv+d,0.0);
    let b=textureSampleLevel(sourceA,linearSampler,uv-d,0.0);
    sum=sum+pair.y*(select(a.a,a.r,srcScalar)+select(b.a,b.r,srcScalar));
   }
   return vec4<f32>(0.0,0.0,0.0,clamp(sum,0.0,1.0));
  }
  var sum=textureSampleLevel(sourceA,linearSampler,uv,0.0)*hdr.x;
  for(var i=0u;i<pairCount;i=i+1u){
   let pair=tapPair(i);
   let d=uvStep*pair.x;
   sum=sum+pair.y*(textureSampleLevel(sourceA,linearSampler,uv+d,0.0)+textureSampleLevel(sourceA,linearSampler,uv-d,0.0));
  }
  return clamp(sum,vec4<f32>(0.0),vec4<f32>(1.0));
 }
 let step=select(vec2<i32>(0,1),vec2<i32>(1,0),horiz);
 if(alphaOnly){
  var sum=loadZeroAlpha(coord,size,srcScalar);
  var wSum=1.0;
  let stepW=exp(-invTwoSigmaSq);
  let stepW2=stepW*stepW;
  var w=1.0;
  var ratio=stepW;
  for(var i=1;i<=radius;i=i+1){
   w=w*ratio;
   ratio=ratio*stepW2;
   let d=step*i;
   sum=sum+w*(loadZeroAlpha(coord+d,size,srcScalar)+loadZeroAlpha(coord-d,size,srcScalar));
   wSum=wSum+2.0*w;
  }
  return vec4<f32>(0.0,0.0,0.0,clamp(sum/wSum,0.0,1.0));
 }
 var sum=loadZeroRgba(coord,size);
 var wSum=1.0;
 let stepW=exp(-invTwoSigmaSq);
 let stepW2=stepW*stepW;
 var w=1.0;
 var ratio=stepW;
 for(var i=1;i<=radius;i=i+1){
  w=w*ratio;
  ratio=ratio*stepW2;
  let d=step*i;
  sum=sum+w*(loadZeroRgba(coord+d,size)+loadZeroRgba(coord-d,size));
  wSum=wSum+2.0*w;
 }
 return clamp(sum/wSum,vec4<f32>(0.0),vec4<f32>(1.0));
}

@fragment fn fragmentScalar(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0u).xy;
 let rel=p-u(1u).xy;
 let coord=vec2<i32>(floor(rel));
 let size=vec2<i32>(u(1u).zw);
 let cfg=u(9u);
 let opts=u(10u);
 let hdr=u(11u);
 let horiz=cfg.y<0.5;
 let clampEdge=cfg.z>0.5;
 let radius=i32(cfg.w);
 let invTwoSigmaSq=opts.x;
 let srcScalar=opts.y>0.5;
 let axisCoord=select(coord.y,coord.x,horiz);
 let axisSize=select(size.y,size.x,horiz);
 if(!clampEdge){
  let crossCoord=select(coord.x,coord.y,horiz);
  let crossSize=select(size.x,size.y,horiz);
  if(crossCoord<0||crossCoord>=crossSize){return vec4<f32>(0.0);}
 }
 let useFolded=clampEdge||(axisCoord>=radius&&axisCoord<axisSize-radius);
 if(useFolded){
  let invSize=hdr.zw;
  let uv=(vec2<f32>(coord)+vec2<f32>(0.5))*invSize;
  let uvStep=select(vec2<f32>(0.0,invSize.y),vec2<f32>(invSize.x,0.0),horiz);
  let pairCount=u32(hdr.y);
  let cSample=textureSampleLevel(sourceA,linearSampler,uv,0.0);
  var sum=select(cSample.a,cSample.r,srcScalar)*hdr.x;
  for(var i=0u;i<pairCount;i=i+1u){
   let pair=tapPair(i);
   let d=uvStep*pair.x;
   let a=textureSampleLevel(sourceA,linearSampler,uv+d,0.0);
   let b=textureSampleLevel(sourceA,linearSampler,uv-d,0.0);
   sum=sum+pair.y*(select(a.a,a.r,srcScalar)+select(b.a,b.r,srcScalar));
  }
  return vec4<f32>(clamp(sum,0.0,1.0),0.0,0.0,0.0);
 }
 let step=select(vec2<i32>(0,1),vec2<i32>(1,0),horiz);
 var sum=loadZeroAlpha(coord,size,srcScalar);
 var wSum=1.0;
 let stepW=exp(-invTwoSigmaSq);
 let stepW2=stepW*stepW;
 var w=1.0;
 var ratio=stepW;
 for(var i=1;i<=radius;i=i+1){
  w=w*ratio;
  ratio=ratio*stepW2;
  let d=step*i;
  sum=sum+w*(loadZeroAlpha(coord+d,size,srcScalar)+loadZeroAlpha(coord-d,size,srcScalar));
  wSum=wSum+2.0*w;
 }
 return vec4<f32>(clamp(sum/wSum,0.0,1.0),0.0,0.0,0.0);
}
`

/** Display-only WebGPU 2-pass separable Gaussian blur for SDR canvas presentation.
 * Replaces 3-box × 2-axis (6-pass) analytic display blur with 1 horizontal +
 * 1 vertical float32 Gaussian pass for `0 < sigma <= 24`, supporting both
 * RGBA (`layerFormat`) and scalar alpha (`r32float`) targets as well as
 * edge-clamped background blurs.
 *
 * Strictly gated on explicit opt-in (`VITE_DESIGN_CANVAS_GAUSSIAN_2PASS === '1'`)
 * and SDR WebGPU canvas presentation (`!readback && present && managed && !hdr &&
 * !displayMath && !softwareRaster && !displayFilters &&
 * VITE_DESIGN_CANVAS_BLUR_FLOAT !== '0'`). All default display, PNG, readback,
 * export, HDR, displayMath, and software outputs retain the exact rational box
 * filter path. */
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

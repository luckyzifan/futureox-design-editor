import samplingWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/sampling.wgsl?raw'
import solidBatchWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/solid-batch.wgsl?raw'
import { viewportSolidWgsl } from './viewport-solids'
import { areaCoverageWgsl } from './area-shader'
import { sampleCoverageKernelWgsl } from './sample-only-area-shader'
import { replaceWgslBody } from './display-arithmetic'
import { exactArithmeticIdentities } from './exact-arithmetic-identities'
import { scalarCoverageSource } from './scalar-coverage'

const bsCornerStart = samplingWgsl.indexOf('fn bsCorner4(')
const bsCornerEnd = samplingWgsl.indexOf('fn bsBilinear4(')
if (bsCornerStart < 0 || bsCornerEnd < bsCornerStart)
  throw Error('Unexpected sampling.wgsl bsCorner4 boundaries')
const exactBsCorner4Wgsl = samplingWgsl.slice(bsCornerStart, bsCornerEnd)

/** Standalone instanced solid-batch shader (`solidQuad` / `solidFragment`).
 * Carries zero `coverage64` (`cvWords[35]`), `sampling` (`bsCompact[4]`) or
 * rational-filter scratch arrays, and stays out of `compositorModule`. */
export function sampledSolidBatchWgsl(managed: boolean): string {
  const base = sampleCoverageKernelWgsl + '\n' + solidBatchWgsl
  if (!managed) return base
  return scalarCoverageSource(
    base + '\nfn smp(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{return at(tex,p,r);}\n',
  )
}

/** Dedicated analytic solid/gradient batch shader (`analyticSolidFragment`),
 * compiled lazily with the `'solid'` pipeline group so ordinary compositor and
 * spatial-blur modules never include `coverage64` (`var<private> cvWords[35]`). */
export function analyticSolidBatchWgsl(
  managed: boolean,
  displayMath: boolean,
  exactIdentities = false,
  nativeDivision = true,
): string {
  const cornerWgsl = managed
    ? exactBsCorner4Wgsl
    : 'fn bsCorner4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{return a;}\n'
  const viewportSolids = import.meta.env?.VITE_DESIGN_VIEWPORT_SOLIDS === '1'
  let source =
    areaCoverageWgsl +
    '\n' +
    cornerWgsl +
    `
struct Params { values:array<vec4<f32>,64> }
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var sourceA:texture_2d<f32>;
@group(0) @binding(2) var sourceB:texture_2d<f32>;
@group(0) @binding(3) var sourceC:texture_2d<f32>;
@group(0) @binding(4) var<storage,read> curves:array<vec4<f32>>;
@group(0) @binding(5) var sourceD:texture_2d<f32>;
@group(1) @binding(0) var<storage,read> solidData:array<vec4<f32>>;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn at(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{
 let q=vec2<i32>(floor(p-r.xy));
 if(any(q<vec2<i32>(0))||any(q>=vec2<i32>(r.zw))){return vec4<f32>(0);}
 return textureLoad(tex,q,0);
}
fn smp(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{return at(tex,p,r);}
fn integerSample(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{
 return bsCorner4(at(tex,p,r),at(tex,p+vec2<f32>(1,0),r),at(tex,p+vec2<f32>(0,1),r),at(tex,p+vec2<f32>(1,1),r));
}
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{
 if(s.a<=0.){return b;}if(b.a<=0.){return s;}
 if(u(60).x>0.5){return addRN4(s,mulRN4(b,vec4<f32>(addRN(1.,-s.a))));}
 return s+b*(1.-s.a);
}
@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{
 let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.-1.,1.-y*2.,0.,1.);
}
var<private> analyticProgramBase:u32;
fn cvFetch(index:u32)->vec4<f32>{return curves[analyticProgramBase+index];}
fn cvSampleIndex()->i32{return 0;}
fn analyticRectCoverage(local:vec2<f32>,edges:vec4<f32>)->f32{
 let extent=clamp(min(local+vec2<f32>(0.5),edges.zw)-max(local-vec2<f32>(0.5),edges.xy),vec2<f32>(0.),vec2<f32>(1.));
 return extent.x*extent.y;
}
fn analyticCoverageAt(p:vec2<f32>,path:vec4<f32>,info:vec4<f32>,extra:vec4<f32>)->f32{
 if(info.w>=2.){return analyticRectCoverage(p-path.xy,extra);}
 let pixel=vec2<i32>(floor(p-path.xy));
 if(all(pixel>=vec2<i32>(0))&&all(pixel<vec2<i32>(i32(path.z),i32(path.w)))){analyticProgramBase=u32(info.x);return areaCoverage(pixel);}
 return 0.;
}
fn analyticCovered(colour:vec4<f32>,opacity:f32,coverage:f32)->vec4<f32>{
 let paint=mulRN4(mulRN4(vec4<f32>(colour.xyz,1.),vec4<f32>(colour.w)),vec4<f32>(opacity));
 let covered=mulRN4(paint,vec4<f32>(coverage));
 let bits=bitcast<vec4<u32>>(covered);
 return bitcast<vec4<f32>>(select(bits,vec4<u32>(0u),(bits&vec4<u32>(0x7fffffffu))==vec4<u32>(0u)));
}
fn analyticBatchStop(record:u32,index:u32)->vec4<f32>{
 let row=solidData[record+8u+index*2u];
 let alpha=solidData[record+9u+index*2u].x;
 return mulRN4(vec4<f32>(row.yzw,1.),vec4<f32>(alpha));
}
fn analyticGradientGrid(p:vec2<f32>,node:vec4<f32>,fieldW:i32,fieldH:i32,fieldBase:u32)->vec4<f32>{
 var address=vec2<i32>(floor(p-node.xy));
 if(fieldW==1&&i32(node.z)>1){address.x=0;}
 if(fieldH==1&&i32(node.w)>1){address.y=0;}
 if(any(address<vec2<i32>(0))||address.x>=fieldW||address.y>=fieldH){return vec4<f32>(0.);}
 return solidData[fieldBase+u32(address.y*fieldW+address.x)];
}
fn analyticGradientBatch(p:vec2<f32>,base:u32,count:u32)->vec4<f32>{
 var hit=false;var acc=vec4<f32>(0.);
 for(var i=0u;i<48u;i=i+1u){
  if(i>=count){break;}
  let item=base+i*24u;
  let path=solidData[item];let info=solidData[item+1u];let extra=solidData[item+2u];
  let node=solidData[item+3u];let place=solidData[item+4u];let tail=solidData[item+5u];
  let fieldInfo=solidData[item+6u];let baseColor=solidData[item+7u];
  let write=vec4<f32>(place.y,place.z,place.w,tail.x);
  if(any(p<write.xy)||any(p>=write.xy+write.zw)){continue;}
  let coverage=analyticCoverageAt(p,path,info,extra);
  let grid=analyticGradientGrid(p,node,i32(tail.w),i32(fieldInfo.x),base+u32(fieldInfo.y));
  var color:vec4<f32>;
  if(grid.x<0.){color=mulRN4(vec4<f32>(baseColor.xyz,1.),vec4<f32>(fieldInfo.w));}
  else{
   let left=analyticBatchStop(item,u32(grid.x));color=left;
   if(grid.x!=grid.y){let right=analyticBatchStop(item,u32(grid.y));color=addRN4(left,mulRN4(addRN4(right,-left),vec4<f32>(grid.z)));}
  }
  let painted=mulRN4(color,vec4<f32>(place.x));
  let covered=mulRN4(painted,vec4<f32>(coverage));
  let bits=bitcast<vec4<u32>>(covered);
  let sampled=bitcast<vec4<f32>>(select(bits,vec4<u32>(0u),(bits&vec4<u32>(0x7fffffffu))==vec4<u32>(0u)));
  var factor=1.;if(u(4).w>0.5){factor=mulRN(factor,at(sourceC,p,u(3)).a);}
  if(!hit){acc=integerSample(sourceA,p,u(1));hit=true;}
  acc=over(acc,mulRN4(sampled,vec4<f32>(factor)),0);
 }
 if(!hit){if(u(9).z>0.5){return integerSample(sourceA,p,u(1));}return at(sourceA,p,u(1));}
 return acc;
}
${viewportSolids ? viewportSolidWgsl : ''}
@fragment fn analyticSolidFragment(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;
 let base=u32(u(9).x);let count=min(48u,u32(u(9).y));
 ${viewportSolids ? 'if(u(9).w>1.5){return viewportSolid(p,vec2<u32>(position.xy),base);}' : ''}
 if(u(9).w>0.5){return analyticGradientBatch(p,base,count);}
 var hit=false;var acc=vec4<f32>(0.);
 var local=vec4<f32>(0.);var group=0.;var open=false;var touched=false;var shape=0.;
 for(var i=0u;i<48u;i=i+1u){
  if(i>=count){break;}
  let item=base+i*6u;let path=solidData[item];let info=solidData[item+1u];let extra=solidData[item+2u];
  let colour=solidData[item+3u];let place=solidData[item+4u];let tail=solidData[item+5u];
  let write=vec4<f32>(place.y,place.z,place.w,tail.x);
  if(tail.y==0.){
   if(open&&touched){
    if(!hit){acc=integerSample(sourceA,p,u(1));hit=true;}
    var carried=1.;if(u(4).w>0.5){carried=mulRN(carried,at(sourceC,p,u(3)).a);}
    acc=over(acc,mulRN4(local,vec4<f32>(carried)),0);
   }
   open=false;touched=false;local=vec4<f32>(0.);shape=0.;
   if(any(p<write.xy)||any(p>=write.xy+write.zw)){continue;}
   let coverage=analyticCoverageAt(p,path,info,extra);
   let sampled=analyticCovered(colour,place.x,coverage);
   var factor=1.;if(u(4).w>0.5){factor=mulRN(factor,at(sourceC,p,u(3)).a);}
   if(!hit){acc=integerSample(sourceA,p,u(1));hit=true;}
   acc=over(acc,mulRN4(sampled,vec4<f32>(factor)),0);
  }else{
   if(!open||tail.y!=group){
    if(open&&touched){
     if(!hit){acc=integerSample(sourceA,p,u(1));hit=true;}
     var previous=1.;if(u(4).w>0.5){previous=mulRN(previous,at(sourceC,p,u(3)).a);}
     acc=over(acc,mulRN4(local,vec4<f32>(previous)),0);
    }
    open=true;group=tail.y;touched=false;local=vec4<f32>(0.);shape=0.;
   }
   if(any(p<write.xy)||any(p>=write.xy+write.zw)){continue;}
   touched=true;
   let coverage=analyticCoverageAt(p,path,info,extra);
   if(tail.z==1.||tail.z==2.){shape=coverage;}
   if(tail.z==2.){continue;}
   var clipped=coverage;
   if(info.z==2.){clipped=coverage*shape;}
   else if(info.z==3.){clipped=coverage*(1.-shape);}
   local=over(local,mulRN4(analyticCovered(colour,place.x,clipped),vec4<f32>(1.)),0);
  }
 }
 if(open&&touched){
  if(!hit){acc=integerSample(sourceA,p,u(1));hit=true;}
  var flushFactor=1.;if(u(4).w>0.5){flushFactor=mulRN(flushFactor,at(sourceC,p,u(3)).a);}
  acc=over(acc,mulRN4(local,vec4<f32>(flushFactor)),0);
 }
 if(!hit){if(u(9).z>0.5){return integerSample(sourceA,p,u(1));}return at(sourceA,p,u(1));}
 return acc;
}
`
  if (exactIdentities && !displayMath) source = exactArithmeticIdentities(source)
  if (managed) source = scalarCoverageSource(source)
  if (displayMath) {
    source = replaceWgslBody(source, 'addRN', 'return a+b;')
    source = replaceWgslBody(source, 'mulRN', 'return a*b;')
    if (nativeDivision) {
      source = replaceWgslBody(source, 'divideRN', 'return a/b;')
      source = replaceWgslBody(source, 'sqrtRN', 'return sqrt(a);')
    }
    source = replaceWgslBody(source, 'bsCorner4', 'return a;')
  }
  return source
}

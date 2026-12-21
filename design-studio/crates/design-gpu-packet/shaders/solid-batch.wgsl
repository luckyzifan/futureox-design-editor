// Standalone instanced solid-batch shader. Physically separated from the
// general compositor, sampling, coverage64 and rational-filter modules so
// neither the compositor nor solid batches carry unreachable private arrays.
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
fn curvePointX(kind:i32,a:vec4<f32>,b:vec4<f32>,t:f32)->f32{
 if(kind==2){return a.x+a.z*cos(t)+b.x*sin(t);}
 let ab=mix(a.x,a.z,t);let bc=mix(a.z,b.x,t);let cd=mix(b.x,b.z,t);
 return mix(mix(ab,bc,t),mix(bc,cd,t),t);
}
fn curvePointY(kind:i32,a:vec4<f32>,b:vec4<f32>,t:f32)->f32{
 if(kind==2){return a.y+a.w*cos(t)+b.y*sin(t);}
 let ab=mix(a.y,a.w,t);let bc=mix(a.w,b.y,t);let cd=mix(b.y,b.w,t);
 return mix(mix(ab,bc,t),mix(bc,cd,t),t);
}
fn curvePoint(kind:i32,a:vec4<f32>,b:vec4<f32>,t:f32)->vec2<f32>{
 return vec2<f32>(curvePointX(kind,a,b,t),curvePointY(kind,a,b,t));
}
fn windingFor(point:vec2<f32>,span:vec2<f32>,bands:vec2<f32>)->i32{
 var winding=0;var first=u32(span.x);var count=u32(span.y);
 if(bands.y>0.){let band=curves[u32(bands.x)+u32(clamp(floor(point.y/16.),0.,bands.y-1.))];first=u32(band.x);count=u32(band.y);}
 for(var i=0u;i<count;i=i+1u){var base=first+i*4u;if(bands.y>0.){base=u32(curves[first+i/4u][i%4u]);}
  let range=curves[base+3u];
  if(point.y<range.z||point.y>=range.w){continue;}
  let segmentInfo=curves[base];let a=curves[base+1u];
  let kind=i32(segmentInfo.x);
  if(kind==0){
   let minX=min(a.x,a.z);let maxX=max(a.x,a.z);
   let guard=max(1e-4,(abs(a.x)+abs(a.z))*1.9073486e-6);
   if(maxX+guard<=point.x){continue;}
   if(minX-guard>point.x){winding=winding+i32(segmentInfo.y);continue;}
   let dy=a.w-a.y;let side=(a.z-a.x)*(point.y-a.y)-(point.x-a.x)*dy;
   if((dy>0.&&side>0.)||(dy<0.&&side<0.)){winding=winding+i32(segmentInfo.y);}
   continue;
  }
  let b=curves[base+2u];
  if(kind==1&&range.x>=0.&&range.y<=1.){
   let minX=min(min(a.x,a.z),min(b.x,b.z));let maxX=max(max(a.x,a.z),max(b.x,b.z));
   let guard=max(1e-4,max(abs(minX),abs(maxX))*1.9073486e-6);
   if(maxX+guard<=point.x){continue;}
   if(minX-guard>point.x){winding=winding+i32(segmentInfo.y);continue;}
  }
  if(kind==2){
   let rx=abs(a.z)+abs(b.x);let minX=a.x-rx;let maxX=a.x+rx;
   let guard=max(1e-4,max(abs(minX),abs(maxX))*1.9073486e-6);
   if(maxX+guard<=point.x){continue;}
   if(minX-guard>point.x){winding=winding+i32(segmentInfo.y);continue;}
  }
  var lo=0.;var hi=1.;
  for(var n=0;n<26;n=n+1){
   let mid=(lo+hi)*0.5;let qy=curvePointY(kind,a,b,mix(range.x,range.y,mid));
   if((qy<point.y)==(segmentInfo.y>0.)){lo=mid;}else{hi=mid;}
  }
  let x=curvePointX(kind,a,b,mix(range.x,range.y,(lo+hi)*0.5));
  if(x>point.x){winding=winding+i32(segmentInfo.y);}
 }
 return winding;
}
var<private> solidAreaProgram:u32;
fn cvFetch(index:u32)->vec4<f32>{return curves[solidAreaProgram+index];}
fn cvSampleIndex()->i32{return 0;}
fn solidAreaCovered(pixel:vec2<i32>,sample:u32,base:u32)->bool{
 solidAreaProgram=base;
 return sampleCoverage(pixel,sample)>=0.5;
}
fn solidAreaCoveredWithHeader(pixel:vec2<i32>,sample:u32,header:vec4<f32>)->bool{
 return sampleCoverageWithHeader(pixel,sample,header)>=0.5;
}
struct SolidVertex { @builtin(position) position:vec4<f32>, @location(0) @interpolate(flat) item:u32 }
struct SolidPlanes { @location(0) plane0:vec4<f32>, @location(1) plane1:vec4<f32>, @location(2) plane2:vec4<f32>, @location(3) plane3:vec4<f32> }
@vertex fn solidQuad(@builtin(vertex_index) vertex:u32,@builtin(instance_index) instance:u32)->SolidVertex {
 let corners=array<vec2<f32>,6>(vec2<f32>(0,0),vec2<f32>(1,0),vec2<f32>(0,1),vec2<f32>(0,1),vec2<f32>(1,0),vec2<f32>(1,1));
 let item=u32(u(9).x)+instance*5u;let r=solidData[item+4u];let p=(r.xy+corners[vertex]*r.zw-u(0).xy)/u(0).zw;
 var out:SolidVertex;out.position=vec4<f32>(p.x*2.-1.,1.-p.y*2.,0.,1.);out.item=item;return out;
}
@fragment fn solidFragment(input:SolidVertex)->@location(0) vec4<f32>{
 let p=input.position.xy+u(0).xy;
 let offsets=array<vec2<f32>,4>(vec2<f32>(0.375,0.125),vec2<f32>(0.875,0.375),vec2<f32>(0.125,0.625),vec2<f32>(0.625,0.875));
 let r=solidData[input.item];let shapeInfo=solidData[input.item+1u];let q=p-r.xy-0.5+offsets[u32(u(9).y)];var inside=false;
 let area=shapeInfo.w>=4.;
 // Interval-program instances apply the clip as the same alpha multiply the
 // ordinary mask pipeline uses; rectangle/winding instances keep the
 // historical >=0.5 test.
 if(!area&&u(4).w>0.5&&at(sourceC,p,u(3)).a<0.5){discard;}
 if(area){inside=solidAreaCovered(vec2<i32>(floor(p-r.xy)),u32(u(9).y),u32(shapeInfo.x));}
 else if(shapeInfo.w>=2.){let b=solidData[input.item+2u];inside=all(q>=b.xy)&&all(q<b.zw);}
 else {let bands=vec2<f32>(max(0.,shapeInfo.z),select(0.,ceil(r.w/16.),shapeInfo.z>=0.));let w=windingFor(q,shapeInfo.xy,bands);inside=select(w!=0,abs(w)%2!=0,(u32(shapeInfo.w)&1u)!=0u);}
 if(!inside){discard;}
 var color=solidData[input.item+3u];
 if(area&&u(4).w>0.5){let coverage=at(sourceC,p,u(3)).a;if(coverage<=0.){discard;}color=color*coverage;}
 return color;
}
// Evaluate winding for all four coherent MSAA sample points in one curves[]
// traversal whenever all four points fall in the same 16-pixel band (100% of
// integer-aligned paths). Produces 0-ULP identical results to 4x windingFor.
fn segmentWindingForPoint(point:vec2<f32>,kind:i32,dir:i32,a:vec4<f32>,b:vec4<f32>,range:vec4<f32>)->i32{
 if(point.y<range.z||point.y>=range.w){return 0;}
 if(kind==0){
  let minX=min(a.x,a.z);let maxX=max(a.x,a.z);
  let guard=max(1e-4,(abs(a.x)+abs(a.z))*1.9073486e-6);
  if(maxX+guard<=point.x){return 0;}
  if(minX-guard>point.x){return dir;}
  let dy=a.w-a.y;let side=(a.z-a.x)*(point.y-a.y)-(point.x-a.x)*dy;
  if((dy>0.&&side>0.)||(dy<0.&&side<0.)){return dir;}
  return 0;
 }
 if(kind==1&&range.x>=0.&&range.y<=1.){
  let minX=min(min(a.x,a.z),min(b.x,b.z));let maxX=max(max(a.x,a.z),max(b.x,b.z));
  let guard=max(1e-4,max(abs(minX),abs(maxX))*1.9073486e-6);
  if(maxX+guard<=point.x){return 0;}
  if(minX-guard>point.x){return dir;}
 }
 if(kind==2){
  let rx=abs(a.z)+abs(b.x);let minX=a.x-rx;let maxX=a.x+rx;
  let guard=max(1e-4,max(abs(minX),abs(maxX))*1.9073486e-6);
  if(maxX+guard<=point.x){return 0;}
  if(minX-guard>point.x){return dir;}
 }
 var lo=0.;var hi=1.;
 for(var n=0;n<26;n=n+1){
  let mid=(lo+hi)*0.5;let qy=curvePointY(kind,a,b,mix(range.x,range.y,mid));
  if((qy<point.y)==(dir>0)){lo=mid;}else{hi=mid;}
 }
 let x=curvePointX(kind,a,b,mix(range.x,range.y,(lo+hi)*0.5));
 if(x>point.x){return dir;}
 return 0;
}
fn windingFor4(baseQ:vec2<f32>,offsets:array<vec2<f32>,4>,span:vec2<f32>,bands:vec2<f32>,planeMask:vec4<bool>)->vec4<i32>{
 let q0=baseQ+offsets[0];let q1=baseQ+offsets[1];let q2=baseQ+offsets[2];let q3=baseQ+offsets[3];
 var first=u32(span.x);var count=u32(span.y);
 if(bands.y>0.){
  let b0=u32(clamp(floor(q0.y/16.),0.,bands.y-1.));
  let b3=u32(clamp(floor(q3.y/16.),0.,bands.y-1.));
  if(b0!=b3){
   return vec4<i32>(
    select(0,windingFor(q0,span,bands),planeMask.x),
    select(0,windingFor(q1,span,bands),planeMask.y),
    select(0,windingFor(q2,span,bands),planeMask.z),
    select(0,windingFor(q3,span,bands),planeMask.w),
   );
  }
  let band=curves[u32(bands.x)+b0];first=u32(band.x);count=u32(band.y);
 }
 let minY=q0.y;let maxY=q3.y;
 var w=vec4<i32>(0);
 for(var i=0u;i<count;i=i+1u){
  var base=first+i*4u;if(bands.y>0.){base=u32(curves[first+i/4u][i%4u]);}
  let range=curves[base+3u];
  if(maxY<range.z||minY>=range.w){continue;}
  let segmentInfo=curves[base];let a=curves[base+1u];
  let kind=i32(segmentInfo.x);let dir=i32(segmentInfo.y);
  var b=vec4<f32>(0.);if(kind!=0){b=curves[base+2u];}
  if(planeMask.x){w.x=w.x+segmentWindingForPoint(q0,kind,dir,a,b,range);}
  if(planeMask.y){w.y=w.y+segmentWindingForPoint(q1,kind,dir,a,b,range);}
  if(planeMask.z){w.z=w.z+segmentWindingForPoint(q2,kind,dir,a,b,range);}
  if(planeMask.w){w.w=w.w+segmentWindingForPoint(q3,kind,dir,a,b,range);}
 }
 return w;
}
fn solidAreaPlane(tex:texture_2d<f32>,p:vec2<f32>,rect:vec4<f32>,clip:bool,color:vec4<f32>,covered:bool)->vec4<f32>{
 if(!covered){return vec4<f32>(0);}
 if(!clip){return color;}
 // Same unrounded alpha multiply mode 16 applies to the clip mask.
 return color*at(tex,p,rect).a;
}
@fragment fn solidPlanesFragment(input:SolidVertex)->SolidPlanes {
 let p=input.position.xy+u(0).xy;
 let offsets=array<vec2<f32>,4>(vec2<f32>(0.375,0.125),vec2<f32>(0.875,0.375),vec2<f32>(0.125,0.625),vec2<f32>(0.625,0.875));
 let r=solidData[input.item];let shapeInfo=solidData[input.item+1u];let bounds=solidData[input.item+2u];
 let color=solidData[input.item+3u];let clip=u(4).w>0.5;var out:SolidPlanes;
 if(shapeInfo.w>=4.){
  let pixel=vec2<i32>(floor(p-r.xy));solidAreaProgram=u32(shapeInfo.x);
  let header:vec4<f32>=cvFetch(0u);
  out.plane0=solidAreaPlane(sourceA,p,u(1),clip,color,solidAreaCoveredWithHeader(pixel,0u,header));
  out.plane1=solidAreaPlane(sourceB,p,u(2),clip,color,solidAreaCoveredWithHeader(pixel,1u,header));
  out.plane2=solidAreaPlane(sourceC,p,u(3),clip,color,solidAreaCoveredWithHeader(pixel,2u,header));
  out.plane3=solidAreaPlane(sourceD,p,u(1),clip,color,solidAreaCoveredWithHeader(pixel,3u,header));
  return out;
 }
 let baseQ=p-r.xy-0.5;
 let c0=!clip||at(sourceA,p,u(1)).a>=0.5;
 let c1=!clip||at(sourceB,p,u(2)).a>=0.5;
 let c2=!clip||at(sourceC,p,u(3)).a>=0.5;
 let c3=!clip||at(sourceD,p,u(1)).a>=0.5;
 if(shapeInfo.w>=2.){
  out.plane0=select(vec4<f32>(0),color,c0&&all(baseQ+offsets[0]>=bounds.xy)&&all(baseQ+offsets[0]<bounds.zw));
  out.plane1=select(vec4<f32>(0),color,c1&&all(baseQ+offsets[1]>=bounds.xy)&&all(baseQ+offsets[1]<bounds.zw));
  out.plane2=select(vec4<f32>(0),color,c2&&all(baseQ+offsets[2]>=bounds.xy)&&all(baseQ+offsets[2]<bounds.zw));
  out.plane3=select(vec4<f32>(0),color,c3&&all(baseQ+offsets[3]>=bounds.xy)&&all(baseQ+offsets[3]<bounds.zw));
  return out;
 }
 let planeMask=vec4<bool>(c0,c1,c2,c3);
 if(!any(planeMask)){
  out.plane0=vec4<f32>(0);out.plane1=vec4<f32>(0);out.plane2=vec4<f32>(0);out.plane3=vec4<f32>(0);
  return out;
 }
 let bands=vec2<f32>(max(0.,shapeInfo.z),select(0.,ceil(r.w/16.),shapeInfo.z>=0.));
 let w=windingFor4(baseQ,offsets,shapeInfo.xy,bands,planeMask);
 let odd=(u32(shapeInfo.w)&1u)!=0u;
 out.plane0=select(vec4<f32>(0),color,c0&&select(w.x!=0,abs(w.x)%2!=0,odd));
 out.plane1=select(vec4<f32>(0),color,c1&&select(w.y!=0,abs(w.y)%2!=0,odd));
 out.plane2=select(vec4<f32>(0),color,c2&&select(w.z!=0,abs(w.z)%2!=0,odd));
 out.plane3=select(vec4<f32>(0),color,c3&&select(w.w!=0,abs(w.w)%2!=0,odd));
 return out;
}

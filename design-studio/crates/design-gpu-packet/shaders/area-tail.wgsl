
struct AreaParams { values:array<vec4<f32>,64> }
@group(0) @binding(0) var<uniform> params:AreaParams;
@group(0) @binding(4) var<storage,read> curves:array<vec4<f32>>;
fn cvFetch(index:u32)->vec4<f32>{return curves[u32(params.values[9].x)+index];}
fn cvSampleIndex()->i32{return i32(params.values[9].z);}
@vertex fn areaQuad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.-1.,1.-y*2.,0.,1.);}
@fragment fn areaFragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{return vec4<f32>(areaCoverage(vec2<i32>(floor(p.xy))));}
struct AreaPlanes { @location(0) plane0:vec4<f32>, @location(1) plane1:vec4<f32>, @location(2) plane2:vec4<f32>, @location(3) plane3:vec4<f32> }
@fragment fn areaPlanesFragment(@builtin(position) p:vec4<f32>)->AreaPlanes{
 let pixel:vec2<i32>=vec2<i32>(floor(p.xy));
 let header:vec4<f32>=cvFetch(0u);
 var c:vec4<f32>=vec4<f32>(0.);
 if(header.x!=2.&&pixel.x>=0&&pixel.y>=0&&f32(pixel.x)<header.z&&f32(pixel.y)<header.w){
  if(header.x==3.||header.x==4.||header.x==5.){c=sampleCoverage4WithHeader(pixel,header);}
  else{c=vec4<f32>(areaCoverage(pixel));}
 }
 var out:AreaPlanes;
 out.plane0=vec4<f32>(c.x);out.plane1=vec4<f32>(c.y);out.plane2=vec4<f32>(c.z);out.plane3=vec4<f32>(c.w);
 return out;
}

// Analytic continuous interval-program coverage. Requires coverage64.wgsl,
// sample-coverage.wgsl, and exact binary32 addRN.
fn cvAxis(pixel:i32,range:vec4<f32>,left:vec2<u32>,right:vec2<u32>)->vec3<u32>{
 let lo:i32=i32(range.x);let hi:i32=i32(range.y);
 if(pixel<lo||pixel>hi){return vec3<u32>(0);}
 if(pixel==lo&&pixel==hi){return cvWidth(u32(range.w-range.z),right,left);}
 if(pixel==lo){return cvWidth(u32(1.-range.z),vec2<u32>(0),left);}
 if(pixel==hi){return cvWidth(u32(range.w),right,vec2<u32>(0));}
 return vec3<u32>(0u,0x100000u,52u);
}
fn areaCoverage(pixel:vec2<i32>)->f32{
 let header:vec4<f32>=cvFetch(0u);
 if(header.x==2.){return 0.;}
 if(header.x==3.||header.x==4.||header.x==5.){
  let selected:i32=cvSampleIndex();if(selected>0){return sampleCoverage(pixel,u32(selected-1));}
  var sum:f32=0.;for(var i:u32=0u;i<4u;i=i+1u){sum=sum+sampleCoverage(pixel,i);}
  return sum*0.25;
 }
 if(header.x==1.){
  let x:vec3<u32>=cvAxis(pixel.x,cvFetch(1u),cvBits(cvFetch(3u)),cvBits(cvFetch(4u)));
  let y:vec3<u32>=cvAxis(pixel.y,cvFetch(2u),cvBits(cvFetch(5u)),cvBits(cvFetch(6u)));
  return cvProduct(x,y);
 }
 var sum:f32=0.;
 for(var row:u32=0u;row<8u;row=row+1u){
  let record:vec4<f32>=cvFetch(u32(header.y)+u32(pixel.y)*8u+row);
  let first:u32=u32(record.x);let count:u32=u32(record.y);
  for(var span:u32=firstSpan(pixel.x,first,count);span<count;span=span+1u){
   let index:u32=first+span*3u;let range:vec4<f32>=cvFetch(index);
   if(pixel.x<i32(range.x)){break;}
   if(pixel.x>i32(range.y)){continue;}
   let width:vec3<u32>=cvAxis(pixel.x,range,cvBits(cvFetch(index+1u)),cvBits(cvFetch(index+2u)));
   sum=addRN(sum,cvScaled(width.xy,width.z+3u));
  }
 }
 return clamp(sum,0.,1.);
}

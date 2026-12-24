// Sampled interval-program classification. cvFetch reads a vec4 relative to the
// program start; the embedding backend supplies the storage-buffer / texture
// adapter. Kept physically separate from coverage64/area so sampled passes and
// solid batches never allocate or spill the 35-word analytic scratch array.
fn cvBits(v:vec4<f32>)->vec2<u32>{let a:vec4<u32>=vec4<u32>(v);return vec2<u32>(a.x|(a.y<<16u),a.z|(a.w<<16u));}
// Exact binary64 ordering at the fixed eighth-pixel sample locations.
fn sampleBits(offset:f32,upper:f32)->vec2<u32>{
 let bits:u32=bitcast<u32>(offset-upper);let mantissa:u32=bits&0x7fffffu;
 return vec2<u32>(mantissa<<29u,(bits&0x80000000u)|((((bits>>23u)&255u)+896u)<<20u)|(mantissa>>3u));
}
fn compare64(a:vec2<u32>,b:vec2<u32>)->i32{
 if(a.x==b.x&&a.y==b.y){return 0;}
 let negative:bool=(a.y>>31u)!=0u;let otherNegative:bool=(b.y>>31u)!=0u;
 if(negative!=otherNegative){if(negative){return -1;}return 1;}
 var less:bool=a.y<b.y||(a.y==b.y&&a.x<b.x);
 if(negative){less=!less;}if(less){return -1;}return 1;
}
// Only an endpoint pixel needs the corresponding binary64 residual.
fn sampleInside(pixel:i32,offset:f32,range:vec4<f32>,firstEndpoint:u32)->bool{
 let lo:i32=i32(range.x);let hi:i32=i32(range.y);
 if(pixel<lo||pixel>hi){return false;}
 if(pixel==lo&&compare64(sampleBits(offset,range.z),cvBits(cvFetch(firstEndpoint)))<0){return false;}
 if(pixel==hi&&compare64(sampleBits(offset,range.w),cvBits(cvFetch(firstEndpoint+1u)))>=0){return false;}
 return true;
}
fn sampleOffset(index:u32)->vec2<f32>{
 if(index==0u){return vec2<f32>(0.375,0.125);}if(index==1u){return vec2<f32>(0.875,0.375);}
 if(index==2u){return vec2<f32>(0.125,0.625);}return vec2<f32>(0.625,0.875);
}
// Scanline intervals are ordered and disjoint. Locate the first interval
// whose integer right bound can touch this pixel; endpoint bits and the
// original accumulation order remain unchanged. Small rows avoid the search.
fn firstSpan(pixel:i32,first:u32,count:u32)->u32{
 if(count<16u){return 0u;}
 var lo:u32=0u;var hi:u32=count;
 while(lo<hi){let mid:u32=lo+((hi-lo)>>1u);
  let lt:bool=i32(cvFetch(first+mid*3u).y)<pixel;
  lo=select(lo,mid+1u,lt);hi=select(mid,hi,lt);
 }
 return lo;
}
fn spanWord(i:u32)->u32{return u32(cvFetch(i>>2u)[i&3u]);}
fn inPackedSpan(x:u32,span:u32,stride:u32)->bool{
 let start:u32=span/stride;let end:u32=span-start*stride;
 return x>=start&&x<end;
}
fn compactSampleRow(x:u32,row:i32,width:u32)->f32{
 if(row==0){return 0.;}if(row== -1){return 1.;}
 let stride:u32=width+1u;
 if(row<0){return select(0.,1.,inPackedSpan(x,u32(-row-2),stride));}
 // Spans encode `start * stride + end` with `0 <= start < end < stride`, so
 // `start <= x` iff `span < (x + 1) * stride`. Find the unique candidate via
 // division-free branchless upper-bound search, then run one division outside.
 let at:u32=u32(row);let key:u32=(x+1u)*stride;
 var lo:u32=0u;var hi:u32=spanWord(at);
 while(lo<hi){
  let mid:u32=lo+((hi-lo)>>1u);
  let lt:bool=spanWord(at+1u+mid)<key;
  lo=select(lo,mid+1u,lt);hi=select(mid,hi,lt);
 }
 if(lo==0u){return 0.;}
 let cand:u32=spanWord(at+lo);
 let start:u32=cand/stride;let end:u32=cand-start*stride;
 return select(0.,1.,x<end);
}
fn compactSample(pixel:vec2<i32>,index:u32,width:u32)->f32{
 let row:i32=i32(cvFetch(1u+u32(pixel.y))[index]);
 return compactSampleRow(u32(pixel.x),row,width);
}
fn sampleCoverageWithHeader(pixel:vec2<i32>,index:u32,header:vec4<f32>)->f32{
 let offset:vec2<f32>=sampleOffset(index);
 if(header.x==5.){return compactSample(pixel,index,u32(header.z));}
 if(header.x==4.){
  if(sampleInside(pixel.x,offset.x,cvFetch(1u),3u)&&sampleInside(pixel.y,offset.y,cvFetch(2u),5u)){return 1.;}return 0.;
 }
 let record:vec4<f32>=cvFetch(u32(header.y)+u32(pixel.y)*4u+index);
 if(record.z>0.5&&pixel.x>=0&&pixel.x+1<i32(header.z)){return 1.;}
 for(var span:u32=firstSpan(pixel.x,u32(record.x),u32(record.y));span<u32(record.y);span=span+1u){
  let at:u32=u32(record.x)+span*3u;let range:vec4<f32>=cvFetch(at);
  if(pixel.x<i32(range.x)){break;}
  if(pixel.x>i32(range.y)){continue;}
  if(sampleInside(pixel.x,offset.x,range,at+1u)){return 1.;}
 }
 return 0.;
}
fn sampleCoverage4WithHeader(pixel:vec2<i32>,header:vec4<f32>)->vec4<f32>{
 if(header.x==5.){
  let width:u32=u32(header.z);let row:vec4<f32>=cvFetch(1u+u32(pixel.y));let x:u32=u32(pixel.x);
  return vec4<f32>(
   compactSampleRow(x,i32(row[0]),width),
   compactSampleRow(x,i32(row[1]),width),
   compactSampleRow(x,i32(row[2]),width),
   compactSampleRow(x,i32(row[3]),width));
 }
 if(header.x==4.){
  let xr:vec4<f32>=cvFetch(1u);let yr:vec4<f32>=cvFetch(2u);
  let xl:i32=i32(xr.x);let xh:i32=i32(xr.y);let yl:i32=i32(yr.x);let yh:i32=i32(yr.y);
  if(pixel.x<xl||pixel.x>xh||pixel.y<yl||pixel.y>yh){return vec4<f32>(0.);}
  if(pixel.x>xl&&pixel.x<xh&&pixel.y>yl&&pixel.y<yh){return vec4<f32>(1.);}
  let o0:vec2<f32>=sampleOffset(0u);let o1:vec2<f32>=sampleOffset(1u);
  let o2:vec2<f32>=sampleOffset(2u);let o3:vec2<f32>=sampleOffset(3u);
  return vec4<f32>(
   select(0.,1.,sampleInside(pixel.x,o0.x,xr,3u)&&sampleInside(pixel.y,o0.y,yr,5u)),
   select(0.,1.,sampleInside(pixel.x,o1.x,xr,3u)&&sampleInside(pixel.y,o1.y,yr,5u)),
   select(0.,1.,sampleInside(pixel.x,o2.x,xr,3u)&&sampleInside(pixel.y,o2.y,yr,5u)),
   select(0.,1.,sampleInside(pixel.x,o3.x,xr,3u)&&sampleInside(pixel.y,o3.y,yr,5u)));
 }
 return vec4<f32>(
  sampleCoverageWithHeader(pixel,0u,header),
  sampleCoverageWithHeader(pixel,1u,header),
  sampleCoverageWithHeader(pixel,2u,header),
  sampleCoverageWithHeader(pixel,3u,header));
}
fn sampleCoverage(pixel:vec2<i32>,index:u32)->f32{
 return sampleCoverageWithHeader(pixel,index,cvFetch(0u));
}

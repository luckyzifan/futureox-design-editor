@group(0) @binding(0) var<uniform> config:ByteTentConfig;
@group(0) @binding(1) var sourceAlpha:texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> prefixes:array<vec4<u32>>;
var<workgroup> sums:array<u32,256>;
var<workgroup> moments:array<vec2<u32>,256>;
var<workgroup> blockTotalSum:u32;
var<workgroup> blockTotalMoment:vec2<u32>;
fn btLoadAlpha(along:u32,length:u32,cross:i32,crossLength:i32,horizontal:bool)->u32{
 if(along>=length||cross<0||cross>=crossLength){return 0u;}
 let pixel=select(vec2<i32>(cross,i32(along)),vec2<i32>(i32(along),cross),horizontal);
 return u32(round(textureLoad(sourceAlpha,pixel,0).a*255.));
}
// 4x per-thread coarsened Blelloch exclusive scan (1024 pixels/block):
// cuts barriers per 1024 pixels from 76 (Hillis-Steele 256) to 18 and reduces
// shared-memory arithmetic by 16x while keeping 0-ULP integer exactness.
@compute @workgroup_size(256) fn scanByteTent(@builtin(workgroup_id) group:vec3<u32>,@builtin(local_invocation_index) lane:u32){
 let horizontal=config.settings.y==0u;let length=select(config.dims.y,config.dims.x,horizontal);
 let line=group.x;if(line>=config.settings.w){return;}
 let cross=i32(line+config.settings.z)+select(config.offsets.x,config.offsets.y,horizontal);
 let crossLength=i32(select(config.dims.x,config.dims.y,horizontal));
 let rowOffset=line*length;
 var carrySum=0u;var carryMoment=vec2<u32>(0u);
 for(var block=0u;block<length;block=block+1024u){
  let base=block+lane*4u;
  let a0=btLoadAlpha(base,length,cross,crossLength,horizontal);
  let a1=btLoadAlpha(base+1u,length,cross,crossLength,horizontal);
  let a2=btLoadAlpha(base+2u,length,cross,crossLength,horizontal);
  let a3=btLoadAlpha(base+3u,length,cross,crossLength,horizontal);
  let s0=a0;let s1=s0+a1;let s2=s1+a2;let s3=s2+a3;
  let m0=btMul(a0,base);
  let m1=btAdd(m0,btMul(a1,base+1u));
  let m2=btAdd(m1,btMul(a2,base+2u));
  let m3=btAdd(m2,btMul(a3,base+3u));
  sums[lane]=s3;moments[lane]=m3;
  workgroupBarrier();
  for(var stride=1u;stride<256u;stride=stride<<1u){
   let idx=(lane+1u)*(stride<<1u)-1u;
   if(idx<256u){
    sums[idx]=sums[idx]+sums[idx-stride];
    moments[idx]=btAdd(moments[idx],moments[idx-stride]);
   }
   workgroupBarrier();
  }
  if(lane==0u){
   blockTotalSum=sums[255];blockTotalMoment=moments[255];
   sums[255]=0u;moments[255]=vec2<u32>(0u);
  }
  workgroupBarrier();
  for(var stride=128u;stride>=1u;stride=stride>>1u){
   let idx=(lane+1u)*(stride<<1u)-1u;
   if(idx<256u){
    let left=idx-stride;
    let ts=sums[left];let tm=moments[left];
    sums[left]=sums[idx];moments[left]=moments[idx];
    sums[idx]=sums[idx]+ts;moments[idx]=btAdd(moments[idx],tm);
   }
   workgroupBarrier();
  }
  let laneSum=carrySum+sums[lane];
  let laneMoment=btAdd(carryMoment,moments[lane]);
  if(base<length){prefixes[rowOffset+base]=vec4<u32>(laneSum+s0,0u,btAdd(laneMoment,m0));}
  if(base+1u<length){prefixes[rowOffset+base+1u]=vec4<u32>(laneSum+s1,0u,btAdd(laneMoment,m1));}
  if(base+2u<length){prefixes[rowOffset+base+2u]=vec4<u32>(laneSum+s2,0u,btAdd(laneMoment,m2));}
  if(base+3u<length){prefixes[rowOffset+base+3u]=vec4<u32>(laneSum+s3,0u,btAdd(laneMoment,m3));}
  carrySum=carrySum+blockTotalSum;
  carryMoment=btAdd(carryMoment,blockTotalMoment);
  workgroupBarrier();
 }
}

@group(0) @binding(0) var<uniform> config:ByteTentConfig;
@group(0) @binding(1) var sourceAlpha:texture_2d<f32>;
@group(0) @binding(2) var<storage,read_write> prefixes:array<vec4<u32>>;
// Double-buffered ping-pong workgroup scan keeps the running prefix in
// registers and cuts barriers from 19 to 10 per 256-pixel block (6 KiB total).
var<workgroup> sumsA:array<u32,256>;
var<workgroup> sumsB:array<u32,256>;
var<workgroup> momentsA:array<vec2<u32>,256>;
var<workgroup> momentsB:array<vec2<u32>,256>;
@compute @workgroup_size(256) fn scanByteTent(@builtin(workgroup_id) group:vec3<u32>,@builtin(local_invocation_index) lane:u32){
 let horizontal=config.settings.y==0u;let length=select(config.dims.y,config.dims.x,horizontal);
 let line=group.x;if(line>=config.settings.w){return;}
 let cross=i32(line+config.settings.z)+select(config.offsets.x,config.offsets.y,horizontal);
 let crossLength=i32(select(config.dims.x,config.dims.y,horizontal));
 var carrySum=0u;var carryMoment=vec2<u32>(0u);
 for(var block=0u;block<length;block=block+256u){
  let along=block+lane;var alpha=0u;
  if(along<length&&cross>=0&&cross<crossLength){
   let pixel=select(vec2<i32>(cross,i32(along)),vec2<i32>(i32(along),cross),horizontal);
   alpha=u32(round(textureLoad(sourceAlpha,pixel,0).a*255.));
  }
  var ownSum=alpha;var ownMoment=btMul(alpha,along);
  sumsA[lane]=ownSum;momentsA[lane]=ownMoment;workgroupBarrier();
  // Four paired ping-pong passes cover distances 1, 2, 4, 8, 16, 32, 64, 128
  // with one barrier per step instead of two.
  for(var d=1u;d<128u;d=d*4u){
   if(lane>=d){ownSum=ownSum+sumsA[lane-d];ownMoment=btAdd(ownMoment,momentsA[lane-d]);}
   sumsB[lane]=ownSum;momentsB[lane]=ownMoment;workgroupBarrier();
   let d2=d*2u;
   if(lane>=d2){ownSum=ownSum+sumsB[lane-d2];ownMoment=btAdd(ownMoment,momentsB[lane-d2]);}
   sumsA[lane]=ownSum;momentsA[lane]=ownMoment;workgroupBarrier();
  }
  if(along<length){let moment=btAdd(carryMoment,ownMoment);prefixes[line*length+along]=vec4<u32>(carrySum+ownSum,0u,moment);}
  let totalSum=sumsA[255];let totalMoment=momentsA[255];
  workgroupBarrier();
  carrySum=carrySum+totalSum;carryMoment=btAdd(carryMoment,totalMoment);
 }
}

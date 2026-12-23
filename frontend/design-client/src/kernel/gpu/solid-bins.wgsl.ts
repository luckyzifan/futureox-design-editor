import { areaCoverageWgsl } from './area-shader'

const records = /* wgsl */ `
struct Params { values:array<vec4<f32>,64> }
struct Solid {
  bounds:vec4<i32>,
  mask:vec4<i32>,
  paint:vec4<u32>,
}
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var<storage,read> records:array<Solid>;
`

// Each bin represents the original order as a pair of 32-bit masks. One
// invocation owns each bin, so insertion order never depends on atomics.
// A compacted work item owns one nonoverlapping screen rectangle. Its
// position in this list has no bearing on the paint order inside that bin.
export function solidBinningSource(indirect: boolean) {
  return records + (indirect ? `
struct Draw { vertices:u32, instances:atomic<u32>, firstVertex:u32, firstInstance:u32 }
@group(0) @binding(3) var<storage,read_write> visibleBins:array<u32>;
@group(0) @binding(4) var<storage,read_write> args:Draw;
var<workgroup> wgCount:atomic<u32>;
var<workgroup> wgBase:u32;
` : '') + /* wgsl */ `
@group(0) @binding(2) var<storage,read_write> bins:array<vec2<u32>>;
var<workgroup> sharedBounds:array<vec4<i32>,64>;
@compute @workgroup_size(8,8) fn bin(
  @builtin(global_invocation_id) index:vec3<u32>,
  @builtin(local_invocation_id) localId:vec3<u32>,
) {
  let start=u32(params.values[9].x);
  let count=min(u32(params.values[9].y),64u);
  let lane=localId.y*8u+localId.x;
  if(lane<count) {
    sharedBounds[lane]=records[start+lane].bounds;
  }
  ${indirect ? 'if(lane==0u) { atomicStore(&wgCount,0u); }' : ''}
  workgroupBarrier();
  let grid=vec2<u32>(params.values[9].zw);
  let inBounds=all(index.xy<grid);
  var mask0=0u;var mask1=0u;
  var slot=0u;
  ${indirect ? 'var visible=false; var localSlot=0u;' : ''}
  if(inBounds) {
    let lo=vec2<i32>(params.values[0].xy)+vec2<i32>(index.xy)*16;
    let hi=lo+vec2<i32>(16);
    for(var i=0u;i<count;i++) {
      let bounds=sharedBounds[i];
      if(all(bounds.xy<hi)&&all(bounds.zw>lo)) {
        if(i<32u){mask0|=1u<<i;}else{mask1|=1u<<(i-32u);}
      }
    }
    let mask=vec2<u32>(mask0,mask1);
    slot=index.y*grid.x+index.x;
    bins[slot]=mask;
    ${indirect ? `
    if(slot==0u) { args.vertices=6u; }
    // Only a driver-certified zero base permits empty tiles to stay clear.
    if(params.values[10].x==0. || any(mask!=vec2<u32>(0u))) {
      visible=true;
      localSlot=atomicAdd(&wgCount,1u);
    }` : ''}
  }
  ${indirect ? `
  workgroupBarrier();
  if(lane==0u) {
    let n=atomicLoad(&wgCount);
    if(n>0u) { wgBase=atomicAdd(&args.instances,n); }
  }
  workgroupBarrier();
  if(visible) {
    visibleBins[wgBase+localSlot]=slot;
  }` : ''}
}
`
}

export const solidBinVertices = /* wgsl */ `
@group(0) @binding(5) var<storage,read> visibleBins:array<u32>;
@vertex fn tileQuad(@builtin(vertex_index) i:u32,@builtin(instance_index) j:u32)->@builtin(position) vec4<f32> {
  let slot=visibleBins[j];
  let columns=u32(params.values[9].z);
  let origin=vec2<u32>(slot%columns,slot/columns)*16u;
  let corners=array<vec2<u32>,6>(vec2<u32>(0,0),vec2<u32>(1,0),vec2<u32>(0,1),
                                 vec2<u32>(0,1),vec2<u32>(1,0),vec2<u32>(1,1));
  let size=params.values[0].zw;
  let uv=min(vec2<f32>(origin+corners[i]*16u),size)/size;
  return vec4<f32>(uv.x*2.-1.,1.-uv.y*2.,0.,1.);
}
`

export const solidBinShadeWgsl = areaCoverageWgsl + records + /* wgsl */ `
@group(0) @binding(2) var<storage,read> bins:array<vec2<u32>>;
@group(0) @binding(3) var<storage,read> curves:array<vec4<f32>>;
@group(0) @binding(4) var base:texture_2d<f32>;
var<private> programFirst:u32;
fn cvFetch(i:u32)->vec4<f32> { return curves[programFirst+i]; }
fn cvSampleIndex()->i32 { return 0; }
@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32> {
  return vec4<f32>(f32((i<<1u)&2u)*2.-1.,1.-f32(i&2u)*2.,0.,1.);
}
fn canonicalZero(v:vec4<f32>)->vec4<f32> {
  let bits=bitcast<vec4<u32>>(v);
  return bitcast<vec4<f32>>(select(bits,vec4<u32>(0u),(bits&vec4<u32>(0x7fffffffu))==vec4<u32>(0u)));
}
fn paint(index:u32,p:vec2<i32>,dst:vec4<f32>)->vec4<f32> {
  let item=records[index];
  if(any(p<item.bounds.xy)||any(p>=item.bounds.zw)) { return dst; }
  programFirst=item.paint.w;
  let coverage=areaCoverage(p-item.mask.xy);
  if(coverage<=0.) { return dst; }
  let src=canonicalZero(mulRN4(vec4<f32>(bitcast<vec3<f32>>(item.paint.xyz),1.),vec4<f32>(coverage)));
  if(dst.a<=0.) { return src; }
  return addRN4(src,mulRN4(dst,vec4<f32>(addRN(1.,-src.a))));
}
@fragment fn fragment(@builtin(position) pos:vec4<f32>)->@location(0) vec4<f32> {
  let local=vec2<i32>(floor(pos.xy));
  let p=local+vec2<i32>(params.values[0].xy);
  let bin=vec2<u32>(local)/16u;
  let membership=bins[bin.y*u32(params.values[9].z)+bin.x];
  var dst=canonicalZero(textureLoad(base,min(local,vec2<i32>(textureDimensions(base))-1),0));
  let start=u32(params.values[9].x);
  for(var word=0u;word<2u;word++) {
    var remaining=membership[word];
    while(remaining!=0u) {
      let bit=firstTrailingBit(remaining);
      dst=paint(start+word*32u+bit,p,dst);
      remaining &= remaining-1u;
    }
  }
  return dst;
}
`

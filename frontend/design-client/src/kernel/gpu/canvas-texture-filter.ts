/** Display-only WebGPU shader for procedural seed-0 texture displacement.
 * Evaluates the exact Metal gradient-noise graph captured in Rust's
 * `texture_noise.rs` directly on the GPU instead of building and uploading a
 * dense RGBA32F CPU displacement texture per node/tile.
 *
 * Strictly gated on explicit opt-in (`VITE_DESIGN_CANVAS_TEXTURE_PROCEDURAL === '1'`)
 * and SDR WebGPU canvas presentation (`!readback && present && managed && !hdr &&
 * !displayMath && !softwareRaster && !displayFilters &&
 * VITE_DESIGN_CANVAS_BLUR_FLOAT !== '0'`). All default display, PNG, readback,
 * export, HDR, displayMath, and software outputs retain the exact CPU field +
 * mode 8 path. */
export const canvasTextureWgsl = `struct Params {values:array<vec4<f32>,64>}
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var sourceA:texture_2d<f32>;
@group(0) @binding(2) var sourceB:texture_2d<f32>;
@group(0) @binding(3) var sourceC:texture_2d<f32>;
fn u(i:u32)->vec4<f32>{return params.values[i];}

const COORD_X:f32=bitcast<f32>(0x414fd639u);
const COORD_Y:f32=bitcast<f32>(0x429c774cu);
const MODULUS:f32=bitcast<f32>(0x40490fd0u);
const INV_MODULUS:f32=1.0/MODULUS;
const SCRAMBLE_SCALE:f32=bitcast<f32>(0x43db45ccu);
const SCRAMBLE_OFFSET:f32=bitcast<f32>(0x3fddb3d0u);
const WEIGHT_SCALE_X:f32=bitcast<f32>(0x3fcf1b9bu);
const WEIGHT_SCALE_Y:f32=bitcast<f32>(0x3f1e3737u);
const WEIGHT_OFFSET_X:f32=bitcast<f32>(0x4192c28fu)+312.0;
const WEIGHT_OFFSET_Y:f32=bitcast<f32>(0x41ac5810u)+312.0;
const DIR0:vec2<f32>=vec2<f32>(bitcast<f32>(0x4146b852u),bitcast<f32>(0x429c75c3u));
const DIR1:vec2<f32>=vec2<f32>(bitcast<f32>(0xc19fd70au),bitcast<f32>(0x41f9ae14u));

fn seedPlan(channel:u32,octave:u32)->vec3<f32>{
 if(channel==0u){
  if(octave==0u){return vec3<f32>(bitcast<f32>(1027342336u),bitcast<f32>(1059454976u),bitcast<f32>(1049067520u));}
  if(octave==1u){return vec3<f32>(bitcast<f32>(1049919488u),bitcast<f32>(1043595264u),bitcast<f32>(1060601856u));}
  return vec3<f32>(bitcast<f32>(1060896768u),bitcast<f32>(1061158912u),bitcast<f32>(1045757952u));
 }
 if(octave==0u){return vec3<f32>(bitcast<f32>(1063487488u),bitcast<f32>(1058603008u),bitcast<f32>(1063845888u));}
 if(octave==1u){return vec3<f32>(bitcast<f32>(1058275328u),bitcast<f32>(1062141952u),bitcast<f32>(1062469632u));}
 return vec3<f32>(bitcast<f32>(1051721728u),bitcast<f32>(1058471936u),bitcast<f32>(1051721728u));
}

fn texGrad(point:vec2<f32>,channel:u32,octave:u32)->vec2<f32>{
 let plan=seedPlan(channel,octave);
 let phase=fma(point.y,COORD_Y,point.x*COORD_X);
 let cycles=floor(phase*INV_MODULUS);
 let remainder=fma(-cycles,MODULUS,phase);
 let wave=sin(remainder*2.71828);
 let scramble=fract(fma(wave,SCRAMBLE_SCALE,SCRAMBLE_OFFSET));
 let seedScale=plan.x*scramble;
 let w0=fma(seedScale,WEIGHT_SCALE_X,WEIGHT_OFFSET_X);
 let c0=DIR0*plan.y;
 let arg0=(fma(point.y,c0.y,point.x*c0.x)*0.25)*0.25;
 let prod0=sin(arg0)*w0;
 let r0=2.0*((prod0-0.5)-floor(prod0));
 let w1=fma(seedScale,WEIGHT_SCALE_Y,WEIGHT_OFFSET_Y);
 let c1=DIR1*plan.z;
 let arg1=(fma(point.y,c1.y,point.x*c1.x)*0.25)*0.25;
 let prod1=sin(arg1)*w1;
 let r1=2.0*((prod1-0.5)-floor(prod1));
 let sq=fma(r1,r1,r0*r0);
 let invLen=select(0.0,inverseSqrt(sq),sq>0.0);
 return vec2<f32>(r0*invLen,r1*invLen);
}

fn texPerlin(point:vec2<f32>,channel:u32,octave:u32)->f32{
 let base=floor(point);
 let f=point-base;
 let ease=f*f*(3.0-2.0*f);
 let g00=texGrad(base,channel,octave);
 let g10=texGrad(base+vec2<f32>(1.0,0.0),channel,octave);
 let g01=texGrad(base+vec2<f32>(0.0,1.0),channel,octave);
 let g11=texGrad(base+vec2<f32>(1.0,1.0),channel,octave);
 let v00=fma(f.y,g00.y,f.x*g00.x);
 let v10=fma(f.y,g10.y,(f.x-1.0)*g10.x);
 let v01=fma(f.y-1.0,g01.y,f.x*g01.x);
 let v11=fma(f.y-1.0,g11.y,(f.x-1.0)*g11.x);
 let upper=fma(v10-v00,ease.x,v00);
 let lower=fma(v11-v01,ease.x,v01);
 return fma(lower-upper,ease.y,upper);
}

fn texAt(p:vec2<f32>)->vec4<f32>{
 let q=vec2<i32>(floor(p));
 let size=vec2<i32>(u(1u).zw);
 if(any(q<vec2<i32>(0))||any(q>=size)){return vec4<f32>(0.0);}
 return textureLoad(sourceA,q,0);
}

fn texSample(p:vec2<f32>,delta:vec2<f32>)->vec4<f32>{
 let fl=floor(delta);
 let base=p+fl;
 let k=delta-fl;
 let a=texAt(base);
 let b=texAt(base+vec2<f32>(1.0,0.0));
 let c=texAt(base+vec2<f32>(0.0,1.0));
 let d=texAt(base+vec2<f32>(1.0,1.0));
 return mix(mix(a,b,k.x),mix(c,d,k.x),k.y);
}

@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{
 let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.0-1.0,1.0-y*2.0,0.0,1.0);
}

@fragment fn fragment(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let lp=position.xy;
 let inv=u(9u);
 let invT=u(10u);
 let cfg=u(11u);
 let mat=u(12u);
 let q=vec2<f32>(inv.x*lp.x+inv.z*lp.y+invT.x,inv.y*lp.x+inv.w*lp.y+invT.y);
 var delta=vec2<f32>(0.0);
 if(cfg.z>0.0){
  let basePoint=q*invT.zw;
  var off=vec2<f32>(0.0);
  for(var ch=0u;ch<2u;ch=ch+1u){
   var pos=basePoint;
   var amp=1.0;
   var sum=0.0;
   for(var oct=0u;oct<3u;oct=oct+1u){
    sum=sum+texPerlin(pos,ch,oct)*amp;
    pos=pos*2.0;
    amp=amp*0.5;
   }
   off[ch]=sum*cfg.z;
  }
  delta=vec2<f32>(mat.x*off.x+mat.z*off.y,mat.y*off.x+mat.w*off.y);
 }
 let srcP=lp+cfg.xy;
 let first=texSample(srcP,delta);
 if(cfg.w<0.5){return first;}
 let original=texAt(srcP);
 if((bitcast<u32>(original.a)&0x7fffffffu)==0u){return vec4<f32>(0.0);}
 let w0=select(0.0,pow(clamp(original.a,0.0,1.0),0.2),original.a>0.0);
 let w1=select(0.0,pow(clamp(first.a,0.0,1.0),0.2),first.a>0.0);
 let shifted=texSample(srcP,delta*(w0*w1));
 if(shifted.a>0.0){return shifted;}
 return original;
}
`

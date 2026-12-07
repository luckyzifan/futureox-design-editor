// One invocation-private scratch arena, reinitialized for every width.
var<private> cvWords:array<u32,35>;
// Coverage arithmetic for scanline interval geometry. Endpoints are binary64
// fractions in [0,1], encoded low/high u32. Preserve the CPU's binary64
// subtraction/multiplication boundary, followed by binary32 RNE. No f64 GPU
// extension, float32 endpoint downgrade, native fusion, or CPU mask upload.
fn cvScaled(value:vec2<u32>,bits:u32)->f32{
 if(all(value==vec2<u32>(0))){return 0.;}
 var top:u32=highestBit(value.x);if(value.y!=0u){top=32u+highestBit(value.y);}
 let exponent:i32=i32(top)-i32(bits)+127;
 if(exponent<=0){
  if(bits<=149u){return bitcast<f32>(value.x<<(149u-bits));}
  let shift:u32=bits-149u;var q:u32=0u;var guard:bool=false;var sticky:bool=false;
  if(shift>64u){return 0.;}
  if(shift==64u){guard=(value.y&0x80000000u)!=0u;sticky=value.x!=0u||(value.y&0x7fffffffu)!=0u;}
  else if(shift>=32u){
   let s:u32=shift-32u;q=value.y>>s;
   if(s==0u){guard=(value.x&0x80000000u)!=0u;sticky=(value.x&0x7fffffffu)!=0u;}
   else{guard=(value.y&(1u<<(s-1u)))!=0u;sticky=value.x!=0u||(value.y&((1u<<(s-1u))-1u))!=0u;}
  }else{q=(value.x>>shift)|(value.y<<(32u-shift));guard=(value.x&(1u<<(shift-1u)))!=0u;sticky=(value.x&((1u<<(shift-1u))-1u))!=0u;}
  if(guard&&(sticky||(q&1u)!=0u)){q=q+1u;}return bitcast<f32>(q);
 }
 return scaledPositive64(value,bits);
}
// Result = (lo | hi<<32) / 2^bits, correctly rounded to binary64 first.
fn cvWidth(integer:u32,right:vec2<u32>,left:vec2<u32>)->vec3<u32>{

 for(var j:u32=0u;j<35u;j=j+1u){cvWords[j]=0u;}
 for(var term:u32=0u;term<3u;term=term+1u){
  var bits:vec2<u32>=vec2<u32>(0);if(term==0u&&integer!=0u){bits=vec2<u32>(0u,0x3ff00000u);}else if(term==1u){bits=right;}else if(term==2u){bits=left;}
  let negative:bool=((bits.y>>31u)!=0u)!=(term==2u);
  let exponent:u32=(bits.y>>20u)&2047u;
  let mantissa:vec2<u32>=vec2<u32>(bits.x,(bits.y&0xfffffu)|select(0u,0x100000u,exponent!=0u));
  let shift:u32=max(exponent,1u)-1u;let offset:u32=shift%32u;
  for(var part:u32=0u;part<4u;part=part+1u){
   var index:u32=shift/32u+part/2u;var value:u32=mantissa[part/2u]<<offset;
   if((part&1u)!=0u){if(offset==0u){continue;}index=index+1u;value=mantissa[part/2u]>>(32u-offset);}
   while(index<35u&&value!=0u){let old:u32=cvWords[index];if(negative){cvWords[index]=old-value;value=select(0u,1u,old<value);}else{cvWords[index]=old+value;value=select(0u,1u,cvWords[index]<old);}index=index+1u;}
  }
 }
 var last:u32=35u;for(var j:u32=0u;j<35u;j=j+1u){if(cvWords[j]!=0u){last=j;}}
 if(last==35u){return vec3<u32>(0);}
 var top:u32=last*32u+highestBit(cvWords[last]);
 // Inputs/areas are nonnegative and <=1. Values below half the minimum
 // binary32 subnormal remain zero after multiplying another width <=1.
 if(top<924u){return vec3<u32>(0);}
 let shift:u32=top-52u;let index:u32=shift/32u;let offset:u32=shift%32u;
 var lo:u32=cvWords[index]>>offset;var hi:u32=cvWords[index+1u]>>offset;
 if(offset!=0u){lo=lo|(cvWords[index+1u]<<(32u-offset));hi=hi|(cvWords[index+2u]<<(32u-offset));}
 let guard:u32=shift-1u;let guardBit:bool=(cvWords[guard/32u]&(1u<<(guard%32u)))!=0u;
 var sticky:bool=(cvWords[guard/32u]&((1u<<(guard%32u))-1u))!=0u;
 for(var j:u32=0u;j<guard/32u;j=j+1u){sticky=sticky||cvWords[j]!=0u;}
 if(guardBit&&(sticky||(lo&1u)!=0u)){let old:u32=lo;lo=lo+1u;if(lo<old){hi=hi+1u;}}
 if(hi>=0x200000u){lo=(lo>>1u)|(hi<<31u);hi=hi>>1u;top=top+1u;}
 return vec3<u32>(lo,hi,1126u-top);
}
fn cvDifference(right:vec2<u32>,left:vec2<u32>)->vec3<u32>{return cvWidth(0u,right,left);}
fn cvProduct(a:vec3<u32>,b:vec3<u32>)->f32{
 if(all(a.xy==vec2<u32>(0))||all(b.xy==vec2<u32>(0))){return 0.;}
 let p00:vec2<u32>=wideMultiply(a.x,b.x);
 let p01:vec2<u32>=wideMultiply(a.x,b.y);
 let p10:vec2<u32>=wideMultiply(a.y,b.x);
 let p11:vec2<u32>=wideMultiply(a.y,b.y);
 let w0:u32=p00.x;
 let s1a:u32=p00.y+p01.x;let c1a:u32=select(0u,1u,s1a<p00.y);
 let w1:u32=s1a+p10.x;let c1:u32=c1a+select(0u,1u,w1<s1a);
 let s2a:u32=p01.y+p10.y;let c2a:u32=select(0u,1u,s2a<p01.y);
 let s2b:u32=s2a+p11.x;let c2b:u32=c2a+select(0u,1u,s2b<s2a);
 let w2:u32=s2b+c1;let c2:u32=c2b+select(0u,1u,w2<s2b);
 let w3:u32=p11.y+c2;
 var top:u32=96u+highestBit(w3);
 let shift:u32=top-52u;let offset:u32=shift-32u;
 var lo:u32=(w1>>offset)|(w2<<(32u-offset));
 var hi:u32=(w2>>offset)|(w3<<(32u-offset));
 let guard:bool=(w1&(1u<<(offset-1u)))!=0u;
 let sticky:bool=w0!=0u||(w1&((1u<<(offset-1u))-1u))!=0u;
 if(guard&&(sticky||(lo&1u)!=0u)){let old:u32=lo;lo=lo+1u;if(lo<old){hi=hi+1u;}}
 var bits:u32=a.z+b.z-shift;
 if(hi>=0x200000u){lo=(lo>>1u)|(hi<<31u);hi=hi>>1u;bits=bits-1u;}
 return cvScaled(vec2<u32>(lo,hi),bits);
}

// Q48 integer enclosure, not approximate rendering. sourceC packet:
// [0x38345143, reach, 48, 0], then floor(w*2^48) as low/high u32 per distance.
// w lies in [q,q+1]*2^-48. A finite binary32 sample is sign*m*2^(e-150),
// e=max(rawExponent,1). For exponent span <=40, <=1025 products with
// m<2^24 and q+1<=2^48+1 have absolute partial sums <2^124. Four signed
// u32 limbs cannot overflow. Endpoint RNE is integer-only. Return a value
// ONLY when both endpoints have identical finite binary32 bits; otherwise
// caller executes its existing full rational filter. No native float error
// estimate, TwoSum, FMA, rounding mode, or subnormal arithmetic is assumed.

fn rfCertifiedLoad(index:u32,dimensions:vec2<u32>)->u32 {
 var point:vec2<i32>=vec2<i32>(i32(index),0);
 if(dimensions.y>1u){point=vec2<i32>(i32(index%dimensions.x),i32(index/dimensions.x));}
 let bytes:vec4<u32>=vec4<u32>(round(textureLoad(sourceC,point,0)*255.));
 return bytes.x|(bytes.y<<8u)|(bytes.z<<16u)|(bytes.w<<24u);
}
fn rfCertifiedSource(point:vec2<f32>)->vec4<f32> {
 var p:vec2<f32>=point;
 if(u(9).z>0.5){p=clamp(p,u(1).xy+0.5,u(1).xy+u(1).zw-0.5);}
 let q:vec2<i32>=vec2<i32>(floor(p-u(1).xy));
 if(any(q<vec2<i32>(0))||any(q>=vec2<i32>(u(1).zw))){return vec4<f32>(0);}
 return textureLoad(sourceA,q,0);
}
fn cfAdd(acc:vec4<u32>,mantissa:u32,low:u32,high:u32,shift:u32,negative:bool)->vec4<u32> {
 let a:vec2<u32>=bsMultiply(low,mantissa);let b:vec2<u32>=bsMultiply(high,mantissa);
 let middle:u32=a.y+b.x;
 let product:vec3<u32>=vec3<u32>(a.x,middle,b.y+select(0u,1u,middle<a.y));
 // The caller proves shift <= 40. Assemble the shifted 72-bit product
 // once, then add/subtract all four limbs in registers with a fixed carry chain.
 // The enclosure bound (<2^124) excludes signed overflow.
 let offset:u32=shift%32u;
 var words:vec4<u32>=vec4<u32>(product.x<<offset,product.y<<offset,product.z<<offset,0u);
 if(offset!=0u){words=words|vec4<u32>(0u,product.x>>(32u-offset),product.y>>(32u-offset),product.z>>(32u-offset));}
 if(shift>=32u){words=vec4<u32>(0u,words.xyz);}
 var carry:u32=select(0u,1u,negative);
 var part0:u32=words.x;if(negative){part0=~part0;}
 let sum0:u32=acc.x+part0;let next0:u32=sum0+carry;
 carry=select(0u,1u,sum0<acc.x||next0<sum0);
 var part1:u32=words.y;if(negative){part1=~part1;}
 let sum1:u32=acc.y+part1;let next1:u32=sum1+carry;
 carry=select(0u,1u,sum1<acc.y||next1<sum1);
 var part2:u32=words.z;if(negative){part2=~part2;}
 let sum2:u32=acc.z+part2;let next2:u32=sum2+carry;
 carry=select(0u,1u,sum2<acc.z||next2<sum2);
 var part3:u32=words.w;if(negative){part3=~part3;}
 let sum3:u32=acc.w+part3;let next3:u32=sum3+carry;
 return vec4<u32>(next0,next1,next2,next3);
}
// The two coefficient endpoints differ by exactly one Q48 unit. Accumulate
// the positive enclosure width separately instead of multiplying every tap by
// q and q+1. The admitted span + ceil(log2(taps)) <= 51 keeps the positive width
// below 75 bits, including up to 4097 taps.
fn cfAddWidth(width:vec3<u32>,mantissa:u32,shift:u32)->vec3<u32> {
 var low:u32=0u;var high:u32=0u;
 if(shift>=32u){high=mantissa<<(shift-32u);}
 else{low=mantissa<<shift;if(shift!=0u){high=mantissa>>(32u-shift);}}
 let next0:u32=width.x+low;
 let sum1:u32=width.y+high;let next1:u32=sum1+select(0u,1u,next0<width.x);
 let next2:u32=width.z+select(0u,1u,sum1<width.y||next1<sum1);
 return vec3<u32>(next0,next1,next2);
}
fn cfRound(val:vec4<u32>,quantum:i32)->u32 {
 var work:vec4<u32>=val;
 let negative:bool=(work.w&0x80000000u)!=0u;
 if(negative){
  let n0:u32=~work.x+1u;let c0:u32=select(0u,1u,n0==0u);
  let n1:u32=~work.y+c0;let c1:u32=select(0u,1u,c0!=0u&&n1==0u);
  let n2:u32=~work.z+c1;let c2:u32=select(0u,1u,c1!=0u&&n2==0u);
  work=vec4<u32>(n0,n1,n2,~work.w+c2);
 }
 var last:u32=4u;var topWord:u32=0u;
 if(work.w!=0u){last=3u;topWord=work.w;}else if(work.z!=0u){last=2u;topWord=work.z;}else if(work.y!=0u){last=1u;topWord=work.y;}else if(work.x!=0u){last=0u;topWord=work.x;}
 if(last==4u){return 0u;}
 let top:i32=i32(last*32u+bsHigh(topWord));
 let exponent:i32=top+quantum;
 let unit:i32=max(exponent-23,-149);let shift:i32=unit-quantum;
 var mantissa:u32=0u;
 if(shift<=0){mantissa=work.x<<u32(-shift);}
 else if(shift<128){
  let index:u32=u32(shift)/32u;let offset:u32=u32(shift)%32u;
  var loWord:u32=work.w;var hiWord:u32=0u;
  if(index==0u){loWord=work.x;hiWord=work.y;}else if(index==1u){loWord=work.y;hiWord=work.z;}else if(index==2u){loWord=work.z;hiWord=work.w;}
  mantissa=loWord>>offset;
  if(offset!=0u){mantissa=mantissa|(hiWord<<(32u-offset));}
  let guard:u32=u32(shift)-1u;let gIndex:u32=guard/32u;let bit:u32=guard%32u;
  var gWord:u32=work.w;var lowSticky:bool=(work.x|work.y|work.z)!=0u;
  if(gIndex==0u){gWord=work.x;lowSticky=false;}else if(gIndex==1u){gWord=work.y;lowSticky=work.x!=0u;}else if(gIndex==2u){gWord=work.z;lowSticky=(work.x|work.y)!=0u;}
  let guardBit:bool=(gWord&(1u<<bit))!=0u;
  let sticky:bool=((gWord&((1u<<bit)-1u))!=0u)||lowSticky;
  if(guardBit&&(sticky||(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 }
 var rawExponent:u32=0u;if(exponent>=-126){rawExponent=u32(exponent+127);}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;rawExponent=rawExponent+1u;}
 if(rawExponent==0u&&mantissa>=0x800000u){rawExponent=1u;}
 let sign:u32=select(0u,0x80000000u,negative);
 if(rawExponent>=255u){return sign|0x7f800000u;}
 return sign|(rawExponent<<23u)|(mantissa&0x7fffffu);
}
fn rfCertifiedChannel(point:vec2<f32>,axis:vec2<f32>,channel:u32)->vec2<u32> {
 let dimensions:vec2<u32>=vec2<u32>(textureDimensions(sourceC,0));
 let reach:u32=rfCertifiedLoad(1u,dimensions);let wide:bool=rfCertifiedLoad(3u,dimensions)==64u;
 if(rfCertifiedLoad(0u,dimensions)!=0x38345143u||rfCertifiedLoad(2u,dimensions)!=48u||reach>2048u){return vec2<u32>(0u,0u);}
 var minimum:u32=255u;var maximum:u32=0u;var first:u32=0u;var same:bool=true;
 for(var tap:i32=-i32(reach);tap<=i32(reach);tap=tap+1){
  let bits:u32=bitcast<u32>(rfCertifiedSource(point+axis*f32(tap))[channel]);
  let exponent:u32=(bits>>23u)&255u;
  if(exponent==255u){return vec2<u32>(0u,0u);}
  let canonical:u32=select(bits,0u,(bits&0x7fffffffu)==0u);
  if(tap==-i32(reach)){first=canonical;}else{same=same&&(first==canonical);}
  if((bits&0x7fffffffu)!=0u){minimum=min(minimum,max(exponent,1u));maximum=max(maximum,max(exponent,1u));}
 }
 if(same||maximum==0u){return vec2<u32>(first,1u);}
 if(maximum-minimum>min(40u,51u-(bsHigh(2u*reach)+1u))){return vec2<u32>(0u,0u);}
 var lowerAcc:vec4<u32>=vec4<u32>(0u);var widthAcc:vec3<u32>=vec3<u32>(0u);
 // Accumulate center tap (k=0) once, then symmetric pairs (-k, +k) sharing a
 // single Q48 coefficient load. Modulo-2^128 integer sums are exact and commutative.
 let centerBits:u32=bitcast<u32>(rfCertifiedSource(point)[channel]);
 let centerExp:u32=(centerBits>>23u)&255u;
 let centerMant:u32=(centerBits&0x7fffffu)|select(0u,0x800000u,centerExp!=0u);
 if(centerMant!=0u){
  let rawLow:u32=rfCertifiedLoad(4u,dimensions);let rawHigh:u32=rfCertifiedLoad(5u,dimensions);
  let low:u32=select(rawLow,(rawLow>>16u)|(rawHigh<<16u),wide);let high:u32=select(rawHigh,rawHigh>>16u,wide);
  if(high>65536u||(high==65536u&&low!=0u)){return vec2<u32>(0u,0u);}
  let upperLow:u32=low+1u;let upperHigh:u32=high+select(0u,1u,upperLow==0u);
  let shift:u32=max(centerExp,1u)-minimum;let negative:bool=(centerBits>>31u)!=0u;
  if(negative){lowerAcc=cfAdd(lowerAcc,centerMant,upperLow,upperHigh,shift,true);}
  else{lowerAcc=cfAdd(lowerAcc,centerMant,low,high,shift,false);}
  widthAcc=cfAddWidth(widthAcc,centerMant,shift);
 }
 for(var k:u32=1u;k<=reach;k=k+1u){
  let delta:vec2<f32>=axis*f32(k);
  let negBits:u32=bitcast<u32>(rfCertifiedSource(point-delta)[channel]);
  let posBits:u32=bitcast<u32>(rfCertifiedSource(point+delta)[channel]);
  let negExp:u32=(negBits>>23u)&255u;let posExp:u32=(posBits>>23u)&255u;
  let negMant:u32=(negBits&0x7fffffu)|select(0u,0x800000u,negExp!=0u);
  let posMant:u32=(posBits&0x7fffffu)|select(0u,0x800000u,posExp!=0u);
  if((negMant|posMant)==0u){continue;}
  let at:u32=4u+2u*k;
  let rawLow:u32=rfCertifiedLoad(at,dimensions);let rawHigh:u32=rfCertifiedLoad(at+1u,dimensions);
  let low:u32=select(rawLow,(rawLow>>16u)|(rawHigh<<16u),wide);let high:u32=select(rawHigh,rawHigh>>16u,wide);
  if(high>65536u||(high==65536u&&low!=0u)){return vec2<u32>(0u,0u);}
  let upperLow:u32=low+1u;let upperHigh:u32=high+select(0u,1u,upperLow==0u);
  if(negMant!=0u){
   let shift:u32=max(negExp,1u)-minimum;let negative:bool=(negBits>>31u)!=0u;
   if(negative){lowerAcc=cfAdd(lowerAcc,negMant,upperLow,upperHigh,shift,true);}
   else{lowerAcc=cfAdd(lowerAcc,negMant,low,high,shift,false);}
   widthAcc=cfAddWidth(widthAcc,negMant,shift);
  }
  if(posMant!=0u){
   let shift:u32=max(posExp,1u)-minimum;let negative:bool=(posBits>>31u)!=0u;
   if(negative){lowerAcc=cfAdd(lowerAcc,posMant,upperLow,upperHigh,shift,true);}
   else{lowerAcc=cfAdd(lowerAcc,posMant,low,high,shift,false);}
   widthAcc=cfAddWidth(widthAcc,posMant,shift);
  }
 }
 // Upper = lower + sum(abs(sample)), in the shared Q48 integer quantum.
 // This is bit-for-bit the former per-tap upper sum, including cancellation.
 let u0:u32=widthAcc.x+lowerAcc.x;let c0:u32=select(0u,1u,u0<widthAcc.x);
 let s1:u32=widthAcc.y+lowerAcc.y;let u1:u32=s1+c0;let c1:u32=select(0u,1u,s1<widthAcc.y||u1<s1);
 let s2:u32=widthAcc.z+lowerAcc.z;let u2:u32=s2+c1;let c2:u32=select(0u,1u,s2<widthAcc.z||u2<s2);
 let upperAcc:vec4<u32>=vec4<u32>(u0,u1,u2,lowerAcc.w+c2);
 let lower:u32=cfRound(lowerAcc,i32(minimum)-198);let upper:u32=cfRound(upperAcc,i32(minimum)-198);
 return vec2<u32>(lower,select(0u,1u,lower==upper&&(lower&0x7f800000u)!=0x7f800000u));
}

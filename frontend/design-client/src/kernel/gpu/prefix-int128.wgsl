// Exact signed-128 operations and rational-to-binary32 rounding. Requires
// bsHigh and bsMultiply from sampling.wgsl. Arithmetic/rounding results are exact;
// native floating arithmetic only proposes an independently certified quotient.
alias PrefixInt = vec4<u32>;

// Register-only 4-limb arithmetic (zero dynamic vec4 indexing across Metal,
// DX12, Vulkan and WebGPU compilers).
fn prefix_add(a:PrefixInt,b:PrefixInt)->PrefixInt {
 let s0=a.x+b.x;let c0=select(0u,1u,s0<a.x);
 let t1=a.y+b.y;let s1=t1+c0;let c1=select(0u,1u,t1<a.y||s1<t1);
 let t2=a.z+b.z;let s2=t2+c1;let c2=select(0u,1u,t2<a.z||s2<t2);
 return PrefixInt(s0,s1,s2,a.w+b.w+c2);
}
fn prefix_sub(a:PrefixInt,b:PrefixInt)->PrefixInt {
 let d0=a.x-b.x;let r0=select(0u,1u,a.x<b.x);
 let t1=a.y-b.y;let d1=t1-r0;let r1=select(0u,1u,a.y<b.y||t1<r0);
 let t2=a.z-b.z;let d2=t2-r1;let r2=select(0u,1u,a.z<b.z||t2<r1);
 return PrefixInt(d0,d1,d2,a.w-b.w-r2);
}
fn prefix_neg(a:PrefixInt)->PrefixInt {
 let n0=~a.x+1u;let c0=select(0u,1u,n0==0u);
 let n1=~a.y+c0;let c1=select(0u,1u,c0!=0u&&n1==0u);
 let n2=~a.z+c1;let c2=select(0u,1u,c1!=0u&&n2==0u);
 return PrefixInt(n0,n1,n2,~a.w+c2);
}
fn prefix_mul_u32(a:PrefixInt,k:u32)->PrefixInt {
 let p0=bsMultiply(a.x,k);
 let p1=bsMultiply(a.y,k);let r1=p1.x+p0.y;let c1=p1.y+select(0u,1u,r1<p1.x);
 let p2=bsMultiply(a.z,k);let r2=p2.x+c1;let c2=p2.y+select(0u,1u,r2<p2.x);
 let r3=a.w*k+c2;
 return PrefixInt(p0.x,r1,r2,r3);
}
fn prefix_mul_i32(a:PrefixInt,k:i32)->PrefixInt {
 if(k<0){return prefix_neg(prefix_mul_u32(a,u32(-k)));}
 return prefix_mul_u32(a,u32(k));
}
fn prefix_mul(a:PrefixInt,b:PrefixInt)->PrefixInt {
 // Exact zero words contribute nothing modulo 2^128. Word shifts are pure
 // register swizzles; word 3 only depends on a.x * b.w modulo 2^128.
 var result=PrefixInt(0u);
 if(b.x!=0u){result=prefix_mul_u32(a,b.x);}
 if(b.y!=0u){let p=prefix_mul_u32(a,b.y);result=prefix_add(result,PrefixInt(0u,p.x,p.y,p.z));}
 if(b.z!=0u){let p=prefix_mul_u32(a,b.z);result=prefix_add(result,PrefixInt(0u,0u,p.x,p.y));}
 if(b.w!=0u){result=PrefixInt(result.x,result.y,result.z,result.w+a.x*b.w);}
 return result;
}
fn prefix_shl(a:PrefixInt,shift:u32)->PrefixInt {
 if(shift==0u){return a;}if(shift>=128u){return PrefixInt(0u);}
 let words=shift>>5u;let bits=shift&31u;
 var s=PrefixInt(0u);
 if(words==0u){s=a;}else if(words==1u){s=PrefixInt(0u,a.x,a.y,a.z);}else if(words==2u){s=PrefixInt(0u,0u,a.x,a.y);}else{s=PrefixInt(0u,0u,0u,a.x);}
 if(bits==0u){return s;}
 let inv=32u-bits;
 return PrefixInt(s.x<<bits,(s.y<<bits)|(s.x>>inv),(s.z<<bits)|(s.y>>inv),(s.w<<bits)|(s.z>>inv));
}
fn prefix_compare(a:PrefixInt,b:PrefixInt)->i32 {
 if(a.w!=b.w){return select(1,-1,a.w<b.w);}
 if(a.z!=b.z){return select(1,-1,a.z<b.z);}
 if(a.y!=b.y){return select(1,-1,a.y<b.y);}
 if(a.x!=b.x){return select(1,-1,a.x<b.x);}
 return 0;
}
fn prefix_high(a:PrefixInt)->i32 {
 if(a.w!=0u){return 96+i32(bsHigh(a.w));}
 if(a.z!=0u){return 64+i32(bsHigh(a.z));}
 if(a.y!=0u){return 32+i32(bsHigh(a.y));}
 if(a.x!=0u){return i32(bsHigh(a.x));}
 return -1;
}
// Exact finite binary32 to signed integer at quantum Emin-150. Call only after
// the complete line/channel admission proves finite values and span <=40.
fn prefix_sample(bits:u32,minimum:u32)->PrefixInt {
 let exponent=(bits>>23u)&255u;let mantissa=(bits&0x7fffffu)|select(0u,0x800000u,exponent!=0u);
 if(mantissa==0u){return PrefixInt(0u);}
 let value=prefix_shl(PrefixInt(mantissa,0u,0u,0u),max(exponent,1u)-minimum);
 if((bits&0x80000000u)!=0u){return prefix_neg(value);}return value;
}
struct PrefixDivision { remainder:PrefixInt, quotient:u32, accepted:u32 }
// Floating arithmetic proposes a quotient only. Every accepted result is
// independently certified with exact integers; an inaccurate estimate falls
// back to the existing bit-at-a-time division.
fn prefix_float(value:PrefixInt)->f32 {
 return f32(f32(f32(f32(value.w)*79228162514264337593543950336.0+
  f32(value.z)*18446744073709551616.0)+f32(value.y)*4294967296.0)+f32(value.x));
}
fn prefix_try_quotient(numerator:PrefixInt,divisor:PrefixInt,estimate:f32)->PrefixDivision {
 let declined=PrefixDivision(numerator,0u,0u);let dh=prefix_high(divisor);
 // N < 2^126, D < 2^103, q < 2^24 imply D*q < 2^127.
 // Thus multiplication and every bounded correction are exact in 128 bits.
 if(prefix_high(numerator)>125||dh<0||dh>102){return declined;}
 if(!(estimate>=0.0&&estimate<=16777216.0)){return declined;}
 var quotient=min(u32(estimate),16777215u);
 var product=prefix_mul_u32(divisor,quotient);
 for(var correction=0u;correction<=8u;correction=correction+1u){
  if(prefix_compare(product,numerator)>0){
   if(correction==8u||quotient==0u){return declined;}
   quotient=quotient-1u;product=prefix_sub(product,divisor);
  }else{
   let remainder=prefix_sub(numerator,product);
   if(prefix_compare(remainder,divisor)<0){return PrefixDivision(remainder,quotient,1u);}
   if(correction==8u||quotient==16777215u){return declined;}
   quotient=quotient+1u;product=prefix_add(product,divisor);
  }
 }
 return declined;
}
fn prefix_divide_fast(numerator:PrefixInt,divisor:PrefixInt)->PrefixDivision {
 let dh=prefix_high(divisor);
 if(prefix_high(numerator)>125||dh<0||dh>102){return PrefixDivision(numerator,0u,0u);}
 return prefix_try_quotient(numerator,divisor,prefix_float(numerator)/prefix_float(divisor));
}
// bits, accepted. Invalid protocol values decline; callers must use the old
// exact filter and count the decline, never treat its zero placeholder as data.
fn prefix_round_ratio(input:PrefixInt,denominator:u32,quantum:i32)->vec2<u32> {
 if(denominator==0u||denominator>1572864u||quantum < -149||quantum > 104){return vec2<u32>(0u);}
 if(all(input==PrefixInt(0u))){return vec2<u32>(0u,1u);}
 let sign=input.w&0x80000000u;var magnitude=input;if(sign!=0u){magnitude=prefix_neg(magnitude);}
 let divisorBase=PrefixInt(denominator,0u,0u,0u);
 var power=prefix_high(magnitude)-i32(bsHigh(denominator));
 if(power>=0){if(prefix_compare(magnitude,prefix_shl(divisorBase,u32(power)))<0){power=power-1;}}
 else{if(prefix_compare(prefix_shl(magnitude,u32(-power)),divisorBase)<0){power=power-1;}}
 var exponent=power+quantum;
 if(exponent>=128){return vec2<u32>(sign|0x7f800000u,1u);}
 let unit=max(exponent-23,-149);let shift=unit-quantum;
 if(shift>=128||shift<=-128){return vec2<u32>(0u);}
 var remainder=magnitude;var divisor=divisorBase;
 if(shift<0){remainder=prefix_shl(magnitude,u32(-shift));}else{divisor=prefix_shl(divisorBase,u32(shift));}
 var mantissa=0u;
 let candidate=prefix_divide_fast(remainder,divisor);
 if(candidate.accepted!=0u){remainder=candidate.remainder;mantissa=candidate.quotient;}else{
 for(var bit=23;bit>=0;bit=bit-1){let term=prefix_shl(divisor,u32(bit));
  if(prefix_compare(remainder,term)>=0){remainder=prefix_sub(remainder,term);mantissa=mantissa|(1u<<u32(bit));}
 }
 }
 let comparison=prefix_compare(prefix_shl(remainder,1u),divisor);
 if(comparison>0||(comparison==0&&(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;exponent=exponent+1;}
 if(exponent>=128){return vec2<u32>(sign|0x7f800000u,1u);}
 var rawExponent=0u;if(exponent>=-126){rawExponent=u32(exponent+127);}
 if(rawExponent==0u&&mantissa>=0x800000u){rawExponent=1u;}
 return vec2<u32>(sign|(rawExponent<<23u)|(mantissa&0x7fffffu),1u);
}

// Same nearest-even division for the exact coefficient packet's denominator.
// Admission bounds signed accumulation to 123 bits and denominator to 96;
// the extra guards also cover cancellation/subnormal normalization shifts.
fn prefix_round_wide(input:PrefixInt,divisorBase:PrefixInt,quantum:i32)->vec2<u32> {
 let dh=prefix_high(divisorBase);
 if(dh<0||dh>95||quantum < -149||quantum > 104){return vec2<u32>(0u);}
 if(all(input==PrefixInt(0u))){return vec2<u32>(0u,1u);}
 let sign=input.w&0x80000000u;var magnitude=input;if(sign!=0u){magnitude=prefix_neg(magnitude);}
 let mh=prefix_high(magnitude);var power=mh-dh;
 if(power>=0){if(prefix_compare(magnitude,prefix_shl(divisorBase,u32(power)))<0){power=power-1;}}
 else{if(prefix_compare(prefix_shl(magnitude,u32(-power)),divisorBase)<0){power=power-1;}}
 var exponent=power+quantum;
 if(exponent>=128){return vec2<u32>(sign|0x7f800000u,1u);}
 let unit=max(exponent-23,-149);let shift=unit-quantum;
 if(shift>=128||shift<=-128||mh+max(0,-shift)>125||dh+max(0,shift)+23>125){return vec2<u32>(0u);}
 var remainder=magnitude;var divisor=divisorBase;
 if(shift<0){remainder=prefix_shl(magnitude,u32(-shift));}else{divisor=prefix_shl(divisorBase,u32(shift));}
 var mantissa=0u;
 let candidate=prefix_divide_fast(remainder,divisor);
 if(candidate.accepted!=0u){remainder=candidate.remainder;mantissa=candidate.quotient;}else{
 for(var bit=23;bit>=0;bit=bit-1){let term=prefix_shl(divisor,u32(bit));
  if(prefix_compare(remainder,term)>=0){remainder=prefix_sub(remainder,term);mantissa=mantissa|(1u<<u32(bit));}}
 }
 let comparison=prefix_compare(prefix_shl(remainder,1u),divisor);
 if(comparison>0||(comparison==0&&(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;exponent=exponent+1;}
 if(exponent>=128){return vec2<u32>(sign|0x7f800000u,1u);}
 var rawExponent=0u;if(exponent>=-126){rawExponent=u32(exponent+127);}
 if(rawExponent==0u&&mantissa>=0x800000u){rawExponent=1u;}
 return vec2<u32>(sign|(rawExponent<<23u)|(mantissa&0x7fffffu),1u);
}

// Register-only exact binary64 coverage arithmetic (zero private scratch array).
// Endpoints are binary64 fractions in [0,1], encoded low/high u32. Preserve the
// CPU's binary64 subtraction/multiplication boundary, followed by binary32 RNE.
// No f64 GPU extension, float32 endpoint downgrade, native fusion, or CPU upload.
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
fn cvTop64(v:vec2<u32>)->u32{
 if(v.y!=0u){return 32u+highestBit(v.y);}
 return highestBit(v.x);
}
fn cvShl64(v:vec2<u32>,shift:u32)->vec2<u32>{
 if(shift==0u){return v;}
 if(shift>=32u){return vec2<u32>(0u,v.x<<(shift-32u));}
 return vec2<u32>(v.x<<shift,(v.y<<shift)|(v.x>>(32u-shift)));
}
fn cvDecodeTerm(bits:vec2<u32>,flipSign:bool)->vec4<u32>{
 let exponent:u32=(bits.y>>20u)&2047u;
 var mantissa:vec2<u32>=vec2<u32>(bits.x,(bits.y&0xfffffu)|select(0u,0x100000u,exponent!=0u));
 if(mantissa.x==0u&&mantissa.y==0u){return vec4<u32>(0u,0u,0u,0u);}
 let neg:bool=((bits.y>>31u)!=0u)!=flipSign;
 var top:u32=exponent+51u;
 if(exponent==0u){
  let t:u32=cvTop64(mantissa);
  mantissa=cvShl64(mantissa,52u-t);
  top=t;
 }
 return vec4<u32>(mantissa.x,mantissa.y,top,2u|select(0u,1u,neg));
}
fn cvTermLess(a:vec4<u32>,b:vec4<u32>)->bool{
 let anz:u32=a.w&2u;let bnz:u32=b.w&2u;
 if(anz!=bnz){return anz<bnz;}
 if(a.z!=b.z){return a.z<b.z;}
 if(a.y!=b.y){return a.y<b.y;}
 return a.x<b.x;
}
fn cvShl128(v:vec4<u32>,shift:u32)->vec4<u32>{
 if(shift==0u){return v;}
 let words:u32=shift>>5u;let bits:u32=shift&31u;
 var s:vec4<u32>=vec4<u32>(0u,0u,0u,0u);
 if(words==0u){s=v;}else if(words==1u){s=vec4<u32>(0u,v.x,v.y,v.z);}else if(words==2u){s=vec4<u32>(0u,0u,v.x,v.y);}else if(words==3u){s=vec4<u32>(0u,0u,0u,v.x);}
 if(bits==0u){return s;}
 let inv:u32=32u-bits;
 return vec4<u32>(s.x<<bits,(s.y<<bits)|(s.x>>inv),(s.z<<bits)|(s.y>>inv),(s.w<<bits)|(s.z>>inv));
}
fn cvAdd128(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 let s0:u32=a.x+b.x;let c0:u32=select(0u,1u,s0<a.x);
 let t1:u32=a.y+b.y;let s1:u32=t1+c0;let c1:u32=select(0u,1u,t1<a.y||s1<t1);
 let t2:u32=a.z+b.z;let s2:u32=t2+c1;let c2:u32=select(0u,1u,t2<a.z||s2<t2);
 let s3:u32=a.w+b.w+c2;
 return vec4<u32>(s0,s1,s2,s3);
}
fn cvSub128(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 let d0:u32=a.x-b.x;let r0:u32=select(0u,1u,a.x<b.x);
 let t1:u32=a.y-b.y;let d1:u32=t1-r0;let r1:u32=select(0u,1u,a.y<b.y||t1<r0);
 let t2:u32=a.z-b.z;let d2:u32=t2-r1;let r2:u32=select(0u,1u,a.z<b.z||t2<r1);
 let d3:u32=a.w-b.w-r2;
 return vec4<u32>(d0,d1,d2,d3);
}
fn cvGe128(a:vec4<u32>,b:vec4<u32>)->bool{
 if(a.w!=b.w){return a.w>b.w;}
 if(a.z!=b.z){return a.z>b.z;}
 if(a.y!=b.y){return a.y>b.y;}
 return a.x>=b.x;
}
fn cvTop128(v:vec4<u32>)->u32{
 if(v.w!=0u){return 96u+highestBit(v.w);}
 if(v.z!=0u){return 64u+highestBit(v.z);}
 if(v.y!=0u){return 32u+highestBit(v.y);}
 return highestBit(v.x);
}
fn cvIsZero128(v:vec4<u32>)->bool{
 return v.x==0u&&v.y==0u&&v.z==0u&&v.w==0u;
}
fn cvRound128(v:vec4<u32>,topLocal:u32,topAbs:i32,forceSticky:bool,tailBorrow:bool)->vec3<u32>{
 // Inputs/areas are nonnegative and <=1. Values below half the minimum
 // binary32 subnormal remain zero after multiplying another width <=1.
 if(topAbs<924){return vec3<u32>(0u,0u,0u);}
 var lo:u32=0u;var hi:u32=0u;var guardBit:bool=false;var sticky:bool=forceSticky;
 if(topLocal<=52u){
  let shifted:vec2<u32>=cvShl64(v.xy,52u-topLocal);
  lo=shifted.x;hi=shifted.y;
 }else{
  let shift:u32=topLocal-52u;
  let index:u32=shift>>5u;let offset:u32=shift&31u;
  var w0:u32=v.w;var w1:u32=0u;var w2:u32=0u;
  if(index==0u){w0=v.x;w1=v.y;w2=v.z;}else if(index==1u){w0=v.y;w1=v.z;w2=v.w;}else if(index==2u){w0=v.z;w1=v.w;}
  lo=w0>>offset;hi=w1>>offset;
  if(offset!=0u){
   lo=lo|(w1<<(32u-offset));
   hi=hi|(w2<<(32u-offset));
  }
  let guard:u32=shift-1u;let gw:u32=guard>>5u;let gb:u32=guard&31u;
  var gWord:u32=v.w;var lowSticky:bool=(v.x|v.y|v.z)!=0u;
  if(gw==0u){gWord=v.x;lowSticky=false;}else if(gw==1u){gWord=v.y;lowSticky=v.x!=0u;}else if(gw==2u){gWord=v.z;lowSticky=(v.x|v.y)!=0u;}
  guardBit=(gWord&(1u<<gb))!=0u;
  if(!sticky){
   sticky=((gWord&((1u<<gb)-1u))!=0u)||lowSticky;
  }
 }
 if(tailBorrow){guardBit=false;}
 if(guardBit&&(sticky||(lo&1u)!=0u)){
  let old:u32=lo;lo=lo+1u;if(lo<old){hi=hi+1u;}
 }
 var topOut:u32=u32(topAbs);
 if(hi>=0x200000u){lo=(lo>>1u)|(hi<<31u);hi=hi>>1u;topOut=topOut+1u;}
 return vec3<u32>(lo,hi,1126u-topOut);
}
// Result = (lo | hi<<32) / 2^bits, correctly rounded to binary64 first.
fn cvWidth(integer:u32,right:vec2<u32>,left:vec2<u32>)->vec3<u32>{
 var t0:vec4<u32>=vec4<u32>(0u,0u,0u,0u);
 if(integer!=0u){t0=vec4<u32>(0u,0x100000u,1074u,2u);}
 var t1:vec4<u32>=cvDecodeTerm(right,false);
 var t2:vec4<u32>=cvDecodeTerm(left,true);
 if(cvTermLess(t0,t1)){let tmp:vec4<u32>=t0;t0=t1;t1=tmp;}
 if(cvTermLess(t1,t2)){let tmp:vec4<u32>=t1;t1=t2;t2=tmp;}
 if(cvTermLess(t0,t1)){let tmp:vec4<u32>=t0;t0=t1;t1=tmp;}
 if((t0.w&2u)==0u){return vec3<u32>(0u,0u,0u);}
 if((t1.w&2u)==0u||t0.z>=t1.z+57u){
  if(t0.z<924u){return vec3<u32>(0u,0u,0u);}
  return vec3<u32>(t0.x,t0.y,1126u-t0.z);
 }
 let d0:u32=t0.z-t1.z;
 let a128:vec4<u32>=cvShl128(vec4<u32>(t0.x,t0.y,0u,0u),d0);
 let b128:vec4<u32>=vec4<u32>(t1.x,t1.y,0u,0u);
 let aNeg:bool=(t0.w&1u)!=0u;let bNeg:bool=(t1.w&1u)!=0u;
 var ab:vec4<u32>=vec4<u32>(0u,0u,0u,0u);
 if(aNeg==bNeg){ab=cvAdd128(a128,b128);}else{ab=cvSub128(a128,b128);}
 if(cvIsZero128(ab)){
  if((t2.w&2u)==0u||t2.z<924u){return vec3<u32>(0u,0u,0u);}
  return vec3<u32>(t2.x,t2.y,1126u-t2.z);
 }
 let abTopLocal:u32=cvTop128(ab);
 let q:i32=i32(t1.z)-52;
 if((t2.w&2u)==0u){return cvRound128(ab,abTopLocal,q+i32(abTopLocal),false,false);}
 let dq:u32=t1.z-t2.z;
 let cNeg:bool=(t2.w&1u)!=0u;
 if(abTopLocal+dq<=125u){
  let abShifted:vec4<u32>=cvShl128(ab,dq);
  let c128:vec4<u32>=vec4<u32>(t2.x,t2.y,0u,0u);
  var sum:vec4<u32>=vec4<u32>(0u,0u,0u,0u);
  if(aNeg==cNeg){sum=cvAdd128(abShifted,c128);}
  else if(cvGe128(abShifted,c128)){sum=cvSub128(abShifted,c128);}
  else{sum=cvSub128(c128,abShifted);}
  if(cvIsZero128(sum)){return vec3<u32>(0u,0u,0u);}
  let topLocal:u32=cvTop128(sum);
  return cvRound128(sum,topLocal,i32(t2.z)-52+i32(topLocal),false,false);
 }
 // |t2| is strictly more than 20 bits below ab's guard bit (abTopLocal > 52),
 // or ab already fits in 53 bits with |t2| >= 74 bits below ab's top bit.
 if(abTopLocal<=52u){return cvRound128(ab,abTopLocal,q+i32(abTopLocal),false,false);}
 if(aNeg==cNeg){return cvRound128(ab,abTopLocal,q+i32(abTopLocal),true,false);}
 let guard:u32=abTopLocal-53u;let gw:u32=guard>>5u;let gb:u32=guard&31u;
 let mask:u32=(1u<<gb)-1u;
 var tail:vec4<u32>=vec4<u32>(0u,0u,0u,0u);
 if(0u<gw){tail.x=ab.x;}else if(0u==gw){tail.x=ab.x&mask;}
 if(1u<gw){tail.y=ab.y;}else if(1u==gw){tail.y=ab.y&mask;}
 if(2u<gw){tail.z=ab.z;}else if(2u==gw){tail.z=ab.z&mask;}
 if(3u<gw){tail.w=ab.w;}else if(3u==gw){tail.w=ab.w&mask;}
 var forceSticky:bool=false;var tailBorrow:bool=false;
 if(cvIsZero128(tail)){tailBorrow=true;}
 else{
  let tailTopLocal:u32=cvTop128(tail);
  let tailTop:i32=q+i32(tailTopLocal);
  if(tailTop>i32(t2.z)){forceSticky=true;}
  else if(tailTop<i32(t2.z)){tailBorrow=true;}
  else{
   let scaled:vec2<u32>=cvShl64(tail.xy,dq);
   if(scaled.y>t2.y||(scaled.y==t2.y&&scaled.x>t2.x)){forceSticky=true;}
   else if(scaled.y<t2.y||(scaled.y==t2.y&&scaled.x<t2.x)){tailBorrow=true;}
   else{
    // Exact tail cancellation: zero out ab's tail so cvRound128 sees sticky==false.
    let keepMask:u32=~mask;
    if(0u<gw){ab.x=0u;}else if(0u==gw){ab.x=ab.x&keepMask;}
    if(1u<gw){ab.y=0u;}else if(1u==gw){ab.y=ab.y&keepMask;}
    if(2u<gw){ab.z=0u;}else if(2u==gw){ab.z=ab.z&keepMask;}
    if(3u<gw){ab.w=0u;}else if(3u==gw){ab.w=ab.w&keepMask;}
   }
  }
 }
 return cvRound128(ab,abTopLocal,q+i32(abTopLocal),forceSticky,tailBorrow);
}
fn cvDifference(right:vec2<u32>,left:vec2<u32>)->vec3<u32>{return cvWidth(0u,right,left);}
// Register-only exact 53x53 -> 106-bit product without any local array or loop.
fn cvProduct(a:vec3<u32>,b:vec3<u32>)->f32{
 if(all(a.xy==vec2<u32>(0))||all(b.xy==vec2<u32>(0))){return 0.;}
 let p00:vec2<u32>=wideMultiply(a.x,b.x);
 let p01:vec2<u32>=wideMultiply(a.x,b.y);
 let p10:vec2<u32>=wideMultiply(a.y,b.x);
 let p11:vec2<u32>=wideMultiply(a.y,b.y);
 let w0:u32=p00.x;
 let s1a:u32=p00.y+p01.x;let c1a:u32=select(0u,1u,s1a<p00.y);
 let w1:u32=s1a+p10.x;let c1b:u32=select(0u,1u,w1<s1a);
 let s2a:u32=p01.y+p10.y;let c2a:u32=select(0u,1u,s2a<p01.y);
 let s2b:u32=s2a+p11.x;let c2b:u32=select(0u,1u,s2b<s2a);
 let w2:u32=s2b+c1a+c1b;let c2c:u32=select(0u,1u,w2<s2b);
 let w3:u32=p11.y+c2a+c2b+c2c;
 let top:u32=96u+highestBit(w3);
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

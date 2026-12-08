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
 var res:vec4<u32>=vec4<u32>(0u,0u,0u,0u);
 {if(0u>=words){let src:u32=0u-words;var word:u32=v[src]<<bits;if(bits!=0u&&src>0u){word=word|(v[src-1u]>>(32u-bits));}res.x=word;}}
 {if(1u>=words){let src:u32=1u-words;var word:u32=v[src]<<bits;if(bits!=0u&&src>0u){word=word|(v[src-1u]>>(32u-bits));}res.y=word;}}
 {if(2u>=words){let src:u32=2u-words;var word:u32=v[src]<<bits;if(bits!=0u&&src>0u){word=word|(v[src-1u]>>(32u-bits));}res.z=word;}}
 {if(3u>=words){let src:u32=3u-words;var word:u32=v[src]<<bits;if(bits!=0u&&src>0u){word=word|(v[src-1u]>>(32u-bits));}res.w=word;}}
 return res;
}
fn cvAdd128(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 var res:vec4<u32>=vec4<u32>(0u,0u,0u,0u);var carry:u32=0u;
 {let s0:u32=a.x+b.x;let s1:u32=s0+carry;carry=select(0u,1u,s0<a.x||s1<s0);res.x=s1;}
 {let s0:u32=a.y+b.y;let s1:u32=s0+carry;carry=select(0u,1u,s0<a.y||s1<s0);res.y=s1;}
 {let s0:u32=a.z+b.z;let s1:u32=s0+carry;carry=select(0u,1u,s0<a.z||s1<s0);res.z=s1;}
 {let s0:u32=a.w+b.w;let s1:u32=s0+carry;carry=select(0u,1u,s0<a.w||s1<s0);res.w=s1;}
 return res;
}
fn cvSub128(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 var res:vec4<u32>=vec4<u32>(0u,0u,0u,0u);var borrow:u32=0u;
 {let d0:u32=a.x-b.x;let d1:u32=d0-borrow;borrow=select(0u,1u,a.x<b.x||d0<borrow);res.x=d1;}
 {let d0:u32=a.y-b.y;let d1:u32=d0-borrow;borrow=select(0u,1u,a.y<b.y||d0<borrow);res.y=d1;}
 {let d0:u32=a.z-b.z;let d1:u32=d0-borrow;borrow=select(0u,1u,a.z<b.z||d0<borrow);res.z=d1;}
 {let d0:u32=a.w-b.w;let d1:u32=d0-borrow;borrow=select(0u,1u,a.w<b.w||d0<borrow);res.w=d1;}
 return res;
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
  lo=v[index]>>offset;
  if(index+1u<4u){hi=v[index+1u]>>offset;}
  if(offset!=0u){
   if(index+1u<4u){lo=lo|(v[index+1u]<<(32u-offset));}
   if(index+2u<4u){hi=hi|(v[index+2u]<<(32u-offset));}
  }
  let guard:u32=shift-1u;let gw:u32=guard>>5u;let gb:u32=guard&31u;
  guardBit=(v[gw]&(1u<<gb))!=0u;
  if(!sticky){
   sticky=(v[gw]&((1u<<gb)-1u))!=0u;
   for(var j:u32=0u;j<gw;j=j+1u){sticky=sticky||v[j]!=0u;}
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
 var tail:vec4<u32>=vec4<u32>(0u,0u,0u,0u);
 {if(0u<gw){tail.x=ab.x;}else if(0u==gw){tail.x=ab.x&((1u<<gb)-1u);}}
 {if(1u<gw){tail.y=ab.y;}else if(1u==gw){tail.y=ab.y&((1u<<gb)-1u);}}
 {if(2u<gw){tail.z=ab.z;}else if(2u==gw){tail.z=ab.z&((1u<<gb)-1u);}}
 {if(3u<gw){tail.w=ab.w;}else if(3u==gw){tail.w=ab.w&((1u<<gb)-1u);}}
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
    if(0u<gw){ab.x=0u;}else if(0u==gw){ab.x=ab.x&~((1u<<gb)-1u);}
    if(1u<gw){ab.y=0u;}else if(1u==gw){ab.y=ab.y&~((1u<<gb)-1u);}
    if(2u<gw){ab.z=0u;}else if(2u==gw){ab.z=ab.z&~((1u<<gb)-1u);}
    if(3u<gw){ab.w=0u;}else if(3u==gw){ab.w=ab.w&~((1u<<gb)-1u);}
   }
  }
 }
 return cvRound128(ab,abTopLocal,q+i32(abTopLocal),forceSticky,tailBorrow);
}
fn cvDifference(right:vec2<u32>,left:vec2<u32>)->vec3<u32>{return cvWidth(0u,right,left);}
fn cvProduct(a:vec3<u32>,b:vec3<u32>)->f32{
 if(all(a.xy==vec2<u32>(0))||all(b.xy==vec2<u32>(0))){return 0.;}
 var words:array<u32,4>;
 for(var i:u32=0u;i<4u;i=i+1u){words[i]=0u;}
 for(var i:u32=0u;i<2u;i=i+1u){for(var j:u32=0u;j<2u;j=j+1u){
  let product:vec2<u32>=wideMultiply(a[i],b[j]);
  for(var part:u32=0u;part<2u;part=part+1u){var index:u32=i+j+part;var value:u32=product[part];
   while(index<4u&&value!=0u){let old:u32=words[index];words[index]=old+value;value=select(0u,1u,words[index]<old);index=index+1u;}
  }
 }}
 var top:u32=96u+highestBit(words[3]);
 let shift:u32=top-52u;let offset:u32=shift-32u;
 var lo:u32=(words[1]>>offset)|(words[2]<<(32u-offset));
 var hi:u32=(words[2]>>offset)|(words[3]<<(32u-offset));
 let guard:bool=(words[1]&(1u<<(offset-1u)))!=0u;
 let sticky:bool=words[0]!=0u||(words[1]&((1u<<(offset-1u))-1u))!=0u;
 if(guard&&(sticky||(lo&1u)!=0u)){let old:u32=lo;lo=lo+1u;if(lo<old){hi=hi+1u;}}
 var bits:u32=a.z+b.z-shift;
 if(hi>=0x200000u){lo=(lo>>1u)|(hi<<31u);hi=hi>>1u;bits=bits-1u;}
 return cvScaled(vec2<u32>(lo,hi),bits);
}

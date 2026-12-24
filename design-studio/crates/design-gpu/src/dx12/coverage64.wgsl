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
// DX12 function
fn cvAdd128(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 var res:vec4<u32>=vec4<u32>(0u,0u,0u,0u);var carry:u32=0u;
 {let s0:u32=a.x+b.x;let s1:u32=s0+carry;carry=select(0u,1u,s0<a.x||s1<s0);res.x=s1;}
 {let s0:u32=a.y+b.y;let s1:u32=s0+carry;carry=select(0u,1u,s0<a.y||s1<s0);res.y=s1;}
 {let s0:u32=a.z+b.z;let s1:u32=s0+carry;carry=select(0u,1u,s0<a.z||s1<s0);res.z=s1;}
 {let s0:u32=a.w+b.w;let s1:u32=s0+carry;carry=select(0u,1u,s0<a.w||s1<s0);res.w=s1;}
 return res;
}
// DX12 function
fn cvSub128(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 var res:vec4<u32>=vec4<u32>(0u,0u,0u,0u);var borrow:u32=0u;
 {let d0:u32=a.x-b.x;let d1:u32=d0-borrow;borrow=select(0u,1u,a.x<b.x||d0<borrow);res.x=d1;}
 {let d0:u32=a.y-b.y;let d1:u32=d0-borrow;borrow=select(0u,1u,a.y<b.y||d0<borrow);res.y=d1;}
 {let d0:u32=a.z-b.z;let d1:u32=d0-borrow;borrow=select(0u,1u,a.z<b.z||d0<borrow);res.z=d1;}
 {let d0:u32=a.w-b.w;let d1:u32=d0-borrow;borrow=select(0u,1u,a.w<b.w||d0<borrow);res.w=d1;}
 return res;
}
// DX12 function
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
// DX12 function
fn cvAxis(pixel:i32,range:vec4<f32>,firstEndpoint:u32)->vec3<u32>{
 let lo = i32(range.x);
 let hi = i32(range.y);
 if(pixel < lo || pixel > hi){return vec3<u32>(0);}
 if(pixel > lo && pixel < hi){return vec3<u32>(0u,0x100000u,52u);}
 // Select operands before calling the exact 128-bit width calculation.
 // FXC and DXC otherwise inline its full body at every endpoint branch.
 var left = vec2<u32>(0);
 var right = vec2<u32>(0);
 if(pixel == lo){left = cvBits(cvFetch(firstEndpoint));}
 if(pixel == hi){right = cvBits(cvFetch(firstEndpoint+1u));}
 let integer = select(1.,range.w,pixel==hi) - select(0.,range.z,pixel==lo);
 return cvWidth(u32(integer), right, left);
}

fn cvShl128(v:vec4<u32>,shift:u32)->vec4<u32>{
 if(shift==0u){return v;}
 let words:u32=shift>>5u;let bits:u32=shift&31u;
 var s:vec4<u32>=vec4<u32>(0u,0u,0u,0u);
 if(words==0u){s=v;}else if(words==1u){s=vec4<u32>(0u,v.x,v.y,v.z);}else if(words==2u){s=vec4<u32>(0u,0u,v.x,v.y);}else if(words==3u){s=vec4<u32>(0u,0u,0u,v.x);}
 if(bits==0u){return s;}
 let inv:u32=32u-bits;
 return vec4<u32>(s.x<<bits,(s.y<<bits)|(s.x>>inv),(s.z<<bits)|(s.y>>inv),(s.w<<bits)|(s.z>>inv));
}
// DX12 function
fn cvAdd128(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 let s0:u32=a.x+b.x;let c0:u32=select(0u,1u,s0<a.x);
 let t1:u32=a.y+b.y;let s1:u32=t1+c0;let c1:u32=select(0u,1u,t1<a.y||s1<t1);
 let t2:u32=a.z+b.z;let s2:u32=t2+c1;let c2:u32=select(0u,1u,t2<a.z||s2<t2);
 let s3:u32=a.w+b.w+c2;
 return vec4<u32>(s0,s1,s2,s3);
}
// DX12 function
fn cvSub128(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 let d0:u32=a.x-b.x;let r0:u32=select(0u,1u,a.x<b.x);
 let t1:u32=a.y-b.y;let d1:u32=t1-r0;let r1:u32=select(0u,1u,a.y<b.y||t1<r0);
 let t2:u32=a.z-b.z;let d2:u32=t2-r1;let r2:u32=select(0u,1u,a.z<b.z||t2<r1);
 let d3:u32=a.w-b.w-r2;
 return vec4<u32>(d0,d1,d2,d3);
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

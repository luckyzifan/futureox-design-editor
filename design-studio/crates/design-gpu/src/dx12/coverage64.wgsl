fn cvShl128(v:vec4<u32>,shift:u32)->vec4<u32>{
 // Shift all four lanes together. The carry comes from the previous
 // word, then the whole-word displacement fills from zero.
 let bits=shift&31u;
 let carry=vec4<u32>(0u,v.xyz)>>vec4<u32>((32u-bits)&31u);
 let lanes=(v<<vec4<u32>(bits))|select(vec4<u32>(0u),carry,bits!=0u);
 switch(shift>>5u){
  case 0u:{return lanes;}
  case 1u:{return vec4<u32>(0u,lanes.xyz);}
  case 2u:{return vec4<u32>(0u,0u,lanes.xy);}
  case 3u:{return vec4<u32>(0u,0u,0u,lanes.x);}
  default:{return vec4<u32>(0u);}
 }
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
 // FXC inlines cvRound128 at every call. Carry the exact significand
 // and its binary exponent to one rounding point, including two-term
 // widths and the partial cancellation of a much smaller third term.
 var top=cvTop128(ab);
 var q=i32(t1.z)-52;
 var forceSticky=false;
 var tailBorrow=false;
 if((t2.w&2u)!=0u){
  let dq=t1.z-t2.z;
  let sameSign=aNeg==((t2.w&1u)!=0u);
  if(top+dq<=125u){
   let shifted=cvShl128(ab,dq);
   let c=vec4<u32>(t2.xy,0u,0u);
   if(sameSign){ab=cvAdd128(shifted,c);}
   else if(cvGe128(shifted,c)){ab=cvSub128(shifted,c);}
   else{ab=cvSub128(c,shifted);}
   if(cvIsZero128(ab)){return vec3<u32>(0u);}
   top=cvTop128(ab);
   q=i32(t2.z)-52;
  }else if(top>52u){
   // Only a significand wider than 53 bits needs the sub-guard tail.
   if(sameSign){forceSticky=true;}
   else{
    let guard:u32=top-53u;let gw:u32=guard>>5u;let gb:u32=guard&31u;
    let lane=vec4<u32>(0u,1u,2u,3u);
    let lower=select(vec4<u32>(0u),vec4<u32>(0xffffffffu),lane<vec4<u32>(gw));
    let mask=select(lower,vec4<u32>((1u<<gb)-1u),lane==vec4<u32>(gw));
    let tail=ab&mask;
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
       ab=ab&(~mask);
      }
     }
    }
   }
  }
 }
 return cvRound128(ab,top,q+i32(top),forceSticky,tailBorrow);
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

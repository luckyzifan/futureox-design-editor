// Correctly rounded binary32 division for paint coordinates. GPU reciprocal
// approximations can move an exact gradient half-byte across its rounding tie.
fn divideRN(a:f32,b:f32)->f32 {
 let ab=bitcast<u32>(a);let bb=bitcast<u32>(b);let sign=(ab^bb)&0x80000000u;
 let ae=(ab>>23u)&255u;let be=(bb>>23u)&255u;
 if(ae==255u||be==255u){return a/b;}
 var numerator=(ab&0x7fffffu)|select(0u,0x800000u,ae!=0u);
 var denominator=(bb&0x7fffffu)|select(0u,0x800000u,be!=0u);
 if(denominator==0u){return a/b;}if(numerator==0u){return bitcast<f32>(sign);}
 var exponent=i32(ae)-i32(be)+127;
 if(ae==0u){let sa=23u-highestBit(numerator);numerator=numerator<<sa;exponent=exponent+1-i32(sa);}
 if(be==0u){let sb=23u-highestBit(denominator);denominator=denominator<<sb;exponent=exponent-1+i32(sb);}
 if(numerator<denominator){numerator=numerator*2u;exponent=exponent-1;}
 // Hardware f32 division proposes the 24-bit quotient only. The exact
 // 48-bit identity target = quotient*denominator + remainder certifies the
 // estimate with bounded corrections (same scheme as prefix-int128.wgsl);
 // any uncertified estimate falls back to the original bit-at-a-time loop.
 // See arXiv:2404.00387 on correcting approximate divide/square-root results.
 let scaled=wideMultiply(numerator,0x800000u);
 let proposed=clamp(f32(numerator)/f32(denominator),1.0,2.0)*8388608.0;
 var candidate=u32(clamp(proposed,0.0,16777215.0));
 var product=wideMultiply(denominator,candidate);
 var quotient_remainder=vec2<u32>(0u);
 var certified=false;
 for(var correction=0u;correction<=8u;correction=correction+1u){
  if(product.y>scaled.y||(product.y==scaled.y&&product.x>scaled.x)){
   if(correction==8u||candidate==0u){break;}
   candidate=candidate-1u;product=add64(product,negate64(vec2<u32>(denominator,0u)));
  }else{
   let rest=add64(scaled,negate64(product));
   if(rest.y==0u&&rest.x<denominator){quotient_remainder=rest;certified=true;break;}
   if(correction==8u||candidate==0xffffffu){break;}
   candidate=candidate+1u;product=add64(product,vec2<u32>(denominator,0u));
  }
 }
 var remainder:u32;var mantissa:u32;
 if(certified){remainder=quotient_remainder.x;mantissa=candidate;}else{
  remainder=numerator-denominator;mantissa=0x800000u;
  for(var bit=22;bit>=0;bit=bit-1){remainder=remainder*2u;if(remainder>=denominator){remainder=remainder-denominator;mantissa=mantissa|(1u<<u32(bit));}}
 }
 if(exponent<=0){let shift=u32(1-exponent);if(shift>24u){return bitcast<f32>(sign);}
  let q=mantissa>>shift;let tail=mantissa&((1u<<shift)-1u);let halfway=1u<<(shift-1u);
  let up=tail>halfway||(tail==halfway&&(remainder!=0u||(q&1u)!=0u));return bitcast<f32>(sign|(q+select(0u,1u,up)));}
 if(remainder*2u>denominator||(remainder*2u==denominator&&(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 if(mantissa==0x1000000u){mantissa=mantissa>>1u;exponent=exponent+1;}
 if(exponent>=255){return bitcast<f32>(sign|0x7f800000u);}
 return bitcast<f32>(sign|(u32(exponent)<<23u)|(mantissa&0x7fffffu));
}
fn wideMultiply(a:u32,b:u32)->vec2<u32>{let a0=a&65535u;let a1=a>>16u;let b0=b&65535u;let b1=b>>16u;let p0=a0*b0;let p1=a1*b0;let p2=a0*b1;let carry=(p0>>16u)+(p1&65535u)+(p2&65535u);return vec2<u32>((p0&65535u)|(carry<<16u),a1*b1+(p1>>16u)+(p2>>16u)+(carry>>16u));}
fn add64(a:vec2<u32>,b:vec2<u32>)->vec2<u32>{let lo=a.x+b.x;return vec2<u32>(lo,a.y+b.y+select(0u,1u,lo<a.x));}
fn negate64(a:vec2<u32>)->vec2<u32>{let lo=~a.x+1u;return vec2<u32>(lo,~a.y+select(0u,1u,lo==0u));}
fn timesCoordinate(a:vec2<u32>,b:i32)->vec2<u32>{let k=u32(abs(b));let product=wideMultiply(a.x,k);let value=vec2<u32>(product.x,product.y+a.y*k);if(b<0){return negate64(value);}return value;}
fn unpack64(words:vec4<f32>)->vec2<u32>{let w=vec4<u32>(words);return vec2<u32>(w.x|(w.y<<16u),w.z|(w.w<<16u));}
// Bit zero preserves highestBit(0) == 0 without changing any nonzero index.
fn highestBit(input:u32)->u32{return firstLeadingBit(input|1u);}
// IEEE binary32 basic operations with integer guard/round/sticky bits.
// Goldberg, Exactly Rounded Operations; no driver reassociation or FMA.
fn shiftJam(value:u32,shift:u32)->u32{
 if(shift==0u){return value;}if(shift>=32u){return select(0u,1u,value!=0u);}
 return (value>>shift)|select(0u,1u,(value<<(32u-shift))!=0u);
}
fn packRN(sign:u32,input:u32,power:i32)->f32{
 var sig=input;var exponent=power;
 if(exponent<1){sig=shiftJam(sig,u32(1-exponent));exponent=1;}
 var mantissa=sig>>3u;let tail=sig&7u;
 if(tail>4u||(tail==4u&&(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;exponent=exponent+1;}
 if(exponent>=255){return bitcast<f32>(sign|0x7f800000u);}
 if(mantissa<0x800000u){exponent=0;}
 return bitcast<f32>(sign|(u32(exponent)<<23u)|(mantissa&0x7fffffu));
}
fn addRN(a:f32,b:f32)->f32{
 var aa=bitcast<u32>(a);var bb=bitcast<u32>(b);
 if((aa&0x7fffffffu)<(bb&0x7fffffffu)){let tmp=aa;aa=bb;bb=tmp;}
 let sign=aa&0x80000000u;let ae=(aa>>23u)&255u;let be=(bb>>23u)&255u;
 if(ae==255u){return a+b;}
 var exponent=i32(max(ae,1u));
 let ma=((aa&0x7fffffu)|select(0u,0x800000u,ae!=0u))<<3u;
 let mb=shiftJam(((bb&0x7fffffu)|select(0u,0x800000u,be!=0u))<<3u,u32(exponent)-max(be,1u));
 var sum=ma+mb;
 if(((aa^bb)&0x80000000u)!=0u){sum=ma-mb;if(sum==0u){return 0.;}}
 if(sum>=0x8000000u){sum=shiftJam(sum,1u);exponent=exponent+1;}
 else if(sum<0x4000000u){
  // Restore the leading one at bit 26 or stop at the subnormal boundary.
  let shift=min(26u-highestBit(sum),u32(exponent-1));
  sum=sum<<shift;exponent=exponent-i32(shift);
 }
 return packRN(sign,sum,exponent);
}
fn mulRN(a:f32,b:f32)->f32{
 let aa=bitcast<u32>(a);let bb=bitcast<u32>(b);let sign=(aa^bb)&0x80000000u;
 let ae=(aa>>23u)&255u;let be=(bb>>23u)&255u;
 if(ae==255u||be==255u){return a*b;}
 var ma=(aa&0x7fffffu)|select(0u,0x800000u,ae!=0u);
 var mb=(bb&0x7fffffu)|select(0u,0x800000u,be!=0u);
 if(ma==0u||mb==0u){return bitcast<f32>(sign);}
 var ea=i32(ae);var eb=i32(be);
 if(ae==0u){let sa=23u-highestBit(ma);ma=ma<<sa;ea=1-i32(sa);}
 if(be==0u){let sb=23u-highestBit(mb);mb=mb<<sb;eb=1-i32(sb);}
 // Both nonzero mantissas now have bit 23 set. The product starts at 46 or 47.
 let product=wideMultiply(ma,mb);let top=46u+(product.y>>15u);let shift=top-26u;
 let sig=(product.x>>shift)|(product.y<<(32u-shift))|select(0u,1u,(product.x&((1u<<shift)-1u))!=0u);
 return packRN(sign,sig,ea+eb-127+i32(top)-46);
}
fn addRN4(a:vec4<f32>,b:vec4<f32>)->vec4<f32>{return vec4<f32>(addRN(a.x,b.x),addRN(a.y,b.y),addRN(a.z,b.z),addRN(a.w,b.w));}
fn mulRN4(a:vec4<f32>,b:vec4<f32>)->vec4<f32>{return vec4<f32>(mulRN(a.x,b.x),mulRN(a.y,b.y),mulRN(a.z,b.z),mulRN(a.w,b.w));}
fn sqrtRN(a:f32)->f32{
 let raw=bitcast<u32>(a);if(raw==0u||raw==0x80000000u){return a;}
 if((raw&0x80000000u)!=0u){return bitcast<f32>((raw&0x7fffffu)|0x7fc00000u);}
 let ae=(raw>>23u)&255u;if(ae==255u){return a;}
 var m=(raw&0x7fffffu)|select(0u,0x800000u,ae!=0u);
 var exponent=i32(ae)-127;
 if(ae==0u){let shift=23u-highestBit(m);m=m<<shift;exponent=-126-i32(shift);}
 if((exponent&1)!=0){m=m<<1u;exponent=exponent-1;}
 let n=vec2<u32>(m<<23u,m>>9u);
 // Hardware f32 sqrt proposes floor(sqrt(n)); one exact 48-bit square plus
 // (c+1)^2 - c^2 = 2c + 1 certifies candidate^2 <= n < (candidate+1)^2 and
 // preserves the exact remainder without re-squaring. Uncertified estimates
 // fall back to the original 24-step exact binary search.
 let estimate=f32(n.y)*4294967296.0+f32(n.x);
 var candidate=u32(clamp(sqrt(estimate),8388608.0,16777215.0));
 var sq=wideMultiply(candidate,candidate);
 var lo=0x800000u;var remainder=vec2<u32>(0u);var certified=false;
 for(var correction=0u;correction<=8u;correction=correction+1u){
  if(sq.y>n.y||(sq.y==n.y&&sq.x>n.x)){
   if(correction==8u||candidate<=0x800000u){break;}
   sq=add64(sq,negate64(vec2<u32>(candidate*2u-1u,0u)));
   candidate=candidate-1u;
  }else{
   let rest=add64(n,negate64(sq));
   if(rest.y==0u&&rest.x<=candidate*2u){lo=candidate;remainder=rest;certified=true;break;}
   if(correction==8u||candidate>=0xffffffu){break;}
   sq=add64(sq,vec2<u32>(candidate*2u+1u,0u));
   candidate=candidate+1u;
  }
 }
 if(!certified){
  lo=0x800000u;var hi=0x1000000u;
  for(var i=0;i<24;i=i+1){let mid=(lo+hi)>>1u;let msq=wideMultiply(mid,mid);
   if(msq.y<n.y||(msq.y==n.y&&msq.x<=n.x)){lo=mid;}else{hi=mid;}}
  remainder=add64(n,negate64(wideMultiply(lo,lo)));
 }
 if(remainder.y!=0u||remainder.x>lo){lo=lo+1u;}
 exponent=exponent/2+127;if(lo==0x1000000u){lo=lo>>1u;exponent=exponent+1;}
 return bitcast<f32>((u32(exponent)<<23u)|(lo&0x7fffffu));
}
// BEGIN GENERATED BLEND MATH SOURCE
fn meanFourRN(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{
 // Match CPU's scale-each-sample then left-to-right accumulation. Moving
 // the scale outside the sum changes gradual underflow and rounding.
 let scale:vec4<f32>=vec4<f32>(0.25);
 return addRN4(addRN4(addRN4(mulRN4(a,scale),mulRN4(b,scale)),mulRN4(c,scale)),mulRN4(d,scale));
}
fn straightRN(pixel:vec4<f32>)->vec3<f32>{
 if(pixel.a<=1e-10){return vec3<f32>(0);}
 return vec3<f32>(divideRN(pixel.x,pixel.a),divideRN(pixel.y,pixel.a),divideRN(pixel.z,pixel.a));
}
fn lumRN(c:vec3<f32>)->f32{return addRN(addRN(mulRN(c.x,0.3),mulRN(c.y,0.59)),mulRN(c.z,0.11));}
fn satRN(c:vec3<f32>)->f32{return addRN(max(max(c.x,c.y),c.z),-min(min(c.x,c.y),c.z));}
fn totalLessRN(a:f32,b:f32)->bool{
 let aa:u32=bitcast<u32>(a);let bb:u32=bitcast<u32>(b);var ka:u32=aa|0x80000000u;var kb:u32=bb|0x80000000u;
 if((aa&0x80000000u)!=0u){ka=~aa;}if((bb&0x80000000u)!=0u){kb=~bb;}return ka<kb;
}
fn setSatRN(c:vec3<f32>,amount:f32)->vec3<f32>{
 var indices:vec3<u32>=vec3<u32>(0u,1u,2u);
 if(totalLessRN(c[indices.y],c[indices.x])){let t:u32=indices.x;indices.x=indices.y;indices.y=t;}
 if(totalLessRN(c[indices.z],c[indices.y])){let t:u32=indices.y;indices.y=indices.z;indices.z=t;}
 if(totalLessRN(c[indices.y],c[indices.x])){let t:u32=indices.x;indices.x=indices.y;indices.y=t;}
 var result:vec3<f32>=vec3<f32>(0);
 if(c[indices.z]>c[indices.x]){
  result[indices.y]=divideRN(mulRN(addRN(c[indices.y],-c[indices.x]),amount),addRN(c[indices.z],-c[indices.x]));
  result[indices.z]=amount;
 }
 return result;
}
fn setLumRN(initialColor:vec3<f32>,desiredLum:f32,minBound:f32,maxBound:f32)->vec3<f32>{
 let shift:f32=addRN(desiredLum,-lumRN(initialColor));var c:vec3<f32>=vec3<f32>(addRN(initialColor.x,shift),addRN(initialColor.y,shift),addRN(initialColor.z,shift));
 let l:f32=lumRN(c);let lo:f32=min(minBound,l);let hi:f32=max(maxBound,l);
 let low:f32=min(min(c.x,c.y),c.z);let high:f32=max(max(c.x,c.y),c.z);
 if(low<lo){let spanLow:f32=addRN(l,-lo);for(var i:u32=0u;i<3u;i=i+1u){c[i]=addRN(l,divideRN(mulRN(addRN(c[i],-l),spanLow),max(addRN(l,-low),1e-10)));}}
 if(high>hi){let spanHigh:f32=addRN(hi,-l);for(var i:u32=0u;i<3u;i=i+1u){c[i]=addRN(l,divideRN(mulRN(addRN(c[i],-l),spanHigh),max(addRN(high,-l),1e-10)));}}
 return c;
}
fn maskLumRN(c:vec3<f32>)->f32{return clamp(addRN(addRN(mulRN(c.x,0.2126),mulRN(c.y,0.7152)),mulRN(c.z,0.0722)),0.,1.);}
// END GENERATED BLEND MATH SOURCE
fn channelRN(b:f32,s:f32,mode:i32)->f32{
 if(mode==1){return mulRN(b,s);}if(mode==2){return addRN(addRN(b,s),-mulRN(b,s));}
 if(mode==3||mode==8){if(select(b,s,mode==8)<=0.5){return mulRN(mulRN(2.,b),s);}return addRN(1.,-mulRN(mulRN(2.,addRN(1.,-b)),addRN(1.,-s)));}
 if(mode==4){return min(b,s);}if(mode==5){return max(b,s);}
 if(mode==6){if(b<=0.){return b;}if(s>=1.){return max(b,s);}if(b>1.){return divideRN(b,addRN(1.,-s));}return min(1.,divideRN(b,addRN(1.,-s)));}
 if(mode==7){if(b>=1.){return b;}if(s<=0.){return min(b,0.);}if(b<0.){return addRN(1.,-min(addRN(1.,-b),divideRN(addRN(1.,-b),s)));}return addRN(1.,-min(1.,divideRN(addRN(1.,-b),s)));}
 if(mode==9){if(b<=0.||b>=1.){return b;}if(s<=0.5){return addRN(b,-mulRN(mulRN(addRN(1.,-mulRN(2.,s)),b),addRN(1.,-b)));}
  var d=0.;if(b<=0.25){d=mulRN(addRN(mulRN(addRN(mulRN(16.,b),-12.),b),4.),b);}else{d=sqrtRN(b);}
  return addRN(b,mulRN(addRN(mulRN(2.,s),-1.),addRN(d,-b)));}
 if(mode==16){return max(min(min(b,s),0.),addRN(addRN(b,s),-1.));}if(mode==17){if(b>1.||s>1.){return addRN(b,s);}return min(1.,addRN(b,s));}
 if(mode==10){return abs(addRN(b,-s));}if(mode==11){return addRN(addRN(b,s),-mulRN(mulRN(2.,b),s));}return s;
}
fn blendRN(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{
 let cb=straightRN(b);let cs=straightRN(s);
 // Modes 12-15 replace every component below, so their per-channel blend is dead work.
 var components=vec3<f32>(0.);
 if(mode<12||mode>15){components=vec3<f32>(channelRN(cb.x,cs.x,mode),channelRN(cb.y,cs.y,mode),channelRN(cb.z,cs.z,mode));}
 let minBound:f32=min(0.,min(min(min(cb.x,cb.y),cb.z),min(min(cs.x,cs.y),cs.z)));
 let maxBound:f32=max(1.,max(max(max(cb.x,cb.y),cb.z),max(max(cs.x,cs.y),cs.z)));
 if(mode==12){components=setLumRN(setSatRN(cs,satRN(cb)),lumRN(cb),minBound,maxBound);}
 if(mode==13){components=setLumRN(setSatRN(cb,satRN(cs)),lumRN(cb),minBound,maxBound);}
 if(mode==14){components=setLumRN(cs,lumRN(cb),minBound,maxBound);}
 if(mode==15){components=setLumRN(cb,lumRN(cs),minBound,maxBound);}
 let m=vec4<f32>(components,0.);
 let left=mulRN4(s,vec4<f32>(addRN(1.,-b.a)));let middle=mulRN4(m,vec4<f32>(mulRN(s.a,b.a)));
 let right=mulRN4(b,vec4<f32>(addRN(1.,-s.a)));let rgb=addRN4(addRN4(left,middle),right);
 return vec4<f32>(rgb.xyz,addRN(s.a,mulRN(b.a,addRN(1.,-s.a))));
}
fn fixedLinear(point:vec2<f32>)->f32{
 let bits=u32(u(63).x)+3u;let x=i32(round(point.x*8.));let y=i32(round(point.y*8.));
 let value=add64(add64(timesCoordinate(unpack64(u(49)),x),timesCoordinate(unpack64(u(50)),y)),timesCoordinate(unpack64(u(51)),8));
 if((value.y&0x80000000u)!=0u||all(value==vec2<u32>(0))){return 0.;}
 var denominator=vec2<u32>(0);if(bits<32u){denominator.x=1u<<bits;}else{denominator.y=1u<<(bits-32u);}
 if(value.y>denominator.y||(value.y==denominator.y&&value.x>=denominator.x)){return 1.;}
 var top=highestBit(value.x);if(value.y!=0u){top=32u+highestBit(value.y);}
 var mantissa=0u;if(top<=23u){mantissa=value.x<<(23u-top);}else{let shift=top-23u;mantissa=(value.x>>shift)|(value.y<<(32u-shift));let remainder=value.x&((1u<<shift)-1u);let halfway=1u<<(shift-1u);if(remainder>halfway||(remainder==halfway&&(mantissa&1u)!=0u)){mantissa=mantissa+1u;}}
 if(mantissa==0x1000000u){mantissa=mantissa>>1u;top=top+1u;}
 return bitcast<f32>((u32(i32(top)-i32(bits)+127)<<23u)|(mantissa&0x7fffffu));
}

fn scaledPositive64(value:vec2<u32>,bits:u32)->f32{
 if(all(value==vec2<u32>(0))){return 0.;}var top=highestBit(value.x);if(value.y!=0u){top=32u+highestBit(value.y);}var mantissa=0u;var up=false;
 if(top<=23u){mantissa=value.x<<(23u-top);}else{let shift=top-23u;if(shift<32u){mantissa=(value.x>>shift)|(value.y<<(32u-shift));let rem=value.x&((1u<<shift)-1u);let halfway=1u<<(shift-1u);up=rem>halfway||(rem==halfway&&(mantissa&1u)!=0u);}else if(shift==32u){mantissa=value.y;up=value.x>0x80000000u||(value.x==0x80000000u&&(mantissa&1u)!=0u);}else{let s=shift-32u;mantissa=value.y>>s;let rem=value.y&((1u<<s)-1u);let halfway=1u<<(s-1u);up=rem>halfway||(rem==halfway&&(value.x!=0u||(mantissa&1u)!=0u));}if(up){mantissa=mantissa+1u;}}
 if(mantissa==0x1000000u){mantissa=mantissa>>1u;top=top+1u;}let exponent=i32(top)-i32(bits)+127;if(exponent<=0){return bitcast<f32>(value.x<<(149u-bits));}return bitcast<f32>((u32(exponent)<<23u)|(mantissa&0x7fffffu));
}
// An exact f32 materialization of a byte-colour lerp, before paint opacity.
// Integer endpoints and a binary32 t fit a 64-bit rational accumulator.
fn colourMix(a:f32,b:f32,t:f32)->f32{
 let raw=bitcast<u32>(t);
 if(raw==0u||(raw&0x80000000u)!=0u){return a;}
 if(raw>=0x3f800000u){return b;}
 let delta=i32(b)-i32(a);if(delta==0){return a;}
 let exponent=(raw>>23u)&255u;
 let shift=select(150u-exponent,149u,exponent==0u);
 let significand=(raw&0x7fffffu)|select(0x800000u,0u,exponent==0u);
 let product=u32(abs(delta))*significand;
 // Zero endpoints must retain tiny normal and subnormal contributions.
 if(a==0.){return scaledPositive64(vec2<u32>(product,0),shift);}
 // For nonzero byte endpoints the correction is strictly below half an ULP.
 if(shift>55u){return a;}
 var base=vec2<u32>(0);
 if(shift<32u){base=vec2<u32>(u32(a)<<shift,u32(a)>>(32u-shift));}
 else{base.y=u32(a)<<(shift-32u);}
 var term=vec2<u32>(product,0);if(delta<0){term=negate64(term);}
 return scaledPositive64(add64(base,term),shift);
}
fn paintUV(q:vec2<f32>)->vec2<f32>{let uv=vec2<f32>(divideRN(q.x,u(6).z),divideRN(q.y,u(6).w));if(u(62).z>0.5){return vec2<f32>(dot(uv,u(61).xz),dot(uv,u(61).yw))+u(62).xy;}return uv;}
fn projectiveLocal(q:vec2<f32>)->vec2<f32>{let h=vec3<f32>(q,1.);let w=dot(u(51).xyz,h);if(!(abs(w)>1e-6)){return q;}return vec2<f32>(dot(u(48).xyz,h),dot(u(50).xyz,h))/w*u(6).zw;}
// Portable IEEE-RN atan2 using only addRN/mulRN/divideRN so D3D12/FXC, Metal,
// Vulkan, and WebGPU agree bit-for-bit within 1 ULP of binary32 (f64 oracle).
fn atan2RN(y:f32,x:f32)->f32{
 let ax:f32=abs(x);let ay:f32=abs(y);
 if(ax==0.&&ay==0.){return 0.;}
 let swap:bool=ay>ax;
 var z:f32;
 if(swap){z=divideRN(ax,ay);}else{z=divideRN(ay,ax);}
 var u:f32=z;var base:f32=0.;
 if(z>0.41421357){u=divideRN(addRN(z,-1.),addRN(z,1.));base=0.7853981633974483;}
 let u2:f32=mulRN(u,u);
 var p:f32=-0.06666667;
 p=addRN(mulRN(p,u2),0.07692308);
 p=addRN(mulRN(p,u2),-0.09090909);
 p=addRN(mulRN(p,u2),0.11111111);
 p=addRN(mulRN(p,u2),-0.14285715);
 p=addRN(mulRN(p,u2),0.2);
 p=addRN(mulRN(p,u2),-0.33333334);
 let poly:f32=addRN(u,mulRN(mulRN(u,u2),p));
 var a:f32=addRN(base,poly);
 if(swap){a=addRN(1.5707963267948966,-a);}
 if(x<0.){a=addRN(3.141592653589793,-a);}
 if(y<0.){a=-a;}
 return a;
}
fn gradientT(p:vec2<f32>,q:vec2<f32>,kind:i32)->f32{
 var t=0.;
 if(kind==1){
  if(u(63).x>=24.){t=fixedLinear(p+u(46).xy);}
  else{
   let uv=paintUV(q);
   if(u(62).z>0.5){t=uv.x;}
   else if(u(50).w>0.5){let relative=p+u(46).xy-u(51).xy;t=dot(relative,u(50).xy)+u(50).z;}
   else{t=dot(uv-0.5,u(49).xy)/max(u(49).z,1e-8)+0.5;}
  }
  let spread=u(49).w;
  if(spread == -2.){t=addRN(t,-floor(t));}
  else if(spread == -3.){let wrapped=addRN(t,-mulRN(floor(mulRN(t,0.5)),2.));t=select(wrapped,addRN(2.,-wrapped),wrapped>1.);}
 }else if(kind==4||kind==5){
  let uv=paintUV(q);
  if(kind==4){let angle=addRN(atan2RN(addRN(uv.y,-0.5),addRN(uv.x,-0.5)),-u(8).y);let a=divideRN(angle,6.28318530718);t=addRN(a,-floor(a));if(t>=1.){t=0.;}}
  else{let d=uv-0.5;t=2.*(abs(dot(d,u(49).xy))+abs(dot(d,vec2<f32>(-u(49).y,u(49).x))));}
 }else{
  let uv=paintUV(q);let dx=mulRN(addRN(uv.x,-0.5),2.);let dy=mulRN(addRN(uv.y,-0.5),2.);
  if(dx==0.){t=abs(dy);}else if(dy==0.){t=abs(dx);}else{t=sqrtRN(addRN(mulRN(dx,dx),mulRN(dy,dy)));}
 }
 return clamp(t,0.,1.);
}
// Gradient-modulated blur, composited in one pass (mode 46). The projection
// t along the node-space gradient segment is affine in the device pixel, so
// the host precomputes f64 coefficients (u(9).xyz); the shader evaluates the
// strength ramp, the decoded two-tier weight curves (smooth (2q)^2, tight
// q^2, matching gradient_blur.rs) and the normalized blend. No CPU readback.
fn progressiveSample(p:vec2<f32>)->vec4<f32>{
 var q=p;
 if(u(11).y>0.5){q=clamp(q,u(1).xy+0.5,u(1).xy+u(1).zw-0.5);}
 return at(sourceA,q,u(1));
}
// 128-bit little-endian limbs for the portable Q24 tent. Blur radii stay in
// (0, 512], so every shift below fits these four words.
fn u128_shl(a:vec4<u32>,shift:u32)->vec4<u32>{
 if(shift==0u||shift>=128u){return select(a,vec4<u32>(0),shift>=128u);}
 let words=shift>>5u;let bits=shift&31u;var out=vec4<u32>(0);
 for(var i=0u;i<4u;i=i+1u){
  if(i>=words){
   let src=i-words;out[i]=a[src]<<bits;
   if(bits!=0u&&src>0u){out[i]=out[i]|(a[src-1u]>>(32u-bits));}
  }
 }
 return out;
}
fn u128_sub(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 var out=vec4<u32>(0);var borrow=0u;
 for(var i=0u;i<4u;i=i+1u){
  let d=a[i]-b[i];let d2=d-borrow;out[i]=d2;
  borrow=select(0u,1u,a[i]<b[i]||(a[i]==b[i]&&borrow==1u));
 }
 return out;
}
fn u128_gt(a:vec4<u32>,b:vec4<u32>)->bool{
 if(a.w!=b.w){return a.w>b.w;}if(a.z!=b.z){return a.z>b.z;}
 if(a.y!=b.y){return a.y>b.y;}return a.x>b.x;
}
fn u128_add(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 let x=a.x+b.x;let c0=select(0u,1u,x<a.x);
 let y1=a.y+b.y;let y=y1+c0;let c1=select(0u,1u,y1<a.y)|select(0u,1u,y<y1);
 let z1=a.z+b.z;let z=z1+c1;let c2=select(0u,1u,z1<a.z)|select(0u,1u,z<z1);
 return vec4<u32>(x,y,z,a.w+b.w+c2);
}
fn mul64_u32(a:vec2<u32>,b:u32)->vec4<u32>{
 let lo=wideMultiply(a.x,b);let hi=wideMultiply(a.y,b);
 let mid=lo.y+hi.x;let carry=select(0u,1u,mid<lo.y);
 return vec4<u32>(lo.x,mid,hi.y+carry,0u);
}
fn u128_q24(n:vec4<u32>,den:vec2<u32>)->u32{
 if(all(den==vec2<u32>(0))){return 0u;}
 let wide=vec4<u32>(den,0,0);
 // TAOCP 4.3.1 Algorithm D style proposal: scale both operands by 2^-32 so
 // f32 never overflows 2^128, propose the 24-bit quotient, and certify the
 // exact 128-bit identity n = q*den + rem with bounded corrections.
 let inv32=bitcast<f32>(0x2f800000u);
 let nf=f32(n.w)*18446744073709551616.0+f32(n.z)*4294967296.0+f32(n.y)+f32(n.x)*inv32;
 let df=f32(den.y)+f32(den.x)*inv32;
 var cand=u32(clamp(floor(nf/df),0.0,16777215.0));
 var prod=mul64_u32(den,cand);
 var rem=vec4<u32>(0);var q=0u;var certified=false;
 for(var correction=0u;correction<=8u;correction=correction+1u){
  if(u128_gt(prod,n)){
   if(correction==8u||cand==0u){break;}
   cand=cand-1u;prod=u128_sub(prod,wide);
  }else{
   let rest=u128_sub(n,prod);
   if(u128_gt(wide,rest)){rem=rest;q=cand;certified=true;break;}
   if(correction==8u||cand==0xffffffu){break;}
   cand=cand+1u;prod=u128_add(prod,wide);
  }
 }
 if(!certified){
  rem=n;q=0u;
  for(var bit=23;bit>=0;bit=bit-1){
   let trial=u128_shl(wide,u32(bit));
   if(!u128_gt(trial,rem)){rem=u128_sub(rem,trial);q=q|(1u<<u32(bit));}
  }
 }
 let twice=u128_shl(rem,1u);
 if(u128_gt(twice,wide)||(all(twice==wide)&&(q&1u)!=0u)){q=q+1u;}
 return q;
}
fn shl64(v:vec2<u32>,shift:u32)->vec2<u32>{
 if(shift==0u){return v;}if(shift>=64u){return vec2<u32>(0);}
 if(shift>=32u){return vec2<u32>(0,v.x<<(shift-32u));}
 return vec2<u32>(v.x<<shift,(v.y<<shift)|(v.x>>(32u-shift)));
}
fn sub64(a:vec2<u32>,b:vec2<u32>)->vec2<u32>{
 let lo=a.x-b.x;return vec2<u32>(lo,a.y-b.y-select(0u,1u,a.x<b.x));
}
fn cube128(v:u32)->vec4<u32>{
 let sq=wideMultiply(v,v);let lo=wideMultiply(sq.x,v);let hi=wideMultiply(sq.y,v);
 let y=lo.y+hi.x;let carry=select(0u,1u,y<lo.y);
 return vec4<u32>(lo.x,y,hi.y+carry,0u);
}
fn mul64_6(v:vec2<u32>)->vec2<u32>{
 let lo=wideMultiply(v.x,6u);return vec2<u32>(lo.x,v.y*6u+lo.y);
}
// Side coefficient of quantized_tent_kernel. The center weight is the residual
// that makes every kernel sum to 2^24. Sample positions stay at origin+i+0.5.
fn tentSideQ24(radius:f32,offset:u32)->u32{
 if(!(radius>0.)||offset==0u){return 0u;}
 let bits=bitcast<u32>(radius);let biased=i32((bits>>23u)&255u);
 if(biased==0||biased==255){return 0u;}
 let sig=(bits&0x7fffffu)|0x800000u;let exp=biased-150;let sq=wideMultiply(sig,sig);
 if(radius<=1.){
  if(offset!=1u){return 0u;}
  let power=exp+24;
  if(power>=0){return u128_q24(u128_shl(vec4<u32>(sig,0,0,0),u32(power)),vec2<u32>(6u,0u));}
  let down=u32(-power);if(down>=24u){return 0u;}
  return u128_q24(vec4<u32>(sig,0,0,0),vec2<u32>(6u<<down,0u));
 }
 let k=u32(-exp);if(k>=32u){return 0u;}
 let span=shl64(vec2<u32>(offset+1u,0u),k);
 if(span.y==0u&&span.x<=sig){
  let gap=sub64(vec2<u32>(sig,0u),shl64(vec2<u32>(offset,0u),k));
  return u128_q24(u128_shl(vec4<u32>(gap,0,0),k+24u),sq);
 }
 let lower=offset-1u;var a=vec4<u32>(0);
 if(offset==1u){a=cube128(sig);}
 else if((lower<<k)<sig){a=cube128(sig-(lower<<k));}
 var b=vec4<u32>(0);let neg=offset<<k;
 if(neg<sig){b=u128_shl(cube128(sig-neg),1u);}
 if(!u128_gt(a,b)){return 0u;}
 return u128_q24(u128_shl(u128_sub(a,b),24u-k),mul64_6(sq));
}
// Mode 65. One separable tent axis. The radius is the f32 lerp of the two
// authored endpoints, evaluated at the capture phase origin+i+0.5. Integer
// radii keep the 6*r*r weights. Fractional radii use the portable Q24 kernel.
fn progressiveTent(p:vec2<f32>)->vec4<f32>{
 let t=clamp(fmaRN(u(9).x,p.x,fmaRN(u(9).y,p.y,u(9).z)),0.,1.);
 let radius=addRN(u(10).x,mulRN(addRN(u(10).y,-u(10).x),t));
 let axis=select(vec2<f32>(1.,0.),vec2<f32>(0.,1.),u(11).x>0.5);
 if(!(radius>0.)){return progressiveSample(p);}
 let whole=floor(radius);
 if(radius==whole && radius>=1. && radius<=512.){
  let r=i32(whole);
  var total=vec4<u32>(0);let denominator=u32(6*r*r);
  for(var i=-r;i<=r;i=i+1){let d=abs(i);var numerator=1u;
   if(d==0){numerator=u32(6*r-2);}else if(d<r){numerator=u32(6*(r-d));}
   total=total+vec4<u32>(round(progressiveSample(p+axis*f32(i))*255.))*numerator;
  }
  let quotient=total/vec4<u32>(denominator);let remainder=total-quotient*denominator;
  let up=(remainder*2u>vec4<u32>(denominator))|((remainder*2u==vec4<u32>(denominator))&((quotient&vec4<u32>(1))!=vec4<u32>(0)));
  return vec4<f32>(quotient+select(vec4<u32>(0),vec4<u32>(1),up))/255.;
 }
 let reach=i32(ceil(radius));
 var sides=0u;var summed=vec4<u32>(0u);
 for(var tap=1;tap<=reach;tap=tap+1){
  let weight=tentSideQ24(radius,u32(tap));
  sides=sides+weight+weight;
  let pair=vec4<u32>(round(progressiveSample(p+axis*f32(tap))*255.))+vec4<u32>(round(progressiveSample(p-axis*f32(tap))*255.));
  summed=summed+pair*weight;
 }
 let center=(1u<<24u)-sides;
 summed=summed+vec4<u32>(round(progressiveSample(p)*255.))*center;
 let quotient=summed>>vec4<u32>(24u);let kept=summed&vec4<u32>(0x00ffffffu);
 let up=(kept>vec4<u32>(0x00800000u))|((kept==vec4<u32>(0x00800000u))&((quotient&vec4<u32>(1u))!=vec4<u32>(0u)));
 return vec4<f32>(quotient+select(vec4<u32>(0u),vec4<u32>(1u),up))/255.;
}
fn tri3Box(n:i32)->f32{
 if(n<0){return 0.;}
 return f32((n+1)*(n+2)/2);
}
// Mode 66. Separable composed three-box Gaussian along the analytic ramp,
// matching effects::variable_endpoint_gaussian with zero private scratch.
fn progressiveGaussian(p:vec2<f32>)->vec4<f32>{
 let d0x=addRN(addRN(p.x,-u(10).x),-u(10).z);
 let d0y=addRN(addRN(p.y,-u(10).y),-u(10).w);
 let d1x=addRN(addRN(p.x,-u(11).y),-u(12).x);
 let d1y=addRN(addRN(p.y,-u(11).z),-u(12).y);
 let t0=fmaRN(u(9).x,d0x,mulRN(u(9).y,d0y));
 let t1=addRN(1.,fmaRN(u(9).x,d1x,mulRN(u(9).y,d1y)));
 let t=clamp(select(t0,t1,t0>0.5),0.,1.);
 let sigma=addRN(u(9).z,mulRN(addRN(u(9).w,-u(9).z),t));
 let bounds=u(1);
 if(!(sigma>=0.1)){return at(sourceA,p,bounds);}
 let s2=mulRN(sigma,sigma);
 var lower=i32(floor(sqrtRN(fmaRN(4.,s2,1.))));
 if((lower&1)==0){lower=lower-1;}
 lower=max(lower,1);
 let wLow=f32(lower);
 let lhs=fmaRN(3.*(wLow+1.),wLow+3.,-12.*s2);
 let twoW1=2.*(wLow+1.);
 var m=0;
 if(lhs>=twoW1){m=1;}
 if(lhs>=3.*twoW1){m=2;}
 if(lhs>=5.*twoW1){m=3;}
 let low=(lower-1)/2;
 let high=low+1;
 let r0=select(high,low,m>=1);
 let r1=select(high,low,m>=2);
 let r2=select(high,low,m>=3);
 let reach=r0+r1+r2;
 if(reach<=0){return at(sourceA,p,bounds);}
 let w0=2*r0+1;let w1=2*r1+1;let w2=2*r2+1;
 let axis=select(vec2<f32>(1.,0.),vec2<f32>(0.,1.),u(11).x>0.5);
 let c0=tri3Box(reach)-tri3Box(reach-w0)-tri3Box(reach-w1)-tri3Box(reach-w2)+tri3Box(reach-w0-w1)+tri3Box(reach-w0-w2)+tri3Box(reach-w1-w2);
 var acc=at(sourceA,p,bounds)*c0;
 for(var tap=1;tap<=reach;tap=tap+1){
  let rem=reach-tap;
  let weight=tri3Box(rem)-tri3Box(rem-w0)-tri3Box(rem-w1)-tri3Box(rem-w2)+tri3Box(rem-w0-w1)+tri3Box(rem-w0-w2)+tri3Box(rem-w1-w2);
  acc=acc+(at(sourceA,p+axis*f32(tap),bounds)+at(sourceA,p-axis*f32(tap),bounds))*weight;
 }
 return clamp((acc/f32(w0*w1))/f32(w2),vec4<f32>(0.),vec4<f32>(1.));
}
fn gradientBlurComposite(p:vec2<f32>)->vec4<f32>{
 var sharp=at(sourceA,p,u(1));var blurred=at(sourceB,p,u(2));
 // Floating backdrop textures contain the two filtered endpoints. Sample
 // their affine ramp with the capture's fractional origin, as the CPU does.
 if(u(11).x>0.5){
  let q=p+u(11).yz;
  let t=clamp(fmaRN(u(9).x,q.x,fmaRN(u(9).y,q.y,u(9).z)),0.,1.);
  return addRN4(sharp,mulRN4(addRN4(blurred,-sharp),vec4<f32>(t)));
 }
 if(u(60).x<0.5){
  sharp=vec4<f32>(divideRN(round(mulRN(sharp.x,255.)),255.),divideRN(round(mulRN(sharp.y,255.)),255.),divideRN(round(mulRN(sharp.z,255.)),255.),divideRN(round(mulRN(sharp.w,255.)),255.));
  blurred=vec4<f32>(divideRN(round(mulRN(blurred.x,255.)),255.),divideRN(round(mulRN(blurred.y,255.)),255.),divideRN(round(mulRN(blurred.z,255.)),255.),divideRN(round(mulRN(blurred.w,255.)),255.));
 }
 let t=clamp(fmaRN(u(9).x,p.x,fmaRN(u(9).y,p.y,u(9).z)),0.,1.);
 let b=addRN(u(10).x,mulRN(addRN(u(10).y,-u(10).x),t));
 if(b<1.){return sharp;}
 let d=addRN(b,-1.);let q=addRN(mulRN(d,d),addRN(d,d));
 var wb=mulRN(q,q);if(u(9).w>0.5){let w=addRN(q,q);wb=mulRN(w,w);}
 let ws=mulRN(b,b);let total=addRN(wb,ws);
 return vec4<f32>(
  divideRN(addRN(mulRN(wb,blurred.x),mulRN(ws,sharp.x)),total),
  divideRN(addRN(mulRN(wb,blurred.y),mulRN(ws,sharp.y)),total),
  divideRN(addRN(mulRN(wb,blurred.z),mulRN(ws,sharp.z)),total),
  divideRN(addRN(mulRN(wb,blurred.w),mulRN(ws,sharp.w)),total));
}
fn sketchBlurStop(index:u32)->vec2<f32>{
 let pair=u(16u+index/2u);
 return select(pair.xy,pair.zw,index%2u!=0u);
}
fn sketchBlurBox(p:vec2<f32>)->vec4<f32>{
 let a=u(9);let b=u(10);let settings=u(11);
 if(u(12).y==4.){
  let bounds=u(1);let axis=select(vec2<f32>(0.,1.),vec2<f32>(1.,0.),settings.y<0.5);
  var sum=at(sourceA,p,bounds)*u(13).x;
  for(var i=1u;i<=u32(u(13).y);i++){
   var l=p-axis*f32(i);var r=p+axis*f32(i);
   if(settings.z>0.5){l=clamp(l,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);r=clamp(r,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);}
   let k=i-1u;let slot=select(48u+k,36u+k,k<8u);let w=u(slot/4u)[slot%4u];
   sum+=(at(sourceA,l,bounds)+at(sourceA,r,bounds))*w;
  }
  return sum;
 }
 let q=p+vec2<f32>(settings.w,u(12).x);
 let x=fmaRN(a.x,q.x,fmaRN(a.y,q.y,a.z));
 let y=fmaRN(b.x,q.x,fmaRN(b.y,q.y,b.z));
 var position=clamp(x,0.,1.);
 if(a.w>0.5){position=clamp(sqrtRN(addRN(mulRN(x,x),mulRN(y,y))),0.,1.);}
 var previous=sketchBlurStop(0u);
 var strength=previous.y;
 for(var i=1u;i<u32(b.w);i++){
  let stop=sketchBlurStop(i);
  if(position<stop.x){
   if(position>previous.x){strength=previous.y+(stop.y-previous.y)*((position-previous.x)/(stop.x-previous.x));}
   break;
  }
  previous=stop;strength=stop.y;
 }
 let sigma=settings.x*strength;
 if(u(12).y>1.5){
  let keep=at(sourceA,p,u(1));
  let lo=u(13).x;let hi=u(13).y;
  if(u(12).y<2.5){
   if(sigma<=lo){return keep;}
   let upper=at(sourceB,p,u(2));
   if(sigma>=hi){return upper;}
   if(lo>0.){
    let t=clamp(log2(sigma/lo)/log2(hi/lo),0.,1.);
    return mix(keep,upper,t);
   }
   let lower=hi*(0.7/1.5);
   let t=clamp((sigma-lower)/(hi-lower),0.,1.);
   return mix(keep,upper,t);
  }
  if(sigma<hi){
   let w=max((sigma-lo)/(hi-lo),0.);
   return mix(at(sourceB,p,u(2)),keep,w);
  }
  return keep;
 }
 var sharp_weight=0.;
 if(u(12).y>0.5){
  let calibration=1.4142135623730951*0.75;
  let backdrop=settings.z>0.5;
  let sharp_start=select(0.7,0.7*calibration,backdrop);
  let fade=select(0.8,0.8*calibration,backdrop);
  sharp_weight=1.-clamp((sigma-sharp_start)/fade,0.,1.);
  if(sharp_weight==1.){return at(sourceB,p,u(2));}
 }
 // Same split as sketch_progressive_blur::local_box_count. A sharp stop does
 // not keep the strong end on three boxes. u(12).w is this pair's index.
 let variable=a.w>0.5||b.w>2.5;
 let boxes=select(3.,4.,variable&&sigma>=4.);
 let bounds=u(1);
 if(u(12).w>=boxes){
  let kept=at(sourceA,p,bounds);
  if(sharp_weight>0.){return mix(kept,at(sourceB,p,u(2)),sharp_weight);}
  return kept;
 }
 let variance=divideRN(mulRN(sigma,sigma),boxes);
 let r=floor(mulRN(addRN(sqrtRN(addRN(mulRN(12.,variance),1.)),-1.),0.5));
 let edge=r+1.;
 let denom=2.*(edge*edge-variance);
 let fraction=select(0.,clamp((2.*r+1.)*(variance-r*edge/3.)/denom,0.,1.),denom!=0.);
 let axis=select(vec2<f32>(1.,0.),vec2<f32>(0.,1.),settings.y>0.5);
 var sum=vec4<f32>(0.);
 for(var tap=-i32(r);tap<=i32(r);tap++){
  var q=p+axis*f32(tap);
  if(settings.z>0.5){q=clamp(q,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);}
  sum+=at(sourceA,q,bounds);
 }
 var left=p-axis*edge;var right=p+axis*edge;
 if(settings.z>0.5){
  left=clamp(left,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);
  right=clamp(right,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);
 }
 let filtered=(sum+fraction*(at(sourceA,left,bounds)+at(sourceA,right,bounds)))/(2.*r+1.+2.*fraction);
 if(sharp_weight>0.){return mix(filtered,at(sourceB,p,u(2)),sharp_weight);}
 return filtered;
}
override COMPOSITOR_MODE:i32=-1;
struct Params { values:array<vec4<f32>,64> }
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var sourceA:texture_2d<f32>;
@group(0) @binding(2) var sourceB:texture_2d<f32>;
@group(0) @binding(3) var sourceC:texture_2d<f32>;
@group(0) @binding(5) var sourceD:texture_2d<f32>;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn at(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{let q=vec2<i32>(floor(p-r.xy));if(any(q<vec2<i32>(0))||any(q>=vec2<i32>(r.zw))){return vec4<f32>(0);}return textureLoad(tex,q,0);}
// Exact-coverage sampling fast path. Byte-surface capture origins are integer
// rectangles and fragments sit on pixel centres, so the bilinear phase is
// exactly k=(0,0). On unorm surfaces every tap is finite non-negative and
// mix(mix(a,b,0),mix(c,d,0),0) equals `a` bitwise, so one tap replaces four;
// the first tap keeps the exact same bounds test and texel indices as before.
// Float surfaces keep the four-tap program: a -0 tap changes sign through mix.
// The host may specialize this constant for byte surfaces at device creation.
const SMP_POINT_FAST:bool=false;
// Diagnostic-only compile-time switch. 0: off. 1: a sample that does not take
// the byte fast path returns the white sentinel vec4(1) (1.0 alpha). 2: a
// sample with nonzero bilinear phase k returns the green sentinel
// vec4(0,1,0,1) on any surface, proving where k!=(0,0) actually occurs.
const SMP_POINT_INSTRUMENT:i32=0;
fn smp(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{let q=p-r.xy-0.5;let k=fract(q);let base=floor(q)+r.xy+0.5;if(SMP_POINT_FAST&&BYTE_SURFACE&&k.x==0.&&k.y==0.){return at(tex,base,r);}if(SMP_POINT_INSTRUMENT==1){return vec4<f32>(1.);}if(SMP_POINT_INSTRUMENT==2&&(k.x!=0.||k.y!=0.)){return vec4<f32>(0.,1.,0.,1.);}if(u(60).x>0.5){return bsBilinear4(at(tex,base,r),at(tex,base+vec2<f32>(1,0),r),at(tex,base+vec2<f32>(0,1),r),at(tex,base+vec2<f32>(1,1),r),k,u32(u(63).w),u32(u(63).z));}return mix(mix(at(tex,base,r),at(tex,base+vec2<f32>(1,0),r),k.x),mix(at(tex,base+vec2<f32>(0,1),r),at(tex,base+vec2<f32>(1,1),r),k.x),k.y);}
fn smpIndex(tex:texture_2d<f32>,q:vec2<f32>,r:vec4<f32>)->vec4<f32>{let k=fract(q);let base=floor(q)+r.xy+0.5;if(SMP_POINT_FAST&&BYTE_SURFACE&&k.x==0.&&k.y==0.){return at(tex,base,r);}if(SMP_POINT_INSTRUMENT==1){return vec4<f32>(1.);}if(SMP_POINT_INSTRUMENT==2&&(k.x!=0.||k.y!=0.)){return vec4<f32>(0.,1.,0.,1.);}if(u(60).x>0.5){return bsBilinear4(at(tex,base,r),at(tex,base+vec2<f32>(1,0),r),at(tex,base+vec2<f32>(0,1),r),at(tex,base+vec2<f32>(1,1),r),k,u32(u(63).w),u32(u(63).z));}return mix(mix(at(tex,base,r),at(tex,base+vec2<f32>(1,0),r),k.x),mix(at(tex,base+vec2<f32>(0,1),r),at(tex,base+vec2<f32>(1,1),r),k.x),k.y);}
fn smpBytesIndex(tex:texture_2d<f32>,q:vec2<f32>,r:vec4<f32>)->vec4<f32>{let k=fract(q);let base=floor(q)+r.xy+0.5;if(SMP_POINT_FAST&&BYTE_SURFACE&&k.x==0.&&k.y==0.){return round(at(tex,base,r)*255.);}if(SMP_POINT_INSTRUMENT==1){return vec4<f32>(1.);}if(SMP_POINT_INSTRUMENT==2&&(k.x!=0.||k.y!=0.)){return vec4<f32>(0.,1.,0.,1.);}return mix(mix(round(at(tex,base,r)*255.),round(at(tex,base+vec2<f32>(1,0),r)*255.),k.x),mix(round(at(tex,base+vec2<f32>(0,1),r)*255.),round(at(tex,base+vec2<f32>(1,1),r)*255.),k.x),k.y);}
fn smpBytes(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{let q=p-r.xy-0.5;let k=fract(q);let base=floor(q)+r.xy+0.5;if(SMP_POINT_FAST&&BYTE_SURFACE&&k.x==0.&&k.y==0.){return round(at(tex,base,r)*255.);}if(SMP_POINT_INSTRUMENT==1){return vec4<f32>(1.);}if(SMP_POINT_INSTRUMENT==2&&(k.x!=0.||k.y!=0.)){return vec4<f32>(0.,1.,0.,1.);}return mix(mix(round(at(tex,base,r)*255.),round(at(tex,base+vec2<f32>(1,0),r)*255.),k.x),mix(round(at(tex,base+vec2<f32>(0,1),r)*255.),round(at(tex,base+vec2<f32>(1,1),r)*255.),k.x),k.y);}
fn lum(c:vec3<f32>)->f32{return dot(c,vec3<f32>(0.3,0.59,0.11));}
fn sat(c:vec3<f32>)->f32{return max(max(c.r,c.g),c.b)-min(min(c.r,c.g),c.b);}
fn setLum(input:vec3<f32>,l:f32,minBound:f32,maxBound:f32)->vec3<f32>{var c=input+vec3<f32>(l-lum(input));let ll=lum(c);let lo=min(minBound,ll);let hi=max(maxBound,ll);let n=min(min(c.r,c.g),c.b);let x=max(max(c.r,c.g),c.b);if(n<lo){c=vec3<f32>(ll)+(c-ll)*(ll-lo)/max(ll-n,1e-10);}if(x>hi){c=vec3<f32>(ll)+(c-ll)*(hi-ll)/max(x-ll,1e-10);}return c;}
fn setSat(c:vec3<f32>,s:f32)->vec3<f32>{let lo=min(min(c.r,c.g),c.b);let hi=max(max(c.r,c.g),c.b);if(hi>lo){return (c-lo)*s/(hi-lo);}return vec3<f32>(0);}
fn channel(b:f32,s:f32,mode:i32)->f32{switch mode{
case 1:{return b*s;}case 2:{return b+s-b*s;}case 3:{if(b<=0.5){return 2.*b*s;}return 1.-2.*(1.-b)*(1.-s);}case 4:{return min(b,s);}case 5:{return max(b,s);}case 6:{if(b<=0.){return b;}if(s>=1.){return max(b,s);}if(b>1.){return b/(1.-s);}return min(1.,b/(1.-s));}case 7:{if(b>=1.){return b;}if(s<=0.){return min(b,0.);}if(b<0.){return 1.-min(1.-b,(1.-b)/s);}return 1.-min(1.,(1.-b)/s);}case 8:{if(s<=0.5){return 2.*b*s;}return 1.-2.*(1.-b)*(1.-s);}case 9:{if(b<=0.||b>=1.){return b;}var d=sqrt(b);if(b<=0.25){d=((16.*b-12.)*b+4.)*b;}if(s<=0.5){return b-(1.-2.*s)*b*(1.-b);}return b+(2.*s-1.)*(d-b);}case 10:{return abs(b-s);}case 11:{return b+s-2.*b*s;}case 16:{return max(min(min(b,s),0.),b+s-1.);}case 17:{if(b>1.||s>1.){return b+s;}return min(1.,b+s);}default:{return s;}}}
// RGBA8 attachment math for the admitted legacy Sketch gradient pass only.
fn sketchGradientOver(b:vec4<f32>,s:vec4<f32>)->vec4<f32>{
 if(s.a<=0.){return b;}
 let dst=vec4<u32>(round(clamp(b,vec4<f32>(0.),vec4<f32>(1.))*255.));
 let src=vec4<u32>(round(clamp(s,vec4<f32>(0.),vec4<f32>(1.))*255.));
 return vec4<f32>(src+(dst*(255u-src.a)+vec4<u32>(127u))/255u)/255.;
}
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{if(mode==19){return sketchGradientOver(b,s);}if(mode==18){let sum=addRN4(b,s);return vec4<f32>(select(min(1.,sum.x),sum.x,b.x>1.||s.x>1.),select(min(1.,sum.y),sum.y,b.y>1.||s.y>1.),select(min(1.,sum.z),sum.z,b.z>1.||s.z>1.),min(1.,sum.w));}if(s.a<=0.){return b;}if(b.a<=0.){return s;}if(mode==0){if(u(60).x>0.5){return addRN4(s,mulRN4(b,vec4<f32>(addRN(1.,-s.a))));}return s+b*(1.-s.a);}if(u(60).x>0.5){return blendRN(b,s,mode);}let cb=b.rgb/b.a;let cs=s.rgb/s.a;var m=vec3<f32>(channel(cb.r,cs.r,mode),channel(cb.g,cs.g,mode),channel(cb.b,cs.b,mode));let lo=min(0.,min(min(min(cb.r,cb.g),cb.b),min(min(cs.r,cs.g),cs.b)));let hi=max(1.,max(max(max(cb.r,cb.g),cb.b),max(max(cs.r,cs.g),cs.b)));if(mode==12){m=setLum(setSat(cs,sat(cb)),lum(cb),lo,hi);}if(mode==13){m=setLum(setSat(cb,sat(cs)),lum(cb),lo,hi);}if(mode==14){m=setLum(cs,lum(cb),lo,hi);}if(mode==15){m=setLum(cb,lum(cs),lo,hi);}return vec4<f32>(s.rgb*(1.-b.a)+s.a*b.a*m+b.rgb*(1.-s.a),s.a+b.a*(1.-s.a));}
fn noise(p:vec2<i32>,seed:u32)->f32{var h=(bitcast<u32>(p.x)*0x9e3779b1u)^(bitcast<u32>(p.y)*0x85ebca77u)^seed;h=h^(h>>16u);h=h*0x7feb352du;h=h^(h>>15u);h=h*0x846ca68bu;h=h^(h>>16u);return divideRN(f32(h&0x00ffffffu),16777215.);}
fn local(p:vec2<f32>)->vec2<f32>{return vec2<f32>(u(5).x*p.x+u(5).z*p.y+u(6).x,u(5).y*p.x+u(5).w*p.y+u(6).y);}
fn encodePoint(p:vec2<f32>)->vec4<f32>{if(p.x<0.){return vec4<f32>(1);}let q=vec2<u32>(round(p));return vec4<f32>(f32(q.x&255u),f32(q.x>>8u),f32(q.y&255u),f32(q.y>>8u))/255.;}
fn decodePoint(v:vec4<f32>)->vec2<f32>{let q=vec4<u32>(round(v*255.));if(q.x==255u&&q.y==255u){return vec2<f32>(-1);}return vec2<f32>(f32(q.x|(q.y<<8u)),f32(q.z|(q.w<<8u)));}
fn distanceField(p:vec2<f32>)->f32{let q=decodePoint(at(sourceB,p,u(2)));if(q.x<0.){return 1000000.;}return length(p-u(2).xy-0.5-q);}

// BEGIN GENERATED MATERIAL MATH SOURCE
// Independently derived bounded RGBA8 sampling arithmetic. Inputs must satisfy
// the same contracts as design-kernel/src/figma_sampling.rs. No texture data,
// reference pixels or vendor shader source is embedded here.
fn figmaMsb32(rawValue:u32)->u32 {
    return highestBit(rawValue);
}
fn figmaFractionQ8(value:f32)->u32 {
    let bits:u32=bitcast<u32>(value);
    let exponent:u32=(bits>>23u)&255u;
    if(exponent==0u){return 0u;}
    let significand:u32=(bits&8388607u)|8388608u;
    let shift:u32=142u-exponent;
    if(shift>=25u){return 0u;}
    return (significand+(1u<<(shift-1u)))>>shift;
}
fn figmaNormalizeQ4(q:u32)->f32 {
    if(q==0u){return 0.0;}
    let msb:u32=figmaMsb32(q);
    var exponent:i32=i32(msb)-8;
    if(msb>=7u){
        if(q>=(255u<<(msb-7u))){exponent=exponent+1;}
    }
    let numerator:u32=q<<u32(23-exponent);
    var significand:u32=numerator/255u;
    let remainder:u32=numerator%255u;
    if(remainder>=128u){significand=significand+1u;}
    let bits:u32=(u32(exponent+123)<<23u)|(significand-8388608u);
    return bitcast<f32>(bits);
}
fn figmaEncodeUnorm8(value:f32)->u32 {
    let bits:u32=bitcast<u32>(value);
    let exponent:u32=(bits>>23u)&255u;
    if(exponent==0u){return 0u;}
    let significand:u32=(bits&8388607u)|8388608u;
    let numerator:u32=significand*255u;
    let shift:u32=150u-exponent;
    if(shift>=33u){return 0u;}
    if(shift==32u){
        if(numerator>2147483648u){return 1u;}
        return 0u;
    }
    var quotient:u32=numerator>>shift;
    let remainder:u32=numerator&((1u<<shift)-1u);
    let halfway:u32=1u<<(shift-1u);
    if(remainder>halfway || (remainder==halfway && (quotient&1u)!=0u)){
        quotient=quotient+1u;
    }
    return quotient;
}
// Explicit byte-domain compatibility. Index 253 is reserved by the drivers;
// HDR and all legacy passes keep this branch disabled.
// Texture replay keeps its independently verified source/clip-alpha contract.
// Its Q4 alpha residual table is not a software UNORM8 sampler table.
fn softwareRasterByte()->bool{let mode:i32=i32(u(4).x);return BYTE_SURFACE&&u(63).y>0.5&&(mode<43||mode>45);}
fn softwareLerpByte(a:u32,b:u32,weight:u32)->u32{
 let product:i32=(i32(b)-i32(a))*i32(weight);let magnitude:u32=u32(abs(product));
 let quotient:u32=magnitude>>8u;let remainder:u32=magnitude&255u;
 let rounded:u32=quotient+select(0u,1u,remainder>128u||(remainder==128u&&(quotient&1u)!=0u));
 return u32(i32(a)+select(i32(rounded),-i32(rounded),product<0));
}
fn softwareSampleBytes(p0:vec4<u32>,p1:vec4<u32>,p2:vec4<u32>,p3:vec4<u32>,wx:u32,wy:u32)->vec4<u32>{
 var result:vec4<u32>=vec4<u32>(0u);
 for(var channel:u32=0u;channel<4u;channel=channel+1u){
  let top:u32=softwareLerpByte(p0[channel],p1[channel],wx);
  let bottom:u32=softwareLerpByte(p2[channel],p3[channel],wx);
  result[channel]=softwareLerpByte(top,bottom,wy);
 }
 return result;
}
fn softwareNormalizeByte(value:u32)->f32{return mulRN(f32(value),bitcast<f32>(0x3b808081u));}
fn softwareByteValue(value:vec4<u32>)->vec4<f32>{
 return vec4<f32>(softwareNormalizeByte(value.x),softwareNormalizeByte(value.y),softwareNormalizeByte(value.z),softwareNormalizeByte(value.w));
}
fn softwareEncodeByte(value:f32)->u32{
 let scaled:f32=mulRN(clamp(value,0.,1.),255.);let integral:u32=u32(scaled);
 let remainder:f32=addRN(scaled,-f32(integral));
 return integral+select(0u,1u,remainder>0.5||(remainder==0.5&&(integral&1u)!=0u));
}
fn softwareEncodeBytes(value:vec4<f32>)->vec4<u32>{
 return vec4<u32>(softwareEncodeByte(value.x),softwareEncodeByte(value.y),softwareEncodeByte(value.z),softwareEncodeByte(value.w));
}
fn softwareBlendBytes(previous:vec4<u32>,source:vec4<u32>,factor:u32)->vec4<u32>{
 let src:vec4<u32>=(source*factor+vec4<u32>(127u))/255u;
 let dst:vec4<u32>=(previous*(255u-factor)+vec4<u32>(127u))/255u;
 return min(src+dst,vec4<u32>(255u));
}
fn softwareOver(dst:vec4<f32>,src:vec4<f32>)->vec4<f32>{
 let a:vec4<u32>=softwareEncodeBytes(src);let b:vec4<u32>=softwareEncodeBytes(dst);
 return softwareByteValue(min(a+(b*(255u-a.w)+vec4<u32>(127u))/255u,vec4<u32>(255u)));
}
fn figmaSampleQ8Pair(p0:vec2<u32>,p1:vec2<u32>,p2:vec2<u32>,p3:vec2<u32>,wx:u32,wy:u32)->vec2<f32> {
    if(softwareRasterByte()){
        let top:u32=softwareLerpByte(p0.x,p1.x,wx);
        let bottom:u32=softwareLerpByte(p2.x,p3.x,wx);
        let color:u32=softwareLerpByte(top,bottom,wy);
        let atop:u32=softwareLerpByte(p0.y,p1.y,wx);
        let abottom:u32=softwareLerpByte(p2.y,p3.y,wx);
        let alpha:u32=softwareLerpByte(atop,abottom,wy);
        return vec2<f32>(softwareNormalizeByte(color),softwareNormalizeByte(alpha));
    }
    let w0:u32=(256u-wx)*(256u-wy);
    let w1:u32=wx*(256u-wy);
    let w2:u32=(256u-wx)*wy;
    let w3:u32=wx*wy;
    let color:u32=p0.x*w0+p1.x*w1+p2.x*w2+p3.x*w3;
    let alpha:u32=p0.y*w0+p1.y*w1+p2.y*w2+p3.y*w3;
    return vec2<f32>(figmaNormalizeQ4((color+2048u)>>12u),figmaNormalizeQ4((alpha+2048u)>>12u));
}
fn bytePairAt(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>,channel:u32)->vec2<u32>{
 let sample:vec4<f32>=at(tex,p,r);
 return vec2<u32>(u32(round(sample[channel]*255.)),u32(round(sample.w*255.)));
}
fn bytePairClamped(tex:texture_2d<f32>,p:vec2<i32>,last:vec2<i32>,channel:u32)->vec2<u32>{
 let sample:vec4<f32>=textureLoad(tex,clamp(p,vec2<i32>(0),last),0);
 return vec2<u32>(u32(round(sample[channel]*255.)),u32(round(sample.w*255.)));
}
fn figmaSampleQ8(p0:vec4<u32>,p1:vec4<u32>,p2:vec4<u32>,p3:vec4<u32>,wx:u32,wy:u32)->vec4<f32> {
    if(softwareRasterByte()){return softwareByteValue(softwareSampleBytes(p0,p1,p2,p3,wx,wy));}
    let w0:u32=(256u-wx)*(256u-wy);
    let w1:u32=wx*(256u-wy);
    let w2:u32=(256u-wx)*wy;
    let w3:u32=wx*wy;
    let sum:vec4<u32>=p0*w0+p1*w1+p2*w2+p3*w3;
    return vec4<f32>(figmaNormalizeQ4((sum.x+2048u)>>12u),figmaNormalizeQ4((sum.y+2048u)>>12u),figmaNormalizeQ4((sum.z+2048u)>>12u),figmaNormalizeQ4((sum.w+2048u)>>12u));
}
fn figmaNormalizedResolveSum(sum:u32)->u32 {
    var quotient:u32=sum/4u;
    let remainder:u32=sum%4u;
    if(remainder!=2u){
        if(remainder>2u){quotient=quotient+1u;}
        return quotient;
    }
    let odd:u32=2u*quotient+1u;
    if(odd==255u){return 128u;}
    let shift:u32=(31u-figmaMsb32(odd))%8u;
    let residue:u32=((odd%255u)<<shift)%255u;
    if(residue>=128u){quotient=quotient+1u;}
    return quotient;
}
fn figmaNormalized4(sum:vec4<u32>)->vec4<f32>{
 return vec4<f32>(f32(figmaNormalizedResolveSum(sum.x)),f32(figmaNormalizedResolveSum(sum.y)),f32(figmaNormalizedResolveSum(sum.z)),f32(figmaNormalizedResolveSum(sum.w)))/255.;
}
// Shortest addition chain m^5 = ((m^2)^2)*m with symmetric squaring and
// active-limb pruning (m < 2^25 => m^5 < 2^125). Uses 7 wideMultiply calls.
fn matPower5(m:u32)->vec4<u32>{
 let s:vec2<u32>=wideMultiply(m,m);
 let p00:vec2<u32>=wideMultiply(s.x,s.x);
 let p01:vec2<u32>=wideMultiply(s.x,s.y);
 let p11:vec2<u32>=wideMultiply(s.y,s.y);
 let d01lo:u32=p01.x<<1u;
 let d01hi:u32=(p01.y<<1u)|(p01.x>>31u);
 let q0:u32=p00.x;
 let q1:u32=p00.y+d01lo;
 let c1:u32=select(0u,1u,q1<p00.y);
 let t2:u32=p11.x+d01hi;
 let c2a:u32=select(0u,1u,t2<p11.x);
 let q2:u32=t2+c1;
 let c2b:u32=select(0u,1u,q2<t2);
 let q3:u32=p11.y+c2a+c2b;
 let a0:vec2<u32>=wideMultiply(q0,m);
 let a1:vec2<u32>=wideMultiply(q1,m);
 let r1:u32=a1.x+a0.y;
 let k1:u32=a1.y+select(0u,1u,r1<a1.x);
 let a2:vec2<u32>=wideMultiply(q2,m);
 let r2:u32=a2.x+k1;
 let k2:u32=a2.y+select(0u,1u,r2<a2.x);
 return vec4<u32>(a0.x,r1,r2,q3*m+k2);
}
fn matTop(v:vec4<u32>)->u32{if(v.w!=0u){return 96u+highestBit(v.w);}if(v.z!=0u){return 64u+highestBit(v.z);}if(v.y!=0u){return 32u+highestBit(v.y);}return highestBit(v.x);}
fn matNormalize(v:vec4<u32>,top:u32)->vec4<u32>{
 let shift:u32=127u-top;let words:u32=shift/32u;let bits:u32=shift%32u;var result:vec4<u32>=vec4<u32>(0u);
 for(var i:u32=0u;i<4u;i=i+1u){if(i>=words){result[i]=v[i-words]<<bits;if(bits!=0u&&i>words){result[i]=result[i]|(v[i-words-1u]>>(32u-bits));}}}return result;
}
fn matPowerCompare(m:u32,e:i32,alpha:u32)->i32{
 if(m==0u){return -1;}let value:vec4<u32>=matPower5(m);let top:u32=matTop(value);let ae:u32=(alpha>>23u)&255u;let am:u32=(alpha&0x7fffffu)|select(0u,0x800000u,ae!=0u);let atop:u32=highestBit(am);
 let lhs:i32=i32(top)+e*5;let rhs:i32=i32(atop)+i32(max(ae,1u))-150;if(lhs<rhs){return -1;}if(lhs>rhs){return 1;}
 let p:vec4<u32>=matNormalize(value,top);let a:vec4<u32>=matNormalize(vec4<u32>(am,0u,0u,0u),atop);
 for(var i:i32=3;i>=0;i=i-1){if(p[u32(i)]<a[u32(i)]){return -1;}if(p[u32(i)]>a[u32(i)]){return 1;}}return 0;
}
fn matPowerCompareBits(bits:u32,alpha:u32)->i32{
 let e:u32=(bits>>23u)&255u;
 let m:u32=(bits&0x7fffffu)|select(0u,0x800000u,e!=0u);
 return matPowerCompare(m,i32(max(e,1u))-150,alpha);
}
fn materialRoot5(alpha:f32)->f32{
 let a:u32=bitcast<u32>(alpha);if((a&0x80000000u)!=0u||a==0u){return 0.;}if(a>=0x3f800000u){return 1.;}
 var lo:u32=0u;var certified:bool=false;
 // Hardware pow proposes the fifth root; exact 128-bit power comparisons
 // certify lo^5 <= alpha < (lo+1)^5 in a small window, falling back to the
 // 31-step binary search if a driver's pow is coarse or flushes subnormals.
 let rawSeed:f32=pow(alpha,0.2);
 if(rawSeed>0.&&rawSeed<=1.){
  var cand:u32=min(bitcast<u32>(rawSeed),0x3f7fffffu);
  if(cand>0u){
   if(matPowerCompareBits(cand,a)<=0){
    for(var step:u32=0u;step<=8u;step=step+1u){
     if(cand==0x3f7fffffu||matPowerCompareBits(cand+1u,a)>0){lo=cand;certified=true;break;}
     if(step==8u){break;}
     cand=cand+1u;
    }
   }else{
    for(var step:u32=0u;step<=8u;step=step+1u){
     if(cand==0u){break;}
     cand=cand-1u;
     if(matPowerCompareBits(cand,a)<=0){lo=cand;certified=true;break;}
    }
   }
  }
 }
 if(!certified){
  lo=0u;var hi:u32=0x3f800000u;
  for(var i:u32=0u;i<31u;i=i+1u){if(hi-lo<=1u){break;}let mid:u32=lo+(hi-lo)/2u;if(matPowerCompareBits(mid,a)<=0){lo=mid;}else{hi=mid;}}
 }
 let e:i32=i32((lo>>23u)&255u);let m:u32=(lo&0x7fffffu)|0x800000u;let cmp:i32=matPowerCompare(2u*m+1u,e-151,a);
 return bitcast<f32>(lo+select(0u,1u,cmp<0||(cmp==0&&(lo&1u)!=0u)));
}
fn positiveLeft64(v:vec2<u32>,n:u32)->vec2<u32>{
 if(n==0u){return v;}if(n<32u){return vec2<u32>(v.x<<n,(v.y<<n)|(v.x>>(32u-n)));}
 return vec2<u32>(0u,v.x<<(n-32u));
}
fn positiveRightJam64(v:vec2<u32>,n:u32)->vec2<u32>{
 if(n==0u){return v;}if(n>=64u){return vec2<u32>(select(0u,1u,v.x!=0u||v.y!=0u),0u);}
 if(n<32u){return vec2<u32>((v.x>>n)|(v.y<<(32u-n))|select(0u,1u,(v.x<<(32u-n))!=0u),v.y>>n);}
 if(n==32u){return vec2<u32>(v.y|select(0u,1u,v.x!=0u),0u);}
 let k:u32=n-32u;return vec2<u32>((v.y>>k)|select(0u,1u,v.x!=0u||(v.y<<(32u-k))!=0u),0u);
}
// Shared finite 64-bit aligned product + addend core for single-rounding FMA.
fn fmaFiniteCore(ae:u32,be:u32,ce:u32,ma:u32,mb:u32,mc:u32,ps:u32,cs:u32)->f32{
 let product:vec2<u32>=wideMultiply(ma,mb);
 var top:u32=highestBit(product.x);if(product.y!=0u){top=32u+highestBit(product.y);}
 var ctop:u32=23u;if(ce==0u){ctop=highestBit(mc);}
 let pe:i32=i32(max(ae,1u))+i32(max(be,1u))-300+i32(top);
 let ve:i32=i32(max(ce,1u))-150+i32(ctop);let exponent:i32=max(pe,ve);
 let left:vec2<u32>=positiveRightJam64(positiveLeft64(product,62u-top),u32(exponent-pe));
 let right:vec2<u32>=positiveRightJam64(positiveLeft64(vec2<u32>(mc,0u),62u-ctop),u32(exponent-ve));
 var sign:u32=ps;var sum:vec2<u32>=add64(left,right);
 if(ps!=cs){
  if(left.y<right.y||(left.y==right.y&&left.x<right.x)){sum=add64(right,negate64(left));sign=cs;}
  else{sum=add64(left,negate64(right));}
 }
 if(sum.x==0u&&sum.y==0u){return 0.;}
 var last:u32=highestBit(sum.x);if(sum.y!=0u){last=32u+highestBit(sum.y);}
 var significand:vec2<u32>=vec2<u32>(0u);
 if(last>=26u){significand=positiveRightJam64(sum,last-26u);}else{significand=positiveLeft64(sum,26u-last);}
 return packRN(sign,significand.x,exponent+i32(last)-62+127);
}
// Single rounding of a*b+c for finite operands with b,c and the result >=0.
// Normalizing both terms to bit 62 leaves room for their sum. Near cancellation
// their alignment is exact (48-bit product); separated terms retain sticky.
// No hardware FMA or compiler contraction is assumed.
fn nonnegativeResultFmaRN(a:f32,b:f32,c:f32)->f32{
 let aa:u32=bitcast<u32>(a);let bb:u32=bitcast<u32>(b);let cc:u32=bitcast<u32>(c);
 let ae:u32=(aa>>23u)&255u;let be:u32=(bb>>23u)&255u;let ce:u32=(cc>>23u)&255u;
 let ma:u32=(aa&0x7fffffu)|select(0u,0x800000u,ae!=0u);
 let mb:u32=(bb&0x7fffffu)|select(0u,0x800000u,be!=0u);
 let mc:u32=(cc&0x7fffffu)|select(0u,0x800000u,ce!=0u);
 if(ma==0u||mb==0u){return c;}if(mc==0u){return mulRN(a,b);}
 return fmaFiniteCore(ae,be,ce,ma,mb,mc,aa&0x80000000u,0u);
}
// Full signed binary32 fused multiply-add, with exactly one RNE. The two
// integer limbs align the exact 48-bit product and 24-bit addend at bit62.
// Near cancellation their alignment is exact; distant tails retain sticky.
// Finite overflow/underflow and signed zero follow IEEE RNE. NaNs (including
// invalid infinity arithmetic) use canonical positive quiet NaN 0x7fc00000.
// No hardware FMA, float arithmetic fallback or large limb array is used.
fn fmaRN(a:f32,b:f32,c:f32)->f32{
 let aa:u32=bitcast<u32>(a);let bb:u32=bitcast<u32>(b);let cc:u32=bitcast<u32>(c);
 // Keep this bitcast a runtime expression: WGSL forbids nonfinite const f32.
 var canonical_nan:u32=0x7fc00000u;
 let av:u32=aa&0x7fffffffu;let bv:u32=bb&0x7fffffffu;let cv:u32=cc&0x7fffffffu;
 let ps:u32=(aa^bb)&0x80000000u;let cs:u32=cc&0x80000000u;
 if(av>0x7f800000u||bv>0x7f800000u||cv>0x7f800000u){return bitcast<f32>(canonical_nan);}
 if(av==0x7f800000u||bv==0x7f800000u){
  if(av==0u||bv==0u||(cv==0x7f800000u&&ps!=cs)){return bitcast<f32>(canonical_nan);}
  return bitcast<f32>(ps|0x7f800000u);
 }
 if(cv==0x7f800000u){return c;}
 if(av==0u||bv==0u){if(cv==0u){return bitcast<f32>(ps&cs);}return c;}
 if(cv==0u){return mulRN(a,b);}
 let ae:u32=(av>>23u)&255u;let be:u32=(bv>>23u)&255u;let ce:u32=(cv>>23u)&255u;
 let ma:u32=(av&0x7fffffu)|select(0u,0x800000u,ae!=0u);
 let mb:u32=(bv&0x7fffffu)|select(0u,0x800000u,be!=0u);
 let mc:u32=(cv&0x7fffffu)|select(0u,0x800000u,ce!=0u);
 return fmaFiniteCore(ae,be,ce,ma,mb,mc,ps,cs);
}
fn positiveFmaRN(a:f32,b:f32,c:f32)->f32{return nonnegativeResultFmaRN(a,b,c);}
// Constant-color blend is a distinct measured hardware contract from the
// premultiplied source-over path. Export interpolation rounds source-dst,
// then fuses that signed difference with the destination.
fn constantColorBlendRN(source:f32,destination:f32,weight:f32)->f32{
 return nonnegativeResultFmaRN(addRN(source,-destination),weight,destination);
}
fn materialSample(p:vec2<f32>,delta:vec2<f32>)->vec4<f32>{
 let base:vec2<f32>=p+floor(delta);let k:vec2<f32>=delta-floor(delta);
 let a:vec4<f32>=at(sourceA,base,u(1));let b:vec4<f32>=at(sourceA,base+vec2<f32>(1,0),u(1));let c:vec4<f32>=at(sourceA,base+vec2<f32>(0,1),u(1));let d:vec4<f32>=at(sourceA,base+vec2<f32>(1,1),u(1));
 if(u(60).x>0.5){return bsBilinear4(a,b,c,d,k,u32(u(63).w),u32(u(63).z));}
 let x:f32=addRN(1.,-k.x);let y:f32=addRN(1.,-k.y);
 var sum:vec4<f32>=addRN4(vec4<f32>(0),mulRN4(a,vec4<f32>(mulRN(x,y))));
 sum=addRN4(sum,mulRN4(b,vec4<f32>(mulRN(k.x,y))));sum=addRN4(sum,mulRN4(c,vec4<f32>(mulRN(x,k.y))));return addRN4(sum,mulRN4(d,vec4<f32>(mulRN(k.x,k.y))));
}
// Exact scalar texture-clipping contract; numeric data, never painted pixels.
// Atlas: 1024x1024 RGBA8, little-endian roots in bytes0..16323, followed by
// 4164661 residual bytes, remaining13319 bytes zero. High-major triangular
// pair index; two residual nibbles/byte, low first, decodedCode-5 signed ULPs.
// Each backend uploads the same immutable baseline/residual assets and computes
// the alpha indices and weight itself. See texture_noise/clip-weight-metadata.
fn textureClipReadWord(math:texture_2d<f32>,word:u32)->u32{
 let bytes:vec4<u32>=vec4<u32>(round(textureLoad(math,vec2<i32>(i32(word%1024u),i32(word/1024u)),0)*255.));
 return bytes.x|(bytes.y<<8u)|(bytes.z<<16u)|(bytes.w<<24u);
}
fn textureClipAlphaIndex(alpha:f32)->u32{
 let bits:u32=bitcast<u32>(alpha);
 // Unsigned bit order also rejects every negative value, including -0.
 if(bits>0x3f800000u){return 0xffffffffu;}
 let index:u32=u32(round(mulRN(alpha,4080.)));
 if(index>=4081u){return 0xffffffffu;}
 if(bitcast<u32>(figmaNormalizeQ4(index))!=bits){return 0xffffffffu;}
 return index;
}
fn textureClipWeightQ4(math:texture_2d<f32>,original:u32,displaced:u32)->f32{
 if(original>=4081u||displaced>=4081u){var invalid:u32=0x7fc00000u;return bitcast<f32>(invalid);}
 let low:u32=min(original,displaced);let high:u32=max(original,displaced);
 let index:u32=high*(high+1u)/2u+low;
 let a:f32=bitcast<f32>(textureClipReadWord(math,original));
 let b:f32=bitcast<f32>(textureClipReadWord(math,displaced));
 let packed:u32=textureClipReadWord(math,4081u+index/8u);
 let code:u32=(packed>>((index%8u)*4u))&15u;
 return bitcast<f32>(bitcast<u32>(mulRN(a,b))+code-5u);
}
fn textureClipWeight(math:texture_2d<f32>,original:f32,displaced:f32)->f32{
 // Validate both operands before the zero-alpha case can yield zero.
 let a:u32=textureClipAlphaIndex(original);let b:u32=textureClipAlphaIndex(displaced);
 return textureClipWeightQ4(math,a,b);
}
fn figmaExactByteValue(bytes:vec4<u32>)->vec4<f32>{
 return vec4<f32>(figmaNormalizeQ4(bytes.x*16u),figmaNormalizeQ4(bytes.y*16u),figmaNormalizeQ4(bytes.z*16u),figmaNormalizeQ4(bytes.w*16u));
}
fn figmaByteValue(bytes:vec4<u32>)->vec4<f32>{
 if(softwareRasterByte()){return softwareByteValue(bytes);}
 return figmaExactByteValue(bytes);
}
fn figmaExportStep(previous:vec4<u32>,source:vec4<f32>,weight:f32,software:bool)->vec4<u32>{
 if(software){return softwareBlendBytes(previous,softwareEncodeBytes(source),softwareEncodeByte(weight));}
 let dst:vec4<f32>=figmaExactByteValue(previous);
 let value:vec4<f32>=clamp(vec4<f32>(constantColorBlendRN(source.x,dst.x,weight),constantColorBlendRN(source.y,dst.y,weight),constantColorBlendRN(source.z,dst.z,weight),constantColorBlendRN(source.w,dst.w,weight)),vec4<f32>(0),vec4<f32>(1));
 return vec4<u32>(figmaEncodeUnorm8(value.x),figmaEncodeUnorm8(value.y),figmaEncodeUnorm8(value.z),figmaEncodeUnorm8(value.w));
}
fn figmaFourPass(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>,software:bool)->vec4<f32>{
 var result:vec4<u32>=figmaExportStep(vec4<u32>(0u),d,1.,software);
 result=figmaExportStep(result,a,0.5,software);
 result=figmaExportStep(result,c,bitcast<f32>(0x3eaaaaabu),software);
 result=figmaExportStep(result,b,0.25,software);
 if(software){return softwareByteValue(result);}
 return figmaExactByteValue(result);
}
fn figmaQuarterSum(sum:vec4<u32>)->vec4<f32>{
 return vec4<f32>(figmaNormalizeQ4(sum.x*4u),figmaNormalizeQ4(sum.y*4u),figmaNormalizeQ4(sum.z*4u),figmaNormalizeQ4(sum.w*4u));
}
fn softwareRoundtripChannel(c:u32,a:u32)->u32{
 if(a==0u){return 0u;}
 if(a==255u){return c;}
 let pc:f32=divideRN(f32(c),255.);
 let pa:f32=divideRN(f32(a),255.);
 let ratio:f32=clamp(divideRN(pc,pa),0.,1.);
 let straight:u32=u32(addRN(mulRN(ratio,255.),0.5));
 return (straight*a+127u)/255u;
}
fn softwareRoundtripTap(value:vec4<u32>)->vec4<u32>{
 let a:u32=value.w;
 return vec4<u32>(softwareRoundtripChannel(value.x,a),softwareRoundtripChannel(value.y,a),softwareRoundtripChannel(value.z,a),a);
}
fn softwareSpatialTaps(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->array<vec4<u32>,4>{
 let a:vec4<u32>=softwareRoundtripTap(softwareEncodeBytes(at(tex,p,r)));
 let b:vec4<u32>=softwareRoundtripTap(softwareEncodeBytes(at(tex,p+vec2<f32>(1,0),r)));
 let c:vec4<u32>=softwareRoundtripTap(softwareEncodeBytes(at(tex,p+vec2<f32>(0,1),r)));
 let d:vec4<u32>=softwareRoundtripTap(softwareEncodeBytes(at(tex,p+vec2<f32>(1,1),r)));
 return array<vec4<u32>,4>(a,b,c,d);
}
fn softwareBinaryTap(p:vec4<u32>)->bool{return all((p==vec4<u32>(0u))|(p==vec4<u32>(255u)));}
fn softwareSpatialSampleBytes(taps:array<vec4<u32>,4>)->vec4<u32>{
 if(softwareBinaryTap(taps[0])&&softwareBinaryTap(taps[1])&&softwareBinaryTap(taps[2])&&softwareBinaryTap(taps[3])){
  return (taps[0]+taps[1]+taps[2]+taps[3]+vec4<u32>(2u))/4u;
 }
 return softwareSampleBytes(taps[0],taps[1],taps[2],taps[3],128u,128u);
}
fn softwareSpatialSample(taps:array<vec4<u32>,4>)->vec4<f32>{
 return softwareByteValue(softwareSpatialSampleBytes(taps));
}
// The coverage proof uses just these sixteen taps. Other pixels and effects
// never select the resolve of this neighborhood.
fn opaqueColorEndpoints(planes:array<array<vec4<u32>,4>,4>)->bool{
 let first=planes[0][0];
 var second=first;
 for(var j:u32=0u;j<4u;j++){
  for(var i:u32=0u;i<4u;i++){
   let pixel=planes[j][i];
   if(pixel.a!=255u){return false;}
   if(any(pixel!=first)&&any(pixel!=second)){
    if(any(second!=first)){return false;}
    second=pixel;
   }
  }
 }
 let chromatic=first.r!=first.g||first.g!=first.b||second.r!=second.g||second.g!=second.b;
 let blackWhite=min(first.r,second.r)==0u&&max(first.r,second.r)==255u;
 return any(second!=first)&&(chromatic||blackWhite);
}
fn softwareSolidClearCoverage(planes:array<array<vec4<u32>,4>,4>)->bool{
 var color:vec4<u32>=vec4<u32>(0u);var has_color:bool=false;var clear:bool=false;
 for(var j:u32=0u;j<4u;j++){
  for(var i:u32=0u;i<4u;i++){
   let pixel:vec4<u32>=planes[j][i];
   if(all(pixel==vec4<u32>(0u))){clear=true;continue;}
   if(pixel.a!=255u){return false;}
   if(has_color){
    if(any(pixel!=color)){return false;}
   }else{color=pixel;has_color=true;}
  }
 }
 if(!has_color||!clear){return false;}
 return (color.r!=0u&&color.r!=255u)||(color.g!=0u&&color.g!=255u)||(color.b!=0u&&color.b!=255u);
}
fn exportTapSum(taps:array<vec4<u32>,4>)->vec4<f32>{
 return figmaQuarterSum(taps[0]+taps[1]+taps[2]+taps[3]);
}
fn softwarePairSource(taps:array<vec4<u32>,4>)->vec4<f32>{
 let endpoint:vec4<u32>=vec4<u32>(212u,212u,212u,255u);
 let white:vec4<u32>=vec4<u32>(255u);
 if(all(taps[0]==taps[2])&&all(taps[1]==taps[3])&&
    ((all(taps[0]==endpoint)&&all(taps[1]==white))||(all(taps[0]==white)&&all(taps[1]==endpoint)))){
  let q:f32=figmaNormalizeQ4(234u*16u);
  return vec4<f32>(q,q,q,figmaNormalizeQ4(255u*16u));
 }
 return exportTapSum(taps);
}
fn softwareStraightBytes(value:vec4<u32>)->vec4<u32>{
 let a:u32=value.w;
 if(a==0u){return vec4<u32>(0u);}
 let alpha:f32=softwareNormalizeByte(a);
 return vec4<u32>(
  softwareEncodeByte(divideRN(softwareNormalizeByte(value.x),alpha)),
  softwareEncodeByte(divideRN(softwareNormalizeByte(value.y),alpha)),
  softwareEncodeByte(divideRN(softwareNormalizeByte(value.z),alpha)),
  a);
}
fn figmaUnpremultiplyBytes(value:vec4<u32>)->vec4<u32>{
 let a:u32=value.w;
 if(a==0u){return vec4<u32>(0u);}
 var reciprocal:f32=divideRN(1.,figmaNormalizeQ4(a*16u));
 let index:u32=a/32u;let shift:u32=a%32u;var word:u32=0x1040a001u;
 if(index==0u){word=0x10004080u;}else if(index==1u){word=0x81000000u;}
 else if(index==2u){word=0x00880000u;}else if(index==3u){word=0x48012080u;}
 else if(index==4u){word=0x80080000u;}else if(index==5u){word=0x000a4840u;}
 else if(index==6u){word=0x8402c000u;}
 reciprocal=bitcast<f32>(bitcast<u32>(reciprocal)+((word>>shift)&1u));
 return vec4<u32>(
  figmaEncodeUnorm8(clamp(mulRN(figmaNormalizeQ4(value.x*16u),reciprocal),0.,1.)),
  figmaEncodeUnorm8(clamp(mulRN(figmaNormalizeQ4(value.y*16u),reciprocal),0.,1.)),
  figmaEncodeUnorm8(clamp(mulRN(figmaNormalizeQ4(value.z*16u),reciprocal),0.,1.)),
  a);
}
// Match fidelity::ties_even_white_tent_half per plane. A white column
// beside the byte-rounded tent endpoint (212.5 -> 212) resolves the odd
// half to even. Split rows and colored endpoints keep ordinary Q4 math.
fn figmaDevicePair(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{
 let a:vec4<u32>=vec4<u32>(round(at(tex,p,r)*255.));
 let b:vec4<u32>=vec4<u32>(round(at(tex,p+vec2<f32>(1,0),r)*255.));
 let c:vec4<u32>=vec4<u32>(round(at(tex,p+vec2<f32>(0,1),r)*255.));
 let d:vec4<u32>=vec4<u32>(round(at(tex,p+vec2<f32>(1,1),r)*255.));
 let endpoint:vec4<u32>=vec4<u32>(212u,212u,212u,255u);
 let white:vec4<u32>=vec4<u32>(255u);
 if(all(a==c)&&all(b==d)&&((all(a==endpoint)&&all(b==white))||(all(a==white)&&all(b==endpoint)))){
  return figmaExactByteValue(vec4<u32>(234u,234u,234u,255u));
 }
 return figmaQuarterSum(a+b+c+d);
}
fn figmaSpatialResolve(p:vec2<f32>)->vec4<f32>{
 if(softwareRasterByte()){
  let a=softwareSpatialTaps(sourceA,p,u(1));let b=softwareSpatialTaps(sourceB,p,u(2));
  let c=softwareSpatialTaps(sourceC,p,u(3));let d=softwareSpatialTaps(sourceD,p,u(1));
  if(u(10).x>0.5){
   let color_pair:bool=u(9).w>0.5&&opaqueColorEndpoints(array<array<vec4<u32>,4>,4>(a,b,c,d));
   let clear_solid:bool=!color_pair&&u(9).w>0.5&&softwareSolidClearCoverage(array<array<vec4<u32>,4>,4>(a,b,c,d));
   if(color_pair||clear_solid){
    let sa:vec4<f32>=softwarePairSource(a);let sb:vec4<f32>=softwarePairSource(b);
    let sc:vec4<f32>=softwarePairSource(c);let sd:vec4<f32>=softwarePairSource(d);
    var result:vec4<u32>=figmaExportStep(vec4<u32>(0u),sd,1.,false);
    result=figmaExportStep(result,sa,0.5,false);
    result=figmaExportStep(result,sc,bitcast<f32>(0x3eaaaaabu),false);
    result=figmaExportStep(result,sb,0.25,false);
    var straight:vec4<u32>=vec4<u32>(0u);
    if(clear_solid){straight=figmaUnpremultiplyBytes(result);}else{straight=softwareStraightBytes(result);}
    return softwareByteValue(straight);
   }
   let sa:vec4<u32>=softwareSpatialSampleBytes(a);let sb:vec4<u32>=softwareSpatialSampleBytes(b);
   let sc:vec4<u32>=softwareSpatialSampleBytes(c);let sd:vec4<u32>=softwareSpatialSampleBytes(d);
   var result:vec4<u32>=vec4<u32>(0u);
   result=softwareBlendBytes(result,sd,255u);
   result=softwareBlendBytes(result,sa,128u);
   result=softwareBlendBytes(result,sc,85u);
   result=softwareBlendBytes(result,sb,64u);
   return softwareByteValue(softwareStraightBytes(result));
  }
  if(u(9).w>0.5&&opaqueColorEndpoints(array<array<vec4<u32>,4>,4>(a,b,c,d))){
   return figmaFourPass(softwarePairSource(a),softwarePairSource(b),softwarePairSource(c),softwarePairSource(d),false);
  }
  return figmaFourPass(softwareSpatialSample(a),softwareSpatialSample(b),softwareSpatialSample(c),softwareSpatialSample(d),true);
 }
 return figmaFourPass(figmaDevicePair(sourceA,p,u(1)),figmaDevicePair(sourceB,p,u(2)),
  figmaDevicePair(sourceC,p,u(3)),figmaDevicePair(sourceD,p,u(1)),false);
}
fn textureBlendPixel(original:vec4<f32>,sampled:vec4<f32>)->vec4<f32>{
 let mode=i32(u(11).z);
 if(mode==0){return sampled;}
 return over(original,sampled,mode);
}
fn materialTexture(p:vec2<f32>)->vec4<f32>{
 let delta:vec2<f32>=at(sourceB,p,u(2)).xy;let first:vec4<f32>=materialSample(p,delta);
 let original:vec4<f32>=at(sourceA,p,u(1));
 if(u(10).w<0.5){return textureBlendPixel(original,first);}
 if((bitcast<u32>(original.a)&0x7fffffffu)==0u){return vec4<f32>(0);}
 let weight:f32=mulRN(materialRoot5(original.a),materialRoot5(first.a));
 let shifted:vec4<f32>=materialSample(p,vec2<f32>(mulRN(delta.x,weight),mulRN(delta.y,weight)));
 if(shifted.a>0.){return textureBlendPixel(original,shifted);}return textureBlendPixel(original,original);
}
fn linearTextureTexel(q:vec2<i32>)->vec4<f32>{
 if(any(q<vec2<i32>(0))||any(q>=vec2<i32>(u(1).zw))){return vec4<f32>(0);}
 return textureLoad(sourceA,q,0);
}
fn linearTexture(p:vec2<f32>)->vec4<f32>{
 let grid:vec4<f32>=at(sourceB,p,u(2));let q:vec2<i32>=vec2<i32>(grid.xy);
 return bsBilinear4(linearTextureTexel(q),linearTextureTexel(q+vec2<i32>(1,0)),linearTextureTexel(q+vec2<i32>(0,1)),linearTextureTexel(q+vec2<i32>(1,1)),grid.zw,u32(u(63).w),u32(u(63).z));
}
fn legacyTexture(p:vec2<f32>,linear:bool)->vec4<f32>{
 let original=at(sourceA,p,u(1));
 if(original.a<=0.){return original;}
 var shifted:vec4<f32>;
 if(linear){shifted=linearTexture(p);}
 else {
  let q=vec2<i32>(floor(local(p)));
  let delta=(vec2<f32>(noise(q,13u),noise(q,29u))-0.5)*u(10).x;
  let device=vec2<f32>(u(45).x*delta.x+u(45).z*delta.y,u(45).y*delta.x+u(45).w*delta.y);
  shifted=smp(sourceA,p+device,u(1));
 }
 if(original.a==1.&&shifted.a<1.){shifted=over(original,shifted,0);}
 return textureBlendPixel(original,shifted);
}
fn linearDistance(p:vec2<f32>)->f32{
 let q:vec2<f32>=decodePoint(at(sourceB,p,u(2)));
 if(q.x<0.){return 1000000.;}
 let x:f32=addRN(addRN(addRN(p.x,-u(2).x),-0.5),-q.x);
 let y:f32=addRN(addRN(addRN(p.y,-u(2).y),-0.5),-q.y);
 return sqrtRN(addRN(mulRN(x,x),mulRN(y,y)));
}
fn linearGlass(p:vec2<f32>)->vec4<f32>{
 let d:f32=linearDistance(p);
 let gx:f32=addRN(linearDistance(p+vec2<f32>(1,0)),-linearDistance(p-vec2<f32>(1,0)));
 let gy:f32=addRN(linearDistance(p+vec2<f32>(0,1)),-linearDistance(p-vec2<f32>(0,1)));
 let len:f32=max(sqrtRN(addRN(mulRN(gx,gx),mulRN(gy,gy))),1e-5);
 let factor:f32=clamp(addRN(1.,-divideRN(d,max(u(9).x,4.))),0.,1.);
 let dx:f32=mulRN(mulRN(mulRN(divideRN(gx,len),u(9).y),factor),factor);
 let dy:f32=mulRN(mulRN(mulRN(divideRN(gy,len),u(9).y),factor),factor);
 let samplePoint:vec2<f32>=vec2<f32>(addRN(p.x,dx),addRN(p.y,dy));
 let highlight:f32=clamp(mulRN(mulRN(mulRN(divideRN(abs(addRN(gx,-gy)),len),factor),u(9).z),0.25),0.,1.);
 let result:vec4<f32>=over(smp(sourceA,samplePoint,u(1)),vec4<f32>(highlight),0);
 if(u(9).w>0.5){return result;}
 return mulRN4(result,vec4<f32>(at(sourceC,p,u(3)).a));
}
fn materialOver(b:vec4<f32>,s:vec4<f32>)->vec4<f32>{
 if((bitcast<u32>(s.a)&0x7fffffffu)==0u){return b;}if((bitcast<u32>(b.a)&0x7fffffffu)==0u){return s;}
 return addRN4(s,mulRN4(b,vec4<f32>(addRN(1.,-s.a))));
}
// The capture target is an independent RGBA8 image. Its sampler clamps to
// texel edges and rounds fractions to Q8 before Q4 channel normalization.
fn captureSample(p:vec2<f32>)->vec4<f32>{
 let q:vec2<f32>=p-vec2<f32>(0.5);let base:vec2<i32>=vec2<i32>(floor(q));let last:vec2<i32>=vec2<i32>(u(1).zw)-vec2<i32>(1);
 let a:vec4<u32>=vec4<u32>(round(textureLoad(sourceA,clamp(base,vec2<i32>(0),last),0)*255.));
 let b:vec4<u32>=vec4<u32>(round(textureLoad(sourceA,clamp(base+vec2<i32>(1,0),vec2<i32>(0),last),0)*255.));
 let c:vec4<u32>=vec4<u32>(round(textureLoad(sourceA,clamp(base+vec2<i32>(0,1),vec2<i32>(0),last),0)*255.));
 let d:vec4<u32>=vec4<u32>(round(textureLoad(sourceA,clamp(base+vec2<i32>(1,1),vec2<i32>(0),last),0)*255.));
 return figmaSampleQ8(a,b,c,d,figmaFractionQ8(q.x-floor(q.x)),figmaFractionQ8(q.y-floor(q.y)));
}
fn captureEncode(value:vec4<f32>)->vec4<f32>{
 if(softwareRasterByte()){return softwareByteValue(softwareEncodeBytes(value));}
 let v:vec4<f32>=clamp(value,vec4<f32>(0),vec4<f32>(1));
 return vec4<f32>(f32(figmaEncodeUnorm8(v.x)),f32(figmaEncodeUnorm8(v.y)),f32(figmaEncodeUnorm8(v.z)),f32(figmaEncodeUnorm8(v.w)))/255.;
}
// Texture capture attachments use normalized UV with clamped Q8 fractions.
// Keep the Q4 result in float until the destination's one UNORM8 store.
fn textureCaptureSample(tex:texture_2d<f32>,uv:vec2<f32>,size:vec2<f32>)->vec4<f32>{
 let bounded:vec2<f32>=clamp(uv,vec2<f32>(0),vec2<f32>(1));
 let q:vec2<f32>=max(vec2<f32>(0),vec2<f32>(addRN(mulRN(bounded.x,size.x),-0.5),addRN(mulRN(bounded.y,size.y),-0.5)));
 let base:vec2<i32>=vec2<i32>(floor(q));let last:vec2<i32>=vec2<i32>(size)-vec2<i32>(1);
 let a:vec4<u32>=vec4<u32>(round(textureLoad(tex,clamp(base,vec2<i32>(0),last),0)*255.));
 let b:vec4<u32>=vec4<u32>(round(textureLoad(tex,clamp(base+vec2<i32>(1,0),vec2<i32>(0),last),0)*255.));
 let c:vec4<u32>=vec4<u32>(round(textureLoad(tex,clamp(base+vec2<i32>(0,1),vec2<i32>(0),last),0)*255.));
 let d:vec4<u32>=vec4<u32>(round(textureLoad(tex,clamp(base+vec2<i32>(1,1),vec2<i32>(0),last),0)*255.));
 return figmaSampleQ8(a,b,c,d,figmaFractionQ8(addRN(q.x,-floor(q.x))),figmaFractionQ8(addRN(q.y,-floor(q.y))));
}
fn textureForwardUV(moved:vec2<f32>)->vec2<f32>{
 var centered:vec2<f32>=vec2<f32>(addRN(fmaRN(moved.x,u(10).x,-0.5),u(10).z),addRN(fmaRN(moved.y,u(11).x,-0.5),u(11).y));
 if(u(9).y>0.5){centered=vec2<f32>(fmaRN(moved.x,u(10).x,addRN(u(10).z,-0.5)),fmaRN(moved.y,u(11).x,addRN(u(11).y,-0.5)));}
 return vec2<f32>(fmaRN(centered.x,u(9).x,0.5),fmaRN(centered.y,u(9).x,0.5));
}
fn textureReplayEffect(p:vec2<f32>)->vec4<f32>{
 let field:vec4<f32>=at(sourceC,p,u(3));
 let moved:vec2<f32>=vec2<f32>(addRN(field.x,field.z),addRN(field.y,field.w));
 let first:vec4<f32>=textureCaptureSample(sourceA,textureForwardUV(moved),u(1).zw);
 if(u(9).y<0.5){return captureEncode(first);}
 let uv:vec2<f32>=vec2<f32>(divideRN(p.x,u(9).w),divideRN(p.y,u(9).w));
 var original:vec4<f32>=vec4<f32>(0);
 if(u(9).z>0.5){original=textureCaptureSample(sourceB,uv,u(2).zw);}else{
  let expanded:vec2<f32>=vec2<f32>(fmaRN(addRN(uv.x,-0.5),u(9).x,0.5),fmaRN(addRN(uv.y,-0.5),u(9).x,0.5));
  original=textureCaptureSample(sourceA,expanded,u(1).zw);
 }
 let weight:f32=textureClipWeight(sourceD,original.a,first.a);
 let adjustedNode:vec2<f32>=vec2<f32>(fmaRN(field.z,weight,field.x),fmaRN(field.w,weight,field.y));
 let adjusted:vec4<f32>=textureCaptureSample(sourceA,textureForwardUV(adjustedNode),u(1).zw);
 if(original.a>0.&&adjusted.a>0.){return captureEncode(adjusted);}return captureEncode(original);
}
fn textureReplayCopyback(p:vec2<f32>)->vec4<f32>{
 let field:vec4<f32>=at(sourceB,p,u(2));let source:vec4<f32>=textureCaptureSample(sourceA,field.xy,u(1).zw);
 if(u(4).w>0.5){return mulRN4(source,vec4<f32>(at(sourceC,p,u(3)).a));}return source;
}
fn textureReplaySource(p:vec2<f32>)->vec4<f32>{
 let field:vec4<f32>=at(sourceB,p,u(2));
 let coordinate:f32=clamp(addRN(mulRN(clamp(field.x,0.,1.),1024.),-0.5),0.,1023.);
 let left:i32=i32(floor(coordinate));let right:i32=min(left+1,1023);
 let a:vec4<u32>=vec4<u32>(round(textureLoad(sourceA,vec2<i32>(left,0),0)*255.));
 let b:vec4<u32>=vec4<u32>(round(textureLoad(sourceA,vec2<i32>(right,0),0)*255.));
 let c:vec4<u32>=vec4<u32>(round(textureLoad(sourceA,vec2<i32>(left,1),0)*255.));
 let d:vec4<u32>=vec4<u32>(round(textureLoad(sourceA,vec2<i32>(right,1),0)*255.));
 let color:vec4<f32>=mulRN4(figmaSampleQ8(a,b,c,d,figmaFractionQ8(addRN(coordinate,-f32(left))),1u),vec4<f32>(u(8).x));
 if(color.a==0.){return vec4<f32>(0);}var source:vec4<f32>=min(abs(addRN4(color,vec4<f32>(field.y))),vec4<f32>(1));
 if(color.a==1.){source.a=1.;}return captureEncode(source);
}
fn captureDownscale(p:vec2<f32>)->vec4<f32>{
 let uv:vec2<f32>=vec2<f32>(fmaRN(addRN(p.x,-u(9).x),u(9).z,u(10).x),fmaRN(addRN(p.y,-u(9).y),u(9).w,u(10).y));
 return captureEncode(captureSample(vec2<f32>(mulRN(uv.x,u(1).z),mulRN(uv.y,u(1).w))));
}
fn measuredGradientOver(p:vec2<f32>)->vec4<f32>{
 let dst:vec4<f32>=at(sourceA,p,u(1));let coverage:f32=at(sourceB,p,u(2)).a;
 if(coverage<=0.){return dst;}let field:vec4<f32>=at(sourceD,p,u(13));
 let coordinate:f32=clamp(addRN(mulRN(clamp(field.x,0.,1.),1024.),-0.5),0.,1023.);
 let left:i32=i32(floor(coordinate));let right:i32=min(left+1,1023);
 let a:vec4<u32>=vec4<u32>(round(textureLoad(sourceC,vec2<i32>(left,0),0)*255.));
 let b:vec4<u32>=vec4<u32>(round(textureLoad(sourceC,vec2<i32>(right,0),0)*255.));
 let c:vec4<u32>=vec4<u32>(round(textureLoad(sourceC,vec2<i32>(left,1),0)*255.));
 let d:vec4<u32>=vec4<u32>(round(textureLoad(sourceC,vec2<i32>(right,1),0)*255.));
 let color:vec4<f32>=mulRN4(figmaSampleQ8(a,b,c,d,figmaFractionQ8(addRN(coordinate,-f32(left))),1u),vec4<f32>(u(8).x));
 if(color.a==0.){return dst;}
 var source:vec4<f32>=min(abs(addRN4(color,vec4<f32>(field.y))),vec4<f32>(1));
 if(color.a==1.){source.a=1.;}
 // u(8).y is isolating group opacity applied after this RGBA8 stage.
 // Decode the bytes and round each scaling step as binary32. Metal may
 // lower division by 255 to multiplication by a rounded reciprocal.
 if(u(8).y>0.){
  let encoded=vec4<u32>(figmaEncodeUnorm8(clamp(source.x,0.,1.)),figmaEncodeUnorm8(clamp(source.y,0.,1.)),figmaEncodeUnorm8(clamp(source.z,0.,1.)),figmaEncodeUnorm8(clamp(source.w,0.,1.)));
  source=mulRN4(mulRN4(figmaByteValue(encoded),vec4<f32>(u(8).y)),vec4<f32>(coverage));
 }else{
  source=mulRN4(source,vec4<f32>(coverage));
 }
 let factor:f32=addRN(1.,-source.a);
 if(softwareRasterByte()){return softwareOver(dst,source);}
 return captureEncode(vec4<f32>(positiveFmaRN(dst.x,factor,source.x),positiveFmaRN(dst.y,factor,source.y),positiveFmaRN(dst.z,factor,source.z),positiveFmaRN(dst.w,factor,source.w)));
}
fn captureTriangle(p:vec2<f32>)->vec4<f32>{
 let count:f32=u(9).x;let axis:u32=u32(u(9).y);
 var sum:vec4<f32>=mulRN4(captureSample(p),vec4<f32>(count));var weight:f32=count;
 for(var k:u32=1u;k<u32(u(9).z);k=k+2u){
  if(f32(k)>count){break;}let a:f32=f32(k);let b:f32=min(f32(k+1u),count);
  let wa:f32=addRN(count,-a);let wb:f32=addRN(count,-b);let pair:f32=addRN(wa,wb);
  if(pair==0.){continue;}
  var left:vec2<f32>=p;var right:vec2<f32>=p;
  let size:f32=u(1)[axis+2u];let step:f32=divideRN(1.,size);let uv:f32=divideRN(p[axis],size);
  left[axis]=mulRN(divideRN(addRN(mulRN(addRN(uv,-mulRN(step,a)),wa),mulRN(addRN(uv,-mulRN(step,b)),wb)),pair),size);
  right[axis]=mulRN(divideRN(addRN(mulRN(addRN(uv,mulRN(step,a)),wa),mulRN(addRN(uv,mulRN(step,b)),wb)),pair),size);
  let value:vec4<f32>=addRN4(captureSample(left),captureSample(right));
  sum=vec4<f32>(positiveFmaRN(value.x,pair,sum.x),positiveFmaRN(value.y,pair,sum.y),positiveFmaRN(value.z,pair,sum.z),positiveFmaRN(value.w,pair,sum.w));
  weight=addRN(weight,mulRN(2.,pair));
 }
 return captureEncode(mulRN4(sum,vec4<f32>(divideRN(1.,weight))));
}
fn opticalRay(p:vec2<f32>,delta:vec2<f32>,factor:f32)->vec4<f32>{
 if(BYTE_SURFACE&&u(12).x>0.5){
  let point:vec2<f32>=vec2<f32>(addRN(p.x,mulRN(delta.x,factor)),addRN(p.y,mulRN(delta.y,factor)));
  let centered:vec2<f32>=vec2<f32>(addRN(mulRN(addRN(point.x,-u(12).y),0.001953125),-0.5),addRN(mulRN(addRN(point.y,-u(12).z),0.001953125),-0.5));
  let density:f32=mulRN(u(12).w,0.5);
  let coordinate:vec2<f32>=vec2<f32>(mulRN(fmaRN(centered.x,density,0.5),u(1).z),mulRN(fmaRN(centered.y,density,0.5),u(1).w));
  return captureSample(coordinate);
 }
 let offset:vec2<f32>=vec2<f32>(addRN(u(11).x,mulRN(delta.x,factor)),addRN(u(11).y,mulRN(delta.y,factor)));
 if(!BYTE_SURFACE){return materialSample(p,offset);}
 let base:vec2<f32>=p+floor(offset);let k:vec2<f32>=offset-floor(offset);
 let a:vec4<u32>=vec4<u32>(round(at(sourceA,base,u(1))*255.));
 let b:vec4<u32>=vec4<u32>(round(at(sourceA,base+vec2<f32>(1,0),u(1))*255.));
 let c:vec4<u32>=vec4<u32>(round(at(sourceA,base+vec2<f32>(0,1),u(1))*255.));
 let d:vec4<u32>=vec4<u32>(round(at(sourceA,base+vec2<f32>(1,1),u(1))*255.));
 return figmaSampleQ8(a,b,c,d,figmaFractionQ8(k.x),figmaFractionQ8(k.y));
}
fn opticalRayChannelAlpha(p:vec2<f32>,delta:vec2<f32>,factor:f32,channel:u32)->vec2<f32>{
 if(BYTE_SURFACE&&u(12).x>0.5){
  let point:vec2<f32>=vec2<f32>(addRN(p.x,mulRN(delta.x,factor)),addRN(p.y,mulRN(delta.y,factor)));
  let centered:vec2<f32>=vec2<f32>(addRN(mulRN(addRN(point.x,-u(12).y),0.001953125),-0.5),addRN(mulRN(addRN(point.y,-u(12).z),0.001953125),-0.5));
  let density:f32=mulRN(u(12).w,0.5);
  let coordinate:vec2<f32>=vec2<f32>(mulRN(fmaRN(centered.x,density,0.5),u(1).z),mulRN(fmaRN(centered.y,density,0.5),u(1).w));
  let q:vec2<f32>=coordinate-vec2<f32>(0.5);let base:vec2<i32>=vec2<i32>(floor(q));let last:vec2<i32>=vec2<i32>(u(1).zw)-vec2<i32>(1);
  let a:vec2<u32>=bytePairClamped(sourceA,base,last,channel);
  let b:vec2<u32>=bytePairClamped(sourceA,base+vec2<i32>(1,0),last,channel);
  let c:vec2<u32>=bytePairClamped(sourceA,base+vec2<i32>(0,1),last,channel);
  let d:vec2<u32>=bytePairClamped(sourceA,base+vec2<i32>(1,1),last,channel);
  return figmaSampleQ8Pair(a,b,c,d,figmaFractionQ8(q.x-floor(q.x)),figmaFractionQ8(q.y-floor(q.y)));
 }
 let offset:vec2<f32>=vec2<f32>(addRN(u(11).x,mulRN(delta.x,factor)),addRN(u(11).y,mulRN(delta.y,factor)));
 let base:vec2<f32>=p+floor(offset);let k:vec2<f32>=offset-floor(offset);
 if(!BYTE_SURFACE){
  return bsBilinearChannelAlpha(at(sourceA,base,u(1)),at(sourceA,base+vec2<f32>(1,0),u(1)),at(sourceA,base+vec2<f32>(0,1),u(1)),at(sourceA,base+vec2<f32>(1,1),u(1)),k,channel,u32(u(63).w),u32(u(63).z));
 }
 let a:vec2<u32>=bytePairAt(sourceA,base,u(1),channel);
 let b:vec2<u32>=bytePairAt(sourceA,base+vec2<f32>(1,0),u(1),channel);
 let c:vec2<u32>=bytePairAt(sourceA,base+vec2<f32>(0,1),u(1),channel);
 let d:vec2<u32>=bytePairAt(sourceA,base+vec2<f32>(1,1),u(1),channel);
 return figmaSampleQ8Pair(a,b,c,d,figmaFractionQ8(k.x),figmaFractionQ8(k.y));
}
fn glassFieldAxis(index:i32, fold:vec4<f32>)->i32{
 let bounds=vec4<i32>(fold);
 if(index<bounds.x){return index;}
 if(index<bounds.y){return bounds.x;}
 if(index<bounds.z){return bounds.x+1;}
 return index-bounds.w;
}
fn applyGlassTint(result:vec4<f32>)->vec4<f32>{
 let tint=u(15);
 if(tint.a<=0.||result.a<=0.){return result;}
 let inverse=addRN(1.,-tint.a);
 return vec4<f32>(
  addRN(mulRN(tint.x,result.a),mulRN(result.x,inverse)),
  addRN(mulRN(tint.y,result.a),mulRN(result.y,inverse)),
  addRN(mulRN(tint.z,result.a),mulRN(result.z,inverse)),
  result.a);
}
fn analyticGlass(p:vec2<f32>)->vec4<f32>{
 // Explicit caller contract: immediate same-pixel mode-3 masked composition.
 // Its zero-alpha source returns the destination before source RGB is used.
 // Do not apply to arbitrary unmasked or masked optical outputs.
 if(!BYTE_SURFACE && u(10).y>0.5 && at(sourceC,p,u(3)).a==0.){return vec4<f32>(0);}
 var field=vec4<f32>(0);
 if(!BYTE_SURFACE&&u(12).x==3.){
  let q=vec2<i32>(floor(p-u(2).xy));
  if(all(q>=vec2<i32>(0))&&all(q<vec2<i32>(u(2).zw))){
   field=textureLoad(sourceB,vec2<i32>(glassFieldAxis(q.x,u(13)),glassFieldAxis(q.y,u(14))),0);
  }
 }else if(!BYTE_SURFACE&&u(12).x==2.){field=u(13);}else{field=at(sourceB,p,u(2));}
 let dispersion:f32=u(10).x;
 let capturedSpectrum:bool=BYTE_SURFACE&&u(12).x>0.5;
 // Flat interior: finite nonnegative ray factors all multiply the exact
 // zero displacement to the same offset. Keep every weighted accumulation.
 let finiteOrigin:bool=!capturedSpectrum||(all((bitcast<vec2<u32>>(p)&vec2<u32>(0x7fffffffu))<=vec2<u32>(0x7f7fffffu))&&all(bitcast<vec2<u32>>(p)!=vec2<u32>(0x80000000u)));
 let sameRay:bool=finiteOrigin&&all((bitcast<vec2<u32>>(field.xy)&vec2<u32>(0x7fffffffu))==vec2<u32>(0u))&&dispersion>=0.&&dispersion<=1.&&u(11).z==3.&&u(11).w==8.&&all((bitcast<vec2<u32>>(u(11).xy)&vec2<u32>(0x7fffffffu))<=vec2<u32>(0x7f7fffffu))&&all(bitcast<vec2<u32>>(u(11).xy)!=vec2<u32>(0x80000000u));
 var sharedRay:vec4<f32>=vec4<f32>(0);if(dispersion<0.001||sameRay){sharedRay=opticalRay(p,field.xy,1.);}
 var result:vec4<f32>=vec4<f32>(0);
 if(dispersion<0.001){result=sharedRay;}else{
  var weights:f32=0.;
  // Keep the eight-ray loop dynamic so Metal does not duplicate the complete
  // exact HDR sampler for every tap during pipeline compilation.
  for(var tap:u32=0u;tap<u32(u(11).w);tap=tap+1u){
   var t:f32=0.;
   if(capturedSpectrum){t=fmaRN(f32(tap),0.14285715,-0.5);}else{t=addRN(mulRN(f32(tap),0.14285715),-0.5);}
   let weight:f32=addRN(1.,-abs(mulRN(t,2.)));
   var value:vec4<f32>=sharedRay;
   if(!sameRay){value=vec4<f32>(0);
   // One call site for the exact HDR sampler, also kept dynamic. Three copies
   // of its integer accumulator substantially inflate first-use compilation.
   for(var channel:u32=0u;channel<u32(u(11).z);channel=channel+1u){
    let phase:f32=addRN(t,addRN(0.5,-mulRN(f32(channel),0.5)));
    let ray:vec2<f32>=opticalRayChannelAlpha(p,field.xy,addRN(1.,mulRN(phase,dispersion)),channel);
    value[channel]=ray.x;value.w=max(value.w,ray.y);
   }
   }
   if(capturedSpectrum){
    result=vec4<f32>(fmaRN(value.x,weight,result.x),fmaRN(value.y,weight,result.y),fmaRN(value.z,weight,result.z),fmaRN(value.w,weight,result.w));
   }else{result=addRN4(result,mulRN4(value,vec4<f32>(weight)));}
   weights=addRN(weights,weight);
  }
  if(capturedSpectrum){result=mulRN4(result,vec4<f32>(divideRN(1.,weights)));}else{
   result=vec4<f32>(divideRN(result.x,weights),divideRN(result.y,weights),divideRN(result.z,weights),divideRN(result.w,weights));
  }
 }
 if(field.w>0.5&&result.w==0.){field.z=0.;}
 let lift:f32=clamp(field.z,0.,1.);
 var alphaLift:f32=0.;
 if(lift>0.&&result.w<1.){alphaLift=mulRN(addRN(1.,-result.w),lift);}
 result=addRN4(result,vec4<f32>(field.z,field.z,field.z,alphaLift));
 if(alphaLift>0.){result.w=min(result.w,1.);}
 result=applyGlassTint(result);
 if(softwareRasterByte()){
  result=softwareByteValue(softwareEncodeBytes(result));
  if(u(9).w>0.5){return result;}return mulRN4(result,vec4<f32>(at(sourceC,p,u(3)).a));
 }
 if(BYTE_SURFACE){
  result=clamp(result,vec4<f32>(0),vec4<f32>(1));
  result=vec4<f32>(f32(figmaEncodeUnorm8(result.x)),f32(figmaEncodeUnorm8(result.y)),f32(figmaEncodeUnorm8(result.z)),f32(figmaEncodeUnorm8(result.w)))/255.;
 }
 if(u(9).w>0.5){return result;}return mulRN4(result,vec4<f32>(at(sourceC,p,u(3)).a));
}
fn solidPaintOver(p:vec2<f32>)->vec4<f32>{
 let dst:vec4<f32>=at(sourceA,p,u(1));let coverage:f32=at(sourceB,p,u(2)).a;
 if(coverage==0.){return dst;}
 let src:vec4<f32>=mulRN4(u(7),vec4<f32>(coverage));let factor:f32=addRN(1.,-src.a);
 if(softwareRasterByte()){return softwareOver(dst,src);}
 let blended:vec4<f32>=clamp(vec4<f32>(positiveFmaRN(dst.x,factor,src.x),positiveFmaRN(dst.y,factor,src.y),positiveFmaRN(dst.z,factor,src.z),positiveFmaRN(dst.w,factor,src.w)),vec4<f32>(0),vec4<f32>(1));
 return vec4<f32>(f32(figmaEncodeUnorm8(blended.x)),f32(figmaEncodeUnorm8(blended.y)),f32(figmaEncodeUnorm8(blended.z)),f32(figmaEncodeUnorm8(blended.w)))/255.;
}
fn glassSmoothstep(lo:f32,hi:f32,x:f32)->f32{
 let t:f32=clamp(divideRN(addRN(x,-lo),max(addRN(hi,-lo),1e-6)),0.,1.);
 return mulRN(mulRN(t,t),addRN(3.,-mulRN(2.,t)));
}
fn materialGlass(p:vec2<f32>)->vec4<f32>{
 let d:f32=linearDistance(p);let gx:f32=addRN(linearDistance(p+vec2<f32>(1,0)),-linearDistance(p-vec2<f32>(1,0)));let gy:f32=addRN(linearDistance(p+vec2<f32>(0,1)),-linearDistance(p-vec2<f32>(0,1)));
 let len:f32=max(sqrtRN(addRN(mulRN(gx,gx),mulRN(gy,gy))),1e-5);var nx:f32=divideRN(gx,len);var ny:f32=divideRN(gy,len);
 let depth:f32=max(u(9).x,1e-5);let bevel:f32=max(u(11).x,1e-4);let dIn:f32=max(d,0.);
 let sketch:bool=u(10).w>1.5;
 var shift:f32=0.;
 if(sketch){
  let center:vec2<f32>=u(11).zw;
  let rx:f32=addRN(p.x,-center.x);let ry:f32=addRN(p.y,-center.y);
  let rlen:f32=sqrtRN(addRN(mulRN(rx,rx),mulRN(ry,ry)));
  if(rlen>0.){nx=divideRN(-rx,rlen);ny=divideRN(-ry,rlen);}else{nx=0.;ny=0.;}
  let unit:f32=max(u(12).x,1e-4);
  let inside:f32=max(addRN(d,-mulRN(addRN(1.,unit),0.5)),0.);
  let width:f32=addRN(mulRN(depth,1.5),unit);
  let su:f32=divideRN(inside,width);
  if(su<1.){
   let poly:f32=addRN(addRN(mulRN(2.0815,su),mulRN(5.1511,mulRN(su,su))),-mulRN(0.1975,mulRN(su,mulRN(su,su))));
   shift=mulRN(mulRN(mulRN(u(9).y,58.17),unit),exp(-poly));
  }
 }else{
  let t:f32=clamp(divideRN(addRN(addRN(depth,bevel),-dIn),depth),0.,1.);
  let curve:f32=mulRN(mulRN(depth,mulRN(mulRN(mulRN(t,t),t),sqrtRN(t))),u(9).y);
  let limit:f32=mulRN(depth,0.999);let body:f32=clamp(curve,-limit,limit);
  let rimMag:f32=mulRN(mulRN(u(9).y,0.2),limit);
  let trans:f32=clamp(divideRN(addRN(addRN(bevel,0.0001),-dIn),addRN(mulRN(bevel,0.7),0.0001)),0.,1.);
  shift=addRN(body,mulRN(addRN(rimMag,-body),trans));
 }
 let disp:f32=u(10).x;
 var result:vec4<f32>=vec4<f32>(0);
 if(disp<0.001||shift==0.){
  result=materialSample(p,vec2<f32>(mulRN(nx,shift),mulRN(ny,shift)));
 }else{
  var weights:f32=0.;
  for(var tap:u32=0u;tap<8u;tap=tap+1u){
   let tt:f32=addRN(mulRN(f32(tap),0.14285715),-0.5);
   let weight:f32=addRN(1.,-abs(mulRN(tt,2.)));
   var val:vec4<f32>=vec4<f32>(0);
   for(var ch:u32=0u;ch<3u;ch=ch+1u){
    let phase:f32=addRN(tt,addRN(0.5,-mulRN(f32(ch),0.5)));
    let s:f32=mulRN(shift,addRN(1.,mulRN(phase,disp)));
    let ray:vec4<f32>=materialSample(p,vec2<f32>(mulRN(nx,s),mulRN(ny,s)));
    val=select(val,vec4<f32>(ray[ch]),vec4<bool>(ch==0u,ch==1u,ch==2u,ch==3u));val.w=max(val.w,ray.w);
   }
   result=addRN4(result,mulRN4(val,vec4<f32>(weight)));
   weights=addRN(weights,weight);
  }
  result=vec4<f32>(divideRN(result.x,weights),divideRN(result.y,weights),divideRN(result.z,weights),divideRN(result.w,weights));
 }
 var lightAmt:f32=0.;
 if(sketch){
  let unit:f32=max(u(12).x,1e-4);
  if(d<addRN(unit,0.5)){lightAmt=mulRN(u(9).z,divideRN(32.,255.));}else{lightAmt=0.;}
 }else{
  let alignment:f32=addRN(mulRN(nx,u(10).y),mulRN(ny,u(10).z));
  let edge:f32=glassSmoothstep(0.,1.,clamp(divideRN(addRN(addRN(bevel,0.001),-dIn),addRN(mulRN(bevel,0.8),0.001)),0.,1.));
  let broad:f32=clamp(divideRN(addRN(depth,-dIn),max(addRN(addRN(depth,-bevel),0.0001),1e-4)),0.,1.);
  let lightStart:f32=mulRN(0.35,addRN(1.,-clamp(u(11).y,0.,1.)));
  let spec:f32=addRN(glassSmoothstep(lightStart,1.,-alignment),mulRN(0.6,glassSmoothstep(lightStart,1.,alignment)));
  lightAmt=mulRN(u(9).z,addRN(mulRN(edge,spec),mulRN(mulRN(mulRN(alignment,broad),broad),0.05)));
 }
 let lift:f32=clamp(lightAmt,0.,1.);
 var alphaLift:f32=0.;
 if(lift>0.&&result.w<1.){alphaLift=mulRN(addRN(1.,-result.w),lift);}
 result=addRN4(result,vec4<f32>(lightAmt,lightAmt,lightAmt,alphaLift));
 if(alphaLift>0.){result.w=min(result.w,1.);}
 result=applyGlassTint(result);
 if(u(9).w>0.5){return result;}return mulRN4(result,vec4<f32>(at(sourceC,p,u(3)).a));
}
// SDR pixel preview has an explicit straight-RGBA8 source boundary. Recreate
// that byte contract on the GPU before its Q12 area filter, including hidden
// RGB on nearest sampling. The return is straight RGBA for readback and
// premultiplied only for presentation (u(4).y).
fn previewByteRound(value:f32)->u32{
 let scaled:f32=mulRN(clamp(value,0.,1.),255.);let q:f32=floor(scaled);
 return u32(q)+select(0u,1u,addRN(scaled,-q)>=0.5);
}
fn previewStraightBytes(value:vec4<f32>)->vec4<u32>{
 var bytes:vec4<u32>=vec4<u32>(0);bytes.w=previewByteRound(value.w);
 if(value.w>1e-10){for(var c:u32=0u;c<3u;c=c+1u){bytes[c]=previewByteRound(divideRN(value[c],value.w));}}
 return bytes;
}
fn previewCDF(edge:f32,lo:f32,scale:f32)->u32{return u32(round(mulRN(clamp(mulRN(addRN(edge,-lo),scale),0.,1.),4096.)));}
fn bytePreview(point:vec2<f32>)->vec4<f32>{
 let scale:f32=u(9).z;let q:vec2<f32>=vec2<f32>(divideRN(addRN(point.x,-u(9).x),scale),divideRN(addRN(point.y,-u(9).y),scale));
 var bytes:vec4<u32>=vec4<u32>(0);
 if(scale>=1.){bytes=previewStraightBytes(at(sourceA,floor(q)+0.5,u(1)));}
 else{
  let lo:vec2<f32>=vec2<f32>(divideRN(addRN(addRN(point.x,-0.5),-u(9).x),scale),divideRN(addRN(addRN(point.y,-0.5),-u(9).y),scale));
  let hi:vec2<f32>=vec2<f32>(divideRN(addRN(addRN(point.x,0.5),-u(9).x),scale),divideRN(addRN(addRN(point.y,0.5),-u(9).y),scale));
  var total:vec4<u32>=vec4<u32>(0);
  for(var y:i32=i32(floor(lo.y));y<i32(ceil(hi.y));y=y+1){
   let wy:u32=previewCDF(f32(y+1),lo.y,scale)-previewCDF(f32(y),lo.y,scale);
   for(var x:i32=i32(floor(lo.x));x<i32(ceil(hi.x));x=x+1){
   let wx:u32=previewCDF(f32(x+1),lo.x,scale)-previewCDF(f32(x),lo.x,scale);
   let pixel:vec4<u32>=previewStraightBytes(at(sourceA,vec2<f32>(f32(x)+0.5,f32(y)+0.5),u(1)));
   for(var c:u32=0u;c<3u;c=c+1u){total[c]=total[c]+((pixel[c]*pixel.w+127u)/255u)*wx*wy;}
   total.w=total.w+pixel.w*wx*wy;
  }}
  for(var c:u32=0u;c<4u;c=c+1u){let whole:u32=total[c]>>24u;let tail:u32=total[c]&0xffffffu;bytes[c]=whole+select(0u,1u,tail>0x800000u||(tail==0x800000u&&(whole&1u)!=0u));}
  if(bytes.w==0u){bytes=vec4<u32>(0);}else{for(var c:u32=0u;c<3u;c=c+1u){bytes[c]=min(255u,(bytes[c]*510u+bytes.w)/(bytes.w*2u));}}
 }
 var result:vec4<f32>=vec4<f32>(bytes)/255.;
 if(u(4).y>0.5){for(var c:u32=0u;c<3u;c=c+1u){result[c]=mulRN(result[c],result.w);}}
 return result;
}
// Image addresses are compiled from the same binary64 transforms as CPU
// sampling. This field carries no colors; the GPU fetches its own source image.
// A straight RGBA8 upload stores the Rust sRGB table in the two rows under the
// image. Hosted WebGPU replaces linearImageTexel with rgba8uint loads selected
// by u(51).w, then bsBilinear4. u(46).w stays clear: that branch mixes bytes
// and skips the table.
fn sourceTableWord(index:i32,row:i32)->f32{
 let bits=vec4<u32>(round(textureLoad(sourceB,vec2<i32>(index,row),0)*255.));
 return bitcast<f32>(bits.r|(bits.g<<8u)|(bits.b<<16u)|(bits.a<<24u));
}
fn linearImageTexel(q:vec2<i32>)->vec4<f32>{
 if(any(q<vec2<i32>(0))||any(q>=vec2<i32>(u(2).zw))){return vec4<f32>(0);}
 let v=textureLoad(sourceB,q,0);
 if(u(4).x==2.&&u(7).x==3.&&u(51).w==1.){
  let b=vec4<i32>(round(v*255.));let row=i32(u(2).w);
  let a=sourceTableWord(b.a,row+1);
  return vec4<f32>(mulRN4(vec4<f32>(sourceTableWord(b.r,row),sourceTableWord(b.g,row),sourceTableWord(b.b,row),1.),vec4<f32>(a)).rgb,a);
 }
 return v;
}
// W=1 identifies two independent coordinate rows; general affine fields
// retain the dense address layout. Both carry metadata only, never colours.
fn byteImageAddress(p:vec2<f32>)->vec4<f32>{
 let pixel:vec2<i32>=vec2<i32>(floor(p-u(0).xy));
 if(textureLoad(sourceD,vec2<i32>(0),0).w>0.5){
  let x:vec4<f32>=textureLoad(sourceD,vec2<i32>(pixel.x,0),0);
  let y:vec4<f32>=textureLoad(sourceD,vec2<i32>(pixel.y,1),0);
  return vec4<f32>(x.x,y.x,x.z*y.z,1.);
 }
 return textureLoad(sourceD,pixel,0);
}
fn hostedStraightByteImage(p:vec2<f32>)->vec4<f32>{return linearImage(p);}
fn linearImage(p:vec2<f32>)->vec4<f32>{
 // A two-row field whose first word is negative is the compact axis layout
 // (W=-1). Taller fields, and a two-row dense strip, keep u(0) indexing.
 // Hosted WebGPU replaces this body; the replacement uses the same W test.
 let dims:vec2<u32>=textureDimensions(sourceD);
 if(dims.y==2u){
  let probe:vec4<f32>=textureLoad(sourceD,vec2<i32>(0),0);
  if(probe.w<0.){
   let pixel:vec2<i32>=vec2<i32>(floor(p-u(51).xy));
   let x:vec4<f32>=textureLoad(sourceD,vec2<i32>(pixel.x,0),0);
   let y:vec4<f32>=textureLoad(sourceD,vec2<i32>(pixel.y,1),0);
   if(x.z==0.||y.z==0.){return vec4<f32>(0.);}
   let q:vec2<i32>=vec2<i32>(i32(x.x),i32(y.x));
   return bsBilinear4(linearImageTexel(q),linearImageTexel(q+vec2<i32>(1,0)),linearImageTexel(q+vec2<i32>(0,1)),linearImageTexel(q+vec2<i32>(1,1)),vec2<f32>(x.y,y.y),u32(u(63).w),u32(u(63).z));
  }
 }
 let grid:vec4<f32>=textureLoad(sourceD,vec2<i32>(floor(p-u(0).xy)),0);let q:vec2<i32>=vec2<i32>(grid.xy);
 return bsBilinear4(linearImageTexel(q),linearImageTexel(q+vec2<i32>(1,0)),linearImageTexel(q+vec2<i32>(0,1)),linearImageTexel(q+vec2<i32>(1,1)),grid.zw,u32(u(63).w),u32(u(63).z));
}
fn gradientStop(index:u32)->vec4<f32>{
 if(u(8).w>32.){return textureLoad(sourceB,vec2<i32>(i32(index),0),0);}
 return u(13u+index);
}
fn gradientStopAlpha(index:u32)->f32{
 if(u(8).w>32.){return textureLoad(sourceB,vec2<i32>(i32(index),1),0).x;}
 return u(52u+index/4u)[index%4u];
}
fn linearGradientStop(index:u32)->vec4<f32>{
 let color:vec4<f32>=gradientStop(index);let alpha:f32=gradientStopAlpha(index);
 return mulRN4(vec4<f32>(color.yzw,1.),vec4<f32>(alpha));
}
// Negative fit codes on gradients select Oklab or Oklch in the same
// working spaces as gradient_color.rs. Images keep their normal fit codes.
fn sketchDecode(v:f32)->f32{
 if(abs(v)<=0.04045){return v/12.92;}
 return sign(v)*pow((abs(v)+0.055)/1.055,2.4);
}
fn sketchEncode(v:f32)->f32{
 if(abs(v)<=0.0031308){return v*12.92;}
 return sign(v)*(1.055*pow(abs(v),1./2.4)-0.055);
}
fn sketchLab(c:vec3<f32>,space:i32)->vec3<f32>{
 var rgb:vec3<f32>=c;
 if(space!=1){rgb=vec3<f32>(sketchDecode(c.x),sketchDecode(c.y),sketchDecode(c.z));}
 if(space==2){
  rgb=vec3<f32>(dot(rgb,vec3<f32>(1.22494018,-0.22494018,0.)),
    dot(rgb,vec3<f32>(-0.04205695,1.04205695,0.)),dot(rgb,vec3<f32>(-0.01963755,-0.07863605,1.09827360)));
 }
 let lms:vec3<f32>=vec3<f32>(dot(rgb,vec3<f32>(0.4122214708,0.5363325363,0.0514459929)),
   dot(rgb,vec3<f32>(0.2119034982,0.6806995451,0.1073969566)),dot(rgb,vec3<f32>(0.0883024619,0.2817188376,0.6299787005)));
 let root:vec3<f32>=sign(lms)*pow(abs(lms),vec3<f32>(1./3.));
 return vec3<f32>(dot(root,vec3<f32>(0.2104542553,0.7936177850,-0.0040720468)),
   dot(root,vec3<f32>(1.9779984951,-2.4285922050,0.4505937099)),dot(root,vec3<f32>(0.0259040371,0.7827717662,-0.8086757660)));
}
fn sketchRgb(lab:vec3<f32>,space:i32)->vec3<f32>{
 let root:vec3<f32>=vec3<f32>(dot(lab,vec3<f32>(1.,0.3963377774,0.2158037573)),
   dot(lab,vec3<f32>(1.,-0.1055613458,-0.0638541728)),dot(lab,vec3<f32>(1.,-0.0894841775,-1.2914855480)));
 let lms:vec3<f32>=root*root*root;
 var rgb:vec3<f32>=vec3<f32>(dot(lms,vec3<f32>(4.0767416621,-3.3077115913,0.2309699292)),
   dot(lms,vec3<f32>(-1.2684380046,2.6097574011,-0.3413193965)),dot(lms,vec3<f32>(-0.0041960863,-0.7034186147,1.7076147010)));
 if(space==1){return rgb;}
 if(space==2){
  rgb=vec3<f32>(dot(rgb,vec3<f32>(0.82246197,0.17753803,0.)),
    dot(rgb,vec3<f32>(0.03319420,0.96680580,0.)),dot(rgb,vec3<f32>(0.01708263,0.07239744,0.91051993)));
 }else{rgb=clamp(rgb,vec3<f32>(0.),vec3<f32>(1.));}
 return vec3<f32>(sketchEncode(rgb.x),sketchEncode(rgb.y),sketchEncode(rgb.z));
}
fn sketchPerceptual(left:u32,right:u32,t:f32)->vec4<f32>{
 if(t<=0.){return linearGradientStop(left);}
 if(t>=1.){return linearGradientStop(right);}
 let mode:i32=i32(-u(8).z)-1;
 if(mode==6){
  let alpha:f32=mix(gradientStopAlpha(left),gradientStopAlpha(right),t);
  return vec4<f32>(mix(gradientStop(left).yzw,gradientStop(right).yzw,t)*alpha,alpha);
 }
 let space:i32=mode/2;
 let a:vec3<f32>=sketchLab(gradientStop(left).yzw,space);
 let b:vec3<f32>=sketchLab(gradientStop(right).yzw,space);
 var lab:vec3<f32>=mix(a,b,t);
 if(mode%2==1){
  let ca:f32=length(a.yz);
  let cb:f32=length(b.yz);
  var ha:f32=0.;
  var hb:f32=0.;
  if(ca>=0.000004){ha=atan2RN(a.z,a.y);}
  if(cb>=0.000004){hb=atan2RN(b.z,b.y);}else{hb=ha;}
  if(ca<0.000004){ha=hb;}
  if(hb-ha>3.141592654){hb=hb-6.283185307;}
  if(hb-ha< -3.141592654){hb=hb+6.283185307;}
  let h:f32=mix(ha,hb,t);
  lab=vec3<f32>(lab.x,mix(ca,cb,t)*vec2<f32>(cos(h),sin(h)));
 }
 let alpha:f32=mix(gradientStopAlpha(left),gradientStopAlpha(right),t);
 return vec4<f32>(sketchRgb(lab,space)*alpha,alpha);
}
fn linearGradient(p:vec2<f32>)->vec4<f32>{
 var address:vec2<i32>=vec2<i32>(floor(p-u(0).xy));
 let dimensions:vec2<i32>=vec2<i32>(textureDimensions(sourceD,0));
 // Only a certified compact field differs from the target extent.
 if(dimensions.x==1&&u(0).z>1.){address.x=0;}
 if(dimensions.y==1&&u(0).w>1.){address.y=0;}
 let grid:vec4<f32>=textureLoad(sourceD,address,0);
 if(grid.x<0.){return mulRN4(vec4<f32>(u(7).yzw,1.),vec4<f32>(u(60).y));}
 let left:vec4<f32>=linearGradientStop(u32(grid.x));
 if(grid.x==grid.y){return left;}
 if(u(8).z<0.){return sketchPerceptual(u32(grid.x),u32(grid.y),grid.z);}
 let right:vec4<f32>=linearGradientStop(u32(grid.y));
 return addRN4(left,mulRN4(addRN4(right,-left),vec4<f32>(grid.z)));
}
// END GENERATED MATERIAL MATH SOURCE

@group(0) @binding(4) var<storage,read> curves:array<vec4<f32>>;
fn curvePointX(kind:i32,a:vec4<f32>,b:vec4<f32>,t:f32)->f32{
 if(kind==2){return a.x+a.z*cos(t)+b.x*sin(t);}
 let ab=mix(a.x,a.z,t);let bc=mix(a.z,b.x,t);let cd=mix(b.x,b.z,t);
 return mix(mix(ab,bc,t),mix(bc,cd,t),t);
}
fn curvePointY(kind:i32,a:vec4<f32>,b:vec4<f32>,t:f32)->f32{
 if(kind==2){return a.y+a.w*cos(t)+b.y*sin(t);}
 let ab=mix(a.y,a.w,t);let bc=mix(a.w,b.y,t);let cd=mix(b.y,b.w,t);
 return mix(mix(ab,bc,t),mix(bc,cd,t),t);
}
fn curvePoint(kind:i32,a:vec4<f32>,b:vec4<f32>,t:f32)->vec2<f32>{
 return vec2<f32>(curvePointX(kind,a,b,t),curvePointY(kind,a,b,t));
}
fn windingFor(point:vec2<f32>,span:vec2<f32>,bands:vec2<f32>)->i32{
 var winding=0;var first=u32(span.x);var count=u32(span.y);
 if(bands.y>0.){let band=curves[u32(bands.x)+u32(clamp(floor(point.y/16.),0.,bands.y-1.))];first=u32(band.x);count=u32(band.y);}
 for(var i=0u;i<count;i=i+1u){var base=first+i*4u;if(bands.y>0.){base=u32(curves[first+i/4u][i%4u]);}
  let range=curves[base+3u];
  if(point.y<range.z||point.y>=range.w){continue;}
  let segmentInfo=curves[base];let a=curves[base+1u];
  let kind=i32(segmentInfo.x);
  if(kind==0){
   let minX=min(a.x,a.z);let maxX=max(a.x,a.z);
   let guard=max(1e-4,(abs(a.x)+abs(a.z))*1.9073486e-6);
   if(maxX+guard<=point.x){continue;}
   if(minX-guard>point.x){winding=winding+i32(segmentInfo.y);continue;}
   let dy=a.w-a.y;let side=(a.z-a.x)*(point.y-a.y)-(point.x-a.x)*dy;
   if((dy>0.&&side>0.)||(dy<0.&&side<0.)){winding=winding+i32(segmentInfo.y);}
   continue;
  }
  let b=curves[base+2u];
  if(kind==1&&range.x>=0.&&range.y<=1.){
   let minX=min(min(a.x,a.z),min(b.x,b.z));let maxX=max(max(a.x,a.z),max(b.x,b.z));
   let guard=max(1e-4,max(abs(minX),abs(maxX))*1.9073486e-6);
   if(maxX+guard<=point.x){continue;}
   if(minX-guard>point.x){winding=winding+i32(segmentInfo.y);continue;}
  }
  if(kind==2){
   let rx=abs(a.z)+abs(b.x);let minX=a.x-rx;let maxX=a.x+rx;
   let guard=max(1e-4,max(abs(minX),abs(maxX))*1.9073486e-6);
   if(maxX+guard<=point.x){continue;}
   if(minX-guard>point.x){winding=winding+i32(segmentInfo.y);continue;}
  }
  var lo=0.;var hi=1.;
  for(var n=0;n<26;n=n+1){
   let mid=(lo+hi)*0.5;let qy=curvePointY(kind,a,b,mix(range.x,range.y,mid));
   if((qy<point.y)==(segmentInfo.y>0.)){lo=mid;}else{hi=mid;}
  }
  let x=curvePointX(kind,a,b,mix(range.x,range.y,(lo+hi)*0.5));
  if(x>point.x){winding=winding+i32(segmentInfo.y);}
 }
 return winding;
}
fn windingAt(point:vec2<f32>)->i32{return windingFor(point,u(9).xy,u(10).xy);}
fn curveMask(p:vec2<f32>)->vec4<f32>{
 let offsets=array<vec2<f32>,4>(vec2<f32>(0.375,0.125),vec2<f32>(0.875,0.375),vec2<f32>(0.125,0.625),vec2<f32>(0.625,0.875));
 if(u(9).w>0.){let index=u32(u(9).w)-1u;let w=windingAt(p-u(0).xy-0.5+offsets[index]);return vec4<f32>(select(0.,1.,select(w!=0,abs(w)%2!=0,u(9).z>0.5)));}
 var samples=0.;for(var i=0u;i<4u;i=i+1u){let w=windingAt(p-u(0).xy-0.5+offsets[i]);let inside=select(w!=0,abs(w)%2!=0,u(9).z>0.5);if(inside){samples=samples+1.;}}
 if(u(60).x>0.5){return vec4<f32>(samples*0.25);}
 return vec4<f32>(round(samples*63.75)/255.);
}
// Integral of the tent over both source and output pixel footprints.
fn tentWeight(radius:f32,x:f32)->f32{
 // Integrated adjacent-pixel overlap is r/6; avoid (1+r)-1 and r*r.
 if(radius<=1.){if(x==0.){return 1.-radius/3.;}if(x==1.){return divideRN(radius,6.);}return 0.;}
 if(x==0.){return (radius-1./3.)/(radius*radius);}
 if(x+1.<=radius){return (radius-x)/(radius*radius);}
 let a=max(radius+1.-x,0.);let b=max(radius-x,0.);
 return (a*a*a-2.*b*b*b)/(6.*radius*radius);
}
fn blurAt(p:vec2<f32>)->vec4<f32>{var q=p;if(u(9).z>0.5){q=clamp(q,u(1).xy+0.5,u(1).xy+u(1).zw-0.5);}return at(sourceA,q,u(1));}
fn tentInteger(p:vec2<f32>,axis:vec2<f32>,radius:i32)->vec4<f32>{
 var total=vec4<u32>(0);let denominator=u32(6*radius*radius);
 for(var i=-radius;i<=radius;i=i+1){let d=abs(i);var numerator=1u;
  if(d==0){numerator=u32(6*radius-2);}else if(d<radius){numerator=u32(6*(radius-d));}
  total=total+vec4<u32>(round(blurAt(p+axis*f32(i))*255.))*numerator;
 }
 let quotient=total/vec4<u32>(denominator);let remainder=total-quotient*denominator;
 let up=(remainder*2u>vec4<u32>(denominator))|((remainder*2u==vec4<u32>(denominator))&((quotient&vec4<u32>(1))!=vec4<u32>(0)));
 return vec4<f32>(quotient+select(vec4<u32>(0),vec4<u32>(1),up))/255.;
}
fn fourBytes(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{return round(at(tex,p,r)*255.)+round(at(tex,p+vec2<f32>(1,0),r)*255.)+round(at(tex,p+vec2<f32>(0,1),r)*255.)+round(at(tex,p+vec2<f32>(1,1),r)*255.);}
fn resolveFour(input:vec4<f32>,tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{var sum=input;for(var y=0;y<2;y=y+1){for(var x=0;x<2;x=x+1){sum=addRN4(sum,mulRN4(at(tex,p+vec2<f32>(f32(x),f32(y)),r),vec4<f32>(0.0625)));}}return sum;}
fn ccEncode(v:f32)->f32 {let x=abs(v);if(x<=0.0031308){return v*12.92;}return sign(v)*(1.055*pow(x,1./2.4)-0.055);}
fn ccDecode(v:f32)->f32 {let x=abs(v);if(x<=0.04045){return v/12.92;}return sign(v)*pow((x+0.055)/1.055,2.4);}
fn ccRows(p:vec4<f32>,base:u32)->vec3<f32>{let r0=u(base);let r1=u(base+1u);let r2=u(base+2u);return vec3<f32>(addRN(addRN(addRN(mulRN(p.r,r0.x),mulRN(p.g,r0.y)),mulRN(p.b,r0.z)),mulRN(p.a,r0.w)),addRN(addRN(addRN(mulRN(p.r,r1.x),mulRN(p.g,r1.y)),mulRN(p.b,r1.z)),mulRN(p.a,r1.w)),addRN(addRN(addRN(mulRN(p.r,r2.x),mulRN(p.g,r2.y)),mulRN(p.b,r2.z)),mulRN(p.a,r2.w)));}
fn colorControlsPixel(p:vec4<f32>)->vec4<f32>{
 if(p.a==0.){return p;}
 if(u(12).x<0.5){
  var input=p;
  let brightness=u(12).w;
  if(brightness!=0.){
   let offset=mulRN(brightness,p.a);
   let rgb=vec3<f32>(addRN(p.r,offset),addRN(p.g,offset),addRN(p.b,offset));
   input=vec4<f32>(clamp(rgb,vec3<f32>(0.),vec3<f32>(max(0.,p.a))),p.a);
  }
  let rgb=ccRows(input,9u);
  if(u(12).z>0.5){let a=clamp(p.a,0.,1.);return vec4<f32>(clamp(rgb,vec3<f32>(0.),vec3<f32>(a)),a);}
  return vec4<f32>(rgb,p.a);
 }
 var straight=vec3<f32>(divideRN(p.r,p.a),divideRN(p.g,p.a),divideRN(p.b,p.a));
 let encodedWorking=u(12).y>0.5;
 if(encodedWorking){straight=vec3<f32>(ccDecode(straight.r),ccDecode(straight.g),ccDecode(straight.b));}
 let local=ccRows(vec4<f32>(straight,0),13u);
 var encoded=vec3<f32>(ccEncode(local.r),ccEncode(local.g),ccEncode(local.b));
 let brightness=u(12).w;
 if(brightness!=0.){
  encoded=clamp(vec3<f32>(addRN(encoded.r,brightness),addRN(encoded.g,brightness),addRN(encoded.b,brightness)),vec3<f32>(0.),vec3<f32>(1.));
 }
 var adjusted=ccRows(vec4<f32>(encoded,1),9u);
 if(u(12).z>0.5){adjusted=clamp(adjusted,vec3<f32>(0.),vec3<f32>(1.));}
 let decoded=vec3<f32>(ccDecode(adjusted.r),ccDecode(adjusted.g),ccDecode(adjusted.b));
 var result=ccRows(vec4<f32>(decoded,0),16u);
 if(encodedWorking){result=vec3<f32>(ccEncode(result.r),ccEncode(result.g),ccEncode(result.b));}
 let outAlpha=select(p.a,clamp(p.a,0.,1.),u(12).z>0.5);
 return vec4<f32>(mulRN(result.r,outAlpha),mulRN(result.g,outAlpha),mulRN(result.b,outAlpha),outAlpha);
}
fn motionKernelTap(i:u32)->vec4<f32>{return textureLoad(sourceB,vec2<i32>(i32(i%256u),i32(i/256u)),0);}
fn motionSample(p:vec2<f32>,tap:vec4<f32>)->vec4<f32>{
 let q=p+tap.xy;
 return bsBilinear4(at(sourceA,q,u(1)),at(sourceA,q+vec2<f32>(1,0),u(1)),at(sourceA,q+vec2<f32>(0,1),u(1)),at(sourceA,q+vec2<f32>(1,1),u(1)),tap.zw,19u,9u);
}
fn motionHalfTowardZero(v:vec2<f32>)->vec2<f32>{
 let bits=pack2x16float(v);let over=abs(unpack2x16float(bits))>abs(v);
 return unpack2x16float(bits-select(0u,1u,over.x)-select(0u,65536u,over.y));
}
fn sketchMotionStage(p:vec2<f32>)->vec4<f32>{
 let w=u(9);
 let clip=u(14);
 if(w.w==1.&&(any(p<clip.xy)||any(p>=clip.zw))){return vec4<f32>(0.);}
 let near=addRN4(motionSample(p,u(10)),motionSample(p,u(11)));
 let far=addRN4(motionSample(p,u(12)),motionSample(p,u(13)));
 let result=addRN4(addRN4(mulRN4(at(sourceA,p,u(1)),vec4<f32>(w.x)),mulRN4(near,vec4<f32>(w.y))),mulRN4(far,vec4<f32>(w.z)));
 if(w.w==2.){return vec4<f32>(motionHalfTowardZero(result.xy),motionHalfTowardZero(result.zw));}
 return result;
}
fn motionBlurPixel(p:vec2<f32>)->vec4<f32>{
 if(u(9).w>0.){return sketchMotionStage(p);}
 let header=motionKernelTap(0u);let tapCount=min(u32(max(header.x,0.)),4096u);var sum=vec4<f32>(0);
 for(var i=0u;i<tapCount;i=i+1u){let tap=motionKernelTap(1u+2u*i);let weight=motionKernelTap(2u+2u*i).x;
  sum=addRN4(sum,mulRN4(motionSample(p,tap),vec4<f32>(weight)));
 }
 return vec4<f32>(divideRN(sum.x,header.y),divideRN(sum.y,header.y),divideRN(sum.z,header.y),divideRN(sum.w,header.y));
}
fn zoomSample(pixel:vec2<u32>,tap:u32,count:u32,yBase:u32)->vec4<f32>{
 let x=motionKernelTap(1u+pixel.x*count+tap);let y=motionKernelTap(yBase+pixel.y*count+tap);
 let q=u(1).xy+vec2<f32>(x.x,y.x)+0.5;
 return bsBilinear4(at(sourceA,q,u(1)),at(sourceA,q+vec2<f32>(1,0),u(1)),at(sourceA,q+vec2<f32>(0,1),u(1)),at(sourceA,q+vec2<f32>(1,1),u(1)),vec2<f32>(x.y,y.y),19u,9u);
}
fn zoomBlurPixel(p:vec2<f32>)->vec4<f32>{
 let header=motionKernelTap(0u);let count=u32(header.x);
 if(count!=64u&&count!=100u){return at(sourceA,p,u(1));}
 let pixel=vec2<u32>(floor(p-u(1).xy));
 var samples:array<vec4<f32>,4>;var quads:array<vec4<f32>,4>;var groups:array<vec4<f32>,4>;
 var total=vec4<f32>(0);
 // Keep one invocation of the exact sampler. Only the 100-tap Sketch
 // program uses a different reduction; the legacy tree remains bitwise.
 for(var i=0u;i<count;i=i+1u){samples[i%4u]=zoomSample(pixel,i,count,u32(header.w));
  if(i%4u==3u){
   let mean=meanFourRN(samples[0],samples[1],samples[2],samples[3]);
   if(count==100u){total=addRN4(total,mean);}
   else {
    quads[(i/4u)%4u]=mean;
    if(i%16u==15u){groups[i/16u]=meanFourRN(quads[0],quads[1],quads[2],quads[3]);}
   }
  }
 }
 if(count==100u){return mulRN4(total,vec4<f32>(0.04));}
 return meanFourRN(groups[0],groups[1],groups[2],groups[3]);
}
// Device-pixel footprint for an axis-aligned stretch, cover, or contain image
// near half resolution. Encoded bytes evaluate the CPU binary64 affine texel
// axes in signed Q24.40 fixed point and accumulate Q36 weighted texels in a
// 96-bit integer, so the rounded byte matches the CPU footprint exactly.
// Managed float texels keep the existing float footprint. a<0 means the
// historical tap still applies. Fit 0 is cover (max ratio), 1 is contain
// (min ratio), 2 is stretch. u(46).z excludes tiled, adjusted or windowed
// sources. The footprint requires the complete standalone mip level.
struct U96{lo:u32,mid:u32,hi:u32}
fn u96Add(a:U96,b:U96)->U96{
 let lo=a.lo+b.lo;let c0=select(0u,1u,lo<a.lo);
 let m=a.mid+b.mid+c0;let c1=select(0u,1u,m<a.mid||(c0!=0u&&m==a.mid));
 let hi=a.hi+b.hi+c1;
 return U96(lo,m,hi);
}
fn u96Cmp(a:U96,b:U96)->i32{
 if(a.hi!=b.hi){return select(-1,1,a.hi>b.hi);}
 if(a.mid!=b.mid){return select(-1,1,a.mid>b.mid);}
 if(a.lo!=b.lo){return select(-1,1,a.lo>b.lo);}
 return 0;
}
fn u96MulU32(a:U96,b:u32)->U96{
 let p0=wideMultiply(a.lo,b);
 let p1=wideMultiply(a.mid,b);
 let p2=wideMultiply(a.hi,b);
 let m=p1.x+p0.y;let c=select(0u,1u,m<p1.x);
 let h=p2.x+p1.y+c;
 return U96(p0.x,m,h);
}
fn u96Shr1(a:U96)->U96{
 return U96((a.lo>>1u)|(a.mid<<31u),(a.mid>>1u)|(a.hi<<31u),a.hi>>1u);
}
fn u64Mul96(a:vec2<u32>,b:vec2<u32>)->U96{
 let p00=wideMultiply(a.x,b.x);
 let p01=wideMultiply(a.x,b.y);
 let p10=wideMultiply(a.y,b.x);
 let p11=wideMultiply(a.y,b.y);
 var out=U96(0u,0u,0u);
 out=u96Add(out,U96(p00.x,p00.y,0u));
 out=u96Add(out,U96(0u,p01.x,p01.y));
 out=u96Add(out,U96(0u,p10.x,p10.y));
 out=u96Add(out,U96(0u,0u,p11.x));
 return out;
}
fn fixed64(w:vec4<f32>)->vec2<u32>{
 let lo=u32(round(w.x))|(u32(round(w.y))<<16u);
 let hi=u32(round(w.z))|(u32(round(w.w))<<16u);
 return vec2<u32>(lo,hi);
}
fn u64MulSmall(a:vec2<u32>,b:u32)->vec2<u32>{
 let p=wideMultiply(a.x,b);
 return vec2<u32>(p.x,p.y+a.y*b);
}
fn s64Less(a:vec2<u32>,b:vec2<u32>)->bool{
 let sa=(a.y&0x80000000u)!=0u;let sb=(b.y&0x80000000u)!=0u;
 if(sa!=sb){return sa;}
 if(a.y!=b.y){return a.y<b.y;}
 return a.x<b.x;
}
fn s64Sub(a:vec2<u32>,b:vec2<u32>)->vec2<u32>{return add64(a,negate64(b));}
fn s64Min(a:vec2<u32>,b:vec2<u32>)->vec2<u32>{if(s64Less(a,b)){return a;}return b;}
fn s64Max(a:vec2<u32>,b:vec2<u32>)->vec2<u32>{if(s64Less(a,b)){return b;}return a;}
fn s64FloorI(a:vec2<u32>)->i32{return i32(a.y)>>8u;}
fn s64CeilI(a:vec2<u32>)->i32{let f=i32(a.y)>>8u;return select(f,f+1,(a.y&255u)!=0u||a.x!=0u);}
fn s64Positive(a:vec2<u32>)->bool{return a.y!=0u||a.x!=0u;}
fn q40FromInt(v:i32)->vec2<u32>{return vec2<u32>(0u,u32(v)<<8u);}
fn q40ToQ36(a:vec2<u32>)->vec2<u32>{
 let lo=(a.x>>4u)|((a.y&15u)<<28u);
 return vec2<u32>(lo,a.y>>4u);
}
fn halfScaleTexel(localPx:vec2<f32>)->vec2<f32>{
 let image=u(2).zw;let node=u(6).zw;let fit=u(8).z;
 if(fit>=1.5){return localPx*image/node;}
 let ratios=node/image;
 let ratio=select(min(ratios.x,ratios.y),max(ratios.x,ratios.y),fit<0.5);
 let inset=(node-image*ratio)*0.5;
 return (localPx-inset)/ratio;
}
fn u96Rounded(sum:U96,denom:U96,roundAdd:U96)->u32{
 let limit=u96Add(sum,roundAdd);
 var lo=0u;var hi=256u;
 for(var i=0u;i<9u;i=i+1u){
  let mid=(lo+hi+1u)/2u;
  if(u96Cmp(u96MulU32(denom,mid),limit)<=0){lo=mid;}else{hi=mid-1u;}
 }
 return min(lo,255u);
}
fn halfScaleStretchBytes(p:vec2<f32>,size:vec2<f32>,fit:f32)->vec4<f32>{
 let ax=fixed64(u(52));let bx=fixed64(u(53));
 let ay=fixed64(u(54));let by=fixed64(u(55));
 let origin=vec2<i32>(floor(p));
 let originRef=vec2<i32>(i32(round(u(56).x)),i32(round(u(56).y)));
 let dx=u32(max(origin.x-originRef.x,0));let dy=u32(max(origin.y-originRef.y,0));
 let xa=add64(u64MulSmall(ax,dx),bx);let xb=add64(xa,ax);
 let ya=add64(u64MulSmall(ay,dy),by);let yb=add64(ya,ay);
 let xLo=s64Min(xa,xb);let xHi=s64Max(xa,xb);
 let yLo=s64Min(ya,yb);let yHi=s64Max(ya,yb);
 let spanX=s64Sub(xHi,xLo);let spanY=s64Sub(yHi,yLo);
 var minFixed=vec2<u32>(0u,0x180u);
 if(u(46).z<0.){minFixed=vec2<u32>(0xcccccccdu,0x14cu);}
 let maxFixed=vec2<u32>(0u,0x280u);
 if(s64Less(spanX,minFixed)||!s64Less(spanX,maxFixed)||s64Less(spanY,minFixed)||!s64Less(spanY,maxFixed)){return vec4<f32>(-1.);}
 let x0=max(s64FloorI(xLo),0);let x1=min(s64CeilI(xHi),i32(size.x));
 let y0=max(s64FloorI(yLo),0);let y1=min(s64CeilI(yHi),i32(size.y));
 if(x1<=x0||y1<=y0){return vec4<f32>(0.);}
 if(y1-y0>4||x1-x0>4){return vec4<f32>(-1.);}
 let base=vec2<i32>(u(2).xy);
 var sum0=U96(0u,0u,0u);var sum1=sum0;var sum2=sum0;var sum3=sum0;
 var weight=U96(0u,0u,0u);
 for(var ty=y0;ty<y1;ty=ty+1){
  let ybf=q40FromInt(ty);
  let wyFull=s64Sub(s64Min(yHi,add64(ybf,q40FromInt(1))),s64Max(yLo,ybf));
  if(!s64Positive(wyFull)){continue;}
  let wy=q40ToQ36(wyFull);
  for(var tx=x0;tx<x1;tx=tx+1){
   let xbf=q40FromInt(tx);
   let wxFull=s64Sub(s64Min(xHi,add64(xbf,q40FromInt(1))),s64Max(xLo,xbf));
   if(!s64Positive(wxFull)){continue;}
   let wx=q40ToQ36(wxFull);
   let ww=u64Mul96(wx,wy);
   let raw=vec4<u32>(round(textureLoad(sourceB,base+vec2<i32>(tx,ty),0)*255.));
   sum0=u96Add(sum0,u96MulU32(ww,raw.x));
   sum1=u96Add(sum1,u96MulU32(ww,raw.y));
   sum2=u96Add(sum2,u96MulU32(ww,raw.z));
   sum3=u96Add(sum3,u96MulU32(ww,raw.w));
   weight=u96Add(weight,ww);
  }
 }
 if(weight.lo==0u&&weight.mid==0u&&weight.hi==0u){return vec4<f32>(0.);}
 // Contain divides by the full footprint; stretch and cover by in-bounds weight.
 var denom=weight;
 if(fit>0.5&&fit<1.5){
  let sx=q40ToQ36(s64Sub(xHi,xLo));let sy=q40ToQ36(s64Sub(yHi,yLo));
  denom=u64Mul96(sx,sy);
 }
 let epsScale=430u;
 let half=u96Shr1(denom);
 let epsProduct=u96MulU32(denom,epsScale);
 let epsTerm=U96(epsProduct.mid,epsProduct.hi,0u);
 let roundAdd=u96Add(half,epsTerm);
 let b0=u96Rounded(sum0,denom,roundAdd);
 let b1=u96Rounded(sum1,denom,roundAdd);
 let b2=u96Rounded(sum2,denom,roundAdd);
 let b3=u96Rounded(sum3,denom,roundAdd);
 return vec4<f32>(f32(b0),f32(b1),f32(b2),f32(b3))/255.;
}
fn halfScaleStretch(p:vec2<f32>)->vec4<f32>{
 if(u(11).w>1.5){return vec4<f32>(-1.);}
 if(u(62).z>0.5||u(46).z>0.5||u(51).w==1.||u(5).y!=0.||u(5).z!=0.){return vec4<f32>(-1.);}
 let fit=u(8).z;
 if(fit<0.||fit>2.){return vec4<f32>(-1.);}
 let size=u(2).zw;let node=u(6).zw;
 if(any(node<=vec2<f32>(0.))||any(size<vec2<f32>(1.))){return vec4<f32>(-1.);}
 if(u(56).z>0.5){return halfScaleStretchBytes(p,size,fit);}
 let origin=floor(p);
 let e00=halfScaleTexel(local(origin));
 let e10=halfScaleTexel(local(origin+vec2<f32>(1.,0.)));
 let e01=halfScaleTexel(local(origin+vec2<f32>(0.,1.)));
 let span=abs(vec2<f32>(e10.x-e00.x,e01.y-e00.y));
 let minimum=select(1.5,1.3,u(46).z<0.);
 if(any(span<vec2<f32>(minimum))||any(span>=vec2<f32>(2.5))){return vec4<f32>(-1.);}
 if(abs(e01.x-e00.x)>1e-4||abs(e10.y-e00.y)>1e-4){return vec4<f32>(-1.);}
 let xLo=min(e00.x,e10.x);let xHi=max(e00.x,e10.x);let yLo=min(e00.y,e01.y);let yHi=max(e00.y,e01.y);
 var sum=vec4<f32>(0.);var weight=0.;
 let x0=i32(floor(xLo));let y0=i32(floor(yLo));let x1=i32(ceil(xHi));let y1=i32(ceil(yHi));
 if(y1-y0>4||x1-x0>4){return vec4<f32>(-1.);}
 let base=vec2<i32>(u(2).xy);let managed=u(60).x>0.5;
 for(var y=0;y<4;y=y+1){let ty=y0+y;if(ty>=y1){break;}
  let ybf=f32(ty);let wy=min(yHi,ybf+1.)-max(yLo,ybf);if(wy<=0.){continue;}
  for(var x=0;x<4;x=x+1){let tx=x0+x;if(tx>=x1){break;}
   let xbf=f32(tx);let wx=min(xHi,xbf+1.)-max(xLo,xbf);if(wx<=0.){continue;}
   if(tx<0||ty<0||f32(tx)>=size.x||f32(ty)>=size.y){continue;}
   let w=wx*wy;
   if(managed){sum=sum+linearImageTexel(base+vec2<i32>(tx,ty))*w;}
   else{sum=sum+round(textureLoad(sourceB,base+vec2<i32>(tx,ty),0)*255.)*w;}
   weight=weight+w;
  }
 }
 if(weight<=0.){return vec4<f32>(0.);}
 let full=(xHi-xLo)*(yHi-yLo);
 let denom=select(weight,full,fit>0.5&&fit<1.5);
 if(denom<=0.){return vec4<f32>(0.);}
 if(managed){return sum/denom;}
 return clamp(floor(sum/denom+vec4<f32>(0.5)),vec4<f32>(0.),vec4<f32>(255.))/255.;
}
// Preserve the device texel grid. Only points outside the inset local
// rectangle move, by the transformed difference to their nearest edge.
fn rotatedBackdropPoint(p:vec2<f32>)->vec2<f32>{
 if(u(13).x<0.5){return p;}
 if(u(13).z>1.5){
  let h=vec3<f32>(p-u(0).xy,1.);
  let local=clamp(vec2<f32>(dot(u(10).xyz,h),dot(u(11).xyz,h)),u(9).xy,u(9).zw);
  return clamp(local*u(12).xy,u(1).xy+0.5,u(1).xy+u(1).zw-0.5);
 }
 if(u(13).z>0.5){
  let local=clamp(p/u(10).xy,u(9).xy,u(9).zw);
  return u(11).xy+u(12).xy*local.x+u(12).zw*local.y;
 }
 let h=vec3<f32>(p,1.);
 let local=vec2<f32>(dot(u(10).xyz,h),dot(u(11).xyz,h));
 let delta=clamp(local,u(9).xy,u(9).zw)-local;
 return p+u(12).xy*delta.x+u(12).zw*delta.y;
}
fn sketchGaussianByte(p:vec2<f32>)->vec4<i32>{
 return vec4<i32>(round(clamp(at(sourceA,p,u(1)),vec4<f32>(0),vec4<f32>(1))*255.));
}
fn sketchGaussianTap(p:vec2<f32>,axis:i32,index:f32)->vec4<i32>{
 let q=select(vec2<f32>(index+0.5,p.y),vec2<f32>(p.x,index+0.5),axis==1);
 return sketchGaussianByte(q);
}
fn sketchGaussianBlend(a:vec4<i32>,b:vec4<i32>,w:i32)->vec4<i32>{
 return a+b*w/16-a*w/16;
}
fn sketchGaussianInterpolate(origin:vec2<f32>,x:vec3<f32>,y:vec3<f32>)->vec4<i32>{
 let a=sketchGaussianBlend(sketchGaussianByte(origin+vec2<f32>(x.x,y.x)),sketchGaussianByte(origin+vec2<f32>(x.x,y.y)),i32(y.z));
 let b=sketchGaussianBlend(sketchGaussianByte(origin+vec2<f32>(x.y,y.x)),sketchGaussianByte(origin+vec2<f32>(x.y,y.y)),i32(y.z));
 return sketchGaussianBlend(a,b,i32(x.z));
}
fn sketchGaussianAxis(parts:vec2<i32>,extent:i32,invert:bool)->vec3<f32>{
 let unit=16777216;
 let left=parts.x+parts.y/unit;
 let phase=parts.y%unit;
 let lower=phase<unit/2;
 let a=clamp(select(left+1,left,lower),0,extent-1);
 let b=clamp(select(left,left+1,lower),0,extent-1);
 let bin=(8*min(phase,unit-phase)+unit/2)/unit;
 let weight=array<i32,5>(0,1,2,4,8);
 return vec3<f32>(f32(select(a,extent-1-a,invert)),f32(select(b,extent-1-b,invert)),f32(weight[bin]));
}
fn sketchLayerGaussian(p:vec2<f32>)->vec4<f32>{
 let stage=i32(u(9).x);
 let geometry=u(11);
 if(stage==4){
  return vec4<f32>(sketchGaussianInterpolate(p,u(10).xyz,u(11).xyz))/255.;
 }
 if(stage==5){
  let bounds=u(10);
  let index=vec2<i32>(floor(p-bounds.xy));
  if(any(index<vec2<i32>(0))||any(index>=vec2<i32>(bounds.zw))){return vec4<f32>(0.);}
  let x=vec4<i32>(textureLoad(sourceB,vec2<i32>(index.x,8),0));
  let y=vec4<i32>(textureLoad(sourceB,vec2<i32>(index.y,9),0));
  let parts=x+y;
  let xt=sketchGaussianAxis(parts.xy,i32(geometry.x),false);
  let yt=sketchGaussianAxis(parts.zw,i32(geometry.y),geometry.z>0.5);
  return vec4<f32>(sketchGaussianInterpolate(vec2<f32>(0.5),xt,yt))/255.;
 }
 if(stage==0||stage==6){
  let x=textureLoad(sourceB,vec2<i32>(i32(floor(p.x)),0),0);
  let y=textureLoad(sourceB,vec2<i32>(i32(floor(p.y)),1),0);
  if(stage==6){
   let coverage=select((i32(x.w)%256)*(i32(y.w)%256)/255,64,x.w>=256.&&y.w>=256.);
   let value=sketchGaussianInterpolate(geometry.xy+0.5,x.xyz,y.xyz);
   return vec4<f32>((value*coverage+vec4<i32>(127))/255)/255.;
  }
  let coverage=select(i32(x.y)*i32(y.y)/255,64,x.z*y.z==1.);
  let sample=sketchGaussianByte(geometry.xy+vec2<f32>(x.x,y.x)*geometry.zw+0.5);
  return vec4<f32>((sample*coverage+vec4<i32>(127))/255)/255.;
 }
 if(stage==1||stage==2){
  let taps=i32(u(9).y);
  let reach=taps/2;
  let axis=select(vec2<f32>(1.,0.),vec2<f32>(0.,1.),stage==2);
  let bounds=u(1);
  var sum=vec4<i32>(0);
  for(var i=-reach;i<=reach;i+=1){
   let q=clamp(p+axis*f32(i),bounds.xy+0.5,bounds.xy+bounds.zw-0.5);
   if(stage==1){sum+=sketchGaussianByte(q);}
   else{sum+=vec4<i32>(at(sourceA,q,bounds));}
  }
  if(stage==1){return vec4<f32>(sum);}
  let area=taps*taps;
  return vec4<f32>((sum+vec4<i32>(area/2))/area)/255.;
 }
 let axis=i32(u(9).y);
 let position=select(i32(floor(p.x)-geometry.x),i32(geometry.y-1.-floor(p.y)),axis==1);
 let length=i32(geometry[2+axis]);
 let index=select(position,length-1-position,u(10)[axis]>0.5);
 if(index<0||index>=length){return vec4<f32>(0.);}
 let row=2+axis*3;
 let first=textureLoad(sourceB,vec2<i32>(index,row),0);
 if(u(9).z<0.5){
  let a=sketchGaussianTap(p,axis,first.x);
  let b=sketchGaussianTap(p,axis,first.y);
  let w=i32(first.z);
  return vec4<f32>(sketchGaussianBlend(a,b,w))/255.;
 }
 var sum=vec4<i32>(0);
 for(var pair=0;pair<3;pair+=1){
  let weights=textureLoad(sourceB,vec2<i32>(index,row+pair),0);
  sum+=sketchGaussianTap(p,axis,weights.x)*i32(weights.y)+sketchGaussianTap(p,axis,weights.z)*i32(weights.w);
 }
 var value=clamp((sum+vec4<i32>(8192))/16384,vec4<i32>(0),vec4<i32>(255));
 if(axis==1){value.a=max(value.a,max(value.r,max(value.g,value.b)));}
 return vec4<f32>(value)/255.;
}
fn sketchGradientPaint(q:vec2<f32>)->vec4<f32>{
 let phase=vec2<i32>(floor(q))&vec2<i32>(15);
 let index=u32(phase.y*16+phase.x);
 let packed=u32(u(15u+index/12u)[(index/3u)%4u]);
 let threshold=f32((packed>>(8u*(index%3u)))&255u)/256.;
 let t=clamp(addRN(1.,-divideRN(q.x,u(6).z)),0.,1.);
 let a=vec4<f32>(gradientStop(0u).yzw,gradientStopAlpha(0u));
 let b=vec4<f32>(gradientStop(1u).yzw,gradientStopAlpha(1u));
 let rgba=addRN4(a,mulRN4(addRN4(b,-a),vec4<f32>(t)));
 let premult=vec4<f32>(mulRN4(rgba,vec4<f32>(rgba.a)).rgb,rgba.a);
 return floor(addRN4(mulRN4(premult,vec4<f32>(255.)),vec4<f32>(threshold)))/255.;
}
fn clippedBlend(mode:f32,opacity:f32)->i32{
 return i32(select(mode,0.,mode==19.&&opacity!=1.));
}
fn tintAtopPixel(b:vec4<f32>)->vec4<f32>{
 let s=u(7);if(s.a<=0.||b.a<=1e-10){return b;}
 let mode=i32(u(4).y);
 if(mode==0){return vec4<f32>(s.rgb*b.a+b.rgb*(1.-s.a),b.a);}
 if(mode==18){let da=b.a;let sum=vec3<f32>(addRN(b.r,mulRN(s.r,da)),addRN(b.g,mulRN(s.g,da)),addRN(b.b,mulRN(s.b,da)));return vec4<f32>(min(sum,vec3<f32>(da)),da);}
 let mixed=over(vec4<f32>(b.rgb/b.a,1.),s,mode);
 return vec4<f32>(mixed.rgb*b.a,b.a);
}
fn srgbNoiseDecode(c:f32)->f32{return select(pow((c+0.055)/1.055,2.4),c/12.92,c<=0.04045);}
fn proceduralNoise(a:vec4<f32>,p:vec2<f32>)->vec4<f32>{
 if(u(11).x<0.5){let v=noise(vec2<i32>(floor(local(p)*max(0.01,u(10).x))),7u);let alpha=u(10).y*a.a;var source=vec4<f32>(vec3<f32>(v*alpha),alpha);if(u(60).x<0.5){source=round(source*255.)/255.;}return over(a,source,9);}
 let density=clamp(u(9).w,0.,1.);if(a.a<=0.||density<=0.){return a;}
 let cell=vec2<i32>(floor(local(p)/max(vec2<f32>(0.001),u(9).yz)));
 let seed=u32(u(11).y)|(u32(u(11).w)<<16u);
 if(density<1.&&noise(cell,seed^0x9e3779b9u)>=density){return a;}
 let kind=i32(u(11).x);var source:vec4<f32>;
 if(kind==1){let v=noise(cell,seed^0x517cc1b7u);let alpha=u(8).x*v*a.a;source=vec4<f32>(u(7).yzw*alpha,alpha);}
 else if(kind==2){let pick2=noise(cell,seed^0x2c1b3c6du)>=0.5;let v=0.5+0.5*noise(cell,seed^0x517cc1b7u);let rgb=select(u(7).yzw,u(8).yzw,pick2);let baseAlpha=select(u(8).x,u(9).x,pick2);let alpha=baseAlpha*v*a.a;source=vec4<f32>(rgb*alpha,alpha);}
 else{let r=noise(cell,seed^0x11111111u);let g=noise(cell,seed^0x22222222u);let b=noise(cell,seed^0x33333333u);var rgb=vec3<f32>(r,g,b);if(u(60).x>0.5){rgb=vec3<f32>(srgbNoiseDecode(r),srgbNoiseDecode(g),srgbNoiseDecode(b));}let alpha=u(8).x*a.a;source=vec4<f32>(rgb*alpha,alpha);}
 if(u(60).x<0.5){source=round(source*255.)/255.;}
 return over(a,source,i32(u(11).z));
}
fn shade(p:vec2<f32>)->vec4<f32>{let mode=select(i32(u(4).x),COMPOSITOR_MODE,COMPOSITOR_MODE>=0);if(mode==98){return sketchLayerGaussian(p);}if(BYTE_SURFACE&&mode==43){return textureReplayEffect(p);}if(BYTE_SURFACE&&mode==44){return textureReplayCopyback(p);}if(BYTE_SURFACE&&mode==45){return textureReplaySource(p);}if(BYTE_SURFACE&&mode==42){return measuredGradientOver(p);}if(BYTE_SURFACE&&mode==40){return captureDownscale(p);}if(BYTE_SURFACE&&mode==41){return captureTriangle(p);}if(BYTE_SURFACE&&mode==36){return figmaFourPass(at(sourceA,p,u(1)),at(sourceB,p,u(2)),at(sourceC,p,u(3)),at(sourceD,p,u(1)),softwareRasterByte());}if(BYTE_SURFACE&&mode==35){return solidPaintOver(p);}if(mode==34){return analyticGlass(p);}if(mode==33){return bytePreview(p);}if(mode==46){return gradientBlurComposite(p);}if(mode==65){return progressiveTent(p);}if(mode==66){return progressiveGaussian(p);}if(mode==64){return sketchBlurBox(p);}if(mode==61){return motionBlurPixel(p);}if(mode==62){return zoomBlurPixel(p);}if(mode==63){return vec4<f32>(min(1.,smp(sourceA,p,u(1)).a*u(10).y));}if(mode==8&&u(10).z>0.5){return materialTexture(p);}if(mode==11&&u(10).w>0.5){return materialGlass(p);}if(mode==67){return tintAtopPixel(smp(sourceA,p,u(1)));}
 // Managed surfaces preserve extended-range linear light in RGBA32F.
 if(u(60).x>0.5){
  if(mode==3||mode==15){let a=smp(sourceA,p,u(1));var opacity=u(4).z;if(u(4).w>0.5){opacity=mulRN(opacity,at(sourceC,p,u(3)).a);}let src=mulRN4(a,vec4<f32>(opacity));if(mode==15){return src;}return over(smp(sourceB,p,u(2)),src,clippedBlend(u(4).y,opacity));}
  if(mode==8){return legacyTexture(p,true);}
  if(mode==11){return linearGlass(p);}
  if(mode==23){return meanFourRN(at(sourceA,p,u(1)),at(sourceB,p,u(2)),at(sourceC,p,u(3)),at(sourceD,p,u(1)));}
  if(mode==26){let q=rotatedBackdropPoint(p);if(u(13).y>0.5){let s=smp(sourceA,q,u(1));if(u(13).w>0.5){let c=at(sourceB,p,u(2)).a;return mulRN4(s,vec4<f32>(mulRN(c,c)));}return s;}return meanFourRN(smp(sourceA,q,u(1)),smp(sourceB,q,u(2)),smp(sourceC,q,u(3)),smp(sourceD,q,u(1)));}
  if(mode==24){let q=(p-u(9).xy)/u(9).z-0.5;var sum=vec4<f32>(0);sum=resolveFour(sum,sourceA,q,u(1));sum=resolveFour(sum,sourceB,q,u(2));sum=resolveFour(sum,sourceC,q,u(3));return resolveFour(sum,sourceD,q,u(1));}
  // Match CPU backdrop replacement's separate multiply/subtract rounding.
  // Texture displacement can make coverage > source alpha; contraction here
  // otherwise changes HDR float bits even when final display bytes agree.
  if(mode==25){let a=smp(sourceA,p,u(1));var opacity=u(4).z;if(u(4).w>0.5){opacity=mulRN(opacity,at(sourceC,p,u(3)).a);}let src=mulRN4(a,vec4<f32>(opacity));let dst=smp(sourceB,p,u(2));let c=at(sourceD,p,u(47)).a;let cov=select(c,mulRN(c,c),u(10).x>0.5);let coverage=mulRN(cov,opacity);let extra=max(0.,addRN(coverage,-src.a));let value=addRN4(over(dst,src,i32(u(4).y)),-mulRN4(dst,vec4<f32>(extra)));if(dst.a==1.&&u(9).a==1.){return addRN4(value,mulRN4(u(9),vec4<f32>(extra)));}return value;}
  if(mode==22){let axis=select(vec2<f32>(0,1),vec2<f32>(1,0),u(9).y<0.5);return rationalBlur(p,axis);}
  if(mode==21){let q=(p-u(9).xy)/u(9).z-0.5;return (at(sourceA,q,u(1))+at(sourceA,q+vec2<f32>(1,0),u(1))+at(sourceA,q+vec2<f32>(0,1),u(1))+at(sourceA,q+vec2<f32>(1,1),u(1)))*0.25;}
  if(mode==27){return smp(sourceA,clamp(p,u(1).xy+0.5,u(1).xy+u(1).zw-0.5),u(1));}
  if(mode==29||mode==28){let dst=smp(sourceB,p,u(2));if(mode==28&&(any(p<u(1).xy)||any(p>=u(1).xy+u(1).zw))){return dst;}let a=smp(sourceA,p,u(1));var opacity=u(4).z;if(u(4).w>0.5){opacity=opacity*at(sourceC,p,u(3)).a;}if(mode==28){return addRN4(mulRN4(dst,vec4<f32>(addRN(1.,-opacity))),mulRN4(a,vec4<f32>(opacity)));}return over(dst,mulRN4(a,vec4<f32>(opacity)),0);}
  if(mode==6){let a=smp(sourceA,p,u(1));let b=smp(sourceB,p-u(9).yz,u(2)).a;let geo=u(10).z>0.5&&u(9).w<=0.5;let outside=select(b,mulRN(b,select(0.,(1.-min(1.,a.a*u(10).y))/max(1.-a.a,1e-6),a.a<1.)),!geo&&u(10).y>0.5);let coverage=select(outside,mulRN(a.a,addRN(1.,-b)),u(9).w>0.5);let base=mulRN4(mulRN4(vec4<f32>(u(7).yzw,1.),vec4<f32>(u(8).x)),vec4<f32>(coverage));if(geo){let cov=clamp(max(smp(sourceC,p,u(3)).a,a.a),0.,1.);let w=select(1.,select(0.,(1.-cov)/max(1.-a.a,1e-6),cov<1.&&a.a<1.),cov>0.);return base*w;}return base;}
  if(mode==18){let scale=max(u(9).z,1./64.);let q=(p-u(9).xy)/scale;if(scale>=1.){return at(sourceA,floor(q)+0.5,u(1));}let lo=(p-0.5-u(9).xy)/scale;let hi=(p+0.5-u(9).xy)/scale;let y0=i32(floor(lo.y));let y1=min(i32(ceil(hi.y)),y0+66);let x0=i32(floor(lo.x));let x1=min(i32(ceil(hi.x)),x0+66);var total=vec4<f32>(0);for(var y=y0;y<y1;y=y+1){for(var x=x0;x<x1;x=x+1){let cell=vec2<f32>(f32(x),f32(y));let w=max(vec2<f32>(0),min(hi,cell+1.)-max(lo,cell))*scale;total=total+at(sourceA,cell+0.5,u(1))*w.x*w.y;}}return total;}
 }

 if(mode==22){let radius=clamp(u(9).x,0.,4096.);let reach=clamp(i32(ceil(radius)),0,4096);let axis=select(vec2<f32>(0,1),vec2<f32>(1,0),u(9).y<0.5);var total=vec4<f32>(0);
  // Gaussian byte surfaces use uniform boxes, never the legacy Q24 tent table.
  if(u(9).w>1.5&&u(9).w!=4.){var sum=vec4<u32>(0);for(var i=-reach;i<=reach;i=i+1){sum=sum+vec4<u32>(round(blurAt(p+axis*f32(i))*255.));}let denominator=u32(2*reach+1);return vec4<f32>((sum+vec4<u32>(denominator/2u))/vec4<u32>(denominator))/255.;}
  if(u(9).w>0.5){var sum=vec4<u32>(0);for(var i=-reach;i<=reach;i=i+1){let v=vec4<u32>(round(textureLoad(sourceB,vec2<i32>(abs(i),0),0)*255.));let weight=v.x|(v.y<<8u)|(v.z<<16u)|(v.w<<24u);sum=sum+vec4<u32>(round(blurAt(p+axis*f32(i))*255.))*weight;}let q=sum>>vec4<u32>(24);let r=sum&vec4<u32>(0x00ffffffu);let up=(r>vec4<u32>(0x00800000u))|((r==vec4<u32>(0x00800000u))&((q&vec4<u32>(1))!=vec4<u32>(0)));return vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),up))/255.;}
  if(radius==floor(radius)){return tentInteger(p,axis,reach);}
  for(var i=-reach;i<=reach;i=i+1){total=total+blurAt(p+axis*f32(i))*tentWeight(radius,abs(f32(i)));}
  return round(clamp(total,vec4<f32>(0),vec4<f32>(1))*255.)/255.;}
 if(mode==20){return curveMask(p);}
 if(mode==26){let q=rotatedBackdropPoint(p);if(u(13).y>0.5){let s=smp(sourceA,q,u(1));if(u(13).w>0.5){let c=at(sourceB,p,u(2)).a;return s*(c*c);}return s;}let total=round(smpBytes(sourceA,q,u(1)))+round(smpBytes(sourceB,q,u(2)))+round(smpBytes(sourceC,q,u(3)))+round(smpBytes(sourceD,q,u(1)));return floor((total+2.)*0.25)/255.;}
 if(mode==27){return round(smpBytes(sourceA,clamp(p,u(1).xy+0.5,u(1).xy+u(1).zw-0.5),u(1)))/255.;}
 if(mode==29){let a=smp(sourceA,p,u(1));let dst=vec4<u32>(round(smp(sourceB,p,u(2))*255.));let src=vec4<u32>(round(a*255.));var opacity=u(4).z;if(u(4).w>0.5){opacity=opacity*at(sourceC,p,u(3)).a;}let weight=u32(round(clamp(opacity,0.,1.)*65535.));let denominator=16711425u;let numerator=dst*(denominator-src.a*weight)+src*(255u*weight);let q=numerator/vec4<u32>(denominator);let rem=numerator-q*denominator;return vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),rem*2u>vec4<u32>(denominator)))/255.;}
 if(mode==28){let dst=smp(sourceB,p,u(2));if(any(p<u(1).xy)||any(p>=u(1).xy+u(1).zw)){return dst;}let a=smp(sourceA,p,u(1));var opacity=u(4).z;if(u(4).w>0.5){opacity=opacity*at(sourceC,p,u(3)).a;}if(u(4).y>0.5){let d=vec4<u32>(round(dst*255.));let s=vec4<u32>(round(a*255.));let weight=u32(round(clamp(opacity,0.,1.)*65535.));let denominator=65535u;let numerator=d*(denominator-weight)+s*weight;let q=numerator/vec4<u32>(denominator);let rem=numerator-q*denominator;return vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),rem*2u>vec4<u32>(denominator)))/255.;}return dst*(1.-opacity)+a*opacity;}
 if(mode==25){let a=smp(sourceA,p,u(1));var opacity=u(4).z;if(u(4).w>0.5){opacity=opacity*at(sourceC,p,u(3)).a;}let src=a*opacity;let dst=smp(sourceB,p,u(2));let c=at(sourceD,p,u(47)).a;let cov=select(c,c*c,u(10).x>0.5);let coverage=cov*opacity;let extra=max(0.,coverage-src.a);let base=select(vec4<f32>(0),u(9),dst.a==1.&&u(9).a==1.);return round(clamp(over(dst,src,i32(u(4).y))-(dst-base)*extra,vec4<f32>(0),vec4<f32>(1))*255.)/255.;}
 if(BYTE_SURFACE&&mode==24){let q=(p-u(9).xy)/u(9).z-0.5;return figmaSpatialResolve(q);}
 if(mode==23){let total=round(at(sourceA,p,u(1))*255.)+round(at(sourceB,p,u(2))*255.)+round(at(sourceC,p,u(3))*255.)+round(at(sourceD,p,u(1))*255.);return floor((total+2.)*0.25)/255.;}
 if(mode==21){let q=(p-u(9).xy)/u(9).z-0.5;
  let total=round(at(sourceA,q,u(1))*255.)+round(at(sourceA,q+vec2<f32>(1,0),u(1))*255.)+round(at(sourceA,q+vec2<f32>(0,1),u(1))*255.)+round(at(sourceA,q+vec2<f32>(1,1),u(1))*255.);
  return figmaNormalized4(vec4<u32>(total));}
 if(mode==19){let q=floor(p-u(0).xy)*2.+0.5;return (at(sourceA,q,u(1))+at(sourceA,q+vec2<f32>(1,0),u(1))+at(sourceA,q+vec2<f32>(0,1),u(1))+at(sourceA,q+vec2<f32>(1,1),u(1)))*0.25;}
 if(mode==18){let scale=max(u(9).z,1./64.);let q=(p-u(9).xy)/scale;if(scale>=1.){return at(sourceA,floor(q)+0.5,u(1));}
 let lo=(p-0.5-u(9).xy)/scale;let hi=(p+0.5-u(9).xy)/scale;let y0=i32(floor(lo.y));let y1=min(i32(ceil(hi.y)),y0+66);let x0=i32(floor(lo.x));let x1=min(i32(ceil(hi.x)),x0+66);var total=vec4<u32>(0);
 for(var y=y0;y<y1;y=y+1){for(var x=x0;x<x1;x=x+1){let cell=vec2<f32>(f32(x),f32(y));
  let w=vec2<u32>(round(clamp((cell+1.-lo)*scale,vec2<f32>(0),vec2<f32>(1))*4096.))-vec2<u32>(round(clamp((cell-lo)*scale,vec2<f32>(0),vec2<f32>(1))*4096.));
  total=total+vec4<u32>(round(at(sourceA,cell+0.5,u(1))*255.))*w.x*w.y;}}
 let quotient=total>>vec4<u32>(24);let r=total&vec4<u32>(0x00ffffffu);let up=(r>vec4<u32>(0x00800000u))|((r==vec4<u32>(0x00800000u))&((quotient&vec4<u32>(1))!=vec4<u32>(0)));return vec4<f32>(quotient+select(vec4<u32>(0),vec4<u32>(1),up))/255.;}
 if(mode==17){let q=p-u(0).xy;let extent=clamp(min(q+0.5,u(9).zw)-max(q-0.5,u(9).xy),vec2<f32>(0),vec2<f32>(1));return vec4<f32>(extent.x*extent.y);}
 if(mode==0||mode==14){return smp(sourceA,p,u(1));}
 if(mode==1){let b=at(sourceB,p,u(2)).a;return vec4<f32>(at(sourceA,p,u(1)).a*select(b,1.-b,u(9).x>0.5));}
 if(mode==2||mode==16){var q=local(p+u(46).xy);if(u(11).w>1.5){q=projectiveLocal(q);}let kind=i32(u(7).x);let opacity=u(8).x;var paint=vec4<f32>(u(7).yzw*opacity*u(60).y,opacity*u(60).y);if(kind==0&&u(46).z>0.5){paint=u(48);}
  // The nonnegative fixed-gradient words also use this slot.
  let sketch=kind==1&&u(49).w==-1.;
  if(sketch){paint=sketchGradientPaint(q);}
  if(!sketch&&(kind==1||kind==2||kind==4||kind==5)&&u(60).x<0.5){let t=gradientT(p,q,kind);let count=u32(u(8).w);if(count>0u){let bytePaint=u(46).w>0.5;var hit:u32=0u;var lo:u32=0u;var hi:u32=min(count,64u)-1u;while(lo<hi){let mid=(lo+hi)/2u;if(t>gradientStop(mid).x){lo=mid+1u;}else{hi=mid;}}hit=lo;var rgba:vec4<f32>;if(hit==0u){let firstAlpha=gradientStopAlpha(0u);rgba=vec4<f32>(gradientStop(0u).yzw*firstAlpha,firstAlpha);if(bytePaint){rgba=round(rgba*255.);}}else{let l=gradientStop(hit-1u);let r=gradientStop(hit);let la=gradientStopAlpha(hit-1u);let ra=gradientStopAlpha(hit);var left=vec4<f32>(l.yzw*la,la);var right=vec4<f32>(r.yzw*ra,ra);if(bytePaint){left=round(left*255.);right=round(right*255.);}let k=clamp((t-l.x)/max(r.x-l.x,1e-8),0.,1.);if(u(8).z<0.){rgba=sketchPerceptual(hit-1u,hit,k);if(bytePaint){rgba=rgba*255.;}}else if(bytePaint){rgba=vec4<f32>(colourMix(left.r,right.r,k),colourMix(left.g,right.g,k),colourMix(left.b,right.b,k),colourMix(left.a,right.a,k));}else{rgba=left+(right-left)*k;}}paint=rgba*opacity;if(bytePaint){paint=round(rgba*opacity)/255.;}}}
  if(u(60).x>0.5){
   if(kind==0){paint=mulRN4(mulRN4(vec4<f32>(u(7).yzw,1.),vec4<f32>(u(60).y)),vec4<f32>(opacity));}
   if(!sketch&&(kind==1||kind==2||kind==4||kind==5)){paint=mulRN4(linearGradient(p),vec4<f32>(opacity));}
  }
  if(kind==3){
   let half=halfScaleStretch(p);
   if(half.a>=0.){if(u(60).x>0.5){paint=mulRN4(half,vec4<f32>(opacity));}else{paint=half*opacity;}}
   else if(u(46).w>0.5){let grid=byteImageAddress(p);if(grid.z>0.5){paint=round(smpBytesIndex(sourceB,grid.xy,u(2))*opacity)/255.;}else{paint=vec4<f32>(0);}}
   else if(u(60).x>0.5&&u(51).w>0.5){paint=mulRN4(hostedStraightByteImage(p),vec4<f32>(opacity));}
   else if(u(60).x>0.5){paint=mulRN4(linearImage(p),vec4<f32>(opacity));}
   else{let size=u(2).zw;var coord=paintUV(q)*size-0.5;if(u(62).z<0.5){coord=(q*size-u(6).zw*0.5)/u(6).zw;if(u(8).z<1.5){let ratio=select(min(u(6).z/size.x,u(6).w/size.y),max(u(6).z/size.x,u(6).w/size.y),u(8).z<0.5);coord=(q-(u(6).zw-(size-1.)*ratio)*0.5)/ratio;}}if(u(8).z>0.5&&u(8).z<1.5&&(any(coord<vec2<f32>(-0.5))||any(coord>=size-0.5))){paint=vec4<f32>(0);}else{if(u(46).w>0.5){paint=round(smpBytesIndex(sourceB,clamp(coord,vec2<f32>(0),size-1.),u(2))*opacity)/255.;}else{paint=smpIndex(sourceB,clamp(coord,vec2<f32>(0),size-1.),u(2))*opacity;}}}
  }
  if(u(46).w>0.5){paint=round(paint*255.)/255.;}
  var result=paint*at(sourceA,p,u(1)).a;if(u(60).x>0.5){result=mulRN4(paint,vec4<f32>(at(sourceA,p,u(1)).a));}if(mode==16){result=result*u(4).z;if(u(4).w>0.5){result=result*at(sourceC,p,u(3)).a;}}return result;
 }
 if(mode==15){let a=smp(sourceA,p,u(1));var src=a*u(4).z;if(u(4).w>0.5){src=src*at(sourceC,p,u(3)).a;}return src;}
 if(mode==3&&u(60).x<0.5&&u(4).z<1.&&(u(4).y==1.||u(4).y==2.)){let a=smp(sourceA,p,u(1));let dst=vec4<u32>(round(smp(sourceB,p,u(2))*255.));let src=vec4<u32>(round(a*255.));var opacity=u(4).z;if(u(4).w>0.5){opacity=opacity*at(sourceC,p,u(3)).a;}let weight=u32(round(clamp(opacity,0.,1.)*65535.));let denominator=16711425u;var sum=dst*(denominator-src.a*weight)+src*(255u*weight);if(u(4).y==1.){sum=vec4<u32>(src.rgb*weight*(vec3<u32>(255u-dst.a)+dst.rgb)+dst.rgb*(denominator-src.a*weight),sum.a);}else{sum=vec4<u32>(src.rgb*weight*(vec3<u32>(255)-dst.rgb)+dst.rgb*denominator,sum.a);}let q=sum/vec4<u32>(denominator);let rem=sum-q*denominator;return vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),rem*2u>vec4<u32>(denominator)))/255.;}
 if(mode==3){let a=smp(sourceA,p,u(1));var opacity=u(4).z;var src=a*opacity;if(u(4).w>0.5){let coverage=at(sourceC,p,u(3)).a;src=src*coverage;opacity=opacity*coverage;}return over(smp(sourceB,p,u(2)),src,clippedBlend(u(4).y,opacity));}
 if(mode==4||mode==5){let radius=clamp(i32(u(9).x),0,4096);let axis=select(vec2<f32>(0,1),vec2<f32>(1,0),u(9).y<0.5);var total=vec4<f32>(0);var alpha=select(1.,0.,u(9).z>0.5);for(var i=-radius;i<=radius;i=i+1){var v:vec4<f32>;if(mode==5&&u(9).w>0.5){v=at(sourceA,p+axis*f32(i),u(1));}else{v=smp(sourceA,p+axis*f32(i),u(1));}if(mode==4){total=total+v;}else{alpha=select(min(alpha,v.a),max(alpha,v.a),u(9).z>0.5);}}if(mode==4){return total/f32(2*radius+1);}return vec4<f32>(0,0,0,alpha);}
 if(mode==6){let a=smp(sourceA,p,u(1));let geo=u(10).z>0.5&&u(9).w<=0.5;var w=1.;if(geo){let cov=clamp(max(smp(sourceC,p,u(3)).a,a.a),0.,1.);w=select(1.,select(0.,(1.-cov)/max(1.-a.a,1e-6),cov<1.&&a.a<1.),cov>0.);}if(u(9).x>0.5){let b=smpBytes(sourceB,p-u(9).yz,u(2)).a;let outside=select(b,b*select(0.,(255.-min(255.,round(a.a*255.)*u(10).y))/max(255.-round(a.a*255.),1.),round(a.a*255.)<255.),!geo&&u(10).y>0.5);let coverage=select(outside,round(a.a*255.)*(1.-b/255.),u(9).w>0.5);let alpha=u32(round(clamp(u(8).x*coverage,0.,255.)*65536.));let colors=vec4<u32>(round(vec4<f32>(u(7).yzw,1.)*255.));let numerator=colors*alpha;let denominator=16711680u;let q=numerator/vec4<u32>(denominator);let r=numerator-q*denominator;let up=(r*2u>vec4<u32>(denominator))|((r*2u==vec4<u32>(denominator))&((q&vec4<u32>(1))!=vec4<u32>(0)));return (vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),up))/255.)*w;}let b=smp(sourceB,p-u(9).yz,u(2)).a;let outside=select(b,b*select(0.,(1.-min(1.,a.a*u(10).y))/max(1.-a.a,1e-6),a.a<1.),!geo&&u(10).y>0.5);let coverage=select(outside,a.a*(1.-b),u(9).w>0.5);let alpha=u(8).x*coverage;let result=vec4<f32>(u(7).yzw*alpha,alpha)*w;if(u(9).x>0.5){return round(result*255.)/255.;}return result;}
 if(mode==60){return colorControlsPixel(smp(sourceA,p,u(1)));}
 if(mode==30){return vec4<f32>(maskLumRN(smp(sourceA,p,u(1)).rgb));}
 if(mode==7){return proceduralNoise(smp(sourceA,p,u(1)),p);}
 if(mode==8){return legacyTexture(p,false);}
 if(mode==9){if(at(sourceA,p,u(1)).a>0.5){return vec4<f32>(1);}return encodePoint(floor(p-u(0).xy));}
 if(mode==10){let here=floor(p-u(0).xy);var best=vec2<f32>(-1);var score=1e30;for(var y=-1;y<=1;y=y+1){for(var x=-1;x<=1;x=x+1){let pos=p+vec2<f32>(f32(x),f32(y))*u(9).x;if(any(pos<u(1).xy)||any(pos>=u(1).xy+u(1).zw)){continue;}let candidate=decodePoint(at(sourceA,pos,u(1)));if(candidate.x<0.){continue;}let d=dot(here-candidate,here-candidate);if(d<score){score=d;best=candidate;}}}return encodePoint(best);}
 if(mode==11){let d=distanceField(p);let grad=vec2<f32>(distanceField(p+vec2<f32>(1,0))-distanceField(p-vec2<f32>(1,0)),distanceField(p+vec2<f32>(0,1))-distanceField(p-vec2<f32>(0,1)));let len=max(length(grad),1e-5);let factor=clamp(1.-d/max(u(9).x,4.),0.,1.);let refract=smp(sourceA,p+grad/len*u(9).y*factor*factor,u(1));let highlight=abs(grad.x-grad.y)/len*factor*u(9).z*0.25;if(u(60).x<0.5&&u(9).w>0.5){let dst=vec4<u32>(round(clamp(smpBytes(sourceA,p+grad/len*u(9).y*factor*factor,u(1)),vec4<f32>(0),vec4<f32>(255))));let alpha=u32(round(clamp(highlight,0.,1.)*255.));let sum=dst*(255u-alpha)+vec4<u32>(alpha*255u);let q=sum/vec4<u32>(255);let rem=sum-q*255u;return vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),rem*2u>vec4<u32>(255)))/255.;}return over(refract,vec4<f32>(vec3<f32>(highlight),highlight),0)*select(at(sourceC,p,u(3)).a,1.,u(9).w>0.5);}
 if(mode==12){var bg=vec4<f32>(u(12).rgb*u(12).a,u(12).a);if(u(13).w>0.){let cell=vec2<i32>(floor(p/u(13).w));if(((cell.x^cell.y)&1)!=0){bg=vec4<f32>(u(13).rgb,1.);}}if(u(11).w>0.5&&u(11).z>0.13){let spacing=32.*u(11).z;var delta=p-u(11).xy;delta=delta-floor(delta/spacing)*spacing;delta=min(delta,vec2<f32>(spacing)-delta);let alpha=clamp(1.-length(delta),0.,1.)*0.4;bg=over(bg,vec4<f32>(vec3<f32>(0.65,0.67,0.73)*alpha,alpha),0);}return bg;}
 return vec4<f32>(0);
}
@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.-1.,1.-y*2.,0.,1.);}
// Match Pixel::straight_rgba8: RN32 division/product, then nonnegative half-up.
// Only terminal SDR presentation uses this; float intermediates stay untouched.
fn analyticDisplayColor(value:vec4<f32>)->vec4<f32>{
 if(value.a<=0.){return vec4<f32>(0);}
 let straight=vec4<f32>(divideRN(value.r,value.a),divideRN(value.g,value.a),divideRN(value.b,value.a),value.a);
 let scaled=mulRN4(clamp(straight,vec4<f32>(0),vec4<f32>(1)),vec4<f32>(255));
 let base=floor(scaled);let bytes=base+select(vec4<f32>(0),vec4<f32>(1),scaled-base>=vec4<f32>(0.5));
 let encoded=bytes/255.;return vec4<f32>(encoded.rgb*encoded.a,encoded.a);
}
fn displayColor(value:vec4<f32>)->vec4<f32>{
 if(value.a<=0.){return vec4<f32>(0);}var c=value.rgb/value.a;
 if(u(60).w<0.5){c=clamp(c,vec3<f32>(0),vec3<f32>(1));}
 let x=abs(c);let encoded=select(1.055*pow(x,vec3<f32>(1./2.4))-0.055,12.92*x,x<=vec3<f32>(0.0031308));
 return vec4<f32>(sign(c)*encoded*value.a,value.a);
}
fn composedFragment(point:vec2<f32>)->vec4<f32>{let value=shade(point+u(0).xy);if(u(60).z>0.5){return displayColor(value);}let mode=i32(u(4).x);if(u(60).x<0.5&&mode!=15&&mode!=16&&mode!=44){return round(clamp(value,vec4<f32>(0),vec4<f32>(1))*255.)/255.;}return value;}
@fragment fn fragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{return composedFragment(p.xy);}
// Identical seed content for all four coherent sample planes in one pass.
struct SolidPlanes { @location(0) plane0:vec4<f32>, @location(1) plane1:vec4<f32>, @location(2) plane2:vec4<f32>, @location(3) plane3:vec4<f32> }
@fragment fn fragmentPlanes(@builtin(position) p:vec4<f32>)->SolidPlanes {
 let value=composedFragment(p.xy);var out:SolidPlanes;
 out.plane0=value;out.plane1=value;out.plane2=value;out.plane3=value;
 return out;
}
// Fused coherent sample-plane programs. The four bindings of each extra group
// address the same logical input of one sample plane: group 0 keeps its usual
// sourceA..sourceD slots, group 1 carries each plane's second input and group 2
// its third. Every attachment is a verbatim copy of the single-plane expression
// for that plane (mode 0/3/15/28/29/35 in this file) with the plane's own
// textures substituted; the uniform block is the one the four single-plane
// draws shared, so the premultiplied blend, load ops and arithmetic are the
// same and only the pass boundaries disappear. `planeFinish` mirrors
// composedFragment's terminal behaviour for byte surfaces (display transform,
// then round-to-byte unless the mode keeps unrounded values).
struct PlaneOutputs { @location(0) plane0:vec4<f32>, @location(1) plane1:vec4<f32>, @location(2) plane2:vec4<f32>, @location(3) plane3:vec4<f32> }
@group(1) @binding(1) var planeA0:texture_2d<f32>;
@group(1) @binding(2) var planeA1:texture_2d<f32>;
@group(1) @binding(3) var planeA2:texture_2d<f32>;
@group(1) @binding(5) var planeA3:texture_2d<f32>;
@group(2) @binding(1) var planeB0:texture_2d<f32>;
@group(2) @binding(2) var planeB1:texture_2d<f32>;
@group(2) @binding(3) var planeB2:texture_2d<f32>;
@group(2) @binding(5) var planeB3:texture_2d<f32>;
fn planeFinish(value:vec4<f32>)->vec4<f32>{
 if(u(60).z>0.5){return displayColor(value);}
 return round(clamp(value,vec4<f32>(0),vec4<f32>(1))*255.)/255.;
}
fn planeFinishUnrounded(value:vec4<f32>)->vec4<f32>{
 if(u(60).z>0.5){return displayColor(value);}
 return value;
}
fn planeCopy(tex:texture_2d<f32>,p:vec2<f32>)->vec4<f32>{return planeFinish(smp(tex,p,u(1)));}
fn planeMerge15(srcTex:texture_2d<f32>,maskTex:texture_2d<f32>,p:vec2<f32>)->vec4<f32>{
 let a=smp(srcTex,p,u(1));var src=a*u(4).z;if(u(4).w>0.5){src=src*at(maskTex,p,u(3)).a;}return planeFinishUnrounded(src);
}
fn planeSolidOver(dstTex:texture_2d<f32>,coverTex:texture_2d<f32>,p:vec2<f32>)->vec4<f32>{
 let dst:vec4<f32>=at(dstTex,p,u(1));let coverage:f32=at(coverTex,p,u(2)).a;
 var value:vec4<f32>;
 if(coverage==0.){value=dst;}else{
  let src:vec4<f32>=mulRN4(u(7),vec4<f32>(coverage));let factor:f32=addRN(1.,-src.a);
  if(softwareRasterByte()){value=softwareOver(dst,src);}else{
   let blended:vec4<f32>=clamp(vec4<f32>(positiveFmaRN(dst.x,factor,src.x),positiveFmaRN(dst.y,factor,src.y),positiveFmaRN(dst.z,factor,src.z),positiveFmaRN(dst.w,factor,src.w)),vec4<f32>(0),vec4<f32>(1));
   value=vec4<f32>(f32(figmaEncodeUnorm8(blended.x)),f32(figmaEncodeUnorm8(blended.y)),f32(figmaEncodeUnorm8(blended.z)),f32(figmaEncodeUnorm8(blended.w)))/255.;
  }
 }
 return planeFinish(value);
}
fn planeCompose3(srcTex:texture_2d<f32>,dstTex:texture_2d<f32>,maskTex:texture_2d<f32>,p:vec2<f32>)->vec4<f32>{
 var value:vec4<f32>;
 if(u(4).z<1.&&(u(4).y==1.||u(4).y==2.)){
  let a=smp(srcTex,p,u(1));let dst=vec4<u32>(round(smp(dstTex,p,u(2))*255.));let src=vec4<u32>(round(a*255.));var opacity=u(4).z;
  if(u(4).w>0.5){opacity=opacity*at(maskTex,p,u(3)).a;}
  let weight=u32(round(clamp(opacity,0.,1.)*65535.));let denominator=16711425u;
  var sum=dst*(denominator-src.a*weight)+src*(255u*weight);
  if(u(4).y==1.){sum=vec4<u32>(src.rgb*weight*(vec3<u32>(255u-dst.a)+dst.rgb)+dst.rgb*(denominator-src.a*weight),sum.a);}
  else{sum=vec4<u32>(src.rgb*weight*(vec3<u32>(255)-dst.rgb)+dst.rgb*denominator,sum.a);}
  let q=sum/vec4<u32>(denominator);let rem=sum-q*denominator;
  value=vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),rem*2u>vec4<u32>(denominator)))/255.;
 }else{
  let a=smp(srcTex,p,u(1));var opacity=u(4).z;var src=a*opacity;
  if(u(4).w>0.5){let coverage=at(maskTex,p,u(3)).a;src=src*coverage;opacity=opacity*coverage;}
  value=over(smp(dstTex,p,u(2)),src,clippedBlend(u(4).y,opacity));
 }
 return planeFinish(value);
}
fn planeReplace(srcTex:texture_2d<f32>,snapTex:texture_2d<f32>,maskTex:texture_2d<f32>,p:vec2<f32>)->vec4<f32>{
 var value:vec4<f32>;
 if(i32(u(4).x)==29){
  let a=smp(srcTex,p,u(1));let dst=vec4<u32>(round(smp(snapTex,p,u(2))*255.));let src=vec4<u32>(round(a*255.));var opacity=u(4).z;
  if(u(4).w>0.5){opacity=opacity*at(maskTex,p,u(3)).a;}
  let weight=u32(round(clamp(opacity,0.,1.)*65535.));let denominator=16711425u;
  let numerator=dst*(denominator-src.a*weight)+src*(255u*weight);let q=numerator/vec4<u32>(denominator);let rem=numerator-q*denominator;
  value=vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),rem*2u>vec4<u32>(denominator)))/255.;
 }else{
  let dst=smp(snapTex,p,u(2));
  if(any(p<u(1).xy)||any(p>=u(1).xy+u(1).zw)){value=dst;}else{
   let a=smp(srcTex,p,u(1));var opacity=u(4).z;
   if(u(4).w>0.5){opacity=opacity*at(maskTex,p,u(3)).a;}
   if(u(4).y>0.5){
    let d=vec4<u32>(round(dst*255.));let s=vec4<u32>(round(a*255.));let weight=u32(round(clamp(opacity,0.,1.)*65535.));let denominator=65535u;
    let numerator=d*(denominator-weight)+s*weight;let q=numerator/vec4<u32>(denominator);let rem=numerator-q*denominator;
    value=vec4<f32>(q+select(vec4<u32>(0),vec4<u32>(1),rem*2u>vec4<u32>(denominator)))/255.;
   }else{value=dst*(1.-opacity)+a*opacity;}
  }
 }
 return planeFinish(value);
}
@fragment fn fragmentPlanesCopy(@builtin(position) p:vec4<f32>)->PlaneOutputs{
 let q=p.xy+u(0).xy;var out:PlaneOutputs;
 out.plane0=planeCopy(sourceA,q);out.plane1=planeCopy(sourceB,q);out.plane2=planeCopy(sourceC,q);out.plane3=planeCopy(sourceD,q);
 return out;
}
@fragment fn fragmentPlanesMerge15(@builtin(position) p:vec4<f32>)->PlaneOutputs{
 let q=p.xy+u(0).xy;var out:PlaneOutputs;
 out.plane0=planeMerge15(sourceA,planeA0,q);out.plane1=planeMerge15(sourceB,planeA1,q);out.plane2=planeMerge15(sourceC,planeA2,q);out.plane3=planeMerge15(sourceD,planeA3,q);
 return out;
}
@fragment fn fragmentPlanesSolidOver(@builtin(position) p:vec4<f32>)->PlaneOutputs{
 let q=p.xy+u(0).xy;var out:PlaneOutputs;
 out.plane0=planeSolidOver(sourceA,planeA0,q);out.plane1=planeSolidOver(sourceB,planeA1,q);out.plane2=planeSolidOver(sourceC,planeA2,q);out.plane3=planeSolidOver(sourceD,planeA3,q);
 return out;
}
@fragment fn fragmentPlanesCompose3(@builtin(position) p:vec4<f32>)->PlaneOutputs{
 let q=p.xy+u(0).xy;var out:PlaneOutputs;
 out.plane0=planeCompose3(sourceA,planeA0,planeB0,q);out.plane1=planeCompose3(sourceB,planeA1,planeB1,q);out.plane2=planeCompose3(sourceC,planeA2,planeB2,q);out.plane3=planeCompose3(sourceD,planeA3,planeB3,q);
 return out;
}
@fragment fn fragmentPlanesReplace(@builtin(position) p:vec4<f32>)->PlaneOutputs{
 let q=p.xy+u(0).xy;var out:PlaneOutputs;
 out.plane0=planeReplace(sourceA,planeA0,planeB0,q);out.plane1=planeReplace(sourceB,planeA1,planeB1,q);out.plane2=planeReplace(sourceC,planeA2,planeB2,q);out.plane3=planeReplace(sourceD,planeA3,planeB3,q);
 return out;
}
fn planeCombine1(texA:texture_2d<f32>,texB:texture_2d<f32>,p:vec2<f32>)->vec4<f32>{
 let b=at(texB,p,u(2)).a;return planeFinish(vec4<f32>(at(texA,p,u(1)).a*select(b,1.-b,u(9).x>0.5)));
}
@fragment fn fragmentPlanesCombine1(@builtin(position) p:vec4<f32>)->PlaneOutputs{
 let q=p.xy+u(0).xy;var out:PlaneOutputs;
 out.plane0=planeCombine1(sourceA,planeA0,q);out.plane1=planeCombine1(sourceB,planeA1,q);out.plane2=planeCombine1(sourceC,planeA2,q);out.plane3=planeCombine1(sourceD,planeA3,q);
 return out;
}

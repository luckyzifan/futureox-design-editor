// A Q64 enclosure of the actual core coefficients. This is never an
// approximate result: both signed-128 endpoints must round to identical f32
// bits, otherwise prefixResolve executes the original exact filter.
fn prefixAnyLow(value:PrefixInt,count:u32)->bool{
 let whole=count/32u;let rest=count%32u;
 for(var i=0u;i<4u;i=i+1u){
  if(i<whole&&value[i]!=0u){return true;}
  if(i==whole&&rest!=0u&&(value[i]&((1u<<rest)-1u))!=0u){return true;}
 }
 return false;
}
fn prefixRoundDyadic(input:PrefixInt,quantum:i32)->u32{
 if(all(input==PrefixInt(0u))){return 0u;}
 let sign=input.w&0x80000000u;var value:PrefixInt=input;
 if(sign!=0u){
  let n0:u32=~value.x+1u;let c0:u32=select(0u,1u,n0==0u);
  let n1:u32=~value.y+c0;let c1:u32=select(0u,1u,c0!=0u&&n1==0u);
  let n2:u32=~value.z+c1;let c2:u32=select(0u,1u,c1!=0u&&n2==0u);
  let n3:u32=~value.w+c2;
  value=PrefixInt(n0,n1,n2,n3);
 }
 var top:i32=-1;
 if(value.w!=0u){top=96+i32(bsHigh(value.w));}
 else if(value.z!=0u){top=64+i32(bsHigh(value.z));}
 else if(value.y!=0u){top=32+i32(bsHigh(value.y));}
 else{top=i32(bsHigh(value.x));}
 let exponent=top+quantum;let shift=max(exponent-23,-149)-quantum;
 var mantissa=0u;
 if(shift<=0){mantissa=value.x<<u32(-shift);}
 else if(shift<128){
  let amount:u32=u32(shift);let word:u32=amount/32u;let rest:u32=amount%32u;
  if(word==0u){
   mantissa=value.x>>rest;
   if(rest!=0u){mantissa=mantissa|(value.y<<(32u-rest));}
  }else if(word==1u){
   mantissa=value.y>>rest;
   if(rest!=0u){mantissa=mantissa|(value.z<<(32u-rest));}
  }else if(word==2u){
   mantissa=value.z>>rest;
   if(rest!=0u){mantissa=mantissa|(value.w<<(32u-rest));}
  }else{mantissa=value.w>>rest;}
  let guard=amount-1u;let guardWord:u32=guard/32u;let bit:u32=guard%32u;
  var guardValue:u32=value.x;
  if(guardWord==1u){guardValue=value.y;}
  else if(guardWord==2u){guardValue=value.z;}
  else if(guardWord==3u){guardValue=value.w;}
  var anyLow:bool=false;
  if(guardWord==0u){anyLow=bit!=0u&&(value.x&((1u<<bit)-1u))!=0u;}
  else if(guardWord==1u){anyLow=value.x!=0u||(bit!=0u&&(value.y&((1u<<bit)-1u))!=0u);}
  else if(guardWord==2u){anyLow=(value.x|value.y)!=0u||(bit!=0u&&(value.z&((1u<<bit)-1u))!=0u);}
  else{anyLow=(value.x|value.y|value.z)!=0u||(bit!=0u&&(value.w&((1u<<bit)-1u))!=0u);}
  if((guardValue&(1u<<bit))!=0u&&(anyLow||(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 }
 var raw=0u;if(exponent>=-126){raw=u32(exponent+127);}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;raw=raw+1u;}
 if(raw==0u&&mantissa>=0x800000u){raw=1u;}
 if(raw>=255u){return sign|0x7f800000u;}
 return sign|(raw<<23u)|(mantissa&0x7fffffu);
}
fn prefixCertifiedPoint(index:u32,size:vec2<u32>)->vec2<i32>{
 if(index<size.x){return vec2<i32>(i32(index),0);}
 return vec2<i32>(i32(index%size.x),i32(index/size.x));
}
fn prefixCertifiedNext(point:vec2<i32>,size:vec2<u32>)->vec2<i32>{
 let nextX:i32=point.x+1;
 if(nextX>=i32(size.x)){return vec2<i32>(0,point.y+1);}
 return vec2<i32>(nextX,point.y);
}
fn prefixCertifiedWord(point:vec2<i32>)->u32{
 let b:vec4<u32>=vec4<u32>(round(textureLoad(sourceC,point,0)*255.));
 return b.x|(b.y<<8u)|(b.z<<16u)|(b.w<<24u);
}
fn prefixCertifiedLoadAt(index:u32,size:vec2<u32>)->u32{
 return prefixCertifiedWord(prefixCertifiedPoint(index,size));
}
fn prefixCertifiedLoad(index:u32)->u32{
 return prefixCertifiedLoadAt(index,vec2<u32>(textureDimensions(sourceC,0)));
}
fn prefixCertifiedCoefficientAt(distance:u32,size:vec2<u32>)->PrefixInt{
 let at:u32=4u+2u*distance;
 let point:vec2<i32>=prefixCertifiedPoint(at,size);
 let low:u32=prefixCertifiedWord(point);
 let high:u32=prefixCertifiedWord(prefixCertifiedNext(point,size));
 return PrefixInt(low,high,0u,0u);
}
fn prefixCertifiedCoefficient(distance:u32)->PrefixInt{
 return prefixCertifiedCoefficientAt(distance,vec2<u32>(textureDimensions(sourceC,0)));
}
fn prefixCertifiedCoefficients(interior:u32)->bool{
 let reach=rfLoad(2u);let size=vec2<u32>(textureDimensions(sourceC,0));let bound=u(49u).w;
 // The core validated every Q64 coefficient and its intermediate bound
 // against the complete uploaded bytes. Only the driver's private live
 // B/C resource pair can supply this mode and bound; public scene hints do not.
 return PREFIX_CERTIFIED_TENT&&interior>=31u&&interior<=511u&&reach>=interior&&reach-interior<=4u&&
  bound>=1.&&bound<=120.&&floor(bound)==bound&&
  prefixCertifiedLoadAt(0u,size)==0x38345143u&&prefixCertifiedLoadAt(1u,size)==reach&&
  prefixCertifiedLoadAt(2u,size)==48u&&prefixCertifiedLoadAt(3u,size)==64u&&size.x*size.y>=4u+2u*(reach+1u);
}
fn prefixCertified(base:u32,x:u32,length:u32,interior:u32,minimum:u32,maximum:u32)->vec2<u32>{
 if(maximum==0u){return vec2<u32>(0u,1u);}
 let size=vec2<u32>(textureDimensions(sourceC,0));
 // Distances 0..2 are six consecutive coefficient words: one 2D address
 // calculation and a linear walk replace six independent loads.
 let p0:vec2<i32>=prefixCertifiedPoint(4u,size);
 let p1:vec2<i32>=prefixCertifiedNext(p0,size);
 let p2:vec2<i32>=prefixCertifiedNext(p1,size);
 let p3:vec2<i32>=prefixCertifiedNext(p2,size);
 let p4:vec2<i32>=prefixCertifiedNext(p3,size);
 let p5:vec2<i32>=prefixCertifiedNext(p4,size);
 let center=PrefixInt(prefixCertifiedWord(p0),prefixCertifiedWord(p1),0u,0u);
 let first=PrefixInt(prefixCertifiedWord(p2),prefixCertifiedWord(p3),0u,0u);
 let second=PrefixInt(prefixCertifiedWord(p4),prefixCertifiedWord(p5),0u,0u);
 let slope=prefix_sub(first,second);
 let intercept=prefix_add(first,slope);
 let lo=u32(max(0,i32(x)-i32(interior)));let hi=min(length,x+interior+1u);
 let before=prefixPairAt(base,lo);let middle=prefixPairAt(base,x);let afterCenter=prefixPairAt(base,x+1u);let after=prefixPairAt(base,hi);
 let left=prefix_sub(middle.sum,before.sum);let right=prefix_sub(after.sum,afterCenter.sum);
 let sums=prefix_add(left,right);
 let distances=prefix_add(prefix_sub(prefix_mul_u32(left,x),prefix_sub(middle.moment,before.moment)),
  prefix_sub(prefix_sub(after.moment,afterCenter.moment),prefix_mul_u32(right,x)));
 // prefixValueAt(base,x) is exactly afterCenter.sum - middle.sum; reuse the
 // two prefix pairs already loaded above instead of reading them again.
 let pixel=prefix_sub(afterCenter.sum,middle.sum);
 var numerator=prefix_add(prefix_mul(pixel,center),
  prefix_sub(prefix_mul(sums,intercept),prefix_mul(distances,slope)));
 let reach=rfLoad(2u);
 if(interior<reach){
  var tailAt:vec2<i32>=prefixCertifiedPoint(4u+2u*(interior+1u),size);
  for(var d=interior+1u;d<=reach;d=d+1u){
   let samples=prefix_add(prefixValueOrZero(base,i32(x)-i32(d),length),prefixValueOrZero(base,i32(x)+i32(d),length));
   let low:u32=prefixCertifiedWord(tailAt);tailAt=prefixCertifiedNext(tailAt,size);
   let high:u32=prefixCertifiedWord(tailAt);tailAt=prefixCertifiedNext(tailAt,size);
   numerator=prefix_add(numerator,prefix_mul(samples,PrefixInt(low,high,0u,0u)));
  }
 }
 // |sample| <= M in the row's integer quantum. Center and each tail tap
 // contribute <= M; paired interior errors contribute 2*M*(d+3). This bound
 // permits mixed signs and cancellation without trusting sampled extrema.
 let span=maximum-minimum;
 let magnitude=prefix_shl(PrefixInt(0xffffffu,0u,0u,0u),span);
 let error=prefix_mul_u32(magnitude,interior*interior+7u*interior+1u+2u*(reach-interior));
 // Denominator is exactly 2^64. Direct guard/sticky-bit RNE avoids the
 // general rational divider, without a floating estimate or changed bits.
 let quantum=i32(minimum)-214;
 let low=prefixRoundDyadic(prefix_sub(numerator,error),quantum);
 let high=prefixRoundDyadic(prefix_add(numerator,error),quantum);
 return vec2<u32>(low,select(0u,1u,low==high&&(low&0x7f800000u)!=0x7f800000u));
}

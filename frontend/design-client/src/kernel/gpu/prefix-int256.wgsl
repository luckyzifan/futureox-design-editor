// Weighted rational windows need more bits than their unweighted scans.
// Keep the existing signed-128 scan/storage and widen only local arithmetic.
alias WidePrefixInt = array<u32,8>;
fn wide_zero()->WidePrefixInt{return WidePrefixInt(0u,0u,0u,0u,0u,0u,0u,0u);}
fn wide_unsigned(a:PrefixInt)->WidePrefixInt{return WidePrefixInt(a.x,a.y,a.z,a.w,0u,0u,0u,0u);}
fn wide_signed(a:PrefixInt)->WidePrefixInt{
 let sign=select(0u,0xffffffffu,(a.w&0x80000000u)!=0u);
 return WidePrefixInt(a.x,a.y,a.z,a.w,sign,sign,sign,sign);
}
fn wide_add(a:WidePrefixInt,b:WidePrefixInt)->WidePrefixInt{
 var result=wide_zero();var carry=0u;
 for(var i=0u;i<8u;i=i+1u){let sum=a[i]+b[i];let value=sum+carry;
  carry=select(0u,1u,sum<a[i]||value<sum);result[i]=value;}
 return result;
}
fn wide_sub(a:WidePrefixInt,b:WidePrefixInt)->WidePrefixInt{
 var result=wide_zero();var borrow=0u;
 for(var i=0u;i<8u;i=i+1u){let part=a[i]-b[i];let value=part-borrow;
  borrow=select(0u,1u,a[i]<b[i]||part<borrow);result[i]=value;}
 return result;
}
fn wide_neg(a:WidePrefixInt)->WidePrefixInt{return wide_sub(wide_zero(),a);}
fn wide_shl(a:WidePrefixInt,shift:u32)->WidePrefixInt{
 if(shift==0u){return a;}var result=wide_zero();if(shift>=256u){return result;}
 let words=shift/32u;let bits=shift%32u;
 for(var i=0u;i<8u;i=i+1u){if(i<words){continue;}let at=i-words;
  result[i]=a[at]<<bits;if(bits!=0u&&at>0u){result[i]=result[i]|(a[at-1u]>>(32u-bits));}}
 return result;
}
fn wide_mul_u32(a:WidePrefixInt,k:u32)->WidePrefixInt{
 var result=wide_zero();var carry=0u;
 for(var i=0u;i<8u;i=i+1u){let product=bsMultiply(a[i],k);let value=product.x+carry;
  carry=product.y+select(0u,1u,value<product.x);result[i]=value;}
 return result;
}
fn wide_mul(a:WidePrefixInt,b:WidePrefixInt)->WidePrefixInt{
 var result=wide_zero();for(var i=0u;i<8u;i=i+1u){if(b[i]==0u){continue;}
  result=wide_add(result,wide_shl(wide_mul_u32(a,b[i]),i*32u));}return result;
}
fn wide_compare(a:WidePrefixInt,b:WidePrefixInt)->i32{
 for(var i=7;i>=0;i=i-1){if(a[u32(i)]<b[u32(i)]){return -1;}if(a[u32(i)]>b[u32(i)]){return 1;}}return 0;
}
fn wide_high(a:WidePrefixInt)->i32{
 for(var i=7;i>=0;i=i-1){if(a[u32(i)]!=0u){return i*32+i32(bsHigh(a[u32(i)]));}}return -1;
}
fn wide_scaled_float(a:WidePrefixInt,word:u32)->f32{
 var value:f32=f32(a[word]);
 if(word>=1u){value=value+f32(a[word-1u])*2.3283064365386963e-10;}
 if(word>=2u){value=value+f32(a[word-2u])*5.421010862427522e-20;}
 if(word>=3u){value=value+f32(a[word-3u])*1.2621774483536189e-29;}
 return value;
}
fn wide_scale_pow2_words(value:f32,words:i32)->f32{
 var result:f32=value;
 if(words>0){for(var i:i32=0;i<words;i=i+1){result=result*4294967296.0;}}
 if(words<0){for(var i:i32=0;i>words;i=i-1){result=result*2.3283064365386963e-10;}}
 return result;
}
// Exact nearest-even binary32 conversion. The 24-step integer division is the
// fallback; the fast path proposes a quotient from f32 and certifies every
// accepted result exactly with the same 256-bit arithmetic.
fn wide_round(input:WidePrefixInt,divisorBase:WidePrefixInt,quantum:i32)->vec2<u32>{
 let dh=wide_high(divisorBase);
 if(dh<0||dh>183||quantum < -149||quantum > 104){return vec2<u32>(0u);}
 if(wide_high(input)<0){return vec2<u32>(0u,1u);}
 let sign=input[7]&0x80000000u;var magnitude=input;if(sign!=0u){magnitude=wide_neg(magnitude);}
 let mh=wide_high(magnitude);var power=mh-dh;
 if(power>=0){if(wide_compare(magnitude,wide_shl(divisorBase,u32(power)))<0){power=power-1;}}
 else{if(wide_compare(wide_shl(magnitude,u32(-power)),divisorBase)<0){power=power-1;}}
 var exponent=power+quantum;
 if(exponent>=128){return vec2<u32>(sign|0x7f800000u,1u);}
 let unit=max(exponent-23,-149);let shift=unit-quantum;
 if(shift>=256||shift<=-256||mh+max(0,-shift)>253||dh+max(0,shift)+23>253){return vec2<u32>(0u);}
 var remainder=magnitude;var divisor=divisorBase;
 if(shift<0){remainder=wide_shl(magnitude,u32(-shift));}else{divisor=wide_shl(divisorBase,u32(shift));}
 var mantissa=0u;var fastAccepted:bool=false;
 let numeratorHigh:i32=mh+max(0,-shift);let divisorHigh:i32=dh+max(0,shift);
 let numeratorWord:u32=u32(numeratorHigh>>5);let divisorWord:u32=u32(divisorHigh>>5);
 let estimate:f32=wide_scale_pow2_words(wide_scaled_float(remainder,numeratorWord)/wide_scaled_float(divisor,divisorWord),
  i32(numeratorWord)-i32(divisorWord));
 if(estimate>=0.0&&estimate<=16777216.0){
  var candidate:u32=min(u32(estimate),16777215u);
  var product:WidePrefixInt=wide_mul_u32(divisor,candidate);
  for(var correction:u32=0u;correction<=8u;correction=correction+1u){
   if(wide_compare(product,remainder)>0){
    if(correction==8u||candidate==0u){break;}
    candidate=candidate-1u;product=wide_sub(product,divisor);
   }else{
    let residual:WidePrefixInt=wide_sub(remainder,product);
    if(wide_compare(residual,divisor)<0){remainder=residual;mantissa=candidate;fastAccepted=true;break;}
    if(correction==8u||candidate==16777215u){break;}
    candidate=candidate+1u;product=wide_add(product,divisor);
   }
  }
 }
 if(!fastAccepted){
  for(var bit=23;bit>=0;bit=bit-1){let term=wide_shl(divisor,u32(bit));
   if(wide_compare(remainder,term)>=0){remainder=wide_sub(remainder,term);mantissa=mantissa|(1u<<u32(bit));}}
 }
 let comparison=wide_compare(wide_shl(remainder,1u),divisor);
 if(comparison>0||(comparison==0&&(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;exponent=exponent+1;}
 if(exponent>=128){return vec2<u32>(sign|0x7f800000u,1u);}
 var raw=0u;if(exponent>=-126){raw=u32(exponent+127);}
 if(raw==0u&&mantissa>=0x800000u){raw=1u;}
 return vec2<u32>(sign|(raw<<23u)|(mantissa&0x7fffffu),1u);
}

fn wide_coefficientAt(index:u32,cw:u32,dimensions:vec2<u32>)->WidePrefixInt{
 var value=wide_zero();
 var at:vec2<i32>=rfPoint(4u+cw*index,dimensions);
 let count:u32=min(cw,6u);
 for(var i:u32=0u;i<count;i=i+1u){
  value[i]=rfLoadPoint(at);
  at=rfNextPoint(at,dimensions);
 }
 return value;
}
fn wide_coefficient(index:u32)->WidePrefixInt{
 let dimensions:vec2<u32>=rfDimensions();
 let cw:u32=rfLoadAt(0u,dimensions);
 return wide_coefficientAt(index,cw,dimensions);
}
fn prefixRational256(base:u32,x:u32,length:u32,interior:u32,quantum:i32)->vec2<u32>{
 let dimensions:vec2<u32>=rfDimensions();
 let cw:u32=rfLoadAt(0u,dimensions);
 let reach:u32=rfLoadAt(2u,dimensions);
 let center=wide_coefficientAt(1u,cw,dimensions);
 let first=wide_coefficientAt(2u,cw,dimensions);
 let second=wide_coefficientAt(3u,cw,dimensions);
 let slope=wide_sub(first,second);
 let intercept=wide_add(first,slope);
 let lo=u32(max(0,i32(x)-i32(interior)));let hi=min(length,x+interior+1u);
 let before=prefixPairAt(base,lo);let middle=prefixPairAt(base,x);let afterCenter=prefixPairAt(base,x+1u);let after=prefixPairAt(base,hi);
 let leftSum=prefix_sub(middle.sum,before.sum);let rightSum=prefix_sub(after.sum,afterCenter.sum);
 let sums=wide_signed(prefix_add(leftSum,rightSum));
 let distances=wide_signed(prefix_add(prefix_sub(prefix_mul_u32(leftSum,x),prefix_sub(middle.moment,before.moment)),
  prefix_sub(prefix_sub(after.moment,afterCenter.moment),prefix_mul_u32(rightSum,x))));
 // prefixValueAt(base,x) is exactly afterCenter.sum - middle.sum; reuse the
 // already-loaded prefix pairs instead of re-reading storage.
 let pixel=prefix_sub(afterCenter.sum,middle.sum);
 var numerator=wide_add(wide_mul(wide_signed(pixel),center),wide_sub(wide_mul(sums,intercept),wide_mul(distances,slope)));
 for(var d=interior+1u;d<=reach;d=d+1u){
  let samples=wide_signed(prefix_add(prefixValueOrZero(base,i32(x)-i32(d),length),prefixValueOrZero(base,i32(x)+i32(d),length)));
  numerator=wide_add(numerator,wide_mul(samples,wide_coefficientAt(d+1u,cw,dimensions)));
 }
 return wide_round(numerator,wide_coefficientAt(0u,cw,dimensions),quantum);
}

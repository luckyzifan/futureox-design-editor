// Exact bilinear: Q447, 19 limbs, 9 dyadic terms, one RNE.
fn bsHigh(input:u32)->u32{return firstLeadingBit(input|1u);}
fn bsMultiply(a:u32,b:u32)->vec2<u32>{let a0=a&65535u;let a1=a>>16u;let b0=b&65535u;let b1=b>>16u;let p0=a0*b0;let p1=a1*b0;let p2=a0*b1;let carry=(p0>>16u)+(p1&65535u)+(p2&65535u);return vec2<u32>((p0&65535u)|(carry<<16u),a1*b1+(p1>>16u)+(p2>>16u)+(carry>>16u));}
fn bsParts(value:f32)->vec3<u32>{let bits=bitcast<u32>(value);let exponent=(bits>>23u)&255u;return vec3<u32>((bits&0x7fffffu)|select(0u,0x800000u,exponent!=0u),max(exponent,1u),bits>>31u);}
// BEGIN BOUNDED BILINEAR
// Algebraically identical to the nine exact dyadic terms below. There is
// no intermediate floating-point rounding. u=U/2^ku and v=V/2^kv are
// decomposed from bits; ku,kv<=31. Four nonnegative integer weights sum
// exactly to 2^(ku+kv). With exponent span<=48 and span+ku+kv<=102,
// sum(abs(products)) < 2^(24+span+ku+kv) <= 2^126. Every signed
// partial sum stays strictly inside signed 128-bit range. Only the final RNE rounds.
// Unsupported weight denominators/exponent spans retain the 19-limb path.
// Both bounded callers prove shift<=50 and signed partial sums<2^126.
// Assemble each admitted product (at most 86 bits) once and use a fixed 128-bit carry
// chain in local registers, preserving the former partial-word additions modulo 2^128.
fn bsCompactAdd(acc:vec4<u32>,product:vec3<u32>,shift:u32,negative:bool)->vec4<u32>{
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
 let next3:u32=acc.w+part3+carry;
 return vec4<u32>(next0,next1,next2,next3);
}
fn bsWordAt4(v:vec4<u32>,i:u32)->u32{
 if(i==0u){return v.x;}
 if(i==1u){return v.y;}
 if(i==2u){return v.z;}
 return v.w;
}
fn bsFraction(bits:u32)->vec2<u32>{
 let raw:u32=bits&0x7fffffffu;
 if(raw==0u){return vec2<u32>(0u,0u);}
 if(raw>0x3f800000u||bits>0x80000000u){return vec2<u32>(0u,255u);}
 let exponent:u32=(raw>>23u)&255u;
 let numerator:u32=(raw&0x7fffffu)|select(0u,0x800000u,exponent!=0u);
 let denominator:u32=150u-max(exponent,1u);
 // Isolate the low bit of the nonzero mantissa. Its index counts all
 // cancellable powers of two, also on the generated GLSL ES 3.00 path.
 let shift:u32=min(bsHigh(numerator&(0u-numerator)),denominator);
 return vec2<u32>(numerator>>shift,denominator-shift);
}
fn bsCompactRound(val:vec4<u32>,quantum:i32)->u32{
 var work:vec4<u32>=val;
 let negative:bool=(work.w&0x80000000u)!=0u;
 if(negative){
  let inv:vec4<u32>=~work;
  let n0:u32=inv.x+1u;let c0:u32=select(0u,1u,n0==0u);
  let n1:u32=inv.y+c0;let c1:u32=select(0u,1u,n1<inv.y);
  let n2:u32=inv.z+c1;let c2:u32=select(0u,1u,n2<inv.z);
  work=vec4<u32>(n0,n1,n2,inv.w+c2);
 }
 var last:u32=4u;var topWord:u32=0u;
 if(work.w!=0u){last=3u;topWord=work.w;}
 else if(work.z!=0u){last=2u;topWord=work.z;}
 else if(work.y!=0u){last=1u;topWord=work.y;}
 else if(work.x!=0u){last=0u;topWord=work.x;}
 if(last==4u){return 0u;}
 let top:i32=i32(last*32u+bsHigh(topWord));let exponent:i32=top+quantum;
 let shift:i32=max(exponent-23,-149)-quantum;
 var mantissa:u32=0u;
 if(shift<=0){mantissa=work.x<<u32(-shift);}
 else if(shift<128){
  let index:u32=u32(shift)/32u;let offset:u32=u32(shift)%32u;
  mantissa=bsWordAt4(work,index)>>offset;
  if(offset!=0u&&index+1u<4u){mantissa=mantissa|(bsWordAt4(work,index+1u)<<(32u-offset));}
  let guard:u32=u32(shift)-1u;let gWord:u32=guard/32u;let bit:u32=guard%32u;
  let gVal:u32=bsWordAt4(work,gWord);
  let guardBit:bool=(gVal&(1u<<bit))!=0u;
  var sticky:bool=(gVal&((1u<<bit)-1u))!=0u;
  if(gWord>0u){sticky=sticky||work.x!=0u;}
  if(gWord>1u){sticky=sticky||work.y!=0u;}
  if(gWord>2u){sticky=sticky||work.z!=0u;}
  if(guardBit&&(sticky||(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 }
 var rawExponent:u32=0u;if(exponent>=-126){rawExponent=u32(exponent+127);}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;rawExponent=rawExponent+1u;}
 if(rawExponent==0u&&mantissa>=0x800000u){rawExponent=1u;}
 let sign:u32=select(0u,0x80000000u,negative);
 if(rawExponent>=255u){return sign|0x7f800000u;}
 return sign|(rawExponent<<23u)|(mantissa&0x7fffffu);
}
fn bsPositiveTerm(acc:vec4<u32>,bits:u32,weight:vec2<u32>,minimum:u32)->vec4<u32>{
 let exponent:u32=(bits>>23u)&255u;
 let mantissa:u32=(bits&0x7fffffu)|select(0u,0x800000u,exponent!=0u);
 if(mantissa==0u||(weight.x==0u&&weight.y==0u)){return acc;}
 let low:vec2<u32>=bsMultiply(weight.x,mantissa);let high:vec2<u32>=bsMultiply(weight.y,mantissa);
 let middle:u32=low.y+high.x;let product:vec3<u32>=vec3<u32>(low.x,middle,high.y+select(0u,1u,middle<low.y));
 let shift:u32=max(exponent,1u)-minimum;let negative:bool=(bits>>31u)!=0u;
 return bsCompactAdd(acc,product,shift,negative);
}
fn bsPositiveBoundedWeights(p:vec4<f32>,xExp:u32,yExp:u32,w00:vec2<u32>,w10:vec2<u32>,w01:vec2<u32>,w11:vec2<u32>)->vec2<u32>{
 let raw:vec4<u32>=bitcast<vec4<u32>>(p);
 var minimum:u32=255u;var maximum:u32=0u;
 let e0:u32=(raw.x>>23u)&255u;if(e0==255u){return vec2<u32>(0u,0u);}
 if((raw.x&0x7fffffffu)!=0u){let eff0:u32=max(e0,1u);minimum=min(minimum,eff0);maximum=max(maximum,eff0);}
 let e1:u32=(raw.y>>23u)&255u;if(e1==255u){return vec2<u32>(0u,0u);}
 if((raw.y&0x7fffffffu)!=0u){let eff1:u32=max(e1,1u);minimum=min(minimum,eff1);maximum=max(maximum,eff1);}
 let e2:u32=(raw.z>>23u)&255u;if(e2==255u){return vec2<u32>(0u,0u);}
 if((raw.z&0x7fffffffu)!=0u){let eff2:u32=max(e2,1u);minimum=min(minimum,eff2);maximum=max(maximum,eff2);}
 let e3:u32=(raw.w>>23u)&255u;if(e3==255u){return vec2<u32>(0u,0u);}
 if((raw.w&0x7fffffffu)!=0u){let eff3:u32=max(e3,1u);minimum=min(minimum,eff3);maximum=max(maximum,eff3);}
 if(maximum==0u){return vec2<u32>(0u,1u);}
 if(maximum-minimum>48u||maximum-minimum+xExp+yExp>102u){return vec2<u32>(0u,0u);}
 var acc:vec4<u32>=vec4<u32>(0u);
 acc=bsPositiveTerm(acc,raw.x,w00,minimum);
 acc=bsPositiveTerm(acc,raw.y,w10,minimum);
 acc=bsPositiveTerm(acc,raw.z,w01,minimum);
 acc=bsPositiveTerm(acc,raw.w,w11,minimum);
 let bits:u32=bsCompactRound(acc,i32(minimum)-150-i32(xExp)-i32(yExp));
 return vec2<u32>(bits,select(0u,1u,(bits&0x7f800000u)!=0x7f800000u));
}
fn bsPositiveBounded(p:vec4<f32>,u:f32,v:f32)->vec2<u32>{
 let x:vec2<u32>=bsFraction(bitcast<u32>(u));let y:vec2<u32>=bsFraction(bitcast<u32>(v));
 if(x.y>31u||y.y>31u){return vec2<u32>(0u,0u);}
 let dx:u32=1u<<x.y;let dy:u32=1u<<y.y;
 let w00:vec2<u32>=bsMultiply(dx-x.x,dy-y.x);let w10:vec2<u32>=bsMultiply(x.x,dy-y.x);
 let w01:vec2<u32>=bsMultiply(dx-x.x,y.x);let w11:vec2<u32>=bsMultiply(x.x,y.x);
 return bsPositiveBoundedWeights(p,x.y,y.y,w00,w10,w01,w11);
}
// Secondary exact path for fine dyadic fractions. Retain the original nine
// monomials and their signs/order, but shift their common quantum to the
// smallest effective exponent sum. Each mantissa product is <2^72; when
// exponent-sum span<=50, the sum of all nine absolute terms is <2^126.
// This bounds every intermediate signed 128-bit accumulation, even when
// the final value nearly cancels. No terms or residual bits are discarded.
fn bsWindowed(p:vec4<f32>,u:f32,v:f32)->vec2<u32>{
 let ub:u32=bitcast<u32>(u);let vb:u32=bitcast<u32>(v);
 if((ub&0x7fffffffu)>0x3f800000u||(vb&0x7fffffffu)>0x3f800000u||ub>0x80000000u||vb>0x80000000u){return vec2<u32>(0u,0u);}
 let raw:vec4<u32>=bitcast<vec4<u32>>(p);
 if(((raw.x>>23u)&255u)==255u||((raw.y>>23u)&255u)==255u||((raw.z>>23u)&255u)==255u||((raw.w>>23u)&255u)==255u){return vec2<u32>(0u,0u);}
 var minimum:u32=1024u;var maximum:u32=0u;
 for(var term:u32=0u;term<9u;term=term+1u){
  var color:f32=p.x;if(term>=8u){color=p.w;}else if(term>=6u){color=p.z;}else if(term>=4u){color=p.y;}
  var b:f32=u;if(term==0u){b=1.;}else if(term==2u||term==6u){b=v;}
  let c:f32=select(1.,v,term==3u||term==5u||term==7u||term==8u);
  let aa:vec3<u32>=bsParts(color);let bb:vec3<u32>=bsParts(b);let cc:vec3<u32>=bsParts(c);
  if(aa.x==0u||bb.x==0u||cc.x==0u){continue;}
  let exponent:u32=aa.y+bb.y+cc.y;minimum=min(minimum,exponent);maximum=max(maximum,exponent);
 }
 if(maximum==0u){return vec2<u32>(0u,1u);}
 if(maximum-minimum>50u){return vec2<u32>(0u,0u);}
 var acc:vec4<u32>=vec4<u32>(0u);
 for(var term:u32=0u;term<9u;term=term+1u){
  var color:f32=p.x;if(term>=8u){color=p.w;}else if(term>=6u){color=p.z;}else if(term>=4u){color=p.y;}
  var b:f32=u;if(term==0u){b=1.;}else if(term==2u||term==6u){b=v;}
  let c:f32=select(1.,v,term==3u||term==5u||term==7u||term==8u);
  let aa:vec3<u32>=bsParts(color);let bb:vec3<u32>=bsParts(b);let cc:vec3<u32>=bsParts(c);
  if(aa.x==0u||bb.x==0u||cc.x==0u){continue;}
  let ab:vec2<u32>=bsMultiply(aa.x,bb.x);let low:vec2<u32>=bsMultiply(ab.x,cc.x);let high:vec2<u32>=bsMultiply(ab.y,cc.x);
  let middle:u32=low.y+high.x;let product:vec3<u32>=vec3<u32>(low.x,middle,high.y+select(0u,1u,middle<low.y));
  let shift:u32=aa.y+bb.y+cc.y-minimum;
  let negative:bool=(aa.z!=0u)!=(term==1u||term==2u||term==5u||term==7u);
  acc=bsCompactAdd(acc,product,shift,negative);
 }
 let bits:u32=bsCompactRound(acc,i32(minimum)-450);
 return vec2<u32>(bits,select(0u,1u,(bits&0x7f800000u)!=0x7f800000u));
}
fn bsBounded(p:vec4<f32>,u:f32,v:f32)->vec2<u32>{
 let positive:vec2<u32>=bsPositiveBounded(p,u,v);
 if(positive.y==1u){return positive;}
 return bsWindowed(p,u,v);
}
// END BOUNDED BILINEAR
fn bsBilinearUnbounded(p:vec4<f32>,u:f32,v:f32,wordLimit:u32,termCount:u32)->f32{
 var words:array<u32,19>;
 // Iterate the nine terms without copying a large inout struct per add.
 // Runtime program bounds (19 limbs, 9 terms) prevent driver loop explosion.
 for(var term=0u;term<termCount;term=term+1u){
  var color=p.x;if(term>=8u){color=p.w;}else if(term>=6u){color=p.z;}else if(term>=4u){color=p.y;}
  var b=u;if(term==0u){b=1.;}else if(term==2u||term==6u){b=v;}
  let c=select(1.,v,term==3u||term==5u||term==7u||term==8u);
  let aa=bsParts(color);let bb=bsParts(b);let cc=bsParts(c);if(aa.x==0u||bb.x==0u||cc.x==0u){continue;}
  let ab=bsMultiply(aa.x,bb.x);let low=bsMultiply(ab.x,cc.x);let high=bsMultiply(ab.y,cc.x);
  let mid=low.y+high.x;let product=vec3<u32>(low.x,mid,high.y+select(0u,1u,mid<low.y));
  let shift=aa.y+bb.y+cc.y-3u;let offset=shift%32u;let subtract=(aa.z!=0u)!=(term==1u||term==2u||term==5u||term==7u);
  for(var part=0u;part<6u;part=part+1u){
   var index=shift/32u+part/2u;var value=product[part/2u]<<offset;
   if((part&1u)!=0u){if(offset==0u){continue;}index=index+1u;value=product[part/2u]>>(32u-offset);}
   while(index<wordLimit&&value!=0u){let old=words[index];if(subtract){words[index]=old-value;value=select(0u,1u,old<value);}else{let next=old+value;words[index]=next;value=select(0u,1u,next<old);}index=index+1u;}
  }
 }
 let negative=(words[18]&0x80000000u)!=0u;
 if(negative){for(var i=0u;i<wordLimit;i=i+1u){words[i]=~words[i];}var carry=1u;var index=0u;while(index<wordLimit&&carry!=0u){let old=words[index];words[index]=old+carry;carry=select(0u,1u,words[index]<old);index=index+1u;}}
 var last=wordLimit;for(var i=0u;i<wordLimit;i=i+1u){if(words[i]!=0u){last=i;}}
 if(last==wordLimit){return 0.;}
 let top=last*32u+bsHigh(words[last]);let shift=max(select(0u,top-23u,top>=23u),298u);
 let index=shift/32u;let offset=shift%32u;var mantissa=words[index]>>offset;if(offset!=0u){mantissa=mantissa|(words[index+1u]<<(32u-offset));}
 let guard=shift-1u;let guardBit=(words[guard/32u]&(1u<<(guard%32u)))!=0u;
 var sticky=(words[guard/32u]&((1u<<(guard%32u))-1u))!=0u;for(var i=0u;i<guard/32u;i=i+1u){sticky=sticky||words[i]!=0u;}
 if(guardBit&&(sticky||(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 var exponent=select(0,i32(top)-320,top>=321u);if(mantissa>=0x1000000u){mantissa=mantissa>>1u;exponent=exponent+1;}if(exponent==0&&mantissa>=0x800000u){exponent=1;}
 return bitcast<f32>(select(0u,0x80000000u,negative)|(u32(exponent)<<23u)|(mantissa&0x7fffffu));
}
fn bsBilinearPrepared(p:vec4<f32>,u:f32,v:f32,wordLimit:u32,termCount:u32,hasWeights:bool,xExp:u32,yExp:u32,w00:vec2<u32>,w10:vec2<u32>,w01:vec2<u32>,w11:vec2<u32>)->f32{
 let raw=bitcast<vec4<u32>>(p);let pb=select(raw,vec4<u32>(0),(raw&vec4<u32>(0x7fffffffu))==vec4<u32>(0));
 let ub=bitcast<u32>(u)&0x7fffffffu;let vb=bitcast<u32>(v)&0x7fffffffu;
 if((raw.x&0x7fffffffu)>0x7f7fffffu){return p.x;}
 if((raw.y&0x7fffffffu)>0x7f7fffffu){return p.y;}
 if((raw.z&0x7fffffffu)>0x7f7fffffu){return p.z;}
 if((raw.w&0x7fffffffu)>0x7f7fffffu){return p.w;}
 if(ub>0x3f800000u||vb>0x3f800000u||(bitcast<u32>(u)>0x80000000u)||(bitcast<u32>(v)>0x80000000u)){return bitcast<f32>((ub&0x7fffffu)|0x7fc00000u);}
 if(all(pb==vec4<u32>(pb.x))){return bitcast<f32>(pb.x);}
 if(ub==0u&&vb==0u){return bitcast<f32>(pb.x);}if(ub==0x3f800000u&&vb==0u){return bitcast<f32>(pb.y);}
 if(ub==0u&&vb==0x3f800000u){return bitcast<f32>(pb.z);}if(ub==0x3f800000u&&vb==0x3f800000u){return bitcast<f32>(pb.w);}
 if(hasWeights){let positive:vec2<u32>=bsPositiveBoundedWeights(p,xExp,yExp,w00,w10,w01,w11);if(positive.y==1u){return bitcast<f32>(positive.x);}}
 if(wordLimit==19u&&termCount==9u){let windowed:vec2<u32>=bsWindowed(p,u,v);if(windowed.y==1u){return bitcast<f32>(windowed.x);}}
 return bsBilinearUnbounded(p,u,v,wordLimit,termCount);
}
fn bsBilinear(p:vec4<f32>,u:f32,v:f32,wordLimit:u32,termCount:u32)->f32{
 let raw=bitcast<vec4<u32>>(p);let pb=select(raw,vec4<u32>(0),(raw&vec4<u32>(0x7fffffffu))==vec4<u32>(0));
 let ub=bitcast<u32>(u)&0x7fffffffu;let vb=bitcast<u32>(v)&0x7fffffffu;
 if((raw.x&0x7fffffffu)>0x7f7fffffu){return p.x;}
 if((raw.y&0x7fffffffu)>0x7f7fffffu){return p.y;}
 if((raw.z&0x7fffffffu)>0x7f7fffffu){return p.z;}
 if((raw.w&0x7fffffffu)>0x7f7fffffu){return p.w;}
 if(ub>0x3f800000u||vb>0x3f800000u||(bitcast<u32>(u)>0x80000000u)||(bitcast<u32>(v)>0x80000000u)){return bitcast<f32>((ub&0x7fffffu)|0x7fc00000u);}
 if(all(pb==vec4<u32>(pb.x))){return bitcast<f32>(pb.x);}
 if(ub==0u&&vb==0u){return bitcast<f32>(pb.x);}if(ub==0x3f800000u&&vb==0u){return bitcast<f32>(pb.y);}
 if(ub==0u&&vb==0x3f800000u){return bitcast<f32>(pb.z);}if(ub==0x3f800000u&&vb==0x3f800000u){return bitcast<f32>(pb.w);}
 if(wordLimit==19u&&termCount==9u){let compact:vec2<u32>=bsBounded(p,u,v);if(compact.y==1u){return bitcast<f32>(compact.x);}}
 return bsBilinearUnbounded(p,u,v,wordLimit,termCount);
}
// Exact k=(0,0) branch shared by scalar sampling and bounded pixel-centre
// compositor passes. Last selects win, preserving first-nonfinite neighbour
// order a,b,c,d even when a later neighbour has zero interpolation weight.
fn bsCorner4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{
 let mask:vec4<u32>=vec4<u32>(0x7fffffffu);let limit:vec4<u32>=vec4<u32>(0x7f7fffffu);
 let aa:vec4<u32>=bitcast<vec4<u32>>(a);let bb:vec4<u32>=bitcast<vec4<u32>>(b);
 let cc:vec4<u32>=bitcast<vec4<u32>>(c);let dd:vec4<u32>=bitcast<vec4<u32>>(d);
 var result:vec4<u32>=select(aa,vec4<u32>(0),(aa&mask)==vec4<u32>(0));
 result=select(result,dd,(dd&mask)>limit);result=select(result,cc,(cc&mask)>limit);
 result=select(result,bb,(bb&mask)>limit);result=select(result,aa,(aa&mask)>limit);
 return bitcast<vec4<f32>>(result);
}
fn bsBilinear4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>,k:vec2<f32>,wordLimit:u32,termCount:u32)->vec4<f32>{
 if(all((bitcast<vec2<u32>>(k)&vec2<u32>(0x7fffffffu))==vec2<u32>(0))){return bsCorner4(a,b,c,d);}
 let fx:vec2<u32>=bsFraction(bitcast<u32>(k.x));let fy:vec2<u32>=bsFraction(bitcast<u32>(k.y));
 let hasWeights:bool=wordLimit==19u&&termCount==9u&&fx.y<=31u&&fy.y<=31u;
 var w00:vec2<u32>=vec2<u32>(0u);var w10:vec2<u32>=vec2<u32>(0u);
 var w01:vec2<u32>=vec2<u32>(0u);var w11:vec2<u32>=vec2<u32>(0u);
 if(hasWeights){
  let dx:u32=1u<<fx.y;let dy:u32=1u<<fy.y;
  w00=bsMultiply(dx-fx.x,dy-fy.x);w10=bsMultiply(fx.x,dy-fy.x);
  w01=bsMultiply(dx-fx.x,fy.x);w11=bsMultiply(fx.x,fy.x);
 }
 return vec4<f32>(
  bsBilinearPrepared(vec4<f32>(a.x,b.x,c.x,d.x),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11),
  bsBilinearPrepared(vec4<f32>(a.y,b.y,c.y,d.y),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11),
  bsBilinearPrepared(vec4<f32>(a.z,b.z,c.z,d.z),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11),
  bsBilinearPrepared(vec4<f32>(a.w,b.w,c.w,d.w),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11)
 );
}

// Compute only the requested color and alpha; no discarded RGB accumulators.
fn bsBilinearChannelAlpha(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>,k:vec2<f32>,channel:u32,wordLimit:u32,termCount:u32)->vec2<f32>{
 if(all((bitcast<vec2<u32>>(k)&vec2<u32>(0x7fffffffu))==vec2<u32>(0))){let value:vec4<f32>=bsCorner4(a,b,c,d);return vec2<f32>(value[channel],value.w);}
 let fx:vec2<u32>=bsFraction(bitcast<u32>(k.x));let fy:vec2<u32>=bsFraction(bitcast<u32>(k.y));
 let hasWeights:bool=wordLimit==19u&&termCount==9u&&fx.y<=31u&&fy.y<=31u;
 var w00:vec2<u32>=vec2<u32>(0u);var w10:vec2<u32>=vec2<u32>(0u);
 var w01:vec2<u32>=vec2<u32>(0u);var w11:vec2<u32>=vec2<u32>(0u);
 if(hasWeights){
  let dx:u32=1u<<fx.y;let dy:u32=1u<<fy.y;
  w00=bsMultiply(dx-fx.x,dy-fy.x);w10=bsMultiply(fx.x,dy-fy.x);
  w01=bsMultiply(dx-fx.x,fy.x);w11=bsMultiply(fx.x,fy.x);
 }
 return vec2<f32>(
  bsBilinearPrepared(vec4<f32>(a[channel],b[channel],c[channel],d[channel]),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11),
  bsBilinearPrepared(vec4<f32>(a.w,b.w,c.w,d.w),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11)
 );
}

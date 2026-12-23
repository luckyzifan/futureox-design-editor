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
// Assemble each admitted product (at most 86 bits) once and use a register-only
// 128-bit carry chain, preserving the former partial-word additions modulo 2^128.
fn bsCompactAdd(acc:vec4<u32>,product:vec3<u32>,shift:u32,negative:bool)->vec4<u32>{
 let offset:u32=shift&31u;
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
 let sum3:u32=acc.w+part3;let next3:u32=sum3+carry;
 return vec4<u32>(next0,next1,next2,next3);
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
 var acc:vec4<u32>=val;
 let negative:bool=(acc.w&0x80000000u)!=0u;
 if(negative){
  let n0:u32=~acc.x+1u;let c0:u32=select(0u,1u,n0==0u);
  let n1:u32=~acc.y+c0;let c1:u32=select(0u,1u,c0!=0u&&n1==0u);
  let n2:u32=~acc.z+c1;let c2:u32=select(0u,1u,c1!=0u&&n2==0u);
  acc=vec4<u32>(n0,n1,n2,~acc.w+c2);
 }
 var last:u32=4u;var topWord:u32=0u;
 if(acc.w!=0u){last=3u;topWord=acc.w;}else if(acc.z!=0u){last=2u;topWord=acc.z;}else if(acc.y!=0u){last=1u;topWord=acc.y;}else if(acc.x!=0u){last=0u;topWord=acc.x;}
 if(last==4u){return 0u;}
 let top:i32=i32(last*32u+bsHigh(topWord));let exponent:i32=top+quantum;
 let shift:i32=max(exponent-23,-149)-quantum;
 var mantissa:u32=0u;
 if(shift<=0){mantissa=acc.x<<u32(-shift);}
 else if(shift<128){
  let shiftU:u32=u32(shift);
  let index:u32=shiftU>>5u;let offset:u32=shiftU&31u;
  var loWord:u32=acc.w;var hiWord:u32=0u;
  if(index==0u){loWord=acc.x;hiWord=acc.y;}else if(index==1u){loWord=acc.y;hiWord=acc.z;}else if(index==2u){loWord=acc.z;hiWord=acc.w;}
  mantissa=loWord>>offset;
  if(offset!=0u){mantissa=mantissa|(hiWord<<(32u-offset));}
  let guard:u32=shiftU-1u;let gIndex:u32=guard>>5u;let bit:u32=guard&31u;
  var gWord:u32=acc.w;var lowSticky:bool=(acc.x|acc.y|acc.z)!=0u;
  if(gIndex==0u){gWord=acc.x;lowSticky=false;}else if(gIndex==1u){gWord=acc.y;lowSticky=acc.x!=0u;}else if(gIndex==2u){gWord=acc.z;lowSticky=(acc.x|acc.y)!=0u;}
  let guardBit:bool=(gWord&(1u<<bit))!=0u;
  let sticky:bool=((gWord&((1u<<bit)-1u))!=0u)||lowSticky;
  if(guardBit&&(sticky||(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 }
 var rawExponent:u32=0u;if(exponent>=-126){rawExponent=u32(exponent+127);}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;rawExponent=rawExponent+1u;}
 if(rawExponent==0u&&mantissa>=0x800000u){rawExponent=1u;}
 let sign:u32=select(0u,0x80000000u,negative);
 if(rawExponent>=255u){return sign|0x7f800000u;}
 return sign|(rawExponent<<23u)|(mantissa&0x7fffffu);
}
fn bsPositiveWeighted(p:vec4<f32>,x:vec2<u32>,y:vec2<u32>,w0:vec2<u32>,w1:vec2<u32>,w2:vec2<u32>,w3:vec2<u32>)->vec2<u32>{
 let raw:vec4<u32>=bitcast<vec4<u32>>(p);
 let e0:u32=(raw.x>>23u)&255u;let e1:u32=(raw.y>>23u)&255u;
 let e2:u32=(raw.z>>23u)&255u;let e3:u32=(raw.w>>23u)&255u;
 if(e0==255u||e1==255u||e2==255u||e3==255u){return vec2<u32>(0u,0u);}
 var minimum:u32=255u;var maximum:u32=0u;
 if((raw.x&0x7fffffffu)!=0u){let e:u32=max(e0,1u);minimum=min(minimum,e);maximum=max(maximum,e);}
 if((raw.y&0x7fffffffu)!=0u){let e:u32=max(e1,1u);minimum=min(minimum,e);maximum=max(maximum,e);}
 if((raw.z&0x7fffffffu)!=0u){let e:u32=max(e2,1u);minimum=min(minimum,e);maximum=max(maximum,e);}
 if((raw.w&0x7fffffffu)!=0u){let e:u32=max(e3,1u);minimum=min(minimum,e);maximum=max(maximum,e);}
 if(maximum==0u){return vec2<u32>(0u,1u);}
 if(maximum-minimum>48u||maximum-minimum+x.y+y.y>102u){return vec2<u32>(0u,0u);}
 var acc:vec4<u32>=vec4<u32>(0u);
 // Four diagnostic terms unrolled in original lane order, each skipped on
 // zero mantissa or zero weight before its product is accumulated.
 let m0:u32=(raw.x&0x7fffffu)|select(0u,0x800000u,e0!=0u);
 if(m0!=0u&&(w0.x|w0.y)!=0u){
  let low:vec2<u32>=bsMultiply(w0.x,m0);let high:vec2<u32>=bsMultiply(w0.y,m0);
  let middle:u32=low.y+high.x;let product:vec3<u32>=vec3<u32>(low.x,middle,high.y+select(0u,1u,middle<low.y));
  acc=bsCompactAdd(acc,product,max(e0,1u)-minimum,(raw.x>>31u)!=0u);
 }
 let m1:u32=(raw.y&0x7fffffu)|select(0u,0x800000u,e1!=0u);
 if(m1!=0u&&(w1.x|w1.y)!=0u){
  let low:vec2<u32>=bsMultiply(w1.x,m1);let high:vec2<u32>=bsMultiply(w1.y,m1);
  let middle:u32=low.y+high.x;let product:vec3<u32>=vec3<u32>(low.x,middle,high.y+select(0u,1u,middle<low.y));
  acc=bsCompactAdd(acc,product,max(e1,1u)-minimum,(raw.y>>31u)!=0u);
 }
 let m2:u32=(raw.z&0x7fffffu)|select(0u,0x800000u,e2!=0u);
 if(m2!=0u&&(w2.x|w2.y)!=0u){
  let low:vec2<u32>=bsMultiply(w2.x,m2);let high:vec2<u32>=bsMultiply(w2.y,m2);
  let middle:u32=low.y+high.x;let product:vec3<u32>=vec3<u32>(low.x,middle,high.y+select(0u,1u,middle<low.y));
  acc=bsCompactAdd(acc,product,max(e2,1u)-minimum,(raw.z>>31u)!=0u);
 }
 let m3:u32=(raw.w&0x7fffffu)|select(0u,0x800000u,e3!=0u);
 if(m3!=0u&&(w3.x|w3.y)!=0u){
  let low:vec2<u32>=bsMultiply(w3.x,m3);let high:vec2<u32>=bsMultiply(w3.y,m3);
  let middle:u32=low.y+high.x;let product:vec3<u32>=vec3<u32>(low.x,middle,high.y+select(0u,1u,middle<low.y));
  acc=bsCompactAdd(acc,product,max(e3,1u)-minimum,(raw.w>>31u)!=0u);
 }
 let bits:u32=bsCompactRound(acc,i32(minimum)-150-i32(x.y)-i32(y.y));
 return vec2<u32>(bits,select(0u,1u,(bits&0x7f800000u)!=0x7f800000u));
}
fn bsPositiveBounded(p:vec4<f32>,u:f32,v:f32)->vec2<u32>{
 let x:vec2<u32>=bsFraction(bitcast<u32>(u));let y:vec2<u32>=bsFraction(bitcast<u32>(v));
 if(x.y>31u||y.y>31u){return vec2<u32>(0u,0u);}
 let dx:u32=(1u<<x.y)-x.x;let dy:u32=(1u<<y.y)-y.x;
 let w0:vec2<u32>=bsMultiply(dx,dy);let w1:vec2<u32>=bsMultiply(x.x,dy);
 let w2:vec2<u32>=bsMultiply(dx,y.x);let w3:vec2<u32>=bsMultiply(x.x,y.x);
 return bsPositiveWeighted(p,x,y,w0,w1,w2,w3);
}
// Secondary exact path for fine dyadic fractions. Retain the original nine
// monomials and their signs/order, but shift their common quantum to the
// smallest effective exponent sum. Each mantissa product is <2^72; when
// exponent-sum span<=50, the sum of all nine absolute terms is <2^126.
// This bounds every intermediate signed 128-bit accumulation, even when
// the final value nearly cancels. No terms or residual bits are discarded.
fn bsWindowTerm(acc:vec4<u32>,aa:vec3<u32>,bb:vec3<u32>,cc:vec3<u32>,shift:u32,negative:bool)->vec4<u32>{
 let ab:vec2<u32>=bsMultiply(aa.x,bb.x);
 let low:vec2<u32>=bsMultiply(ab.x,cc.x);
 let high:vec2<u32>=bsMultiply(ab.y,cc.x);
 let middle:u32=low.y+high.x;
 let product:vec3<u32>=vec3<u32>(low.x,middle,high.y+select(0u,1u,middle<low.y));
 return bsCompactAdd(acc,product,shift,negative);
}
fn bsWindowed(p:vec4<f32>,u:f32,v:f32)->vec2<u32>{
 let ub:u32=bitcast<u32>(u);let vb:u32=bitcast<u32>(v);
 if((ub&0x7fffffffu)>0x3f800000u||(vb&0x7fffffffu)>0x3f800000u||ub>0x80000000u||vb>0x80000000u){return vec2<u32>(0u,0u);}
 let raw:vec4<u32>=bitcast<vec4<u32>>(p);
 if(((raw.x>>23u)&255u)==255u||((raw.y>>23u)&255u)==255u||((raw.z>>23u)&255u)==255u||((raw.w>>23u)&255u)==255u){return vec2<u32>(0u,0u);}
 let one:vec3<u32>=vec3<u32>(0x800000u,127u,0u);
 let pu:vec3<u32>=bsParts(u);let pv:vec3<u32>=bsParts(v);
 let p0:vec3<u32>=bsParts(p.x);let p1:vec3<u32>=bsParts(p.y);
 let p2:vec3<u32>=bsParts(p.z);let p3:vec3<u32>=bsParts(p.w);
 let nu:bool=pu.x!=0u;let nv:bool=pv.x!=0u;
 let n0:bool=p0.x!=0u;let n1:bool=p1.x!=0u;let n2:bool=p2.x!=0u;let n3:bool=p3.x!=0u;
 let t0:bool=n0;let t1:bool=n0&&nu;let t2:bool=n0&&nv;let t3:bool=n0&&nu&&nv;
 let t4:bool=n1&&nu;let t5:bool=n1&&nu&&nv;let t6:bool=n2&&nv;let t7:bool=n2&&nu&&nv;let t8:bool=n3&&nu&&nv;
 let x0:u32=p0.y+one.y+one.y;let x1:u32=p0.y+pu.y+one.y;let x2:u32=p0.y+pv.y+one.y;
 let x3:u32=p0.y+pu.y+pv.y;let x4:u32=p1.y+pu.y+one.y;let x5:u32=p1.y+pu.y+pv.y;
 let x6:u32=p2.y+pv.y+one.y;let x7:u32=p2.y+pu.y+pv.y;let x8:u32=p3.y+pu.y+pv.y;
 let minimum:u32=min(min(min(select(1024u,x0,t0),select(1024u,x1,t1)),min(select(1024u,x2,t2),select(1024u,x3,t3))),
  min(min(select(1024u,x4,t4),select(1024u,x5,t5)),min(select(1024u,x6,t6),min(select(1024u,x7,t7),select(1024u,x8,t8)))));
 let maximum:u32=max(max(max(select(0u,x0,t0),select(0u,x1,t1)),max(select(0u,x2,t2),select(0u,x3,t3))),
  max(max(select(0u,x4,t4),select(0u,x5,t5)),max(select(0u,x6,t6),max(select(0u,x7,t7),select(0u,x8,t8)))));
 if(maximum==0u){return vec2<u32>(0u,1u);}
 if(maximum-minimum>50u){return vec2<u32>(0u,0u);}
 var acc:vec4<u32>=vec4<u32>(0u);
 if(t0){acc=bsWindowTerm(acc,p0,one,one,x0-minimum,p0.z!=0u);}
 if(t1){acc=bsWindowTerm(acc,p0,pu,one,x1-minimum,p0.z==0u);}
 if(t2){acc=bsWindowTerm(acc,p0,pv,one,x2-minimum,p0.z==0u);}
 if(t3){acc=bsWindowTerm(acc,p0,pu,pv,x3-minimum,p0.z!=0u);}
 if(t4){acc=bsWindowTerm(acc,p1,pu,one,x4-minimum,p1.z!=0u);}
 if(t5){acc=bsWindowTerm(acc,p1,pu,pv,x5-minimum,p1.z==0u);}
 if(t6){acc=bsWindowTerm(acc,p2,pv,one,x6-minimum,p2.z!=0u);}
 if(t7){acc=bsWindowTerm(acc,p2,pu,pv,x7-minimum,p2.z==0u);}
 if(t8){acc=bsWindowTerm(acc,p3,pu,pv,x8-minimum,p3.z!=0u);}
 let bits:u32=bsCompactRound(acc,i32(minimum)-450);
 return vec2<u32>(bits,select(0u,1u,(bits&0x7f800000u)!=0x7f800000u));
}
fn bsBounded(p:vec4<f32>,u:f32,v:f32)->vec2<u32>{
 let positive:vec2<u32>=bsPositiveBounded(p,u,v);
 if(positive.y==1u){return positive;}
 return bsWindowed(p,u,v);
}
// END BOUNDED BILINEAR
fn bsBilinearWide(p:vec4<f32>,u:f32,v:f32,wordLimit:u32,termCount:u32)->f32{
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
  let shift=aa.y+bb.y+cc.y-3u;let offset=shift&31u;let subtract=(aa.z!=0u)!=(term==1u||term==2u||term==5u||term==7u);
  for(var part=0u;part<6u;part=part+1u){
   let half:u32=part>>1u;var index=(shift>>5u)+half;var value=product[half]<<offset;
   if((part&1u)!=0u){if(offset==0u){continue;}index=index+1u;value=product[half]>>(32u-offset);}
   while(index<wordLimit&&value!=0u){let old=words[index];if(subtract){words[index]=old-value;value=select(0u,1u,old<value);}else{let next=old+value;words[index]=next;value=select(0u,1u,next<old);}index=index+1u;}
  }
 }
 let negative=(words[18]&0x80000000u)!=0u;
 if(negative){for(var i=0u;i<wordLimit;i=i+1u){words[i]=~words[i];}var carry=1u;var index=0u;while(index<wordLimit&&carry!=0u){let old=words[index];words[index]=old+carry;carry=select(0u,1u,words[index]<old);index=index+1u;}}
 var last=wordLimit;for(var i=0u;i<wordLimit;i=i+1u){if(words[i]!=0u){last=i;}}
 if(last==wordLimit){return 0.;}
 let top=last*32u+bsHigh(words[last]);let shift=max(select(0u,top-23u,top>=23u),298u);
 let index=shift>>5u;let offset=shift&31u;var mantissa=words[index]>>offset;if(offset!=0u){mantissa=mantissa|(words[index+1u]<<(32u-offset));}
 let guard=shift-1u;let guardWord=guard>>5u;let guardBitIndex=guard&31u;let guardBit=(words[guardWord]&(1u<<guardBitIndex))!=0u;
 var sticky=(words[guardWord]&((1u<<guardBitIndex)-1u))!=0u;for(var i=0u;i<guardWord;i=i+1u){sticky=sticky||words[i]!=0u;}
 if(guardBit&&(sticky||(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 var exponent=select(0,i32(top)-320,top>=321u);if(mantissa>=0x1000000u){mantissa=mantissa>>1u;exponent=exponent+1;}if(exponent==0&&mantissa>=0x800000u){exponent=1;}
 return bitcast<f32>(select(0u,0x80000000u,negative)|(u32(exponent)<<23u)|(mantissa&0x7fffffu));
}
fn bsBilinearWithWeights(p:vec4<f32>,u:f32,v:f32,x:vec2<u32>,y:vec2<u32>,w0:vec2<u32>,w1:vec2<u32>,w2:vec2<u32>,w3:vec2<u32>,hasWeights:bool,wordLimit:u32,termCount:u32)->f32{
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
 if(wordLimit==19u&&termCount==9u){
  if(hasWeights){
   let pos=bsPositiveWeighted(p,x,y,w0,w1,w2,w3);
   if(pos.y==1u){return bitcast<f32>(pos.x);}
  }
  let win=bsWindowed(p,u,v);
  if(win.y==1u){return bitcast<f32>(win.x);}
 }
 return bsBilinearWide(p,u,v,wordLimit,termCount);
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
 return bsBilinearWide(p,u,v,wordLimit,termCount);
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
 let ku:u32=bitcast<u32>(k.x);let kv:u32=bitcast<u32>(k.y);
 let ra=bitcast<vec4<u32>>(a);
 if((ku&0x7fffffffu)<=0x3f800000u&&(kv&0x7fffffffu)<=0x3f800000u&&ku<=0x80000000u&&kv<=0x80000000u&&
    all(bitcast<vec4<u32>>(b)==ra)&&all(bitcast<vec4<u32>>(c)==ra)&&all(bitcast<vec4<u32>>(d)==ra)){
  return bitcast<vec4<f32>>(select(ra,vec4<u32>(0),(ra&vec4<u32>(0x7fffffffu))==vec4<u32>(0)));
 }
 let x:vec2<u32>=bsFraction(bitcast<u32>(k.x));let y:vec2<u32>=bsFraction(bitcast<u32>(k.y));
 let hasWeights:bool=wordLimit==19u&&termCount==9u&&x.y<=31u&&y.y<=31u;
 var w0:vec2<u32>=vec2<u32>(0u);var w1:vec2<u32>=vec2<u32>(0u);
 var w2:vec2<u32>=vec2<u32>(0u);var w3:vec2<u32>=vec2<u32>(0u);
 if(hasWeights){
  let dx:u32=(1u<<x.y)-x.x;let dy:u32=(1u<<y.y)-y.x;
  w0=bsMultiply(dx,dy);w1=bsMultiply(x.x,dy);w2=bsMultiply(dx,y.x);w3=bsMultiply(x.x,y.x);
 }
 return vec4<f32>(
  bsBilinearWithWeights(vec4<f32>(a.x,b.x,c.x,d.x),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),
  bsBilinearWithWeights(vec4<f32>(a.y,b.y,c.y,d.y),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),
  bsBilinearWithWeights(vec4<f32>(a.z,b.z,c.z,d.z),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),
  bsBilinearWithWeights(vec4<f32>(a.w,b.w,c.w,d.w),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount)
 );
}

// Compute only the requested color and alpha; no discarded RGB accumulators.
// Both channels share one dyadic decomposition and weight table.
fn bsBilinearChannelAlpha(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>,k:vec2<f32>,channel:u32,wordLimit:u32,termCount:u32)->vec2<f32>{
 if(all((bitcast<vec2<u32>>(k)&vec2<u32>(0x7fffffffu))==vec2<u32>(0))){let value:vec4<f32>=bsCorner4(a,b,c,d);return vec2<f32>(value[channel],value.w);}
 let x:vec2<u32>=bsFraction(bitcast<u32>(k.x));let y:vec2<u32>=bsFraction(bitcast<u32>(k.y));
 let hasWeights:bool=wordLimit==19u&&termCount==9u&&x.y<=31u&&y.y<=31u;
 var w0:vec2<u32>=vec2<u32>(0u);var w1:vec2<u32>=vec2<u32>(0u);
 var w2:vec2<u32>=vec2<u32>(0u);var w3:vec2<u32>=vec2<u32>(0u);
 if(hasWeights){
  let dx:u32=(1u<<x.y)-x.x;let dy:u32=(1u<<y.y)-y.x;
  w0=bsMultiply(dx,dy);w1=bsMultiply(x.x,dy);w2=bsMultiply(dx,y.x);w3=bsMultiply(x.x,y.x);
 }
 return vec2<f32>(
  bsBilinearWithWeights(vec4<f32>(a[channel],b[channel],c[channel],d[channel]),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),
  bsBilinearWithWeights(vec4<f32>(a.w,b.w,c.w,d.w),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount)
 );
}

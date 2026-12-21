// Exact bilinear: Q447, 19 limbs, 9 dyadic terms, one RNE.
uint bsHigh(uint v){uint n=0u;if(v>=65536u){v>>=16u;n+=16u;}if(v>=256u){v>>=8u;n+=8u;}if(v>=16u){v>>=4u;n+=4u;}if(v>=4u){v>>=2u;n+=2u;}if(v>=2u)n++;return n;}
uvec2 bsMultiply(uint a,uint b){uint a0=a&65535u,a1=a>>16u,b0=b&65535u,b1=b>>16u,p0=a0*b0,p1=a1*b0,p2=a0*b1,carry=(p0>>16u)+(p1&65535u)+(p2&65535u);return uvec2((p0&65535u)|(carry<<16u),a1*b1+(p1>>16u)+(p2>>16u)+(carry>>16u));}
uvec3 bsParts(float value){uint bits=floatBitsToUint(value),exponent=(bits>>23u)&255u;return uvec3((bits&0x7fffffu)|(exponent!=0u?0x800000u:0u),max(exponent,1u),bits>>31u);}
// BEGIN GENERATED BOUNDED BILINEAR
uint sbSelect(uint a,uint b,bool s){return s?b:a;}
int sbSelect(int a,int b,bool s){return s?b:a;}
float sbSelect(float a,float b,bool s){return s?b:a;}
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
uvec4 bsCompactAdd(uvec4 acc,uvec3 product,uint shift,bool negative){
 uint offset=shift&31u;
 uvec4 words=uvec4(product.x<<offset,product.y<<offset,product.z<<offset,0u);
 if(offset!=0u){words=words|uvec4(0u,product.x>>(32u-offset),product.y>>(32u-offset),product.z>>(32u-offset));}
 if(shift>=32u){words=uvec4(0u,words.xyz);}
 uint carry=sbSelect(0u,1u,negative);
 uint part0=words.x;if(negative){part0=~part0;}
 uint sum0=acc.x+part0;uint next0=sum0+carry;
 carry=sbSelect(0u,1u,sum0<acc.x||next0<sum0);
 uint part1=words.y;if(negative){part1=~part1;}
 uint sum1=acc.y+part1;uint next1=sum1+carry;
 carry=sbSelect(0u,1u,sum1<acc.y||next1<sum1);
 uint part2=words.z;if(negative){part2=~part2;}
 uint sum2=acc.z+part2;uint next2=sum2+carry;
 carry=sbSelect(0u,1u,sum2<acc.z||next2<sum2);
 uint part3=words.w;if(negative){part3=~part3;}
 uint sum3=acc.w+part3;uint next3=sum3+carry;
 return uvec4(next0,next1,next2,next3);
}
uvec2 bsFraction(uint bits){
 uint raw=bits&0x7fffffffu;
 if(raw==0u){return uvec2(0u,0u);}
 if(raw>0x3f800000u||bits>0x80000000u){return uvec2(0u,255u);}
 uint exponent=(raw>>23u)&255u;
 uint numerator=(raw&0x7fffffu)|sbSelect(0u,0x800000u,exponent!=0u);
 uint denominator=150u-max(exponent,1u);
 // Isolate the low bit of the nonzero mantissa. Its index counts all
 // cancellable powers of two, also on the generated GLSL ES 3.00 path.
 uint shift=min(bsHigh(numerator&(0u-numerator)),denominator);
 return uvec2(numerator>>shift,denominator-shift);
}
uint bsCompactRound(uvec4 val,int quantum){
 uvec4 acc=val;
 bool negative=(acc.w&0x80000000u)!=0u;
 if(negative){
  uint n0=~acc.x+1u;uint c0=sbSelect(0u,1u,n0==0u);
  uint n1=~acc.y+c0;uint c1=sbSelect(0u,1u,c0!=0u&&n1==0u);
  uint n2=~acc.z+c1;uint c2=sbSelect(0u,1u,c1!=0u&&n2==0u);
  acc=uvec4(n0,n1,n2,~acc.w+c2);
 }
 uint last=4u;uint topWord=0u;
 if(acc.w!=0u){last=3u;topWord=acc.w;}else if(acc.z!=0u){last=2u;topWord=acc.z;}else if(acc.y!=0u){last=1u;topWord=acc.y;}else if(acc.x!=0u){last=0u;topWord=acc.x;}
 if(last==4u){return 0u;}
 int top=int(last*32u+bsHigh(topWord));int exponent=top+quantum;
 int shift=max(exponent-23,-149)-quantum;
 uint mantissa=0u;
 if(shift<=0){mantissa=acc.x<<uint(-shift);}
 else if(shift<128){
  uint shiftU=uint(shift);
  uint index=shiftU>>5u;uint offset=shiftU&31u;
  uint loWord=acc.w;uint hiWord=0u;
  if(index==0u){loWord=acc.x;hiWord=acc.y;}else if(index==1u){loWord=acc.y;hiWord=acc.z;}else if(index==2u){loWord=acc.z;hiWord=acc.w;}
  mantissa=loWord>>offset;
  if(offset!=0u){mantissa=mantissa|(hiWord<<(32u-offset));}
  uint guard=shiftU-1u;uint gIndex=guard>>5u;uint bit=guard&31u;
  uint gWord=acc.w;bool lowSticky=(acc.x|acc.y|acc.z)!=0u;
  if(gIndex==0u){gWord=acc.x;lowSticky=false;}else if(gIndex==1u){gWord=acc.y;lowSticky=acc.x!=0u;}else if(gIndex==2u){gWord=acc.z;lowSticky=(acc.x|acc.y)!=0u;}
  bool guardBit=(gWord&(1u<<bit))!=0u;
  bool sticky=((gWord&((1u<<bit)-1u))!=0u)||lowSticky;
  if(guardBit&&(sticky||(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 }
 uint rawExponent=0u;if(exponent>=-126){rawExponent=uint(exponent+127);}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;rawExponent=rawExponent+1u;}
 if(rawExponent==0u&&mantissa>=0x800000u){rawExponent=1u;}
 uint sign=sbSelect(0u,0x80000000u,negative);
 if(rawExponent>=255u){return sign|0x7f800000u;}
 return sign|(rawExponent<<23u)|(mantissa&0x7fffffu);
}
uvec2 bsPositiveWeighted(vec4 p,uvec2 x,uvec2 y,uvec2 w0,uvec2 w1,uvec2 w2,uvec2 w3){
 uvec4 raw=floatBitsToUint(p);
 uint e0=(raw.x>>23u)&255u;uint e1=(raw.y>>23u)&255u;
 uint e2=(raw.z>>23u)&255u;uint e3=(raw.w>>23u)&255u;
 if(e0==255u||e1==255u||e2==255u||e3==255u){return uvec2(0u,0u);}
 uint minimum=255u;uint maximum=0u;
 if((raw.x&0x7fffffffu)!=0u){uint e=max(e0,1u);minimum=min(minimum,e);maximum=max(maximum,e);}
 if((raw.y&0x7fffffffu)!=0u){uint e=max(e1,1u);minimum=min(minimum,e);maximum=max(maximum,e);}
 if((raw.z&0x7fffffffu)!=0u){uint e=max(e2,1u);minimum=min(minimum,e);maximum=max(maximum,e);}
 if((raw.w&0x7fffffffu)!=0u){uint e=max(e3,1u);minimum=min(minimum,e);maximum=max(maximum,e);}
 if(maximum==0u){return uvec2(0u,1u);}
 if(maximum-minimum>48u||maximum-minimum+x.y+y.y>102u){return uvec2(0u,0u);}
 uvec4 acc=uvec4(0u);
 // Four diagnostic terms unrolled in original lane order, each skipped on
 // zero mantissa or zero weight before its product is accumulated.
 uint m0=(raw.x&0x7fffffu)|sbSelect(0u,0x800000u,e0!=0u);
 if(m0!=0u&&(w0.x|w0.y)!=0u){
  uvec2 low=bsMultiply(w0.x,m0);uvec2 high=bsMultiply(w0.y,m0);
  uint middle=low.y+high.x;uvec3 product=uvec3(low.x,middle,high.y+sbSelect(0u,1u,middle<low.y));
  acc=bsCompactAdd(acc,product,max(e0,1u)-minimum,(raw.x>>31u)!=0u);
 }
 uint m1=(raw.y&0x7fffffu)|sbSelect(0u,0x800000u,e1!=0u);
 if(m1!=0u&&(w1.x|w1.y)!=0u){
  uvec2 low=bsMultiply(w1.x,m1);uvec2 high=bsMultiply(w1.y,m1);
  uint middle=low.y+high.x;uvec3 product=uvec3(low.x,middle,high.y+sbSelect(0u,1u,middle<low.y));
  acc=bsCompactAdd(acc,product,max(e1,1u)-minimum,(raw.y>>31u)!=0u);
 }
 uint m2=(raw.z&0x7fffffu)|sbSelect(0u,0x800000u,e2!=0u);
 if(m2!=0u&&(w2.x|w2.y)!=0u){
  uvec2 low=bsMultiply(w2.x,m2);uvec2 high=bsMultiply(w2.y,m2);
  uint middle=low.y+high.x;uvec3 product=uvec3(low.x,middle,high.y+sbSelect(0u,1u,middle<low.y));
  acc=bsCompactAdd(acc,product,max(e2,1u)-minimum,(raw.z>>31u)!=0u);
 }
 uint m3=(raw.w&0x7fffffu)|sbSelect(0u,0x800000u,e3!=0u);
 if(m3!=0u&&(w3.x|w3.y)!=0u){
  uvec2 low=bsMultiply(w3.x,m3);uvec2 high=bsMultiply(w3.y,m3);
  uint middle=low.y+high.x;uvec3 product=uvec3(low.x,middle,high.y+sbSelect(0u,1u,middle<low.y));
  acc=bsCompactAdd(acc,product,max(e3,1u)-minimum,(raw.w>>31u)!=0u);
 }
 uint bits=bsCompactRound(acc,int(minimum)-150-int(x.y)-int(y.y));
 return uvec2(bits,sbSelect(0u,1u,(bits&0x7f800000u)!=0x7f800000u));
}
uvec2 bsPositiveBounded(vec4 p,float u,float v){
 uvec2 x=bsFraction(floatBitsToUint(u));uvec2 y=bsFraction(floatBitsToUint(v));
 if(x.y>31u||y.y>31u){return uvec2(0u,0u);}
 uint dx=(1u<<x.y)-x.x;uint dy=(1u<<y.y)-y.x;
 uvec2 w0=bsMultiply(dx,dy);uvec2 w1=bsMultiply(x.x,dy);
 uvec2 w2=bsMultiply(dx,y.x);uvec2 w3=bsMultiply(x.x,y.x);
 return bsPositiveWeighted(p,x,y,w0,w1,w2,w3);
}
// Secondary exact path for fine dyadic fractions. Retain the original nine
// monomials and their signs/order, but shift their common quantum to the
// smallest effective exponent sum. Each mantissa product is <2^72; when
// exponent-sum span<=50, the sum of all nine absolute terms is <2^126.
// This bounds every intermediate signed 128-bit accumulation, even when
// the final value nearly cancels. No terms or residual bits are discarded.
uvec4 bsWindowTerm(uvec4 acc,uvec3 aa,uvec3 bb,uvec3 cc,uint shift,bool negative){
 uvec2 ab=bsMultiply(aa.x,bb.x);
 uvec2 low=bsMultiply(ab.x,cc.x);
 uvec2 high=bsMultiply(ab.y,cc.x);
 uint middle=low.y+high.x;
 uvec3 product=uvec3(low.x,middle,high.y+sbSelect(0u,1u,middle<low.y));
 return bsCompactAdd(acc,product,shift,negative);
}
uvec2 bsWindowed(vec4 p,float u,float v){
 uint ub=floatBitsToUint(u);uint vb=floatBitsToUint(v);
 if((ub&0x7fffffffu)>0x3f800000u||(vb&0x7fffffffu)>0x3f800000u||ub>0x80000000u||vb>0x80000000u){return uvec2(0u,0u);}
 uvec4 raw=floatBitsToUint(p);
 if(((raw.x>>23u)&255u)==255u||((raw.y>>23u)&255u)==255u||((raw.z>>23u)&255u)==255u||((raw.w>>23u)&255u)==255u){return uvec2(0u,0u);}
 uvec3 one=uvec3(0x800000u,127u,0u);
 uvec3 pu=bsParts(u);uvec3 pv=bsParts(v);
 uvec3 p0=bsParts(p.x);uvec3 p1=bsParts(p.y);
 uvec3 p2=bsParts(p.z);uvec3 p3=bsParts(p.w);
 bool nu=pu.x!=0u;bool nv=pv.x!=0u;
 bool n0=p0.x!=0u;bool n1=p1.x!=0u;bool n2=p2.x!=0u;bool n3=p3.x!=0u;
 bool t0=n0;bool t1=n0&&nu;bool t2=n0&&nv;bool t3=n0&&nu&&nv;
 bool t4=n1&&nu;bool t5=n1&&nu&&nv;bool t6=n2&&nv;bool t7=n2&&nu&&nv;bool t8=n3&&nu&&nv;
 uint x0=p0.y+one.y+one.y;uint x1=p0.y+pu.y+one.y;uint x2=p0.y+pv.y+one.y;
 uint x3=p0.y+pu.y+pv.y;uint x4=p1.y+pu.y+one.y;uint x5=p1.y+pu.y+pv.y;
 uint x6=p2.y+pv.y+one.y;uint x7=p2.y+pu.y+pv.y;uint x8=p3.y+pu.y+pv.y;
 uint minimum=min(min(min(sbSelect(1024u,x0,t0),sbSelect(1024u,x1,t1)),min(sbSelect(1024u,x2,t2),sbSelect(1024u,x3,t3))),
  min(min(sbSelect(1024u,x4,t4),sbSelect(1024u,x5,t5)),min(sbSelect(1024u,x6,t6),min(sbSelect(1024u,x7,t7),sbSelect(1024u,x8,t8)))));
 uint maximum=max(max(max(sbSelect(0u,x0,t0),sbSelect(0u,x1,t1)),max(sbSelect(0u,x2,t2),sbSelect(0u,x3,t3))),
  max(max(sbSelect(0u,x4,t4),sbSelect(0u,x5,t5)),max(sbSelect(0u,x6,t6),max(sbSelect(0u,x7,t7),sbSelect(0u,x8,t8)))));
 if(maximum==0u){return uvec2(0u,1u);}
 if(maximum-minimum>50u){return uvec2(0u,0u);}
 uvec4 acc=uvec4(0u);
 if(t0){acc=bsWindowTerm(acc,p0,one,one,x0-minimum,p0.z!=0u);}
 if(t1){acc=bsWindowTerm(acc,p0,pu,one,x1-minimum,p0.z==0u);}
 if(t2){acc=bsWindowTerm(acc,p0,pv,one,x2-minimum,p0.z==0u);}
 if(t3){acc=bsWindowTerm(acc,p0,pu,pv,x3-minimum,p0.z!=0u);}
 if(t4){acc=bsWindowTerm(acc,p1,pu,one,x4-minimum,p1.z!=0u);}
 if(t5){acc=bsWindowTerm(acc,p1,pu,pv,x5-minimum,p1.z==0u);}
 if(t6){acc=bsWindowTerm(acc,p2,pv,one,x6-minimum,p2.z!=0u);}
 if(t7){acc=bsWindowTerm(acc,p2,pu,pv,x7-minimum,p2.z==0u);}
 if(t8){acc=bsWindowTerm(acc,p3,pu,pv,x8-minimum,p3.z!=0u);}
 uint bits=bsCompactRound(acc,int(minimum)-450);
 return uvec2(bits,sbSelect(0u,1u,(bits&0x7f800000u)!=0x7f800000u));
}
uvec2 bsBounded(vec4 p,float u,float v){
 uvec2 positive=bsPositiveBounded(p,u,v);
 if(positive.y==1u){return positive;}
 return bsWindowed(p,u,v);
}
// END GENERATED BOUNDED BILINEAR
float bsBilinearWide(vec4 p,float u,float v,uint wordLimit,uint termCount){
 uint words[19];for(uint i=0u;i<wordLimit;i++)words[i]=0u;
 for(uint term=0u;term<termCount;term++){
  float color=term>=8u?p.w:term>=6u?p.z:term>=4u?p.y:p.x;
  float b=term==0u?1.:(term==2u||term==6u)?v:u,c=(term==3u||term==5u||term==7u||term==8u)?v:1.;
  uvec3 aa=bsParts(color),bb=bsParts(b),cc=bsParts(c);if(aa.x==0u||bb.x==0u||cc.x==0u)continue;
  uvec2 ab=bsMultiply(aa.x,bb.x),low=bsMultiply(ab.x,cc.x),high=bsMultiply(ab.y,cc.x);
  uint mid=low.y+high.x;uvec3 product=uvec3(low.x,mid,high.y+uint(mid<low.y));
  uint shift=aa.y+bb.y+cc.y-3u,offset=shift%32u;bool subtract=(aa.z!=0u)!=(term==1u||term==2u||term==5u||term==7u);
  for(uint part=0u;part<6u;part++){
   uint index=shift/32u+part/2u,value=product[part/2u]<<offset;
   if((part&1u)!=0u){if(offset==0u)continue;index++;value=product[part/2u]>>(32u-offset);}
   while(index<wordLimit&&value!=0u){uint old=words[index];if(subtract){words[index]=old-value;value=uint(old<value);}else{uint next=old+value;words[index]=next;value=uint(next<old);}index++;}
  }
 }
 bool negative=(words[18]&0x80000000u)!=0u;
 if(negative){for(uint i=0u;i<wordLimit;i++)words[i]=~words[i];uint carry=1u,index=0u;while(index<wordLimit&&carry!=0u){uint old=words[index];words[index]=old+carry;carry=uint(words[index]<old);index++;}}
 uint last=wordLimit;for(uint i=0u;i<wordLimit;i++)if(words[i]!=0u)last=i;
 if(last==wordLimit)return 0.;uint top=last*32u+bsHigh(words[last]),shift=max(top>=23u?top-23u:0u,298u);
 uint index=shift/32u,offset=shift%32u,mantissa=words[index]>>offset;if(offset!=0u)mantissa|=words[index+1u]<<(32u-offset);
 uint guard=shift-1u;bool guardBit=(words[guard/32u]&(1u<<(guard%32u)))!=0u,sticky=(words[guard/32u]&((1u<<(guard%32u))-1u))!=0u;
 for(uint i=0u;i<guard/32u;i++)sticky=sticky||words[i]!=0u;
 if(guardBit&&(sticky||(mantissa&1u)!=0u))mantissa++;
 int exponent=top>=321u?int(top)-320:0;if(mantissa>=0x1000000u){mantissa>>=1u;exponent++;}if(exponent==0&&mantissa>=0x800000u)exponent=1;
 return uintBitsToFloat((negative?0x80000000u:0u)|(uint(exponent)<<23u)|(mantissa&0x7fffffu));
}
float bsBilinearWithWeights(vec4 p,float u,float v,uvec2 x,uvec2 y,uvec2 w0,uvec2 w1,uvec2 w2,uvec2 w3,bool hasWeights,uint wordLimit,uint termCount){
 uvec4 raw=floatBitsToUint(p),pb=raw;
 for(uint i=0u;i<4u;i++){if((raw[i]&0x7fffffffu)==0u)pb[i]=0u;}
 uint ub=floatBitsToUint(u)&0x7fffffffu,vb=floatBitsToUint(v)&0x7fffffffu;
 for(uint i=0u;i<4u;i++){if((raw[i]&0x7fffffffu)>0x7f7fffffu){return p[i];}}
 if(ub>0x3f800000u||vb>0x3f800000u||floatBitsToUint(u)>0x80000000u||floatBitsToUint(v)>0x80000000u){return uintBitsToFloat((ub&0x7fffffu)|0x7fc00000u);}
 if(all(equal(pb,uvec4(pb.x)))){return uintBitsToFloat(pb.x);}
 if(ub==0u&&vb==0u){return uintBitsToFloat(pb.x);}if(ub==0x3f800000u&&vb==0u){return uintBitsToFloat(pb.y);}
 if(ub==0u&&vb==0x3f800000u){return uintBitsToFloat(pb.z);}if(ub==0x3f800000u&&vb==0x3f800000u){return uintBitsToFloat(pb.w);}
 if(wordLimit==19u&&termCount==9u){
  if(hasWeights){uvec2 pos=bsPositiveWeighted(p,x,y,w0,w1,w2,w3);if(pos.y==1u){return uintBitsToFloat(pos.x);}}
  uvec2 win=bsWindowed(p,u,v);if(win.y==1u){return uintBitsToFloat(win.x);}
 }
 return bsBilinearWide(p,u,v,wordLimit,termCount);
}
float bsBilinear(vec4 p,float u,float v,uint wordLimit,uint termCount){
 uvec4 pb=floatBitsToUint(p);for(int i=0;i<4;i++)if((pb[i]&0x7fffffffu)==0u)pb[i]=0u;
 uint ub=floatBitsToUint(u)&0x7fffffffu,vb=floatBitsToUint(v)&0x7fffffffu;
 for(int i=0;i<4;i++)if((pb[i]&0x7fffffffu)>0x7f7fffffu)return p[i];
 if(ub>0x3f800000u||vb>0x3f800000u||floatBitsToUint(u)>0x80000000u||floatBitsToUint(v)>0x80000000u)return uintBitsToFloat((ub&0x7fffffu)|0x7fc00000u);
 if(all(equal(pb,uvec4(pb.x))))return uintBitsToFloat(pb.x);
 if(ub==0u&&vb==0u)return uintBitsToFloat(pb.x);if(ub==0x3f800000u&&vb==0u)return uintBitsToFloat(pb.y);
 if(ub==0u&&vb==0x3f800000u)return uintBitsToFloat(pb.z);if(ub==0x3f800000u&&vb==0x3f800000u)return uintBitsToFloat(pb.w);
 if(wordLimit==19u&&termCount==9u){uvec2 compact=bsBounded(p,u,v);if(compact.y==1u)return uintBitsToFloat(compact.x);}
 return bsBilinearWide(p,u,v,wordLimit,termCount);
}
// Same ordered nonfinite and signed-zero contract as shared WGSL bsCorner4.
vec4 bsCorner4(vec4 a,vec4 b,vec4 c,vec4 d){
 uvec4 aa=floatBitsToUint(a),bb=floatBitsToUint(b),cc=floatBitsToUint(c),dd=floatBitsToUint(d),result=aa;
 for(int i=0;i<4;i++){
  if((aa[i]&0x7fffffffu)==0u)result[i]=0u;
  if((dd[i]&0x7fffffffu)>0x7f7fffffu)result[i]=dd[i];
  if((cc[i]&0x7fffffffu)>0x7f7fffffu)result[i]=cc[i];
  if((bb[i]&0x7fffffffu)>0x7f7fffffu)result[i]=bb[i];
  if((aa[i]&0x7fffffffu)>0x7f7fffffu)result[i]=aa[i];
 }
 return uintBitsToFloat(result);
}
vec4 bsBilinear4(vec4 a,vec4 b,vec4 c,vec4 d,vec2 k,uint wordLimit,uint termCount){
 if(all(equal(floatBitsToUint(k)&uvec2(0x7fffffffu),uvec2(0))))return bsCorner4(a,b,c,d);
 uvec2 x=bsFraction(floatBitsToUint(k.x)),y=bsFraction(floatBitsToUint(k.y));
 bool hasWeights=wordLimit==19u&&termCount==9u&&x.y<=31u&&y.y<=31u;
 uvec2 w0=uvec2(0u),w1=uvec2(0u),w2=uvec2(0u),w3=uvec2(0u);
 if(hasWeights){uint dx=(1u<<x.y)-x.x,dy=(1u<<y.y)-y.x;w0=bsMultiply(dx,dy);w1=bsMultiply(x.x,dy);w2=bsMultiply(dx,y.x);w3=bsMultiply(x.x,y.x);}
 return vec4(bsBilinearWithWeights(vec4(a.x,b.x,c.x,d.x),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),bsBilinearWithWeights(vec4(a.y,b.y,c.y,d.y),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),bsBilinearWithWeights(vec4(a.z,b.z,c.z,d.z),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),bsBilinearWithWeights(vec4(a.w,b.w,c.w,d.w),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount));}

// BEGIN GENERATED CHANNEL ALPHA
vec2 bsBilinearChannelAlpha(vec4 a,vec4 b,vec4 c,vec4 d,vec2 k,uint channel,uint wordLimit,uint termCount){
 if(all(equal((floatBitsToUint(k)&uvec2(0x7fffffffu)),uvec2(0)))){vec4 value=bsCorner4(a,b,c,d);return vec2(value[channel],value.w);}
 uvec2 x=bsFraction(floatBitsToUint(k.x));uvec2 y=bsFraction(floatBitsToUint(k.y));
 bool hasWeights=wordLimit==19u&&termCount==9u&&x.y<=31u&&y.y<=31u;
 uvec2 w0=uvec2(0u);uvec2 w1=uvec2(0u);
 uvec2 w2=uvec2(0u);uvec2 w3=uvec2(0u);
 if(hasWeights){
  uint dx=(1u<<x.y)-x.x;uint dy=(1u<<y.y)-y.x;
  w0=bsMultiply(dx,dy);w1=bsMultiply(x.x,dy);w2=bsMultiply(dx,y.x);w3=bsMultiply(x.x,y.x);
 }
 return vec2(
  bsBilinearWithWeights(vec4(a[channel],b[channel],c[channel],d[channel]),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount),
  bsBilinearWithWeights(vec4(a.w,b.w,c.w,d.w),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount)
 );
}
// END GENERATED CHANNEL ALPHA

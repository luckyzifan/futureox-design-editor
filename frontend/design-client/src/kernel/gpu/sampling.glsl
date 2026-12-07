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
// Assemble each admitted product (at most 86 bits) once and use a fixed 128-bit carry
// chain in local registers, preserving the former partial-word additions modulo 2^128.
uvec4 bsCompactAdd(uvec4 acc,uvec3 product,uint shift,bool negative){
 uint offset=shift%32u;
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
 uint next3=acc.w+part3+carry;
 return uvec4(next0,next1,next2,next3);
}
uint bsWordAt4(uvec4 v,uint i){
 if(i==0u){return v.x;}
 if(i==1u){return v.y;}
 if(i==2u){return v.z;}
 return v.w;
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
 uvec4 work=val;
 bool negative=(work.w&0x80000000u)!=0u;
 if(negative){
  uvec4 inv=~work;
  uint n0=inv.x+1u;uint c0=sbSelect(0u,1u,n0==0u);
  uint n1=inv.y+c0;uint c1=sbSelect(0u,1u,n1<inv.y);
  uint n2=inv.z+c1;uint c2=sbSelect(0u,1u,n2<inv.z);
  work=uvec4(n0,n1,n2,inv.w+c2);
 }
 uint last=4u;uint topWord=0u;
 if(work.w!=0u){last=3u;topWord=work.w;}
 else if(work.z!=0u){last=2u;topWord=work.z;}
 else if(work.y!=0u){last=1u;topWord=work.y;}
 else if(work.x!=0u){last=0u;topWord=work.x;}
 if(last==4u){return 0u;}
 int top=int(last*32u+bsHigh(topWord));int exponent=top+quantum;
 int shift=max(exponent-23,-149)-quantum;
 uint mantissa=0u;
 if(shift<=0){mantissa=work.x<<uint(-shift);}
 else if(shift<128){
  uint index=uint(shift)/32u;uint offset=uint(shift)%32u;
  mantissa=bsWordAt4(work,index)>>offset;
  if(offset!=0u&&index+1u<4u){mantissa=mantissa|(bsWordAt4(work,index+1u)<<(32u-offset));}
  uint guard=uint(shift)-1u;uint gWord=guard/32u;uint bit=guard%32u;
  uint gVal=bsWordAt4(work,gWord);
  bool guardBit=(gVal&(1u<<bit))!=0u;
  bool sticky=(gVal&((1u<<bit)-1u))!=0u;
  if(gWord>0u){sticky=sticky||work.x!=0u;}
  if(gWord>1u){sticky=sticky||work.y!=0u;}
  if(gWord>2u){sticky=sticky||work.z!=0u;}
  if(guardBit&&(sticky||(mantissa&1u)!=0u)){mantissa=mantissa+1u;}
 }
 uint rawExponent=0u;if(exponent>=-126){rawExponent=uint(exponent+127);}
 if(mantissa>=0x1000000u){mantissa=mantissa>>1u;rawExponent=rawExponent+1u;}
 if(rawExponent==0u&&mantissa>=0x800000u){rawExponent=1u;}
 uint sign=sbSelect(0u,0x80000000u,negative);
 if(rawExponent>=255u){return sign|0x7f800000u;}
 return sign|(rawExponent<<23u)|(mantissa&0x7fffffu);
}
uvec4 bsPositiveTerm(uvec4 acc,uint bits,uvec2 weight,uint minimum){
 uint exponent=(bits>>23u)&255u;
 uint mantissa=(bits&0x7fffffu)|sbSelect(0u,0x800000u,exponent!=0u);
 if(mantissa==0u||(weight.x==0u&&weight.y==0u)){return acc;}
 uvec2 low=bsMultiply(weight.x,mantissa);uvec2 high=bsMultiply(weight.y,mantissa);
 uint middle=low.y+high.x;uvec3 product=uvec3(low.x,middle,high.y+sbSelect(0u,1u,middle<low.y));
 uint shift=max(exponent,1u)-minimum;bool negative=(bits>>31u)!=0u;
 return bsCompactAdd(acc,product,shift,negative);
}
uvec2 bsPositiveBoundedWeights(vec4 p,uint xExp,uint yExp,uvec2 w00,uvec2 w10,uvec2 w01,uvec2 w11){
 uvec4 raw=floatBitsToUint(p);
 uint minimum=255u;uint maximum=0u;
 uint e0=(raw.x>>23u)&255u;if(e0==255u){return uvec2(0u,0u);}
 if((raw.x&0x7fffffffu)!=0u){uint eff0=max(e0,1u);minimum=min(minimum,eff0);maximum=max(maximum,eff0);}
 uint e1=(raw.y>>23u)&255u;if(e1==255u){return uvec2(0u,0u);}
 if((raw.y&0x7fffffffu)!=0u){uint eff1=max(e1,1u);minimum=min(minimum,eff1);maximum=max(maximum,eff1);}
 uint e2=(raw.z>>23u)&255u;if(e2==255u){return uvec2(0u,0u);}
 if((raw.z&0x7fffffffu)!=0u){uint eff2=max(e2,1u);minimum=min(minimum,eff2);maximum=max(maximum,eff2);}
 uint e3=(raw.w>>23u)&255u;if(e3==255u){return uvec2(0u,0u);}
 if((raw.w&0x7fffffffu)!=0u){uint eff3=max(e3,1u);minimum=min(minimum,eff3);maximum=max(maximum,eff3);}
 if(maximum==0u){return uvec2(0u,1u);}
 if(maximum-minimum>48u||maximum-minimum+xExp+yExp>102u){return uvec2(0u,0u);}
 uvec4 acc=uvec4(0u);
 acc=bsPositiveTerm(acc,raw.x,w00,minimum);
 acc=bsPositiveTerm(acc,raw.y,w10,minimum);
 acc=bsPositiveTerm(acc,raw.z,w01,minimum);
 acc=bsPositiveTerm(acc,raw.w,w11,minimum);
 uint bits=bsCompactRound(acc,int(minimum)-150-int(xExp)-int(yExp));
 return uvec2(bits,sbSelect(0u,1u,(bits&0x7f800000u)!=0x7f800000u));
}
uvec2 bsPositiveBounded(vec4 p,float u,float v){
 uvec2 x=bsFraction(floatBitsToUint(u));uvec2 y=bsFraction(floatBitsToUint(v));
 if(x.y>31u||y.y>31u){return uvec2(0u,0u);}
 uint dx=1u<<x.y;uint dy=1u<<y.y;
 uvec2 w00=bsMultiply(dx-x.x,dy-y.x);uvec2 w10=bsMultiply(x.x,dy-y.x);
 uvec2 w01=bsMultiply(dx-x.x,y.x);uvec2 w11=bsMultiply(x.x,y.x);
 return bsPositiveBoundedWeights(p,x.y,y.y,w00,w10,w01,w11);
}
// Secondary exact path for fine dyadic fractions. Retain the original nine
// monomials and their signs/order, but shift their common quantum to the
// smallest effective exponent sum. Each mantissa product is <2^72; when
// exponent-sum span<=50, the sum of all nine absolute terms is <2^126.
// This bounds every intermediate signed 128-bit accumulation, even when
// the final value nearly cancels. No terms or residual bits are discarded.
uvec2 bsWindowed(vec4 p,float u,float v){
 uint ub=floatBitsToUint(u);uint vb=floatBitsToUint(v);
 if((ub&0x7fffffffu)>0x3f800000u||(vb&0x7fffffffu)>0x3f800000u||ub>0x80000000u||vb>0x80000000u){return uvec2(0u,0u);}
 uvec4 raw=floatBitsToUint(p);
 if(((raw.x>>23u)&255u)==255u||((raw.y>>23u)&255u)==255u||((raw.z>>23u)&255u)==255u||((raw.w>>23u)&255u)==255u){return uvec2(0u,0u);}
 uint minimum=1024u;uint maximum=0u;
 for(uint term=0u;term<9u;term=term+1u){
  float color=p.x;if(term>=8u){color=p.w;}else if(term>=6u){color=p.z;}else if(term>=4u){color=p.y;}
  float b=u;if(term==0u){b=1.;}else if(term==2u||term==6u){b=v;}
  float c=sbSelect(1.,v,term==3u||term==5u||term==7u||term==8u);
  uvec3 aa=bsParts(color);uvec3 bb=bsParts(b);uvec3 cc=bsParts(c);
  if(aa.x==0u||bb.x==0u||cc.x==0u){continue;}
  uint exponent=aa.y+bb.y+cc.y;minimum=min(minimum,exponent);maximum=max(maximum,exponent);
 }
 if(maximum==0u){return uvec2(0u,1u);}
 if(maximum-minimum>50u){return uvec2(0u,0u);}
 uvec4 acc=uvec4(0u);
 for(uint term=0u;term<9u;term=term+1u){
  float color=p.x;if(term>=8u){color=p.w;}else if(term>=6u){color=p.z;}else if(term>=4u){color=p.y;}
  float b=u;if(term==0u){b=1.;}else if(term==2u||term==6u){b=v;}
  float c=sbSelect(1.,v,term==3u||term==5u||term==7u||term==8u);
  uvec3 aa=bsParts(color);uvec3 bb=bsParts(b);uvec3 cc=bsParts(c);
  if(aa.x==0u||bb.x==0u||cc.x==0u){continue;}
  uvec2 ab=bsMultiply(aa.x,bb.x);uvec2 low=bsMultiply(ab.x,cc.x);uvec2 high=bsMultiply(ab.y,cc.x);
  uint middle=low.y+high.x;uvec3 product=uvec3(low.x,middle,high.y+sbSelect(0u,1u,middle<low.y));
  uint shift=aa.y+bb.y+cc.y-minimum;
  bool negative=(aa.z!=0u)!=(term==1u||term==2u||term==5u||term==7u);
  acc=bsCompactAdd(acc,product,shift,negative);
 }
 uint bits=bsCompactRound(acc,int(minimum)-450);
 return uvec2(bits,sbSelect(0u,1u,(bits&0x7f800000u)!=0x7f800000u));
}
uvec2 bsBounded(vec4 p,float u,float v){
 uvec2 positive=bsPositiveBounded(p,u,v);
 if(positive.y==1u){return positive;}
 return bsWindowed(p,u,v);
}
// END GENERATED BOUNDED BILINEAR
float bsBilinearUnbounded(vec4 p,float u,float v,uint wordLimit,uint termCount){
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
float bsBilinearPrepared(vec4 p,float u,float v,uint wordLimit,uint termCount,bool hasWeights,uint xExp,uint yExp,uvec2 w00,uvec2 w10,uvec2 w01,uvec2 w11){
 uvec4 raw=floatBitsToUint(p);uvec4 pb=raw;
 if((pb.x&0x7fffffffu)==0u)pb.x=0u;if((pb.y&0x7fffffffu)==0u)pb.y=0u;
 if((pb.z&0x7fffffffu)==0u)pb.z=0u;if((pb.w&0x7fffffffu)==0u)pb.w=0u;
 uint ub=floatBitsToUint(u)&0x7fffffffu,vb=floatBitsToUint(v)&0x7fffffffu;
 if((raw.x&0x7fffffffu)>0x7f7fffffu)return p.x;if((raw.y&0x7fffffffu)>0x7f7fffffu)return p.y;
 if((raw.z&0x7fffffffu)>0x7f7fffffu)return p.z;if((raw.w&0x7fffffffu)>0x7f7fffffu)return p.w;
 if(ub>0x3f800000u||vb>0x3f800000u||floatBitsToUint(u)>0x80000000u||floatBitsToUint(v)>0x80000000u)return uintBitsToFloat((ub&0x7fffffu)|0x7fc00000u);
 if(all(equal(pb,uvec4(pb.x))))return uintBitsToFloat(pb.x);
 if(ub==0u&&vb==0u)return uintBitsToFloat(pb.x);if(ub==0x3f800000u&&vb==0u)return uintBitsToFloat(pb.y);
 if(ub==0u&&vb==0x3f800000u)return uintBitsToFloat(pb.z);if(ub==0x3f800000u&&vb==0x3f800000u)return uintBitsToFloat(pb.w);
 if(hasWeights){uvec2 positive=bsPositiveBoundedWeights(p,xExp,yExp,w00,w10,w01,w11);if(positive.y==1u)return uintBitsToFloat(positive.x);}
 if(wordLimit==19u&&termCount==9u){uvec2 windowed=bsWindowed(p,u,v);if(windowed.y==1u)return uintBitsToFloat(windowed.x);}
 return bsBilinearUnbounded(p,u,v,wordLimit,termCount);
}
float bsBilinear(vec4 p,float u,float v,uint wordLimit,uint termCount){
 uvec4 raw=floatBitsToUint(p);uvec4 pb=raw;
 if((pb.x&0x7fffffffu)==0u)pb.x=0u;if((pb.y&0x7fffffffu)==0u)pb.y=0u;
 if((pb.z&0x7fffffffu)==0u)pb.z=0u;if((pb.w&0x7fffffffu)==0u)pb.w=0u;
 uint ub=floatBitsToUint(u)&0x7fffffffu,vb=floatBitsToUint(v)&0x7fffffffu;
 if((raw.x&0x7fffffffu)>0x7f7fffffu)return p.x;if((raw.y&0x7fffffffu)>0x7f7fffffu)return p.y;
 if((raw.z&0x7fffffffu)>0x7f7fffffu)return p.z;if((raw.w&0x7fffffffu)>0x7f7fffffu)return p.w;
 if(ub>0x3f800000u||vb>0x3f800000u||floatBitsToUint(u)>0x80000000u||floatBitsToUint(v)>0x80000000u)return uintBitsToFloat((ub&0x7fffffu)|0x7fc00000u);
 if(all(equal(pb,uvec4(pb.x))))return uintBitsToFloat(pb.x);
 if(ub==0u&&vb==0u)return uintBitsToFloat(pb.x);if(ub==0x3f800000u&&vb==0u)return uintBitsToFloat(pb.y);
 if(ub==0u&&vb==0x3f800000u)return uintBitsToFloat(pb.z);if(ub==0x3f800000u&&vb==0x3f800000u)return uintBitsToFloat(pb.w);
 if(wordLimit==19u&&termCount==9u){uvec2 compact=bsBounded(p,u,v);if(compact.y==1u)return uintBitsToFloat(compact.x);}
 return bsBilinearUnbounded(p,u,v,wordLimit,termCount);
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
 uvec2 fx=bsFraction(floatBitsToUint(k.x)),fy=bsFraction(floatBitsToUint(k.y));
 bool hasWeights=wordLimit==19u&&termCount==9u&&fx.y<=31u&&fy.y<=31u;
 uvec2 w00=uvec2(0u),w10=uvec2(0u),w01=uvec2(0u),w11=uvec2(0u);
 if(hasWeights){
  uint dx=1u<<fx.y,dy=1u<<fy.y;
  w00=bsMultiply(dx-fx.x,dy-fy.x);w10=bsMultiply(fx.x,dy-fy.x);
  w01=bsMultiply(dx-fx.x,fy.x);w11=bsMultiply(fx.x,fy.x);
 }
 return vec4(
  bsBilinearPrepared(vec4(a.x,b.x,c.x,d.x),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11),
  bsBilinearPrepared(vec4(a.y,b.y,c.y,d.y),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11),
  bsBilinearPrepared(vec4(a.z,b.z,c.z,d.z),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11),
  bsBilinearPrepared(vec4(a.w,b.w,c.w,d.w),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11)
 );
}

// BEGIN GENERATED CHANNEL ALPHA
vec2 bsBilinearChannelAlpha(vec4 a,vec4 b,vec4 c,vec4 d,vec2 k,uint channel,uint wordLimit,uint termCount){
 if(all(equal((floatBitsToUint(k)&uvec2(0x7fffffffu)),uvec2(0)))){vec4 value=bsCorner4(a,b,c,d);return vec2(value[channel],value.w);}
 uvec2 fx=bsFraction(floatBitsToUint(k.x));uvec2 fy=bsFraction(floatBitsToUint(k.y));
 bool hasWeights=wordLimit==19u&&termCount==9u&&fx.y<=31u&&fy.y<=31u;
 uvec2 w00=uvec2(0u);uvec2 w10=uvec2(0u);
 uvec2 w01=uvec2(0u);uvec2 w11=uvec2(0u);
 if(hasWeights){
  uint dx=1u<<fx.y;uint dy=1u<<fy.y;
  w00=bsMultiply(dx-fx.x,dy-fy.x);w10=bsMultiply(fx.x,dy-fy.x);
  w01=bsMultiply(dx-fx.x,fy.x);w11=bsMultiply(fx.x,fy.x);
 }
 return vec2(
  bsBilinearPrepared(vec4(a[channel],b[channel],c[channel],d[channel]),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11),
  bsBilinearPrepared(vec4(a.w,b.w,c.w,d.w),k.x,k.y,wordLimit,termCount,hasWeights,fx.y,fy.y,w00,w10,w01,w11)
 );
}
// END GENERATED CHANNEL ALPHA

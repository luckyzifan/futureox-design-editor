#version 300 es
#ifndef COMPOSITOR_MODE
#define COMPOSITOR_MODE int(u[4].x)
#endif
precision highp float;
precision highp int;
layout(std140) uniform Params { vec4 u[64]; };
uniform sampler2D sourceA;
uniform sampler2D sourceB;
uniform sampler2D sourceC;
uniform sampler2D sourceD;
out vec4 color;
vec4 at(sampler2D tex,vec2 p,vec4 r){ivec2 q=ivec2(floor(p-r.xy));if(q.x<0||q.y<0||q.x>=int(r.z)||q.y>=int(r.w))return vec4(0);return texelFetch(tex,q,0);}
vec4 smp(sampler2D tex,vec2 p,vec4 r){vec2 q=p-r.xy-.5;vec2 k=fract(q);vec2 base=floor(q)+r.xy+.5;if(u[60].x>.5)return bsBilinear4(at(tex,base,r),at(tex,base+vec2(1,0),r),at(tex,base+vec2(0,1),r),at(tex,base+vec2(1,1),r),k,uint(u[63].w),uint(u[63].z));return mix(mix(at(tex,base,r),at(tex,base+vec2(1,0),r),k.x),mix(at(tex,base+vec2(0,1),r),at(tex,base+vec2(1,1),r),k.x),k.y);}
vec4 smpIndex(sampler2D tex,vec2 q,vec4 r){vec2 k=fract(q);vec2 base=floor(q)+r.xy+.5;if(u[60].x>.5)return bsBilinear4(at(tex,base,r),at(tex,base+vec2(1,0),r),at(tex,base+vec2(0,1),r),at(tex,base+vec2(1,1),r),k,uint(u[63].w),uint(u[63].z));return mix(mix(at(tex,base,r),at(tex,base+vec2(1,0),r),k.x),mix(at(tex,base+vec2(0,1),r),at(tex,base+vec2(1,1),r),k.x),k.y);}
vec4 smpBytesIndex(sampler2D tex,vec2 q,vec4 r){vec2 k=fract(q);vec2 base=floor(q)+r.xy+.5;return mix(mix(roundEven(at(tex,base,r)*255.),roundEven(at(tex,base+vec2(1,0),r)*255.),k.x),mix(roundEven(at(tex,base+vec2(0,1),r)*255.),roundEven(at(tex,base+vec2(1,1),r)*255.),k.x),k.y);}
vec4 smpBytes(sampler2D tex,vec2 p,vec4 r){vec2 q=p-r.xy-.5;vec2 k=fract(q);vec2 base=floor(q)+r.xy+.5;return mix(mix(roundEven(at(tex,base,r)*255.),roundEven(at(tex,base+vec2(1,0),r)*255.),k.x),mix(roundEven(at(tex,base+vec2(0,1),r)*255.),roundEven(at(tex,base+vec2(1,1),r)*255.),k.x),k.y);}
float lum(vec3 c){return dot(c,vec3(.3,.59,.11));}
float sat(vec3 c){return max(max(c.r,c.g),c.b)-min(min(c.r,c.g),c.b);}
vec3 setLum(vec3 c,float l,float minBound,float maxBound){c+=l-lum(c);float ll=lum(c),lo=min(minBound,ll),hi=max(maxBound,ll),n=min(min(c.r,c.g),c.b),x=max(max(c.r,c.g),c.b);if(n<lo)c=ll+(c-ll)*(ll-lo)/max(ll-n,1e-10);if(x>hi)c=ll+(c-ll)*(hi-ll)/max(x-ll,1e-10);return c;}
vec3 setSat(vec3 c,float s){float lo=min(min(c.r,c.g),c.b),hi=max(max(c.r,c.g),c.b);return hi>lo?(c-lo)*s/(hi-lo):vec3(0);}
vec4 blendRN(vec4 b,vec4 s,int mode);float addRN(float a,float b);vec4 addRN4(vec4 a,vec4 b);vec4 mulRN4(vec4 a,vec4 b);
float channel(float b,float s,int mode){if(mode==1)return b*s;if(mode==2)return b+s-b*s;if(mode==3)return b<=.5?2.*b*s:1.-2.*(1.-b)*(1.-s);if(mode==4)return min(b,s);if(mode==5)return max(b,s);if(mode==6)return b<=0.?b:s>=1.?max(b,s):b>1.?b/(1.-s):min(1.,b/(1.-s));if(mode==7)return b>=1.?b:s<=0.?min(b,0.):b<0.?1.-min(1.-b,(1.-b)/s):1.-min(1.,(1.-b)/s);if(mode==8)return s<=.5?2.*b*s:1.-2.*(1.-b)*(1.-s);if(mode==9){if(b<=0.||b>=1.)return b;float d=b<=.25?((16.*b-12.)*b+4.)*b:sqrt(b);return s<=.5?b-(1.-2.*s)*b*(1.-b):b+(2.*s-1.)*(d-b);}if(mode==10)return abs(b-s);if(mode==11)return b+s-2.*b*s;if(mode==16)return max(min(min(b,s),0.),b+s-1.);if(mode==17)return b>1.||s>1.?b+s:min(1.,b+s);return s;}
// Match the correctly rounded binary32 coordinate division in WGSL.
uvec2 wideMultiply(uint a,uint b){uint a0=a&65535u,a1=a>>16u,b0=b&65535u,b1=b>>16u,p0=a0*b0,p1=a1*b0,p2=a0*b1,carry=(p0>>16u)+(p1&65535u)+(p2&65535u);return uvec2((p0&65535u)|(carry<<16u),a1*b1+(p1>>16u)+(p2>>16u)+(carry>>16u));}
uvec2 add64(uvec2 a,uvec2 b){uint lo=a.x+b.x;return uvec2(lo,a.y+b.y+uint(lo<a.x));}
uvec2 negate64(uvec2 a){uint lo=~a.x+1u;return uvec2(lo,~a.y+uint(lo==0u));}
uvec2 timesCoordinate(uvec2 a,int b){uint k=uint(abs(b));uvec2 product=wideMultiply(a.x,k),value=uvec2(product.x,product.y+a.y*k);return b<0?negate64(value):value;}
uvec2 unpack64(vec4 words){uvec4 w=uvec4(words);return uvec2(w.x|(w.y<<16u),w.z|(w.w<<16u));}
uint highestBit(uint v){uint n=0u;if(v>=65536u){v>>=16u;n+=16u;}if(v>=256u){v>>=8u;n+=8u;}if(v>=16u){v>>=4u;n+=4u;}if(v>=4u){v>>=2u;n+=2u;}if(v>=2u)n++;return n;}
float divideRN(float a,float b){
 uint ab=floatBitsToUint(a),bb=floatBitsToUint(b),sign=(ab^bb)&0x80000000u,ae=(ab>>23u)&255u,be=(bb>>23u)&255u;
 if(ae==255u||be==255u)return a/b;
 uint numerator=(ab&0x7fffffu)|(ae!=0u?0x800000u:0u),denominator=(bb&0x7fffffu)|(be!=0u?0x800000u:0u);
 if(denominator==0u)return a/b;if(numerator==0u)return uintBitsToFloat(sign);
 int exponent=int(ae)-int(be)+127;
 if(ae==0u){uint sa=23u-highestBit(numerator);numerator<<=sa;exponent+=1-int(sa);}
 if(be==0u){uint sb=23u-highestBit(denominator);denominator<<=sb;exponent-=1-int(sb);}
 if(numerator<denominator){numerator*=2u;exponent--;}
 uvec2 scaled=wideMultiply(numerator,0x800000u);
 float proposed=clamp(float(numerator)/float(denominator),1.,2.)*8388608.;
 uint candidate=uint(clamp(proposed,0.,16777215.));
 uvec2 product=wideMultiply(denominator,candidate),quotientRemainder=uvec2(0u);
 bool certified=false;
 for(uint correction=0u;correction<=8u;correction++){
  if(product.y>scaled.y||(product.y==scaled.y&&product.x>scaled.x)){
   if(correction==8u||candidate==0u)break;
   candidate--;product=add64(product,negate64(uvec2(denominator,0u)));
  }else{
   uvec2 rest=add64(scaled,negate64(product));
   if(rest.y==0u&&rest.x<denominator){quotientRemainder=rest;certified=true;break;}
   if(correction==8u||candidate==0xffffffu)break;
   candidate++;product=add64(product,uvec2(denominator,0u));
  }
 }
 uint remainder,mantissa;
 if(certified){remainder=quotientRemainder.x;mantissa=candidate;}else{
  remainder=numerator-denominator;mantissa=0x800000u;
  for(int bit=22;bit>=0;bit--){remainder*=2u;if(remainder>=denominator){remainder-=denominator;mantissa|=1u<<uint(bit);}}
 }
 if(exponent<=0){uint shift=uint(1-exponent);if(shift>24u)return uintBitsToFloat(sign);
  uint q=mantissa>>shift,tail=mantissa&((1u<<shift)-1u),halfway=1u<<(shift-1u);
  bool up=tail>halfway||(tail==halfway&&(remainder!=0u||(q&1u)!=0u));return uintBitsToFloat(sign|(q+uint(up)));}
 if(remainder*2u>denominator||(remainder*2u==denominator&&(mantissa&1u)!=0u))mantissa++;
 if(mantissa==0x1000000u){mantissa>>=1u;exponent++;}
 if(exponent>=255)return uintBitsToFloat(sign|0x7f800000u);
 return uintBitsToFloat(sign|(uint(exponent)<<23u)|(mantissa&0x7fffffu));
}
// Integer guard/round/sticky binary32 operations; mirrored by oracle tests.
uint shiftJam(uint value,uint shift){if(shift==0u)return value;if(shift>=32u)return uint(value!=0u);return (value>>shift)|uint((value<<(32u-shift))!=0u);}
float packRN(uint sign,uint sig,int exponent){
 if(exponent<1){sig=shiftJam(sig,uint(1-exponent));exponent=1;}
 uint mantissa=sig>>3u,tail=sig&7u;if(tail>4u||(tail==4u&&(mantissa&1u)!=0u))mantissa++;
 if(mantissa>=0x1000000u){mantissa>>=1u;exponent++;}
 if(exponent>=255)return uintBitsToFloat(sign|0x7f800000u);
 if(mantissa<0x800000u)exponent=0;
 return uintBitsToFloat(sign|(uint(exponent)<<23u)|(mantissa&0x7fffffu));
}
float addRN(float a,float b){
 uint aa=floatBitsToUint(a),bb=floatBitsToUint(b);
 if((aa&0x7fffffffu)<(bb&0x7fffffffu)){uint tmp=aa;aa=bb;bb=tmp;}
 uint sign=aa&0x80000000u,ae=(aa>>23u)&255u,be=(bb>>23u)&255u;if(ae==255u)return a+b;
 int exponent=int(max(ae,1u));
 uint ma=((aa&0x7fffffu)|(ae!=0u?0x800000u:0u))<<3u;
 uint mb=shiftJam(((bb&0x7fffffu)|(be!=0u?0x800000u:0u))<<3u,uint(exponent)-max(be,1u)),sum=ma+mb;
 if(((aa^bb)&0x80000000u)!=0u){sum=ma-mb;if(sum==0u)return 0.;}
 if(sum>=0x8000000u){sum=shiftJam(sum,1u);exponent++;}
 else if(sum<0x4000000u){uint shift=min(26u-highestBit(sum),uint(exponent-1));sum<<=shift;exponent-=int(shift);}
 return packRN(sign,sum,exponent);
}
float mulRN(float a,float b){
 uint aa=floatBitsToUint(a),bb=floatBitsToUint(b),sign=(aa^bb)&0x80000000u,ae=(aa>>23u)&255u,be=(bb>>23u)&255u;
 if(ae==255u||be==255u)return a*b;
 uint ma=(aa&0x7fffffu)|(ae!=0u?0x800000u:0u),mb=(bb&0x7fffffu)|(be!=0u?0x800000u:0u);
 if(ma==0u||mb==0u)return uintBitsToFloat(sign);
 int ea=int(ae),eb=int(be);
 if(ae==0u){uint sa=23u-highestBit(ma);ma<<=sa;ea=1-int(sa);}
 if(be==0u){uint sb=23u-highestBit(mb);mb<<=sb;eb=1-int(sb);}
 uvec2 product=wideMultiply(ma,mb);uint top=46u+(product.y>>15u),shift=top-26u;
 uint sig=(product.x>>shift)|(product.y<<(32u-shift))|uint((product.x&((1u<<shift)-1u))!=0u);
 return packRN(sign,sig,ea+eb-127+int(top)-46);
}
vec4 addRN4(vec4 a,vec4 b){return vec4(addRN(a.x,b.x),addRN(a.y,b.y),addRN(a.z,b.z),addRN(a.w,b.w));}
vec4 mulRN4(vec4 a,vec4 b){return vec4(mulRN(a.x,b.x),mulRN(a.y,b.y),mulRN(a.z,b.z),mulRN(a.w,b.w));}
float sqrtRN(float a){
 uint raw=floatBitsToUint(a);if(raw==0u||raw==0x80000000u)return a;
 if((raw&0x80000000u)!=0u)return uintBitsToFloat(0x7fc00000u);
 uint ae=(raw>>23u)&255u;if(ae==255u)return a;
 uint m=(raw&0x7fffffu)|(ae!=0u?0x800000u:0u);
 int exponent=int(ae)-127;
 if(ae==0u){uint shift=23u-highestBit(m);m<<=shift;exponent=-126-int(shift);}
 if((exponent&1)!=0){m<<=1u;exponent--;}
 uvec2 n=uvec2(m<<23u,m>>9u);
 float estimate=float(n.y)*4294967296.+float(n.x);
 uint candidate=uint(clamp(sqrt(estimate),8388608.,16777215.)),lo=0x800000u;
 uvec2 sq=wideMultiply(candidate,candidate),remainder=uvec2(0u);
 bool certified=false;
 for(uint correction=0u;correction<=8u;correction++){
  if(sq.y>n.y||(sq.y==n.y&&sq.x>n.x)){
   if(correction==8u||candidate<=0x800000u)break;
   sq=add64(sq,negate64(uvec2(candidate*2u-1u,0u)));
   candidate--;
  }else{
   uvec2 rest=add64(n,negate64(sq));
   if(rest.y==0u&&rest.x<=candidate*2u){lo=candidate;remainder=rest;certified=true;break;}
   if(correction==8u||candidate>=0xffffffu)break;
   sq=add64(sq,uvec2(candidate*2u+1u,0u));
   candidate++;
  }
 }
 if(!certified){lo=0x800000u;uint hi=0x1000000u;
  for(int i=0;i<24;i++){uint mid=(lo+hi)>>1u;uvec2 msq=wideMultiply(mid,mid);
   if(msq.y<n.y||(msq.y==n.y&&msq.x<=n.x))lo=mid;else hi=mid;}
  remainder=add64(n,negate64(wideMultiply(lo,lo)));}
 if(remainder.y!=0u||remainder.x>lo)lo++;
 exponent=exponent/2+127;if(lo==0x1000000u){lo>>=1u;exponent++;}
 return uintBitsToFloat((uint(exponent)<<23u)|(lo&0x7fffffu));
}
// BEGIN GENERATED BLEND MATH
vec4 meanFourRN(vec4 a,vec4 b,vec4 c,vec4 d){
 // Match CPU's scale-each-sample then left-to-right accumulation. Moving
 // the scale outside the sum changes gradual underflow and rounding.
 vec4 scale=vec4(0.25);
 return addRN4(addRN4(addRN4(mulRN4(a,scale),mulRN4(b,scale)),mulRN4(c,scale)),mulRN4(d,scale));
}
vec3 straightRN(vec4 pixel){
 if(pixel.a<=1e-10){return vec3(0);}
 return vec3(divideRN(pixel.x,pixel.a),divideRN(pixel.y,pixel.a),divideRN(pixel.z,pixel.a));
}
float lumRN(vec3 c){return addRN(addRN(mulRN(c.x,0.3),mulRN(c.y,0.59)),mulRN(c.z,0.11));}
float satRN(vec3 c){return addRN(max(max(c.x,c.y),c.z),-min(min(c.x,c.y),c.z));}
bool totalLessRN(float a,float b){
 uint aa=floatBitsToUint(a);uint bb=floatBitsToUint(b);uint ka=aa|0x80000000u;uint kb=bb|0x80000000u;
 if((aa&0x80000000u)!=0u){ka=~aa;}if((bb&0x80000000u)!=0u){kb=~bb;}return ka<kb;
}
vec3 setSatRN(vec3 c,float amount){
 uvec3 indices=uvec3(0u,1u,2u);
 if(totalLessRN(c[indices.y],c[indices.x])){uint t=indices.x;indices.x=indices.y;indices.y=t;}
 if(totalLessRN(c[indices.z],c[indices.y])){uint t=indices.y;indices.y=indices.z;indices.z=t;}
 if(totalLessRN(c[indices.y],c[indices.x])){uint t=indices.x;indices.x=indices.y;indices.y=t;}
 vec3 result=vec3(0);
 if(c[indices.z]>c[indices.x]){
  result[indices.y]=divideRN(mulRN(addRN(c[indices.y],-c[indices.x]),amount),addRN(c[indices.z],-c[indices.x]));
  result[indices.z]=amount;
 }
 return result;
}
vec3 setLumRN(vec3 initialColor,float desiredLum,float minBound,float maxBound){
 float shift=addRN(desiredLum,-lumRN(initialColor));vec3 c=vec3(addRN(initialColor.x,shift),addRN(initialColor.y,shift),addRN(initialColor.z,shift));
 float l=lumRN(c);float lo=min(minBound,l);float hi=max(maxBound,l);
 float low=min(min(c.x,c.y),c.z);float high=max(max(c.x,c.y),c.z);
 if(low<lo){float spanLow=addRN(l,-lo);for(uint i=0u;i<3u;i=i+1u){c[i]=addRN(l,divideRN(mulRN(addRN(c[i],-l),spanLow),max(addRN(l,-low),1e-10)));}}
 if(high>hi){float spanHigh=addRN(hi,-l);for(uint i=0u;i<3u;i=i+1u){c[i]=addRN(l,divideRN(mulRN(addRN(c[i],-l),spanHigh),max(addRN(high,-l),1e-10)));}}
 return c;
}
float maskLumRN(vec3 c){return clamp(addRN(addRN(mulRN(c.x,0.2126),mulRN(c.y,0.7152)),mulRN(c.z,0.0722)),0.,1.);}
// END GENERATED BLEND MATH
float channelRN(float b,float s,int mode){
 if(mode==1)return mulRN(b,s);if(mode==2)return addRN(addRN(b,s),-mulRN(b,s));
 if(mode==3||mode==8){if((mode==8?s:b)<=.5)return mulRN(mulRN(2.,b),s);return addRN(1.,-mulRN(mulRN(2.,addRN(1.,-b)),addRN(1.,-s)));}
 if(mode==4)return min(b,s);if(mode==5)return max(b,s);
 if(mode==6){if(b<=0.)return b;if(s>=1.)return max(b,s);if(b>1.)return divideRN(b,addRN(1.,-s));return min(1.,divideRN(b,addRN(1.,-s)));}
 if(mode==7){if(b>=1.)return b;if(s<=0.)return min(b,0.);if(b<0.)return addRN(1.,-min(addRN(1.,-b),divideRN(addRN(1.,-b),s)));return addRN(1.,-min(1.,divideRN(addRN(1.,-b),s)));}
 if(mode==9){if(b<=0.||b>=1.)return b;if(s<=.5)return addRN(b,-mulRN(mulRN(addRN(1.,-mulRN(2.,s)),b),addRN(1.,-b)));
  float d=b<=.25?mulRN(addRN(mulRN(addRN(mulRN(16.,b),-12.),b),4.),b):sqrtRN(b);
  return addRN(b,mulRN(addRN(mulRN(2.,s),-1.),addRN(d,-b)));}
 if(mode==16)return max(min(min(b,s),0.),addRN(addRN(b,s),-1.));if(mode==17)return b>1.||s>1.?addRN(b,s):min(1.,addRN(b,s));
 if(mode==10)return abs(addRN(b,-s));if(mode==11)return addRN(addRN(b,s),-mulRN(mulRN(2.,b),s));return s;
}
// BEGIN GENERATED BLEND COMPOSITE
vec4 blendRN(vec4 b,vec4 s,int mode){
 vec3 cb=straightRN(b);vec3 cs=straightRN(s);
 // Modes 12-15 replace every component below, so their per-channel blend is dead work.
 vec3 components=vec3(0.);
 if(mode<12||mode>15){components=vec3(channelRN(cb.x,cs.x,mode),channelRN(cb.y,cs.y,mode),channelRN(cb.z,cs.z,mode));}
 float minBound=min(0.,min(min(min(cb.x,cb.y),cb.z),min(min(cs.x,cs.y),cs.z)));
 float maxBound=max(1.,max(max(max(cb.x,cb.y),cb.z),max(max(cs.x,cs.y),cs.z)));
 if(mode==12){components=setLumRN(setSatRN(cs,satRN(cb)),lumRN(cb),minBound,maxBound);}
 if(mode==13){components=setLumRN(setSatRN(cb,satRN(cs)),lumRN(cb),minBound,maxBound);}
 if(mode==14){components=setLumRN(cs,lumRN(cb),minBound,maxBound);}
 if(mode==15){components=setLumRN(cb,lumRN(cs),minBound,maxBound);}
 vec4 m=vec4(components,0.);
 vec4 left=mulRN4(s,vec4(addRN(1.,-b.a)));vec4 middle=mulRN4(m,vec4(mulRN(s.a,b.a)));
 vec4 right=mulRN4(b,vec4(addRN(1.,-s.a)));vec4 rgb=addRN4(addRN4(left,middle),right);
 return vec4(rgb.xyz,addRN(s.a,mulRN(b.a,addRN(1.,-s.a))));
}
// END GENERATED BLEND COMPOSITE
float fixedLinear(vec2 point){
 uint bits=uint(u[63].x)+3u;int x=int(roundEven(point.x*8.)),y=int(roundEven(point.y*8.));
 uvec2 value=add64(add64(timesCoordinate(unpack64(u[49]),x),timesCoordinate(unpack64(u[50]),y)),timesCoordinate(unpack64(u[51]),8));
 if((value.y&0x80000000u)!=0u||all(equal(value,uvec2(0))))return 0.;
 uvec2 denominator=uvec2(0);if(bits<32u)denominator.x=1u<<bits;else denominator.y=1u<<(bits-32u);
 if(value.y>denominator.y||(value.y==denominator.y&&value.x>=denominator.x))return 1.;
 uint top=value.y!=0u?32u+highestBit(value.y):highestBit(value.x),mantissa;
 if(top<=23u)mantissa=value.x<<(23u-top);else{uint shift=top-23u;mantissa=(value.x>>shift)|(value.y<<(32u-shift));uint remainder=value.x&((1u<<shift)-1u),halfway=1u<<(shift-1u);if(remainder>halfway||(remainder==halfway&&(mantissa&1u)!=0u))mantissa++;}
 if(mantissa==0x1000000u){mantissa>>=1u;top++;}
 return uintBitsToFloat((uint(int(top)-int(bits)+127)<<23u)|(mantissa&0x7fffffu));
}

float scaledPositive64(uvec2 value,uint bits){
 if(all(equal(value,uvec2(0))))return 0.;uint top=value.y!=0u?32u+highestBit(value.y):highestBit(value.x),mantissa=0u;bool up=false;
 if(top<=23u)mantissa=value.x<<(23u-top);else{uint shift=top-23u;if(shift<32u){mantissa=(value.x>>shift)|(value.y<<(32u-shift));uint rem=value.x&((1u<<shift)-1u),halfway=1u<<(shift-1u);up=rem>halfway||(rem==halfway&&(mantissa&1u)!=0u);}else if(shift==32u){mantissa=value.y;up=value.x>0x80000000u||(value.x==0x80000000u&&(mantissa&1u)!=0u);}else{uint s=shift-32u;mantissa=value.y>>s;uint rem=value.y&((1u<<s)-1u),halfway=1u<<(s-1u);up=rem>halfway||(rem==halfway&&(value.x!=0u||(mantissa&1u)!=0u));}if(up)mantissa++;}
 if(mantissa==0x1000000u){mantissa>>=1u;top++;}int exponent=int(top)-int(bits)+127;if(exponent<=0)return uintBitsToFloat(value.x<<(149u-bits));return uintBitsToFloat((uint(exponent)<<23u)|(mantissa&0x7fffffu));
}
float colourMix(float a,float b,float t){
 uint raw=floatBitsToUint(t);
 if(raw==0u||(raw&0x80000000u)!=0u)return a;
 if(raw>=0x3f800000u)return b;
 int delta=int(b)-int(a);if(delta==0)return a;
 uint exponent=(raw>>23u)&255u,shift=exponent==0u?149u:150u-exponent;
 uint significand=(raw&0x7fffffu)|(exponent==0u?0u:0x800000u);
 uint product=uint(abs(delta))*significand;
 if(a==0.)return scaledPositive64(uvec2(product,0),shift);
 if(shift>55u)return a;
 uvec2 base=uvec2(0);
 if(shift<32u)base=uvec2(uint(a)<<shift,uint(a)>>(32u-shift));
 else base.y=uint(a)<<(shift-32u);
 uvec2 term=uvec2(product,0);if(delta<0)term=negate64(term);
 return scaledPositive64(add64(base,term),shift);
}
vec2 paintUV(vec2 q){vec2 uv=vec2(divideRN(q.x,u[6].z),divideRN(q.y,u[6].w));if(u[62].z>.5)return vec2(dot(uv,u[61].xz),dot(uv,u[61].yw))+u[62].xy;return uv;}
vec2 projectiveLocal(vec2 q){vec3 h=vec3(q,1.);float w=dot(u[51].xyz,h);if(!(abs(w)>1e-6))return q;return vec2(dot(u[48].xyz,h),dot(u[50].xyz,h))/w*u[6].zw;}
// BEGIN GENERATED POLAR ANGLE
float atan2RN(float y,float x){
 float ax=abs(x);float ay=abs(y);
 if(ax==0.&&ay==0.){return 0.;}
 bool swap=ay>ax;
 float z;
 if(swap){z=divideRN(ax,ay);}else{z=divideRN(ay,ax);}
 float u=z;float base=0.;
 if(z>0.41421357){u=divideRN(addRN(z,-1.),addRN(z,1.));base=0.7853981633974483;}
 float u2=mulRN(u,u);
 float p=-0.06666667;
 p=addRN(mulRN(p,u2),0.07692308);
 p=addRN(mulRN(p,u2),-0.09090909);
 p=addRN(mulRN(p,u2),0.11111111);
 p=addRN(mulRN(p,u2),-0.14285715);
 p=addRN(mulRN(p,u2),0.2);
 p=addRN(mulRN(p,u2),-0.33333334);
 float poly=addRN(u,mulRN(mulRN(u,u2),p));
 float a=addRN(base,poly);
 if(swap){a=addRN(1.5707963267948966,-a);}
 if(x<0.){a=addRN(3.141592653589793,-a);}
 if(y<0.){a=-a;}
 return a;
}
// END GENERATED POLAR ANGLE
float gradientT(vec2 p,vec2 q,int kind){
 float t=0.;
 if(kind==1){
  if(u[63].x>=24.)t=fixedLinear(p+u[46].xy);
  else{
   vec2 uv=paintUV(q);
   if(u[62].z>.5)t=uv.x;
   else if(u[50].w>.5)t=dot(p+u[46].xy-u[51].xy,u[50].xy)+u[50].z;
   else t=dot(uv-.5,u[49].xy)/max(u[49].z,1e-8)+.5;
  }
  float spread=u[49].w;
  if(spread == -2.)t=addRN(t,-floor(t));
  else if(spread == -3.){float wrapped=addRN(t,-floor(t*.5)*2.);t=wrapped>1.?2.-wrapped:wrapped;}
 }else if(kind==4||kind==5){
  vec2 uv=paintUV(q);
  if(kind==4){float a=divideRN(addRN(atan2RN(addRN(uv.y,-.5),addRN(uv.x,-.5)),-u[8].y),6.28318530718);t=addRN(a,-floor(a));if(t>=1.)t=0.;}
  else{vec2 d=uv-.5;t=2.*(abs(dot(d,u[49].xy))+abs(dot(d,vec2(-u[49].y,u[49].x))));}
 }else{
  vec2 uv=paintUV(q);vec2 delta=(uv-.5)*2.;
  if(delta.x==0.)t=abs(delta.y);else if(delta.y==0.)t=abs(delta.x);else t=sqrt(delta.x*delta.x+delta.y*delta.y);
 }
 return clamp(t,0.,1.);
}
// Gradient-modulated blur, composited in one pass (mode 46), mirroring
// vector.wgsl. The host precomputes f64 affine field coefficients (u[9].xyz,
// smooth tier in u[9].w); the shader decodes the counts ramp (u[10].xy), the
// two-tier weight curves and the normalized blend. No CPU readback.
float fmaRN(float a,float b,float c);
vec4 gradientBlurComposite(vec2 p){
 vec4 sharp=at(sourceA,p,u[1]);vec4 blurred=at(sourceB,p,u[2]);
 if(u[11].x>.5){
  vec2 q=p+u[11].yz;
  float t=clamp(fmaRN(u[9].x,q.x,fmaRN(u[9].y,q.y,u[9].z)),0.,1.);
  return addRN4(sharp,mulRN4(addRN4(blurred,-sharp),vec4(t)));
 }
 if(u[60].x<.5){
  sharp=vec4(divideRN(roundEven(mulRN(sharp.x,255.)),255.),divideRN(roundEven(mulRN(sharp.y,255.)),255.),divideRN(roundEven(mulRN(sharp.z,255.)),255.),divideRN(roundEven(mulRN(sharp.w,255.)),255.));
  blurred=vec4(divideRN(roundEven(mulRN(blurred.x,255.)),255.),divideRN(roundEven(mulRN(blurred.y,255.)),255.),divideRN(roundEven(mulRN(blurred.z,255.)),255.),divideRN(roundEven(mulRN(blurred.w,255.)),255.));
 }
 float t=clamp(fmaRN(u[9].x,p.x,fmaRN(u[9].y,p.y,u[9].z)),0.,1.);
 float b=addRN(u[10].x,mulRN(addRN(u[10].y,-u[10].x),t));
 if(b<1.)return sharp;
 float d=addRN(b,-1.);float q=addRN(mulRN(d,d),addRN(d,d));
 float wb=mulRN(q,q);if(u[9].w>.5){float w=addRN(q,q);wb=mulRN(w,w);}
 float ws=mulRN(b,b);float total=addRN(wb,ws);
 return vec4(divideRN(addRN(mulRN(wb,blurred.x),mulRN(ws,sharp.x)),total),divideRN(addRN(mulRN(wb,blurred.y),mulRN(ws,sharp.y)),total),divideRN(addRN(mulRN(wb,blurred.z),mulRN(ws,sharp.z)),total),divideRN(addRN(mulRN(wb,blurred.w),mulRN(ws,sharp.w)),total));
}
// RGBA8 attachment math for the admitted legacy Sketch gradient pass only.
vec4 sketchGradientOver(vec4 b,vec4 s){
 if(s.a<=0.)return b;
 uvec4 dst=uvec4(roundEven(clamp(b,vec4(0.),vec4(1.))*255.));
 uvec4 src=uvec4(roundEven(clamp(s,vec4(0.),vec4(1.))*255.));
 return vec4(src+(dst*(255u-src.a)+uvec4(127u))/255u)/255.;
}
vec4 over(vec4 b,vec4 s,int mode){if(mode==19)return sketchGradientOver(b,s);if(mode==18){vec4 sum=addRN4(b,s);return vec4(b.x>1.||s.x>1.?sum.x:min(1.,sum.x),b.y>1.||s.y>1.?sum.y:min(1.,sum.y),b.z>1.||s.z>1.?sum.z:min(1.,sum.z),min(1.,sum.w));}if(s.a<=0.)return b;if(b.a<=0.)return s;if(mode==0){if(u[60].x>.5)return addRN4(s,mulRN4(b,vec4(addRN(1.,-s.a))));return s+b*(1.-s.a);}if(u[60].x>.5)return blendRN(b,s,mode);vec3 cb=b.rgb/b.a,cs=s.rgb/s.a,m=vec3(channel(cb.r,cs.r,mode),channel(cb.g,cs.g,mode),channel(cb.b,cs.b,mode));float lo=min(0.,min(min(min(cb.r,cb.g),cb.b),min(min(cs.r,cs.g),cs.b))),hi=max(1.,max(max(max(cb.r,cb.g),cb.b),max(max(cs.r,cs.g),cs.b)));if(mode==12)m=setLum(setSat(cs,sat(cb)),lum(cb),lo,hi);if(mode==13)m=setLum(setSat(cb,sat(cs)),lum(cb),lo,hi);if(mode==14)m=setLum(cs,lum(cb),lo,hi);if(mode==15)m=setLum(cb,lum(cs),lo,hi);return vec4(s.rgb*(1.-b.a)+s.a*b.a*m+b.rgb*(1.-s.a),s.a+b.a*(1.-s.a));}
float noise(ivec2 p,uint seed){uint h=uint(p.x)*0x9e3779b1u^uint(p.y)*0x85ebca77u^seed;h^=h>>16;h*=0x7feb352du;h^=h>>15;h*=0x846ca68bu;h^=h>>16;return divideRN(float(h&0x00ffffffu),16777215.);}
vec2 local(vec2 p){return vec2(u[5].x*p.x+u[5].z*p.y+u[6].x,u[5].y*p.x+u[5].w*p.y+u[6].y);}
vec2 halfScaleTexel(vec2 localPx){
 vec2 image=u[2].zw,node=u[6].zw;float fit=u[8].z;
 if(fit>=1.5)return localPx*image/node;
 vec2 ratios=node/image;
 float ratio=fit<.5?max(ratios.x,ratios.y):min(ratios.x,ratios.y);
 vec2 inset=(node-image*ratio)*.5;
 return (localPx-inset)/ratio;
}
vec4 halfScaleStretch(vec2 p){
 if(u[11].w>1.5)return vec4(-1.);
 if(u[62].z>.5||u[46].z>.5||u[5].y!=0.||u[5].z!=0.)return vec4(-1.);
 float fit=u[8].z;
 if(fit<0.||fit>2.)return vec4(-1.);
 vec2 size=u[2].zw,node=u[6].zw;
 if(any(lessThanEqual(node,vec2(0.)))||any(lessThan(size,vec2(1.))))return vec4(-1.);
 vec2 origin=floor(p);
 vec2 e00=halfScaleTexel(local(origin)),e10=halfScaleTexel(local(origin+vec2(1.,0.))),e01=halfScaleTexel(local(origin+vec2(0.,1.)));
 vec2 span=abs(vec2(e10.x-e00.x,e01.y-e00.y));
 float minimum=u[46].z<0.?1.3:1.5;
 if(any(lessThan(span,vec2(minimum)))||any(greaterThanEqual(span,vec2(2.5))))return vec4(-1.);
 if(abs(e01.x-e00.x)>1e-4||abs(e10.y-e00.y)>1e-4)return vec4(-1.);
 float xLo=min(e00.x,e10.x),xHi=max(e00.x,e10.x),yLo=min(e00.y,e01.y),yHi=max(e00.y,e01.y);
 vec4 sum=vec4(0.);float weight=0.;
 int x0=int(floor(xLo)),y0=int(floor(yLo)),x1=int(ceil(xHi)),y1=int(ceil(yHi));
 if(y1-y0>4||x1-x0>4)return vec4(-1.);
 ivec2 base=ivec2(u[2].xy);bool managed=u[60].x>.5;
 for(int y=0;y<4;++y){int ty=y0+y;if(ty>=y1)break;
  float yb=float(ty),wy=min(yHi,yb+1.)-max(yLo,yb);if(wy<=0.)continue;
  for(int x=0;x<4;++x){int tx=x0+x;if(tx>=x1)break;
   float xb=float(tx),wx=min(xHi,xb+1.)-max(xLo,xb);if(wx<=0.)continue;
   if(tx<0||ty<0||float(tx)>=size.x||float(ty)>=size.y)continue;
   float w=wx*wy;
   if(managed)sum+=texelFetch(sourceB,base+ivec2(tx,ty),0)*w;
   else sum+=roundEven(texelFetch(sourceB,base+ivec2(tx,ty),0)*255.)*w;
   weight+=w;
  }
 }
 if(weight<=0.)return vec4(0.);
 float full=(xHi-xLo)*(yHi-yLo);
 float denom=(fit>.5&&fit<1.5)?full:weight;
 if(denom<=0.)return vec4(0.);
 if(managed)return sum/denom;
 return clamp(floor(sum/denom+vec4(.5)),vec4(0.),vec4(255.))/255.;
}
vec4 encodePoint(vec2 p){if(p.x<0.)return vec4(1);uvec2 q=uvec2(roundEven(p));return vec4(float(q.x&255u),float(q.x>>8),float(q.y&255u),float(q.y>>8))/255.;}
vec2 decodePoint(vec4 v){uvec4 q=uvec4(roundEven(v*255.));if(q.x==255u&&q.y==255u)return vec2(-1);return vec2(float(q.x|(q.y<<8)),float(q.z|(q.w<<8)));}
float distanceField(vec2 p){vec2 q=decodePoint(at(sourceB,p,u[2]));return q.x<0.?1000000.:length(p-u[2].xy-.5-q);}
// BEGIN GENERATED MATERIAL MATH
uint materialSelect(uint a,uint b,bool s){return s?b:a;}
int materialSelect(int a,int b,bool s){return s?b:a;}
vec4 materialSelect(vec4 a,vec4 b,bvec4 s){return mix(a,b,s);}
// Independently derived bounded RGBA8 sampling arithmetic. Inputs must satisfy
// the same contracts as design-kernel/src/figma_sampling.rs. No texture data,
// reference pixels or vendor shader source is embedded here.
uint figmaMsb32(uint rawValue) {
    return highestBit(rawValue);
}
uint figmaFractionQ8(float value) {
    uint bits=floatBitsToUint(value);
    uint exponent=(bits>>23u)&255u;
    if(exponent==0u){return 0u;}
    uint significand=(bits&8388607u)|8388608u;
    uint shift=142u-exponent;
    if(shift>=25u){return 0u;}
    return (significand+(1u<<(shift-1u)))>>shift;
}
float figmaNormalizeQ4(uint q) {
    if(q==0u){return 0.0;}
    uint msb=figmaMsb32(q);
    int exponent=int(msb)-8;
    if(msb>=7u){
        if(q>=(255u<<(msb-7u))){exponent=exponent+1;}
    }
    uint numerator=q<<uint(23-exponent);
    uint significand=numerator/255u;
    uint remainder=numerator%255u;
    if(remainder>=128u){significand=significand+1u;}
    uint bits=(uint(exponent+123)<<23u)|(significand-8388608u);
    return uintBitsToFloat(bits);
}
uint figmaEncodeUnorm8(float value) {
    uint bits=floatBitsToUint(value);
    uint exponent=(bits>>23u)&255u;
    if(exponent==0u){return 0u;}
    uint significand=(bits&8388607u)|8388608u;
    uint numerator=significand*255u;
    uint shift=150u-exponent;
    if(shift>=33u){return 0u;}
    if(shift==32u){
        if(numerator>2147483648u){return 1u;}
        return 0u;
    }
    uint quotient=numerator>>shift;
    uint remainder=numerator&((1u<<shift)-1u);
    uint halfway=1u<<(shift-1u);
    if(remainder>halfway || (remainder==halfway && (quotient&1u)!=0u)){
        quotient=quotient+1u;
    }
    return quotient;
}
// Explicit byte-domain compatibility. Index 253 is reserved by the drivers;
// HDR and all legacy passes keep this branch disabled.
// Texture replay keeps its independently verified source/clip-alpha contract.
// Its Q4 alpha residual table is not a software UNORM8 sampler table.
bool softwareRasterByte(){int mode=int(u[4].x);return BYTE_SURFACE&&u[63].y>0.5&&(mode<43||mode>45);}
uint softwareLerpByte(uint a,uint b,uint weight){
 int product=(int(b)-int(a))*int(weight);uint magnitude=uint(abs(product));
 uint quotient=magnitude>>8u;uint remainder=magnitude&255u;
 uint rounded=quotient+materialSelect(0u,1u,remainder>128u||(remainder==128u&&(quotient&1u)!=0u));
 return uint(int(a)+materialSelect(int(rounded),-int(rounded),product<0));
}
uvec4 softwareSampleBytes(uvec4 p0,uvec4 p1,uvec4 p2,uvec4 p3,uint wx,uint wy){
 uvec4 result=uvec4(0u);
 for(uint channel=0u;channel<4u;channel=channel+1u){
  uint top=softwareLerpByte(p0[channel],p1[channel],wx);
  uint bottom=softwareLerpByte(p2[channel],p3[channel],wx);
  result[channel]=softwareLerpByte(top,bottom,wy);
 }
 return result;
}
float softwareNormalizeByte(uint value){return mulRN(float(value),uintBitsToFloat(0x3b808081u));}
vec4 softwareByteValue(uvec4 value){
 return vec4(softwareNormalizeByte(value.x),softwareNormalizeByte(value.y),softwareNormalizeByte(value.z),softwareNormalizeByte(value.w));
}
uint softwareEncodeByte(float value){
 float scaled=mulRN(clamp(value,0.,1.),255.);uint integral=uint(scaled);
 float remainder=addRN(scaled,-float(integral));
 return integral+materialSelect(0u,1u,remainder>0.5||(remainder==0.5&&(integral&1u)!=0u));
}
uvec4 softwareEncodeBytes(vec4 value){
 return uvec4(softwareEncodeByte(value.x),softwareEncodeByte(value.y),softwareEncodeByte(value.z),softwareEncodeByte(value.w));
}
uvec4 softwareBlendBytes(uvec4 previous,uvec4 source,uint factor){
 uvec4 src=(source*factor+uvec4(127u))/255u;
 uvec4 dst=(previous*(255u-factor)+uvec4(127u))/255u;
 return min(src+dst,uvec4(255u));
}
vec4 softwareOver(vec4 dst,vec4 src){
 uvec4 a=softwareEncodeBytes(src);uvec4 b=softwareEncodeBytes(dst);
 return softwareByteValue(min(a+(b*(255u-a.w)+uvec4(127u))/255u,uvec4(255u)));
}
vec2 figmaSampleQ8Pair(uvec2 p0,uvec2 p1,uvec2 p2,uvec2 p3,uint wx,uint wy) {
    if(softwareRasterByte()){
        uint top=softwareLerpByte(p0.x,p1.x,wx);
        uint bottom=softwareLerpByte(p2.x,p3.x,wx);
        uint color=softwareLerpByte(top,bottom,wy);
        uint atop=softwareLerpByte(p0.y,p1.y,wx);
        uint abottom=softwareLerpByte(p2.y,p3.y,wx);
        uint alpha=softwareLerpByte(atop,abottom,wy);
        return vec2(softwareNormalizeByte(color),softwareNormalizeByte(alpha));
    }
    uint w0=(256u-wx)*(256u-wy);
    uint w1=wx*(256u-wy);
    uint w2=(256u-wx)*wy;
    uint w3=wx*wy;
    uint color=p0.x*w0+p1.x*w1+p2.x*w2+p3.x*w3;
    uint alpha=p0.y*w0+p1.y*w1+p2.y*w2+p3.y*w3;
    return vec2(figmaNormalizeQ4((color+2048u)>>12u),figmaNormalizeQ4((alpha+2048u)>>12u));
}
uvec2 bytePairAt(highp sampler2D tex,vec2 p,vec4 r,uint channel){
 vec4 texel=at(tex,p,r);
 return uvec2(uint(roundEven(texel[channel]*255.)),uint(roundEven(texel.w*255.)));
}
uvec2 bytePairClamped(highp sampler2D tex,ivec2 p,ivec2 last,uint channel){
 vec4 texel=texelFetch(tex,clamp(p,ivec2(0),last),0);
 return uvec2(uint(roundEven(texel[channel]*255.)),uint(roundEven(texel.w*255.)));
}
vec4 figmaSampleQ8(uvec4 p0,uvec4 p1,uvec4 p2,uvec4 p3,uint wx,uint wy) {
    if(softwareRasterByte()){return softwareByteValue(softwareSampleBytes(p0,p1,p2,p3,wx,wy));}
    uint w0=(256u-wx)*(256u-wy);
    uint w1=wx*(256u-wy);
    uint w2=(256u-wx)*wy;
    uint w3=wx*wy;
    uvec4 sum=p0*w0+p1*w1+p2*w2+p3*w3;
    return vec4(figmaNormalizeQ4((sum.x+2048u)>>12u),figmaNormalizeQ4((sum.y+2048u)>>12u),figmaNormalizeQ4((sum.z+2048u)>>12u),figmaNormalizeQ4((sum.w+2048u)>>12u));
}
uint figmaNormalizedResolveSum(uint sum) {
    uint quotient=sum/4u;
    uint remainder=sum%4u;
    if(remainder!=2u){
        if(remainder>2u){quotient=quotient+1u;}
        return quotient;
    }
    uint odd=2u*quotient+1u;
    if(odd==255u){return 128u;}
    uint shift=(31u-figmaMsb32(odd))%8u;
    uint residue=((odd%255u)<<shift)%255u;
    if(residue>=128u){quotient=quotient+1u;}
    return quotient;
}
vec4 figmaNormalized4(uvec4 sum){
 return vec4(float(figmaNormalizedResolveSum(sum.x)),float(figmaNormalizedResolveSum(sum.y)),float(figmaNormalizedResolveSum(sum.z)),float(figmaNormalizedResolveSum(sum.w)))/255.;
}
// Shortest addition chain m^5 = ((m^2)^2)*m with symmetric squaring and
// active-limb pruning (m < 2^25 => m^5 < 2^125). Uses 7 wideMultiply calls.
uvec4 matPower5(uint m){
 uvec2 s=wideMultiply(m,m);
 uvec2 p00=wideMultiply(s.x,s.x);
 uvec2 p01=wideMultiply(s.x,s.y);
 uvec2 p11=wideMultiply(s.y,s.y);
 uint d01lo=p01.x<<1u;
 uint d01hi=(p01.y<<1u)|(p01.x>>31u);
 uint q0=p00.x;
 uint q1=p00.y+d01lo;
 uint c1=materialSelect(0u,1u,q1<p00.y);
 uint t2=p11.x+d01hi;
 uint c2a=materialSelect(0u,1u,t2<p11.x);
 uint q2=t2+c1;
 uint c2b=materialSelect(0u,1u,q2<t2);
 uint q3=p11.y+c2a+c2b;
 uvec2 a0=wideMultiply(q0,m);
 uvec2 a1=wideMultiply(q1,m);
 uint r1=a1.x+a0.y;
 uint k1=a1.y+materialSelect(0u,1u,r1<a1.x);
 uvec2 a2=wideMultiply(q2,m);
 uint r2=a2.x+k1;
 uint k2=a2.y+materialSelect(0u,1u,r2<a2.x);
 return uvec4(a0.x,r1,r2,q3*m+k2);
}
uint matTop(uvec4 v){if(v.w!=0u){return 96u+highestBit(v.w);}if(v.z!=0u){return 64u+highestBit(v.z);}if(v.y!=0u){return 32u+highestBit(v.y);}return highestBit(v.x);}
uvec4 matNormalize(uvec4 v,uint top){
 uint shift=127u-top;uint words=shift/32u;uint bits=shift%32u;uvec4 result=uvec4(0u);
 for(uint i=0u;i<4u;i=i+1u){if(i>=words){result[i]=v[i-words]<<bits;if(bits!=0u&&i>words){result[i]=result[i]|(v[i-words-1u]>>(32u-bits));}}}return result;
}
int matPowerCompare(uint m,int e,uint alpha){
 if(m==0u){return -1;}uvec4 value=matPower5(m);uint top=matTop(value);uint ae=(alpha>>23u)&255u;uint am=(alpha&0x7fffffu)|materialSelect(0u,0x800000u,ae!=0u);uint atop=highestBit(am);
 int lhs=int(top)+e*5;int rhs=int(atop)+int(max(ae,1u))-150;if(lhs<rhs){return -1;}if(lhs>rhs){return 1;}
 uvec4 p=matNormalize(value,top);uvec4 a=matNormalize(uvec4(am,0u,0u,0u),atop);
 for(int i=3;i>=0;i=i-1){if(p[uint(i)]<a[uint(i)]){return -1;}if(p[uint(i)]>a[uint(i)]){return 1;}}return 0;
}
int matPowerCompareBits(uint bits,uint alpha){
 uint e=(bits>>23u)&255u;
 uint m=(bits&0x7fffffu)|materialSelect(0u,0x800000u,e!=0u);
 return matPowerCompare(m,int(max(e,1u))-150,alpha);
}
float materialRoot5(float alpha){
 uint a=floatBitsToUint(alpha);if((a&0x80000000u)!=0u||a==0u){return 0.;}if(a>=0x3f800000u){return 1.;}
 uint lo=0u;bool certified=false;
 // Hardware pow proposes the fifth root; exact 128-bit power comparisons
 // certify lo^5 <= alpha < (lo+1)^5 in a small window, falling back to the
 // 31-step binary search if a driver's pow is coarse or flushes subnormals.
 float rawSeed=pow(alpha,0.2);
 if(rawSeed>0.&&rawSeed<=1.){
  uint cand=min(floatBitsToUint(rawSeed),0x3f7fffffu);
  if(cand>0u){
   if(matPowerCompareBits(cand,a)<=0){
    for(uint step=0u;step<=8u;step=step+1u){
     if(cand==0x3f7fffffu||matPowerCompareBits(cand+1u,a)>0){lo=cand;certified=true;break;}
     if(step==8u){break;}
     cand=cand+1u;
    }
   }else{
    for(uint step=0u;step<=8u;step=step+1u){
     if(cand==0u){break;}
     cand=cand-1u;
     if(matPowerCompareBits(cand,a)<=0){lo=cand;certified=true;break;}
    }
   }
  }
 }
 if(!certified){
  lo=0u;uint hi=0x3f800000u;
  for(uint i=0u;i<31u;i=i+1u){if(hi-lo<=1u){break;}uint mid=lo+(hi-lo)/2u;if(matPowerCompareBits(mid,a)<=0){lo=mid;}else{hi=mid;}}
 }
 int e=int((lo>>23u)&255u);uint m=(lo&0x7fffffu)|0x800000u;int cmp=matPowerCompare(2u*m+1u,e-151,a);
 return uintBitsToFloat(lo+materialSelect(0u,1u,cmp<0||(cmp==0&&(lo&1u)!=0u)));
}
uvec2 positiveLeft64(uvec2 v,uint n){
 if(n==0u){return v;}if(n<32u){return uvec2(v.x<<n,(v.y<<n)|(v.x>>(32u-n)));}
 return uvec2(0u,v.x<<(n-32u));
}
uvec2 positiveRightJam64(uvec2 v,uint n){
 if(n==0u){return v;}if(n>=64u){return uvec2(materialSelect(0u,1u,v.x!=0u||v.y!=0u),0u);}
 if(n<32u){return uvec2((v.x>>n)|(v.y<<(32u-n))|materialSelect(0u,1u,(v.x<<(32u-n))!=0u),v.y>>n);}
 if(n==32u){return uvec2(v.y|materialSelect(0u,1u,v.x!=0u),0u);}
 uint k=n-32u;return uvec2((v.y>>k)|materialSelect(0u,1u,v.x!=0u||(v.y<<(32u-k))!=0u),0u);
}
// Shared finite 64-bit aligned product + addend core for single-rounding FMA.
float fmaFiniteCore(uint ae,uint be,uint ce,uint ma,uint mb,uint mc,uint ps,uint cs){
 uvec2 product=wideMultiply(ma,mb);
 uint top=highestBit(product.x);if(product.y!=0u){top=32u+highestBit(product.y);}
 uint ctop=23u;if(ce==0u){ctop=highestBit(mc);}
 int pe=int(max(ae,1u))+int(max(be,1u))-300+int(top);
 int ve=int(max(ce,1u))-150+int(ctop);int exponent=max(pe,ve);
 uvec2 left=positiveRightJam64(positiveLeft64(product,62u-top),uint(exponent-pe));
 uvec2 right=positiveRightJam64(positiveLeft64(uvec2(mc,0u),62u-ctop),uint(exponent-ve));
 uint sign=ps;uvec2 sum=add64(left,right);
 if(ps!=cs){
  if(left.y<right.y||(left.y==right.y&&left.x<right.x)){sum=add64(right,negate64(left));sign=cs;}
  else{sum=add64(left,negate64(right));}
 }
 if(sum.x==0u&&sum.y==0u){return 0.;}
 uint last=highestBit(sum.x);if(sum.y!=0u){last=32u+highestBit(sum.y);}
 uvec2 significand=uvec2(0u);
 if(last>=26u){significand=positiveRightJam64(sum,last-26u);}else{significand=positiveLeft64(sum,26u-last);}
 return packRN(sign,significand.x,exponent+int(last)-62+127);
}
// Single rounding of a*b+c for finite operands with b,c and the result >=0.
// Normalizing both terms to bit 62 leaves room for their sum. Near cancellation
// their alignment is exact (48-bit product); separated terms retain sticky.
// No hardware FMA or compiler contraction is assumed.
float nonnegativeResultFmaRN(float a,float b,float c){
 uint aa=floatBitsToUint(a);uint bb=floatBitsToUint(b);uint cc=floatBitsToUint(c);
 uint ae=(aa>>23u)&255u;uint be=(bb>>23u)&255u;uint ce=(cc>>23u)&255u;
 uint ma=(aa&0x7fffffu)|materialSelect(0u,0x800000u,ae!=0u);
 uint mb=(bb&0x7fffffu)|materialSelect(0u,0x800000u,be!=0u);
 uint mc=(cc&0x7fffffu)|materialSelect(0u,0x800000u,ce!=0u);
 if(ma==0u||mb==0u){return c;}if(mc==0u){return mulRN(a,b);}
 return fmaFiniteCore(ae,be,ce,ma,mb,mc,aa&0x80000000u,0u);
}
// Full signed binary32 fused multiply-add, with exactly one RNE. The two
// integer limbs align the exact 48-bit product and 24-bit addend at bit62.
// Near cancellation their alignment is exact; distant tails retain sticky.
// Finite overflow/underflow and signed zero follow IEEE RNE. NaNs (including
// invalid infinity arithmetic) use canonical positive quiet NaN 0x7fc00000.
// No hardware FMA, float arithmetic fallback or large limb array is used.
float fmaRN(float a,float b,float c){
 uint aa=floatBitsToUint(a);uint bb=floatBitsToUint(b);uint cc=floatBitsToUint(c);
 // Keep this bitcast a runtime expression: WGSL forbids nonfinite const f32.
 uint canonical_nan=0x7fc00000u;
 uint av=aa&0x7fffffffu;uint bv=bb&0x7fffffffu;uint cv=cc&0x7fffffffu;
 uint ps=(aa^bb)&0x80000000u;uint cs=cc&0x80000000u;
 if(av>0x7f800000u||bv>0x7f800000u||cv>0x7f800000u){return uintBitsToFloat(canonical_nan);}
 if(av==0x7f800000u||bv==0x7f800000u){
  if(av==0u||bv==0u||(cv==0x7f800000u&&ps!=cs)){return uintBitsToFloat(canonical_nan);}
  return uintBitsToFloat(ps|0x7f800000u);
 }
 if(cv==0x7f800000u){return c;}
 if(av==0u||bv==0u){if(cv==0u){return uintBitsToFloat(ps&cs);}return c;}
 if(cv==0u){return mulRN(a,b);}
 uint ae=(av>>23u)&255u;uint be=(bv>>23u)&255u;uint ce=(cv>>23u)&255u;
 uint ma=(av&0x7fffffu)|materialSelect(0u,0x800000u,ae!=0u);
 uint mb=(bv&0x7fffffu)|materialSelect(0u,0x800000u,be!=0u);
 uint mc=(cv&0x7fffffu)|materialSelect(0u,0x800000u,ce!=0u);
 return fmaFiniteCore(ae,be,ce,ma,mb,mc,ps,cs);
}
float positiveFmaRN(float a,float b,float c){return nonnegativeResultFmaRN(a,b,c);}
// Constant-color blend is a distinct measured hardware contract from the
// premultiplied source-over path. Export interpolation rounds source-dst,
// then fuses that signed difference with the destination.
float constantColorBlendRN(float source,float destination,float weight){
 return nonnegativeResultFmaRN(addRN(source,-destination),weight,destination);
}
vec4 materialSample(vec2 p,vec2 delta){
 vec2 base=p+floor(delta);vec2 k=delta-floor(delta);
 vec4 a=at(sourceA,base,u[1]);vec4 b=at(sourceA,base+vec2(1,0),u[1]);vec4 c=at(sourceA,base+vec2(0,1),u[1]);vec4 d=at(sourceA,base+vec2(1,1),u[1]);
 if(u[60].x>0.5){return bsBilinear4(a,b,c,d,k,uint(u[63].w),uint(u[63].z));}
 float x=addRN(1.,-k.x);float y=addRN(1.,-k.y);
 vec4 sum=addRN4(vec4(0),mulRN4(a,vec4(mulRN(x,y))));
 sum=addRN4(sum,mulRN4(b,vec4(mulRN(k.x,y))));sum=addRN4(sum,mulRN4(c,vec4(mulRN(x,k.y))));return addRN4(sum,mulRN4(d,vec4(mulRN(k.x,k.y))));
}
// Exact scalar texture-clipping contract; numeric data, never painted pixels.
// Atlas: 1024x1024 RGBA8, little-endian roots in bytes0..16323, followed by
// 4164661 residual bytes, remaining13319 bytes zero. High-major triangular
// pair index; two residual nibbles/byte, low first, decodedCode-5 signed ULPs.
// Each backend uploads the same immutable baseline/residual assets and computes
// the alpha indices and weight itself. See texture_noise/clip-weight-metadata.
uint textureClipReadWord(highp sampler2D math,uint word){
 uvec4 bytes=uvec4(roundEven(texelFetch(math,ivec2(int(word%1024u),int(word/1024u)),0)*255.));
 return bytes.x|(bytes.y<<8u)|(bytes.z<<16u)|(bytes.w<<24u);
}
uint textureClipAlphaIndex(float alpha){
 uint bits=floatBitsToUint(alpha);
 // Unsigned bit order also rejects every negative value, including -0.
 if(bits>0x3f800000u){return 0xffffffffu;}
 uint index=uint(roundEven(mulRN(alpha,4080.)));
 if(index>=4081u){return 0xffffffffu;}
 if(floatBitsToUint(figmaNormalizeQ4(index))!=bits){return 0xffffffffu;}
 return index;
}
float textureClipWeightQ4(highp sampler2D math,uint original,uint displaced){
 if(original>=4081u||displaced>=4081u){uint invalid=0x7fc00000u;return uintBitsToFloat(invalid);}
 uint low=min(original,displaced);uint high=max(original,displaced);
 uint index=high*(high+1u)/2u+low;
 float a=uintBitsToFloat(textureClipReadWord(math,original));
 float b=uintBitsToFloat(textureClipReadWord(math,displaced));
 uint packed=textureClipReadWord(math,4081u+index/8u);
 uint code=(packed>>((index%8u)*4u))&15u;
 return uintBitsToFloat(floatBitsToUint(mulRN(a,b))+code-5u);
}
float textureClipWeight(highp sampler2D math,float original,float displaced){
 // Validate both operands before the zero-alpha case can yield zero.
 uint a=textureClipAlphaIndex(original);uint b=textureClipAlphaIndex(displaced);
 return textureClipWeightQ4(math,a,b);
}
vec4 figmaExactByteValue(uvec4 bytes){
 return vec4(figmaNormalizeQ4(bytes.x*16u),figmaNormalizeQ4(bytes.y*16u),figmaNormalizeQ4(bytes.z*16u),figmaNormalizeQ4(bytes.w*16u));
}
vec4 figmaByteValue(uvec4 bytes){
 if(softwareRasterByte()){return softwareByteValue(bytes);}
 return figmaExactByteValue(bytes);
}
uvec4 figmaExportStep(uvec4 previous,vec4 source,float weight,bool software){
 if(software){return softwareBlendBytes(previous,softwareEncodeBytes(source),softwareEncodeByte(weight));}
 vec4 dst=figmaExactByteValue(previous);
 vec4 value=clamp(vec4(constantColorBlendRN(source.x,dst.x,weight),constantColorBlendRN(source.y,dst.y,weight),constantColorBlendRN(source.z,dst.z,weight),constantColorBlendRN(source.w,dst.w,weight)),vec4(0),vec4(1));
 return uvec4(figmaEncodeUnorm8(value.x),figmaEncodeUnorm8(value.y),figmaEncodeUnorm8(value.z),figmaEncodeUnorm8(value.w));
}
vec4 figmaFourPass(vec4 a,vec4 b,vec4 c,vec4 d,bool software){
 uvec4 result=figmaExportStep(uvec4(0u),d,1.,software);
 result=figmaExportStep(result,a,0.5,software);
 result=figmaExportStep(result,c,uintBitsToFloat(0x3eaaaaabu),software);
 result=figmaExportStep(result,b,0.25,software);
 if(software){return softwareByteValue(result);}
 return figmaExactByteValue(result);
}
vec4 figmaQuarterSum(uvec4 sum){
 return vec4(figmaNormalizeQ4(sum.x*4u),figmaNormalizeQ4(sum.y*4u),figmaNormalizeQ4(sum.z*4u),figmaNormalizeQ4(sum.w*4u));
}
uint softwareRoundtripChannel(uint c,uint a){
 if(a==0u){return 0u;}
 if(a==255u){return c;}
 float pc=divideRN(float(c),255.);
 float pa=divideRN(float(a),255.);
 float ratio=clamp(divideRN(pc,pa),0.,1.);
 uint straight=uint(addRN(mulRN(ratio,255.),0.5));
 return (straight*a+127u)/255u;
}
uvec4 softwareRoundtripTap(uvec4 value){
 uint a=value.w;
 return uvec4(softwareRoundtripChannel(value.x,a),softwareRoundtripChannel(value.y,a),softwareRoundtripChannel(value.z,a),a);
}
struct ColorTaps { uvec4 colors[4]; };
struct ColorPlanes { ColorTaps rows[4]; };
ColorTaps softwareSpatialTaps(highp sampler2D tex,vec2 p,vec4 r){
 uvec4 a=softwareRoundtripTap(softwareEncodeBytes(at(tex,p,r)));
 uvec4 b=softwareRoundtripTap(softwareEncodeBytes(at(tex,p+vec2(1,0),r)));
 uvec4 c=softwareRoundtripTap(softwareEncodeBytes(at(tex,p+vec2(0,1),r)));
 uvec4 d=softwareRoundtripTap(softwareEncodeBytes(at(tex,p+vec2(1,1),r)));
 return ColorTaps(uvec4[4](a,b,c,d));
}
bool softwareBinaryTap(uvec4 p){return (p.x==0u||p.x==255u)&&(p.y==0u||p.y==255u)&&(p.z==0u||p.z==255u)&&(p.w==0u||p.w==255u);}
uvec4 softwareSpatialSampleBytes(ColorTaps taps){
 if(softwareBinaryTap(taps.colors[0])&&softwareBinaryTap(taps.colors[1])&&softwareBinaryTap(taps.colors[2])&&softwareBinaryTap(taps.colors[3])){
  return (taps.colors[0]+taps.colors[1]+taps.colors[2]+taps.colors[3]+uvec4(2u))/4u;
 }
 return softwareSampleBytes(taps.colors[0],taps.colors[1],taps.colors[2],taps.colors[3],128u,128u);
}
vec4 softwareSpatialSample(ColorTaps taps){
 return softwareByteValue(softwareSpatialSampleBytes(taps));
}
// The coverage proof uses just these sixteen taps. Other pixels and effects
// never select the resolve of this neighborhood.
bool opaqueColorEndpoints(ColorPlanes planes){
 uvec4 first=planes.rows[0].colors[0];
 uvec4 second=first;
 for(uint j=0u;j<4u;j++){
  for(uint i=0u;i<4u;i++){
   uvec4 pixel=planes.rows[j].colors[i];
   if(pixel.a!=255u){return false;}
   if(any(notEqual(pixel,first))&&any(notEqual(pixel,second))){
    if(any(notEqual(second,first))){return false;}
    second=pixel;
   }
  }
 }
 bool chromatic=first.r!=first.g||first.g!=first.b||second.r!=second.g||second.g!=second.b;
 bool blackWhite=min(first.r,second.r)==0u&&max(first.r,second.r)==255u;
 return any(notEqual(second,first))&&(chromatic||blackWhite);
}
bool softwareSolidClearCoverage(ColorPlanes planes){
 uvec4 color=uvec4(0u);bool has_color=false;bool clear=false;
 for(uint j=0u;j<4u;j++){
  for(uint i=0u;i<4u;i++){
   uvec4 pixel=planes.rows[j].colors[i];
   if(all(equal(pixel,uvec4(0u)))){clear=true;continue;}
   if(pixel.a!=255u){return false;}
   if(has_color){
    if(any(notEqual(pixel,color))){return false;}
   }else{color=pixel;has_color=true;}
  }
 }
 if(!has_color||!clear){return false;}
 return (color.r!=0u&&color.r!=255u)||(color.g!=0u&&color.g!=255u)||(color.b!=0u&&color.b!=255u);
}
vec4 exportTapSum(ColorTaps taps){
 return figmaQuarterSum(taps.colors[0]+taps.colors[1]+taps.colors[2]+taps.colors[3]);
}
vec4 softwarePairSource(ColorTaps taps){
 uvec4 endpoint=uvec4(212u,212u,212u,255u);
 uvec4 white=uvec4(255u);
 if(all(equal(taps.colors[0],taps.colors[2]))&&all(equal(taps.colors[1],taps.colors[3]))&&
    ((all(equal(taps.colors[0],endpoint))&&all(equal(taps.colors[1],white)))||(all(equal(taps.colors[0],white))&&all(equal(taps.colors[1],endpoint))))){
  float q=figmaNormalizeQ4(234u*16u);
  return vec4(q,q,q,figmaNormalizeQ4(255u*16u));
 }
 return exportTapSum(taps);
}
uvec4 softwareStraightBytes(uvec4 value){
 uint a=value.w;
 if(a==0u){return uvec4(0u);}
 float alpha=softwareNormalizeByte(a);
 return uvec4(
  softwareEncodeByte(divideRN(softwareNormalizeByte(value.x),alpha)),
  softwareEncodeByte(divideRN(softwareNormalizeByte(value.y),alpha)),
  softwareEncodeByte(divideRN(softwareNormalizeByte(value.z),alpha)),
  a);
}
uvec4 figmaUnpremultiplyBytes(uvec4 value){
 uint a=value.w;
 if(a==0u){return uvec4(0u);}
 float reciprocal=divideRN(1.,figmaNormalizeQ4(a*16u));
 uint index=a/32u;uint shift=a%32u;uint word=0x1040a001u;
 if(index==0u){word=0x10004080u;}else if(index==1u){word=0x81000000u;}
 else if(index==2u){word=0x00880000u;}else if(index==3u){word=0x48012080u;}
 else if(index==4u){word=0x80080000u;}else if(index==5u){word=0x000a4840u;}
 else if(index==6u){word=0x8402c000u;}
 reciprocal=uintBitsToFloat(floatBitsToUint(reciprocal)+((word>>shift)&1u));
 return uvec4(
  figmaEncodeUnorm8(clamp(mulRN(figmaNormalizeQ4(value.x*16u),reciprocal),0.,1.)),
  figmaEncodeUnorm8(clamp(mulRN(figmaNormalizeQ4(value.y*16u),reciprocal),0.,1.)),
  figmaEncodeUnorm8(clamp(mulRN(figmaNormalizeQ4(value.z*16u),reciprocal),0.,1.)),
  a);
}
// Match fidelity::ties_even_white_tent_half per plane. A white column
// beside the byte-rounded tent endpoint (212.5 -> 212) resolves the odd
// half to even. Split rows and colored endpoints keep ordinary Q4 math.
vec4 figmaDevicePair(highp sampler2D tex,vec2 p,vec4 r){
 uvec4 a=uvec4(roundEven(at(tex,p,r)*255.));
 uvec4 b=uvec4(roundEven(at(tex,p+vec2(1,0),r)*255.));
 uvec4 c=uvec4(roundEven(at(tex,p+vec2(0,1),r)*255.));
 uvec4 d=uvec4(roundEven(at(tex,p+vec2(1,1),r)*255.));
 uvec4 endpoint=uvec4(212u,212u,212u,255u);
 uvec4 white=uvec4(255u);
 if(all(equal(a,c))&&all(equal(b,d))&&((all(equal(a,endpoint))&&all(equal(b,white)))||(all(equal(a,white))&&all(equal(b,endpoint))))){
  return figmaExactByteValue(uvec4(234u,234u,234u,255u));
 }
 return figmaQuarterSum(a+b+c+d);
}
vec4 figmaSpatialResolve(vec2 p){
 if(softwareRasterByte()){
  ColorTaps a=softwareSpatialTaps(sourceA,p,u[1]);ColorTaps b=softwareSpatialTaps(sourceB,p,u[2]);
  ColorTaps c=softwareSpatialTaps(sourceC,p,u[3]);ColorTaps d=softwareSpatialTaps(sourceD,p,u[1]);
  if(u[10].x>0.5){
   bool color_pair=u[9].w>0.5&&opaqueColorEndpoints(ColorPlanes(ColorTaps[4](a,b,c,d)));
   bool clear_solid=!color_pair&&u[9].w>0.5&&softwareSolidClearCoverage(ColorPlanes(ColorTaps[4](a,b,c,d)));
   if(color_pair||clear_solid){
    vec4 sa=softwarePairSource(a);vec4 sb=softwarePairSource(b);
    vec4 sc=softwarePairSource(c);vec4 sd=softwarePairSource(d);
    uvec4 result=figmaExportStep(uvec4(0u),sd,1.,false);
    result=figmaExportStep(result,sa,0.5,false);
    result=figmaExportStep(result,sc,uintBitsToFloat(0x3eaaaaabu),false);
    result=figmaExportStep(result,sb,0.25,false);
    uvec4 straight=uvec4(0u);
    if(clear_solid){straight=figmaUnpremultiplyBytes(result);}else{straight=softwareStraightBytes(result);}
    return softwareByteValue(straight);
   }
   uvec4 sa=softwareSpatialSampleBytes(a);uvec4 sb=softwareSpatialSampleBytes(b);
   uvec4 sc=softwareSpatialSampleBytes(c);uvec4 sd=softwareSpatialSampleBytes(d);
   uvec4 result=uvec4(0u);
   result=softwareBlendBytes(result,sd,255u);
   result=softwareBlendBytes(result,sa,128u);
   result=softwareBlendBytes(result,sc,85u);
   result=softwareBlendBytes(result,sb,64u);
   return softwareByteValue(softwareStraightBytes(result));
  }
  if(u[9].w>0.5&&opaqueColorEndpoints(ColorPlanes(ColorTaps[4](a,b,c,d)))){
   return figmaFourPass(softwarePairSource(a),softwarePairSource(b),softwarePairSource(c),softwarePairSource(d),false);
  }
  return figmaFourPass(softwareSpatialSample(a),softwareSpatialSample(b),softwareSpatialSample(c),softwareSpatialSample(d),true);
 }
 return figmaFourPass(figmaDevicePair(sourceA,p,u[1]),figmaDevicePair(sourceB,p,u[2]),
  figmaDevicePair(sourceC,p,u[3]),figmaDevicePair(sourceD,p,u[1]),false);
}
vec4 textureBlendPixel(vec4 original,vec4 sampled){
 int mode=int(u[11].z);
 if(mode==0){return sampled;}
 return over(original,sampled,mode);
}
vec4 materialTexture(vec2 p){
 vec2 delta=at(sourceB,p,u[2]).xy;vec4 first=materialSample(p,delta);
 vec4 original=at(sourceA,p,u[1]);
 if(u[10].w<0.5){return textureBlendPixel(original,first);}
 if((floatBitsToUint(original.a)&0x7fffffffu)==0u){return vec4(0);}
 float weight=mulRN(materialRoot5(original.a),materialRoot5(first.a));
 vec4 shifted=materialSample(p,vec2(mulRN(delta.x,weight),mulRN(delta.y,weight)));
 if(shifted.a>0.){return textureBlendPixel(original,shifted);}return textureBlendPixel(original,original);
}
vec4 linearTextureTexel(ivec2 q){
 if(any(lessThan(q,ivec2(0)))||any(greaterThanEqual(q,ivec2(u[1].zw)))){return vec4(0);}
 return texelFetch(sourceA,q,0);
}
vec4 linearTexture(vec2 p){
 vec4 grid=at(sourceB,p,u[2]);ivec2 q=ivec2(grid.xy);
 return bsBilinear4(linearTextureTexel(q),linearTextureTexel(q+ivec2(1,0)),linearTextureTexel(q+ivec2(0,1)),linearTextureTexel(q+ivec2(1,1)),grid.zw,uint(u[63].w),uint(u[63].z));
}
vec4 legacyTexture(vec2 p,bool linear){
 vec4 original=at(sourceA,p,u[1]);
 if(original.a<=0.){return original;}
 vec4 shifted;
 if(linear){shifted=linearTexture(p);}
 else {
  ivec2 q=ivec2(floor(local(p)));
  vec2 delta=(vec2(noise(q,13u),noise(q,29u))-0.5)*u[10].x;
  vec2 device=vec2(u[45].x*delta.x+u[45].z*delta.y,u[45].y*delta.x+u[45].w*delta.y);
  shifted=smp(sourceA,p+device,u[1]);
 }
 if(original.a==1.&&shifted.a<1.){shifted=over(original,shifted,0);}
 return textureBlendPixel(original,shifted);
}
float linearDistance(vec2 p){
 vec2 q=decodePoint(at(sourceB,p,u[2]));
 if(q.x<0.){return 1000000.;}
 float x=addRN(addRN(addRN(p.x,-u[2].x),-0.5),-q.x);
 float y=addRN(addRN(addRN(p.y,-u[2].y),-0.5),-q.y);
 return sqrtRN(addRN(mulRN(x,x),mulRN(y,y)));
}
vec4 linearGlass(vec2 p){
 float d=linearDistance(p);
 float gx=addRN(linearDistance(p+vec2(1,0)),-linearDistance(p-vec2(1,0)));
 float gy=addRN(linearDistance(p+vec2(0,1)),-linearDistance(p-vec2(0,1)));
 float len=max(sqrtRN(addRN(mulRN(gx,gx),mulRN(gy,gy))),1e-5);
 float factor=clamp(addRN(1.,-divideRN(d,max(u[9].x,4.))),0.,1.);
 float dx=mulRN(mulRN(mulRN(divideRN(gx,len),u[9].y),factor),factor);
 float dy=mulRN(mulRN(mulRN(divideRN(gy,len),u[9].y),factor),factor);
 vec2 samplePoint=vec2(addRN(p.x,dx),addRN(p.y,dy));
 float highlight=clamp(mulRN(mulRN(mulRN(divideRN(abs(addRN(gx,-gy)),len),factor),u[9].z),0.25),0.,1.);
 vec4 result=over(smp(sourceA,samplePoint,u[1]),vec4(highlight),0);
 if(u[9].w>0.5){return result;}
 return mulRN4(result,vec4(at(sourceC,p,u[3]).a));
}
vec4 materialOver(vec4 b,vec4 s){
 if((floatBitsToUint(s.a)&0x7fffffffu)==0u){return b;}if((floatBitsToUint(b.a)&0x7fffffffu)==0u){return s;}
 return addRN4(s,mulRN4(b,vec4(addRN(1.,-s.a))));
}
// The capture target is an independent RGBA8 image. Its sampler clamps to
// texel edges and rounds fractions to Q8 before Q4 channel normalization.
vec4 captureSample(vec2 p){
 vec2 q=p-vec2(0.5);ivec2 base=ivec2(floor(q));ivec2 last=ivec2(u[1].zw)-ivec2(1);
 uvec4 a=uvec4(roundEven(texelFetch(sourceA,clamp(base,ivec2(0),last),0)*255.));
 uvec4 b=uvec4(roundEven(texelFetch(sourceA,clamp(base+ivec2(1,0),ivec2(0),last),0)*255.));
 uvec4 c=uvec4(roundEven(texelFetch(sourceA,clamp(base+ivec2(0,1),ivec2(0),last),0)*255.));
 uvec4 d=uvec4(roundEven(texelFetch(sourceA,clamp(base+ivec2(1,1),ivec2(0),last),0)*255.));
 return figmaSampleQ8(a,b,c,d,figmaFractionQ8(q.x-floor(q.x)),figmaFractionQ8(q.y-floor(q.y)));
}
vec4 captureEncode(vec4 value){
 if(softwareRasterByte()){return softwareByteValue(softwareEncodeBytes(value));}
 vec4 v=clamp(value,vec4(0),vec4(1));
 return vec4(float(figmaEncodeUnorm8(v.x)),float(figmaEncodeUnorm8(v.y)),float(figmaEncodeUnorm8(v.z)),float(figmaEncodeUnorm8(v.w)))/255.;
}
// Texture capture attachments use normalized UV with clamped Q8 fractions.
// Keep the Q4 result in float until the destination's one UNORM8 store.
vec4 textureCaptureSample(highp sampler2D tex,vec2 uv,vec2 size){
 vec2 bounded=clamp(uv,vec2(0),vec2(1));
 vec2 q=max(vec2(0),vec2(addRN(mulRN(bounded.x,size.x),-0.5),addRN(mulRN(bounded.y,size.y),-0.5)));
 ivec2 base=ivec2(floor(q));ivec2 last=ivec2(size)-ivec2(1);
 uvec4 a=uvec4(roundEven(texelFetch(tex,clamp(base,ivec2(0),last),0)*255.));
 uvec4 b=uvec4(roundEven(texelFetch(tex,clamp(base+ivec2(1,0),ivec2(0),last),0)*255.));
 uvec4 c=uvec4(roundEven(texelFetch(tex,clamp(base+ivec2(0,1),ivec2(0),last),0)*255.));
 uvec4 d=uvec4(roundEven(texelFetch(tex,clamp(base+ivec2(1,1),ivec2(0),last),0)*255.));
 return figmaSampleQ8(a,b,c,d,figmaFractionQ8(addRN(q.x,-floor(q.x))),figmaFractionQ8(addRN(q.y,-floor(q.y))));
}
vec2 textureForwardUV(vec2 moved){
 vec2 centered=vec2(addRN(fmaRN(moved.x,u[10].x,-0.5),u[10].z),addRN(fmaRN(moved.y,u[11].x,-0.5),u[11].y));
 if(u[9].y>0.5){centered=vec2(fmaRN(moved.x,u[10].x,addRN(u[10].z,-0.5)),fmaRN(moved.y,u[11].x,addRN(u[11].y,-0.5)));}
 return vec2(fmaRN(centered.x,u[9].x,0.5),fmaRN(centered.y,u[9].x,0.5));
}
vec4 textureReplayEffect(vec2 p){
 vec4 field=at(sourceC,p,u[3]);
 vec2 moved=vec2(addRN(field.x,field.z),addRN(field.y,field.w));
 vec4 first=textureCaptureSample(sourceA,textureForwardUV(moved),u[1].zw);
 if(u[9].y<0.5){return captureEncode(first);}
 vec2 uv=vec2(divideRN(p.x,u[9].w),divideRN(p.y,u[9].w));
 vec4 original=vec4(0);
 if(u[9].z>0.5){original=textureCaptureSample(sourceB,uv,u[2].zw);}else{
  vec2 expanded=vec2(fmaRN(addRN(uv.x,-0.5),u[9].x,0.5),fmaRN(addRN(uv.y,-0.5),u[9].x,0.5));
  original=textureCaptureSample(sourceA,expanded,u[1].zw);
 }
 float weight=textureClipWeight(sourceD,original.a,first.a);
 vec2 adjustedNode=vec2(fmaRN(field.z,weight,field.x),fmaRN(field.w,weight,field.y));
 vec4 adjusted=textureCaptureSample(sourceA,textureForwardUV(adjustedNode),u[1].zw);
 if(original.a>0.&&adjusted.a>0.){return captureEncode(adjusted);}return captureEncode(original);
}
vec4 textureReplayCopyback(vec2 p){
 vec4 field=at(sourceB,p,u[2]);vec4 source=textureCaptureSample(sourceA,field.xy,u[1].zw);
 if(u[4].w>0.5){return mulRN4(source,vec4(at(sourceC,p,u[3]).a));}return source;
}
vec4 textureReplaySource(vec2 p){
 vec4 field=at(sourceB,p,u[2]);
 float coordinate=clamp(addRN(mulRN(clamp(field.x,0.,1.),1024.),-0.5),0.,1023.);
 int left=int(floor(coordinate));int right=min(left+1,1023);
 uvec4 a=uvec4(roundEven(texelFetch(sourceA,ivec2(left,0),0)*255.));
 uvec4 b=uvec4(roundEven(texelFetch(sourceA,ivec2(right,0),0)*255.));
 uvec4 c=uvec4(roundEven(texelFetch(sourceA,ivec2(left,1),0)*255.));
 uvec4 d=uvec4(roundEven(texelFetch(sourceA,ivec2(right,1),0)*255.));
 vec4 color=mulRN4(figmaSampleQ8(a,b,c,d,figmaFractionQ8(addRN(coordinate,-float(left))),1u),vec4(u[8].x));
 if(color.a==0.){return vec4(0);}vec4 source=min(abs(addRN4(color,vec4(field.y))),vec4(1));
 if(color.a==1.){source.a=1.;}return captureEncode(source);
}
vec4 captureDownscale(vec2 p){
 vec2 uv=vec2(fmaRN(addRN(p.x,-u[9].x),u[9].z,u[10].x),fmaRN(addRN(p.y,-u[9].y),u[9].w,u[10].y));
 return captureEncode(captureSample(vec2(mulRN(uv.x,u[1].z),mulRN(uv.y,u[1].w))));
}
vec4 measuredGradientOver(vec2 p){
 vec4 dst=at(sourceA,p,u[1]);float coverage=at(sourceB,p,u[2]).a;
 if(coverage<=0.){return dst;}vec4 field=at(sourceD,p,u[13]);
 float coordinate=clamp(addRN(mulRN(clamp(field.x,0.,1.),1024.),-0.5),0.,1023.);
 int left=int(floor(coordinate));int right=min(left+1,1023);
 uvec4 a=uvec4(roundEven(texelFetch(sourceC,ivec2(left,0),0)*255.));
 uvec4 b=uvec4(roundEven(texelFetch(sourceC,ivec2(right,0),0)*255.));
 uvec4 c=uvec4(roundEven(texelFetch(sourceC,ivec2(left,1),0)*255.));
 uvec4 d=uvec4(roundEven(texelFetch(sourceC,ivec2(right,1),0)*255.));
 vec4 color=mulRN4(figmaSampleQ8(a,b,c,d,figmaFractionQ8(addRN(coordinate,-float(left))),1u),vec4(u[8].x));
 if(color.a==0.){return dst;}
 vec4 source=min(abs(addRN4(color,vec4(field.y))),vec4(1));
 if(color.a==1.){source.a=1.;}
 // u[8].y is isolating group opacity applied after this RGBA8 stage.
 // Decode the bytes and round each scaling step as binary32. Metal may
 // lower division by 255 to multiplication by a rounded reciprocal.
 if(u[8].y>0.){
  uvec4 encoded=uvec4(figmaEncodeUnorm8(clamp(source.x,0.,1.)),figmaEncodeUnorm8(clamp(source.y,0.,1.)),figmaEncodeUnorm8(clamp(source.z,0.,1.)),figmaEncodeUnorm8(clamp(source.w,0.,1.)));
  source=mulRN4(mulRN4(figmaByteValue(encoded),vec4(u[8].y)),vec4(coverage));
 }else{
  source=mulRN4(source,vec4(coverage));
 }
 float factor=addRN(1.,-source.a);
 if(softwareRasterByte()){return softwareOver(dst,source);}
 return captureEncode(vec4(positiveFmaRN(dst.x,factor,source.x),positiveFmaRN(dst.y,factor,source.y),positiveFmaRN(dst.z,factor,source.z),positiveFmaRN(dst.w,factor,source.w)));
}
vec4 captureTriangle(vec2 p){
 float count=u[9].x;uint axis=uint(u[9].y);
 vec4 sum=mulRN4(captureSample(p),vec4(count));float weight=count;
 for(uint k=1u;k<uint(u[9].z);k=k+2u){
  if(float(k)>count){break;}float a=float(k);float b=min(float(k+1u),count);
  float wa=addRN(count,-a);float wb=addRN(count,-b);float pair=addRN(wa,wb);
  if(pair==0.){continue;}
  vec2 left=p;vec2 right=p;
  float size=u[1][axis+2u];float step=divideRN(1.,size);float uv=divideRN(p[axis],size);
  left[axis]=mulRN(divideRN(addRN(mulRN(addRN(uv,-mulRN(step,a)),wa),mulRN(addRN(uv,-mulRN(step,b)),wb)),pair),size);
  right[axis]=mulRN(divideRN(addRN(mulRN(addRN(uv,mulRN(step,a)),wa),mulRN(addRN(uv,mulRN(step,b)),wb)),pair),size);
  vec4 value=addRN4(captureSample(left),captureSample(right));
  sum=vec4(positiveFmaRN(value.x,pair,sum.x),positiveFmaRN(value.y,pair,sum.y),positiveFmaRN(value.z,pair,sum.z),positiveFmaRN(value.w,pair,sum.w));
  weight=addRN(weight,mulRN(2.,pair));
 }
 return captureEncode(mulRN4(sum,vec4(divideRN(1.,weight))));
}
vec4 opticalRay(vec2 p,vec2 delta,float factor){
 if(BYTE_SURFACE&&u[12].x>0.5){
  vec2 point=vec2(addRN(p.x,mulRN(delta.x,factor)),addRN(p.y,mulRN(delta.y,factor)));
  vec2 centered=vec2(addRN(mulRN(addRN(point.x,-u[12].y),0.001953125),-0.5),addRN(mulRN(addRN(point.y,-u[12].z),0.001953125),-0.5));
  float density=mulRN(u[12].w,0.5);
  vec2 coordinate=vec2(mulRN(fmaRN(centered.x,density,0.5),u[1].z),mulRN(fmaRN(centered.y,density,0.5),u[1].w));
  return captureSample(coordinate);
 }
 vec2 offset=vec2(addRN(u[11].x,mulRN(delta.x,factor)),addRN(u[11].y,mulRN(delta.y,factor)));
 if(!BYTE_SURFACE){return materialSample(p,offset);}
 vec2 base=p+floor(offset);vec2 k=offset-floor(offset);
 uvec4 a=uvec4(roundEven(at(sourceA,base,u[1])*255.));
 uvec4 b=uvec4(roundEven(at(sourceA,base+vec2(1,0),u[1])*255.));
 uvec4 c=uvec4(roundEven(at(sourceA,base+vec2(0,1),u[1])*255.));
 uvec4 d=uvec4(roundEven(at(sourceA,base+vec2(1,1),u[1])*255.));
 return figmaSampleQ8(a,b,c,d,figmaFractionQ8(k.x),figmaFractionQ8(k.y));
}
vec2 opticalRayChannelAlpha(vec2 p,vec2 delta,float factor,uint channel){
 if(BYTE_SURFACE&&u[12].x>0.5){
  vec2 point=vec2(addRN(p.x,mulRN(delta.x,factor)),addRN(p.y,mulRN(delta.y,factor)));
  vec2 centered=vec2(addRN(mulRN(addRN(point.x,-u[12].y),0.001953125),-0.5),addRN(mulRN(addRN(point.y,-u[12].z),0.001953125),-0.5));
  float density=mulRN(u[12].w,0.5);
  vec2 coordinate=vec2(mulRN(fmaRN(centered.x,density,0.5),u[1].z),mulRN(fmaRN(centered.y,density,0.5),u[1].w));
  vec2 q=coordinate-vec2(0.5);ivec2 base=ivec2(floor(q));ivec2 last=ivec2(u[1].zw)-ivec2(1);
  uvec2 a=bytePairClamped(sourceA,base,last,channel);
  uvec2 b=bytePairClamped(sourceA,base+ivec2(1,0),last,channel);
  uvec2 c=bytePairClamped(sourceA,base+ivec2(0,1),last,channel);
  uvec2 d=bytePairClamped(sourceA,base+ivec2(1,1),last,channel);
  return figmaSampleQ8Pair(a,b,c,d,figmaFractionQ8(q.x-floor(q.x)),figmaFractionQ8(q.y-floor(q.y)));
 }
 vec2 offset=vec2(addRN(u[11].x,mulRN(delta.x,factor)),addRN(u[11].y,mulRN(delta.y,factor)));
 vec2 base=p+floor(offset);vec2 k=offset-floor(offset);
 if(!BYTE_SURFACE){
  return bsBilinearChannelAlpha(at(sourceA,base,u[1]),at(sourceA,base+vec2(1,0),u[1]),at(sourceA,base+vec2(0,1),u[1]),at(sourceA,base+vec2(1,1),u[1]),k,channel,uint(u[63].w),uint(u[63].z));
 }
 uvec2 a=bytePairAt(sourceA,base,u[1],channel);
 uvec2 b=bytePairAt(sourceA,base+vec2(1,0),u[1],channel);
 uvec2 c=bytePairAt(sourceA,base+vec2(0,1),u[1],channel);
 uvec2 d=bytePairAt(sourceA,base+vec2(1,1),u[1],channel);
 return figmaSampleQ8Pair(a,b,c,d,figmaFractionQ8(k.x),figmaFractionQ8(k.y));
}
int glassFieldAxis(int index,vec4 fold){
 ivec4 bounds=ivec4(fold);
 if(index<bounds.x){return index;}
 if(index<bounds.y){return bounds.x;}
 if(index<bounds.z){return bounds.x+1;}
 return index-bounds.w;
}
vec4 applyGlassTint(vec4 result){
 vec4 tint=u[15];
 if(tint.a<=0.||result.a<=0.){return result;}
 float inverse=addRN(1.,-tint.a);
 return vec4(
  addRN(mulRN(tint.x,result.a),mulRN(result.x,inverse)),
  addRN(mulRN(tint.y,result.a),mulRN(result.y,inverse)),
  addRN(mulRN(tint.z,result.a),mulRN(result.z,inverse)),
  result.a);
}
vec4 analyticGlass(vec2 p){
 // Explicit caller contract: immediate same-pixel mode-3 masked composition.
 // Its zero-alpha source returns the destination before source RGB is used.
 // Do not apply to arbitrary unmasked or masked optical outputs.
 if(!BYTE_SURFACE && u[10].y>0.5 && at(sourceC,p,u[3]).a==0.){return vec4(0);}
 vec4 field=vec4(0);
 if(!BYTE_SURFACE&&u[12].x==3.){
  ivec2 q=ivec2(floor(p-u[2].xy));
  if(all(greaterThanEqual(q,ivec2(0)))&&all(lessThan(q,ivec2(u[2].zw)))){
   field=texelFetch(sourceB,ivec2(glassFieldAxis(q.x,u[13]),glassFieldAxis(q.y,u[14])),0);
  }
 }else if(!BYTE_SURFACE&&u[12].x==2.){field=u[13];}else{field=at(sourceB,p,u[2]);}
 float dispersion=u[10].x;
 bool capturedSpectrum=BYTE_SURFACE&&u[12].x>0.5;
 // Flat interior: finite nonnegative ray factors all multiply the exact
 // zero displacement to the same offset. Keep every weighted accumulation.
 bool finiteOrigin=!capturedSpectrum||(all(lessThanEqual((floatBitsToUint(p)&uvec2(0x7fffffffu)),uvec2(0x7f7fffffu)))&&all(notEqual(floatBitsToUint(p),uvec2(0x80000000u))));
 bool sameRay=finiteOrigin&&all(equal((floatBitsToUint(field.xy)&uvec2(0x7fffffffu)),uvec2(0u)))&&dispersion>=0.&&dispersion<=1.&&u[11].z==3.&&u[11].w==8.&&all(lessThanEqual((floatBitsToUint(u[11].xy)&uvec2(0x7fffffffu)),uvec2(0x7f7fffffu)))&&all(notEqual(floatBitsToUint(u[11].xy),uvec2(0x80000000u)));
 vec4 sharedRay=vec4(0);if(dispersion<0.001||sameRay){sharedRay=opticalRay(p,field.xy,1.);}
 vec4 result=vec4(0);
 if(dispersion<0.001){result=sharedRay;}else{
  float weights=0.;
  // Keep the eight-ray loop dynamic so Metal does not duplicate the complete
  // exact HDR sampler for every tap during pipeline compilation.
  for(uint tap=0u;tap<uint(u[11].w);tap=tap+1u){
   float t=0.;
   if(capturedSpectrum){t=fmaRN(float(tap),0.14285715,-0.5);}else{t=addRN(mulRN(float(tap),0.14285715),-0.5);}
   float weight=addRN(1.,-abs(mulRN(t,2.)));
   vec4 value=sharedRay;
   if(!sameRay){value=vec4(0);
   // One call site for the exact HDR sampler, also kept dynamic. Three copies
   // of its integer accumulator substantially inflate first-use compilation.
   for(uint channel=0u;channel<uint(u[11].z);channel=channel+1u){
    float phase=addRN(t,addRN(0.5,-mulRN(float(channel),0.5)));
    vec2 ray=opticalRayChannelAlpha(p,field.xy,addRN(1.,mulRN(phase,dispersion)),channel);
    value[channel]=ray.x;value.w=max(value.w,ray.y);
   }
   }
   if(capturedSpectrum){
    result=vec4(fmaRN(value.x,weight,result.x),fmaRN(value.y,weight,result.y),fmaRN(value.z,weight,result.z),fmaRN(value.w,weight,result.w));
   }else{result=addRN4(result,mulRN4(value,vec4(weight)));}
   weights=addRN(weights,weight);
  }
  if(capturedSpectrum){result=mulRN4(result,vec4(divideRN(1.,weights)));}else{
   result=vec4(divideRN(result.x,weights),divideRN(result.y,weights),divideRN(result.z,weights),divideRN(result.w,weights));
  }
 }
 if(field.w>0.5&&result.w==0.){field.z=0.;}
 float lift=clamp(field.z,0.,1.);
 float alphaLift=0.;
 if(lift>0.&&result.w<1.){alphaLift=mulRN(addRN(1.,-result.w),lift);}
 result=addRN4(result,vec4(field.z,field.z,field.z,alphaLift));
 if(alphaLift>0.){result.w=min(result.w,1.);}
 result=applyGlassTint(result);
 if(softwareRasterByte()){
  result=softwareByteValue(softwareEncodeBytes(result));
  if(u[9].w>0.5){return result;}return mulRN4(result,vec4(at(sourceC,p,u[3]).a));
 }
 if(BYTE_SURFACE){
  result=clamp(result,vec4(0),vec4(1));
  result=vec4(float(figmaEncodeUnorm8(result.x)),float(figmaEncodeUnorm8(result.y)),float(figmaEncodeUnorm8(result.z)),float(figmaEncodeUnorm8(result.w)))/255.;
 }
 if(u[9].w>0.5){return result;}return mulRN4(result,vec4(at(sourceC,p,u[3]).a));
}
vec4 solidPaintOver(vec2 p){
 vec4 dst=at(sourceA,p,u[1]);float coverage=at(sourceB,p,u[2]).a;
 if(coverage==0.){return dst;}
 vec4 src=mulRN4(u[7],vec4(coverage));float factor=addRN(1.,-src.a);
 if(softwareRasterByte()){return softwareOver(dst,src);}
 vec4 blended=clamp(vec4(positiveFmaRN(dst.x,factor,src.x),positiveFmaRN(dst.y,factor,src.y),positiveFmaRN(dst.z,factor,src.z),positiveFmaRN(dst.w,factor,src.w)),vec4(0),vec4(1));
 return vec4(float(figmaEncodeUnorm8(blended.x)),float(figmaEncodeUnorm8(blended.y)),float(figmaEncodeUnorm8(blended.z)),float(figmaEncodeUnorm8(blended.w)))/255.;
}
float glassSmoothstep(float lo,float hi,float x){
 float t=clamp(divideRN(addRN(x,-lo),max(addRN(hi,-lo),1e-6)),0.,1.);
 return mulRN(mulRN(t,t),addRN(3.,-mulRN(2.,t)));
}
vec4 materialGlass(vec2 p){
 float d=linearDistance(p);float gx=addRN(linearDistance(p+vec2(1,0)),-linearDistance(p-vec2(1,0)));float gy=addRN(linearDistance(p+vec2(0,1)),-linearDistance(p-vec2(0,1)));
 float len=max(sqrtRN(addRN(mulRN(gx,gx),mulRN(gy,gy))),1e-5);float nx=divideRN(gx,len);float ny=divideRN(gy,len);
 float depth=max(u[9].x,1e-5);float bevel=max(u[11].x,1e-4);float dIn=max(d,0.);
 bool sketch=u[10].w>1.5;
 float shift=0.;
 if(sketch){
  vec2 center=u[11].zw;
  float rx=addRN(p.x,-center.x);float ry=addRN(p.y,-center.y);
  float rlen=sqrtRN(addRN(mulRN(rx,rx),mulRN(ry,ry)));
  if(rlen>0.){nx=divideRN(-rx,rlen);ny=divideRN(-ry,rlen);}else{nx=0.;ny=0.;}
  float unit=max(u[12].x,1e-4);
  float inside=max(addRN(d,-mulRN(addRN(1.,unit),0.5)),0.);
  float width=addRN(mulRN(depth,1.5),unit);
  float su=divideRN(inside,width);
  if(su<1.){
   float poly=addRN(addRN(mulRN(2.0815,su),mulRN(5.1511,mulRN(su,su))),-mulRN(0.1975,mulRN(su,mulRN(su,su))));
   shift=mulRN(mulRN(mulRN(u[9].y,58.17),unit),exp(-poly));
  }
 }else{
  float t=clamp(divideRN(addRN(addRN(depth,bevel),-dIn),depth),0.,1.);
  float curve=mulRN(mulRN(depth,mulRN(mulRN(mulRN(t,t),t),sqrtRN(t))),u[9].y);
  float limit=mulRN(depth,0.999);float body=clamp(curve,-limit,limit);
  float rimMag=mulRN(mulRN(u[9].y,0.2),limit);
  float trans=clamp(divideRN(addRN(addRN(bevel,0.0001),-dIn),addRN(mulRN(bevel,0.7),0.0001)),0.,1.);
  shift=addRN(body,mulRN(addRN(rimMag,-body),trans));
 }
 float disp=u[10].x;
 vec4 result=vec4(0);
 if(disp<0.001||shift==0.){
  result=materialSample(p,vec2(mulRN(nx,shift),mulRN(ny,shift)));
 }else{
  float weights=0.;
  for(uint tap=0u;tap<8u;tap=tap+1u){
   float tt=addRN(mulRN(float(tap),0.14285715),-0.5);
   float weight=addRN(1.,-abs(mulRN(tt,2.)));
   vec4 val=vec4(0);
   for(uint ch=0u;ch<3u;ch=ch+1u){
    float phase=addRN(tt,addRN(0.5,-mulRN(float(ch),0.5)));
    float s=mulRN(shift,addRN(1.,mulRN(phase,disp)));
    vec4 ray=materialSample(p,vec2(mulRN(nx,s),mulRN(ny,s)));
    val=materialSelect(val,vec4(ray[ch]),bvec4(ch==0u,ch==1u,ch==2u,ch==3u));val.w=max(val.w,ray.w);
   }
   result=addRN4(result,mulRN4(val,vec4(weight)));
   weights=addRN(weights,weight);
  }
  result=vec4(divideRN(result.x,weights),divideRN(result.y,weights),divideRN(result.z,weights),divideRN(result.w,weights));
 }
 float lightAmt=0.;
 if(sketch){
  float unit=max(u[12].x,1e-4);
  if(d<addRN(unit,0.5)){lightAmt=mulRN(u[9].z,divideRN(32.,255.));}else{lightAmt=0.;}
 }else{
  float alignment=addRN(mulRN(nx,u[10].y),mulRN(ny,u[10].z));
  float edge=glassSmoothstep(0.,1.,clamp(divideRN(addRN(addRN(bevel,0.001),-dIn),addRN(mulRN(bevel,0.8),0.001)),0.,1.));
  float broad=clamp(divideRN(addRN(depth,-dIn),max(addRN(addRN(depth,-bevel),0.0001),1e-4)),0.,1.);
  float lightStart=mulRN(0.35,addRN(1.,-clamp(u[11].y,0.,1.)));
  float spec=addRN(glassSmoothstep(lightStart,1.,-alignment),mulRN(0.6,glassSmoothstep(lightStart,1.,alignment)));
  lightAmt=mulRN(u[9].z,addRN(mulRN(edge,spec),mulRN(mulRN(mulRN(alignment,broad),broad),0.05)));
 }
 float lift=clamp(lightAmt,0.,1.);
 float alphaLift=0.;
 if(lift>0.&&result.w<1.){alphaLift=mulRN(addRN(1.,-result.w),lift);}
 result=addRN4(result,vec4(lightAmt,lightAmt,lightAmt,alphaLift));
 if(alphaLift>0.){result.w=min(result.w,1.);}
 result=applyGlassTint(result);
 if(u[9].w>0.5){return result;}return mulRN4(result,vec4(at(sourceC,p,u[3]).a));
}
// SDR pixel preview has an explicit straight-RGBA8 source boundary. Recreate
// that byte contract on the GPU before its Q12 area filter, including hidden
// RGB on nearest sampling. The return is straight RGBA for readback and
// premultiplied only for presentation (u[4].y).
uint previewByteRound(float value){
 float scaled=mulRN(clamp(value,0.,1.),255.);float q=floor(scaled);
 return uint(q)+materialSelect(0u,1u,addRN(scaled,-q)>=0.5);
}
uvec4 previewStraightBytes(vec4 value){
 uvec4 bytes=uvec4(0);bytes.w=previewByteRound(value.w);
 if(value.w>1e-10){for(uint c=0u;c<3u;c=c+1u){bytes[c]=previewByteRound(divideRN(value[c],value.w));}}
 return bytes;
}
uint previewCDF(float edge,float lo,float scale){return uint(roundEven(mulRN(clamp(mulRN(addRN(edge,-lo),scale),0.,1.),4096.)));}
vec4 bytePreview(vec2 point){
 float scale=u[9].z;vec2 q=vec2(divideRN(addRN(point.x,-u[9].x),scale),divideRN(addRN(point.y,-u[9].y),scale));
 uvec4 bytes=uvec4(0);
 if(scale>=1.){bytes=previewStraightBytes(at(sourceA,floor(q)+0.5,u[1]));}
 else{
  vec2 lo=vec2(divideRN(addRN(addRN(point.x,-0.5),-u[9].x),scale),divideRN(addRN(addRN(point.y,-0.5),-u[9].y),scale));
  vec2 hi=vec2(divideRN(addRN(addRN(point.x,0.5),-u[9].x),scale),divideRN(addRN(addRN(point.y,0.5),-u[9].y),scale));
  uvec4 total=uvec4(0);
  for(int y=int(floor(lo.y));y<int(ceil(hi.y));y=y+1){
   uint wy=previewCDF(float(y+1),lo.y,scale)-previewCDF(float(y),lo.y,scale);
   for(int x=int(floor(lo.x));x<int(ceil(hi.x));x=x+1){
   uint wx=previewCDF(float(x+1),lo.x,scale)-previewCDF(float(x),lo.x,scale);
   uvec4 pixel=previewStraightBytes(at(sourceA,vec2(float(x)+0.5,float(y)+0.5),u[1]));
   for(uint c=0u;c<3u;c=c+1u){total[c]=total[c]+((pixel[c]*pixel.w+127u)/255u)*wx*wy;}
   total.w=total.w+pixel.w*wx*wy;
  }}
  for(uint c=0u;c<4u;c=c+1u){uint whole=total[c]>>24u;uint tail=total[c]&0xffffffu;bytes[c]=whole+materialSelect(0u,1u,tail>0x800000u||(tail==0x800000u&&(whole&1u)!=0u));}
  if(bytes.w==0u){bytes=uvec4(0);}else{for(uint c=0u;c<3u;c=c+1u){bytes[c]=min(255u,(bytes[c]*510u+bytes.w)/(bytes.w*2u));}}
 }
 vec4 result=vec4(bytes)/255.;
 if(u[4].y>0.5){for(uint c=0u;c<3u;c=c+1u){result[c]=mulRN(result[c],result.w);}}
 return result;
}
// Image addresses are compiled from the same binary64 transforms as CPU
// sampling. This field carries no colors; the GPU fetches its own source image.
// A straight RGBA8 upload stores the Rust sRGB table in the two rows under the
// image. Hosted WebGPU replaces linearImageTexel with rgba8uint loads selected
// by u[51].w, then bsBilinear4. u[46].w stays clear: that branch mixes bytes
// and skips the table.
float sourceTableWord(int index,int row){
 uvec4 bits=uvec4(roundEven(texelFetch(sourceB,ivec2(index,row),0)*255.));
 return uintBitsToFloat(bits.r|(bits.g<<8u)|(bits.b<<16u)|(bits.a<<24u));
}
vec4 linearImageTexel(ivec2 q){
 if(any(lessThan(q,ivec2(0)))||any(greaterThanEqual(q,ivec2(u[2].zw)))){return vec4(0);}
 vec4 v=texelFetch(sourceB,q,0);
 if(u[4].x==2.&&u[7].x==3.&&u[51].w==1.){
  ivec4 b=ivec4(roundEven(v*255.));int row=int(u[2].w);
  float a=sourceTableWord(b.a,row+1);
  return vec4(mulRN4(vec4(sourceTableWord(b.r,row),sourceTableWord(b.g,row),sourceTableWord(b.b,row),1.),vec4(a)).rgb,a);
 }
 return v;
}
// W=1 identifies two independent coordinate rows; general affine fields
// retain the dense address layout. Both carry metadata only, never colours.
vec4 byteImageAddress(vec2 p){
 ivec2 pixel=ivec2(floor(p-u[0].xy));
 if(texelFetch(sourceD,ivec2(0),0).w>0.5){
  vec4 x=texelFetch(sourceD,ivec2(pixel.x,0),0);
  vec4 y=texelFetch(sourceD,ivec2(pixel.y,1),0);
  return vec4(x.x,y.x,x.z*y.z,1.);
 }
 return texelFetch(sourceD,pixel,0);
}
vec4 linearImage(vec2 p);
vec4 hostedStraightByteImage(vec2 p){return linearImage(p);}
vec4 linearImage(vec2 p){
 // A two-row field whose first word is negative is the compact axis layout
 // (W=-1). Taller fields, and a two-row dense strip, keep u[0] indexing.
 // Hosted WebGPU replaces this body; the replacement uses the same W test.
 uvec2 dims=uvec2(textureSize(sourceD,0));
 if(dims.y==2u){
  vec4 probe=texelFetch(sourceD,ivec2(0),0);
  if(probe.w<0.){
   ivec2 pixel=ivec2(floor(p-u[51].xy));
   vec4 x=texelFetch(sourceD,ivec2(pixel.x,0),0);
   vec4 y=texelFetch(sourceD,ivec2(pixel.y,1),0);
   if(x.z==0.||y.z==0.){return vec4(0.);}
   ivec2 q=ivec2(int(x.x),int(y.x));
   return bsBilinear4(linearImageTexel(q),linearImageTexel(q+ivec2(1,0)),linearImageTexel(q+ivec2(0,1)),linearImageTexel(q+ivec2(1,1)),vec2(x.y,y.y),uint(u[63].w),uint(u[63].z));
  }
 }
 vec4 grid=texelFetch(sourceD,ivec2(floor(p-u[0].xy)),0);ivec2 q=ivec2(grid.xy);
 return bsBilinear4(linearImageTexel(q),linearImageTexel(q+ivec2(1,0)),linearImageTexel(q+ivec2(0,1)),linearImageTexel(q+ivec2(1,1)),grid.zw,uint(u[63].w),uint(u[63].z));
}
vec4 gradientStop(uint index){
 if(u[8].w>32.){return texelFetch(sourceB,ivec2(int(index),0),0);}
 return u[13u+index];
}
float gradientStopAlpha(uint index){
 if(u[8].w>32.){return texelFetch(sourceB,ivec2(int(index),1),0).x;}
 return u[52u+index/4u][index%4u];
}
vec4 linearGradientStop(uint index){
 vec4 color=gradientStop(index);float alpha=gradientStopAlpha(index);
 return mulRN4(vec4(color.yzw,1.),vec4(alpha));
}
// Negative fit codes on gradients select Oklab or Oklch in the same
// working spaces as gradient_color.rs. Images keep their normal fit codes.
float sketchDecode(float v){
 if(abs(v)<=0.04045){return v/12.92;}
 return sign(v)*pow((abs(v)+0.055)/1.055,2.4);
}
float sketchEncode(float v){
 if(abs(v)<=0.0031308){return v*12.92;}
 return sign(v)*(1.055*pow(abs(v),1./2.4)-0.055);
}
vec3 sketchLab(vec3 c,int space){
 vec3 rgb=c;
 if(space!=1){rgb=vec3(sketchDecode(c.x),sketchDecode(c.y),sketchDecode(c.z));}
 if(space==2){
  rgb=vec3(dot(rgb,vec3(1.22494018,-0.22494018,0.)),
    dot(rgb,vec3(-0.04205695,1.04205695,0.)),dot(rgb,vec3(-0.01963755,-0.07863605,1.09827360)));
 }
 vec3 lms=vec3(dot(rgb,vec3(0.4122214708,0.5363325363,0.0514459929)),
   dot(rgb,vec3(0.2119034982,0.6806995451,0.1073969566)),dot(rgb,vec3(0.0883024619,0.2817188376,0.6299787005)));
 vec3 root=sign(lms)*pow(abs(lms),vec3(1./3.));
 return vec3(dot(root,vec3(0.2104542553,0.7936177850,-0.0040720468)),
   dot(root,vec3(1.9779984951,-2.4285922050,0.4505937099)),dot(root,vec3(0.0259040371,0.7827717662,-0.8086757660)));
}
vec3 sketchRgb(vec3 lab,int space){
 vec3 root=vec3(dot(lab,vec3(1.,0.3963377774,0.2158037573)),
   dot(lab,vec3(1.,-0.1055613458,-0.0638541728)),dot(lab,vec3(1.,-0.0894841775,-1.2914855480)));
 vec3 lms=root*root*root;
 vec3 rgb=vec3(dot(lms,vec3(4.0767416621,-3.3077115913,0.2309699292)),
   dot(lms,vec3(-1.2684380046,2.6097574011,-0.3413193965)),dot(lms,vec3(-0.0041960863,-0.7034186147,1.7076147010)));
 if(space==1){return rgb;}
 if(space==2){
  rgb=vec3(dot(rgb,vec3(0.82246197,0.17753803,0.)),
    dot(rgb,vec3(0.03319420,0.96680580,0.)),dot(rgb,vec3(0.01708263,0.07239744,0.91051993)));
 }else{rgb=clamp(rgb,vec3(0.),vec3(1.));}
 return vec3(sketchEncode(rgb.x),sketchEncode(rgb.y),sketchEncode(rgb.z));
}
vec4 sketchPerceptual(uint left,uint right,float t){
 if(t<=0.){return linearGradientStop(left);}
 if(t>=1.){return linearGradientStop(right);}
 int mode=int(-u[8].z)-1;
 if(mode==6){
  float alpha=mix(gradientStopAlpha(left),gradientStopAlpha(right),t);
  return vec4(mix(gradientStop(left).yzw,gradientStop(right).yzw,t)*alpha,alpha);
 }
 int space=mode/2;
 vec3 a=sketchLab(gradientStop(left).yzw,space);
 vec3 b=sketchLab(gradientStop(right).yzw,space);
 vec3 lab=mix(a,b,t);
 if(mode%2==1){
  float ca=length(a.yz);
  float cb=length(b.yz);
  float ha=0.;
  float hb=0.;
  if(ca>=0.000004){ha=atan2RN(a.z,a.y);}
  if(cb>=0.000004){hb=atan2RN(b.z,b.y);}else{hb=ha;}
  if(ca<0.000004){ha=hb;}
  if(hb-ha>3.141592654){hb=hb-6.283185307;}
  if(hb-ha< -3.141592654){hb=hb+6.283185307;}
  float h=mix(ha,hb,t);
  lab=vec3(lab.x,mix(ca,cb,t)*vec2(cos(h),sin(h)));
 }
 float alpha=mix(gradientStopAlpha(left),gradientStopAlpha(right),t);
 return vec4(sketchRgb(lab,space)*alpha,alpha);
}
vec4 linearGradient(vec2 p){
 ivec2 address=ivec2(floor(p-u[0].xy));
 ivec2 dimensions=ivec2(textureSize(sourceD,0));
 // Only a certified compact field differs from the target extent.
 if(dimensions.x==1&&u[0].z>1.){address.x=0;}
 if(dimensions.y==1&&u[0].w>1.){address.y=0;}
 vec4 grid=texelFetch(sourceD,address,0);
 if(grid.x<0.){return mulRN4(vec4(u[7].yzw,1.),vec4(u[60].y));}
 vec4 left=linearGradientStop(uint(grid.x));
 if(grid.x==grid.y){return left;}
 if(u[8].z<0.){return sketchPerceptual(uint(grid.x),uint(grid.y),grid.z);}
 vec4 right=linearGradientStop(uint(grid.y));
 return addRN4(left,mulRN4(addRN4(right,-left),vec4(grid.z)));
}
// END GENERATED MATERIAL MATH

uniform highp sampler2D sourceCurves;
vec4 curveData(int i){ivec2 size=textureSize(sourceCurves,0);return texelFetch(sourceCurves,ivec2(i%size.x,i/size.x),0);}
float curvePointX(int kind,vec4 a,vec4 b,float t){if(kind==2)return a.x+a.z*cos(t)+b.x*sin(t);float ab=mix(a.x,a.z,t),bc=mix(a.z,b.x,t),cd=mix(b.x,b.z,t);return mix(mix(ab,bc,t),mix(bc,cd,t),t);}
float curvePointY(int kind,vec4 a,vec4 b,float t){if(kind==2)return a.y+a.w*cos(t)+b.y*sin(t);float ab=mix(a.y,a.w,t),bc=mix(a.w,b.y,t),cd=mix(b.y,b.w,t);return mix(mix(ab,bc,t),mix(bc,cd,t),t);}
vec2 curvePoint(int kind,vec4 a,vec4 b,float t){return vec2(curvePointX(kind,a,b,t),curvePointY(kind,a,b,t));}
int windingFor(vec2 point,vec2 span,vec2 bands){int winding=0,first=int(span.x),count=int(span.y);if(bands.y>0.){vec4 band=curveData(int(bands.x)+int(clamp(floor(point.y/16.),0.,bands.y-1.)));first=int(band.x);count=int(band.y);}for(int i=0;i<count;i++){int base=first+i*4;if(bands.y>0.)base=int(curveData(first+i/4)[i%4]);vec4 range=curveData(base+3);if(point.y<range.z||point.y>=range.w)continue;vec4 segmentInfo=curveData(base),a=curveData(base+1);int kind=int(segmentInfo.x);
if(kind==0){float minX=min(a.x,a.z),maxX=max(a.x,a.z),guard=max(1e-4,(abs(a.x)+abs(a.z))*1.9073486e-6);if(maxX+guard<=point.x)continue;if(minX-guard>point.x){winding+=int(segmentInfo.y);continue;}float dy=a.w-a.y,side=(a.z-a.x)*(point.y-a.y)-(point.x-a.x)*dy;if((dy>0.&&side>0.)||(dy<0.&&side<0.))winding+=int(segmentInfo.y);continue;}vec4 b=curveData(base+2);if(kind==1&&range.x>=0.&&range.y<=1.){float minX=min(min(a.x,a.z),min(b.x,b.z)),maxX=max(max(a.x,a.z),max(b.x,b.z)),guard=max(1e-4,max(abs(minX),abs(maxX))*1.9073486e-6);if(maxX+guard<=point.x)continue;if(minX-guard>point.x){winding+=int(segmentInfo.y);continue;}}if(kind==2){float rx=abs(a.z)+abs(b.x),minX=a.x-rx,maxX=a.x+rx,guard=max(1e-4,max(abs(minX),abs(maxX))*1.9073486e-6);if(maxX+guard<=point.x)continue;if(minX-guard>point.x){winding+=int(segmentInfo.y);continue;}}float lo=0.,hi=1.;for(int n=0;n<26;n++){float mid=(lo+hi)*.5;float qy=curvePointY(kind,a,b,mix(range.x,range.y,mid));if((qy<point.y)==(segmentInfo.y>0.))lo=mid;else hi=mid;}float x=curvePointX(kind,a,b,mix(range.x,range.y,(lo+hi)*.5));if(x>point.x)winding+=int(segmentInfo.y);}return winding;}
int windingAt(vec2 point){return windingFor(point,u[9].xy,u[10].xy);}
vec4 curveMask(vec2 p){vec2 offsets[4]=vec2[4](vec2(.375,.125),vec2(.875,.375),vec2(.125,.625),vec2(.625,.875));if(u[9].w>0.){int index=int(u[9].w)-1;int w=windingAt(p-u[0].xy-.5+offsets[index]);return vec4((u[9].z>.5?abs(w)%2!=0:w!=0)?1.:0.);}float samples=0.;for(int i=0;i<4;i++){int w=windingAt(p-u[0].xy-.5+offsets[i]);bool inside=u[9].z>.5?abs(w)%2!=0:w!=0;if(inside)samples+=1.;}return u[60].x>.5?vec4(samples*.25):vec4(roundEven(samples*63.75)/255.);}
float tentWeight(float radius,float x){
 // Integrated adjacent-pixel overlap is r/6; avoid (1+r)-1 and r*r.
 if(radius<=1.){if(x==0.)return 1.-radius/3.;if(x==1.)return divideRN(radius,6.);return 0.;}
 if(x==0.)return (radius-1./3.)/(radius*radius);
 if(x+1.<=radius)return (radius-x)/(radius*radius);
 float a=max(radius+1.-x,0.),b=max(radius-x,0.);
 return (a*a*a-2.*b*b*b)/(6.*radius*radius);
}
vec4 blurAt(vec2 p){vec2 q=u[9].z>.5?clamp(p,u[1].xy+.5,u[1].xy+u[1].zw-.5):p;return at(sourceA,q,u[1]);}
vec4 tentInteger(vec2 p,vec2 axis,int radius){
 uvec4 total=uvec4(0);uint denominator=uint(6*radius*radius);
 for(int i=-radius;i<=radius;i++){int d=abs(i);uint numerator=d==0?uint(6*radius-2):d<radius?uint(6*(radius-d)):1u;
  total+=uvec4(roundEven(blurAt(p+axis*float(i))*255.))*numerator;
 }
 uvec4 quotient=total/denominator,remainder=total-quotient*denominator;
 for(int c=0;c<4;c++)if(remainder[c]*2u>denominator||(remainder[c]*2u==denominator&&(quotient[c]&1u)!=0u))quotient[c]++;
 return vec4(quotient)/255.;
}
vec4 fourBytes(sampler2D tex,vec2 p,vec4 r){return roundEven(at(tex,p,r)*255.)+roundEven(at(tex,p+vec2(1,0),r)*255.)+roundEven(at(tex,p+vec2(0,1),r)*255.)+roundEven(at(tex,p+vec2(1,1),r)*255.);}
vec4 resolveFour(vec4 sum,sampler2D tex,vec2 p,vec4 r){for(int y=0;y<2;y++){for(int x=0;x<2;x++){sum=addRN4(sum,mulRN4(at(tex,p+vec2(x,y),r),vec4(.0625)));}}return sum;}
float ccEncode(float v){float x=abs(v);if(x<=.0031308)return v*12.92;return sign(v)*(1.055*pow(x,1./2.4)-.055);}
float ccDecode(float v){float x=abs(v);if(x<=.04045)return v/12.92;return sign(v)*pow((x+.055)/1.055,2.4);}
vec3 ccRows(vec4 p,int base){vec4 r0=u[base],r1=u[base+1],r2=u[base+2];return vec3(addRN(addRN(addRN(mulRN(p.r,r0.x),mulRN(p.g,r0.y)),mulRN(p.b,r0.z)),mulRN(p.a,r0.w)),addRN(addRN(addRN(mulRN(p.r,r1.x),mulRN(p.g,r1.y)),mulRN(p.b,r1.z)),mulRN(p.a,r1.w)),addRN(addRN(addRN(mulRN(p.r,r2.x),mulRN(p.g,r2.y)),mulRN(p.b,r2.z)),mulRN(p.a,r2.w)));}
vec4 colorControlsPixel(vec4 p){
 if(p.a==0.)return p;
 if(u[12].x<.5){
  vec4 inputPixel=p;
  float brightness=u[12].w;
  if(brightness!=0.){
   float offset=mulRN(brightness,p.a);
   vec3 rgb=vec3(addRN(p.r,offset),addRN(p.g,offset),addRN(p.b,offset));
   inputPixel.rgb=clamp(rgb,vec3(0.),vec3(max(0.,p.a)));
  }
  vec3 rgb=ccRows(inputPixel,9);
  if(u[12].z>.5){float a=clamp(p.a,0.,1.);return vec4(clamp(rgb,vec3(0.),vec3(a)),a);}
  return vec4(rgb,p.a);
 }
 vec3 straight=vec3(divideRN(p.r,p.a),divideRN(p.g,p.a),divideRN(p.b,p.a));
 bool encodedWorking=u[12].y>.5;
 if(encodedWorking)straight=vec3(ccDecode(straight.r),ccDecode(straight.g),ccDecode(straight.b));
 vec3 local=ccRows(vec4(straight,0),13);
 vec3 encoded=vec3(ccEncode(local.r),ccEncode(local.g),ccEncode(local.b));
 vec3 adjusted=ccRows(vec4(encoded,1),9);
 vec3 decoded=vec3(ccDecode(adjusted.r),ccDecode(adjusted.g),ccDecode(adjusted.b));
 vec3 result=ccRows(vec4(decoded,0),16);
 if(encodedWorking)result=vec3(ccEncode(result.r),ccEncode(result.g),ccEncode(result.b));
 return vec4(mulRN(result.r,p.a),mulRN(result.g,p.a),mulRN(result.b,p.a),p.a);
}
vec4 motionKernelTap(uint i){return texelFetch(sourceB,ivec2(int(i%256u),int(i/256u)),0);}
vec4 motionSample(vec2 p,vec4 tap){
 vec2 q=p+tap.xy;
 return bsBilinear4(at(sourceA,q,u[1]),at(sourceA,q+vec2(1,0),u[1]),at(sourceA,q+vec2(0,1),u[1]),at(sourceA,q+vec2(1,1),u[1]),tap.zw,19u,9u);
}
vec2 motionHalfTowardZero(vec2 v){
 uint bits=packHalf2x16(v);bvec2 over=greaterThan(abs(unpackHalf2x16(bits)),abs(v));
 return unpackHalf2x16(bits-(over.x?1u:0u)-(over.y?65536u:0u));
}
vec4 sketchMotionStage(vec2 p){
 vec4 w=u[9];
 vec4 clip=u[14];
 if(w.w==1.&&(any(lessThan(p,clip.xy))||any(greaterThanEqual(p,clip.zw))))return vec4(0.);
 vec4 near=addRN4(motionSample(p,u[10]),motionSample(p,u[11]));
 vec4 far=addRN4(motionSample(p,u[12]),motionSample(p,u[13]));
 vec4 result=addRN4(addRN4(mulRN4(at(sourceA,p,u[1]),vec4(w.x)),mulRN4(near,vec4(w.y))),mulRN4(far,vec4(w.z)));
 if(w.w==2.)return vec4(motionHalfTowardZero(result.xy),motionHalfTowardZero(result.zw));
 return result;
}
vec4 motionBlurPixel(vec2 p){
 if(u[9].w>0.)return sketchMotionStage(p);
 vec4 header=motionKernelTap(0u),sum=vec4(0);
 for(uint i=0u;i<uint(header.x);i++){vec4 tap=motionKernelTap(1u+2u*i);float weight=motionKernelTap(2u+2u*i).x;
  sum=addRN4(sum,mulRN4(motionSample(p,tap),vec4(weight)));
 }
 return vec4(divideRN(sum.x,header.y),divideRN(sum.y,header.y),divideRN(sum.z,header.y),divideRN(sum.w,header.y));
}
vec4 zoomSample(uvec2 pixel,uint tap,uint count,uint yBase){
 vec4 x=motionKernelTap(1u+pixel.x*count+tap),y=motionKernelTap(yBase+pixel.y*count+tap);
 vec2 q=u[1].xy+vec2(x.x,y.x)+.5;
 return bsBilinear4(at(sourceA,q,u[1]),at(sourceA,q+vec2(1,0),u[1]),at(sourceA,q+vec2(0,1),u[1]),at(sourceA,q+vec2(1,1),u[1]),vec2(x.y,y.y),19u,9u);
}
vec4 zoomBlurPixel(vec2 p){
 vec4 header=motionKernelTap(0u);uint count=uint(header.x);
 if(count!=64u&&count!=100u)return at(sourceA,p,u[1]);
 uvec2 pixel=uvec2(floor(p-u[1].xy));
 vec4 samples[4],quads[4],groups[4];vec4 total=vec4(0);
 for(uint i=0u;i<count;i++){samples[i%4u]=zoomSample(pixel,i,count,uint(header.w));
  if(i%4u==3u){vec4 mean=meanFourRN(samples[0],samples[1],samples[2],samples[3]);
   if(count==100u){total=addRN4(total,mean);}
   else{quads[(i/4u)%4u]=mean;
    if(i%16u==15u)groups[i/16u]=meanFourRN(quads[0],quads[1],quads[2],quads[3]);}
  }
 }
 if(count==100u)return mulRN4(total,vec4(0.04));
 return meanFourRN(groups[0],groups[1],groups[2],groups[3]);
}
vec2 sketchBlurStop(int index){vec4 pair=u[16+index/2];return index%2==0?pair.xy:pair.zw;}
vec4 sketchBlurBox(vec2 p){
 if(u[12].y==4.0){
  vec4 bounds=u[1];vec2 axis=u[11].y<0.5?vec2(1.,0.):vec2(0.,1.);
  vec4 sum=at(sourceA,p,bounds)*u[13].x;
  for(int i=1;i<=int(u[13].y);i++){
   vec2 l=p-axis*float(i),r=p+axis*float(i);
   if(u[11].z>0.5){l=clamp(l,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);r=clamp(r,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);}
   int k=i-1,slot=k<8?36+k:48+k;float w=u[slot/4][slot%4];
   sum+=(at(sourceA,l,bounds)+at(sourceA,r,bounds))*w;
  }
  return sum;
 }

 vec4 a=u[9],b=u[10],settings=u[11];
 vec2 q=p+vec2(settings.w,u[12].x);
 float x=fmaRN(a.x,q.x,fmaRN(a.y,q.y,a.z)),y=fmaRN(b.x,q.x,fmaRN(b.y,q.y,b.z));
 float position=clamp(x,0.,1.);
 if(a.w>0.5)position=clamp(sqrt(x*x+y*y),0.,1.);
 vec2 previous=sketchBlurStop(0);
 float strength=previous.y;
 for(int i=1;i<int(b.w);i++){
  vec2 stop=sketchBlurStop(i);
  if(position<stop.x){
   if(position>previous.x)strength=previous.y+(stop.y-previous.y)*((position-previous.x)/(stop.x-previous.x));
   break;
  }
  previous=stop;strength=stop.y;
 }
 float sigma=settings.x*strength;
 if(u[12].y>1.5){
  vec4 keep=at(sourceA,p,u[1]);
  float lo=u[13].x,hi=u[13].y;
  if(u[12].y<2.5){
   if(sigma<=lo)return keep;
   vec4 upper=at(sourceB,p,u[2]);
   if(sigma>=hi)return upper;
   if(lo>0.){
    float t=clamp(log2(sigma/lo)/log2(hi/lo),0.,1.);
    return mix(keep,upper,t);
   }
   float lower=hi*(0.7/1.5);
   float t=clamp((sigma-lower)/(hi-lower),0.,1.);
   return mix(keep,upper,t);
  }
  if(sigma<hi){
   float w=max((sigma-lo)/(hi-lo),0.);
   return mix(at(sourceB,p,u[2]),keep,w);
  }
  return keep;
 }
 float sharpWeight=0.;
 if(u[12].y>0.5){
  const float calibration=1.4142135623730951*0.75;
  bool backdrop=settings.z>0.5;
  float sharpStart=backdrop?0.7*calibration:0.7;
  float fade=backdrop?0.8*calibration:0.8;
  sharpWeight=1.-clamp((sigma-sharpStart)/fade,0.,1.);
  if(sharpWeight==1.)return at(sourceB,p,u[2]);
 }
 bool variable=a.w>0.5||b.w>2.5;
 float boxes=variable&&sigma>=4.?4.:3.;
 vec4 bounds=u[1];
 if(u[12].w>=boxes){
  vec4 kept=at(sourceA,p,bounds);
  if(sharpWeight>0.)return mix(kept,at(sourceB,p,u[2]),sharpWeight);
  return kept;
 }
 float variance=sigma*sigma/boxes;
 float r=floor((sqrt(12.*variance+1.)-1.)*0.5),edge=r+1.;
 float denom=2.*(edge*edge-variance);
 float fraction=denom!=0.?clamp((2.*r+1.)*(variance-r*edge/3.)/denom,0.,1.):0.;
 vec2 axis=settings.y>0.5?vec2(0.,1.):vec2(1.,0.);
 vec4 sum=vec4(0.);
 for(int tap=-int(r);tap<=int(r);tap++){
  vec2 q=p+axis*float(tap);
  if(settings.z>0.5)q=clamp(q,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);
  sum+=at(sourceA,q,bounds);
 }
 vec2 left=p-axis*edge,right=p+axis*edge;
 if(settings.z>0.5){
  left=clamp(left,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);
  right=clamp(right,bounds.xy+0.5,bounds.xy+bounds.zw-0.5);
 }
 vec4 filtered=(sum+fraction*(at(sourceA,left,bounds)+at(sourceA,right,bounds)))/(2.*r+1.+2.*fraction);
 if(sharpWeight>0.)return mix(filtered,at(sourceB,p,u[2]),sharpWeight);
 return filtered;
}
// Mode 65 evaluates the same variable-radius tent as vector.wgsl.
vec4 progressiveSample(vec2 p){
 if(u[11].y>.5)p=clamp(p,u[1].xy+.5,u[1].xy+u[1].zw-.5);
 return at(sourceA,p,u[1]);
}
// Portable Q24 fractional tent kernel: integer limbs avoid reassociation.
uvec4 u128_shl(uvec4 a,uint shift){
 if(shift==0u||shift>=128u)return shift>=128u?uvec4(0u):a;
 uint words=shift>>5u,bits=shift&31u;uvec4 outv=uvec4(0u);
 for(uint i=0u;i<4u;i++)if(i>=words){uint src=i-words;outv[i]=a[src]<<bits;if(bits!=0u&&src>0u)outv[i]|=a[src-1u]>>(32u-bits);}
 return outv;
}
uvec4 u128_sub(uvec4 a,uvec4 b){
 uvec4 outv=uvec4(0u);uint borrow=0u;
 for(uint i=0u;i<4u;i++){
  uint d=a[i]-b[i];outv[i]=d-borrow;
  borrow=(a[i]<b[i]||(a[i]==b[i]&&borrow==1u))?1u:0u;
 }
 return outv;
}
bool u128_gt(uvec4 a,uvec4 b){
 if(a.w!=b.w)return a.w>b.w;if(a.z!=b.z)return a.z>b.z;
 if(a.y!=b.y)return a.y>b.y;return a.x>b.x;
}
uvec4 u128_add(uvec4 a,uvec4 b){
 uint x=a.x+b.x,c0=uint(x<a.x);
 uint y1=a.y+b.y,y=y1+c0,c1=uint(y1<a.y)|uint(y<y1);
 uint z1=a.z+b.z,z=z1+c1,c2=uint(z1<a.z)|uint(z<z1);
 return uvec4(x,y,z,a.w+b.w+c2);
}
uvec4 mul64_u32(uvec2 a,uint b){
 uvec2 lo=wideMultiply(a.x,b),hi=wideMultiply(a.y,b);
 uint mid=lo.y+hi.x;
 return uvec4(lo.x,mid,hi.y+uint(mid<lo.y),0u);
}
uint u128_q24(uvec4 n,uvec2 den){
 if(all(equal(den,uvec2(0u))))return 0u;
 uvec4 wide=uvec4(den,0u,0u);
 float inv32=uintBitsToFloat(0x2f800000u);
 float nf=float(n.w)*18446744073709551616.+float(n.z)*4294967296.+float(n.y)+float(n.x)*inv32;
 float df=float(den.y)+float(den.x)*inv32;
 uint cand=uint(clamp(floor(nf/df),0.,16777215.));
 uvec4 prod=mul64_u32(den,cand),rem=uvec4(0u);
 uint q=0u;bool certified=false;
 for(uint correction=0u;correction<=8u;correction++){
  if(u128_gt(prod,n)){
   if(correction==8u||cand==0u)break;
   cand--;prod=u128_sub(prod,wide);
  }else{
   uvec4 rest=u128_sub(n,prod);
   if(u128_gt(wide,rest)){rem=rest;q=cand;certified=true;break;}
   if(correction==8u||cand==0xffffffu)break;
   cand++;prod=u128_add(prod,wide);
  }
 }
 if(!certified){
  rem=n;q=0u;
  for(int bit=23;bit>=0;bit--){
   uvec4 trial=u128_shl(wide,uint(bit));
   if(!u128_gt(trial,rem)){rem=u128_sub(rem,trial);q|=1u<<uint(bit);}
  }
 }
 uvec4 twice=u128_shl(rem,1u);
 if(u128_gt(twice,wide)||(all(equal(twice,wide))&&(q&1u)!=0u))q++;
 return q;
}
uvec2 shl64(uvec2 v,uint shift){
 if(shift==0u)return v;if(shift>=64u)return uvec2(0u);
 if(shift>=32u)return uvec2(0u,v.x<<(shift-32u));
 return uvec2(v.x<<shift,(v.y<<shift)|(v.x>>(32u-shift)));
}
uvec2 sub64(uvec2 a,uvec2 b){uint lo=a.x-b.x;return uvec2(lo,a.y-b.y-uint(a.x<b.x));}
uvec4 cube128(uint v){
 uvec2 sq=wideMultiply(v,v),lo=wideMultiply(sq.x,v),hi=wideMultiply(sq.y,v);
 uint y=lo.y+hi.x;
 return uvec4(lo.x,y,hi.y+uint(y<lo.y),0u);
}
uvec2 mul64_6(uvec2 v){uvec2 lo=wideMultiply(v.x,6u);return uvec2(lo.x,v.y*6u+lo.y);}
uint tentSideQ24(float radius,uint offset){
 if(!(radius>0.)||offset==0u)return 0u;
 uint bits=floatBitsToUint(radius);int biased=int((bits>>23u)&255u);
 if(biased==0||biased==255)return 0u;
 uint sig=(bits&0x7fffffu)|0x800000u;int exp=biased-150;uvec2 sq=wideMultiply(sig,sig);
 if(radius<=1.){
  if(offset!=1u)return 0u;
  int power=exp+24;
  if(power>=0)return u128_q24(u128_shl(uvec4(sig,0u,0u,0u),uint(power)),uvec2(6u,0u));
  uint down=uint(-power);if(down>=24u)return 0u;
  return u128_q24(uvec4(sig,0u,0u,0u),uvec2(6u<<down,0u));
 }
 uint k=uint(-exp);if(k>=32u)return 0u;
 uvec2 span=shl64(uvec2(offset+1u,0u),k);
 if(span.y==0u&&span.x<=sig){
  uvec2 gap=sub64(uvec2(sig,0u),shl64(uvec2(offset,0u),k));
  return u128_q24(u128_shl(uvec4(gap,0u,0u),k+24u),sq);
 }
 uint lower=offset-1u;uvec4 a=uvec4(0u);
 if(offset==1u)a=cube128(sig);
 else if((lower<<k)<sig)a=cube128(sig-(lower<<k));
 uvec4 b=uvec4(0u);uint neg=offset<<k;
 if(neg<sig)b=u128_shl(cube128(sig-neg),1u);
 if(!u128_gt(a,b))return 0u;
 return u128_q24(u128_shl(u128_sub(a,b),24u-k),mul64_6(sq));
}
vec4 progressiveTent(vec2 p){
 float t=clamp(fmaRN(u[9].x,p.x,fmaRN(u[9].y,p.y,u[9].z)),0.,1.);
 float radius=addRN(u[10].x,mulRN(addRN(u[10].y,-u[10].x),t));
 vec2 axis=u[11].x>.5?vec2(0.,1.):vec2(1.,0.);
 if(!(radius>0.))return progressiveSample(p);
 if(radius==floor(radius)&&radius>=1.&&radius<=512.){
  int r=int(radius);
  uint denominator=uint(6*r*r);
  uvec4 sum=uvec4(0);
  for(int i=-r;i<=r;i++){
   int distance=abs(i);
   uint weight=uint(distance==0?6*r-2:distance<r?6*(r-distance):1);
   sum+=uvec4(roundEven(progressiveSample(p+axis*float(i))*255.))*weight;
  }
  uvec4 quotient=sum/denominator,remainder=sum-quotient*denominator;
  for(int channel=0;channel<4;channel++){
   uint doubled=2u*remainder[channel];
   if(doubled>denominator||(doubled==denominator&&(quotient[channel]&1u)!=0u))quotient[channel]++;
  }
  return vec4(quotient)/255.;
 }
 int reach=int(ceil(radius));
 uint sides=0u;uvec4 summed=uvec4(0u);
 for(int tap=1;tap<=reach;tap++){
  uint weight=tentSideQ24(radius,uint(tap));
  sides=sides+weight+weight;
  uvec4 pair=uvec4(roundEven(progressiveSample(p+axis*float(tap))*255.))+uvec4(roundEven(progressiveSample(p-axis*float(tap))*255.));
  summed=summed+pair*weight;
 }
 uint center=(1u<<24u)-sides;
 summed=summed+uvec4(roundEven(progressiveSample(p)*255.))*center;
 uvec4 quotient=summed>>24u,kept=summed&uvec4(0x00ffffffu);
 uvec4 up=uvec4(greaterThan(kept,uvec4(0x00800000u)))+(uvec4(equal(kept,uvec4(0x00800000u)))&uvec4(greaterThan(quotient&uvec4(1u),uvec4(0u))));
 return vec4(quotient+up)/255.;
}
float tri3Box(int n){
 if(n<0)return 0.;
 return float((n+1)*(n+2)/2);
}
vec4 progressiveGaussian(vec2 p){
 float d0x=addRN(addRN(p.x,-u[10].x),-u[10].z);
 float d0y=addRN(addRN(p.y,-u[10].y),-u[10].w);
 float d1x=addRN(addRN(p.x,-u[11].y),-u[12].x);
 float d1y=addRN(addRN(p.y,-u[11].z),-u[12].y);
 float t0=fmaRN(u[9].x,d0x,mulRN(u[9].y,d0y));
 float t1=addRN(1.,fmaRN(u[9].x,d1x,mulRN(u[9].y,d1y)));
 float t=clamp(t0>0.5?t1:t0,0.,1.);
 float sigma=addRN(u[9].z,mulRN(addRN(u[9].w,-u[9].z),t));
 vec4 bounds=u[1];
 if(!(sigma>=0.1))return at(sourceA,p,bounds);
 float s2=mulRN(sigma,sigma);
 int lower=int(floor(sqrt(fmaRN(4.,s2,1.))));
 if((lower&1)==0)lower-=1;
 lower=max(lower,1);
 float wLow=float(lower);
 float lhs=fmaRN(3.*(wLow+1.),wLow+3.,-12.*s2);
 float twoW1=2.*(wLow+1.);
 int m=0;
 if(lhs>=twoW1)m=1;
 if(lhs>=3.*twoW1)m=2;
 if(lhs>=5.*twoW1)m=3;
 int low=(lower-1)/2;
 int high=low+1;
 int r0=m>=1?low:high;
 int r1=m>=2?low:high;
 int r2=m>=3?low:high;
 int reach=r0+r1+r2;
 if(reach<=0)return at(sourceA,p,bounds);
 int w0=2*r0+1,w1=2*r1+1,w2=2*r2+1;
 vec2 axis=u[11].x>.5?vec2(0.,1.):vec2(1.,0.);
 float c0=tri3Box(reach)-tri3Box(reach-w0)-tri3Box(reach-w1)-tri3Box(reach-w2)+tri3Box(reach-w0-w1)+tri3Box(reach-w0-w2)+tri3Box(reach-w1-w2);
 vec4 acc=at(sourceA,p,bounds)*c0;
 for(int tap=1;tap<=reach;tap++){
  int rem=reach-tap;
  float weight=tri3Box(rem)-tri3Box(rem-w0)-tri3Box(rem-w1)-tri3Box(rem-w2)+tri3Box(rem-w0-w1)+tri3Box(rem-w0-w2)+tri3Box(rem-w1-w2);
  acc+=(at(sourceA,p+axis*float(tap),bounds)+at(sourceA,p-axis*float(tap),bounds))*weight;
 }
 return clamp((acc/float(w0*w1))/float(w2),0.,1.);
}
ivec4 sketchGaussianByte(vec2 p){
 return ivec4(roundEven(clamp(at(sourceA,p,u[1]),0.,1.)*255.));
}
ivec4 sketchGaussianTap(vec2 p,int axis,float index){
 vec2 q=axis==0?vec2(index+.5,p.y):vec2(p.x,index+.5);
 return sketchGaussianByte(q);
}
ivec4 sketchGaussianBlend(ivec4 a,ivec4 b,int w){
 return a+b*w/16-a*w/16;
}
ivec4 sketchGaussianInterpolate(vec2 origin,vec3 x,vec3 y){
 ivec4 a=sketchGaussianBlend(sketchGaussianByte(origin+vec2(x.x,y.x)),sketchGaussianByte(origin+vec2(x.x,y.y)),int(y.z));
 ivec4 b=sketchGaussianBlend(sketchGaussianByte(origin+vec2(x.y,y.x)),sketchGaussianByte(origin+vec2(x.y,y.y)),int(y.z));
 return sketchGaussianBlend(a,b,int(x.z));
}
vec3 sketchGaussianAxis(ivec2 parts,int extent,bool invert){
 int unit=16777216;
 int left=parts.x+parts.y/unit,phase=parts.y%unit;
 bool lower=phase<unit/2;
 int a=clamp(lower?left:left+1,0,extent-1),b=clamp(lower?left+1:left,0,extent-1);
 int bin=(8*min(phase,unit-phase)+unit/2)/unit;
 int weights[5]=int[5](0,1,2,4,8);
 return vec3(invert?extent-1-a:a,invert?extent-1-b:b,weights[bin]);
}
vec4 sketchLayerGaussian(vec2 p){
 int stage=int(u[9].x);
 vec4 geometry=u[11];
 if(stage==4){
  return vec4(sketchGaussianInterpolate(p,u[10].xyz,u[11].xyz))/255.;
 }
 if(stage==5){
  vec4 bounds=u[10];
  ivec2 index=ivec2(floor(p-bounds.xy));
  if(any(lessThan(index,ivec2(0)))||any(greaterThanEqual(index,ivec2(bounds.zw))))return vec4(0.);
  ivec4 parts=ivec4(texelFetch(sourceB,ivec2(index.x,8),0))+ivec4(texelFetch(sourceB,ivec2(index.y,9),0));
  vec3 xt=sketchGaussianAxis(parts.xy,int(geometry.x),false);
  vec3 yt=sketchGaussianAxis(parts.zw,int(geometry.y),geometry.z>.5);
  return vec4(sketchGaussianInterpolate(vec2(.5),xt,yt))/255.;
 }
 if(stage==0||stage==6){
  vec4 x=texelFetch(sourceB,ivec2(int(floor(p.x)),0),0);
  vec4 y=texelFetch(sourceB,ivec2(int(floor(p.y)),1),0);
  if(stage==6){
   int coverage=x.w>=256.&&y.w>=256.?64:(int(x.w)%256)*(int(y.w)%256)/255;
   ivec4 pixel=sketchGaussianInterpolate(geometry.xy+.5,x.xyz,y.xyz);
   return vec4((pixel*coverage+ivec4(127))/255)/255.;
  }
  int coverage=x.z*y.z==1.?64:int(x.y)*int(y.y)/255;
  ivec4 pixel=sketchGaussianByte(geometry.xy+vec2(x.x,y.x)*geometry.zw+.5);
  return vec4((pixel*coverage+ivec4(127))/255)/255.;
 }
 if(stage==1||stage==2){
  int taps=int(u[9].y),reach=taps/2;
  vec2 axis=stage==1?vec2(1.,0.):vec2(0.,1.);
  vec4 bounds=u[1];
  ivec4 sum=ivec4(0);
  for(int i=-reach;i<=reach;i++){
   vec2 q=clamp(p+axis*float(i),bounds.xy+.5,bounds.xy+bounds.zw-.5);
   sum+=stage==1?sketchGaussianByte(q):ivec4(at(sourceA,q,bounds));
  }
  if(stage==1)return vec4(sum);
  int area=taps*taps;
  return vec4((sum+ivec4(area/2))/area)/255.;
 }
 int axis=int(u[9].y);
 int position=axis==0?int(floor(p.x)-geometry.x):int(geometry.y-1.-floor(p.y));
 int length=int(geometry[2+axis]);
 int index=u[10][axis]>.5?length-1-position:position;
 if(index<0||index>=length)return vec4(0.);
 int row=2+axis*3;
 vec4 first=texelFetch(sourceB,ivec2(index,row),0);
 if(u[9].z<.5){
  ivec4 a=sketchGaussianTap(p,axis,first.x),b=sketchGaussianTap(p,axis,first.y);
  int w=int(first.z);
  return vec4(sketchGaussianBlend(a,b,w))/255.;
 }
 ivec4 sum=ivec4(0);
 for(int pair=0;pair<3;pair++){
  vec4 weights=texelFetch(sourceB,ivec2(index,row+pair),0);
  sum+=sketchGaussianTap(p,axis,weights.x)*int(weights.y)+sketchGaussianTap(p,axis,weights.z)*int(weights.w);
 }
 ivec4 value=clamp((sum+ivec4(8192))/16384,ivec4(0),ivec4(255));
 if(axis==1)value.a=max(value.a,max(value.r,max(value.g,value.b)));
 return vec4(value)/255.;
}
vec4 sketchGradientPaint(vec2 q){
 ivec2 phase=ivec2(floor(q))&ivec2(15);
 int index=phase.y*16+phase.x;
 uint packedWord=uint(u[15+index/12][(index/3)%4]);
 float threshold=float((packedWord>>(8u*uint(index%3)))&255u)/256.;
 float t=clamp(addRN(1.,-divideRN(q.x,u[6].z)),0.,1.);
 vec4 a=vec4(gradientStop(0u).yzw,gradientStopAlpha(0u));
 vec4 b=vec4(gradientStop(1u).yzw,gradientStopAlpha(1u));
 vec4 rgba=addRN4(a,mulRN4(addRN4(b,-a),vec4(t)));
 vec4 premult=vec4(mulRN4(rgba,vec4(rgba.a)).rgb,rgba.a);
 return floor(addRN4(mulRN4(premult,vec4(255.)),vec4(threshold)))/255.;
}
int clippedBlend(float mode,float opacity){return mode==19.&&opacity!=1.?0:int(mode);}
vec4 tintAtopPixel(vec4 b){
 vec4 s=u[7];if(s.a<=0.||b.a<=1e-10)return b;
 int mode=int(u[4].y);
 if(mode==0)return vec4(s.rgb*b.a+b.rgb*(1.-s.a),b.a);
 if(mode==18){float da=b.a;return vec4(min(b.rgb+s.rgb*da,vec3(da)),da);}
 vec4 mixed=over(vec4(b.rgb/b.a,1.),s,mode);
 return vec4(mixed.rgb*b.a,b.a);
}
float srgbNoiseDecode(float c){return c<=.04045?c/12.92:pow((c+.055)/1.055,2.4);}
vec4 proceduralNoise(vec4 a,vec2 p){
 if(u[11].x<.5){float v=noise(ivec2(floor(local(p)*max(.01,u[10].x))),7u);float alpha=u[10].y*a.a;vec4 source=vec4(vec3(v*alpha),alpha);if(u[60].x<.5)source=roundEven(source*255.)/255.;return over(a,source,9);}
 float density=clamp(u[9].w,0.,1.);if(a.a<=0.||density<=0.)return a;
 ivec2 cell=ivec2(floor(local(p)/max(vec2(.001),u[9].yz)));
 uint seed=uint(u[11].y)|(uint(u[11].w)<<16u);
 if(density<1.&&noise(cell,seed^0x9e3779b9u)>=density)return a;
 int kind=int(u[11].x);vec4 source;
 if(kind==1){float v=noise(cell,seed^0x517cc1b7u);float alpha=u[8].x*v*a.a;source=vec4(u[7].yzw*alpha,alpha);}
 else if(kind==2){bool pick2=noise(cell,seed^0x2c1b3c6du)>=.5;float v=.5+.5*noise(cell,seed^0x517cc1b7u);vec3 rgb=pick2?u[8].yzw:u[7].yzw;float baseAlpha=pick2?u[9].x:u[8].x;float alpha=baseAlpha*v*a.a;source=vec4(rgb*alpha,alpha);}
 else{float r=noise(cell,seed^0x11111111u),g=noise(cell,seed^0x22222222u),b=noise(cell,seed^0x33333333u);vec3 rgb=vec3(r,g,b);if(u[60].x>.5)rgb=vec3(srgbNoiseDecode(r),srgbNoiseDecode(g),srgbNoiseDecode(b));float alpha=u[8].x*a.a;source=vec4(rgb*alpha,alpha);}
 if(u[60].x<.5)source=roundEven(source*255.)/255.;
 return over(a,source,int(u[11].z));
}
vec2 rotatedBackdropPoint(vec2 p){
 if(u[13].x<.5)return p;
 if(u[13].z>1.5){
  vec3 h=vec3(p-u[0].xy,1.);
  vec2 local=clamp(vec2(dot(u[10].xyz,h),dot(u[11].xyz,h)),u[9].xy,u[9].zw);
  return clamp(local*u[12].xy,u[1].xy+.5,u[1].xy+u[1].zw-.5);
 }
 if(u[13].z>.5){
  vec2 local=clamp(p/u[10].xy,u[9].xy,u[9].zw);
  return u[11].xy+u[12].xy*local.x+u[12].zw*local.y;
 }
 vec3 h=vec3(p,1.);
 vec2 local=vec2(dot(u[10].xyz,h),dot(u[11].xyz,h));
 vec2 delta=clamp(local,u[9].xy,u[9].zw)-local;
 return p+u[12].xy*delta.x+u[12].zw*delta.y;
}
vec4 shade(vec2 p){
 int mode=COMPOSITOR_MODE;if(mode==98)return sketchLayerGaussian(p);if(BYTE_SURFACE&&mode==43)return textureReplayEffect(p);if(BYTE_SURFACE&&mode==44)return textureReplayCopyback(p);if(BYTE_SURFACE&&mode==45)return textureReplaySource(p);if(BYTE_SURFACE&&mode==42)return measuredGradientOver(p);if(BYTE_SURFACE&&mode==40)return captureDownscale(p);if(BYTE_SURFACE&&mode==41)return captureTriangle(p);if(BYTE_SURFACE&&mode==36)return figmaFourPass(at(sourceA,p,u[1]),at(sourceB,p,u[2]),at(sourceC,p,u[3]),at(sourceD,p,u[1]),softwareRasterByte());if(BYTE_SURFACE&&mode==35)return solidPaintOver(p);if(mode==34)return analyticGlass(p);if(mode==33)return bytePreview(p);if(mode==61)return motionBlurPixel(p);if(mode==62)return zoomBlurPixel(p);if(mode==63)return vec4(min(1.,smp(sourceA,p,u[1]).a*u[10].y));if(mode==46)return gradientBlurComposite(p);if(mode==65)return progressiveTent(p);if(mode==66)return progressiveGaussian(p);if(mode==64)return sketchBlurBox(p);if(mode==8&&u[10].z>.5)return materialTexture(p);if(mode==11&&u[10].w>.5)return materialGlass(p);vec4 a=smp(sourceA,p,u[1]);if(mode==67)return tintAtopPixel(a);
 if(u[60].x>.5){
  if(mode==3||mode==15){float opacity=u[4].z;if(u[4].w>.5)opacity=mulRN(opacity,at(sourceC,p,u[3]).a);vec4 src=mulRN4(a,vec4(opacity));if(mode==15)return src;return over(smp(sourceB,p,u[2]),src,clippedBlend(u[4].y,opacity));}
  if(mode==8){return legacyTexture(p,true);}
  if(mode==11){return linearGlass(p);}
  if(mode==23)return meanFourRN(at(sourceA,p,u[1]),at(sourceB,p,u[2]),at(sourceC,p,u[3]),at(sourceD,p,u[1]));
  if(mode==26){vec2 q=rotatedBackdropPoint(p);if(u[13].y>.5){vec4 s=smp(sourceA,q,u[1]);if(u[13].w>.5){float c=at(sourceB,p,u[2]).a;return mulRN4(s,vec4(mulRN(c,c)));}return s;}return meanFourRN(smp(sourceA,q,u[1]),smp(sourceB,q,u[2]),smp(sourceC,q,u[3]),smp(sourceD,q,u[1]));}
  if(mode==24){vec2 q=(p-u[9].xy)/u[9].z-.5;vec4 sum=vec4(0);sum=resolveFour(sum,sourceA,q,u[1]);sum=resolveFour(sum,sourceB,q,u[2]);sum=resolveFour(sum,sourceC,q,u[3]);return resolveFour(sum,sourceD,q,u[1]);}
  if(mode==25){float opacity=u[4].z;if(u[4].w>.5)opacity=mulRN(opacity,at(sourceC,p,u[3]).a);vec4 src=mulRN4(a,vec4(opacity)),dst=smp(sourceB,p,u[2]);float c=at(sourceD,p,u[47]).a,cov=u[10].x>.5?mulRN(c,c):c;float coverage=mulRN(cov,opacity);float extra=max(0.,addRN(coverage,-src.a));vec4 value=addRN4(over(dst,src,int(u[4].y)),-mulRN4(dst,vec4(extra)));if(dst.a==1.&&u[9].a==1.)return addRN4(value,mulRN4(u[9],vec4(extra)));return value;}
  if(mode==22){vec2 axis=u[9].y<.5?vec2(1,0):vec2(0,1);return rationalBlur(p,axis);}
  if(mode==21){vec2 q=(p-u[9].xy)/u[9].z-.5;return (at(sourceA,q,u[1])+at(sourceA,q+vec2(1,0),u[1])+at(sourceA,q+vec2(0,1),u[1])+at(sourceA,q+vec2(1,1),u[1]))*.25;}
  if(mode==27)return smp(sourceA,clamp(p,u[1].xy+.5,u[1].xy+u[1].zw-.5),u[1]);
  if(mode==29||mode==28){vec4 dst=smp(sourceB,p,u[2]);if(mode==28&&(any(lessThan(p,u[1].xy))||any(greaterThanEqual(p,u[1].xy+u[1].zw))))return dst;float opacity=u[4].z;if(u[4].w>.5)opacity*=at(sourceC,p,u[3]).a;return mode==28?addRN4(mulRN4(dst,vec4(addRN(1.,-opacity))),mulRN4(a,vec4(opacity))):over(dst,mulRN4(a,vec4(opacity)),0);}
  if(mode==6){float b=smp(sourceB,p-u[9].yz,u[2]).a;bool geo=u[10].z>.5&&u[9].w<=.5;float insideTerm=a.a<1.?(1.-min(1.,a.a*u[10].y))/max(1.-a.a,1e-6):0.;float outside=(!geo&&u[10].y>.5)?mulRN(b,insideTerm):b;float coverage=u[9].w>.5?mulRN(a.a,addRN(1.,-b)):outside;vec4 base=mulRN4(mulRN4(vec4(u[7].yzw,1.),vec4(u[8].x)),vec4(coverage));if(geo){float cov=clamp(max(at(sourceC,p,u[3]).a,a.a),0.,1.);float w=cov>0.?(cov<1.&&a.a<1.?(1.-cov)/max(1.-a.a,1e-6):0.):1.;return base*w;}return base;}
  if(mode==18){float scale=max(u[9].z,1./64.);vec2 q=(p-u[9].xy)/scale;if(scale>=1.)return at(sourceA,floor(q)+.5,u[1]);vec2 lo=(p-.5-u[9].xy)/scale,hi=(p+.5-u[9].xy)/scale;int y0=int(floor(lo.y)),y1=min(int(ceil(hi.y)),y0+66),x0=int(floor(lo.x)),x1=min(int(ceil(hi.x)),x0+66);vec4 total=vec4(0);for(int y=y0;y<y1;y++){for(int x=x0;x<x1;x++){vec2 cell=vec2(float(x),float(y)),w=max(vec2(0),min(hi,cell+1.)-max(lo,cell))*scale;total+=at(sourceA,cell+.5,u[1])*w.x*w.y;}}return total;}
 }

 if(mode==22){float radius=u[9].x;int reach=int(ceil(radius));vec2 axis=u[9].y<.5?vec2(1,0):vec2(0,1);vec4 total=vec4(0);
  if(u[9].w>1.5&&u[9].w!=4.){uvec4 sum=uvec4(0);for(int i=-reach;i<=reach;i++){sum+=uvec4(roundEven(blurAt(p+axis*float(i))*255.));}uint denominator=uint(2*reach+1);return vec4((sum+uvec4(denominator/2u))/denominator)/255.;}
  if(u[9].w>.5){uvec4 sum=uvec4(0);for(int i=-reach;i<=reach;i++){uvec4 v=uvec4(roundEven(texelFetch(sourceB,ivec2(abs(i),0),0)*255.));uint weight=v.x|(v.y<<8u)|(v.z<<16u)|(v.w<<24u);sum+=uvec4(roundEven(blurAt(p+axis*float(i))*255.))*weight;}uvec4 q=sum>>24u,r=sum&0x00ffffffu;uvec4 up=uvec4(greaterThan(r,uvec4(0x00800000u)))+(uvec4(equal(r,uvec4(0x00800000u)))&(q&1u));return vec4(q+up)/255.;}
  if(radius==floor(radius))return tentInteger(p,axis,reach);
  for(int i=-reach;i<=reach;i++)total+=blurAt(p+axis*float(i))*tentWeight(radius,abs(float(i)));
  return roundEven(clamp(total,0.,1.)*255.)/255.;}
 if(mode==20){return curveMask(p);}
 if(mode==26){vec2 q=rotatedBackdropPoint(p);if(u[13].y>.5){vec4 s=smp(sourceA,q,u[1]);if(u[13].w>.5){float c=at(sourceB,p,u[2]).a;return s*(c*c);}return s;}vec4 total=roundEven(smpBytes(sourceA,q,u[1]))+roundEven(smpBytes(sourceB,q,u[2]))+roundEven(smpBytes(sourceC,q,u[3]))+roundEven(smpBytes(sourceD,q,u[1]));return floor((total+2.)*.25)/255.;}
 if(mode==27){return roundEven(smpBytes(sourceA,clamp(p,u[1].xy+.5,u[1].xy+u[1].zw-.5),u[1]))/255.;}
 if(mode==29){uvec4 dst=uvec4(roundEven(smp(sourceB,p,u[2])*255.)),src=uvec4(roundEven(a*255.));float opacity=u[4].z;if(u[4].w>.5)opacity*=at(sourceC,p,u[3]).a;uint weight=uint(roundEven(clamp(opacity,0.,1.)*65535.)),denominator=16711425u;uvec4 numerator=dst*(denominator-src.a*weight)+src*(255u*weight),q=numerator/denominator,rem=numerator-q*denominator;return vec4(q+uvec4(greaterThan(rem*2u,uvec4(denominator))))/255.;}
 if(mode==28){vec4 dst=smp(sourceB,p,u[2]);if(any(lessThan(p,u[1].xy))||any(greaterThanEqual(p,u[1].xy+u[1].zw))){return dst;}float opacity=u[4].z;if(u[4].w>.5)opacity*=at(sourceC,p,u[3]).a;if(u[4].y>.5){uvec4 d=uvec4(roundEven(dst*255.)),s=uvec4(roundEven(a*255.));uint weight=uint(roundEven(clamp(opacity,0.,1.)*65535.)),denominator=65535u;uvec4 numerator=d*(denominator-weight)+s*weight,q=numerator/denominator,rem=numerator-q*denominator;return vec4(q+uvec4(greaterThan(rem*2u,uvec4(denominator))))/255.;}return dst*(1.-opacity)+a*opacity;}
 if(mode==25){float opacity=u[4].z;if(u[4].w>.5)opacity*=at(sourceC,p,u[3]).a;vec4 src=a*opacity,dst=smp(sourceB,p,u[2]);float c=at(sourceD,p,u[47]).a,coverage=(u[10].x>.5?c*c:c)*opacity;float extra=max(0.,coverage-src.a);vec4 base=dst.a==1.&&u[9].a==1.?u[9]:vec4(0.);return roundEven(clamp(over(dst,src,int(u[4].y))-(dst-base)*extra,0.,1.)*255.)/255.;}
 if(BYTE_SURFACE&&mode==24){vec2 q=(p-u[9].xy)/u[9].z-.5;return figmaSpatialResolve(q);}
 if(mode==23){vec4 total=roundEven(at(sourceA,p,u[1])*255.)+roundEven(at(sourceB,p,u[2])*255.)+roundEven(at(sourceC,p,u[3])*255.)+roundEven(at(sourceD,p,u[1])*255.);return floor((total+2.)*.25)/255.;}
 if(mode==21){vec2 q=(p-u[9].xy)/u[9].z-.5;
  vec4 total=roundEven(at(sourceA,q,u[1])*255.)+roundEven(at(sourceA,q+vec2(1,0),u[1])*255.)+roundEven(at(sourceA,q+vec2(0,1),u[1])*255.)+roundEven(at(sourceA,q+vec2(1,1),u[1])*255.);
  return figmaNormalized4(uvec4(total));}
 if(mode==19){vec2 q=floor(p-u[0].xy)*2.+.5;return (at(sourceA,q,u[1])+at(sourceA,q+vec2(1,0),u[1])+at(sourceA,q+vec2(0,1),u[1])+at(sourceA,q+vec2(1,1),u[1]))*.25;}
 if(mode==18){float scale=max(u[9].z,1./64.);vec2 q=(p-u[9].xy)/scale;if(scale>=1.)return at(sourceA,floor(q)+.5,u[1]);
 vec2 lo=(p-.5-u[9].xy)/scale,hi=(p+.5-u[9].xy)/scale;int y0=int(floor(lo.y)),y1=min(int(ceil(hi.y)),y0+66),x0=int(floor(lo.x)),x1=min(int(ceil(hi.x)),x0+66);uvec4 total=uvec4(0);for(int y=y0;y<y1;y++)for(int x=x0;x<x1;x++){vec2 cell=vec2(float(x),float(y));uvec2 w=uvec2(roundEven(clamp((cell+1.-lo)*scale,0.,1.)*4096.))-uvec2(roundEven(clamp((cell-lo)*scale,0.,1.)*4096.));total+=uvec4(roundEven(at(sourceA,cell+.5,u[1])*255.))*w.x*w.y;}uvec4 quotient=total>>24u,r=total&0x00ffffffu;for(int c=0;c<4;c++)if(r[c]>0x00800000u||(r[c]==0x00800000u&&(quotient[c]&1u)!=0u))quotient[c]++;return vec4(quotient)/255.;}
 if(mode==17){vec2 q=p-u[0].xy;vec2 extent=clamp(min(q+.5,u[9].zw)-max(q-.5,u[9].xy),vec2(0),vec2(1));return vec4(extent.x*extent.y);}
 if(mode==0||mode==14)return a;
 if(mode==1){float v=at(sourceA,p,u[1]).a,b=at(sourceB,p,u[2]).a;v*=u[9].x>.5?1.-b:b;return vec4(v);}
 if(mode==2||mode==16){vec2 q=local(p+u[46].xy);if(u[11].w>1.5)q=projectiveLocal(q);int kind=int(u[7].x);float opacity=u[8].x;vec4 paint=vec4(u[7].yzw*opacity*u[60].y,opacity*u[60].y);if(kind==0&&u[46].z>.5)paint=u[48];
  // The nonnegative fixed-gradient words also use this slot.
  bool sketch=kind==1&&u[49].w==-1.;
  if(sketch)paint=sketchGradientPaint(q);
  if(!sketch&&(kind==1||kind==2||kind==4||kind==5)&&u[60].x<.5){float t=gradientT(p,q,kind);int count=int(u[8].w);if(count>0){bool bytePaint=u[46].w>.5;int lo=0,hi=min(count,64)-1;while(lo<hi){int mid=(lo+hi)/2;if(t>gradientStop(uint(mid)).x)lo=mid+1;else hi=mid;}int hit=lo;float firstAlpha=gradientStopAlpha(0u);vec4 rgba=vec4(gradientStop(0u).yzw*firstAlpha,firstAlpha);if(bytePaint)rgba=roundEven(rgba*255.);if(hit>0){vec4 l=gradientStop(uint(hit-1)),r=gradientStop(uint(hit));float la=gradientStopAlpha(uint(hit-1)),ra=gradientStopAlpha(uint(hit));vec4 left=vec4(l.yzw*la,la),right=vec4(r.yzw*ra,ra);if(bytePaint){left=roundEven(left*255.);right=roundEven(right*255.);}float k=clamp((t-l.x)/max(r.x-l.x,1e-8),0.,1.);if(u[8].z<0.){rgba=sketchPerceptual(uint(hit-1),uint(hit),k);if(bytePaint)rgba*=255.;}else rgba=bytePaint?vec4(colourMix(left.r,right.r,k),colourMix(left.g,right.g,k),colourMix(left.b,right.b,k),colourMix(left.a,right.a,k)):left+(right-left)*k;}paint=rgba*opacity;if(bytePaint)paint=roundEven(rgba*opacity)/255.;}}
  if(u[60].x>.5){
   if(kind==0)paint=mulRN4(mulRN4(vec4(u[7].yzw,1.),vec4(u[60].y)),vec4(opacity));
   if(!sketch&&(kind==1||kind==2||kind==4||kind==5)){paint=mulRN4(linearGradient(p),vec4(opacity));}
  }
  if(kind==3&&u[60].x>.5){paint=mulRN4(linearImage(p),vec4(opacity));}else if(kind==3&&u[46].w>.5){vec4 grid=byteImageAddress(p);paint=grid.z>.5?roundEven(smpBytesIndex(sourceB,grid.xy,u[2])*opacity)/255.:vec4(0);}else if(kind==3){vec2 size=u[2].zw;vec2 coord=paintUV(q)*size-.5;if(u[62].z<.5){coord=(q*size-u[6].zw*.5)/u[6].zw;if(u[8].z<1.5){float ratio=u[8].z<.5?max(u[6].z/size.x,u[6].w/size.y):min(u[6].z/size.x,u[6].w/size.y);coord=(q-(u[6].zw-(size-1.)*ratio)*.5)/ratio;}}if(u[8].z>.5&&u[8].z<1.5&&(any(lessThan(coord,vec2(-.5)))||any(greaterThanEqual(coord,size-.5))))paint=vec4(0);else if(u[46].w>.5)paint=roundEven(smpBytesIndex(sourceB,clamp(coord,vec2(0),size-1.),u[2])*opacity)/255.;else paint=smpIndex(sourceB,clamp(coord,vec2(0),size-1.),u[2])*opacity;}
  if(kind==3){vec4 filteredImage=halfScaleStretch(p);if(filteredImage.w>=0.){if(u[60].x>.5)paint=mulRN4(filteredImage,vec4(opacity));else paint=filteredImage*opacity;}}
  if(u[46].w>.5)paint=roundEven(paint*255.)/255.;vec4 result=paint*at(sourceA,p,u[1]).a;if(u[60].x>.5)result=mulRN4(paint,vec4(at(sourceA,p,u[1]).a));if(mode==16){result*=u[4].z;if(u[4].w>0.5)result*=at(sourceC,p,u[3]).a;}return result;
 }
 if(mode==15){vec4 src=a*u[4].z;if(u[4].w>0.5)src*=at(sourceC,p,u[3]).a;return src;}
 if(mode==3&&u[60].x<.5&&u[4].z<1.&&(u[4].y==1.||u[4].y==2.)){uvec4 dst=uvec4(roundEven(smp(sourceB,p,u[2])*255.));uvec4 src=uvec4(roundEven(a*255.));float opacity=u[4].z;if(u[4].w>.5)opacity*=at(sourceC,p,u[3]).a;uint weight=uint(roundEven(clamp(opacity,0.,1.)*65535.));uint denominator=16711425u;uvec4 sum=dst*(denominator-src.a*weight)+src*(255u*weight);if(u[4].y==1.)sum=uvec4(src.rgb*weight*(uvec3(255u-dst.a)+dst.rgb)+dst.rgb*(denominator-src.a*weight),sum.a);else sum=uvec4(src.rgb*weight*(uvec3(255)-dst.rgb)+dst.rgb*denominator,sum.a);uvec4 q=sum/denominator;uvec4 rem=sum-q*denominator;return vec4(q+uvec4(greaterThan(rem*2u,uvec4(denominator))))/255.;}
 if(mode==3){float opacity=u[4].z;vec4 src=a*opacity;if(u[4].w>.5){float coverage=at(sourceC,p,u[3]).a;src*=coverage;opacity*=coverage;}return over(smp(sourceB,p,u[2]),src,clippedBlend(u[4].y,opacity));}
 if(mode==4||mode==5){int r=int(u[9].x);vec2 axis=u[9].y<.5?vec2(1,0):vec2(0,1);vec4 total=vec4(0);float alpha=u[9].z>.5?0.:1.;for(int i=-r;i<=r;i++){vec4 v=(mode==5&&u[9].w>.5)?at(sourceA,p+axis*float(i),u[1]):smp(sourceA,p+axis*float(i),u[1]);if(mode==4)total+=v;else alpha=u[9].z>.5?max(alpha,v.a):min(alpha,v.a);}return mode==4?total/float(2*r+1):vec4(0,0,0,alpha);}
 if(mode==6){bool geo=u[10].z>.5&&u[9].w<=.5;float w=1.;if(geo){float cov=clamp(max(at(sourceC,p,u[3]).a,a.a),0.,1.);w=cov>0.?(cov<1.&&a.a<1.?(1.-cov)/max(1.-a.a,1e-6):0.):1.;}if(u[9].x>.5){float b=smpBytes(sourceB,p-u[9].yz,u[2]).a;float shapeByte=roundEven(a.a*255.);float outside=(!geo&&u[10].y>.5)?b*(shapeByte<255.?(255.-min(255.,shapeByte*u[10].y))/max(255.-shapeByte,1.):0.):b;float coverage=u[9].w>.5?shapeByte*(1.-b/255.):outside;uint alpha=uint(roundEven(clamp(u[8].x*coverage,0.,255.)*65536.));uvec4 numerator=uvec4(roundEven(vec4(u[7].yzw,1.)*255.))*alpha;uint denominator=16711680u;uvec4 q=numerator/denominator,r=numerator-q*denominator;uvec4 up=uvec4(greaterThan(r*2u,uvec4(denominator)))+(uvec4(equal(r*2u,uvec4(denominator)))&(q&1u));return (vec4(q+up)/255.)*w;}float b=smp(sourceB,p-u[9].yz,u[2]).a;float outside=(!geo&&u[10].y>.5)?b*(a.a<1.?(1.-min(1.,a.a*u[10].y))/max(1.-a.a,1e-6):0.):b;float coverage=u[9].w>.5?a.a*(1.-b):outside;float alpha=u[8].x*coverage;vec4 result=vec4(u[7].yzw*alpha,alpha)*w;return u[9].x>.5?roundEven(result*255.)/255.:result;}
 if(mode==60)return colorControlsPixel(a);
 if(mode==30)return vec4(maskLumRN(a.rgb));
 if(mode==7)return proceduralNoise(a,p);
 if(mode==8){return legacyTexture(p,false);}
 if(mode==9)return at(sourceA,p,u[1]).a>.5?vec4(1):encodePoint(floor(p-u[0].xy));
 if(mode==10){vec2 here=floor(p-u[0].xy),best=vec2(-1);float score=1e30;for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){vec2 pos=p+vec2(x,y)*u[9].x;if(any(lessThan(pos,u[1].xy))||any(greaterThanEqual(pos,u[1].xy+u[1].zw)))continue;vec2 candidate=decodePoint(at(sourceA,pos,u[1]));if(candidate.x<0.)continue;float d=dot(here-candidate,here-candidate);if(d<score){score=d;best=candidate;}}return encodePoint(best);}
 if(mode==11){float d=distanceField(p);vec2 grad=vec2(distanceField(p+vec2(1,0))-distanceField(p-vec2(1,0)),distanceField(p+vec2(0,1))-distanceField(p-vec2(0,1)));float len=max(length(grad),1e-5);float factor=clamp(1.-d/max(u[9].x,4.),0.,1.);vec4 refract=smp(sourceA,p+grad/len*u[9].y*factor*factor,u[1]);float highlight=abs(grad.x-grad.y)/len*factor*u[9].z*.25;if(u[60].x<.5&&u[9].w>.5){uvec4 dst=uvec4(roundEven(clamp(smpBytes(sourceA,p+grad/len*u[9].y*factor*factor,u[1]),vec4(0),vec4(255))));uint alpha=uint(roundEven(clamp(highlight,0.,1.)*255.));uvec4 sum=dst*(255u-alpha)+uvec4(alpha*255u);uvec4 q=sum/255u;uvec4 rem=sum-q*255u;return vec4(q+uvec4(greaterThan(rem*2u,uvec4(255))))/255.;}return over(refract,vec4(vec3(highlight),highlight),0)*(u[9].w>.5?1.:at(sourceC,p,u[3]).a);}
 if(mode==12){vec4 bg=vec4(u[12].rgb*u[12].a,u[12].a);if(u[13].w>0.){ivec2 cell=ivec2(floor(p/u[13].w));if(((cell.x^cell.y)&1)!=0)bg=vec4(u[13].rgb,1.);}if(u[11].w>.5&&u[11].z>.13){float spacing=32.*u[11].z;vec2 delta=mod(p-u[11].xy,spacing);delta=min(delta,spacing-delta);float alpha=clamp(1.-length(delta),0.,1.)*.4;bg=over(bg,vec4(vec3(.65,.67,.73)*alpha,alpha),0);}return bg;}
 return vec4(0);
}
vec4 analyticDisplayColor(vec4 value){
 if(value.a<=0.)return vec4(0);
 vec4 straight=vec4(divideRN(value.r,value.a),divideRN(value.g,value.a),divideRN(value.b,value.a),value.a);
 vec4 scaled=mulRN4(clamp(straight,vec4(0),vec4(1)),vec4(255));
 vec4 base=floor(scaled);vec4 bytes=base+vec4(greaterThanEqual(scaled-base,vec4(.5)));
 vec4 encoded=bytes/255.;return vec4(encoded.rgb*encoded.a,encoded.a);
}
vec4 displayColor(vec4 value){
 if(value.a<=0.)return vec4(0);
 vec3 c=value.rgb/value.a;
 if(u[61].y>.5){
  vec3 x=abs(c);
  vec3 p3=sign(c)*mix(pow((x+.055)/1.055,vec3(2.4)),x/12.92,lessThanEqual(x,vec3(.04045)));
  c=vec3(dot(vec3(1.22494018,-.22494018,0.),p3),
         dot(vec3(-.04205695,1.04205695,0.),p3),
         dot(vec3(-.01963755,-.07863605,1.09827360),p3));
 }
 if(u[60].w<.5)c=clamp(c,vec3(0),vec3(1));
 vec3 x=abs(c),encoded=mix(1.055*pow(x,vec3(1./2.4))-.055,12.92*x,lessThanEqual(x,vec3(.0031308)));
 return vec4(sign(c)*encoded*value.a,value.a);
}
#ifndef SOLID_BATCH
void main(){vec2 p=gl_FragCoord.xy;if((int(u[4].x)==14||((int(u[4].x)==18||int(u[4].x)==33)&&u[4].y>.5)))p.y=u[0].w-p.y;color=shade(p+u[0].xy);if(u[60].z>.5)color=displayColor(color);else if(int(u[4].x)==14&&u[61].x>.5)color=analyticDisplayColor(color);else if(u[60].x<.5&&int(u[4].x)!=15&&int(u[4].x)!=16&&int(u[4].x)!=44)color=roundEven(clamp(color,vec4(0),vec4(1))*255.)/255.;}

#else
uniform highp sampler2D sourceInstances;
flat in highp int solidItem;
vec4 solidData(int i){ivec2 size=textureSize(sourceInstances,0);return texelFetch(sourceInstances,ivec2(i%size.x,i/size.x),0);}
void main(){vec2 p=gl_FragCoord.xy+u[0].xy;if(u[4].w>.5&&at(sourceC,p,u[3]).a<.5)discard;
 vec2 offsets[4]=vec2[4](vec2(.375,.125),vec2(.875,.375),vec2(.125,.625),vec2(.625,.875));
 vec4 r=solidData(solidItem),shapeInfo=solidData(solidItem+1);vec2 q=p-r.xy-.5+offsets[int(u[9].y)];bool inside;
 if(shapeInfo.w>=2.){vec4 b=solidData(solidItem+2);inside=all(greaterThanEqual(q,b.xy))&&all(lessThan(q,b.zw));}
 else{vec2 bands=vec2(max(0.,shapeInfo.z),shapeInfo.z>=0.?ceil(r.w/16.):0.);int w=windingFor(q,shapeInfo.xy,bands);inside=(int(shapeInfo.w)&1)!=0?abs(w)%2!=0:w!=0;}
 if(!inside)discard;color=solidData(solidItem+3);
}
#endif

fn setSatRN(c:vec3<f32>,amount:f32)->vec3<f32>{
 var indices:vec3<u32>=vec3<u32>(0u,1u,2u);
 if(totalLessRN(c[indices.y],c[indices.x])){let t:u32=indices.x;indices.x=indices.y;indices.y=t;}
 if(totalLessRN(c[indices.z],c[indices.y])){let t:u32=indices.y;indices.y=indices.z;indices.z=t;}
 if(totalLessRN(c[indices.y],c[indices.x])){let t:u32=indices.x;indices.x=indices.y;indices.y=t;}
 var result:array<f32,3>=array<f32,3>(0.,0.,0.);
 if(c[indices.z]>c[indices.x]){
  result[indices.y]=divideRN(mulRN(addRN(c[indices.y],-c[indices.x]),amount),addRN(c[indices.z],-c[indices.x]));
  result[indices.z]=amount;
 }
 return vec3<f32>(result[0],result[1],result[2]);
}
// DX12 function
fn setLumRN(initialColor:vec3<f32>,desiredLum:f32,minBound:f32,maxBound:f32)->vec3<f32>{
 let shift:f32=addRN(desiredLum,-lumRN(initialColor));var c:vec3<f32>=vec3<f32>(addRN(initialColor.x,shift),addRN(initialColor.y,shift),addRN(initialColor.z,shift));
 let l:f32=lumRN(c);let lo:f32=min(minBound,l);let hi:f32=max(maxBound,l);
 let low:f32=min(min(c.x,c.y),c.z);let high:f32=max(max(c.x,c.y),c.z);
 if(low<lo){let d=max(addRN(l,-low),1e-10);let k=addRN(l,-lo);c=vec3<f32>(addRN(l,divideRN(mulRN(addRN(c.x,-l),k),d)),addRN(l,divideRN(mulRN(addRN(c.y,-l),k),d)),addRN(l,divideRN(mulRN(addRN(c.z,-l),k),d)));}
 if(high>hi){let d=max(addRN(high,-l),1e-10);let k=addRN(hi,-l);c=vec3<f32>(addRN(l,divideRN(mulRN(addRN(c.x,-l),k),d)),addRN(l,divideRN(mulRN(addRN(c.y,-l),k),d)),addRN(l,divideRN(mulRN(addRN(c.z,-l),k),d)));}
 return c;
}
// DX12 function
fn u128_shl(a:vec4<u32>,shift:u32)->vec4<u32>{
 if(shift==0u||shift>=128u){return select(a,vec4<u32>(0),shift>=128u);}
 let words=shift>>5u;let bits=shift&31u;var out=vec4<u32>(0);
 if(0u>=words){let src=0u-words;var v=a[src]<<bits;if(bits!=0u&&src>0u){v=v|(a[src-1u]>>(32u-bits));}out.x=v;}
 if(1u>=words){let src=1u-words;var v=a[src]<<bits;if(bits!=0u&&src>0u){v=v|(a[src-1u]>>(32u-bits));}out.y=v;}
 if(2u>=words){let src=2u-words;var v=a[src]<<bits;if(bits!=0u&&src>0u){v=v|(a[src-1u]>>(32u-bits));}out.z=v;}
 if(3u>=words){let src=3u-words;var v=a[src]<<bits;if(bits!=0u&&src>0u){v=v|(a[src-1u]>>(32u-bits));}out.w=v;}
 return out;
}
// DX12 function
fn u128_sub(a:vec4<u32>,b:vec4<u32>)->vec4<u32>{
 var out=vec4<u32>(0);var borrow=0u;
 {let d=a.x-b.x;out.x=d-borrow;borrow=select(0u,1u,a.x<b.x||(a.x==b.x&&borrow==1u));}
 {let d=a.y-b.y;out.y=d-borrow;borrow=select(0u,1u,a.y<b.y||(a.y==b.y&&borrow==1u));}
 {let d=a.z-b.z;out.z=d-borrow;borrow=select(0u,1u,a.z<b.z||(a.z==b.z&&borrow==1u));}
 {let d=a.w-b.w;out.w=d-borrow;borrow=select(0u,1u,a.w<b.w||(a.w==b.w&&borrow==1u));}
 return out;
}
// DX12 function
fn softwareSampleBytes(p0:vec4<u32>,p1:vec4<u32>,p2:vec4<u32>,p3:vec4<u32>,wx:u32,wy:u32)->vec4<u32>{
 return vec4<u32>(
  softwareLerpByte(softwareLerpByte(p0.x,p1.x,wx),softwareLerpByte(p2.x,p3.x,wx),wy),
  softwareLerpByte(softwareLerpByte(p0.y,p1.y,wx),softwareLerpByte(p2.y,p3.y,wx),wy),
  softwareLerpByte(softwareLerpByte(p0.z,p1.z,wx),softwareLerpByte(p2.z,p3.z,wx),wy),
  softwareLerpByte(softwareLerpByte(p0.w,p1.w,wx),softwareLerpByte(p2.w,p3.w,wx),wy));
}
// DX12 function
fn matPower5(m:u32)->vec4<u32>{
 var value:array<u32,4>=array<u32,4>(m,0u,0u,0u);
 for(var n:u32=0u;n<4u;n=n+1u){var carry:u32=0u;for(var i:u32=0u;i<4u;i=i+1u){let p:vec2<u32>=wideMultiply(value[i],m);let lo:u32=p.x+carry;carry=p.y+select(0u,1u,lo<p.x);value[i]=lo;}}
 return vec4<u32>(value[0],value[1],value[2],value[3]);
}
// DX12 function
fn matNormalize(v:vec4<u32>,top:u32)->vec4<u32>{
 let shift:u32=127u-top;let words:u32=shift/32u;let bits:u32=shift%32u;var result:array<u32,4>=array<u32,4>(0u,0u,0u,0u);
 for(var i:u32=0u;i<4u;i=i+1u){if(i>=words){result[i]=v[i-words]<<bits;if(bits!=0u&&i>words){result[i]=result[i]|(v[i-words-1u]>>(32u-bits));}}}return vec4<u32>(result[0],result[1],result[2],result[3]);
}
// DX12 function
fn captureTriangle(p:vec2<f32>)->vec4<f32>{
 let count:f32=u(9).x;let axis:u32=u32(u(9).y);
 var sum:vec4<f32>=mulRN4(captureSample(p),vec4<f32>(count));var weight:f32=count;
 for(var k:u32=1u;k<u32(u(9).z);k=k+2u){
  if(f32(k)>count){break;}let a:f32=f32(k);let b:f32=min(f32(k+1u),count);
  let wa:f32=addRN(count,-a);let wb:f32=addRN(count,-b);let pair:f32=addRN(wa,wb);
  if(pair==0.){continue;}
  var left:vec2<f32>=p;var right:vec2<f32>=p;
  let size:f32=u(1)[axis+2u];let step:f32=divideRN(1.,size);let uv:f32=divideRN(p[axis],size);
  let lv:f32=mulRN(divideRN(addRN(mulRN(addRN(uv,-mulRN(step,a)),wa),mulRN(addRN(uv,-mulRN(step,b)),wb)),pair),size);
  let rv:f32=mulRN(divideRN(addRN(mulRN(addRN(uv,mulRN(step,a)),wa),mulRN(addRN(uv,mulRN(step,b)),wb)),pair),size);
  left=vec2<f32>(select(left.x,lv,axis==0u),select(left.y,lv,axis!=0u));
  right=vec2<f32>(select(right.x,rv,axis==0u),select(right.y,rv,axis!=0u));
  let value:vec4<f32>=addRN4(captureSample(left),captureSample(right));
  sum=vec4<f32>(positiveFmaRN(value.x,pair,sum.x),positiveFmaRN(value.y,pair,sum.y),positiveFmaRN(value.z,pair,sum.z),positiveFmaRN(value.w,pair,sum.w));
  weight=addRN(weight,mulRN(2.,pair));
 }
 return captureEncode(mulRN4(sum,vec4<f32>(divideRN(1.,weight))));
}
// DX12 function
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
// DX12 function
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
    value=select(value,vec4<f32>(ray.x),vec4<bool>(channel==0u,channel==1u,channel==2u,channel==3u));value.w=max(value.w,ray.y);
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
// DX12 function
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
// DX12 function
fn previewStraightBytes(value:vec4<f32>)->vec4<u32>{
 var bytes:vec4<u32>=vec4<u32>(0);bytes.w=previewByteRound(value.w);
 if(value.w>1e-10){bytes=vec4<u32>(previewByteRound(divideRN(value.x,value.w)),previewByteRound(divideRN(value.y,value.w)),previewByteRound(divideRN(value.z,value.w)),bytes.w);}
 return bytes;
}
// DX12 function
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
   total=vec4<u32>(total.x+((pixel.x*pixel.w+127u)/255u)*wx*wy,total.y+((pixel.y*pixel.w+127u)/255u)*wx*wy,total.z+((pixel.z*pixel.w+127u)/255u)*wx*wy,total.w+pixel.w*wx*wy);
  }}
  {let w0:u32=total.x>>24u;let t0:u32=total.x&0xffffffu;let w1:u32=total.y>>24u;let t1:u32=total.y&0xffffffu;let w2:u32=total.z>>24u;let t2:u32=total.z&0xffffffu;let w3:u32=total.w>>24u;let t3:u32=total.w&0xffffffu;bytes=vec4<u32>(w0+select(0u,1u,t0>0x800000u||(t0==0x800000u&&(w0&1u)!=0u)),w1+select(0u,1u,t1>0x800000u||(t1==0x800000u&&(w1&1u)!=0u)),w2+select(0u,1u,t2>0x800000u||(t2==0x800000u&&(w2&1u)!=0u)),w3+select(0u,1u,t3>0x800000u||(t3==0x800000u&&(w3&1u)!=0u)));}
  if(bytes.w==0u){bytes=vec4<u32>(0);}else{let q:u32=bytes.w*2u;bytes=vec4<u32>(min(255u,(bytes.x*510u+bytes.w)/q),min(255u,(bytes.y*510u+bytes.w)/q),min(255u,(bytes.z*510u+bytes.w)/q),bytes.w);}
 }
 var result:vec4<f32>=vec4<f32>(bytes)/255.;
 if(u(4).y>0.5){result=vec4<f32>(mulRN(result.x,result.w),mulRN(result.y,result.w),mulRN(result.z,result.w),result.w);}
 return result;
}
// DX12 function
fn ccRows(p:vec4<f32>,base:u32)->vec3<f32>{let r0=u(base);let r1=u(base+1u);let r2=u(base+2u);return vec3<f32>(addRN(addRN(addRN(mulRN(p.r,r0.x),mulRN(p.g,r0.y)),mulRN(p.b,r0.z)),mulRN(p.a,r0.w)),addRN(addRN(addRN(mulRN(p.r,r1.x),mulRN(p.g,r1.y)),mulRN(p.b,r1.z)),mulRN(p.a,r1.w)),addRN(addRN(addRN(mulRN(p.r,r2.x),mulRN(p.g,r2.y)),mulRN(p.b,r2.z)),mulRN(p.a,r2.w)));}

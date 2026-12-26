// FXC inlines each sampler, including its 19-word integer fallback.
// Select the source before sampling, retaining a single copy of that code.
fn fxcBackdropCorners(tex:texture_2d<f32>,base:vec2<f32>,r:vec4<f32>)->mat4x4<f32>{
 return mat4x4<f32>(at(tex,base,r),at(tex,base+vec2<f32>(1,0),r),
                    at(tex,base+vec2<f32>(0,1),r),at(tex,base+vec2<f32>(1,1),r));
}
fn fxcBackdrop(p:vec2<f32>)->vec4<f32>{
 let point=rotatedBackdropPoint(p);
 let single=u(13).y>0.5;
 let lanes=min(u32(u(63).z),4u);
 var sum=vec4<f32>(0);
 for(var plane=0u;plane<select(lanes,1u,single);plane++){
  // The fourth plane shares the first rectangle. Match smp's coordinate
  // order, transparent neighbours and exact four-corner interpolation.
  let r=u(select(plane+1u,1u,plane==3u));
  let q=point-r.xy-0.5;
  let base=floor(q)+r.xy+0.5;
  var taps:mat4x4<f32>;
  switch plane {
   case 0u:{taps=fxcBackdropCorners(sourceA,base,r);}
   case 1u:{taps=fxcBackdropCorners(sourceB,base,r);}
   case 2u:{taps=fxcBackdropCorners(sourceC,base,r);}
   default:{taps=fxcBackdropCorners(sourceD,base,r);}
  }
  let s=bsBilinear4(taps[0],taps[1],taps[2],taps[3],fract(q),u32(u(63).w),u32(u(63).z));
  if(single){
   if(u(13).w>0.5){let c=at(sourceB,p,u(2)).a;return mulRN4(s,vec4<f32>(mulRN(c,c)));}
   return s;
  }
  // meanFourRN scales each sample separately, with no addition of +0
  // on the first plane (the sign of a zero sample must be preserved).
  for(var i=0u;i<lanes;i++){
   var v=mulRN(s[i],0.25);
   if(plane!=0u){v=addRN(sum[i],v);}
   sum=select(sum,vec4<f32>(v),vec4<bool>(i==0u,i==1u,i==2u,i==3u));
  }
 }
 return sum;
}

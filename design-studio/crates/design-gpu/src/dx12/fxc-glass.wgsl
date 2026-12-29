// Float exact sampling only. A flat or non-dispersive ray uses the same
// corner and per-component integer sampler as materialSample. Copy its
// alpha directly (even if negative), max alpha only for dispersed rays.
let single = dispersion < 0.001;
let oneRay = single || sameRay;
let lanes = min(u32(u(63).z),4u);
var result = vec4<f32>(0);
let weights = u(24).x;
var value = vec4<f32>(0);
for(var tap=0u;tap<select(u32(u(11).w),1u,single);tap++){
 let spectrum=u(16u+tap);
 let weight=spectrum.w;
 if(!oneRay||tap==0u){
  value=vec4<f32>(0);
  for(var channel=0u;channel<u32(u(11).z);channel++){
   var factor=1.;
   if(!oneRay){
    factor=spectrum[channel];
   }
   let ray=opticalRayChannelAlpha(p,field.xy,factor,channel);
   value=select(value,vec4<f32>(ray.x),vec4<bool>(channel==0u,channel==1u,channel==2u,false));
   value.w=select(max(value.w,ray.y),ray.y,oneRay);
  }
 }
 if(single){result=value;break;}
 for(var i=0u;i<lanes;i++){
  result=select(result,vec4<f32>(addRN(result[i],mulRN(value[i],weight))),vec4<bool>(i==0u,i==1u,i==2u,i==3u));
 }
}
if(!single){
 for(var i=0u;i<lanes;i++){result=select(result,vec4<f32>(divideRN(result[i],weights)),vec4<bool>(i==0u,i==1u,i==2u,i==3u));}
}
if(field.w>0.5&&result.w==0.){field.z=0.;}
let lift=clamp(field.z,0.,1.);
var alphaLift=0.;
if(lift>0.&&result.w<1.){alphaLift=mulRN(addRN(1.,-result.w),lift);}
for(var i=0u;i<lanes;i++){
 result=select(result,vec4<f32>(addRN(result[i],select(field.z,alphaLift,i==3u))),vec4<bool>(i==0u,i==1u,i==2u,i==3u));
}
if(alphaLift>0.){result.w=min(result.w,1.);}
let tint=u(15);
if(!(tint.a<=0.||result.a<=0.)){
 let inverse=addRN(1.,-tint.a);
 for(var i=0u;i<u32(u(11).z);i++){
  result=select(result,vec4<f32>(addRN(mulRN(tint[i],result.a),mulRN(result[i],inverse))),vec4<bool>(i==0u,i==1u,i==2u,i==3u));
 }
}
if(u(9).w>0.5){return result;}
let mask=at(sourceC,p,u(3)).a;
for(var i=0u;i<lanes;i++){result=select(result,vec4<f32>(mulRN(result[i],mask)),vec4<bool>(i==0u,i==1u,i==2u,i==3u));}
return result;

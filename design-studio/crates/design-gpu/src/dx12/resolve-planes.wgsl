fn resolvePlanes(q:vec2<f32>)->vec4<f32>{
 var result=vec4<f32>(0);
 for(var tap=0u;tap<min(u32(u(63).w),16u);tap++){
  let pos=q+vec2<f32>(f32(tap&1u),f32((tap>>1u)&1u));
  var v:vec4<f32>;
  switch tap>>2u {
   case 0u:{v=at(sourceA,pos,u(1));}
   case 1u:{v=at(sourceB,pos,u(2));}
   case 2u:{v=at(sourceC,pos,u(3));}
   default:{v=at(sourceD,pos,u(1));}
  }
  for(var i=0u;i<min(u32(u(63).z),4u);i++){
   let next=addRN(result[i],mulRN(v[i],0.0625));
   result=select(result,vec4<f32>(next),vec4<bool>(i==0u,i==1u,i==2u,i==3u));
  }
 }
 return result;
}

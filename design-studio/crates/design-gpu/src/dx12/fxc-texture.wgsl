// Both clipped samples use the identical four-tap sampler. One dynamic
// loop also keeps the exact fifth-root search at a single FXC call site.
let delta=at(sourceB,p,u(2)).xy;
let original=at(sourceA,p,u(1));
var offset=delta;
var sampled=vec4<f32>(0);
let count=min(u32(u(63).z),2u);
for(var passIndex=0u;passIndex<count;passIndex++){
 sampled=materialSample(p,offset);
 if(u(10).w<0.5){break;}
 if(passIndex==1u){
  if(!(sampled.a>0.)){sampled=original;}
  break;
 }
 if((bitcast<u32>(original.a)&0x7fffffffu)==0u){return vec4<f32>(0);}
 let alpha=vec2<f32>(original.a,sampled.a);
 var roots=vec2<f32>(0);
 for(var i=0u;i<count;i++){roots=select(roots,vec2<f32>(materialRoot5(alpha[i])),vec2<bool>(i==0u,i==1u));}
 let weight=mulRN(roots.x,roots.y);
 offset=vec2<f32>(mulRN(delta.x,weight),mulRN(delta.y,weight));
}
return textureBlendPixel(original,sampled);

@group(0) @binding(0) var<uniform> config:ByteTentConfig;
@group(0) @binding(1) var sourceAlpha:texture_2d<f32>;
@group(0) @binding(2) var<storage,read> prefixes:array<vec4<u32>>;
fn btPrefix(line:u32,at:i32,length:u32)->vec4<u32>{
 if(at<0){return vec4<u32>(0u);}return prefixes[line*length+min(u32(at),length-1u)];
}
fn btAlpha(pixel:vec2<i32>)->u32{
 if(any(pixel<vec2<i32>(0))||any(pixel>=vec2<i32>(config.dims.xy))){return 0u;}
 return u32(round(textureLoad(sourceAlpha,pixel,0).a*255.));
}
// Exact rounded byte quotient for 0 <= numerator <= 255 * denominator with
// denominator = 6 * radius^2 <= 25,165,824. The float32 estimate lands within
// +/-1 of floor(numerator / denominator); two exact 64-bit checks pin `low`
// bit-for-bit without an 8-iteration binary search loop.
fn btByte(numerator:vec2<u32>,denominator:u32)->u32{
 let approx=(f32(numerator.y)*4294967296.0+f32(numerator.x))/f32(denominator);
 var low=u32(clamp(floor(approx),0.0,255.0));
 if(!btLe(btMul(denominator,low),numerator)){
  if(low>0u){low=low-1u;}
 }else if(low<255u&&btLe(btMul(denominator,low+1u),numerator)){
  low=low+1u;
 }
 let remainder=btSub(numerator,btMul(denominator,low));let twice=remainder.x*2u;
 let up=twice>denominator||(twice==denominator&&(low&1u)!=0u);
 return low+select(0u,1u,up);
}
@vertex fn byteTentQuad(@builtin(vertex_index) index:u32)->@builtin(position) vec4<f32>{
 let positions=array<vec2<f32>,3>(vec2<f32>(-1.,-1.),vec2<f32>(3.,-1.),vec2<f32>(-1.,3.));return vec4<f32>(positions[index],0.,1.);
}
@fragment fn resolveByteTent(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let horizontal=config.settings.y==0u;let local=vec2<u32>(position.xy);let line=select(local.x,local.y,horizontal);
 if(line<config.settings.z||line>=config.settings.z+config.settings.w){discard;}
 let sourcePixel=vec2<i32>(local)+config.offsets.xy;let center=select(sourcePixel.y,sourcePixel.x,horizontal);
 let length=select(config.dims.y,config.dims.x,horizontal);let radius=i32(config.settings.x);
 let bandLine=line-config.settings.z;
 let leftFirst=center-radius+1;let leftLast=center;
 let rightFirst=center+1;let rightLast=center+radius-1;
 let leftValid=leftLast>=leftFirst&&leftLast>=0&&leftFirst<i32(length);
 let rightValid=rightLast>=rightFirst&&rightLast>=0&&rightFirst<i32(length);
 // Load btPrefix(center) once and reuse it as the shared endpoint of both
 // left and right triangular windows (cuts global prefix reads by 25%).
 var mid=vec4<u32>(0u);
 if(leftValid||rightValid){mid=btPrefix(bandLine,center,length);}
 var left=vec4<u32>(0u);
 if(leftValid){
  let beforeLeft=btPrefix(bandLine,center-radius,length);
  left=vec4<u32>(mid.x-beforeLeft.x,0u,btSub(mid.zw,beforeLeft.zw));
 }
 var right=vec4<u32>(0u);
 if(rightValid){
  let endRight=btPrefix(bandLine,rightLast,length);
  right=vec4<u32>(endRight.x-mid.x,0u,btSub(endRight.zw,mid.zw));
 }
 var leftWeighted=left.zw;
 if(center>=radius){leftWeighted=btSub(leftWeighted,btMul(u32(center-radius),left.x));}
 else{leftWeighted=btAdd(leftWeighted,btMul(u32(radius-center),left.x));}
 var rightWeighted=vec2<u32>(0u);
 if(center+radius>=0){rightWeighted=btSub(btMul(u32(center+radius),right.x),right.zw);}
 let triangular=btAdd(leftWeighted,rightWeighted);
 let centerAlpha=btAlpha(sourcePixel);let delta=select(vec2<i32>(0,1),vec2<i32>(1,0),horizontal)*radius;
 let edges=btAlpha(sourcePixel-delta)+btAlpha(sourcePixel+delta);
 let numerator=btAdd(btSub(btScale(triangular,6u),vec2<u32>(centerAlpha*2u,0u)),vec2<u32>(edges,0u));
 let denominator=6u*config.settings.x*config.settings.x;let alpha=btByte(numerator,denominator);
 return vec4<f32>(0.,0.,0.,f32(alpha)/255.);
}

// draw_region and the four-plane host both upload nine exact sampler terms.
// A uniform bound prevents FXC from duplicating the scalar RN routines.
fn fxcDeviceFourPass(a:vec4<f32>, b:vec4<f32>, c:vec4<f32>, d:vec4<f32>, software:bool) -> vec4<f32> {
 var result=vec4<u32>(0u);
 for(var step=0u;step<min(u32(u(63).z),4u);step++){
  var color=d;
  var weight=1.;
  if(step==1u){color=a;weight=0.5;}
  if(step==2u){color=c;weight=bitcast<f32>(0x3eaaaaabu);}
  if(step==3u){color=b;weight=0.25;}
  result=figmaExportStep(result,color,weight,software);
 }
 return figmaExactByteValue(result);
}

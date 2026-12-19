fn exactFilterChannel(point:vec2<f32>,axis:vec2<f32>,channel:u32)->f32{
 let certified=rfCertifiedChannel(point,axis,channel);
 if(certified.y!=0u){return bitcast<f32>(certified.x);}
 return rfChannel(point,axis,channel);
}
@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.-1.,1.-y*2.,0.,1.);}
@fragment fn fragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 let point=p.xy+u(0).xy;
 let axis=select(vec2<f32>(0,1),vec2<f32>(1,0),u(9).y<0.5);
 return vec4<f32>(exactFilterChannel(point,axis,0u),exactFilterChannel(point,axis,1u),exactFilterChannel(point,axis,2u),exactFilterChannel(point,axis,3u));
}
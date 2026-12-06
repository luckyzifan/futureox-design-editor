import rawVectorShader from '../../../../../design-studio/crates/design-kernel/shaders/vector.wgsl?raw'
import rawSamplingShader from '../../../../../design-studio/crates/design-kernel/shaders/sampling.wgsl?raw'
import rawByteSamplingShader from '../../../../../design-studio/crates/design-kernel/shaders/byte-sampling.wgsl?raw'
import { exactArithmeticIdentities } from './exact-arithmetic-identities'
import { gradientPaintOverWgsl } from './gradient-paint-over'
import { rationalStubWgsl } from './exact-filter'
import { managedBackgroundEntryPoint, managedBackgroundWgsl } from './managed-background'
import { hostedByteImageSource, imageCoordinateSource } from './image-coordinate-source'
import { imageResolveStepWgsl } from './image-resolve-step'
import { scalarCoverageSource } from './scalar-coverage'
import { gradientWindowSource } from './gradient-window-source'
import { gradientPhaseSource } from './gradient-phase-field'

// Windows checkouts can store the raw files with CRLF. Normalize before
// applying the shared source transforms and computing the artifact digest.
export const vectorShader = rawVectorShader.replaceAll('\r\n', '\n')
export const samplingShader = rawSamplingShader.replaceAll('\r\n', '\n')
export const byteSamplingShader = rawByteSamplingShader.replaceAll('\r\n', '\n')

/** Assemble the same source for WebGPU and the offline Windows shader build. */
export function compositorSource({ managed, displayMath, exactIdentities, gradientPhaseFields, backgroundEntry }: {
  managed: boolean; displayMath: boolean; exactIdentities: boolean; gradientPhaseFields: boolean; backgroundEntry?: string
}) {
  const paintEntryPoint = managedBackgroundEntryPoint(managed, displayMath, backgroundEntry)
  const compositorCode =
        `const BYTE_SURFACE:bool=${!managed};\n` +
        (managed
          ? samplingShader + '\n' + rationalStubWgsl
          : byteSamplingShader +
            '\nfn rationalBlur(point:vec2<f32>,axis:vec2<f32>)->vec4<f32>{return vec4<f32>(0);}' + '\nfn bsCorner4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{return a;}') +
        '\n' +
        vectorShader + (paintEntryPoint === 'managedBackgroundFragment' ? managedBackgroundWgsl : '') + `
fn p3WorkingToLinearSrgb(value:vec4<f32>)->vec4<f32>{
 if(value.a<=0.){return vec4<f32>(0);}
 let c=value.rgb/value.a;
 let x=abs(c);
 let p3=sign(c)*select(pow((x+0.055)/1.055,vec3<f32>(2.4)),x/12.92,x<=vec3<f32>(0.04045));
 let linear=vec3<f32>(dot(vec3<f32>(1.22494018,-0.22494018,0.),p3),
  dot(vec3<f32>(-0.04205695,1.04205695,0.),p3),
  dot(vec3<f32>(-0.01963755,-0.07863605,1.09827360),p3));
 return vec4<f32>(linear*value.a,value.a);
}
@fragment fn exactPresent(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 let value=smp(sourceA,p.xy+u(0).xy,u(1));
 if(u(60).z>0.5){
  if(u(61).y>0.5){return displayColor(p3WorkingToLinearSrgb(value));}
  return displayColor(value);
 }
 if(u(61).x>0.5){return analyticDisplayColor(value);}
 if(u(60).x<0.5){return round(clamp(value,vec4<f32>(0),vec4<f32>(1))*255.)/255.;}
 return value;
}
fn integerSample(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{
 return bsCorner4(at(tex,p,r),at(tex,p+vec2<f32>(1,0),r),at(tex,p+vec2<f32>(0,1),r),at(tex,p+vec2<f32>(1,1),r));
}
@fragment fn exactCopyCorner(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{return integerSample(sourceA,position.xy+u(0).xy,u(1));}
@fragment fn exactResolveStep(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;let quarter=mulRN4(at(sourceA,p,u(1)),vec4<f32>(0.25));
 if(u(4).y==0.){return quarter;}
 return addRN4(at(sourceB,p,u(2)),quarter);
}
@fragment fn exactAlphaResolve(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;
 return vec4<f32>(meanFourRN(at(sourceA,p,u(1)),at(sourceB,p,u(2)),at(sourceC,p,u(3)),at(sourceD,p,u(1))).a);
}
fn exactShadowValue(p:vec2<f32>)->vec4<f32>{
 if(any(p<u(0).xy)||any(p>=u(0).xy+u(0).zw)){return vec4<f32>(0);}
 let a=smp(sourceA,p,u(1));let b=smp(sourceB,p-u(9).yz,u(2)).a;
 let coverage=select(b,mulRN(a.a,addRN(1.,-b)),u(9).w>0.5);
 return mulRN4(mulRN4(vec4<f32>(u(7).yzw,1.),vec4<f32>(u(8).x)),vec4<f32>(coverage));
}
fn canonicalShadowZero(v:vec4<f32>)->vec4<f32>{
 let bits=bitcast<vec4<u32>>(v);
 return bitcast<vec4<f32>>(select(bits,vec4<u32>(0),(bits&vec4<u32>(0x7fffffffu))==vec4<u32>(0)));
}
@fragment fn exactShadowOver(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;
 if(u(10).x==3.){
  let dst=integerSample(sourceD,p,u(0));let coverage=at(sourceA,p,u(1)).a;
  if(coverage==0.){return dst;}
  let t=fixedLinear(p+u(46).xy);let l=linearGradientStop(0u);var base=l;
  if(t>0.){let r=linearGradientStop(1u);base=addRN4(l,mulRN4(addRN4(r,-l),vec4<f32>(t)));}
  let alpha1=smp(sourceB,p-u(9).xy,u(2)).a;
  let shade1=mulRN4(mulRN4(vec4<f32>(u(11).xyz,1.),vec4<f32>(u(11).w)),vec4<f32>(mulRN(base.a,addRN(1.,-alpha1))));
  let first=canonicalShadowZero(over(canonicalShadowZero(base),canonicalShadowZero(shade1),0));
  let alpha2=smp(sourceC,p-u(9).zw,u(3)).a;
  let shade2=mulRN4(mulRN4(vec4<f32>(u(12).xyz,1.),vec4<f32>(u(12).w)),vec4<f32>(mulRN(first.a,addRN(1.,-alpha2))));
  return over(dst,canonicalShadowZero(over(first,canonicalShadowZero(shade2),0)),0);
 }
 if(u(10).x>=1.){
  let plane=canonicalShadowZero(at(sourceA,p,u(1)));
  let shadow=canonicalShadowZero(exactShadowValue(p));
  if(u(10).x==2.){
   let first=canonicalShadowZero(over(plane,mulRN4(shadow,vec4<f32>(1)),0));
   let alpha=smp(sourceC,p-u(12).xy,u(3)).a;
   let coverage=mulRN(first.a,addRN(1.,-alpha));
   let second=canonicalShadowZero(mulRN4(mulRN4(vec4<f32>(u(11).xyz,1.),vec4<f32>(u(11).w)),vec4<f32>(coverage)));
   return over(first,mulRN4(second,vec4<f32>(1)),0);
  }
  if(u(9).w>0.5){return over(plane,mulRN4(shadow,vec4<f32>(1)),0);}
  return over(shadow,mulRN4(plane,vec4<f32>(1)),0);
 }
 let plane=integerSample(sourceA,p,u(1));
 // Preserve the former texture's integer-centre sampling, including neighbour
 // NaN propagation and zero canonicalization, before the same normal blend.
 let shadow=bsCorner4(exactShadowValue(p),exactShadowValue(p+vec2<f32>(1,0)),exactShadowValue(p+vec2<f32>(0,1)),exactShadowValue(p+vec2<f32>(1,1)));
 if(u(9).w>0.5){return over(plane,mulRN4(shadow,vec4<f32>(1)),0);}
 return over(shadow,mulRN4(plane,vec4<f32>(1)),0);
}
@fragment fn exactNormalCorner(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;let a=integerSample(sourceA,p,u(1));var opacity=u(4).z;
 if(u(4).w>0.5){opacity=mulRN(opacity,at(sourceC,p,u(3)).a);}
 let src=mulRN4(a,vec4<f32>(opacity));let dst=integerSample(sourceB,p,u(2));
 if(src.a<=0.){return dst;}if(dst.a<=0.){return src;}
 return addRN4(src,mulRN4(dst,vec4<f32>(addRN(1.,-src.a))));
}
@fragment fn exactSolidPaintOver(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;let dst=integerSample(sourceA,p,u(1));
 if(any(p<u(13).xy)||any(p>=u(13).xy+u(13).zw)){return dst;}
 let paint=mulRN4(mulRN4(vec4<f32>(u(7).yzw,1.),vec4<f32>(u(60).y)),vec4<f32>(u(8).x));
 let covered=mulRN4(paint,vec4<f32>(at(sourceB,p,u(2)).a));
 let bits=bitcast<vec4<u32>>(covered);
 let sampled=bitcast<vec4<f32>>(select(bits,vec4<u32>(0),(bits&vec4<u32>(0x7fffffffu))==vec4<u32>(0)));
 var opacity=1.;if(u(4).w>0.5){opacity=mulRN(opacity,at(sourceC,p,u(3)).a);}
 return over(dst,mulRN4(sampled,vec4<f32>(opacity)),0);
}
@fragment fn exactNormal(@builtin(position) position:vec4<f32>)->@location(0) vec4<f32>{
 let p=position.xy+u(0).xy;let a=smp(sourceA,p,u(1));var opacity=u(4).z;
 if(u(4).w>0.5){opacity=mulRN(opacity,at(sourceC,p,u(3)).a);}
 let src=mulRN4(a,vec4<f32>(opacity));let dst=smp(sourceB,p,u(2));
 if(src.a<=0.){return dst;}if(dst.a<=0.){return src;}
 return addRN4(src,mulRN4(dst,vec4<f32>(addRN(1.,-src.a))));
}`
  const exactCode=exactIdentities&&!displayMath?exactArithmeticIdentities(compositorCode):compositorCode
  const imageAddressedCode = managed ? imageCoordinateSource(exactCode + imageResolveStepWgsl + gradientPaintOverWgsl) : exactCode
  const parameterCode = gradientPhaseFields ? gradientPhaseSource(imageAddressedCode) : imageAddressedCode
  const addressedCode = managed ? hostedByteImageSource(scalarCoverageSource(gradientWindowSource(parameterCode))) : exactCode
  return { compositorCode, addressedCode, paintEntryPoint }
}

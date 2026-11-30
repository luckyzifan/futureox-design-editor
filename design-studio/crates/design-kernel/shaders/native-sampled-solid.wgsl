// Exact sampled interval programs (coverage64/area) reused by the solid batch.
// cvFetch reads the instance's immutable program words from the shared curves
// buffer; the base is set immediately before each sample query.
var<private> solidAreaProgram:u32;
fn cvFetch(index:u32)->vec4<f32>{return curves[solidAreaProgram+index];}
fn cvSampleIndex()->i32{return 0;}
fn solidAreaCovered(pixel:vec2<i32>,sample:u32,base:u32)->bool{
 solidAreaProgram=base;
 return sampleCoverage(pixel,sample)>=0.5;
}

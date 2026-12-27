import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { compositorSpecialization, specializeWgslEntry, translatorSamplingSource, windowsAreaSource } from './wgsl-specialization.ts'
import { areaCoverageSource, areaEntryPoints } from './area-wgsl.ts'
import { baseCompositorModes, constantCompositorModes, SKETCH_LAYER_GAUSSIAN_MODE } from './compositor-modes.ts'
import { scalarCoverageSource } from './scalar-coverage.ts'
import { hostedByteImageSource, imageCoordinateSource } from './image-coordinate-source.ts'
import { managedBackgroundEntryPoint, managedBackgroundWgsl } from './managed-background.ts'

const shaderRoot = new URL('../../../../../design-studio/crates/design-gpu-packet/shaders/', import.meta.url)
const read = name => readFileSync(new URL(name, shaderRoot), 'utf8')
test('Windows area replaces only known DX12 helpers and retains both sampling paths', () => {
  const source = areaCoverageSource(read('vector.wgsl'), read('coverage64.wgsl'),
    read('sample-coverage.wgsl'), read('area.wgsl')) + areaEntryPoints
  const helpers = read('../../design-gpu/src/dx12/coverage64.wgsl')
  const result = windowsAreaSource(source, helpers)
  assert.ok(result.length < source.length)
  assert.equal(body(result, 'cvWidth').match(/cvRound128\(/g)?.length, 1)
  assert.equal(body(result, 'cvAxis').match(/cvWidth\(/g)?.length, 1)
  for (const name of ['areaQuad', 'areaFragment', 'areaCoverage', 'sampleCoverageWithHeader', 'cvProduct', 'cvRound128'])
    assert.equal(body(result, name), body(source, name))
  const crlf = text => text.replace(/\r?\n/g, '\r\n')
  assert.equal(crlf(windowsAreaSource(crlf(source), crlf(helpers))), crlf(result))
  for (const changed of [helpers.replace('fn cvWidth(', 'fn futureWidth('),
    helpers.replace('integer:u32', 'integer:i32'), helpers + '\nfn extra(){}', helpers + '\n/* drift */'])
    assert.equal(windowsAreaSource(source, changed), source)
  const drift = source.replace('fn areaFragment(', 'fn otherFragment(')
  assert.equal(windowsAreaSource(drift, helpers), drift)
})

const normal = { kind: 'argument', fn: 'over', variable: 'mode', value: 0 }
const mode = value => ({ kind: 'override', name: 'MODE', value })
// Body of one function of the module, by brace matching.
const body = (code, name) => {
  const at = code.indexOf(`fn ${name}(`)
  assert.ok(at >= 0, `missing function ${name}`)
  let depth = 0
  for (let i = code.indexOf('{', at); i < code.length; i++) {
    if (code[i] === '{') depth++
    else if (code[i] === '}' && --depth === 0) return code.slice(code.indexOf('{', at) + 1, i)
  }
  assert.fail(`unterminated function ${name}`)
}
const names = code => [...code.matchAll(/(?:^|\n)(?:@[\w()=, \t]+\s*)*fn\s+(\w+)/g)].map(match => match[1])
const compact = text => text.replace(/\s+/g, '')

// `u` only returns a read, `effect` does not. `MODE` reaches `shade` through
// its first local only.
const module = `
override MODE:i32=-1;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn effect(p:vec2<f32>)->f32{count=count+1.;return p.x;}
var<private> count:f32;
fn smp(p:vec2<f32>)->vec4<f32>{return u(1);}
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{if(mode==19){return min(b,s);}if(s.a<=0.){return b;}return s+b;}
fn blend(a:vec4<f32>,b:vec4<f32>,mode:i32)->vec4<f32>{return over(a,b,0);}
fn shade(p:vec2<f32>)->vec4<f32>{
 let mode=select(i32(u(4).x),MODE,MODE>=0);let a=smp(p);
 if(mode==3){return over(a,a,19);}
 if(mode==12&&u(10).x>0.5){return over(a,vec4<f32>(1.),0);}
 if(u(12).x>0.5&&mode==7){return vec4<f32>(5.);}
 if(effect(p)>0.5&&mode==12){return vec4<f32>(6.);}
 if(mode!=12){return vec4<f32>(7.);}
 if(mode==12||u(11).x>0.5){return blend(a,vec4<f32>(2.));}
 return a;}
fn composed(point:vec2<f32>)->vec4<f32>{return shade(point+u(0).xy);}
@fragment fn fragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{return composed(p.xy);}
@fragment fn plain()->@location(0) vec4<f32>{return u(0);}
`

test('an override binding prunes the guards it decides and keeps everything else verbatim', () => {
  const result = specializeWgslEntry(module, 'fragment', [mode(12), normal])
  assert.equal(result.entryPoint, 'fragment_MODE12_mode0')
  // The module itself is untouched; the clones follow it.
  assert.ok(result.code.startsWith(module))
  const shade = body(result.code, 'shade_MODE12_mode0')
  assert.match(shade, /^\s*let mode=12;let a=smp\(p\);/)
  // Other modes are unreachable, with or without other pure terms.
  assert.doesNotMatch(shade, /mode==3\b|mode==7|return vec4<f32>\(5\.\)/)
  // The bound mode leaves a conjunction that still tests something else.
  assert.match(shade, /if\(mode==12&&u\(10\)\.x>0\.5\)\{return over_MODE12_mode0\(a,vec4<f32>\(1\.\)\);\}/)
  // A disjunction is certain when one disjunct is only the bound comparison.
  assert.match(shade, /\{return blend_MODE12_mode0\(a,vec4<f32>\(2\.\)\);\}/)
  // Calls that are not mere reads are never decided, nor a comparison the
  // rules do not know; both still precede the branch that always returns.
  assert.match(shade, /if\(effect\(p\)>0\.5&&mode==12\)\{return vec4<f32>\(6\.\);\}\n if\(mode!=12\)\{return vec4<f32>\(7\.\);\}\n \{return blend_MODE12_mode0/)
  assert.doesNotMatch(shade, /return a;/)
  // The argument binding applies to the literal normal calls of the path.
  assert.equal(compact(body(result.code, 'over_MODE12_mode0')), 'letmode=0;if(s.a<=0.){returnb;}returns+b;')
  assert.equal(compact(body(result.code, 'blend_MODE12_mode0')), 'returnover_MODE12_mode0(a,b);')
  assert.equal(compact(body(result.code, 'composed_MODE12_mode0')), 'returnshade_MODE12_mode0(point+u(0).xy);')
  assert.deepEqual(names(result.code).slice(-5), ['over_MODE12_mode0', 'blend_MODE12_mode0', 'shade_MODE12_mode0', 'composed_MODE12_mode0', 'fragment_MODE12_mode0'])
  assert.doesNotMatch(result.code.slice(module.length), /\bMODE\b/)
})

test('an impossible guard keeps its else branch and an else chain is followed', () => {
  const source = `
override MODE:i32=-1;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn pick()->vec4<f32>{
 if(u(1).x>0.5){return vec4<f32>(1.);}
 return vec4<f32>(0.);}
fn shade()->vec4<f32>{let mode=select(i32(u(4).x),MODE,MODE>=0);
 if(mode==5){return vec4<f32>(5.);}else if(mode==6){return vec4<f32>(6.);}else{return pick();}
 return vec4<f32>(9.);}
@fragment fn fragment()->@location(0) vec4<f32>{return shade();}
`
  const shade = (value) => compact(body(specializeWgslEntry(source, 'fragment', [mode(value)]).code, `shade_MODE${value}`))
  assert.equal(shade(6), 'letmode=6;{returnvec4<f32>(6.);}')
  assert.equal(shade(5), 'letmode=5;{returnvec4<f32>(5.);}')
  assert.equal(shade(7), 'letmode=7;{returnpick();}')
})

test('loops and switches are kept whole and a bound guard inside one is left alone', () => {
  const source = `
override MODE:i32=-1;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn shade(p:vec2<f32>)->vec4<f32>{let mode=select(i32(u(4).x),MODE,MODE>=0);var out=vec4<f32>(0.);
 for(var i:u32=0u;i<4u;i=i+1u){if(mode==12){out=out+u(i);}}
 switch mode{case 12:{out=out*2.;}default:{out=vec4<f32>(0.);}}
 while(u(2).x>0.5){out=out+vec4<f32>(1.);}
 return out;}
@fragment fn fragment()->@location(0) vec4<f32>{return shade(u(0).xy);}
`
  const shade = body(specializeWgslEntry(source, 'fragment', [mode(12)]).code, 'shade_MODE12')
  assert.match(shade, /for\(var i:u32=0u;i<4u;i=i\+1u\)\{if\(mode==12\)\{out=out\+u\(i\);\}\}/)
  assert.match(shade, /switch mode\{case 12:\{out=out\*2.;\}default:\{out=vec4<f32>\(0\.\);\}\}/)
  assert.match(shade, /while\(u\(2\)\.x>0\.5\)\{out=out\+vec4<f32>\(1\.\);\}/)
})

test('an argument binding drops only the literal it names, wherever it sits', () => {
  const source = `
fn first(a:i32,b:i32,c:i32)->i32{return a+b+c;}
fn second(a:i32,b:i32)->i32{return a*b;}
fn calls()->i32{var out=first(1,0,2)+first(1,0,first(1,0,2))+first(1,2,0)+first(0,2,3)+first(1,2,3)+second(0,5);return out;}
@fragment fn fragment()->@location(0) vec4<f32>{return vec4<f32>(f32(calls()));}
`
  // Parameter `b` is the literal 0 only in the first and the nested call.
  const middle = specializeWgslEntry(source, 'fragment', [{ kind: 'argument', fn: 'first', variable: 'b', value: 0 }])
  assert.match(body(middle.code, 'calls_b0'), /first_b0\(1,2\)\+first_b0\(1,first_b0\(1,2\)\)\+first\(1,2,0\)\+first\(0,2,3\)\+first\(1,2,3\)\+second\(0,5\)/)
  assert.equal(compact(body(middle.code, 'first_b0')), 'letb=0;returna+b+c;')
  assert.match(middle.code, /\nfn first_b0\(a:i32,c:i32\)->i32\{/)
  // A leading or trailing literal takes its neighbouring comma with it.
  const trailing = specializeWgslEntry(source, 'fragment', [{ kind: 'argument', fn: 'first', variable: 'c', value: 0 }])
  assert.match(body(trailing.code, 'calls_c0'), /first\(1,0,2\)\+first\(1,0,first\(1,0,2\)\)\+first_c0\(1,2\)\+first\(0,2,3\)\+first\(1,2,3\)\+second\(0,5\)/)
  assert.equal(compact(body(trailing.code, 'first_c0')), 'letc=0;returna+b+c;')
  const leading = specializeWgslEntry(source, 'fragment', [{ kind: 'argument', fn: 'first', variable: 'a', value: 0 }])
  assert.match(body(leading.code, 'calls_a0'), /first\(1,0,2\)\+first\(1,0,first\(1,0,2\)\)\+first\(1,2,0\)\+first_a0\(2,3\)\+first\(1,2,3\)\+second\(0,5\)/)
})

test('a function that nothing binds keeps the generic entry', () => {
  const source = `
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{return b+s;}
fn shade(mode:i32)->vec4<f32>{return over(vec4<f32>(1.),vec4<f32>(2.),mode);}
@fragment fn fragment()->@location(0) vec4<f32>{return shade(0);}
`
  assert.equal(specializeWgslEntry(source, 'fragment', [{ kind: 'argument', fn: 'over', variable: 'mode', value: 3 }]), undefined)
  assert.equal(specializeWgslEntry(source, 'fragment', [{ kind: 'argument', fn: 'shade', variable: 'mode', value: 5 }]), undefined)
  // A call inside the bound function itself would recurse; it stays generic.
  const recursion = `
fn walk(n:i32,mode:i32)->i32{if(n<1){return 0;}return walk(n-1,0)+mode;}
@fragment fn fragment()->@location(0) vec4<f32>{return vec4<f32>(f32(walk(3,0)));}
`
  const result = specializeWgslEntry(recursion, 'fragment', [{ kind: 'argument', fn: 'walk', variable: 'mode', value: 0 }])
  assert.equal(compact(body(result.code, 'walk_mode0')), 'letmode=0;if(n<1){return0;}returnwalk(n-1,0)+mode;')
})

test('the compositor driver resolves each request and keeps shared clones once', () => {
  const source = module.replace('override MODE:i32=-1;', 'override MODE:i32=-1;\noverride COMPOSITOR_MODE:i32=-1;').replace('MODE,MODE>=0', 'COMPOSITOR_MODE,COMPOSITOR_MODE>=0')
  const specialization = compositorSpecialization(source, [
    { entryPoint: 'fragment', constants: { COMPOSITOR_MODE: 12 } },
    { entryPoint: 'fragment', constants: { COMPOSITOR_MODE: 17 } },
    { entryPoint: 'plain' },
    { entryPoint: 'fragment', constants: { COMPOSITOR_MODE: 3 } },
  ])
  assert.equal(specialization.entries, 3)
  assert.deepEqual(specialization.entry('fragment', { COMPOSITOR_MODE: 12 }), { entryPoint: 'fragment_COMPOSITOR_MODE12_mode0' })
  assert.deepEqual(specialization.entry('fragment', { COMPOSITOR_MODE: 17 }), { entryPoint: 'fragment_COMPOSITOR_MODE17_mode0' })
  assert.deepEqual(specialization.entry('fragment', { COMPOSITOR_MODE: 3 }), { entryPoint: 'fragment_COMPOSITOR_MODE3_mode0' })
  assert.deepEqual(specialization.entry('plain'), { entryPoint: 'plain' })
  // A request that was never made keeps the generic entry and its constants.
  assert.deepEqual(specialization.entry('fragment', { COMPOSITOR_MODE: 5 }), { entryPoint: 'fragment', constants: { COMPOSITOR_MODE: 5 } })
  assert.deepEqual(specialization.entry('other'), { entryPoint: 'other' })
  const added = names(specialization.code).slice(names(source).length)
  assert.equal(new Set(added).size, added.length)
  // `over` is structurally identical for every mode, so one shared copy serves all.
  assert.equal(added.filter(name => name.startsWith('over_')).length, 1)
  assert.equal(compositorSpecialization(source, [{ entryPoint: 'plain' }]).code, source)
})

test('an identical duplicate clone is kept once while conflicting text under one name fails closed', () => {
  const source = `
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{if(s.a<=0.){return b;}return s+b;}
fn shared(b:vec4<f32>,s:vec4<f32>)->vec4<f32>{return over(b,s,0);}
@fragment fn first()->@location(0) vec4<f32>{return shared(vec4<f32>(1.),vec4<f32>(2.));}
@fragment fn second()->@location(0) vec4<f32>{return shared(vec4<f32>(3.),vec4<f32>(4.));}
`
  const merged = compositorSpecialization(source, [{ entryPoint: 'first' }, { entryPoint: 'second' }])
  assert.equal(merged.entries, 2)
  assert.deepEqual(merged.entry('first'), { entryPoint: 'first_mode0' })
  assert.deepEqual(merged.entry('second'), { entryPoint: 'second_mode0' })
  const added = names(merged.code).slice(names(source).length)
  assert.deepEqual(added.toSorted(), ['first_mode0', 'over_mode0', 'second_mode0', 'shared_mode0'])
  // A function whose name ends in another request's suffix still collides.
  const conflict = `
override MODE:i32=-1;
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{if(s.a<=0.){return b;}return s+b;}
fn helper_MODE12(b:vec4<f32>,s:vec4<f32>)->vec4<f32>{return over(b,s,0);}
fn helper(b:vec4<f32>,s:vec4<f32>)->vec4<f32>{let mode=select(0,MODE,MODE>=0);return over(b,s,0);}
@fragment fn first()->@location(0) vec4<f32>{return helper_MODE12(vec4<f32>(1.),vec4<f32>(2.));}
@fragment fn second()->@location(0) vec4<f32>{return helper(vec4<f32>(1.),vec4<f32>(2.));}
`
  assert.throws(() => compositorSpecialization(conflict, [
    { entryPoint: 'first' },
    { entryPoint: 'second', constants: { MODE: 12 } },
  ]), /duplicate clone helper_MODE12_mode0/)
})

test('a shape the rules do not recognise fails closed', () => {
  const source = body => `
override MODE:i32=-1;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn shade(p:vec2<f32>)->vec4<f32>${body}
@fragment fn fragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{return shade(p.xy);}
`
  const cases = [
    // The override reaches the function outside its one declaration.
    source('{let mode=select(i32(u(4).x),MODE,MODE>=0);if(u(1).x>0.5&&MODE>=0){return vec4<f32>(1.);}return vec4<f32>(0.);}'),
    // A mutable local could change after the binding.
    source('{var mode=select(i32(u(4).x),MODE,MODE>=0);return vec4<f32>(f32(mode));}'),
    // Two locals from one override.
    source('{let mode=select(i32(u(4).x),MODE,MODE>=0);let other=MODE;return vec4<f32>(f32(mode+other));}'),
    // The bound local is declared twice.
    source('{let mode=select(i32(u(4).x),MODE,MODE>=0);let mode=1;return vec4<f32>(f32(mode));}'),
  ]
  for (const text of cases) assert.throws(() => specializeWgslEntry(text, 'fragment', [mode(12)]), /WGSL specialization/)
  assert.throws(() => specializeWgslEntry(module, 'shade', [mode(12)]), /is not a stage function/)
  assert.throws(() => specializeWgslEntry(module, 'fragment', []), /WGSL specialization/)
  assert.throws(() => specializeWgslEntry(module, 'fragment', [{ kind: 'argument', fn: 'over', variable: 'blend', value: 0 }]), /is missing/)
  assert.throws(() => specializeWgslEntry(module, 'fragment', [{ kind: 'argument', fn: 'absent', variable: 'mode', value: 0 }]), /is missing/)
  assert.throws(() => specializeWgslEntry(module, 'fragment', [mode(12), mode(13)]), /accepts one override/)
  assert.throws(() => specializeWgslEntry(module, 'fragment', [mode(1.5)]), /accepts one override/)
  // A clone name that is already taken would shadow a function.
  const taken = module.replace('fn smp(', 'fn over_mode0(p:vec2<f32>)->vec4<f32>{return vec4<f32>(0.);}\nfn smp(')
  assert.throws(() => specializeWgslEntry(taken, 'fragment', [normal]), /is taken/)
  // Block comments and a function that does not start a line would break the index.
  assert.throws(() => specializeWgslEntry(module.replace('override MODE', '/* note */ override MODE'), 'fragment', [mode(12)]), /line comments only/)
  assert.throws(() => specializeWgslEntry(module.replace('fn smp(p:vec2<f32>)->vec4<f32>{return u(1);}', 'fn smp(p:vec2<f32>)->vec4<f32>{return u(1);} fn later()->vec4<f32>{return u(2);}'), 'fragment', [mode(12)]), /one top-level function per line/)
})

test('the real vector module specializes every constant compositor mode and exact entry', () => {
  // Non-managed assembly of the kernel shaders, as the driver builds it.
  const code = 'const BYTE_SURFACE:bool=true;\n' + read('byte-sampling.wgsl') +
    '\nfn rationalBlur(point:vec2<f32>,axis:vec2<f32>)->vec4<f32>{return vec4<f32>(0);}' +
    '\nfn bsCorner4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{return a;}\n' + read('vector.wgsl') + `
@fragment fn exactNormal()->@location(0) vec4<f32>{let a=smp(sourceA,u(0).xy,u(1));let dst=smp(sourceB,u(0).xy,u(2));return over(dst,a,0);}
@fragment fn exactResolveStep()->@location(0) vec4<f32>{return at(sourceA,u(0).xy,u(1));}
`
  const requests = [
    ...constantCompositorModes.map(mode => ({ entryPoint: 'fragment', constants: { COMPOSITOR_MODE: mode } })),
    { entryPoint: 'exactNormal' }, { entryPoint: 'exactResolveStep' },
  ]
  const specialization = compositorSpecialization(code, requests)
  assert.equal(specialization.entries, requests.length - 1)
  // Re-specializing the same module reproduces the cached analysis and bytes.
  assert.equal(compositorSpecialization(code, requests).code, specialization.code)
  for (const request of requests.slice(0, -1)) {
    const entry = specialization.entry(request.entryPoint, request.constants)
    assert.equal(entry.constants, undefined)
    assert.match(entry.entryPoint, /^(fragment_COMPOSITOR_MODE\d+|exactNormal)_mode0$/)
  }
  // An entry that never binds the argument keeps its generic program.
  assert.deepEqual(specialization.entry('exactResolveStep'), { entryPoint: 'exactResolveStep' })
  const shade = body(specialization.code, 'shade_COMPOSITOR_MODE12_mode0')
  assert.match(shade, /^let mode=12;/)
  assert.match(shade, /u\(12\)\.rgb\*u\(12\)\.a/)
  assert.doesNotMatch(shade, /sketchLayerGaussian\(|curveMask\(|proceduralNoise\(/)
  const added = specialization.code.slice(code.length)
  const overName = names(added).find(name => name.startsWith('over_'))
  assert.equal(body(specialization.code, overName).includes('sketchGradientOver'), false)
  assert.equal(new Set(names(added)).size, names(added).length)
  assert.doesNotMatch(added, /\bCOMPOSITOR_MODE\b/)
})

test('the managed desktop request list keeps repeated bindings and shared exact clones once', () => {
  // The same module with two exact entries that both blend through `over`.
  const code = 'const BYTE_SURFACE:bool=true;\n' + read('byte-sampling.wgsl') +
    '\nfn rationalBlur(point:vec2<f32>,axis:vec2<f32>)->vec4<f32>{return vec4<f32>(0);}' +
    '\nfn bsCorner4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{return a;}\n' + read('vector.wgsl') + `
@fragment fn exactNormal()->@location(0) vec4<f32>{let a=smp(sourceA,u(0).xy,u(1));let dst=smp(sourceB,u(0).xy,u(2));return over(dst,a,0);}
@fragment fn exactPresent()->@location(0) vec4<f32>{return over(vec4<f32>(0.),smp(sourceA,u(0).xy,u(1)),0);}
@fragment fn exactResolveStep()->@location(0) vec4<f32>{return at(sourceA,u(0).xy,u(1));}
`
  // The managed driver asks for its paint entry with mode 12; the ordinary
  // paint entry is `fragment`, which the constant modes then ask for again,
  // and each blending exact entry reaches the same `over_mode0`.
  const paintEntryPoint = managedBackgroundEntryPoint(true, false)
  assert.equal(paintEntryPoint, 'fragment')
  const exact = ['exactNormal', 'exactPresent', 'exactResolveStep']
  const requests = [
    { entryPoint: paintEntryPoint, constants: { COMPOSITOR_MODE: 12 } },
    ...constantCompositorModes.map(mode => ({ entryPoint: 'fragment', constants: { COMPOSITOR_MODE: mode } })),
    ...exact.map(entryPoint => ({ entryPoint })),
  ]
  assert.ok(constantCompositorModes.includes(12))
  const specialization = compositorSpecialization(code, requests)
  assert.equal(specialization.entries, constantCompositorModes.length + 2)
  for (const mode of constantCompositorModes) {
    assert.deepEqual(specialization.entry('fragment', { COMPOSITOR_MODE: mode }), { entryPoint: `fragment_COMPOSITOR_MODE${mode}_mode0` })
  }
  assert.deepEqual(specialization.entry('exactNormal'), { entryPoint: 'exactNormal_mode0' })
  assert.deepEqual(specialization.entry('exactPresent'), { entryPoint: 'exactPresent_mode0' })
  assert.deepEqual(specialization.entry('exactResolveStep'), { entryPoint: 'exactResolveStep' })
  const added = names(specialization.code).slice(names(code).length)
  assert.equal(new Set(added).size, added.length)
  // `over` is the same program for every mode and for the exact entries.
  assert.equal(added.filter(name => name.startsWith('over_')).length, 1)
  // The repeat adds no clone group or entry and the result is deterministic.
  const repeat = 1 + constantCompositorModes.indexOf(12)
  const without = compositorSpecialization(code, requests.filter((_, index) => index !== repeat))
  assert.equal(without.code, specialization.code)
  assert.equal(without.entries, specialization.entries)
  // The opt-in managed mode12 entry is distinct from the ordinary fragment.
  const withBackground = compositorSpecialization(code + managedBackgroundWgsl, [
    { entryPoint: managedBackgroundEntryPoint(true, false, '1'), constants: { COMPOSITOR_MODE: 12 } },
    { entryPoint: 'fragment', constants: { COMPOSITOR_MODE: 12 } },
  ])
  assert.equal(withBackground.entries, 2)
  assert.deepEqual(withBackground.entry('managedBackgroundFragment', { COMPOSITOR_MODE: 12 }),
    { entryPoint: 'managedBackgroundFragment_COMPOSITOR_MODE12_mode0' })
  assert.deepEqual(withBackground.entry('fragment', { COMPOSITOR_MODE: 12 }),
    { entryPoint: 'fragment_COMPOSITOR_MODE12_mode0' })
})

test('constantCompositorModes lists every mode the scene can bind to the compositor entry', () => {
  const source = readFileSync(new URL('./compositor-modes.ts', import.meta.url), 'utf8')
  const literal = new Set([...source.matchAll(/modes\.add\((\d+)\)/g)].map(match => Number(match[1])))
  for (const mode of [...baseCompositorModes, SKETCH_LAYER_GAUSSIAN_MODE, 17, 20]) literal.add(mode)
  assert.deepEqual([...constantCompositorModes], [...literal].sort((a, b) => a - b))
  // Resampling (74, 75) has its own entry and is never a compositor constant.
  assert.equal(constantCompositorModes.includes(74), false)
  assert.equal(constantCompositorModes.includes(75), false)
})

test('managed Windows samplers retain every exact tap and the byte programs keep the original branch', () => {
  const source = scalarCoverageSource(read('vector.wgsl').replaceAll('\r\n', '\n'))
  const optimized = translatorSamplingSource(source, true)
  assert.equal(translatorSamplingSource(source.replaceAll('\n', '\r\n'), true), optimized)
  for (const name of ['materialSample', 'smp', 'smpIndex', ...[...'ABCD'].flatMap(slot =>
    ['coverage_smp_' + slot, 'coverage_smpIndex_' + slot])]) {
    const full = body(source, name)
    const [prefix, guarded] = full.split('if(u(60).x>0.5){')
    assert.ok(guarded.startsWith('return bsBilinear4('))
    assert.equal(body(optimized, name), prefix + guarded.split('}')[0])
    assert.equal(body(translatorSamplingSource(source), name), full)
  }
  assert.equal(body(optimized, 'smpBytes'), body(source, 'smpBytes'))
  assert.equal(body(optimized, 'coverage_at_A'), body(source, 'coverage_at_A'))
  const drift = source.replace('let x:f32=addRN(1.,-k.x)', 'let changed=0.')
  assert.equal(body(translatorSamplingSource(drift, true), 'materialSample'), body(drift, 'materialSample'))
})

test('Windows managed sampling keeps common weighted taps and exact wide arithmetic', () => {
  const source = read('sampling.wgsl').replaceAll('\r\n', '\n')
  const control = translatorSamplingSource(source)
  const fast = translatorSamplingSource(source, true)
  const weighted = (code) => body(code, 'bsBilinearWithWeights')
  assert.equal(weighted(control), weighted(source))
  assert.match(weighted(fast), /bsPositiveWeighted\(p,x,y,w0,w1,w2,w3\)/)
  assert.doesNotMatch(weighted(fast), /bsWindowed/)
  assert.equal(weighted(fast), weighted(source).replace(
    '  let win=bsWindowed(p,u,v);\n  if(win.y==1u){return bitcast<f32>(win.x);}\n', ''))
  for (const name of ['bsBilinearWide', 'bsPositiveWeighted', 'bsBounded', 'bsBilinear'])
    assert.equal(body(fast, name), body(source, name))
  const drift = source.replace('bsWindowed(p,u,v);\n  if(win.', 'bsWindowed(p,v,u);\n  if(win.')
  assert.notEqual(weighted(drift), weighted(source))
  assert.equal(weighted(translatorSamplingSource(drift, true)), weighted(drift))
  assert.equal(translatorSamplingSource(source.replaceAll('\n', '\r\n'), true), fast)
})

test('Windows managed paint keeps exact arithmetic and drops unreachable byte implementations', () => {
  const source = scalarCoverageSource(read('vector.wgsl').replaceAll('\r\n', '\n'))
  const managed = translatorSamplingSource(source, true)
  const control = translatorSamplingSource(source)
  assert.equal(body(control, 'shade'), body(source, 'shade'))
  assert.equal(body(control, 'over'), body(source, 'over'))
  assert.equal(body(control, 'blendRN'), body(source, 'blendRN'))
  assert.match(body(managed, 'over'), /return blendRN\(b,s,mode\)/)
  assert.doesNotMatch(body(managed, 'over'), /let cb=b.rgb/)
  assert.match(body(managed, 'blendRN'), /for\(var i=0u;i<3u;i\+\+\)\{components\[i\]=channelRN\(cb\[i\],cs\[i\],mode\);\}/)
  for (const fn of ['addRN4', 'mulRN4', 'straightRN']) {
    assert.equal(body(control, fn), body(source, fn))
    assert.match(body(managed, fn), /for\(var /)
  }
  const blend = body(managed, 'blendRN')
  assert.equal(blend.match(/setLumRN\(/g)?.length, 1)
  assert.match(blend, /satRN\(select\(cb,cs,mode==13\)\)/)
  assert.match(blend, /lumRN\(select\(cb,cs,mode==15\)\)/)
  const changed = source.replace('setLumRN(cs,lumRN(cb)', 'setLumRN(cs,lumRN(cs)')
  assert.equal(body(translatorSamplingSource(changed, true), 'blendRN').match(/setLumRN\(/g)?.length, 4)
  const modes = [2, 25, 26]
  const { code } = compositorSpecialization(managed, modes.map(value =>
    ({ entryPoint: 'fragment', constants: { COMPOSITOR_MODE: value } })))
  const shade = mode => body(code, 'shade_COMPOSITOR_MODE' + mode + '_mode0')
  assert.match(shade(2), /linearGradient\(p\)/)
  assert.doesNotMatch(shade(2), /let t=gradientT\(/)
  assert.match(shade(25), /mulRN\(cov,opacity\)/)
  assert.equal(shade(25).match(/over\(dst,src,/g)?.length, 1)
  assert.doesNotMatch(shade(25), /round\(clamp\(over/)
  assert.doesNotMatch(shade(26), /smpBytes\(/)
})

test('Windows managed paint shares only byte/linear image arms proven identical', () => {
  const source = hostedByteImageSource(scalarCoverageSource(imageCoordinateSource(read('vector.wgsl'))))
  const paint = code => body(compositorSpecialization(code, [
    { entryPoint: 'fragment', constants: { COMPOSITOR_MODE: 2 } },
  ]).code, 'shade_COMPOSITOR_MODE2_mode0')
  const compact = translatorSamplingSource(source, true)
  assert.equal(body(compact, 'linearImageTexel'), body(source, 'linearImageTexel'))
  assert.match(body(compact, 'linearImageTexel'), /hostedByteWord/)
  assert.match(paint(compact), /if\(u\(46\)\.w>0\.5\)/)
  assert.equal(paint(compact).match(/linearImage\(p\)/g)?.length, 1)
  assert.doesNotMatch(paint(compact), /hostedStraightByteImage\(p\)/)
  assert.match(paint(translatorSamplingSource(source)), /hostedStraightByteImage\(p\)/)
  const drift = source.replace('{return linearImage(p);}', '{return linearImage(p.xy);}')
  assert.match(paint(translatorSamplingSource(drift, true)), /hostedStraightByteImage\(p\)/)
  const different = source.replace('mulRN4(hostedStraightByteImage(p),', 'mulRN4(hostedStraightByteImage(q),')
  assert.match(paint(translatorSamplingSource(different, true)), /hostedStraightByteImage\(q\)/)
})

test('managed branch folding does not discard effects, compound alternatives or unfamiliar selectors', () => {
  const code = `fn shade(p:vec2<f32>)->vec4<f32>{
 if(effect()&&u(60).x<0.5){return first();}
 if(u(60).x<0.5||u(5).z>1.){return second();}
 if(u(60).x>0.5&&u(6).z>1.){return third();}
 if(u(60).y<0.5){return fourth();}
 if(u(60).x<0.5){return unused();}
 if(u(60).x>0.5){return exact();}
 return unreachableByte();
}`
  const optimized = translatorSamplingSource(code, true)
  for (const marker of ['effect()', 'first()', 'second()', 'third()', 'fourth()', 'exact()']) assert.ok(optimized.includes(marker))
  assert.doesNotMatch(optimized, /unused|unreachableByte/)
  assert.equal(translatorSamplingSource('/* unknown */' + code, true), '/* unknown */' + code)
})

test('shared sampling.wgsl stays unrolled for Metal/Vulkan while translatorSamplingSource compacts loops for Windows DXC', () => {
  const sampling = read('sampling.wgsl')
  assert.match(body(sampling, 'bsBilinear4'), /bsBilinearWithWeights\(vec4<f32>\(a\.x,b\.x,c\.x,d\.x\)/)
  assert.doesNotMatch(body(sampling, 'bsBilinear4'), /for\(var channel:u32=0u/)

  const driver = readFileSync(new URL('./webgpu.ts', import.meta.url), 'utf8')
  assert.match(driver, /let shadow=bsCorner4\(exactShadowValue\(p\),exactShadowValue\(p\+vec2<f32>\(1,0\)\)/)

  const compacted = translatorSamplingSource(sampling + '\n' + driver)
  assert.match(body(compacted, 'bsBilinear4'), /for\(var channel:u32=0u;channel<4u;channel=channel\+1u\)\{result\[channel\]=bsBilinearWithWeights\(vec4<f32>\(a\[channel\],b\[channel\],c\[channel\],d\[channel\]\),k\.x,k\.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount\);\}/)
  assert.match(compacted, /for\(var corner:u32=0u;corner<4u;corner=corner\+1u\)\{corners\[corner\]=exactShadowValue/)
})

test('#7581 overrideLocal rejects compound initializers and keeps exact pure/typed assignments', () => {
  const mk = stmt => `
override MODE:i32=-1;
fn u(i:u32)->vec4<f32>{return params.values[i];}
fn helper()->i32{${stmt}return m;}
@fragment fn main()->@location(0) vec4<f32>{return vec4<f32>(f32(helper()));}
`
  for (const bad of [
    'let m = MODE + 1;',
    'let m = u32(MODE);',
    'let m = select(0, 1, MODE == 2);',
  ]) {
    assert.throws(() => specializeWgslEntry(mk(bad), 'main', [mode(2)]), /cannot bind MODE/)
  }
  assert.throws(
    () => specializeWgslEntry(mk('let m = select(0, MODE, MODE >= 0);'), 'main', [mode(-1)]),
    /cannot bind MODE/,
  )
  const pureAssign = specializeWgslEntry(mk('let m = MODE;'), 'main', [mode(2)])
  assert.equal(compact(body(pureAssign.code, 'helper_MODE2')), 'letm=2;returnm;')
  const typedAssign = specializeWgslEntry(mk('let m: i32 = MODE;'), 'main', [mode(-1)])
  assert.equal(typedAssign.entryPoint, 'main_MODEn1')
  assert.equal(compact(body(typedAssign.code, 'helper_MODEn1')), 'letm:i32=-1;returnm;')
})

test('#7581 single-arg specialization preserves closing paren, handles parenthesis-free if, negative suffixes, and multi-constants', () => {
  const singleArg = `
fn onlyMode(mode:i32)->i32{if mode == 0 {return 7;}return 9;}
@fragment fn main()->@location(0) vec4<f32>{let v = onlyMode(0);return vec4<f32>(f32(v));}
`
  const singleRes = specializeWgslEntry(singleArg, 'main', [{ kind: 'argument', fn: 'onlyMode', variable: 'mode', value: 0 }])
  assert.match(body(singleRes.code, 'main_mode0'), /let v = onlyMode_mode0\(\);/)
  assert.equal(compact(body(singleRes.code, 'onlyMode_mode0')), 'letmode=0;{return7;}')

  const bareIf = `
override MODE:i32=-1;
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{return s+b;}
fn foo(x:f32)->vec4<f32>{return vec4<f32>(x);}
fn shade(x:f32)->vec4<f32>{
 let mode = MODE;
 if mode == 1 { return foo(x); } else if mode == -1 { return over(vec4<f32>(2.),vec4<f32>(1.),0); } else { return vec4<f32>(3.); }
}
@fragment fn main()->@location(0) vec4<f32>{return shade(1.);}
`
  const pos = specializeWgslEntry(bareIf, 'main', [mode(1)])
  assert.equal(compact(body(pos.code, 'shade_MODE1')), 'letmode=1;{returnfoo(x);}')
  const neg = compositorSpecialization(bareIf, [{ entryPoint: 'main', constants: { MODE: -1 } }])
  assert.deepEqual(neg.entry('main', { MODE: -1 }), { entryPoint: 'main_MODEn1_mode0' })
  assert.equal(compact(body(neg.code, 'shade_MODEn1_mode0')), 'letmode=-1;{returnover_MODEn1_mode0(vec4<f32>(2.),vec4<f32>(1.));}')

  const multi = `
override MODE:i32=-1;
override EXTRA:i32=0;
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{if(mode==1){return b;}return s;}
fn shade()->vec4<f32>{let m=MODE;let e=EXTRA;if m==1 {if e==2 {return over(vec4<f32>(1.),vec4<f32>(2.),0);}}return vec4<f32>(0.);}
@fragment fn main()->@location(0) vec4<f32>{return shade();}
`
  const spec = compositorSpecialization(multi, [{ entryPoint: 'main', constants: { MODE: 1, EXTRA: 2 } }])
  assert.equal(spec.entries, 1)
  assert.equal(spec.entry('main', { EXTRA: 2, MODE: 1 }).constants, undefined)
  assert.match(body(spec.code, 'shade_EXTRA2_MODE1_mode0'), /over_EXTRA2_MODE1_mode0\(vec4<f32>\(1\.\),vec4<f32>\(2\.\)\)/)
})

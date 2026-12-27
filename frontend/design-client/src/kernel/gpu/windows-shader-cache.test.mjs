import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { WINDOWS_FILL, WINDOWS_IMAGE, WINDOWS_SOLID, windowsPaintModes } from './windows-paint.ts'
import { constantCompositorModes, compositorPipelineMode } from './compositor-modes.ts'
import { scalarCoverageSource } from './scalar-coverage.ts'
import { compositorSpecialization, stageSources, translatorSamplingSource } from './wgsl-specialization.ts'
import { checkedShader, windowsCompositor, windowsSolidSource, windowsStages } from './windows-shader-cache.ts'

const request = mode => ({ entryPoint: 'fragment', constants: { COMPOSITOR_MODE: mode } })
const root = new URL('../../../../../design-studio/crates/design-gpu-packet/shaders/', import.meta.url)
const read = name => readFileSync(new URL(name, root), 'utf8')
const source = translatorSamplingSource(scalarCoverageSource([
  'const BYTE_SURFACE:bool=false;',
  read('sampling.wgsl'),
  'fn rationalBlur(point:vec2<f32>,axis:vec2<f32>)->vec4<f32>{return vec4<f32>(0);}',
  read('vector.wgsl'),
].join('\n')), true)

test('Windows solid paint preserves the exact kind-zero math and never takes a gradient or bitmap', () => {
  const entries = windowsCompositor(source, [request(2)], true)
  const stage = entries.entry('fragment', request(WINDOWS_SOLID).constants)
  assert.deepEqual(stage.constants, request(WINDOWS_SOLID).constants)
  assert.doesNotMatch(entries.code, /let mode=102;/)
  const { code: slice } = windowsSolidSource(source)
  assert.throws(() => windowsSolidSource(source + '\n// mode==102'), /Unsupported/)
  assert.match(slice, /paint=mulRN4\(mulRN4\(vec4<f32>\(u\(7\)\.yzw,1\.\),vec4<f32>\(u\(60\)\.y\)\),vec4<f32>\(opacity\)\)/)
  assert.doesNotMatch(slice, /fn (linearGradient|linearImage|sketchGradientPaint)\(/)
  const ready = new Map([[WINDOWS_SOLID, {}]])
  const u = new Float32Array(256)
  u[16] = 2
  assert.equal(compositorPipelineMode(u, ready), WINDOWS_SOLID)
  for (const kind of [1, 2, 3, 4, 5, 0.25, NaN]) {
    u[28] = kind
    assert.equal(compositorPipelineMode(u, ready), 2)
  }
  assert.equal(windowsCompositor(source + '\n// mode==102', [request(2)], true).splitPaint, false)
})

test('Windows pairs image and fill builds and switches only after both descriptors publish', () => {
  const stages = [request(2)]
  const entries = windowsCompositor(source, stages, true)
  assert.equal(entries.splitPaint, true)
  const modes = new Set([1, 2, 19])
  assert.deepEqual([...windowsPaintModes(modes, true)], [1, WINDOWS_FILL, WINDOWS_IMAGE, 19])
  assert.deepEqual([...modes], [1, 2, 19])
  assert.equal(windowsPaintModes(modes, false), modes)
  for (const [mode, include, exclude] of [[WINDOWS_FILL, 'linearGradient', 'linearImage'], [WINDOWS_IMAGE, 'linearImage', 'linearGradient']]) {
    const { entryPoint, constants } = entries.entry('fragment', request(mode).constants)
    assert.equal(constants, undefined)
    assert.notEqual(entryPoint, 'fragment')
    const start = entries.code.indexOf('let mode=' + mode + ';')
    assert.ok(start >= 0)
    const body = entries.code.slice(start, entries.code.indexOf('return result;', start))
    assert.ok(body.includes(include))
    assert.ok(!body.includes(exclude))
  }
  const u = new Float32Array(256)
  u[16] = 2
  const ready = new Map([[WINDOWS_IMAGE, {}]])
  assert.equal(compositorPipelineMode(u, ready), 2)
  ready.set(WINDOWS_FILL, {})
  for (const kind of [0, 1, 2, 3, 4, 5]) {
    u[28] = kind
    assert.equal(compositorPipelineMode(u, ready), kind === 3 ? WINDOWS_IMAGE : WINDOWS_FILL)
  }
  u[16] = 16
  assert.equal(compositorPipelineMode(u, ready), 16)
  assert.equal(windowsCompositor(source, stages).splitPaint, false)
  assert.equal(windowsCompositor(source.replace('if(mode==2||mode==16)', 'if(mode==2)'), stages, true).splitPaint, false)
  assert.equal(windowsCompositor(source + '\n// mode==100', stages, true).splitPaint, false)
})

test('normal replacement keeps the complete source and removes only the unreachable blend dispatch', () => {
  const stages = [request(25)]
  const control = windowsCompositor(source, stages)
  const fast = windowsCompositor(source, stages, true)
  assert.equal(fast.normalBackdrop, true)
  assert.equal(control.normalBackdrop, false)
  assert.notEqual(fast, control)
  assert.equal(fast, windowsCompositor(source, stages, true))
  assert.deepEqual(fast.entry('fragment', request(25).constants), control.entry('fragment', request(25).constants))
  const normal = fast.entry('fragment', request(99).constants)
  assert.equal(normal.constants, undefined)
  assert.notEqual(normal.entryPoint, fast.entry('fragment', request(25).constants).entryPoint)
  const generic = source.split('\n').find(line => line.includes('if(mode==25)') && line.includes('addRN4(over('))
  assert.ok(generic)
  assert.ok(fast.code.includes(generic.trim()))
  assert.ok(fast.code.includes(generic.trim().replace('mode==25', 'mode==99').replace('over(dst,src,i32(u(4).y))', 'over(dst,src,0)')))
  assert.equal(windowsCompositor(source.replace('over(dst,src,i32(u(4).y))', 'over(dst,src,1)'), stages, true).normalBackdrop, false)
  assert.equal(windowsCompositor(source + '\n// mode==99', stages, true).normalBackdrop, false)
})

test('Windows recipes reuse the exact managed source, bindings and entry order', t => {
  const entries = constantCompositorModes.map(request)
  const direct = compositorSpecialization(source, entries)
  const recipe = windowsCompositor(source, entries)
  assert.ok(Object.isFrozen(recipe))
  assert.equal(recipe.code, direct.code)
  assert.equal(recipe.entries, direct.entries)
  for (const { entryPoint, constants } of entries) {
    assert.deepEqual(recipe.entry(entryPoint, constants), direct.entry(entryPoint, constants))
  }
  const copy = structuredClone(entries)
  assert.equal(windowsCompositor(source, copy), recipe)
  if (process.env.FUTUREOX_TEST_SHADER_TIMINGS === '1') {
    // Informational CPU measurements only. Never gate on wall-clock time.
    const build = [], hit = []
    for (let i = 0; i < 11; i++) {
      const text = [' ', source].join('').slice(1)
      const start = performance.now()
      const control = compositorSpecialization(text, copy)
      const middle = performance.now()
      const cached = windowsCompositor(text, copy)
      const end = performance.now()
      assert.equal(cached, recipe)
      assert.equal(control.code, cached.code)
      build.push(middle - start)
      hit.push(end - middle)
    }
    const median = times => times.sort((a, b) => a - b)[5].toFixed(3)
    t.diagnostic(`WGSL CPU median ms for ${recipe.entries} entries, build ${median(build)}, hit ${median(hit)}`)
  }
  const modes = windowsCompositor(source, [request(2), request(3)])
  assert.notEqual(windowsCompositor(source, [request(3), request(2)]), modes)
  assert.notEqual(windowsCompositor(source, [request(2), request(8)]), modes)
  assert.notEqual(windowsCompositor(source + '\n', [request(2), request(3)]), modes)
  assert.throws(() => windowsCompositor(source, [request(NaN)]))
})

test('Windows recipes evict the least recently used source and bypass oversized programs', () => {
  const get = id => windowsCompositor('const v = ' + id + ';', [])
  const a = get(1), b = get(2)
  get(3)
  get(4)
  assert.equal(get(1), a)
  get(5)
  assert.equal(get(1), a)
  assert.notEqual(get(2), b)
  const huge = '//'.padEnd(1024 * 1024 + 1, ' ')
  assert.notEqual(windowsCompositor(huge, []), windowsCompositor(huge, []))
})

test('stage groups preserve declarations, nested calls, attributes and entry bodies', () => {
  const common = 'const scale = 2.;\nfn tap() -> f32 {return scale;}'
  const shade = 'fn value() -> f32 {return abs(tap());}'
  const unused = 'fn unused() -> f32 {return 3.;}'
  const first = '@fragment fn paint() -> @location(0) f32 {return value();}'
  const second = '@fragment fn mask() -> @location(0) f32 {return unused();}'
  const program = [common, shade, unused, first, second, '// unused()'].join('\n')
  const [a, b] = stageSources(program, [['paint'], ['mask']])
  assert.ok(a.includes(common) && a.includes(shade) && a.includes(first))
  assert.ok(!a.includes(unused) && !a.includes(second))
  assert.ok(b.includes(unused) && b.includes(second) && !b.includes(shade) && !b.includes(first))
  assert.throws(() => stageSources(program, [['missing']]))
  assert.throws(() => stageSources(program + '\n' + shade, [['paint']]))
})

test('Windows stage groups reject missing entries and invalid modules without publishing a partial map', async () => {
  const gpu = mockDevice()
  const entries = windowsCompositor(source, [request(2)], true)
  assert.equal(await windowsStages(gpu, entries, {}, 'unavailable'), undefined)
  assert.equal(gpu.created, 0)
  const code = '@vertex fn quad(){}\n@fragment fn simple(){}'
  const program = { code, entry: () => ({ entryPoint: 'simple' }) }
  const full = {}
  const stages = await windowsStages(gpu, program, full, 'paint')
  assert.equal(stages.fragment('unknown'), full)
  assert.notEqual(stages.fragment('simple'), full)
  const bad = mockDevice()
  bad.createShaderModule = () => ({
    getCompilationInfo: async () => ({ messages: ++bad.created === 2 ? [{ type: 'error' }] : [] })
  })
  assert.equal(await windowsStages(bad, program, full, 'paint'), undefined)
})

function mockDevice() {
  const { promise: lost, resolve: lose } = Promise.withResolvers()
  return {
    lost, lose, created: 0,
    createShaderModule() {
      this.created++
      return { getCompilationInfo: async () => ({ messages: [] }) }
    },
  }
}

test('shader validation shares pending work only on one live device with caching enabled', async () => {
  const gpu = mockDevice()
  const check = (code, enabled = true) => checkedShader(gpu, code, '', enabled)
  const first = check('A')
  assert.equal(check('A'), first)
  assert.notEqual(await checkedShader(mockDevice(), 'A', '', true), await first)
  assert.notEqual(await check('A', false), await first)
  assert.equal(gpu.created, 2)
  const second = check('B')
  await Promise.all([check('C'), check('D')])
  assert.equal(check('A'), first)
  await check('E')
  assert.notEqual(check('B'), second)
  assert.equal(check('A'), first)
  gpu.lose()
  await gpu.lost
  assert.notEqual(check('A'), first)
  const large = 'X'.repeat(524289)
  assert.notEqual(check(large), check(large))
})

test('failed validation can retry and a late rejection cannot evict a newer shader', async () => {
  const gpu = mockDevice()
  const check = code => checkedShader(gpu, code, '', true)
  const create = gpu.createShaderModule
  gpu.createShaderModule = () => ({ getCompilationInfo: async () => ({ messages: [{ type: 'error' }] }) })
  assert.equal((await check('A')).errors.length, 1)
  const deferred = Promise.withResolvers()
  gpu.createShaderModule = () => ({ getCompilationInfo: () => deferred.promise })
  const pending = check('A')
  gpu.createShaderModule = create
  await Promise.all(['B', 'C', 'D', 'E'].map(check))
  const next = check('A')
  deferred.reject(Error('device lost'))
  await assert.rejects(pending, /device lost/)
  assert.equal(check('A'), next)
  assert.deepEqual((await next).errors, [])
})

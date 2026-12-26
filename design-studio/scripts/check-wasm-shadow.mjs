// Run in Node on a machine with the Rust wasm32-unknown-unknown target.
// The example links the production functions without shipping benchmark exports.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const count = 65536
async function build(simd) {
  const env = { ...process.env, RUSTFLAGS: '-Ctarget-feature=' + (simd ? '+' : '-') + 'simd128' }
  delete env.CARGO_ENCODED_RUSTFLAGS
  const messages = execFileSync('cargo', ['build', '--locked', '--release', '--target', 'wasm32-unknown-unknown',
    '-p', 'futureox-design-native-accel', '--example', 'wasm_shadow', '--message-format=json-render-diagnostics'],
    { cwd, env, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  const wasm = messages.trim().split('\n').map(line => JSON.parse(line))
    .find(m => m.reason === 'compiler-artifact' && m.target.name === 'wasm_shadow').filenames.find(f => f.endsWith('.wasm'))
  const { instance } = await WebAssembly.instantiate(await readFile(wasm))
  const kernel = instance.exports
  assert.equal(kernel.simd_enabled(), Number(simd))
  const src = kernel.pixels(0), dst = kernel.pixels(1)
  const input = new Float32Array(kernel.memory.buffer, src, count * 4)
  const output = new Uint32Array(kernel.memory.buffer, dst, count * 4)
  return { kernel, input, output }
}

const portable = await build(false)
const vector = await build(true)
const alpha = [0, -0, 2 ** -149, 0.125, -0.5, 1.25, 0.375, 1]
for (const { kernel, input } of [portable, vector]) {
  input.fill(NaN) // RGB is deliberately nonfinite. Only alpha participates.
  for (let i = 0; i < count; i++) input[i * 4 + 3] = alpha[i % alpha.length]
  for (const n of [0, 1, 3, 4, 5, 7, 8, 15, 16, 17, 33, 257, count]) {
    assert.equal(kernel.finite(n, 0), 1)
    for (const i of new Set([0, 1, 2, 3, n - 1, n >>> 1])) {
      if (i < 0 || i >= n) continue
      for (const bad of [Infinity, -Infinity, NaN]) {
        input[i * 4 + 3] = bad
        assert.equal(kernel.finite(n, 0), 0)
        input[i * 4 + 3] = alpha[i % alpha.length]
      }
    }
  }
}
for (const [width, rows, stride] of [[0, 0, 0], [1, 1, 1], [3, 5, 7], [17, 19, 21], [255, 256, 256], [count, 1, count]]) {
  for (const { kernel, output } of [portable, vector]) {
    output.fill(0xdeadbeef)
    kernel.tint(width, rows, stride, 0)
  }
  assert.ok(portable.output.every((word, i) => word === vector.output[i]), 'Tint or padding differs')
}

// Keep subnormals in the parity suite. Timing uses ordinary finite alpha
// gradients and transparent pixels so the cost of subnormals cannot dominate.
for (const { input } of [portable, vector]) {
  for (let i = 0; i < count; i++) input[i * 4 + 3] = (i % 256) / 255
}
const measure = (run, iterations = 256) => {
  const start = performance.now()
  for (let i = 0; i < iterations; i++) run()
  return (performance.now() - start) * 1000 / iterations
}
for (const operation of ['finite', 'tint']) {
  const runs = [portable, vector, vector].map(({ kernel }, index) => {
    const scalar = Number(index === 1)
    return operation === 'finite' ? () => kernel.finite(count, scalar) : () => kernel.tint(256, 256, 256, scalar)
  })
  const samples = runs.map(() => [])
  for (const run of runs) measure(run, 64)
  for (let n = 0; n < 12; n++) {
    for (const index of n % 2 ? [2, 1, 0] : [0, 1, 2]) samples[index].push(measure(runs[index]))
  }
  const [portableUs, scalarUs, simdUs] = samples.map(values => {
    values.sort((a, b) => a - b)
    return +((values[5] + values[6]) / 2).toFixed(2)
  })
  console.log(JSON.stringify({ operation, count, portableUs, scalarUs, simdUs }))
}

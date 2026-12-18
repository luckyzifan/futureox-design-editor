import test from 'node:test'
import assert from 'node:assert/strict'
import { haveCompiler, runNativeMemorySafety } from './check-native-memory-safety.mjs'

const cAvailable = haveCompiler(process.env.CC || 'cc')
const cxxAvailable = haveCompiler(process.env.CXX || 'c++')

test(
  'native C/C++ kernels pass ASan/UBSan smoke harness',
  { skip: !(cAvailable && cxxAvailable) },
  () => {
    const result = runNativeMemorySafety()
    assert.equal(result.ok, true)
    assert.ok(result.sanitizers.includes('address'))
    assert.ok(result.sanitizers.includes('undefined'))
    assert.ok(result.checked.some(entry => entry.unit === 'pixel_simd.cpp' && entry.kind === 'c++'))
    assert.ok(result.checked.some(entry => entry.unit === 'native_memory_smoke.cpp' && entry.kind === 'run'))
  },
)

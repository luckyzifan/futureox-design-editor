// Windows x64 developer shell, matching clang++, LLD and llvm-profdata.
// This exercises the project's native C++ kernel, not the full Rust package.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createTestScratch } from './lib/test-scratch.mjs'

assert.equal(process.platform, 'win32')
assert.equal(process.arch, 'x64')
assert.ok(process.env.VCToolsInstallDir, 'Run from the x64 developer shell')
const source = fileURLToPath(new URL('../design-studio/crates/design-native-accel/csrc/', import.meta.url))
const scratch = await createTestScratch('win-compiler-')
const cwd = scratch.root
const env = scratch.environment(process.env)
const run = (tool, args, extra = {}) => execFileSync(tool, args, {
  cwd, env: { ...env, ...extra }, windowsHide: true, encoding: 'utf8', timeout: 180000,
})
const driver = `
#include <cstdint>
#include <cstdio>
#include <chrono>
#include <vector>
extern "C" void futureox_cpp_simd_preview_q12_rgba8(uint8_t*, size_t);
int main(int argc, char**) {
  const size_t count=argc==1 ? 1920*1080 : 1025*769;
  std::vector<unsigned char> original(4*count), out;
  for(size_t i=0;i<count;i++) {
    auto c=uint32_t(i)*0x9e3779b9u;
    for(int k=0;k<4;k++) original[i*4+k]=uint8_t(c>>(k*8));
  }
  using clock=std::chrono::steady_clock;
  for(int sample=0;sample<6;sample++) {
    out=original;
    auto start=clock::now();
    futureox_cpp_simd_preview_q12_rgba8(out.data(),count);
    auto elapsed=std::chrono::duration_cast<std::chrono::microseconds>(clock::now()-start).count();
    for(size_t i=0;i<count;i++) {
      unsigned a=original[4*i+3];
      if(out[4*i+3]!=a) return 2;
      for(unsigned k=0;k<3;k++){
        unsigned c=original[4*i+k];
        unsigned x=a ? (c*510+a)/(a*2) : 0;
        if(out[4*i+k]!=(x>255?255:x)) return 3;
      }
    }
    if(sample) std::printf("%lld ",(long long)elapsed);
  }
}`
try {
  await writeFile(path.join(cwd,'driver.cpp'), driver)
  const version = run('clang++',['--version']).match(/clang version (\d+\.\d+\.\d+)/)?.[1]
  assert.ok(version && run('llvm-profdata',['--version']).includes('version '+version))
  // Clang's MSVC-compatible intrinsic headers expose per-function AVX
  // declarations in module mode without raising the program's ISA baseline.
  const common = ['-O2','-ffp-contract=off','-fms-runtime-lib=static','-fmodules','-fmodules-cache-path='+path.join(cwd,'modules')]
  run('clang', [...common, '-std=c11', '-c', path.join(source,'cpu_features.c'), '-o','cpu.obj'])
  const files = ['driver.cpp', path.join(source,'vector_color_simd.cpp')]
  const flags = { normal: [], thin: ['-flto=thin'], pgo: ['-fprofile-instr-use=merged.profdata'] }
  function build(name, variant) {
    const start = performance.now()
    run('clang++', [...common, '-std=c++17', '-fuse-ld=lld', ...variant, ...files, 'cpu.obj', '-o', name+'.exe'])
    return Math.round(performance.now()-start)
  }
  const trainMs = build('training',['-fprofile-instr-generate'])
  run(path.join(cwd,'training.exe'), ['train'], { LLVM_PROFILE_FILE:path.join(cwd,'training.profraw') })
  run('llvm-profdata',['merge','training.profraw','-o','merged.profdata'])
  console.log(JSON.stringify({ version, trainMs }))
  for (const name of ['normal','thin','pgo','pgo','thin','normal']) {
    const buildMs = build(name,flags[name])
    const exe = path.join(cwd,name+'.exe')
    const us = run(exe,[]).trim().split(/\s+/).map(Number)
    assert.ok(us.length === 5 && us.every(n => n>0))
    console.log(JSON.stringify({ name, buildMs, bytes:(await stat(exe)).size, us }))
  }
  // Recompile one input before relinking the same three objects. Keep
  // identical debug and optimization flags on both MSVC linker paths.
  run('clang++',[...common,'-std=c++17','-c',files[1],'-o','color.obj'])
  for (let round=0; round<5; round++) {
    await writeFile(path.join(cwd,'driver.cpp'), driver+'\nextern "C" __declspec(dllexport) int revision(){return '+round+';}\n')
    run('clang++',[...common,'-std=c++17','-c','driver.cpp','-o','driver.obj'])
    for (const name of round%2 ? ['incremental','full'] : ['full','incremental']) {
      const start=performance.now()
      const output=run('link.exe',['/nologo','/debug:full','/opt:noref,noicf',name==='full'?'/incremental:no':'/incremental',
        '/out:'+name+'.exe','cpu.obj','color.obj','driver.obj'])
      assert.doesNotMatch(output,/LNK\d+/)
      const linkMs=Math.round(performance.now()-start)
      run(path.join(cwd,name+'.exe'),['verify'])
      console.log(JSON.stringify({ name, round, linkMs }))
    }
  }
} finally {
  await scratch.remove()
}

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'

const source = await readFile(new URL('../src/prototype-preload.cjs', import.meta.url), 'utf8')
function load(argv = [], platform) {
  const bridges = new Map()
  const calls = []
  const ipcRenderer = {
    invoke: async (...args) => { calls.push(args) },
    on() {},
    removeListener() {},
  }
  const contextBridge = {
    exposeInMainWorld: (name, value) => {
      assert.equal(bridges.has(name), false)
      bridges.set(name, value)
    },
  }
  const context = vm.createContext({
    process: { argv, platform },
    require: (name) => {
      assert.equal(name, 'electron', 'Sandboxed prototype preload must load no filesystem/process library')
      return { ipcRenderer, contextBridge }
    },
  })
  vm.runInContext(source, context, { filename: 'prototype-preload.cjs', timeout: 1000 })
  return { coreDesktop: bridges.get('coreDesktop'), prototypeWindow: bridges.get('prototypeWindow'), calls }
}

test('Windows prototype preload rejects a widened native GPU ceiling', () => {
  const args = ['--core-gpu-budget-max-mib=8192', '--core-gpu-working-budget-mib=8192']
  assert.throws(() => load(args, 'win32'), /Invalid trusted GPU budget ceiling/)
  assert.equal(load(args, 'linux').coreDesktop.renderPolicy.gpuWorkingBudgetMiB, 8192)
})

test('#5886 prototype preload exposes the host render policy for P3/HDR previews', () => {
  const { coreDesktop, prototypeWindow } = load([
    '--desktop-hdr-display',
    '--desktop-image-mips',
    '--desktop-image-atlas',
    '--desktop-display-dither',
    '--desktop-display-color-space=display-p3',
    '--desktop-display-depth-per-component=10',
    '--desktop-display-color-depth=30',
    '--desktop-display-hdr-supported=1',
    '--desktop-display-hdr-enabled=0',
    '--core-cpu-tile-workers=3',
    '--core-gpu-working-budget-mib=2048',
    '--core-gpu-adapter-preference=integrated',
  ])
  assert.equal(Object.isFrozen(coreDesktop), true)
  assert.equal(Object.isFrozen(coreDesktop.renderPolicy), true)
  assert.equal(coreDesktop.version, 1)
  assert.equal(coreDesktop.renderPolicy.cpuOnly, false)
  assert.equal(coreDesktop.renderPolicy.hdrDisplay, true)
  assert.equal(coreDesktop.renderPolicy.imageMips, true)
  assert.equal(coreDesktop.renderPolicy.imageAtlas, true)
  assert.equal(coreDesktop.renderPolicy.displayDither, true)
  assert.equal(coreDesktop.renderPolicy.cpuTileWorkers, 3)
  assert.equal(coreDesktop.renderPolicy.gpuWorkingBudgetMiB, 2048)
  assert.equal(coreDesktop.renderPolicy.gpuAdapterPreference, 'integrated')
  assert.equal(Object.isFrozen(coreDesktop.renderPolicy.display), true)
  assert.deepEqual({ ...coreDesktop.renderPolicy.display }, {
    colorSpace: 'display-p3',
    depthPerComponent: 10,
    colorDepth: 30,
    hdrSupported: true,
    hdrEnabled: false,
  })
  assert.equal(Object.isFrozen(prototypeWindow), true)
})

test('#5886 prototype preload defaults off and forwards a strict CPU policy', () => {
  const base = load().coreDesktop.renderPolicy
  assert.equal(base.cpuOnly, false)
  assert.equal(base.hdrDisplay, false)
  assert.equal(base.imageMips, false)
  assert.equal(base.imageAtlas, false)
  assert.equal(Object.hasOwn(base, 'display'), false)
  assert.equal(Object.hasOwn(base, 'displayDither'), false)
  assert.equal(Object.hasOwn(base, 'gpuWorkingBudgetMiB'), false)
  assert.equal(load(['--core-cpu-only']).coreDesktop.renderPolicy.cpuOnly, true)
})

test('#5886 prototype preload fails closed on malformed launch arguments', () => {
  for (const argv of [
    ['--core-cpu-only=0'],
    ['--core-cpu-only', '--core-cpu-only'],
    ['--desktop-display-color-space'],
    ['--desktop-display-color-space=INVALID'],
    ['--desktop-display-color-space=srgb', '--desktop-display-color-space=display-p3'],
    ['--desktop-display-color-space=rec2020'],
    ['--desktop-hdr-display=1'],
    ['--desktop-hdr-display', '--desktop-hdr-display'],
    ['--desktop-image-mips', '--desktop-image-mips'],
    ['--desktop-display-dither=0'],
    ['--core-gpu-working-budget-mib=128'],
    ['--core-gpu-adapter-preference=auto', '--core-gpu-adapter-preference=discrete'],
    ['--core-cpu-tile-workers=9'],
    ['--desktop-rust-kernel-flag'],
    ['--desktop-rust-kernel-flag=UNKNOWN'],
  ]) assert.throws(() => load(argv), argv.join(' '))
})

test('#7932 prototype preload rejects a missing ceiling and invalid subscribers before registering', () => {
  assert.throws(() => load(['--core-gpu-budget-max-mib']), { name: 'TypeError' })
  const { prototypeWindow } = load()
  for (const callback of [null, {}, 0, 'event']) assert.throws(() => prototypeWindow.onChange(callback), { name: 'TypeError' })
  assert.equal(typeof prototypeWindow.onChange(() => {}), 'function')
})

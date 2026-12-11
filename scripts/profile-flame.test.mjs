// Pure unit tests for scripts/profile-flame.mjs: V8 CPU profile folding,
// speedscope/HTML conversion, command planning and fail-closed CLI behavior.
// No samply/xctrace/inferno installation, Electron launch, or Rust/WASM build
// is required or claimed here; the CLI tests only exercise the pure-JS paths.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import {
  PROFILE_TARGETS, RUST_PROFILING_BINARIES, XCTRACE_TEMPLATE,
  parseProfileFlameArgs, cpuProfileStacks, aggregateStacks, foldCpuProfile,
  cpuProfileToSpeedscope, flameTreeFromEntries, flamegraphHtml,
  normalizeCpuProfileInput, sanitizeTargetTag,
  planSamplyRecord, planXctraceRecord, planInfernoRender,
  profilingRustflags, planProfilingBuilds,
} from './profile-flame.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = path.join(REPO_ROOT, 'scripts/profile-flame.mjs')

// Small deterministic V8 CPU profile:
//   1 (root) ── 2 main (main.js:10) ── 4 render (:42)
//          └── 3 idle
// samples 4/2/3 carry 100/50/25 µs; the trailing zero and negative deltas are
// boundary artifacts and must be skipped, not folded.
function fixtureProfile() {
  return {
    startTime: 1000,
    endTime: 1175,
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: -1 }, children: [2, 3] },
      { id: 2, callFrame: { functionName: 'main', url: 'file:///app/main.js', lineNumber: 9 }, children: [4] },
      { id: 3, callFrame: { functionName: 'idle', url: '', lineNumber: -1 } },
      { id: 4, callFrame: { functionName: 'render', url: '', lineNumber: 41 } },
    ],
    samples: [4, 2, 3, 4, 1],
    timeDeltas: [100, 50, 25, 0, -5],
  }
}

function fixtureEnvelope() {
  return {
    profiles: [
      { target: 'renderer', profile: fixtureProfile() },
      { target: { type: 'worker', url: 'design-app://kernel/render-worker.js' }, profile: fixtureProfile() },
    ],
    errors: [],
  }
}

async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-profile-flame-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: 30000, env: { ...process.env, ...env },
  })
}

test('foldCpuProfile: exact folded stacks, µs weights, boundary deltas skipped', () => {
  const result = foldCpuProfile(fixtureProfile())
  assert.equal(result.folded, '(root);main main.js;render 100\n(root);main main.js 50\n(root);idle 25\n')
  assert.equal(result.totalUs, 175)
  assert.equal(result.usedSamples, 3)
  assert.equal(result.sampleCount, 5)
})

test('aggregateStacks merges identical root→leaf stacks and sorts by weight', () => {
  const { stacks } = cpuProfileStacks(fixtureProfile())
  const doubled = [...stacks, { frames: stacks[0].frames, weight: 25 }]
  const entries = aggregateStacks(doubled)
  assert.deepEqual(entries[0], { stack: ['(root)', 'main main.js', 'render'], weight: 125 })
  assert.equal(entries.reduce((sum, entry) => sum + entry.weight, 0), 200)
})

test('cpuProfileStacks: malformed profiles fail closed with structured errors', () => {
  assert.throws(() => cpuProfileStacks(null), /must be an object/)
  assert.throws(() => cpuProfileStacks({ nodes: [], samples: [], timeDeltas: [] }), /no nodes/)
  assert.throws(() => cpuProfileStacks({ nodes: fixtureProfile().nodes, samples: [1] }), /timeDeltas/)
  const unknownSample = fixtureProfile()
  unknownSample.samples = [99]
  unknownSample.timeDeltas = [10]
  assert.throws(() => cpuProfileStacks(unknownSample), /unknown node 99/)
  const missingChild = fixtureProfile()
  missingChild.nodes[0].children = [2, 42]
  assert.throws(() => cpuProfileStacks(missingChild), /missing child 42/)
  const duplicateId = fixtureProfile()
  duplicateId.nodes.push({ id: 2, callFrame: { functionName: 'dup' } })
  assert.throws(() => cpuProfileStacks(duplicateId), /duplicate node id 2/)
  const multiParent = fixtureProfile()
  multiParent.nodes[2].children = [4]
  assert.throws(() => cpuProfileStacks(multiParent), /multiple parents/)
  const cycle = fixtureProfile()
  cycle.nodes[0].children = [2]
  cycle.nodes[1].children = [1]
  cycle.samples = [1]
  cycle.timeDeltas = [10]
  assert.throws(() => cpuProfileStacks(cycle), /parent cycle/)
  const empty = fixtureProfile()
  empty.timeDeltas = [0, 0, 0, 0, 0]
  assert.throws(() => cpuProfileStacks(empty), /no positively-weighted samples/)
})

test('normalizeCpuProfileInput: envelope and raw .cpuprofile both accepted, junk rejected', () => {
  const fromEnvelope = normalizeCpuProfileInput(fixtureEnvelope())
  assert.deepEqual(fromEnvelope.map(entry => entry.name), ['renderer', 'worker render-worker.js'])
  const fromRaw = normalizeCpuProfileInput(fixtureProfile(), 'my-profile')
  assert.deepEqual(fromRaw.map(entry => entry.name), ['my-profile'])
  assert.throws(() => normalizeCpuProfileInput({ profiles: [] }), /no profiles/)
  assert.throws(() => normalizeCpuProfileInput({ profiles: [{ target: 'renderer' }] }), /entry 0 has no profile/)
  assert.throws(() => normalizeCpuProfileInput({ hello: 'world' }), /neither a V8 .cpuprofile/)
})

test('sanitizeTargetTag matches the profile-canvas.mjs flamegraph tag rule', () => {
  assert.equal(sanitizeTargetTag('renderer'), 'renderer')
  assert.equal(sanitizeTargetTag('worker render-worker.js'), 'worker_render-worker_js')
  assert.equal(sanitizeTargetTag('///'), '___')
})

test('cpuProfileToSpeedscope: sampled format, root→leaf samples, µs weights, frame dedupe', () => {
  const scope = cpuProfileToSpeedscope('renderer', fixtureProfile())
  assert.equal(scope.$schema, 'https://www.speedscope.app/file-format-schema.json')
  assert.equal(scope.profiles.length, 1)
  const profile = scope.profiles[0]
  assert.equal(profile.type, 'sampled')
  assert.equal(profile.unit, 'microseconds')
  assert.equal(profile.startValue, 1000)
  assert.equal(profile.endValue, 1175)
  assert.deepEqual(profile.weights, [100, 50, 25])
  assert.equal(scope.shared.frames.length, 4)
  const rootIndex = scope.shared.frames.findIndex(frame => frame.name === '(root)')
  const mainIndex = scope.shared.frames.findIndex(frame => frame.name === 'main main.js')
  const renderIndex = scope.shared.frames.findIndex(frame => frame.name === 'render')
  assert.deepEqual(profile.samples[0], [rootIndex, mainIndex, renderIndex])
  assert.equal(scope.shared.frames[mainIndex].file, 'file:///app/main.js')
  assert.equal(scope.shared.frames[mainIndex].line, 10)
  assert.equal(scope.shared.frames[renderIndex].line, 42)
  const noEndTime = fixtureProfile()
  delete noEndTime.endTime
  assert.equal(cpuProfileToSpeedscope('x', noEndTime).profiles[0].endValue, 1175)
})

test('flamegraphHtml: self-contained, deterministic, names embedded, script-breakout escaped', () => {
  const folded = foldCpuProfile(fixtureProfile())
  const html = flamegraphHtml('renderer', folded)
  assert.equal(html, flamegraphHtml('renderer', foldCpuProfile(fixtureProfile())))
  assert.match(html, /^<!doctype html>/)
  assert.match(html, /flame-data/)
  assert.ok(html.includes('main main.js'))
  assert.ok(html.includes('(root)'))
  assert.ok(html.includes('175') || html.includes('totalUs'))
  assert.ok(!html.includes('src="http'), 'must not load external resources')
  const hostile = fixtureProfile()
  hostile.nodes[1].callFrame.functionName = '</script><script>alert(1)</script>'
  const hostileHtml = flamegraphHtml('x', foldCpuProfile(hostile))
  const dataBlock = /<script id="flame-data" type="application\/json">([\s\S]*?)<\/script>/.exec(hostileHtml)
  assert.ok(dataBlock, 'data block must survive hostile frame names')
  assert.ok(!dataBlock[1].includes('</script>'))
  assert.ok(dataBlock[1].includes('\\u003c'))
  assert.doesNotThrow(() => JSON.parse(dataBlock[1].replace(/\\u003c/g, '<')))
})

test('flameTreeFromEntries: self/total accounting and single-root collapse', () => {
  const { entries } = foldCpuProfile(fixtureProfile())
  const tree = flameTreeFromEntries(entries)
  assert.equal(tree.name, '(root)')
  assert.equal(tree.total, 175)
  const main = tree.children.find(child => child.name === 'main main.js')
  assert.equal(main.total, 150)
  assert.equal(main.self, 50)
  assert.equal(main.children[0].name, 'render')
  assert.equal(main.children[0].self, 100)
})

test('parseProfileFlameArgs: valid forms and fail-closed rejection', () => {
  const samply = parseProfileFlameArgs(['--target=samply', '--rate=2000', '--', 'node', 'bench.mjs', '--flag'])
  assert.equal(samply.target, 'samply')
  assert.equal(samply.rate, 2000)
  assert.deepEqual(samply.command, ['node', 'bench.mjs', '--flag'])
  const cdp = parseProfileFlameArgs(['--target=cdp', '--input=in.json', '--out=out dir'])
  assert.equal(cdp.input, 'in.json')
  assert.equal(cdp.out, 'out dir')
  assert.throws(() => parseProfileFlameArgs([]), /--target is required/)
  assert.throws(() => parseProfileFlameArgs(['--target=perf']), /unknown --target: perf/)
  assert.throws(() => parseProfileFlameArgs(['--target=samply', '--bogus', '--', 'x']), /unknown argument: --bogus/)
  assert.throws(() => parseProfileFlameArgs(['--target=cdp']), /requires --input/)
  assert.throws(() => parseProfileFlameArgs(['--target=samply']), /requires a command after --/)
  assert.throws(() => parseProfileFlameArgs(['--target=samply', '--input=x', '--', 'y']), /--input is only valid/)
  assert.throws(() => parseProfileFlameArgs(['--target=cdp', '--input=x', '--', 'y']), /does not wrap a command/)
  assert.throws(() => parseProfileFlameArgs(['--target=samply', '--rate=0', '--', 'x']), /--rate/)
  assert.throws(() => parseProfileFlameArgs(['--target=samply', '--rate=abc', '--', 'x']), /--rate/)
  assert.throws(() => parseProfileFlameArgs(['--target=xctrace', '--time-limit=-1', '--', 'x']), /--time-limit/)
  assert.throws(() => parseProfileFlameArgs(['--target=samply', '--stage-sidecars', '--', 'x']), /--stage-sidecars requires --keep-names/)
  assert.throws(() => parseProfileFlameArgs(['--target=cdp', '--input=x', '--keep-names', '--stage-sidecars']), /only valid for --target=samply/)
  assert.throws(() => parseProfileFlameArgs(['--target=']), /non-empty value/)
  assert.equal(parseProfileFlameArgs(['--help']).help, true)
  assert.deepEqual(PROFILE_TARGETS, ['samply', 'cdp', 'inferno', 'xctrace'])
})

test('planSamplyRecord: save-only profile capture wrapping the exact command argv', () => {
  const plan = planSamplyRecord({ command: ['node', 'profile-canvas.mjs', 'a b.fd', 'out dir'], rate: 999, outputPath: 'prof.json' })
  assert.equal(plan.cmd, 'samply')
  assert.deepEqual(plan.args, ['record', '--rate', '999', '--output', 'prof.json', '--save-only', '--', 'node', 'profile-canvas.mjs', 'a b.fd', 'out dir'])
  assert.throws(() => planSamplyRecord({ command: [], outputPath: 'x' }), /requires a command/)
  assert.throws(() => planSamplyRecord({ command: ['x'], rate: 0, outputPath: 'x' }), /invalid samply rate/)
})

test('planXctraceRecord: Metal System Trace launch plan, macOS-only', () => {
  const plan = planXctraceRecord({ command: ['node', 'bench.mjs'], outputPath: 'run.trace', timeLimitSeconds: 30, platform: 'darwin' })
  assert.equal(plan.cmd, 'xcrun')
  assert.deepEqual(plan.args, ['xctrace', 'record', '--template', XCTRACE_TEMPLATE, '--output', 'run.trace', '--time-limit', '30s', '--launch', '--', 'node', 'bench.mjs'])
  const unlimited = planXctraceRecord({ command: ['node', 'bench.mjs'], outputPath: 'run.trace', platform: 'darwin' })
  assert.ok(!unlimited.args.includes('--time-limit'))
  assert.throws(() => planXctraceRecord({ command: ['x'], outputPath: 't', platform: 'linux' }), /requires macOS/)
  assert.throws(() => planXctraceRecord({ command: ['x'], outputPath: 't', platform: 'win32' }), /requires macOS/)
})

test('planInfernoRender: deterministic colors, folded stdin → SVG stdout', () => {
  const plan = planInfernoRender({ title: 'renderer' })
  assert.equal(plan.cmd, 'inferno-flamegraph')
  assert.deepEqual(plan.args, ['--deterministic', '--title', 'renderer'])
})

test('profilingRustflags: force-frame-pointers added once, existing flags and macOS split-debuginfo preserved', () => {
  assert.equal(profilingRustflags('linux'), '-C force-frame-pointers=yes')
  assert.equal(profilingRustflags('darwin'), '-C force-frame-pointers=yes -C split-debuginfo=unpacked')
  assert.equal(profilingRustflags('linux', '-C target-cpu=native'), '-C target-cpu=native -C force-frame-pointers=yes')
  assert.equal(profilingRustflags('linux', '-C force-frame-pointers=yes'), '-C force-frame-pointers=yes')
  assert.equal(profilingRustflags('darwin', '-C split-debuginfo=unpacked'), '-C split-debuginfo=unpacked -C force-frame-pointers=yes')
})

test('planProfilingBuilds: default off; --keep-names plans WASM --keep-names and Rust profiling + frame pointers', () => {
  assert.deepEqual(planProfilingBuilds({}), { wasm: null, rust: null })
  assert.deepEqual(planProfilingBuilds({ keepNames: false }), { wasm: null, rust: null })
  assert.deepEqual(planProfilingBuilds({ keepNames: true, skipBuild: true }), { wasm: null, rust: null })
  const builds = planProfilingBuilds({ keepNames: true, platform: 'darwin', existingRustflags: '', nodeExec: 'node' })
  assert.equal(builds.wasm.cmd, 'node')
  assert.deepEqual(builds.wasm.args, ['scripts/run-python.mjs', 'design-studio/scripts/build-web.py', '--profile', 'profiling', '--keep-names'])
  assert.equal(builds.rust.cmd, 'cargo')
  assert.ok(builds.rust.args.includes('--locked'))
  const profileFlag = builds.rust.args.indexOf('--profile')
  assert.equal(builds.rust.args[profileFlag + 1], 'profiling')
  for (const [pkg, bin] of RUST_PROFILING_BINARIES) {
    const pkgIndex = builds.rust.args.indexOf(pkg)
    assert.ok(pkgIndex > 0 && builds.rust.args[pkgIndex - 1] === '-p')
    // The backend package and binary share a name; find the --bin occurrence.
    const binIndex = builds.rust.args.findIndex((value, index) => value === bin && builds.rust.args[index - 1] === '--bin')
    assert.ok(binIndex > 0)
  }
  assert.equal(builds.rust.env.RUSTFLAGS, '-C force-frame-pointers=yes -C split-debuginfo=unpacked')
})

test('design-studio/Cargo.toml [profile.profiling] keeps the flamegraph contract', async () => {
  const cargo = await readFile(path.join(REPO_ROOT, 'design-studio/Cargo.toml'), 'utf8')
  const block = /\[profile\.profiling\]\n([\s\S]*?)(?:\n\[|$)/.exec(cargo)
  assert.ok(block, '[profile.profiling] must exist')
  const body = block[1]
  assert.match(body, /^inherits = "release"$/m)
  assert.match(body, /^debug = "line-tables-only"$/m)
  assert.match(body, /^strip = "none"$/m)
  assert.match(body, /^lto = false$/m)
  assert.match(body, /^codegen-units = 16$/m)
})

test('profile-canvas.mjs: CDP Tracing.start is opt-in (default off) with the required categories', async () => {
  const source = await readFile(path.join(REPO_ROOT, 'frontend/design-desktop/scripts/profile-canvas.mjs'), 'utf8')
  assert.ok(source.includes("process.env.DESIGN_PROFILE_CDP_TRACING==='1'"), 'CDP tracing must be gated behind an opt-in env flag')
  assert.ok(source.includes('devtools.timeline,v8.execute,disabled-by-default-v8.cpu_profiler,gpu'), 'required CDP trace categories')
  assert.match(source, /Tracing\.start/)
  assert.match(source, /Tracing\.end/)
  assert.match(source, /Tracing\.tracingComplete/)
  assert.match(source, /IO\.read/)
  assert.match(source, /cdp-trace\.json/)
  // Profiler.start remains the primary flamegraph source on every run.
  assert.match(source, /Profiler\.start/)
})

test('CLI: --help and fail-closed usage errors need no installed profilers', () => {
  const help = runCli(['--help'])
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /--target=samply/)
  const unknown = runCli(['--target=perf'])
  assert.equal(unknown.status, 2)
  assert.match(unknown.stderr, /unknown --target: perf/)
  const missingCommand = runCli(['--target=samply'])
  assert.equal(missingCommand.status, 2)
  assert.match(missingCommand.stderr, /requires a command after --/)
})

test('CLI: samply --dry-run prints the plan without executing anything', () => {
  const result = runCli(['--target=samply', '--dry-run', '--', 'node', 'bench.mjs'])
  assert.equal(result.status, 0, result.stderr)
  const plan = JSON.parse(result.stdout)
  assert.equal(plan.target, 'samply')
  assert.equal(plan.record.cmd, 'samply')
  assert.deepEqual(plan.builds, { wasm: null, rust: null })
  assert.deepEqual(plan.record.args.slice(-3), ['--', 'node', 'bench.mjs'])
})

test('CLI: cdp converts a profile-canvas envelope into folded + speedscope + HTML (pure JS)', async t => {
  const dir = await tempDir(t)
  const input = path.join(dir, 'cpu-profiles.json')
  const out = path.join(dir, 'flames')
  await writeFile(input, JSON.stringify(fixtureEnvelope()), 'utf8')
  const result = runCli(['--target=cdp', `--input=${input}`, `--out=${out}`])
  assert.equal(result.status, 0, result.stderr)
  const summary = JSON.parse(result.stdout)
  assert.equal(summary.outputs.length, 2)
  assert.deepEqual(await readdir(out), ['renderer.flamegraph.html', 'renderer.folded', 'renderer.speedscope.json', 'worker_render-worker_js.flamegraph.html', 'worker_render-worker_js.folded', 'worker_render-worker_js.speedscope.json'])
  assert.equal(await readFile(path.join(out, 'renderer.folded'), 'utf8'), '(root);main main.js;render 100\n(root);main main.js 50\n(root);idle 25\n')
  const scope = JSON.parse(await readFile(path.join(out, 'renderer.speedscope.json'), 'utf8'))
  assert.equal(scope.profiles[0].unit, 'microseconds')
  assert.deepEqual(scope.profiles[0].weights, [100, 50, 25])
  const html = await readFile(path.join(out, 'renderer.flamegraph.html'), 'utf8')
  assert.ok(html.includes('main main.js'))
  assert.ok(html.includes('Reset zoom'))
})

test('CLI: cdp accepts a single raw .cpuprofile and names it from the file', async t => {
  const dir = await tempDir(t)
  const input = path.join(dir, 'zoom-100.cpuprofile')
  await writeFile(input, JSON.stringify(fixtureProfile()), 'utf8')
  const result = runCli(['--target=cdp', `--input=${input}`, `--out=${dir}`])
  assert.equal(result.status, 0, result.stderr)
  const summary = JSON.parse(result.stdout)
  assert.equal(summary.outputs[0].name, 'zoom-100')
  assert.equal(summary.outputs[0].totalUs, 175)
})

test('CLI: cdp --dry-run writes nothing; malformed input fails closed', async t => {
  const dir = await tempDir(t)
  const input = path.join(dir, 'cpu-profiles.json')
  const out = path.join(dir, 'flames')
  await writeFile(input, JSON.stringify(fixtureEnvelope()), 'utf8')
  const dry = runCli(['--target=cdp', `--input=${input}`, `--out=${out}`, '--dry-run'])
  assert.equal(dry.status, 0, dry.stderr)
  assert.equal(JSON.parse(dry.stdout).dryRun, true)
  await assert.rejects(readdir(out), /ENOENT/)
  const broken = path.join(dir, 'broken.json')
  await writeFile(broken, '{not json', 'utf8')
  const bad = runCli(['--target=cdp', `--input=${broken}`, `--out=${out}`])
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /ERROR/)
})

test('CLI: inferno fails closed without the binary; --dry-run still plans', async t => {
  const dir = await tempDir(t)
  const emptyBin = path.join(dir, 'bin')
  await mkdir(emptyBin)
  const input = path.join(dir, 'cpu-profiles.json')
  await writeFile(input, JSON.stringify(fixtureEnvelope()), 'utf8')
  const missing = runCli(['--target=inferno', `--input=${input}`, `--out=${dir}`], { PATH: emptyBin })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /cargo install inferno/)
  const dry = runCli(['--target=inferno', `--input=${input}`, `--out=${dir}`, '--dry-run'], { PATH: emptyBin })
  assert.equal(dry.status, 0, dry.stderr)
  const plan = JSON.parse(dry.stdout)
  assert.equal(plan.target, 'inferno')
  assert.equal(plan.outputs.length, 2)
  assert.ok(plan.outputs[0].svg.endsWith('.inferno.svg'))
})

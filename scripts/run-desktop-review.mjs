import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, mkdir, realpath, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { reviewCases, reviewTiers, fixtureFiles } from '../frontend/design-desktop/test/desktop-review/cases.mjs'
import { compareRuns } from '../frontend/design-desktop/test/desktop-review/compare.mjs'
import { openBuild, reviewEnvironment, withReviewWindow } from '../frontend/design-desktop/test/desktop-review/window.mjs'
import { runBoundedCommand } from './lib/bounded-command.mjs'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const usage = [
  'Usage: node scripts/run-desktop-review.mjs [--tier=smoke|quick|full | --case=ID ...]',
  '  [--candidate=/checkout] [--baseline=/checkout] [--fixture-dir=/directory]',
  '  [--rounds=1..3] [--repeats=1..5] [--sketchtool=/executable] [--json-out=/report.json]',
  'Use --list to see cases and their deadlines. The default is smoke. Benchmarks require --baseline.',
  'Runs on macOS against current dist manifests. No build or installation runs from this entry point.',
].join('\n')

export function reviewOptions(args) {
  const { values } = parseArgs({ args, options: {
    help: { type: 'boolean' }, list: { type: 'boolean' }, tier: { type: 'string' },
    case: { type: 'string', multiple: true },
    candidate: { type: 'string', default: root }, baseline: { type: 'string' },
    'fixture-dir': { type: 'string' }, 'json-out': { type: 'string' },
    sketchtool: { type: 'string' }, rounds: { type: 'string', default: '1' },
    repeats: { type: 'string', default: '3' },
  } })
  if (values.tier && values.case) throw Error('Choose --tier or --case')
  const tier = values.tier ?? 'smoke'
  const ids = values.case ?? (Object.hasOwn(reviewTiers, tier) ? reviewTiers[tier] : null)
  if (!ids || ids.some(id => !reviewCases.some(test => test.id === id)) || new Set(ids).size !== ids.length)
    throw Error('Unknown tier or case, or duplicate --case')
  for (const key of ['candidate', 'baseline', 'fixture-dir', 'json-out', 'sketchtool']) {
    if (values[key] !== undefined && !path.isAbsolute(values[key])) throw Error(`--${key} requires an absolute path`)
  }
  if (!/^[1-3]$/.test(values.rounds) || !/^[1-5]$/.test(values.repeats))
    throw Error('Choose 1–3 rounds and 1–5 gestures per round')
  const byId = new Map(reviewCases.map(test => [test.id, test]))
  return { ...values, cases: ids.map(id => byId.get(id)), rounds: Number(values.rounds), repeats: Number(values.repeats) }
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function failureCode(error, otherwise) {
  if (error?.name === 'TimeoutError') return 'UI_TIMEOUT'
  const line = String(error?.message ?? '').split('\n', 1)[0]
  return /^[A-Z][A-Z0-9_]+$/.test(line) ? line : otherwise
}

async function prepare(options) {
  if (process.platform !== 'darwin') throw Error('MACOS_DESKTOP_REQUIRED')
  if (!options.baseline && options.cases.some(test => test.benchmark)) throw Error('PREBUILT_BASELINE_REQUIRED')
  const fixtures = {}
  for (const name of new Set(options.cases.map(test => test.fixture).filter(Boolean))) {
    if (!options['fixture-dir']) throw Error('LOCAL_FIXTURE_DIRECTORY_REQUIRED')
    const file = path.join(options['fixture-dir'], fixtureFiles[name])
    let info
    try { info = await stat(file) } catch { throw Error(`FIXTURE_MISSING_${name.toUpperCase()}`) }
    if (!info.isFile() || info.size < 1024) throw Error(`FIXTURE_NOT_HYDRATED_${name.toUpperCase()}`)
    fixtures[name] = { file, size: info.size, sha256: await digest(file) }
  }
  const sketch = options.sketchtool ?? process.env.SKETCHTOOL
  if (options.cases.some(test => test.sketch)) {
    if (!sketch || !path.isAbsolute(sketch)) throw Error('SKETCHTOOL_2026_4_1_REQUIRED')
    const version = execFileSync(sketch, ['--version'], { encoding: 'utf8', timeout: 5000 })
    if (!/2026\.4\.1 \(238420\)/.test(version)) throw Error('SKETCHTOOL_2026_4_1_REQUIRED')
  }
  const builds = {}
  const needsBaseline = options.cases.some(test => test.benchmark)
  for (const [side, dir] of Object.entries({ baseline: needsBaseline ? options.baseline : undefined, candidate: options.candidate })) {
    if (!dir) continue
    try { builds[side] = await openBuild(await realpath(dir)) }
    catch (error) {
      const reason = /^Desktop build is stale/.test(error.message) ? 'DESKTOP_BUILD_STALE' : 'PREBUILT_DESKTOP_REQUIRED'
      throw Error(`${side.toUpperCase()}_${reason}`)
    }
    for (const test of options.cases.filter(test => side === 'candidate' && test.script)) {
      for (const file of [test.script, ...test.prerequisites]) {
        try { await access(path.resolve(builds[side].desktop, file)) }
        catch { throw Error(`${side.toUpperCase()}_PRODUCT_TEST_PREREQUISITE_MISSING`) }
      }
    }
  }
  const configuration = ({ manifest, electronVersion }) => ({
    platform: manifest.platform, arch: manifest.arch, profile: manifest.profile, electronVersion,
    nativeFeatures: [...(manifest.nativeFeatures ?? [])].sort(),
  })
  if (builds.baseline && !isDeepStrictEqual(configuration(builds.baseline), configuration(builds.candidate)))
    throw Error('BUILD_CONFIGURATIONS_DIFFER')
  const provenance = {}
  for (const [side, build] of Object.entries(builds)) {
    let commit = null
    try {
      const head = execFileSync('git', ['-C', build.root, 'rev-parse', 'HEAD'],
        { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      if (/^[0-9a-f]{40,64}$/.test(head)) commit = head
    } catch {}
    provenance[side] = { ...configuration(build),
      commit,
      manifestDigest: await digest(path.join(build.desktop, 'dist/build-manifest.json')),
      wasmDigest: await digest(path.join(build.desktop, 'dist/renderer/kernel/design_kernel_bg.wasm')) }
  }
  return { builds, fixtures, sketch, provenance }
}

async function runCase(test, build, inputs, repeats) {
  const start = performance.now()
  const checkpoints = []
  const lifecycle = test.script || test.native ? undefined : {}
  const note = phase => {
    if (checkpoints.length < 40) checkpoints.push({ phase, elapsedMs: Math.round(performance.now() - start) })
  }
  try {
    let result
    if (test.script) {
      const env = reviewEnvironment()
      if (inputs.sketch) env.SKETCHTOOL = inputs.sketch
      else delete env.SKETCHTOOL
      const command = await runBoundedCommand(process.execPath, [path.resolve(build.desktop, test.script), ...(test.args ?? [])], {
        cwd: build.desktop, env, timeoutMs: test.timeoutMs, stdio: 'ignore',
      })
      if (command.status !== 0) throw Error(command.timedOut ? 'CASE_DEADLINE_EXCEEDED' : 'EXISTING_PRODUCT_TEST_FAILED')
      result = {}
    } else if (test.native) {
      result = test.native(build)
    } else {
      result = await withReviewWindow(build, test, window => test.run({ ...window, note }, inputs.fixtures[test.fixture]?.file, repeats), lifecycle)
    }
    return { status: 'PASSED', elapsedMs: Math.round(performance.now() - start), checkpoints, lifecycle, ...result }
  } catch (error) {
    return { status: 'FAILED', elapsedMs: Math.round(performance.now() - start), checkpoints, lifecycle, reason: failureCode(error, 'ACCEPTANCE_ASSERTION_FAILED') }
  }
}

export async function runDesktopReview(args = process.argv.slice(2)) {
  let options
  try { options = reviewOptions(args) }
  catch (error) {
    console.error(error.message)
    return 2
  }
  if (options.help) {
    console.log(usage)
    return 0
  }
  if (options.list) {
    for (const test of reviewCases) console.log([test.id, test.boundary ?? 'visible-electron-webgpu',
      `${Math.round(test.timeoutMs / 1000)}s`, fixtureFiles[test.fixture] ?? '-', test.sketch ? 'Sketch 2026.4.1' : ''].join('\t'))
    return 0
  }
  const result = { schema: 1, status: 'NOT_RUN',
    scope: options.cases.some(test => test.benchmark) ? 'paired-local-desktop' : 'single-local-desktop',
    cases: options.cases.map(test => ({ id: test.id, status: 'NOT_RUN', boundary: test.boundary ?? 'visible-electron-webgpu' })) }
  // Reserve the report before testing so a bad destination cannot hide the result.
  const reportFile = options['json-out']
  if (reportFile) {
    await mkdir(path.dirname(reportFile), { recursive: true })
    await writeFile(reportFile, '', { flag: 'wx', mode: 0o600 })
  }
  const save = async () => {
    if (reportFile) await writeFile(reportFile, JSON.stringify(result, null, 2) + '\n')
  }
  let inputs
  try { inputs = await prepare(options) }
  catch (error) {
    result.reason = failureCode(error, 'PREFLIGHT_FAILED')
    console.error(`NOT RUN ${result.reason}`)
    await save()
    return 2
  }
  result.builds = inputs.provenance
  result.fixtures = Object.fromEntries(Object.entries(inputs.fixtures).map(([key, { size, sha256 }]) => [key, { size, sha256 }]))
  result.rounds = options.rounds
  result.repeats = options.repeats
  const calibration = inputs.builds.baseline?.root === inputs.builds.candidate.root
  if (calibration) result.scope = 'same-build-timing-calibration'
  result.status = 'RUNNING'
  await save()
  for (const [index, test] of options.cases.entries()) {
    const record = result.cases[index]
    record.status = 'RUNNING'
    record.runs = { baseline: [], candidate: [] }
    const rounds = test.benchmark ? options.rounds : 1
    pairedRounds: for (let round = 0; round < rounds; round++) {
      const order = test.benchmark ? (round % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) : ['candidate']
      for (const side of order) {
        if (!inputs.builds[side]) continue
        console.log(`RUN ${test.id} ${side} ${round + 1}/${rounds}`)
        const run = await runCase(test, inputs.builds[side], inputs, options.repeats)
        record.runs[side].push(run)
        await save()
        if (run.reason === 'REVIEW_INTERRUPTED') break pairedRounds
      }
    }
    const runs = Object.values(record.runs).flat()
    const failed = runs.find(run => run.status !== 'PASSED')
    let comparisonError
    if (!failed && test.benchmark) {
      try { record.comparison = compareRuns(record.runs.baseline, record.runs.candidate, { calibration }) }
      catch (error) { comparisonError = failureCode(error, 'COMPARISON_DATA_INVALID') }
    }
    const reason = failed?.reason ?? comparisonError ?? record.comparison?.failures[0]?.code
    record.status = reason ? 'FAILED' : 'PASSED'
    if (reason) record.reason = reason
    console.log(`${record.status} ${test.id}${reason ? ' ' + reason : ''}`)
    if (record.comparison?.timingVariance?.length) {
      console.log(`TIMING_VARIANCE ${test.id} ${record.comparison.timingVariance.join(',')}`)
    }
    await save()
    if (reason === 'REVIEW_INTERRUPTED') break
  }
  result.fixturesUnchanged = true
  for (const fixture of Object.values(inputs.fixtures)) {
    if (await digest(fixture.file).catch(() => null) !== fixture.sha256) result.fixturesUnchanged = false
  }
  result.buildsUnchanged = true
  for (const [side, build] of Object.entries(inputs.builds)) {
    if (await digest(path.join(build.desktop, 'dist/build-manifest.json')).catch(() => null) !== inputs.provenance[side].manifestDigest
      || await digest(path.join(build.desktop, 'dist/renderer/kernel/design_kernel_bg.wasm')).catch(() => null) !== inputs.provenance[side].wasmDigest)
      result.buildsUnchanged = false
  }
  result.status = result.fixturesUnchanged && result.buildsUnchanged
    && result.cases.every(test => test.status === 'PASSED') ? 'PASSED' : 'FAILED'
  await save()
  console.log(`DESKTOP_REVIEW status=${result.status} scope=${result.scope}`)
  if (result.cases.some(test => test.reason === 'REVIEW_INTERRUPTED')) return 130
  return result.status === 'PASSED' ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await runDesktopReview() }
  catch (error) {
    console.error(error.code === 'EEXIST' ? 'REPORT_ALREADY_EXISTS' : failureCode(error, 'REVIEW_RUNNER_FAILED'))
    process.exitCode = 1
  }
}

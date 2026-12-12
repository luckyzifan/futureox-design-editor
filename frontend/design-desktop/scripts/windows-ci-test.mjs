// Run the desktop host suites that can pass on this Windows runner and print
// every excluded suite (or excluded case) with its recorded reason. Excluded
// work is never reported as passing: it is listed as SKIPPED with a reason, and
// --include-excluded turns the full set back into a hard gate.
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WINDOWS_CI_EXCLUSIONS } from '../test/windows-ci-exclusions.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const testDir = path.join(root, 'test')
const includeExcluded = process.argv.includes('--include-excluded') ||
  process.env.FUTUREOX_WINDOWS_CI_INCLUDE_EXCLUDED === '1'

const suites = readdirSync(testDir)
  .filter(name => name.endsWith('.test.mjs'))
  .sort()

const stale = Object.keys(WINDOWS_CI_EXCLUSIONS).filter(name => !suites.includes(name))
if (stale.length > 0) {
  console.error(`ERROR: exclusion list names suites that no longer exist: ${stale.join(', ')}`)
  process.exit(2)
}

const excluded = includeExcluded ? [] : suites.filter(name => name in WINDOWS_CI_EXCLUSIONS)
const selected = suites.filter(name => !excluded.includes(name))

function run(label, args) {
  console.log(`\n=== ${label} ===`)
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', timeout: 45 * 60 * 1000 })
  if (result.error) {
    console.error(`ERROR: unable to start the test runner: ${result.error.message}`)
    process.exit(2)
  }
  return result.status ?? 1
}

const whole = []
const partial = []
for (const name of excluded) {
  const entry = WINDOWS_CI_EXCLUSIONS[name]
  if (entry.partial) {
    partial.push(name)
    console.log(`PARTIAL ${name}: skipping "${entry.partial}" — ${entry.reason}`)
  } else {
    whole.push(name)
    console.log(`SKIPPED ${name}: ${entry.reason}`)
  }
}
console.log(`\nRunning ${selected.length} full suite(s) and ${partial.length} partial suite(s) of ${suites.length} on ${process.platform}/${process.arch}\n`)

if (selected.length === 0 && partial.length === 0) {
  console.error('ERROR: no suites selected; the exclusion list swallowed the whole suite')
  process.exit(2)
}

let status = 0
if (selected.length > 0) {
  // Each suite imports Electron fixtures and can hold tens of MiB; unlimited
  // file concurrency spikes peak RSS on a 4-core Windows runner.
  status = run('full suites', ['--test', '--test-concurrency=4', ...selected.map(name => path.join('test', name))])
}
for (const name of partial) {
  if (status !== 0) break
  status = run(`partial suite ${name}`, [
    '--test', `--test-skip-pattern=${WINDOWS_CI_EXCLUSIONS[name].partial}`, path.join('test', name),
  ])
}

if (status !== 0) {
  console.error(`FAILED: desktop host suites exited ${status}`)
  process.exit(status)
}
if (excluded.length > 0) {
  console.log(`\nPASSED with ${whole.length} suite(s) excluded and ${partial.length} case(s) skipped on Windows (reasons above).`)
}
process.exit(0)
// One process at a time. Do not mix A/B timing runs with a build or a previous quartet.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compare } from './compare.mjs'
import { buildInputs } from '../../frontend/design-desktop/scripts/build-inputs.mjs'
import { identityFingerprint } from '../../frontend/design-desktop/scripts/render-diagnostic-build.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const ab = join(root, '.local/ab')
const [label, mode, key] = process.argv.slice(2)
assert(/^[a-z0-9-]{1,24}$/.test(label ?? '') && ['gpu', 'cpu'].includes(mode))
assert(['dense', 'icons', 'art', 'art-low'].includes(key))
const script = fileURLToPath(new URL('run.mjs', import.meta.url))
const out = join(ab, 'results')
const cases = ['0', '1', '1', '0'].map((bit, i) => {
  const run = label + '-' + (i + 1)
  return { bit, run, file: join(out, [run, mode, bit, key].join('-') + '.json') }
})
const summary = join(out, [label, mode, key, 'summary'].join('-') + '.json')
await mkdir(out, { recursive: true })
assert(!existsSync(summary) && cases.every(c => !existsSync(c.file)), 'Choose a new run label')
const inputs = identityFingerprint(await buildInputs(root))
const stamps = await Promise.all(['0', '1'].map(async bit => JSON.parse(await readFile(join(ab, 'app' + bit, 'staged.json'), 'utf8'))))
assert(stamps.every(stamp => stamp.inputs === inputs), 'Stale application')
const runs = []
let failed = false
for (const { bit, run, file } of cases) {
  const ok = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, mode, bit, key, run], { cwd: root, stdio: 'inherit' })
    child.once('error', reject)
    child.once('exit', code => resolve(code === 0))
  })
  const result = JSON.parse(await readFile(file, 'utf8'))
  runs.push(result)
  failed ||= !ok || !result.ok
  if (failed && runs.length >= 2) break
}
assert(!failed, 'Incomplete pair. Retain the failed records and repeat the full quartet with a new label.')
assert.equal(identityFingerprint(await buildInputs(root)), inputs, 'Application changed during measurement')
const result = compare(runs)
await writeFile(summary, JSON.stringify(result, null, 2), { flag: 'wx', mode: 0o600 })
console.log(JSON.stringify(result))

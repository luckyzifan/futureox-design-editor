import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BASELINE_FILE,
  DEFAULT_LINE_BUDGET,
  checkRatchets,
  kernelErrorCodes,
  lowerBaseline,
  measureRatchets,
  ratchets,
  readBaseline,
  testOnlyFiles,
} from './check-ratchets.mjs'
import { matchDelimited, rustModuleDeclarations, scanSource, stripRustTestModules } from './lib/source-scan.mjs'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLIENT = 'frontend/design-client/src/'
const CRATE = 'design-studio/crates/demo/'
const ERROR_CODES = `${CLIENT}kernel/error-codes.ts`
const CODES_SOURCE = "export const KERNEL_ERROR_CODES = Object.freeze({\n  PREVIEW_CANCELLED: 'PREVIEW_CANCELLED',\n} as const)\n"

async function createTempRepo(t, files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'futureox-ratchets-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFiles(dir, files)
  return dir
}

async function writeFiles(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, content, 'utf8')
  }
}

// The same bootstrap a maintainer runs once when a ratchet is introduced.
async function adoptBaseline(dir) {
  const { counts, fileLines } = measureRatchets(dir)
  const over = Object.entries(fileLines).filter(([, lines]) => lines > DEFAULT_LINE_BUDGET)
  return { lineBudget: DEFAULT_LINE_BUDGET, fileLines: Object.fromEntries(over), counts }
}

function counted(id, source) {
  const def = ratchets(['PREVIEW_CANCELLED']).find(candidate => candidate.id === id)
  return def.count(scanSource(source, def.lang), source)
}

const lines = count => `${Array.from({ length: count }, () => 'export const value = 1').join('\n')}\n`

test('scanSource keeps offsets and newlines and blanks only comments and literals', () => {
  const source = [
    "const url = 'http://x/*not a comment*/' // don't strip this",
    "const re = /['\"/]{2}/g /* block */; let a = 1 /* outer /* inner */ still block */",
    'const t = `hi ${name /* c */} ${`in ${x}`} bye`',
    'const s = "a // b"',
  ].join('\n')
  const { noComments, noLiterals } = scanSource(source, 'ts')
  for (const view of [noComments, noLiterals]) {
    assert.equal(view.length, source.length)
    assert.deepEqual([...view].map((c, i) => (c === '\n' ? i : -1)).filter(i => i >= 0), [...source].map((c, i) => (c === '\n' ? i : -1)).filter(i => i >= 0))
    assert.doesNotMatch(view, /don't strip|block|outer|inner|still block/)
  }
  assert.match(noComments, /http:\/\/x\/\*not a comment\*\//)
  assert.ok(noComments.includes("/['\"/]{2}/g"))
  assert.ok(noComments.includes('a // b'))
  assert.doesNotMatch(noLiterals, /not a comment|http|\/\/ b/)
  // The regex literal, with its delimiters, and the template text are gone;
  // the code around and inside them is still there. Opening backticks stay,
  // closing ones go, the same as the other delimiters.
  assert.match(noLiterals, /const re = +;/)
  assert.match(noLiterals, /; let a = 1\s+\n/)
  assert.match(noLiterals, /\$\{name\s+\} \$\{\x60\s+\$\{x\} \}\s+\n/)
})

test('scanSource tells Rust lifetimes, chars, raw, and byte strings apart', () => {
  const source = [
    'const note = r#"raw " quoted"#; // trailing',
    "let data = b\"bytes\"; let brace = '{'; let unit = b'x';",
    "/* a /* nested */ b */ fn f<'a>(x: &'a str) {} let r = r\"raw\";",
    'let text = "/* not */ // nor";',
  ].join('\n')
  const { noComments, noLiterals } = scanSource(source, 'rust')
  assert.equal(noComments.length, source.length)
  assert.equal(noLiterals.length, source.length)
  assert.ok(noComments.includes('"/* not */ // nor"'))
  assert.doesNotMatch(noComments, /nested|trailing/)
  assert.match(noLiterals, /fn f<'a>\(x: &'a str\) \{\}/)
  assert.equal(noLiterals.split('{').length - 1, 1, 'the char literal brace must not count as a brace')
  assert.doesNotMatch(noLiterals, /raw |"quoted|bytes|\{'|b'x'|not \*|nor/)
})

test('matchDelimited finds the matching closer or gives up', () => {
  assert.equal(matchDelimited('a{b{c}d}e', 1), 7)
  assert.equal(matchDelimited('a{b', 1), -1)
  assert.equal(matchDelimited('[a[b]c]', 0, '[', ']'), 6)
})

test('stripRustTestModules removes inline test modules and nothing else', () => {
  const source = [
    'use super::*;',
    '#[cfg(test)]',
    'mod tests { use super::*; fn helper() {} }',
    'pub fn work() {}',
    '#[cfg(all(test, feature = "hardware-tests"))]',
    '#[allow(clippy::too_many_arguments)]',
    'pub(crate) mod hardware { use super::*; }',
    '#[cfg(test)]',
    'mod out_of_line;',
    '#[cfg(test)]',
    'fn only_test() { use super::x; }',
  ].join('\n')
  const kept = stripRustTestModules(source)
  assert.ok(kept.startsWith('use super::*;'))
  assert.match(kept, /pub fn work\(\) \{\}/)
  assert.match(kept, /#\[cfg\(test\)\]\s*mod out_of_line;/)
  assert.match(kept, /#\[cfg\(test\)\]\s*fn only_test\(\) \{ use super::x; \}/)
  assert.doesNotMatch(kept, /mod tests|mod hardware|helper/)
})

test('rustModuleDeclarations follows the Rust module resolution rules', () => {
  const known = new Set([
    `${CRATE}src/plain.rs`,
    `${CRATE}src/renamed.rs`,
    `${CRATE}src/checks/one.rs`,
    `${CRATE}src/optional.rs`,
    `${CRATE}src/gated.rs`,
    `${CRATE}src/inline/deep/two.rs`,
    `${CRATE}src/inline/three/mod.rs`,
    `${CRATE}src/hidden/helper.rs`,
    `${CRATE}src/plain/child.rs`,
    `${CRATE}src/sibling.rs`,
    `${CRATE}src/modlike/m.rs`,
    `${CRATE}src/after.rs`,
  ])
  const lib = [
    'mod plain;',
    '#[cfg(test)] use std::io; mod after;',
    '#[path = "renamed.rs"]',
    'mod named;',
    '#[cfg(test)]',
    '#[path = "checks/one.rs"]',
    'mod one;',
    '#[cfg(any(test, feature = "probe"))]',
    'mod optional;',
    '#[cfg(all(test, feature = "hardware-tests"))]',
    'mod gated;',
    'mod missing;',
    '#[cfg(test)]',
    'pub(crate) mod inline { #[path = "deep/two.rs"] mod two; mod three; }',
    '#[cfg(test)] mod hidden { mod helper; }',
    'const NOTE: &str = "mod fake;";',
    '// mod commented;',
    '',
  ].join('\n')
  const declared = rustModuleDeclarations(`${CRATE}src/lib.rs`, lib, known)
  assert.deepEqual(
    Object.fromEntries(declared.map(d => [d.target.replace(CRATE, ''), d.cfgTest])),
    {
      'src/plain.rs': false,
      'src/after.rs': false,
      'src/renamed.rs': false,
      'src/checks/one.rs': true,
      'src/optional.rs': false,
      'src/gated.rs': true,
      'src/inline/deep/two.rs': true,
      'src/inline/three/mod.rs': true,
      'src/hidden/helper.rs': true,
    },
  )
  const plain = rustModuleDeclarations(`${CRATE}src/plain.rs`, 'mod child;\n#[path = "sibling.rs"] mod sib;\n', known)
  assert.deepEqual(
    plain.map(d => [d.target.replace(CRATE, ''), d.cfgTest]),
    [
      ['src/plain/child.rs', false],
      ['src/sibling.rs', false],
    ],
  )
  const modRs = rustModuleDeclarations(`${CRATE}src/modlike/mod.rs`, 'mod m;', known)
  assert.deepEqual(modRs.map(d => d.target.replace(CRATE, '')), ['src/modlike/m.rs'])
})

test('testOnlyFiles recognises test-mounted Rust files and test helpers that import the runner', async t => {
  const files = {
    [`${CRATE}src/lib.rs`]: 'mod prod;\nmod shared_parent;\n#[cfg(test)]\n#[path = "checks/hidden.rs"]\nmod hidden;\n',
    [`${CRATE}src/prod.rs`]: '#[path = "shared_parent/again.rs"]\nmod from_prod;\npub fn a() {}\n',
    [`${CRATE}src/shared_parent.rs`]: '#[cfg(test)]\nmod again;\n',
    [`${CRATE}src/shared_parent/again.rs`]: 'pub fn again() {}\n',
    [`${CRATE}src/checks/hidden.rs`]: 'mod helper;\n',
    [`${CRATE}src/checks/hidden/helper.rs`]: 'pub fn helper() {}\n',
    [`${CRATE}src/via_tests.rs`]: 'pub fn via_tests() {}\n',
    [`${CRATE}tests/integration.rs`]: '#[path = "../src/via_tests.rs"]\nmod t;\n',
    'design-studio/crates/orphan-crate/src/orphan.rs': 'mod x;\n',
    'design-studio/crates/orphan-crate/src/orphan/x.rs': 'pub fn x() {}\n',
    [`${CLIENT}helper.ts`]: "import { vi } from 'vitest'\nexport const dom = () => new JSDOM('')\n",
    [`${CLIENT}real.ts`]: "export const x = 1\n// import { vi } from 'vitest' only in this comment\nexport const note = 'vitest'\n",
    [`${CLIENT}real.test.ts`]: "import { it } from 'vitest'\nit('works', () => {})\n",
  }
  const dir = await createTempRepo(t, files)
  const testOnly = testOnlyFiles(Object.keys(files), rel => readFileSync(path.join(dir, rel), 'utf8'))
  assert.ok(testOnly.has(`${CRATE}src/checks/hidden.rs`), 'mounted under cfg(test)')
  assert.ok(testOnly.has(`${CRATE}src/checks/hidden/helper.rs`), 'declared by a test-mounted file without its own cfg')
  assert.ok(testOnly.has(`${CRATE}src/via_tests.rs`), 'mounted from a test target')
  assert.ok(testOnly.has(`${CLIENT}helper.ts`), 'helper that imports vitest')
  assert.ok(!testOnly.has(`${CRATE}src/shared_parent/again.rs`), 'a production mount wins over a test mount')
  assert.ok(!testOnly.has('design-studio/crates/orphan-crate/src/orphan/x.rs'), 'an unresolved mount chain is shipped code')
  assert.ok(!testOnly.has(`${CLIENT}real.ts`), 'vitest in a comment or a string is not an import')
})

test('counters count the debt and skip the acceptable forms', () => {
  assert.equal(
    counted('client-non-null-assertion', ["const a = ref!.value", 'const b = getItem()!', 'const c = first! + second', 'if (![a, b].includes(c) || !flag || a !== b) return', "const s = 'no!'", '// comment with x!.y', 'const d = value!'].join('\n')),
    4,
  )
  assert.equal(
    counted('client-empty-catch', ['try { a() } catch {}', 'try { a() } catch (e) { /* only a comment */ }', 'p.catch(() => {})', 'p.catch(err => { report(err) })', 'try { a() } catch (e) { throw e }', "const s = 'catch {}'"].join('\n')),
    3,
  )
  assert.equal(counted('client-quoted-kernel-error-code', ["if (code === 'PREVIEW_CANCELLED') retry()", 'const other = "PREVIEW_CANCELLED"', "// 'PREVIEW_CANCELLED' in a comment"].join('\n')), 2)
  assert.equal(counted('client-notify-without-status', ["editor.notify('Saved')", "editor.notify(text, { key: 'save.done' })", 'editor.notify(text, status)', "// editor.notify('old')"].join('\n')), 2)
  assert.equal(counted('client-inline-locale-branch', ["locale === 'en' ? 'Yes' : '是'", 'locale === other ? a : b', "// locale === 'en' ? 'x' : 'y'"].join('\n')), 1)
  assert.equal(
    counted('kernel-use-super-glob', ['use super::*;', 'pub(crate) use super::*;', '// use super::*;'].join('\n')),
    2,
  )
})

test('Rust ratchets skip the inline test modules of shipped files', async t => {
  const KERNEL_CRATE = 'design-studio/crates/design-kernel/'
  const dir = await createTempRepo(t, {
    [ERROR_CODES]: CODES_SOURCE,
    [`${KERNEL_CRATE}src/lib.rs`]: [
      'pub fn work() -> Result<(), String> {',
      '    #[cfg(test)]',
      '    mod tests {',
      '        use super::*;',
      '        #[allow(clippy::too_many_arguments)]',
      '        fn helper() { assert_eq!(work().unwrap_err(), "PREVIEW_CANCELLED"); }',
      '    }',
      '    Err("PREVIEW_CANCELLED".into())',
      '}',
      '',
    ].join('\n'),
    // An example is compiled for development only, so it is not shipped debt.
    [`${KERNEL_CRATE}examples/probe.rs`]: '#[allow(clippy::too_many_arguments)]\nconst CODE: &str = "PREVIEW_CANCELLED";\nfn main() {}\n',
  })
  const { counts } = measureRatchets(dir)
  assert.equal(counts['rust-quoted-kernel-error-code'], 1, 'the shipped literal counts; the one in the test module does not')
  assert.equal(counts['rust-allow-too-many-arguments'], 0)
  assert.equal(counts['kernel-use-super-glob'], 0)
})

test('ratchets leave the definition files and the engine out of their own counts', () => {
  const defs = ratchets(['PREVIEW_CANCELLED'])
  const def = id => defs.find(candidate => candidate.id === id)
  assert.equal(def('client-quoted-kernel-error-code').select(ERROR_CODES), false)
  assert.equal(def('client-quoted-kernel-error-code').select(`${CLIENT}kernel/worker.ts`), true)
  assert.equal(def('client-notify-without-status').select(`${CLIENT}engine.ts`), false)
  assert.equal(def('test-vi-stub-global').select(`${CLIENT}helper.ts`), false)
  assert.equal(def('test-vi-stub-global').select(`${CLIENT}a.test.ts`), true)
  assert.equal(def('rust-quoted-kernel-error-code').select('design-studio/crates/design-foundation/src/error_codes.rs'), false)
  assert.equal(def('rust-quoted-kernel-error-code').select(`${CRATE}src/lib.rs`), true)
  assert.equal(def('rust-quoted-kernel-error-code').select(`${CRATE}examples/probe.rs`), false)
})

test('lowerBaseline only ever records less debt', () => {
  const baseline = { lineBudget: 3000, fileLines: { 'a/big.ts': 4000, 'b/big.rs': 3500 }, counts: { x: 10, y: 5, z: 1 } }
  const measured = { counts: { x: 12, y: 3, z: 1, fresh: 4 }, fileLines: { 'a/big.ts': 4100, 'b/big.rs': 3000, 'c/new.ts': 5000 } }
  assert.deepEqual(lowerBaseline(baseline, measured), { lineBudget: 3000, fileLines: { 'a/big.ts': 4000 }, counts: { x: 10, y: 3, z: 1, fresh: 0 } })
})

test('a count that rose fails the check and names the rule and the file', async t => {
  const dir = await createTempRepo(t, {
    [ERROR_CODES]: CODES_SOURCE,
    [`${CLIENT}a.ts`]: 'export const a = 1\n',
  })
  const baseline = await adoptBaseline(dir)
  assert.equal(checkRatchets(dir, { baseline }).ok, true)
  await writeFile(path.join(dir, `${CLIENT}a.ts`), "export const a = 1\nexport const code = 'PREVIEW_CANCELLED'\n")
  const rose = checkRatchets(dir, { baseline })
  assert.equal(rose.ok, false)
  assert.deepEqual(rose.violations.map(v => [v.rule, v.id, v.file]), [['ratchet', 'client-quoted-kernel-error-code', `${CLIENT}a.ts`]])
  assert.match(rose.violations[0].message, /rose from 0 to 1\. Kernel error code written as a quoted literal/)
  // Negative control: the same words in a comment are not a quoted code.
  await writeFile(path.join(dir, `${CLIENT}a.ts`), "export const a = 1\n// 'PREVIEW_CANCELLED' is documented here\n")
  assert.equal(checkRatchets(dir, { baseline }).ok, true)
})

test('a count that fell passes, is reported, and can be locked in', async t => {
  const dir = await createTempRepo(t, {
    [ERROR_CODES]: CODES_SOURCE,
    [`${CLIENT}a.ts`]: "export const a = 'PREVIEW_CANCELLED'\nexport const b = 'PREVIEW_CANCELLED'\n",
  })
  const baseline = await adoptBaseline(dir)
  assert.equal(baseline.counts['client-quoted-kernel-error-code'], 2)
  await writeFile(path.join(dir, `${CLIENT}a.ts`), "export const a = 'PREVIEW_CANCELLED'\n")
  const fell = checkRatchets(dir, { baseline })
  assert.equal(fell.ok, true)
  assert.deepEqual(fell.fell, ['client-quoted-kernel-error-code'])
  assert.equal(lowerBaseline(baseline, measureRatchets(dir)).counts['client-quoted-kernel-error-code'], 1)
})

test('a new file may not cross the line budget and a listed file may not grow', async t => {
  const dir = await createTempRepo(t, {
    [`${CLIENT}big.ts`]: lines(4000),
    [`${CLIENT}exact.ts`]: lines(DEFAULT_LINE_BUDGET),
  })
  const baseline = await adoptBaseline(dir)
  assert.deepEqual(Object.keys(baseline.fileLines), [`${CLIENT}big.ts`])
  assert.equal(checkRatchets(dir, { baseline }).ok, true)
  const grew = path.join(dir, `${CLIENT}big.ts`)
  await writeFile(grew, lines(4001))
  const violation = checkRatchets(dir, { baseline })
  assert.equal(violation.ok, false)
  assert.deepEqual(violation.violations.map(v => [v.rule, v.file]), [['file-line-budget', `${CLIENT}big.ts`]])
  assert.match(violation.violations[0].message, /4001 lines exceed the limit of 4000/)
  await writeFile(grew, lines(3999))
  assert.equal(checkRatchets(dir, { baseline }).ok, true)
  await writeFile(path.join(dir, `${CLIENT}fresh.ts`), lines(DEFAULT_LINE_BUDGET + 1))
  const fresh = checkRatchets(dir, { baseline })
  assert.equal(fresh.ok, false)
  assert.deepEqual(fresh.violations.map(v => [v.rule, v.file]), [['file-line-budget', `${CLIENT}fresh.ts`]])
  assert.match(fresh.violations[0].message, new RegExp(`exceed the limit of ${DEFAULT_LINE_BUDGET}`))
  // A new oversized file is never adopted, even by --lower-baseline.
  assert.deepEqual(Object.keys(lowerBaseline(baseline, measureRatchets(dir)).fileLines), [`${CLIENT}big.ts`])
})

test('test code is left out of the line budget and the shipped-code ratchets', async t => {
  const dir = await createTempRepo(t, {
    [`${CLIENT}long.test.ts`]: lines(5000),
    [`${CLIENT}setup.ts`]: `${lines(4000)}import { vi } from 'vitest'\n`,
    [`${CRATE}src/lib.rs`]: 'mod prod;\n#[cfg(test)]\n#[path = "checks.rs"]\nmod checks;\n',
    [`${CRATE}src/prod.rs`]: 'pub fn a() {}\n',
    [`${CRATE}src/checks.rs`]: '#![allow(clippy::too_many_arguments)]\n',
    [`${CRATE}src/large.rs`]: `${lines(4000)}#[allow(clippy::too_many_arguments)]\npub fn b() {}\n`,
  })
  // large.rs is not mounted anywhere, so it counts as shipped code.
  const baseline = await adoptBaseline(dir)
  assert.deepEqual(Object.keys(baseline.fileLines), [`${CRATE}src/large.rs`])
  assert.equal(baseline.counts['rust-allow-too-many-arguments'], 1)
  assert.equal(checkRatchets(dir, { baseline }).ok, true)
})

test('an untracked file is measured until it is ignored', async t => {
  const dir = await createTempRepo(t, { [ERROR_CODES]: CODES_SOURCE })
  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=ratchets', '-c', 'user.email=ratchets@example.invalid', 'commit', '-q', '-m', 'fixture')
  const count = () => measureRatchets(dir).counts['client-quoted-kernel-error-code']
  const committed = count()
  await writeFile(path.join(dir, `${CLIENT}fresh.ts`), "export const code = 'PREVIEW_CANCELLED'\n")
  assert.equal(count(), committed + 1, 'a new file counts before it is committed')
  await writeFile(path.join(dir, '.gitignore'), `${CLIENT}fresh.ts\n`)
  assert.equal(count(), committed, 'an ignored file is not measured')
})

test('the CLI reports, fails closed, and lowers the baseline only', async t => {
  const dir = await createTempRepo(t, {
    [ERROR_CODES]: CODES_SOURCE,
    [`${CLIENT}a.ts`]: "export const a = 'PREVIEW_CANCELLED'\n",
  })
  await mkdir(path.join(dir, 'scripts', 'lib'), { recursive: true })
  // The checker and every module under scripts/lib that it imports.
  for (const part of ['check-ratchets.mjs', 'lib/source-scan.mjs', 'lib/invoked.mjs']) {
    await copyFile(path.join(REPO_ROOT, 'scripts', part), path.join(dir, 'scripts', part))
  }
  const ids = ratchets(['PREVIEW_CANCELLED']).map(def => def.id)
  await writeFiles(dir, {
    [BASELINE_FILE]: JSON.stringify({ lineBudget: DEFAULT_LINE_BUDGET, fileLines: {}, counts: { ...Object.fromEntries(ids.map(id => [id, 0])), 'client-quoted-kernel-error-code': 2 } }),
  })
  const run = (...args) => spawnSync(process.execPath, [path.join(dir, 'scripts/check-ratchets.mjs'), ...args], { encoding: 'utf8' })
  const fell = run('--json')
  assert.equal(fell.status, 0, fell.stderr)
  assert.deepEqual(JSON.parse(fell.stdout).fell, ['client-quoted-kernel-error-code'])
  const lowered = run('--lower-baseline')
  assert.equal(lowered.status, 0, lowered.stderr)
  const written = JSON.parse(await readFile(path.join(dir, BASELINE_FILE), 'utf8'))
  assert.equal(written.counts['client-quoted-kernel-error-code'], 1)
  assert.deepEqual(Object.entries(written.counts).filter(([, count]) => count !== 0), [['client-quoted-kernel-error-code', 1]])
  await writeFile(path.join(dir, `${CLIENT}a.ts`), "export const a = 'PREVIEW_CANCELLED'\nexport const b = 'PREVIEW_CANCELLED'\n")
  const rose = run('--json')
  assert.equal(rose.status, 1)
  assert.match(JSON.parse(rose.stdout).violations[0].message, /rose from 1 to 2\./)
  // Negative control: an absolute path through a symlinked directory must
  // still run the check instead of exiting silently with a pass.
  const link = `${dir}-link`
  await symlink(dir, link, 'junction')
  t.after(() => rm(link, { recursive: true, force: true }))
  const viaLink = spawnSync(process.execPath, [path.join(link, 'scripts/check-ratchets.mjs'), '--json'], { encoding: 'utf8' })
  assert.equal(viaLink.status, 1, viaLink.stderr)
  assert.match(viaLink.stdout, /rose from 1 to 2\./)
})

test('the committed baseline covers every ratchet and the repository passes', () => {
  const baseline = readBaseline(REPO_ROOT)
  const defs = ratchets(kernelErrorCodes(REPO_ROOT))
  assert.deepEqual(Object.keys(baseline.counts), defs.map(def => def.id))
  assert.ok(Object.values(baseline.fileLines).every(lines => lines > baseline.lineBudget))
  const result = checkRatchets(REPO_ROOT)
  assert.deepEqual(result.violations, [])
  assert.equal(result.ok, true)
})

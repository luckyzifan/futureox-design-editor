#!/usr/bin/env node
// Ratchet checks. scripts/ratchet-baseline.json records how much of each kind
// of debt the tree carries. A recorded count may fall but must never rise, and
// no shipped source file may cross the line budget or grow past its recorded
// size. The working tree as git sees it is measured, untracked files included
// until they are ignored, and test code is left out: what sits
// under tests/ or carries a test name, a client helper that imports the test
// runner, a Rust file that the module tree mounts only under cfg(test), and
// the inline `#[cfg(test)] mod … { … }` blocks of any other Rust file. Examples
// and benches are left out as well: they are compiled for development only.
//
//   node scripts/check-ratchets.mjs                    check against the baseline
//   node scripts/check-ratchets.mjs --json             machine-readable result
//   node scripts/check-ratchets.mjs --lower-baseline   lock in counts that fell
//
// The baseline is lowered, never raised: a count that rose is a violation,
// and a new ratchet starts from zero until its baseline entry is added by hand.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { matchDelimited, rustModuleDeclarations, scanSource, stripRustTestModules } from './lib/source-scan.mjs'

export const BASELINE_FILE = 'scripts/ratchet-baseline.json'
export const DEFAULT_LINE_BUDGET = 3000

const CLIENT = 'frontend/design-client/src/'
const HOST = 'frontend/design-desktop/'
const CRATES = 'design-studio/crates/'
const KERNEL = `${CRATES}design-kernel/src/`
const TS_ERROR_CODES = `${CLIENT}kernel/error-codes.ts`
const RUST_ERROR_CODES = `${CRATES}design-foundation/src/error_codes.rs`
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'target', 'release', 'vendor', 'public', 'third-party-notices', 'licenses', 'generated'])

const isTestName = rel =>
  /\.test\.|\.spec\.|\.bench\./.test(rel) ||
  /(^|\/)(tests?|__tests__|test-support|testing)\//.test(rel) ||
  /(^|\/)[^/]*_tests?\.rs$/.test(rel) ||
  /(^|\/)tests?\.rs$/.test(rel)
const CLIENT_FILE = rel => rel.startsWith(CLIENT) && /\.(ts|tsx)$/.test(rel) && !rel.endsWith('.d.ts')
const CLIENT_TEST = rel => rel.startsWith(CLIENT) && /\.test\.(ts|tsx|mjs)$/.test(rel)
const HOST_FILE = rel => rel.startsWith(HOST) && /\.(mjs|cjs)$/.test(rel)
const RUST_FILE = rel => rel.startsWith(CRATES) && rel.endsWith('.rs')
const RUST_PRODUCTION_ROOT = /\/src\/(?:lib|main)\.rs$|\/src\/bin\/(?:[^/]+\/)*[^/]+\.rs$|\/[^/]+\/build\.rs$/

function reachable(seeds, targetsOf) {
  const seen = new Set()
  const queue = [...seeds]
  while (queue.length > 0) {
    const rel = queue.pop()
    if (seen.has(rel)) continue
    seen.add(rel)
    for (const target of targetsOf(rel)) queue.push(target)
  }
  return seen
}

// `import … from 'vitest'`, `await import('vitest')` and `import 'vitest'`.
const TEST_RUNNER_IMPORT = /\bfrom\s*['"]vitest(?:\/[^'"]*)?['"]|\bimport\s*\(\s*['"]vitest(?:\/[^'"]*)?['"]|^\s*import\s+['"]vitest(?:\/[^'"]*)?['"]/m

// Test code is not only what carries a test name. A client helper that
// imports the test runner is test code, and so is a Rust file that the module
// tree mounts only under cfg(test), such as
// `#[cfg(test)] #[path = "renderer_tests/memory.rs"] mod …;`. A Rust file
// whose mounts cannot be resolved counts as shipped code.
export function testOnlyFiles(files, textOf) {
  const out = new Set()
  const rust = files.filter(RUST_FILE)
  const known = new Set(rust)
  const declarations = new Map()
  // Only a file that spells `mod name;` can declare an out-of-line module.
  for (const rel of rust) {
    if (/\bmod\s+\w+\s*;/.test(textOf(rel))) declarations.set(rel, rustModuleDeclarations(rel, textOf(rel), known))
  }
  const declared = rel => declarations.get(rel) ?? []
  const production = reachable(
    rust.filter(rel => RUST_PRODUCTION_ROOT.test(rel)),
    rel => declared(rel).filter(d => !d.cfgTest).map(d => d.target),
  )
  const testSeeds = rust.filter(rel => /(^|\/)tests\//.test(rel))
  for (const rel of production) for (const d of declared(rel)) if (d.cfgTest) testSeeds.push(d.target)
  for (const rel of reachable(testSeeds, rel => declared(rel).map(d => d.target))) {
    if (!production.has(rel)) out.add(rel)
  }
  for (const rel of files) {
    if (isTestName(rel) || !CLIENT_FILE(rel) || !textOf(rel).includes('vitest')) continue
    if (TEST_RUNNER_IMPORT.test(scanSource(textOf(rel), 'ts').noComments)) out.add(rel)
  }
  return out
}

// Examples and benches are compiled for development, not shipped.
const NOT_SHIPPED = /\/(examples|benches)\//

const sourcePredicates = testOnly => {
  const clientSource = rel => CLIENT_FILE(rel) && !isTestName(rel) && !testOnly.has(rel)
  const clientTest = rel => CLIENT_TEST(rel) || testOnly.has(rel)
  const hostSource = rel => HOST_FILE(rel) && !isTestName(rel)
  const rustSource = rel => RUST_FILE(rel) && !isTestName(rel) && !testOnly.has(rel) && !NOT_SHIPPED.test(rel)
  const kernelSource = rel => rel.startsWith(KERNEL) && rustSource(rel)
  const sizedSource = rel => (clientSource(rel) || hostSource(rel) || rustSource(rel)) && !NOT_SHIPPED.test(rel)
  return { clientSource, clientTest, hostSource, rustSource, kernelSource, sizedSource }
}

function walkFiles(root, relDir = '') {
  const start = path.join(root, relDir)
  if (!existsSync(start)) return []
  const out = []
  const stack = [start]
  while (stack.length > 0) {
    const dir = stack.pop()
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'))
    }
  }
  return out.sort()
}

// What git sees of the working tree, so a new file counts before it is
// committed: tracked files plus untracked ones that are not ignored. Without a
// repository, every file that is not a build or dependency output.
function listFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 })
    return out.split('\0').filter(Boolean).sort()
  } catch {
    return walkFiles(root)
  }
}

const countMatches = (text, regex) => {
  let total = 0
  for (let m = regex.exec(text); m; m = regex.exec(text)) total++
  return total
}

const countLines = text => text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
const INLINE_TEST_MODULE = /#\[cfg\(\s*(?:all\(\s*)?test\b/
const PARENT_GLOB = /^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+super::\*\s*;/gm

function emptyBlocks(masked, pattern, openAt) {
  let total = 0
  for (let m = pattern.exec(masked); m; m = pattern.exec(masked)) {
    const open = openAt(m)
    const close = matchDelimited(masked, open)
    if (close > 0 && masked.slice(open + 1, close).trim() === '') total++
  }
  return total
}

function notifyWithoutStatus(noLiterals) {
  let total = 0
  const call = /\beditor\.notify\(/g
  for (let m = call.exec(noLiterals); m; m = call.exec(noLiterals)) {
    const open = m.index + m[0].length - 1
    const close = matchDelimited(noLiterals, open, '(', ')')
    if (close < 0 || !/\bkey\s*:/.test(noLiterals.slice(open + 1, close))) total++
  }
  return total
}

export function kernelErrorCodes(repoRoot) {
  const full = path.join(repoRoot, TS_ERROR_CODES)
  if (!existsSync(full)) return []
  return [...readFileSync(full, 'utf8').matchAll(/^\s*([A-Z][A-Z0-9_]+):\s*'[A-Z0-9_]+'/gm)].map(m => m[1])
}

// Each ratchet counts one kind of debt. `needle` skips files whose raw text
// cannot contain the pattern. `count` receives the blanked view of a file and
// its text, and returns the file's contribution. `unit` says whether the
// baseline records occurrences or the number of files that carry any.
export function ratchets(codes, testOnly = new Set()) {
  const { clientSource, clientTest, hostSource, rustSource, kernelSource } = sourcePredicates(testOnly)
  const quotedCode = codes.length === 0 ? null : new RegExp(`(['"])(${codes.join('|')})\\1`, 'g')
  const codeNeedle = codes.length === 0 ? /^\x00/ : new RegExp(codes.join('|'))
  const localeBranch = noComments => countMatches(noComments, /\blocale\s*===\s*(['"`])(?:en|zh-CN)\1\s*\?/g)
  return [
    {
      id: 'client-inline-locale-branch',
      why: 'Interface text branches on the locale inline; add message tables instead.',
      unit: 'occurrences',
      select: clientSource,
      lang: 'ts',
      needle: /\blocale\s*===/,
      count: ({ noComments }) => localeBranch(noComments),
    },
    {
      id: 'host-inline-locale-branch',
      why: 'Host text branches on the locale inline; add message tables instead.',
      unit: 'occurrences',
      select: hostSource,
      lang: 'ts',
      needle: /\blocale\s*===/,
      count: ({ noComments }) => localeBranch(noComments),
    },
    {
      id: 'client-raw-kernel-binding-import',
      why: 'Runtime code imports the generated WASM bindings directly; go through a kernel entry module.',
      unit: 'files',
      select: clientSource,
      lang: 'ts',
      needle: 'generated/design-kernel/design_kernel',
      count: ({ noComments }) =>
        /(?:from|import)\s*\(?\s*['"][^'"]*generated\/design-kernel\/design_kernel[^'"]*['"]/.test(noComments) ? 1 : 0,
    },
    {
      id: 'client-notify-without-status',
      why: 'editor.notify passes only a raw string, so the notice cannot be localized; pass a status key.',
      unit: 'occurrences',
      select: rel => clientSource(rel) && rel !== `${CLIENT}engine.ts`,
      lang: 'ts',
      needle: 'editor.notify(',
      count: ({ noLiterals }) => notifyWithoutStatus(noLiterals),
    },
    {
      id: 'client-non-null-assertion',
      why: 'Non-null assertion; handle the missing value or narrow the type.',
      unit: 'occurrences',
      select: clientSource,
      lang: 'ts',
      needle: '!',
      count: ({ noLiterals }) => countMatches(noLiterals, /(?<=[\w$)\]])!(?![=<])/g),
    },
    {
      id: 'client-empty-catch',
      why: 'Empty catch block swallows the failure; handle or report it.',
      unit: 'occurrences',
      select: clientSource,
      lang: 'ts',
      needle: 'catch',
      count: ({ noLiterals }) =>
        emptyBlocks(noLiterals, /\bcatch\s*(?:\([^)]*\))?\s*\{/g, m => m.index + m[0].length - 1) +
        emptyBlocks(noLiterals, /\.catch\(\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{/g, m => m.index + m[0].length - 1),
    },
    {
      id: 'client-quoted-kernel-error-code',
      why: 'Kernel error code written as a quoted literal; use KERNEL_ERROR_CODES.',
      unit: 'occurrences',
      select: rel => clientSource(rel) && rel !== TS_ERROR_CODES,
      lang: 'ts',
      needle: codeNeedle,
      count: ({ noComments }) => (quotedCode ? countMatches(noComments, quotedCode) : 0),
    },
    {
      id: 'test-vi-stub-global',
      why: 'Test installs DOM globals by hand; use the shared test DOM harness.',
      unit: 'occurrences',
      select: clientTest,
      lang: 'ts',
      needle: 'stubGlobal(',
      count: ({ noComments }) => countMatches(noComments, /\bvi\.stubGlobal\(/g),
    },
    {
      id: 'test-jsdom-construction',
      why: 'Test builds its own JSDOM instance; use the shared test DOM harness.',
      unit: 'files',
      select: clientTest,
      lang: 'ts',
      needle: 'JSDOM(',
      count: ({ noComments }) => (/new\s+JSDOM\(/.test(noComments) ? 1 : 0),
    },
    {
      id: 'test-jsdom-type-suppression',
      why: 'jsdom import suppressed file by file; type the module once.',
      unit: 'occurrences',
      select: clientTest,
      lang: 'ts',
      needle: '@ts-expect-error',
      count: (_, text) => countMatches(text, /@ts-expect-error\s+jsdom/g),
    },
    {
      id: 'kernel-use-super-glob',
      why: 'Glob import from the parent module hides what a file depends on; name the imports.',
      unit: 'occurrences',
      select: kernelSource,
      lang: 'rust',
      needle: 'use super::*',
      count: ({ noLiterals }) => countMatches(noLiterals, PARENT_GLOB),
    },
    {
      id: 'rust-allow-too-many-arguments',
      why: 'Function takes more arguments than the lint allows; pass a parameter struct.',
      unit: 'occurrences',
      select: rustSource,
      lang: 'rust',
      needle: 'too_many_arguments',
      count: ({ noComments }) => countMatches(noComments, /#!?\[allow\(clippy::too_many_arguments\)\]/g),
    },
    {
      id: 'rust-stringly-error',
      why: 'Error built from a prose string; carry a stable code and parameters.',
      unit: 'occurrences',
      select: rustSource,
      lang: 'rust',
      needle: 'Error::',
      count: ({ noComments }) => countMatches(noComments, /\bError::(?:Unsupported|Invalid|Malformed|Limit|NotAFig)\(/g),
    },
    {
      id: 'rust-quoted-kernel-error-code',
      why: 'Kernel error code written as a quoted literal; use the error_codes constants.',
      unit: 'occurrences',
      select: rel => rustSource(rel) && rel !== RUST_ERROR_CODES,
      lang: 'rust',
      needle: codeNeedle,
      count: ({ noComments }) => (quotedCode ? countMatches(noComments, quotedCode) : 0),
    },
    {
      id: 'rust-sketch-binding-key-literal',
      why: 'Sketch binding key written as a quoted literal; name it once.',
      unit: 'occurrences',
      select: rustSource,
      lang: 'rust',
      needle: '"sketch',
      count: ({ noComments }) => countMatches(noComments, /"sketch[A-Z]\w*"/g),
    },
  ]
}

export function readBaseline(repoRoot) {
  const full = path.join(repoRoot, BASELINE_FILE)
  if (!existsSync(full)) return { lineBudget: DEFAULT_LINE_BUDGET, fileLines: {}, counts: {} }
  const parsed = JSON.parse(readFileSync(full, 'utf8'))
  return {
    lineBudget: parsed.lineBudget ?? DEFAULT_LINE_BUDGET,
    fileLines: parsed.fileLines ?? {},
    counts: parsed.counts ?? {},
  }
}

export function measureRatchets(repoRoot) {
  const root = path.resolve(repoRoot)
  const files = listFiles(root)
  const texts = new Map()
  const textOf = rel => {
    if (!texts.has(rel)) texts.set(rel, readFileSync(path.join(root, rel), 'utf8'))
    return texts.get(rel)
  }
  const testOnly = testOnlyFiles(files, textOf)
  const defs = ratchets(kernelErrorCodes(root), testOnly)
  const { sizedSource } = sourcePredicates(testOnly)
  const perFile = new Map(defs.map(def => [def.id, []]))
  const fileLines = {}
  for (const rel of files) {
    const sized = sizedSource(rel)
    const needed = defs.filter(def => def.select(rel))
    if (!sized && needed.length === 0) continue
    const text = textOf(rel)
    if (sized) fileLines[rel] = countLines(text)
    const views = {}
    const shipped = {}
    for (const def of needed) {
      const possible = def.needle === undefined || (typeof def.needle === 'string' ? text.includes(def.needle) : def.needle.test(text))
      if (!possible) continue
      views[def.lang] ??= scanSource(text, def.lang)
      // The inline `#[cfg(test)] mod … { … }` blocks of a Rust file are test code.
      let view = views[def.lang]
      if (def.lang === 'rust' && INLINE_TEST_MODULE.test(text)) {
        view = shipped.rust ??= scanSource(stripRustTestModules(text, views.rust.noLiterals), 'rust')
      }
      const contribution = def.count(view, text)
      if (contribution > 0) perFile.get(def.id).push([rel, contribution])
    }
  }
  const counts = {}
  const top = {}
  for (const def of defs) {
    const rows = perFile.get(def.id).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    counts[def.id] = def.unit === 'files' ? rows.length : rows.reduce((sum, [, c]) => sum + c, 0)
    top[def.id] = rows.slice(0, 5)
  }
  return { defs, counts, top, fileLines, testOnly }
}

const describe = (rows, unit) =>
  rows.length === 0 ? 'none' : unit === 'files' ? rows.map(([rel]) => rel).join(', ') : rows.map(([rel, c]) => `${rel} (${c})`).join(', ')

// Compares one measurement with the recorded baseline.
export function evaluateRatchets(recorded, measured) {
  const violations = []
  const rows = []
  for (const def of measured.defs) {
    const before = recorded.counts[def.id] ?? 0
    const now = measured.counts[def.id]
    const status = now > before ? 'rose' : now < before ? 'fell' : 'held'
    rows.push({ id: def.id, unit: def.unit, before, now, status, top: measured.top[def.id] })
    if (status === 'rose') {
      violations.push({
        rule: 'ratchet',
        id: def.id,
        file: measured.top[def.id][0]?.[0] ?? '',
        message: `${def.unit} rose from ${before} to ${now}. ${def.why} Largest: ${describe(measured.top[def.id], def.unit)}`,
      })
    }
  }
  const budget = recorded.lineBudget
  for (const [rel, lines] of Object.entries(measured.fileLines)) {
    const limit = recorded.fileLines[rel] ?? budget
    if (lines > limit) {
      violations.push({
        rule: 'file-line-budget',
        id: 'file-line-budget',
        file: rel,
        message: `${lines} lines exceed the limit of ${limit}; split the file or shrink it`,
      })
    }
  }
  return { ok: violations.length === 0, violations, rows, fell: rows.filter(r => r.status === 'fell').map(r => r.id) }
}

export function checkRatchets(repoRoot, { baseline } = {}) {
  return evaluateRatchets(baseline ?? readBaseline(repoRoot), measureRatchets(repoRoot))
}

// Returns a baseline that only ever records less debt than `baseline` does.
// A new oversized file is never adopted; adopting one is a deliberate edit.
export function lowerBaseline(baseline, measured) {
  const next = { lineBudget: baseline.lineBudget, fileLines: {}, counts: {} }
  for (const [id, now] of Object.entries(measured.counts)) next.counts[id] = Math.min(baseline.counts[id] ?? 0, now)
  for (const [rel, before] of Object.entries(baseline.fileLines).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const now = measured.fileLines[rel]
    if (now !== undefined && now > next.lineBudget) next.fileLines[rel] = Math.min(before, now)
  }
  return next
}

// `process.argv[1]` keeps the spelling the caller used while the module URL is
// the real path, so an absolute path through a symlinked directory must not
// make the script fall through as if it were only imported.
const realPath = file => {
  try {
    return realpathSync(file)
  } catch {
    return ''
  }
}

if (process.argv[1] && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url))) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const recorded = readBaseline(repoRoot)
  const measured = measureRatchets(repoRoot)
  const lower = process.argv.includes('--lower-baseline')
  if (lower) {
    writeFileSync(path.join(repoRoot, BASELINE_FILE), `${JSON.stringify(lowerBaseline(recorded, measured), null, 2)}\n`)
    console.log(`Wrote ${BASELINE_FILE}`)
  }
  // After locking decreases in, report against the baseline that is now on disk.
  const result = evaluateRatchets(lower ? readBaseline(repoRoot) : recorded, measured)
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    const width = Math.max(...result.rows.map(r => r.id.length))
    for (const row of result.rows) {
      console.log(`${row.id.padEnd(width)}  ${String(row.before).padStart(7)}  ${String(row.now).padStart(7)}  ${row.status}`)
      if (row.status !== 'held') for (const [file, count] of row.top) console.log(`${''.padEnd(width)}            ${file}${row.unit === 'occurrences' ? ` (${count})` : ''}`)
    }
    for (const v of result.violations) console.error(`[${v.rule}] ${v.id}: ${v.message}`)
    if (result.fell.length > 0) console.log(`Fell: ${result.fell.join(', ')}. Run node scripts/check-ratchets.mjs --lower-baseline to lock in.`)
    console.log(result.ok ? `PASSED: ${result.rows.length} ratchets held or fell, file line budgets respected` : `FAILED: ${result.violations.length} ratchet violation(s)`)
  }
  process.exitCode = result.ok ? 0 : 1
}

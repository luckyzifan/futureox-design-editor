import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { electronAppDirectory, electronLaunchArgs, normalizeElectronAppPath } from '../scripts/lib/electron-app-path.mjs'

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const rawDirectoryUrl = new RegExp(String.raw`fileURLToPath\(\s*new URL\(\s*['"]\.\.\/?['"]\s*,\s*import\.meta\.url\s*\)\s*\)`)
const launchCall = new RegExp(String.raw`(?:_electron|electron)\s*\.\s*launch\b`)

function quoteWindowsArg(arg) {
  return `"${arg}"`
}

// CommandLineToArgvW: a trailing backslash before a quote escapes that quote.
function parseWindowsCommandLine(command) {
  const args = []
  let current = ''
  let quoted = false
  let i = 0
  while (i < command.length) {
    const ch = command[i]
    if (ch === '\\') {
      let slashes = 0
      while (i < command.length && command[i] === '\\') {
        slashes += 1
        i += 1
      }
      if (i < command.length && command[i] === '"') {
        current += '\\'.repeat(Math.floor(slashes / 2))
        if (slashes % 2 === 1) {
          current += '"'
          i += 1
        } else {
          quoted = !quoted
          i += 1
        }
        continue
      }
      current += '\\'.repeat(slashes)
      continue
    }
    if (ch === '"') {
      quoted = !quoted
      i += 1
      continue
    }
    if (!quoted && (ch === ' ' || ch === '\t')) {
      args.push(current)
      current = ''
      while (i < command.length && (command[i] === ' ' || command[i] === '\t')) i += 1
      continue
    }
    current += ch
    i += 1
  }
  args.push(current)
  return args
}

test('windows app paths lose a trailing separator before launch', () => {
  const raw = 'D:\\figma\\frontend\\design-desktop\\'
  const normalized = normalizeElectronAppPath(raw, path.win32)
  assert.equal(normalized, 'D:\\figma\\frontend\\design-desktop')
  assert.equal(normalizeElectronAppPath('D:/figma/frontend/design-desktop/', path.win32), normalized)
  assert.equal(normalizeElectronAppPath('D:\\figma\\frontend\\design-desktop\\\\', path.win32), normalized)
  assert.equal(normalizeElectronAppPath('D:\\Figma\\My Desktop\\', path.win32), 'D:\\Figma\\My Desktop')
  assert.equal(normalizeElectronAppPath('D:\\figma\\frontend\\..\\design-desktop\\', path.win32), 'D:\\figma\\design-desktop')
  assert.equal(normalizeElectronAppPath(normalized, path.win32), normalized)
  assert.equal(normalizeElectronAppPath('\\\\server\\share\\app\\', path.win32), '\\\\server\\share\\app')
  const args = electronLaunchArgs(raw, ['--desktop-isolated-profile'], path.win32)
  assert.deepEqual(args, [normalized, '--desktop-isolated-profile'])
  const flags = ['--desktop-isolated-profile']
  assert.deepEqual(electronLaunchArgs(raw, flags, path.win32), args)
  flags.push('--extra')
  assert.deepEqual(args, [normalized, '--desktop-isolated-profile'])
  const rawCommand = [quoteWindowsArg(raw), quoteWindowsArg('--desktop-isolated-profile')].join(' ')
  assert.deepEqual(parseWindowsCommandLine(rawCommand), [`${raw.slice(0, -1)}" --desktop-isolated-profile`])
  const safeCommand = args.map(quoteWindowsArg).join(' ')
  assert.deepEqual(parseWindowsCommandLine(safeCommand), args)
})

test('roots and relative paths are refused', () => {
  assert.throws(() => normalizeElectronAppPath('C:\\', path.win32), /trailing separator/)
  assert.throws(() => normalizeElectronAppPath('C:/', path.win32), /trailing separator/)
  assert.throws(() => normalizeElectronAppPath('\\\\server\\share\\', path.win32), /trailing separator/)
  assert.throws(() => electronLaunchArgs('D:\\', ['--desktop-smoke'], path.win32), /trailing separator/)
  assert.throws(() => normalizeElectronAppPath('design-desktop', path.win32), /absolute/)
  assert.throws(() => normalizeElectronAppPath('/', path.posix), /trailing separator/)
  assert.throws(() => normalizeElectronAppPath(''), /non-empty/)
  assert.throws(() => normalizeElectronAppPath('D:\\app\\bad\0', path.win32), /non-empty/)
  assert.throws(() => electronLaunchArgs('D:\\app', 'nope', path.win32), /array/)
  assert.throws(() => electronLaunchArgs('D:\\app', ['--ok', '\0'], path.win32), /strings/)
})

test('posix directory URLs lose their trailing separator', () => {
  assert.equal(normalizeElectronAppPath('/tmp/design-desktop/', path.posix), '/tmp/design-desktop')
  assert.equal(normalizeElectronAppPath('/tmp/design-desktop', path.posix), '/tmp/design-desktop')
  assert.deepEqual(electronLaunchArgs('/tmp/design-desktop/', ['--core-cpu-only'], path.posix), ['/tmp/design-desktop', '--core-cpu-only'])
})

test('a script directory URL resolves to the desktop package without a trailing separator', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-app-path-'))
  try {
    const scriptDir = path.join(root, 'scripts')
    await mkdir(scriptDir)
    const script = path.join(scriptDir, 'check.mjs')
    await writeFile(script, '')
    const moduleUrl = pathToFileURL(script)
    const raw = fileURLToPath(new URL('..', moduleUrl))
    assert.equal(raw.endsWith(path.sep), true)
    const got = electronAppDirectory(moduleUrl)
    assert.equal(got, root)
    assert.equal(got.endsWith(path.sep), false)
    assert.equal(got, path.resolve(raw))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
  const issueScript = new URL('../scripts/check-real-canvas-regression.mjs', import.meta.url)
  const issueRaw = fileURLToPath(new URL('..', issueScript))
  const issueApp = electronAppDirectory(issueScript)
  assert.equal(issueRaw.endsWith(path.sep), true)
  assert.equal(issueApp, path.resolve(issueRaw))
  assert.equal(issueApp, desktopRoot)
  assert.equal(path.basename(issueApp), 'design-desktop')
})

test('real-window runners normalize directory URLs before launch', async () => {
  const offenders = []
  const stack = ['scripts', 'test']
  while (stack.length) {
    const relDir = stack.pop()
    for (const entry of await readdir(path.join(desktopRoot, relDir), { withFileTypes: true })) {
      const rel = path.join(relDir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') stack.push(rel)
        continue
      }
      if (!entry.isFile() || !/\.(?:mjs|cjs|js|ts)$/.test(entry.name)) continue
      const text = await readFile(path.join(desktopRoot, rel), 'utf8')
      if (!launchCall.test(text) || !rawDirectoryUrl.test(text)) continue
      offenders.push(rel.split(path.sep).join('/'))
    }
  }
  assert.deepEqual(offenders, [])
  for (const rel of [
    'scripts/check-figma-calibration-electron.mjs',
    'scripts/check-high-zoom-sketch.mjs',
    'scripts/check-real-canvas-regression.mjs',
    'scripts/check-sketch-png-export.mjs',
    'scripts/check-startup-formats.mjs',
  ]) {
    const text = await readFile(path.join(desktopRoot, rel), 'utf8')
    assert.match(text, /electronAppDirectory\(/, rel)
    assert.doesNotMatch(text, rawDirectoryUrl, rel)
    assert.match(text, /normalizeElectronAppPath\(/, rel)
    assert.doesNotMatch(text, /Electron\.app\/Contents\/MacOS\/Electron/, rel)
  }
  for (const rel of [
    'scripts/check-startup-formats.mjs',
    'scripts/release-notice-companion.mjs',
    'scripts/lib/full-packaged-gui-journey.mjs',
  ]) {
    const text = await readFile(path.join(desktopRoot, rel), 'utf8')
    assert.doesNotMatch(text, /(?<!path\.resolve\()fileURLToPath\(\s*new URL\(\s*['"](?:\.\.\/)+['"]/, rel)
  }
})

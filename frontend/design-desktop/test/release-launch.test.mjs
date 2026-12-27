import { realpathSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { acceptanceProfileArgument, isSupportedLaunchFilePath, launchFilesFromArgv, resolveAcceptanceProfile, selectDesktopProfile } from '../src/release-launch.mjs'

test('linux and windows launch argv keep absolute .fd/.fig/.sketch files and reject invalid inputs (#2247)', () => {
  const files = launchFilesFromArgv([
    '/usr/bin/futureox-desgin',
    '--core-cpu-only',
    '--desktop-acceptance-profile=/tmp/profile',
    'relative.fd',
    'relative.fig',
    'relative.sketch',
    '/tmp/original.fd',
    '/tmp/notes.txt',
    '/tmp/vector.svg',
    '/tmp/mock.fig',
    '/tmp/system.SKETCH',
    '/tmp/UPPER.FIG',
    '/tmp/PORTABLE.FD',
    '/tmp/bad\0name.fig',
    `/${'a'.repeat(33 * 1024)}.fig`,
    '/tmp/second.fd',
  ], 'linux')
  assert.deepEqual(files, [
    '/tmp/original.fd',
    '/tmp/mock.fig',
    '/tmp/system.SKETCH',
    '/tmp/UPPER.FIG',
    '/tmp/PORTABLE.FD',
    '/tmp/second.fd',
  ])
  assert.deepEqual(launchFilesFromArgv(['/tmp/original.fd', '/tmp/mock.fig', '/tmp/system.sketch'], 'darwin'), [])
  assert.deepEqual(launchFilesFromArgv([
    'C:\\Program Files\\Futureox Design\\futureox-design.exe',
    '--jump-open',
    'relative.fig',
    'D:drive-relative.sketch',
    'D:\\samples\\OpenFigs.fig',
    'D:\\samples\\Design.SKETCH',
    'C:\\work\\portable.fd',
    '\\\\fileserver\\design\\shared.FIG',
    'D:\\samples\\readme.txt',
    'D:\\samples\\bad\0.fd',
    '/tmp/original.fd',
  ], 'win32'), [
    'D:\\samples\\OpenFigs.fig',
    'D:\\samples\\Design.SKETCH',
    'C:\\work\\portable.fd',
    '/tmp/original.fd',
  ])
  assert.equal(isSupportedLaunchFilePath('/tmp/design.fig', 'darwin'), true)
  assert.equal(isSupportedLaunchFilePath('/tmp/design.sketch', 'darwin'), true)
  assert.equal(isSupportedLaunchFilePath('https://evil.example/design.fig', 'win32'), false)
  assert.equal(isSupportedLaunchFilePath('-flag.fig', 'linux'), false)
})

test('acceptance profile must be one real private directory', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'fx-acceptance-profile-'))
  try {
    const profile = path.join(root, 'profile')
    const home = path.join(root, 'home')
    const userData = path.join(home, '.config', 'futureox-desgin')
    await mkdir(profile, { recursive: true, mode: 0o700 })
    await mkdir(userData, { recursive: true, mode: 0o700 })
    const resolved = resolveAcceptanceProfile(
      [`--desktop-acceptance-profile=${profile}`],
      { defaultUserData: userData, home },
    )
    assert.equal(resolved, realpathSync(profile))
    assert.equal(resolveAcceptanceProfile([], { env: { FUTUREOX_ACCEPTANCE_PROFILE: profile }, defaultUserData: userData, home }), realpathSync(profile))
    assert.throws(() => acceptanceProfileArgument([`--desktop-acceptance-profile=${profile}`], { FUTUREOX_ACCEPTANCE_PROFILE: profile }), /only one/)
    assert.throws(() => resolveAcceptanceProfile(['--desktop-acceptance-profile=relative'], { defaultUserData: userData, home }), /absolute/)
    assert.throws(() => resolveAcceptanceProfile([`--desktop-acceptance-profile=${userData}`], { defaultUserData: userData, home }), /default user data/)
    assert.throws(() => resolveAcceptanceProfile([`--desktop-acceptance-profile=${home}`], { defaultUserData: userData, home }), /home directory/)
    if (process.platform === 'win32') {
      // Simulate POSIX with a POSIX path and mode. Windows drive letters
      // would exercise the absolute path guard before the mode check.
      assert.throws(() => resolveAcceptanceProfile(['--desktop-acceptance-profile=/profile'], {
        platform: 'linux', lstat: () => ({ isDirectory: () => true, mode: 0o40777 }),
      }), /world-writable/)
    } else {
      await chmod(profile, 0o777)
      assert.throws(() => resolveAcceptanceProfile([`--desktop-acceptance-profile=${profile}`], { defaultUserData: userData, home }), /world-writable/)
      await chmod(profile, 0o700)
    }
    // Windows synthesizes 0o40666 for every directory; the POSIX bit is ignored.
    assert.equal(resolveAcceptanceProfile(
      ['--desktop-acceptance-profile=/profile'],
      {
        defaultUserData: '/data',
        home: '/home',
        platform: 'win32',
        lstat: () => ({ isDirectory: () => true, isSymbolicLink: () => false, mode: 0o40777 }),
        realpath: (value) => value,
      },
    ), '/profile')
    const link = path.join(root, 'link')
    await symlink(profile, link, process.platform === 'win32' ? 'junction' : 'dir')
    assert.throws(() => resolveAcceptanceProfile([`--desktop-acceptance-profile=${link}`], { defaultUserData: userData, home }), /real directory/)
    assert.equal(selectDesktopProfile({ acceptanceProfile: resolved }).profile, realpathSync(profile))
    assert.throws(() => selectDesktopProfile({ acceptanceProfile: profile, smoke: true }), /cannot be combined/)
    let created = 0
    const temporary = selectDesktopProfile({ guiTest: true, createTemporary: () => { created += 1; return path.join(root, 'temp') } })
    assert.equal(created, 1)
    assert.equal(temporary.source, 'temporary')
    await writeFile(path.join(root, 'not-a-directory'), 'x')
    assert.throws(() => resolveAcceptanceProfile([`--desktop-acceptance-profile=${path.join(root, 'not-a-directory')}`], { defaultUserData: userData, home }), /real directory/)
  } finally {
    await chmod(path.join(root, 'profile'), 0o700).catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})

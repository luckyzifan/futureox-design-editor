import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  FUTUREOX_FD_MIME_FILENAME,
  FUTUREOX_FD_MIME_TYPE,
  ensureLinuxFdMimeRegistered,
  pendingNativeFileMenuLabel,
  resolveLinuxMimeDataHome,
} from '../src/linux-mime.mjs'
import { localizeNativeMenu } from '../src/native-locale.mjs'

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const mimeXmlPath = path.join(desktopRoot, 'assets/linux/futureox-design-mime.xml')
const mainMjsPath = path.join(desktopRoot, 'src/main.mjs')

test('Linux XDG MIME package defines FXDK magic and high-priority *.fd glob (#1973)', async () => {
  const xml = await readFile(mimeXmlPath, 'utf8')
  assert.match(xml, new RegExp(`mime-type type="${FUTUREOX_FD_MIME_TYPE}"`))
  assert.match(xml, /<comment>Futureox Design document<\/comment>/)
  assert.match(xml, /<comment xml:lang="zh_CN">Futureox Design 设计文档<\/comment>/)
  assert.match(xml, /<magic priority="80">[\s\S]*value="FXDK" offset="0"/)
  assert.match(xml, /<glob pattern="\*\.fd" weight="80"\s*\/>/)
})

test('ensureLinuxFdMimeRegistered installs futureox-design.xml under XDG_DATA_HOME on Linux and no-ops elsewhere (#1973)', async () => {
  const scratch = await mkdtemp(path.join(os.tmpdir(), 'futureox-linux-mime-'))
  try {
    assert.equal(resolveLinuxMimeDataHome({ XDG_DATA_HOME: scratch }, '/home/user'), scratch)
    assert.equal(resolveLinuxMimeDataHome({ XDG_DATA_HOME: 'relative/path' }, '/home/user'), path.join('/home/user', '.local', 'share'))

    const macResult = await ensureLinuxFdMimeRegistered({ platform: 'darwin', env: { XDG_DATA_HOME: scratch } })
    assert.deepEqual(macResult, { registered: false, reason: 'non_linux' })

    const updatedDirs = []
    const first = await ensureLinuxFdMimeRegistered({
      platform: 'linux',
      env: { XDG_DATA_HOME: scratch },
      runUpdateMimeDatabase: async mimeDir => {
        updatedDirs.push(mimeDir)
        await writeFile(path.join(mimeDir, 'mime.cache'), 'cache', 'utf8')
        return true
      },
    })
    const expectedTarget = path.join(scratch, 'mime', 'packages', FUTUREOX_FD_MIME_FILENAME)
    assert.deepEqual(first, { registered: true, updatedDatabase: true, targetPath: expectedTarget })
    assert.deepEqual(updatedDirs, [path.join(scratch, 'mime')])
    assert.equal(await readFile(expectedTarget, 'utf8'), await readFile(mimeXmlPath, 'utf8'))

    const second = await ensureLinuxFdMimeRegistered({
      platform: 'linux',
      env: { XDG_DATA_HOME: scratch },
      runUpdateMimeDatabase: async () => {
        throw new Error('should skip update-mime-database when XML and mime.cache are already current')
      },
    })
    assert.deepEqual(second, { registered: true, updatedDatabase: false, targetPath: expectedTarget })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

test('File menu hides pending item when queue is empty and uses platform-appropriate label outside macOS (#1976, #2250)', async () => {
  assert.equal(pendingNativeFileMenuLabel('darwin'), 'Open Pending Finder File')
  assert.equal(pendingNativeFileMenuLabel('linux'), 'Open Pending File Manager File')
  assert.equal(pendingNativeFileMenuLabel('win32'), 'Open Pending Explorer File')
  assert.equal(pendingNativeFileMenuLabel('linux').includes('Finder'), false)
  assert.equal(pendingNativeFileMenuLabel('win32').includes('Finder'), false)

  const localizedWinZh = localizeNativeMenu([{ label: 'Open Pending Explorer File' }], 'zh-CN')
  assert.equal(localizedWinZh[0].label, '打开等待中的文件资源管理器文件')
  const localizedLinuxZh = localizeNativeMenu([{ label: 'Open Pending File Manager File' }], 'zh-CN')
  assert.equal(localizedLinuxZh[0].label, '打开等待中的文件管理器文件')
  const localizedMacZh = localizeNativeMenu([{ label: 'Open Pending Finder File' }], 'zh-CN')
  assert.equal(localizedMacZh[0].label, '打开等待中的访达文件')

  const menuSource = await readFile(new URL('../src/app-menu-template.mjs', import.meta.url), 'utf8')
  assert.match(menuSource, /pendingFiles\.length > 0 \? \[\{ label: pendingNativeFileMenuLabel\(platform\)/)
})

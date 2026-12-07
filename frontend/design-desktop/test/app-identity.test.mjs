import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PRODUCT_ID, appUserModelId, desktopProductName } from '../src/app-identity.mjs'

test('each packaged variant keeps its own Application User Model ID', () => {
  assert.equal(PRODUCT_ID, 'com.futureox.design')
  assert.equal(appUserModelId('futureox-design'), 'com.futureox.design')
  assert.equal(appUserModelId('futureox-design Preview'), 'com.futureox.design.preview')
  assert.equal(appUserModelId('futureox-design Exact'), 'com.futureox.design.exact')
  // An unexpected name must not stop the editor from starting.
  assert.equal(appUserModelId('futureox-design Local'), PRODUCT_ID)
  assert.throws(() => appUserModelId(''), TypeError)
  assert.throws(() => appUserModelId(undefined), TypeError)
})

test('the identity matches the packager, installer, and host call site', async () => {
  const main = await readFile(new URL('../src/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /if \(process\.platform === 'win32'\) app\.setAppUserModelId\(appUserModelId\(applicationName\)\)/)
  const setName = main.indexOf("app.setName(applicationName)")
  const modelId = main.indexOf('app.setAppUserModelId')
  assert.ok(setName >= 0 && modelId > setName, 'the taskbar identity follows the application name')
  for (const later of ['app.requestSingleInstanceLock()', '.whenReady()', 'new BrowserWindow('])
    assert.ok(modelId < main.indexOf(later), `the taskbar identity must precede ${later}`)

  const packager = await readFile(new URL('../scripts/package.mjs', import.meta.url), 'utf8')
  assert.match(packager, /bundleIdBase = process\.platform === 'win32' \? PRODUCT_ID : 'com\.futureox\.desgin'/)
  assert.match(packager, /const product = desktopProductName\(\)/)
  assert.match(packager, /bundleIdBase \+ '\.preview'/)
  assert.match(packager, /bundleIdBase \+ '\.exact'/)

  const installer = await readFile(new URL('../scripts/windows-installer.mjs', import.meta.url), 'utf8')
  assert.match(installer, /export const AUMID = 'com\.futureox\.design'/, 'the installer registers the same id the host sets')
})

test('Windows naming preserves the installed macOS and Linux identity', () => {
  assert.equal(desktopProductName('win32'), 'futureox-design')
  assert.equal(desktopProductName('darwin'), 'futureox-desgin')
  assert.equal(desktopProductName('linux'), 'futureox-desgin')
})

// Pure menu/catalog + sandbox preload tests, not actual Electron GUI acceptance.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import vm from 'node:vm'
import { EventEmitter } from 'node:events'
import { buildViewMenu } from '../src/application-menu.mjs'

test('native menu localization preserves commands, accelerators, roles and unknown/authored labels', async () => {
  const { localizeNativeMenu } = await import('../src/native-locale.mjs')
  const click = () => {}, authored = '用户文档 File', template = [{ label: 'File', submenu: [
    { label: 'Save', accelerator: 'CmdOrCtrl+S', click, enabled: false },
    { role: 'close' }, { type: 'separator' }, { label: authored },
  ] }, { label: 'Settings… / 设置' }]
  const zh = localizeNativeMenu(template, 'zh-CN'), en = localizeNativeMenu(template, 'en')
  assert.equal(zh[0].label, '文件'); assert.equal(en[0].label, 'File')
  assert.equal(zh[0].submenu[0].label, '保存'); assert.equal(zh[0].submenu[0].click, click)
  assert.equal(zh[0].submenu[0].accelerator, 'CmdOrCtrl+S'); assert.equal(zh[0].submenu[0].enabled, false)
  assert.equal(zh[0].submenu[1].role, 'close'); assert.equal(zh[0].submenu[1].label, '关闭窗口')
  assert.deepEqual(zh[0].submenu[2], { type: 'separator' }); assert.equal(zh[0].submenu[3].label, authored)
  assert.equal(en[1].label, 'Settings…'); assert.equal(template[0].submenu[0].label, 'Save')
  assert.throws(() => localizeNativeMenu(template, 'de'), /Unsupported interface locale/)
  const plugins = [{ label: 'Plugins', submenu: [
    { label: 'Open plugin host…' },
    { label: 'Save', preserveLabel: true, click },
  ] }]
  const pluginMenu = localizeNativeMenu(plugins, 'zh-CN')
  assert.equal(pluginMenu[0].label, '插件')
  assert.equal(pluginMenu[0].submenu[0].label, '打开插件宿主…')
  assert.equal(pluginMenu[0].submenu[1].label, 'Save')
  assert.equal(pluginMenu[0].submenu[1].click, click)
  assert.equal(pluginMenu[0].submenu[1].preserveLabel, undefined)
  assert.equal(plugins[0].submenu[1].preserveLabel, true)
  assert.equal(localizeNativeMenu(plugins, 'en')[0].submenu[1].label, 'Save')
  const layer = localizeNativeMenu([{ label: 'Layer', submenu: [
    { label: 'Data' }, { label: 'Clip Content' }, { label: 'Rasterize & Convert' },
  ] }], 'zh-CN')
  assert.deepEqual(layer[0].submenu.map(item => item.label), ['数据', '裁剪内容', '栅格化与转换'])
})

test('native catalogs have exact parity and preserve authored interpolation verbatim', async () => {
  const { desktopText } = await import('../src/native-locale.mjs')
  assert.deepEqual(Object.keys(desktopText.en), Object.keys(desktopText['zh-CN']))
  const authored = '报告 English 用户.fd'
  for (const catalog of Object.values(desktopText)) {
    assert.equal(Object.isFrozen(catalog), true)
    for (const [key, value] of Object.entries(catalog)) {
      assert.equal(typeof value, typeof desktopText.en[key]); assert.ok(typeof value === 'function' || value.length > 0)
    }
    assert.ok(catalog.replaceMessage(authored).includes(authored))
    assert.ok(catalog.replaceDetail(authored).includes(authored))
    assert.ok(catalog.recoverMessage(authored).includes(authored))
    assert.ok(catalog.closeUnsavedDetail.length > 0)
  }
})

test('native menuLabels source has no shadowed duplicate keys', async () => {
  const source = await readFile(new URL('../src/native-locale.mjs', import.meta.url), 'utf8')
  const match = source.match(/const menuLabels = \{([\s\S]*?)\n\}/)
  assert.ok(match, 'menuLabels table should exist in native-locale.mjs')
  const seen = new Set()
  const duplicates = []
  for (const entry of match[1].matchAll(/'([^']+)'\s*:/g)) {
    const key = entry[1]
    if (seen.has(key)) duplicates.push(key)
    seen.add(key)
  }
  assert.deepEqual(duplicates, [])
})

test('Interface Scale and Sketch corners preserve their English reset labels with distinct translations', async () => {
  const { localizeNativeMenu } = await import('../src/native-locale.mjs')
  const commands = []
  const view = buildViewMenu({ platform: 'linux', sendCommand: command => commands.push(command) })
  const scale = view.submenu.find(item => item.label === 'Interface Scale')
  const corner = { label: 'Reset to Default', click: () => commands.push('sketch-corners-reset') }
  const template = [scale.submenu.at(-1), corner]
  assert.deepEqual(localizeNativeMenu(template, 'en').map(item => item.label), ['Reset to Default', 'Reset to Default'])
  const zh = localizeNativeMenu(template, 'zh-CN')
  assert.deepEqual(zh.map(item => item.label), ['重置界面缩放', '恢复为默认值'])
  zh.forEach(item => item.click())
  assert.deepEqual(commands, ['interface-scale-reset', 'sketch-corners-reset'])
})

for (const reply of [{ status: 'ok' }, { status: 'error', code: 'INVALID_REQUEST', message: 'Invalid locale' }, { status: 'cancelled' }]) {
  test(`locale preload uses narrow IPC and preserves ${reply.status} result`, async () => {
    const source = await readFile(new URL('../src/preload.cjs', import.meta.url), 'utf8')
    let api
    const calls = [], ipcRenderer = Object.assign(new EventEmitter(), { invoke: async (...args) => { calls.push(args); return reply } })
    vm.runInNewContext(source, { process: { argv: [] }, require: name => {
      assert.equal(name, 'electron')
      return { ipcRenderer, contextBridge: { exposeInMainWorld: (_name, value) => { api = value } } }
    } })
    assert.equal(await api.setInterfaceLocale('en'), reply)
    assert.deepEqual(calls, [['design-desktop:set-interface-locale', 'en']])
    assert.equal(api.ipcRenderer, undefined)
  })
}

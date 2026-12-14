import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSketchMenus, buildViewMenu } from '../src/application-menu.mjs'
import { localizeNativeMenu } from '../src/native-locale.mjs'

test('interface-scale and corner resets retain separate Chinese labels and exact commands', () => {
  const calls = []
  const sendCommand = command => calls.push(command)
  const view = buildViewMenu({ platform: 'darwin', sendCommand })
  const sketch = buildSketchMenus({ platform: 'darwin', sketchPrototypeMenu: {}, sendCommand })
  const flatten = items => items.flatMap(item => [item, ...flatten(item.submenu ?? [])])
  const menus = [view, ...sketch]
  const en = flatten(localizeNativeMenu(menus, 'en'))
  assert.equal(en.filter(item => item.label === 'Reset to Default').length, 2)
  const zh = flatten(localizeNativeMenu(menus, 'zh-CN'))
  const scale = zh.find(item => item.label === '重置界面缩放')
  const corners = zh.find(item => item.label === '恢复为默认值')
  assert.ok(scale)
  assert.ok(corners)
  scale.click()
  corners.click()
  assert.deepEqual(calls, ['interface-scale-reset', 'sketch-corners-reset'])
})

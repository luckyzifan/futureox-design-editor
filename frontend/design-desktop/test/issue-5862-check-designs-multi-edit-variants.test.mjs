// Focused native-menu/preload contracts for #5862. Not a live Electron GUI test.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildApplicationMenuTemplate } from '../src/app-menu-template.mjs'
import { buildViewMenu } from '../src/application-menu.mjs'

const dir = path.dirname(fileURLToPath(import.meta.url))
const preloadSource = fs.readFileSync(path.join(dir, '../src/preload.cjs'), 'utf8')
const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, rulers: false,
  grid: false, layout: false, minimap: false, comments: false, resolved: false,
  commandBar: 'Mod+K', renameFormat: false,
}

function flatten(items, trail = []) {
  const rows = []
  for (const item of items ?? []) {
    if (!item || item.type === 'separator') continue
    const next = [...trail, item.label ?? item.role ?? '']
    if (Array.isArray(item.submenu)) rows.push(...flatten(item.submenu, next))
    else rows.push({ item, trail: next })
  }
  return rows
}

function templateFor(interfaceMode, interfaceLocale = 'en') {
  const sent = []
  const sendCommand = command => sent.push(command)
  const sketchMenu = interfaceMode === 'sketch'
  const figmaMenu = interfaceMode === 'figma'
  const viewMenu = buildViewMenu({
    platform: 'darwin', guiTest: false, captureGuiScreenshot: () => {}, figmaMenu, sketchMenu,
    sketchView, figmaPropertyLabels: false, sendCommand,
  })
  const menu = buildApplicationMenuTemplate({
    platform: 'darwin', interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty',
    sketchMenu, figmaMenu, sketchView, pendingFiles: [],
    editHistory: { canUndo: true, canRedo: true }, sketchLibrarySwap: 'none',
    sketchPrototypeMenu: {}, sketchLibraryEdit: 'none', sketchFrameOrder: 'ltr',
    sketchSmartLayoutPause: null, sketchPathAction: 'close', viewMenu, localPlugins: [],
    launchDeclaredPlugin: () => {},
    automationMenu: { label: 'Automation', submenu: [] }, sendCommand,
    openFromFileMenu: async () => {}, reportWindowError: () => {}, onCloseTab: () => {}, onCloseWindow: () => {},
  })
  return { menu, sent }
}

test('#5862 Figma native Object menu exposes Check designs and Multi-edit variants with preload admission', () => {
  const { menu, sent } = templateFor('figma', 'en')
  const rows = flatten(menu)
  const byPath = new Map()
  for (const { item, trail } of rows) {
    if (!item.click) continue
    const before = sent.length
    item.click({ enabled: true })
    const command = sent.slice(before).at(-1)
    if (command) byPath.set(trail.join(' > '), { item, command })
  }
  const check = byPath.get('Object > Check designs')
  assert.ok(check)
  assert.equal(check.command, 'check-designs')
  const multi = byPath.get('Object > Multi-edit variants')
  assert.ok(multi)
  assert.equal(multi.command, 'toggle-multi-edit-variants')
  assert.equal(multi.item.accelerator, 'Q')
  assert.equal(multi.item.registerAccelerator, false)
  for (const command of ['check-designs', 'toggle-multi-edit-variants'])
    assert.ok(preloadSource.includes(`'${command}'`), `preload allowlist admits ${command}`)
})

test('#5862 zh-CN Figma native menu localizes the new rows and Sketch menus stay untouched', () => {
  const { menu: zh } = templateFor('figma', 'zh-CN')
  const labels = flatten(zh).map(({ item }) => item.label ?? '')
  assert.ok(labels.includes('检查设计'))
  assert.ok(labels.includes('同步编辑变体'))
  assert.ok(!labels.includes('Check designs'))
  assert.ok(!labels.includes('Multi-edit variants'))
  const { menu: sketch } = templateFor('sketch', 'en')
  const sketchLabels = flatten(sketch).map(({ item }) => item.label ?? '')
  assert.ok(!sketchLabels.includes('Check designs'))
  assert.ok(!sketchLabels.includes('Multi-edit variants'))
})

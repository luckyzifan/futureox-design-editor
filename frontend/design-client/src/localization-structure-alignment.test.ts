import { expect, test } from 'vitest'
import sketchPrototypeMenu from '../../design-desktop/src/sketch-prototype-menu.json'
// @ts-expect-error desktop host module has no TypeScript declarations
import { linuxCommandMenu } from '../../design-desktop/src/app-menu-template.mjs'
// @ts-expect-error desktop host module has no TypeScript declarations
import { desktopText } from '../../design-desktop/src/native-locale.mjs'
import { appMenuLabel, buildAppMenuBarModel } from './app-menu-bar'
import { automationText } from './automation-interface-messages'
import { canvasText } from './canvas-interface-messages'
import { fileMenuText } from './file-menu-messages'
import { interfaceText } from './interface-messages'
import { blendModes } from './model'
import { blendModeLabel, booleanOperationLabel, propertyEnglish, translateProperty } from './property-interface-messages'
import { SKETCH_DIAGNOSTIC_CATALOG, translateSketchKernelDiagnostic } from './sketch-import-warning-catalog'

const HAN = /\p{Script=Han}/u
const placeholders = (text: string) => [...text.matchAll(/\{[a-zA-Z0-9_]+\}/g)].map(match => match[0]).sort()

function expectRecordParity(
  name: string,
  table: Readonly<Record<'zh-CN' | 'en', Readonly<Record<string, string>>>>,
) {
  const zh = table['zh-CN']
  const en = table.en
  expect(Object.keys(en), `${name} locale keys`).toEqual(Object.keys(zh))
  for (const key of Object.keys(zh)) {
    expect(zh[key].length, `${name}.${key} zh-CN value`).toBeGreaterThan(0)
    expect(en[key].length, `${name}.${key} en value`).toBeGreaterThan(0)
    expect(HAN.test(en[key]), `${name}.${key} en value contains Chinese`).toBe(false)
    expect(placeholders(en[key]), `${name}.${key} placeholder set`).toEqual(placeholders(zh[key]))
  }
}

test('renderer locale catalogs keep key, value and placeholder parity across locales', () => {
  expectRecordParity('interfaceText', interfaceText)
  expectRecordParity('canvasText', canvasText)
  expectRecordParity('automationText', automationText)
  expectRecordParity('fileMenuText', fileMenuText)
})

test('main-process desktopText keeps locale key, value shape and function arity parity', () => {
  const en = desktopText.en as Record<string, unknown>
  const zh = desktopText['zh-CN'] as Record<string, unknown>
  expect(Object.keys(en)).toEqual(Object.keys(zh))
  for (const key of Object.keys(en)) {
    const enValue = en[key]
    const zhValue = zh[key]
    expect(typeof enValue, `${key} type`).toBe(typeof zhValue)
    if (typeof enValue === 'function' && typeof zhValue === 'function') {
      expect(enValue.length, `${key} parameter count`).toBe(zhValue.length)
    } else {
      expect(typeof enValue, `${key} string value`).toBe('string')
      expect((enValue as string).length, `${key} en value`).toBeGreaterThan(0)
      expect((zhValue as string).length, `${key} zh-CN value`).toBeGreaterThan(0)
      expect(HAN.test(enValue as string), `${key} en value contains Chinese`).toBe(false)
    }
  }
})

test('property, blend and boolean catalogs cover the shared model values in both locales', () => {
  for (const [source, english] of Object.entries(propertyEnglish)) {
    expect(english.length, `${source} en value`).toBeGreaterThan(0)
    expect(HAN.test(english), `${source} en value contains Chinese`).toBe(false)
    expect(translateProperty(source, 'en', 'figma').length, `${source} figma lookup`).toBeGreaterThan(0)
    expect(translateProperty(source, 'en', 'sketch').length, `${source} sketch lookup`).toBeGreaterThan(0)
  }
  for (const mode of [...blendModes, 'pass-through'] as const) {
    expect(blendModeLabel(mode, 'en'), `${mode} en label`).not.toBe(mode)
    expect(blendModeLabel(mode, 'en').length, `${mode} en label`).toBeGreaterThan(0)
    expect(HAN.test(blendModeLabel(mode, 'en')), `${mode} en label contains Chinese`).toBe(false)
    expect(blendModeLabel(mode, 'zh-CN').length, `${mode} zh-CN label`).toBeGreaterThan(0)
  }
  for (const operation of ['union', 'subtract', 'intersect', 'exclude'] as const) {
    expect(booleanOperationLabel(operation, 'en'), `${operation} en label`).not.toBe(operation)
    expect(booleanOperationLabel(operation, 'en').length, `${operation} en label`).toBeGreaterThan(0)
    expect(HAN.test(booleanOperationLabel(operation, 'en')), `${operation} en label contains Chinese`).toBe(false)
    expect(booleanOperationLabel(operation, 'zh-CN').length, `${operation} zh-CN label`).toBeGreaterThan(0)
  }
})

test('Sketch kernel diagnostic catalog keeps bilingual tuple shape and lookup parity', () => {
  for (const [code, pair] of Object.entries(SKETCH_DIAGNOSTIC_CATALOG)) {
    expect(pair.length, `${code} tuple length`).toBe(2)
    const [zh, en] = pair
    expect(zh.length, `${code} zh-CN value`).toBeGreaterThan(0)
    expect(en.length, `${code} en value`).toBeGreaterThan(0)
    expect(HAN.test(en), `${code} en value contains Chinese`).toBe(false)
    expect(translateSketchKernelDiagnostic(code, 'zh-CN'), `${code} zh-CN lookup`).toBe(zh)
    expect(translateSketchKernelDiagnostic(code, 'en'), `${code} en lookup`).toBe(en)
  }
})

const sketchView = {
  prototyping: false, selection: true, highlight: true, guides: true, resolved: false,
  rulers: false, grid: false, layout: false, minimap: false, comments: true,
  commandBar: 'Mod+K', renameFormat: false, pixelFitting: false,
}

function nativeLinuxMenuGroups(interfaceMode: 'figma' | 'sketch', interfaceLocale: 'zh-CN' | 'en') {
  return linuxCommandMenu({
    interfaceMode, interfaceLocale, figmaKeyboardLayout: 'us-qwerty', sketchView,
    figmaPropertyLabels: false, figmaReview: { comments: true, annotations: true }, guidesLocked: false,
    editHistory: { canUndo: false, canRedo: false, undoLabel: '', redoLabel: '' },
    sketchLibrarySwap: 'none', sketchPrototypeMenu, sketchLibraryEdit: 'none',
    sketchFrameOrder: 'ltr', sketchSmartLayoutPause: false, sketchPathAction: 'close',
    sketchThumbnailChecked: false, sketchStackState: null, sketchSharedStyleState: null,
    enabled: undefined,
  }) as { command: string; label: string; group: string }[][]
}

test('Linux native menu rows and the renderer app-menu catalog agree on shared command labels', () => {
  const mismatches: string[] = []
  for (const interfaceMode of ['figma', 'sketch'] as const) {
    const model = buildAppMenuBarModel(interfaceMode)
    for (const interfaceLocale of ['zh-CN', 'en'] as const) {
      const groups = nativeLinuxMenuGroups(interfaceMode, interfaceLocale)
      if (groups.length !== model.length) {
        mismatches.push(`${interfaceMode}/${interfaceLocale}: groups ${groups.length} != ${model.length}`)
        continue
      }
      groups.forEach((rows, index) => {
        const menu = model[index]
        // AppMenuBar keeps the static group when the host supplies no rows for it (automation).
        if (!rows.length) return
        const labelsByCommand = new Map<string, Set<string>>()
        for (const row of rows) {
          if (!row.label.trim()) mismatches.push(`${interfaceMode}/${interfaceLocale}/${menu.id}: empty native label for ${row.command}`)
          if (interfaceLocale === 'en' && HAN.test(row.label))
            mismatches.push(`${interfaceMode}/${interfaceLocale}/${menu.id}: Chinese in en native label ${row.command}=${row.label}`)
          const labels = labelsByCommand.get(row.command) ?? new Set<string>()
          labels.add(row.label)
          labelsByCommand.set(row.command, labels)
        }
        for (const item of menu.items) {
          if (item.type !== 'command') continue
          const label = appMenuLabel(item.label, interfaceLocale)
          const nativeLabels = labelsByCommand.get(item.command)
          if (!nativeLabels) {
            mismatches.push(`${interfaceMode}/${interfaceLocale}/${menu.id}: ${item.command} "${label}" has no native menu row`)
          } else if (!nativeLabels.has(label)) {
            mismatches.push(`${interfaceMode}/${interfaceLocale}/${menu.id}: ${item.command} renderer="${label}" native=${JSON.stringify([...nativeLabels])}`)
          }
        }
      })
    }
  }
  expect(mismatches).toEqual([])
})

test('Sketch text commands remain distinguishable before the native Linux menu arrives', () => {
  const menus = buildAppMenuBarModel('sketch')
  const index = menus.findIndex(menu => menu.id === 'text')
  for (const locale of ['zh-CN', 'en'] as const) {
    const native = nativeLinuxMenuGroups('sketch', locale)[index]
    const labels = new Set<string>()
    for (const item of menus[index].items) {
      if (item.type !== 'command' || !item.group) continue
      const group = appMenuLabel(item.group, locale)
      expect(native.find(row => row.command === item.command)?.group).toBe(group)
      const name = group + ' › ' + appMenuLabel(item.label, locale)
      expect(labels.has(name)).toBe(false)
      labels.add(name)
    }
    expect(labels.size).toBe(19)
  }
})

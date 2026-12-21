// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ImportNotice, actionableImportWarnings, importWarningText, isActionableImportWarning, isStaleOverrideWarning } from './ImportNotice'
import { interfacePreference } from './interface-preference'

let dom: JSDOM
let host: HTMLDivElement | null = null
let root: Root | null = null

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Element', 'Node', 'Event', 'MouseEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name as 'document'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = null
  host?.remove()
  host = null
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

test('ImportNotice exposes Sketch stale override warnings clearly with instance ID, name, and overrideName in zh-CN and en', async () => {
  const detail = 'Sketch stale override ignored (retained for export): instance "dropdown/secondary" (00EDE996-9837-4974-B8BE-A36FB496496E) -> `A303C6AD-5773-4F42-88D1-87778EF11FBB/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle` (target layer `A303C6AD-5773-4F42-88D1-87778EF11FBB` not in symbol tree).'
  const summary = 'Sketch stale overrides: 271 additional historical override records across 151 instances did not take effect and remain preserved on their parent instances.'
  expect(isStaleOverrideWarning(detail)).toBe(true)
  expect(isStaleOverrideWarning(summary)).toBe(true)
  expect(isStaleOverrideWarning('Sketch compatibility import: unsupported source fields')).toBe(false)

  const zhDetail = importWarningText(detail, 'zh-CN')
  expect(zhDetail).toContain('历史悬空覆盖未生效')
  expect(zhDetail).toContain('dropdown/secondary')
  expect(zhDetail).toContain('00EDE996-9837-4974-B8BE-A36FB496496E')
  expect(zhDetail).toContain('A303C6AD-5773-4F42-88D1-87778EF11FBB/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle')

  const enDetail = importWarningText(detail, 'en')
  expect(enDetail).toContain('Historical stale override did not take effect')
  expect(enDetail).toContain('dropdown/secondary')
  expect(enDetail).toContain('00EDE996-9837-4974-B8BE-A36FB496496E')
  expect(enDetail).toContain('A303C6AD-5773-4F42-88D1-87778EF11FBB/81368208-B372-4EF0-9AF4-CFEA302DF3CB_layerStyle')
  expect(enDetail).not.toMatch(/[\u4e00-\u9fff]/)

  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)

  await act(async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'sketch' })
    root!.render(<ImportNotice warnings={[detail, summary]} onClose={() => {}} />)
  })

  const detailsEl = host.querySelector('details')
  expect(detailsEl?.open).toBe(true)
  expect(host.textContent).toContain('00EDE996-9837-4974-B8BE-A36FB496496E')
  expect(host.textContent).toContain('A303C6AD-5773-4F42-88D1-87778EF11FBB')
  expect(host.textContent).toContain('271')

  await act(async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
    root!.render(<ImportNotice warnings={[detail, summary]} onClose={() => {}} />)
  })
  expect(host.textContent).toContain('Historical stale override did not take effect')
  expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
})

test('a missing nested replacement retains its identifier and shows the fallback in each language', () => {
  const id = '334AB8D7-4536-479D-A3F4-64376E65BC45'
  const notice = `Sketch nested replacement ${id} is missing. The original symbol is used and the override retained for export.`
  expect(isStaleOverrideWarning(notice)).toBe(true)
  expect(importWarningText(notice, 'en')).toBe(notice)
  const translated = importWarningText(notice, 'zh-CN')
  expect(translated).toContain(id)
  expect(translated).toContain('原组件')
  expect(translated).toContain('保留')
})

test('routine internal format diagnostics stay quiet while actionable warnings remain visible', () => {
  const routine = [
    'Sketch: operand boolean flags remain source metadata; executable boolean groups use the shared vector model.',
    'Sketch: zero-sized layers use a minimum selection box; source dimensions remain in metadata.',
  ]
  for (const warning of routine) expect(isActionableImportWarning(warning)).toBe(false)
  const actionable = [
    'Sketch: native-blur-portable-kernel;native-pixels-not-identical',
    'Sketch: legacy-mixed-flex-constraints-require-native-resize',
    'Sketch: modern-layout-untranslated-fields-retained',
    'Sketch: shapepath-point-corner-radius-not-modeled',
    'Sketch: fonts without embedded resources use the default font; source font names remain in metadata.',
    '部分 FIG 导出预设选项超出支持范围',
    'Sketch extended RGB fills preserve source color space',
    'Sketch nested replacement 334AB8D7-4536-479D-A3F4-64376E65BC45 is missing. The original symbol is used and the override retained for export.',
    '字体 Whyte 尚需匹配，已保留文字内容',
  ]
  expect(actionableImportWarnings([...routine, ...actionable])).toEqual(actionable)
})

test('#4819 unsupported_feature import notes translate to friendly text and truncated notices show droppedOccurrences', async () => {
  const codeLayer = 'FIG document: unsupported_feature: figma_code_layer (2 layer(s) imported as non-executable placeholders; Figma Code Layers are not executed)'
  const shaderFill = 'FIG document: unsupported_feature: figma_shader_fill (3 paint(s) omitted; Figma Shader Fills are not executed or flattened to solid)'
  const future = 'unsupported_feature: future_widget (4 items)'
  for (const message of [codeLayer, shaderFill, 'unsupported_feature:figma_shader_fill']) {
    const zh = importWarningText(message, 'zh-CN')
    const en = importWarningText(message, 'en')
    expect(zh).toMatch(/[\u4e00-\u9fff]/)
    expect(zh).not.toContain('unsupported_feature')
    expect(zh).not.toContain('figma_')
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).not.toContain('unsupported_feature')
    expect(en).not.toContain('figma_')
  }
  expect(importWarningText(codeLayer, 'zh-CN')).toContain('代码图层')
  expect(importWarningText(codeLayer, 'zh-CN')).toContain('2')
  expect(importWarningText(shaderFill, 'zh-CN')).toContain('着色器填充')
  expect(importWarningText(shaderFill, 'zh-CN')).toContain('3')
  expect(importWarningText(future, 'zh-CN')).not.toContain('future_widget')
  expect(importWarningText(future, 'en')).not.toContain('future_widget')

  const truncated = 'FIG compatibility warnings truncated; see droppedOccurrences.'
  expect(importWarningText(truncated, 'zh-CN', 42)).toContain('42')
  expect(importWarningText(truncated, 'en', 42)).toContain('42')
  expect(importWarningText(truncated, 'en')).not.toContain('droppedOccurrences')

  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    root!.render(<ImportNotice warnings={[codeLayer, shaderFill, truncated]} droppedOccurrences={7} onClose={() => {}} />)
  })
  expect(host.textContent).toContain('代码图层')
  expect(host.textContent).toContain('着色器填充')
  expect(host.textContent).toContain('7')
  expect(host.textContent).not.toContain('unsupported_feature')
  await act(async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    root!.render(<ImportNotice warnings={[codeLayer, shaderFill, truncated]} droppedOccurrences={7} onClose={() => {}} />)
  })
  expect(host.textContent).toContain('Figma Code Layers')
  expect(host.textContent).toContain('7')
  expect(host.textContent).not.toMatch(/[\u4e00-\u9fff]/)
  expect(host.textContent).not.toContain('droppedOccurrences')
})

test('importWarningText localizes all raw Sketch kernel diagnostic slugs in zh-CN and en (#2310)', async () => {
  const rawKernelNotices = [
    'Sketch: layout-grid-color-not-in-sketch-document',
    'Sketch: legacy-mixed-flex-constraints-require-native-resize',
    'Sketch: simple-grid-alignment-centered',
    'Sketch: simple-grid-thickGridTimes-omitted',
    'Sketch: unresolved shared style reference retained as source metadata.',
    'Sketch: native-blur-portable-kernel;native-pixels-not-identical',
    'Sketch: text-wrap-in-userInfo-native-sketch-may-wrap-differently',
    'Sketch: modern-layout-untranslated-fields-retained',
    'Sketch: shapepath-point-corner-radius-not-modeled',
    'Sketch: glass-portable-optics-projection;native-parameters-retained',
    'Sketch: sketch-unknown-layer-class:customPluginLayer',
    'Sketch: override-hero-image-ref-unresolved',
    'Sketch: flow-actionType=9',
    'Sketch: future-unseen-kernel-flag;extra-meta',
  ]
  for (const notice of rawKernelNotices) {
    const zh = importWarningText(notice, 'zh-CN')
    const en = importWarningText(notice, 'en')
    expect(zh).not.toBe(notice)
    expect(en).not.toBe(notice)
    expect(zh).toMatch(/[\u4e00-\u9fff]/)
    expect(zh).not.toMatch(/^Sketch:\s*[a-z]+-[a-z-]+/)
    expect(en).not.toMatch(/[\u4e00-\u9fff]/)
    expect(en).not.toMatch(/^Sketch:\s*[a-z]+-[a-z-]+/)
  }

  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const sample = rawKernelNotices.slice(0, 7)

  await act(async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    root!.render(<ImportNotice warnings={sample} onClose={() => {}} />)
  })
  const zhItems = [...host.querySelectorAll('li')].map(el => el.textContent ?? '')
  expect(zhItems).toHaveLength(sample.length)
  for (const text of zhItems) {
    expect(text).not.toContain('legacy-mixed-flex-constraints')
    expect(text).not.toContain('simple-grid-thickGridTimes')
    expect(text).not.toContain('native-blur-portable-kernel')
    expect(text).toMatch(/[\u4e00-\u9fff]/)
  }

  await act(async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    root!.render(<ImportNotice warnings={sample} onClose={() => {}} />)
  })
  const enItems = [...host.querySelectorAll('li')].map(el => el.textContent ?? '')
  expect(enItems).toHaveLength(sample.length)
  for (const text of enItems) {
    expect(text).not.toContain('legacy-mixed-flex-constraints')
    expect(text).not.toContain('simple-grid-thickGridTimes')
    expect(text).not.toContain('native-blur-portable-kernel')
    expect(text).not.toMatch(/[\u4e00-\u9fff]/)
  }
})

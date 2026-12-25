// @vitest-environment jsdom
// Regression contract for #6133: Figma/shared/prototype/motion/color/built-in
// plugin surfaces use app-owned listboxes/suggestion popovers instead of native
// <select>/<datalist>/<input type="color"> controls. jsdom DOM contracts only;
// no real Electron/OS popup acceptance is claimed.
import { readFileSync } from 'node:fs'
import { URL as FileURL } from 'node:url'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { AppSuggestionInput } from './AppSuggestionInput'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CONVERTED_FILES = [
  'DesignTools.tsx', 'PrototypeLogicBuilder.tsx', 'AnimationPanel.tsx', 'AutomationPanel.tsx',
  'ColorPanel.tsx', 'MotionTextControls.tsx', 'PrototypePlayer.tsx', 'plugins/PluginPanel.tsx',
  'BoardPanel.tsx', 'ReviewsPanel.tsx', 'SketchEditDialog.tsx', 'CheckDesignsPanel.tsx',
  'CodeConnectPanel.tsx', 'DesktopCatalog.tsx', 'EasingControls.tsx', 'FontManagementPanel.tsx',
  'RenderProfilePanel.tsx', 'ShapeBuilderDialog.tsx', 'SketchDisplayPreview.tsx',
  'SketchExportReview.tsx', 'SketchTextOverrideEditor.tsx', 'TextEditor.tsx',
  'TiffPagePickerDialog.tsx', 'ComponentPanel.tsx', 'SketchVariantEditor.tsx',
  'SketchVariantPills.tsx', 'SketchSymbolDialog.tsx',
  'InteractiveCodePreview.tsx', 'ShaderControls.tsx', 'design-ai/LocalCodebaseVisualEditor.tsx',
]

const source = (file: string) => readFileSync(new FileURL(file, import.meta.url), 'utf8')

let root: Root | undefined
let host: HTMLDivElement | undefined

afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
})

test('#6133 converted production renderer files retain no native select, datalist or color input', () => {
  for (const file of CONVERTED_FILES) {
    const text = source(`./${file}`)
    expect(text, file).not.toMatch(/<select\b/)
    expect(text, file).not.toMatch(/<datalist\b/)
    expect(text, file).not.toMatch(/<input\b[^>]*\btype\s*=\s*["']color["']/)
  }
})

test('#6133 AppSuggestionInput renders an app-owned listbox and never a native datalist', async () => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(
      <AppSuggestionInput
        aria-label="Framework"
        suggestions={['React', 'Vue', 'Svelte']}
        defaultValue=""
      />,
    )
  })
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Framework"]')!
  expect(input).not.toBeNull()
  expect(input.hasAttribute('list')).toBe(false)
  expect(document.querySelector('datalist')).toBeNull()
  expect(input.getAttribute('role')).toBe('combobox')

  await act(async () => { input.focus(); input.click() })
  const menu = document.querySelector<HTMLElement>('[role="listbox"]')
  expect(menu).not.toBeNull()
  expect([...menu!.querySelectorAll('[role="option"]')].map(option => option.textContent)).toEqual([
    'React', 'Vue', 'Svelte',
  ])

  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, 'vu')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect([...document.querySelectorAll('[role="listbox"] [role="option"]')].map(option => option.textContent)).toEqual(['Vue'])

  await act(async () => {
    document.querySelector<HTMLButtonElement>('[role="listbox"] [role="option"][data-value="Vue"]')!.click()
  })
  expect(input.value).toBe('Vue')
  expect(document.querySelector('[role="listbox"]')).toBeNull()
  expect(document.querySelector('datalist')).toBeNull()
})

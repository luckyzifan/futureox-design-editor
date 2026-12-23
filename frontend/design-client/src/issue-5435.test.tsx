// @vitest-environment jsdom
// Regression contracts for #5435: Settings > Labs reports the host-effective
// render policy and honest reload copy; shortcut hints follow an explicit
// shortcut profile even when it is decoupled from the UI layout.
// jsdom + React/Editor contracts; no real Electron/GPU acceptance claimed.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { CanvasSelectionFloatingActions } from './CanvasSelectionFloatingActions'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { SettingsDialog } from './SettingsDialog'
import { RUST_KERNEL_OPT_IN_FLAGS } from './kernel/render-flag-policy'
import { buildRenderFlagValue } from './kernel/render-build-flags'
import { shortcutPreference } from './shortcut-preference'
import { SketchWindowTools } from './SketchWindowTools'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
let platformDescriptor: PropertyDescriptor | undefined

beforeEach(() => {
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  platformDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'platform')
  Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  host?.remove()
  host = undefined
  document.body.replaceChildren()
  delete (window as { coreDesktop?: unknown }).coreDesktop
  localStorage.clear()
  interfacePreference.reset()
  shortcutPreference.reset()
  if (platformDescriptor) Object.defineProperty(window.navigator, 'platform', platformDescriptor)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

test('#5435 build-time Vite flags use static property reads', () => {
  vi.stubEnv('VITE_DESIGN_HDR', '1')
  vi.stubEnv('VITE_DESIGN_MIPS', '0')
  expect(buildRenderFlagValue('VITE_DESIGN_HDR')).toBe('1')
  expect(buildRenderFlagValue('VITE_DESIGN_MIPS')).toBe('0')
  expect(buildRenderFlagValue('VITE_DESIGN_IMAGE_ATLAS')).toBeUndefined()
})

test('#5435 Labs reflects host HDR + Rust kernel policy and never claims immediate reload', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  ;(window as unknown as { coreDesktop: unknown }).coreDesktop = {
    version: 1,
    renderPolicy: Object.freeze({
      cpuOnly: false,
      hdrDisplay: true,
      rustKernelFlags: Object.freeze({
        FUTUREOX_CUDA_PREVIEW: true,
        FUTUREOX_LINE_BASIS_STRICT: false,
        FUTUREOX_PARALLEL_TILE_GEOMETRY: false,
      }),
    }),
  }
  editor = new Editor(blank('Settings Labs 5435'))
  await act(async () => root!.render(<SettingsDialog editor={editor!} initialSection="labs" onClose={() => {}} desktop />))
  const panel = document.querySelector<HTMLElement>('[data-testid="sketch-labs-settings-panel"]')!
  const hdr = panel.querySelector<HTMLInputElement>('[data-testid="sketch-lab-hdr"]')!
  expect(hdr.checked).toBe(true)
  expect(hdr.disabled).toBe(true)
  expect(panel.querySelector('[data-testid="sketch-lab-hdr"]')?.closest('.settings-control')?.textContent).toContain('Locked by desktop host launch policy')
  const flag = (name: string) => panel.querySelector<HTMLElement>(`[data-testid="sketch-labs-flag-list"] [data-flag="${name}"]`)!
  expect(flag('VITE_DESIGN_HDR').dataset.enabled).toBe('true')
  expect(flag('VITE_DESIGN_HDR').textContent).toContain('Enabled')
  for (const name of RUST_KERNEL_OPT_IN_FLAGS) {
    const row = flag(name)
    expect(row.dataset.enabled).toBe(name === 'FUTUREOX_CUDA_PREVIEW' ? 'true' : 'false')
    expect(row.textContent).toContain(name === 'FUTUREOX_CUDA_PREVIEW' ? 'Enabled' : 'Off')
  }
  expect(document.querySelector('.settings-dialog')!.textContent).not.toContain('Changes apply immediately')
  expect(document.querySelector('.settings-dialog .settings-status')!.textContent).toContain('reloading the window')

  const restore = [...document.querySelectorAll<HTMLButtonElement>('.settings-footer button')]
    .find(button => button.textContent === 'Restore preference defaults')!
  await act(async () => restore.click())
  const status = document.querySelector('.settings-dialog .settings-status')!.textContent ?? ''
  expect(status).toContain('Preference defaults restored')
  expect(status).toContain('reloading the window')
  expect(status).not.toContain('Changes apply immediately')
})

test('#5435 Sketch toolbar and canvas variant hints follow an explicit shortcut profile', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en', sketchCommandBar: 'Mod+Alt+K' })
  shortcutPreference.setMode('sketch-like')
  editor = new Editor(blank('Hints 5435'))
  const noop = () => {}
  const renderTools = async () => act(async () => {
    root!.render(<SketchWindowTools editor={editor!} disabled={false} onPresets={noop} onImages={noop}
      onSystems={noop} onShapeBuilder={noop} onSection={noop} onEditText={noop}
      onToggleAgents={noop} onStartAgentSession={noop} />)
  })
  await renderTools()
  const commandSearch = () => document.querySelector<HTMLButtonElement>('.command-search-trigger')!
  const agents = () => document.querySelector<HTMLButtonElement>('[data-testid="sketch-agents-toggle"]')!
  expect(commandSearch().dataset.tooltip).toContain('⌥⌘K')
  expect(agents().dataset.tooltip).toContain('⌃J')

  await act(async () => { shortcutPreference.setMode('figma-like') })
  expect(commandSearch().dataset.tooltip).toBe(`${commandSearch().getAttribute('aria-label')} (⌘K)`)
  expect(agents().dataset.tooltip).toBe(agents().getAttribute('aria-label'))

  const doc = blank('Variant hint 5435')
  const componentSet = node('section', 0, 0, 220, 120)
  componentSet.componentSet = true
  const variantSource = node('frame', 10, 10, 80, 60)
  variantSource.component = { variants: { State: 'Default' }, properties: {} }
  componentSet.children = [variantSource.id]
  doc.nodes = { [componentSet.id]: componentSet, [variantSource.id]: variantSource }
  doc.pages[0].children = [componentSet.id]
  editor.dispose()
  editor = new Editor(doc)
  editor.select([componentSet.id])
  const renderActions = async () => act(async () => {
    root!.render(<CanvasSelectionFloatingActions editor={editor!} node={componentSet} matrix={[1, 0, 0, 1, 0, 0]}
      uiMode="sketch" locale="en" displayView={{ x: 0, y: 0, zoom: 1 }} size={{ width: 800, height: 600 }} onRestoreFocus={noop} />)
  })
  await renderActions()
  const variant = () => document.querySelector<HTMLButtonElement>('[data-sketch-add-variant]')!
  expect(variant().title).toContain('⌥⌘K')
  await act(async () => { shortcutPreference.setMode('sketch-like') })
  expect(variant().title).toContain('⌘Y')
})

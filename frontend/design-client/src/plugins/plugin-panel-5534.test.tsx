// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { buildSketchManifestAdmission } from '../../../design-desktop/src/sketch-manifest-admission.mjs'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const grant = '00000000-0000-4000-8000-000000005534'
let root: Root | undefined
let mount: HTMLDivElement | undefined
const editors: Editor[] = []

function fixtureAdmission() {
  const commands: Record<string, unknown>[] = []
  for (let i = 0; i < 291; i++) {
    const n = String(i + 1).padStart(3, '0')
    commands.push({
      name: i < 5 ? ['Unlock All Layers', 'Clear Layer Name', 'Text Layers', 'Copy Layer Position and Size', 'Change Menu Language'][i] : `Automation Command ${n}`,
      identifier: i < 5 ? ['unlock_all_layers', 'clear_layer_name', 'select_layers_by_type_text', 'copy_layer_position_and_size', 'change_language'][i] : `automation_command_${n}`,
      script: 'Shared/run.js',
      icon: 'icon_runner.png',
    })
  }
  const manifest = {
    name: 'Automate Sketch',
    description: 'Local automation commands for Sketch — 293-entry #5534 UI fixture. '.repeat(18),
    author: 'ashung',
    version: '96.3.20230530',
    identifier: 'com.ashung.hung.automate_sketch',
    commands,
  }
  const text = JSON.stringify(manifest, null, 2)
  const admitted = buildSketchManifestAdmission(manifest, { originalManifestBytes: new TextEncoder().encode(text).byteLength })
  expect(admitted.ok).toBe(true)
  if (!admitted.ok) throw new Error(admitted.message)
  expect(new TextEncoder().encode(admitted.manifestText).byteLength).toBeLessThanOrEqual(64 * 1024)
  return admitted
}

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'sketch' })
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  if (root) await act(async () => { root?.unmount() })
  root = undefined
  mount?.remove()
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

test('#5534 PluginPanel pages the bounded Sketch command index with clear subset UX and runs a second-page command', async () => {
  const admitted = fixtureAdmission()
  const reads: string[][] = []
  const script = `var onRun = function(context) { figma.closePlugin('ran:' + context.command.identifier()) }`
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [{
          grant,
          manifestText: admitted.manifestText,
          manifestPath: 'Contents/Sketch/manifest.json',
          sketchFiles: ['Shared/run.js'],
          sketchCommandIndex: admitted.index,
          sketchCommandSubset: admitted.subset,
        }],
      }),
      read: async ({ paths }: { paths: string[] }) => {
        reads.push(paths)
        return { status: 'ok' as const, files: Object.fromEntries(paths.map(path => [path, path === 'Shared/run.js' ? script : ''])) }
      },
      storage: {
        begin: async () => ({ status: 'ok' as const, token: 'lease' }),
        call: async (request: { operation?: { kind?: string } }) => ({
          status: 'ok' as const,
          value: request.operation?.kind === 'keys' ? [] : null,
        }),
        end: async () => ({ status: 'ok' as const }),
      },
      openUi: async () => ({ status: 'ok' as const }),
      closeUi: async () => ({ status: 'ok' as const }),
      postUi: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
      onUiNotice: () => () => {},
    },
  } as unknown as DesktopBridge
  const editor = new Editor(blank('Large manifest panel #5534'))
  editors.push(editor)
  await act(async () => { root?.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
  await vi.waitFor(() => expect(document.body.textContent).toContain('Automate Sketch'))
  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('.plugin-command-list')).toBeTruthy())

  const note = document.querySelector('[data-testid="plugin-sketch-command-subset"]')
  expect(note?.textContent).toContain('291')
  expect(note?.textContent).toContain('64 KiB')
  expect(note?.textContent).toContain('40')
  expect(document.querySelector('[data-testid="plugin-command-page"]')?.textContent).toContain('page 1 of 8')
  expect(document.querySelectorAll('.plugin-command-list ul button')).toHaveLength(40)
  expect(document.querySelector('.plugin-command-list')?.textContent).toContain('Unlock All Layers')
  expect(document.querySelector('.plugin-command-list')?.textContent).not.toContain('Automation Command 041')

  const next = document.querySelector<HTMLButtonElement>('[data-testid="plugin-command-page-next"]')
  expect(next?.disabled).toBe(false)
  await act(async () => { next?.click() })
  await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-command-page"]')?.textContent).toContain('page 2 of 8'))
  const secondPage = [...document.querySelectorAll<HTMLButtonElement>('.plugin-command-list ul button')]
  expect(secondPage.some(item => item.textContent === 'Automation Command 041')).toBe(true)
  const prev = document.querySelector<HTMLButtonElement>('[data-testid="plugin-command-page-prev"]')
  expect(prev?.disabled).toBe(false)
  const chosen = secondPage.find(item => item.textContent === 'Automation Command 041')
  await act(async () => { chosen?.click() })
  await vi.waitFor(() => {
    expect(reads.some(paths => paths.includes('Shared/run.js'))).toBe(true)
    expect(document.querySelector('[role="status"]')?.textContent).toBe('ran:automation_command_041')
  })
  expect(document.querySelector('[role="alert"]')?.textContent ?? '').toBe('')
})

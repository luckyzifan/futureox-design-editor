// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge } from '../desktop'
import { Editor } from '../engine'
import { interfacePreference } from '../interface-preference'
import { blank } from '../model'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const grant = '11111111-1111-4111-8111-111111111522'
let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined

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
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

function button(label: string) {
  return [...document.querySelectorAll('button')].find(item => item.textContent === label) as HTMLButtonElement | undefined
}

test('#5221 failed run keeps the installed row retry and remove controls enabled', async () => {
  const manifestText = JSON.stringify({
    name: 'Document Statistics Sample', id: 'document-statistics-sample', api: '1.0.0',
    main: 'code.js', editorType: ['figma', 'figjam'], networkAccess: { allowedDomains: ['none'] },
  })
  let reads = 0
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async () => {
        reads += 1
        return {
          status: 'ok' as const,
          files: {
            'code.js': reads === 1
              ? "throw new Error('Plugin exceeded 20000 host calls')"
              : "figma.closePlugin('retried')",
          },
        }
      },
      remove: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  const current = new Editor(blank('Failed run row'))
  editor = current

  await act(async () => { root?.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />) })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  const run = button('Run')
  expect(run).toBeTruthy()
  await act(async () => { run?.click() })
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('Plugin exceeded 20000 host calls'))
  expect(button('Run')?.disabled).toBe(false)
  expect(button('Remove')?.disabled).toBe(false)
  expect(button('Stop plugin')?.disabled).toBe(true)

  // The failed row can be launched again without reopening the panel.
  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe('retried'))
  expect(reads).toBe(2)
})

test('#5221 UI open failure stops the run and keeps row controls available', async () => {
  const manifestText = JSON.stringify({
    name: 'Stats With UI', id: 'local.stats-ui', api: '1.0.0',
    main: 'code.js', ui: 'ui.html', editorType: ['figma'],
  })
  const desktop = {
    plugins: {
      list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
      read: async () => ({ status: 'ok' as const, files: { 'code.js': 'figma.showUI(__html__)', 'ui.html': '<p>Stats UI</p>' } }),
      openUi: async () => ({ status: 'error' as const, code: 'PLUGIN_UI_LOAD_FAILED', message: 'Plugin exceeded 20000 host calls' }),
      closeUi: async () => ({ status: 'ok' as const }),
      remove: async () => ({ status: 'ok' as const }),
      onUiMessage: () => () => {},
      onUiClosed: () => () => {},
    },
  } as unknown as DesktopBridge
  const current = new Editor(blank('Failed UI open row'))
  editor = current

  await act(async () => { root?.render(<PluginPanel editor={current} desktop={desktop} onClose={() => {}} />) })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
  await act(async () => { button('Run')?.click() })
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('Plugin exceeded 20000 host calls'))
  expect(button('Run')?.disabled).toBe(false)
  expect(button('Remove')?.disabled).toBe(false)
  expect(button('Stop plugin')?.disabled).toBe(true)
})

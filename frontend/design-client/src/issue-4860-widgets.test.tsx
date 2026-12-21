// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import type { DesktopBridge } from './desktop'
import { interfacePreference } from './interface-preference'
import { WidgetCatalog } from './plugins/WidgetCatalog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | undefined
let host: HTMLDivElement | undefined

beforeEach(() => {
  interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

test('#4860 WidgetCatalog tolerates a corrupt manifest beside a valid widget', async () => {
  const valid = JSON.stringify({
    name: 'Good Widget', id: 'widget.good', api: '1.0.0', main: 'code.js',
    editorType: ['figma'], containsWidget: true, widgetApi: '1.0.0',
  })
  const desktop = {
    plugins: {
      list: async () => ({
        status: 'ok' as const,
        plugins: [
          { grant: '00000000-0000-4000-8000-000000000011', manifestText: '{broken' },
          { grant: '00000000-0000-4000-8000-000000000012', manifestText: valid },
        ],
      }),
    },
  } as unknown as DesktopBridge
  await act(async () => {
    root!.render(<WidgetCatalog desktop={desktop} onOpenPlugins={() => {}} onClose={() => {}} />)
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(document.querySelectorAll('.plugin-local-list li')).toHaveLength(1)
  expect(document.body.textContent).toContain('Good Widget')
  expect(document.body.textContent).not.toContain('could not load')
})

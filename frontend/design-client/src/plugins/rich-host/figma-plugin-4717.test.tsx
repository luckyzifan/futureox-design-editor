// @vitest-environment jsdom
import { act } from 'react'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopBridge } from '../../desktop'
import { Editor } from '../../engine'
import { interfacePreference } from '../../interface-preference'
import { blank } from '../../model'
import { PluginPanel } from '../PluginPanel'
import { parsePluginManifest } from './manifest'
import { openPlugin } from './runtime'

const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.reset()
})
function makeEditor(doc = blank('Plugin 4717')) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

describe('#4717 plugin runtime and panel regressions', () => {
  it('Tailwind-style ADD_COLORS creates local paint styles and closes the plugin cleanly', async () => {
    const editor = makeEditor()
    const colors = Array.from({ length: 84 }, (_, index) => ({
      name: `tailwind/color-${index}`,
      value: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
    }))
    const closes: string[] = []
    const uiStates: string[] = []
    const run = await openPlugin(editor, {
      manifest: parsePluginManifest({
        name: 'Tailwind CSS', id: 'local.tailwind.css', api: '1.0.0', main: 'code.js', ui: 'ui.html',
        editorType: ['figma'], networkAccess: { allowedDomains: ['none'] },
      }),
      main: `
        let styles = []
        figma.showUI(__html__, { width: 300, height: 290 })
        styles = figma.getLocalPaintStyles().map(style => style)
        figma.ui.onmessage = pluginMessage => {
          const { type, payload } = pluginMessage
          if (type === 'ADD_COLORS') {
            for (const { name, value } of payload.config) {
              const style = figma.createPaintStyle()
              style.name = name
              style.paints = [{ type: 'SOLID', color: { r: value.r, g: value.g, b: value.b }, opacity: value.a }]
            }
          }
          figma.closePlugin()
        }
      `,
      ui: '<p>Tailwind CSS</p>',
    }, {
      onUi: ui => uiStates.push(ui.html),
      onClose: message => closes.push(message),
    })
    expect(run.closed).toBe(false)
    expect(uiStates).toEqual(['<p>Tailwind CSS</p>'])
    await run.deliver({
      type: 'ADD_COLORS',
      payload: { prefix: '', config: colors, overrideStyles: false, addSpaces: false },
    })
    expect(run.closed).toBe(true)
    expect(closes).toEqual([''])
    const styles = Object.values(editor.state.doc.designSystem?.styles ?? {})
    expect(styles).toHaveLength(84)
    expect(styles.every(style => style.kind === 'paint')).toBe(true)
    expect(styles.map(style => style.name)).toContain('tailwind/color-0')
    expect(styles.map(style => style.name)).toContain('tailwind/color-83')
    const first = styles.find(style => style.name === 'tailwind/color-0')!
    expect(first.kind).toBe('paint')
    if (first.kind === 'paint') {
      const paints = first.value as Array<Record<string, unknown>>
      expect(paints[0]).toMatchObject({ kind: 'solid', opacity: 1 })
    }
  })

  it('Stop closes the UI and re-enables load entries even if closeUi rejects, and rejected UI messages surface a clear error', async () => {
    const { createRoot } = await import('react-dom/client')
    const mount = document.createElement('div')
    document.body.append(mount)
    const root = createRoot(mount)
    const editor = makeEditor()
    const grant = '00000000-0000-4000-8000-000000004717'
    const manifestText = JSON.stringify({
      name: 'Tailwind CSS', id: 'local.tailwind.css', api: '1.0.0', main: 'code.js', ui: 'ui.html', editorType: ['figma'],
    })
    let closeUiCalls = 0
    const pick = vi.fn(async () => ({ status: 'cancelled' as const }))
    const pickArchive = vi.fn(async () => ({ status: 'cancelled' as const }))
    let noticeListener: ((notice: { kind: 'message-rejected' | 'network-blocked' | 'download-saved' | 'download-cancelled' | 'download-rejected'; filename?: string }) => void) | null = null
    const desktop = {
      plugins: {
        list: async () => ({ status: 'ok' as const, plugins: [{ grant, manifestText }] }),
        read: async () => ({
          status: 'ok' as const,
          files: { 'code.js': 'figma.showUI(__html__, { width: 300, height: 290 })', 'ui.html': '<p>Tailwind CSS</p>' },
        }),
        pick,
        pickArchive,
        openUi: async () => ({ status: 'ok' as const }),
        postUi: async () => ({ status: 'ok' as const }),
        closeUi: async () => {
          closeUiCalls += 1
          throw new Error('window close IPC failed')
        },
        resizeUi: async () => ({ status: 'ok' as const }),
        setUiVisible: async () => ({ status: 'ok' as const }),
        onUiMessage: () => () => {},
        onUiClosed: () => () => {},
        onUiNotice: (callback: NonNullable<typeof noticeListener>) => {
          noticeListener = callback
          return () => { if (noticeListener === callback) noticeListener = null }
        },
        onLaunch: () => () => {},
      },
    } as unknown as DesktopBridge
    try {
      interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
      await act(async () => { root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
      await vi.waitFor(() => expect(document.body.textContent).toContain('Tailwind CSS'))
      const runBtn = [...document.querySelectorAll('button')].find(button => button.textContent === '运行') as HTMLButtonElement
      await act(async () => { runBtn.click() })
      await vi.waitFor(() => expect(document.body.textContent).toContain('插件界面在单独的沙箱窗口中打开。'))

      const stopBtn = [...document.querySelectorAll('button')].find(button => button.textContent === '停止插件') as HTMLButtonElement
      const loadFolderBtn = [...document.querySelectorAll('button')].find(button => button.textContent === '加载插件文件夹…') as HTMLButtonElement
      const loadArchiveBtn = [...document.querySelectorAll('button')].find(button => button.textContent === '加载插件压缩包…') as HTMLButtonElement
      // Import entries remain available while a session runs. Cancelling a
      // picker must not close the active UI or leave Stop unusable.
      expect(loadFolderBtn.disabled).toBe(false)
      expect(loadArchiveBtn.disabled).toBe(false)
      const priorCloseCalls = closeUiCalls
      await act(async () => { loadFolderBtn.click() })
      expect(pick).toHaveBeenCalledOnce()
      await act(async () => { loadArchiveBtn.click() })
      expect(pickArchive).toHaveBeenCalledOnce()
      expect(closeUiCalls).toBe(priorCloseCalls)
      expect(stopBtn.disabled).toBe(false)
      expect(document.body.textContent).toContain('插件界面在单独的沙箱窗口中打开。')
      const beforeCalls = closeUiCalls
      await act(async () => { stopBtn.click() })
      expect(closeUiCalls).toBeGreaterThan(beforeCalls)
      expect(document.querySelector('[data-testid="plugin-stop-btn"]')).toBeNull()
      expect(document.querySelector('.plugin-panel')?.getAttribute('data-running')).toBe('false')
      expect(loadFolderBtn.disabled).toBe(false)
      expect(loadArchiveBtn.disabled).toBe(false)
      expect(document.body.textContent).not.toContain('插件界面在单独的沙箱窗口中打开。')

      await act(async () => { noticeListener?.({ kind: 'message-rejected' }) })
      expect(document.querySelector('[role="alert"]')?.textContent).toContain('插件界面发送了宿主无法处理的消息')
    } finally {
      await act(async () => root.unmount())
      mount.remove()
    }
  })
})

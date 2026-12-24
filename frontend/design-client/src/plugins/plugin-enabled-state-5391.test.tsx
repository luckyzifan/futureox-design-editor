import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import { installDom, installTestGlobals } from '../test-dom'
import { PluginPanel } from './PluginPanel'
import { interfacePreference } from '../interface-preference'
import { Editor } from '../engine'
import { blank } from '../model'
import type { DesktopBridge } from '../desktop'
import { acceptedDeclaredPlugins, acceptedDeclaredPluginsForHost } from './catalog'

test('actual desktop IPC host and mounted manager disable, reject launch, reenable and run in both layouts', async () => {
  const { createDesktopPluginHost } = await import(new URL('../../../design-desktop/src/ipc-plugin-handlers.mjs', import.meta.url).href)
  const temp = await mkdtemp(path.join(tmpdir(), 'qa-plugin-enabled-ui-'))
  const profile = path.join(temp, 'profile')
  let selected = path.join(temp, 'plugin')
  await mkdir(selected, { recursive: true })
  await writeFile(path.join(selected, 'manifest.json'), JSON.stringify({ id: 'qa.5391.ui', name: 'QA Enable State', main: 'code.js', api: '1.0.0', editorType: ['figma'] }))
  await writeFile(path.join(selected, 'code.js'), "figma.closePlugin('enabled and executed')")
  const handlers = new Map<string, (v?: any) => Promise<any>>()
  const changed = new Set<() => void>()
  const win = { isDestroyed: () => false, webContents: { send(channel: string) { if (channel === 'design-desktop:plugins-changed') for (const callback of changed) callback() } } }
  const host = createDesktopPluginHost({
    app: { getPath: () => profile }, BrowserWindow: class {},
    dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [selected] }) }, ipcMain: { on() {}, handle() {} }, session: {},
    here: profile, register: (key: string, callback: (v?: any) => Promise<any>) => handlers.set(key, callback),
    sqliteCodec: null, getBackend: () => ({ request: async () => [] }), getWindow: () => win, getProfileRoot: () => profile,
    getInterfaceLocale: () => 'en', getInterfaceMode: () => interfacePreference.getSnapshot().uiMode,
    isRendererReady: () => true, isClosingOrQuitting: () => false, isQuitRequested: () => false,
    rebuildApplicationMenu() {}, sendCommand() {},
  })
  const dom = installDom(['window','document','navigator','HTMLElement','HTMLInputElement','HTMLTextAreaElement','HTMLCanvasElement','Element','Node','Event','MouseEvent','KeyboardEvent','FocusEvent','localStorage'])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
  })
  interfacePreference.set({ uiMode: 'figma', locale: 'en' })
  const editor = new Editor(blank())
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  let reads = 0
  const request = (name: string, value?: unknown) => {
    const callback = handlers.get(name)
    if (!callback) throw new Error('Missing IPC ' + name)
    return callback(value)
  }
  const desktop = { plugins: {
    list: () => request('plugins-list'),
    read: (v: unknown) => { reads += 1; return request('plugins-read', v) },
    // Exercise catalog refresh arriving before the enable/disable IPC reply.
    // The real native host changes registry state first; only test transport
    // delays the Sketch reply so the button must be ready before the next click.
    setEnabled: async (v: unknown) => {
      const result = await request('plugins-set-enabled', v)
      if (interfacePreference.getSnapshot().uiMode === 'sketch') await new Promise(resolve => setTimeout(resolve, 250))
      return result
    },
    remove: (v: unknown) => request('plugins-remove', v),
    closeUi: () => Promise.resolve({ status: 'ok' }),
    onUiMessage: () => () => {}, onUiClosed: () => () => {}, onLaunch: () => () => {},
    onChanged: (callback: () => void) => { changed.add(callback); return () => changed.delete(callback) },
  } } as unknown as DesktopBridge
  const button = (text: string) => [...mount.querySelectorAll('button')].find(button => button.textContent === text)
  const click = async (text: string) => {
    await vi.waitFor(() => expect(button(text)?.disabled).toBe(false))
    await act(async () => { const target = button(text); expect(target?.disabled).toBe(false); target?.click() })
  }
  try {
    const picked = await request('plugins-pick')
    await act(async () => root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />))
    await vi.waitFor(() => expect(button('Disable')).toBeTruthy())
    await click('Disable')
    await vi.waitFor(() => expect(button('Enable')).toBeTruthy())
    expect(button('Run')?.disabled).toBe(true)
    await vi.waitFor(() => {
      const remove = mount.querySelector<HTMLButtonElement>('[data-testid="plugin-remove-qa.5391.ui"]')
      expect(remove?.disabled).toBe(false)
      expect(button('Run')?.disabled).toBe(true)
    })
    expect(reads).toBe(0)
    const list = (await request('plugins-list')).plugins
    expect(acceptedDeclaredPlugins(list)).toHaveLength(0)
    expect(acceptedDeclaredPluginsForHost(list, 'figma')[0].disabled).toBe(true)
    await act(async () => root.render(<PluginPanel editor={editor} desktop={desktop} launch={{ token: 1, grant: picked.grant }} onClose={() => {}} />))
    await vi.waitFor(() => expect(mount.querySelector('[role="alert"]')?.textContent).toContain('disabled'))
    expect(reads).toBe(0)
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }); root.render(<PluginPanel editor={editor} desktop={desktop} onClose={() => {}} />) })
    // A disabled Figma plugin stays out of the Sketch catalog.
    await vi.waitFor(() => expect(button('Enable')).toBeUndefined())
    expect(button('Run')).toBeUndefined()
    await act(async () => { interfacePreference.set({ uiMode: 'figma' }) })
    await vi.waitFor(() => expect(button('Enable')).toBeTruthy())
    expect(button('Run')?.disabled).toBe(true)
    await click('Enable')
    await vi.waitFor(() => { expect(button('Disable')?.disabled).toBe(false); expect(button('Run')?.disabled).toBe(false) })
    await click('Run')
    await vi.waitFor(() => expect(mount.querySelector('[role="status"]')?.textContent).toContain('enabled and executed'))
    expect(reads).toBe(1)
    await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
    expect(button('Run')).toBeUndefined()
    // Real upstream Sketch Hello World built package: disable before launch,
    // then re-enable and assert its actual document edit (not only loading).
    selected = fileURLToPath(new URL('../../../../testing/fixtures/regression/plugin-compat-20261219/sketch/hello-world/plugin.sketchplugin', import.meta.url))
    await act(async () => { await request('plugins-pick') })
    const toggle = () => mount.querySelector<HTMLButtonElement>('[data-testid="plugin-toggle-enabled-com.sketchapp.examples.helloworld"]')
    const sketchRun = () => [...(toggle()?.closest('li')?.querySelectorAll('button') ?? [])].find(item => item.textContent === 'Run')
    await vi.waitFor(() => { expect(toggle()?.textContent).toBe('Disable'); expect(toggle()?.disabled).toBe(false) })
    await act(async () => toggle()?.click())
    await vi.waitFor(() => { expect(toggle()?.textContent).toBe('Enable'); expect(toggle()?.disabled).toBe(false) })
    expect(sketchRun()?.disabled).toBe(true)
    expect(Object.values(editor.state.doc.nodes).some(node => node.kind === 'text' && node.text === 'Hello World')).toBe(false)
    await act(async () => toggle()?.click())
    await vi.waitFor(() => { expect(toggle()?.textContent).toBe('Disable'); expect(toggle()?.disabled).toBe(false) })
    await vi.waitFor(() => expect(sketchRun()?.disabled).toBe(false))
    await act(async () => sketchRun()?.click())
    await vi.waitFor(() => expect(Object.values(editor.state.doc.nodes).some(node => node.kind === 'text' && node.text === 'Hello World')).toBe(true))

  } finally {
    await act(async () => root.unmount()); editor.dispose(); mount.remove(); host.onWindowClosed(); await host.closeWatcher()
    interfacePreference.reset(); dom.window.close(); vi.unstubAllGlobals()
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 })
  }
}, 15000)

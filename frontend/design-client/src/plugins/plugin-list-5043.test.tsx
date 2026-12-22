// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
// @ts-expect-error Desktop MJS is executed directly in this integration test.
import { createPluginDirectoryHost, LOCAL_PLUGIN_ENABLE_LIMIT, scanDeclaredPlugins } from '../../../design-desktop/src/plugin-package.mjs'
import { Editor } from '../engine'
import { blank } from '../model'
import type { DesktopBridge } from '../desktop'
import { interfacePreference } from '../interface-preference'
import { resetFigmaDevMode } from '../figma-dev-mode'
import { acceptedDeclaredPlugins, PLUGIN_HOST_EDITOR_TYPES } from './catalog'
import { PluginPanel } from './PluginPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function fixture(count: number) {
  const dir = await mkdtemp(join(tmpdir(), 'futureox-plugin-list-'))
  for (let i = 0; i < count; ++i) {
    const folder = join(dir, String(i).padStart(3, '0'))
    await mkdir(folder)
    const editorType = i === 0 ? ['figjam'] : i === 1 ? ['dev'] : ['figma']
    await writeFile(join(folder, 'manifest.json'), JSON.stringify({
      id: `local.list.${i}`, name: `Plugin ${i}`, api: '1.0.0', main: 'code.js', editorType,
    }))
    await writeFile(join(folder, 'code.js'), `figma.showUI('<p>Plugin ${i} started</p>')`)
  }
  return dir
}

test.each([32, 33, 64])('renderer keeps every granted package at desktop count %i', async count => {
  const dir = await fixture(count)
  try {
    const scan = await scanDeclaredPlugins(dir)
    expect(scan.plugins).toHaveLength(count)
    expect(scan.truncated).toBe(false)
    const host = createPluginDirectoryHost()
    const enabled = host.enableDeclared(scan.plugins)
    const accepted = acceptedDeclaredPlugins(enabled, PLUGIN_HOST_EDITOR_TYPES)
    expect(accepted.map(p => p.id)).toEqual(enabled.map((p: {id:string}) => p.id))
    expect(acceptedDeclaredPlugins(enabled, 'figma')).toHaveLength(count - 2)
    expect(acceptedDeclaredPlugins(enabled, 'dev').map(p => p.id)).toEqual(['local.list.1'])
    expect(acceptedDeclaredPlugins(enabled, 'figjam').map(p => p.id)).toEqual(['local.list.0'])
    expect(accepted.every(p => !Object.hasOwn(p, 'root'))).toBe(true)
    expect(LOCAL_PLUGIN_ENABLE_LIMIT).toBe(64)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('all 64 real desktop grants remain bounded; invalid renderer records do not consume capacity', async () => {
  const dir = await fixture(65)
  try {
    const host = createPluginDirectoryHost()
    const scan = await scanDeclaredPlugins(dir)
    expect(scan.truncated).toBe(true)
    const enabled = host.enableDeclared(scan.plugins)
    expect(enabled).toHaveLength(64)
    const extra = {...enabled[63], grant:'00000000-0000-4000-8000-000000000001'}
    const accepted = acceptedDeclaredPlugins([null, {grant:'bad', manifestText:'{}'}, enabled[0], ...enabled, extra], PLUGIN_HOST_EDITOR_TYPES)
    expect(accepted.map(p => p.grant)).toEqual(enabled.map((p: {grant:string}) => p.grant))
  } finally { await rm(dir, { recursive:true, force:true }) }
})

test.each([33, 64])('installed panel shows and executes last granted plugin at count %i', async count => {
  const dir = await fixture(count)
  const mount = document.createElement('div')
  document.body.append(mount)
  const root = createRoot(mount)
  interfacePreference.set({locale:'en',uiMode:'figma'})
  const editor = new Editor(blank('Installed list fixture'))
  const host = createPluginDirectoryHost()
  const ui = vi.fn(async (_:unknown) => ({status:'ok' as const}))
  const scan = await scanDeclaredPlugins(dir)
  const enabled = host.enableDeclared(scan.plugins)
  const desktop = {plugins:{
    list:async () => ({status:'ok',plugins:enabled}),
    read:async ({grant,paths}:{grant:string;paths:string[]})=>({status:'ok',...await host.read(grant,paths)}),
    openUi:ui,closeUi:async()=>({status:'ok'}),onUiMessage:()=>()=>{},onUiClosed:()=>()=>{},
  }} as unknown as DesktopBridge
  try {
    await act(async()=>{root.render(<PluginPanel editor={editor} desktop={desktop} onClose={()=>{}}/>)})
    await act(async()=>{await vi.waitFor(()=>expect(mount.querySelectorAll('.plugin-local-list li')).toHaveLength(count-2))})
    const last = [...mount.querySelectorAll('.plugin-local-list li')].find(li=>li.querySelector('span')?.textContent===`Plugin ${count-1}`)
    expect(last).toBeTruthy()
    await act(async()=>{(last!.querySelector('button') as HTMLButtonElement).click(); await vi.waitFor(()=>expect(ui).toHaveBeenCalledWith(expect.objectContaining({html:`<p>Plugin ${count-1} started</p>` })))})
  } finally {
    await act(async()=>root.unmount())
    editor.dispose()
    mount.remove()
    interfacePreference.reset()
    resetFigmaDevMode()
    await rm(dir,{recursive:true,force:true})
  }
})

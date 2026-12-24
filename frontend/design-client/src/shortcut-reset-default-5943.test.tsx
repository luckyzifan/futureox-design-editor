import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect,test,vi } from 'vitest'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { interfacePreference,DEFAULT_SKETCH_COMMAND_BAR } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { applyShortcutOverride } from './shortcut-customization'
import type { ShortcutContext } from './shortcut-profiles'
for(const mode of ['figma','sketch'] as const)for(const locale of ['en','zh-CN'] as const)test('default shortcut self-record and reset all '+mode+' '+locale,async()=>{
 const dom=installDom(['window','document','navigator','HTMLElement','HTMLButtonElement','HTMLInputElement','Node','Event','KeyboardEvent','StorageEvent','localStorage'])
 installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true})
 Object.defineProperty(navigator,'platform',{configurable:true,value:'Linux x86_64'})
 localStorage.clear();interfacePreference.reset();shortcutPreference.reset()
 interfacePreference.set({uiMode:mode,locale})
 const mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
 try{
  await act(async()=>root.render(<KeyboardProfileSettings/>))
  const btn=()=>mount.querySelector<HTMLButtonElement>('[data-testid="shortcut-edit-duplicate"]')!
  const row=()=>mount.querySelector<HTMLElement>('[data-shortcut-command="duplicate"]')!
  expect(btn()).not.toBeNull()
  async function record(key:string,extras:KeyboardEventInit={}){await act(async()=>btn().click());await act(async()=>btn().dispatchEvent(new KeyboardEvent('keydown',{key,code:'Key'+key.toUpperCase(),ctrlKey:true,bubbles:true,cancelable:true,...extras})))}
  await record('d')
  const defaultClean=interfacePreference.getSnapshot().shortcutOverrides.duplicate===undefined&&row().dataset.customized===undefined
  expect(defaultClean,'recording built-in chord should not persist override').toBe(true)
  await record('9',{altKey:true,shiftKey:true,code:'Digit9'})
  expect(interfacePreference.getSnapshot().shortcutOverrides.duplicate).toBe('Mod+Alt+Shift+9')
  await record('d')
  expect(interfacePreference.getSnapshot().shortcutOverrides.duplicate).toBeUndefined()
  expect(row().dataset.customized).toBeUndefined()
  await record('9',{altKey:true,shiftKey:true,code:'Digit9'})
  await act(async()=>interfacePreference.set({shortcutOverrides:{...interfacePreference.getSnapshot().shortcutOverrides,group:'Mod+Alt+Shift+8'},sketchCommandBar:'Mod+/',rememberViewport:true}))
  const reset=mount.querySelector<HTMLButtonElement>('[data-testid="shortcut-reset-all"]')
  expect(reset,'one-click reset all should be rendered').not.toBeNull()
  expect(reset!.disabled).toBe(false)
  await act(async()=>reset!.click())
  expect(interfacePreference.getSnapshot().shortcutOverrides).toEqual({})
  expect(interfacePreference.getSnapshot().sketchCommandBar).toBe(DEFAULT_SKETCH_COMMAND_BAR)
  expect(interfacePreference.getSnapshot().rememberViewport).toBe(true)
  expect(interfacePreference.getSnapshot().uiMode).toBe(mode)
  expect(row().dataset.customized).toBeUndefined()
  expect(reset!.disabled).toBe(true)
 }finally{await act(async()=>root.unmount());interfacePreference.reset();shortcutPreference.reset();dom.window.close();vi.unstubAllGlobals();vi.restoreAllMocks()}
},60000)

test('restoring a default chord cannot steal another custom command',()=>{
 const dom=installDom(['window','document','navigator','localStorage'])
 try{
  interfacePreference.reset()
  const ctx:ShortcutContext={platform:'linux',profile:'figma-like',uiMode:'figma'}
  expect(applyShortcutOverride('duplicate','Mod+Alt+Shift+9',ctx).ok).toBe(true)
  expect(applyShortcutOverride('group','Mod+D',ctx).ok).toBe(true)
  expect(applyShortcutOverride('duplicate','Mod+D',ctx)).toEqual({ok:false,reason:'conflict',command:'group'})
  expect(interfacePreference.getSnapshot().shortcutOverrides).toEqual({duplicate:'Mod+Alt+Shift+9',group:'Mod+D'})
 }finally{interfacePreference.reset();dom.window.close();vi.unstubAllGlobals();vi.restoreAllMocks()}
})

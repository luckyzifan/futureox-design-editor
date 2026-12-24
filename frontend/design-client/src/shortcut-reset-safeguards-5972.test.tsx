import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect,test,vi } from 'vitest'
import { installDom,installTestGlobals } from './test-dom'
import { KeyboardProfileSettings } from './KeyboardProfileSettings'
import { interfacePreference,DEFAULT_SKETCH_COMMAND_BAR } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { shortcutBindings,type ShortcutContext } from './shortcut-profiles'
import { applyShortcutOverride } from './shortcut-customization'
const sketch:ShortcutContext={profile:'sketch-like',platform:'linux',uiMode:'sketch',desktop:true}
function setup(){const dom=installDom(['window','document','navigator','HTMLElement','HTMLButtonElement','HTMLInputElement','Node','Event','KeyboardEvent','StorageEvent','localStorage']);installTestGlobals({IS_REACT_ACT_ENVIRONMENT:true});Object.defineProperty(navigator,'platform',{configurable:true,value:'Linux x86_64'});localStorage.clear();interfacePreference.reset();shortcutPreference.reset();return dom}
function close(dom:ReturnType<typeof setup>){interfacePreference.reset();shortcutPreference.reset();dom.window.close();vi.unstubAllGlobals();vi.restoreAllMocks()}
test('reset all must also reset independent Sketch command bar setting',async()=>{
 const dom=setup(),mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
 try{
  interfacePreference.set({uiMode:'sketch',locale:'en',sketchCommandBar:'Mod+/',shortcutOverrides:{figma:{duplicate:'Mod+Alt+Shift+9'},sketch:{group:'Mod+Alt+Shift+8'}}})
  await act(async()=>root.render(<KeyboardProfileSettings/>))
  const btn=mount.querySelector<HTMLButtonElement>('[data-testid="shortcut-reset-all"]')!
  expect(btn).not.toBeNull()
  await act(async()=>btn.click())
  expect(interfacePreference.getSnapshot().shortcutOverrides).toEqual({figma:{},sketch:{}})
  expect(interfacePreference.getSnapshot().sketchCommandBar).toBe(DEFAULT_SKETCH_COMMAND_BAR)
  expect(interfacePreference.getSnapshot().uiMode).toBe('sketch')
 }finally{await act(async()=>root.unmount());close(dom)}
})
test('restoring redo alias must preserve another command on freed second default',()=>{
 const dom=setup()
 try{
  interfacePreference.set({uiMode:'sketch'})
  expect(applyShortcutOverride('redo','Mod+Alt+Shift+9',sketch).ok).toBe(true)
  expect(applyShortcutOverride('group','Mod+Y',sketch).ok).toBe(true)
  const result=applyShortcutOverride('redo','Mod+Shift+Z',sketch)
  expect(result).toEqual({ok:false,reason:'conflict',command:'group'})
  expect(interfacePreference.getSnapshot().shortcutOverrides.sketch.redo).toBe('Mod+Alt+Shift+9')
  expect(shortcutBindings(sketch).filter(b=>b.combo==='Mod+Y').map(b=>b.command)).toEqual(['group'])
 }finally{close(dom)}
})
test('reset-all storage failure reports session-only preference rather than silent success',async()=>{
 const dom=setup(),mount=document.createElement('div');document.body.append(mount);const root=createRoot(mount)
 try{
  interfacePreference.set({uiMode:'figma',locale:'en',shortcutOverrides:{figma:{duplicate:'Mod+Alt+Shift+9'},sketch:{}}})
  await act(async()=>root.render(<KeyboardProfileSettings/>))
  vi.spyOn(dom.window.Storage.prototype,'setItem').mockImplementation(()=>{throw new Error('test storage unavailable')})
  await act(async()=>mount.querySelector<HTMLButtonElement>('[data-testid="shortcut-reset-all"]')!.click())
  const status=[...mount.querySelectorAll('[role="status"]')].map(n=>n.textContent).join(' ')
  expect(interfacePreference.getPersistenceSnapshot()).toBe(false)
  expect(status).toMatch(/session/i)
 }finally{vi.restoreAllMocks();await act(async()=>root.unmount());close(dom)}
})

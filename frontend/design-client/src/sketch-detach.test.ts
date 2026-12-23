import { afterEach, expect, test, vi } from 'vitest'
import * as Components from './components'
import { Editor } from './engine'
import { componentFixture, originNode } from './component-fixtures'
import { interfacePreference } from './interface-preference'
import { paint } from './model'
import { bindSketchDetachPrompt, canDetachSketchSymbols, detachSketchSymbols, type SketchDetachPrompt } from './sketch-detach'
import { dispatchEditorCommand, resolveDesktopEditorCommand } from './editor-commands'
import { resolveShortcut, type ShortcutKey } from './shortcut-profiles'
import { setSketchNodeBinding, readSketchNodeBinding } from './sketch-node-bindings'

const editors:Editor[] = []
afterEach(() => { editors.splice(0).forEach(editor => editor.dispose()); interfacePreference.reset() })
function setup() {
  interfacePreference.set({uiMode:'sketch',locale:'zh-CN'})
  const {doc,ids} = componentFixture()
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([ids.a])
  const state = () => editor.state.doc
  const inner = (id:string) => originNode(state(),id,state().nodes[ids.slot].componentKey!)
  return {editor,ids,state,inner}
}

test('Sketch promotes the swapped nested instance with relative overrides and stable geometry',()=>{
  const {editor,ids,state,inner} = setup()
  editor.setComponentProperty(ids.a,ids.icon,ids.iconB)
  const target = inner(ids.a)
  const leaf = state().nodes[target.children[0]]
  editor.updateProperties([leaf.id],{fills:[paint('#006688')]},'Paint')
  const before = state()
  const result = detachSketchSymbols(editor,'instance')
  expect(result?.status,editor.state.message).toBe('committed')
  const kept = state().nodes[target.id]
  expect(kept.instanceOrigin).toBeUndefined()
  expect(kept.instance?.componentId).toBe(ids.iconB)
  expect([kept.transform,kept.width,kept.height]).toEqual([target.transform,target.width,target.height])
  expect(state().nodes[kept.children[0]].fills[0].color).toBe('#006688')
  expect(kept.instance!.overrides[before.nodes[before.nodes[ids.iconB].children[0]].componentKey!].fills).toEqual(before.nodes[leaf.id].fills)
  expect(state().nodes[ids.b].instance).toEqual(before.nodes[ids.b].instance)
  editor.undo()
  expect(state()).toEqual(before)
  editor.redo()
  expect(state().nodes[target.id].instance?.componentId).toBe(ids.iconB)
})

test('multi-selection of Sketch instances is one undoable operation in both modes',()=>{
  const {editor,ids,state,inner}=setup()
  editor.select([ids.a,ids.b])
  const keys = [inner(ids.a).id,inner(ids.b).id]
  const before = state()
  for (const mode of ['instance','contents'] as const) {
    const result = detachSketchSymbols(editor,mode)
    expect(result?.status,editor.state.message).toBe('committed')
    expect(editor.state.selection).toEqual([ids.a,ids.b])
    for(const id of [ids.a,ids.b]) expect(state().nodes[id].instance).toBeUndefined()
    for(const id of keys) expect(!!state().nodes[id].instance).toBe(mode==='instance')
    editor.undo()
    expect(state()).toEqual(before)
  }
  editor.updateProperties([ids.a],{locked:true},'Lock')
  expect(canDetachSketchSymbols(editor,[ids.a,ids.b])).toBe(false)
})

test('source removal requires a current confirmation and keeps the master frame and other symbols',()=>{
  const {editor,ids,state,inner}=setup()
  editor.change('source metadata',doc => setSketchNodeBinding(doc,doc.nodes[ids.button],'symbolID','MAIN'))
  editor.select([ids.button])
  const before=state(), keys=[inner(ids.a).id,inner(ids.b).id]
  let prompt: SketchDetachPrompt | undefined
  const close = bindSketchDetachPrompt(editor,p=>{prompt=p})
  detachSketchSymbols(editor,'instance')
  expect(prompt?.title).toBe('您确定要移除这个组件来源吗？')
  expect(state()).toBe(before)
  editor.select([ids.a])
  prompt!.remove()
  expect(state()).toBe(before)
  editor.select([ids.button])
  detachSketchSymbols(editor,'instance')
  prompt!.remove()
  const frame = state().nodes[ids.button]
  expect(frame.component,editor.state.message).toBeUndefined()
  expect(frame.kind).toBe('frame')
  expect(readSketchNodeBinding(state(),frame,'symbolID')).toBeUndefined()
  for (const id of [ids.a,ids.b]) expect(state().nodes[id].instance).toBeUndefined()
  for (const id of [...keys,ids.slot]) expect(state().nodes[id].instance?.componentId).toBe(ids.iconA)
  editor.undo()
  expect(state()).toEqual(before)
  close()
})

test('Figma keeps its original detach behavior and does not register Sketch keys', async ()=>{
  const {editor,ids,state,inner}=setup()
  const key = (shiftKey:boolean,altKey:boolean,letter:string='Y'): ShortcutKey =>
    ({key:letter,code:letter==='B'?'KeyB':'KeyY',metaKey:true,ctrlKey:false,shiftKey,altKey,
      isComposing:false,defaultPrevented:false,repeat:false})
  for (const uiMode of ['figma','sketch'] as const) {
    const context = {uiMode,profile:'figma-like',platform:'mac',desktop:true} as const
    expect(resolveShortcut(key(true,false),context)?.command).toBe(uiMode==='sketch'?'detach-instance':undefined)
    expect(resolveShortcut(key(false,true,'¥'),context)?.command).toBe(uiMode==='sketch'?'detach-instance':undefined)
    expect(resolveShortcut(key(true,true,'Á'),context)?.command).toBe(uiMode==='sketch'?'sketch-detach-all-contents':undefined)
  }
  expect(resolveDesktopEditorCommand('sketch-detach-all-contents')).toBe('sketch-detach-all-contents')
  interfacePreference.set({uiMode:'figma'})
  const old=state(), nested=inner(ids.a).id
  await dispatchEditorCommand(editor,'sketch-detach-all-contents')
  expect(state()).toBe(old)
  await dispatchEditorCommand(editor,'detach-instance')
  expect(state().nodes[nested].instance?.componentId).toBe(ids.iconA)
  expect(state().nodes[nested].instanceOrigin).toBeUndefined()
  expect(state().nodes[ids.a].instance).toBeUndefined()
})

test('converting an inner source detaches its placements and keeps the containing source',()=>{
  const {editor,ids,state}=setup()
  editor.select([ids.iconA])
  const before=state()
  const close = bindSketchDetachPrompt(editor,p=>p.remove())
  detachSketchSymbols(editor,'instance')
  expect(state().nodes[ids.iconA].component,editor.state.message).toBeUndefined()
  expect(state().nodes[ids.slot].instance).toBeUndefined()
  expect(state().nodes[ids.button].component).toBeDefined()
  expect(state().nodes[ids.a].instance?.componentId).toBe(ids.button)
  expect(Object.values(state().nodes).some(n=>n.instance?.componentId===ids.iconA)).toBe(false)
  editor.undo()
  expect(state()).toEqual(before)
  close()
})

test('source removal passes detachMissing the pre-edit snapshot before the draft',()=>{
  const {editor,ids,state}=setup()
  editor.select([ids.iconA])
  const before=state(), snapshot=structuredClone(before)
  const close=bindSketchDetachPrompt(editor,p=>p.remove())
  const original=Components.detachMissing
  let seen: { previous: unknown; sameDocument: boolean; draftClearedSource: boolean } | undefined
  const spy=vi.spyOn(Components,'detachMissing').mockImplementation((previous,draft)=>{
    seen={ previous, sameDocument: draft===before, draftClearedSource: !draft.nodes[ids.iconA].component }
    return original(previous,draft)
  })
  try {
    detachSketchSymbols(editor,'instance')
    expect(spy).toHaveBeenCalled()
    expect(seen?.previous).toBe(before)
    expect(seen?.sameDocument).toBe(false)
    expect(seen?.draftClearedSource).toBe(true)
    expect(before).toEqual(snapshot)
    expect(state().nodes[ids.iconA].component).toBeUndefined()
    expect(state().nodes[ids.button].component?.properties[ids.icon]).toBeUndefined()
  } finally {
    spy.mockRestore()
    close()
  }
})

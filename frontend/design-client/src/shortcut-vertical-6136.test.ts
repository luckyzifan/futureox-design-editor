import { expect,test,vi } from 'vitest'
import { Editor } from './engine'
import { blank,node } from './model'
import { dispatchEditorShortcut } from './editor-shortcuts'
import { interfacePreference } from './interface-preference'
import { FIGMA_KEYBOARD_LAYOUTS,isFigmaKeyboardLayout } from './interface-preference'
import { resolveShortcut,shortcutLabel,type ShortcutContext } from './shortcut-profiles'
const layouts=FIGMA_KEYBOARD_LAYOUTS.map(x=>x.id).filter(isFigmaKeyboardLayout)
const event=(shiftKey:boolean,altGraph=false)=>({key:'v',code:'KeyV',ctrlKey:true,altKey:true,shiftKey,metaKey:false,defaultPrevented:false,isComposing:false,repeat:false,getModifierState:(name:string)=>name==='AltGraph'&&altGraph})
test('all 15 mapped Figma keyboard layouts are represented',()=>expect(layouts).toHaveLength(15))
for(const platform of ['linux','windows'] as const){
 test.each(layouts)('#6136 vertical distribution has an independent chord on '+platform+' (%s)',keyboardLayout=>{
  const context:ShortcutContext={uiMode:'figma',profile:'figma-like',platform,desktop:true,keyboardLayout}
  expect(resolveShortcut(event(false),context)?.command).toBe('paste-properties')
  expect(resolveShortcut(event(true),context)?.command).toBe('distribute-vertical')
  expect(resolveShortcut(event(true,true),context)).toBeNull()
  expect(shortcutLabel('distribute-vertical',context)).not.toBe(shortcutLabel('paste-properties',context))
 })
}
test('#6136 macOS Figma keeps Ctrl+Option+V vertical distribution',()=>{
 const context:ShortcutContext={uiMode:'figma',profile:'figma-like',platform:'mac',desktop:true}
 expect(resolveShortcut(event(false),context)?.command).toBe('distribute-vertical')
 expect(resolveShortcut({...event(false),ctrlKey:false,metaKey:true},context)?.command).toBe('paste-properties')
})

test.each(['linux','windows'] as const)('#6136 new chord performs a document transaction and AltGraph does not (%s)',async platform=>{
  interfacePreference.set({uiMode:'figma'})
  const doc=blank('Vertical distribution'),a=node('rectangle',10,0,20,20),b=node('rectangle',10,40,20,20),c=node('rectangle',10,160,20,20)
  doc.nodes={[a.id]:a,[b.id]:b,[c.id]:c};doc.pages[0].children=[a.id,b.id,c.id]
  const editor=new Editor(doc)
  try{
    editor.select([a.id,b.id,c.id])
    const context:ShortcutContext={uiMode:'figma',profile:'figma-like',platform,desktop:true,profileExplicit:true}
    const action={...event(true),target:null,preventDefault:vi.fn()}
    const negative={...event(true,true),target:null,preventDefault:vi.fn()}
    expect(await dispatchEditorShortcut(editor,negative,context)).toBe(false)
    expect(editor.state.doc.nodes[b.id].transform[5]).toBe(40)
    expect(await dispatchEditorShortcut(editor,action,context)).toBe(true)
    expect([a,b,c].map(n=>editor.state.doc.nodes[n.id].transform[5])).toEqual([0,80,160])
    editor.undo();expect([a,b,c].map(n=>editor.state.doc.nodes[n.id].transform[5])).toEqual([0,40,160])
  }finally{editor.dispose();interfacePreference.reset()}
})

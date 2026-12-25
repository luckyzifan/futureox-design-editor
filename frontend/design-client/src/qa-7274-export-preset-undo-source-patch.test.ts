import {expect,test} from 'vitest'
import {Editor} from './engine'
import {blank,node} from './model'
import {sourceSceneEdits} from './source-scene-patch'
import {nextLayerExportSetting} from './export-metadata'
import {interfacePreference} from './interface-preference'
test.each([false,true])('#7274 add autosave/undo last PNG preset serializes sequence (initial explicit empty=%s)',explicitEmpty=>{
 interfacePreference.set({uiMode:'sketch',locale:'en'})
 const d=blank('Local Sketch artboard');d.schemaVersion=10
 const text=node('text',20,30,120,28);text.name='室外安装';text.text='室外安装'
 if(explicitEmpty)text.exportSettings=[]
 else delete text.exportSettings
 const sibling=node('rectangle',200,30,40,40)
 d.nodes[text.id]=text;d.nodes[sibling.id]=sibling;d.pages[0].children=[text.id,sibling.id]
 const editor=new Editor(d)
 try{
  editor.change('nudge existing text',draft=>{draft.nodes[text.id].transform[4]+=1})
  const nudged=editor.authoredDocument;expect(nudged.nodes[text.id].transform[4]).toBe(21)
  editor.change('add default PNG preset',draft=>{const t=draft.nodes[text.id];t.exportSettings=[nextLayerExportSetting(draft,t)]})
  const saved=editor.authoredDocument;const add=sourceSceneEdits(nudged,saved) as Record<string,{patch:Record<string,unknown>}>
  expect(add[text.id].patch.exportSettings).toEqual([expect.objectContaining({format:'png',scale:1})])
  editor.undo();const restored=editor.authoredDocument
  expect(restored.nodes[text.id].transform[4]).toBe(21);expect(restored.nodes[text.id].exportSettings??[]).toEqual([])
  expect(restored.nodes[sibling.id]).toEqual(nudged.nodes[sibling.id])
  const autosave=JSON.parse(JSON.stringify(sourceSceneEdits(saved,restored))) as Record<string,{patch:Record<string,unknown>}>
  expect.soft(autosave[text.id].patch.exportSettings).toEqual([])
  expect.soft(Object.keys(autosave)).toEqual([text.id]);expect.soft(autosave[text.id].patch.transform).toBeUndefined()
  editor.redo();const redo=JSON.parse(JSON.stringify(sourceSceneEdits(restored,editor.authoredDocument))) as Record<string,{patch:Record<string,unknown>}>
  expect(redo[text.id].patch.exportSettings).toEqual([expect.objectContaining({format:'png',scale:1})])
 }finally{editor.dispose();interfacePreference.reset()}
})

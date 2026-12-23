import { expect,it } from 'vitest'
import { Editor } from '../../engine'
import { blank,node } from '../../model'
import { encodeDocumentBinary } from '../../kernel/binfmt'
import { parsePluginManifest } from './manifest'
import { openPlugin } from './runtime'

const unit = { itemType: 'unit', scaledUnit: 'Sample Unit (su)', defaultScaleFactor: 0.7, default: false }
const select = { itemType: 'select', propertyName: 'example', label: 'Yes or no', options: [{label: 'Yes', value: 'yes'}] }
const action = { itemType: 'action', propertyName: 'example', label: 'Example action' }
const manifest = (preferences: unknown[]) => parsePluginManifest({
  name: 'Scaled output', id: '4912', api: '1.0.0', main: 'code.js',
  editorType: ['dev'], capabilities: ['codegen'],
  codegenLanguages: [{ label: 'HTML', value: 'html' }, { label: 'CSS', value: 'css' }],
  codegenPreferences: preferences,
})

it('accepts a unit and an action/select pair that shares a property name (official manifest shape)', () => {
  expect(manifest([unit,select,action]).codegenPreferences).toEqual([unit,select,action])
  expect(() => manifest([unit,unit])).toThrow(/only one unit/)
  expect(() => manifest([action,action])).toThrow(/repeat a propertyName/)
  expect(() => manifest([select,select])).toThrow(/repeat a propertyName/)
})

it.each([undefined,0,-1,NaN,Infinity,'0.7'])('rejects an invalid scale factor %s', defaultScaleFactor => {
  expect(() => manifest([{ ...unit,defaultScaleFactor }])).toThrow(/positive and finite/)
})

const controller = `
figma.codegen.on('generate', async ({ language, codegenPreferences }) => {
  await Promise.resolve()
  const live = figma.codegen.preferences;
  return [{ language: 'PLAINTEXT', code: JSON.stringify({
    language, prefs: codegenPreferences, live,
    frozen: Object.isFrozen(live) && Object.isFrozen(live.customSettings) &&
      Object.isFrozen(codegenPreferences) && Object.isFrozen(codegenPreferences.customSettings)
  }) }];
});
`
it.each([false,true])('uses one consistent read-only preference snapshot, default=%s', async useScaleByDefault => {
  const d=blank('Read-only codegen')
  const child=node('rectangle',0,0,14,20);d.nodes[child.id]=child;d.pages[0].children=[child.id]
  const ed=new Editor(d);ed.select([child.id])
  const before=encodeDocumentBinary(ed.authoredDocument)
  const scaled={unit:'SCALED',scaleFactor:0.7,customSettings:{example:'yes'}}
  const pixels={unit:'PIXEL',customSettings:{example:'yes'}}
  try{
    const run=await openPlugin(ed,{manifest:manifest([{...unit,default:useScaleByDefault},select,action]),main:controller,ui:null},{mode:'codegen'})
    try{
      const expected=(prefs: unknown)=>({language:'html',prefs,live:prefs,frozen:true})
      const output=()=>JSON.parse(run.codegen[0].sections[0].code)
      expect(run.codegenUnitOption?.scaledUnit).toBe(unit.scaledUnit)
      expect(await run.requestCodegen()).toBe(true)
      expect(output()).toEqual(expected(useScaleByDefault?scaled:pixels))
      expect(await run.requestCodegen('SCALED')).toBe(true)
      expect(output()).toEqual(expected(scaled))
      expect(await run.requestCodegen('PIXEL')).toBe(true)
      expect(output()).toEqual(expected(pixels))
      ed.select([])
      expect(await run.requestCodegen('SCALED')).toBe(false)
      ed.select([child.id])
      expect(await run.requestCodegen()).toBe(true)
      expect(output()).toEqual(expected(scaled))
      expect(encodeDocumentBinary(ed.authoredDocument)).toEqual(before); expect(ed.canUndo).toBe(false)
    }finally{run.close()}
    const other=await openPlugin(ed,{manifest:manifest([{...unit,includedLanguages:['css']}]),main:controller,ui:null},{mode:'codegen'})
    try{
      expect(other.codegenUnitOption).toBeUndefined()
      expect(other.codegenUnit).toBe('PIXEL')
      expect(await other.requestCodegen()).toBe(true)
      expect(JSON.parse(other.codegen[0].sections[0].code)).toEqual({language:'html',prefs:{unit:'PIXEL',customSettings:{}},live:{unit:'PIXEL',customSettings:{}},frozen:true})
    }finally{other.close()}
  }finally{ed.dispose()}
})

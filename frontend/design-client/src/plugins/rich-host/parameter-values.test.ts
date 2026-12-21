import { afterEach, expect, test } from 'vitest'
import { Editor } from '../../engine'
import { blank } from '../../model'
import { parsePluginManifest } from './manifest'
import { isPluginParameterValue } from './parameter-values'
import { openPlugin, openPluginParameterDiscovery } from './runtime'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })

test('bounds complex suggestion values without losing nested ordinary JSON', () => {
  expect(isPluginParameterValue({id:'a', extra:['中', 8, null, false, {mark:'☕'}]})).toBe(true)
  expect(isPluginParameterValue({text:'x'.repeat(16_385)})).toBe(false)
  expect(isPluginParameterValue(new Array(65).fill(null))).toBe(false)
  expect(isPluginParameterValue(new Array(4).fill(new Array(64).fill(null)))).toBe(false)
  let deep: unknown = 'leaf'
  for(let i=0;i<9;i++) deep={next:deep}
  expect(isPluginParameterValue(deep)).toBe(false)
  expect(isPluginParameterValue({x:Infinity})).toBe(false)
})

test('passes the candidate data object into the next input event and the actual run', async () => {
  const editor=new Editor(blank('Parameter values'))
  cleanups.push(()=>editor.dispose())
  const manifest=parsePluginManifest({name:'Navigation',id:'plugin.parameter.values',api:'1.0.0',main:'code.js',editorType:['figma']})
  const bundle={manifest,ui:null,main:`
    figma.parameters.on('input', ({ key, parameters, result }) => {
      if (key === 'first') {
        result.setSuggestions([{ name: 'display', data:{ id:'original', details:['中',4,null,false] } },
          {name:'too long',data:{text:'x'.repeat(16385)}}])
      } else {
        result.setSuggestions([parameters.first.id])
      }
    })
    figma.on('run', ({ parameters }) => {
      const made=figma.createRectangle()
      made.name=parameters.first.id + ':' + JSON.stringify(parameters.first.details)
      figma.closePlugin()
    })
  `}
  const context=await openPluginParameterDiscovery(editor,bundle)
  cleanups.push(()=>context.close())
  const values=(await context.suggest('first','')).suggestions
  expect(values).toEqual([{name:'display',data:{id:'original',details:['中',4,null,false]}}])
  expect((await context.suggest('next','',{first:values[0].data})).suggestions).toEqual([{name:'original',data:'original'}])
  expect(Object.keys(editor.authoredDocument.nodes)).toHaveLength(0)
  const run=await openPlugin(editor,bundle,{parameters:{first:values[0].data}})
  cleanups.push(()=>run.close())
  expect(Object.values(editor.authoredDocument.nodes).map(x=>x.name)).toEqual(['original:["中",4,null,false]'])
})

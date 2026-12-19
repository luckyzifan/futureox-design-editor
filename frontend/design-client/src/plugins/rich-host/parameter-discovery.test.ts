import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin, openPluginParameterDiscovery } from './runtime'
import { parsePluginManifest, type PluginBundle } from './manifest'

const editors: Editor[] = []
afterEach(() => { for (const e of editors.splice(0)) e.dispose() })
function fixture(main: string) {
  const doc = blank('Quick action'), rect = node('rectangle', 0, 0, 40, 18)
  rect.name = 'Selected rectangle'; doc.nodes[rect.id]=rect;doc.pages[0].children=[rect.id]
  const e = new Editor(doc); editors.push(e);e.select([rect.id])
  const bundle:PluginBundle={manifest:parsePluginManifest({name:'Suggest', id:'qa.suggest',api:'1.0.0',main:'code.js',editorType:['figma']}),main,ui:null}
  return { e, rect, bundle }
}
it('reads selected context for suggestions without running the command; the real launch still applies the chosen value',async()=>{
  const { e, rect, bundle } = fixture(`
    figma.parameters.on('input', ({query,result}) => {
      const target=figma.currentPage.selection[0]
      result.setSuggestions(target.name.toLowerCase().includes(query) ? [{name:target.name,data:'Renamed'}] : [])
    })
    figma.on('run', ({parameters}) => {figma.currentPage.selection[0].name=parameters.name;figma.closePlugin()})
  `)
  const doc=e.authoredDocument
  const x=await openPluginParameterDiscovery(e,bundle)
  try {
    expect(x.suggest('name','selected').suggestions).toEqual([{name:'Selected rectangle',data:'Renamed'}])
    expect(e.authoredDocument).toBe(doc)
  } finally { x.close() }
  const actual=await openPlugin(e,bundle,{parameters:{name:'Renamed'}})
  actual.close()
  expect(e.authoredDocument.nodes[rect.id].name).toBe('Renamed')
})

it('does not commit edit operations while collecting suggestions',async()=>{
  const { e, bundle } = fixture(`
    figma.parameters.on('input', ({result}) => {
      try { figma.createRectangle(); result.setSuggestions(['Unexpected write']) }
      catch (_) { result.setSuggestions(['Read-only discovery']) }
    })
  `)
  const before=e.authoredDocument
  const x=await openPluginParameterDiscovery(e,bundle)
  try {
    expect(x.suggest('name','').suggestions).toEqual([{name:'Read-only discovery',data:'Read-only discovery'}])
    expect(e.authoredDocument).toBe(before)
    expect(e.canUndo).toBe(false)
  } finally { x.close() }
})

it('bounds suggestion values and releases the quiet preview on abort',async()=>{
  const { e, bundle } = fixture(`
    figma.parameters.on('input', ({result})=>result.setSuggestions(['ok',{name:'Too long',data:'x'.repeat(17000)},{name:'Supported',data:{a:1}},{name:'Oversized JSON',data:{a:'x'.repeat(17000)}}]))
  `)
  const abort=new AbortController()
  const x=await openPluginParameterDiscovery(e,bundle,{signal:abort.signal})
  expect(x.suggest('name','').suggestions).toEqual([{name:'ok',data:'ok'},{name:'Supported',data:{a:1}}])
  abort.abort()
  await Promise.resolve()
  expect(x.suggest('name','').suggestions).toEqual([])
  x.close()
})

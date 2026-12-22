import { afterEach, expect, it } from 'vitest'
import { Editor } from '../../engine'
import { blank, node } from '../../model'
import { openPlugin, openPluginParameterDiscovery } from './runtime'
import { parsePluginManifest, type PluginBundle } from './manifest'
import { PLUGIN_LIMITS } from './limits'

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
    expect((await x.suggest('name','selected')).suggestions).toEqual([{name:'Selected rectangle',data:'Renamed'}])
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
    expect((await x.suggest('name','')).suggestions).toEqual([{name:'Read-only discovery',data:'Read-only discovery'}])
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
  expect((await x.suggest('name','')).suggestions).toEqual([{name:'ok',data:'ok'},{name:'Supported',data:{a:1}}])
  abort.abort()
  await Promise.resolve()
  expect((await x.suggest('name','')).suggestions).toEqual([])
  x.close()
})

it('awaits async input handlers before serializing suggestions',async()=>{
  const { e, bundle } = fixture(`
    const countries = Promise.resolve([{ name: 'France', data: { name: 'France', capital: 'Paris' } }])
    figma.parameters.on('input', async ({ query, result }) => {
      result.setLoadingMessage('Loading countries...')
      const list = await countries
      await Promise.resolve()
      result.setSuggestions(list.filter(country => country.name.includes(query)))
    })
  `)
  const x=await openPluginParameterDiscovery(e,bundle)
  try {
    const found=await x.suggest('country','Fra')
    expect(found.suggestions).toEqual([{name:'France',data:{name:'France',capital:'Paris'}}])
    expect(found.loadingMessage).toBe('Loading countries...')
  } finally { x.close() }
})

it('fails closed for rejected or never-settling async input handlers',async()=>{
  const { e, bundle } = fixture(`
    figma.parameters.on('input', async ({ query, result }) => {
      if (query === 'ok') { result.setSuggestions(['Ok']); return }
      if (query === 'reject') {
        result.setSuggestions(['Stale partial'])
        await Promise.resolve()
        throw new Error('suggestion lookup failed')
      }
      await new Promise(() => {})
      result.setSuggestions(['Never'])
    })
  `)
  const x=await openPluginParameterDiscovery(e,bundle)
  try {
    await expect(x.suggest('country','reject')).rejects.toThrow(/suggestion lookup failed/)
    await expect(x.suggest('country','hang')).rejects.toThrow(/did not finish/)
    expect((await x.suggest('country','ok')).suggestions).toEqual([{name:'Ok',data:'Ok'}])
  } finally { x.close() }
})

it('gives each suggestion request an independent bounded host-call budget',async()=>{
  const perRequest=PLUGIN_LIMITS.hostCalls/2+1
  const { e, bundle } = fixture(`
    figma.parameters.on('input', ({query,result}) => {
      const calls=query==='overflow'?${PLUGIN_LIMITS.hostCalls+1}:${perRequest}
      for(let i=0;i<calls;i++) figma.getNodeById('missing')
      result.setSuggestions([query])
    })
  `)
  const x=await openPluginParameterDiscovery(e,bundle)
  try {
    for(const query of ['L','La','Label'])
      expect((await x.suggest('name',query)).suggestions).toEqual([{name:query,data:query}])
    await expect(x.suggest('name','overflow')).rejects.toMatchObject({
      code:'plugin_limit',message:`Plugin exceeded ${PLUGIN_LIMITS.hostCalls} host calls`,
    })
    expect((await x.suggest('name','Recovered')).suggestions).toEqual([{name:'Recovered',data:'Recovered'}])
  } finally { x.close() }
})

it('awaits async controller suggestions while host network jobs settle',async()=>{
  const { e, bundle } = fixture(`
    figma.showUI(__html__)
    figma.parameters.on('input', async ({ query, result }) => {
      const response = await fetch('https://api.example.test/countries')
      const list = await response.json()
      result.setSuggestions(list.filter(country => country.name.includes(query)).map(country => ({ name: country.name, data: country.capital })))
    })
  `)
  bundle.ui = '<p>ui</p>'
  bundle.manifest = parsePluginManifest({
    name: 'Suggest', id: 'qa.suggest.network', api: '1.0.0', main: 'code.js', editorType: ['figma'],
    networkAccess: { allowedDomains: ['https://api.example.test'] },
  })
  const run=await openPlugin(e,bundle,{
    fetch: async (url) => ({
      status: 200, url, headers: { 'content-type': 'application/json' },
      body: new TextEncoder().encode(JSON.stringify([{ name: 'France', capital: 'Paris' }])),
    }),
  })
  try {
    expect((await run.suggestParameters('country','Fra')).suggestions).toEqual([{name:'France',data:'Paris'}])
  } finally { run.close() }
})

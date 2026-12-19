import { expect, test } from 'vitest'
import { VectorEngine, export_fig_report_json, forma_encode_json, forma_decode_json } from './generated/design-kernel/design_kernel'
import { importFig } from './import-fig'
function square(id: string, x: number, y: number, size: number, reverse = false) {
  const corners = [[0, 0], [size, 0], [size, size], [0, size]]
  if (reverse) corners.reverse()
  return {
    id, name: id, kind: 'vector', width: size, height: size, transform: [1, 0, 0, 1, x, y],
    network: {
      fillRule: 'nonzero',
      vertices: corners.map(([x, y], i) => ({ id: `p${i}`, x, y })),
      edges: corners.map((_, i) => ({ id: `e${i}`, from: `p${i}`, to: `p${(i + 1) % 4}` })),
    },
  }
}
function render(document: { pages: { id: string }[] }) {
  const engine = new VectorEngine()
  try {
    engine.load_document(JSON.stringify(document))
    return engine.render_rgba(JSON.stringify({
      pageId: document.pages[0].id, width: 56, height: 56, transparent: true,
      rasterProfile: 'analytic', view: { x: 0, y: 0, zoom: 1 },
    }))
  } finally { engine.free() }
}


const alpha = (p: Uint8Array,x: number,y: number) => p[(56*y+x)*4+3]
test('nested nonzero operand under Sketch-style Evenodd: isolate FIG roundtrip parity', () => {
  const a = square('outer',2,2,40)
  const b = square('inner',0,0,20)
  a.network.vertices.push(...b.network.vertices.map(v=>({...v,id:'i'+v.id,x:v.x+10,y:v.y+10})))
  a.network.edges.push(...b.network.edges.map(e=>({...e,id:'i'+e.id,from:'i'+e.from,to:'i'+e.to})))
  const doc = {
    schemaVersion:19,id:'document',name:'Nested parity',
    pages:[{id:'p',name:'Page',background:'#ffffff',children:['compound']}],
    nodes:{compound:{id:'compound',name:'compound',kind:'vector',width:56,height:56,
      booleanOperation:'compoundEvenodd',fills:[{kind:'solid',color:'#1133aa'}],children:['outer','square']},
      outer:a,square:square('square',46,6,8)}
  }
  const source=render(doc)
  expect([alpha(source,20,20),alpha(source,4,4),alpha(source,49,9)]).toEqual([0,255,255])
  const excluded=structuredClone(doc);excluded.nodes.compound.booleanOperation='exclude'
  expect(alpha(render(excluded),20,20)).toBe(255)
  expect(render(JSON.parse(forma_decode_json(forma_encode_json(JSON.stringify(doc)))))).toEqual(source)
  const [bytes, , report] = export_fig_report_json(JSON.stringify(doc))
  const {document} = importFig(bytes)
  const actual=render(document)
  const count=Array.from({length:56*56},(_,i)=>i).filter(i=>[0,1,2,3].some(c=>source[i*4+c]!==actual[i*4+c])).length
  expect(Object.values(document.nodes).find(x=>x.name==='compound')?.booleanOperation).toBe('compoundEvenodd')
  expect(document.schemaVersion).toBeGreaterThanOrEqual(16)
  expect(count).toBe(0)
  expect(report).toContain('compound-evenodd-exported-as-xor-in-fig')
  const [xorBytes, , xorReport]=export_fig_report_json(JSON.stringify(excluded))
  const ordinary=importFig(xorBytes).document
  expect(Object.values(ordinary.nodes).find(x=>x.name==='compound')?.booleanOperation).toBe('exclude')
  expect(render(ordinary)).toEqual(render(excluded))
  expect(xorReport).not.toContain('compound-evenodd-exported-as-xor-in-fig')
})

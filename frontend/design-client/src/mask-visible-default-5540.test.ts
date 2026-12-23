import { expect, test } from 'vitest'
import { VectorEngine } from './generated/design-kernel/design_kernel'
import { Editor } from './engine'
import { apply, SpatialIndex } from './geometry'
import { kernelFillWorld } from './kernel/picking'
import { isEmptyLeafAlphaMask } from './mask-coverage'
import { emptySystem } from './design-system'
import { insertInstance, stampKeys } from './components'
import { originNode } from './component-fixtures'
import {
  blank,
  node,
  paint,
  stroke,
  effect,
  type DesignDocument,
  type DesignNode,
  type Matrix,
} from './model'

const center = { x: 32, y: 32 }
function fixture(opacity = 0) {
  const doc = blank(),
    group = node('group', 0, 0, 64, 64),
    mask = node('rectangle', 0, 0, 64, 64),
    child = node('rectangle', 0, 0, 64, 64)
  mask.mask = true
  mask.locked = true
  mask.fills = [{ ...paint('#ffffff'), opacity }]
  child.fills = [paint('#ff0000')]
  group.children = [mask.id, child.id]
  for (const n of [group, mask, child]) doc.nodes[n.id] = n
  doc.pages[0].children = [group.id]
  return { doc, group, mask, child }
}
function alphaAt(doc: DesignDocument, p = center, profile = 'analytic', zoom = 1) {
  const core = new VectorEngine()
  try {
    core.load_document(JSON.stringify(doc))
    return core.render_rgba(
      JSON.stringify({
        pageId: doc.pages[0].id,
        width: 8,
        height: 8,
        transparent: true,
        rasterProfile: profile,
        view: { x: 4.5 - p.x * zoom, y: 4.5 - p.y * zoom, zoom },
      }),
    )[(4 * 8 + 4) * 4 + 3]
  } finally {
    core.free()
  }
}


for(const profile of ['analytic','figma','figmaSubpixel'])for(const visibility of ['omitted','true','false'] as const)for(const opacity of [0,.5,1])test('legacy mask paint visibility matches CPU alpha '+profile+' '+visibility+' '+opacity,()=>{
 const f=fixture(opacity)
 if(visibility==='omitted')delete (f.mask.fills[0] as Partial<DesignNode['fills'][number]>).visible
 else f.mask.fills[0].visible=visibility==='true'
 const expected=visibility==='false'?0:Math.round(opacity*255),e=new Editor(f.doc)
 try{
  expect(alphaAt(f.doc,center,profile)).toBe(expected)
  expect(e.hit(center,true)).toBe(expected>0?f.child.id:null)
  expect(e.hit(center,true,new SpatialIndex(e.entries()))).toBe(expected>0?f.child.id:null)
 }finally{e.dispose()}
})

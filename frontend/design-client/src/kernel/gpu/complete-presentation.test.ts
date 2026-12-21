import { afterEach, expect, test, vi } from 'vitest'
import { descriptorPresenter } from '../descriptor-presenter.test-helper'
import type { ResidentFrame } from './resident-presenter'
import type { PageBackgroundProof } from './page-background'
afterEach(() => vi.unstubAllGlobals())
const item = (id: number, width: number, x = 0, layer = 0) => ({ active: true, layer, gutter: 0,
  tile: { key: String(id), gpuTile: id, serial: id, x, y: 0, width, height: 16, zoom: 1 } })
const frame = (items: ReturnType<typeof item>[], width = 16): ResidentFrame => ({
  view: { x: 0, y: 0, zoom: 1 }, width, height: 16, dpr: 1, items,
})

test('partial arrival never clears or acknowledges a new frame over a complete viewport', () => {
  const f = descriptorPresenter(() => {}), full = f.presenter.capture(16, 16), half = f.presenter.capture(8, 16)
  const original = frame([item(full.id, 16)]); f.presenter.draw(original)
  const epoch = f.queue.epoch, before = (f.presenter as any).backbuffer, bytes = f.presenter.residentBytes
  f.presenter.draw(frame([item(half.id, 8)]))
  expect(f.queue.epoch).toBe(epoch)
  expect((f.presenter as any).drawn).toBe(original)
  expect((f.presenter as any).backbuffer).toBe(before)
  expect(f.presenter.residentBytes).toBe(bytes)
  expect(f.reports.at(-1)).toMatchObject({ coverageDeferred: 1, coverageDeferredDraws: 1 })
  expect(f.reports.at(-1)?.presented).toBeUndefined()
})

test('incomplete resize preserves the actual backing dimensions; complete replacement advances them', () => {
  const f = descriptorPresenter(() => {}), first = f.presenter.capture(16, 16), next = f.presenter.capture(32, 16)
  f.presenter.draw(frame([item(first.id, 16)])); const before = (f.presenter as any).backbuffer, epoch = f.queue.epoch
  f.presenter.draw(frame([item(first.id, 16)], 32))
  expect(f.canvas.width).toBe(16); expect(f.queue.epoch).toBe(epoch)
  expect((f.presenter as any).backbuffer).toBe(before)
  const complete = frame([item(next.id, 32)], 32); f.presenter.draw(complete)
  expect(f.canvas.width).toBe(32); expect(f.queue.epoch).toBeGreaterThan(epoch)
  expect(f.reports.filter(row => row.presented)).toHaveLength(2)
  expect((f.presenter as any).drawn).toBe(complete)
})

test('one physical pixel hole blocks publication but a complete old backing permits fine replacement', () => {
  const f = descriptorPresenter(() => {}), full = f.presenter.capture(16, 16), left = f.presenter.capture(7, 16), right = f.presenter.capture(8, 16)
  f.presenter.draw(frame([item(full.id, 16)])); const epoch = f.queue.epoch
  f.presenter.draw(frame([item(left.id, 7), item(right.id, 8, 8)])); expect(f.queue.epoch).toBe(epoch)
  f.presenter.draw(frame([item(full.id, 16), item(left.id, 7, 0, 2), item(right.id, 8, 8, 2), item(999, 16, 0, 3)]))
  expect(f.queue.epoch).toBeGreaterThan(epoch)
  expect(f.reports.filter(row => row.presented)).toHaveLength(2)
  expect(f.reports.at(-1)?.presented).toBeDefined()
  expect(f.reports.at(-1)?.missingTextureCount).toBe(1)
})

function recordClears(device: { createCommandEncoder: () => { beginRenderPass: (descriptor: { colorAttachments?: { clearValue?: unknown }[] }) => unknown } }) {
  const clears: unknown[] = []
  const create = device.createCommandEncoder.bind(device)
  device.createCommandEncoder = () => {
    const encoder = create()
    const begin = encoder.beginRenderPass.bind(encoder)
    encoder.beginRenderPass = (descriptor) => {
      clears.push(descriptor.colorAttachments?.[0]?.clearValue)
      return begin(descriptor)
    }
    return encoder
  }
  return clears
}

test('a retained object drag clears uncovered pixels to the opaque page, not the workspace backdrop', () => {
  const f = descriptorPresenter(() => {})
  const clears = recordClears(f.device as unknown as Parameters<typeof recordClears>[0])
  const tile = f.presenter.capture(8, 16)
  f.presenter.draw({
    ...frame([item(tile.id, 8)]), interaction: true, allowEmpty: true,
    items: [{ ...frame([item(tile.id, 8)]).items[0], blend: true }],
    pageBackground: [1, 1, 1, 1],
  })
  expect(clears.at(-1)).toEqual([1, 1, 1, 1])
  clears.length = 0
  f.presenter.draw({ ...frame([item(tile.id, 8)]), interaction: true, allowEmpty: true, pageBackground: [1, 1, 1, 0.5] })
  expect(clears.at(-1)).toEqual([0, 0, 0, 0])
  const full = f.presenter.capture(16, 16)
  clears.length = 0
  f.presenter.draw({ ...frame([item(full.id, 16)]), pageBackground: [1, 1, 1, 1] })
  expect(clears.at(-1)).toEqual([0, 0, 0, 0])
})

test('explicit empty interaction clears remain permitted instead of retaining deleted content', () => {
  const f = descriptorPresenter(() => {}), full = f.presenter.capture(16, 16)
  f.presenter.draw(frame([item(full.id, 16)])); const epoch = f.queue.epoch
  f.presenter.draw({ ...frame([]), interaction: true, allowEmpty: true })
  expect(f.queue.epoch).toBe(epoch + 1)
  expect(f.reports.at(-1)).toMatchObject({ compositorDraws: 0, presented: { interaction: true } })
})

test('missing interaction sources cannot turn the empty-background contract into a partial clear',()=>{
  const f=descriptorPresenter(()=>{}),full=f.presenter.capture(16,16),half=f.presenter.capture(8,16)
  const original=frame([item(full.id,16)]);f.presenter.draw(original)
  const epoch=f.queue.epoch
  f.presenter.draw({...frame([item(half.id,8),item(999,8,8)]),interaction:true,allowEmpty:true})
  expect(f.queue.epoch).toBe(epoch)
  expect((f.presenter as any).drawn).toBe(original)
  expect(f.reports.at(-1)).toMatchObject({coverageDeferred:1,missingTextureCount:1})
})

test('canvas reattachment copies the accepted backing even after its source tiles retire', () => {
  const f = descriptorPresenter(() => {}), full = f.presenter.capture(16, 16), half = f.presenter.capture(8, 16)
  const accepted = { ...frame([item(full.id, 16)]), presentationId: 'accepted' }
  f.presenter.draw(accepted)
  f.presenter.draw({ ...frame([item(half.id, 8)], 32), presentationId: 'pending' })
  f.presenter.release([full.id])
  const context = { configure: vi.fn(), unconfigure: vi.fn(), getCurrentTexture: () => ({}) }
  const canvas = { width: 32, height: 16, getContext: () => context } as unknown as OffscreenCanvas
  const epoch = f.queue.epoch, reports = f.reports.filter(row => row.presented).length
  f.presenter.attachCanvas(canvas)
  expect(f.queue.epoch).toBe(epoch + 1)
  expect(canvas.width).toBe(16)
  expect((f.presenter as any).drawn).toBe(accepted)
  expect(f.reports.filter(row => row.presented)).toHaveLength(reports)
})

test('same-density integer pan fills only certified uniform page gaps without allocating another tile',()=>{
  const f=descriptorPresenter(()=>{}),proof:PageBackgroundProof={owner:{},view:{x:0,y:0,zoom:1},bounds:[[4,4,12,12]],pixel:[.5/16,.5/16]}
  const tile=f.presenter.capture(16,16,proof),original=frame([item(tile.id,16)])
  f.presenter.draw(original);const bytes=f.presenter.residentBytes,epoch=f.queue.epoch
  const moved={...original,allowBackground:true,view:{x:4,y:0,zoom:1}}
  f.presenter.draw(moved)
  expect(f.queue.epoch).toBe(epoch+2) // uniform upload and one render submission
  expect((f.presenter as any).drawn).toBe(moved)
  expect(f.reports.at(-1)?.backgroundCoverage).toBe(1)
  expect(f.presenter.residentBytes).toBe(bytes)
})

test('a retained board may expose its own background but cannot waive coverage elsewhere', () => {
  const f = descriptorPresenter(() => {})
  const proof: PageBackgroundProof = { owner: {}, view: { x: 0, y: 0, zoom: 1 },
    bounds: [[4, 4, 12, 12], [1, 1, 3, 3]], pixel: [.5/16, .5/16] }
  const tile = f.presenter.capture(16, 16, proof)
  const original = frame([item(tile.id, 16)])
  f.presenter.draw(original)
  const backdrop = [
    { left: 0, top: 0, width: 16, height: 4 },
    { left: 0, top: 12, width: 16, height: 4 },
    { left: 0, top: 4, width: 4, height: 8 },
    { left: 12, top: 4, width: 4, height: 8 },
  ].map(clip => ({ ...original.items[0], clip }))
  const moved = {
    ...original, interaction: true, allowBackground: true,
    backgroundBoard: { moving: { x: 6, y: 4, width: 8, height: 8 }, stationary: [{ x: 1, y: 1, width: 2, height: 2 }] },
    items: [...backdrop, { ...original.items[0], layer: 4,
      placement: { left: 2, top: 0, width: 16, height: 16 },
      clip: { left: 6, top: 4, width: 8, height: 8 } }],
  }
  f.presenter.draw(moved)
  expect(f.reports.at(-1)?.backgroundCoverage).toBe(1)
  expect((f.presenter as any).drawn).toBe(moved)
  f.presenter.draw({ ...moved, items: moved.items.slice(1) })
  expect(f.reports.at(-1)?.interactionCoverageMissing).toBe(true)
  expect((f.presenter as any).drawn).toBe(moved)
})

test('whole-page movement uses translated paint support and refuses unseen entering content',()=>{
  for(const bounds of [[[4,4,12,12]],[[-4,4,12,12]]]){
    const f=descriptorPresenter(()=>{}),proof:PageBackgroundProof={owner:{},view:{x:0,y:0,zoom:1},bounds,pixel:[.5/16,.5/16]}
    const tile=f.presenter.capture(16,16,proof),original=frame([item(tile.id,16)])
    f.presenter.draw(original);const epoch=f.queue.epoch
    const moved={...original,interaction:true,allowBackground:true,backgroundTranslation:{x:4,y:0},input:{sequence:7,at:1,owner:'page'},
      items:[{...original.items[0],placement:{left:4,top:0,width:16,height:16}}]}
    f.presenter.draw(moved)
    if(bounds[0][0]<0){
      expect(f.queue.epoch).toBe(epoch)
      expect((f.presenter as any).drawn).toBe(original)
      expect(f.reports.at(-1)).toMatchObject({coverageDeferred:1,interactionCoverageMissing:true,input:moved.input})
    }else{
      expect(f.queue.epoch).toBeGreaterThan(epoch)
      expect(f.reports.at(-1)?.backgroundCoverage).toBe(1)
      expect((f.presenter as any).drawn).toBe(moved)
    }
  }
})

test.each(['unseen-paint','zoom','disabled','mixed-owner'])(
  'page extension declines %s and retains the complete previous frame',reason=>{
    const f=descriptorPresenter(()=>{}),proof:PageBackgroundProof={owner:{},view:{x:0,y:0,zoom:1},bounds:reason==='unseen-paint'?[[-3,4,3,12]]:[[4,4,12,12]],pixel:[.5/16,.5/16]}
    const tile=f.presenter.capture(16,16,proof),original=frame([item(tile.id,16)])
    f.presenter.draw(original);const epoch=f.queue.epoch
    const moved={...original,allowBackground:reason!=='disabled',view:{x:4,y:0,zoom:reason==='zoom'?1.01:1}}
    if(reason==='mixed-owner'){
      const other=f.presenter.capture(8,16,{...proof,owner:{}})
      moved.items=[...moved.items,item(other.id,8,8,2)]
    }
    f.presenter.draw(moved)
    expect(f.queue.epoch).toBe(epoch)
    expect((f.presenter as any).drawn).toBe(original)
    expect(f.reports.at(-1)?.coverageDeferred).toBe(1)
  })

test.each(['release','replace','redraw','idle'] as const)('an aliased exact viewport retires once on %s', action => {
  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS','1')
  const f=descriptorPresenter(()=>{}), owner={}, view={x:0,y:0,zoom:1}
  try {
    const tile=f.presenter.capture(16,16,undefined,{owner,contract:'r',raster:{view,rect:{x:0,y:0,w:16,h:16}}})
    const resource=Object.assign(tile.texture,{format:'rgba8unorm'}) as unknown as {destroyCalls:number}
    f.presenter.tagExactTile(tile.id,owner,'r',0)
    f.presenter.draw(frame([item(tile.id,16)]))
    expect(f.presenter.residentBytes).toBe(16*16*4)
    expect(resource.destroyCalls).toBe(0)
    if (action==='release') f.presenter.release([tile.id])
    if (action==='replace') f.presenter.replace(tile.id,f.presenter.capture(16,16).id)
    if (action==='idle') f.presenter.reclaimIdle()
    if (action==='redraw') {
      f.presenter.draw({...frame([item(tile.id,16)]),view:{x:0,y:0,zoom:1.25}})
      expect(f.presenter.residentBytes).toBe(16*16*8)
    }
    expect(resource.destroyCalls).toBe(0)
    f.presenter.dispose()
    expect(resource.destroyCalls).toBe(1)
  } finally { f.presenter.dispose(); vi.unstubAllEnvs() }
})

test('viewport solids borrow exact textures only on explicit opt-in', () => {
  for (const flag of [undefined, '0', '1'] as const) {
    if (flag !== undefined) vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS', flag)
    else vi.unstubAllEnvs()
    const f=descriptorPresenter(()=>{}), owner={}, view={x:0,y:0,zoom:1}
    try {
      const tile=f.presenter.capture(16,16,undefined,{owner,contract:'r',raster:{view,rect:{x:0,y:0,w:16,h:16}}})
      const resource=Object.assign(tile.texture,{format:'rgba8unorm'}) as unknown as {destroyCalls:number}
      f.presenter.tagExactTile(tile.id,owner,'r',0)
      f.presenter.draw(frame([item(tile.id,16)]))
      f.presenter.release([tile.id])
      expect(resource.destroyCalls).toBe(flag === '1' ? 0 : 1)
    } finally { f.presenter.dispose(); vi.unstubAllEnvs() }
  }
})

test('a submitted GPU motion frame does not certify exact detail',()=>{
  const f=descriptorPresenter(()=>{})
  try {
    const tile=f.presenter.capture(16,16)
    f.presenter.draw({...frame([item(tile.id,16)]),zoomSample:true})
    expect(f.reports.at(-1)).toMatchObject({presented:{preview:true,previewGaps:[]},qualityTerminal:false,nativeCoverageComplete:false})
    f.presenter.draw(frame([item(tile.id,16)]))
    expect(f.reports.at(-1)).toMatchObject({presented:{preview:false}})
  } finally { f.presenter.dispose() }
})

test('a fine tile over a fully drawn zoom basis reports no holes without claiming settled detail', () => {
  const f = descriptorPresenter(() => {})
  try {
    const content = { owner: {}, contract: 'same-page' }
    const wide = f.presenter.capture(16, 16, undefined, content)
    const fine = f.presenter.capture(8, 16, undefined, content)
    f.presenter.draw(frame([item(wide.id, 16)]))
    const partial = item(fine.id, 8)
    partial.tile.zoom = 2
    const narrow = { ...frame([partial]), view: { x: -4, y: -4, zoom: 1.5 }, zoomUnderlay: true }
    f.presenter.draw(narrow)
    expect(f.reports.at(-1)).toMatchObject({
      presented: { preview: true, zoomUnderlay: true, previewGaps: [] },
      qualityTerminal: false, nativeCoverageComplete: false, pixelCoverageComplete: false,
    })
    f.presenter.draw(frame([item(wide.id, 16)]))
    expect(f.reports.at(-1)).toMatchObject({ presented: { preview: false, zoomUnderlay: false } })
  } finally { f.presenter.dispose() }
})

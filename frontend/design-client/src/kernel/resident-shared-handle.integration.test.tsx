// DOM is scoped per test so the shared Node/WASM test setup retains file URLs.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { ResidentCompositeSurface } from './ResidentCompositeSurface'
// Exercise the production component's React layout effects and release calls;
// no GPU/device timing is claimed. Only unrelated interaction/content services
// and the worker transport are controlled.
const interactionState = vi.hoisted(() => ({ tiles: [] as any[], active: false, onAcceptInput: undefined as undefined | (() => void) }))
vi.mock('./content-plane', () => ({ registerContentPlane: () => () => {} }))
vi.mock('./interaction-renderer', () => ({ InteractionRenderer: class {
  get tiles() { return interactionState.tiles }
  ready=false; lastSampleMs=0; lastSampleCompileMs=0; lastSampleGraphMs=0; lastSampleCheckpointMs=0
  dispose() {} prepare() {} items() { return interactionState.active ? interactionState.tiles.map(tile => ({ tile, active: true, layer: 0, blend: true, gutter: 0 })) : null }
  acceptPresentedInput() { interactionState.onAcceptInput?.() }
} }))
vi.mock('./page-translation', () => ({ PageTranslation: class { tiles=[]; prepare() { return false } clear() {} } }))
const roots: ReturnType<typeof createRoot>[] = []
let dom: any
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'Node', 'Event'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
})
afterEach(async () => { for (const root of roots) await act(async () => root.unmount()); roots.length=0; interactionState.tiles=[]; interactionState.active=false; interactionState.onAcceptInput=undefined; dom.window.close(); vi.unstubAllGlobals() })
function harness(parentOwnsResidentTile?: (id: number) => boolean, onPresented?: () => void) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLCanvasElement.prototype.transferControlToOffscreen = vi.fn(() => ({} as OffscreenCanvas))
  const node=document.createElement('div'); document.body.append(node)
  const root=createRoot(node); roots.push(root)
  const client={ attachPresentation:vi.fn(), present:vi.fn(), releasePresented:vi.fn(), importPresentation:vi.fn(), presentationDiagnosticsEnabled:()=>false }
  const props={ client, items:[], view:{x:0,y:0,zoom:1},width:100,height:100,dpr:1,pageId:'A',rasterProfile:'exact',backend:'webgpu',sourceDocument:{},translationItems:[],allowPageTranslation:false,onReady:vi.fn(),onGone:vi.fn(),onFailure:vi.fn(),onPresented,presentation:null, parentOwnsResidentTile }
  return { client, props, async unmount() { await act(async () => root.unmount()); roots.splice(roots.indexOf(root),1) }, async render(items:any[]) { await act(async () => root.render(<ResidentCompositeSurface {...props as any} items={items} />)) } }
}
const item=(serial:number,gpuTile:number)=>({tile:{serial,gpuTile,key:`tile-${serial}`,x:0,y:0,width:10,height:10,zoom:1,bytes:new Uint8Array()},active:true,layer:0})
const retired=(client:any)=>client.releasePresented.mock.calls.flatMap(([ids]:[number[]])=>ids)
test('removing one serial must retain a GPU handle referenced by another live serial',async()=>{
  const h=harness(), a=item(1,77), b=item(2,77)
  await h.render([a,b]); h.client.releasePresented.mockClear()
  await h.render([b])
  expect(h.props.onFailure).not.toHaveBeenCalled()
  expect(retired(h.client)).not.toContain(77)
  expect(h.client.present.mock.calls.at(-1)![0].items[0].tile.gpuTile).toBe(77)
})
test('removing both aliased serials retires their handle exactly once',async()=>{
  const h=harness(), a=item(1,77), b=item(2,77)
  await h.render([a,b]); h.client.releasePresented.mockClear()
  await h.render([])
  expect(retired(h.client)).toEqual([77])
})
test('leaving the composite preserves parent-owned history and releases other handles', async () => {
  const h = harness(id => id === 77)
  const previous = item(1, 77)
  await h.render([previous, item(2, 88)])
  h.client.releasePresented.mockClear()
  await h.render([])
  expect(retired(h.client)).toEqual([88])
  expect(h.props.onGone).toHaveBeenCalledWith(previous.tile.key, previous.tile.serial)
  await h.render([previous])
  expect(h.client.present.mock.calls.at(-1)![0].items[0].tile.gpuTile).toBe(77)
})
test('ordinary page retention preserves original object serial through A to B to A',async()=>{
  const h=harness(), a=item(1,77), b=item(2,88)
  await h.render([a]); h.client.releasePresented.mockClear()
  await h.render([{...a,active:false},b]); await h.render([a,{...b,active:false}])
  expect(retired(h.client)).toEqual([])
})

test('replacing the current page serial without changing its handle does not destroy the replacement',async()=>{
  const h=harness(), a=item(1,77), b=item(2,77)
  await h.render([a]); h.client.releasePresented.mockClear()
  await h.render([b]); expect(retired(h.client)).toEqual([])
  await h.unmount(); expect(retired(h.client)).toEqual([])
})
test('retirement occurs exactly once when the final aliased owner leaves',async()=>{
  const h=harness(), a=item(1,77), b=item(2,77)
  await h.render([a,b]); h.client.releasePresented.mockClear()
  await h.render([b]); expect(retired(h.client)).toEqual([])
  await h.render([]); expect(retired(h.client)).toEqual([77])
})
test('an interaction alias leaving cannot retire a retained page handle',async()=>{
  const h=harness(), a=item(1,77), moving=item(-1,77)
  interactionState.tiles=[moving.tile]
  await h.render([a]); h.client.releasePresented.mockClear()
  interactionState.tiles=[]; await h.render([a]); expect(retired(h.client)).toEqual([])
  await h.render([]); expect(retired(h.client)).toEqual([77])
})
test('a page alias leaving cannot retire a still retained interaction handle',async()=>{
  const h=harness(), a=item(1,77), moving=item(-1,77)
  interactionState.tiles=[moving.tile]
  await h.render([a]); h.client.releasePresented.mockClear()
  await h.render([]); expect(retired(h.client)).toEqual([])
  interactionState.tiles=[]; await h.render([]); expect(retired(h.client)).toEqual([77])
})
test('unmount retains parent page handles and retires unowned interaction aliases once',async()=>{
  const h=harness(), a=item(1,77)
  interactionState.tiles=[item(-1,77).tile,item(-2,88).tile,item(-3,88).tile]
  await h.render([a]); h.client.releasePresented.mockClear()
  await h.unmount(); expect(retired(h.client)).toEqual([88])
})

test('interaction bitmap imports publish their complete layer cohort without clearing between arrivals',async()=>{
  const h=harness(), old=item(-1,77), next=[item(-2,0),item(-3,0)]
  next.forEach(i=>{i.tile.bytes=new Uint8Array(10*10*4)})
  interactionState.active=true;interactionState.tiles=[old.tile]
  await h.render([]);h.client.present.mockClear();h.client.releasePresented.mockClear()
  const finish:((id:number)=>void)[]=[]
  h.client.importPresentation.mockImplementation(()=>new Promise<number>(resolve=>finish.push(resolve)))
  interactionState.tiles=next.map(i=>i.tile)
  await h.render([])
  expect(finish).toHaveLength(2)
  expect(h.client.present).not.toHaveBeenCalled()
  expect(retired(h.client)).not.toContain(77)
  await act(async()=>finish[0](88))
  expect(h.client.present).not.toHaveBeenCalled()
  expect(retired(h.client)).not.toContain(77)
  await act(async()=>finish[1](99))
  expect(h.client.present).toHaveBeenCalledTimes(1)
  expect(h.client.present.mock.calls[0][0].items.map((i:any)=>i.tile.gpuTile)).toEqual([88,99])
  expect(retired(h.client)).toEqual([77])
})

test('deferred coverage uses input identity for recovery without acknowledging visible motion',async()=>{
  const h=harness();await h.render([item(1,77)])
  const client=h.client as any
  await act(async()=>client.onPresentation({coverageDeferred:1,interactionCoverageMissing:true,
    input:{owner:client.presentationInputOwner,sequence:10,at:performance.now()}}))
  expect(document.querySelector<HTMLCanvasElement>('.kernel-compositor')!.dataset.contentSequence).toBe('0')
})

test('onPresentation publishes camera/document state before acceptPresentedInput advances DOM feedback', async () => {
  const order: string[] = []
  interactionState.onAcceptInput = () => order.push('acceptPresentedInput')
  const h = harness(undefined, () => order.push('onPresented'))
  await h.render([item(1, 77)])
  const client = h.client as any
  await act(async () => client.onPresentation({
    presented: { view: { x: 0, y: 0, zoom: 1 }, width: 100, height: 100, dpr: 1, interaction: true, ids: [77] },
    input: { owner: client.presentationInputOwner, sequence: 3, at: performance.now() },
  }))
  expect(order).toEqual(['onPresented', 'acceptPresentedInput'])
})

test.each(['0', '1'])('the resident surface chooses exactly one canvas owner (%s)', async flag => {
  vi.stubEnv('VITE_DESIGN_WORKER_OFFSCREEN_PRESENT', flag)
  const { descriptorPresenter } = await import('./descriptor-presenter.test-helper')
  const { presenter } = descriptorPresenter(() => {})
  const camera = await import('./camera-reprojection')
  const bitmap = vi.spyOn(camera, 'atomicPresentationContext').mockReturnValue({ transferFromImageBitmap: vi.fn() } as unknown as ImageBitmapRenderingContext)
  try {
    const h = harness()
    await h.render([item(1, 77)])
    const element = document.querySelector<HTMLCanvasElement>('canvas.kernel-compositor')
    expect(element).toBeInstanceOf(HTMLCanvasElement)
    expect(h.client.attachPresentation).toHaveBeenCalledExactlyOnceWith(expect.anything(), flag !== '1', element)
    expect(h.client.attachPresentation.mock.calls[0][2]).toBe(element)
    expect(HTMLCanvasElement.prototype.transferControlToOffscreen).toHaveBeenCalledTimes(Number(flag === '1'))
    expect(bitmap).toHaveBeenCalledTimes(Number(flag === '0'))
    expect(h.props.onFailure).not.toHaveBeenCalled()
    await h.unmount()
  } finally {
    presenter.dispose()
    bitmap.mockRestore()
    vi.unstubAllEnvs()
  }
})

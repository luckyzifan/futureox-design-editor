import { expect, test, vi } from 'vitest'
import { pose, sampleEasing, type AnimationTrack } from './animation'
import { unwrappedTrackRotationAt } from './animation-export-shapes'
import { CameraState } from './camera-state'
import type { DesktopBridge, WorkspaceBridge } from './desktop'
import { inspectTiffPages } from './image-import'
import { blank, node } from './model'
import { WorkspaceSessionScopeResolver, resolveRestorableWorkspaceTabs, resolveTabLoadTarget } from './workspace-session-restore'

test('authored pose and property tracks distribute one total turn with the same segment easing', () => {
  const box = node('rectangle')
  const easing = {kind:'cubic',x1:0.4,y1:0,x2:1,y2:1} as const
  const rotation = [0,90,180].map((value,i)=>({value,timeMs:500*i,easing}))
  const track: AnimationTrack = {nodeId:box.id,rotationTurns:1,keyframes:rotation.map(({timeMs,value})=>{
    const p = pose(box), angle = value * Math.PI / 180
    p.transform = [Math.cos(angle),Math.sin(angle),-Math.sin(angle),Math.cos(angle),0,0]
    return {timeMs,easing,value:p}
  })}
  for (const subject of [track,{...track,properties:{rotation}}]) {
    expect(unwrappedTrackRotationAt(subject,0)).toBe(0)
    expect(unwrappedTrackRotationAt(subject,250)).toBeCloseTo(sampleEasing(easing,.5,500)*270)
    expect(unwrappedTrackRotationAt(subject,500)).toBeCloseTo(270)
    expect(unwrappedTrackRotationAt(subject,1000)).toBeCloseTo(540)
  }
})

test('uneven key spacing preserves authored angles and apportions negative turns by time', () => {
  const easing = { kind: 'linear' } as const
  const rotation = [
    { timeMs: 100, value: 30, easing },
    { timeMs: 350, value: 480, easing },
    { timeMs: 1100, value: 810, easing },
  ]
  const track: AnimationTrack = { nodeId: 'rect', rotationTurns: -1, keyframes: [], properties: { rotation } }
  expect(unwrappedTrackRotationAt(track, 0)).toBe(30)
  expect(unwrappedTrackRotationAt(track, 350)).toBe(390)
  expect(unwrappedTrackRotationAt(track, 1200)).toBe(450)
})

test('scope resolution shares one in-flight workspace lookup and caches the final result', async () => {
  const status = vi.fn(async () => ({status:'ok',workspaceId:'ws-alpha-123'}))
  const scope = new WorkspaceSessionScopeResolver({workspaceRoot:{status}} as unknown as DesktopBridge)
  const first = scope.resolve(), second = scope.resolve()
  expect(scope.isResolved).toBe(false)
  expect(await Promise.all([first,second])).toEqual(['ws-alpha-123','ws-alpha-123'])
  expect(scope.isResolved).toBe(true)
  expect(await scope.resolve()).toBe('ws-alpha-123')
  expect(status).toHaveBeenCalledOnce()
})

test('an unreadable active tab and broken fallback leave the healthy document available', async () => {
  const doc = blank()
  const head = async ({id}:{id:string}) => ({status:'ok',id,name:'Doc',revision:1,deleted:false,hash:'a',updatedAt:10})
  const open = async ({id}:{id:string}) => {
    if (id !== doc.id) throw Error('unreadable tab')
    return {...await head({id}),documentJson:'{}'}
  }
  const restored = await resolveRestorableWorkspaceTabs({open,head} as unknown as WorkspaceBridge, {
    version:1,activeId:'unavailable',tabs:[{id:doc.id},{id:'corrupt'},{id:'unavailable'}],
  },async()=>({id:doc.id,snapshot:()=>doc}))
  expect(restored?.active.id).toBe(doc.id)
  expect(restored?.tabs.map(t=>t.id)).toEqual([doc.id])
  expect(restored?.pruned).toBe(true)
})

test('preserving the current view or skipping tab restore does not consume a pending selection hint', () => {
  const doc = blank(), box = node('rectangle')
  doc.nodes[box.id] = box
  doc.pages[0].children = [box.id]
  const page = doc.pages[0].id
  const restoredHints = new Map([[doc.id,{pageId:page,selection:[box.id]}]])
  const args = {doc,previousPage:page,previousSelection:[],previousView:{x:0,y:0,zoom:1},
    preserveView:false, restoreTabView:true,rememberViewport:true,tabViews:new Map(),restoredHints,cameraState:new CameraState()}
  resolveTabLoadTarget({...args,preserveView:true})
  resolveTabLoadTarget({...args,restoreTabView:false})
  expect(restoredHints.has(doc.id)).toBe(true)
  expect(resolveTabLoadTarget(args).selection).toEqual([box.id])
  expect(restoredHints.has(doc.id)).toBe(false)
})

test('TIFF strings use the file MIME and encoded length guards before decoding', async () => {
  await expect(inspectTiffPages('not-a-tiff-data-url')).rejects.toThrow('请选择 TIFF 图片文件')
  await expect(inspectTiffPages('data:image/png;base64,AAAA')).rejects.toThrow('请选择 TIFF 图片文件')
  await expect(inspectTiffPages('data:image/tiff;base64,'+'A'.repeat(32*1024*1024))).rejects.toThrow('32 MB')
})

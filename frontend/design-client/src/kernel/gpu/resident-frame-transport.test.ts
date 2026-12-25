import { expect, test, vi } from 'vitest'
import type { ResidentFrame } from './resident-presenter'
import { residentFrameMessage } from './resident-frame'
import { packResidentItems, ResidentFrameSender, ResidentFrameReceiver } from './resident-frame-transport'

const nav = (): ResidentFrame => ({
  width: 60, height: 50, dpr: 2, view: { x: 0, y: 2, zoom: 1 }, presentationId: 'view:1', panGesture: true,
  items: [0,1,2].map(i => ({
    active: i !== 2, layer: i, gutter: i, blend: false,
    placement: { left: 14, top: 3, width: 16, height: 18 },
    clip: { left: 18, top: 5, width: 12, height: 9 },
    tile: { serial: i, gpuTile: i + 1, key: String(i), x: i, y: 0, width: 30, height: 20, zoom: 1, phaseX: 0 }
  })),
})
function channel() {
  const worker = { postMessage: vi.fn() }, sender = new ResidentFrameSender(), receiver = new ResidentFrameReceiver()
  const post = (seq: number, frame: ResidentFrame) => {
    sender.post(worker, seq, frame)
    return structuredClone(worker.postMessage.mock.lastCall?.[0])
  }
  return { sender, receiver, worker, post }
}

test('only display metadata crosses the camera channel, including aliased and inactive tiles', () => {
  const items = nav().items.map((item,i) => ({
    ...item, tile:{ ...item.tile, gpuTile:i===1?undefined:1, bytes:new Uint8Array(100), document:{} }
  }))
  const packed = packResidentItems(items)
  expect(packed).toHaveLength(2)
  expect(packed[1].active).toBe(false)
  for (const item of packed) {
    expect(item.tile.gpuTile).toBe(1)
    expect(item.tile).not.toHaveProperty('document')
    expect(item.tile).not.toHaveProperty('bytes')
  }
})

test('ordered pan and zoom reuse only exact tile metadata and keep the latest camera and overlay', () => {
  const { post, receiver } = channel()
  const frame = nav()
  expect(receiver.receive(post(1,frame))).toEqual(residentFrameMessage(frame))
  for (let i=2; i<100; ++i) {
    frame.view.x = i
    if (i > 15) { frame.panGesture = false; frame.zoomSample = true; frame.view.zoom *= 1.01 }
    frame.overlay = { pixelGrid: i % 2 === 0 }
    const command = post(i,frame)
    expect(command.itemsFrom).toBe(1)
    expect(command.frame.items).toHaveLength(0)
    expect(receiver.receive(command)).toEqual(residentFrameMessage(frame))
  }
})

test('serial, order, inactive handles, geometry, zoom phase, surface and edits force full messages', () => {
  for (const change of [
    (f:ResidentFrame)=>{f.items[2].tile.gpuTile++},
    (f:ResidentFrame)=>{f.items[0].tile.serial++},
    (f:ResidentFrame)=>{f.items[0].tile.key='changed'},
    (f:ResidentFrame)=>{f.items[0].tile.phaseX=-0},
    (f:ResidentFrame)=>{f.items[0].layer++},
    (f:ResidentFrame)=>{f.items.reverse()},
    (f:ResidentFrame)=>{const clip=f.items[0].clip;if(clip)clip.top++},
    (f:ResidentFrame)=>{const p=f.items[0].placement;if(p)p.left++},
    (f:ResidentFrame)=>{f.dpr++},
    (f:ResidentFrame)=>{f.width++},
    (f:ResidentFrame)=>{f.presentationId='new-owner'},
    (f:ResidentFrame)=>{f.panGesture=false},
    (f:ResidentFrame)=>{f.interaction=true},
    (f:ResidentFrame)=>{f.terminalQuality={} as ResidentFrame['terminalQuality']},
  ]) {
    const {post, receiver} = channel(), frame=nav()
    receiver.receive(post(1,frame))
    change(frame)
    const next = post(2,frame)
    expect(next.itemsFrom).toBeUndefined()
    expect(receiver.receive(next)).toEqual(residentFrameMessage(frame))
  }
})

test('stale references, invalid deltas, failed sends and release cannot publish an unrelated tile list', () => {
  const {post, sender, receiver, worker} = channel(), frame = nav()
  const first = post(1,frame)
  const next = post(2,frame)
  expect(receiver.receive(next)).toBeUndefined()
  receiver.receive(first)
  expect(receiver.receive({...next, itemsFrom: 2})).toBeUndefined()
  expect(receiver.receive({...next, frame:{...next.frame, interaction:true}})).toBeUndefined()
  expect(receiver.receive({...next, frame:first.frame})).toBeUndefined()
  sender.clear()
  receiver.clear()
  expect(receiver.receive(next)).toBeUndefined()
  worker.postMessage.mockImplementationOnce(()=>{ throw Error('transfer failed') })
  expect(()=>post(3,frame)).toThrow('transfer failed')
  expect(post(4,frame).itemsFrom).toBeUndefined()
})

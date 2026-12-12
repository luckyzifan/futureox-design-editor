import { expect, test } from 'vitest'
import { PrepareAhead } from './prepare-ahead'

test('one preparation starts during GPU work and only the matching tile consumes it', async () => {
  const queue = new PrepareAhead<number>(), events: string[] = []
  let finish!: (value:number)=>void
  queue.start(1,()=>{events.push('cpu');return new Promise(resolve=>{finish=resolve})})
  queue.start(2,async()=>{throw Error('must not schedule an extra packet')})
  events.push('gpu'); await Promise.resolve()
  expect(events).toEqual(['gpu','cpu'])
  expect(await queue.take(0)).toBeUndefined()
  finish(42);expect(await queue.take(1)).toBe(42)
  expect(queue.starts).toBe(1);expect(queue.hits).toBe(1)
})
test('speculative failure is deferred, and cancellation drains it without poisoning the next plan',async()=>{
  const queue=new PrepareAhead<number>()
  queue.start(1,async()=>{throw Error('budget')})
  await expect(queue.take(1)).rejects.toThrow('budget')
  queue.start(2,async()=>{throw Error('cancelled packet')});await queue.drain()
  queue.start(3,async()=>7);expect(await queue.take(3)).toBe(7)
})
test('pendingIndex exposes the speculated slot without consuming it, and a mismatched take keeps it pending',async()=>{
  const queue=new PrepareAhead<number>()
  expect(queue.pendingIndex).toBeUndefined()
  let finish!: (value:number)=>void
  queue.start(0,()=>new Promise<number>(resolve=>{finish=resolve}))
  expect(queue.pendingIndex).toBe(0)
  expect(await queue.take(4)).toBeUndefined()
  expect(queue.pendingIndex).toBe(0)
  finish(9);expect(await queue.take(0)).toBe(9)
  expect(queue.pendingIndex).toBeUndefined()
})
test('drainThrough drops only speculations whose index already passed',async()=>{
  const queue=new PrepareAhead<number>()
  queue.start(5,async()=>3)
  await queue.drainThrough(4)
  expect(await queue.take(5)).toBe(3)
  queue.start(2,async()=>7)
  await queue.drainThrough(4)
  expect(queue.pendingIndex).toBeUndefined()
  expect(await queue.take(2)).toBeUndefined()
  await queue.drainThrough(4)
})

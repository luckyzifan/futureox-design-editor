import { expect, test } from 'vitest'
import { ResidentGeometry } from './resident-geometry'

test('GPU mirror remains bit-identical through sparse edits, resize, transfer and buffer recreation', () => {
  const mirror=new ResidentGeometry();let device=new Uint32Array(1024)
  const submit=(values:Float32Array)=>{
    const input=new Uint32Array(values.buffer,values.byteOffset,values.length).slice(), update=mirror.update(values)
    if(update)device.set(update.data,update.offset/4)
    expect(device.subarray(0,values.length)).toEqual(input)
    return update?.data.byteLength||0
  }
  const source=Float32Array.from({length:256},(_,i)=>i+.125)
  expect(submit(source)).toBe(1024);expect(submit(source.slice())).toBe(0)
  const edited=source.slice();edited[200]=-.5;expect(submit(edited)).toBe(4)
  expect(submit(edited.subarray(0,64))).toBe(0)
  expect(submit(edited)).toBe(192*4)
  const bits=new Uint32Array(edited.buffer);bits[12]=0x80000000;bits[13]=0x7fc00001
  expect(submit(edited)).toBe(8)
  const transferred=structuredClone(edited,{transfer:[edited.buffer]});expect(submit(transferred)).toBe(0)
  mirror.reset();device=new Uint32Array(1024);expect(submit(transferred)).toBe(1024)
})

test('sparse uploads preserve every word, bound writes and invalidate a partial upload', () => {
  const mirror = new ResidentGeometry()
  const backing = new Float32Array(65538)
  const values = backing.subarray(1, -1)
  const bits = new Uint32Array(values.buffer, values.byteOffset, values.length)
  const device = new Uint32Array(values.length)
  const submit = (enabled = true, data = values) => {
    const writes: number[] = []
    const bytes = mirror.upload(data, enabled, (offset, words) => {
      device.set(words, offset / 4)
      writes.push(words.byteLength)
    })
    expect(bytes).toBe(writes.reduce((sum, n) => sum + n, 0))
    expect(device.subarray(0, data.length).every((v, i) => v === bits[i])).toBe(true)
    return writes
  }
  expect(submit()).toEqual([values.byteLength])
  expect(submit()).toEqual([])
  bits[0] = 0x80000000
  bits[bits.length - 1] = 0x7fc00001
  expect(submit()).toEqual([4, 4])
  bits[0] = 0
  bits[bits.length - 1]++
  expect(submit(false)).toEqual([values.byteLength])
  for (let i = 0; i < 9; i++) bits[i * 2048]++
  expect(submit()).toHaveLength(1)
  values.fill(0.25)
  expect(submit()).toEqual([values.byteLength])
  expect(submit(true, values.subarray(0, 16))).toEqual([])
  expect(submit()).toEqual([values.byteLength - 64])
  bits[0]++
  bits[bits.length - 1]++
  expect(() => mirror.upload(values, true, (offset, words) => {
    if (offset) throw Error('write failed')
    device.set(words)
  })).toThrow('write failed')
  expect(mirror.bytes).toBe(0)
  expect(submit()).toEqual([values.byteLength])
})

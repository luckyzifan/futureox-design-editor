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
  const fragmented = submit()
  expect(fragmented).toHaveLength(8)
  expect(fragmented.reduce((sum, n) => sum + n, 0)).toBe((2049 + 7) * 4)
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

test('paged curve uploads skip clean 4 KiB pages, coalesce adjacent dirty pages and stay bit-identical', () => {
  const mirror = new ResidentGeometry()
  // 262,144 floats = 1 MiB (256 x 4 KiB pages).
  const values = Float32Array.from({ length: 262_144 }, (_, i) => i * 0.125 + 0.5)
  const bits = new Uint32Array(values.buffer)
  const device = new Uint32Array(values.length)
  const submit = (data = values) => {
    const writes: [number, number][] = []
    const bytes = mirror.uploadPages(data, (offset, words) => {
      device.set(words, offset / 4)
      writes.push([offset, words.byteLength])
    })
    expect(bytes).toBe(writes.reduce((sum, [, len]) => sum + len, 0))
    const expected = new Uint32Array(data.buffer, data.byteOffset, data.length)
    expect(device.subarray(0, data.length)).toEqual(expected)
    return { bytes, writes }
  }

  expect(submit().bytes).toBe(values.byteLength)
  expect(submit().bytes).toBe(0)

  // Mutate two distant words (page 0 and page 255): 8 bytes uploaded instead of 1 MiB.
  bits[17] = 0x80000000 // -0.0
  bits[bits.length - 9] = 0x7fc00123 // custom NaN payload
  const distant = submit()
  expect(distant.writes).toEqual([[17 * 4, 4], [(bits.length - 9) * 4, 4]])
  expect(distant.bytes).toBe(8)

  // Mutate words in two adjacent 1024-word pages (page 10 and page 11): coalesced into 1 write.
  values[10 * 1024 + 500] = -77.25
  values[11 * 1024 + 25] = 88.75
  const coalesced = submit()
  expect(coalesced.writes).toEqual([[(10 * 1024 + 500) * 4, (11 * 1024 + 26 - (10 * 1024 + 500)) * 4]])

  // Partial write failure invalidates the mirror so the next frame heals completely.
  values[0] = 1234.5
  values[200 * 1024] = -5678.5
  expect(() => mirror.uploadPages(values, (offset, words) => {
    if (offset > 0) throw new Error('curve page write failed')
    device.set(words, 0)
  })).toThrow('curve page write failed')
  expect(mirror.bytes).toBe(0)
  expect(submit().bytes).toBe(values.byteLength)
})

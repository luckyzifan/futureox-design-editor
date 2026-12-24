import { expect, test } from 'vitest'
import { PASTEBOARD_COVERAGE, cpuDisplayPressure, cpuTileBlitOrigin, cpuTileFrameOptions, pasteboardCoverageColor, sampleCpuTile } from './cpu-tile-frame'

test('cpu tile camera shifts the gpu viewport origin to device zero', () => {
  const frame = cpuTileFrameOptions(
    { pageId: 'p', width: 1600, height: 900, view: { x: 10.4, y: -3.2, zoom: 0.5 }, rasterProfile: 'analytic', grid: false },
    { x: 511, y: -1, width: 514, height: 514, zoom: 0.5 },
  )
  expect(frame.width).toBe(514)
  expect(frame.height).toBe(514)
  expect(frame.view).toEqual({ x: 10.4 - (511 + 10), y: -3.2 - (-1 + -4), zoom: 0.5 })
  expect(frame.gpuViewport).toBeUndefined()
  expect(frame.pageId).toBe('p')
  expect(frame.rasterProfile).toBe('analytic')
})

test('pressure errors are the only cpu tile failures that stay on screen', () => {
  expect(cpuDisplayPressure(Error('Compositing memory budget exceeded'))).toBe(true)
  expect(cpuDisplayPressure(Error('Layer surface exceeds 16 million pixels'))).toBe(true)
  expect(cpuDisplayPressure('Gaussian sigma must be in 0..1')).toBe(true)
  expect(cpuDisplayPressure(Error('Page not found'))).toBe(false)
  const decoded = 'Decoded image budget exceeded: 4096x2731 source pixels cannot fit without loss; automatic downsampling is disabled'
  expect(cpuDisplayPressure(Error(decoded))).toBe(true)
  expect(cpuDisplayPressure(decoded)).toBe(true)
  expect(cpuDisplayPressure(Error('Decoded image budget exceeded'))).toBe(true)
  expect(cpuDisplayPressure(Error('Decoded image budget exceeded: private payload'))).toBe(false)
  expect(cpuDisplayPressure(Error(decoded + ' extra'))).toBe(false)
})

test('CPU previews sample the same world origin and keep a separate exact-density receipt',async()=>{
  const frame={pageId:'p',view:{x:13.25,y:-9.5,zoom:3},width:17,height:13}
  const calls: (typeof frame)[]=[]
  const result=await sampleCpuTile(frame,async options=>{
    calls.push(options)
    if (calls.length===1) throw Error('Compositing memory budget exceeded')
    return new Uint8Array(options.width*options.height*4)
  },()=>true,true)
  expect(calls[1]).toMatchObject({width:9,height:7,view:{x:6.625,y:-4.75,zoom:1.5}})
  expect(result.divisor).toBe(2)
  const reject=async()=>{throw Error('Compositing memory budget exceeded')}
  await expect(sampleCpuTile(frame,reject,()=>true,false)).rejects.toThrow(/budget/)
  expect(await sampleCpuTile(frame,reject,()=>true,true)).toMatchObject({divisor:0,bytes:new Uint8Array(0)})
})

test('bounded CPU preview splits preserve the fractional camera and odd edge pixels', async () => {
  const frame = { pageId: 'p', width: 515, height: 293, view: { x: -14.75, y: 3.125, zoom: 1.5 } }
  const calls: number[][] = []
  const result = await sampleCpuTile(frame, async part => {
    if (part === frame) throw Error('Compositing memory budget exceeded')
    const x = frame.view.x - part.view.x, y = frame.view.y - part.view.y
    expect(part.view.zoom).toBe(frame.view.zoom)
    calls.push([x, y, part.width, part.height])
    const data = new Uint8Array(part.width * part.height * 4)
    for (let row = 0; row < part.height; ++row)
      for (let col = 0; col < part.width; ++col)
        data.set([x + col, y + row, 33, 255], 4 * (row * part.width + col))
    return data
  }, () => true, true)
  expect(calls).toEqual([[0, 0, 258, 147], [258, 0, 257, 147], [0, 147, 258, 146], [258, 147, 257, 146]])
  expect(result.divisor).toBe(1)
  const reference = Uint8Array.from({ length: frame.width * frame.height * 4 },
    (_, i) => [(i >> 2) % frame.width, Math.floor((i >> 2) / frame.width), 33, 255][i % 4])
  expect(result.bytes.every((value, index) => value === reference[index])).toBe(true)
  expect(result.bytes.length).toBe(reference.length)
})

test('partial previews are never published on cancellation, malformed input or further pressure', async () => {
  const frame = { pageId: 'p', width: 512, height: 128, view: { x: 0, y: 0, zoom: 1 } }
  for (const mode of ['cancel', 'short', 'pressure', 'exact']) {
    let count = 0
    const run = sampleCpuTile(frame, async p => {
      count++
      if (count === 1 || count === 3 && mode === 'pressure') throw Error('Frame compositing work budget exceeded')
      return new Uint8Array(count === 3 && mode === 'short' ? 5 : p.width * p.height * 4).fill(count)
    }, () => mode !== 'cancel' || count < 3, mode !== 'exact')
    if (mode === 'pressure') {
      const result = await run
      expect(result.divisor).toBe(2)
      expect(result.bytes.every(v => v === 4)).toBe(true)
    } else if (mode === 'exact') {
      await expect(run).rejects.toThrow(/budget/)
      expect(count).toBe(1)
    } else {
      await expect(run).rejects.toThrow(mode === 'cancel' ? /cancel/i : /byte count/)
      expect(count).toBe(3)
    }
  }
})

test('pasteboard coverage is a field, not an unpainted white or gray clear', () => {
  const rgb = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))
  for (const hex of PASTEBOARD_COVERAGE) {
    expect(hex).not.toBe('#ffffff')
    expect(hex).not.toBe('#f5f5f5')
    expect(rgb(hex).every(channel => channel <= 240)).toBe(true)
  }
  expect(pasteboardCoverageColor(0, 0)).not.toBe(pasteboardCoverageColor(8, 0))
  expect(pasteboardCoverageColor(0, 0)).toBe(pasteboardCoverageColor(16, 16))
})

test('adjacent cpu tile blits do not round open a pasteboard seam', () => {
  const width = 514
  const left = cpuTileBlitOrigin(10.4, -3.2)
  const right = cpuTileBlitOrigin(524.6, -3.2)
  expect(left.x + width).toBeGreaterThanOrEqual(right.x)
  expect(cpuTileBlitOrigin(10.6, 4.8)).toEqual({ x: 10, y: 4 })
})

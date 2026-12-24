import { expect, test } from 'vitest'
import { tilesCoverBounds, rectsCoverBounds } from '../tile-cache'
import { physicalCoverage, physicalCoverageGaps, physicalPixelCoverage } from './physical-coverage'
test('a one-pixel hole cannot pass the full physical coverage gate',()=>{
  const rows=[{x:0,y:0,width:511,height:1024,native:true},{x:512,y:0,width:512,height:1024,native:true}]
  expect(physicalCoverage(rows,1024,1024)).toEqual({pixelCoverageComplete:false,nativeCoverageComplete:false})
  rows.push({x:511,y:0,width:1,height:1024,native:false})
  expect(physicalCoverage(rows,1024,1024)).toEqual({pixelCoverageComplete:true,nativeCoverageComplete:false})
  rows[2].native=true
  expect(physicalCoverage(rows,1024,1024)).toEqual({pixelCoverageComplete:true,nativeCoverageComplete:true})
})
test('transparent overlays cannot certify their coarse backdrop as native',()=>{
  expect(physicalCoverage([{x:0,y:0,width:100,height:100,native:false},
    {x:0,y:0,width:100,height:100,native:true,blend:true}],100,100).nativeCoverageComplete).toBe(false)
})


test('direct rectangle coverage matches the tile-object mapping across fractional and odd inputs', () => {
  const legacy = (rows: readonly { x:number;y:number;width:number;height:number;blend?:boolean }[], width: number, height: number) =>
    tilesCoverBounds(rows.filter(r => !r.blend).map((r, i) => ({ ...r, key: String(i), zoom: 1, gutter: 0 })),
      { x: 0, y: 0, width, height })
  const values = [0, 1, -1, 0.5, 1.5, 2, -2, 7, 12, 100, 0.1, -0.1, Infinity, -Infinity, NaN, -0]
  let seed = 0x1234567
  const pick = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return values[seed % values.length] }
  for (let i = 0; i < 20000; i++) {
    const width = values[seed % values.length] ?? 8
    seed = (seed * 1664525 + 1013904223) >>> 0
    const height = 8
    const rows = Array.from({ length: 1 + (i % 5) }, () => ({
      x: pick(), y: pick(), width: pick(), height: pick(), ...(i % 7 === 0 ? { blend: true } : {}),
    }))
    const expected = legacy(rows, width, height)
    expect(rectsCoverBounds(rows, width, height)).toBe(expected)
    expect(physicalPixelCoverage(rows, width, height)).toBe(expected)
  }
  // Exact full-grid and one-pixel-hole parity.
  const grid = Array.from({ length: 16 }, (_, i) => ({ x: (i % 4) * 4, y: Math.floor(i / 4) * 4, width: 4, height: 4 }))
  expect(rectsCoverBounds(grid, 16, 16)).toBe(true)
  expect(rectsCoverBounds(grid.slice(0, -1), 16, 16)).toBe(false)
})

test('native and mixed rectangle sweeps match independent tile coverage on clipped fragments', () => {
  let seed = 38071
  const pick = (limit: number) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % limit
  for (let sample = 0; sample < 2000; sample++) {
    const rows = Array.from({ length: pick(24) }, (_, index) => ({
      x: pick(21) - 4, y: pick(21) - 4, width: pick(19), height: pick(19),
      blend: pick(5) === 0, native: sample % 3 === 0 || pick(3) > 0,
      key: String(index), zoom: 1, gutter: 0,
    }))
    const owners = rows.filter(row => !row.blend)
    const bounds = { x: 0, y: 0, width: 16, height: 16 }
    expect(physicalCoverage(rows, 16, 16)).toEqual({
      pixelCoverageComplete: tilesCoverBounds(owners, bounds),
      nativeCoverageComplete: tilesCoverBounds(owners.filter(row => row.native), bounds),
    })
  }
})

test('gap sweep preserves strip order and exact ownership across clipped and blended rows', () => {
  const rows = [
    { x: 3, y: 4, width: 6, height: 2 },
    { x: -1, y: -1, width: 6, height: 3 },
    { x: 5, y: 2, width: 4, height: 2, blend: true },
    { x: 3, y: 1, width: 2, height: 3 },
    { x: 5, y: 1, width: 2, height: 2 },
  ]
  const original = structuredClone(rows)
  expect(physicalCoverageGaps(rows, 8, 6)).toEqual([
    { x: 0, y: 2, width: 3, height: 4 },
    { x: 5, y: 0, width: 2, height: 1 },
    { x: 5, y: 3, width: 2, height: 1 },
    { x: 7, y: 0, width: 1, height: 4 },
  ])
  expect(rows).toEqual(original)
})

test('all missing pixels and only missing pixels belong to exactly one gap', () => {
  let seed = 437
  const random = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % max
  }
  for (let sample = 0; sample < 150; sample++) {
    const rows = Array.from({ length: random(30) }, () => ({
      x: random(21) - 5, y: random(18) - 4, width: random(12), height: random(9), blend: random(5) === 1,
    }))
    const gaps = physicalCoverageGaps(rows, 13, 10)
    const remaining = new Uint8Array(130).fill(1)
    for (const row of rows) {
      if (row.blend) continue
      for (let y = Math.max(0, row.y); y < Math.min(10, row.y + row.height); y++)
        for (let x = Math.max(0, row.x); x < Math.min(13, row.x + row.width); x++) remaining[y * 13 + x] = 0
    }
    const seen = new Uint8Array(130)
    for (const gap of gaps) {
      for (let y = gap.y; y < gap.y + gap.height; y++)
        for (let x = gap.x; x < gap.x + gap.width; x++) seen[y * 13 + x]++
    }
    expect(seen).toEqual(remaining)
  }
})

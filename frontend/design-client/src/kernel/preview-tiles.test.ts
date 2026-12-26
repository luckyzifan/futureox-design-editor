import { afterEach, describe, expect, it, vi } from 'vitest'
import { PreviewAdmission, prepareWindowRetriable, renderPreviewRegions, renderPreviewTiles, renderBitmapPreviewTiles, type PreviewTile } from './preview-tiles'

afterEach(() => vi.unstubAllGlobals())

const pixels = (tile: PreviewTile, float = false) => {
  const data = float
    ? new Float32Array(tile.width * tile.height * 4)
    : new Uint8Array(tile.width * tile.height * 4)
  for (let y = 0; y < tile.height; y++)
    for (let x = 0; x < tile.width; x++)
      data.set(
        [
          ((tile.x + x) % 251) / (float ? 100 : 1),
          ((tile.y + y) % 251) / (float ? 100 : 1),
          float ? 4 : 200,
          1,
        ],
        (y * tile.width + x) * 4,
      )
  return data
}
describe('prepare window admission', () => {
  it('retains a crop only after a recoverable sizing failure', () => {
    const remember = vi.fn()
    const admission = new PreviewAdmission(remember)
    const crop = { x: 0, y: 0, width: 512, height: 512 }
    expect(admission.shouldSplit(crop)).toBe(false)
    admission.observe(Error('GPU device lost'), crop)
    expect(remember).not.toHaveBeenCalled()
    admission.observe(Error('Sampling coordinate field exceeds 64 MiB'), crop)
    expect(remember).toHaveBeenCalledWith(admission)
    expect(admission.shouldSplit(crop)).toBe(true)
    admission.observe(Error('Parameter field exceeds 64 MiB'), crop)
    expect(remember).toHaveBeenCalledTimes(1)
  })

  it('subdivides only the clipped four-sample program at the original density', async () => {
    const message = 'Sample interval program budget exceeded'
    expect(prepareWindowRetriable(Error(message))).toBe(true)
    for (const text of [message + '; device lost', 'Unknown: ' + message, 'Scanline work budget exceeded'])
      expect(prepareWindowRetriable(Error(text))).toBe(false)
    const tile = { x: 0, y: 0, width: 131, height: 79 }
    let attempts = 0
    const assembled = await renderPreviewTiles(tile.width, tile.height, async crop => {
      attempts++
      if (crop.width > 66) throw Error(message)
      return pixels(crop)
    }, 256)
    expect(attempts).toBe(3)
    expect(assembled.pixels).toEqual(pixels(tile))
  })

  it('retries a wide guard only for aggregate program or path budgets', () => {
    expect(prepareWindowRetriable(Error('Scene path budget exceeded'))).toBe(true)
    expect(prepareWindowRetriable(Error('GPU analytic interval program budget exceeded'))).toBe(true)
    expect(prepareWindowRetriable(Error('Flattened path budget exceeded'))).toBe(false)
    expect(prepareWindowRetriable(Error('GPU 设备已丢失'))).toBe(false)
  })
})
describe('bounded preview tile assembly', () => {
  it('learns failed dimensions before repeating expensive work, preserving every float pixel', async () => {
    const admission=new PreviewAdmission(), failures:number[]=[]
    for(let run=0;run<2;run++){
      let failed=0
      const result=await renderPreviewTiles(256,256,async tile=>{
        if(tile.width>64||tile.height>64){failed++;throw Error('GPU 表面内存预算超限')}
        return pixels(tile,true)
      },256,admission)
      expect(result.tiles).toBe(16)
      expect(result.pixels).toEqual(pixels({x:0,y:0,width:256,height:256},true))
      failures.push(failed)
    }
    expect(failures).toEqual([4,0])
    const fresh=new PreviewAdmission()
    expect(fresh.shouldSplit({x:0,y:0,width:256,height:256})).toBe(false)
    fresh.observe(Error('GPU surface budget exceeded; device lost'),{x:0,y:0,width:256,height:256})
    expect(fresh.shouldSplit({x:0,y:0,width:256,height:256})).toBe(false)
  })
  for (const float of [false, true])
    it(`preserves global pixel positions and partial edge tiles (${float ? 'float HDR' : 'SDR'})`, async () => {
      const result = await renderPreviewTiles(513, 389, async (tile) => pixels(tile, float))
      expect(result.tiles).toBe(6)
      const expected = pixels({ x: 0, y: 0, width: 513, height: 389 }, float)
      expect(result.pixels.every((v, i) => v === expected[i])).toBe(true)
    })
  it('subdivides only admission failures and never drops pixels', async () => {
    const result = await renderPreviewTiles(129, 97, async (tile) => {
      if (tile.width > 64 || tile.height > 64) throw new Error('GPU 表面内存预算超限')
      return pixels(tile)
    })
    expect(result.tiles).toBeGreaterThan(1)
    expect(result.pixels).toEqual(pixels({ x: 0, y: 0, width: 129, height: 97 }))
  })
  it('propagates rendering failures instead of presenting a partial frame', async () => {
    await expect(
      renderPreviewTiles(300, 100, async (tile) => {
        if (tile.x) throw new Error('Device lost')
        return pixels(tile)
      }),
    ).rejects.toThrow('Device lost')
    await expect(
      renderPreviewTiles(64, 64, async () => {
        throw new Error('GPU 表面内存预算超限')
      }),
    ).rejects.toThrow('预算超限')
  })
  for (const float of [false, true])
    it(`adopts an owned full-frame readback without copying (${float ? 'float HDR' : 'SDR'})`, async () => {
      let source: Uint8Array | Float32Array | undefined
      const result = await renderPreviewTiles(256, 128, async (tile) => {
        source = pixels(tile, float)
        return source
      })
      expect(result.tiles).toBe(1)
      expect(result.pixels).toBe(source)
      expect(result.pixels.buffer).toBe(source!.buffer)
    })
  it('copies full-frame readbacks that are subviews or share oversized backing storage', async () => {
    const view = new Uint8Array(256 * 128 * 4 + 32).subarray(32)
    const result = await renderPreviewTiles(256, 128, async () => view)
    expect(result.pixels).not.toBe(view)
    expect(result.pixels.buffer).not.toBe(view.buffer)
    expect(result.pixels.length).toBe(view.length)
    const aligned = new Uint8Array(256 * 128 * 4 + 16).subarray(0, 256 * 128 * 4)
    const second = await renderPreviewTiles(256, 128, async () => aligned)
    expect(second.pixels).not.toBe(aligned)
    expect(second.pixels.buffer.byteLength).toBe(aligned.byteLength)
  })
  it('rejects malformed readbacks and excessive allocations', async () => {
    await expect(renderPreviewTiles(64, 64, async () => new Uint8Array(1))).rejects.toThrow(
      'readback',
    )
    await expect(renderPreviewTiles(4096, 4096, async (tile) => pixels(tile))).rejects.toThrow(
      'dimensions',
    )
  })
})

it('GPU display subdivision blits integer regions and closes every leaf without reading pixels', async () => {
  const blits: number[][] = [], closed: string[] = []
  const output = { width: 129, height: 97 }
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() { return { imageSmoothingEnabled: true, drawImage(bitmap: ImageBitmap, x: number, y: number) {
      blits.push([x, y, bitmap.width, bitmap.height])
    } } }
    transferToImageBitmap() { return output }
  })
  const result = await renderBitmapPreviewTiles(129, 97, async tile => {
    if (tile.width > 64 || tile.height > 64) throw new Error('GPU 表面内存预算超限')
    return { width: tile.width, height: tile.height, close: () => closed.push(`${tile.x}:${tile.y}`) } as ImageBitmap
  })
  expect(result.bitmap).toBe(output)
  expect(closed).toHaveLength(result.tiles)
  expect(new Set(closed).size).toBe(result.tiles)
  const coverage = new Uint8Array(129 * 97)
  for (const [x, y, w, h] of blits) for (let row = y; row < y + h; row++)
    for (let col = x; col < x + w; col++) coverage[row * 129 + col]++
  expect(coverage.every(count => count === 1)).toBe(true)
})

it('display assembly closes malformed leaves and never publishes a partial failed frame', async () => {
  const publish = vi.fn(), close = vi.fn()
  vi.stubGlobal('OffscreenCanvas', class {
    width = 0; height = 0
    getContext() { return { drawImage() {}, imageSmoothingEnabled: false } }
    transferToImageBitmap = publish
  })
  await expect(renderBitmapPreviewTiles(128, 64, async () => ({ width: 1, height: 1, close }) as ImageBitmap))
    .rejects.toThrow('bitmap')
  expect(close).toHaveBeenCalledOnce()
  await expect(renderBitmapPreviewTiles(128, 64, async tile => {
    if (tile.x) throw new Error('Device lost')
    return { width: tile.width, height: tile.height, close } as ImageBitmap
  }, 64)).rejects.toThrow('Device lost')
  expect(publish).not.toHaveBeenCalled()
})


it('canceled expensive subdivision stops before compiling its first child region', async () => {
  let current = true
  const attempted: PreviewTile[] = []
  const checkpoint = async () => {
    await Promise.resolve()
    if (!current) throw new Error('PREVIEW_CANCELLED')
  }
  await expect(renderPreviewRegions(512, 512, async tile => {
    attempted.push(tile)
    current = false
    throw new Error('GPU 表面内存预算超限')
  }, 512, new PreviewAdmission(), checkpoint)).rejects.toThrow('PREVIEW_CANCELLED')
  expect(attempted).toEqual([{ x: 0, y: 0, width: 512, height: 512 }])
})

it('cancellation is observed while traversing learned budget subdivisions', async () => {
  const admission = new PreviewAdmission(), rasterize = vi.fn(async () => {})
  admission.observe(Error('GPU surface budget exceeded'), { x: 0, y: 0, width: 128, height: 128 })
  let checkpoints = 0
  const checkpoint = async () => {
    if (++checkpoints === 2) throw new Error('PREVIEW_CANCELLED')
  }
  await expect(renderPreviewRegions(512, 512, rasterize, 512, admission, checkpoint)).rejects.toThrow('PREVIEW_CANCELLED')
  expect(rasterize).not.toHaveBeenCalled()
  expect(checkpoints).toBe(2)
})

it('canceling a partial byte assembly never publishes it or starts the next region', async () => {
  let current = true, rasterized = 0
  await expect(renderPreviewTiles(512, 256, async tile => {
    rasterized++
    current = false
    return pixels(tile)
  }, 256, undefined, async () => {
    if (!current) throw new Error('PREVIEW_CANCELLED')
  })).rejects.toThrow('PREVIEW_CANCELLED')
  expect(rasterized).toBe(1)
})

it('canceling a partial display assembly keeps every unfinished region private', async () => {
  const publish = vi.fn(), close = vi.fn(), draw = vi.fn()
  let current = true, attempted = 0
  vi.stubGlobal('OffscreenCanvas', class {
    constructor(public width: number, public height: number) {}
    getContext() { return { drawImage: draw, imageSmoothingEnabled: false } }
    transferToImageBitmap = publish
  })
  await expect(renderBitmapPreviewTiles(1710, 1776, async tile => {
    attempted++; current = false
    return { width: tile.width, height: tile.height, close } as ImageBitmap
  }, 256, undefined, async () => {
    if (!current) throw Error('PREVIEW_CANCELLED')
  })).rejects.toThrow('PREVIEW_CANCELLED')
  expect(attempted).toBe(1); expect(draw).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce()
  expect(publish).not.toHaveBeenCalled()
})

it('current subdivided work still assembles every exact pixel with checkpoints', async () => {
  let checkpoints = 0
  const result = await renderPreviewTiles(256, 128, async tile => {
    if (tile.width > 128) throw new Error('GPU surface budget exceeded')
    return pixels(tile, true)
  }, 256, undefined, async () => { checkpoints++ })
  expect(result.tiles).toBe(2)
  expect(checkpoints).toBe(3)
  expect(result.pixels).toEqual(pixels({ x: 0, y: 0, width: 256, height: 128 }, true))
})

it('spatial scene geometry admission splits exactly but per-path failures do not retry', async () => {
  const result=await renderPreviewTiles(256,128,async tile=>{
    if(tile.width>64)throw Error('Scene path budget exceeded')
    return pixels(tile,true)
  },256)
  expect(result.pixels).toEqual(pixels({x:0,y:0,width:256,height:128},true))
  for(const message of ['Flattened path budget exceeded','Curve Boolean output budget exceeded','Scene path budget exceeded; device lost']) {
    const render=vi.fn(async()=>{throw Error(message)})
    await expect(renderPreviewTiles(256,128,render)).rejects.toThrow(message)
    expect(render).toHaveBeenCalledOnce()
  }
})

it('128 MiB preparation response budget splits spatially down to 64px and fails closed at the floor', async () => {
  const result = await renderPreviewTiles(256, 128, async tile => {
    if (tile.width > 64) throw Error('Preparation response exceeds 128 MiB')
    return pixels(tile, true)
  }, 256)
  expect(result.pixels).toEqual(pixels({ x: 0, y: 0, width: 256, height: 128 }, true))
  const stuck = vi.fn(async () => { throw Error('Preparation response exceeds 128 MiB') })
  await expect(renderPreviewTiles(64, 64, stuck, 64)).rejects.toThrow('Preparation response exceeds 128 MiB')
  expect(stuck).toHaveBeenCalledOnce()
  const mixed = vi.fn(async () => { throw Error('Preparation response exceeds 128 MiB; device lost') })
  await expect(renderPreviewTiles(256, 128, mixed, 256)).rejects.toThrow('device lost')
  expect(mixed).toHaveBeenCalledOnce()
})

it('64 MiB sampling/parameter field budget splits spatially into exact subtiles and fails closed on device loss', async () => {
  for (const message of ['Sampling coordinate field exceeds 64 MiB', 'Parameter field exceeds 64 MiB']) {
    const admission = new PreviewAdmission()
    let failed = 0
    const result = await renderPreviewTiles(256, 128, async tile => {
      if (tile.width > 64) { failed++; throw Error(message) }
      return pixels(tile, true)
    }, 256, admission)
    expect(failed).toBeGreaterThan(0)
    expect(result.pixels).toEqual(pixels({ x: 0, y: 0, width: 256, height: 128 }, true))
    expect(admission.shouldSplit({ x: 0, y: 0, width: 256, height: 128 })).toBe(true)

    const mixed = vi.fn(async () => { throw Error(`${message}; device lost`) })
    await expect(renderPreviewTiles(256, 128, mixed, 256)).rejects.toThrow('device lost')
    expect(mixed).toHaveBeenCalledOnce()
  }
})

it('admits Retina-sized preview assemblies up to 8_388_608 pixels while still rejecting > 8_388_608', async () => {
  const result = await renderPreviewRegions(2400, 2000, async () => {}, 512)
  expect(result.tiles).toBeGreaterThan(0)
  await expect(renderPreviewRegions(3000, 3000, async () => {}, 512)).rejects.toThrow('dimensions')
})

it('GPU float/image memory budgets split spatially into bounded quadrants and fail closed at 64px or device loss', async () => {
  for (const message of ['GPU 浮点图片内存预算超限', 'GPU 图片总内存预算超限', 'GPU 原图采样区域超出可用内存']) {
    const admission = new PreviewAdmission()
    const result = await renderPreviewTiles(256, 128, async tile => {
      if (tile.width > 128) throw Error(message)
      return pixels(tile, true)
    }, 256, admission)
    expect(result.tiles).toBe(2)
    expect(result.pixels).toEqual(pixels({ x: 0, y: 0, width: 256, height: 128 }, true))
    expect(admission.shouldSplit({ x: 0, y: 0, width: 256, height: 128 })).toBe(true)

    const floor = vi.fn(async () => { throw Error(message) })
    await expect(renderPreviewTiles(64, 64, floor, 64)).rejects.toThrow(message)
    expect(floor).toHaveBeenCalledOnce()

    const lost = vi.fn(async () => { throw Error(`${message}; device lost`) })
    await expect(renderPreviewTiles(256, 128, lost, 256)).rejects.toThrow('device lost')
    expect(lost).toHaveBeenCalledOnce()
  }
})

it('keeps center-distance ordering with coordinate tie breakers', async () => {
  const attempted: PreviewTile[] = []
  await renderPreviewRegions(768, 512, async tile => { attempted.push(tile) }, 256)
  expect(attempted.map(tile => `${tile.x}:${tile.y}`)).toEqual([
    '256:0', '256:256', '0:0', '512:0', '0:256', '512:256',
  ])
})

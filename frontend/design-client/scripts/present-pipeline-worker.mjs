// Small synthetic resource and pixel check. No physical presentation timing.
import { ResidentPresenter } from '../src/kernel/gpu/resident-presenter'
import { ResidentVertices } from '../src/kernel/gpu/resident-vertices'

async function checkVertices(device, enabled) {
  const vertices = new ResidentVertices()
  const buffer = device.createBuffer({ size: 16384,
    usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | GPUBufferUsage.VERTEX })
  const staging = device.createBuffer({ size: 4096, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
  let writes = 0
  for (const value of [1, 2, 1]) {
    const v = new Float32Array(1024).fill(value)
    writes += vertices.upload(v, 16384, import.meta.env.VITE_DESIGN_RESIDENT_VERTEX_BANKS === '1',
      false, (offset, data) => device.queue.writeBuffer(buffer, offset, data))
    const encoder = device.createCommandEncoder()
    encoder.copyBufferToBuffer(buffer, vertices.offset, staging, 0, 4096)
    device.queue.submit([encoder.finish()])
    await staging.mapAsync(GPUMapMode.READ)
    if (!new Float32Array(staging.getMappedRange()).every(item => item === value)) throw Error('Vertex mismatch')
    staging.unmap()
  }
  if (writes !== (enabled ? 8192 : 12288)) throw Error('Unexpected vertex upload size')
  buffer.destroy()
  staging.destroy()
  return writes
}

async function readTexture(device, texture) {
  const { width, height } = texture
  const buffer = device.createBuffer({ size: width * height * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
  const encoder = device.createCommandEncoder()
  encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow: width * 4 }, [width, height])
  device.queue.submit([encoder.finish()])
  await buffer.mapAsync(GPUMapMode.READ)
  const bytes = new Uint8Array(buffer.getMappedRange().slice(0))
  buffer.unmap()
  buffer.destroy()
  return bytes
}

async function run({ canvas, atomic, enabled }) {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info?.isFallbackAdapter) throw Error('No hardware adapter')
  const device = await adapter.requestDevice()
  const errors = [], reports = []
  device.onuncapturederror = event => errors.push(event.error.message)
  const format = navigator.gpu.getPreferredCanvasFormat()
  const presenter = new ResidentPresenter(device, canvas, format, row => {
    if (row.error) errors.push(row.error)
    if (row.presented) reports.push(row)
  }, atomic)
  const width = 128, height = 96
  const make = () => presenter.capture(256, 128, undefined, undefined, false, 1, true)
  const old = make()
  presenter.release([old.id])
  await device.queue.onSubmittedWorkDone()
  const tile = make()
  if ((old.texture === tile.texture) !== enabled) throw Error('Texture pool mismatch')
  const pixels = new Uint8Array(256 * 128 * 4)
  for (let i = 0; i < pixels.length; i += 4) pixels.set([i / 4 % 256, Math.floor(i / 1024), 133, 255], i)
  device.queue.writeTexture({ texture: tile.texture }, pixels, { bytesPerRow: 1024 }, [256, 128])
  const items = [{ active: true, layer: 1, gutter: 0, tile: {
    key: 'test', serial: 1, gpuTile: tile.id, x: 0, y: 0, width: 256, height: 128, zoom: 1,
  } }]
  const frame = x => ({ presentationId: 'pan', view: { x, y: 0, zoom: 1 }, width, height, dpr: 1, panGesture: true, items })
  let checked = 0
  const wait = async () => {
    await device.queue.onSubmittedWorkDone()
    await new Promise(resolve => setTimeout(resolve, 0))
    if (errors.length) throw Error(errors.join(' / '))
  }
  const read = async x => {
    const report = reports.shift()
    if (!report || report.presented.view.x !== x) throw Error('Missing or stale frame')
    let data
    if (atomic) {
      const ctx = new OffscreenCanvas(width, height).getContext('2d')
      ctx.drawImage(report.bitmap, 0, 0)
      data = ctx.getImageData(0, 0, width, height).data
      report.bitmap.close()
      presenter.acceptPresentation(report.presented.presentationToken)
    } else {
      data = await readTexture(device, presenter.backbuffer.texture)
    }
    const channels = atomic && format.startsWith('bgra') ? [2, 1, 0, 3] : [0, 1, 2, 3]
    if (data.length !== width * height * 4) throw Error('Unexpected readback dimensions')
    for (let i = 0; i < data.length; i += 4) {
      const at = (Math.floor(i / (4 * width)) * 256 + (i / 4) % width - x) * 4
      for (let c = 0; c < 4; c++) {
        if (data[i + c] !== pixels[at + channels[c]]) throw Error('Pixel mismatch')
        checked++
      }
    }
  }
  for (let t = 0; t < 4; t++) {
    const x = -t * 4
    presenter.draw(frame(x))
    await wait()
    if (atomic) {
      presenter.draw(frame(x - 2))
      await wait()
      if ((presenter.drawn.view.x === x - 2) !== enabled || reports.length !== 1) throw Error('Handoff order')
      await read(x)
      await wait()
      await read(x - 2)
    } else await read(x)
  }
  const writes = await checkVertices(device, enabled)
  presenter.dispose()
  await wait()
  device.destroy()
  return { vendor: adapter.info.vendor, architecture: adapter.info.architecture, format, atomic, enabled, checked, writes }
}

self.onmessage = ({ data }) => run(data).then(result => self.postMessage({ result }),
  error => self.postMessage({ failure: String(error.stack || error) }))

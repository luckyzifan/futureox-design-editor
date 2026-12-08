import type { CanvasCamera } from '../../canvas-camera'
import { presentationQuality } from './presentation-quality'
import { compositeDrawPlan, compositeRasterQuad } from './composite-draw-plan'
import type { RasterTile } from '../tile-cache'
import { physicalPixelCoverage, physicalCoverageGaps } from './physical-coverage'
import { opaqueByteClear } from './resident-frame'
import { DEFAULT_DOC_ATLAS_MAX_SIDE, DocAtlasLayout } from './doc-atlas'

export type CompositeTile = RasterTile & { serial: number; bytes: Uint8Array; bitmap?: ImageBitmap; gpuTile?: number }
export type TilePlacement = { left: number; top: number; width: number; height: number }
export type CompositeItem = { tile: CompositeTile; active: boolean; layer: number; placement?: TilePlacement; clip?: TilePlacement; gutter?: number; blend?: boolean }

const vertex = `#version 300 es
precision highp float;
uniform vec4 box; uniform vec4 uvBox; uniform vec2 viewport;
out vec2 uv;
void main(){
  vec2 corners[6]=vec2[6](vec2(0,0),vec2(1,0),vec2(0,1),vec2(0,1),vec2(1,0),vec2(1,1));
  vec2 p=corners[gl_VertexID]; uv=uvBox.xy+p*uvBox.zw;
  vec2 screen=(box.xy+p*box.zw)/viewport;
  gl_Position=vec4(screen.x*2.-1.,1.-screen.y*2.,0.,1.);
}`
const fragment = `#version 300 es
precision highp float; uniform sampler2D pixels; uniform bool preview; in vec2 uv; out vec4 color;
void main(){color=preview?vec4(1.):texture(pixels,uv);}`

/** Persistent display textures, independent from raster work and React tiles.
 * ImageBitmap transport crosses the raster/display device boundary once per
 * new tile; camera frames only sample resident textures. No pixel readback.
 * SDR compositor; HDR keeps its existing managed presenter contract. */
export class TileCompositor {
  private readonly gl: WebGL2RenderingContext
  private readonly program: WebGLProgram
  private readonly vao: WebGLVertexArrayObject
  private readonly box: WebGLUniformLocation
  private readonly uvBox: WebGLUniformLocation
  private readonly viewport: WebGLUniformLocation
  private readonly previewUniform: WebGLUniformLocation
  private textures = new Map<number, { texture: WebGLTexture; bytes: number }>()
  private readonly docAtlasLayout = new DocAtlasLayout(DEFAULT_DOC_ATLAS_MAX_SIDE)
  private docAtlasTex: WebGLTexture | null = null
  private docAtlasFbo: WebGLFramebuffer | null = null
  private docAtlasSide = 0
  private docAtlasUnsupported = false
  private disposed = false
  bytes = 0
  uploads = 0
  frames = 0
  preview = false

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true,
      antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true })
    if (!gl) throw new Error('无法创建 GPU 画布合成器')
    this.gl = gl
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)
      if (!shader) throw new Error('无法创建画布合成着色器')
      gl.shaderSource(shader, source); gl.compileShader(shader)
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const error = gl.getShaderInfoLog(shader); gl.deleteShader(shader); throw new Error(String(error))
      }
      return shader
    }
    const vs = compile(gl.VERTEX_SHADER, vertex), fs = compile(gl.FRAGMENT_SHADER, fragment)
    const program = gl.createProgram()!
    gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program)
    gl.deleteShader(vs); gl.deleteShader(fs)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const message = gl.getProgramInfoLog(program); gl.deleteProgram(program); throw new Error(String(message))
    }
    this.program = program
    this.vao = gl.createVertexArray()!
    this.box = gl.getUniformLocation(program, 'box')!
    this.uvBox = gl.getUniformLocation(program, 'uvBox')!
    this.viewport = gl.getUniformLocation(program, 'viewport')!
    this.previewUniform = gl.getUniformLocation(program, 'preview')!
    gl.useProgram(program); gl.uniform1i(gl.getUniformLocation(program, 'pixels'), 0)
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND)
  }

  has(tile: CompositeTile) { return this.textures.has(tile.serial) }

  upload(tile: CompositeTile) {
    if (this.disposed || this.gl.isContextLost()) throw new Error('画布合成设备已丢失')
    if (this.has(tile)) return
    if (!tile.bitmap && tile.bytes.byteLength !== tile.width * tile.height * 4)
      throw new Error('缺少显示瓦片像素')
    const gl = this.gl, texture = gl.createTexture()
    if (!texture) throw new Error('无法分配显示瓦片')
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
    if (tile.bitmap) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, tile.bitmap)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, tile.width, tile.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, tile.bytes)
    const error = gl.getError()
    if (error !== gl.NO_ERROR) { gl.deleteTexture(texture); throw new Error(`显示瓦片上传失败 (${error})`) }
    const bytes = tile.width * tile.height * 4
    this.textures.set(tile.serial, { texture, bytes }); this.bytes += bytes; this.uploads++
    this.recordDocAtlasTile(tile, texture)
  }

  /** Incrementally blit uploaded tiles into the persistent 1:1 DocAtlas
   * overview texture when the WebGL2 context supports FBO rendering. */
  private recordDocAtlasTile(tile: CompositeTile, texture: WebGLTexture) {
    const gl = this.gl
    if (
      this.docAtlasUnsupported ||
      tile.zoom <= 0 ||
      !Number.isFinite(tile.zoom) ||
      typeof gl.createFramebuffer !== 'function' ||
      typeof gl.checkFramebufferStatus !== 'function'
    ) {
      return
    }
    const world = {
      x: (tile.x - (tile.phaseX || 0)) / tile.zoom,
      y: (tile.y - (tile.phaseY || 0)) / tile.zoom,
      width: tile.width / tile.zoom,
      height: tile.height / tile.zoom,
    }
    if (!Number.isFinite(world.x) || !Number.isFinite(world.y) || world.width <= 0 || world.height <= 0) {
      return
    }
    if (!this.docAtlasTex) {
      const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE)
      const side = Math.min(this.docAtlasLayout.maxSide, typeof maxTex === 'number' && maxTex >= 256 ? maxTex : 0)
      if (side < 256) return
      const tex = gl.createTexture()
      const fbo = gl.createFramebuffer()
      if (!tex || !fbo) {
        if (tex) gl.deleteTexture(tex)
        if (fbo) gl.deleteFramebuffer(fbo)
        return
      }
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, side, side, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteFramebuffer(fbo)
        gl.deleteTexture(tex)
        this.docAtlasUnsupported = true
        return
      }
      this.docAtlasTex = tex
      this.docAtlasFbo = fbo
      this.docAtlasSide = side
    }
    const { resized } = this.docAtlasLayout.ensureCovers(world)
    const dst = this.docAtlasLayout.tileAtlasBox(world)
    if (!dst || !this.docAtlasFbo || !this.docAtlasTex) return
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.docAtlasFbo)
    gl.viewport(0, 0, this.docAtlasSide, this.docAtlasSide)
    gl.disable(gl.SCISSOR_TEST)
    gl.disable(gl.BLEND)
    if (resized) {
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    gl.useProgram(this.program)
    gl.bindVertexArray(this.vao)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.uniform1i(this.previewUniform, 0)
    gl.uniform2f(this.viewport, this.docAtlasLayout.maxSide, this.docAtlasLayout.maxSide)
    gl.uniform4f(this.box, dst[0], dst[1], dst[2], dst[3])
    gl.uniform4f(this.uvBox, 0, 0, 1, 1)
    gl.drawArrays(gl.TRIANGLES, 0, 6)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  retain(serials: Set<number>) {
    for (const [serial, entry] of this.textures) if (!serials.has(serial)) {
      this.gl.deleteTexture(entry.texture); this.bytes -= entry.bytes; this.textures.delete(serial)
    }
    if (serials.size === 0) this.docAtlasLayout.clear()
  }

  draw(items: readonly CompositeItem[], view: CanvasCamera, width: number, height: number, dpr: number, allowEmpty = false, cameraPreview = false, pageBackground?: readonly number[]) {
    const gl = this.gl
    if (this.disposed || gl.isContextLost()) throw new Error('画布合成设备已丢失')
    const w = Math.max(1, Math.ceil(width * dpr)), h = Math.max(1, Math.ceil(height * dpr))
    if (w > gl.getParameter(gl.MAX_TEXTURE_SIZE) || h > gl.getParameter(gl.MAX_TEXTURE_SIZE))
      throw new Error('画布合成尺寸超限')
    const available = items.filter(item => this.textures.has(item.tile.serial))
    const rows = compositeDrawPlan(available, view, width, height).flatMap(planned => {
      const entry = this.textures.get(planned.item.tile.serial)
      if (!planned.item.active || !entry) return []
      const raster = compositeRasterQuad(planned.placement, planned.clip, width, height, dpr)
      return raster ? [{ item: planned.item, entry, raster }] : []
    })
    const coverage = rows.map(row => ({ ...row.raster, blend: row.item.blend }))
    const complete = physicalPixelCoverage(coverage, w, h)
    const preview = !allowEmpty && !complete && cameraPreview && rows.every(row => !row.item.blend)
    if (!allowEmpty && !complete && !preview) {
      this.canvas.dataset.coverageDeferred = 'true'
      return false
    }
    this.canvas.dataset.coverageDeferred = 'false'
    this.preview = preview
    this.canvas.dataset.cameraPreview = String(preview)
    this.canvas.dataset.previewPendingPixels = String(preview ? physicalCoverageGaps(coverage, w, h).reduce((sum, gap) => sum + gap.width * gap.height, 0) : 0)
    // Admission precedes any backing-store change, including resize clears.
    if (this.canvas.width !== w) this.canvas.width = w
    if (this.canvas.height !== h) this.canvas.height = h
    gl.viewport(0, 0, w, h); gl.useProgram(this.program); gl.bindVertexArray(this.vao)
    gl.uniform2f(this.viewport, width, height)
    gl.disable(gl.SCISSOR_TEST)
    const pageClear = allowEmpty && !preview ? opaqueByteClear(pageBackground) : undefined
    if (preview) gl.clearColor(1, 1, 1, 1)
    else if (pageClear) gl.clearColor(...pageClear)
    else gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (preview && this.textures.size) {
      gl.bindTexture(gl.TEXTURE_2D, this.textures.values().next().value!.texture)
      gl.disable(gl.BLEND); gl.uniform1i(this.previewUniform, 1)
      gl.uniform4f(this.box, 0, 0, width, height); gl.uniform4f(this.uvBox, 0, 0, 1, 1)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
      // Paint persistent 1:1 DocAtlas overview context beneath pending sharp
      // tiles so fast pan/zoom strips display real artwork instead of blank white.
      const overview = this.docAtlasTex ? this.docAtlasLayout.computeOverviewDraw(view, width, height) : null
      if (overview && this.docAtlasTex) {
        gl.bindTexture(gl.TEXTURE_2D, this.docAtlasTex)
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
        gl.uniform1i(this.previewUniform, 0)
        gl.uniform4f(this.box, ...overview.box)
        gl.uniform4f(this.uvBox, ...overview.uv)
        gl.drawArrays(gl.TRIANGLES, 0, 6)
        gl.disable(gl.BLEND)
      }
    }
    gl.uniform1i(this.previewUniform, 0)
    for (const { item, entry, raster } of rows) {
      const { blend = false } = item
      gl.bindTexture(gl.TEXTURE_2D, entry.texture)
      gl.enable(gl.SCISSOR_TEST);gl.scissor(raster.x,h-raster.y-raster.height,raster.width,raster.height)
      if (blend) { gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA) }
      else gl.disable(gl.BLEND)
      gl.uniform4f(this.box, ...raster.box)
      gl.uniform4f(this.uvBox, ...raster.uv)
      gl.drawArrays(gl.TRIANGLES, 0, 6)
    }
    gl.disable(gl.SCISSOR_TEST)
    gl.flush(); this.frames++
    this.canvas.dataset.compositorFrames = String(this.frames)
    this.canvas.dataset.compositorUploads = String(this.uploads)
    this.canvas.dataset.compositorBytes = String(this.bytes)
    this.canvas.dataset.compositorTiles = String(this.textures.size)
    if (import.meta.env.DEV) {
      const quality = presentationQuality(available, view, width, height, dpr)
      this.canvas.dataset.coverage = String(quality.coverage)
      this.canvas.dataset.sharpCoverage = String(quality.sharpCoverage)
      this.canvas.dataset.nativePhaseCoverage = String(quality.nativePhaseCoverage)
      this.canvas.dataset.maxUpscale = quality.maxUpscale.toFixed(3)
    }
    return true
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true; this.retain(new Set())
    if (this.docAtlasFbo) { this.gl.deleteFramebuffer(this.docAtlasFbo); this.docAtlasFbo = null }
    if (this.docAtlasTex) { this.gl.deleteTexture(this.docAtlasTex); this.docAtlasTex = null }
    this.gl.deleteVertexArray(this.vao); this.gl.deleteProgram(this.program)
    // React refresh/strict-effect replay may reuse this very same canvas.
    // Only retire the browser context after its DOM owner has really gone.
    queueMicrotask(() => {
      if (!this.canvas.isConnected) this.gl.getExtension('WEBGL_lose_context')?.loseContext()
    })
  }
}

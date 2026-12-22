import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { electronAppDirectory, normalizeElectronAppPath } from './lib/electron-app-path.mjs'
import { inflateSync } from 'node:zlib'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { closeTestElectron, createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { assertNativeZoomFrame, waitForNativeZoomFrame } from './lib/high-zoom-contract.mjs'
import { forma_decode_json, forma_encode_json, GraphApi, initSync, VectorEngine } from '../../design-client/src/generated/design-kernel/design_kernel.js'

const option = name => process.argv.find(arg => arg.startsWith(`--${name}=`))?.slice(name.length + 3)
const application = normalizeElectronAppPath(option('application') ?? electronAppDirectory(import.meta.url))
const requestedOutput = option('output')
assert.ok(path.isAbsolute(application) && (!requestedOutput || path.isAbsolute(requestedOutput)))

const repoRoot = path.resolve(application, '../..')
const { _electron, expect } = createRequire(path.join(application, '../design-client/package.json'))('@playwright/test')
const executablePath = createRequire(path.join(application, 'package.json'))('electron')
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

function paeth(left, up, upLeft) {
  const p = left + up - upLeft
  const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft)
  if (pa <= pb && pa <= pc) return left
  return pb <= pc ? up : upLeft
}

function decodePngRgba(png) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'Invalid PNG signature')
  let offset = 8, width = 0, height = 0, bitDepth = 0, colorType = 0
  const idat = []
  while (offset + 12 <= png.length) {
    const len = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    const data = png.subarray(offset + 8, offset + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
    offset += 12 + len
  }
  assert.equal(bitDepth, 8, `Unsupported PNG bit depth ${bitDepth}`)
  assert.ok(colorType === 6 || colorType === 2, `Unsupported PNG color type ${colorType}`)
  const channels = colorType === 6 ? 4 : 3
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  assert.equal(raw.length, height * (1 + stride), 'Decoded PNG scanline byte length mismatch')
  const rgba = new Uint8Array(width * height * 4)
  let prev = new Uint8Array(stride)
  let src = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[src++]
    const row = new Uint8Array(raw.subarray(src, src + stride))
    src += stride
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0
      const up = prev[i]
      const upLeft = i >= channels ? prev[i - channels] : 0
      if (filter === 1) row[i] = (row[i] + left) & 255
      else if (filter === 2) row[i] = (row[i] + up) & 255
      else if (filter === 3) row[i] = (row[i] + ((left + up) >> 1)) & 255
      else if (filter === 4) row[i] = (row[i] + paeth(left, up, upLeft)) & 255
      else assert.equal(filter, 0, `Unsupported PNG filter ${filter}`)
    }
    for (let x = 0; x < width; x++) {
      const p = x * channels, out = (y * width + x) * 4
      rgba[out] = row[p]
      rgba[out + 1] = row[p + 1]
      rgba[out + 2] = row[p + 2]
      rgba[out + 3] = channels === 4 ? row[p + 3] : 255
    }
    prev = row
  }
  return { width, height, rgba }
}

function diffRgba(actual, expected) {
  assert.equal(actual.length, expected.length, 'RGBA byte length mismatch')
  let differentPixels = 0, maxChannelDelta = 0
  for (let i = 0; i < actual.length; i += 4) {
    let delta = 0
    for (let c = 0; c < 4; c++) delta = Math.max(delta, Math.abs(actual[i + c] - expected[i + c]))
    if (delta > 0) {
      differentPixels++
      maxChannelDelta = Math.max(maxChannelDelta, delta)
    }
  }
  return { differentPixels, maxChannelDelta }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function uuidFor(seed) {
  if (UUID_RE.test(seed)) return seed.toLowerCase()
  const h = sha256(Buffer.from(`figma-calib-1643:${seed}`, 'utf8'))
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

function makeBaseNode(rawId, kind, x, y, width, height, extra = {}) {
  const id = uuidFor(rawId)
  return {
    id,
    name: extra.name ?? rawId,
    kind,
    visible: true,
    locked: false,
    mask: false,
    transform: [1, 0, 0, 1, x, y],
    width,
    height,
    opacity: 1,
    blend: 'normal',
    clip: kind === 'frame',
    radii: [0, 0, 0, 0],
    smoothing: 0,
    fills: [],
    strokes: [],
    effects: [],
    children: [],
    text: '双击编辑文字',
    fontSize: 28,
    points: 3,
    innerRadius: 0.45,
    ...extra,
  }
}

function solidPaint(color, opacity = 1, blend = 'normal') {
  return { kind: 'solid', visible: true, color, opacity, blend, angle: 0, stops: [] }
}

function makeEffect(kind, extra = {}) {
  return {
    kind,
    visible: true,
    radius: 0,
    x: 0,
    y: 0,
    spread: 0,
    amount: 0,
    opacity: 1,
    color: '#000000',
    ...extra,
  }
}

function buildBoardSpec(prefix, x, y) {
  const specs = [
    {
      key: 'BlurThreshold-0p5',
      bg: '#000000',
      build(nodes, frameId) {
        const bar = makeBaseNode(`${prefix}_bt_bar`, 'rectangle', 63, 16, 2, 96, {
          fills: [solidPaint('#ffffff')],
          effects: [makeEffect('blur', { radius: 0.5 })],
        })
        nodes[bar.id] = bar
        nodes[frameId].children.push(bar.id)
      },
    },
    {
      key: 'BlurQA-1',
      bg: '#000000',
      build(nodes, frameId) {
        const bar = makeBaseNode(`${prefix}_bqa_bar`, 'rectangle', 63, 16, 1, 96, {
          fills: [solidPaint('#ffffff')],
          effects: [makeEffect('blur', { radius: 1 })],
        })
        nodes[bar.id] = bar
        nodes[frameId].children.push(bar.id)
      },
    },
    {
      key: 'layer-blur',
      bg: '#ffffff',
      build(nodes, frameId) {
        const rect = makeBaseNode(`${prefix}_lb_rect`, 'rectangle', 32, 32, 64, 48, {
          fills: [solidPaint('#4477dd')],
          effects: [makeEffect('blur', { radius: 4, y: 4, opacity: 0.25 })],
        })
        nodes[rect.id] = rect
        nodes[frameId].children.push(rect.id)
      },
    },
    {
      key: 'backdrop-blur',
      bg: '#ffffff',
      build(nodes, frameId) {
        for (const [idx, sx] of [0, 32, 64, 96].entries()) {
          const stripe = makeBaseNode(`${prefix}_bb_s${idx}`, 'rectangle', sx, 0, 16, 128, {
            fills: [solidPaint('#000000')],
          })
          nodes[stripe.id] = stripe
          nodes[frameId].children.push(stripe.id)
        }
        const lens = makeBaseNode(`${prefix}_bb_lens`, 'rectangle', 16.125, 16.125, 96, 96, {
          fills: [solidPaint('#ffffff', 0.1)],
          effects: [makeEffect('background-blur', { radius: 4 })],
        })
        const cap = makeBaseNode(`${prefix}_bb_cap`, 'rectangle', 52, 52, 24, 24, {
          fills: [solidPaint('#dd4477')],
        })
        nodes[lens.id] = lens
        nodes[cap.id] = cap
        nodes[frameId].children.push(lens.id, cap.id)
      },
    },
    {
      key: 'group-blur',
      bg: '#ffffff',
      build(nodes, frameId) {
        const group = makeBaseNode(`${prefix}_gb_grp`, 'group', 8.125, 8.125, 60.4, 60.6, {
          clip: false,
          effects: [makeEffect('blur', { radius: 4, y: 4, opacity: 0.25 })],
        })
        const black = makeBaseNode(`${prefix}_gb_blk`, 'rectangle', 0, 0, 60.4, 60.6, { fills: [solidPaint('#000000')] })
        const blue = makeBaseNode(`${prefix}_gb_blu`, 'rectangle', 0, 0, 60.4, 60.6, { fills: [solidPaint('#4477dd')] })
        group.children = [black.id, blue.id]
        nodes[group.id] = group; nodes[black.id] = black; nodes[blue.id] = blue
        nodes[frameId].children.push(group.id)
      },
    },
    {
      key: 'pass-through-blur',
      bg: '#ffffff',
      build(nodes, frameId) {
        const bg = makeBaseNode(`${prefix}_ptb_bg`, 'rectangle', 0, 0, 128, 128, { fills: [solidPaint('#80a0c0')] })
        const group = makeBaseNode(`${prefix}_ptb_grp`, 'group', 16, 16, 96, 96, {
          clip: false,
          blend: 'pass-through',
          opacity: 0.5,
          effects: [makeEffect('blur', { radius: 4 })],
        })
        const a = makeBaseNode(`${prefix}_ptb_a`, 'rectangle', 0, 0, 64, 64, { blend: 'multiply', fills: [solidPaint('#cc8040')] })
        const b = makeBaseNode(`${prefix}_ptb_b`, 'rectangle', 32, 32, 64, 64, { blend: 'screen', fills: [solidPaint('#4080cc')] })
        group.children = [a.id, b.id]
        nodes[bg.id] = bg; nodes[group.id] = group; nodes[a.id] = a; nodes[b.id] = b
        nodes[frameId].children.push(bg.id, group.id)
      },
    },
    {
      key: 'group-shadow',
      bg: '#ffffff',
      build(nodes, frameId) {
        const group = makeBaseNode(`${prefix}_gs_grp`, 'group', 8.125, 8.125, 60.4, 60.6, {
          clip: false,
          effects: [makeEffect('shadow', { radius: 4, y: 4, opacity: 0.25 })],
        })
        const black = makeBaseNode(`${prefix}_gs_blk`, 'rectangle', 0, 0, 60.4, 60.6, { fills: [solidPaint('#000000')] })
        const blue = makeBaseNode(`${prefix}_gs_blu`, 'rectangle', 0, 0, 60.4, 60.6, { fills: [solidPaint('#4477dd')] })
        group.children = [black.id, blue.id]
        nodes[group.id] = group; nodes[black.id] = black; nodes[blue.id] = blue
        nodes[frameId].children.push(group.id)
      },
    },
    {
      key: 'group-inner-shadow',
      bg: '#ffffff',
      build(nodes, frameId) {
        const group = makeBaseNode(`${prefix}_gis_grp`, 'group', 8.125, 8.125, 60.4, 60.6, {
          clip: false,
          effects: [makeEffect('inner-shadow', { radius: 4, y: 4, opacity: 0.25 })],
        })
        const black = makeBaseNode(`${prefix}_gis_blk`, 'rectangle', 0, 0, 60.4, 60.6, { fills: [solidPaint('#000000')] })
        const blue = makeBaseNode(`${prefix}_gis_blu`, 'rectangle', 0, 0, 60.4, 60.6, { fills: [solidPaint('#4477dd')] })
        group.children = [black.id, blue.id]
        nodes[group.id] = group; nodes[black.id] = black; nodes[blue.id] = blue
        nodes[frameId].children.push(group.id)
      },
    },
    {
      key: 'passthrough-q16-leaf',
      bg: '#ffffff',
      build(nodes, frameId) {
        const base = makeBaseNode(`${prefix}_pql_base`, 'rectangle', 8, 8, 52, 112, { fills: [solidPaint('#4477cc')] })
        const partialLeaf = makeBaseNode(`${prefix}_pql_leaf`, 'rectangle', 16, 16, 36, 96, { fills: [solidPaint('#eecc77', 0.55)] })
        const ptGroup = makeBaseNode(`${prefix}_pql_pt`, 'group', 68, 8, 52, 112, {
          clip: false,
          blend: 'pass-through',
          opacity: 0.875,
        })
        const ptChild = makeBaseNode(`${prefix}_pql_ptc`, 'rectangle', 0, 0, 52, 112, { fills: [solidPaint('#f7e3b5')] })
        ptGroup.children = [ptChild.id]
        nodes[base.id] = base; nodes[partialLeaf.id] = partialLeaf; nodes[ptGroup.id] = ptGroup; nodes[ptChild.id] = ptChild
        nodes[frameId].children.push(base.id, partialLeaf.id, ptGroup.id)
      },
    },
    {
      key: 'texture-44-50',
      bg: '#ffffff',
      build(nodes, frameId) {
        const rect = makeBaseNode(`${prefix}_tex_a`, 'rectangle', 20, 20, 88, 88, {
          fills: [{
            kind: 'linear',
            visible: true,
            color: '#4477dd',
            angle: 45,
            opacity: 1,
            blend: 'normal',
            stops: [
              { offset: 0, color: '#4477dd' },
              { offset: 1, color: '#dd7744' },
            ],
          }],
          effects: [makeEffect('texture', {
            radius: 2,
            texture: { noiseSize: [8, 8], clipToShape: true },
          })],
        })
        nodes[rect.id] = rect
        nodes[frameId].children.push(rect.id)
      },
    },
  ]
  return { specs, x, y }
}

function buildCalibrationDocument() {
  const nodes = {}
  const pages = []

  // Page 1: Overview gallery displaying all 10 boards simultaneously on the live Metal WebGPU canvas.
  const overviewPage = { id: uuidFor('page-overview'), name: 'Calibration-Overview', background: '#f5f5f5', children: [] }
  const { specs: overviewSpecs } = buildBoardSpec('ov', 0, 0)
  overviewSpecs.forEach((spec, index) => {
    const col = index % 5
    const row = Math.floor(index / 5)
    const frameNode = makeBaseNode(`ov_frame_${spec.key}`, 'frame', col * 152, row * 152, 128, 128, {
      name: `Overview-${spec.key}`,
      clip: true,
      fills: [solidPaint(spec.bg)],
    })
    nodes[frameNode.id] = frameNode
    spec.build(nodes, frameNode.id)
    overviewPage.children.push(frameNode.id)
  })
  pages.push(overviewPage)

  // Dedicated calibration pages with each 128x128 frame anchored at (0, 0) for exact 1x and 2x UI PNG export.
  const exportTargets = []
  const { specs: dedicatedSpecs } = buildBoardSpec('cal', 0, 0)
  for (const spec of dedicatedSpecs) {
    const pageId = uuidFor(`page-${spec.key}`)
    const frameName = `Calib-${spec.key}`
    const frameNode = makeBaseNode(`frame-${spec.key}`, 'frame', 0, 0, 128, 128, {
      name: frameName,
      clip: true,
      fills: [solidPaint(spec.bg)],
    })
    const frameId = frameNode.id
    nodes[frameId] = frameNode
    spec.build(nodes, frameId)
    pages.push({ id: pageId, name: `Page-${spec.key}`, background: spec.bg, children: [frameId] })
    exportTargets.push({ key: spec.key, pageId, pageName: `Page-${spec.key}`, frameId, frameName })
  }

  const document = {
    schemaVersion: 10,
    id: uuidFor('figma-calibration-1643'),
    name: 'Figma Calibration 1643',
    rasterProfile: 'figma',
    pages,
    nodes,
  }
  return { document, exportTargets }
}

const scratch = await createTestScratch('figma-calibration-electron-')
const output = requestedOutput ?? scratch.root
const result = {
  status: 'running',
  build: {},
  window: {},
  overviewCanvas: {},
  boards: [],
  consoleErrors: [],
  pageErrors: [],
}
let app, child

try {
  if (requestedOutput) await mkdir(output, { recursive: true, mode: 0o700 })
  const dist = path.join(application, 'dist')
  const wasmBytes = await readFile(path.join(dist, 'renderer/kernel/design_kernel_bg.wasm'))
  const fontBytes = await readFile(path.join(dist, 'fonts/NotoSansSC.ttf'))
  initSync({ module: wasmBytes })

  result.build = {
    manifest: sha256(await readFile(path.join(dist, 'build-manifest.json'))),
    wasm: sha256(wasmBytes),
    prepare: sha256(await readFile(path.join(dist, 'bin', process.platform === 'win32' ? 'design-prepare.exe' : 'design-prepare'))),
    sidecar: sha256(await readFile(path.join(dist, 'sidecar', process.platform === 'win32' ? 'futureox-design-desktop-backend.exe' : 'futureox-design-desktop-backend'))),
  }

  const { document: calibrationDoc, exportTargets } = buildCalibrationDocument()
  const graphCheck = new GraphApi(JSON.stringify(calibrationDoc))
  graphCheck.free()
  const fdPath = path.join(scratch.root, 'figma-calibration-1643.fd')
  const fdBytes = Buffer.from(forma_encode_json(JSON.stringify(calibrationDoc)))
  assert.equal(JSON.parse(forma_decode_json(fdBytes)).id, calibrationDoc.id)
  await writeFile(fdPath, fdBytes)
  result.fixture = { path: fdPath, bytes: fdBytes.length, sha256: sha256(fdBytes) }

  // Load frozen browser texture.png (44:50) for end-to-end cross-check against official Figma reference PNG.
  const officialTexturePng = await readFile(path.join(repoRoot, 'frontend/design-client/public/fidelity/browser-2026-10-07/texture.png'))
  assert.equal(sha256(officialTexturePng), '5da4bf45fef28bec03af4a723ebd987a34e152327c27c6232e7a878bce6d5a86')
  const officialTextureDecoded = decodePngRgba(officialTexturePng)

  // Authoritative Rust kernel reference renders for all 10 boards at 1x and 2x.
  const rustExpected = new Map()
  const engine = new VectorEngine()
  try {
    engine.load_font(fontBytes)
    engine.load_document(JSON.stringify(calibrationDoc))
    for (const target of exportTargets) {
      for (const scale of [1, 2]) {
        const width = 128 * scale
        const height = 128 * scale
        const rgba = engine.render_rgba(JSON.stringify({
          pageId: target.pageId,
          width,
          height,
          view: { x: 0, y: 0, zoom: scale },
          exportRegion: {
            bounds: { x: 0, y: 0, width: 128, height: 128 },
            scale,
            nodeIds: [target.frameId],
          },
          transparent: true,
          grid: false,
          rasterProfile: 'figma',
        }))
        rustExpected.set(`${target.key}@${scale}x`, {
          width,
          height,
          rgba,
          rgbaSha256: sha256(rgba),
        })
      }
    }
  } finally {
    engine.free()
  }

  await assertCurrentDesktopBuild(application)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(CORE_|VITE_DESIGN_|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_)/.test(key)))
  app = await _electron.launch({
    executablePath,
    args: [application, '--desktop-isolated-profile'],
    cwd: application,
    env: scratch.environment(env),
    chromiumSandbox: true,
    timeout: 45000,
  })
  child = app.process()
  const page = await app.firstWindow({ timeout: 45000 })
  page.on('pageerror', error => result.pageErrors.push(String(error)))
  page.on('console', msg => {
    if (msg.type() === 'error') result.consoleErrors.push(msg.text())
  })

  result.window = await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    window.setContentSize(1440, 900)
    window.setIgnoreMouseEvents(true)
    window.showInactive()
    window.webContents.setBackgroundThrottling(false)
    return { electron: process.versions.electron, size: window.getContentSize() }
  })

  await page.locator('.app-shell[data-editor-ready="true"]').waitFor({ timeout: 45000 })
  await app.evaluate(({ dialog, Menu, BrowserWindow }, targetPath) => {
    const orig = dialog.showOpenDialog.bind(dialog)
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = orig
      return { canceled: false, filePaths: [targetPath] }
    }
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('design-app:'))
    const walk = menu => {
      for (const item of menu?.items ?? []) {
        if (item.accelerator === 'CmdOrCtrl+O') return item
        const sub = item.submenu ? walk(item.submenu) : null
        if (sub) return sub
      }
      return null
    }
    const openItem = walk(Menu.getApplicationMenu())
    if (!openItem || !win) throw new Error('Open File menu item missing')
    openItem.click(openItem, win, win.webContents)
  }, fdPath)
  await expect(page.locator('.local-home')).toHaveCount(0, { timeout: 30000 })
  const figmaModeBtn = page.locator('.ui-mode-switch').getByRole('button', { name: 'Figma', exact: true })
  if (await figmaModeBtn.isVisible().catch(() => false)) {
    await figmaModeBtn.click()
    await expect(page.locator('.editor-shell')).toHaveAttribute('data-ui-mode', 'figma', { timeout: 15000 })
  }
  const notice = page.getByRole('button', { name: '关闭导入提示', exact: true })
  if (await notice.isVisible()) await notice.click()
  await expect(page.locator('.save-status-label')).toHaveText(/^(已自动保存到工作副本|已保存到磁盘文件|已保存)$/, { timeout: 45000 })

  const canvas = page.getByTestId('canvas')
  const readCompositorBacking = async () => {
    const frames = await canvas.locator('canvas.kernel-compositor:visible').evaluateAll(elements =>
      Promise.all(elements.map(async el => {
        const { width, height } = el
        const copy = new OffscreenCanvas(width, height)
        const ctx = copy.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
        if (!ctx || !width || !height) throw Error('Displayed WebGPU compositor canvas has no readable backing')
        ctx.drawImage(el, 0, 0)
        const rgba = ctx.getImageData(0, 0, width, height).data
        let nonBlankPixels = 0
        for (let i = 0; i < rgba.length; i += 4) {
          if (rgba[i + 3] > 0 && (rgba[i] !== 245 || rgba[i + 1] !== 245 || rgba[i + 2] !== 245)) {
            nonBlankPixels++
          }
        }
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', rgba))
        return {
          width,
          height,
          nonBlankPixels,
          rgbaSha256: Array.from(digest, b => b.toString(16).padStart(2, '0')).join(''),
        }
      })),
    )
    assert.ok(frames.length > 0 && frames.some(f => f.nonBlankPixels > 100), 'Visible WebGPU compositor canvas is blank')
    return frames
  }

  // 1. Verify live Metal WebGPU canvas tile readiness + screenshot on the 10-board Overview page.
  const overviewReady = await waitForNativeZoomFrame(page, { timeoutMs: 60000 })
  assertNativeZoomFrame(overviewReady.current)
  const overviewFrames = await readCompositorBacking()
  const canvasBounds = await canvas.boundingBox()
  assert.ok(canvasBounds && canvasBounds.width > 200 && canvasBounds.height > 200, 'Missing visible canvas bounds')
  const overviewShotPath = path.join(output, 'overview-webgpu-canvas.png')
  await page.screenshot({ path: overviewShotPath, clip: canvasBounds, timeout: 45000 })
  result.overviewCanvas = {
    inPageMs: overviewReady.inPageMs,
    dpr: overviewReady.current.dpr,
    renderer: overviewReady.current.tiles.find(t => t.detailReady === 'true')?.renderer,
    detailReady: true,
    compositorFrames: overviewFrames,
    screenshotSha256: sha256(await readFile(overviewShotPath)),
  }
  console.log(JSON.stringify({ step: 'overview-webgpu-ready', ...result.overviewCanvas }))

  // Ensure the page list in the left sidebar is expanded so we can switch pages via real UI clicks.
  const pagesSection = page.locator('section.layers-pages')
  if ((await pagesSection.getAttribute('data-pages-expanded')) !== 'true') {
    await pagesSection.locator('button.pages-current').click()
    await expect(pagesSection).toHaveAttribute('data-pages-expanded', 'true')
  }

  // 2. Iterate through all 10 calibration pages, verify WebGPU canvas readiness, and export 1x + 2x PNGs via UI.
  for (const target of exportTargets) {
    await pagesSection.locator(`.page-row[data-layer-drop-page="${target.pageId}"] > button.page`).click()
    const frameReady = await waitForNativeZoomFrame(page, { timeoutMs: 60000 })
    assertNativeZoomFrame(frameReady.current)
    const backing = await readCompositorBacking()

    await page.getByTestId(`layer-${target.frameId}`).click({ timeout: 30000 })
    const panel = page.getByRole('region', { name: '图层导出设置', exact: true })
    const remove = panel.getByRole('button', { name: /^删除导出设置/ })
    while (await remove.count()) await remove.first().click()
    await panel.getByRole('button', { name: '添加图层导出设置', exact: true }).click()
    const formatControl = panel.getByLabel('导出格式 1', { exact: true })
    if ((await formatControl.evaluate(el => el.tagName.toLowerCase())) === 'select') {
      await formatControl.selectOption('png')
    } else if ((await formatControl.getAttribute('data-value')) !== 'png') {
      await formatControl.click()
      await page.getByRole('listbox', { name: '导出格式 1', exact: true })
        .getByRole('option', { name: /^PNG$/i }).first().click()
      await expect(formatControl).toHaveAttribute('data-value', 'png')
    }
    const scaleField = panel.getByRole('spinbutton', { name: '导出倍率 1', exact: true })
    const exportBtn = panel.getByRole('button', { name: `导出 ${target.frameName}`, exact: true })

    const exports = {}
    for (const scale of [1, 2]) {
      const start = performance.now()
      await scaleField.fill(String(scale))
      await scaleField.press('Enter')
      await expect(scaleField).toHaveAttribute('aria-valuenow', String(scale))

      const downloadName = scale === 1 ? `${target.frameName}.png` : `${target.frameName}@2x.png`
      const destination = path.join(output, downloadName)
      await app.evaluate(({ dialog }, targetPath) => {
        const orig = dialog.showSaveDialog.bind(dialog)
        dialog.showSaveDialog = async () => {
          dialog.showSaveDialog = orig
          return { canceled: false, filePath: targetPath }
        }
      }, destination)

      await exportBtn.click()
      await expect(panel.getByRole('status')).toHaveText(new RegExp(`^已保存 `), { timeout: 60000 })
      const previewToggle = panel.locator('details.node-export-live-preview > summary')
      if (await previewToggle.isVisible().catch(() => false)) {
        const isOpen = await panel.locator('details.node-export-live-preview').evaluate(el => el.hasAttribute('open'))
        if (!isOpen) await previewToggle.click()
        const previewImg = panel.locator('.node-export-live-preview-box img').first()
        await expect.poll(() => previewImg.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true)
      }

      const pngBytes = await readFile(destination)
      const decoded = decodePngRgba(pngBytes)
      const expected = rustExpected.get(`${target.key}@${scale}x`)
      assert.equal(decoded.width, expected.width, `${target.key}@${scale}x width`)
      assert.equal(decoded.height, expected.height, `${target.key}@${scale}x height`)
      const { differentPixels, maxChannelDelta } = diffRgba(decoded.rgba, expected.rgba)
      const actualRgbaSha256 = sha256(decoded.rgba)
      assert.equal(differentPixels, 0, `${target.key}@${scale}x differed from Rust calibration output on ${differentPixels} px`)
      assert.equal(maxChannelDelta, 0, `${target.key}@${scale}x maxChannelDelta ${maxChannelDelta}`)
      assert.equal(actualRgbaSha256, expected.rgbaSha256, `${target.key}@${scale}x RGBA SHA-256 mismatch`)

      // Additional oracle assertions for 44:50 texture and #1643 Q16/leaf parity
      let officialTextureDiff
      if (target.key === 'texture-44-50' && scale === 1) {
        officialTextureDiff = diffRgba(decoded.rgba, officialTextureDecoded.rgba)
        assert.deepEqual(officialTextureDiff, { differentPixels: 0, maxChannelDelta: 0 }, '44:50 1x export must match frozen browser texture.png 0/0')
      }
      if (target.key === 'passthrough-q16-leaf' && scale === 1) {
        const partialIdx = (48 * 128 + 32) * 4
        const ptIdx = (48 * 128 + 90) * 4
        assert.deepEqual([...decoded.rgba.slice(partialIdx, partialIdx + 4)], [161, 166, 157, 255], 'Direct partial solid leaf RGBA')
        assert.deepEqual([...decoded.rgba.slice(ptIdx, ptIdx + 4)], [248, 231, 190, 255], 'Pass-through 0.875 Q16 RGBA')
      }

      exports[`${scale}x`] = {
        file: downloadName,
        width: decoded.width,
        height: decoded.height,
        pngBytes: pngBytes.length,
        pngSha256: sha256(pngBytes),
        rgbaSha256: actualRgbaSha256,
        rustRgbaSha256: expected.rgbaSha256,
        differentPixels,
        maxChannelDelta,
        ...(officialTextureDiff ? { officialBrowserTextureDiff: officialTextureDiff } : {}),
        wallMs: Math.round(performance.now() - start),
      }
    }

    const boardRecord = {
      key: target.key,
      pageName: target.pageName,
      webgpuReadyMs: frameReady.inPageMs,
      compositorNonBlankPixels: backing[0].nonBlankPixels,
      compositorRgbaSha256: backing[0].rgbaSha256,
      exports,
    }
    result.boards.push(boardRecord)
    console.log(JSON.stringify({ step: 'board-verified', key: target.key, exports1x: exports['1x'].pngSha256, exports2x: exports['2x'].pngSha256 }))
  }

  await canvas.focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s')
  await page.waitForTimeout(300)
  assert.deepEqual(result.pageErrors, [], `Unexpected page errors: ${result.pageErrors.join('; ')}`)
  assert.deepEqual(result.consoleErrors, [], `Unexpected console errors: ${result.consoleErrors.join('; ')}`)
  result.status = 'passed'
} catch (error) {
  result.status = 'failed'
  result.failure = String(error?.stack ?? error)
  console.error(error)
  process.exitCode = 1
} finally {
  try {
    await writeFile(path.join(output, 'result.json'), JSON.stringify(result, null, 2) + '\n')
  } finally {
    await closeTestElectron(scratch, app, child)
  }
}

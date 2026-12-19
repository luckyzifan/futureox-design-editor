// Run after staging the development renderer, backend and native helpers.
// Compares two ways to read one authored node, then exercises a camera move
// on the same saved scene. UI animation callbacks do not measure physical presentation.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { createTestScratch, closeTestElectron } from '../../../scripts/lib/test-scratch.mjs'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { assertCompleteRendererOutput } from './renderer-staging.mjs'

async function compare({ dense, overlap, negative }) {
  const count = dense ? 8192 : 640, columns = dense ? 128 : 32
  const workspace = window.coreDesktop.workspace
  const id = crypto.randomUUID(), root = crypto.randomUUID()
  const nodeIds = [], nodes = {}
  for (let n = 0; n < count; n++) {
    const key = '30000000-0000-4000-8000-' + String(n).padStart(12, '0')
    nodeIds.push(key)
    const paint = { id:key.replace(/^3/,'4'), kind:'solid', color:'#3185fe', opacity:1, visible:true,
      angle:90, stops:[], fit:'cover', blend:'normal' }
    if (overlap) paint.color = ['#ff2940','#3185fe','#e08917','#29aa76','#153564'][n % 5]
    if (negative) paint.opacity = .65
    nodes[key] = { id:key, kind:'rectangle', width:overlap ? 30.125 : 20, height:overlap ? 28.75 : 20, name:'Synthetic ' + n, unknown:'a'.repeat(dense ? 128 : 2600),
      transform:[1,0,0,1,(n % columns)*24,Math.floor(n / columns)*24], visible:true, locked:false, opacity:1,
      children:[], fills:[paint], strokes:[], effects:[], radii:[0,0,0,0], smoothing:0, clip:false, mask:false,
      blend:'normal', points:6, innerRadius:0.45, text:'', fontSize:28 }
  }
  const doc = { id, name:'Synthetic', schemaVersion:6, pages:[{ id:root, name:'Page', background:'#ffffff', children:nodeIds }], nodes }
  const documentJson = JSON.stringify(doc)
  const save = await workspace.commit({ documentJson, expectedRevision:null, mutationId:crypto.randomUUID() })
  if (save.status !== 'ok') throw Error('Synthetic workspace commit failed')
  const key = nodeIds[300], revision = save.revision
  const query = async () => {
    const result = await workspace.nodes({ id, revision, nodeIds:[key] })
    if (result.status !== 'ok' || Object.keys(result.nodes).length !== 1) throw Error('Invalid node batch')
    return result.nodes[key]
  }
  const open = async () => {
    const result = await workspace.open({ id, revision })
    if (result.status !== 'ok') throw Error('Full open failed')
    return JSON.parse(result.documentJson).nodes[key]
  }
  const normalize = value => JSON.stringify(value, (_,item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(field => [field,item[field]])) : item)
  const expected = normalize(nodes[key])
  const verify = node => {
    if (normalize(node) !== expected) throw Error('Node mismatch')
  }
  verify(await open())
  verify(await query())
  const full = [], point = []
  for (let i = 0; i < 4; i++) for (const read of [open, query, query, open]) {
    const start = performance.now()
    const node = await read()
    const ms = performance.now() - start
    verify(node)
    if (read === open) full.push(ms)
    else point.push(ms)
  }
  // Keep each mutation reversible. Confirm the final canonical version has
  // exactly the first receipt's digest before driving the camera.
  const times = [], last = nodeIds.at(-1)
  let head = save
  for (let i=0; i<10; i++) {
    const change = { id, expectedRevision:head.revision, mutationId:crypto.randomUUID(),
      delta:{nodes:{[last]:{name:i%2 ? nodes[last].name : nodes[last].name.replace('Synthetic','Temporary')}}} }
    const start = performance.now()
    const next = await workspace.commitDelta(change)
    const elapsed = performance.now()-start
    if (next.status !== 'ok' || next.revision !== head.revision+1) throw Error('Delta commit failed')
    if (i>=2) times.push(elapsed)
    head=next
  }
  if (head.hash !== save.hash) throw Error('Unexpected canonical digest after restoring the original name')
  return { count, bytes:new TextEncoder().encode(documentJson).length, full, point, warmDelta:times, width:innerWidth, height:innerHeight }
}

async function camera(page, continuous) {
  await page.reload()
  await page.waitForSelector('.app-shell[data-desktop-ready="true"]', { timeout:45000 })
  if (await page.getByTestId('home-new-design').isVisible())
    await page.locator('.local-home-file').filter({ hasText:'Synthetic' }).click({ timeout:10000 })
  await page.waitForFunction(() => [...document.querySelectorAll('input')].some(el => el.value === 'Synthetic'), null, { timeout:20000 })
  const settle = () => page.waitForFunction(() => {
    const surface = document.querySelector('.kernel-presentation')?.dataset
    const tile = document.querySelector('.kernel-tiles')?.dataset
    return surface?.presentationReady === 'true' && tile?.detailReady === 'true' &&
      tile.rasterPhaseExact === 'true' && tile.samplingMode === 'native' &&
      surface.cameraZoom && surface.cameraZoom === surface.requestedCameraZoom
  }, null, { timeout:45000 })
  await settle()
  // Read initial and settled pixels only after stopping each latency timer.
  const snapshot = () => page.evaluate(async () => {
    const source = document.querySelector('.kernel-presentation canvas[data-frame-visible="true"]')
    if (!(source instanceof HTMLCanvasElement) || !source.width || !source.height) throw Error('Missing drawing canvas')
    const copy = document.createElement('canvas')
    copy.width = source.width
    copy.height = source.height
    const context = copy.getContext('2d')
    context.drawImage(source, 0, 0)
    const bytes = context.getImageData(0,0,copy.width,copy.height).data
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    return { rgbaBytes:bytes.length, digest:Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,'0')).join('') }
  })
  console.log(JSON.stringify(await snapshot()))
  const pos = await page.getByTestId('canvas').boundingBox()
  assert.ok(pos)
  await page.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2)
  const zoom = await page.locator('.kernel-presentation').getAttribute('data-camera-zoom')
  await page.evaluate(() => {
    const times = [], frames = new Set(), requests = new Set(), visual = new Set()
    let raf, startFrames, lastFrames, peakBytes = 0
    const resident = () => {
      const node = document.querySelector('.kernel-compositor[data-compositor-frames]')
      if (!node) return
      const frames = Number(node.dataset.compositorFrames)
      if (Number.isSafeInteger(frames)) {
        if (lastFrames !== undefined && lastFrames > frames) throw Error('Presenter changed while sampling')
        startFrames ??= frames
        lastFrames = frames
      }
      peakBytes = Math.max(peakBytes, Number(node.dataset.compositorBytes) || 0)
    }
    resident()
    const sample = time => {
      times.push(time)
      resident()
      const surface = document.querySelector('.kernel-presentation')?.dataset
      if (surface?.cameraZoom) frames.add(surface.cameraZoom)
      if (surface?.requestedCameraZoom) requests.add(surface.requestedCameraZoom)
      if (surface?.visualCameraX) visual.add(surface.visualCameraX)
      if (times.length < 4096) raf = requestAnimationFrame(sample)
    }
    raf = requestAnimationFrame(sample)
    window.endCameraObservation = () => {
      cancelAnimationFrame(raf)
      resident()
      delete window.endCameraObservation
      const intervals = times.slice(1).map((t,i) => t - times[i]).sort((a,b) => a-b)
      const percentile = p => intervals[Math.ceil(intervals.length * p)-1]
      return { renderer:document.querySelector('.kernel-tiles')?.dataset.renderer, uiIntervals:intervals.length,
        p50ms:percentile(.5), p95ms:percentile(.95), distinctFrameZooms:frames.size,
        distinctRequests:requests.size, distinctVisualX:visual.size,
        compositorFrameDelta:startFrames === undefined ? null : lastFrames-startFrames, peakResidentBytes:peakBytes || null }
    }
  })
  const settledZooms = new Set([zoom])
  const releaseToDetailMs = [], motion = []
  for (const step of [-5, -5, 5, -5]) {
    const before = await page.locator('.kernel-presentation').getAttribute('data-requested-camera-zoom')
    await page.keyboard.down('Control')
    try {
      if (continuous) {
        // Deliberately synthetic. Exercise the actual wheel/React/worker path
        // once per rAF, independent of Playwright pointer dispatch latency.
        motion.push(await page.getByTestId('canvas').evaluate(async (el,delta) => {
          const rect = el.getBoundingClientRect()
          const count = () => Number(document.querySelector('.kernel-compositor[data-compositor-frames]')?.dataset.compositorFrames)
          const initial = count(), first = performance.now(), views = new Set()
          const ticks = [], visual = new Set(), placements = new Set()
          for (let i=0;i<120;i++) {
            ticks.push(await new Promise(resolve => requestAnimationFrame(resolve)))
            const surface = document.querySelector('.kernel-presentation')
            views.add(surface?.dataset.requestedCameraZoom)
            if (surface?.dataset.visualCameraX) visual.add(surface.dataset.visualCameraX)
            const placed = surface?.querySelector('canvas[data-camera-reprojected="true"]')?.style.transform
            if (placed) placements.add(placed)
            el.dispatchEvent(new WheelEvent('wheel',{ bubbles:true, cancelable:true, ctrlKey:true, deltaY:delta/8,
              clientX:rect.left+rect.width/2, clientY:rect.top+rect.height/2 }))
          }
          const elapsedMs = performance.now() - first, submitted = count() - initial
          const gaps = ticks.slice(1).map((t,i) => t-ticks[i]).sort((a,b)=>a-b)
          if (!Number.isSafeInteger(submitted) || submitted<0 || views.size<2) throw Error('Missing motion observations')
          return { elapsedMs, inputs:ticks.length, distinctRequests:views.size, distinctVisualX:visual.size,
            distinctCssTransforms:placements.size, compositorFrameDelta:submitted,
            uiP50ms:gaps[59], uiP95ms:gaps[113] }
        },step))
      } else for (let i = 0; i < 15; i++) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())))
        await page.mouse.wheel(0, step)
      }
    } finally { await page.keyboard.up('Control') }
    const released = performance.now()
    await page.waitForFunction(start => document.querySelector('.kernel-presentation')?.dataset.requestedCameraZoom !== start, before, { timeout:8000 })
    await settle()
    releaseToDetailMs.push(performance.now()-released)
    const timings = await page.evaluate(() => {
      const { compileMs, graphMs, checkpointMs, finishMs, refineMs, tilesRendered } =
        document.querySelector('.kernel-tiles').dataset
      return Object.fromEntries(Object.entries({ compileMs, graphMs, checkpointMs, finishMs, refineMs, tilesRendered })
        .filter(([,value]) => value && Number.isFinite(Number(value))).map(([key,value]) => [key, Number(value)]))
    })
    console.log(JSON.stringify({ exact:await snapshot(), timings }))
    settledZooms.add(await page.locator('.kernel-presentation').getAttribute('data-camera-zoom'))
  }
  const result = await page.evaluate(() => window.endCameraObservation())
  if (continuous) console.log(JSON.stringify({ motion }))
  const adapter = await page.evaluate(async () => (await navigator.gpu?.requestAdapter())?.info?.architecture)
  console.log(JSON.stringify({ ...result, adapter, releaseToDetailMs, distinctSettledZooms:settledZooms.size }))
  assert.equal(result.renderer, 'webgpu')
  assert.ok(result.uiIntervals > 0 && result.uiIntervals < 4095)
  assert.ok(result.distinctRequests > 2 && result.distinctFrameZooms > 2 && settledZooms.size > 2)
  return { changed:true, settled:true }
}

async function run() {
  const desktop = fileURLToPath(new URL('..', import.meta.url))
  const { _electron } = createRequire(new URL('../../design-client/package.json', import.meta.url))('@playwright/test')
  const executablePath = process.env.FUTUREOX_ELECTRON_BINARY || createRequire(import.meta.url)('electron')
  const manifest = await assertCurrentDesktopBuild(desktop)
  console.log(JSON.stringify({ profile:manifest.profile, renderExperiments:manifest.renderExperiments }))
  await assertCompleteRendererOutput(path.join(desktop,'dist','renderer'))
  const scratch = await createTestScratch('workspace-nodes-')
  let app, child
  try {
    const env = scratch.environment(Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_|CORE_WORKSPACE_UPGRADE_BLOCKS|FORMA_LOCAL_)/.test(key))))
    app = await _electron.launch({ executablePath, args:[desktop,'--desktop-gui-test'], chromiumSandbox:true, env, timeout:45000 })
    child = app.process()
    const page = await app.firstWindow({ timeout:30000 })
    const metrics = await app.evaluate(({ BrowserWindow,screen,powerMonitor,app }) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1250,800)
      const display = screen.getDisplayMatching(win.getBounds())
      return { refresh:display.displayFrequency, dpr:display.scaleFactor, onBattery:powerMonitor.isOnBatteryPower(),
        temporary:app.getPath('userData').startsWith(process.env.TMPDIR + '/forma-desktop-smoke-') }
    })
    assert.equal(metrics.temporary, true)
    console.log(JSON.stringify(metrics))
    await page.waitForSelector('.app-shell[data-desktop-ready="true"]', { timeout:45000 })
    const dense = process.argv.includes('--dense'), continuous = process.argv.includes('--continuous')
    const overlap = process.argv.includes('--overlap'), negative = process.argv.includes('--negative')
    console.log(JSON.stringify({ dense, continuous, overlap, negative }))
    console.log(JSON.stringify(await page.evaluate(compare,{ dense, overlap, negative })))
    console.log(JSON.stringify(await camera(page,continuous)))
  } finally {
    await closeTestElectron(scratch,app,child,{closeTimeoutMs:15000})
  }
}

if (isMainScript(import.meta.url)) await run()

// Run after staging the development renderer, backend and native helpers.
// Compares two ways to read one authored node, then exercises a camera move
// on the same saved scene. UI animation callbacks do not measure physical presentation.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { electronAppDirectory, electronLaunchArgs } from './lib/electron-app-path.mjs'
import path from 'node:path'
import { createTestScratch, closeTestElectron } from '../../../scripts/lib/test-scratch.mjs'
import { isMainScript } from '../../../scripts/lib/invoked.mjs'
import { assertCurrentDesktopBuild } from './build-inputs.mjs'
import { assertCompleteRendererOutput } from './renderer-staging.mjs'

async function compare() {
  const workspace = window.coreDesktop.workspace
  const id = crypto.randomUUID(), root = crypto.randomUUID()
  const nodeIds = [], nodes = {}
  for (let n = 0; n < 640; n++) {
    const key = '30000000-0000-4000-8000-' + String(n).padStart(12, '0')
    nodeIds.push(key)
    const paint = { id:key.replace(/^3/,'4'), kind:'solid', color:'#3185fe', opacity:1, visible:true,
      angle:90, stops:[], fit:'cover', blend:'normal' }
    nodes[key] = { id:key, kind:'rectangle', width:20, height:20, name:'Synthetic ' + n, unknown:'a'.repeat(2600),
      transform:[1,0,0,1,(n % 32)*24,Math.floor(n / 32)*24], visible:true, locked:false, opacity:1,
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
  return { bytes:new TextEncoder().encode(documentJson).length, full, point, width:innerWidth, height:innerHeight }
}

async function camera(page) {
  await page.reload()
  await page.waitForSelector('.app-shell[data-desktop-ready="true"]', { timeout:45000 })
  if (await page.getByTestId('home-new-design').isVisible())
    await page.locator('.local-home-file').filter({ hasText:'Synthetic' }).click({ timeout:10000 })
  await page.waitForFunction(() => [...document.querySelectorAll('input')].some(el => el.value === 'Synthetic'), null, { timeout:20000 })
  const settle = () => page.waitForFunction(() => {
    const surface = document.querySelector('.kernel-presentation')?.dataset
    return surface?.presentationReady === 'true' &&
      document.querySelector('.kernel-tiles')?.dataset.detailReady === 'true' &&
      surface.cameraZoom && surface.cameraZoom === surface.requestedCameraZoom
  }, null, { timeout:45000 })
  await settle()
  const pos = await page.getByTestId('canvas').boundingBox()
  assert.ok(pos)
  await page.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2)
  const zoom = await page.locator('.kernel-presentation').getAttribute('data-camera-zoom')
  await page.evaluate(() => {
    const times = [], frames = new Set(), requests = new Set(), visual = new Set()
    let raf
    const sample = time => {
      times.push(time)
      const surface = document.querySelector('.kernel-presentation')?.dataset
      if (surface?.cameraZoom) frames.add(surface.cameraZoom)
      if (surface?.requestedCameraZoom) requests.add(surface.requestedCameraZoom)
      if (surface?.visualCameraX) visual.add(surface.visualCameraX)
      if (times.length < 4096) raf = requestAnimationFrame(sample)
    }
    raf = requestAnimationFrame(sample)
    window.endCameraObservation = () => {
      cancelAnimationFrame(raf)
      delete window.endCameraObservation
      const intervals = times.slice(1).map((t,i) => t - times[i]).sort((a,b) => a-b)
      const percentile = p => intervals[Math.ceil(intervals.length * p)-1]
      return { renderer:document.querySelector('.kernel-tiles')?.dataset.renderer, uiIntervals:intervals.length,
        p50ms:percentile(.5), p95ms:percentile(.95), distinctFrameZooms:frames.size,
        distinctRequests:requests.size, distinctVisualX:visual.size }
    }
  })
  const settledZooms = new Set([zoom])
  for (const step of [-5, -5, 5, -5]) {
    const before = await page.locator('.kernel-presentation').getAttribute('data-requested-camera-zoom')
    await page.keyboard.down('Control')
    try {
      for (let i = 0; i < 15; i++) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())))
        await page.mouse.wheel(0, step)
      }
    } finally { await page.keyboard.up('Control') }
    await page.waitForFunction(start => document.querySelector('.kernel-presentation')?.dataset.requestedCameraZoom !== start, before, { timeout:8000 })
    await settle()
    settledZooms.add(await page.locator('.kernel-presentation').getAttribute('data-camera-zoom'))
  }
  const result = await page.evaluate(() => window.endCameraObservation())
  const adapter = await page.evaluate(async () => (await navigator.gpu?.requestAdapter())?.info?.architecture)
  console.log(JSON.stringify({ ...result, adapter, distinctSettledZooms:settledZooms.size }))
  assert.equal(result.renderer, 'webgpu')
  assert.ok(result.uiIntervals > 0 && result.uiIntervals < 4095)
  assert.ok(result.distinctRequests > 2 && result.distinctFrameZooms > 2 && settledZooms.size > 2)
  return { changed:true, settled:true }
}

async function run() {
  const desktop = electronAppDirectory(import.meta.url)
  const { _electron } = createRequire(new URL('../../design-client/package.json', import.meta.url))('@playwright/test')
  const executablePath = process.env.FUTUREOX_ELECTRON_BINARY || createRequire(import.meta.url)('electron')
  await assertCurrentDesktopBuild(desktop)
  await assertCompleteRendererOutput(path.join(desktop,'dist','renderer'))
  const scratch = await createTestScratch('workspace-nodes-')
  let app, child
  try {
    const env = scratch.environment(Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|LD_PRELOAD|DYLD_|CORE_WORKSPACE_UPGRADE_BLOCKS|FORMA_LOCAL_)/.test(key))))
    app = await _electron.launch({ executablePath, args:electronLaunchArgs(desktop, ['--desktop-gui-test']), chromiumSandbox:true, env, timeout:45000 })
    child = app.process()
    const page = await app.firstWindow({ timeout:30000 })
    const metrics = await app.evaluate(({ BrowserWindow,screen,powerMonitor,app }, privatePrefix) => {
      const win = BrowserWindow.getAllWindows()[0]
      win.setContentSize(1250,800)
      const display = screen.getDisplayMatching(win.getBounds())
      return { refresh:display.displayFrequency, dpr:display.scaleFactor, onBattery:powerMonitor.isOnBatteryPower(),
        temporary:app.getPath('userData').startsWith(privatePrefix) }
    }, path.join(scratch.tmp, 'forma-desktop-smoke-'))
    assert.equal(metrics.temporary, true)
    console.log(JSON.stringify(metrics))
    await page.waitForSelector('.app-shell[data-desktop-ready="true"]', { timeout:45000 })
    console.log(JSON.stringify(await page.evaluate(compare)))
    console.log(JSON.stringify(await camera(page)))
  } finally {
    await closeTestElectron(scratch,app,child,{closeTimeoutMs:15000})
  }
}

if (isMainScript(import.meta.url)) await run()

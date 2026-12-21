import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, access } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyMacDockIcon, macWindowOptions } from '../src/window-integration.mjs'
const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const client = path.resolve(desktop, '../design-client')
const text = name => readFile(path.join(desktop, name), 'utf8')
const icon = name => readFile(path.join(desktop, 'assets/branding', name))

test('original vector master is local, script-free and not a remote brand image', async () => {
  const svg = await readFile(path.join(client, 'public/branding/futureox-desgin.svg'), 'utf8')
  assert.match(svg, /viewBox="0 0 512 512"/)
  assert.match(svg, /Futureox \/ original F-D brand icon/)
  assert.doesNotMatch(svg, /<script|<image|<foreignObject|href="(?!#)|figma|electron/i)
  assert.ok((svg.match(/<path /g) || []).length >= 3)
})
test('PNG resources have correct size and transparent RGBA data', async () => {
  for (const size of [16,32,64,128,256,512,1024]) {
    const png = await icon(size === 1024 ? 'futureox-desgin.png' : `futureox-desgin-${size}.png`)
    assert.equal(png.subarray(0,8).toString('hex'), '89504e470d0a1a0a')
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
    assert.equal(png[25], 6)
  }
})
test('Windows ICO contains genuine multi-size entries and macOS ICNS has valid chunks', async () => {
  const ico = await icon('futureox-desgin.ico')
  assert.equal(ico.readUInt16LE(0), 0); assert.equal(ico.readUInt16LE(2), 1)
  const sizes=[]
  for(let i=0;i<ico.readUInt16LE(4);i++) {
    const offset=6+i*16, length=ico.readUInt32LE(offset+8), start=ico.readUInt32LE(offset+12)
    sizes.push(ico[offset] || 256)
    assert.ok(start+length<=ico.length && length>0)
  }
  assert.deepEqual(sizes,[16,24,32,48,64,128,256])
  const icns = await icon('futureox-desgin.icns')
  assert.equal(icns.toString('ascii',0,4),'icns'); assert.equal(icns.readUInt32BE(4),icns.length)
  const chunks=[]; let offset=8
  while(offset<icns.length) {
    chunks.push(icns.toString('ascii',offset,offset+4)); const size=icns.readUInt32BE(offset+4)
    assert.ok(size>=8 && offset+size<=icns.length); offset+=size
  }
  assert.equal(offset,icns.length); assert.ok(chunks.includes('ic10'))
})
test('Desktop renderer icons and editor share the original brand', async () => {
  const html=await readFile(path.join(client,'index.html'),'utf8')
  for(const resource of ['branding/futureox-desgin.svg','branding/favicon.ico','branding/apple-touch-icon.png']) {
    assert.ok(html.includes(`href="/${resource}"`)); await access(path.join(client,'public',resource))
  }
  assert.equal(html.includes('manifest.webmanifest'), false)
  const app=await readFile(path.join(client,'src/App.tsx'),'utf8')
  assert.match(app, /className="brand-mark" src=\{webPath\('\/branding\/futureox-desgin\.svg'\)\}/)
  assert.doesNotMatch(app, /className="brand-mark">f</)
})
test('development and packaged windows use owned assets on every platform', async () => {
  const main=await text('src/main.mjs')
  assert.match(main, /path.resolve\(here, '\.\.\/assets\/branding'/)
  assert.match(main, /process.platform === 'win32' \? 'futureox-desgin.ico' : process.platform === 'darwin' \? 'futureox-desgin-macos.png' : 'futureox-desgin.png'/)
  // Unpackaged macOS sessions feed the owned source to a cached 512 px Dock tile;
  // packaged apps keep their bundled multi-resolution .icns.
  assert.match(main, /applyMacDockIcon\(brandIcon, \{ app, nativeImage, isPackaged: app\.isPackaged \}\)/)
  const integration = await text('src/window-integration.mjs')
  assert.match(integration, /export function applyMacDockIcon/)
  assert.match(integration, /if \(platform !== 'darwin' \|\| isPackaged/)
  assert.match(integration, /source\.resize\(\{ width: 512, height: 512 \}\)/)
  assert.match(main, /new BrowserWindow\(\{\s*icon: brandIcon,/)
  const windowSource = main.slice(main.indexOf('window = new BrowserWindow'))
  assert.match(windowSource, /\.\.\.macWindowOptions\(process\.platform\),/)
  const mac = macWindowOptions('darwin')
  assert.equal(mac.titleBarStyle, 'hiddenInset')
  assert.deepEqual(mac.trafficLightPosition, { x: 12, y: 12 })
  assert.deepEqual(macWindowOptions('win32'), {})
  assert.deepEqual(macWindowOptions('linux'), {})
  assert.doesNotMatch(main, /icon:\s*[^\n]*(electron\.(png|ico|icns)|default_app)/i)
  const pack=await text('scripts/package.mjs')
  assert.match(pack, /cp\(path.join\(root, 'assets'\), path.join\(staging, 'assets'\)/)
  assert.match(pack, /icon: path.join\(root, 'assets\/branding', `futureox-desgin\.\$\{process.platform === 'darwin' \? 'icns' : process.platform === 'win32' \? 'ico' : 'png'\}`\)/)
  const inputs=await text('scripts/build-inputs.mjs')
  assert.ok(inputs.includes("'frontend/design-desktop/assets'"))
  const verify=await text('scripts/verify-package.mjs')
  assert.ok(verify.includes("[path.join(desktop, 'assets'), path.join(temporary, 'assets')]"))
})

test('macOS Dock icon helper skips packaged/non-macOS hosts and caches the 512 px resize across windows', () => {
  const iconPath = path.join('/tmp', `futureox-dock-test-${process.pid}-${Math.random()}.png`)
  const resized = { tag: 'resized-512' }
  let creates = 0
  let resizes = 0
  let sets = 0
  const nativeImage = {
    createFromPath(value) {
      assert.equal(value, iconPath)
      creates++
      return { isEmpty: () => false, resize(options) { resizes++; assert.deepEqual(options, { width: 512, height: 512 }); return resized } }
    },
  }
  const app = { dock: { setIcon(image) { sets++; assert.equal(image, resized) } } }
  assert.equal(applyMacDockIcon(iconPath, { platform: 'win32', isPackaged: false, app, nativeImage }), null)
  assert.equal(applyMacDockIcon(iconPath, { platform: 'darwin', isPackaged: true, app, nativeImage }), null)
  assert.equal(creates, 0)
  assert.equal(applyMacDockIcon(iconPath, { platform: 'darwin', isPackaged: false, app, nativeImage }), resized)
  assert.equal(applyMacDockIcon(iconPath, { platform: 'darwin', isPackaged: false, app, nativeImage }), resized)
  assert.equal(creates, 1)
  assert.equal(resizes, 1)
  assert.equal(sets, 2)
  // An empty/unreadable source is left untouched instead of replacing the Dock tile.
  assert.equal(applyMacDockIcon('/tmp/futureox-empty-icon.png', {
    platform: 'darwin', isPackaged: false, app,
    nativeImage: { createFromPath: () => ({ isEmpty: () => true, resize() { throw new Error('must not resize') } }) },
  }), null)
})

test('macOS has a distinct selected rounded-square source and native PNG', async () => {
  const mac = await icon('futureox-desgin-macos.png')
  assert.equal(mac.readUInt32BE(16), 1024); assert.equal(mac.readUInt32BE(20), 1024)
  assert.notDeepEqual(mac, await icon('futureox-desgin.png'))
  const svg = (await icon('futureox-desgin-macos.svg')).toString()
  assert.match(svg, /macOS icon presentation/)
  assert.match(svg, /3459d4/i)
  assert.doesNotMatch(svg, /73000000-0000-4000-8000-00000000000[6789]/)
  assert.doesNotMatch(svg, /74acdf|3978ac/i)
})

// Measured in 238420 with Main below Admin in the stack of preview
// starts. Cart is first in the archive and Welcome in the Layer List.
// Moving Cart to the front makes it the default without changing either flag.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createTestScratch } from '../../../scripts/lib/test-scratch.mjs'
import { exportSketch } from './sketch-overlay-drag.mjs'

const tool = process.env.SKETCHTOOL
assert.ok(tool, 'Provide the path to Sketch 2026.4.1 with SKETCHTOOL')
const native = (...args) => execFileSync(tool, args, { encoding: 'utf8', timeout: 60000 })
assert.match(native('--version'), /2026\.4\.1 \(238420\)/)
const { zipSync, strToU8, unzipSync } = createRequire(new URL('../../design-client/package.json', import.meta.url))('fflate')

function id(n){return '73877404-9912-47A6-8BCE-'+String(n).padStart(12,'0')}
function fixture(){
  const frame=(n,name,x,y,home=false)=>({_class:'group',groupBehavior:1,clippingBehavior:1,do_objectID:id(n),name,isFlowHome:home,
    frame:{_class:'rect',x,y,width:160,height:180},layers:[{_class:'rectangle',name:n===2?'Go to Order':'Color',do_objectID:id(100+n),
      ...(n===2?{flow:{_class:'MSImmutableFlowConnection',interactionTrigger:1,interactionAction:1,
        duration:0,animationType:-1,destinationArtboardID:id(3)}}:{}),
      frame:{_class:'rect',x:0,y:0,width:160,height:180},
      style:{_class:'style',fills:[{_class:'fill',isEnabled:true,fillType:0,color:{_class:'color',red:n/15,green:0.16,blue:1-n/15,alpha:1}}]}}]})
  const page=(n,name,layers)=>({_class:'page',do_objectID:id(n),name,layers})
  const pages=[page(1,'Main',[frame(2,'Cart',210,0,true),frame(3,'Order',420,0),frame(4,'Welcome',0,0,true)]),
    page(10,'Admin',[frame(11,'Account',210,0),frame(12,'Profile',0,0,true)])]
  const files={
    'document.json':{_class:'document',do_objectID:id(0),colorSpace:1,pages:pages.map(p=>({_class:'MSJSONFileReference',_ref_class:'MSImmutablePage',_ref:'pages/'+p.do_objectID}))},
    'meta.json':{app:'com.bohemiancoding.sketch3',appVersion:'2026.4.1',version:197,compatibilityVersion:99},
    'user.json':{},...Object.fromEntries(pages.map(p=>['pages/'+p.do_objectID+'.json',p])),
  }
  return zipSync(Object.fromEntries(Object.entries(files).map(([k,v])=>[k,strToU8(JSON.stringify(v))])))
}

async function checkFlags(file, main = [id(2), id(4)]) {
  native('migrate', file)
  const data = await readFile(file), zip = unzipSync(data)
  const pages = JSON.parse(Buffer.from(zip['document.json'])).pages.map(p => JSON.parse(Buffer.from(zip[p._ref + '.json'])))
  assert.deepEqual(pages.map(p => [p.name, p.layers.filter(n => n.isFlowHome).map(n => n.do_objectID)]),
    [['Main', main], ['Admin', [id(12)]]])
  return data
}

const portable = await createTestScratch('preview-starts-')
let sample
try {
  const file = path.join(portable.root, 'EntryPaths.sketch')
  await writeFile(file, fixture())
  sample = await checkFlags(file)
  console.log('PASS Sketch 238420 reads three flags on two pages')
  if (process.argv.includes('--kernel-only')) {
    const kernel = await import('../../design-client/src/generated/design-kernel/design_kernel.js')
    await kernel.default({ module_or_path: await readFile(new URL('../../design-client/public/kernel/design_kernel_bg.wasm', import.meta.url)) })
    const { document } = JSON.parse(kernel.import_sketch_json(sample))
    const output = kernel.export_sketch_json(JSON.stringify(document))
    const saved = path.join(portable.root, 'Saved.sketch')
    await writeFile(saved, output)
    await checkFlags(saved)
    console.log('PASS all page flags survive the release kernel and native reopen')
  }
} finally { await portable.remove() }
if (!process.argv.includes('--kernel-only')) {
  const { withGhentWindow } = await import('./ghent-window.mjs')
  await withGhentWindow(exercise, { fixture: () => sample, id, readyLayer: 2, bounds: [580,180], filename: 'EntryPaths.sketch' })
}

async function exercise({ app, page, expect, inspector, row, sel, tree, press, shot, scratch }) {
  const panel = inspector.locator('[data-property-section=sketch-start-points]')
  const names = panel.locator('.sketch-start-point button:first-child')
  const play = name => panel.getByRole('button', { name:'预览交互原型 · ' + name }).click()
  const selected = tree.locator('[data-layer-id][aria-selected=true]')
  const errors = []
  const open = async (action, n) => {
    const [p] = await Promise.all([app.waitForEvent('window'), action()])
    p.on('pageerror', error => errors.push(error.message))
    await expect(p.getByLabel('预览画框')).toHaveValue(id(n), { timeout:60000 })
    await expect(p.locator('.kernel-presentation').first()).toHaveAttribute('data-presentation-ready','true', { timeout:60000 })
    assert.match(p.url(), /prototype\.html$/)
    return p
  }
  const close = async p => {
    await p.bringToFront()
    const [, error] = await Promise.all([p.waitForEvent('close'), p.keyboard.press('Meta+w').catch(error => error)])
    assert.ok(p.isClosed())
    if (error && !error.message.includes('Target page, context or browser has been closed')) throw error
    await page.bringToFront()
  }
  await expect(names).toHaveText(['Welcome','Cart'])
  await shot('preview-starts')
  const p = await open(() => press('Meta+p'), 4)
  const picker = p.getByLabel('预览画框')
  const back = p.getByRole('button',{ name:'返回', exact:true })
  const flag = p.getByTestId('prototype-flag')
  const groups = () => picker.evaluate(el => [...el.children].map(g => [g.label, ...[...g.children].map(o => o.textContent)]))
  assert.deepEqual(await groups(), [
    ['起点','Profile','Welcome','Cart'], ['Main','Welcome','Order','Cart'], ['Admin','Profile','Account'],
  ])
  await picker.selectOption(id(12))
  await expect(back).toBeDisabled()
  await expect(flag).toBeDisabled()
  assert.equal((await groups())[1][0],'Main')
  const follow = async enabled => {
    if (!await p.getByTestId('prototype-follow').isVisible()) await p.locator('summary').click()
    if (await p.getByTestId('prototype-follow').isChecked() !== enabled) await p.getByTestId('prototype-follow').click()
    await expect(p.getByTestId('prototype-follow')).toBeChecked({checked:enabled})
    if (await p.getByTestId('prototype-follow').isVisible()) await p.locator('summary').click()
  }
  await follow(false)
  for (let i=0; i<2; i++) {
    await page.bringToFront()
    await play('Cart')
    await expect(picker).toHaveValue(id(2))
    await expect(selected).toHaveCount(0)
    await expect(back).toBeDisabled()
    await p.getByRole('button',{name:'Go to Order'}).click()
    await expect(picker).toHaveValue(id(3))
    await expect(back).toBeEnabled()
  }
  await picker.selectOption(id(4))
  await expect(back).toBeDisabled()
  await follow(true)
  await flag.click()
  await expect(flag).toHaveAttribute('aria-pressed','false')
  await expect(names).toHaveText(['Cart'])
  await close(p)
  console.log('PASS default start, ordered picker, cross-page jump, pinned replay, hotspot and history')

  const edited = path.join(scratch.root, 'Unmarked.sketch')
  await exportSketch(app, page, edited)
  await checkFlags(edited, [id(2)])
  await press('Meta+z')
  await expect(names).toHaveText(['Welcome','Cart'])
  const restored = path.join(scratch.root, 'Restored.sketch')
  await exportSketch(app, page, restored)
  await checkFlags(restored)
  await panel.getByRole('button',{ name:'在画布上显示画框 · Cart' }).click()
  await sel(2)
  await expect(panel).toHaveCount(0)
  console.log('PASS native reopen after unmark and undo; reveal selects the exact frame')

  await page.locator('[data-layer-drop-page="'+id(10)+'"] button.page').click()
  await expect(names).toHaveText(['Profile'])
  await row(11).click()
  await press('Enter')
  await sel(111)
  const other = await open(() => press('Meta+p'), 11)
  await expect(other.getByTestId('prototype-flag')).toHaveAttribute('aria-pressed','false')
  const ordered = await other.getByLabel('预览画框').evaluate(el => [...el.children].map(g => g.label))
  assert.deepEqual(ordered, ['起点','Admin','Main'])
  await page.bringToFront()
  await Promise.all([other.waitForEvent('close'), press('Meta+Alt+Shift+f')])
  await expect(page.locator('[data-ui-mode=figma]').first()).toBeVisible()
  await expect(page.locator('[data-property-section=sketch-start-points]')).toHaveCount(0)
  assert.deepEqual(errors, [])
  console.log('PASS selected child starts in its own screen, page-scoped inspector and Figma isolation')
}

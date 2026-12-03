import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readFile } from 'node:fs/promises'
import { withGhentWindow } from './ghent-window.mjs'

const palette = fileURLToPath(new URL('../../../testing/fixtures/sketch-official/file-format-series/color-library.sketch',import.meta.url))
await withGhentWindow(async ({page,client,expect,row}) => {
  const {unzipSync,strFromU8}=client('fflate')
  const original=await readFile(palette)
  const source=JSON.parse(strFromU8(unzipSync(original)['document.json']))
  assert.equal(source.sharedSwatches.objects.length,80)
  await row(10).click()
  const tools=page.locator('.design-tools')
  const open=async()=>{
    await page.getByRole('button',{name:'工具',exact:true}).click()
    await page.getByRole('menuitem',{name:'变量 · 组件库',exact:true}).click()
    await tools.getByRole('button',{name:'组件库',exact:true}).click()
  }
  await open()
  await tools.locator('input[type=file][accept*=".fdlib"]').setInputFiles(palette)
  try { await expect(tools.locator('.local-file-row')).toHaveCount(1) }
  catch(e) { console.error(await tools.innerText());throw e }
  await tools.locator('.dialog-close-btn').click()
  assert.deepEqual(await readFile(palette),original)
  console.log('PASS install native 80-color library')
})

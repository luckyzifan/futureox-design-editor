import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { layerId } from './ghent-ui-fixture.mjs'
import { withGhentWindow } from './ghent-window.mjs'

const palette = fileURLToPath(new URL('../../../testing/fixtures/sketch-official/file-format-series/color-library.sketch',import.meta.url))
await withGhentWindow(async ({page,client,expect,row,inspector,native,app,scratch,press,shot,camera}) => {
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
  await row(10).click()
  await inspector.locator('.paint-color-row .color-swatch-trigger').first().click()
  const picker=page.getByRole('dialog',{name:'填充颜色和不透明度'})
  await picker.getByRole('button',{name:'变量',exact:true}).click()
  const search = picker.getByLabel('搜索颜色变量')
  const selected = source.sharedSwatches.objects[0]
  await search.fill(selected.name)
  await picker.getByRole('option',{name:new RegExp(selected.name+'$')}).click()
  await expect(picker).toBeHidden()
  await camera()
  await expect(inspector.locator('[data-selection-color="#604a1e"]')).toHaveCount(1)
  assert.deepEqual(await readFile(palette),original)
  console.log('PASS install native 80-color library')
  const tool=process.env.SKETCHTOOL
  assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026\.4\.1 \(238420\)/)
  const id=n=>'215AA05B-E380-4EA2-A172-'+String(n).padStart(12,'0')
  const a=source.do_objectID.toLowerCase(), b=id(10).toLowerCase()
  const installed=(lib,n)=>lib+'/'+id(n)
  const color=(red,green,blue)=>({_class:'color',red,green,blue,alpha:1})
  const entry=(n,name,value)=>({_class:'sharedStyle',name,value,do_objectID:id(n)})
  const release=async (lib,refresh=false)=>{
    const old=lib===a
    const files=unzipSync(original)
    const doc=structuredClone(source)
    doc.do_objectID=lib.toUpperCase()
    if (!old) doc.sharedSwatches.objects=[{...selected,do_objectID:id(11),value:refresh?color(1,0,1):color(0,1,0)}]
    doc.layerStyles.objects=[entry(old?1:12,'Cards/Accent',{_class:'style',fills:[
      {_class:'fill',fillType:0,isEnabled:true,color:old?color(1,0,0):color(0,0,1)},
    ]})]
    doc.layerTextStyles.objects=[entry(old?2:13,'Labels/Title',{_class:'style',textStyle:{
      _class:'textStyle',encodedAttributes:{
        MSAttributedStringFontAttribute:{_class:'fontDescriptor',attributes:{name:'Helvetica',size:old?14:20}},
        kerning:old?1:2,paragraphStyle:{_class:'paragraphStyle',alignment:0},
      },
    }})]
    files['document.json']=client('fflate').strToU8(JSON.stringify(doc))
    const location=path.join(scratch.root,old?'Ocean.sketch':'Forest.sketch')
    await writeFile(location,client('fflate').zipSync(files))
    await open()
    await tools.locator('input[type=file][accept*=".fdlib"]').setInputFiles(location)
    const installed=tools.locator('.local-file-row')
    await expect(installed).toHaveCount(old?1:2)
    if (old||refresh) await expect(installed.filter({hasText:/\bv2\b/i})).toHaveCount(refresh?2:1)
    await tools.locator('.dialog-close-btn').click()
  }
  const menuState=command=>app.evaluate(({Menu},cmd)=>Menu.getApplicationMenu().getMenuItemById(cmd)?.enabled,command)
  const selectedCmd='sketch-replace-selected-library', fullCmd='sketch-replace-library'
  await expect.poll(()=>menuState(fullCmd)).toBe(false)
  await release(a)
  await release(b)
  await expect.poll(()=>menuState(fullCmd)).toBe(true)
  await press('Control+Escape')
  await expect.poll(()=>menuState(selectedCmd)).toBe(false)
  await press('Meta+1')
  const pos=await camera()
  await page.mouse.click(...pos(70,80))
  await expect(row(4)).toHaveAttribute('aria-selected','true')
  const style=inspector.getByLabel('图层样式',{exact:true})
  await style.click()
  await inspector.locator(`[role="listbox"][aria-label="图层样式"] [role="option"][data-value="${installed(a,1)}"]`).click()
  await expect(style).toHaveAttribute('data-value',installed(a,1))
  await press('Control+Escape')
  await page.getByRole('button',{name:'置入',exact:true}).click()
  await page.getByRole('menuitem',{name:'文字样式…',exact:true}).click()
  const textStyles=page.getByRole('dialog',{name:'置入文字样式'})
  await textStyles.locator('select').selectOption(installed(a,2))
  await textStyles.getByRole('button',{name:'置入',exact:true}).click()
  await expect(textStyles).toHaveCount(0)
  await row(10).click()
  const dialog=page.locator('.sketch-library-preview')
  const preview=async scope=>{
    await expect(page.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
    await native(scope==='all'?'替换组件库…':'替换所选项目的组件库…')
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('替换范围')).toHaveValue(scope)
    await expect(dialog.getByLabel('来源组件库')).toHaveValue(a)
    await expect(dialog.getByLabel('目标组件库')).toHaveValue(b)
    await expect(dialog.getByLabel('组件类型')).toHaveValue('all')
  }
  const matches=dialog.locator('[data-replace-library-kind]')
  // Search by variable identity even when multiple assets share a name.
  await expect(page.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
  await native('查找并替换颜色…')
  const find=page.getByRole('dialog',{name:'查找并替换颜色'})
  await find.getByLabel('查找变量').selectOption(a+'/'+selected.do_objectID)
  await find.getByLabel('替换为变量').selectOption(installed(b,11))
  await expect(find.getByRole('status')).toContainText('更改 1 处')
  await find.getByRole('button',{name:'替换',exact:true}).click()
  await expect(inspector.locator('[data-selection-color="#00ff00"] .linked-color')).toBeVisible()
  await press('Meta+z')
  await expect(inspector.locator('[data-selection-color="#604a1e"] .linked-color')).toBeVisible()
  await preview('selection')
  await expect(matches).toHaveCount(1)
  await expect(matches.first()).toHaveAttribute('data-replace-library-kind','color')
  await page.keyboard.press('Escape')
  await expect(inspector.locator('[data-selection-color="#604a1e"]')).toHaveCount(1)
  await preview('all')
  for (const type of ['color','layer','text']) {
    await dialog.getByLabel('组件类型').selectOption(type)
    await expect(matches).toHaveCount(1)
    await expect(matches.first()).toHaveAttribute('data-replace-library-kind',type)
  }
  await dialog.getByLabel('组件类型').selectOption('all')
  await expect(matches).toHaveCount(3)
  await shot('library-replacement')
  await dialog.getByRole('button',{name:'替换',exact:true}).click()
  await expect(dialog).toHaveCount(0)
  await expect(inspector.locator('[data-selection-color="#00ff00"]')).toHaveCount(1)
  await row(4).click()
  await expect(style).toHaveValue(installed(b,12))
  await press('Meta+z')
  await row(4).click()
  await expect(style).toHaveValue(installed(a,1))
  await row(10).click()
  await expect(inspector.locator('[data-selection-color="#604a1e"]')).toHaveCount(1)
  await press('Meta+Shift+z')
  await row(10).click()
  await release(b,true)
  await expect(inspector.locator('[data-selection-color="#ff00ff"]')).toHaveCount(1)
  await camera()
  console.log('PASS layer, text and color replacements, single undo, redo and library refresh')
  const target=path.join(scratch.root,'Linked.sketch')
  await app.evaluate(({BrowserWindow},dest)=>{
    globalThis.linkedPalette=new Promise((resolve,reject)=>{
      BrowserWindow.getAllWindows()[0].webContents.session.once('will-download',(_,item)=>{
        item.setSavePath(dest)
        item.once('done',(_,status)=>status==='completed'?resolve():reject(Error(status)))
      })
    })
  },target)
  await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
  await page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click()
  await app.evaluate(()=>globalThis.linkedPalette)
  const check=async migrated=>{
    const parts=unzipSync(await readFile(target))
    const doc=JSON.parse(strFromU8(parts['document.json']))
    const layers=JSON.parse(strFromU8(parts[doc.pages[0]._ref+'.json'])).layers
    assert.equal(doc.pages.length,1)
    const swatch=doc.foreignSwatches.find(s=>s.remoteSwatchID===id(11))
    assert.equal(swatch.libraryID.toLowerCase(),b)
    const fill=layers.find(l=>l.name==='Wash').style.fills[0]
    assert.equal(fill.color.swatchID,swatch.localSwatch.do_objectID)
    for(const field of ['red','blue']) assert.equal(fill.color[field],1)
    assert.equal(fill.color.green,0)
    const chip=layers.find(l=>l.name==='Art').layers.find(c=>c.name==='Chip')
    const text=layers.find(l=>l._class==='text')
    assert.ok(text)
    for (const [table,idx,layer] of [['foreignLayerStyles',12,chip],['foreignTextStyles',13,text]]) {
      const record=doc[table].find(s=>s.remoteStyleID===id(idx))
      assert.equal(record.libraryID.toLowerCase(),b)
      assert.equal(layer.sharedStyleID,record.localSharedStyle.do_objectID)
    }
    assert.equal(text.attributedString.attributes[0].attributes.MSAttributedStringFontAttribute.attributes.size,20)
    console.log('PASS linked .sketch identities and text size',migrated?'after native reopen':'before native reopen')
  }
  await check(false)
  execFileSync(tool,['migrate',target],{timeout:60000})
  await check(true)
  execFileSync(tool,['export','layers',target,'--items='+[layerId(4),layerId(10)].join(','),
    '--formats=png','--scales=1','--output='+scratch.root],{timeout:60000})
  const sample=async (bytes,x,y) => page.evaluate(async ({src,x,y})=>{
    const image=await createImageBitmap(new Blob([Uint8Array.from(atob(src),x=>x.charCodeAt(0))],{type:'image/png'}))
    const ctx=new OffscreenCanvas(image.width,image.height).getContext('2d')
    ctx.drawImage(image,0,0)
    image.close()
    return Array.from(ctx.getImageData(x,y,1,1).data)
  },{src:bytes.toString('base64'),x,y})
  for(const [layer,color] of [['Chip',[0,0,255]],['Wash',[255,0,255]]]) {
    const px=await sample(await readFile(path.join(scratch.root,layer+'.png')),10,12)
    assert.ok(px[3]>235 && color.every((c,i)=>Math.abs(c-px[i])<=2),layer+' '+px)
  }
  console.log('PASS native layer PNGs after migration')
  await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(target)
  await expect(row(10)).toHaveAttribute('aria-selected','false')
  await row(10).click()
  await camera()
  await expect(inspector.locator('[data-selection-color="#ff00ff"] .linked-color')).toBeVisible()
  await press('Meta+1')
  const xy=await camera()
  await page.mouse.move(16,88)
  const frame=await page.screenshot({scale:'css'})
  const blue=await sample(frame,...xy(80,89))
  const magenta=await sample(frame,...xy(40,370))
  assert.ok(blue[2]>252 && blue[1]<3 && blue[0]<3, 'Chip on screen: '+blue)
  assert.ok(magenta[0]>=245 && magenta[1]<20 && magenta[2]>=245, 'Wash on screen: '+magenta)
  await shot('palette-reopened')
  await press('Meta+Alt+Shift+f')
  await expect.poll(()=>menuState(fullCmd)).toBeUndefined()
  console.log('PASS consumer reopened in Electron, link still editable and Figma menu untouched')
})

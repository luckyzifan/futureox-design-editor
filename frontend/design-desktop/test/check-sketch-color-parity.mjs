// Compare actual importer, controls, downloads and the Sketch 2026.4.1 reader.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdir,readFile,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {electronAppDirectory} from '../scripts/lib/electron-app-path.mjs'
import {closeTestElectron,createTestScratch} from '../../../scripts/lib/test-scratch.mjs'
import {sketchColors,colorId as id} from '../../design-client/scripts/sketch-color-fixture.ts'
import * as builds from '../scripts/build-inputs.mjs'

const desktop=electronAppDirectory(import.meta.url)
const manifest=await readFile(path.join(desktop,'dist/build-manifest.json'))
if(builds.assertCurrentDesktopBuild) await builds.assertCurrentDesktopBuild(desktop)
else assert.deepEqual(JSON.parse(manifest).sources,await builds.buildInputs(path.resolve(desktop,'../..')))
const client=createRequire(path.join(desktop,'../design-client/package.json'))
const {_electron,expect:assertions}=client('@playwright/test')
const {unzipSync,strFromU8}=client('fflate')
const executablePath=createRequire(path.join(desktop,'package.json'))('electron')
const expect=assertions.configure({timeout:30000})
const tool=process.env.SKETCHTOOL
const svgMode=process.argv.includes('--svg')
const svgImport=process.argv.includes('--svg-import')
const pdfMode=process.argv.includes('--pdf')
const borders=process.argv.includes('--perceptual-borders')
const perceptual=borders || process.argv.includes('--perceptual-svg')
const bounds=process.argv.includes('--path-bounds')
assert.ok(tool,'Supply SKETCHTOOL for Sketch 2026.4.1')
assert.match(execFileSync(tool,['--version'],{encoding:'utf8'}),/2026.4.1 \(238420\)/)
const hash=b=>createHash('sha256').update(b).digest('hex')
const scratch=await createTestScratch('ghent-color-')
const errors=[]
let app
try {
  const profile=path.join(scratch.root,'profile')
  await mkdir(profile,{mode:0o700})
  app=await _electron.launch({executablePath,cwd:desktop,args:[desktop,'--desktop-acceptance-profile='+profile],
    env:scratch.environment(),chromiumSandbox:true,timeout:60000})
  const page=await app.firstWindow()
  page.setDefaultTimeout(30000)
  page.on('pageerror',e=>errors.push(e.message))
  await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.setContentSize(1380,880)
    win.webContents.setBackgroundThrottling(false)
    win.showInactive()
  })
  await page.getByTestId('home-new-design').click({timeout:90000})
  const shell=page.locator('.editor-shell')
  await expect(shell.locator('.kernel-presentation')).toHaveAttribute('data-presentation-ready','true',{timeout:90000})
  if(perceptual)console.log('Gradient reader',await page.evaluate(()=>({
    width:innerWidth,height:innerHeight,dpr:devicePixelRatio,engine:navigator.userAgent,
  })))
  const shortcut=async combo=>{await page.getByTestId('canvas').focus();await page.keyboard.press(combo)}
  const layout=async name=>{await page.locator('.ui-mode-switch').getByRole('button',{name,exact:true}).click()}
  const row=n=>page.getByTestId('layer-'+id(n))
  await layout('Sketch')
  const inspect=async file=>{
    const parts=unzipSync(await readFile(file))
    const doc=JSON.parse(strFromU8(parts['document.json']))
    const layers=JSON.parse(strFromU8(parts['pages/'+id(2)+'.json'])).layers
    const paint=n=>{
      const style=layers.find(layer=>layer.do_objectID===id(n)).style
      return borders && n!==6 ? style.borders[0] : style.fills[0]
    }
    return {space:doc.colorSpace,paint}
  }
  const download=async (dest,trigger)=>{
    await app.evaluate(({BrowserWindow},dest)=>{
      const host=BrowserWindow.getAllWindows()[0].webContents
      globalThis.colorDone=new Promise((resolve,reject)=>{
        host.session.once('will-download',(event,item,owner)=>{
          if(owner!==host){event.preventDefault();reject(Error('Wrong download owner'));return}
          item.setSavePath(dest)
          item.once('done',(_,state)=>state==='completed'?resolve():reject(Error(state)))
        })
      })
    },dest)
    await trigger()
    await expect.poll(()=>readFile(dest).then(bytes=>bytes.length).catch(()=>0)).toBeGreaterThan(0)
    await app.evaluate(()=>globalThis.colorDone)
  }
  const exportSketch=async dest=>{
    await page.locator('button[aria-label="文件菜单"],button[aria-label="更多工作区操作"]').first().click()
    await download(dest,()=>page.getByRole('button',{name:/导出 Sketch（兼容格式）/}).click())
  }
  const inspector=page.locator('[data-workspace-host=sketch-inspector] .properties-content')
  const open=async file=>{
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(file)
    const notice=page.locator('.import-notice')
    await expect(notice).toBeVisible({timeout:60000})
    if(!pdfMode && !svgMode && !svgImport){
      await expect(notice).toContainText('扩展 RGB')
      await expect(notice.locator('details')).toHaveAttribute('open')
    }
    await expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
    await notice.getByRole('button',{name:'关闭导入提示'}).click()
  }
  const color=async(file,space,alpha)=>{
    const info=await inspect(file)
    assert.equal(info.space,space)
    assert.deepEqual(info.paint(6).color,{_class:'color',red:1.25,green:-0.05,blue:0.625,alpha})
    for(const n of [3,4,5,8,9]){
      const g=info.paint(n).gradient
      assert.equal(g.colorInterpolation,n-(n>=8?7:3))
      assert.equal(g.gradientType,n>=8?1:0)
      assert.equal(g.stops[1].color.red,0.214123456789)
      assert.equal(g.stops[2].color.alpha,borders?0.2:0)
    }
  }
  const panel=inspector.getByRole('region',{name:'图层导出设置'})
  const format=panel.getByLabel('导出格式 1',{exact:true})
  const encoding=panel.getByLabel('图层导出输出编码',{exact:true})
  const preview=panel.getByRole('button',{name:'预览并导出此图层'})
  const asset=async(name,dest)=>{
    await preview.click()
    await expect(panel.getByRole('status')).toHaveText('已生成 1 个文件',{timeout:30000})
    await download(dest,()=>panel.getByRole('link',{name,exact:true}).click())
  }
  const svgDelta=async(actual,expected,stripMetadata=false)=>{
    const args={data:[actual,expected].map(name=>({name})),stripMetadata,w:borders?136:128,h:borders?40:32}
    for(const input of args.data)input.bytes=Array.from(await readFile(input.name))
    return page.evaluate(async({data,stripMetadata,w,h})=>{
      const frames=await Promise.all(data.map(async ({bytes,name},i)=>{
        const type=name.endsWith('.svg')?'image/svg+xml':'image/png'
        let input=Uint8Array.from(bytes)
        if(i===0 && stripMetadata){
          const svg=new DOMParser().parseFromString(new TextDecoder().decode(input),type)
          svg.querySelector('[data-futureox-gradient]').removeAttribute('data-futureox-gradient')
          svg.querySelector('[data-futureox-center-dashes]')?.removeAttribute('data-futureox-center-dashes')
          input=new TextEncoder().encode(new XMLSerializer().serializeToString(svg))
        }
        const src=URL.createObjectURL(new Blob([input],{type}))
        try {
          const bitmap=new Image()
          bitmap.src=src
          await bitmap.decode()
          if(bitmap.width!==w || bitmap.height!==h)throw Error('Unexpected gradient dimensions')
          const ctx=new OffscreenCanvas(w,h).getContext('2d',{colorSpace:'srgb'})
          ctx.drawImage(bitmap,0,0)
          return ctx.getImageData(0,0,w,h,{colorSpace:'srgb'}).data
        } finally {URL.revokeObjectURL(src)}
      }))
      const [a,b]=frames
      const premul=(p,i)=>i%4===3?p[i]:Math.round(p[i]*p[i-i%4+3]/255)
      let max=0,sum=0
      for(let i=0;i<a.length;i++){
        const diff=Math.abs(premul(a,i)-premul(b,i))
        sum+=diff
        max=Math.max(max,diff)
      }
      return {max,mean:sum/a.length}
    },args)
  }
  const compatible=async(source,n)=>{
    await row(n).click()
    await format.selectOption('svg')
    await expect(preview).toBeDisabled()
    const option=panel.getByRole('checkbox',{name:'用 sRGB 色标近似渐变'})
    await expect(option).not.toBeChecked()
    await expect(panel).toContainText('0.5/255')
    await option.check()
    const saved=path.join(scratch.root,'Compatible'+n+'.svg')
    await asset('Paint'+n+'.svg',saved)
    const output=await readFile(saved,'utf8')
    assert.match(output,/data-futureox-gradient=/)
    assert.doesNotMatch(output,/<image|<script|<filter|<foreignObject/)
    const count=(output.match(/<stop /g)||[]).length
    assert.ok(count>3 && count<=4096)
    execFileSync(tool,['export','layers',source,'--item='+id(n),'--formats=png,svg','--output='+scratch.root],{timeout:60000})
    const png=path.join(scratch.root,'Paint'+n+'.png')
    const native=path.join(scratch.root,'Paint'+n+'.svg')
    assert.equal(((await readFile(native,'utf8')).match(/<stop /g)||[]).length,3)
    const degraded=await svgDelta(native,png)
    const ours=await svgDelta(saved,png)
    assert.deepEqual(await svgDelta(saved,saved,true),{max:0,mean:0})
    console.log('sRGB SVG vs Sketch PNG',n,{degraded,ours,count,sha256:hash(output)})
    // Borders paint a smaller fraction of the surface than filled rectangles.
    assert.ok(degraded.max>=35 && degraded.mean>(borders?3:5))
    // Radial SVG and Sketch sample the center and steep hue changes at
    // different radii. Independent librsvg maxima are 2, 3, 9 and 17.
    // These are fixture-specific pixel gates, not interpolation error bounds.
    const max=borders?{4:3,5:3,8:7,9:12}:{4:3,5:3,8:9,9:18}
    assert.ok(ours.max<=max[n] && ours.mean<(borders?0.4:1))
    await option.uncheck()
    await expect(preview).toBeDisabled()
    await expect(panel.getByRole('link')).toHaveCount(0)
  }
  const svg=async(source,n)=>{
    await row(n).click()
    await format.selectOption('svg')
    await encoding.selectOption('srgb')
    await expect(preview).toBeDisabled()
    await encoding.selectOption('display-p3')
    await expect(panel).toContainText('CSS Color 4')
    const dest=path.join(scratch.root,'Ours'+n+'.svg'),name='Paint'+n+'.svg'
    await asset(name,dest)
    const actual=await readFile(dest,'utf8')
    assert.ok(!actual.includes('<image') && actual.includes('<path'))
    assert.ok(actual.includes(n===3?'0.214123456789':'0.844987654321'))
    execFileSync(tool,['export','layers',source,'--item='+id(n),'--formats=svg','--output='+scratch.root],{timeout:60000})
    const native=await readFile(path.join(scratch.root,name),'utf8')
    for(const data of [actual,native])assert.match(data,/color\(display-p3 /)
    const diff=await page.evaluate(async pair=>{
      const images=await Promise.all(pair.map(async text=>{
        const url=URL.createObjectURL(new Blob([text],{type:'image/svg+xml'}))
        try {
          const image=new Image()
          image.src=url
          await image.decode()
          if(image.width!==128 || image.height!==32)throw Error('Unexpected SVG dimensions')
          const ctx=new OffscreenCanvas(128,32).getContext('2d',{colorSpace:'display-p3'})
          if(ctx.getContextAttributes().colorSpace!=='display-p3')throw Error('P3 canvas unavailable')
          ctx.drawImage(image,0,0)
          return ctx.getImageData(0,0,128,32,{colorSpace:'display-p3'}).data
        }finally{URL.revokeObjectURL(url)}
      }))
      const [a,b]=images
      let worst=0
      for(let i=0;i<a.length;i+=4){
        worst=Math.max(worst,Math.abs(a[i+3]-b[i+3]))
        for(let c=0;c<3;c++)worst=Math.max(worst,
          Math.abs(Math.round(a[i+c]*a[i+3]/255)-Math.round(b[i+c]*b[i+3]/255)))
      }
      if(!a[3] || !b[3])throw Error('Missing painted pixels')
      return {worst,first:Array.from(a.slice(0,4))}
    },[actual,native])
    console.log('P3 SVG vs native SVG on the same P3 canvas',n,diff)
    assert.ok(diff.worst<=3)
  }
  const importVector=async input=>{
    const previous=await page.locator('[data-layer-id]').first().getAttribute('data-layer-id')
    await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(input)
    await expect(page.getByTestId('layer-'+previous)).toHaveCount(0,{timeout:60000})
    await expect(page.locator('[data-layer-id]').first()).toBeVisible()
    await expect(shell).toHaveAttribute('aria-busy','false')
    await expect(shell.locator('.save-status-label')).toHaveText('已自动保存到工作副本',{timeout:60000})
    const notice=page.locator('.import-notice button')
    if(await notice.isVisible())await notice.click()
  }
  const readSvg=async(name,n)=>{
    const input=path.join(scratch.root,name+n+'.svg')
    await importVector(input)
    const saved=path.join(scratch.root,'Read'+name+n+'.sketch')
    await exportSketch(saved)
    execFileSync(tool,['migrate',saved],{timeout:60000})
    const files=unzipSync(await readFile(saved))
    const doc=JSON.parse(strFromU8(files['document.json']))
    const root=JSON.parse(strFromU8(files[doc.pages[0]._ref+'.json']))
    if(name==='Compatible'){
      assert.equal(doc.colorSpace,1)
      const visit=n=>[n,...(n.layers??[]).flatMap(visit)]
      const key=borders?'borders':'fills'
      const shape=visit(root).find(n=>n.style?.[key]?.some(f=>f.fillType===1))
      assert.deepEqual([shape.frame.width,shape.frame.height],[128,32])
      if(borders){
        assert.equal(shape._class,'rectangle')
        assert.equal(shape.style.borders.length,1)
        assert.equal(shape.style.borders[0].position,0)
        assert.equal(shape.style.borders[0].thickness,8)
        assert.equal(shape.style.miterLimit,10)
        assert.equal(shape.style.borderOptions.centerDashes,true)
        assert.deepEqual(shape.style.borderOptions.dashPattern,[])
      }
      const gradient=shape.style[key][0].gradient
      const original=(await inspect(path.join(scratch.root,'Input1.sketch'))).paint(n).gradient
      assert.deepEqual(gradient.stops,original.stops)
      assert.equal(gradient.stops.length,3)
      assert.equal(gradient.stops[1].color.red,0.214123456789)
      assert.equal(gradient.stops[2].color.blue,1)
      assert.equal(gradient.stops[2].color.alpha,borders?0.2:0)
      assert.equal(gradient.colorInterpolation,n%2===0?1:2)
      assert.equal(gradient.gradientType,n>=8?1:0)
      assert.equal(gradient.from,n>=8?'{0.5, 0.5}':'{0, 0.5}')
      assert.equal(gradient.to,'{1, 0.5}')
      if(n>=8)assert.equal(gradient.elipseLength,1)
      execFileSync(tool,['export','layers',saved,'--item='+shape.do_objectID,'--formats=png',
        '--use-id-for-name','--output='+scratch.root],{timeout:60000})
      const after=path.join(scratch.root,shape.do_objectID+'.png')
      const before=path.join(scratch.root,'Paint'+n+'.png')
      const delta=await svgDelta(after,before)
      if(process.env.SKETCH_SVG_EVIDENCE_DIR){
        const dir=process.env.SKETCH_SVG_EVIDENCE_DIR
        for(const [source,filename] of [[input,'output.svg'],[saved,'restored.sketch'],[after,'restored.png'],
          [path.join(scratch.root,'Input1.sketch'),'source.sketch'],[before,'source.png'],
          [path.join(scratch.root,'Paint'+n+'.svg'),'native.svg']])
          await writeFile(path.join(dir,n+'-'+filename),await readFile(source),{flag:'wx'})
      }
      assert.deepEqual(delta,{max:0,mean:0})
      console.log('PASS source stops, interpolation and exact native pixels restored',n)
      return
    }
    assert.equal(doc.colorSpace,2)
    const fills=layer=>[...(layer.style?.fills??[]),...(layer.layers??[]).flatMap(fills)]
    const [p]=root.layers.flatMap(fills)
    const original=name==='Ours'
    if(n===3){
      assert.equal(p.fillType,1)
      assert.equal(p.gradient.stops[1].color.red,original?0.214123456789:0.214)
      assert.equal(p.gradient.stops[1].color.alpha,0.7)
      assert.equal(p.gradient.stops[2].color.blue,1)
      assert.equal(p.gradient.stops[2].color.alpha,0)
    }else{
      assert.equal(p.color.red,original?0.844987654321:0.845)
      assert.equal(p.color.alpha,0.625)
    }
    console.log('PASS open P3 SVG, export to Sketch and reopen natively',name,n)
  }
  const reader=path.join(scratch.root,'pdf-compare')
  if(pdfMode)execFileSync('/usr/bin/swiftc',[fileURLToPath(new URL('./ghent-pdf-compare.swift',import.meta.url)),'-o',reader],{timeout:90000})
  const pdf=async(source,n,space)=>{
    await row(n).click()
    const profile=space===1?'srgb':'display-p3'
    if(space===2)await encoding.selectOption(profile)
    await expect(format.locator('option[value=pdf-vector]')).toBeEnabled()
    await format.selectOption('pdf-vector')
    const name='Paint'+n,dest=path.join(scratch.root,profile+name+'.pdf')
    await asset(name+'.pdf',dest)
    const bytes=await readFile(dest)
    assert.ok(bytes.includes('/FunctionType 4') && bytes.includes('/SMask') && !bytes.includes('/Subtype /Image'))
    assert.ok(bytes.includes('/ShadingType '+(n>=8?'3':'2')))
    if(space===2)assert.ok(bytes.includes('/ICCBased'))
    const observed=execFileSync(reader,[dest,profile,'128','32'],{timeout:60000})
    execFileSync(tool,['export','layers',source,'--item='+id(n),'--formats=png','--output='+scratch.root],{timeout:60000})
    const reference=await page.evaluate(async ({bytes,profile})=>{
      const blob=new Blob([Uint8Array.from(bytes)],{type:'image/png'})
      const bitmap=await createImageBitmap(blob)
      if(bitmap.width!==128 || bitmap.height!==32)throw Error('Unexpected native PNG dimensions')
      const ctx=new OffscreenCanvas(128,32).getContext('2d',{colorSpace:profile})
      ctx.drawImage(bitmap,0,0)
      return Array.from(ctx.getImageData(0,0,128,32,{colorSpace:profile}).data)
    },{bytes:Array.from(await readFile(path.join(scratch.root,name+'.png'))),profile})
    assert.equal(observed.length,reference.length)
    let max=0,sum=0
    for(let i=0;i<observed.length;i++) {
      const expected=i%4===3?reference[i]:Math.round(reference[i]*reference[i-i%4+3]/255)
      const diff=Math.abs(observed[i]-expected)
      max=Math.max(max,diff)
      sum+=diff
    }
    const mean=sum/observed.length
    console.log('PDF vs Sketch PNG',profile,name,{max,mean,sha256:hash(bytes)})
    assert.ok(max<=8 && mean<=2)
  }
  for(const space of svgMode || svgImport?[2]:bounds?[1]:[1,2]){
    const source=path.join(scratch.root,'Input'+space+'.sketch')
    await writeFile(source,sketchColors(space,borders))
    execFileSync(tool,['migrate',source],{timeout:60000})
    const before=hash(await readFile(source))
    await color(source,space,.75)
    await open(source)
    if(bounds){
      const pathOnly='<svg xmlns="http://www.w3.org/2000/svg" width="160" height="64"><path fill="#00ffff" d="M13 7 Q77 71 141 7 Z"/></svg>'
      for(const ui of ['Sketch','Figma']){
        const file=path.join(scratch.root,'Curve'+ui+'.svg')
        await writeFile(file,pathOnly)
        await layout(ui)
        await importVector(file)
        await expect(shell).toHaveAttribute('data-ui-mode',ui.toLowerCase())
        if(ui!=='Sketch')await layout('Sketch')
        const saved=path.join(scratch.root,'Curve'+ui+'.sketch')
        await exportSketch(saved)
        execFileSync(tool,['migrate',saved],{timeout:60000})
        const files=unzipSync(await readFile(saved))
        const doc=JSON.parse(strFromU8(files['document.json']))
        const frame=JSON.parse(strFromU8(files[doc.pages[0]._ref+'.json'])).layers[0]
        const shape=frame.layers[0]
        assert.equal(shape._class,'shapePath')
        assert.deepEqual(['x','y','width','height'].map(key=>shape.frame[key]),[13,7,128,32])
        assert.equal(await readFile(file,'utf8'),pathOnly)
        console.log('PASS ordinary SVG exact quadratic bounds in '+ui,hash(manifest))
      }
      continue
    }
    if(perceptual){
      if(space===1){
        if(borders) {
          // Both controls bypass the approximation option. A checked
          // but inactive centering preference must not move the gradient.
          for (const n of [3,7]) {
            await row(n).click()
            await format.selectOption('svg')
            await expect(panel.getByRole('checkbox',{name:'用 sRGB 色标近似渐变'})).toHaveCount(0)
            const saved=path.join(scratch.root,'Control'+n+'.svg')
            await asset('Paint'+n+'.svg',saved)
            execFileSync(tool,['export','layers',source,'--item='+id(n),'--formats=png','--output='+scratch.root],{timeout:60000})
            const observed=await svgDelta(saved,path.join(scratch.root,'Paint'+n+'.png'))
            console.log('Unmodified SVG border vs Sketch PNG',n,observed)
            assert.ok(observed.max<=2 && observed.mean<0.3)
          }
        }
        for(const n of [4,5,8,9])await compatible(source,n)
        execFileSync(tool,['export','layers',source,'--item='+id(3),'--formats=png,svg','--output='+scratch.root],{timeout:60000})
        const nativeName=(n,ext)=>path.join(scratch.root,'Paint'+n+'.'+ext)
        const nativeRamp=async n=>(await readFile(nativeName(n,'svg'),'utf8')).replaceAll('Paint'+n,'Paint')
        const classic=await nativeRamp(3)
        for(const n of [4,5]){
          assert.equal(await nativeRamp(n),classic)
          const delta=await svgDelta(nativeName(n,'png'),nativeName(3,'png'))
          assert.ok(delta.max>=35)
          console.log('Equivalent native SVG but different native PNG from Classic',n,hash(classic),delta)
        }
        await layout('Figma')
        await expect(page.getByRole('checkbox',{name:'用 sRGB 色标近似渐变'})).toHaveCount(0)
        await layout('Sketch')
        // Stale metadata must not undo a third-party edit. The active
        // document remains open when verification fails.
        const stale=path.join(scratch.root,'Changed.svg')
        const valid=await readFile(path.join(scratch.root,'Compatible4.svg'),'utf8')
        const edited=borders?valid.replace('stroke-opacity="1"','stroke-opacity="0.125"')
          :valid.replace('stop-opacity="1"','stop-opacity="0.125"')
        assert.notEqual(valid,edited)
        await writeFile(stale,edited)
        await page.locator('input[type=file][accept*=".fd"]').first().setInputFiles(stale)
        await expect(shell.locator('footer').last()).toContainText('无法安全恢复原始插值')
        await expect(row(9)).toBeVisible()
        assert.equal(await readFile(stale,'utf8'),edited)
        for(const n of [4,5,8,9])await readSvg('Compatible',n)
      }else{
        await row(4).click()
        await format.selectOption('svg')
        await encoding.selectOption('display-p3')
        await expect(preview).toBeDisabled()
        await expect(panel.getByRole('checkbox',{name:'用 sRGB 色标近似渐变'})).toHaveCount(0)
        await expect(panel).toContainText('有界 sRGB')
      }
      assert.equal(hash(await readFile(source)),before)
      console.log('PASS portable SVG approximation scope',space,hash(manifest))
      continue
    }
    if(svgImport){
      for(const n of [3,7]){
        execFileSync(tool,['export','layers',source,'--item='+id(n),'--formats=svg','--output='+scratch.root],{timeout:60000})
        await readSvg('Paint',n)
      }
      assert.equal(hash(await readFile(source)),before)
      console.log('PASS native P3 SVG imports',hash(manifest))
      continue
    }
    if(pdfMode){
      for(const n of [4,5,8,9])await pdf(source,n,space)
      assert.equal(hash(await readFile(source)),before)
      console.log('PASS perceptual and vibrant vector PDF fills',space,hash(manifest))
      continue
    }
    if(svgMode){
      for(const n of [7,3])await svg(source,n)
      await row(6).click()
      await format.selectOption('svg')
      await encoding.selectOption('display-p3')
      await expect(preview).toBeDisabled()
      await expect(panel).toContainText('HDR')
      for(const n of [3,7])await readSvg('Ours',n)
      assert.equal(hash(await readFile(source)),before)
      console.log('PASS bounded Display P3 vector SVG and extended-color guard',hash(manifest))
      continue
    }
    await row(6).click()
    const field=inspector.locator('input[aria-label="填充不透明度"]')
    await expect(field).toHaveValue('75')
    await field.fill('50')
    await field.press('Enter')
    await expect(field).toHaveValue('50')
    await shortcut('Meta+z')
    await expect(field).toHaveValue('75')
    await shortcut('Meta+Shift+z')
    await expect(field).toHaveValue('50')
    const out=path.join(scratch.root,'Edited'+space+'.sketch')
    await exportSketch(out)
    await color(out,space,.5)
    execFileSync(tool,['migrate',out],{timeout:60000})
    await color(out,space,.5)
    await open(out)
    await row(6).click()
    await expect(field).toHaveValue('50')
    if(space===1) {
      await expect(panel).toContainText('原始扩展 sRGB')
      await expect(format.locator('option[value=pdf-vector]')).toBeDisabled()
      await format.selectOption('svg')
      await expect(preview).toBeDisabled()
      await shortcut('Meta+z')
      await expect(format).toHaveValue('png')
      await expect(preview).toBeEnabled()
    }
    assert.equal(hash(await readFile(source)),before)
    console.log('PASS extended RGB, editable opacity, history, fractional stops and native reopen',space,hash(manifest))
  }
  assert.deepEqual(errors,[])
}catch(error){console.error(error);throw error}
finally{await closeTestElectron(scratch,app)}

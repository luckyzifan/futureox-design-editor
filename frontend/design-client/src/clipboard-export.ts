import {sliceExportTarget} from './export-metadata'
import type { Editor } from './engine'
import {interfacePreference} from './interface-preference'
import {assertClipboardSize} from './clipboard-adapter'
import { desktopBridge } from './desktop'
import { commitExportEdits, ExportOwner } from './export-ownership'
const active = new WeakMap<Editor, ExportOwner>()
export async function copySelectionAsset(editor: Editor, format: 'png'|'svg'|'css') {
  if (!commitExportEdits(editor)) return
  if (!editor.state.selection.length) throw new Error('请选择要复制的图层')
  active.get(editor)?.dispose()
  const owner=new ExportOwner();active.set(editor,owner);owner.activate(editor)
  const request=owner.begin(editor,`clipboard:${format}`)
  if (!request) { owner.dispose(); active.delete(editor); return }
  try {
    if (format === 'css') {
      const { sketchCssAttributes } = await import('./automation/export')
      const current = () => request.isCurrent()
      const en = interfacePreference.getSnapshot().locale === 'en'
      if (!current()) return
      const {text,warnings} = sketchCssAttributes(request.document,request.page,[...request.selection])
      assertClipboardSize(text)
      if (!current()) return
      const native = desktopBridge()?.clipboard
      if (native) {
        const result = await native.write({text})
        if (result.status !== 'ok') throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
      } else {
        if (!navigator.clipboard?.writeText) throw Error(en ? 'The clipboard is unavailable.' : '无法写入系统剪贴板。')
        await navigator.clipboard.writeText(text)
      }
      if (current()) editor.notify(cssCopyNotice(warnings.map(w=>w.code),en))
      return
    }
    const {exportImage}=await import('./export')
    // A managed document keeps its profile on the clipboard PNG (Display P3)
    // or converts explicitly to sRGB with clip; ⇧⌘C must not be blocked.
    const management=request.document.colorManagement
    const wideGamut=!!management&&(management.compositingSpace==='display-p3'||management.documentSpace==='display-p3')
    const colorOutput=format==='png'&&management
      ? {space:wideGamut?'display-p3' as const:'srgb' as const,toneMap:'clip' as const}
      : undefined
    const asset=await exportImage(request.document,request.page,format,format==='png'?2:1,colorOutput,request.signal,request.selection.length===1&&request.document.nodes[request.selection[0]].kind==='slice'?sliceExportTarget(request.document,request.selection[0]):{kind:'selection',nodeIds:[...request.selection]})
    const payload=format==='svg'?{svg:await asset.blob.text(),text:await asset.blob.text()}:{image:await dataUrl(asset.blob)}
    if(!request.isCurrent()) throw new Error('复制已取消：文档或选区已变化')
    const native=desktopBridge()?.clipboard
    if(native) {
      const result=await native.write(payload)
      if(result.status!=='ok') throw new Error(result.status==='cancelled'?'复制已取消':result.message)
    } else if(format==='svg') await navigator.clipboard.writeText(payload.text!)
    else {
      if(!navigator.clipboard?.write || typeof ClipboardItem==='undefined') throw new Error('当前浏览器不支持图像剪贴板，请使用 PNG 导出')
      await navigator.clipboard.write([new ClipboardItem({'image/png':asset.blob})])
    }
    if(request.isCurrent()) editor.notify(`已复制 ${format.toUpperCase()}${format==='png'?'（2×）':''}`)
  } finally {owner.dispose();if(active.get(editor)===owner)active.delete(editor)}
}
async function dataUrl(blob: Blob) {
  if(blob.size>24*1024*1024) throw new Error('剪贴板图像超过大小限制，请使用 PNG 导出')
  const bytes=new Uint8Array(await blob.arrayBuffer());let binary=''
  for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768))
  return 'data:image/png;base64,'+btoa(binary)
}

/** Keep the generator's fidelity notices visible without copying warnings
 * into the CSS or exposing arbitrary remote URLs in a status line. */
export function cssCopyNotice(codes:string[],en:boolean) {
  const reasons = new Set<string>()
  for (const code of codes) {
    if (code === 'APPROXIMATE_HTML') continue
    const category = /GRADIENT|RADIAL/.test(code) ? ['渐变','gradients']
      : /TEXT|FONT/.test(code) ? ['文字','typography']
      : /IMAGE|ASSET/.test(code) ? ['图片','images']
      : /INTERACTION|PROTOTYPE/.test(code) ? ['交互','interactions']
      : /COLOR/.test(code) ? ['色彩','colors']
      : /SHAPE|GEOMETRY|MASK|REPEAT|CORNER/.test(code) ? ['图形','geometry']
      : /STROKE/.test(code) ? ['边框','borders']
      : /LAYOUT|PARENT/.test(code) ? ['布局','layout'] : ['效果','effects']
    reasons.add(category[en?1:0])
  }
  if (!reasons.size) return en ? 'Copied CSS attributes. Appearance may differ.' : '已拷贝 CSS 代码。显示效果可能与画布不同。'
  const list = [...reasons].join(en?', ':'、')
  return en ? `Copied CSS attributes. Some ${list} may differ or be omitted.` : `已拷贝 CSS 代码。部分${list}可能有差异或被省略。`
}

import { useLayoutEffect, useEffect, useState, useRef, type RefObject } from 'react'
import { contentPlane } from './kernel/content-plane'
import type { Editor } from './engine'
import type { PropertyPreviewLease } from './property-preview'
import { paint } from './model'
import { commitPendingEdits } from './pending-edits'
import { desktopBridge } from './desktop'
import { clearWholeTextRunColor } from './text'
import { eyedropperReadout, type ColorNotation } from './color-field'
import { rememberedPaintChannel } from './eyedropper-target'
import { interfacePreference } from './interface-preference'

const pickerText = (zh: string, en: string) => interfacePreference.getSnapshot().locale === 'en' ? en : zh

const EYEDROPPER_UI_CHROME_SELECTOR = [
  'button', 'input', 'select', 'textarea', 'a',
  '[role="button"]', '[role="menuitem"]', '[role="menu"]', '[role="dialog"]', '[role="alertdialog"]', '[role="toolbar"]',
  '[contenteditable="true"]', '[data-property-preview]',
  '.floating-toolbar', '.canvas-controls', '.canvas-scrollbars', '.canvas-overview',
  '.pencil-controls', '.rich-text-editor', '.canvas-ruler', '.ruler-origin',
  '.guide-properties', '.canvas-panel-toggles',
].join(',')

export function isCanvasColorSampleTarget(host: HTMLElement | null, target: EventTarget | null): boolean {
  if (!host || !(target instanceof Node) || !host.contains(target)) return false
  const element = target instanceof Element ? target : target.parentElement
  if (!element) return true
  return !element.closest(EYEDROPPER_UI_CHROME_SELECTOR)
}

export type SampleColorModel = 'HEX' | 'RGB' | 'HSL' | 'HSB'
export const sampleColorModels: SampleColorModel[] = ['HEX','RGB','HSL','HSB']
const models = new WeakMap<Editor, SampleColorModel>()
export function sampleColorLabel(hex: string, model: SampleColorModel): string {
  const rgb = [1,3,5].map(at=>parseInt(hex.slice(at,at+2),16))
  if(model==='HEX')return hex.toUpperCase()
  if(model==='RGB')return `rgb(${rgb.join(', ')})`
  const [r,g,b]=rgb.map(v=>v/255), max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min, light=(max+min)/2
  const hue=d===0?0:((max===r?(g-b)/d:max===g?(b-r)/d+2:(r-g)/d+4)*60+360)%360
  const saturation=model==='HSB'?(max===0?0:d/max):(d===0?0:d/(1-Math.abs(2*light-1)))
  return `${model.toLowerCase()}(${Math.round(hue)}, ${Math.round(saturation*100)}%, ${Math.round((model==='HSB'?max:light)*100)}%)`
}

type Request = {
  session: number; page: string; version: number
  lease?: PropertyPreviewLease
  finish: (color?: string) => void
}
const pending = new WeakMap<Editor, Request>()
export const hasCanvasColorPicker = (editor: Editor) => pending.has(editor)
export function cancelCanvasColorPicker(editor: Editor) { pending.get(editor)?.finish() }
export function acceptCanvasColor(editor: Editor, color:string) {
  if(!/^#[\da-f]{6}$/i.test(color))throw new Error(pickerText('取样颜色无效', 'Invalid sampled color'))
  const r=pending.get(editor)
  if(!r)return
  if((r.lease && !editor.isPropertyPreviewCurrent(r.lease))||r.session!==editor.sessionGeneration||r.page!==editor.state.page||r.version!==editor.state.version){r.finish();return}
  r.finish(color)
}

/** A local picker reads the published canvas, not authored fill/stroke data.
 * Electron exposes EyeDropper in some builds without a working native chooser. */
export function requestCanvasColor(editor: Editor, signal?: AbortSignal, lease?: PropertyPreviewLease): Promise<{sRGBHex:string}> {
  if(editor.state.busy||(editor.interactionActive && (!lease || !editor.isPropertyPreviewCurrent(lease))))return Promise.reject(new Error(pickerText('请结束当前操作后取色', 'Finish the current operation before sampling a color')))
  cancelCanvasColorPicker(editor)
  if(signal?.aborted)return Promise.reject(new DOMException('Cancelled','AbortError'))
  return new Promise((resolve,reject)=>{
    const owner:Request={session:editor.sessionGeneration,page:editor.state.page,version:editor.state.version,lease,finish(color){
      if(pending.get(editor)!==owner)return
      pending.delete(editor);signal?.removeEventListener('abort',abort)
      const restore=()=>{if(editor.state.tool==='eyedropper'&&editor.sessionGeneration===owner.session&&!pending.has(editor))editor.set({tool:'select'})}
      // Give the consumer its color before tool cleanup aborts its signal.
      if(color){resolve({sRGBHex:color});queueMicrotask(restore)}
      else{restore();reject(new DOMException('Cancelled','AbortError'))}
    }}
    const abort=()=>owner.finish()
    pending.set(editor,owner);signal?.addEventListener('abort',abort,{once:true})
    editor.set({tool:'eyedropper',message:pickerText('点击画布取色 · Esc 取消', 'Click canvas to sample color · Esc to cancel')})
  })
}

export async function pickSelectionColor(editor: Editor, signal?: AbortSignal) {
  if(!commitPendingEdits(editor))return
  const session=editor.sessionGeneration,version=editor.state.version,page=editor.state.page,
    ids=editor.topSelection(),selection=editor.state.selection.join(',')
  const {sRGBHex}=await requestCanvasColor(editor,signal)
  if(signal?.aborted||session!==editor.sessionGeneration||version!==editor.state.version||page!==editor.state.page||selection!==editor.state.selection.join(','))return
  if(ids.length)editor.updateProperties(ids,n=>{
    if(n.kind==='slice')return
    if(rememberedPaintChannel(editor)==='stroke'){
      const strokeAt=n.strokes.findIndex(s=>s.visible&&s.paint.visible)
      if(strokeAt>=0){
        n.strokes[strokeAt].paint={...n.strokes[strokeAt].paint,kind:'solid',color:sRGBHex,transform:undefined}
        return
      }
    }
    const at=n.fills.findIndex(p=>p.visible)
    if(at<0)n.fills.push(paint(sRGBHex))
    else n.fills[at]={...n.fills[at],kind:'solid',color:sRGBHex,transform:undefined}
    clearWholeTextRunColor(n)
  },'画布取色')
  else {
    const text=eyedropperReadout(sRGBHex,(models.get(editor)||'HSB') as ColorNotation), clipboard=desktopBridge()?.clipboard
    if(clipboard){const result=await clipboard.write({text});if(result.status!=='ok')throw new Error(result.status==='cancelled'?pickerText('复制颜色已取消', 'Color copy cancelled'):result.message)}
    else if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text)
    else throw new Error(pickerText('当前环境不能写入剪贴板', 'Clipboard write is unavailable in this environment'))
    if(session===editor.sessionGeneration&&page===editor.state.page)editor.notify(pickerText(`已复制 ${text}`, `Copied ${text}`))
    return
  }
  editor.notify(pickerText(`已取样 ${sRGBHex.toUpperCase()}`, `Sampled ${sRGBHex.toUpperCase()}`))
}

function visible(element: HTMLElement) {
  for(let n:HTMLElement|null=element;n;n=n.parentElement){const s=getComputedStyle(n);if(s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false}
  return true
}
const gpuReadback = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>()
const gridReadback = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>()
type Backdrop = { rgb: [number, number, number]; a: number }
function backdropLayers(canvas: HTMLCanvasElement): Backdrop[] {
  const layers: Backdrop[] = []
  for (let node: HTMLElement | null = canvas; node; node = node.parentElement) {
    const match = getComputedStyle(node).backgroundColor.match(/^rgba?\(\s*([\d.]+)[, ]+([\d.]+)[, ]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/)
    if (!match) continue
    layers.push({ rgb: [Number(match[1]), Number(match[2]), Number(match[3])], a: match[4] === undefined ? 1 : Number(match[4]) })
  }
  return layers
}
function compositeHex(pixel: ArrayLike<number>, layers: readonly Backdrop[]) {
  let alpha = pixel[3] / 255, rgb = [pixel[0] * alpha, pixel[1] * alpha, pixel[2] * alpha]
  for (const layer of layers) {
    if (alpha >= 1) break
    const weight = (1 - alpha) * layer.a
    rgb = rgb.map((value, index) => value + layer.rgb[index] * weight)
    alpha += weight
  }
  return '#' + rgb.map(value => Math.round(Math.max(0, Math.min(255, value + 255 * (1 - alpha)))).toString(16).padStart(2, '0')).join('')
}
function pixelHex(pixel: ArrayLike<number>, canvas: HTMLCanvasElement) {
  return compositeHex(pixel, backdropLayers(canvas))
}
export const LOUPE_SPAN = 9
function locatePublished(host: HTMLElement, x: number, y: number) {
  const viewport = host.getBoundingClientRect()
  if (x < viewport.left || y < viewport.top || x >= viewport.right || y >= viewport.bottom) return null
  for (const canvas of [...host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')].reverse()) {
    const rect = canvas.getBoundingClientRect()
    if (!canvas.width || !canvas.height || !rect.width || !rect.height || x < rect.left || y < rect.top || x >= rect.right || y >= rect.bottom || !visible(canvas)) continue
    return {
      canvas,
      ix: Math.min(canvas.width - 1, Math.max(0, Math.floor((x - rect.left) * canvas.width / rect.width))),
      iy: Math.min(canvas.height - 1, Math.max(0, Math.floor((y - rect.top) * canvas.height / rect.height))),
    }
  }
  return undefined
}
function readDeviceBlock(canvas: HTMLCanvasElement, x: number, y: number, width: number, height: number) {
  const out = new Uint8ClampedArray(width * height * 4)
  const x0 = Math.max(0, x), y0 = Math.max(0, y)
  const x1 = Math.min(canvas.width, x + width), y1 = Math.min(canvas.height, y + height)
  if (x1 <= x0 || y1 <= y0) return out
  const sw = x1 - x0, sh = y1 - y0, dx = x0 - x, dy = y0 - y
  const context2d = canvas.dataset.compositor ? null : canvas.getContext('2d')
  if (context2d) {
    const slice = context2d.getImageData(x0, y0, sw, sh).data
    for (let row = 0; row < sh; row++) out.set(slice.subarray(row * sw * 4, (row + 1) * sw * 4), ((dy + row) * width + dx) * 4)
    return out
  }
  let context = gridReadback.get(canvas) || null
  if (!context || context.canvas.width < width || context.canvas.height < height) {
    const copy = document.createElement('canvas')
    copy.width = width; copy.height = height
    context = copy.getContext('2d', { willReadFrequently: true })
    if (context) gridReadback.set(canvas, context)
  }
  if (!context) return out
  context.clearRect(0, 0, context.canvas.width, context.canvas.height)
  context.drawImage(canvas, x0, y0, sw, sh, dx, dy, sw, sh)
  return context.getImageData(0, 0, width, height).data
}
/** Magnified published pixels around the pointer. The center cell is the sampled pixel. */
export function canvasPixelGrid(host: HTMLElement, x: number, y: number, span = LOUPE_SPAN): string[] {
  const hit = locatePublished(host, x, y)
  if (hit === null) throw new Error(pickerText('请在画布内取色', 'Sample a color inside the canvas'))
  if (!hit) throw new Error(pickerText('当前画面尚无可读取的 sRGB 像素；请等待绘制完成', 'No readable sRGB pixels yet; wait for the canvas to finish rendering'))
  const radius = (span - 1) >> 1
  const pixels = readDeviceBlock(hit.canvas, hit.ix - radius, hit.iy - radius, span, span)
  const layers = backdropLayers(hit.canvas)
  return Array.from({ length: span * span }, (_, index) => compositeHex(pixels.subarray(index * 4, index * 4 + 4), layers))
}
export async function canvasContentPixelAt(host:HTMLElement,x:number,y:number):Promise<string> {
  const viewport=host.getBoundingClientRect()
  if(x<viewport.left||y<viewport.top||x>=viewport.right||y>=viewport.bottom)throw Error(pickerText('请在画布内取色', 'Sample a color inside the canvas'))
  for(const canvas of [...host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')].reverse()){
    const r=canvas.getBoundingClientRect()
    if(!visible(canvas)||!r.width||!r.height||x<r.left||y<r.top||x>=r.right||y>=r.bottom)continue
    const reader=contentPlane(canvas)
    if(reader)return pixelHex(await reader.pixel((x-r.left)/r.width,(y-r.top)/r.height),canvas)
    break
  }
  return canvasPixelAt(host,x,y)
}
/** Read the already-published device pixel at a CSS pointer position. */
export function canvasPixelAt(host: HTMLElement, x:number, y:number): string {
  const viewport=host.getBoundingClientRect()
  if(x<viewport.left||y<viewport.top||x>=viewport.right||y>=viewport.bottom)throw new Error(pickerText('请在画布内取色', 'Sample a color inside the canvas'))
  for(const canvas of [...host.querySelectorAll<HTMLCanvasElement>('canvas[data-frame-visible="true"]')].reverse()){
    const r=canvas.getBoundingClientRect()
    if(!canvas.width||!canvas.height||!r.width||!r.height||x<r.left||y<r.top||x>=r.right||y>=r.bottom||!visible(canvas))continue
    const ix=Math.min(canvas.width-1,Math.max(0,Math.floor((x-r.left)*canvas.width/r.width)))
    const iy=Math.min(canvas.height-1,Math.max(0,Math.floor((y-r.top)*canvas.height/r.height)))
    let context=canvas.dataset.compositor ? null : canvas.getContext('2d')
    let pixel: Uint8ClampedArray
    if(context) pixel=context.getImageData(ix,iy,1,1).data
    else {
      // GPU canvases cannot acquire a second 2D context. Copy only the requested
      // published pixel; this readback is an eyedropper operation, never a frame.
      context=gpuReadback.get(canvas) || null
      if(!context){const copy=document.createElement('canvas');copy.width=copy.height=1;context=copy.getContext('2d',{willReadFrequently:true});if(context)gpuReadback.set(canvas,context)}
      if(!context)continue
      context.clearRect(0,0,1,1);context.drawImage(canvas,ix,iy,1,1,0,0,1,1)
      pixel=context.getImageData(0,0,1,1).data
    }
    return pixelHex(pixel,canvas)
  }
  throw new Error(pickerText('当前画面尚无可读取的 sRGB 像素；请等待绘制完成', 'No readable sRGB pixels yet; wait for the canvas to finish rendering'))
}

export function useCanvasColorPicker(editor: Editor, host: RefObject<HTMLElement|null>) {
  const [hover,setHover]=useState<{x:number;y:number;color:string;cells:string[]}|null>(null)
  const [model,setModel]=useState<SampleColorModel>(models.get(editor)||'HEX')
  const pointer=useRef<{x:number;y:number}|null>(null)
  useLayoutEffect(()=>{
    const r=pending.get(editor)
    if(r&&(editor.state.tool!=='eyedropper'||r.session!==editor.sessionGeneration||r.page!==editor.state.page||r.version!==editor.state.version))r.finish()
    if(editor.state.tool!=='eyedropper'){setHover(null);pointer.current=null}
  },[editor,editor.state.tool,editor.state.page,editor.state.version,editor.sessionGeneration])
  useEffect(()=>{
    let alive=true,previewBusy=false,sampling=false,queued:{x:number;y:number}|null=null,spaceDown=false
    const pumpPreview=async()=>{
      if(previewBusy||sampling)return
      previewBusy=true
      try{while(alive&&queued&&editor.state.tool==='eyedropper'&&!sampling){
        const p=queued;queued=null
        try{const target=host.current;if(!target)return;const color=await canvasContentPixelAt(target,p.x,p.y)
          let cells:string[]
          try{cells=canvasPixelGrid(target,p.x,p.y)}catch{cells=Array(LOUPE_SPAN*LOUPE_SPAN).fill(color)}
          cells[(LOUPE_SPAN*LOUPE_SPAN-1)/2]=color
          if(alive&&!queued&&!sampling&&editor.state.tool==='eyedropper'){
            const r=target.getBoundingClientRect()
            const rawX=p.x-r.left,rawY=p.y-r.top
            const x=r.width>104?Math.max(52,Math.min(rawX,r.width-52)):rawX
            const y=r.height>128?Math.max(52,Math.min(rawY,r.height-76)):rawY
            setHover({x,y,color,cells})
          }
        }catch{if(alive&&!queued)setHover(null)}
      }}finally{previewBusy=false}
    }
    const preview=(x:number,y:number)=>{
      if(!host.current)return
      pointer.current={x,y}
      queued={x,y};void pumpPreview()
    }
    const sample=async(x:number,y:number)=>{
      if(!host.current||sampling)return
      sampling=true;queued=null
      if(!pending.has(editor))void pickSelectionColor(editor).catch(e=>{if(e?.name!=='AbortError')editor.notify(e instanceof Error ? e.message : String(e))})
      const session=editor.sessionGeneration,version=editor.state.version,page=editor.state.page
      try{const color=await canvasContentPixelAt(host.current,x,y)
        if(alive&&session===editor.sessionGeneration&&version===editor.state.version&&page===editor.state.page&&editor.state.tool==='eyedropper')acceptCanvasColor(editor,color)
      }catch(e){if(alive)editor.notify(e instanceof Error ? e.message : String(e))}finally{sampling=false;if(alive&&queued)void pumpPreview()}
    }
    const move=(event:PointerEvent)=>{
      if(editor.state.tool!=='eyedropper'||!host.current)return
      if(spaceDown||!isCanvasColorSampleTarget(host.current,event.target)){queued=null;setHover(null);return}
      preview(event.clientX,event.clientY)
    }
    const down=(event:PointerEvent)=>{
      if(editor.state.tool!=='eyedropper'||event.button!==0||!host.current)return
      if(spaceDown)return
      const target=event.target
      if(pending.get(editor)?.lease && (!host.current.contains(target as Node) || (target as Element)?.closest?.('[data-property-preview]')))return
      if(!isCanvasColorSampleTarget(host.current,target)){
        // Clicking floating toolbars, sidebars, inspector controls, or dialogs
        // exits eyedropper cleanly without intercepting the UI action or
        // sampling canvas pixels behind the overlay.
        cancelCanvasColorPicker(editor)
        if(editor.state.tool==='eyedropper')editor.set({tool:'select'})
        return
      }
      event.preventDefault();event.stopImmediatePropagation()
      sample(event.clientX,event.clientY)
    }
    const key=(event:KeyboardEvent)=>{
      if(event.code==='Space'||event.key===' '){spaceDown=true;queued=null;setHover(null);return}
      const lease=pending.get(editor)?.lease
      if(lease && (event.target as Element)?.closest?.('[data-property-preview]'))return
      if(lease && event.key==='Escape') {event.preventDefault();event.stopImmediatePropagation();cancelCanvasColorPicker(editor);editor.cancelProperty(lease);return}
      if(editor.state.tool==='eyedropper'&&host.current&&(event.key.startsWith('Arrow')||event.key==='Enter')){
        event.preventDefault();event.stopImmediatePropagation()
        const r=host.current.getBoundingClientRect(),p=pointer.current||{x:r.left+r.width/2,y:r.top+r.height/2}
        if(event.key==='Enter')sample(p.x,p.y)
        else{
          const step=1/(globalThis.devicePixelRatio||1)
          preview(Math.max(r.left,Math.min(r.right-step,p.x+(event.key==='ArrowRight'?step:event.key==='ArrowLeft'?-step:0))),
            Math.max(r.top,Math.min(r.bottom-step,p.y+(event.key==='ArrowDown'?step:event.key==='ArrowUp'?-step:0))))
        }
        return
      }
      if(editor.state.tool==='eyedropper'&&event.key==='Tab'){
        event.preventDefault();event.stopImmediatePropagation()
        const current=sampleColorModels.indexOf(models.get(editor)||'HEX'), next=sampleColorModels[(current+(event.shiftKey?3:1))%4]
        models.set(editor,next);setModel(next);return
      }
      if(event.key==='Escape'&&(pending.has(editor)||editor.state.tool==='eyedropper')){event.preventDefault();event.stopImmediatePropagation();cancelCanvasColorPicker(editor);if(editor.state.tool==='eyedropper')editor.set({tool:'select'})}
    }
    const keyup=(event:KeyboardEvent)=>{if(event.code==='Space'||event.key===' ')spaceDown=false}
    const blur=()=>{spaceDown=false}
    window.addEventListener('pointermove',move,true);window.addEventListener('pointerdown',down,true);window.addEventListener('keydown',key,true);window.addEventListener('keyup',keyup,true);window.addEventListener('blur',blur)
    return()=>{alive=false;queued=null;window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerdown',down,true);window.removeEventListener('keydown',key,true);window.removeEventListener('keyup',keyup,true);window.removeEventListener('blur',blur);cancelCanvasColorPicker(editor)}
  },[editor,host])
  const label=hover?(model==='HEX'?hover.color.toUpperCase():eyedropperReadout(hover.color,model)):''
  return hover?{...hover,label,model,span:LOUPE_SPAN,center:(LOUPE_SPAN*LOUPE_SPAN-1)/2}:null
}

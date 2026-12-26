import type { PresentedFrame } from './Surface'
type Reader = {
  pixel: (u:number,v:number)=>Promise<number[]>
  capture: ()=>Promise<{bitmap:ImageBitmap;frame?:PresentedFrame}>
  colorSpace?: 'srgb' | 'display-p3'
}
const readers=new WeakMap<HTMLCanvasElement,Reader>()
export function registerContentPlane(canvas:HTMLCanvasElement,reader:Reader){readers.set(canvas,reader);return()=>readers.delete(canvas)}
export function contentPlane(canvas:HTMLCanvasElement){return readers.get(canvas)}
export async function captureContentPlane(canvas:HTMLCanvasElement):Promise<{bitmap:ImageBitmap;frame?:PresentedFrame}>{
  const reader=readers.get(canvas)
  return reader?reader.capture():{bitmap:await createImageBitmap(canvas)}
}
/** Canvas that currently presents content for idle preview capture. GPU
 * composition owns `.kernel-compositor`; strict CPU presentation mounts
 * ReferenceSurface's active `canvas.kernel-surface` instead. Hidden buffers
 * and inactive fallback slots are never valid startup preview sources. */
export function previewContentCanvas(root: ParentNode | null | undefined): HTMLCanvasElement | undefined {
  if (!root) return
  // The exact CPU reference can be the visible fallback while a GPU compositor
  // still exists offscreen; prefer the actually visible presented frame first.
  return root.querySelector<HTMLCanvasElement>('canvas.kernel-surface[data-frame-visible="true"]')
    ?? root.querySelector<HTMLCanvasElement>('.kernel-compositor') ?? undefined
}

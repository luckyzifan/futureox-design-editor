import { useLayoutEffect, useRef } from 'react'
import { desktopBridge } from '../desktop'
import type { DesignDocument } from '../model'
import type { CanvasCamera } from '../canvas-camera'
import { serializeDocumentJson } from '../document-compact-json'
import { currentPreparedDocumentJson } from '../prepared-document'
import type { CanvasOverlay } from './gpu/canvas-overlay'
import { NativeMotion } from './native-motion'

export function motionOverlayEmpty(commands?: CanvasOverlay) {
  return !commands || !(commands.selection || commands.pixelGrid || commands.guides?.length ||
    commands.labels?.length || commands.measurements?.length ||
    (commands.transforms && Object.keys(commands.transforms).length))
}

/** Interactive SDR only. This auxiliary layer never owns the display ACK,
 * terminal quality, hit testing, readback, export or the settled canvas. */
export function NativeMotionPreview({ doc, pageId, view, width, height, dpr, active, rasterProfile }: {
  doc: DesignDocument; pageId: string; view: CanvasCamera; width: number; height: number
  dpr: number; active: boolean; rasterProfile?: string
}) {
  const target = useRef<HTMLCanvasElement>(null)
  const session = useRef<NativeMotion | undefined>(undefined)
  useLayoutEffect(() => {
    const api = desktopBridge()?.nativeRender, canvas = target.current
    if (!api?.motionAvailable || !canvas) return
    const owner = new NativeMotion(api, () => currentPreparedDocumentJson(doc) ?? serializeDocumentJson(doc), canvas,
      state => { canvas.dataset.motionState = state })
    session.current = owner
    return () => { session.current = undefined; owner.dispose() }
  },[doc,pageId])
  useLayoutEffect(() => {
    const w = Math.ceil(width*dpr), h = Math.ceil(height*dpr)
    session.current?.update(active && w>0 && h>0 && w*h<=8_388_608 ? {
      width:w, height:h, view:{x:view.x*dpr,y:view.y*dpr,zoom:view.zoom*dpr},pageId,rasterProfile,transparent:false,
    } : undefined, dpr)
  },[doc,pageId,view.x,view.y,view.zoom,width,height,dpr,active,rasterProfile])
  return <div aria-hidden="true" style={{position:'absolute',inset:0,width,height,pointerEvents:'none',overflow:'hidden'}}>
    <canvas ref={target} data-native-motion-staging="1" hidden aria-hidden="true"
    style={{position:'absolute',left:0,top:0,transformOrigin:'0 0',pointerEvents:'none'}}/>
  </div>
}

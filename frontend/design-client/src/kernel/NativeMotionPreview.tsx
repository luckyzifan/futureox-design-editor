import { useLayoutEffect, useRef, type RefObject } from 'react'
import { desktopBridge } from '../desktop'
import type { DesignDocument } from '../model'
import type { CanvasCamera } from '../canvas-camera'
import { serializeDocumentJson } from '../document-compact-json'
import { currentPreparedDocumentJson } from '../prepared-document'
import { NativeMotion } from './native-motion'
import { bindNativeProjection } from './native-motion-projection'
import { maintenanceDelayMs } from './power-policy'
import { currentPowerSnapshot } from './power-source'
import { currentTileSchedulePolicy } from './tile-schedule-source'
import './native-motion.css'

export { motionChromeSupported } from './native-motion-projection'

/** A backing can be prepared while settled, but can only become visible
 * during an eligible projection. Never publish a terminal or readback ACK. */
export function NativeMotionPreview({
  doc, pageId, view, width, height, dpr, host, rasterProfile, permitted, moving, settled, revision, epoch,
}: {
  doc: DesignDocument; pageId: string; view: CanvasCamera; width: number; height: number
  host: RefObject<HTMLDivElement | null>; dpr: number; rasterProfile?: string
  permitted: boolean; moving: boolean; settled: boolean; revision: number; epoch?: number
}) {
  const target = useRef<HTMLCanvasElement>(null)
  const detail = useRef<HTMLCanvasElement>(null)
  const session = useRef<NativeMotion | undefined>(undefined)
  const following = useRef(false)
  const projected = useRef<CanvasCamera | undefined>(undefined)
  useLayoutEffect(() => {
    const api = desktopBridge()?.nativeRender, canvas = target.current, anchor = host.current
    if (!api?.motionAvailable || !canvas || !anchor) return
    const owner = new NativeMotion(api, () => currentPreparedDocumentJson(doc) ?? serializeDocumentJson(doc), canvas,
      state => { canvas.dataset.motionState = state }, anchor, detail.current ?? undefined,
      desktopBridge()?.renderDiagnosticsDetail === true)
    session.current = owner
    const release = bindNativeProjection(anchor, (pose, reveal) => {
      projected.current = pose
      return owner.project(following.current ? pose : undefined, reveal)
    }, (pose, zoomingOut) => following.current && owner.canHoldTiles(pose,zoomingOut),
    (pose,w,h,ratio) => following.current && owner.canSupply(pose,w,h,ratio),
    (pose,w,h,ratio) => following.current && owner.canPreviewDetail(pose,w,h,ratio))
    return () => { release(); session.current = undefined; owner.dispose() }
  }, [doc,pageId,host,revision,epoch,width,height,dpr,rasterProfile])
  useLayoutEffect(() => {
    const owner = session.current
    following.current = permitted && moving
    if (!owner) return
    if (following.current) owner.project(projected.current)
    else owner.endProjection()
    if (!permitted || moving || !settled || document.hidden) return
    const w = Math.ceil(width*dpr), h = Math.ceil(height*dpr)
    if (!(w>0 && h>0 && w*h<=8_388_608)) return
    const prepare = () => {
      if (session.current === owner && !following.current && !document.hidden)
        owner.prepare({width:w,height:h,view:{x:view.x*dpr,y:view.y*dpr,zoom:view.zoom*dpr},
          pageId,rasterProfile,transparent:false}, dpr)
    }
    let idle: number | undefined
    const timer = setTimeout(() => {
      if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(prepare)
      else prepare()
    }, maintenanceDelayMs(currentPowerSnapshot(),currentTileSchedulePolicy().displayFrequencyHz))
    return () => {
      clearTimeout(timer)
      if (idle !== undefined) cancelIdleCallback(idle)
    }
  }, [doc,pageId,host,revision,epoch,view.x,view.y,view.zoom,width,height,dpr,permitted,moving,settled,rasterProfile])
  return <div aria-hidden="true" style={{position:'absolute',inset:0,width,height,pointerEvents:'none',overflow:'hidden',contain:'strict'}}>
    <canvas ref={target} data-native-motion-staging="1" hidden aria-hidden="true"
      style={{position:'absolute',left:0,top:0,transformOrigin:'0 0',pointerEvents:'none'}}/>
    <canvas ref={detail} data-native-motion-staging="2" hidden aria-hidden="true"
      style={{position:'absolute',left:0,top:0,transformOrigin:'0 0',pointerEvents:'none'}}/>
  </div>
}

import { useLayoutEffect, useRef, type RefObject } from 'react'
import { desktopBridge } from '../desktop'
import type { DesignDocument } from '../model'
import type { CanvasCamera } from '../canvas-camera'
import { serializeDocumentJson } from '../document-compact-json'
import { currentPreparedDocumentJson } from '../prepared-document'
import type { CanvasOverlay } from './gpu/canvas-overlay'
import { NativeMotion } from './native-motion'
import { bindNativeProjection } from './native-motion-projection'
import { maintenanceDelayMs } from './power-policy'
import { currentPowerSnapshot } from './power-source'
import { currentTileSchedulePolicy } from './tile-schedule-source'
import './native-motion.css'

/** Only chrome with a matching, mounted SVG representation can be handed
 * back to the stage. Unknown label kinds and live edit overlays stay on GPU. */
export function motionChromeSupported(commands?: CanvasOverlay) {
  if (!commands) return true
  if (commands.selection || commands.guides?.length || commands.measurements?.length ||
      (commands.transforms && Object.keys(commands.transforms).length)) return false
  return !commands.labels?.some(label => label.kind !== 'frame-title' && label.kind !== 'section-title')
}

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
  const session = useRef<NativeMotion | undefined>(undefined)
  const following = useRef(false)
  const projected = useRef<CanvasCamera | undefined>(undefined)
  useLayoutEffect(() => {
    const api = desktopBridge()?.nativeRender, canvas = target.current, anchor = host.current
    if (!api?.motionAvailable || !canvas || !anchor) return
    const owner = new NativeMotion(api, () => currentPreparedDocumentJson(doc) ?? serializeDocumentJson(doc), canvas,
      state => { canvas.dataset.motionState = state }, anchor)
    session.current = owner
    const release = bindNativeProjection(anchor, pose => {
      projected.current = pose
      return owner.project(following.current ? pose : undefined)
    })
    return () => { release(); session.current = undefined; owner.dispose() }
  }, [doc,pageId,host,revision,epoch,width,height,dpr,rasterProfile])
  useLayoutEffect(() => {
    const owner = session.current
    following.current = permitted && moving
    if (!owner) return
    owner.project(following.current ? projected.current : undefined)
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
  </div>
}

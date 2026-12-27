import {clampCanvasZoom,wheelCamera,wheelDeltaPixels,zoomAt,type CanvasCamera,type CanvasSize} from './canvas-camera'
import type {Point} from './model'

type ModifierTiming = { down?: number; completed?: { down: number; up: number } }
type WheelEnd = { state: 'held' | 'released' | 'retired' }
const wheelEnds = new WeakMap<CanvasCamera, WheelEnd>()

/** Only the last accepted camera of the physical key gesture can settle
 * early. Explicit copies during wheel coalescing share its release signal. */
export function transferWheelEnd(from: CanvasCamera, to: CanvasCamera) {
  const end = wheelEnds.get(from)
  if (end && from.zoom === to.zoom && from.x === to.x && from.y === to.y) wheelEnds.set(to, end)
}
export function heldWheelZoom(view: CanvasCamera) {
  return wheelEnds.get(view)?.state === 'held'
}
export function releasedWheelZoom(view: CanvasCamera) {
  return wheelEnds.get(view)?.state === 'released'
}

/** Chromium can dispatch an older wheel event after the physical key release.
 * Use its input timestamp to distinguish the modifier from a new native pinch. */
export class WheelModifierHistory {
  private ctrl: ModifierTiming = {}
  private meta: ModifierTiming = {}
  private latest?: WheelEnd

  acceptZoom(event: Pick<WheelEvent, 'ctrlKey' | 'metaKey' | 'timeStamp'>, camera: CanvasCamera, zoomed: boolean) {
    this.retireWheel()
    wheelEnds.delete(camera)
    const physical = this.at(event.timeStamp)
    if (!zoomed || !(event.ctrlKey && physical.ctrl || event.metaKey && physical.meta)) return
    // A wheel packet may have been queued just before a physical key-up.
    const end: WheelEnd = { state: this.ctrl.down === undefined && this.meta.down === undefined ? 'released' : 'held' }
    wheelEnds.set(camera, end)
    if (end.state === 'held') this.latest = end
  }

  record(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'timeStamp'>) {
    const update = (timing: ModifierTiming, pressed: boolean) => {
      if (pressed) timing.down ??= event.timeStamp
      else if (timing.down !== undefined) {
        timing.completed = { down: timing.down, up: event.timeStamp }
        timing.down = undefined
      }
    }
    update(this.ctrl, event.ctrlKey)
    update(this.meta, event.metaKey)
    if (!event.ctrlKey && !event.metaKey && this.latest) {
      this.latest.state = 'released'
      this.latest = undefined
    }
  }

  at(time: number) {
    const held = ({ down, completed }: ModifierTiming) => {
      if (!Number.isFinite(time) || time <= 0) return down !== undefined
      return (down !== undefined && time >= down) ||
        (completed !== undefined && time >= completed.down && time < completed.up)
    }
    return { ctrl: held(this.ctrl), meta: held(this.meta) }
  }

  private retireWheel() {
    if (this.latest) this.latest.state = 'retired'
    this.latest = undefined
  }

  reset() {
    this.retireWheel()
    this.ctrl = {}
    this.meta = {}
  }
}

type Wheel=Parameters<typeof wheelCamera>[1] & {isTrusted?:boolean}
type WheelRun={base:CanvasCamera;last:CanvasCamera;anchor:Point;size:CanvasSize;rate:number;x:number;y:number;cx:number;cy:number;roundoff?:number}
const MAX_WHEEL_RUNS=8
const MAX_WHEEL_RETURN_SHIFT=1/1024

/** Integrate deltas against the gesture's original camera, not an already
 * rounded intermediate pose. Equal opposite inputs then return to the same
 * camera/texture identity, even after crossing large coordinate magnitudes.
 * Also recognize a return within the browser's pixel-wheel input roundoff. */
export class WheelCameraGesture {
  private run?:WheelRun
  private readonly previous:WheelRun[]=[]
  reset(){this.run=undefined;this.previous.length=0}
  update(view:CanvasCamera,event:Wheel,size:CanvasSize,anchor:Point,scrollWheelZoom=false,pinch=false,invertZoom=false){
    const zoom=!!(event.ctrlKey||event.metaKey)||(scrollWheelZoom&&!event.shiftKey)
    const rate=zoom?(pinch ? .01 : .003)*(invertZoom&&!pinch?-1:1):0
    const delta=wheelDeltaPixels(zoom?{deltaX:event.deltaX,deltaY:event.deltaY,deltaMode:event.deltaMode,shiftKey:false}:event,size)
    if(!Number.isFinite(delta.x)||!Number.isFinite(delta.y)){this.reset();return wheelCamera(view,event,size,anchor,scrollWheelZoom,pinch,invertZoom)}
    let run=this.run
    if(run&&(run.last.x!==view.x||run.last.y!==view.y||run.last.zoom!==view.zoom||
      run.size.width!==size.width||run.size.height!==size.height)){
      this.reset();run=undefined
    }
    if(!run||run.rate!==rate||zoom&&(run.anchor.x!==anchor.x||run.anchor.y!==anchor.y)){
      if(run){
        this.previous.push(run)
        if(this.previous.length>MAX_WHEEL_RUNS)this.previous.shift()
      }
      run=this.run={base:{...view},last:{...view},anchor:{...anchor},size:{...size},rate,x:0,y:0,cx:0,cy:0,roundoff:0}
    }
    const previousY=run.y
    const dx=delta.x-run.cx,nx=run.x+dx;run.cx=(nx-run.x)-dx;run.x=nx
    const dy=delta.y-run.cy,ny=run.y+dy;run.cy=(ny-run.y)-dy;run.y=ny
    if(run.roundoff!==undefined){
      if(!zoom||pinch||!event.isTrusted||event.deltaMode!==0||Math.fround(delta.y)!==delta.y)run.roundoff=undefined
      else if(delta.y!==0)run.roundoff+=2**Math.max(-150,Math.floor(Math.log2(Math.abs(delta.y)))-24)
    }
    // Chromium transports wheel deltas as f32. Different batch sizes can
    // leave a nonzero sum within their combined half-ULP error. Recover the
    // original camera only on reversal, when every viewport edge moves
    // less than the same tiny CSS-pixel bound.
    const roundedReturn=run.roundoff!==undefined&&previousY*delta.y<0&&Math.abs(previousY)>run.roundoff&&
      Math.abs(run.y)<=run.roundoff&&Math.abs(Math.expm1(-run.y*rate))*
        Math.max(Math.abs(anchor.x),Math.abs(size.width-anchor.x),Math.abs(anchor.y),Math.abs(size.height-anchor.y))<=MAX_WHEEL_RETURN_SHIFT
    const requested=run.base.zoom*Math.exp(-run.y*rate)
    const next=roundedReturn?{...run.base}:zoom?zoomAt(run.base,clampCanvasZoom(requested),anchor):{...run.base,x:run.base.x-run.x,y:run.base.y-run.y}
    run.last=next
    // A limit consumes the excess input. Reversal must respond immediately,
    // without paying back wheel deltas that could not move the camera.
    if(zoom&&!roundedReturn&&requested!==next.zoom)this.reset()
    else if(roundedReturn||run.y===0&&run.cy===0&&(zoom||run.x===0&&run.cx===0)){
      // A fully reversed pan or zoom restores its original camera. Resume
      // the earlier run so a nested reversal also returns to exact tiles.
      this.run=this.previous.pop()
    }
    return next
  }
}

import { residentFrameMessage } from './resident-frame'
import type { ResidentFrame, ResidentItem } from './resident-presenter'
import type { CompositeItem, TilePlacement } from './tile-compositor'

/** Project only display metadata, including inactive slots, in painter order.
 * Bitmap handles, pixel bytes and source documents stay with the tile owner. */
export function packResidentItems(items: readonly CompositeItem[]): ResidentItem[] {
  const result: ResidentItem[] = []
  for (const item of items) {
    const { tile } = item
    if (!tile.gpuTile) continue
    result.push({
      active: item.active, layer: item.layer, gutter: item.gutter, blend: item.blend,
      placement: item.placement, clip: item.clip,
      tile: {
        key: tile.key, serial: tile.serial, gpuTile: tile.gpuTile,
        x: tile.x, y: tile.y, width: tile.width, height: tile.height, zoom: tile.zoom,
        phaseX: tile.phaseX, phaseY: tile.phaseY,
      },
    })
  }
  return result
}

type Command = { command: 'display-frame'; sequence: number; frame: ResidentFrame; itemsFrom?: number }
type Cohort = Pick<ResidentFrame, 'items' | 'presentationId' | 'width' | 'height' | 'dpr'> & { sequence: number }

function navigation(frame: ResidentFrame) {
  return !!frame.presentationId && (frame.panGesture === true || frame.zoomSample === true) &&
    !frame.interaction && !frame.input && !frame.terminalQuality && !frame.affinePreview &&
    !frame.linearBlend && !frame.allowEmpty && !frame.gestureGuides
}

function cohort(sequence: number, frame: ResidentFrame): Cohort | undefined {
  const { items, presentationId, width, height, dpr } = frame
  if (!navigation(frame) || !items.length || items.length > 4096) return
  return { sequence, items, presentationId, width, height, dpr }
}

function sameScope(source: Cohort, frame: ResidentFrame) {
  return source.presentationId === frame.presentationId && source.width === frame.width &&
    source.height === frame.height && source.dpr === frame.dpr
}

function sameBox(a?: TilePlacement, b?: TilePlacement) {
  return a === b || (!!a && !!b && Object.is(a.left, b.left) && Object.is(a.top, b.top) &&
    Object.is(a.width, b.width) && Object.is(a.height, b.height))
}

/** Stronger than visual equality. Check every field of the wire projection
 * against its snapshot, including inactive entries, aliases and signed zero. */
function sameItems(a: ResidentItem[], b: ResidentItem[]) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; ++i) {
    const x = a[i], y = b[i], p = x.tile, q = y.tile
    if (p.serial !== q.serial || p.gpuTile !== q.gpuTile || p.key !== q.key ||
        x.active !== y.active || !Object.is(x.layer,y.layer) || !Object.is(x.gutter,y.gutter) || x.blend !== y.blend ||
        !Object.is(p.x,q.x) || !Object.is(p.y,q.y) || !Object.is(p.zoom,q.zoom) ||
        !Object.is(p.width,q.width) || !Object.is(p.height,q.height) ||
        !Object.is(p.phaseX,q.phaseX) || !Object.is(p.phaseY,q.phaseY) ||
        !sameBox(x.placement,y.placement) || !sameBox(x.clip,y.clip)) return false
  }
  return true
}

/** On a single ordered Worker channel keep one full, sanitized tile list.
 * Camera messages always carry their own overlays, guides and quality data.
 * No resource lifetime or display ACK is inferred from the reference. */
export class ResidentFrameSender {
  private source?: Cohort
  clear() { this.source = undefined }

  post(worker: Pick<Worker,'postMessage'>, sequence: number, frame: ResidentFrame) {
    const source = this.source
    const reuse = source && navigation(frame) && sameScope(source,frame) && sameItems(source.items,frame.items)
    const wire = residentFrameMessage(reuse ? { ...frame, items: [] } : frame)
    const command: Command = { command: 'display-frame', sequence, frame: wire }
    if (reuse) command.itemsFrom = source.sequence
    worker.postMessage(command)
    // A failed post must never become a basis for the next command.
    if (!reuse) this.source = cohort(sequence, wire)
  }
}

export class ResidentFrameReceiver {
  private source?: Cohort
  clear() { this.source = undefined }

  /** Called only after DisplayCommandOrder accepts this sequence. */
  receive({ frame, sequence, itemsFrom }: Command): ResidentFrame | undefined {
    if (!frame || !Array.isArray(frame.items)) return
    if (itemsFrom === undefined) {
      this.source = cohort(sequence, frame)
      return frame
    }
    const source = this.source
    if (!source || source.sequence !== itemsFrom || itemsFrom >= sequence ||
        frame.items.length || !navigation(frame) || !sameScope(source,frame)) return
    return { ...frame, items: source.items }
  }
}

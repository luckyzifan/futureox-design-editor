import type { Matrix } from '../../model'
import { inverse, multiply } from '../../geometry'
import type { GpuScene } from './types'
import { sceneIndex } from './scene-index'
import type { ResidentFrame } from './resident-presenter'
import { MAX_LIVE_SELECTION } from '../interaction-limit'

export type RenderedRootPose = { id: string; matrix: Matrix }

type FrozenBasis = { world:Matrix; nodes:Map<string,{matrix:Matrix;parent:Matrix}>; bytes:number }
/** Small CPU pose metadata, never a retained scene, program or image payload.
 * A stopped mutable slot keeps its last compiled basis until display-release.
 * Optional admission is bounded; missing proof never falls back to identity. */
export class FrozenResidentOverlayPoses {
  private owner?:object
  private entries=new Map<number,FrozenBasis>()
  private bytes=0
  constructor(private readonly limit=64*1024) {}
  private bind(owner:object){if(owner!==this.owner){this.entries.clear();this.bytes=0;this.owner=owner}}
  release(slots:readonly number[]){for(const slot of slots){const entry=this.entries.get(slot);if(entry){this.bytes-=entry.bytes;this.entries.delete(slot)}}}
  freeze(owner:object,slot:number,scene:GpuScene,renderedRoot?:RenderedRootPose):boolean {
    this.bind(owner);this.release([slot])
    const ids=scene.interactionSelection||[],parents=sceneIndex(scene).parents
    const camera:Matrix=[scene.view.zoom,0,0,scene.view.zoom,scene.view.x,scene.view.y]
    if(!Number.isSafeInteger(slot)||slot<=0||!ids.length||ids.length>MAX_LIVE_SELECTION||new Set(ids).size!==ids.length||
        !camera.every(Number.isFinite)||camera[0]<=0)return false
    const nodes:FrozenBasis['nodes']=new Map();let bytes=128
    for(const id of ids){
      const node=scene.nodes[id],parentId=parents.get(id),parent=parentId?scene.nodes[parentId]?.matrix:camera
      if(!node||!parent||!node.matrix.every(Number.isFinite)||!parent.every(Number.isFinite))return false
      nodes.set(id,{matrix:[...(renderedRoot?.id===id?renderedRoot.matrix:node.matrix)] as Matrix,parent:[...parent] as Matrix});bytes+=id.length*2+192
    }
    if(bytes>this.limit)return false
    while(this.bytes+bytes>this.limit)this.release([this.entries.keys().next().value!])
    this.entries.set(slot,{world:inverse(camera),nodes,bytes});this.bytes+=bytes;return true
  }
  resolve(owner:object,slot:number,transforms:Record<string,Matrix>):Record<string,Matrix>|undefined {
    this.bind(owner);const basis=this.entries.get(slot),ids=Object.keys(transforms)
    if(!basis||ids.length!==basis.nodes.size)return
    const result:Record<string,Matrix>={}
    for(const id of ids){
      const node=basis.nodes.get(id),transform=transforms[id]
      if(!node||transform.length!==6||!transform.every(Number.isFinite))return
      const authored=multiply(basis.world,multiply(node.parent,transform))
      if(Math.abs(authored[0]*authored[3]-authored[1]*authored[2])<1e-12)return
      const delta=multiply(multiply(basis.world,node.matrix),inverse(authored))
      if(!delta.every(Number.isFinite))return
      result[id]=delta
    }
    return result
  }
}

/** While an affine rebase is in flight the compiled texture is still the
 * previous pose. These affines map the live chrome back onto that texture.
 * Dropping them rotates the blue box before the pixels move. Keep the
 * mapping until the replacement capture publishes both together. */
export function stickyPresentedAffines<T>(affines: T | undefined, _rebaseInFlight: boolean): T | undefined {
  return affines
}

/** The worker chooses the compiled basis belonging to the sampled slot.
 * A requested slot or interactive pose overlay with no private proof must not draw untransformed chrome. */
export function resolveResidentOverlayFrame(frame:ResidentFrame,owner:object,
  active:{slot:number;scene:GpuScene;renderedRoot?:RenderedRootPose}|undefined,frozen:FrozenResidentOverlayPoses){
  const transforms=frame.overlay?.transforms
  const slot=frame.overlayPoseSlot
  if(slot!==undefined){
    const included=frame.interaction&&frame.items.some(item=>item.active&&item.tile.gpuTile===slot)
    const result=included&&transforms?(active?.slot===slot?residentOverlayAffines(active.scene,transforms,active.renderedRoot):frozen.resolve(owner,slot,transforms)):undefined
    if(!result||!transforms||!Object.keys(transforms).length||Object.keys(result).length!==Object.keys(transforms).length){frame.overlay=undefined;return}
    return result
  }
  if(!frame.interaction||!transforms)return
  const keys=Object.keys(transforms)
  if(!keys.length)return
  if(!active||!frame.items.some(item=>item.active&&item.tile.gpuTile===active.slot)){frame.overlay=undefined;return}
  const result=residentOverlayAffines(active.scene,transforms,active.renderedRoot)
  if(Object.keys(result).length!==keys.length){frame.overlay=undefined;return}
  return result
}

/** Delta from authored world chrome to the already compiled resident pose. */
export function residentOverlayAffines(scene: GpuScene, transforms: Record<string, Matrix>, renderedRoot?: RenderedRootPose): Record<string, Matrix> {
  const parents = sceneIndex(scene).parents, result: Record<string, Matrix> = {}
  const camera: Matrix = [scene.view.zoom, 0, 0, scene.view.zoom, scene.view.x, scene.view.y]
  if (!camera.every(Number.isFinite) || camera[0] <= 0) return result
  const world = inverse(camera)
  for (const [id, transform] of Object.entries(transforms)) {
    const node = scene.nodes[id], parentId = parents.get(id), parent = parentId ? scene.nodes[parentId]?.matrix : camera
    if (!node || !parent || !transform.every(Number.isFinite)) continue
    const authored = multiply(world, multiply(parent, transform))
    if (Math.abs(authored[0] * authored[3] - authored[1] * authored[2]) < 1e-12) continue
    const delta = multiply(multiply(world, renderedRoot?.id===id?renderedRoot.matrix:node.matrix), inverse(authored))
    if (delta.every(Number.isFinite)) result[id] = delta
  }
  return result
}

/** Motion-preview content affine in display viewport (screen) coordinates. It
 * maps the already compiled resident texture (base pose) onto the authored
 * current pose, so a cached artboard quad can follow the object on the GPU
 * without a fresh kernel raster. Unlike the chrome delta (world space, camera
 * cancelled), this keeps the camera because the presenter places content quads
 * in viewport coordinates. Transient preview only; the settled exact frame still
 * comes from the native terminal render. */
export function residentContentAffines(scene: GpuScene, transforms: Record<string, Matrix>): Record<string, Matrix> {
  const parents = sceneIndex(scene).parents, result: Record<string, Matrix> = {}
  const camera: Matrix = [scene.view.zoom, 0, 0, scene.view.zoom, scene.view.x, scene.view.y]
  if (!camera.every(Number.isFinite) || camera[0] <= 0) return result
  for (const [id, transform] of Object.entries(transforms)) {
    const node = scene.nodes[id], parentId = parents.get(id), parent = parentId ? scene.nodes[parentId]?.matrix : camera
    if (!node || !parent || !transform.every(Number.isFinite)) continue
    // node.matrix and the parent matrix already include the capture camera, so
    // both operands are screen-space; no inverse-camera factor is applied.
    const compiled = node.matrix
    if (Math.abs(compiled[0] * compiled[3] - compiled[1] * compiled[2]) < 1e-12) continue
    const authored = multiply(parent, transform)
    if (Math.abs(authored[0] * authored[3] - authored[1] * authored[2]) < 1e-12) continue
    const delta = multiply(authored, inverse(compiled))
    if (delta.every(Number.isFinite)) result[id] = delta
  }
  return result
}

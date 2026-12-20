import type { DesignDocument } from '../../model'
import type { KernelOptions } from '../client'
import { compileViewportRectangles } from '../module'
import { bindSourcePrograms } from './source-identity'
import { completedViewportBatch } from './viewport-solids'
import { rebindSceneIndex } from './scene-index'
import { pixelSourceContract } from './page-background'
import type { GpuNode, GpuScene, Rect } from './types'

type Camera = { x:number; y:number; zoom:number }
type Region = { x:number; y:number; width:number; height:number }
type Template = { document: WeakRef<DesignDocument>; contract: string; scene: GpuScene; world: Float64Array }
const templates = new WeakMap<object,Template>()
const matches = (rect:Rect | undefined, expected:Rect) => !!rect && rect.x===expected.x && rect.y===expected.y &&
  rect.w===expected.w && rect.h===expected.h

function programs(world:Float64Array, camera:Camera, extent:Rect) {
  return compileViewportRectangles(world, new Float64Array([camera.x,camera.y,camera.zoom]),
    new Int32Array([extent.x,extent.y,extent.w,extent.h]))
}

/** Only reuse a complete, ordinary Rust packet. Verify every root, matrix
 * and coverage word against the fast Rust compiler at the original camera.
 * A partial packet, effect, derived placement or unsupported coordinate
 * system always retains the regular compiler. */
function learn(scene:GpuScene, document:DesignDocument, pageId:string, contract:string):Template | undefined {
  const page=document.pages.find(p=>p.id===pageId)
  const {roots,view,output,extent,curves}=scene
  if (scene.version!==8 || !output || !curves || !page || page.children.length!==roots.length ||
      !matches(extent,{x:output.x-2,y:output.y-2,w:output.w+4,h:output.h+4}) ||
      roots.length<128 || roots.length>16384 || scene.vertices.length || scene.coherentSamples ||
      scene.transparent || scene.grid || scene.checkerboard || scene.presentation || scene.resolve ||
      scene.densePaint || scene.softwareRaster || scene.rootInputBox || scene.colorManagement ||
      scene.backdropSamples || Object.keys(scene.shadowSpreadPaths ?? {}).length || scene.interactionRetained || scene.repairOutput || scene.interactionWindow ||
      Object.keys(scene.nodes).length!==roots.length) return
  const world=new Float64Array(roots.length*4)
  for (let i=0;i<roots.length;i++) {
    const id=roots[i], n=scene.nodes[id], a=document.nodes[id]
    if (id!==page.children[i] || !a || a.kind!=='rectangle' || !n || n.id!==id ||
        a.network || a.vectorGeometry || a.component || a.instance || a.instanceOrigin || a.spatial || a.repeat ||
        a.layout || a.constraints || a.bindings || a.styleRefs || a.autoCorners || a.radii?.some(v=>v!==0) ||
        a.smoothing || a.cornerRadius || a.cornerStyle || a.cornerStyles || a.maskChain || a.sketchFade ||
        a.children?.length || a.strokes?.length || a.effects?.length || a.visible===false ||
        !(n.opacity>0 && n.opacity<=1) || n.blend!=='normal' || n.clip || n.mask || n.maskId || n.children.length ||
        n.strokes.length || n.effects.length || n.fills.length!==1 || n.fills[0].kind!=='solid' ||
        !n.fills[0].visible || n.fills[0].blend!=='normal' || !(n.fills[0].opacity>=0 && n.fills[0].opacity<=1) ||
        n.captureReplay || n.textureReplay || n.passthrough || n.tint || n.analyticRegion ||
        n.opaqueCoverage || n.fills[0].paintProjection || n.fill?.area?.count!==7 ||
        a.width!==n.size[0] || a.height!==n.size[1]) return
    const m=a.transform
    if (!m || m[0]!==1 || m[1]!==0 || m[2]!==0 || m[3]!==1 ||
        n.matrix[0]!==view.zoom || n.matrix[3]!==view.zoom || n.matrix[1]!==0 || n.matrix[2]!==0 ||
        n.matrix[4]!==view.zoom*m[4]+view.x || n.matrix[5]!==view.zoom*m[5]+view.y) return
    world.set([m[4],m[5],a.width,a.height],i*4)
  }
  const probe=programs(world,view,extent)
  if (!probe) return
  for (let i=0;i<roots.length;i++) {
    const item=scene.nodes[roots[i]].fill, at=i*32
    const pos=item.area?.first
    if (pos===undefined || !matches(item.rect,{x:probe[at],y:probe[at+1],w:probe[at+2],h:probe[at+3]})) return
    for (let j=0;j<28;j++) if(!Object.is(curves[pos*4+j],probe[at+4+j])) return
  }
  return {scene:{...scene},world,document:new WeakRef(document),contract}
}

function project(template:Template,view:Camera,crop:Region):GpuScene | undefined {
  const {scene,world}=template
  const output={x:crop.x,y:crop.y,w:crop.width,h:crop.height}
  const extent={x:crop.x-2,y:crop.y-2,w:crop.width+4,h:crop.height+4}
  if (!Number.isSafeInteger(crop.width) || !Number.isSafeInteger(crop.height) ||
      crop.width < 1 || crop.width > 4096 || crop.height < 1 || crop.height > 4096 ||
      !Number.isSafeInteger(extent.x) || !Number.isSafeInteger(extent.y) || Math.abs(extent.x)>1048576 || Math.abs(extent.y)>1048576) return
  const array=programs(world,view,extent)
  if (!array) return
  const nodes:Record<string,GpuNode>=Object.create(null)
  const z=view.zoom, det=z*z
  for(let i=0;i<scene.roots.length;i++){
    const at=i*32
    if (!array[at+2] || !array[at+3]) continue
    const id=scene.roots[i], n=scene.nodes[id]
    const x=world[i*4]*z+view.x,y=world[i*4+1]*z+view.y
    const rect={x:array[at],y:array[at+1],w:array[at+2],h:array[at+3]}
    nodes[id]={...n,rect,matrix:[z,0,0,z,x,y],inverse:[z/det,0,0,z/det,-z*x/det,-z*y/det],
      fill:{...n.fill,rect,opaqueRect:undefined,area:{first:at/4+1,count:7}}}
  }
  const result:GpuScene={...scene,nodes,extent,output,view:{...view},curves:array,vertices:new Float32Array(0),pagePaintRects:undefined}
  rebindSceneIndex(scene,result)
  bindSourcePrograms(result)
  return result
}

/** Owner identity is worker-private and changes on edit or resource reload.
 * Cache at most one page for this owner. Neither flags nor document IDs can
 * supply the native proof. */
export function viewportCamera(owner:object, doc:DesignDocument | undefined, options:KernelOptions) {
  if (!doc || doc.colorManagement || doc.animations?.length || options.rasterProfile!=='analytic' ||
      options.animation || options.transparent || options.pixelPreview || options.grid ||
      options.checkerboard || options.exportRegion || options.gpuRoots || options.gpuSiblingInterval ||
      options.gpuNestedSplit || options.sourceMaterialOverview || !options.pageId) return
  const contract=JSON.stringify([pixelSourceContract(options),options.width,options.height])
  const old=templates.get(owner)
  let bounded=false
  return {
    strokeBands:() => {
      const ids=doc.pages.find(page=>page.id===options.pageId)?.children
      if (!ids || ids.length<256 || ids.length>16384) return false
      let count=0
      for (const id of ids) {
        const n=doc.nodes[id]
        if (!n || n.effects?.length || n.children?.length || n.mask || n.maskChain || n.clip ||
            n.blend!=='normal' || n.instance || n.component || n.repeat) return false
        if (n.strokes?.length) count++
      }
      return count>=256
    },
    completed:(scene:GpuScene) => { bounded=completedViewportBatch(scene) },
    learned:() => {
      if (bounded) return true
      const proof = templates.get(owner)
      return proof?.document.deref()===doc && proof.contract===contract
    },
    at:(region:Region) => old && old.document.deref()===doc && old.contract===contract
      ? project(old,options.view,region) : undefined,
    observe:(scene:GpuScene)=>{
      if (old?.document.deref()===doc && old.contract===contract) return
      const candidate=learn(scene,doc,options.pageId,contract)
      if(candidate) templates.set(owner,candidate)
    },
  }
}

export function captureRegions(crop:Region, focusCapture:boolean, strokes=false) {
  const { width,height }=crop
  const regions = [crop]
  if ((focusCapture || strokes) && width * height > 524288) {
    // Bounded horizontal bands avoid retrying an oversized vector packet
    // as individual tiles. Each capture retains the native 2px guard.
    const rows = Math.min(8,Math.ceil(width * height / (strokes ? 786432 : 1_750_000)))
    const cellHeight = Math.ceil(height / rows)
    regions.length = 0
    for (let dy = 0; dy < height; dy += cellHeight) {
      regions.push({ x: crop.x, y: crop.y + dy, width, height: Math.min(cellHeight, height - dy) })
    }
  }
  return regions
}

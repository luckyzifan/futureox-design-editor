import { documentCapacity } from './document-capacity'
import { captureImmutable, immutableDocument } from './immutable-document'
import { producePoseDocument } from './pose-document'
import { poseOrigin } from './kernel/interaction-document-source'
import { inverse, multiply } from './geometry'
import { documentNeedsMaskIntervals } from './mask-crop'
import {identity, node, type DesignDocument, type DesignNode, type Paint} from './model'
import {sketch_mask_draw_plan} from './generated/design-kernel/design_kernel'
const derived=new WeakMap<DesignNode,DesignNode>()
/** SVG view adapter for the Rust-authored outline-mask contract. */
export function outlineMaskForRendering(node:DesignNode,inherited=false):DesignNode {
 const shape=node.mask && node.maskType==='shape'
 if(!shape&&!inherited&&(!node.mask||node.maskType!=='outline'))return node
 const cached=derived.get(node);if(cached)return cached
 const white:Paint={id:'outline',kind:'solid',color:'#ffffff',opacity:1,visible:true,blend:'normal',angle:0,stops:[],fit:'cover'}
 const hasFill=node.fills.some(p=>p.visible&&p.opacity>0)
 const hasStroke=node.strokes.some(s=>s.visible&&s.width>0&&s.paint.visible&&s.paint.opacity>0)
 const bareOutline=node.mask&&node.maskType==='outline'&&!hasFill&&!hasStroke&&node.children.length===0
 const result:DesignNode={...node,fills:shape||hasFill||bareOutline?[white]:[],
  strokes:shape?[]:node.strokes.map(s=>({...s,visible:s.visible&&s.paint.visible&&s.paint.opacity>0,paint:white})),
  effects:[],sketchFade:undefined,opacity:shape||bareOutline||node.opacity>0?1:0,blend:'normal',textRuns:node.textRuns?.map(r=>({...r,color:undefined}))}
 derived.set(node,result);return result
}

type DrawChange =
  | {op:'coverage'; id:string; source:string; children:string[]; mask:boolean; visible:boolean}
  | {op:'group'|'children'; id:string; children:string[]}
  | {op:'fadeScope'; id:string; paint:string; children:string[]; slanted:boolean}
  | {op:'blend'; source:string; target:string}
  | {op:'strokeOverlay'; id:string; source:string}
  | {op:'paint'|'alpha'; id:string}
  | {op:'page'; index:number; children:string[]}

// Keep the SVG projection separate from authored documents. A stable draw
// plan can reuse the immutable mask view for an unrelated transform, leaving
// spatial validation and native rasterization on the usual pose path.
const maskViews = new WeakMap<DesignDocument, { view: DesignDocument; plan: string; dependencies: ReadonlySet<string>; wireLength: number }>()
const recentViews: WeakRef<DesignDocument>[] = []

export function displayMaskScene(doc: DesignDocument): DesignDocument {
  if (!immutableDocument(doc) || import.meta.env.VITE_DESIGN_POSE_PATCHES === '0') return sketchMaskScene(doc)
  const cached = maskViews.get(doc)
  if (cached) return cached.view
  const pose = poseOrigin(doc)
  const base = pose && maskViews.get(pose.document)
  if (pose && base && !('toJSON' in Object.prototype || 'toJSON' in Array.prototype)) {
    // sketch_masks::resolve_with uses the basis only for a faded mask and
    // its ancestors. A paint-only leaf cannot change the ordered draw plan.
    // Allow three UTF-8 bytes per code unit and a whole new matrix field.
    const ids = Object.keys(pose.transforms)
    if (ids.length === 1 && base.wireLength * 3 + 256 <= documentCapacity().documentBytes) {
      const id = ids[0], leaf = pose.document.nodes[id]
      if (leaf && !leaf.mask && !leaf.children.length && !leaf.booleanOperation &&
          base.view.nodes[id] === leaf && !base.dependencies.has(id)) {
        const view = producePoseDocument(base.view, { [id]: { transform: pose.transforms[id] } })
        if (view) return view
      }
    }
  }
  return buildMaskScene(doc, 'display')
}

/** Apply the kernel's draw order to SVG definitions, without round-tripping
 * paths, images, fonts or authored materials through WASM. */
export function sketchMaskScene(doc: DesignDocument): DesignDocument {
  return buildMaskScene(doc)
}

function buildMaskScene(doc: DesignDocument, mode?: 'display' | 'base'): DesignDocument {
  if (!documentNeedsMaskIntervals(doc)) return doc
  const values = Object.values(doc.nodes)
  // Selection exports retain other nodes in the table but narrow the roots.
  const reachable = new Set<string>(), pending = doc.pages.flatMap(p => p.children)
  while (pending.length) {
    const id = pending.pop()!
    if (reachable.has(id)) continue
    reachable.add(id)
    for (const child of doc.nodes[id].children) pending.push(child)
  }
  const topology = {
    schemaVersion: doc.schemaVersion >= 38 ? 38 : 16, id: doc.id, name: doc.name, pages: doc.pages.map(p => ({
      id: p.id, name: '', background:'#ffffff', children:p.children,
    })),
    nodes: Object.fromEntries(values.filter(n => reachable.has(n.id)).map(n => [n.id, {
      id:n.id, kind:n.booleanOperation ? 'vector' : 'group', width:1, height:1,
      // Rotation may belong to a containing frame. The kernel only needs
      // the linear part to decide edge coverage, not absolute positions.
      transform: n.transform[0] !== 1 || n.transform[1] !== 0 || n.transform[2] !== 0 || n.transform[3] !== 1
        ? [...n.transform.slice(0,4),0,0] : undefined,
      children:n.children, booleanOperation:n.booleanOperation, visible:n.visible,
      mask:n.mask, maskType:n.maskType, maskChain:n.maskChain, blend:n.blend,
      strokes: n.mask && n.maskType === 'shape' && n.strokes.some(s => s.visible && s.width > 0 && s.paint.visible && s.paint.opacity > 0)
        ? [{ id: 's', width: 1, align: 'center', cap: 'butt', join: 'miter', dash: '', visible: true, paint: { id: 'p', kind: 'solid', color: '#000000', opacity: 1, visible: true, blend: 'normal', angle: 0, stops: [], fit: 'cover' } }]
        : undefined,
      sketchFade:n.mask && n.sketchFade?.enabled ? n.sketchFade : undefined,
    }])),
  }
  const wire = JSON.stringify(topology)
  const plan = sketch_mask_draw_plan(wire)
  const changes: DrawChange[] = JSON.parse(plan)
  const cacheable = mode && immutableDocument(doc) && changes.length > 0 && plan.length <= 65536
  const pose = cacheable && mode === 'display' ? poseOrigin(doc) : undefined
  if (pose) {
    // A prior gesture may have committed before the SVG view rendered.
    // Materialize that exact immutable base once. Do not walk pose history.
    if (!maskViews.has(pose.document) && immutableDocument(pose.document)) buildMaskScene(pose.document, 'base')
    const base = maskViews.get(pose.document)
    const ids = Object.keys(pose.transforms)
    const moved = new Set(ids)
    if (base && base.plan === plan && ids.every(id => base.view.nodes[id] === pose.document.nodes[id]) &&
        !changes.some(op => ('source' in op && moved.has(op.source)) || ('paint' in op && moved.has(op.paint)))) {
      const patches = Object.fromEntries(ids.map(id => [id, { transform: pose.transforms[id] }]))
      const view = producePoseDocument(base.view, patches)
      if (view) return view
    }
  }
  const nodes = {...doc.nodes}, pages = [...doc.pages]
  for (const op of changes) {
    if (op.op === 'page') { pages[op.index] = {...pages[op.index], children:op.children}; continue }
    if (op.op === 'coverage') {
      const shape = outlineMaskForRendering({...nodes[op.source], mask:true, maskType:'shape'})
      nodes[op.id] = {...shape, id:op.id, visible:op.visible, children:op.children, booleanOperation:undefined, component:undefined, componentSet:undefined, componentKey:undefined, instance:undefined, instanceOrigin:undefined, mask:op.mask, maskType:undefined, maskChain:undefined}
    } else if (op.op === 'group') {
      nodes[op.id] = {...node('group', 0, 0, 100, 60), id:op.id, children:op.children, blend:'pass-through'}
    } else if (op.op === 'fadeScope') {
      // Apply the ramp in the shape's own coordinates. The clipped siblings
      // and their silhouette stay in their original parent space.
      const paint = nodes[op.paint]
      nodes[op.id] = {...node('group', 0, 0, paint.width, paint.height), id:op.id,
        transform:paint.transform, sketchFade:paint.sketchFade, children:op.children,
        opacity:paint.opacity}
      nodes[op.paint] = {...paint, transform:identity(), sketchFade:undefined, opacity:1}
      const siblings = op.children[1]
      if (siblings) nodes[siblings] = {...nodes[siblings], transform:inverse(paint.transform)}
      if (siblings && paint.kind === 'rectangle' && !paint.children.length && !paint.clip
          && !paint.network && !paint.vectorGeometry && !paint.pathOffset && !paint.vectorBrush
          && op.slanted
          && !paint.cornerStyle && !paint.cornerStyles && !paint.smoothing && paint.radii.every(r => r === paint.radii[0])
          && !paint.strokes.length && !paint.effects.length && paint.blend === 'normal'
          && paint.fills.length === 1 && paint.fills[0].kind === 'solid' && paint.fills[0].blend === 'normal'
          && nodes[siblings].children.slice(1).every(id => nodes[id].blend === 'normal' && !nodes[id].effects.length)) {
        // Match the kernel's single edge coverage. The silhouette stays
        // unchanged. Only solid underpaint can safely extend past it.
        nodes[op.paint] = {...nodes[op.paint], radii:[0,0,0,0], width:paint.width+8, height:paint.height+8,
          transform:multiply(paint.transform,[1,0,0,1,-4,-4])}
        const [mask,...contents] = nodes[siblings].children
        nodes[siblings] = {...nodes[siblings],children:[mask,op.paint,...contents]}
        nodes[op.id].children = [siblings]
      }
    } else if (op.op === 'blend') {
      nodes[op.target] = {...nodes[op.target], blend:nodes[op.source].blend}
      nodes[op.source] = {...nodes[op.source], blend:'normal'}
    } else if (op.op === 'strokeOverlay') {
      const source = nodes[op.source]
      nodes[op.id] = {
        ...source,
        id: op.id,
        fills: [],
        children: [],
        effects: [],
        mask: false,
        maskType: undefined,
        maskChain: undefined,
        sketchFade: undefined,
        component: undefined,
        componentSet: undefined,
        componentKey: undefined,
        instance: undefined,
        instanceOrigin: undefined,
        booleanOperation: undefined,
      }
      nodes[op.source] = { ...source, strokes: [] }
    } else if (op.op === 'children') {
      nodes[op.id] = {...nodes[op.id], children:op.children}
    } else if (op.op === 'paint') {
      nodes[op.id] = {...nodes[op.id], mask:false, maskType:undefined, maskChain:undefined}
    } else {
      const alpha = nodes[op.id]
      nodes[op.id] = {...alpha, visible: alpha.visible || !!alpha.sketchFade?.enabled, maskChain:undefined}
    }
  }
  const result = {...doc, nodes, pages}
  if (cacheable && !pose && !maskViews.has(doc)) {
    const view = captureImmutable(result)
    if (view) {
      // Bound retained projections even when undo history keeps the documents alive.
      const oldest = recentViews.length === 2 ? recentViews.shift()?.deref() : undefined
      if (oldest) maskViews.delete(oldest)
      recentViews.push(new WeakRef(doc))
      const dependencies = new Set<string>()
      for (const op of changes) {
        if ('source' in op) dependencies.add(op.source)
        if ('paint' in op) dependencies.add(op.paint)
      }
      maskViews.set(doc, { view, plan, dependencies, wireLength: wire.length })
      return view
    }
  }
  return result
}

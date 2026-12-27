/** Detached rendering data only: no native JSON, file handle, path or edit API. */
export function admitSketchDisplay(value, expectedOwner, revision=0) {
  const require=(ok)=>{if(!ok)throw Error('Unsupported or malformed Sketch display snapshot')}
  const record=v=>v&&typeof v==='object'&&!Array.isArray(v)
  const everyDense=(list,predicate)=>{
    if(!Array.isArray(list))return false
    for(let i=0;i<list.length;i++)if(!Object.hasOwn(list,i)||!predicate(list[i],i))return false
    return true
  }
  const name=v=>typeof v==='string'&&v.length>0&&v.length<=128&&!/[\u0000-\u001f]/.test(v)&&!['__proto__','prototype','constructor'].includes(v)
  const validAssetKey=key=>{
    if(typeof key!=='string'||!key.startsWith('sketch-asset:images/')||key.length>512)return false
    const rel=key.slice('sketch-asset:images/'.length)
    if(!rel||/[\u0000-\u001f\u007f\\]/.test(rel)||rel.startsWith('/')||rel.endsWith('/'))return false
    return rel.split('/').every(segment=>segment.length>0&&segment!=='.'&&segment!=='..')
  }
  require(record(expectedOwner))
  require(record(value)&&Object.keys(value).every(k=>['owner','revision','pageId','document','assets','warnings','sourceFonts','artboards'].includes(k)))
  require(record(value.owner)&&Object.keys(value.owner).length===4&&value.owner.kernel_id==='sketch'&&value.owner.document_schema==='sketch-native-v1'&&name(value.owner.document_id))
  require(['kernel_id','document_schema','document_id','session_epoch'].every(k=>value.owner[k]===expectedOwner[k]))
  require(Number.isSafeInteger(value.owner.session_epoch)&&value.owner.session_epoch>0&&Number.isSafeInteger(revision)&&revision>=0&&value.revision===revision&&name(value.pageId))
  const d=value.document
  require(record(d)&&d.id===value.owner.document_id&&[11,38].includes(d.schemaVersion)&&Array.isArray(d.pages)&&d.pages.length===1&&Object.hasOwn(d.pages,0)&&record(d.pages[0])&&d.pages[0].id===value.pageId&&record(d.nodes))
  require(record(value.assets)&&Object.keys(value.assets).length<=256)
  let bytes=0
  for(const [key,data] of Object.entries(value.assets)){
    require(validAssetKey(key)&&typeof data==='string'&&data.length<=12*1024*1024&&/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(data))
    bytes+=data.length;require(bytes<=48*1024*1024)
  }
  const ids=Object.keys(d.nodes);require(ids.length<=20000)
  let hasSchema38Feature = false
  for(const id of ids){
    const n=d.nodes[id];require(name(id)&&record(n)&&n.id===id&&everyDense(n.children,k=>name(k)&&Object.hasOwn(d.nodes,k)))
    require(everyDense(n.fills,record)&&n.fills.length<=16&&everyDense(n.strokes,record)&&n.strokes.length<=16)
    if (Object.hasOwn(n, 'sketchFade')) {
      const fade = n.sketchFade
      const scaled = (v, low, high) => Number.isFinite(v) && v >= low && v <= high
      const point = p => Array.isArray(p) && p.length === 2 && everyDense(p, x => scaled(x, -1000, 1000))
      require(d.schemaVersion === 38 && record(fade) &&
        typeof fade.enabled === 'boolean' && typeof fade.radial === 'boolean' &&
        point(fade.from) && point(fade.to) && Math.hypot(fade.to[0]-fade.from[0], fade.to[1]-fade.from[1]) > 1e-6 &&
        (fade.ellipse === 0 || scaled(fade.ellipse, 1e-4, 1e4)) &&
        Array.isArray(fade.stops) && fade.stops.length >= 2 && fade.stops.length <= 64 &&
        everyDense(fade.stops, (s, i) => record(s) && scaled(s.alpha, 0, 1) &&
          scaled(s.position, i ? fade.stops[i-1].position : 0, 1)))
      hasSchema38Feature = true
    }
    if (Object.hasOwn(n, 'autoCorners')) {
      require(d.schemaVersion === 38 && n.autoCorners === true)
      hasSchema38Feature = true
    }
    if (Object.hasOwn(n, 'cornerStyles')) {
      require(d.schemaVersion === 38 && Array.isArray(n.cornerStyles) && n.cornerStyles.length === 4 &&
        everyDense(n.cornerStyles, s => s === null || ['angled','inside-square','inside-arc'].includes(s)))
      hasSchema38Feature = true
    }
    if (Object.hasOwn(n, 'cornerStyle')) {
      require(d.schemaVersion === 38 && ['angled','inside-square','inside-arc'].includes(n.cornerStyle))
      hasSchema38Feature = true
    }
    for (const stroke of n.strokes) {
      require(record(stroke))
      if (!Object.hasOwn(stroke, 'sideWeights')) continue
      const weights = stroke.sideWeights
      require(d.schemaVersion === 38 && Array.isArray(weights) && weights.length === 4 &&
        everyDense(weights, w => Number.isFinite(w) && w >= 0 && w <= 10000))
      hasSchema38Feature = true
    }
    for (const paint of [...n.fills, ...n.strokes.map(s => s.paint)]) {
      require(record(paint))
      if (paint.image != null) require(typeof paint.image === 'string' && Object.hasOwn(value.assets, paint.image))
      if (Object.hasOwn(paint, 'colorInterpolation')) {
        require(d.schemaVersion === 38 && ['rgb','oklab', 'oklch'].includes(paint.colorInterpolation))
        hasSchema38Feature = true
      }
    }
  }
  // The detached Rust projection emits schema 38 for individual borders, special corners, perceptual gradients and Fade.
  require(d.schemaVersion !== 38 || hasSchema38Feature)
  const roots=d.pages[0].children;require(everyDense(roots,id=>name(id)&&Object.hasOwn(d.nodes,id)))
  const seen=new Set();const visit=(id,depth)=>{require(depth<=128&&!seen.has(id));seen.add(id);for(const child of d.nodes[id].children)visit(child,depth+1)}
  for(const id of roots)visit(id,0);require(seen.size===ids.length)
  require(Array.isArray(value.artboards)&&value.artboards.length<=2000&&everyDense(value.artboards,id=>typeof id==='string'&&roots.includes(id)))
  for(const key of ['warnings','sourceFonts'])require(Array.isArray(value[key])&&value[key].length<=2000&&everyDense(value[key],v=>typeof v==='string'&&v.length<=1000))
  let clonedDocument
  try{clonedDocument=structuredClone(d)}catch{require(false)}
  return {owner:{...value.owner},revision,pageId:value.pageId,document:clonedDocument,assets:Object.fromEntries(Object.entries(value.assets)),warnings:[...value.warnings],sourceFonts:[...value.sourceFonts],artboards:[...value.artboards]}
}

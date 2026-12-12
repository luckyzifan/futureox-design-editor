import {defaultColorSettings,validColor} from './color'
import {CSS_NAMED_COLORS} from './css-color-names'
import {emptySystem} from './design-system'
import type { DesignDocument } from './model'

/** SVG #RGB literals always describe sRGB, even beside a P3 shape.
 * Assign a profile only for explicit colors on actually admitted layers. */
export function assignSvgProfile(doc:DesignDocument) {
  const paints=Object.values(doc.nodes).flatMap(n=>[...n.fills,...n.strokes.map(s=>s.paint)])
  // Explicit interpolation, including the straight RGB marker that keeps SVG
  // stop alpha independent, is a schema-38 paint feature.
  if(paints.some(p=>p.colorInterpolation != null)&&doc.schemaVersion<38) doc.schemaVersion=38
  if(paints.some(p=>p.colorInterpolation==='oklab'||p.colorInterpolation==='oklch')) {
    const system=doc.designSystem ??= emptySystem()
    const metadata=system.sketchContainers ??= {}
    metadata.sketchDocumentColorSpace=1
  }
  const p3=(color:string)=>color.startsWith('color(display-p3 ')
  if(!paints.some(p=>p3(p.color)||p.stops.some(s=>p3(s.color))))return
  const tagged=(color:string)=>/^#[0-9a-f]{6}$/i.test(color)
    ? 'color(srgb '+[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255).join(' ')+')' : color
  for(const p of paints){
    p.color=tagged(p.color)
    if(p.kind==='linear' || p.kind==='radial'){
      if(!p.stops.every(s=>p3(s.color)))
        throw Error('SVG 同时使用 P3 图层和其他色彩空间的渐变。无法无损确定插值方式。')
      // SVG stop-opacity is independent of straight RGB interpolation.
      p.colorInterpolation='rgb'
      doc.schemaVersion=38
    }
  }
  for(const node of Object.values(doc.nodes))
    for(const run of node.textRuns??[])if(run.color) run.color=tagged(run.color)
  doc.colorManagement={...defaultColorSettings(),documentSpace:'display-p3',compositingSpace:'display-p3'}
  doc.rasterProfile='figma'
}

/** Preserve stop coordinates and opacity for P3, sRGB, and #rrggbb stops. */
export function svgStopOpacity(value:string,opacity:number) {
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) throw new Error('SVG 渐变色标透明度必须为 0–1')
  if (opacity===1)return value
  const p3Match=/^color\(display-p3 ([^/]+?)(?:\s*\/\s*([^)]*))?\)$/.exec(value)
  if (p3Match) return 'color(display-p3 '+p3Match[1].trim()+' / '+(Number(p3Match[2]??1)*opacity)+')'
  const srgbMatch=/^color\(srgb ([^/]+?)(?:\s*\/\s*([^)]*))?\)$/.exec(value)
  if (srgbMatch) return 'color(srgb '+srgbMatch[1].trim()+' / '+(Number(srgbMatch[2]??1)*opacity)+')'
  if (/^#[0-9a-f]{6}$/i.test(value)) {
    const channels = [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255)
    return `color(srgb ${channels.join(' ')} / ${opacity})`
  }
  throw new Error('当前 SVG 导入不支持此色标透明度')
}

/** One cache/context per import: no retained document state and no asset loads. */
export function svgColorParser() {
  const cache = new Map<string, string>()
  let context: Pick<CanvasRenderingContext2D, 'fillStyle'> | null | undefined
  return (value: string): string => {
    const cached = cache.get(value)
    if (cached !== undefined) return cached
    const source = value.trim()
    let result: string
    if (/^#[0-9a-f]{6}$/i.test(source)) result = source.toLowerCase()
    else if (/^#[0-9a-f]{3}$/i.test(source)) result = '#' + [...source.slice(1)].map(c => c + c).join('').toLowerCase()
    else if (/^color\(\s*display-p3\b/i.test(source)) {
      const canonical=source.toLowerCase().replace(/^color\(\s*display-p3\s+/,'color(display-p3 ')
      if(!validColor(canonical,true) || canonical.slice(17,-1).split('/')[0].trim().split(/\s+/)
          .some(c=>Number(c)<0 || Number(c)>1)) throw Error('无效的 Display P3 SVG 颜色或超出 SDR 范围')
      result=canonical
    }
    else {
      const keyword = source.toLowerCase()
      if (Object.hasOwn(CSS_NAMED_COLORS, keyword)) result = CSS_NAMED_COLORS[keyword]
      else {
        context ??= (typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')) ??
          (typeof OffscreenCanvas === 'undefined' ? null : new OffscreenCanvas(1, 1).getContext('2d'))
        if (!context) throw new Error('无法解析 SVG 颜色，当前导入环境缺少 2D Canvas 上下文')
        context.fillStyle = '#010203'
        context.fillStyle = source
        const first = context.fillStyle
        context.fillStyle = '#030201'
        context.fillStyle = source
        if (context.fillStyle !== first) throw new Error(`不支持的 SVG 颜色 ${value}`)
        if (/^#[0-9a-f]{6}$/i.test(first)) result = first
        else {
          const match = String(first).match(/^rgba?\(([^)]+)\)$/)
          if (!match) throw new Error(`不支持的 SVG 颜色 ${value}`)
          const parts = match[1].split(',').map(Number)
          if (parts[3] !== undefined && parts[3] !== 1) throw new Error('请使用 fill-opacity 表达透明颜色')
          if (parts.length < 3 || !parts.every(Number.isFinite)) throw new Error(`不支持的 SVG 颜色 ${value}`)
          result = '#' + parts.slice(0, 3).map(v => Math.round(v).toString(16).padStart(2, '0')).join('')
        }
      }
    }
    cache.set(value, result)
    return result
  }
}

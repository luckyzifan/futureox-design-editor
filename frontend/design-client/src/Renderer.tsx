import { color_controls_matrix, extract_tiff_page_json } from './generated/design-kernel/design_kernel'
import {plainGradientBorder, type CompatibleRamp, type CompatibleRamps} from './svg-perceptual'
import { paperPageProjection } from './paper-page-projection'
import { expandRepeats } from './repeat-transforms'
import { EditableSvgText } from './svg-editable-text'
import { xmlSafeText } from './svg-xml'
import { kernelTextLayout, kernelStrokePaths, kernelSvgPaths } from './kernel/picking'
import React, { useMemo, useRef } from 'react'
import { maskChild } from './model'
import { backdropEffect } from './kernel/render-dependency'
import { individualStrokeWeights } from './stroke-profile'
import { shadowFilterOffset } from './shadow-offset'
import { outlineMaskForRendering, displayMaskScene, sketchMaskScene } from './render-outline-mask'
import { svgImageTile } from './svg-image-tile'
import type { DesignDocument, DesignNode, Paint, Effect, Matrix, Bounds, Stroke } from './model'
import { shaderPreviewDataUrl } from './shader-eval'
import {
  shapeD as approximateShapeD,
  matrixString,
  worldMatrix,
  inverse,
  multiply,
  scene, apply, bounds, boxPoints, unionBounds,
  intersects,
  allParents,
} from './geometry'
function shapeD(n: DesignNode, fill = false) {
  const paths = kernelSvgPaths(n)
  return paths ? (fill ? paths.fill : paths.stroke) : approximateShapeD(n, fill)
}
/** In SVG the white alpha gradient covers the entire export viewport, in
 * layer coordinates. Its endpoints keep using the original layer size. */
function FadeMask({ n, box }: { n: DesignNode; box: Bounds }) {
  const fade = n.sketchFade!
  const x = fade.from[0] * n.width, y = fade.from[1] * n.height
  const dx = fade.to[0] * n.width - x, dy = fade.to[1] * n.height - y
  const ratio = fade.ellipse || 1
  const id = `fade-stops-${n.id}`
  const stops = fade.stops.map((stop, i) => (
    <stop key={i} offset={stop.position} stopColor="#fff" stopOpacity={stop.alpha} />
  ))
  return <>
    {fade.radial
      ? <radialGradient id={id} gradientUnits="userSpaceOnUse" cx={0} cy={0} r={1}
          gradientTransform={matrixString([dx, dy, -dy * ratio, dx * ratio, x, y])}>{stops}</radialGradient>
      : <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={x} y1={y}
          x2={x + dx} y2={y + dy}>{stops}</linearGradient>}
    <mask id={`fade-${n.id}`} maskUnits="userSpaceOnUse" {...box} style={{ maskType: 'alpha' }}>
      <rect {...box} fill={`url(#${id})`} />
    </mask>
  </>
}
function cssBlend(mode: DesignNode['blend']): React.CSSProperties['mixBlendMode'] {
  // plus-darker is not a CSS compositing mode in Chromium/Safari and falls
  // back to normal. The kernel projects it to linear-burn; SVG must rasterize.
  if (mode === 'linear-burn' || mode === 'linear-dodge' || mode === 'plus-darker')
    throw new Error('线性加深/减淡需要内核渲染，请导出 PNG')
  return mode === 'pass-through' ? 'normal' : mode
}
// Preserve the existing document's normalized projection. Moving the SVG
// endpoints, instead of changing the rasterizer, keeps old PNGs unchanged.
export function gradientLine(angle: number) {
  const radians = (angle * Math.PI) / 180,
    x = Math.cos(radians),
    y = Math.sin(radians)
  const half = (Math.abs(x) + Math.abs(y)) / 2
  return { x1: 0.5 - x * half, y1: 0.5 - y * half, x2: 0.5 + x * half, y2: 0.5 + y * half }
}
function svgImageHref(source: string | undefined): string | undefined {
  if (source && /^data:image\/hei[cf](?:;|,)/i.test(source)) {
    throw new Error('SVG 无法可靠渲染 HEIC 图像，请使用 PNG 导出或原生文档导出')
  }
  if (!source || !/^data:image\/(?:x-)?tiff(?:;|,)/i.test(source)) return source
  try {
    // The editor displays the first page of a standalone TIFF. Reuse its
    // bounded page decoder, orientation handling and lossless PNG encoder.
    // No color settings: accept only samples that can be preserved as RGBA8.
    const { data } = JSON.parse(extract_tiff_page_json(source, 0)) as { data: string }
    return data
  } catch (error) {
    throw new Error(`SVG cannot embed this TIFF losslessly; use native document export. ${String(error)}`)
  }
}

function Color({ paint: p, id, n, compatible, exporting, userSpace }: { paint: Paint; id: string; n: DesignNode; compatible?:CompatibleRamp; exporting?: boolean; userSpace?: boolean }) {
  if (p.kind === 'shader') {
    const href = p.shader ? shaderPreviewDataUrl(p.shader, n.width, n.height) : null
    if (!href) return null
    return (
      <pattern id={id} patternUnits="userSpaceOnUse" width={n.width} height={n.height}>
        <image href={href} x={0} y={0} width={n.width} height={n.height} preserveAspectRatio="none" />
      </pattern>
    )
  }
  const stops=()=>{
    // SVG requires non-decreasing offsets. Authored stops may be stored in
    // any order; emitting them verbatim clamps the first offset and collapses
    // the gradient to one color in browsers.
    const sorted=[...p.stops].sort((a,b)=>a.offset-b.offset)
    return compatible
      ? compatible.stops.map((s,i)=><stop key={i} {...s}/>)
      : sorted.map((s,i)=><stop key={i} offset={s.offset} {...svgStop(s.color)}/>)
  }
  const gw = Number.isFinite(n.width) && n.width > 1e-6 ? n.width : 1
  const gh = Number.isFinite(n.height) && n.height > 1e-6 ? n.height : 1
  const boxMatrix: Matrix = [gw, 0, 0, gh, 0, 0]
  const gradTransform = userSpace
    ? (p.transform ? multiply(boxMatrix, p.transform) : boxMatrix)
    : p.transform
  const geometry={
    ...(userSpace ? { gradientUnits: 'userSpaceOnUse' as const } : {}),
    ...(p.kind==='linear'
      ? (p.transform?{x1:0,y1:0,x2:1,y2:0}:gradientLine(p.angle))
      : userSpace
        ? { cx: 0.5, cy: 0.5, r: 0.5 }
        : {}),
    gradientTransform:gradTransform?matrixString(gradTransform):undefined,
    ...(p.kind==='linear' && p.spreadMethod && p.spreadMethod!=='pad' ? {spreadMethod:p.spreadMethod} : {}),
  }
  const receipt=compatible ? JSON.stringify({...compatible.source,kind:p.kind,opacity:p.opacity,geometry}) : undefined
  if (p.kind === 'linear')
    return (
      <linearGradient id={id} {...geometry} colorInterpolation="sRGB" data-futureox-gradient={receipt}>
        {stops()}
      </linearGradient>
    )
  if (p.kind === 'radial')
    return (
      <radialGradient id={id} {...geometry} colorInterpolation="sRGB" data-futureox-gradient={receipt}>
        {stops()}
      </radialGradient>
    )
  if (p.kind === 'image') {
    const href = exporting ? svgImageHref(p.image) : p.image
    // A period-authenticated tile repeats exactly as a `<pattern>`; the
    // kernel's fract() lattice and the SVG pattern lattice are the same grid.
    const tiled = exporting ? svgImageTile(p, n) : null
    if (tiled) return (
      <pattern
        id={id}
        patternUnits="userSpaceOnUse"
        width={tiled.width}
        height={tiled.height}
        patternTransform={matrixString(tiled.transform)}
      >
        {tiled.images.map((image, index) => (
          <image
            key={index}
            href={href}
            x={image.x}
            y={image.y}
            width={image.width}
            height={image.height}
            preserveAspectRatio="none"
          />
        ))}
      </pattern>
    )
    const cropped = p.transform
      ? ([
          n.width * p.transform[0],
          n.height * p.transform[1],
          n.width * p.transform[2],
          n.height * p.transform[3],
          n.width * p.transform[4],
          n.height * p.transform[5],
        ] as Matrix)
      : undefined
    return (
      <pattern id={id} patternUnits="userSpaceOnUse" width={n.width} height={n.height}>
        {cropped ? (
          <image
            href={href}
            width={1}
            height={1}
            preserveAspectRatio="none"
            transform={matrixString(cropped)}
          />
        ) : (
          <image
            href={href}
            width={n.width}
            height={n.height}
            preserveAspectRatio={
              p.fit === 'stretch' ? 'none' : p.fit === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice'
            }
          />
        )}
      </pattern>
    )
  }
  return null
}
// Sketch keeps fractional sRGB components in color(srgb ...). Older
// SVG readers treat that CSS Color 4 spelling as black. Percentage RGB
// carries the same precision without quantizing the channels to hex.
function svgColor(value: string) {
  const match = /^color\(srgb\s+(\S+)\s+(\S+)\s+([^\s/)]+)(?:\s*\/\s*([^)]*))?\)$/.exec(value)
  if (!match) return value
  const rgb = match.slice(1,4).map(Number)
  const alpha = Number(match[4] ?? 1)
  if (![...rgb,alpha].every(c => c >= 0 && c <= 1)) return value
  const components = rgb.map(c => (100 * c) + '%').join(',')
  return alpha === 1 ? `rgb(${components})` : `rgba(${components},${alpha})`
}
// Preserve the straight RGB of a fully transparent color stop. SVG
// interpolates stop-color and stop-opacity separately.
function svgStop(value: string) {
  const parts = /^(color\((?:srgb|display-p3)\s+[^/]+)\/([^)]*)\)$/.exec(value)
  return parts ? {stopColor:svgColor(parts[1].trimEnd()+')'), stopOpacity:Number(parts[2])}
    : {stopColor:svgColor(value)}
}
// Hex in a Sketch P3 document denotes P3 components, whereas SVG treats
// bare hex as sRGB. Leave explicit profile coordinates untouched.
function svgP3Node(node: DesignNode): DesignNode {
  const color = (value:string) => /^#[0-9a-f]{6}$/i.test(value)
    ? 'color(display-p3 '+[1,3,5].map(i=>parseInt(value.slice(i,i+2),16)/255).join(' ')+')' : value
  const paint = (p:Paint) => ({...p,color:color(p.color),
    stops:p.stops.map(stop=>({...stop,color:color(stop.color)}))})
  return {
    ...node, fills:node.fills.map(paint),
    strokes:node.strokes.map(s=>({...s,paint:paint(s.paint)})),
    textRuns:node.textRuns?.map(run=>run.color ? {...run,color:color(run.color)} : run),
    effects:node.effects.map(effect => ({...effect, color: color(effect.color)})),
  }
}
const hasSvgPaintDef = (p: Paint, n?: DesignNode) =>
  p.kind === 'linear' || p.kind === 'radial' || p.kind === 'image' ||
  (p.kind === 'shader' && !!p.shader && !!n && shaderPreviewDataUrl(p.shader, n.width, n.height) !== null)
const paintFallbackColor = (p: Paint) =>
  svgColor(p.stops[0]?.color || p.mesh?.points?.[0]?.color || p.color || '#000000')
const color = (p: Paint, id: string, n?: DesignNode) =>
  p.kind === 'solid' ? svgColor(p.color) : hasSvgPaintDef(p, n) ? `url(#${id})` : paintFallbackColor(p)
function colorControlValues(controls: NonNullable<Effect['colorControls']>) {
  const m = color_controls_matrix(JSON.stringify(controls))
  return [m[0],m[1],m[2],0,m[3],m[4],m[5],m[6],0,m[7],m[8],m[9],m[10],0,m[11],0,0,0,1,0].join(' ')
}
/** Effects rendered by the backdrop path rather than the `<Filter>` chain. */
const BACKDROP_EFFECT_KINDS: ReadonlySet<string> = new Set(['background-blur', 'glass'])
function Filter({ id, effects, x = 0, y = 0, width, height, matrix, shaderUrls }: { id: string; effects: Effect[]; x?: number; y?: number; width: number; height: number; matrix: Matrix; shaderUrls?: ReadonlyMap<Effect, string> }) {
  let input = 'SourceGraphic'
  let shadowBasis = 'SourceGraphic'
  const children: React.ReactNode[] = []
  for (const [i, e] of effects
    .filter((e) => e.visible && !BACKDROP_EFFECT_KINDS.has(e.kind))
    .entries()) {
    const out = `fx${i}`,
      alpha = `a${i}`
    const beforeCount = children.length
    if (e.kind === 'color-controls' && e.colorControls)
      children.push(<feColorMatrix key={i} in={input} type="matrix" colorInterpolationFilters="sRGB" values={colorControlValues(e.colorControls)} result={out} />)
    else if (e.kind === 'blur' || e.kind === 'gaussian-blur') {
      const effectiveRadius =
        e.gradientBlur && !e.gradientBlur.sketch
          ? e.radius * ((e.gradientBlur.startCount + e.gradientBlur.endCount) / 2)
          : e.radius
      children.push(
        <feGaussianBlur key={i} in={input} stdDeviation={Math.max(0, effectiveRadius) / (e.kind==='gaussian-blur'?1:2)} result={out} />,
      )
    } else if (e.kind === 'shadow' || e.kind === 'inner-shadow') {
      children.push(
        <feColorMatrix
          key={`${i}a`}
          in={shadowBasis}
          type="matrix"
          values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"
          result={alpha}
        />,
      )
      let shadow = alpha
      if (e.spread !== 0) {
        const dilate = e.kind === 'inner-shadow' ? e.spread < 0 : e.spread > 0
        children.push(
          <feMorphology
            key={`${i}m`}
            in={alpha}
            operator={dilate ? 'dilate' : 'erode'}
            radius={Math.abs(e.spread)}
            result={`${out}spread`}
          />,
        )
        shadow = `${out}spread`
      }
      children.push(
        <feGaussianBlur
          key={`${i}b`}
          in={shadow}
          stdDeviation={Math.max(0, e.radius) / 2}
          result={`${out}blur`}
        />,
        <feOffset key={`${i}o`} in={`${out}blur`}
          dx={shadowFilterOffset(matrix, e).x}
          dy={shadowFilterOffset(matrix, e).y}
          result={`${out}offset`} />,
      )
      if (e.kind === 'inner-shadow')
        children.push(
          <feComposite
            key={`${i}cut`}
            in={alpha}
            in2={`${out}offset`}
            operator="out"
            result={`${out}mask`}
          />,
        )
      children.push(
        <feFlood
          key={`${i}f`}
          floodColor={svgColor(e.color)}
          floodOpacity={e.opacity}
          result={`${out}color`}
        />,
        <feComposite
          key={`${i}c`}
          in={`${out}color`}
          in2={e.kind === 'inner-shadow' ? `${out}mask` : `${out}offset`}
          operator="in"
          result={`${out}shadow`}
        />,
      )
      let shadowLayer = `${out}shadow`
      if (e.kind === 'shadow' && (e.showShadowBehindNode === false || e.shadowKnockout)) {
        children.push(
          <feComposite
            key={`${i}ko`}
            in={shadowLayer}
            in2={alpha}
            operator="out"
            result={`${out}knockout`}
          />,
        )
        shadowLayer = `${out}knockout`
      }
      if (e.kind === 'inner-shadow' && e.blend && e.blend !== 'normal') {
        children.push(
          <feBlend key={i} in={shadowLayer} in2={input} mode={cssBlend(e.blend)} result={out} />,
        )
      } else {
        children.push(
          <feMerge key={i} result={out}>
            {(e.kind === 'inner-shadow' ? [input, shadowLayer] : [shadowLayer, input]).map(
              (v) => (
                <feMergeNode key={v} in={v} />
              ),
            )}
          </feMerge>,
        )
      }
    } else if (e.kind === 'noise')
      children.push(
        <feTurbulence
          key={`${i}n`}
          type="fractalNoise"
          baseFrequency={Math.max(0.005, e.amount)}
          numOctaves={3}
          seed={7}
          result={`${out}noise`}
        />,
        <feColorMatrix
          key={`${i}nc`}
          in={`${out}noise`}
          type="saturate"
          values="0"
          result={`${out}gray`}
        />,
        <feComponentTransfer key={`${i}na`} in={`${out}gray`} result={`${out}opacity`}>
          <feFuncA type="linear" slope={e.opacity} />
        </feComponentTransfer>,
        <feComposite
          key={`${i}clip`}
          in={`${out}opacity`}
          in2={input}
          operator="in"
          result={`${out}masked`}
        />,
        <feBlend key={i} in={`${out}masked`} in2={input} mode="soft-light" result={out} />,
      )
    else if (e.kind === 'shader' && e.shader) {
      const href = shaderUrls?.has(e) ? shaderUrls.get(e) : shaderPreviewDataUrl(e.shader, width, height)
      if (href) {
        children.push(
          <feImage key={`${i}sh`} href={href} x={x} y={y} width={width} height={height} preserveAspectRatio="none" result={`${out}shader`} />,
          <feComposite key={`${i}sc`} in={`${out}shader`} in2={input} operator="in" result={`${out}shaderMasked`} />,
          <feComponentTransfer key={`${i}so`} in={`${out}shaderMasked`} result={`${out}shaderOpacity`}>
            <feFuncA type="linear" slope={Math.max(0, Math.min(1, e.opacity))} />
          </feComponentTransfer>,
          <feMerge key={`${i}sm`} result={out}>
            <feMergeNode in={input} />
            {e.opacity > 0 && <feMergeNode in={`${out}shaderOpacity`} />}
          </feMerge>,
        )
      }
    }
    else if (e.kind === 'texture')
      children.push(
        <feTurbulence
          key={`${i}t`}
          type="fractalNoise"
          baseFrequency=".08"
          numOctaves={3}
          seed={13}
          result={`${out}noise`}
        />,
        <feDisplacementMap
          key={i}
          in={input}
          in2={`${out}noise`}
          scale={Math.max(0, e.amount) * 2 * e.opacity}
          xChannelSelector="R"
          yChannelSelector="G"
          result={out}
        />,
      )
    if (children.length > beforeCount) {
      input = out
      if (e.kind !== 'shadow' && e.kind !== 'inner-shadow') {
        shadowBasis = out
      }
    }
  }
  if (!children.length) return null
  // A percentage filter region is relative to the bounding box: on a 1px line
  // `-100% .. 300%` is only 3px tall and clips ordinary offset shadows. Use an
  // explicit user-space box padded by the largest offset/blur/spread.
  const sx = Math.hypot(matrix[0], matrix[1])
  const sy = Math.hypot(matrix[2], matrix[3])
  const invScale = Math.min(sx, sy) > 1e-6 ? Math.max(1, 1 / Math.min(sx, sy)) : 1
  const padding = Math.max(16, ...effects.filter(e => e.visible).map(e => {
    const off = e.kind === 'shadow' || e.kind === 'inner-shadow'
      ? shadowFilterOffset(matrix, e)
      : { x: e.x, y: e.y }
    return Math.abs(off.x) + Math.abs(off.y) + (e.radius * 3 + Math.abs(e.spread) * 3) * invScale + 16
  }))
  return (
    <filter id={id} filterUnits="userSpaceOnUse"
      x={x - padding} y={y - padding} width={width + padding * 2} height={height + padding * 2}
      colorInterpolationFilters="sRGB">
      {children}
    </filter>
  )
}
function isOpenStrokePath(n: DesignNode, fillD: string): boolean {
  if (n.kind === 'line') return true
  if (n.kind === 'rectangle' || n.kind === 'frame' || n.kind === 'polygon' || n.kind === 'star' || n.kind === 'text') return false
  if (n.vectorBrush) return false
  return !fillD || !/[Zz]/.test(fillD)
}
export const SvgShapeSurface = React.memo(function SvgShapeSurface({ n, fonts, textMode, nativeRect, nativeCircle, rectBorder, simplifyStroke = true, layer = 'all' }: {
  n: DesignNode; fonts?: DesignDocument['fonts']; textMode?: 'outlines' | 'editable'; nativeRect?: boolean; nativeCircle?: boolean; rectBorder?: Stroke; simplifyStroke?: boolean; layer?: 'all' | 'fills' | 'strokes'
}) {
  const fillD = shapeD(n, true),
    strokeD = shapeD(n),
    openPath = isOpenStrokePath(n, fillD)
  // A compound brush paints every authored layer with its own color; the
  // flattened path plus the node's first fill would lose all but one layer.
  const brushLayers = n.vectorBrush?.layers?.length ? kernelSvgPaths(n)?.layers : undefined
  if (brushLayers?.length) {
    if (layer === 'strokes') return null
    return (
      <>
        {brushLayers.map((layer, index) => (
          <path key={`brush-${n.id}-${index}`} d={layer.fill} fill={layer.color}
            fillOpacity={layer.opacity < 1 ? layer.opacity : undefined} fillRule="nonzero" />
        ))}
      </>
    )
  }
  const hasIndividualStroke = (s: Stroke) => !!individualStrokeWeights(n, s)
  // Hidden strokes paint nothing. A brush's hidden helper stroke carries the
  // width profile of its open guide path, not of the generated closed brush
  // outline, so expanding it would validate the guide profile against the
  // wrong closed contour (#3306).
  const outlineStroke = (s: Stroke) => s.visible && s !== rectBorder && ((simplifyStroke === false && s.width > 0) || hasIndividualStroke(s) || !!(s.widthProfile?.length || s.centerDashes || (s.startMarker && s.startMarker !== 'none') || (s.endMarker && s.endMarker !== 'none')))
  const expanded = n.strokes.some(outlineStroke) ? kernelStrokePaths(n) : null
  const radius = nativeRect ? Math.min(n.radii[0], n.width/2, n.height/2) : 0
  const shape = (props: React.SVGAttributes<SVGElement>, key: string) =>
    rectBorder ? <rect key={key} width={n.width} height={n.height}
      data-futureox-center-dashes={rectBorder.centerDashes ? 'true' : undefined} {...props} /> :
    nativeCircle ? <circle key={key} cx={n.width / 2} cy={n.height / 2} r={n.width / 2} {...props} /> :
    radius > 0 && props.fill !== 'none' ? (
      <rect key={key} width={n.width} height={n.height} rx={radius} ry={radius}
        fill={props.fill} fillOpacity={props.fillOpacity} fillRule={props.fillRule} style={props.style} />
    ) : n.kind === 'text' && textMode === 'editable' ? <EditableSvgText key={key} n={n} fonts={fonts} paintProps={props} /> : n.kind === 'text' && props.fill !== 'none' && n.textRuns?.some(r=>r.color||r.underline||r.strikethrough||r.link) ? <g key={key}>{kernelTextLayout(n).spans.map((span,i)=>span.link?<a key={i} href={span.link} target="_blank" rel="noopener noreferrer"><path d={span.path} {...props} fill={span.color||props.fill}/></a>:<path key={i} d={span.path} {...props} fill={span.color||props.fill}/>)}</g> : n.kind === 'text' && !kernelSvgPaths(n) ? (
      <text
        key={key}
        {...(props as unknown as React.SVGProps<SVGTextElement>)}
        fontSize={n.fontSize}
        fontFamily={'"Noto Sans SC", Inter, ui-sans-serif, system-ui, sans-serif'}
        letterSpacing={n.textStyle?.letterSpacing || undefined}
        dominantBaseline="text-before-edge"
      >
        {n.text.split('\n').map((line, i) => (
          <tspan key={i} x={0} y={i * (n.textStyle?.lineHeightPixels ?? n.fontSize * (n.textStyle?.lineHeight || 1.35))}>
            {xmlSafeText(line) || ' '}
          </tspan>
        ))}
      </text>
    ) : (
      <path key={key} d={props.fill === 'none' ? strokeD : fillD} {...props} />
    )
  return (
    <>
      {layer !== 'strokes' && n.fills
        .filter((p) => p.visible)
        .map((p, i) =>
          shape(
            {
              fill: color(p, `paint-${n.id}-${i}`, n),
              fillOpacity: p.opacity,
              fillRule: n.kind === 'text' || n.vectorBrush ? 'nonzero' : n.vectorGeometry?.fillRule || n.network?.fillRule || 'evenodd',
              style: { mixBlendMode: cssBlend(p.blend) },
            },
            p.id,
          ),
        )}
      {layer !== 'fills' && n.strokes
        .filter((s) => s.visible)
        .map((s, i) => {
          const effectiveAlign = openPath ? 'center' : s.align
          const strokeIndex = n.strokes.indexOf(s)
          const expandedPath = expanded?.[strokeIndex]
          const forcedOutline = simplifyStroke === false && s.width > 0 && s !== rectBorder
          const useOutline = outlineStroke(s) && (Boolean(expandedPath) || !forcedOutline)
          return useOutline ? (
            expandedPath ? (
              <path
                key={s.id}
                d={expandedPath}
                fill={color(s.paint, `stroke-${n.id}-${i}`, n)}
                fillOpacity={s.paint.opacity}
                fillRule="nonzero"
                clipPath={!hasIndividualStroke(s) && effectiveAlign === 'inside' ? `url(#clip-${n.id})` : undefined}
                mask={!hasIndividualStroke(s) && effectiveAlign === 'outside' ? `url(#outside-${n.id})` : undefined}
                style={{ mixBlendMode: cssBlend(s.paint.blend) }}
              />
            ) : null
          ) : (
            shape(
              {
                fill: 'none',
                stroke: color(s.paint, `stroke-${n.id}-${i}`, n),
                strokeOpacity: s.paint.opacity,
                strokeWidth: s.width * (effectiveAlign === 'center' ? 1 : 2),
                strokeLinecap: s.cap,
                strokeLinejoin: s.join,
                strokeMiterlimit: s.miterLimit ?? 4,
                strokeDasharray: s.dash || undefined,
                strokeDashoffset: s.dashOffset || undefined,
                clipPath: effectiveAlign === 'inside' ? `url(#clip-${n.id})` : undefined,
                mask: effectiveAlign === 'outside' ? `url(#outside-${n.id})` : undefined,
                style: { mixBlendMode: cssBlend(s.paint.blend) },
              },
              s.id,
            )
          )
        })}
    </>
  )
})
type Props = { doc: DesignDocument; pageId: string; viewport?: Bounds; exportViewport?: Bounds; exporting?: boolean; editPreview?: boolean; retainedNodeId?: string; textMode?: 'outlines' | 'editable'; simplifyStroke?: boolean; svgRamps?:CompatibleRamps; transparentPageBackground?: boolean; markExportLayers?: boolean }
export function Scene({ doc, pageId, viewport, exportViewport, exporting = false, editPreview = false, retainedNodeId, textMode = 'outlines', simplifyStroke = true, svgRamps, transparentPageBackground = false, markExportLayers = false }: Props) {
  // Screen paper only changes the backdrop color. Build the SVG geometry
  // from the immutable authored pose so it keeps its spatial validation.
  const paper = editPreview && paperPageProjection(doc)
  const source = paper && !paper.nodesProjected && paper.pages === doc.pages && paper.source.nodes === doc.nodes
    ? paper.source : doc
  const background = doc.pages.find(p => p.id === pageId)?.background
  const expanded = useMemo(() => expandRepeats(source), [source])
  doc = useMemo(() => exporting && !editPreview ? sketchMaskScene(expanded) : displayMaskScene(expanded), [expanded, exporting, editPreview])
  const page = doc.pages.find((p) => p.id === pageId)!
  const definitions = useRef(new Map<string, {node:DesignNode; children:string; mask:DesignNode|undefined; fonts:DesignDocument['fonts']; textMode: 'outlines' | 'editable'; simplifyStroke: boolean; element:React.ReactNode}>())
  const parents = useMemo(() => allParents(doc), [doc])
  const retainedBranches = useMemo(() => {
    const ids = new Set<string>()
    for (let id = retainedNodeId; id && !ids.has(id); id = parents.get(id)) ids.add(id)
    return ids
  }, [parents, retainedNodeId])
  const entries = useMemo(() => scene(doc, pageId), [doc, pageId])
  const backdropBounds = useMemo(() => new Map(entries.map(e => [e.id, e.bounds])), [entries])
  const subtreeBounds = useMemo(() => {
    const map = new Map<string, Bounds>()
    for (const e of entries) {
      map.set(e.id, e.bounds)
    }
    for (const e of entries) {
      for (const ancestorId of e.ancestors) {
        const cur = map.get(ancestorId)
        map.set(ancestorId, cur ? unionBounds([cur, e.bounds]) : e.bounds)
      }
    }
    return map
  }, [entries])
  const effectOutset = useMemo(() => {
    let max = 0
    for (const n of Object.values(doc.nodes)) {
      for (const e of n.effects) {
        if (!e.visible) continue
        const outset = Math.max(0, e.radius) * 3 + Math.abs(e.spread || 0) + Math.abs(e.x || 0) + Math.abs(e.y || 0)
        if (outset > max) max = outset
      }
    }
    return max
  }, [doc])
  const visibleRoots = useMemo(
    () =>
      new Set(
        entries
          .filter(
            (e) =>
              !viewport || e.id === retainedNodeId || (!!retainedNodeId && e.ancestors.includes(retainedNodeId)) ||
              intersects(
                {
                  x: e.bounds.x - 200,
                  y: e.bounds.y - 200,
                  width: e.bounds.width + 400,
                  height: e.bounds.height + 400,
                },
                viewport,
              ),
          )
          .flatMap((e) => [e.id, ...e.ancestors]),
      ),
    [entries, viewport, retainedNodeId],
  )
  const visible = entries.filter((e) => visibleRoots.has(e.id))
  const fadeViewport = exportViewport ?? viewport ?? (visible.some(e => doc.nodes[e.id].sketchFade?.enabled)
    ? unionBounds(visible.map(e => e.hitBounds || e.bounds)) : undefined)
  for (const id of definitions.current.keys()) if (!visibleRoots.has(id)) definitions.current.delete(id)
  function prefix(id: string, target: string, ancestors: Set<string>, capture: Bounds): React.ReactNode {
    if (id === target) return null
    const n = doc.nodes[id]
    if (!n?.visible) return null
    // SVG <use> instantiates its referenced subtree. Recursively replaying
    // distant blurred boards makes the expanded tree grow exponentially even
    // outside the clipped filter. Cull before creating the reference.
    const box = backdropBounds.get(id)
    if (box && !retainedBranches.has(id) && !ancestors.has(id) && !intersects({ x: box.x - effectOutset, y: box.y - effectOutset,
      width: box.width + effectOutset * 2, height: box.height + effectOutset * 2 }, capture)) return null
    if (!ancestors.has(id)) return <use key={id} href={`#visual-${id}`} />
    const at = n.children.findIndex((c) => c === target || ancestors.has(c))
    return (
      <g key={id} transform={matrixString(n.transform)} opacity={n.opacity}>
        <use href={`#surface-${id}`} />
        <g clipPath={n.clip ? `url(#clip-${id})` : undefined}>
          {n.children.slice(0, at + 1).map((c) => prefix(c, target, ancestors, capture))}
        </g>
      </g>
    )
  }
  function backdrop(n: DesignNode, e: Effect) {
    const chain = new Set<string>()
    let p = parents.get(n.id)
    while (p && doc.nodes[p]) {
      chain.add(p)
      p = parents.get(p)
    }
    const i = page.children.findIndex((id) => id === n.id || chain.has(id))
    const m = worldMatrix(doc, n.id, parents)
    const box = backdropBounds.get(n.id)!
    const capture = { x: box.x - effectOutset, y: box.y - effectOutset,
      width: box.width + effectOutset * 2, height: box.height + effectOutset * 2 }
    return (
      <g clipPath={`url(#clip-${n.id})`}>
        <g filter={`url(#backdrop-${n.id})`}>
          <rect
            x={-n.width}
            y={-n.height}
            width={n.width * 3}
            height={n.height * 3}
            fill={transparentPageBackground ? 'transparent' : background}
          />
          <g transform={matrixString(inverse(m))}>
            {page.children.slice(0, i + 1).map((id) => prefix(id, n.id, chain, capture))}
          </g>
        </g>
        {e.kind === 'glass' && (
          <path d={shapeD(n, true)} fill={`url(#glass-light-${n.id})`} opacity={e.opacity} />
        )}
      </g>
    )
  }
  return (
    <>
      <defs>
        {visible.map(({ id, ancestors, matrix }) => {
          const original = outlineMaskForRendering(doc.nodes[id],ancestors.some(id=>doc.nodes[id].mask&&doc.nodes[id].maskType==='outline'))
          const n = exporting && doc.colorManagement?.compositingSpace==='display-p3' ? svgP3Node(original) : original
          // Sketch enables centerDashes even for an empty dash pattern.
          // Expanding that solid stroke would move the gradient to the
          // larger ink bounds. Keep the authored path and editable stroke.
          const rectBorder = exporting && simplifyStroke !== false && !doc.colorManagement &&
            (svgRamps?.has(`stroke-${id}-0`) || doc.designSystem?.sketchContainers?.sketchDocumentColorSpace === 1)
            ? n.strokes.find(s=>s.visible && plainGradientBorder(n,s)) : undefined
          // Sketch exports these as rounded rectangles. In Chromium a
          // rotated rect has more accurate coverage than the equivalent
          // arc path. Keep the same primitive on the paint and silhouette.
          const nativeRect = exporting && (expanded.nodes[id]?.maskType === 'shape' || n.mask && !expanded.nodes[id]) &&
            n.kind === 'rectangle' && (matrix[1] !== 0 || matrix[2] !== 0) &&
            !n.cornerStyle && !n.cornerStyles && !n.smoothing && !n.network && !n.vectorGeometry &&
            !n.booleanOperation && !n.strokes.length && !n.vectorBrush && !n.pathOffset && n.radii.every(r => r === n.radii[0])
          // Keep plain, translated circles as primitives. Reimporting two
          // SVG arc segments creates a cubic freeform contour instead of a
          // native circle and changes software edge coverage.
          const nativeCircle = exporting && n.kind === 'ellipse' && n.width === n.height &&
            Number.isFinite(n.width) && n.width > 0 && matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1 &&
            !n.arc && !n.network && !n.vectorGeometry && !n.vectorBrush && !n.dynamicStroke && !n.booleanOperation && !n.pathOffset &&
            !n.mask && !n.spatial && !n.sketchFade?.enabled && !n.effects.some(e => e.visible) &&
            !ancestors.some(parent => { const owner = doc.nodes[parent]; return owner && (owner.mask || maskChild(doc, owner)) }) &&
            n.fills.every(p => !p.visible || p.kind === 'solid') &&
            n.strokes.every(s => !s.visible || (simplifyStroke !== false && s.align === 'center' && s.paint.kind === 'solid' &&
              !s.dash?.length && !s.widthProfile?.length && !individualStrokeWeights(n, s) && !s.centerDashes &&
              (!s.startMarker || s.startMarker === 'none') && (!s.endMarker || s.endMarker === 'none')))
          const background = backdropEffect(n.effects)
          const mask = maskChild(doc, n)
          const children = n.children.filter(child => doc.nodes[child]?.visible && !doc.nodes[child]?.mask && visibleRoots.has(child)).join(',')
          const old = definitions.current.get(id)
          // Ordinary definitions use local geometry and references to child
          // definitions. A parent translation does not change either.
          const fadeBox = n.sketchFade?.enabled && (!n.mask || n.maskType === 'alpha') && fadeViewport
            ? bounds(boxPoints(fadeViewport).map(p => apply(inverse(matrix), p))) : undefined
          // Generated intervals keep their original parent coordinates,
          // even on a distant page. A fixed mask rectangle can cut off
          // the entire clipped layer outside that rectangle.
          const maskBox = mask && !expanded.nodes[id] && exportViewport
            ? bounds(boxPoints(exportViewport).map(p => apply(inverse(matrix), p))) : undefined
          const candidateFilterEffects = n.effects.filter(e => e.visible && !BACKDROP_EFFECT_KINDS.has(e.kind))
          const filterBox = (() => {
            if (!candidateFilterEffects.length) return undefined
            const strokePad = n.strokes.filter(s => s.visible && s.paint.visible).reduce((max, s) => {
              const weights = individualStrokeWeights(n, s)
              const w = weights ? Math.max(...weights) : s.width
              const mult = s.align === 'outside' ? 1 : s.align === 'inside' ? 0 : 0.5
              return Math.max(max, Math.max(0, w) * mult * Math.max(1, s.miterLimit ?? 4) / 2 + Math.max(0, w) * mult)
            }, 0)
            let merged: Bounds = {
              x: -strokePad,
              y: -strokePad,
              width: n.width + strokePad * 2,
              height: n.height + strokePad * 2,
            }
            if (!n.clip && !n.booleanOperation && n.children.length) {
              const worldSubtree = subtreeBounds.get(id)
              if (worldSubtree) {
                const inv = inverse(matrix)
                if (inv.every(Number.isFinite)) {
                  const localSub = bounds(boxPoints(worldSubtree).map(p => apply(inv, p)))
                  merged = unionBounds([merged, localSub])
                }
              }
            }
            return merged.x < 0 || merged.y < 0 || merged.width > n.width || merged.height > n.height ? merged : undefined
          })()
          const filterWidth = filterBox?.width ?? n.width
          const filterHeight = filterBox?.height ?? n.height
          const shaderFilterUrls = new Map<Effect, string>()
          let hasFilterEffect = false
          for (const e of candidateFilterEffects) {
            if (e.kind === 'shader') {
              const href = e.shader ? shaderPreviewDataUrl(e.shader, filterWidth, filterHeight) : null
              if (href) {
                shaderFilterUrls.set(e, href)
                hasFilterEffect = true
              }
            } else if (e.kind !== 'color-controls' || e.colorControls) {
              hasFilterEffect = true
            }
          }
          const fillPath = shapeD(n, true)
          const clipFillRule = n.kind === 'text' || n.vectorBrush ? 'nonzero' : (n.vectorGeometry?.fillRule || n.network?.fillRule || 'evenodd')
          const openPath = isOpenStrokePath(n, fillPath)
          const outsideStrokes = openPath ? [] : n.strokes.filter(s => s.visible && s.align === 'outside')
          const outsidePad = outsideStrokes.length
            ? Math.max(32, n.width, n.height, ...outsideStrokes.map(s => Math.max(0, s.width) * Math.max(4, s.miterLimit ?? 4) + 32))
            : 0
          const splitContainerStrokes = !n.booleanOperation && n.children.length > 0 && n.strokes.some(s => s.visible) &&
            !n.children.every(childId => childId.startsWith('connector-label-svg:'))
          if (!background && !fadeBox && !maskBox && !filterBox && !nativeRect && !nativeCircle && old?.node === n && old.children === children && old.mask === mask && old.fonts === doc.fonts && old.textMode === textMode && old.simplifyStroke === simplifyStroke) return old.element
          const element = (
            <React.Fragment key={id}>
              {fadeBox && <FadeMask n={n} box={fadeBox} />}
              {n.fills
                .filter((p) => p.visible)
                .map((p, i) => (
                  <Color key={p.id} paint={p} id={`paint-${id}-${i}`} n={n} exporting={exporting}
                    compatible={exporting ? svgRamps?.get(`paint-${id}-${i}`) : undefined} />
                ))}
              {n.strokes
                .filter((s) => s.visible)
                .map((s, i) => (
                  <Color key={s.id} paint={s.paint} id={`stroke-${id}-${i}`} n={n} exporting={exporting} userSpace
                    compatible={exporting ? svgRamps?.get(`stroke-${id}-${i}`) : undefined} />
                ))}
              {(n.clip || background || (!openPath && n.strokes.some(s => s.visible && s.align === 'inside'))) && <clipPath id={`clip-${id}`}>
                <path d={fillPath} clipRule={clipFillRule} />
              </clipPath>}
              {outsideStrokes.length > 0 && <mask id={`outside-${id}`} maskUnits="userSpaceOnUse" x={-outsidePad} y={-outsidePad} width={n.width + outsidePad * 2} height={n.height + outsidePad * 2}>
                <rect
                  x={-outsidePad}
                  y={-outsidePad}
                  width={n.width + outsidePad * 2}
                  height={n.height + outsidePad * 2}
                  fill="white"
                />
                <path
                  d={fillPath}
                  fill="black"
                  fillRule={clipFillRule}
                />
              </mask>}
              {mask && (
                <mask
                  id={`mask-${id}`}
                  maskUnits="userSpaceOnUse"
                  {...(maskBox ?? {x:-1e5, y:-1e5, width:2e5, height:2e5})}
                  style={{ maskType: mask.maskType === 'luminance' ? 'luminance' : 'alpha' }}
                >
                  <use href={`#visual-${mask.id}`} />
                </mask>
              )}
              {hasFilterEffect && <Filter id={`effects-${id}`} effects={n.effects} x={filterBox?.x ?? 0} y={filterBox?.y ?? 0} width={filterWidth} height={filterHeight} matrix={matrix} shaderUrls={shaderFilterUrls} />}
              {background && (
                <>
                  <filter
                    id={`backdrop-${id}`}
                    filterUnits="userSpaceOnUse"
                    x={-Math.max(32, background.radius * 3)}
                    y={-Math.max(32, background.radius * 3)}
                    width={n.width + Math.max(64, background.radius * 6)}
                    height={n.height + Math.max(64, background.radius * 6)}
                    colorInterpolationFilters="sRGB"
                  >
                    <feGaussianBlur stdDeviation={Math.max(0, background.glass ? Math.max(1, background.radius) : background.radius) / 2} />
                    {background.colorControls && <feColorMatrix type="matrix" colorInterpolationFilters="sRGB" values={colorControlValues(background.colorControls)} />}
                    {background.kind === 'glass' && (
                      <>
                        <feTurbulence
                          type="fractalNoise"
                          baseFrequency=".012"
                          numOctaves={2}
                          seed={5}
                          result="refraction"
                        />
                        <feDisplacementMap
                          in="SourceGraphic"
                          in2="refraction"
                          scale={background.glass ? background.glass.depth * background.glass.refraction : background.amount}
                          xChannelSelector="R"
                          yChannelSelector="G"
                        />
                        <feGaussianBlur stdDeviation={Math.max(0, background.glass ? Math.max(1, background.radius) : background.radius) / 3} />
                      </>
                    )}
                  </filter>
                  {(() => {
                    const nodeRot = Math.atan2(n.transform[1], n.transform[0])
                    const rad = ((background.glass?.lightAngle ?? 45) * Math.PI) / 180 - nodeRot
                    const lx = 0.5 + 0.5 * Math.sin(rad), ly = 0.5 - 0.5 * Math.cos(rad)
                    const intensity = background.glass ? background.glass.lightIntensity : 1
                    return (
                      <linearGradient id={`glass-light-${id}`} x1={lx} y1={ly} x2={1 - lx} y2={1 - ly} colorInterpolation="sRGB">
                        <stop stopColor="white" stopOpacity={Math.min(1, 0.65 * intensity)} />
                        <stop offset=".45" stopColor="white" stopOpacity={Math.min(1, 0.02 * intensity)} />
                        <stop offset="1" stopColor="white" stopOpacity={Math.min(1, 0.3 * intensity)} />
                      </linearGradient>
                    )
                  })()}
                </>
              )}
              <g id={`surface-${id}`}>
                <SvgShapeSurface n={n} fonts={doc.fonts} textMode={textMode} nativeRect={nativeRect} nativeCircle={nativeCircle} rectBorder={rectBorder} simplifyStroke={simplifyStroke} layer={splitContainerStrokes ? 'fills' : 'all'} />
              </g>
              {splitContainerStrokes && (
                <g id={`surface-strokes-${id}`}>
                  <SvgShapeSurface n={n} fonts={doc.fonts} textMode={textMode} nativeRect={nativeRect} nativeCircle={nativeCircle} rectBorder={rectBorder} simplifyStroke={simplifyStroke} layer="strokes" />
                </g>
              )}
              <g
                id={`visual-${id}`}
                data-edit-node={id}
                mask={fadeBox ? `url(#fade-${id})` : undefined}
                transform={matrixString(n.transform)}
                opacity={n.opacity}
                style={{
                  mixBlendMode: cssBlend(n.blend),
                  isolation: n.blend === 'pass-through' ? 'auto' : 'isolate',
                }}
              >
                <g
                  filter={
                    hasFilterEffect
                      ? `url(#effects-${id})`
                      : undefined
                  }
                >
                  {background && backdrop(n, background)}
                  <use href={`#surface-${id}`} />
                  {(() => {
                    const renderedChildren = n.children.filter(
                      (c) => !n.booleanOperation && doc.nodes[c].visible && !doc.nodes[c].mask && visibleRoots.has(c),
                    )
                    if (!renderedChildren.length) return null
                    return (
                      <g
                        clipPath={n.clip ? `url(#clip-${id})` : undefined}
                        mask={mask ? `url(#mask-${id})` : undefined}
                      >
                        {renderedChildren.map((c) => (
                          <use key={c} href={`#visual-${c}`} {...(markExportLayers ? { 'data-export-node': c } : {})} />
                        ))}
                      </g>
                    )
                  })()}
                  {splitContainerStrokes && <use href={`#surface-strokes-${id}`} />}
                </g>
              </g>
            </React.Fragment>
          )
          if (nativeCircle) definitions.current.delete(id)
          else definitions.current.set(id, {node:n,children,mask,fonts:doc.fonts,textMode,simplifyStroke,element})
          return element
        })}
      </defs>
      <g style={{ isolation: 'isolate' }}>
        {page.children
          .filter((id) => visibleRoots.has(id) && doc.nodes[id].visible)
          .map((id) => (
            <use key={id} href={`#visual-${id}`} data-node-id={id} {...(markExportLayers ? { 'data-export-node': id } : {})} />
          ))}
      </g>
      {!exporting &&
        visible
          .filter((e) => ['frame', 'section'].includes(doc.nodes[e.id].kind))
          .map((e) => (
            <text
              key={e.id}
              transform={matrixString(e.matrix)}
              y={-12}
              fontSize={12}
              fill="#73778b"
              pointerEvents="none"
              data-editor="true"
            >
              {doc.nodes[e.id].name}
            </text>
          ))}
    </>
  )
}

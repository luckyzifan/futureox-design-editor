import type { DesignNode } from './model'

// Reuse the same silhouettes in the layer list and the contextual toolbar.
const outline = <rect x="2" y="2" width="20" height="20" rx="4" />
const stack = <><rect x="4" y="2" width="6" height="20" rx="2"/><rect x="14" y="2" width="6" height="20" rx="2"/></>
const forward = <path d="M12 15V2m-3 3 3-3 3 3 M8 10H5a2 2 0 0 0 0 4h3m8-4h3a2 2 0 0 1 0 4h-3M4 18h16a2 2 0 1 1 0 4H4a2 2 0 1 1 0-4Z"/>
const glyphs = {
  frame: <>{outline}<path d="M6 9V6h3m6 0h3v3m0 6v3h-3m-6 0H6v-3" /></>,
  graphic: <>{outline}<path d="m5 14 6-8c1.3-1.5 2.5-.6 1.8 1l-4 9c-.8 2 .8 2.5 2 1l4-5c1-1.2 2.4-.9 1.8 1l-1 3q-.7 2 1.3 1l2-1" /></>,
  group: <path d="M4 6v12m2 2h12m2-2V6M18 4H6M2 2h4v4H2zm16 0h4v4h-4zM2 18h4v4H2zm16 0h4v4h-4zM8 10h6v6H8zm2-2h6v6"/>,
  ungroup: <path d="M2 2h4v4H2zm16 0h4v4h-4zM2 18h4v4H2zm16 0h4v4h-4zM6 9h7v7H6zm5-2h7v7h-7z"/>,
  edit: <><path d="M3 17A10 10 0 0 1 17 3m4 4A10 10 0 0 1 7 21M6 18 18 6" /><circle cx="5" cy="19" r="1.6"/><circle cx="19" cy="5" r="1.6"/></>,
  component: <><path d="M4 8c3-5 7-6 11-5m6 5q2 4 0 8m-6 5q-7 2-11-5"/><circle cx="3" cy="12" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="18" cy="19" r="2"/></>,
  horizontal: stack, vertical: <g transform="rotate(90 12 12)">{stack}</g>,
  forward, backward: <g transform="rotate(180 12 12)">{forward}</g>,
  rectangle: <path d="M2 5h20v14H2z" />,
  union: <><rect x="3" y="3" width="12" height="12" rx="2" /><rect x="9" y="9" width="12" height="12" rx="2" /></>,
  subtract: <><rect x="3" y="3" width="12" height="12" rx="2" /><path d="M15 9h6v12H9v-6" strokeDasharray="2 2" /></>,
  intersect: <><rect x="3" y="3" width="12" height="12" rx="2" /><rect x="9" y="9" width="12" height="12" rx="2" /><rect x="9" y="9" width="6" height="6" fill="currentColor" stroke="none" /></>,
  exclude: <><rect x="3" y="3" width="12" height="12" rx="2" /><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M9 9h6v6H9zM9 9v6m6-6v6M9 15h6" fill="none" /></>,
  ellipse: <circle cx="12" cy="12" r="10" />,
  line: <path d="M4 20 20 4" />,
  polygon: <polygon points="12 3 21 19 3 19" />,
  star: <polygon points="12 2.5 14.9 8.6 21.6 9.5 16.7 14.2 17.9 20.8 12 17.6 6.1 20.8 7.3 14.2 2.4 9.5 9.1 8.6" />,
  focus: <><circle cx="12" cy="12" r="3" fill="currentColor" /><path d="M12 1v4m0 14v4M1 12h4m14 0h4M4 9a9 9 0 0 1 5-5m6 0a9 9 0 0 1 5 5m0 6a9 9 0 0 1-5 5m-6 0a9 9 0 0 1-5-5"/></>,
  overlay: <><rect x="3" y="5" width="18" height="14" rx="3" /><rect x="7" y="3" width="14" height="10" rx="2" /><path d="M7 11h8" /></>,
  start: <><path d="M6 3v18" /><path d="M6 4h11l-2.5 4L17 12H6" fill="currentColor" stroke="none" /></>,
  textZh: <path d="M11 2l2 4M2 6h20M7 6q3 10 14 15M17 6Q15 15 3 21" />,
  'smart-ltr': <><path d="M3 8h12m0 0-3-3m3 3-3 3" /><path d="M21 16H9m0 0 3-3m-3 3 3 3" /></>,
  'smart-rtl': <><path d="M21 8H9m0 0 3-3m-3 3 3 3" /><path d="M3 16h12m0 0-3-3m3 3-3 3" /></>,
  'smart-h-center': <><path d="M12 3v18M4 8h5m6 0h5M7 16h3m4 0h3" /><circle cx="12" cy="8" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="16" r="1.5" fill="currentColor" stroke="none"/></>,
  'smart-ttb': <><path d="M8 3v12m0 0-3-3m3 3 3-3" /><path d="M16 21V9m0 0-3 3m3-3 3 3" /></>,
  'smart-btt': <><path d="M8 21V9m0 0-3 3m3-3 3 3" /><path d="M16 3v12m0 0-3-3m3 3 3-3" /></>,
  'smart-v-center': <><path d="M3 12h18M8 4v5m0 6v5M16 7v3m0 4v3" /><circle cx="8" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="16" cy="12" r="1.5" fill="currentColor" stroke="none"/></>,
}
export function sketchLayerGlyph(node: DesignNode) {
  if (node.component || node.instance || node.componentSet) return 'component'
  if (node.booleanOperation) {
    if (node.booleanOperation === 'subtract') return 'subtract'
    if (node.booleanOperation === 'intersect') return 'intersect'
    if (node.booleanOperation === 'exclude') return 'exclude'
    if (node.booleanOperation === 'compoundEvenodd') return 'exclude'
    return 'union'
  }
  if (node.layout?.mode === 'horizontal' || node.layout?.mode === 'vertical') return node.layout.mode
  if (node.graphic) return 'graphic'
  if (node.fills.some(fill => fill.kind === 'image' || !!fill.image || !!fill.video)) return undefined
  if (node.kind === 'rectangle' || node.kind === 'frame' || node.kind === 'ellipse' ||
      node.kind === 'line' || node.kind === 'polygon' || node.kind === 'star') return node.kind
}
export function SketchIcon({ name, size = 20, layer = false, aspect = 1, color }: {
  name: keyof typeof glyphs; size?: number; layer?: boolean; aspect?: number; color?: string
}) {
  const width = Math.max(2, Math.min(20, 20 * aspect))
  const height = Math.max(2, Math.min(20, 20 / aspect))
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke={color ?? 'currentColor'} fill="none" strokeWidth={1.8}
    style={color ? { color } : undefined}
    data-sketch-glyph={name} data-layer-type-icon={layer || undefined} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {layer && name === 'rectangle' ? <rect x={12 - width/2} y={12 - height/2} width={width} height={height}/> :
      layer && name === 'ellipse' ? <ellipse cx={12} cy={12} rx={width/2} ry={height/2}/> : glyphs[name]}
  </svg>
}

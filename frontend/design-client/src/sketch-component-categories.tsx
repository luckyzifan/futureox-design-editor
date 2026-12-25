import { Orbit, Scan, LayoutGrid, List, Paintbrush, Plus, Search, SquarePen, Type } from 'lucide-react'

function SwatchIcon({ size }: {size:number}) {
  return <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5">
    <path d="M4 1.5H10A8.5 8.5 0 1 1 1.5 10V4Q1.5 1.5 4 1.5Z M15.7 10A5.7 5.7 0 0 1 12.8 15" strokeLinecap="round"/>
    <circle cx="10" cy="15.7" r=".75" fill="currentColor" stroke="none"/>
  </svg>
}

export const sketchComponentCategories = [
  ['symbols', '组件', Orbit],
  ['text', '文本样式', Type],
  ['layer', '图层样式', Paintbrush],
  ['color', '颜色变量', SwatchIcon],
  ['frames', '画框模板', Scan],
  ['graphics', '图形模板', SquarePen],
] as const
export type SketchComponentCategory = typeof sketchComponentCategories[number][0]
export type SketchComponentsViewMode = 'list' | 'grid'

export function SketchCategoryGlyph({ category, size = 16 }: { category: SketchComponentCategory; size?: number }) {
  const Icon = sketchComponentCategories.find(([key]) => key === category)?.[2] ?? Orbit
  return <span aria-hidden="true" style={{ display: 'inline-grid', placeItems: 'center' }}><Icon size={size} /></span>
}

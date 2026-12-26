import { useState } from 'react'
import { editVectorCornerRadii, editVectorCornerSmoothings } from './vector-point-corners'
import { MixedNumberField } from './MixedNumberField'
import { propertyExpression } from './numeric-expression'
import { UnitNumberField } from './UnitNumberField'
import { AppSelect } from './AppSelect'
import { prepareRadiusEdit } from './node-binding-cleanup'
import type { DesignNode, VectorGeometry, VectorCornerSource } from './model'
import { usePropertyText } from './property-interface-messages'

const PAGE_SIZE = 32

function cornerScale(source: VectorCornerSource, styleScale: number) {
  const factor = Math.min(...source.scale) * styleScale
  return styleScale > 0 && factor > 0 && Number.isFinite(1e7 * factor) ? factor : 0
}

export function VectorCornerFields({ geometry, styleScale, styleDescription, update, disabled = false }: {
  geometry: VectorGeometry
  styleScale: number
  styleDescription?: string
  disabled?: boolean
  update: (apply: (node: DesignNode) => void, label?: string) => void
}) {
  const { tr } = usePropertyText()
  const [page, setPage] = useState(0)
  const source = geometry.cornerSource
  if (!source) return null
  const scale = cornerScale(source, styleScale)
  if (!scale) return null
  const mixed = source.radii.some(value => value !== source.radii[0])
  const editRadius = (value: number | string, index?: number) => {
    if (disabled) return
    update(node => {
      const geometry = node.vectorGeometry, current = geometry?.cornerSource
      if (!geometry || !current) return
      const factor = cornerScale(current, styleScale)
      if (!factor) return
      const radii = current.radii.map((old, i) => {
        if (index !== undefined && index !== i) return old
        const next = typeof value === 'number' ? value : propertyExpression(value, old * factor, 'length')
        return Math.max(0, Math.min(1e7, next / factor))
      })
      node.vectorGeometry = editVectorCornerRadii(geometry, radii)
      prepareRadiusEdit(node)
    }, '修改矢量圆角')
  }
  const editSmoothing = (value: number | string, index?: number) => {
    if (disabled) return
    update(node => {
      const geometry = node.vectorGeometry, current = geometry?.cornerSource
      if (!geometry || !current || !cornerScale(current, styleScale)) return
      const values = current.radii.map((_, i) => {
        const old = current.smoothings?.[i] ?? current.smoothing
        if (index !== undefined && index !== i) return old
        const next = typeof value === 'number' ? value : propertyExpression(value, old * 100, 'percent')
        return Math.max(0, Math.min(1, next / 100))
      })
      node.vectorGeometry = editVectorCornerSmoothings(geometry, values)
    }, '圆角平滑 %')
  }
  const smoothings = source.smoothings?.map(value => value * 100) ?? [source.smoothing * 100]
  const pageCount = Math.ceil(source.radii.length / PAGE_SIZE)
  const currentPage = Math.max(0, Math.min(page, pageCount - 1))
  const start = currentPage * PAGE_SIZE
  return <div className="vector-corner-fields">
    {mixed ? <MixedNumberField disabled={disabled} label={tr('圆角')} caption="⌜" historyLabel="圆角" diagnosticFamily={2}
      unitDescription={styleDescription} unit="length" value={undefined} min={0} max={1e7 * scale}
      bases={source.radii.map(r => r * scale)}
      onExpression={expr => editRadius(expr)}
      onChange={value => editRadius(value)} /> : <UnitNumberField disabled={disabled} label={tr('圆角')} caption="⌜" historyLabel="圆角" diagnosticFamily={2}
      unitDescription={styleDescription} unit="length" unitScale={scale} value={source.radii[0]}
      min={0} max={1e7} onChange={value => editRadius(value * scale)}/>}
    <MixedNumberField disabled={disabled} label={tr('圆角平滑 %')} caption={tr('平滑')} historyLabel="圆角平滑 %" diagnosticFamily={2}
      unit="percent" min={0} max={100} bases={smoothings}
      value={smoothings.every(v => v === smoothings[0]) ? smoothings[0] : undefined}
      onExpression={expr => editSmoothing(expr)} onChange={value => editSmoothing(value)} />
    {source.radii.length >= 3 && <details>
      <summary>{tr('独立圆角')}</summary>
      {pageCount > 1 && <AppSelect ariaLabel={tr('顶点圆角')} value={String(currentPage)}
        options={Array.from({length:pageCount}, (_, i) => ({
          value: String(i), label: `V${i * PAGE_SIZE + 1} – V${Math.min((i + 1) * PAGE_SIZE, source.radii.length)}`,
        }))} onChange={value => setPage(Number(value))} />}
      {source.radii.slice(start, start + PAGE_SIZE).map((radius, offset) => {
        const index = start + offset
        return <div className="field-grid" key={source.network.vertices[index].id}>
          <UnitNumberField disabled={disabled} label={`${tr('顶点圆角')} ${index + 1}`} caption={`V${index + 1}`}
            historyLabel="顶点圆角" diagnosticFamily={2} unit="length" value={radius}
            min={0} max={1e7} unitScale={scale} onChange={value => editRadius(value * scale, index)} />
          <UnitNumberField disabled={disabled} label={`${tr('圆角平滑 %')} ${index + 1}`} caption="%"
            historyLabel="圆角平滑 %" diagnosticFamily={2} unit="percent" value={smoothings[index] ?? smoothings[0]}
            min={0} max={100} onChange={value => editSmoothing(value, index)} />
        </div>
      })}
    </details>}
  </div>
}

import { swatchPaint } from './color-field'
import type { FrequentColorEntry } from './frequent-colors'
import type { InterfaceLocale } from './interface-preference'
import type { ColorSpace } from './color'

const FREQUENT_COLORS_COPY: Readonly<Record<InterfaceLocale, { title: string; uses: (count: number) => string }>> = {
  'zh-CN': {
    title: '常用颜色',
    uses: count => `${count} 次使用`,
  },
  en: {
    title: 'Frequently Used Colors',
    uses: count => `${count} ${count === 1 ? 'use' : 'uses'}`,
  },
}

export function FrequentColorsSection({
  colors,
  locale,
  documentSpace,
  onSelect,
  onPreview,
}: {
  colors: readonly FrequentColorEntry[]
  locale: InterfaceLocale
  documentSpace?: ColorSpace
  onSelect: (color: string) => void
  onPreview?: (color: string | null) => void
}) {
  if (!colors.length) return null
  const copy = FREQUENT_COLORS_COPY[locale]
  return (
    <div className="property-color-swatch-section" data-testid="frequent-colors-grid">
      <span className="property-color-swatch-title">{copy.title}</span>
      <div className="property-color-swatches">
        {colors.map(({ color, count }) => {
          const normalized = /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : color
          const detail = `${color} (${copy.uses(count)})`
          return (
            <button
              type="button"
              key={`frequent:${color}`}
              data-frequent-color={color}
              data-usage-count={count}
              aria-label={`${copy.title} ${detail}`}
              title={detail}
              onMouseEnter={() => onPreview?.(normalized)}
              onMouseLeave={() => onPreview?.(null)}
              onFocus={() => onPreview?.(normalized)}
              onBlur={() => onPreview?.(null)}
              onClick={() => {
                onPreview?.(null)
                onSelect(normalized)
              }}
              style={{ background: swatchPaint(color, documentSpace) ?? color }}
            />
          )
        })}
      </div>
    </div>
  )
}

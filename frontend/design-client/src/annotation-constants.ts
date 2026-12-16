import type { AnnotationCategory } from './model'

export const DEFAULT_ANNOTATION_CATEGORIES: readonly AnnotationCategory[] = [
  { id: 'development', label: 'Development', color: '#0d99ff' },
  { id: 'interaction', label: 'Interaction', color: '#9747ff' },
  { id: 'accessibility', label: 'Accessibility', color: '#14ae5c' },
  { id: 'content', label: 'Content', color: '#f24822' },
]

export const PINNABLE_ANNOTATION_PROPERTIES = [
  'width',
  'height',
  'fontSize',
  'fills',
  'strokes',
  'cornerRadius',
  'opacity',
  'gap',
] as const

// zh-CN labels match ReviewsPanel's annotation dropdown so both surfaces name
// the same default categories and pinned properties consistently (#3548).
const DEFAULT_ANNOTATION_CATEGORY_LABELS_ZH: Readonly<Record<string, string>> = {
  development: '开发',
  interaction: '交互',
  accessibility: '无障碍',
  content: '文案',
}

const PINNABLE_ANNOTATION_PROPERTY_LABELS_ZH: Readonly<Record<string, string>> = {
  width: '宽度',
  height: '高度',
  fontSize: '字号',
  fills: '填充',
  strokes: '描边',
  cornerRadius: '圆角',
  opacity: '不透明度',
  gap: '间距',
}

/** Localized label for a category option or badge. Custom categories keep
 * their user-authored label; only the built-in defaults are translated. */
export function annotationCategoryLabel(category: AnnotationCategory, en: boolean): string {
  if (en) return category.label
  const builtIn = DEFAULT_ANNOTATION_CATEGORIES.find(item => item.id === category.id)
  if (!builtIn || category.label !== builtIn.label) return category.label
  return DEFAULT_ANNOTATION_CATEGORY_LABELS_ZH[category.id] ?? category.label
}

/** Localized label for a pinned-property checkbox; English keeps the existing
 * property identifiers while zh-CN uses the ReviewsPanel wording. */
export function annotationPropertyLabel(prop: string, en: boolean): string {
  if (en) return prop
  return PINNABLE_ANNOTATION_PROPERTY_LABELS_ZH[prop] ?? prop
}

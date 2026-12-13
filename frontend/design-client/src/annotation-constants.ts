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

import type { DesignDocument } from './model'
import { projectedNode, projectedNodeCount } from './immutable-document'

/** A compact spoken summary for the Figma "Adapt content to screen readers"
 * preference (#3176). The canvas itself is pixels, so selection and page
 * structure need an ARIA live description instead of relying on paint. */
export function accessibilitySelectionSummary(
  doc: DesignDocument,
  selection: readonly string[],
  pageId: string,
  locale: 'zh-CN' | 'en',
): string {
  const page = doc.pages.find(item => item.id === pageId)
  const names = selection
    .map(id => projectedNode(doc, id)?.name)
    .filter((name): name is string => typeof name === 'string' && name.length > 0)
  if (locale === 'en') {
    return names.length
      ? `${page?.name ?? 'Page'}: ${names.length} selected layer${names.length === 1 ? '' : 's'}: ${names.join(', ')}`
      : `${page?.name ?? 'Page'}: ${projectedNodeCount(doc)} layers`
  }
  return names.length
    ? `${page?.name ?? '页面'}：已选择 ${names.length} 个图层：${names.join('、')}`
    : `${page?.name ?? '页面'}：共 ${projectedNodeCount(doc)} 个图层`
}

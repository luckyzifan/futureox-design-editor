/** Presentation of structured code and raster export failures. Thrown kernel
 * and AutomationError messages (and their codes) stay unchanged; only the text
 * shown to the user is localized. Unknown diagnostics remain verbatim. */
export function presentExportError(message: string, label: (zh: string, en: string) => string): string {
  const maxNodes = /^(?:Error: )?Code export exceeds maxNodes \((\d+)\); select a smaller subtree$/.exec(message)
  if (maxNodes) {
    const limit = maxNodes[1]
    return label(`导出的节点数量超过上限（${limit} 个），请选择较小的图层或画板。`, message)
  }
  if (/(?:^|:\s*)Scene path budget exceeded(?:$|[\s(:;])/.test(message)) {
    return label(
      '场景路径数量超过内核预算，无法生成此导出预览。请选择较小的区域或图层。',
      'Scene path budget exceeded, so this export preview cannot be rendered. Choose a smaller area or layer.',
    )
  }
  return message
}

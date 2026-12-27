/** Presentation of structured code and raster export failures. Thrown kernel
 * and AutomationError messages (and their codes) stay unchanged; only the text
 * shown to the user is localized. Unknown diagnostics remain verbatim. */
export function presentExportError(message: string, label: (zh: string, en: string) => string): string {
  const maxNodes = /^(?:Error:\s*)?Code export exceeds maxNodes \((\d+)\); select a smaller subtree$/.exec(message)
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
  if (/(?:^|:\s*)PNG export compositing work budget exceeded(?:$|[\s(:;])/.test(message)) {
    return label(
      'PNG 导出超出合成工作预算，未能生成整页输出。请在「导出图像 / 资产…」中降低导出倍率（如 1x），或仅选中单个画板或部分图层后导出。',
      'PNG export exceeded the compositing work budget, so the full-page output could not be generated. Open “Export Images / Assets…” to use a lower scale (such as 1x), or select a single frame or smaller set of layers to export.',
    )
  }
  if (/(?:^|:\s*)(?:Compositing memory budget exceeded|Frame compositing work budget exceeded|Scanline work budget exceeded)(?:$|[\s(:;])/.test(message)) {
    return label(
      '导出超出合成或栅格化预算，未能生成输出。请在「导出图像 / 资产…」中降低导出倍率（如 1x），或仅选中较小的画板或图层后导出。',
      'Export exceeded the compositing or rasterization budget, so the output could not be generated. Open “Export Images / Assets…” to use a lower scale (such as 1x), or select a smaller frame or set of layers to export.',
    )
  }
  if (/^(?:Error:\s*)?Decoded image budget exceeded(?:: [0-9]{1,10}x[0-9]{1,10} source pixels cannot fit without loss; automatic downsampling is disabled)?$/.test(message)) {
    return label(
      '导出时图片解码超出像素预算，未能生成输出。请减小导出范围或拆分包含大尺寸图片的图层后重试。',
      'Decoded image budget exceeded during export, so the output could not be generated. Export a smaller region or split layers containing large images and try again.',
    )
  }
  return message
}

import { DOMParser as WorkerXmlParser } from '@xmldom/xmldom'
import type { DesignDocument } from './model'
import { importSvg as importSvgCore, type ImportedDesign } from './import-svg-core'
export { pathNetwork, svgTransform, type ImportedDesign, type SvgXmlParser, type UnsupportedFeatureDiagnostic } from './import-svg-core'

function parseWithWorkerXml(source: string): { xml: Document; xmlError: boolean } {
  let xmlError = false
  const xml = new WorkerXmlParser({
    onError(level) {
      if (level !== 'warning') xmlError = true
    },
  }).parseFromString(source, 'image/svg+xml') as unknown as Document
  return { xml, xmlError }
}

export function importSvg(
  source: string,
  name = '导入 SVG',
  fonts?: DesignDocument['fonts'],
  budget: { sourceChars: number; fontBytes: number; strictTree?: boolean } = {
    sourceChars: 16 * 1024 * 1024,
    fontBytes: 4 * 1024 * 1024,
  },
): ImportedDesign {
  return importSvgCore(source, name, fonts, budget, parseWithWorkerXml)
}

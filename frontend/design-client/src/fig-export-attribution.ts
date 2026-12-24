/** Local (never telemetry) layer attribution for FIG export review dialogs. */
export type FigExportAffectedLayer = Readonly<{
  pageId: string
  pageName: string
  nodeId: string
  nodeName: string
  property: string
  noteCode: string
}>

export const FIG_EXPORT_AFFECTED_LIMIT = 256
const ID_LIMIT = 256
const NAME_LIMIT = 1024
const PROPERTY_LIMIT = 256
const NOTE_LIMIT = 160

function boundedText(value: unknown, max: number, required: boolean): string {
  if (typeof value !== 'string' || value.length > max || value.length < (required ? 1 : 0) ||
      /[\u0000-\u001f\u007f]/.test(value)) throw new Error('FIG 导出兼容报告无效')
  return value
}

const NOTE_CODE = /^[A-Za-z0-9][A-Za-z0-9:()>_.,+=\-]*$/

/** Validate the bounded local affected-layer list. Any malformed value fails closed. */
export function parseFigExportAffectedLayers(value: unknown): FigExportAffectedLayer[] {
  if (!Array.isArray(value) || value.length > FIG_EXPORT_AFFECTED_LIMIT) throw new Error('FIG 导出兼容报告无效')
  return value.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('FIG 导出兼容报告无效')
    const row = item as Record<string, unknown>
    return {
      pageId: boundedText(row.pageId, ID_LIMIT, false),
      pageName: boundedText(row.pageName, NAME_LIMIT, false),
      nodeId: boundedText(row.nodeId, ID_LIMIT, false),
      nodeName: boundedText(row.nodeName, NAME_LIMIT, false),
      property: boundedText(row.property, PROPERTY_LIMIT, true),
      noteCode: (() => {
        const code = boundedText(row.noteCode, NOTE_LIMIT, true)
        if (!NOTE_CODE.test(code)) throw new Error('FIG 导出兼容报告无效')
        return code
      })(),
    }
  })
}

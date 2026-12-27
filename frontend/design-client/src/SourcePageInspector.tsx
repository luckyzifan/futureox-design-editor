import { useSyncExternalStore } from 'react'
import type { Editor } from './engine'
import type { SourceWorkspace } from './LargeDocumentWorkspace'
import { displayColorHex } from './color'
import { useInterfacePreferences } from './interface-preference'
import { usePropertyText } from './property-interface-messages'
import { viewportMaterialsMeetScreenDensity } from './source-opening-preview'

function closeNumber(a: number, b: number) {
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b))
}

function sameSourceView(
  shown: { x: number; y: number; zoom: number } | undefined,
  view: { x: number; y: number; zoom: number },
) {
  return !!shown && shown.zoom > 0 && view.zoom > 0 &&
    closeNumber(shown.x, view.x) && closeNumber(shown.y, view.y) && closeNumber(shown.zoom, view.zoom)
}

/** Page chrome for a source overview. A blank document inspector is not a substitute for the page, canvas and picture sections. */
export function SourcePageInspector({ source, editor }: { source: SourceWorkspace; editor: Editor }) {
  const { tr } = usePropertyText()
  const { uiMode } = useInterfacePreferences()
  const s = useSyncExternalStore(editor.subscribe, editor.panelSnapshot)
  const view = useSyncExternalStore(editor.subscribeCamera, () => editor.effectiveView())
  const zoom = view.zoom
  const page = s.doc.pages.find(item => item.id === s.page)
  const pages = source.openingPreview?.pages ?? (source.catalogueItems?.length
    ? [...source.catalogueItems.reduce((map, row) => {
        const entry = map.get(row.pageId)
        if (entry) entry[2]++
        else map.set(row.pageId, [row.pageId, row.pageName, 1])
        return map
      }, new Map<string, [string, string, number]>()).values()]
    : undefined)
  const current = source.openingPage ? pages?.find(item => item[0] === source.openingPage) : undefined
  const pageName = current?.[1] || (source.openingPage ? source.openingPage : tr('全部页面'))
  const materialCount = current?.[2] ?? source.openingPreview?.items.length ?? source.nativeCanvas?.snapshot?.roots
  const status=source.nativeCanvas?.status,shown=status?.view
  const refining = status?.phase === 'loading' || status?.phase === 'refining'
  const nativeKeys = source.nativeCanvas?.snapshot?.materialKeys
  const host = source.canvas?.current
  const hybridSharp = !nativeKeys || !source.openingPreview || !host || !host.clientWidth || !host.clientHeight
    ? true
    : viewportMaterialsMeetScreenDensity(
        source.openingPreview,
        view,
        host.clientWidth,
        host.clientHeight,
        window.devicePixelRatio || 1,
        source.openingPage,
        new Set(nativeKeys),
        source.catalogueItems ?? source.openingPreview.items,
      )
  const sharp = !source.hideNative && status?.phase === 'ready' && status.sharp === true &&
    sameSourceView(shown, view) && hybridSharp
  const background = page ? displayColorHex(page.background) || page.background : ''
  return <aside className="inspector source-page-inspector">
    <div className="panel-tabs"><b>{tr('设计')}</b></div>
    <section>
      <h3>{tr('页面')}</h3>
      <dl>
        <dt>{tr('当前页面')}</dt><dd>{pageName}</dd>
        <dt>{tr('素材数量')}</dt><dd>{materialCount ?? '—'}</dd>
        <dt>{tr('页面数量')}</dt><dd>{pages?.length ?? '—'}</dd>
      </dl>
    </section>
    <section>
      <h3>{tr('画布')}</h3>
      <dl>
        <dt>{tr('视图缩放')}</dt><dd>{Math.round(zoom * 100)}%</dd>
        {background && <><dt>{tr('预览底色')}</dt><dd><i className="source-preview-swatch" style={{ background }} />{background}</dd></>}
      </dl>
      {uiMode !== 'sketch' && <label className="check-row"><input type="checkbox" checked={s.grid} onChange={event => editor.set({ grid: event.target.checked })} />{tr('显示网格')}</label>}
      <label className="check-row"><input type="checkbox" checked={s.snap} onChange={event => editor.set({ snap: event.target.checked })} />{tr('智能吸附')}</label>
    </section>
    <section>
      <h3>{tr('画面')}</h3>
      <p className="source-picture-state" data-sharp={sharp ? 'true' : 'false'}>{sharp ? tr('清晰') : refining ? tr('正在精修…') : tr('低分辨率预览')}</p>
      <p>{tr('当前视口会自动精修为清晰的原始像素；双击画布或左侧画板即可进入图层编辑。')}</p>
    </section>
  </aside>
}

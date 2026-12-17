import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { modalKeyDown, useModalOwnership } from './modal-keyboard'

const TOPOLOGY_FLATTENED_NOTE = /(?:^|[^a-z0-9-])network-topology-flattened-to-ring(?:$|[^a-z0-9-])/i

/** True when the Sketch encoder reported that a branched vector network was
 * flattened into a single ring, which can add wrong outlines or fills. */
export function sketchExportFlattensNetworkTopology(notices: readonly string[]): boolean {
  return notices.some(notice => TOPOLOGY_FLATTENED_NOTE.test(notice))
}

/** Localized zh-CN/en explanation for the lossy Sketch network flattening. */
export function sketchTopologyFlattenedReviewMessage(en: boolean): string {
  return en
    ? 'This document contains a branched vector network. Sketch export flattens the whole network into a single ring, which may add wrong outlines or fills or change the appearance and pixels. Cancel to keep the original .fd/source document unchanged, or continue to export a lossy Sketch copy.'
    : '此文档含有带开放分支的矢量网络。导出为 Sketch 时会把整个网络展平为单环，可能新增错误的轮廓、填充，或改变外观与像素。取消将保留原始 .fd / 源文档不变；继续将导出一份有损的 Sketch 副本。'
}

/** Confirmation messages required before a Sketch archive is written. Empty for
 * exports the encoder did not report as topology-flattening. */
export function sketchExportReviewMessages(notices: readonly string[], en: boolean): string[] {
  return sketchExportFlattensNetworkTopology(notices)
    ? [sketchTopologyFlattenedReviewMessage(en)]
    : []
}

type Review = { messages: string[]; finish: (accepted: boolean) => void }

function ReviewDialog({ review, en }: { review: Review; en: boolean }) {
  const dialog = useRef<HTMLElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useModalOwnership(dialog, cancel)
  const title = en ? 'Review Sketch export changes' : '检查 Sketch 导出差异'
  return createPortal(<div className="frame-preset-backdrop" onPointerDown={e => e.stopPropagation()}>
    <section ref={dialog} tabIndex={-1} className="frame-preset-panel sketch-replacement-panel"
      role="dialog" aria-modal="true" aria-label={title} onKeyDown={e => modalKeyDown(e, () => review.finish(false))}>
      <header><strong>{title}</strong></header>
      <div className="frame-preset-body">
        <ul>{review.messages.map(message => <li key={message}>{message}</li>)}</ul>
        <div className="sketch-dialog-actions">
          <button ref={cancel} className="dialog-btn" onClick={() => review.finish(false)}>{en ? 'Cancel' : '取消'}</button>
          <button className="dialog-btn primary" onClick={() => review.finish(true)}>{en ? 'Export lossy copy anyway' : '继续导出有损副本'}</button>
        </div>
      </div>
    </section>
  </div>, document.body)
}

export function useSketchExportReview(locale: string) {
  const [review, setReview] = useState<Review>()
  const pending = useRef<Review | undefined>(undefined)
  useEffect(() => () => pending.current?.finish(false), [])
  const en = locale === 'en'
  function approve(notices: readonly string[], signal: AbortSignal) {
    if (signal.aborted || pending.current) return false
    const messages = sketchExportReviewMessages(notices, en)
    if (!messages.length) return true
    return new Promise<boolean>(resolve => {
      const abort = () => finish(false)
      function finish(accepted: boolean) {
        if (pending.current?.finish !== finish) return
        signal.removeEventListener('abort', abort)
        pending.current = undefined
        setReview(undefined)
        resolve(accepted && !signal.aborted)
      }
      pending.current = { messages, finish }
      signal.addEventListener('abort', abort, { once: true })
      setReview(pending.current)
    })
  }
  return { approve, dialog: review && <ReviewDialog review={review} en={en} /> }
}

// Stable, non-React-internal document identity lookup for desktop verification scripts.
// Reads read-only DOM data attributes from [data-testid="canvas"] and, when a
// canonical content digest is requested, fetches the committed JSON via the
// trusted window.coreDesktop.workspace.open IPC channel.

async function defaultDigestHex(text) {
  const bytes = new TextEncoder().encode(text)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}

export function readCanvasDocumentSummary(canvas) {
  const dataset = canvas?.dataset
  if (!dataset || typeof dataset.documentId !== 'string' || !dataset.documentId) return null
  const nodes = Number(dataset.documentNodes)
  const pages = Number(dataset.documentPages)
  if (!Number.isInteger(nodes) || nodes < 0 || !Number.isInteger(pages) || pages < 0) return null
  return {
    id: dataset.documentId,
    name: typeof dataset.documentName === 'string' ? dataset.documentName : '',
    nodes,
    pages,
  }
}

export async function readCanvasDocumentIdentity(canvas, {
  fingerprint = false,
  openWorkspaceDocument,
  digestHex = defaultDigestHex,
} = {}) {
  const info = readCanvasDocumentSummary(canvas)
  if (!info) return null
  if (!fingerprint) return info
  if (typeof openWorkspaceDocument !== 'function') {
    throw new Error('Workspace document reader is unavailable for fingerprint verification')
  }
  const opened = await openWorkspaceDocument({ id: info.id })
  if (opened?.status !== 'ok' || typeof opened.documentJson !== 'string') {
    throw new Error(`Committed workspace document ${info.id} is unavailable`)
  }
  const doc = JSON.parse(opened.documentJson)
  const digest = await digestHex(JSON.stringify({ ...doc, id: '' }))
  return { ...info, digest }
}

export function readPageDocumentIdentity(page, { fingerprint = false } = {}) {
  return page.evaluate(async wantFingerprint => {
    const canvas = document.querySelector('[data-testid="canvas"]')
    const dataset = canvas?.dataset
    if (!dataset || typeof dataset.documentId !== 'string' || !dataset.documentId) return null
    const nodes = Number(dataset.documentNodes)
    const pages = Number(dataset.documentPages)
    if (!Number.isInteger(nodes) || nodes < 0 || !Number.isInteger(pages) || pages < 0) return null
    const info = {
      id: dataset.documentId,
      name: typeof dataset.documentName === 'string' ? dataset.documentName : '',
      nodes,
      pages,
    }
    if (!wantFingerprint) return info
    const opened = await window.coreDesktop?.workspace?.open?.({ id: info.id })
    if (opened?.status !== 'ok' || typeof opened.documentJson !== 'string') {
      throw new Error(`Committed workspace document ${info.id} is unavailable`)
    }
    const doc = JSON.parse(opened.documentJson)
    const bytes = new TextEncoder().encode(JSON.stringify({ ...doc, id: '' }))
    const digest = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      value => value.toString(16).padStart(2, '0'),
    ).join('')
    return { ...info, digest }
  }, fingerprint)
}

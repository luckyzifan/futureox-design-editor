/** Plugin UI document policy. Inline scripts are the plugin's own UI.
 * connect-src none blocks fetch. The iframe is also sandboxed without allow-same-origin. */
export const PLUGIN_UI_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function skipHtmlPrologueNoise(html: string, start: number): number {
  let i = start
  if (i === 0 && html.charCodeAt(0) === 0xfeff) i = 1
  while (i < html.length) {
    while (i < html.length && /[ \t\r\n\f]/.test(html[i])) i++
    if (html.startsWith('<!--', i)) {
      if (html.startsWith('<!-->', i)) { i += 5; continue }
      if (html.startsWith('<!--->', i)) { i += 6; continue }
      const end = html.indexOf('-->', i + 4)
      if (end < 0) return html.length
      i = end + 3
      continue
    }
    if (html.startsWith('<?', i)) {
      const end = html.indexOf('>', i + 2)
      if (end < 0) return html.length
      i = end + 1
      continue
    }
    break
  }
  return i
}

function readTagEnd(html: string, start: number): number {
  let i = start
  let quote = ''
  while (i < html.length) {
    const ch = html[i]
    if (quote) {
      if (ch === quote) quote = ''
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '>') {
      return i + 1
    }
    i++
  }
  return -1
}

function matchDoctypeAt(html: string, pos: number): number {
  if (html.slice(pos, pos + 9).toLowerCase() !== '<!doctype') return -1
  const next = html[pos + 9]
  if (next !== '>' && !/[ \t\r\n\f]/.test(next ?? '')) return -1
  return readTagEnd(html, pos + 9)
}

function matchStartTagAt(html: string, pos: number, tagName: string): number {
  if (html[pos] !== '<') return -1
  const nameEnd = pos + 1 + tagName.length
  if (html.slice(pos + 1, nameEnd).toLowerCase() !== tagName) return -1
  const next = html[nameEnd]
  if (next !== '>' && next !== '/' && !/[ \t\r\n\f]/.test(next ?? '')) return -1
  return readTagEnd(html, nameEnd)
}

/** Wrap a plugin UI fragment so the iframe has its own connect-src none policy.
 * Uses a comment- and attribute-aware HTML prologue scanner so crafted comments
 * such as <!--<head>--> cannot trap the CSP meta tag inside a comment. */
export function pluginUiSrcdoc(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${PLUGIN_UI_CSP}">`
  let pos = skipHtmlPrologueNoise(html, 0)
  let doctypeEnd = -1
  const dt = matchDoctypeAt(html, pos)
  if (dt >= 0) {
    doctypeEnd = dt
    pos = skipHtmlPrologueNoise(html, dt)
  }
  let htmlEnd = -1
  const h = matchStartTagAt(html, pos, 'html')
  if (h >= 0) {
    htmlEnd = h
    pos = skipHtmlPrologueNoise(html, h)
  }
  const headEnd = matchStartTagAt(html, pos, 'head')
  if (headEnd >= 0) return `${html.slice(0, headEnd)}${meta}${html.slice(headEnd)}`
  if (htmlEnd >= 0) return `${html.slice(0, htmlEnd)}<head><meta charset="utf-8">${meta}</head>${html.slice(htmlEnd)}`
  if (doctypeEnd >= 0) return `${html.slice(0, doctypeEnd)}<head><meta charset="utf-8">${meta}</head>${html.slice(doctypeEnd)}`
  return `<!doctype html><html><head><meta charset="utf-8">${meta}</head><body>${html}</body></html>`
}

/** Message shape the plugin UI iframe already uses: parent.postMessage({ pluginMessage }, '*'). */
export function pluginUiMessage(pluginId: string, pluginMessage: unknown) {
  return { pluginMessage, pluginId }
}

export type PluginEditorSnapshot = { pageId: string; selection: string; revision: number }
export type PluginEditorEvent = 'documentchange' | 'currentpagechange' | 'selectionchange' | 'drop'

/** Editor events resulting from changes outside the plugin. */
export function pluginEditorEvents(
  previous: PluginEditorSnapshot,
  next: PluginEditorSnapshot,
  applying: boolean,
): PluginEditorEvent[] {
  if (applying) return []
  const events: PluginEditorEvent[] = []
  if (previous.revision !== next.revision) events.push('documentchange')
  if (previous.pageId !== next.pageId) events.push('currentpagechange')
  if (previous.selection !== next.selection) events.push('selectionchange')
  return events
}
